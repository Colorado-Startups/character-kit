//! Platform StoreKit 2 (macOS) and WinRT `StoreContext` (Windows) entitlement backends.

use std::collections::HashMap;
use std::sync::Arc;

use character_kit_core::entitlements::{EntitlementBackend, EntitlementError};

/// Parses a JSON object mapping Store SKU IDs to localized display price strings.
pub fn parse_price_map_json(raw: &str) -> Result<HashMap<String, String>, EntitlementError> {
    let parsed: HashMap<String, String> = serde_json::from_str(raw).map_err(|e| {
        EntitlementError::StoreUnavailable(format!(
            "Invalid native Store localized prices payload: {e}"
        ))
    })?;
    let mut out = HashMap::with_capacity(parsed.len());
    for (key, value) in parsed {
        let clean_key = key.trim();
        let clean_val = value.trim();
        if !clean_key.is_empty() && !clean_val.is_empty() {
            out.insert(clean_key.to_owned(), clean_val.to_owned());
        }
    }
    Ok(out)
}

/// Parses a deduplicated JSON array of Store SKU identifiers returned by a native bridge.
pub fn parse_purchased_skus_json(raw: &str) -> Result<Vec<String>, EntitlementError> {
    let parsed: Vec<String> = serde_json::from_str(raw).map_err(|e| {
        EntitlementError::StoreUnavailable(format!(
            "Invalid native Store entitlements payload: {e}"
        ))
    })?;
    let mut out = Vec::with_capacity(parsed.len());
    for item in parsed {
        let clean = item.trim();
        if !clean.is_empty() && !out.iter().any(|existing| existing == clean) {
            out.push(clean.to_owned());
        }
    }
    Ok(out)
}

/// Maps native bridge status codes (`0` ok, `1` cancelled, `2` unknown SKU, else unavailable).
pub fn map_bridge_status(code: i32, sku_id: &str, err_msg: Option<&str>) -> EntitlementError {
    let detail = err_msg.map(str::trim).filter(|s| !s.is_empty());
    match code {
        1 => EntitlementError::Cancelled,
        2 => EntitlementError::UnknownSku(sku_id.to_owned()),
        _ => EntitlementError::StoreUnavailable(
            detail.unwrap_or("Native Store service is unavailable").to_owned(),
        ),
    }
}

/// Extracts the base Microsoft Store product ID from a SKU Store ID (`<product_id>/<sku_suffix>`).
pub fn normalize_windows_store_id(sku_store_id: &str) -> &str {
    let clean = sku_store_id.trim();
    match clean.split_once('/') {
        Some((product_id, _suffix)) if !product_id.is_empty() => product_id,
        _ => clean,
    }
}

#[cfg(all(target_os = "macos", feature = "storekit2"))]
mod macos {
    use std::collections::HashMap;
    use std::ffi::{CStr, CString, c_char};
    use std::ptr;

    use character_kit_core::entitlements::{
        EntitlementBackend, EntitlementError, EntitlementSnapshot, EntitlementsMode, SkuEntry,
        hydrate_catalog_prices, resolve_entitlements,
    };

    use super::{map_bridge_status, parse_price_map_json, parse_purchased_skus_json};

    unsafe extern "C" {
        fn ck_storekit2_start_observer();
        fn ck_storekit2_product_prices(
            skus_json_ptr: *const c_char,
            out_json: *mut *mut c_char,
            out_err: *mut *mut c_char,
        ) -> i32;
        fn ck_storekit2_current_entitlements(
            out_json: *mut *mut c_char,
            out_err: *mut *mut c_char,
        ) -> i32;
        fn ck_storekit2_purchase(
            sku_ptr: *const c_char,
            out_json: *mut *mut c_char,
            out_err: *mut *mut c_char,
        ) -> i32;
        fn ck_storekit2_restore(out_json: *mut *mut c_char, out_err: *mut *mut c_char) -> i32;
        fn ck_storekit2_free_string(ptr: *mut c_char);
    }

    /// Starts the singleton StoreKit 2 `Transaction.updates` listener once per process.
    pub fn start_storekit2_observer() {
        // SAFETY: ck_storekit2_start_observer takes no pointers and is idempotent under NSLock.
        unsafe { ck_storekit2_start_observer() };
    }

    struct BridgeString(*mut c_char);

    impl BridgeString {
        fn into_option_string(self) -> Option<String> {
            if self.0.is_null() {
                return None;
            }
            // SAFETY: The Swift bridge returns NUL-terminated UTF-8 heap strings allocated by strdup.
            let text = unsafe { CStr::from_ptr(self.0) }.to_string_lossy().into_owned();
            Some(text)
        }
    }

    impl Drop for BridgeString {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: Strings returned by ck_storekit2_* are freed exactly once via ck_storekit2_free_string.
                unsafe { ck_storekit2_free_string(self.0) };
                self.0 = ptr::null_mut();
            }
        }
    }

    fn call_no_arg(
        f: unsafe extern "C" fn(*mut *mut c_char, *mut *mut c_char) -> i32,
    ) -> Result<Vec<String>, EntitlementError> {
        let mut json_ptr: *mut c_char = ptr::null_mut();
        let mut err_ptr: *mut c_char = ptr::null_mut();
        // SAFETY: Output pointers are valid stack locations owned by this frame.
        let code = unsafe { f(&mut json_ptr, &mut err_ptr) };
        let json = BridgeString(json_ptr).into_option_string();
        let err = BridgeString(err_ptr).into_option_string();
        if code != 0 {
            return Err(map_bridge_status(code, "", err.as_deref()));
        }
        parse_purchased_skus_json(json.as_deref().unwrap_or("[]"))
    }

    /// Native Apple Mac App Store backend powered by StoreKit 2.
    #[derive(Debug, Default)]
    pub struct StoreKit2Backend;

    impl EntitlementBackend for StoreKit2Backend {
        fn hydrate_catalog(
            &self,
            mode: EntitlementsMode,
            catalog: &[SkuEntry],
        ) -> Result<Vec<SkuEntry>, EntitlementError> {
            match mode {
                EntitlementsMode::AlwaysUnlocked | EntitlementsMode::SampleOnly => {
                    Ok(catalog.to_vec())
                }
                EntitlementsMode::StoreKit2 => {
                    let ids: Vec<&str> = catalog.iter().map(|entry| entry.id.as_str()).collect();
                    let Ok(ids_json) = serde_json::to_string(&ids) else {
                        return Ok(hydrate_catalog_prices(catalog, &HashMap::new(), false));
                    };
                    let Ok(c_ids) = CString::new(ids_json) else {
                        return Ok(hydrate_catalog_prices(catalog, &HashMap::new(), false));
                    };
                    let mut json_ptr: *mut c_char = ptr::null_mut();
                    let mut err_ptr: *mut c_char = ptr::null_mut();
                    // SAFETY: c_ids is NUL-terminated and output pointers live for the entire call.
                    let code = unsafe {
                        ck_storekit2_product_prices(c_ids.as_ptr(), &mut json_ptr, &mut err_ptr)
                    };
                    let json = BridgeString(json_ptr).into_option_string();
                    let _err = BridgeString(err_ptr).into_option_string();
                    if code != 0 {
                        return Ok(hydrate_catalog_prices(catalog, &HashMap::new(), false));
                    }
                    let prices =
                        parse_price_map_json(json.as_deref().unwrap_or("{}")).unwrap_or_default();
                    Ok(hydrate_catalog_prices(catalog, &prices, false))
                }
                EntitlementsMode::WinRtStore => Err(EntitlementError::StoreUnavailable(
                    String::from("WinRT Store backend is unavailable on macOS"),
                )),
            }
        }

        fn current_entitlements(
            &self,
            mode: EntitlementsMode,
            catalog: &[SkuEntry],
        ) -> Result<EntitlementSnapshot, EntitlementError> {
            match mode {
                EntitlementsMode::AlwaysUnlocked | EntitlementsMode::SampleOnly => {
                    Ok(resolve_entitlements(mode, catalog, &[]))
                }
                EntitlementsMode::StoreKit2 => {
                    let skus = call_no_arg(ck_storekit2_current_entitlements)?;
                    Ok(resolve_entitlements(mode, catalog, &skus))
                }
                EntitlementsMode::WinRtStore => Err(EntitlementError::StoreUnavailable(
                    String::from("WinRT Store backend is unavailable on macOS"),
                )),
            }
        }

        fn purchase(
            &self,
            mode: EntitlementsMode,
            catalog: &[SkuEntry],
            sku_id: &str,
        ) -> Result<EntitlementSnapshot, EntitlementError> {
            if !catalog.iter().any(|item| item.id == sku_id) {
                return Err(EntitlementError::UnknownSku(sku_id.to_owned()));
            }
            match mode {
                EntitlementsMode::AlwaysUnlocked => Ok(resolve_entitlements(mode, catalog, &[])),
                EntitlementsMode::SampleOnly => Err(EntitlementError::StoreUnavailable(
                    String::from("Purchases are disabled in Sample Only mode"),
                )),
                EntitlementsMode::StoreKit2 => {
                    let c_sku = CString::new(sku_id).map_err(|_| {
                        EntitlementError::StoreUnavailable(String::from("Invalid SKU string"))
                    })?;
                    let mut json_ptr: *mut c_char = ptr::null_mut();
                    let mut err_ptr: *mut c_char = ptr::null_mut();
                    // SAFETY: c_sku is NUL-terminated and output pointers live for the entire call.
                    let code = unsafe {
                        ck_storekit2_purchase(c_sku.as_ptr(), &mut json_ptr, &mut err_ptr)
                    };
                    let json = BridgeString(json_ptr).into_option_string();
                    let err = BridgeString(err_ptr).into_option_string();
                    if code != 0 {
                        return Err(map_bridge_status(code, sku_id, err.as_deref()));
                    }
                    let skus = parse_purchased_skus_json(json.as_deref().unwrap_or("[]"))?;
                    Ok(resolve_entitlements(mode, catalog, &skus))
                }
                EntitlementsMode::WinRtStore => Err(EntitlementError::StoreUnavailable(
                    String::from("WinRT Store backend is unavailable on macOS"),
                )),
            }
        }

        fn restore(
            &self,
            mode: EntitlementsMode,
            catalog: &[SkuEntry],
        ) -> Result<EntitlementSnapshot, EntitlementError> {
            match mode {
                EntitlementsMode::AlwaysUnlocked | EntitlementsMode::SampleOnly => {
                    Ok(resolve_entitlements(mode, catalog, &[]))
                }
                EntitlementsMode::StoreKit2 => {
                    let skus = call_no_arg(ck_storekit2_restore)?;
                    Ok(resolve_entitlements(mode, catalog, &skus))
                }
                EntitlementsMode::WinRtStore => Err(EntitlementError::StoreUnavailable(
                    String::from("WinRT Store backend is unavailable on macOS"),
                )),
            }
        }
    }
}

#[cfg(all(target_os = "macos", feature = "storekit2"))]
pub use macos::{StoreKit2Backend, start_storekit2_observer};

#[cfg(all(target_os = "windows", feature = "winrt-store"))]
mod windows_store {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::{Arc, Mutex, mpsc};

    use super::normalize_windows_store_id;
    use character_kit_core::entitlements::{
        EntitlementBackend, EntitlementError, EntitlementSnapshot, EntitlementsMode, SkuEntry,
        hydrate_catalog_prices, resolve_entitlements,
    };
    use windows::Services::Store::{StoreContext, StoreProductQueryResult, StorePurchaseStatus};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::IInitializeWithWindow;
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    use windows::core::{HSTRING, Interface};
    use windows_collections::IIterable;

    pub type UiDispatch = Arc<dyn Fn(Box<dyn FnOnce() + Send>) -> Result<(), String> + Send + Sync>;

    fn init_window_for_hwnd(
        context: &StoreContext,
        hwnd_val: isize,
    ) -> Result<(), EntitlementError> {
        let hwnd = if hwnd_val != 0 {
            HWND(hwnd_val as *mut c_void)
        } else {
            // SAFETY: GetForegroundWindow takes no pointers and returns a handle or null.
            unsafe { GetForegroundWindow() }
        };
        if hwnd.0.is_null() {
            return Err(EntitlementError::StoreUnavailable(String::from(
                "Missing window handle for Microsoft Store checkout",
            )));
        }
        let init = context.cast::<IInitializeWithWindow>().map_err(|e| {
            EntitlementError::StoreUnavailable(format!(
                "Microsoft Store window initialization unavailable: {e}"
            ))
        })?;
        // SAFETY: hwnd is non-null and initialized for the Store purchase modal.
        unsafe { init.Initialize(hwnd) }.map_err(|e| {
            EntitlementError::StoreUnavailable(format!(
                "Failed to initialize Microsoft Store dialog owner: {e}"
            ))
        })
    }

    /// Native Microsoft Store backend powered by WinRT `StoreContext` Durable Add-ons.
    #[derive(Default)]
    pub struct WinRtStoreBackend {
        hwnd: AtomicIsize,
        ui_dispatch: Mutex<Option<UiDispatch>>,
    }

    impl WinRtStoreBackend {
        /// Records the host window handle and UI-thread dispatcher for Store purchase sheets.
        pub fn configure_ui_host(&self, hwnd: isize, dispatch: UiDispatch) {
            if hwnd != 0 {
                self.hwnd.store(hwnd, Ordering::Release);
            }
            *self.ui_dispatch.lock().unwrap_or_else(|e| e.into_inner()) = Some(dispatch);
        }

        /// Records the host window handle used by `IInitializeWithWindow` during purchase sheets.
        pub fn set_hwnd(&self, hwnd: isize) {
            self.hwnd.store(hwnd, Ordering::Release);
        }

        fn fetch_active_skus(&self) -> Result<Vec<String>, EntitlementError> {
            let context = StoreContext::GetDefault().map_err(|e| {
                EntitlementError::StoreUnavailable(format!(
                    "Microsoft Store context unavailable: {e}"
                ))
            })?;
            let license = context.GetAppLicenseAsync().and_then(|op| op.join()).map_err(|e| {
                EntitlementError::StoreUnavailable(format!(
                    "Failed to read Microsoft Store license: {e}"
                ))
            })?;
            let addons = license.AddOnLicenses().map_err(|e| {
                EntitlementError::StoreUnavailable(format!(
                    "Failed to enumerate Microsoft Store add-ons: {e}"
                ))
            })?;
            let mut active = Vec::new();
            for pair in addons {
                if let Ok(addon) = pair.Value()
                    && addon.IsActive().unwrap_or(false)
                {
                    if let Ok(token) = addon.InAppOfferToken() {
                        let s = token.to_string();
                        if !s.is_empty() && !active.iter().any(|x| x == &s) {
                            active.push(s);
                        }
                    }
                    if let Ok(store_id) = addon.SkuStoreId() {
                        let s = store_id.to_string();
                        if !s.is_empty() {
                            if !active.iter().any(|x| x == &s) {
                                active.push(s.clone());
                            }
                            let product_id = normalize_windows_store_id(&s);
                            if !product_id.is_empty() && !active.iter().any(|x| x == product_id) {
                                active.push(product_id.to_owned());
                            }
                        }
                    }
                }
            }
            Ok(active)
        }

        fn find_product_store_id(
            context: &StoreContext,
            sku_id: &str,
        ) -> Result<String, EntitlementError> {
            let kinds: IIterable<HSTRING> = vec![HSTRING::from("Durable")].into();
            let query: StoreProductQueryResult = context
                .GetAssociatedStoreProductsAsync(&kinds)
                .and_then(|op| op.join())
                .map_err(|e| {
                    EntitlementError::StoreUnavailable(format!(
                        "Failed querying Microsoft Store add-ons: {e}"
                    ))
                })?;
            if let Ok(err) = query.ExtendedError()
                && err.is_err()
            {
                return Err(EntitlementError::StoreUnavailable(format!(
                    "Microsoft Store catalog query failed: {err}"
                )));
            }
            let products = query.Products().map_err(|e| {
                EntitlementError::StoreUnavailable(format!(
                    "Microsoft Store product list unavailable: {e}"
                ))
            })?;
            for pair in products {
                if let Ok(product) = pair.Value() {
                    let offer =
                        product.InAppOfferToken().map(|s| s.to_string()).unwrap_or_default();
                    let store_id = product.StoreId().map(|s| s.to_string()).unwrap_or_default();
                    if offer == sku_id || store_id == sku_id {
                        return Ok(store_id);
                    }
                }
            }
            Err(EntitlementError::UnknownSku(sku_id.to_owned()))
        }
        fn fetch_product_prices(
            context: &StoreContext,
        ) -> Result<HashMap<String, String>, EntitlementError> {
            let kinds: IIterable<HSTRING> = vec![HSTRING::from("Durable")].into();
            let query: StoreProductQueryResult = context
                .GetAssociatedStoreProductsAsync(&kinds)
                .and_then(|op| op.join())
                .map_err(|e| {
                    EntitlementError::StoreUnavailable(format!(
                        "Failed querying Microsoft Store add-ons: {e}"
                    ))
                })?;
            if let Ok(err) = query.ExtendedError()
                && err.is_err()
            {
                return Err(EntitlementError::StoreUnavailable(format!(
                    "Microsoft Store catalog query failed: {err}"
                )));
            }
            let products = query.Products().map_err(|e| {
                EntitlementError::StoreUnavailable(format!(
                    "Microsoft Store product list unavailable: {e}"
                ))
            })?;
            let mut prices = HashMap::new();
            for pair in products {
                if let Ok(product) = pair.Value() {
                    let Ok(price_obj) = product.Price() else {
                        continue;
                    };
                    let Ok(formatted_raw) = price_obj.FormattedPrice() else {
                        continue;
                    };
                    let formatted = formatted_raw.to_string();
                    let clean_price = formatted.trim();
                    if clean_price.is_empty() {
                        continue;
                    }
                    let offer =
                        product.InAppOfferToken().map(|s| s.to_string()).unwrap_or_default();
                    let clean_offer = offer.trim();
                    if !clean_offer.is_empty() {
                        prices.insert(clean_offer.to_owned(), clean_price.to_owned());
                    }
                    let store_id = product.StoreId().map(|s| s.to_string()).unwrap_or_default();
                    let clean_store_id = store_id.trim();
                    if !clean_store_id.is_empty() {
                        prices.insert(clean_store_id.to_owned(), clean_price.to_owned());
                        let product_id = normalize_windows_store_id(clean_store_id);
                        if !product_id.is_empty() {
                            prices.insert(product_id.to_owned(), clean_price.to_owned());
                        }
                    }
                }
            }
            Ok(prices)
        }
    }

    impl EntitlementBackend for WinRtStoreBackend {
        fn hydrate_catalog(
            &self,
            mode: EntitlementsMode,
            catalog: &[SkuEntry],
        ) -> Result<Vec<SkuEntry>, EntitlementError> {
            match mode {
                EntitlementsMode::AlwaysUnlocked | EntitlementsMode::SampleOnly => {
                    Ok(catalog.to_vec())
                }
                EntitlementsMode::WinRtStore => {
                    let prices = StoreContext::GetDefault()
                        .map_err(|e| {
                            EntitlementError::StoreUnavailable(format!(
                                "Microsoft Store context unavailable: {e}"
                            ))
                        })
                        .and_then(|ctx| Self::fetch_product_prices(&ctx))
                        .unwrap_or_default();
                    Ok(hydrate_catalog_prices(catalog, &prices, false))
                }
                EntitlementsMode::StoreKit2 => Err(EntitlementError::StoreUnavailable(
                    String::from("StoreKit 2 backend is unavailable on Windows"),
                )),
            }
        }

        fn current_entitlements(
            &self,
            mode: EntitlementsMode,
            catalog: &[SkuEntry],
        ) -> Result<EntitlementSnapshot, EntitlementError> {
            match mode {
                EntitlementsMode::AlwaysUnlocked | EntitlementsMode::SampleOnly => {
                    Ok(resolve_entitlements(mode, catalog, &[]))
                }
                EntitlementsMode::WinRtStore => {
                    let skus = self.fetch_active_skus()?;
                    Ok(resolve_entitlements(mode, catalog, &skus))
                }
                EntitlementsMode::StoreKit2 => Err(EntitlementError::StoreUnavailable(
                    String::from("StoreKit 2 backend is unavailable on Windows"),
                )),
            }
        }

        fn purchase(
            &self,
            mode: EntitlementsMode,
            catalog: &[SkuEntry],
            sku_id: &str,
        ) -> Result<EntitlementSnapshot, EntitlementError> {
            if !catalog.iter().any(|item| item.id == sku_id) {
                return Err(EntitlementError::UnknownSku(sku_id.to_owned()));
            }
            match mode {
                EntitlementsMode::AlwaysUnlocked => Ok(resolve_entitlements(mode, catalog, &[])),
                EntitlementsMode::SampleOnly => Err(EntitlementError::StoreUnavailable(
                    String::from("Purchases are disabled in Sample Only mode"),
                )),
                EntitlementsMode::WinRtStore => {
                    let context = StoreContext::GetDefault().map_err(|e| {
                        EntitlementError::StoreUnavailable(format!(
                            "Microsoft Store context unavailable: {e}"
                        ))
                    })?;
                    let store_id = Self::find_product_store_id(&context, sku_id)?;
                    let hwnd_val = self.hwnd.load(Ordering::Acquire);
                    let dispatch =
                        self.ui_dispatch.lock().unwrap_or_else(|e| e.into_inner()).clone();
                    let (tx, rx) = mpsc::sync_channel::<Result<StorePurchaseStatus, String>>(1);

                    let start_checkout = move || {
                        let tx_err = tx.clone();
                        let result = (|| -> Result<(), EntitlementError> {
                            let ui_ctx = StoreContext::GetDefault().map_err(|e| {
                                EntitlementError::StoreUnavailable(format!(
                                    "Microsoft Store context unavailable: {e}"
                                ))
                            })?;
                            init_window_for_hwnd(&ui_ctx, hwnd_val)?;
                            let op = ui_ctx
                                .RequestPurchaseAsync(&HSTRING::from(store_id))
                                .map_err(|e| {
                                    EntitlementError::StoreUnavailable(format!(
                                        "Microsoft Store purchase request failed: {e}"
                                    ))
                                })?;
                            op.when(move |res| {
                                let mapped =
                                    res.and_then(|p| p.Status()).map_err(|e| e.to_string());
                                let _ = tx.send(mapped);
                            })
                            .map_err(|e| {
                                EntitlementError::StoreUnavailable(format!(
                                    "Failed to attach Microsoft Store completion handler: {e}"
                                ))
                            })?;
                            Ok(())
                        })();
                        if let Err(err) = result {
                            let _ = tx_err.send(Err(err.to_string()));
                        }
                    };

                    if let Some(dispatch_fn) = dispatch {
                        dispatch_fn(Box::new(start_checkout)).map_err(|e| {
                            EntitlementError::StoreUnavailable(format!(
                                "Failed to dispatch Microsoft Store checkout to UI thread: {e}"
                            ))
                        })?;
                    } else {
                        start_checkout();
                    }

                    let status = rx
                        .recv()
                        .map_err(|_| {
                            EntitlementError::StoreUnavailable(String::from(
                                "Microsoft Store purchase channel closed unexpectedly",
                            ))
                        })?
                        .map_err(|e| {
                            EntitlementError::StoreUnavailable(format!(
                                "Microsoft Store purchase returned error: {e}"
                            ))
                        })?;
                    match status {
                        StorePurchaseStatus::Succeeded | StorePurchaseStatus::AlreadyPurchased => {
                            let skus = self.fetch_active_skus()?;
                            Ok(resolve_entitlements(mode, catalog, &skus))
                        }
                        StorePurchaseStatus::NotPurchased => Err(EntitlementError::Cancelled),
                        other => Err(EntitlementError::StoreUnavailable(format!(
                            "Microsoft Store purchase did not complete (status {:?})",
                            other
                        ))),
                    }
                }
                EntitlementsMode::StoreKit2 => Err(EntitlementError::StoreUnavailable(
                    String::from("StoreKit 2 backend is unavailable on Windows"),
                )),
            }
        }

        fn restore(
            &self,
            mode: EntitlementsMode,
            catalog: &[SkuEntry],
        ) -> Result<EntitlementSnapshot, EntitlementError> {
            self.current_entitlements(mode, catalog)
        }
    }
}

#[cfg(all(target_os = "windows", feature = "winrt-store"))]
pub use windows_store::WinRtStoreBackend;

/// Selects the compiled native Store backend for the current platform, or the default stub.
pub fn default_platform_entitlement_backend() -> Arc<dyn EntitlementBackend> {
    #[cfg(all(target_os = "macos", feature = "storekit2"))]
    {
        Arc::new(StoreKit2Backend)
    }
    #[cfg(all(target_os = "windows", feature = "winrt-store"))]
    {
        Arc::new(WinRtStoreBackend::default())
    }
    #[cfg(not(any(
        all(target_os = "macos", feature = "storekit2"),
        all(target_os = "windows", feature = "winrt-store")
    )))]
    {
        Arc::new(character_kit_core::entitlements::DefaultEntitlementBackend)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use character_kit_core::entitlements::{EntitlementsMode, SkuEntry, SkuKind};

    #[test]
    fn parses_deduplicated_sku_json_and_maps_bridge_errors() {
        let skus = parse_purchased_skus_json(
            r#"["org.example.legallas", " org.example.legallas ", "", "org.example.linken"]"#,
        )
        .unwrap();
        assert_eq!(skus, vec!["org.example.legallas", "org.example.linken"]);
        assert!(matches!(
            parse_purchased_skus_json("not-json"),
            Err(EntitlementError::StoreUnavailable(_))
        ));

        assert_eq!(map_bridge_status(1, "sku", Some("cancelled")), EntitlementError::Cancelled);
        assert_eq!(
            map_bridge_status(2, "org.example.missing", Some("missing")),
            EntitlementError::UnknownSku(String::from("org.example.missing"))
        );
        assert!(matches!(
            map_bridge_status(3, "sku", Some("offline")),
            EntitlementError::StoreUnavailable(msg) if msg == "offline"
        ));
        assert_eq!(normalize_windows_store_id("9NBLGGH4NNS1/0010"), "9NBLGGH4NNS1");
        assert_eq!(normalize_windows_store_id("org.example.legallas"), "org.example.legallas");

        let product_catalog = vec![character_kit_core::entitlements::SkuEntry {
            id: String::from("9NBLGGH4NNS1"),
            title: String::from("Legallas"),
            kind: character_kit_core::entitlements::SkuKind::Character,
            unlocks: vec![String::from("legallas")],
            price_label: Some(String::from("$99.99")),
        }];
        let resolved = character_kit_core::entitlements::resolve_entitlements(
            character_kit_core::entitlements::EntitlementsMode::WinRtStore,
            &product_catalog,
            &[normalize_windows_store_id("9NBLGGH4NNS1/0010").to_owned()],
        );
        assert!(resolved.is_unlocked("legallas"));
        assert_eq!(resolved.purchased_skus, vec!["9NBLGGH4NNS1"]);
    }

    #[test]
    fn default_platform_backend_handles_always_unlocked_sample_only_and_unknown_sku() {
        let backend = default_platform_entitlement_backend();
        let catalog = vec![SkuEntry {
            id: String::from("org.example.legallas"),
            title: String::from("Legallas"),
            kind: SkuKind::Character,
            unlocks: vec![String::from("legallas")],
            price_label: Some(String::from("$99.99")),
        }];

        let oss = backend.current_entitlements(EntitlementsMode::AlwaysUnlocked, &catalog).unwrap();
        assert!(oss.full_team);

        let sample = backend.current_entitlements(EntitlementsMode::SampleOnly, &catalog).unwrap();
        assert!(!sample.full_team);
        assert!(sample.unlocked_slugs.is_empty());

        assert!(matches!(
            backend.purchase(EntitlementsMode::StoreKit2, &catalog, "org.example.missing"),
            Err(EntitlementError::UnknownSku(_))
        ));
        assert!(matches!(
            backend.purchase(EntitlementsMode::SampleOnly, &catalog, "org.example.legallas"),
            Err(EntitlementError::StoreUnavailable(_))
        ));
    }

    #[test]
    fn parses_localized_price_map_json_and_drops_empty_entries() {
        let prices = parse_price_map_json(
            r#"{"org.example.legallas": "  €99,99 ", "org.example.blank": "  ", "": "$1.00"}"#,
        )
        .unwrap();
        assert_eq!(prices.len(), 1);
        assert_eq!(prices.get("org.example.legallas").map(String::as_str), Some("€99,99"));
        assert!(matches!(
            parse_price_map_json("not-json"),
            Err(EntitlementError::StoreUnavailable(_))
        ));

        let catalog = vec![
            SkuEntry {
                id: String::from("org.example.legallas"),
                title: String::from("Legallas"),
                kind: SkuKind::Character,
                unlocks: vec![String::from("legallas")],
                price_label: Some(String::from("$99.99")),
            },
            SkuEntry {
                id: String::from("org.example.linken"),
                title: String::from("Linken"),
                kind: SkuKind::Character,
                unlocks: vec![String::from("linken")],
                price_label: Some(String::from("$99.99")),
            },
        ];
        let hydrated =
            character_kit_core::entitlements::hydrate_catalog_prices(&catalog, &prices, false);
        assert_eq!(hydrated[0].price_label.as_deref(), Some("€99,99"));
        assert_eq!(hydrated[1].price_label, None);
    }
}

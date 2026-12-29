//! StoreKit 2, WinRT Durable Add-on, and OSS AlwaysUnlocked entitlement resolution.
//!
//! Keeps SKU definitions in app config so `character-kit` itself never embeds Store IDs or prices.

use std::{
    collections::{HashMap, HashSet},
    fmt,
    sync::Mutex,
};

use serde::{Deserialize, Serialize};

/// How the host application resolves character unlocks.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntitlementsMode {
    /// Linux OSS or dev builds where every character is unlocked at `$0`.
    #[default]
    AlwaysUnlocked,
    /// Apple App Store (macOS/iOS) (`Transaction.currentEntitlements` / StoreKit 2).
    StoreKit2,
    /// Microsoft Store (`StoreContext` Durable Add-ons).
    WinRtStore,
    /// Forced Sample Mode where zero paid characters are unlocked.
    SampleOnly,
}

/// Whether a Store SKU unlocks one character or a multi-character pack.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkuKind {
    Character,
    Bundle,
}

/// One Non-Consumable IAP / Durable Add-on catalog item supplied by the host app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkuEntry {
    pub id: String,
    pub title: String,
    pub kind: SkuKind,
    pub unlocks: Vec<String>,
    #[serde(default)]
    pub price_label: Option<String>,
}

/// Current resolved entitlement state returned safely over IPC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntitlementSnapshot {
    pub mode: EntitlementsMode,
    pub full_team: bool,
    pub unlocked_slugs: Vec<String>,
    pub purchased_skus: Vec<String>,
}

impl EntitlementSnapshot {
    /// Returns `true` when `slug` is unlocked via `AlwaysUnlocked` mode or listed in `unlocked_slugs`.
    pub fn is_unlocked(&self, slug: &str) -> bool {
        let clean = slug.trim();
        !clean.is_empty()
            && (self.mode == EntitlementsMode::AlwaysUnlocked
                || self.unlocked_slugs.iter().any(|s| s == clean))
    }
}

/// Errors raised during SKU validation or Store backend operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EntitlementError {
    InvalidCatalog(String),
    UnknownSku(String),
    StoreUnavailable(String),
    Cancelled,
}

impl fmt::Display for EntitlementError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidCatalog(msg) | Self::StoreUnavailable(msg) => f.write_str(msg),
            Self::UnknownSku(sku) => write!(f, "Unknown Store SKU: {sku}"),
            Self::Cancelled => f.write_str("Store purchase was cancelled"),
        }
    }
}

impl std::error::Error for EntitlementError {}

fn is_valid_slug(slug: &str) -> bool {
    let bytes = slug.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes.iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
}

/// Validates app-supplied IAP catalog entries (unique non-empty SKU IDs and valid character slugs).
pub fn validate_catalog(catalog: &[SkuEntry]) -> Result<(), EntitlementError> {
    let mut seen_ids = HashSet::new();
    for entry in catalog {
        let id = entry.id.trim();
        if id.is_empty() || id.chars().any(char::is_control) {
            return Err(EntitlementError::InvalidCatalog(String::from(
                "SKU id must be non-empty without control characters",
            )));
        }
        if !seen_ids.insert(id) {
            return Err(EntitlementError::InvalidCatalog(format!("Duplicate SKU id: {id}")));
        }
        if entry.title.trim().is_empty() {
            return Err(EntitlementError::InvalidCatalog(format!(
                "SKU {id} title cannot be empty"
            )));
        }
        if entry.unlocks.is_empty() {
            return Err(EntitlementError::InvalidCatalog(format!(
                "SKU {id} must unlock at least one character slug"
            )));
        }
        for slug in &entry.unlocks {
            if !is_valid_slug(slug) {
                return Err(EntitlementError::InvalidCatalog(format!(
                    "SKU {id} contains invalid character slug: {slug}"
                )));
            }
        }
    }
    Ok(())
}

/// Resolves purchased Store SKUs against the host catalog into deduplicated character slugs.
pub fn resolve_entitlements(
    mode: EntitlementsMode,
    catalog: &[SkuEntry],
    purchased_skus: &[String],
) -> EntitlementSnapshot {
    let mut all_character_slugs: Vec<String> = Vec::new();
    let mut seen_all = HashSet::new();
    for entry in catalog {
        for slug in &entry.unlocks {
            if seen_all.insert(slug.clone()) {
                all_character_slugs.push(slug.clone());
            }
        }
    }

    if mode == EntitlementsMode::AlwaysUnlocked {
        let skus: Vec<String> = catalog.iter().map(|e| e.id.clone()).collect();
        return EntitlementSnapshot {
            mode,
            full_team: true,
            unlocked_slugs: all_character_slugs,
            purchased_skus: skus,
        };
    }

    if mode == EntitlementsMode::SampleOnly {
        return EntitlementSnapshot {
            mode,
            full_team: false,
            unlocked_slugs: Vec::new(),
            purchased_skus: Vec::new(),
        };
    }

    let purchased_set: HashSet<&str> = purchased_skus.iter().map(String::as_str).collect();
    let mut unlocked = Vec::new();
    let mut seen_unlocked = HashSet::new();
    let mut valid_skus = Vec::new();
    let mut full_team = false;

    for entry in catalog {
        if purchased_set.contains(entry.id.as_str()) {
            valid_skus.push(entry.id.clone());
            for slug in &entry.unlocks {
                if seen_unlocked.insert(slug.clone()) {
                    unlocked.push(slug.clone());
                }
            }
        }
    }

    if !all_character_slugs.is_empty()
        && all_character_slugs.iter().all(|s| seen_unlocked.contains(s))
    {
        full_team = true;
    }

    EntitlementSnapshot { mode, full_team, unlocked_slugs: unlocked, purchased_skus: valid_skus }
}

/// Applies localized Store price strings onto a catalog copy.
/// When `fallback_to_catalog` is `false`, SKUs absent from `localized_prices` clear `price_label`
/// to `None` so hardcoded reference USD strings never leak into non-USD storefronts.
pub fn hydrate_catalog_prices(
    catalog: &[SkuEntry],
    localized_prices: &HashMap<String, String>,
    fallback_to_catalog: bool,
) -> Vec<SkuEntry> {
    catalog
        .iter()
        .map(|entry| {
            let mut next = entry.clone();
            let localized = localized_prices
                .get(&entry.id)
                .map(|raw| raw.trim())
                .filter(|clean| !clean.is_empty());
            next.price_label = match localized {
                Some(price) => Some(price.to_owned()),
                None if fallback_to_catalog => entry.price_label.clone(),
                None => None,
            };
            next
        })
        .collect()
}

/// Platform or test backend supplying verified StoreKit 2 / WinRT Durable Add-on purchases.
pub trait EntitlementBackend: Send + Sync {
    fn hydrate_catalog(
        &self,
        mode: EntitlementsMode,
        catalog: &[SkuEntry],
    ) -> Result<Vec<SkuEntry>, EntitlementError> {
        let _ = mode;
        Ok(catalog.to_vec())
    }

    fn current_entitlements(
        &self,
        mode: EntitlementsMode,
        catalog: &[SkuEntry],
    ) -> Result<EntitlementSnapshot, EntitlementError>;

    fn purchase(
        &self,
        mode: EntitlementsMode,
        catalog: &[SkuEntry],
        sku_id: &str,
    ) -> Result<EntitlementSnapshot, EntitlementError>;

    fn restore(
        &self,
        mode: EntitlementsMode,
        catalog: &[SkuEntry],
    ) -> Result<EntitlementSnapshot, EntitlementError>;
}

/// Default runtime backend: unlocks all characters in `AlwaysUnlocked` mode and requires a
/// Store-signed native bridge when running in `StoreKit2` or `WinRtStore` mode.
#[derive(Debug, Default)]
pub struct DefaultEntitlementBackend;

impl EntitlementBackend for DefaultEntitlementBackend {
    fn hydrate_catalog(
        &self,
        mode: EntitlementsMode,
        catalog: &[SkuEntry],
    ) -> Result<Vec<SkuEntry>, EntitlementError> {
        match mode {
            EntitlementsMode::AlwaysUnlocked | EntitlementsMode::SampleOnly => Ok(catalog.to_vec()),
            EntitlementsMode::StoreKit2 | EntitlementsMode::WinRtStore => {
                Ok(hydrate_catalog_prices(catalog, &HashMap::new(), false))
            }
        }
    }

    fn current_entitlements(
        &self,
        mode: EntitlementsMode,
        catalog: &[SkuEntry],
    ) -> Result<EntitlementSnapshot, EntitlementError> {
        match mode {
            EntitlementsMode::AlwaysUnlocked
            | EntitlementsMode::SampleOnly
            | EntitlementsMode::StoreKit2
            | EntitlementsMode::WinRtStore => Ok(resolve_entitlements(mode, catalog, &[])),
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
            EntitlementsMode::SampleOnly => Err(EntitlementError::StoreUnavailable(String::from(
                "Purchases are disabled in Sample Only mode",
            ))),
            EntitlementsMode::StoreKit2 => Err(EntitlementError::StoreUnavailable(String::from(
                "Apple App Store (macOS/iOS) StoreKit 2 checkout requires the signed Store app container",
            ))),
            EntitlementsMode::WinRtStore => Err(EntitlementError::StoreUnavailable(String::from(
                "Microsoft Store Durable Add-on checkout requires the signed MSIX Store container",
            ))),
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

/// Deterministic in-memory backend for unit tests and customer dogfood harnesses.
#[derive(Debug, Default)]
pub struct MemoryEntitlementBackend {
    purchased: Mutex<Vec<String>>,
    prices: Mutex<HashMap<String, String>>,
}

impl MemoryEntitlementBackend {
    pub fn new(initial_skus: Vec<String>) -> Self {
        Self { purchased: Mutex::new(initial_skus), prices: Mutex::new(HashMap::new()) }
    }

    pub fn with_prices(initial_skus: Vec<String>, prices: HashMap<String, String>) -> Self {
        Self { purchased: Mutex::new(initial_skus), prices: Mutex::new(prices) }
    }
}

impl EntitlementBackend for MemoryEntitlementBackend {
    fn hydrate_catalog(
        &self,
        mode: EntitlementsMode,
        catalog: &[SkuEntry],
    ) -> Result<Vec<SkuEntry>, EntitlementError> {
        let prices = self.prices.lock().unwrap_or_else(|e| e.into_inner());
        let fallback_to_catalog =
            matches!(mode, EntitlementsMode::AlwaysUnlocked | EntitlementsMode::SampleOnly);
        Ok(hydrate_catalog_prices(catalog, &prices, fallback_to_catalog))
    }

    fn current_entitlements(
        &self,
        mode: EntitlementsMode,
        catalog: &[SkuEntry],
    ) -> Result<EntitlementSnapshot, EntitlementError> {
        let guard = self.purchased.lock().unwrap_or_else(|e| e.into_inner());
        Ok(resolve_entitlements(mode, catalog, &guard))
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
        let mut guard = self.purchased.lock().unwrap_or_else(|e| e.into_inner());
        if !guard.iter().any(|s| s == sku_id) {
            guard.push(sku_id.to_owned());
        }
        Ok(resolve_entitlements(mode, catalog, &guard))
    }

    fn restore(
        &self,
        mode: EntitlementsMode,
        catalog: &[SkuEntry],
    ) -> Result<EntitlementSnapshot, EntitlementError> {
        self.current_entitlements(mode, catalog)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_catalog() -> Vec<SkuEntry> {
        vec![
            SkuEntry {
                id: String::from("org.example.app.legallas"),
                title: String::from("Legallas"),
                kind: SkuKind::Character,
                unlocks: vec![String::from("legallas")],
                price_label: Some(String::from("$99.99")),
            },
            SkuEntry {
                id: String::from("org.example.app.linken"),
                title: String::from("Linken"),
                kind: SkuKind::Character,
                unlocks: vec![String::from("linken")],
                price_label: Some(String::from("$99.99")),
            },
            SkuEntry {
                id: String::from("org.example.app.full_team"),
                title: String::from("Full Team"),
                kind: SkuKind::Bundle,
                unlocks: vec![String::from("legallas"), String::from("linken")],
                price_label: Some(String::from("$499.99")),
            },
        ]
    }

    #[test]
    fn resolves_always_unlocked_empty_catalog_sample_and_store_skus_cleanly() {
        let empty_oss = resolve_entitlements(EntitlementsMode::AlwaysUnlocked, &[], &[]);
        assert!(empty_oss.full_team);
        assert!(empty_oss.is_unlocked("legallas"));
        assert!(empty_oss.is_unlocked("magelin"));

        let catalog = sample_catalog();
        validate_catalog(&catalog).unwrap();

        let oss = resolve_entitlements(EntitlementsMode::AlwaysUnlocked, &catalog, &[]);
        assert!(oss.full_team);
        assert_eq!(oss.unlocked_slugs, vec!["legallas", "linken"]);
        assert!(oss.is_unlocked("magelin"));

        let sample = resolve_entitlements(EntitlementsMode::SampleOnly, &catalog, &[]);
        assert!(!sample.full_team);
        assert!(!sample.is_unlocked("legallas"));
        assert!(sample.unlocked_slugs.is_empty());

        let backend = MemoryEntitlementBackend::default();
        let one = backend
            .purchase(EntitlementsMode::StoreKit2, &catalog, "org.example.app.legallas")
            .unwrap();
        assert!(!one.full_team);
        assert!(one.is_unlocked("legallas"));
        assert!(!one.is_unlocked("linken"));

        let bundle = backend
            .purchase(EntitlementsMode::StoreKit2, &catalog, "org.example.app.full_team")
            .unwrap();
        assert!(bundle.full_team);
        assert_eq!(bundle.unlocked_slugs, vec!["legallas", "linken"]);
        assert!(bundle.is_unlocked("legallas"));
        assert!(bundle.is_unlocked("linken"));
        assert!(!bundle.is_unlocked("magelin"));

        assert!(matches!(
            backend.purchase(EntitlementsMode::StoreKit2, &catalog, "org.example.app.missing"),
            Err(EntitlementError::UnknownSku(_))
        ));

        let mut partial_catalog = catalog;
        partial_catalog.push(SkuEntry {
            id: String::from("org.example.app.webseidon"),
            title: String::from("Webseidon"),
            kind: SkuKind::Character,
            unlocks: vec![String::from("webseidon")],
            price_label: Some(String::from("$99.99")),
        });
        let partial_backend = MemoryEntitlementBackend::default();
        let partial_bundle = partial_backend
            .purchase(EntitlementsMode::StoreKit2, &partial_catalog, "org.example.app.full_team")
            .unwrap();
        assert!(!partial_bundle.full_team);
        assert!(!partial_bundle.is_unlocked("webseidon"));
        assert!(partial_bundle.is_unlocked("legallas"));
    }

    #[test]
    fn rejects_invalid_or_duplicate_catalog_entries() {
        let mut dup = sample_catalog();
        dup.push(dup[0].clone());
        assert!(matches!(validate_catalog(&dup), Err(EntitlementError::InvalidCatalog(_))));

        let bad_slug = vec![SkuEntry {
            id: String::from("org.example.bad"),
            title: String::from("Bad"),
            kind: SkuKind::Character,
            unlocks: vec![String::from("../bad")],
            price_label: None,
        }];
        assert!(matches!(validate_catalog(&bad_slug), Err(EntitlementError::InvalidCatalog(_))));
    }

    #[test]
    fn hydrates_localized_catalog_prices_with_and_without_fallback() {
        let catalog = sample_catalog();
        let mut prices = HashMap::new();
        prices.insert(String::from("org.example.app.legallas"), String::from("  €99,99  "));
        prices.insert(String::from("org.example.app.linken"), String::from("   "));

        let strict = hydrate_catalog_prices(&catalog, &prices, false);
        assert_eq!(strict[0].price_label.as_deref(), Some("€99,99"));
        assert_eq!(strict[1].price_label, None);
        assert_eq!(strict[2].price_label, None);

        let fallback = hydrate_catalog_prices(&catalog, &prices, true);
        assert_eq!(fallback[0].price_label.as_deref(), Some("€99,99"));
        assert_eq!(fallback[1].price_label.as_deref(), Some("$99.99"));
        assert_eq!(fallback[2].price_label.as_deref(), Some("$499.99"));

        let backend = MemoryEntitlementBackend::with_prices(Vec::new(), prices);
        let store_hydrated =
            backend.hydrate_catalog(EntitlementsMode::StoreKit2, &catalog).unwrap();
        assert_eq!(store_hydrated[0].price_label.as_deref(), Some("€99,99"));
        assert_eq!(store_hydrated[1].price_label, None);
        assert_eq!(store_hydrated[2].price_label, None);

        let sample_hydrated =
            backend.hydrate_catalog(EntitlementsMode::SampleOnly, &catalog).unwrap();
        assert_eq!(sample_hydrated[0].price_label.as_deref(), Some("€99,99"));
        assert_eq!(sample_hydrated[1].price_label.as_deref(), Some("$99.99"));
        assert_eq!(sample_hydrated[2].price_label.as_deref(), Some("$499.99"));
    }
}

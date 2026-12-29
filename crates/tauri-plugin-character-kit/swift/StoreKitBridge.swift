// SPDX-License-Identifier: Apache-2.0
// Native Apple (macOS/iOS) StoreKit 2 bridge for tauri-plugin-character-kit.
// Called exclusively from blocking worker threads via Rust spawn_blocking.

import Foundation
import StoreKit

private func allocCString(_ value: String) -> UnsafeMutablePointer<CChar>? {
  return strdup(value)
}

private func runBlocking(_ operation: @escaping @Sendable () async -> (Int32, String?, String?),
                         outJson: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?,
                         outErr: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?) -> Int32 {
  let semaphore = DispatchSemaphore(value: 0)
  var resultCode: Int32 = 3
  var resultJson: String?
  var resultErr: String?

  Task.detached {
    let outcome = await operation()
    resultCode = outcome.0
    resultJson = outcome.1
    resultErr = outcome.2
    semaphore.signal()
  }

  semaphore.wait()
  if let outJson = outJson {
    outJson.pointee = resultJson.flatMap { allocCString($0) }
  }
  if let outErr = outErr {
    outErr.pointee = resultErr.flatMap { allocCString($0) }
  }
  return resultCode
}

@available(macOS 12.0, iOS 15.0, *)
private enum TransactionUpdatesObserver {
  private static let observerTask: Task<Void, Never> = Task.detached(priority: .utility) {
    for await verification in Transaction.updates {
      if case .verified(let tx) = verification {
        await tx.finish()
      }
    }
  }

  static func ensureStarted() {
    _ = observerTask
  }
}

@available(macOS 12.0, iOS 15.0, *)
private func collectCurrentEntitlementsJson() async -> (Int32, String?, String?) {
  var productIds = Set<String>()
  for await verification in Transaction.currentEntitlements {
    if case .verified(let tx) = verification, tx.revocationDate == nil {
      productIds.insert(tx.productID)
    }
  }
  let sorted = productIds.sorted()
  guard let data = try? JSONEncoder().encode(sorted),
        let json = String(data: data, encoding: .utf8) else {
    return (3, nil, "Failed to serialize StoreKit 2 entitlements")
  }
  return (0, json, nil)
}

@_cdecl("ck_storekit2_start_observer")
public func ck_storekit2_start_observer() {
  if #available(macOS 12.0, iOS 15.0, *) {
    TransactionUpdatesObserver.ensureStarted()
  }
}

@_cdecl("ck_storekit2_product_prices")
public func ck_storekit2_product_prices(
  _ skusJsonPtr: UnsafePointer<CChar>?,
  _ outJson: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?,
  _ outErr: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?
) -> Int32 {
  guard #available(macOS 12.0, iOS 15.0, *) else {
    outErr?.pointee = allocCString("StoreKit 2 requires macOS 12.0 or iOS 15.0 or newer")
    return 3
  }
  TransactionUpdatesObserver.ensureStarted()
  guard let skusJsonPtr = skusJsonPtr,
        let rawData = String(cString: skusJsonPtr).data(using: .utf8),
        let decoded = try? JSONDecoder().decode([String].self, from: rawData) else {
    outErr?.pointee = allocCString("Invalid SKU list JSON")
    return 2
  }
  let skuIds = Set(
    decoded
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
  )
  guard !skuIds.isEmpty else {
    outJson?.pointee = allocCString("{}")
    return 0
  }

  return runBlocking({
    do {
      let products = try await Product.products(for: skuIds)
      var prices = [String: String]()
      for product in products {
        let display = product.displayPrice.trimmingCharacters(in: .whitespacesAndNewlines)
        if !display.isEmpty {
          prices[product.id] = display
        }
      }
      guard let data = try? JSONEncoder().encode(prices),
            let json = String(data: data, encoding: .utf8) else {
        return (3, nil, "Failed to serialize StoreKit 2 localized prices")
      }
      return (0, json, nil)
    } catch {
      return (3, nil, error.localizedDescription)
    }
  }, outJson: outJson, outErr: outErr)
}

@_cdecl("ck_storekit2_free_string")
public func ck_storekit2_free_string(_ ptr: UnsafeMutablePointer<CChar>?) {
  if let ptr = ptr {
    free(ptr)
  }
}

@_cdecl("ck_storekit2_current_entitlements")
public func ck_storekit2_current_entitlements(
  _ outJson: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?,
  _ outErr: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?
) -> Int32 {
  guard #available(macOS 12.0, iOS 15.0, *) else {
    outErr?.pointee = allocCString("StoreKit 2 requires macOS 12.0 or iOS 15.0 or newer")
    return 3
  }
  TransactionUpdatesObserver.ensureStarted()
  return runBlocking({ await collectCurrentEntitlementsJson() }, outJson: outJson, outErr: outErr)
}

@_cdecl("ck_storekit2_purchase")
public func ck_storekit2_purchase(
  _ skuPtr: UnsafePointer<CChar>?,
  _ outJson: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?,
  _ outErr: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?
) -> Int32 {
  guard #available(macOS 12.0, iOS 15.0, *) else {
    outErr?.pointee = allocCString("StoreKit 2 requires macOS 12.0 or iOS 15.0 or newer")
    return 3
  }
  TransactionUpdatesObserver.ensureStarted()
  guard let skuPtr = skuPtr else {
    outErr?.pointee = allocCString("Missing SKU identifier")
    return 2
  }
  let sku = String(cString: skuPtr).trimmingCharacters(in: .whitespacesAndNewlines)
  guard !sku.isEmpty else {
    outErr?.pointee = allocCString("Empty SKU identifier")
    return 2
  }

  return runBlocking({
    do {
      let products = try await Product.products(for: [sku])
      guard let product = products.first else {
        return (2, nil, "Product not found in App Store Connect: \(sku)")
      }
      let result = try await product.purchase()
      switch result {
      case .success(let verification):
        switch verification {
        case .verified(let tx):
          await tx.finish()
          return await collectCurrentEntitlementsJson()
        case .unverified(_, let error):
          return (3, nil, "App Store transaction verification failed: \(error.localizedDescription)")
        }
      case .userCancelled:
        return (1, nil, "Purchase was cancelled")
      case .pending:
        return (3, nil, "Purchase is pending approval")
      @unknown default:
        return (3, nil, "Unknown StoreKit 2 purchase result")
      }
    } catch {
      return (3, nil, error.localizedDescription)
    }
  }, outJson: outJson, outErr: outErr)
}

@_cdecl("ck_storekit2_restore")
public func ck_storekit2_restore(
  _ outJson: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?,
  _ outErr: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?
) -> Int32 {
  guard #available(macOS 12.0, iOS 15.0, *) else {
    outErr?.pointee = allocCString("StoreKit 2 requires macOS 12.0 or iOS 15.0 or newer")
    return 3
  }
  TransactionUpdatesObserver.ensureStarted()
  return runBlocking({
    do {
      try await AppStore.sync()
      return await collectCurrentEntitlementsJson()
    } catch {
      return (3, nil, error.localizedDescription)
    }
  }, outJson: outJson, outErr: outErr)
}

// swift-tools-version: 5.9
// SPDX-License-Identifier: Apache-2.0

import PackageDescription

let package = Package(
    name: "StoreKitBridge",
    platforms: [.macOS(.v12), .iOS(.v15)],
    products: [
        .library(name: "StoreKitBridge", type: .static, targets: ["StoreKitBridge"])
    ],
    targets: [
        .target(
            name: "StoreKitBridge",
            path: ".",
            sources: ["StoreKitBridge.swift"]
        )
    ]
)

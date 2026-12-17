// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Themes",
    platforms: [.macOS(.v15)],
    products: [
        .executable(name: "Themes", targets: ["Themes"]),
        .library(name: "ThemesKit", targets: ["ThemesKit"]),
    ],
    targets: [
        // The data layer: model, parsing, storage. No UI, so tests, a CLI or a later iPhone app sit on it unchanged.
        .target(name: "ThemesKit"),
        // The Mac app.
        .executableTarget(name: "Themes", dependencies: ["ThemesKit"]),
        .testTarget(name: "ThemesKitTests", dependencies: ["ThemesKit"], exclude: ["Parity", "Fixtures"]),
    ],
    swiftLanguageModes: [.v5]
)

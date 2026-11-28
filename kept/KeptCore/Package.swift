// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "KeptCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "KeptCore", targets: ["KeptCore"]),
    ],
    targets: [
        .target(name: "KeptCore"),
        .testTarget(name: "KeptCoreTests", dependencies: ["KeptCore"]),
    ]
)

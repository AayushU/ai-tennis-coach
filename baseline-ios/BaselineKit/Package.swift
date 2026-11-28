// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "BaselineKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "BaselineKit", targets: ["BaselineKit"]),
    ],
    targets: [
        .target(name: "BaselineKit"),
        .testTarget(name: "BaselineKitTests", dependencies: ["BaselineKit"]),
    ]
)

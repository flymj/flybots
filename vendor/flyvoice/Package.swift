// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "FlyVoice",
    platforms: [.iOS(.v17), .macOS(.v13)],
    products: [.library(name: "FlyVoice", targets: ["FlyVoice"])],
    targets: [
        .target(name: "FlyVoice"),
        .testTarget(name: "FlyVoiceTests", dependencies: ["FlyVoice"]),
    ]
)

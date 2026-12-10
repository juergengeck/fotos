// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "FotosRangeServerCore", platforms: [.macOS(.v13), .iOS(.v16)], targets: [
    .target(name: "FotosRangeServerCore", path: "ios", exclude: ["FotosRangeServerModule.swift", "FotosRangeServer.podspec"], sources: ["FotosRangeServerCore.swift"]),
    .testTarget(name: "FotosRangeServerCoreTests", dependencies: ["FotosRangeServerCore"], path: "Tests", exclude: [])
])

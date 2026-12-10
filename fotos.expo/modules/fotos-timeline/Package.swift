// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "FotosTimelineCore", platforms: [.macOS(.v12), .iOS(.v15)], targets: [
    .target(name: "FotosTimelineCore", path: "ios", exclude: ["FotosTimelineControl.swift", "FotosTimelineView.swift", "FotosTimelineModule.swift", "FotosTimeline.podspec"], sources: ["FotosTimelineGeometry.swift"]),
    .testTarget(name: "FotosTimelineCoreTests", dependencies: ["FotosTimelineCore"], path: "Tests", exclude: ["Host", "project.yml"])
])

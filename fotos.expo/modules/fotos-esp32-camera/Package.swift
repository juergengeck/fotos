// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "FotosEsp32CameraCore",
    platforms: [.macOS(.v13), .iOS(.v16)],
    targets: [
        .target(
            name: "FotosEsp32CameraCore",
            path: "ios",
            exclude: [
                "FotosEsp32CameraModule.swift",
                "FotosEsp32CameraView.swift",
                "FotosEsp32Camera.podspec",
            ],
            sources: [
                "FotosEsp32CameraCore.swift",
                "FotosEsp32StagingCache.swift",
            ]
        ),
        .testTarget(
            name: "FotosEsp32CameraCoreTests",
            dependencies: ["FotosEsp32CameraCore"],
            path: "Tests",
            exclude: []
        ),
    ]
)

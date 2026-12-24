// FotosEsp32CameraModule.swift
//
// Expo module exposing direct LAN QuicVC ME32 ESP32 camera discovery, streaming,
// live quality reconfiguration, and the zero-disk GPU FotosEsp32CameraView.

import ExpoModulesCore
import Foundation

public final class FotosEsp32CameraModule: Module {
    private let client = Esp32QuicVcClient()
    private let stagingCache = Esp32LiveStagingCache()
    private let frameEventLock = NSLock()
    private var frameCount: Int = 0
    private var lastFrameEventMs: Int64 = 0

    public func definition() -> ModuleDefinition {
        Name("FotosEsp32Camera")

        Events(
            "onEsp32CameraCapabilities",
            "onEsp32CameraFrame",
            "onEsp32CameraState",
            "onEsp32CameraStats",
            "onEsp32StagingCacheIndex"
        )

        OnCreate {
            self.wireClientCallbacks()
        }

        OnDestroy {
            self.client.stop(reason: "destroyed")
            Esp32LiveFrameSink.shared.clear()
        }

        AsyncFunction("discoverEsp32Cameras") { (timeoutMs: Int?, promise: Promise) in
            Esp32BonjourDiscovery.discover(timeoutMs: timeoutMs ?? 2200) { cameras in
                promise.resolve(cameras.map { $0.toDictionary() })
            }
        }

        AsyncFunction("startEsp32CameraStream") { (address: String, port: Int, localDeviceId: String, localPubkeyHex: String) -> Bool in
            self.frameEventLock.lock()
            self.frameCount = 0
            self.lastFrameEventMs = 0
            self.frameEventLock.unlock()
            Esp32LiveFrameSink.shared.clear()
            return self.client.start(
                address: address,
                port: port,
                localDeviceId: localDeviceId,
                localPubkeyHex: localPubkeyHex
            )
        }

        AsyncFunction("configureEsp32Camera") { (configJson: String) -> Bool in
            return self.client.sendConfig(configJson)
        }

        AsyncFunction("stopEsp32CameraStream") { () -> Bool in
            self.client.stop(reason: "stopped")
            Esp32LiveFrameSink.shared.clear()
            let index = self.stagingCache.markInactive()
            self.sendEvent("onEsp32StagingCacheIndex", index.toDictionary())
            return true
        }

        AsyncFunction("configureStagingCache") { (feedId: String, streamId: String, mode: String, maxBytes: Int, maxDurationMs: Double?) -> [String: Any] in
            let dur = maxDurationMs.map { Int64($0) }
            let index = self.stagingCache.configure(
                feedId: feedId,
                streamId: streamId,
                mode: mode,
                maxBytes: maxBytes,
                maxDurationMs: dur
            )
            self.sendEvent("onEsp32StagingCacheIndex", index.toDictionary())
            return index.toDictionary()
        }

        AsyncFunction("getStagingCacheIndex") { () -> [String: Any]? in
            return self.stagingCache.indexSnapshot()?.toDictionary()
        }

        AsyncFunction("discardStagingCache") { () -> Bool in
            self.stagingCache.discard()
            if let index = self.stagingCache.indexSnapshot() {
                self.sendEvent("onEsp32StagingCacheIndex", index.toDictionary())
            }
            return true
        }

        AsyncFunction("exportStagedStill") { (timestampMs: Double) throws -> [String: Any] in
            let asset = try self.stagingCache.extractStill(timestampMs: Int64(timestampMs))
            return asset.toDictionary()
        }

        AsyncFunction("exportStagedClip") { (startMs: Double?, endMs: Double?) throws -> [String: Any] in
            let asset = try self.stagingCache.exportClip(
                startMs: startMs.map { Int64($0) },
                endMs: endMs.map { Int64($0) }
            )
            return asset.toDictionary()
        }

        View(FotosEsp32CameraView.self) {
            Prop("objectFit") { (view: FotosEsp32CameraView, fit: String?) in
                view.setObjectFit(fit)
            }
        }
    }

    private func wireClientCallbacks() {
        client.onCapabilities = { [weak self] json in
            self?.sendEvent("onEsp32CameraCapabilities", [
                "json": json,
            ])
        }

        client.onJpegFrame = { [weak self] jpegData, sequence, timestampTicks in
            Esp32LiveFrameSink.shared.submitJpeg(jpegData)
            guard let self else { return }

            let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
            let cached = self.stagingCache.appendFrame(jpegData: jpegData, timestampMs: nowMs, sequence: sequence)

            self.frameEventLock.lock()
            self.frameCount += 1
            let shouldEmit = self.frameCount == 1 || (nowMs - self.lastFrameEventMs >= 1000)
            if shouldEmit {
                self.lastFrameEventMs = nowMs
            }
            self.frameEventLock.unlock()

            if shouldEmit {
                self.sendEvent("onEsp32CameraFrame", [
                    "uri": "native://esp32-surface",
                    "sequence": Int(sequence),
                    "timestampTicks": Double(timestampTicks),
                    "bytes": jpegData.count,
                ])
                if cached, let index = self.stagingCache.indexSnapshot() {
                    self.sendEvent("onEsp32StagingCacheIndex", index.toDictionary())
                }
            }
        }

        client.onState = { [weak self] state, address, port, reason, error in
            var payload: [String: Any] = ["state": state]
            if let address { payload["address"] = address }
            if let port { payload["port"] = port }
            if let reason { payload["reason"] = reason }
            if let error { payload["error"] = error }
            self?.sendEvent("onEsp32CameraState", payload)
        }

        client.onStats = { [weak self] stats in
            self?.sendEvent("onEsp32CameraStats", [
                "completedFrames": stats.completedFrames,
                "incompleteFrames": stats.incompleteFrames,
                "frameLossRatio": stats.frameLossRatio,
            ])
        }
    }
}

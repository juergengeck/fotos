// FotosEsp32StagingCache.swift
//
// Bounded native staging cache & still/clip/whole exporter for active live
// ESP32 QuicVC MJPEG streams.
//
// Design invariants (Fotos App Book T10):
// - Frame bytes stay in native local temp storage (off the JS bridge, off CHUM).
// - FIFO eviction strictly enforces configured `maxBytes` and `maxDurationMs`.
// - Stopping a stream marks the cache inactive while retaining frames on disk
//   until the user ingests (still, trimmed clip, or whole) or discards it.

import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import CryptoKit
import Foundation
import ImageIO

public enum Esp32StagingCacheError: Error, LocalizedError {
    case cacheEmpty
    case invalidClipRange
    case noFramesInRange
    case decodeFailed
    case writerFailed(String)

    public var errorDescription: String? {
        switch self {
        case .cacheEmpty:
            return "Live staging cache is empty."
        case .invalidClipRange:
            return "Clip end timestamp must be after start timestamp."
        case .noFramesInRange:
            return "No cached frames fall within the selected time range."
        case .decodeFailed:
            return "Could not decode cached JPEG frames for export."
        case .writerFailed(let detail):
            return "Could not write exported clip: \(detail)"
        }
    }
}

public struct Esp32CachedFrame: Sendable {
    public let frameId: String
    public let timestampMs: Int64
    public let sequence: UInt32
    public let byteSize: Int
    public let fileURL: URL
}

public struct Esp32StagingSegmentSummary: Sendable, Equatable {
    public let segmentId: String
    public let startMs: Int64
    public let endMs: Int64
    public let byteSize: Int
    public let keyframeCount: Int

    public func toDictionary() -> [String: Any] {
        return [
            "segmentId": segmentId,
            "startMs": Double(startMs),
            "endMs": Double(endMs),
            "byteSize": byteSize,
            "mediaKind": "mjpeg",
            "keyframeCount": keyframeCount,
        ]
    }
}

public struct Esp32StagingCacheIndexSnapshot: Sendable {
    public let feedId: String
    public let streamId: String
    public let mode: String
    public let active: Bool
    public let cacheStartMs: Int64?
    public let cacheEndMs: Int64?
    public let totalBytes: Int
    public let budgetBytes: Int
    public let segments: [Esp32StagingSegmentSummary]

    public func toDictionary() -> [String: Any] {
        var dict: [String: Any] = [
            "feedId": feedId,
            "streamId": streamId,
            "mode": mode,
            "active": active,
            "totalBytes": totalBytes,
            "budgetBytes": budgetBytes,
            "segments": segments.map { $0.toDictionary() },
        ]
        if let cacheStartMs {
            dict["cacheStartMs"] = Double(cacheStartMs)
        }
        if let cacheEndMs {
            dict["cacheEndMs"] = Double(cacheEndMs)
        }
        return dict
    }
}

public struct Esp32ExportedAsset: Sendable {
    public let fileURL: URL
    public let contentHash: String
    public let mime: String
    public let byteSize: Int
    public let capturedAtMs: Int64
    public let durationMs: Int64?
    public let width: Int?
    public let height: Int?
    public let thumbnailURL: URL?
    public let thumbnailHash: String?
    public let thumbnailByteSize: Int?

    public func toDictionary() -> [String: Any] {
        var dict: [String: Any] = [
            "filePath": fileURL.path,
            "fileUri": fileURL.absoluteString,
            "contentHash": contentHash,
            "mime": mime,
            "byteSize": byteSize,
            "capturedAtMs": Double(capturedAtMs),
        ]
        if let durationMs { dict["durationMs"] = Double(durationMs) }
        if let width { dict["width"] = width }
        if let height { dict["height"] = height }
        if let thumbnailURL {
            dict["thumbnailPath"] = thumbnailURL.path
            dict["thumbnailUri"] = thumbnailURL.absoluteString
        }
        if let thumbnailHash { dict["thumbnailHash"] = thumbnailHash }
        if let thumbnailByteSize { dict["thumbnailByteSize"] = thumbnailByteSize }
        return dict
    }
}

public final class Esp32LiveStagingCache {
    private static let segmentBucketMs: Int64 = 5_000

    private let lock = NSLock()
    private let baseDirectory: URL
    private let fileManager = FileManager.default

    private var feedId: String = ""
    private var streamId: String = ""
    private var mode: String = "off"
    private var active: Bool = false
    private var maxBytes: Int = 0
    private var maxDurationMs: Int64?
    private var frames: [Esp32CachedFrame] = []
    private var totalBytes: Int = 0
    private var sessionDirectory: URL?

    public init(baseDirectory: URL? = nil) {
        self.baseDirectory = baseDirectory
            ?? FileManager.default.temporaryDirectory.appendingPathComponent("fotos-live-staging", isDirectory: true)
    }

    public func configure(
        feedId: String,
        streamId: String,
        mode: String,
        maxBytes: Int,
        maxDurationMs: Int64? = nil
    ) -> Esp32StagingCacheIndexSnapshot {
        lock.lock()
        defer { lock.unlock() }

        let sanitizedMode = (mode == "ring" || mode == "session") ? mode : "off"
        let effectiveMaxBytes = max(0, maxBytes)
        let effectiveMaxDuration = (sanitizedMode == "ring" && (maxDurationMs ?? 0) > 0) ? maxDurationMs : nil

        let feedChanged = self.feedId != feedId || self.streamId != streamId
        if feedChanged {
            clearFramesLocked()
            self.feedId = feedId
            self.streamId = streamId
            self.sessionDirectory = makeSessionDirectoryLocked(feedId: feedId)
        }

        self.mode = sanitizedMode
        self.maxBytes = effectiveMaxBytes
        self.maxDurationMs = effectiveMaxDuration
        self.active = sanitizedMode != "off" && effectiveMaxBytes > 0

        if !self.active && sanitizedMode == "off" {
            clearFramesLocked()
        } else {
            evictLocked(referenceNowMs: frames.last?.timestampMs)
        }

        return buildIndexLocked()
    }

    @discardableResult
    public func appendFrame(jpegData: Data, timestampMs: Int64, sequence: UInt32) -> Bool {
        lock.lock()
        defer { lock.unlock() }

        guard active, mode != "off", maxBytes > 0, !jpegData.isEmpty else {
            return false
        }
        guard jpegData.count <= maxBytes else {
            return false
        }
        let dir: URL
        if let existing = sessionDirectory {
            dir = existing
        } else {
            dir = makeSessionDirectoryLocked(feedId: feedId.isEmpty ? "default" : feedId)
            sessionDirectory = dir
        }

        let frameId = "\(timestampMs)-\(sequence)"
        let fileURL = dir.appendingPathComponent("\(frameId).jpg")
        do {
            try jpegData.write(to: fileURL, options: .atomic)
        } catch {
            return false
        }

        let frame = Esp32CachedFrame(
            frameId: frameId,
            timestampMs: timestampMs,
            sequence: sequence,
            byteSize: jpegData.count,
            fileURL: fileURL
        )
        frames.append(frame)
        totalBytes += jpegData.count
        evictLocked(referenceNowMs: timestampMs)
        return true
    }

    public func markInactive() -> Esp32StagingCacheIndexSnapshot {
        lock.lock()
        defer { lock.unlock() }
        active = false
        return buildIndexLocked()
    }

    public func indexSnapshot() -> Esp32StagingCacheIndexSnapshot? {
        lock.lock()
        defer { lock.unlock() }
        guard !feedId.isEmpty else { return nil }
        return buildIndexLocked()
    }

    public func discard() {
        lock.lock()
        defer { lock.unlock() }
        active = false
        mode = "off"
        clearFramesLocked()
    }

    public func extractStill(timestampMs: Int64) throws -> Esp32ExportedAsset {
        let selected: Esp32CachedFrame = try lock.withLock {
            guard !frames.isEmpty else { throw Esp32StagingCacheError.cacheEmpty }
            return closestFrameLocked(to: timestampMs)
        }

        let exportDir = baseDirectory.appendingPathComponent("exports", isDirectory: true)
        try fileManager.createDirectory(at: exportDir, withIntermediateDirectories: true)
        let exportURL = exportDir.appendingPathComponent("still-\(selected.timestampMs)-\(UUID().uuidString.prefix(8)).jpg")
        let data = try Data(contentsOf: selected.fileURL)
        try data.write(to: exportURL, options: .atomic)

        let hash = Self.sha256Hex(data)
        let dims = Self.jpegDimensions(data)
        return Esp32ExportedAsset(
            fileURL: exportURL,
            contentHash: hash,
            mime: "image/jpeg",
            byteSize: data.count,
            capturedAtMs: selected.timestampMs,
            durationMs: nil,
            width: dims?.width,
            height: dims?.height,
            thumbnailURL: nil,
            thumbnailHash: nil,
            thumbnailByteSize: nil
        )
    }

    public func exportClip(startMs: Int64?, endMs: Int64?) throws -> Esp32ExportedAsset {
        let selectedFrames: [Esp32CachedFrame] = try lock.withLock {
            guard !frames.isEmpty else { throw Esp32StagingCacheError.cacheEmpty }
            let firstMs = frames.first!.timestampMs
            let lastMs = frames.last!.timestampMs
            let fromMs = max(firstMs, startMs ?? firstMs)
            let toMs = min(lastMs, endMs ?? lastMs)
            if startMs != nil && endMs != nil && endMs! <= startMs! {
                throw Esp32StagingCacheError.invalidClipRange
            }
            let slice = frames.filter { $0.timestampMs >= fromMs && $0.timestampMs <= toMs }
            guard !slice.isEmpty else { throw Esp32StagingCacheError.noFramesInRange }
            return slice
        }

        let firstData = try Data(contentsOf: selectedFrames[0].fileURL)
        guard let firstImage = Self.decodeCGImage(firstData) else {
            throw Esp32StagingCacheError.decodeFailed
        }
        let width = max(16, (firstImage.width / 2) * 2)
        let height = max(16, (firstImage.height / 2) * 2)

        let exportDir = baseDirectory.appendingPathComponent("exports", isDirectory: true)
        try fileManager.createDirectory(at: exportDir, withIntermediateDirectories: true)
        let suffix = "\(selectedFrames[0].timestampMs)-\(UUID().uuidString.prefix(8))"
        let thumbURL = exportDir.appendingPathComponent("thumb-\(suffix).jpg")
        try firstData.write(to: thumbURL, options: .atomic)
        let thumbHash = Self.sha256Hex(firstData)

        let mp4URL = exportDir.appendingPathComponent("clip-\(suffix).mp4")
        if fileManager.fileExists(atPath: mp4URL.path) {
            try? fileManager.removeItem(at: mp4URL)
        }

        let writer = try AVAssetWriter(outputURL: mp4URL, fileType: .mp4)
        let videoSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
        ]
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
        input.expectsMediaDataInRealTime = false

        let pixelAttributes: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: width,
            kCVPixelBufferHeightKey as String: height,
        ]
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: input,
            sourcePixelBufferAttributes: pixelAttributes
        )
        guard writer.canAdd(input) else {
            throw Esp32StagingCacheError.writerFailed("AVAssetWriter rejected video input.")
        }
        writer.add(input)

        guard writer.startWriting() else {
            throw Esp32StagingCacheError.writerFailed(writer.error?.localizedDescription ?? "startWriting failed")
        }
        writer.startSession(atSourceTime: .zero)

        let baseMs = selectedFrames[0].timestampMs
        var lastPtsMs: Int64 = -1
        for (idx, frame) in selectedFrames.enumerated() {
            let data = idx == 0 ? firstData : (try? Data(contentsOf: frame.fileURL))
            guard let data, let cgImage = Self.decodeCGImage(data),
                  let buffer = Self.makePixelBuffer(from: cgImage, width: width, height: height, pool: adaptor.pixelBufferPool)
            else {
                continue
            }

            while !input.isReadyForMoreMediaData {
                Thread.sleep(forTimeInterval: 0.002)
            }
            var relMs = max(0, frame.timestampMs - baseMs)
            if relMs <= lastPtsMs {
                relMs = lastPtsMs + 33
            }
            lastPtsMs = relMs
            let pts = CMTime(value: relMs, timescale: 1000)
            adaptor.append(buffer, withPresentationTime: pts)
        }

        input.markAsFinished()
        let semaphore = DispatchSemaphore(value: 0)
        writer.finishWriting {
            semaphore.signal()
        }
        semaphore.wait()

        guard writer.status == .completed else {
            throw Esp32StagingCacheError.writerFailed(writer.error?.localizedDescription ?? "finishWriting failed")
        }

        let mp4Data = try Data(contentsOf: mp4URL)
        let mp4Hash = Self.sha256Hex(mp4Data)
        let rawDuration = selectedFrames.last!.timestampMs - selectedFrames.first!.timestampMs
        let durationMs = max(rawDuration, Int64(max(1, selectedFrames.count) * 100))

        return Esp32ExportedAsset(
            fileURL: mp4URL,
            contentHash: mp4Hash,
            mime: "video/mp4",
            byteSize: mp4Data.count,
            capturedAtMs: selectedFrames[0].timestampMs,
            durationMs: durationMs,
            width: width,
            height: height,
            thumbnailURL: thumbURL,
            thumbnailHash: thumbHash,
            thumbnailByteSize: firstData.count
        )
    }

    // MARK: - Internal helpers

    private func makeSessionDirectoryLocked(feedId: String) -> URL {
        let safe = feedId.replacingOccurrences(of: "[^a-zA-Z0-9_-]", with: "_", options: .regularExpression)
        let dir = baseDirectory.appendingPathComponent(safe.isEmpty ? "default" : safe, isDirectory: true)
        try? fileManager.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func clearFramesLocked() {
        for frame in frames {
            try? fileManager.removeItem(at: frame.fileURL)
        }
        frames.removeAll(keepingCapacity: false)
        totalBytes = 0
    }

    private func evictLocked(referenceNowMs: Int64?) {
        if let maxDurationMs, maxDurationMs > 0, let latestMs = referenceNowMs {
            let cutoffMs = latestMs - maxDurationMs
            while let oldest = frames.first, oldest.timestampMs < cutoffMs {
                frames.removeFirst()
                totalBytes = max(0, totalBytes - oldest.byteSize)
                try? fileManager.removeItem(at: oldest.fileURL)
            }
        }
        while totalBytes > maxBytes, let oldest = frames.first {
            frames.removeFirst()
            totalBytes = max(0, totalBytes - oldest.byteSize)
            try? fileManager.removeItem(at: oldest.fileURL)
        }
    }

    private func closestFrameLocked(to timestampMs: Int64) -> Esp32CachedFrame {
        var best = frames[0]
        var bestDist = abs(best.timestampMs - timestampMs)
        for frame in frames.dropFirst() {
            let dist = abs(frame.timestampMs - timestampMs)
            if dist < bestDist {
                best = frame
                bestDist = dist
            }
        }
        return best
    }

    private func buildIndexLocked() -> Esp32StagingCacheIndexSnapshot {
        var segments: [Esp32StagingSegmentSummary] = []
        if !frames.isEmpty {
            var bucketStart = frames[0].timestampMs
            var bucketEnd = frames[0].timestampMs
            var bucketBytes = 0
            var bucketCount = 0
            var bucketIdx = 0

            for frame in frames {
                if frame.timestampMs - bucketStart >= Self.segmentBucketMs && bucketCount > 0 {
                    segments.append(Esp32StagingSegmentSummary(
                        segmentId: "seg-\(bucketIdx)-\(bucketStart)",
                        startMs: bucketStart,
                        endMs: max(bucketEnd, bucketStart + 1),
                        byteSize: bucketBytes,
                        keyframeCount: bucketCount
                    ))
                    bucketIdx += 1
                    bucketStart = frame.timestampMs
                    bucketEnd = frame.timestampMs
                    bucketBytes = 0
                    bucketCount = 0
                }
                bucketEnd = max(bucketEnd, frame.timestampMs)
                bucketBytes += frame.byteSize
                bucketCount += 1
            }

            if bucketCount > 0 {
                segments.append(Esp32StagingSegmentSummary(
                    segmentId: "seg-\(bucketIdx)-\(bucketStart)",
                    startMs: bucketStart,
                    endMs: max(bucketEnd, bucketStart + 1),
                    byteSize: bucketBytes,
                    keyframeCount: bucketCount
                ))
            }
        }

        return Esp32StagingCacheIndexSnapshot(
            feedId: feedId,
            streamId: streamId,
            mode: mode,
            active: active,
            cacheStartMs: frames.first?.timestampMs,
            cacheEndMs: frames.last?.timestampMs,
            totalBytes: totalBytes,
            budgetBytes: maxBytes,
            segments: segments
        )
    }

    private static func sha256Hex(_ data: Data) -> String {
        let digest = SHA256.hash(data: data)
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    private static func decodeCGImage(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }

    private static func jpegDimensions(_ data: Data) -> (width: Int, height: Int)? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int,
              let h = props[kCGImagePropertyPixelHeight] as? Int
        else {
            return nil
        }
        return (w, h)
    }

    private static func makePixelBuffer(
        from image: CGImage,
        width: Int,
        height: Int,
        pool: CVPixelBufferPool?
    ) -> CVPixelBuffer? {
        var pixelBuffer: CVPixelBuffer?
        if let pool {
            CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pixelBuffer)
        }
        if pixelBuffer == nil {
            let attrs: [CFString: Any] = [
                kCVPixelBufferCGImageCompatibilityKey: true,
                kCVPixelBufferCGBitmapContextCompatibilityKey: true,
            ]
            CVPixelBufferCreate(
                nil,
                width,
                height,
                kCVPixelFormatType_32BGRA,
                attrs as CFDictionary,
                &pixelBuffer
            )
        }
        guard let buffer = pixelBuffer else { return nil }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        guard let ctx = CGContext(
            data: base,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else {
            return nil
        }
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return buffer
    }
}

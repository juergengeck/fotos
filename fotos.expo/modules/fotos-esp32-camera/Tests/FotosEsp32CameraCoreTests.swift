import CoreGraphics
import Darwin
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import FotosEsp32CameraCore

final class FotosEsp32CameraCoreTests: XCTestCase {
    private func makeMe32Packet(
        frameType: UInt8,
        codecId: UInt8,
        sequence: UInt32,
        timestampTicks: UInt64,
        payload: Data
    ) -> Data {
        var me32 = Data(count: 32)
        me32[0] = 0x4D
        me32[1] = 0x45
        me32[2] = 0x33
        me32[3] = 0x32
        me32[4] = 1
        me32[5] = frameType
        me32[6] = codecId
        me32[7] = 0
        me32[12] = UInt8((sequence >> 24) & 0xFF)
        me32[13] = UInt8((sequence >> 16) & 0xFF)
        me32[14] = UInt8((sequence >> 8) & 0xFF)
        me32[15] = UInt8(sequence & 0xFF)
        for shift in 0..<8 {
            me32[16 + shift] = UInt8((timestampTicks >> ((7 - shift) * 8)) & 0xFF)
        }
        let payloadLen = UInt32(payload.count)
        me32[28] = UInt8((payloadLen >> 24) & 0xFF)
        me32[29] = UInt8((payloadLen >> 16) & 0xFF)
        me32[30] = UInt8((payloadLen >> 8) & 0xFF)
        me32[31] = UInt8(payloadLen & 0xFF)
        me32.append(payload)
        return me32
    }

    private func wrapQuicVcFragment(
        dcid: Data,
        scid: Data,
        packetNum: UInt8,
        streamId: UInt8,
        msgId: UInt32,
        chunkIndex: UInt16,
        chunkCount: UInt16,
        chunk: Data
    ) -> Data {
        var pkt = Esp32QuicVcWire.buildQuicVcHeader(
            packetType: 0x02,
            dcid: dcid,
            scid: scid,
            packetNum: packetNum
        )
        let fragLen = 9 + chunk.count
        pkt.append(0x09)
        pkt.append(UInt8((fragLen >> 8) & 0xFF))
        pkt.append(UInt8(fragLen & 0xFF))
        pkt.append(streamId)
        pkt.append(UInt8((msgId >> 24) & 0xFF))
        pkt.append(UInt8((msgId >> 16) & 0xFF))
        pkt.append(UInt8((msgId >> 8) & 0xFF))
        pkt.append(UInt8(msgId & 0xFF))
        pkt.append(UInt8((chunkIndex >> 8) & 0xFF))
        pkt.append(UInt8(chunkIndex & 0xFF))
        pkt.append(UInt8((chunkCount >> 8) & 0xFF))
        pkt.append(UInt8(chunkCount & 0xFF))
        pkt.append(chunk)
        return pkt
    }

    func testDiscoveryClassifierMatchesEsp32ServicesOnly() {
        XCTAssertTrue(Esp32CameraDiscoveryClassifier.isEsp32CameraService(
            serviceName: "living-room",
            deviceType: "esp32-cam",
            capabilities: ""
        ))
        XCTAssertTrue(Esp32CameraDiscoveryClassifier.isEsp32CameraService(
            serviceName: "node-1",
            deviceType: "",
            capabilities: "quicvc,media.esp32"
        ))
        XCTAssertTrue(Esp32CameraDiscoveryClassifier.isEsp32CameraService(
            serviceName: "esp32cam-3c8a1fd45834",
            deviceType: "",
            capabilities: ""
        ))
        XCTAssertFalse(Esp32CameraDiscoveryClassifier.isEsp32CameraService(
            serviceName: "fire-tv",
            deviceType: "firetv",
            capabilities: "quicvc,webrtc"
        ))
    }

    func testBuildCameraConfigAndVcInitWireFormat() {
        let dcid = Data([1, 2, 3, 4, 5, 6, 7, 8])
        let scid = Data([9, 10, 11, 12, 13, 14, 15, 16])

        let vcInit = Esp32QuicVcWire.buildVcInitPacket(
            dcid: dcid,
            scid: scid,
            packetNum: 0,
            challengeHex: String(repeating: "ab", count: 16),
            localDeviceId: "fotos-expo-test",
            localPubkeyHex: String(repeating: "00", count: 32)
        )
        XCTAssertEqual(vcInit[0], 0x80)
        XCTAssertEqual(vcInit[24], 0x10)
        let jsonLen = (Int(vcInit[25]) << 8) | Int(vcInit[26])
        let jsonData = vcInit.subdata(in: 27..<(27 + jsonLen))
        let parsed = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any]
        XCTAssertEqual(parsed?["challenge"] as? String, String(repeating: "ab", count: 16))

        let cfgJson = "{\"frameSize\":\"HD\",\"fps\":12,\"jpegQuality\":14}"
        let cfgPkt = Esp32QuicVcWire.buildCameraConfigPacket(
            configJson: cfgJson,
            dcid: dcid,
            scid: scid,
            packetNum: 3,
            msgId: 7
        )
        XCTAssertEqual(cfgPkt[0], 0x82)
        XCTAssertEqual(cfgPkt[24], 0x09)
        XCTAssertEqual(cfgPkt[27], 24) // CONTROL stream
        XCTAssertEqual(cfgPkt[36], 0x4D) // 'M'
        XCTAssertEqual(cfgPkt[37], 0x45) // 'E'
        XCTAssertEqual(cfgPkt[38], 0x33) // '3'
        XCTAssertEqual(cfgPkt[39], 0x32) // '2'
        XCTAssertEqual(cfgPkt[41], 8) // CAMERA_CONFIG
    }

    func testReassemblerHandlesCapabilitiesAndOutOfOrderFragmentedJpeg() {
        let reassembler = Esp32QuicVcReassembler(maxPending: 12, expiryMs: 2500, statsIntervalMs: 1500)
        let dcid = Data(repeating: 0x11, count: 8)
        let scid = Data(repeating: 0x22, count: 8)

        // 1. Handshake packet (0x01)
        let hs = Esp32QuicVcWire.buildQuicVcHeader(packetType: 0x01, dcid: dcid, scid: scid, packetNum: 1)
        XCTAssertEqual(reassembler.processDatagram(hs, nowMs: 1000), [.connected])

        // 2. Single-chunk CAPABILITIES JSON on stream 24
        let capsJson = "{\"sensor\":\"OV5640\",\"psramBytes\":4194304}"
        let capsMe32 = makeMe32Packet(
            frameType: 5,
            codecId: 0,
            sequence: 1,
            timestampTicks: 100,
            payload: Data(capsJson.utf8)
        )
        let capsPkt = wrapQuicVcFragment(
            dcid: dcid,
            scid: scid,
            packetNum: 2,
            streamId: 24,
            msgId: 10,
            chunkIndex: 0,
            chunkCount: 1,
            chunk: capsMe32
        )
        XCTAssertEqual(
            reassembler.processDatagram(capsPkt, nowMs: 1100),
            [.message(.capabilities(json: capsJson))]
        )

        // 3. Multi-chunk JPEG frame on stream 36 delivered out of order
        let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x01, 0x02, 0x03, 0x04, 0xFF, 0xD9])
        let vidMe32 = makeMe32Packet(
            frameType: 2,
            codecId: 3,
            sequence: 42,
            timestampTicks: 99999,
            payload: jpeg
        )
        let split = vidMe32.count / 2
        let part0 = vidMe32.subdata(in: 0..<split)
        let part1 = vidMe32.subdata(in: split..<vidMe32.count)

        let pkt1 = wrapQuicVcFragment(
            dcid: dcid,
            scid: scid,
            packetNum: 3,
            streamId: 36,
            msgId: 20,
            chunkIndex: 1,
            chunkCount: 2,
            chunk: part1
        )
        XCTAssertTrue(reassembler.processDatagram(pkt1, nowMs: 1200).isEmpty)

        let pkt0 = wrapQuicVcFragment(
            dcid: dcid,
            scid: scid,
            packetNum: 4,
            streamId: 36,
            msgId: 20,
            chunkIndex: 0,
            chunkCount: 2,
            chunk: part0
        )
        let assembled = reassembler.processDatagram(pkt0, nowMs: 1210)
        XCTAssertEqual(assembled, [.message(.jpegFrame(data: jpeg, sequence: 42, timestampTicks: 99999))])
    }

    func testReassemblerTracksIncompleteFramesAndEmitsLossStats() {
        let reassembler = Esp32QuicVcReassembler(maxPending: 2, expiryMs: 500, statsIntervalMs: 1000)
        let dcid = Data(repeating: 0x01, count: 8)
        let scid = Data(repeating: 0x02, count: 8)
        reassembler.resetAll(nowMs: 1000)

        // Inject 3 incomplete multi-chunk frames to force expiry + stats emission
        var emittedStats: [Esp32CameraStats] = []
        for msgId: UInt32 in 1...3 {
            let partial = wrapQuicVcFragment(
                dcid: dcid,
                scid: scid,
                packetNum: UInt8(msgId),
                streamId: 36,
                msgId: msgId,
                chunkIndex: 0,
                chunkCount: 3,
                chunk: Data(repeating: 0xAA, count: 20)
            )
            let events = reassembler.processDatagram(partial, nowMs: 1000 + Int64(msgId) * 600)
            for event in events {
                if case .stats(let stats) = event {
                    emittedStats.append(stats)
                }
            }
        }
        let lastStats = try? XCTUnwrap(emittedStats.last)
        XCTAssertNotNil(lastStats)
        XCTAssertGreaterThanOrEqual(lastStats?.incompleteFrames ?? 0, 1)
        XCTAssertEqual(lastStats?.frameLossRatio ?? 0, 1.0, accuracy: 0.001)
    }

    func testLoopbackUdpHandshakeCapabilitiesAndJpegFrameDelivery() throws {
        // Bind a mock ESP32-CAM UDP responder on 127.0.0.1:0
        let serverFd = Darwin.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        XCTAssertGreaterThanOrEqual(serverFd, 0)
        defer { Darwin.close(serverFd) }

        var bindAddr = sockaddr_in()
        bindAddr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        bindAddr.sin_family = sa_family_t(AF_INET)
        bindAddr.sin_port = 0
        bindAddr.sin_addr.s_addr = inet_addr("127.0.0.1")

        let bindOk = withUnsafePointer(to: &bindAddr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                Darwin.bind(serverFd, saPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        XCTAssertEqual(bindOk, 0)

        var boundAddr = sockaddr_in()
        var boundLen = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &boundAddr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                Darwin.getsockname(serverFd, saPtr, &boundLen)
            }
        }
        let serverPort = Int(UInt16(bigEndian: boundAddr.sin_port))
        XCTAssertGreaterThan(serverPort, 0)

        let connectedExp = expectation(description: "connected")
        let capsExp = expectation(description: "capabilities")
        let frameExp = expectation(description: "jpegFrame")
        let expectedJpeg = Data([0xFF, 0xD8, 0xFF, 0xDB, 0x10, 0x20, 0x30, 0xFF, 0xD9])
        let expectedCaps = "{\"sensor\":\"OV5640\",\"psramBytes\":4194304}"

        let serverThread = Thread {
            var buf = [UInt8](repeating: 0, count: 2048)
            var peer = sockaddr_in()
            var peerLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let n = buf.withUnsafeMutableBytes { rawBuf -> Int in
                withUnsafeMutablePointer(to: &peer) { ptr in
                    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                        Darwin.recvfrom(serverFd, rawBuf.baseAddress, rawBuf.count, 0, saPtr, &peerLen)
                    }
                }
            }
            guard n > 0 else { return }

            let dcid = Data(repeating: 0x33, count: 8)
            let scid = Data(repeating: 0x44, count: 8)

            func send(_ data: Data) {
                _ = data.withUnsafeBytes { rawBuf in
                    withUnsafePointer(to: &peer) { ptr in
                        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                            Darwin.sendto(serverFd, rawBuf.baseAddress, rawBuf.count, 0, saPtr, peerLen)
                        }
                    }
                }
            }

            // Send VC_RESPONSE (0x01)
            send(Esp32QuicVcWire.buildQuicVcHeader(packetType: 0x01, dcid: dcid, scid: scid, packetNum: 1))

            // Send CAPABILITIES
            let capsMe32 = self.makeMe32Packet(
                frameType: 5,
                codecId: 0,
                sequence: 1,
                timestampTicks: 10,
                payload: Data(expectedCaps.utf8)
            )
            send(self.wrapQuicVcFragment(
                dcid: dcid,
                scid: scid,
                packetNum: 2,
                streamId: 24,
                msgId: 1,
                chunkIndex: 0,
                chunkCount: 1,
                chunk: capsMe32
            ))

            // Send 2-fragment JPEG frame
            let vidMe32 = self.makeMe32Packet(
                frameType: 2,
                codecId: 4,
                sequence: 7,
                timestampTicks: 555,
                payload: expectedJpeg
            )
            let mid = vidMe32.count / 2
            send(self.wrapQuicVcFragment(
                dcid: dcid,
                scid: scid,
                packetNum: 3,
                streamId: 36,
                msgId: 2,
                chunkIndex: 0,
                chunkCount: 2,
                chunk: vidMe32.subdata(in: 0..<mid)
            ))
            send(self.wrapQuicVcFragment(
                dcid: dcid,
                scid: scid,
                packetNum: 4,
                streamId: 36,
                msgId: 2,
                chunkIndex: 1,
                chunkCount: 2,
                chunk: vidMe32.subdata(in: mid..<vidMe32.count)
            ))
        }
        serverThread.start()

        let client = Esp32QuicVcClient()
        defer { client.stop(reason: "test-done") }

        client.onState = { state, _, _, _, _ in
            if state == "connected" {
                connectedExp.fulfill()
            }
        }
        client.onCapabilities = { json in
            XCTAssertEqual(json, expectedCaps)
            capsExp.fulfill()
        }
        client.onJpegFrame = { data, seq, ts in
            XCTAssertEqual(data, expectedJpeg)
            XCTAssertEqual(seq, 7)
            XCTAssertEqual(ts, 555)
            frameExp.fulfill()
        }

        XCTAssertTrue(client.start(
            address: "127.0.0.1",
            port: serverPort,
            localDeviceId: "fotos-expo-loopback",
            localPubkeyHex: String(repeating: "11", count: 32)
        ))

        wait(for: [connectedExp, capsExp, frameExp], timeout: 3.0)
    }

    private func makeSyntheticJpeg(width: Int, height: Int, red: CGFloat) -> Data {
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        ctx.setFillColor(red: red, green: 0.3, blue: 0.6, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let cgImage = ctx.makeImage()!
        let out = NSMutableData()
        let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, cgImage, nil)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
        return out as Data
    }

    func testStagingCacheEnforcesFifoRingBudgetAndExportsStillClipAndWhole() throws {
        let tmpDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("fotos-staging-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }

        let cache = Esp32LiveStagingCache(baseDirectory: tmpDir)
        let jpeg1 = makeSyntheticJpeg(width: 64, height: 48, red: 0.2)
        let jpeg2 = makeSyntheticJpeg(width: 64, height: 48, red: 0.5)
        let jpeg3 = makeSyntheticJpeg(width: 64, height: 48, red: 0.8)
        let jpeg4 = makeSyntheticJpeg(width: 64, height: 48, red: 1.0)

        // Allow room for ~3 frames (byte cap) and 10s ring window.
        let byteCap = jpeg1.count + jpeg2.count + jpeg3.count + 256
        _ = cache.configure(
            feedId: "esp32:cam-1",
            streamId: "stream:esp32:cam-1",
            mode: "ring",
            maxBytes: byteCap,
            maxDurationMs: 10_000
        )

        XCTAssertTrue(cache.appendFrame(jpegData: jpeg1, timestampMs: 1_000, sequence: 1))
        XCTAssertTrue(cache.appendFrame(jpegData: jpeg2, timestampMs: 2_000, sequence: 2))
        XCTAssertTrue(cache.appendFrame(jpegData: jpeg3, timestampMs: 3_000, sequence: 3))
        XCTAssertTrue(cache.appendFrame(jpegData: jpeg4, timestampMs: 4_000, sequence: 4))

        // Oldest frame (1_000) should be evicted FIFO to stay under byteCap.
        let snap = try XCTUnwrap(cache.indexSnapshot())
        XCTAssertEqual(snap.cacheStartMs, 2_000)
        XCTAssertEqual(snap.cacheEndMs, 4_000)
        XCTAssertLessThanOrEqual(snap.totalBytes, byteCap)
        XCTAssertTrue(snap.active)

        // Marking inactive retains cache on disk for cached-ended ingestion.
        let inactive = cache.markInactive()
        XCTAssertFalse(inactive.active)
        XCTAssertGreaterThan(inactive.totalBytes, 0)

        // Still frame export closest to 3_100 ms picks frame at 3_000 ms.
        let still = try cache.extractStill(timestampMs: 3_100)
        XCTAssertEqual(still.mime, "image/jpeg")
        XCTAssertEqual(still.capturedAtMs, 3_000)
        XCTAssertEqual(still.width, 64)
        XCTAssertEqual(still.height, 48)
        XCTAssertEqual(still.contentHash.count, 64)
        XCTAssertTrue(FileManager.default.fileExists(atPath: still.fileURL.path))

        // Trimmed clip export [2_000, 3_500] produces a real H.264 MP4 + poster thumbnail.
        let clip = try cache.exportClip(startMs: 2_000, endMs: 3_500)
        XCTAssertEqual(clip.mime, "video/mp4")
        XCTAssertEqual(clip.capturedAtMs, 2_000)
        XCTAssertGreaterThan(clip.byteSize, 0)
        XCTAssertEqual(clip.contentHash.count, 64)
        XCTAssertNotNil(clip.thumbnailURL)
        XCTAssertNotNil(clip.thumbnailHash)

        // Whole export produces a real H.264 MP4 spanning [2_000, 4_000].
        let whole = try cache.exportClip(startMs: nil, endMs: nil)
        XCTAssertEqual(whole.mime, "video/mp4")
        XCTAssertEqual(whole.capturedAtMs, 2_000)
        XCTAssertGreaterThanOrEqual(whole.durationMs ?? 0, 2_000)

        // Discard clears frames and bytes.
        cache.discard()
        let cleared = try XCTUnwrap(cache.indexSnapshot())
        XCTAssertEqual(cleared.totalBytes, 0)
        XCTAssertTrue(cleared.segments.isEmpty)
    }
}

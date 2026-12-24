// FotosEsp32CameraCore.swift
//
// Pure-Swift direct LAN QuicVC ME32 ESP32-CAM receiver and Bonjour discovery.
// Zero Expo or UIKit imports: compiles in SwiftPM (`swift test`) on macOS and
// inside the Expo module on iOS.

import Foundation
import Darwin

public struct Esp32DiscoveredCamera: Equatable, Sendable {
    public let deviceId: String
    public let name: String
    public let address: String
    public let port: Int
    public let deviceType: String
    public let capabilities: String

    public init(
        deviceId: String,
        name: String,
        address: String,
        port: Int,
        deviceType: String = "",
        capabilities: String = ""
    ) {
        self.deviceId = deviceId
        self.name = name
        self.address = address
        self.port = port
        self.deviceType = deviceType
        self.capabilities = capabilities
    }

    public func toDictionary() -> [String: Any] {
        [
            "deviceId": deviceId,
            "name": name,
            "address": address,
            "port": port,
            "deviceType": deviceType,
            "capabilities": capabilities,
        ]
    }
}

public struct Esp32CameraStats: Equatable, Sendable {
    public let completedFrames: Int
    public let incompleteFrames: Int
    public let frameLossRatio: Double

    public init(completedFrames: Int, incompleteFrames: Int, frameLossRatio: Double) {
        self.completedFrames = completedFrames
        self.incompleteFrames = incompleteFrames
        self.frameLossRatio = frameLossRatio
    }
}

public enum Esp32Me32Message: Equatable {
    case capabilities(json: String)
    case jpegFrame(data: Data, sequence: UInt32, timestampTicks: UInt64)
}

public enum Esp32CameraDiscoveryClassifier {
    public static func isEsp32CameraService(
        serviceName: String,
        deviceType: String,
        capabilities: String
    ) -> Bool {
        if deviceType.caseInsensitiveCompare("esp32-cam") == .orderedSame {
            return true
        }
        if capabilities.range(of: "media.esp32", options: .caseInsensitive) != nil {
            return true
        }
        if capabilities.range(of: "camera", options: .caseInsensitive) != nil {
            return true
        }
        if serviceName.lowercased().hasPrefix("esp32cam") {
            return true
        }
        return false
    }

    public static func parseTxtRecord(_ data: Data) -> [String: String] {
        let raw = NetService.dictionary(fromTXTRecord: data)
        var result: [String: String] = [:]
        result.reserveCapacity(raw.count)
        for (key, value) in raw {
            if let str = String(data: value, encoding: .utf8) {
                result[key] = str
            }
        }
        return result
    }

    public static func extractPreferredIPv4(from addresses: [Data]) -> String? {
        var fallbackLinkLocal: String?
        for addrData in addresses {
            guard let ip = ipv4String(from: addrData) else { continue }
            if !ip.hasPrefix("169.254.") {
                return ip
            }
            if fallbackLinkLocal == nil {
                fallbackLinkLocal = ip
            }
        }
        return fallbackLinkLocal
    }

    public static func ipv4String(from sockaddrData: Data) -> String? {
        guard sockaddrData.count >= MemoryLayout<sockaddr_in>.size else { return nil }
        return sockaddrData.withUnsafeBytes { rawBuf -> String? in
            guard let base = rawBuf.baseAddress else { return nil }
            let sa = base.assumingMemoryBound(to: sockaddr.self).pointee
            guard sa.sa_family == sa_family_t(AF_INET) else { return nil }
            var sin = base.assumingMemoryBound(to: sockaddr_in.self).pointee
            var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            guard inet_ntop(AF_INET, &sin.sin_addr, &buf, socklen_t(INET_ADDRSTRLEN)) != nil else {
                return nil
            }
            return String(cString: buf)
        }
    }
}

/// Wire codec for QuicVC packets and ME32 media frames matching `fotos.fire` / `media.esp32`.
public enum Esp32QuicVcWire {
    public static let controlStreamId: UInt8 = 24
    public static let videoStreamId: UInt8 = 36
    public static let me32Version: UInt8 = 1
    public static let frameTypeVideo: UInt8 = 2
    public static let frameTypeCapabilities: UInt8 = 5
    public static let frameTypeCameraConfig: UInt8 = 8
    public static let codecNone: UInt8 = 0
    public static let codecJpeg3: UInt8 = 3
    public static let codecJpeg4: UInt8 = 4

    public static func buildQuicVcHeader(
        packetType: UInt8,
        dcid: Data,
        scid: Data,
        packetNum: UInt8
    ) -> Data {
        var out = Data()
        out.reserveCapacity(1 + 4 + 1 + dcid.count + 1 + scid.count + 1)
        out.append(0x80 | (packetType & 0x03))
        out.append(contentsOf: [0x00, 0x00, 0x00, 0x01])
        out.append(UInt8(dcid.count & 0xFF))
        out.append(dcid)
        out.append(UInt8(scid.count & 0xFF))
        out.append(scid)
        out.append(packetNum)
        return out
    }

    public static func buildVcInitPacket(
        dcid: Data,
        scid: Data,
        packetNum: UInt8,
        challengeHex: String,
        localDeviceId: String,
        localPubkeyHex: String
    ) -> Data {
        let payloadObj: [String: Any] = [
            "challenge": challengeHex,
            "credential": [
                "credentialSubject": [
                    "id": localDeviceId,
                    "publicKeyHex": localPubkeyHex,
                ],
            ],
        ]
        let jsonData = (try? JSONSerialization.data(withJSONObject: payloadObj, options: [.sortedKeys])) ?? Data()
        var pkt = buildQuicVcHeader(packetType: 0x00, dcid: dcid, scid: scid, packetNum: packetNum)
        pkt.append(0x10)
        pkt.append(UInt8((jsonData.count >> 8) & 0xFF))
        pkt.append(UInt8(jsonData.count & 0xFF))
        pkt.append(jsonData)
        return pkt
    }

    public static func buildHeartbeatPacket(
        dcid: Data,
        scid: Data,
        packetNum: UInt8
    ) -> Data {
        var pkt = buildQuicVcHeader(packetType: 0x02, dcid: dcid, scid: scid, packetNum: packetNum)
        pkt.append(contentsOf: [0x20, 0x00, 0x00])
        return pkt
    }

    public static func buildCameraConfigPacket(
        configJson: String,
        dcid: Data,
        scid: Data,
        packetNum: UInt8,
        msgId: UInt32
    ) -> Data {
        let jsonData = Data(configJson.utf8)
        var me32 = Data(count: 32)
        me32[0] = 0x4D // 'M'
        me32[1] = 0x45 // 'E'
        me32[2] = 0x33 // '3'
        me32[3] = 0x32 // '2'
        me32[4] = me32Version
        me32[5] = frameTypeCameraConfig
        me32[6] = codecNone
        me32[7] = 0
        let payloadLen = UInt32(jsonData.count)
        me32[28] = UInt8((payloadLen >> 24) & 0xFF)
        me32[29] = UInt8((payloadLen >> 16) & 0xFF)
        me32[30] = UInt8((payloadLen >> 8) & 0xFF)
        me32[31] = UInt8(payloadLen & 0xFF)
        me32.append(jsonData)

        let fragLen = 9 + me32.count
        var pkt = buildQuicVcHeader(packetType: 0x02, dcid: dcid, scid: scid, packetNum: packetNum)
        pkt.append(0x09)
        pkt.append(UInt8((fragLen >> 8) & 0xFF))
        pkt.append(UInt8(fragLen & 0xFF))
        pkt.append(controlStreamId)
        pkt.append(UInt8((msgId >> 24) & 0xFF))
        pkt.append(UInt8((msgId >> 16) & 0xFF))
        pkt.append(UInt8((msgId >> 8) & 0xFF))
        pkt.append(UInt8(msgId & 0xFF))
        pkt.append(contentsOf: [0x00, 0x00]) // chunkIndex = 0
        pkt.append(contentsOf: [0x00, 0x01]) // chunkCount = 1
        pkt.append(me32)
        return pkt
    }

    public static func parseMe32(streamId: UInt8, payload: Data) -> Esp32Me32Message? {
        guard payload.count >= 32 else { return nil }
        return payload.withUnsafeBytes { raw -> Esp32Me32Message? in
            let b = raw.bindMemory(to: UInt8.self)
            guard b[0] == 0x4D, b[1] == 0x45, b[2] == 0x33, b[3] == 0x32, b[4] == me32Version else {
                return nil
            }
            let frameType = b[5]
            let codecId = b[6]
            let sequence =
                (UInt32(b[12]) << 24) |
                (UInt32(b[13]) << 16) |
                (UInt32(b[14]) << 8) |
                UInt32(b[15])
            let timestampTicks =
                (UInt64(b[16]) << 56) |
                (UInt64(b[17]) << 48) |
                (UInt64(b[18]) << 40) |
                (UInt64(b[19]) << 32) |
                (UInt64(b[20]) << 24) |
                (UInt64(b[21]) << 16) |
                (UInt64(b[22]) << 8) |
                UInt64(b[23])
            let payloadLen = Int(
                (UInt32(b[28]) << 24) |
                (UInt32(b[29]) << 16) |
                (UInt32(b[30]) << 8) |
                UInt32(b[31])
            )
            guard payloadLen >= 0, 32 + payloadLen == payload.count else {
                return nil
            }

            if frameType == frameTypeCapabilities && streamId == controlStreamId {
                let slice = payload.subdata(in: 32..<(32 + payloadLen))
                guard let json = String(data: slice, encoding: .utf8) else { return nil }
                return .capabilities(json: json)
            }

            if frameType == frameTypeVideo
                && streamId == videoStreamId
                && (codecId == codecJpeg3 || codecId == codecJpeg4)
                && payloadLen >= 4
            {
                // Validate JPEG SOI (0xFF 0xD8)
                guard b[32] == 0xFF, b[33] == 0xD8 else { return nil }
                let jpeg = payload.subdata(in: 32..<(32 + payloadLen))
                return .jpegFrame(data: jpeg, sequence: sequence, timestampTicks: timestampTicks)
            }

            return nil
        }
    }
}

public enum Esp32DatagramEvent: Equatable {
    case connected
    case message(Esp32Me32Message)
    case stats(Esp32CameraStats)
}

/// Stateful QuicVC fragment reassembler & ME32 dispatcher with bounded pending table and loss stats.
public final class Esp32QuicVcReassembler {
    private struct PendingMessage {
        let key: String
        let streamId: UInt8
        let chunkCount: Int
        var chunks: [Data?]
        var received: Int = 0
        var totalBytes: Int = 0
        let createdAtMs: Int64
    }

    private let maxPending: Int
    private let expiryMs: Int64
    private let statsIntervalMs: Int64

    private var pendingByKey: [String: PendingMessage] = [:]
    private var insertionOrder: [String] = []
    private var completedFrames: Int = 0
    private var incompleteFrames: Int = 0
    private var lastStatsEmitMs: Int64 = 0

    public init(maxPending: Int = 12, expiryMs: Int64 = 2500, statsIntervalMs: Int64 = 1500) {
        self.maxPending = maxPending
        self.expiryMs = expiryMs
        self.statsIntervalMs = statsIntervalMs
    }

    public func resetStats(nowMs: Int64) {
        completedFrames = 0
        incompleteFrames = 0
        lastStatsEmitMs = nowMs
    }

    public func resetAll(nowMs: Int64) {
        pendingByKey.removeAll()
        insertionOrder.removeAll()
        resetStats(nowMs: nowMs)
    }

    public func processDatagram(_ pkt: Data, nowMs: Int64) -> [Esp32DatagramEvent] {
        let len = pkt.count
        guard len >= 8 else { return [] }
        return pkt.withUnsafeBytes { raw -> [Esp32DatagramEvent] in
            let b = raw.bindMemory(to: UInt8.self)
            guard (b[0] & 0x80) != 0 else { return [] }
            let pktType = b[0] & 0x03
            var off = 5
            guard off < len else { return [] }
            let dcidLen = Int(b[off])
            off += 1 + dcidLen
            guard off < len else { return [] }
            let scidLen = Int(b[off])
            off += 1 + scidLen + 1
            guard off <= len else { return [] }

            if pktType == 0x01 {
                return [.connected]
            }
            guard pktType == 0x02 else { return [] }

            var events: [Esp32DatagramEvent] = []
            while off + 3 <= len {
                let fType = b[off]
                let fLen = (Int(b[off + 1]) << 8) | Int(b[off + 2])
                off += 3
                guard off + fLen <= len else { break }

                if fType == 0x09 && fLen > 9 {
                    let streamId = b[off]
                    let msgId =
                        (UInt32(b[off + 1]) << 24) |
                        (UInt32(b[off + 2]) << 16) |
                        (UInt32(b[off + 3]) << 8) |
                        UInt32(b[off + 4])
                    let chunkIndex = (Int(b[off + 5]) << 8) | Int(b[off + 6])
                    let chunkCount = (Int(b[off + 7]) << 8) | Int(b[off + 8])
                    let dataStart = off + 9
                    let dataEnd = off + fLen

                    if chunkCount > 0 && chunkIndex < chunkCount {
                        let chunkData = pkt.subdata(in: dataStart..<dataEnd)
                        if chunkCount == 1 {
                            if streamId == Esp32QuicVcWire.videoStreamId {
                                completedFrames += 1
                                if let stats = maybeBuildStats(nowMs: nowMs) {
                                    events.append(.stats(stats))
                                }
                            }
                            if let msg = Esp32QuicVcWire.parseMe32(streamId: streamId, payload: chunkData) {
                                events.append(.message(msg))
                            }
                        } else {
                            let key = "\(streamId):\(msgId)"
                            evictExpired(nowMs: nowMs, events: &events)
                            if pendingByKey[key] == nil && pendingByKey.count >= maxPending {
                                evictOldest(nowMs: nowMs, events: &events)
                            }
                            var entry = pendingByKey[key] ?? PendingMessage(
                                key: key,
                                streamId: streamId,
                                chunkCount: chunkCount,
                                chunks: Array(repeating: nil, count: chunkCount),
                                createdAtMs: nowMs
                            )
                            let isNew = pendingByKey[key] == nil
                            if entry.chunkCount == chunkCount && entry.chunks[chunkIndex] == nil {
                                entry.chunks[chunkIndex] = chunkData
                                entry.received += 1
                                entry.totalBytes += chunkData.count
                            }
                            if entry.received == entry.chunkCount {
                                pendingByKey.removeValue(forKey: key)
                                if let idx = insertionOrder.firstIndex(of: key) {
                                    insertionOrder.remove(at: idx)
                                }
                                if streamId == Esp32QuicVcWire.videoStreamId {
                                    completedFrames += 1
                                    if let stats = maybeBuildStats(nowMs: nowMs) {
                                        events.append(.stats(stats))
                                    }
                                }
                                var full = Data()
                                full.reserveCapacity(entry.totalBytes)
                                for chunk in entry.chunks {
                                    if let chunk {
                                        full.append(chunk)
                                    }
                                }
                                if let msg = Esp32QuicVcWire.parseMe32(streamId: streamId, payload: full) {
                                    events.append(.message(msg))
                                }
                            } else {
                                pendingByKey[key] = entry
                                if isNew {
                                    insertionOrder.append(key)
                                }
                            }
                        }
                    }
                }
                off += fLen
            }
            return events
        }
    }

    private func evictExpired(nowMs: Int64, events: inout [Esp32DatagramEvent]) {
        var remaining: [String] = []
        remaining.reserveCapacity(insertionOrder.count)
        for key in insertionOrder {
            guard let entry = pendingByKey[key] else { continue }
            if nowMs - entry.createdAtMs > expiryMs {
                pendingByKey.removeValue(forKey: key)
                if entry.streamId == Esp32QuicVcWire.videoStreamId {
                    incompleteFrames += 1
                    if let stats = maybeBuildStats(nowMs: nowMs) {
                        events.append(.stats(stats))
                    }
                }
            } else {
                remaining.append(key)
            }
        }
        insertionOrder = remaining
    }

    private func evictOldest(nowMs: Int64, events: inout [Esp32DatagramEvent]) {
        guard !insertionOrder.isEmpty else { return }
        let oldestKey = insertionOrder.removeFirst()
        if let oldest = pendingByKey.removeValue(forKey: oldestKey),
           oldest.streamId == Esp32QuicVcWire.videoStreamId
        {
            incompleteFrames += 1
            if let stats = maybeBuildStats(nowMs: nowMs) {
                events.append(.stats(stats))
            }
        }
    }

    private func maybeBuildStats(nowMs: Int64) -> Esp32CameraStats? {
        if lastStatsEmitMs == 0 {
            lastStatsEmitMs = nowMs
            return nil
        }
        guard nowMs - lastStatsEmitMs >= statsIntervalMs else { return nil }
        let total = completedFrames + incompleteFrames
        guard total > 0 else { return nil }
        lastStatsEmitMs = nowMs
        let lossRatio = Double(incompleteFrames) / Double(total)
        return Esp32CameraStats(
            completedFrames: completedFrames,
            incompleteFrames: incompleteFrames,
            frameLossRatio: lossRatio
        )
    }
}

/// Direct LAN UDP QuicVC ME32 client for receiving live MJPEG streams from ESP32-CAM.
public final class Esp32QuicVcClient {
    public var onCapabilities: ((String) -> Void)?
    public var onJpegFrame: ((Data, UInt32, UInt64) -> Void)?
    public var onState: ((String, String?, Int?, String?, String?) -> Void)?
    public var onStats: ((Esp32CameraStats) -> Void)?

    private let lock = NSLock()
    private let reassembler = Esp32QuicVcReassembler()
    private var running = false
    private var connected = false
    private var socketFd: Int32 = -1
    private var peerAddr = sockaddr_in()
    private var peerPort: Int = 49497
    private var dcid = Data(count: 8)
    private var scid = Data(count: 8)
    private var packetNum: UInt8 = 0
    private var msgId: UInt32 = 1
    private var heartbeatTimer: DispatchSourceTimer?
    private let timerQueue = DispatchQueue(label: "fotos.esp32.camera.timer")
    private var generation: UInt64 = 0

    public init() {}

    deinit {
        stop(reason: "deinit")
    }

    public func start(
        address: String,
        port: Int,
        localDeviceId: String,
        localPubkeyHex: String
    ) -> Bool {
        stop(reason: "restarted")

        guard port > 0 && port <= 65535 else {
            onState?("error", address, port, nil, "Invalid ESP32 camera port")
            return false
        }
        guard let resolved = Self.resolveIPv4(address: address, port: UInt16(port)) else {
            onState?("error", address, port, nil, "Could not resolve ESP32 camera address \(address)")
            return false
        }

        let fd = Darwin.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard fd >= 0 else {
            onState?("error", address, port, nil, "Could not open UDP socket (errno \(errno))")
            return false
        }

        var rcvBuf: Int32 = 512 * 1024
        _ = setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &rcvBuf, socklen_t(MemoryLayout<Int32>.size))
        var noSigPipe: Int32 = 1
        _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
        var tv = timeval(tv_sec: 0, tv_usec: 500_000)
        _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        // Bind to an ephemeral local port before starting the RX thread so
        // Darwin recv() never races an unbound socket before sendto().
        var localBind = sockaddr_in()
        localBind.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        localBind.sin_family = sa_family_t(AF_INET)
        localBind.sin_port = 0
        localBind.sin_addr.s_addr = INADDR_ANY.bigEndian
        let bindRes = withUnsafePointer(to: &localBind) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                Darwin.bind(fd, saPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        if bindRes != 0 {
            let err = errno
            Darwin.close(fd)
            onState?("error", address, port, nil, "Could not bind UDP socket (errno \(err))")
            return false
        }

        let newDcid = Self.randomBytes(count: 8)
        let newScid = Self.randomBytes(count: 8)
        let challengeHex = Self.randomBytes(count: 16).map { String(format: "%02x", $0) }.joined()
        let nowMs = Self.nowMillis()

        let currentGen: UInt64
        lock.lock()
        generation &+= 1
        currentGen = generation
        dcid = newDcid
        scid = newScid
        packetNum = 0
        msgId = 1
        peerAddr = resolved
        peerPort = port
        socketFd = fd
        connected = false
        running = true
        reassembler.resetAll(nowMs: nowMs)
        let initialInitPkt = Esp32QuicVcWire.buildVcInitPacket(
            dcid: dcid,
            scid: scid,
            packetNum: nextPacketNumLocked(),
            challengeHex: challengeHex,
            localDeviceId: localDeviceId,
            localPubkeyHex: localPubkeyHex
        )
        lock.unlock()

        // Start RX thread before sending VC_INIT so fast replies are never missed.
        let rxThread = Thread { [weak self] in
            self?.receiveLoop(fd: fd, generation: currentGen)
        }
        rxThread.name = "FotosExpoEsp32CamRx"
        rxThread.qualityOfService = .userInteractive
        rxThread.start()

        _ = Self.sendDatagram(fd: fd, data: initialInitPkt, to: resolved)

        let timer = DispatchSource.makeTimerSource(queue: timerQueue)
        var ticks = 0
        timer.schedule(deadline: .now() + 1.0, repeating: 1.0)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            ticks += 1
            var toSend: Data?
            var target = sockaddr_in()
            var activeFd: Int32 = -1

            self.lock.lock()
            if self.running && self.generation == currentGen && self.socketFd == fd {
                activeFd = self.socketFd
                target = self.peerAddr
                if !self.connected {
                    if ticks <= 10 {
                        toSend = Esp32QuicVcWire.buildVcInitPacket(
                            dcid: self.dcid,
                            scid: self.scid,
                            packetNum: self.nextPacketNumLocked(),
                            challengeHex: challengeHex,
                            localDeviceId: localDeviceId,
                            localPubkeyHex: localPubkeyHex
                        )
                    }
                } else if ticks % 5 == 0 {
                    toSend = Esp32QuicVcWire.buildHeartbeatPacket(
                        dcid: self.dcid,
                        scid: self.scid,
                        packetNum: self.nextPacketNumLocked()
                    )
                }
            }
            self.lock.unlock()

            if activeFd >= 0, let pkt = toSend {
                _ = Self.sendDatagram(fd: activeFd, data: pkt, to: target)
            }
        }
        lock.lock()
        if running && generation == currentGen {
            heartbeatTimer = timer
            timer.resume()
        } else {
            timer.cancel()
        }
        lock.unlock()

        onState?("connecting", address, port, nil, nil)
        return true
    }

    public func sendConfig(_ configJson: String) -> Bool {
        let nowMs = Self.nowMillis()
        var pkt: Data?
        var fd: Int32 = -1
        var target = sockaddr_in()

        lock.lock()
        if running && socketFd >= 0 {
            let currentMsgId = msgId
            msgId &+= 1
            pkt = Esp32QuicVcWire.buildCameraConfigPacket(
                configJson: configJson,
                dcid: dcid,
                scid: scid,
                packetNum: nextPacketNumLocked(),
                msgId: currentMsgId
            )
            reassembler.resetStats(nowMs: nowMs)
            fd = socketFd
            target = peerAddr
        }
        lock.unlock()

        guard fd >= 0, let pkt else { return false }
        return Self.sendDatagram(fd: fd, data: pkt, to: target)
    }

    public func stop(reason: String = "stopped") {
        lock.lock()
        let wasRunning = running
        running = false
        connected = false
        generation &+= 1
        let timer = heartbeatTimer
        heartbeatTimer = nil
        let fd = socketFd
        socketFd = -1
        reassembler.resetAll(nowMs: Self.nowMillis())
        lock.unlock()

        timer?.cancel()
        if fd >= 0 {
            Darwin.shutdown(fd, SHUT_RDWR)
            Darwin.close(fd)
        }

        if wasRunning {
            onState?("stopped", nil, nil, reason, nil)
        }
    }

    private func nextPacketNumLocked() -> UInt8 {
        let value = packetNum
        packetNum &+= 1
        return value
    }

    private func receiveLoop(fd: Int32, generation currentGen: UInt64) {
        var buffer = [UInt8](repeating: 0, count: 2048)
        while true {
            lock.lock()
            let stillActive = running && generation == currentGen && socketFd == fd
            lock.unlock()
            if !stillActive { break }

            let n = buffer.withUnsafeMutableBytes { rawBuf -> Int in
                guard let base = rawBuf.baseAddress else { return -1 }
                return Darwin.recv(fd, base, rawBuf.count, 0)
            }

            if n > 0 {
                let pkt = Data(bytes: buffer, count: n)
                let nowMs = Self.nowMillis()

                lock.lock()
                let isCurrent = running && generation == currentGen
                let events: [Esp32DatagramEvent]
                if isCurrent {
                    events = reassembler.processDatagram(pkt, nowMs: nowMs)
                    if events.contains(.connected) {
                        connected = true
                    }
                } else {
                    events = []
                }
                lock.unlock()

                for event in events {
                    switch event {
                    case .connected:
                        onState?("connected", nil, nil, nil, nil)
                    case .message(.capabilities(let json)):
                        onCapabilities?(json)
                    case .message(.jpegFrame(let data, let seq, let ts)):
                        onJpegFrame?(data, seq, ts)
                    case .stats(let stats):
                        onStats?(stats)
                    }
                }
            } else if n < 0 {
                let err = errno
                if err == EAGAIN || err == EWOULDBLOCK || err == EINTR {
                    continue
                }
                lock.lock()
                let shouldReport = running && generation == currentGen
                lock.unlock()
                if shouldReport {
                    onState?("error", nil, nil, nil, "UDP receive error (errno \(err))")
                }
                break
            }
        }
    }

    private static func sendDatagram(fd: Int32, data: Data, to addr: sockaddr_in) -> Bool {
        var target = addr
        let sent = data.withUnsafeBytes { rawBuf -> Int in
            guard let base = rawBuf.baseAddress else { return -1 }
            return withUnsafePointer(to: &target) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.sendto(fd, base, rawBuf.count, 0, saPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
        }
        return sent == data.count
    }

    private static func resolveIPv4(address: String, port: UInt16) -> sockaddr_in? {
        var sin = sockaddr_in()
        sin.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        sin.sin_family = sa_family_t(AF_INET)
        sin.sin_port = port.bigEndian
        if inet_pton(AF_INET, address, &sin.sin_addr) == 1 {
            return sin
        }
        var hints = addrinfo(
            ai_flags: 0,
            ai_family: AF_INET,
            ai_socktype: SOCK_DGRAM,
            ai_protocol: IPPROTO_UDP,
            ai_addrlen: 0,
            ai_canonname: nil,
            ai_addr: nil,
            ai_next: nil
        )
        var res: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(address, nil, &hints, &res) == 0, let first = res else {
            return nil
        }
        defer { freeaddrinfo(first) }
        guard let aiAddr = first.pointee.ai_addr,
              first.pointee.ai_addrlen >= socklen_t(MemoryLayout<sockaddr_in>.size)
        else {
            return nil
        }
        var resolved = aiAddr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee }
        resolved.sin_port = port.bigEndian
        return resolved
    }

    private static func randomBytes(count: Int) -> Data {
        var bytes = [UInt8](repeating: 0, count: count)
        for idx in 0..<count {
            bytes[idx] = UInt8.random(in: 0...255)
        }
        return Data(bytes)
    }

    private static func nowMillis() -> Int64 {
        Int64(Date().timeIntervalSince1970 * 1000.0)
    }
}

/// One-shot Bonjour (`_one-refinio._udp.`) LAN scanner for ESP32-CAM devices.
public final class Esp32BonjourDiscovery: NSObject, NetServiceBrowserDelegate, NetServiceDelegate {
    private var browser: NetServiceBrowser?
    private var resolving: [NetService] = []
    private var foundById: [String: Esp32DiscoveredCamera] = [:]
    private let lock = NSLock()
    private var completion: (([Esp32DiscoveredCamera]) -> Void)?
    private var finished = false

    public static func discover(
        timeoutMs: Int,
        completion: @escaping ([Esp32DiscoveredCamera]) -> Void
    ) {
        let boundedMs = max(600, min(timeoutMs, 5000))
        let session = Esp32BonjourDiscovery()
        session.start(boundedMs: boundedMs, completion: completion)
    }

    private func start(boundedMs: Int, completion: @escaping ([Esp32DiscoveredCamera]) -> Void) {
        self.completion = completion
        // NetServiceBrowser binds to RunLoop.current during init(). Create and
        // schedule it explicitly on RunLoop.main (.common) so calls originating
        // from Expo's background AsyncFunction GCD queue deliver callbacks.
        DispatchQueue.main.async {
            let browser = NetServiceBrowser()
            browser.delegate = self
            browser.schedule(in: .main, forMode: .common)
            self.browser = browser
            browser.searchForServices(ofType: "_one-refinio._udp.", inDomain: "local.")
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(boundedMs)) {
                self.finish()
            }
        }
    }

    private func finish() {
        lock.lock()
        if finished {
            lock.unlock()
            return
        }
        finished = true
        let cameras = Array(foundById.values).sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        let cb = completion
        completion = nil
        lock.unlock()

        if let browser {
            browser.stop()
            browser.remove(from: .main, forMode: .common)
            browser.delegate = nil
            self.browser = nil
        }
        for svc in resolving {
            svc.stop()
            svc.remove(from: .main, forMode: .common)
            svc.delegate = nil
        }
        resolving.removeAll()
        cb?(cameras)
    }

    public func netServiceBrowser(
        _ browser: NetServiceBrowser,
        didFind service: NetService,
        moreComing: Bool
    ) {
        resolving.append(service)
        service.delegate = self
        service.schedule(in: .main, forMode: .common)
        service.resolve(withTimeout: 2.5)
    }

    public func netServiceBrowser(
        _ browser: NetServiceBrowser,
        didNotSearch errorDict: [String: NSNumber]
    ) {
        finish()
    }

    public func netServiceDidResolveAddress(_ sender: NetService) {
        let txtData = sender.txtRecordData() ?? Data()
        let txt = Esp32CameraDiscoveryClassifier.parseTxtRecord(txtData)
        let deviceType = txt["deviceType"] ?? ""
        let capabilities = txt["capabilities"] ?? ""
        let serviceName = sender.name

        guard Esp32CameraDiscoveryClassifier.isEsp32CameraService(
            serviceName: serviceName,
            deviceType: deviceType,
            capabilities: capabilities
        ) else {
            return
        }

        guard let addresses = sender.addresses,
              let ipv4 = Esp32CameraDiscoveryClassifier.extractPreferredIPv4(from: addresses),
              sender.port > 0
        else {
            return
        }

        let deviceId = (txt["deviceId"]?.isEmpty == false ? txt["deviceId"]! : serviceName)
        let name = (txt["name"]?.isEmpty == false ? txt["name"]! : serviceName)
        let camera = Esp32DiscoveredCamera(
            deviceId: deviceId,
            name: name,
            address: ipv4,
            port: sender.port,
            deviceType: deviceType,
            capabilities: capabilities
        )

        lock.lock()
        foundById[deviceId] = camera
        lock.unlock()
    }
}

// FotosRangeServerCore.swift
//
// Pure-Swift private-LAN HTTP/1.1 range transport for Fire TV media streaming.
// No Expo import: this file compiles in SwiftPM (`swift test`) on macOS and
// inside the Expo module on iOS. Protocol logic (range parsing, lease auth,
// response heads) lives in TypeScript (`@refinio/fotos.core/range-server`,
// the single implementation); this core owns TCP only: accept loopback or
// private-LAN remotes, read one bounded request head, relay it, stream either
// a small in-memory response or a file byte range directly from FileHandle
// in 64 KiB chunks, and close.

import Foundation
import Network
import Darwin

/// Bounded request-head reader + single-response/file-range writer over NWListener.
public final class LoopbackRangeServer {
    /// Largest accepted request head; larger reads close the connection.
    public static let maxHeadBytes = 64 * 1024
    /// Chunk size for native file-range streaming (bounded memory + TCP backpressure).
    public static let streamChunkBytes = 64 * 1024
    /// First-byte grace before an idle accepted connection is dropped.
    public static let headTimeoutSeconds = 15.0
    /// Grace for the JS bridge to answer an accepted head before the
    /// connection is dropped (no half-open playback stalls).
    public static let responseTimeoutSeconds = 30.0

    /// Fired once per accepted connection when `\r\n\r\n` completes the head.
    public var onHead: ((Int, Data) -> Void)?

    private let queue = DispatchQueue(label: "fotos.range-server")
    private var listener: NWListener?
    private var connections: [Int: NWConnection] = [:]
    private var streaming: [Int: NWConnection] = [:]
    private var headReceived = Set<Int>()
    private var nextConnectionId = 1

    public init() {}

    /// True for loopback, RFC1918 private IPv4, link-local, and IPv6 ULA/link-local
    /// remotes (including IPv4-mapped IPv6). Public internet addresses are rejected.
    public static func isAllowedRemoteHost(_ raw: String) -> Bool {
        var host = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if host.hasPrefix("[") && host.hasSuffix("]") {
            host = String(host.dropFirst().dropLast())
        }
        if let zone = host.firstIndex(of: "%") {
            host = String(host[..<zone])
        }
        if host.isEmpty { return false }

        var addr4 = in_addr()
        if inet_pton(AF_INET, host, &addr4) == 1 {
            return isAllowedIPv4(UInt32(bigEndian: addr4.s_addr))
        }

        var addr6 = in6_addr()
        if inet_pton(AF_INET6, host, &addr6) == 1 {
            return withUnsafeBytes(of: &addr6) { rawBuf in
                let b = rawBuf.bindMemory(to: UInt8.self)
                // ::1 loopback
                let isLoopback = (0..<15).allSatisfy { b[$0] == 0 } && b[15] == 1
                if isLoopback { return true }
                // ::ffff:a.b.c.d IPv4-mapped IPv6
                let isV4Mapped = (0..<10).allSatisfy { b[$0] == 0 } && b[10] == 0xff && b[11] == 0xff
                if isV4Mapped {
                    let ip4 = (UInt32(b[12]) << 24) | (UInt32(b[13]) << 16) | (UInt32(b[14]) << 8) | UInt32(b[15])
                    return isAllowedIPv4(ip4)
                }
                // fc00::/7 Unique Local Address
                if (b[0] & 0xfe) == 0xfc { return true }
                // fe80::/10 Link-Local
                if b[0] == 0xfe && (b[1] & 0xc0) == 0x80 { return true }
                return false
            }
        }
        return false
    }

    private static func isAllowedIPv4(_ ip: UInt32) -> Bool {
        let b0 = (ip >> 24) & 0xff
        let b1 = (ip >> 16) & 0xff
        if b0 == 127 { return true }                        // 127.0.0.0/8 loopback
        if b0 == 10 { return true }                         // 10.0.0.0/8 RFC1918
        if b0 == 172 && (b1 & 0xf0) == 16 { return true }   // 172.16.0.0/12 RFC1918
        if b0 == 192 && b1 == 168 { return true }           // 192.168.0.0/16 RFC1918
        if b0 == 169 && b1 == 254 { return true }           // 169.254.0.0/16 link-local
        return false
    }

    private static func isRfc1918IPv4(_ ip: UInt32) -> Bool {
        let b0 = (ip >> 24) & 0xff
        let b1 = (ip >> 16) & 0xff
        if b0 == 10 { return true }
        if b0 == 172 && (b1 & 0xf0) == 16 { return true }
        if b0 == 192 && b1 == 168 { return true }
        return false
    }

    /// Discovers the best active private-LAN IPv4 address for advertising to Fire TV.
    /// Prefers Wi-Fi/Ethernet (`en0`, `en*`, `eth*`, `wlan*`) and falls back to `127.0.0.1`.
    public static func resolveLanHost() -> String {
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return "127.0.0.1" }
        defer { freeifaddrs(ifaddr) }

        var preferred: String?
        var fallback: String?
        var cursor: UnsafeMutablePointer<ifaddrs>? = first
        while let current = cursor {
            defer { cursor = current.pointee.ifa_next }
            let flags = Int32(current.pointee.ifa_flags)
            guard (flags & IFF_UP) != 0, (flags & IFF_LOOPBACK) == 0 else { continue }
            guard let addr = current.pointee.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else { continue }

            var sin = sockaddr_in()
            memcpy(&sin, addr, MemoryLayout<sockaddr_in>.size)
            let ip = UInt32(bigEndian: sin.sin_addr.s_addr)
            guard isRfc1918IPv4(ip) else { continue }

            var hostBuf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            var rawAddr = sin.sin_addr
            guard inet_ntop(AF_INET, &rawAddr, &hostBuf, socklen_t(INET_ADDRSTRLEN)) != nil else { continue }
            let host = String(cString: hostBuf)
            let name = String(cString: current.pointee.ifa_name)
            if name == "en0" || name == "wlan0" {
                return host
            }
            if name.hasPrefix("en") || name.hasPrefix("eth") || name.hasPrefix("wlan") {
                if preferred == nil { preferred = host }
            } else if !name.hasPrefix("pdp_ip") && !name.hasPrefix("utun") && !name.hasPrefix("awdl") && !name.hasPrefix("llw") {
                if fallback == nil { fallback = host }
            }
        }
        return preferred ?? fallback ?? "127.0.0.1"
    }

    /// Binds an ephemeral TCP port (private-LAN + loopback remotes accepted). Returns the bound port.
    /// - Throws: when the listener cannot bind or is not ready in time.
    @discardableResult
    public func start() throws -> Int {
        let parameters = NWParameters.tcp
        let listener = try NWListener(using: parameters, on: 0)
        let ready = DispatchSemaphore(value: 0)
        var startError: Error?
        var boundPort = 0
        listener.stateUpdateHandler = { state in
            switch state {
            case .ready:
                boundPort = Int(listener.port?.rawValue ?? 0)
                ready.signal()
            case .failed(let error):
                startError = error
                ready.signal()
            case .cancelled:
                startError = LoopbackRangeServerError.cancelled
                ready.signal()
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            self?.accept(connection)
        }
        listener.start(queue: queue)
        self.listener = listener
        if ready.wait(timeout: .now() + 5) == .timedOut {
            listener.cancel()
            self.listener = nil
            throw LoopbackRangeServerError.notReady
        }
        if let error = startError {
            self.listener = nil
            throw error
        }
        guard boundPort > 0 else {
            self.listener = nil
            throw LoopbackRangeServerError.noPort
        }
        return boundPort
    }

    /// Writes one response head plus an optional small body, then closes.
    /// Unknown connection ids are ignored (idempotent revoke path).
    public func respond(connectionId: Int, head: Data, body: Data?) {
        queue.async { [weak self] in
            guard let self, let connection = self.connections.removeValue(forKey: connectionId) else { return }
            self.headReceived.remove(connectionId)
            self.streaming[connectionId] = connection
            connection.send(content: head, completion: .contentProcessed { [weak self] error in
                guard let self else { return }
                if error != nil || self.streaming[connectionId] == nil {
                    self.finishStream(connectionId: connectionId, connection: connection)
                    return
                }
                if let body, !body.isEmpty {
                    connection.send(content: body, completion: .contentProcessed { [weak self] _ in
                        self?.finishStream(connectionId: connectionId, connection: connection)
                    })
                } else {
                    self.finishStream(connectionId: connectionId, connection: connection)
                }
            })
        }
    }

    /// Streams one response head plus `[start, endInclusive]` directly from a local file
    /// in bounded 64 KiB chunks with TCP backpressure, then closes. Never loads the file into RAM.
    public func respondFile(
        connectionId: Int,
        head: Data,
        filePath: String,
        start: UInt64,
        endInclusive: UInt64
    ) {
        queue.async { [weak self] in
            guard let self, let connection = self.connections.removeValue(forKey: connectionId) else { return }
            self.headReceived.remove(connectionId)
            guard endInclusive >= start else {
                connection.cancel()
                return
            }
            let resolvedPath = Self.resolveLocalFilePath(filePath)
            guard let handle = FileHandle(forReadingAtPath: resolvedPath) else {
                connection.cancel()
                return
            }
            do {
                try handle.seek(toOffset: start)
            } catch {
                try? handle.close()
                connection.cancel()
                return
            }
            let totalBytes = (endInclusive - start) + 1
            self.streaming[connectionId] = connection
            connection.send(content: head, completion: .contentProcessed { [weak self] error in
                guard let self else {
                    try? handle.close()
                    connection.cancel()
                    return
                }
                if error != nil || self.streaming[connectionId] == nil {
                    try? handle.close()
                    self.finishStream(connectionId: connectionId, connection: connection)
                    return
                }
                self.streamNextChunk(
                    connectionId: connectionId,
                    connection: connection,
                    handle: handle,
                    remaining: totalBytes
                )
            })
        }
    }

    private func streamNextChunk(
        connectionId: Int,
        connection: NWConnection,
        handle: FileHandle,
        remaining: UInt64
    ) {
        guard remaining > 0, streaming[connectionId] != nil else {
            try? handle.close()
            finishStream(connectionId: connectionId, connection: connection)
            return
        }
        let toRead = Int(min(UInt64(Self.streamChunkBytes), remaining))
        let chunk: Data?
        do {
            chunk = try handle.read(upToCount: toRead)
        } catch {
            try? handle.close()
            finishStream(connectionId: connectionId, connection: connection)
            return
        }
        guard let data = chunk, !data.isEmpty else {
            try? handle.close()
            finishStream(connectionId: connectionId, connection: connection)
            return
        }
        let nextRemaining = remaining - UInt64(data.count)
        connection.send(content: data, completion: .contentProcessed { [weak self] error in
            guard let self else {
                try? handle.close()
                connection.cancel()
                return
            }
            if error != nil || self.streaming[connectionId] == nil {
                try? handle.close()
                self.finishStream(connectionId: connectionId, connection: connection)
                return
            }
            self.streamNextChunk(
                connectionId: connectionId,
                connection: connection,
                handle: handle,
                remaining: nextRemaining
            )
        })
    }

    private func finishStream(connectionId: Int, connection: NWConnection) {
        streaming.removeValue(forKey: connectionId)
        connection.cancel()
    }

    private static func resolveLocalFilePath(_ filePath: String) -> String {
        if filePath.hasPrefix("file://"), let url = URL(string: filePath), url.isFileURL {
            return url.path
        }
        return filePath
    }

    /// Cancels the listener and every accepted or actively streaming connection. Idempotent.
    /// Synchronous: `cancel()` is thread-safe, and the state capture runs
    /// under `queue.sync` (never called from `queue` itself). A revoked
    /// listener refuses new connections before this returns.
    public func revoke() {
        let captured: (NWListener?, [NWConnection]) = queue.sync {
            let current = (listener, Array(connections.values) + Array(streaming.values))
            listener = nil
            connections.removeAll()
            streaming.removeAll()
            headReceived.removeAll()
            return current
        }
        captured.0?.cancel()
        for connection in captured.1 {
            connection.cancel()
        }
    }

    private func accept(_ connection: NWConnection) {
        // Security invariant: only loopback and private-LAN peers may connect;
        // public remotes are dropped before a single head byte is read.
        if case .hostPort(let host, _) = connection.endpoint {
            guard Self.isAllowedRemoteHost("\(host)") else {
                connection.cancel()
                return
            }
        }
        // Serialized: newConnectionHandler runs on `queue` (listener.start(queue:)).
        let id = nextConnectionId
        nextConnectionId += 1
        connections[id] = connection
        connection.stateUpdateHandler = { [weak self] state in
            if state == .cancelled || state == .failed(NWError.posix(.ECANCELED)) {
                self?.drop(connectionId: id)
            }
        }
        connection.start(queue: queue)
        scheduleHeadTimeout(connectionId: id)
        receiveHead(connection, id: id, buffer: Data())
    }

    private func receiveHead(_ connection: NWConnection, id: Int, buffer: Data) {
        var head = buffer
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] content, _, isComplete, error in
            guard let self else { return }
            if let content, !content.isEmpty {
                head.append(content)
            }
            if head.count > Self.maxHeadBytes || error != nil {
                self.drop(connectionId: id)
                connection.cancel()
                return
            }
            if let end = head.range(of: Data("\r\n\r\n".utf8)) {
                // `Connection: close` always: one head, one response, no pipelining.
                self.headReceived.insert(id)
                self.onHead?(id, head.subdata(in: head.startIndex..<end.upperBound))
                self.scheduleResponseTimeout(connectionId: id)
                return
            }
            if isComplete {
                self.drop(connectionId: id)
                connection.cancel()
                return
            }
            self.receiveHead(connection, id: id, buffer: head)
        }
    }

    private func scheduleResponseTimeout(connectionId id: Int) {
        queue.asyncAfter(deadline: .now() + Self.responseTimeoutSeconds) { [weak self] in
            guard let self, let connection = self.connections[id] else { return }
            // The bridge never answered: drop instead of stalling playback.
            // (Connections already streaming have moved to `streaming` and are not timed out here.)
            self.drop(connectionId: id)
            connection.cancel()
        }
    }

    private func scheduleHeadTimeout(connectionId id: Int) {
        queue.asyncAfter(deadline: .now() + Self.headTimeoutSeconds) { [weak self] in
            guard let self, !self.headReceived.contains(id), let connection = self.connections[id] else { return }
            // Still waiting on the request head: drop idle client.
            self.drop(connectionId: id)
            connection.cancel()
        }
    }

    private func drop(connectionId id: Int) {
        queue.async { [weak self] in
            self?.connections.removeValue(forKey: id)
            self?.streaming.removeValue(forKey: id)
            self?.headReceived.remove(id)
        }
    }
}

public enum LoopbackRangeServerError: Error {
    case cancelled
    case notReady
    case noPort
}

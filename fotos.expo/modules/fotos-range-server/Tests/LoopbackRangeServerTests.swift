import XCTest
@testable import FotosRangeServerCore
import Network

/// Loopback TCP helpers (blocking POSIX, no expectations needed for I/O).
private func openClient(port: Int) -> Int32 {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    XCTAssertGreaterThanOrEqual(fd, 0)
    var timeout = timeval(tv_sec: 5, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = UInt16(port).bigEndian
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    let connected = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
    }
    XCTAssertEqual(connected, 0)
    return fd
}

private func writeAll(_ fd: Int32, _ bytes: [UInt8]) {
    var offset = 0
    while offset < bytes.count {
        let written = bytes.withUnsafeBufferPointer {
            send(fd, $0.baseAddress! + offset, bytes.count - offset, 0)
        }
        XCTAssertGreaterThan(written, 0)
        offset += written
    }
}

private func readAll(_ fd: Int32) -> Data {
    var out = Data()
    var chunk = [UInt8](repeating: 0, count: 65536)
    while true {
        let count = recv(fd, &chunk, chunk.count, 0)
        if count <= 0 { break }
        out.append(contentsOf: chunk.prefix(count))
    }
    return out
}

final class LoopbackRangeServerTests: XCTestCase {
    func testStartBindsLoopbackEphemeralPort() throws {
        let server = LoopbackRangeServer()
        let port = try server.start()
        XCTAssertGreaterThan(port, 0)
        server.revoke()
    }

    func testHeadRelayAndSingleResponse() throws {
        let server = LoopbackRangeServer()
        let port = try server.start()
        let headed = XCTestExpectation(description: "onHead fires with the request head")
        var seenId = -1
        var seenHead = Data()
        server.onHead = { id, head in
            seenId = id
            seenHead = head
            headed.fulfill()
        }
        let fd = openClient(port: port)
        defer { close(fd) }
        let request = Array("GET /?lease=abc HTTP/1.1\r\nRange: bytes=0-9\r\n\r\n".utf8)
        writeAll(fd, request)
        wait(for: [headed], timeout: 5)
        XCTAssertGreaterThan(seenId, 0)
        XCTAssertEqual(String(data: seenHead, encoding: .utf8), String(bytes: request, encoding: .utf8))
        server.revoke()
    }

    func testRespondStreamsExactHeadAndBodyThenCloses() throws {
        let server = LoopbackRangeServer()
        let port = try server.start()
        let headed = XCTestExpectation(description: "onHead fires")
        server.onHead = { id, _ in
            headed.fulfill()
            server.respond(
                connectionId: id,
                head: Data("HTTP/1.1 206 Partial Content\r\nContent-Length: 10\r\nConnection: close\r\n\r\n".utf8),
                body: Data(0..<10))
        }
        let fd = openClient(port: port)
        defer { close(fd) }
        writeAll(fd, Array("GET / HTTP/1.1\r\nRange: bytes=0-9\r\n\r\n".utf8))
        wait(for: [headed], timeout: 5)
        let response = readAll(fd)
        XCTAssertTrue(response.starts(with: Data("HTTP/1.1 206".utf8)))
        XCTAssertEqual(response.suffix(10), Data(0..<10))
        // Connection closed after the single response.
        var probe: UInt8 = 0
        XCTAssertLessThanOrEqual(recv(fd, &probe, 1, 0), 0)
        server.revoke()
    }

    func testOversizedHeadNeverReachesTheHandler() throws {
        let server = LoopbackRangeServer()
        let port = try server.start()
        var fired = false
        server.onHead = { _, _ in fired = true }
        let fd = openClient(port: port)
        defer { close(fd) }
        writeAll(fd, Array("GET / HTTP/1.1\r\nX-Pad: ".utf8) + [UInt8](repeating: UInt8(ascii: "a"), count: 70 * 1024))
        // Drained until the server closes for exceeding the 64 KiB head cap.
        _ = readAll(fd)
        XCTAssertFalse(fired)
        server.revoke()
    }

    func testRevokeDropsListenersAndConnections() throws {
        let server = LoopbackRangeServer()
        let port = try server.start()
        // A live server answers immediately; after revoke nothing may answer.
        server.onHead = { id, _ in
            server.respond(connectionId: id,
                head: Data("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8),
                body: nil)
        }
        server.revoke()
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        defer { close(fd) }
        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = UInt16(port).bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let connected = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard connected == 0 else { return }
        // connect() may still complete while the kernel tears the socket down;
        // the property that must hold is that no live server answers.
        writeAll(fd, Array("GET / HTTP/1.1\r\n\r\n".utf8))
        XCTAssertLessThanOrEqual(readAll(fd).count, 0, "revoked server must not answer")
    }

    func testRespondToUnknownConnectionIsIgnored() throws {
        let server = LoopbackRangeServer()
        _ = try server.start()
        server.respond(connectionId: 424242, head: Data("HTTP/1.1 200 OK\r\n\r\n".utf8), body: nil)
        server.revoke()
    }

    func testRespondFileStreamsMultiChunkSliceFromFileUri() throws {
        let tempUrl = FileManager.default.temporaryDirectory
            .appendingPathComponent("fotos-range-test-\(UUID().uuidString).bin")
        let fileBytes = Data((0..<(200 * 1024)).map { UInt8($0 & 0xff) })
        try fileBytes.write(to: tempUrl)
        defer { try? FileManager.default.removeItem(at: tempUrl) }

        let server = LoopbackRangeServer()
        let port = try server.start()
        defer { server.revoke() }

        let start: UInt64 = 1000
        let end: UInt64 = 150_000
        let expectedLength = Int(end - start + 1)
        let headed = XCTestExpectation(description: "onHead fires for file range")
        server.onHead = { id, _ in
            headed.fulfill()
            let head = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes \(start)-\(end)/\(fileBytes.count)\r\nContent-Length: \(expectedLength)\r\nConnection: close\r\n\r\n"
            server.respondFile(
                connectionId: id,
                head: Data(head.utf8),
                filePath: tempUrl.absoluteString,
                start: start,
                endInclusive: end)
        }
        let fd = openClient(port: port)
        defer { close(fd) }
        writeAll(fd, Array("GET / HTTP/1.1\r\nRange: bytes=\(start)-\(end)\r\n\r\n".utf8))
        wait(for: [headed], timeout: 5)
        let response = readAll(fd)
        let delimiter = Data("\r\n\r\n".utf8)
        guard let split = response.range(of: delimiter) else {
            XCTFail("missing HTTP head delimiter")
            return
        }
        let body = response.subdata(in: split.upperBound..<response.endIndex)
        XCTAssertEqual(body.count, expectedLength)
        XCTAssertEqual(body, fileBytes.subdata(in: Int(start)..<(Int(end) + 1)))
    }

    func testAllowedRemoteFilterAcceptsPrivateLanAndRejectsPublic() {
        XCTAssertTrue(LoopbackRangeServer.isAllowedRemoteHost("127.0.0.1"))
        XCTAssertTrue(LoopbackRangeServer.isAllowedRemoteHost("::1"))
        XCTAssertTrue(LoopbackRangeServer.isAllowedRemoteHost("10.0.0.5"))
        XCTAssertTrue(LoopbackRangeServer.isAllowedRemoteHost("172.16.0.1"))
        XCTAssertTrue(LoopbackRangeServer.isAllowedRemoteHost("172.31.255.254"))
        XCTAssertTrue(LoopbackRangeServer.isAllowedRemoteHost("192.168.178.23"))
        XCTAssertTrue(LoopbackRangeServer.isAllowedRemoteHost("169.254.1.2"))
        XCTAssertTrue(LoopbackRangeServer.isAllowedRemoteHost("::ffff:192.168.178.23"))
        XCTAssertTrue(LoopbackRangeServer.isAllowedRemoteHost("fe80::1%en0"))
        XCTAssertTrue(LoopbackRangeServer.isAllowedRemoteHost("fd12:3456:789a::1"))

        XCTAssertFalse(LoopbackRangeServer.isAllowedRemoteHost("8.8.8.8"))
        XCTAssertFalse(LoopbackRangeServer.isAllowedRemoteHost("1.1.1.1"))
        XCTAssertFalse(LoopbackRangeServer.isAllowedRemoteHost("172.32.0.1"))
        XCTAssertFalse(LoopbackRangeServer.isAllowedRemoteHost("192.169.0.1"))
        XCTAssertFalse(LoopbackRangeServer.isAllowedRemoteHost("::ffff:8.8.8.8"))
        XCTAssertFalse(LoopbackRangeServer.isAllowedRemoteHost("2001:4860:4860::8888"))
        XCTAssertFalse(LoopbackRangeServer.isAllowedRemoteHost(""))

        XCTAssertTrue(LoopbackRangeServer.isAllowedRemoteHost(LoopbackRangeServer.resolveLanHost()))
    }
}

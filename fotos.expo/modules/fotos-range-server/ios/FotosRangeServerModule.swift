import ExpoModulesCore

/// Expo bridge for the LAN HTTP/1.1 range server (`FotosRangeServerCore`).
///
/// JS owns every protocol decision: `serve` starts one listener and returns
/// its LAN URL (`http://<lan-ip>:<port>/`); each accepted head arrives as an
/// `onConnectionHead` event; `respond` writes a small head/body response;
/// `respondFile` streams `[start, end]` natively from a local file URI in
/// 64 KiB chunks without crossing the JS bridge; `revoke` drops the listener
/// and immediately cancels all active connections.
public final class FotosRangeServerModule: Module {
    private var servers: [Int: LoopbackRangeServer] = [:]
    private let lock = NSLock()

    public func definition() -> ModuleDefinition {
        Name("FotosRangeServer")
        Events("onConnectionHead")
        AsyncFunction("serve") { () -> [String: Any] in
            let server = LoopbackRangeServer()
            let port = try server.start()
            let host = LoopbackRangeServer.resolveLanHost()
            server.onHead = { [weak self] connectionId, head in
                self?.sendEvent("onConnectionHead", [
                    "port": port,
                    "connectionId": connectionId,
                    "head": head.base64EncodedString(),
                ])
            }
            self.lock.lock()
            self.servers[port] = server
            self.lock.unlock()
            return ["port": port, "url": "http://\(host):\(port)/"]
        }
        AsyncFunction("respond") { (port: Int, connectionId: Int, head: String, body: String?) in
            guard let headData = Data(base64Encoded: head) else {
                throw FotosRangeServerError.malformedHead
            }
            let bodyData = try body.map { base64 -> Data in
                guard let data = Data(base64Encoded: base64) else {
                    throw FotosRangeServerError.malformedBody
                }
                return data
            }
            self.lock.lock()
            let server = self.servers[port]
            self.lock.unlock()
            server?.respond(connectionId: connectionId, head: headData, body: bodyData)
        }
        AsyncFunction("respondFile") { (port: Int, connectionId: Int, head: String, fileUri: String, start: Double, end: Double) in
            guard let headData = Data(base64Encoded: head) else {
                throw FotosRangeServerError.malformedHead
            }
            guard start.isFinite, end.isFinite, start >= 0, end >= start,
                  start.rounded() == start, end.rounded() == end else {
                throw FotosRangeServerError.invalidRange
            }
            self.lock.lock()
            let server = self.servers[port]
            self.lock.unlock()
            server?.respondFile(
                connectionId: connectionId,
                head: headData,
                filePath: fileUri,
                start: UInt64(start),
                endInclusive: UInt64(end)
            )
        }
        AsyncFunction("revoke") { (port: Int) in
            self.lock.lock()
            let server = self.servers.removeValue(forKey: port)
            self.lock.unlock()
            server?.revoke()
        }
    }
}

public enum FotosRangeServerError: Error {
    case malformedHead
    case malformedBody
    case invalidRange
}

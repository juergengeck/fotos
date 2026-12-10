package expo.modules.fotosrangeserver

import android.os.Bundle
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Expo bridge for the private-LAN HTTP/1.1 range server ([LoopbackRangeServer]).
 *
 * The module owns TCP only: `serve` starts one listener and returns its LAN
 * URL (`http://<lan-ip>:<port>/`), each accepted head arrives as an
 * `onConnectionHead` event, `respond` writes a small head/body response,
 * `respondFile` streams `[start, end]` natively from a local file URI in
 * 64 KiB chunks without crossing the JS bridge, and `revoke` drops the
 * listener and every active connection.
 */
class FotosRangeServerModule : Module() {
    private val lock = Any()
    private val servers = mutableMapOf<Int, LoopbackRangeServer>()

    override fun definition() = ModuleDefinition {
        Name("FotosRangeServer")
        Events("onConnectionHead")

        AsyncFunction("serve") {
            val server = LoopbackRangeServer()
            val port = server.start()
            val host = LoopbackRangeServer.resolveLanHost()
            server.onHead = { connectionId, head ->
                val payload = Bundle().apply {
                    putInt("port", port)
                    putInt("connectionId", connectionId)
                    putString("head", Base64.encodeToString(head, Base64.NO_WRAP))
                }
                sendEvent("onConnectionHead", payload)
            }
            synchronized(lock) { servers[port] = server }
            mapOf("port" to port, "url" to "http://$host:$port/")
        }

        AsyncFunction("respond") { port: Int, connectionId: Int, head: String, body: String? ->
            val headBytes = try {
                Base64.decode(head, Base64.NO_WRAP)
            } catch (_: IllegalArgumentException) {
                return@AsyncFunction
            }
            val bodyBytes = body?.let {
                try {
                    Base64.decode(it, Base64.NO_WRAP)
                } catch (_: IllegalArgumentException) {
                    return@AsyncFunction
                }
            }
            val server = synchronized(lock) { servers[port] }
            server?.respond(connectionId, headBytes, bodyBytes)
        }

        AsyncFunction("respondFile") { port: Int, connectionId: Int, head: String, fileUri: String, start: Double, end: Double ->
            val headBytes = try {
                Base64.decode(head, Base64.NO_WRAP)
            } catch (_: IllegalArgumentException) {
                return@AsyncFunction
            }
            if (!start.isFinite() || !end.isFinite() || start < 0.0 || end < start ||
                start % 1.0 != 0.0 || end % 1.0 != 0.0
            ) {
                return@AsyncFunction
            }
            val server = synchronized(lock) { servers[port] }
            server?.respondFile(connectionId, headBytes, fileUri, start.toLong(), end.toLong())
        }

        AsyncFunction("revoke") { port: Int ->
            val server = synchronized(lock) { servers.remove(port) }
            server?.revoke()
        }
    }
}

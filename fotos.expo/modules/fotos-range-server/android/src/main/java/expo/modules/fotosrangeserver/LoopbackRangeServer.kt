package expo.modules.fotosrangeserver

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * Pure-JVM private-LAN HTTP/1.1 range transport for Fire TV media streaming.
 *
 * No Android or Expo imports: this file compiles with plain kotlinc/javac
 * semantics and is unit-tested on the JVM. Protocol logic (range parsing,
 * lease auth, response heads) lives in TypeScript
 * (`@refinio/fotos.core/range-server`, the single implementation); this core
 * owns TCP only: accept loopback or private-LAN remotes, read one bounded
 * request head, relay it, stream either a small in-memory response or a local
 * file range directly in 64 KiB chunks, and close.
 */
class LoopbackRangeServer {
    companion object {
        /** Largest accepted request head; larger reads close the connection. */
        const val MAX_HEAD_BYTES = 64 * 1024

        /** Chunk size for native file-range streaming (bounded RAM). */
        const val STREAM_CHUNK_BYTES = 64 * 1024

        /** First-byte grace before an idle accepted connection is dropped. */
        const val HEAD_TIMEOUT_MS = 15_000

        /** Grace for the JS bridge to answer an accepted head. */
        const val RESPONSE_TIMEOUT_MS = 30_000L

        private val CRLFCRLF = byteArrayOf(13, 10, 13, 10)

        /**
         * True for loopback, RFC1918 private IPv4, link-local, and IPv6 ULA/link-local
         * addresses (including IPv4-mapped IPv6). Public internet addresses are rejected.
         */
        fun isAllowedRemote(addr: InetAddress): Boolean {
            if (addr.isLoopbackAddress || addr.isLinkLocalAddress || addr.isSiteLocalAddress) {
                return true
            }
            val bytes = addr.address
            if (bytes.size == 4) {
                return isAllowedIpv4Bytes(bytes, 0)
            }
            if (bytes.size == 16) {
                val isV4Mapped = (0 until 10).all { bytes[it].toInt() == 0 } &&
                    (bytes[10].toInt() and 0xff) == 0xff &&
                    (bytes[11].toInt() and 0xff) == 0xff
                if (isV4Mapped) {
                    return isAllowedIpv4Bytes(bytes, 12)
                }
                val b0 = bytes[0].toInt() and 0xff
                val b1 = bytes[1].toInt() and 0xff
                // fc00::/7 Unique Local Address
                if ((b0 and 0xfe) == 0xfc) return true
                // fe80::/10 Link-Local
                if (b0 == 0xfe && (b1 and 0xc0) == 0x80) return true
            }
            return false
        }

        private fun isAllowedIpv4Bytes(bytes: ByteArray, offset: Int): Boolean {
            val b0 = bytes[offset].toInt() and 0xff
            val b1 = bytes[offset + 1].toInt() and 0xff
            if (b0 == 127) return true
            if (b0 == 10) return true
            if (b0 == 172 && (b1 and 0xf0) == 16) return true
            if (b0 == 192 && b1 == 168) return true
            if (b0 == 169 && b1 == 254) return true
            return false
        }

        private fun isRfc1918Ipv4(addr: Inet4Address): Boolean {
            val bytes = addr.address
            val b0 = bytes[0].toInt() and 0xff
            val b1 = bytes[1].toInt() and 0xff
            return b0 == 10 || (b0 == 172 && (b1 and 0xf0) == 16) || (b0 == 192 && b1 == 168)
        }

        /**
         * Discovers the best active private-LAN IPv4 address for advertising to Fire TV.
         * Prefers Wi-Fi/Ethernet (`wlan0`, `en0`, `wlan*`, `eth*`, `en*`) and falls back to `127.0.0.1`.
         */
        fun resolveLanHost(): String {
            val interfaces = try {
                NetworkInterface.getNetworkInterfaces()
            } catch (_: Exception) {
                null
            } ?: return "127.0.0.1"

            var preferred: String? = null
            var fallback: String? = null
            while (interfaces.hasMoreElements()) {
                val iface = interfaces.nextElement()
                val usable = try {
                    iface.isUp && !iface.isLoopback && !iface.isVirtual
                } catch (_: Exception) {
                    false
                }
                if (!usable) continue
                val name = iface.name ?: ""
                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr !is Inet4Address || !isRfc1918Ipv4(addr)) continue
                    val host = addr.hostAddress ?: continue
                    if (name == "wlan0" || name == "en0") return host
                    if (name.startsWith("wlan") || name.startsWith("eth") || name.startsWith("en")) {
                        if (preferred == null) preferred = host
                    } else if (!name.startsWith("rmnet") && !name.startsWith("tun") && !name.startsWith("pdp")) {
                        if (fallback == null) fallback = host
                    }
                }
            }
            return preferred ?: fallback ?: "127.0.0.1"
        }

        internal fun resolveLocalFilePath(filePath: String): String {
            if (filePath.startsWith("file:")) {
                return try {
                    URI(filePath).path ?: filePath
                } catch (_: Exception) {
                    filePath
                }
            }
            return filePath
        }
    }

    /** Fired once per accepted connection when `\r\n\r\n` completes the head. */
    @Volatile
    var onHead: ((Int, ByteArray) -> Unit)? = null

    private val lock = Any()
    private var serverSocket: ServerSocket? = null
    private val connections = HashMap<Int, Socket>()
    private val streaming = HashMap<Int, Socket>()
    private var nextId = 1
    private var acceptThread: Thread? = null
    private var timers: ScheduledExecutorService? = null

    /**
     * Binds an ephemeral TCP port accepting loopback and private-LAN remotes.
     * Returns the bound port.
     */
    fun start(): Int {
        synchronized(lock) {
            serverSocket?.let { if (!it.isClosed) return it.localPort }
            val socket = ServerSocket(0, 50)
            serverSocket = socket
            if (timers == null || timers!!.isShutdown) {
                timers = Executors.newSingleThreadScheduledExecutor { runnable ->
                    Thread(runnable, "fotos-range-server-timer").apply { isDaemon = true }
                }
            }
            acceptThread = Thread({ acceptLoop() }, "fotos-range-server-accept").apply {
                isDaemon = true
                start()
            }
            return socket.localPort
        }
    }

    /** Writes one response head plus an optional small body, then closes. Unknown ids are ignored. */
    fun respond(connectionId: Int, head: ByteArray, body: ByteArray?) {
        val socket = synchronized(lock) {
            val candidate = connections.remove(connectionId) ?: return
            streaming[connectionId] = candidate
            candidate
        }
        try {
            val out = socket.getOutputStream()
            out.write(head)
            if (body != null && body.isNotEmpty()) {
                out.write(body)
            }
            out.flush()
        } catch (_: IOException) {
            // Best effort: the receiver went away.
        } finally {
            synchronized(lock) { streaming.remove(connectionId) }
            closeQuietly(socket)
        }
    }

    /**
     * Streams one response head plus `[start, endInclusive]` directly from a local file
     * in 64 KiB chunks on a worker thread, then closes. Never loads the file into RAM.
     */
    fun respondFile(
        connectionId: Int,
        head: ByteArray,
        filePath: String,
        start: Long,
        endInclusive: Long,
    ) {
        val socket = synchronized(lock) {
            val candidate = connections.remove(connectionId) ?: return
            streaming[connectionId] = candidate
            candidate
        }
        if (start < 0 || endInclusive < start) {
            synchronized(lock) { streaming.remove(connectionId) }
            closeQuietly(socket)
            return
        }
        Thread({
            try {
                val file = File(resolveLocalFilePath(filePath))
                if (!file.isFile || endInclusive >= file.length()) {
                    return@Thread
                }
                RandomAccessFile(file, "r").use { raf ->
                    raf.seek(start)
                    val out = socket.getOutputStream()
                    out.write(head)
                    val buffer = ByteArray(STREAM_CHUNK_BYTES)
                    var remaining = (endInclusive - start) + 1L
                    while (remaining > 0L) {
                        val active = synchronized(lock) { streaming.containsKey(connectionId) }
                        if (!active) break
                        val toRead = minOf(buffer.size.toLong(), remaining).toInt()
                        val read = raf.read(buffer, 0, toRead)
                        if (read <= 0) break
                        out.write(buffer, 0, read)
                        remaining -= read.toLong()
                    }
                    out.flush()
                }
            } catch (_: IOException) {
                // Best effort: receiver disconnected or lease was revoked mid-stream.
            } finally {
                synchronized(lock) { streaming.remove(connectionId) }
                closeQuietly(socket)
            }
        }, "fotos-range-server-stream-$connectionId").apply {
            isDaemon = true
            start()
        }
    }

    /** Closes the listener and every accepted or actively streaming connection. Idempotent. */
    fun revoke() {
        val listener: ServerSocket?
        val open: List<Socket>
        synchronized(lock) {
            listener = serverSocket
            serverSocket = null
            open = connections.values.toList() + streaming.values.toList()
            connections.clear()
            streaming.clear()
        }
        try {
            listener?.close()
        } catch (_: IOException) {
        }
        for (socket in open) {
            closeQuietly(socket)
        }
        try {
            acceptThread?.join(1000)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        acceptThread = null
        timers?.shutdownNow()
        timers = null
    }

    private fun acceptLoop() {
        while (true) {
            val listener = synchronized(lock) { serverSocket } ?: return
            val socket: Socket
            try {
                socket = listener.accept()
            } catch (_: IOException) {
                return
            }
            // Security invariant: only loopback and private-LAN peers may connect;
            // public remotes are dropped before a single head byte is read.
            if (!isAllowedRemote(socket.inetAddress)) {
                closeQuietly(socket)
                continue
            }
            val id: Int
            synchronized(lock) {
                id = nextId++
                connections[id] = socket
            }
            Thread({ readHead(id, socket) }, "fotos-range-server-conn-$id").apply {
                isDaemon = true
                start()
            }
        }
    }

    private fun readHead(id: Int, socket: Socket) {
        try {
            socket.soTimeout = HEAD_TIMEOUT_MS
            val input = socket.getInputStream()
            val head = ByteArrayOutputStream()
            val chunk = ByteArray(8192)
            while (true) {
                val read = try {
                    input.read(chunk)
                } catch (_: SocketTimeoutException) {
                    break
                }
                if (read < 0) break
                head.write(chunk, 0, read)
                if (head.size() > MAX_HEAD_BYTES) {
                    drop(id)
                    return
                }
                val end = indexOf(head, CRLFCRLF)
                if (end >= 0) {
                    // `Connection: close` always: one head, one response, no
                    // pipelining — bytes past the delimiter are discarded.
                    val bytes = head.toByteArray().copyOfRange(0, end + CRLFCRLF.size)
                    onHead?.invoke(id, bytes)
                    scheduleResponseTimeout(id)
                    return
                }
            }
            drop(id)
        } catch (_: IOException) {
            drop(id)
        }
    }

    private fun scheduleResponseTimeout(id: Int) {
        try {
            timers?.schedule({
                val socket = synchronized(lock) { connections.remove(id) }
                if (socket != null) {
                    closeQuietly(socket)
                }
            }, RESPONSE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        } catch (_: Exception) {
            // Scheduler gone (revoked): the connection is already closed.
        }
    }

    private fun drop(id: Int) {
        val socket = synchronized(lock) {
            connections.remove(id) ?: streaming.remove(id)
        }
        if (socket != null) {
            closeQuietly(socket)
        }
    }

    private fun closeQuietly(socket: Socket) {
        try {
            socket.close()
        } catch (_: IOException) {
        }
    }

    private fun indexOf(haystack: ByteArrayOutputStream, needle: ByteArray): Int {
        val bytes = haystack.toByteArray()
        if (bytes.size < needle.size) return -1
        outer@ for (start in 0..bytes.size - needle.size) {
            for (offset in needle.indices) {
                if (bytes[start + offset] != needle[offset]) continue@outer
            }
            return start
        }
        return -1
    }
}

package expo.modules.fotosrangeserver

import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

private fun check(condition: Boolean, message: String) {
    if (!condition) throw AssertionError(message)
}

private fun openClient(port: Int): Socket {
    val socket = Socket()
    socket.soTimeout = 5000
    socket.connect(java.net.InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 5000)
    return socket
}

private fun writeAll(socket: Socket, bytes: ByteArray) {
    val out = socket.getOutputStream()
    var offset = 0
    while (offset < bytes.size) {
        val chunk = minOf(8192, bytes.size - offset)
        out.write(bytes, offset, chunk)
        offset += chunk
    }
    out.flush()
}

private fun readAll(socket: Socket): ByteArray {
    val out = ByteArrayOutputStream()
    val chunk = ByteArray(65536)
    while (true) {
        val read = try {
            socket.getInputStream().read(chunk)
        } catch (_: java.net.SocketTimeoutException) {
            break
        }
        if (read < 0) break
        out.write(chunk, 0, read)
    }
    return out.toByteArray()
}

fun main() {
    var passed = 0
    fun test(name: String, body: () -> Unit) {
        try {
            body()
            passed++
            println("ok - $name")
        } catch (error: Throwable) {
            println("FAIL - $name: ${error.message}")
            throw error
        }
    }

    test("start binds loopback ephemeral port") {
        val server = LoopbackRangeServer()
        val port = server.start()
        check(port > 0, "expected ephemeral port, got $port")
        server.revoke()
    }

    test("head relay carries the exact head bytes") {
        val server = LoopbackRangeServer()
        val port = server.start()
        val seen = AtomicReference<ByteArray?>(null)
        val seenId = AtomicInteger(-1)
        val latch = CountDownLatch(1)
        val request = "GET /?lease=abc HTTP/1.1\r\nRange: bytes=0-9\r\n\r\n".toByteArray(Charsets.US_ASCII)
        server.onHead = { id, head ->
            seenId.set(id)
            seen.set(head)
            latch.countDown()
        }
        openClient(port).use { socket ->
            writeAll(socket, request)
            check(latch.await(5, TimeUnit.SECONDS), "onHead never fired")
        }
        check(seenId.get() > 0, "expected connection id")
        check(seen.get()!!.contentEquals(request), "head bytes changed in transit")
        server.revoke()
    }

    test("respond streams exact head and body then closes") {
        val server = LoopbackRangeServer()
        val port = server.start()
        val latched = CountDownLatch(1)
        server.onHead = { id, _ ->
            latched.countDown()
            server.respond(
                id,
                "HTTP/1.1 206 Partial Content\r\nContent-Length: 10\r\nConnection: close\r\n\r\n".toByteArray(Charsets.US_ASCII),
                ByteArray(10) { it.toByte() },
            )
        }
        openClient(port).use { socket ->
            writeAll(socket, "GET / HTTP/1.1\r\nRange: bytes=0-9\r\n\r\n".toByteArray(Charsets.US_ASCII))
            check(latched.await(5, TimeUnit.SECONDS), "onHead never fired")
            val response = readAll(socket)
            val head = "HTTP/1.1 206 Partial Content".toByteArray(Charsets.US_ASCII)
            check(response.size >= head.size + 10, "short response: ${response.size}")
            check(response.copyOfRange(0, head.size).contentEquals(head), "status line wrong")
            check(response.copyOfRange(response.size - 10, response.size).contentEquals(ByteArray(10) { it.toByte() }), "body wrong")
            check(socket.getInputStream().read() < 0, "connection should be closed after the response")
        }
        server.revoke()
    }

    test("oversized head never reaches the handler") {
        val server = LoopbackRangeServer()
        val port = server.start()
        val fired = AtomicBoolean(false)
        server.onHead = { _, _ -> fired.set(true) }
        openClient(port).use { socket ->
            val padding = ByteArray(70 * 1024) { 'a'.code.toByte() }
            writeAll(socket, "GET / HTTP/1.1\r\nX-Pad: ".toByteArray(Charsets.US_ASCII) + padding)
            readAll(socket)
        }
        check(!fired.get(), "oversized head reached the handler")
        server.revoke()
    }

    test("revoked server answers nothing") {
        val server = LoopbackRangeServer()
        val port = server.start()
        server.onHead = { id, _ ->
            server.respond(
                id,
                "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray(Charsets.US_ASCII),
                null,
            )
        }
        server.revoke()
        val socket = Socket()
        try {
            socket.soTimeout = 3000
            try {
                socket.connect(java.net.InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 3000)
            } catch (_: java.net.ConnectException) {
                return@test
            }
            writeAll(socket, "GET / HTTP/1.1\r\n\r\n".toByteArray(Charsets.US_ASCII))
            check(readAll(socket).isEmpty(), "revoked server answered")
        } finally {
            try {
                socket.close()
            } catch (_: Exception) {
            }
        }
    }

    test("respond to unknown connection is ignored") {
        val server = LoopbackRangeServer()
        server.start()
        server.respond(424242, "HTTP/1.1 200 OK\r\n\r\n".toByteArray(Charsets.US_ASCII), null)
        server.revoke()
    }

    test("respondFile streams multi-chunk slice from file URI") {
        val temp = java.io.File.createTempFile("fotos-range-test-", ".bin")
        try {
            val fileBytes = ByteArray(200 * 1024) { (it and 0xff).toByte() }
            temp.writeBytes(fileBytes)
            val server = LoopbackRangeServer()
            val port = server.start()
            val start = 1000L
            val end = 150_000L
            val expectedLength = (end - start + 1L).toInt()
            val latched = CountDownLatch(1)
            server.onHead = { id, _ ->
                latched.countDown()
                val head = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes $start-$end/${fileBytes.size}\r\nContent-Length: $expectedLength\r\nConnection: close\r\n\r\n"
                server.respondFile(
                    id,
                    head.toByteArray(Charsets.US_ASCII),
                    temp.toURI().toString(),
                    start,
                    end,
                )
            }
            openClient(port).use { socket ->
                writeAll(socket, "GET / HTTP/1.1\r\nRange: bytes=$start-$end\r\n\r\n".toByteArray(Charsets.US_ASCII))
                check(latched.await(5, TimeUnit.SECONDS), "onHead never fired for file range")
                val response = readAll(socket)
                val delimiter = "\r\n\r\n".toByteArray(Charsets.US_ASCII)
                var split = -1
                for (i in 0..response.size - delimiter.size) {
                    if (response[i] == delimiter[0] && response[i + 1] == delimiter[1] &&
                        response[i + 2] == delimiter[2] && response[i + 3] == delimiter[3]
                    ) {
                        split = i + delimiter.size
                        break
                    }
                }
                check(split > 0, "missing HTTP head delimiter")
                val body = response.copyOfRange(split, response.size)
                check(body.size == expectedLength, "expected $expectedLength bytes, got ${body.size}")
                check(body.contentEquals(fileBytes.copyOfRange(start.toInt(), end.toInt() + 1)), "file slice bytes mismatch")
            }
            server.revoke()
        } finally {
            temp.delete()
        }
    }

    test("allowed remote filter accepts private LAN and rejects public IPs") {
        for (allowed in listOf("127.0.0.1", "::1", "10.0.0.5", "172.16.0.1", "172.31.255.254", "192.168.178.23", "169.254.1.2", "fe80::1", "fd12:3456:789a::1")) {
            check(LoopbackRangeServer.isAllowedRemote(InetAddress.getByName(allowed)), "should allow $allowed")
        }
        for (rejected in listOf("8.8.8.8", "1.1.1.1", "172.32.0.1", "192.169.0.1", "2001:4860:4860::8888")) {
            check(!LoopbackRangeServer.isAllowedRemote(InetAddress.getByName(rejected)), "should reject $rejected")
        }
        val lanHost = LoopbackRangeServer.resolveLanHost()
        check(LoopbackRangeServer.isAllowedRemote(InetAddress.getByName(lanHost)), "resolveLanHost returned disallowed host: $lanHost")
    }

    println("passed $passed/8")
}

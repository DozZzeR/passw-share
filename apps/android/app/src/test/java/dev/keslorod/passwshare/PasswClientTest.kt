package dev.keslorod.passwshare

import dev.keslorod.passwshare.data.ApiException
import dev.keslorod.passwshare.data.PasswClient
import dev.keslorod.passwshare.data.Session
import dev.keslorod.passwshare.data.SessionStore
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread

private class MemoryStore(var session: Session?) : SessionStore {
    override fun load() = session
    override fun save(session: Session) {
        this.session = session
    }
}

/** A minimal HTTP server: enough of one to see what the client sends and to answer it. */
private class FakeServer(private val answer: (request: String, bearer: String?) -> Pair<Int, String>) {
    private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    val url = "http://127.0.0.1:${socket.localPort}"
    val seen = mutableListOf<String>()
    val types = mutableListOf<String?>()

    private val worker = thread {
        while (!socket.isClosed) {
            val connection = runCatching { socket.accept() }.getOrNull() ?: break
            connection.use {
                val input = it.getInputStream().bufferedReader()
                val request = input.readLine()?.substringBeforeLast(' ') ?: return@use
                var bearer: String? = null
                var length = 0
                var type: String? = null
                while (true) {
                    val line = input.readLine() ?: break
                    if (line.isEmpty()) break
                    if (line.startsWith("Authorization: Bearer ")) bearer = line.substringAfter("Bearer ")
                    if (line.startsWith("Content-Type:", ignoreCase = true)) type = line.substringAfter(':').trim()
                    if (line.startsWith("Content-Length:", ignoreCase = true)) length = line.substringAfter(':').trim().toInt()
                }
                repeat(length) { input.read() }
                synchronized(seen) {
                    seen += "$request ${bearer ?: "-"}"
                    types += type
                }
                val (status, body) = answer(request, bearer)
                val head = "HTTP/1.1 $status X\r\nContent-Type: application/json\r\n" +
                    "Content-Length: ${body.toByteArray().size}\r\nConnection: close\r\n\r\n"
                it.getOutputStream().write((head + body).toByteArray())
            }
        }
    }

    fun close() {
        socket.close()
        worker.join(2000)
    }
}

class PasswClientTest {
    private var server: FakeServer? = null

    @After
    fun stop() {
        server?.close()
    }

    private fun serve(answer: (String, String?) -> Pair<Int, String>) = FakeServer(answer).also { server = it }

    private fun rotating() = serve { request, bearer ->
        when {
            request == "POST /auth/refresh" -> 200 to """{"accessToken":"access-2","refreshToken":"refresh-2"}"""
            bearer == "access-2" -> 200 to "[]"
            else -> 401 to """{"error":"AUTHENTICATION_FAILED"}"""
        }
    }

    @Test
    fun `an expired access token is rotated once and the new pair is stored`() {
        val server = rotating()
        val session = Session(server.url, "access-1", "refresh-1", "a@b.test")
        val store = MemoryStore(session)
        PasswClient(store, session).secrets()
        assertEquals("refresh-2", store.session?.refreshToken)
        assertEquals(
            listOf("GET /secrets access-1", "POST /auth/refresh -", "GET /secrets access-2"),
            server.seen,
        )
    }

    @Test
    fun `a pair rotated elsewhere is adopted instead of spending the old token again`() {
        val server = rotating()
        val old = Session(server.url, "access-1", "refresh-1", "a@b.test")
        val store = MemoryStore(old.copy(accessToken = "access-2", refreshToken = "refresh-2"))
        PasswClient(store, old).secrets()
        assertEquals(listOf("GET /secrets access-1", "GET /secrets access-2"), server.seen)
    }

    @Test
    fun `a post with nothing to send is an empty JSON object, never a form`() {
        val server = serve { _, _ -> 200 to """{"password":"pw"}""" }
        val session = Session(server.url, "access-1", "refresh-1", "a@b.test")
        assertEquals("pw", PasswClient(MemoryStore(session), session).reveal("secret-1").password)
        assertEquals(listOf("POST /secrets/secret-1/reveal access-1"), server.seen)
        assertEquals(listOf<String?>("application/json"), server.types)
    }

    @Test
    fun `error codes reach the caller and redirects are not followed`() {
        val server = serve { request, _ ->
            if (request == "GET /projects") 302 to "" else 429 to """{"error":"RATE_LIMITED"}"""
        }
        val session = Session(server.url, "access-1", "refresh-1", "a@b.test")
        val client = PasswClient(MemoryStore(session), session)
        assertEquals("RATE_LIMITED", assertThrows(ApiException::class.java) { client.secrets() }.code)
        assertEquals(302, assertThrows(ApiException::class.java) { client.projects() }.status)
    }
}

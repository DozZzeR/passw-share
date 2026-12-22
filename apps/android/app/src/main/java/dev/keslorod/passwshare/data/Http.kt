package dev.keslorod.passwshare.data

import org.json.JSONObject
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/** [status] 0 means the server was not reached. [code] is the API's error code. */
class ApiException(val status: Int, val code: String, val retryAfterSeconds: Int? = null) : IOException(code)

private const val TIMEOUT_MS = 15_000
private const val MAX_BODY = 8 * 1024 * 1024
private val errorCode = Regex("^[A-Z][A-Z_]{1,63}$")

/**
 * The only place that talks to the network. Blocking: call off the main thread.
 * Redirects are not followed, so a token is never carried to another address.
 */
fun httpRequest(method: String, url: String, body: JSONObject? = null, bearer: String? = null): String {
    try {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.setRequestProperty("Accept", "application/json")
            if (bearer != null) connection.setRequestProperty("Authorization", "Bearer $bearer")
            if (method == "POST" || method == "PUT" || method == "PATCH") {
                // Android labels a body without a type as a form, which the API refuses (415), and it
                // refuses an empty JSON body too: a call with nothing to say sends an empty object.
                val bytes = (body ?: JSONObject()).toString().toByteArray()
                connection.setRequestProperty("Content-Type", "application/json")
                connection.doOutput = true
                // Also stops the platform from silently re-sending a single-use refresh token.
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            val status = connection.responseCode
            if (status in 200..299) return connection.inputStream?.use(::readText).orEmpty()
            val error = connection.errorStream?.use(::readText).orEmpty()
            val code = runCatching { JSONObject(error).getString("error") }.getOrNull()
                ?.takeIf { status < 500 && errorCode.matches(it) }
                ?: "HTTP_$status"
            throw ApiException(status, code, connection.getHeaderField("Retry-After")?.toIntOrNull())
        } finally {
            connection.disconnect()
        }
    } catch (e: ApiException) {
        throw e
    } catch (e: IOException) {
        throw ApiException(0, "NETWORK_ERROR")
    }
}

private fun readText(stream: InputStream): String {
    val buffer = java.io.ByteArrayOutputStream()
    val chunk = ByteArray(8192)
    while (true) {
        val read = stream.read(chunk)
        if (read < 0) break
        buffer.write(chunk, 0, read)
        if (buffer.size() > MAX_BODY) throw IOException("response too large")
    }
    return buffer.toString("UTF-8")
}

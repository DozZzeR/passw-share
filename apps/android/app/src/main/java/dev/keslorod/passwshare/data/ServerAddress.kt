package dev.keslorod.passwshare.data

import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder

/** Hosts that mean "this development computer"; plain HTTP is accepted for them in debug builds only. */
private val localHosts = setOf("localhost", "10.0.2.2")

/**
 * Normalizes what the user typed or scanned into the API base URL, or null if it must not be used.
 * A bare host gets `https://` and `/api`, the path every Docker install serves the API under.
 */
fun apiBaseUrl(raw: String, allowLocalHttp: Boolean): String? {
    var text = raw.trim()
    if (text.isEmpty()) return null
    if (!text.contains("://")) text = "https://$text"
    val uri = try {
        URI(text)
    } catch (e: URISyntaxException) {
        return null
    }
    val host = uri.host?.lowercase() ?: return null
    if (uri.userInfo != null || uri.query != null || uri.fragment != null) return null
    val scheme = uri.scheme.lowercase()
    if (scheme != "https" && !(scheme == "http" && allowLocalHttp && host in localHosts)) return null
    val port = if (uri.port == -1) "" else ":${uri.port}"
    val path = uri.rawPath.orEmpty().trimEnd('/').ifEmpty { "/api" }
    return "$scheme://$host$port$path"
}

data class ConnectString(val apiBaseUrl: String, val code: String)

/** `passwshare://connect?api=…&code=…`, as the web interface issues it. */
fun parseConnectString(raw: String, allowLocalHttp: Boolean): ConnectString? {
    val prefix = "passwshare://connect?"
    val text = raw.trim()
    if (!text.startsWith(prefix)) return null
    val params = text.removePrefix(prefix).split('&').associate {
        val (key, value) = it.split('=', limit = 2).let { parts -> parts[0] to parts.getOrElse(1) { "" } }
        key to try {
            URLDecoder.decode(value, "UTF-8")
        } catch (e: IllegalArgumentException) {
            return null
        }
    }
    val api = apiBaseUrl(params["api"].orEmpty(), allowLocalHttp) ?: return null
    val code = params["code"].orEmpty()
    return if (code.length in 16..256) ConnectString(api, code) else null
}

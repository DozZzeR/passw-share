package dev.keslorod.passwshare.data

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.net.URISyntaxException

/** What the user typed into the add or edit screen. */
data class SecretDraft(
    val projectId: String,
    val title: String = "",
    val username: String = "",
    val password: String = "",
    val url: String = "",
    val notes: String = "",
) {
    /** Passwords never reach logs, whatever prints the object. */
    override fun toString() = "SecretDraft"
}

private val hostName = Regex("[a-z0-9.-]{1,253}")

private fun hostOf(text: String): String? = try {
    URI(text).host?.lowercase()?.trimEnd('.')
} catch (e: URISyntaxException) {
    null
}

/** The domain autofill matches on: the hostname of the login page. A bare "example.com/login" counts. */
fun loginDomain(url: String): String? {
    val raw = url.trim()
    if (raw.isEmpty()) return null
    return listOf(raw, "https://$raw").firstNotNullOfOrNull { candidate ->
        hostOf(candidate)?.takeIf { hostName.matches(it) && ('.' in it || it == "localhost") }
    }
}

/** Only http(s) addresses without credentials in them are saved. */
fun isValidSecretUrl(url: String): Boolean {
    val uri = try {
        URI(url.trim())
    } catch (e: URISyntaxException) {
        return false
    }
    val scheme = uri.scheme?.lowercase()
    return (scheme == "https" || scheme == "http") && uri.host != null && uri.userInfo == null
}

private fun payload(draft: SecretDraft, fields: List<Pair<String, String>>): JSONObject {
    val payload = JSONObject().put("password", draft.password)
    if (draft.notes.isNotBlank()) payload.put("notes", draft.notes)
    if (fields.isNotEmpty()) {
        payload.put("fields", JSONObject().apply { fields.forEach { (name, value) -> put(name, value) } })
    }
    return payload
}

fun createBody(draft: SecretDraft): JSONObject {
    val body = JSONObject().put("projectId", draft.projectId).put("title", draft.title.trim())
        .put("payload", payload(draft, emptyList()))
    if (draft.url.isNotBlank()) body.put("url", draft.url.trim())
    loginDomain(draft.url)?.let { body.put("domain", it) }
    if (draft.username.isNotBlank()) body.put("username", draft.username.trim())
    return body
}

/**
 * The server takes the domain from the address; an empty address clears both. [before] keeps the extra
 * fields this screen does not show.
 */
fun updateBody(secret: Secret, before: Revealed, draft: SecretDraft, revokeShares: Boolean): JSONObject {
    val body = JSONObject().put("expectedVersion", secret.version).put("title", draft.title.trim())
        .put("username", draft.username.trim()).put("payload", payload(draft, before.fields))
        .put("sharesSeen", JSONArray(secret.knownBy.map { it.id }))
    if (draft.url.isNotBlank()) body.put("url", draft.url.trim())
    if (revokeShares && secret.knownBy.isNotEmpty()) body.put("revokeShares", true)
    return body
}

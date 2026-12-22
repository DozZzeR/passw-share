package dev.keslorod.passwshare.data

import org.json.JSONArray
import org.json.JSONObject

data class Session(val apiBaseUrl: String, val accessToken: String, val refreshToken: String, val email: String) {
    fun toJson(): String = JSONObject()
        .put("apiBaseUrl", apiBaseUrl).put("accessToken", accessToken)
        .put("refreshToken", refreshToken).put("email", email).toString()

    /** Tokens never reach logs, whatever prints the object. */
    override fun toString() = "Session($apiBaseUrl)"

    companion object {
        fun fromJson(text: String): Session = JSONObject(text).let {
            Session(it.getString("apiBaseUrl"), it.getString("accessToken"), it.getString("refreshToken"), it.getString("email"))
        }
    }
}

data class Secret(
    val id: String,
    val projectId: String,
    val title: String,
    val domain: String,
    val username: String,
)

data class Project(val id: String, val name: String, val isPersonal: Boolean)

class Revealed(val password: String, val url: String, val notes: String, val fields: List<Pair<String, String>>)

/** `org.json` turns a JSON null into the string "null"; absent and null both mean empty here. */
private fun JSONObject.text(key: String): String = if (isNull(key)) "" else optString(key)

private fun <T> JSONArray.map(transform: (JSONObject) -> T): List<T> = List(length()) { transform(getJSONObject(it)) }

fun parseSecrets(body: String): List<Secret> = JSONArray(body).map {
    Secret(it.getString("id"), it.getString("projectId"), it.text("title"), it.text("domain"), it.text("username"))
}

fun parseProjects(body: String): List<Project> = JSONArray(body).map {
    Project(it.getString("id"), it.text("name"), it.optBoolean("isPersonal"))
}

fun parseRevealed(body: String): Revealed = JSONObject(body).let { json ->
    val fields = json.optJSONObject("fields")
    Revealed(
        password = json.text("password"),
        url = json.text("url"),
        notes = json.text("notes"),
        fields = fields?.keys()?.asSequence()?.map { it to fields.text(it) }?.toList().orEmpty(),
    )
}

/** Case-insensitive match of every typed word against title, domain and username. */
fun search(secrets: List<Secret>, query: String): List<Secret> {
    val words = query.trim().lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
    return secrets
        .filter { secret ->
            val text = "${secret.title} ${secret.domain} ${secret.username}".lowercase()
            words.all { it in text }
        }
        .sortedBy { it.title.lowercase() }
}

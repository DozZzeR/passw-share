package dev.keslorod.passwshare.data

import org.json.JSONArray
import org.json.JSONObject

data class Session(
    val apiBaseUrl: String,
    val accessToken: String,
    val refreshToken: String,
    val email: String,
    /** Empty in a session stored by the first version of the app; the app asks the server then. */
    val userId: String = "",
) {
    fun toJson(): String = JSONObject()
        .put("apiBaseUrl", apiBaseUrl).put("accessToken", accessToken)
        .put("refreshToken", refreshToken).put("email", email).put("userId", userId).toString()

    /** Tokens never reach logs, whatever prints the object. */
    override fun toString() = "Session($apiBaseUrl)"

    companion object {
        fun fromJson(text: String): Session = JSONObject(text).let {
            Session(
                it.getString("apiBaseUrl"), it.getString("accessToken"), it.getString("refreshToken"),
                it.getString("email"), it.optString("userId"),
            )
        }
    }
}

/** A server this phone is connected to. */
data class Profile(val id: String, val apiBaseUrl: String) {
    val label: String get() = apiBaseUrl.substringAfter("://").substringBefore('/')
}

data class Person(val id: String, val name: String)

data class Secret(
    val id: String,
    val projectId: String,
    val title: String,
    val domain: String,
    val username: String,
    val categoryId: String = "",
    val version: Int = 1,
    /** Who else was given this entry; only its managers are told. */
    val knownBy: List<Person> = emptyList(),
)

data class Project(
    val id: String,
    val name: String,
    val isPersonal: Boolean,
    val createdBy: String = "",
    val description: String = "",
) {
    val label: String get() = if (isPersonal) "My Vault" else name
    val summary: String
        get() = description.ifEmpty {
            if (isPersonal) "Your personal secrets. Only you can see them." else "Shared project."
        }
}

data class Category(val id: String, val name: String)

class Revealed(val password: String, val url: String, val notes: String, val fields: List<Pair<String, String>>)

/** `org.json` turns a JSON null into the string "null"; absent and null both mean empty here. */
private fun JSONObject.text(key: String): String = if (isNull(key)) "" else optString(key)

private fun <T> JSONArray.map(transform: (JSONObject) -> T): List<T> = List(length()) { transform(getJSONObject(it)) }

fun parseSecret(json: JSONObject) = Secret(
    id = json.getString("id"),
    projectId = json.getString("projectId"),
    title = json.text("title"),
    domain = json.text("domain"),
    username = json.text("username"),
    categoryId = json.text("categoryId"),
    version = json.optInt("version", 1),
    knownBy = json.optJSONArray("knownBy")?.map { Person(it.getString("id"), it.text("name")) }.orEmpty(),
)

fun parseSecrets(body: String): List<Secret> = JSONArray(body).map(::parseSecret)

fun parseProjects(body: String): List<Project> = JSONArray(body).map {
    Project(it.getString("id"), it.text("name"), it.optBoolean("isPersonal"), it.text("createdBy"), it.text("description"))
}

fun parseCategories(body: String): List<Category> = JSONArray(body).map { Category(it.getString("id"), it.text("name")) }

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

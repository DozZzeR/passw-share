package dev.keslorod.passwshare.data

import android.text.InputType

/** What autofill knows about one text field of another app or page. */
data class FieldInfo(
    val hints: List<String> = emptyList(),
    val htmlType: String = "",
    val autocomplete: String = "",
    /** Resource id, HTML name or id, and the visible hint. */
    val names: List<String> = emptyList(),
    val inputType: Int = 0,
    /** Host and scheme of the page or frame holding the field; empty outside web content. */
    val webDomain: String = "",
    val webScheme: String = "",
)

/** Positions in the list given to [findLoginFields]. */
data class LoginFields(val username: Int?, val password: Int?) {
    val all: List<Int> get() = listOfNotNull(username, password)
}

private fun FieldInfo.tokens(): List<String> =
    (hints + autocomplete.split(' ')).map { it.trim().lowercase() }.filter { it.isNotEmpty() }

private fun FieldInfo.named(pattern: Regex): Boolean = names.any { pattern.containsMatchIn(it.lowercase()) }

private fun FieldInfo.textVariation(vararg variations: Int): Boolean =
    inputType and InputType.TYPE_MASK_CLASS == InputType.TYPE_CLASS_TEXT &&
        variations.any { inputType and InputType.TYPE_MASK_VARIATION == it }

/** A field for choosing a new password is left alone: there is nothing to fill there yet. */
private fun FieldInfo.isNewPassword(): Boolean = tokens().any { it == "new-password" || it == "newpassword" }

private fun FieldInfo.isPassword(): Boolean = !isNewPassword() && (
    tokens().any { it == "password" || it == "current-password" } ||
        htmlType.equals("password", ignoreCase = true) ||
        textVariation(
            InputType.TYPE_TEXT_VARIATION_PASSWORD,
            InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
            InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
        ) ||
        named(Regex("passw|passwd|пароль"))
    )

private fun FieldInfo.isSearch(): Boolean = htmlType.equals("search", ignoreCase = true) || named(Regex("search|поиск"))

/** Clear enough to offer filling even when the page asks for the name alone. */
private fun FieldInfo.saysUsername(): Boolean =
    tokens().any { it == "username" || it == "email" || it == "emailaddress" } || named(Regex("user.?name|login|логин"))

private fun FieldInfo.mayBeUsername(): Boolean = saysUsername() || htmlType.equals("email", ignoreCase = true) ||
    textVariation(
        InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,
        InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS,
    ) || named(Regex("e.?mail|user|почта"))

/**
 * Picks the sign-in fields among the text fields of a screen, listed top to bottom. Null when there is
 * nothing that looks like a sign-in.
 */
fun findLoginFields(fields: List<FieldInfo>): LoginFields? {
    val password = fields.indexOfFirst { it.isPassword() }.takeIf { it >= 0 }
    if (password == null) {
        val alone = fields.indexOfFirst { it.saysUsername() && !it.isSearch() && !it.isNewPassword() }
        return if (alone >= 0) LoginFields(alone, null) else null
    }
    // A name from another frame must not ride along with the password.
    val above = (0 until password).filter {
        fields[it].webDomain == fields[password].webDomain && !fields[it].isPassword() && !fields[it].isSearch()
    }
    val username = above.lastOrNull { fields[it].mayBeUsername() } ?: above.lastOrNull()
    return LoginFields(username, password)
}

/**
 * Only these may say which site they show: any other app could claim to be a bank's page and ask for
 * its password.
 */
private val browsers = setOf(
    "com.android.chrome", "com.chrome.beta", "com.chrome.dev", "com.chrome.canary", "org.chromium.chrome",
    "com.microsoft.emmx", "com.brave.browser", "com.vivaldi.browser", "com.opera.browser",
    "com.sec.android.app.sbrowser", "com.yandex.browser", "com.duckduckgo.mobile.android",
    "org.mozilla.firefox", "org.mozilla.firefox_beta", "org.mozilla.fenix", "org.mozilla.focus",
)

fun isBrowser(packageName: String): Boolean = packageName in browsers

/** Where a fill would go: a website shown by a browser, or an app. */
sealed interface FillTarget {
    data class Web(val host: String) : FillTarget
    data class App(val packageName: String) : FillTarget
}

private val localHosts = setOf("localhost", "127.0.0.1")

/** As in the extension: https only, plain http just for this computer. Null means: offer nothing. */
fun fillTarget(packageName: String, field: FieldInfo): FillTarget? {
    if (!isBrowser(packageName)) return FillTarget.App(packageName)
    val host = field.webDomain.trim().lowercase().substringBefore(':').trimEnd('.')
    if (host.isEmpty()) return null
    if (field.webScheme.equals("http", ignoreCase = true) && host !in localHosts) return null
    return FillTarget.Web(host)
}

/** The same exact hostname match the server applies for the extension. */
fun forHost(secrets: List<Secret>, host: String): List<Secret> =
    secrets.filter { it.domain.trim().lowercase() == host }.sortedBy { it.title.lowercase() }

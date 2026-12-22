package dev.keslorod.passwshare.data

import org.json.JSONObject

/** Where the session is kept between requests; the app encrypts it (see SessionVault). */
interface SessionStore {
    fun load(): Session?
    fun save(session: Session)
}

/** Sign-in calls: the result is a session the caller still has to store. Blocking. */
object SignIn {
    fun password(apiBaseUrl: String, email: String, password: String, code: String?): Session {
        val body = JSONObject().put("email", email).put("password", password).put("clientType", "extension")
        if (!code.isNullOrBlank()) body.put("code", code.trim())
        return session(apiBaseUrl, httpRequest("POST", "$apiBaseUrl/auth/login", body))
    }

    fun connectCode(connect: ConnectString): Session = session(
        connect.apiBaseUrl,
        httpRequest("POST", "${connect.apiBaseUrl}/auth/connect-codes/exchange", JSONObject().put("code", connect.code)),
    )

    private fun session(apiBaseUrl: String, body: String): Session {
        val json = JSONObject(body)
        return Session(
            apiBaseUrl, json.getString("accessToken"), json.getString("refreshToken"),
            json.getJSONObject("user").getString("email"),
        )
    }
}

/** Rotating a refresh token twice revokes the session, so one rotation at a time in the whole process. */
private val refreshLock = Any()

/** Signed-in requests. Blocking: call off the main thread. */
class PasswClient(private val store: SessionStore, @Volatile private var session: Session) {
    val email: String get() = session.email

    fun projects(): List<Project> = parseProjects(authed("GET", "/projects"))

    fun secrets(): List<Secret> = parseSecrets(authed("GET", "/secrets"))

    fun reveal(secretId: String): Revealed {
        require(secretId.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "unexpected secret id" }
        return parseRevealed(authed("POST", "/secrets/$secretId/reveal"))
    }

    /** Ends the session on the server; the caller removes the local copy whatever happens here. */
    fun logout() {
        authed("POST", "/auth/logout")
    }

    private fun authed(method: String, path: String): String {
        val used = session
        return try {
            httpRequest(method, used.apiBaseUrl + path, bearer = used.accessToken)
        } catch (e: ApiException) {
            if (e.status != 401) throw e
            val fresh = refresh(used)
            httpRequest(method, fresh.apiBaseUrl + path, bearer = fresh.accessToken)
        }
    }

    private fun refresh(used: Session): Session = synchronized(refreshLock) {
        // Another request, or a client from before a lock, may already have rotated the pair.
        val stored = store.load() ?: throw ApiException(401, "AUTHENTICATION_FAILED")
        if (stored.refreshToken != used.refreshToken) {
            session = stored
            return stored
        }
        val body = httpRequest(
            "POST", "${stored.apiBaseUrl}/auth/refresh", JSONObject().put("refreshToken", stored.refreshToken),
        )
        val json = JSONObject(body)
        val next = stored.copy(accessToken = json.getString("accessToken"), refreshToken = json.getString("refreshToken"))
        store.save(next)
        session = next
        next
    }
}

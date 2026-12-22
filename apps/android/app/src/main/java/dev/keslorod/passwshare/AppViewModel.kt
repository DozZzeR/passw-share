package dev.keslorod.passwshare

import android.app.Application
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.keslorod.passwshare.data.ApiException
import dev.keslorod.passwshare.data.ConnectString
import dev.keslorod.passwshare.data.PasswClient
import dev.keslorod.passwshare.data.Project
import dev.keslorod.passwshare.data.Revealed
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.Session
import dev.keslorod.passwshare.data.SessionVault
import dev.keslorod.passwshare.data.SignIn
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import javax.crypto.Cipher

private const val LOCK_AFTER_MS = 60_000L

sealed interface Screen {
    data object Connect : Screen
    data object Locked : Screen
    data object Vault : Screen
}

/** Holds everything that exists only while the app is unlocked; [lock] drops all of it. */
class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val vault = SessionVault(application)
    private var client: PasswClient? = null
    private var loading: Job? = null
    private val handler = Handler(Looper.getMainLooper())
    private val autoLock = Runnable { lock() }
    private var leftAt: Long? = null

    var screen: Screen by mutableStateOf(if (vault.isConnected) Screen.Locked else Screen.Connect)
        private set
    var busy by mutableStateOf(false)
        private set
    var message: String? by mutableStateOf(null)
        private set
    var needsCode by mutableStateOf(false)
        private set
    var secrets: List<Secret> by mutableStateOf(emptyList())
        private set
    var projects: List<Project> by mutableStateOf(emptyList())
        private set
    var loaded by mutableStateOf(false)
        private set
    /** Signed in, waiting for the fingerprint that seals the session on this phone. */
    var pending: Session? by mutableStateOf(null)
        private set

    val serverUrl: String get() = vault.apiBaseUrl
    val email: String get() = client?.email.orEmpty()

    fun showMessage(text: String?) {
        message = text
    }

    fun resetSignIn() {
        needsCode = false
        message = null
    }

    fun signIn(apiBaseUrl: String, email: String, password: String, code: String) =
        signInWith { SignIn.password(apiBaseUrl, email.trim(), password, code.takeIf { needsCode }) }

    fun signIn(connect: ConnectString) = signInWith { SignIn.connectCode(connect) }

    private fun signInWith(call: () -> Session) {
        if (busy) return
        busy = true
        message = null
        viewModelScope.launch {
            try {
                pending = withContext(Dispatchers.IO) { call() }
                needsCode = false
            } catch (e: Exception) {
                // The password was right and only the second factor is missing: ask, without an error.
                if (e is ApiException && e.code == "TOTP_REQUIRED") needsCode = true else message = describe(e)
            } finally {
                busy = false
            }
        }
    }

    fun cipherForSealing(): Cipher? = runCatching { vault.cipherForNewSession() }.getOrElse {
        abandonSignIn("Set a screen lock (PIN or fingerprint) on this phone first.")
        null
    }

    fun seal(authenticated: Cipher) {
        val session = pending ?: return
        pending = null
        try {
            open(PasswClient(vault.create(authenticated, session), session))
        } catch (e: Exception) {
            vault.clear()
            message = "Could not store the session securely. Try again."
        }
    }

    /** The fingerprint was refused: nothing is stored, and the new server session is ended. */
    fun abandonSignIn(reason: String) {
        val session = pending
        pending = null
        message = reason
        if (session != null) logoutQuietly(PasswClient(memoryStore(session), session))
    }

    fun cipherForUnlock(): Cipher? = runCatching { vault.cipherForUnlock() }.getOrElse {
        forget("The screen lock changed. Sign in again.")
        null
    }

    fun unlock(authenticated: Cipher) {
        val store = runCatching { vault.unlock(authenticated) }.getOrNull()
        val session = store?.load()
        if (store == null || session == null) {
            forget("The stored session could not be read. Sign in again.")
            return
        }
        open(PasswClient(store, session))
    }

    private fun open(opened: PasswClient) {
        client = opened
        message = null
        screen = Screen.Vault
        reload()
    }

    fun reload() {
        val current = client ?: return
        loading?.cancel()
        busy = true
        message = null
        loading = viewModelScope.launch {
            try {
                val (nextProjects, nextSecrets) = withContext(Dispatchers.IO) { current.projects() to current.secrets() }
                if (client !== current) return@launch
                projects = nextProjects
                secrets = nextSecrets
                loaded = true
            } catch (e: Exception) {
                if (client === current) fail(e)
            } finally {
                if (client === current) busy = false
            }
        }
    }

    /** Fetches a password on demand; the server records every such read. */
    fun reveal(secretId: String, onResult: (Revealed) -> Unit) {
        val current = client ?: return
        message = null
        viewModelScope.launch {
            try {
                val revealed = withContext(Dispatchers.IO) { current.reveal(secretId) }
                if (client === current) onResult(revealed)
            } catch (e: Exception) {
                if (client === current) fail(e)
            }
        }
    }

    private fun fail(error: Exception) {
        val code = (error as? ApiException)?.status
        if (code == 401) forget("Your session has ended. Sign in again.") else message = describe(error)
    }

    fun lock() {
        if (client == null) return
        clearVault()
        screen = Screen.Locked
    }

    fun disconnect() {
        val current = client
        forget(null)
        // Locked, the tokens cannot be read; that server session then ends by itself after a week.
        if (current != null) logoutQuietly(current)
    }

    private fun forget(reason: String?) {
        clearVault()
        vault.clear()
        message = reason
        screen = Screen.Connect
    }

    private fun clearVault() {
        loading?.cancel()
        client = null
        secrets = emptyList()
        projects = emptyList()
        loaded = false
        busy = false
        message = null
    }

    private fun logoutQuietly(target: PasswClient) {
        viewModelScope.launch(Dispatchers.IO) { runCatching { target.logout() } }
    }

    fun onLeave() {
        leftAt = SystemClock.elapsedRealtime()
        handler.postDelayed(autoLock, LOCK_AFTER_MS)
    }

    fun onReturn() {
        handler.removeCallbacks(autoLock)
        // The timer does not run in a frozen process, the clock does.
        val away = leftAt?.let { SystemClock.elapsedRealtime() - it } ?: 0
        leftAt = null
        if (away >= LOCK_AFTER_MS) lock()
    }

    override fun onCleared() {
        handler.removeCallbacks(autoLock)
    }

    private fun memoryStore(session: Session) = object : dev.keslorod.passwshare.data.SessionStore {
        private var held = session
        override fun load() = held
        override fun save(session: Session) {
            held = session
        }
    }

    private fun describe(error: Exception): String {
        val api = error as? ApiException ?: return "Unexpected answer from the server. Check the server address."
        return when {
            api.code == "TOTP_INVALID" -> "That code is wrong or already used. Wait for the next one and retry."
            api.status == 0 -> "Cannot reach the server. Check the address and your connection."
            api.status == 401 -> "Wrong email or password, or the code has expired."
            api.status == 403 -> "You do not have access to this."
            api.status == 404 -> "Not found. Check the server address."
            api.status == 429 -> "Too many attempts. Try again" +
                (api.retryAfterSeconds?.let { " in $it s." } ?: " later.")
            else -> "The server could not complete the request (${api.status})."
        }
    }
}

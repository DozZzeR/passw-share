package dev.keslorod.passwshare

import android.app.Application
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.keslorod.passwshare.data.ApiException
import dev.keslorod.passwshare.data.AppLinks
import dev.keslorod.passwshare.data.Category
import dev.keslorod.passwshare.data.ConnectString
import dev.keslorod.passwshare.data.Layout
import dev.keslorod.passwshare.data.PasswClient
import dev.keslorod.passwshare.data.Profile
import dev.keslorod.passwshare.data.Project
import dev.keslorod.passwshare.data.Revealed
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.SecretDraft
import dev.keslorod.passwshare.data.Session
import dev.keslorod.passwshare.data.SessionStore
import dev.keslorod.passwshare.data.SessionVault
import dev.keslorod.passwshare.data.SignIn
import dev.keslorod.passwshare.data.createBody
import dev.keslorod.passwshare.data.updateBody
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import javax.crypto.Cipher

private const val LOCK_AFTER_MS = 60_000L

/** The picker entry for secrets shared one by one, outside any project the user is a member of. */
const val SHARED = "__shared__"

sealed interface Screen {
    data object Connect : Screen
    data object Locked : Screen
    data object Vault : Screen
}

/** The add or edit screen. [secret] and [before] are null for a new entry. */
class Editor(val secret: Secret?, val before: Revealed?, val draft: SecretDraft)

/** Holds everything that exists only while the app is unlocked; [lock] drops all of it. */
class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val vault = SessionVault(application)
    val appLinks = AppLinks(application)
    private val folded = application.getSharedPreferences("folded", Context.MODE_PRIVATE)
    private var unlocked: SessionVault.Unlocked? = null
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
    /** Signed in, waiting for the fingerprint that seals the first session on this phone. */
    var pending: Session? by mutableStateOf(null)
        private set

    var profiles: List<Profile> by mutableStateOf(vault.profiles())
        private set
    var activeId by mutableStateOf(vault.activeId)
        private set
    /** The sign-in screen opened from the vault, to add a server or to sign in to one again. */
    var adding by mutableStateOf(false)
        private set
    var addAddress by mutableStateOf("")
        private set
    /** The shown server ended this session; its entry stays until signed in again or removed. */
    var signedOut by mutableStateOf(false)
        private set

    var secrets: List<Secret> by mutableStateOf(emptyList())
        private set
    var projects: List<Project> by mutableStateOf(emptyList())
        private set
    var projectId by mutableStateOf("")
        private set
    var categories: List<Category> by mutableStateOf(emptyList())
        private set
    var categoryId by mutableStateOf("")
        private set
    var loaded by mutableStateOf(false)
        private set
    var userId by mutableStateOf("")
        private set
    var layout: Layout? by mutableStateOf(null)
        private set
    /** False while the folders are being read or written; changes wait. */
    var layoutReady by mutableStateOf(false)
        private set
    var layoutMessage: String? by mutableStateOf(null)
        private set
    var collapsed: Set<String> by mutableStateOf(emptySet())
        private set
    var editor: Editor? by mutableStateOf(null)
        private set
    var saving by mutableStateOf(false)
        private set
    /** The entry changed on the server while it was being edited. */
    var stale by mutableStateOf(false)
        private set

    val profile: Profile? get() = profiles.firstOrNull { it.id == activeId }
    val email: String get() = client?.email.orEmpty()

    /** Folders are personal: they arrange one's own vault only. */
    val inOwnVault: Boolean
        get() = projects.any { it.id == projectId && it.isPersonal && it.createdBy == userId }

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
                val session = withContext(Dispatchers.IO) { call() }
                needsCode = false
                val open = unlocked
                when {
                    open != null -> {
                        val added = open.save(session)
                        profiles = vault.profiles()
                        adding = false
                        show(added.id)
                    }
                    // Locked while signing in: sealing now would replace the servers already stored.
                    vault.isConnected -> logoutQuietly(PasswClient(memoryStore(session), session))
                    else -> pending = session
                }
            } catch (e: Exception) {
                // The password was right and only the second factor is missing: ask, without an error.
                if (e is ApiException && e.code == "TOTP_REQUIRED") needsCode = true else message = describe(e)
            } finally {
                busy = false
            }
        }
    }

    fun addServer(address: String = "") {
        resetSignIn()
        addAddress = address
        adding = true
    }

    fun cancelAdding() {
        resetSignIn()
        adding = false
    }

    fun cipherForSealing(): Cipher? {
        if (vault.isConnected) return null
        return runCatching { vault.cipherForNewSession() }.getOrElse {
            abandonSignIn("Set a screen lock (PIN or fingerprint) on this phone first.")
            null
        }
    }

    fun seal(authenticated: Cipher) {
        val session = pending ?: return
        pending = null
        try {
            val open = vault.create(authenticated)
            val added = open.save(session)
            unlocked = open
            profiles = vault.profiles()
            screen = Screen.Vault
            show(added.id)
        } catch (e: Exception) {
            vault.clear()
            profiles = emptyList()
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
        forgetAll("The screen lock changed. Sign in again.")
        null
    }

    fun unlock(authenticated: Cipher) {
        val open = runCatching { vault.unlock(authenticated) }.getOrNull()
        if (open == null) {
            forgetAll("The stored session could not be read. Sign in again.")
            return
        }
        unlocked = open
        profiles = vault.profiles()
        screen = Screen.Vault
        show(vault.activeId)
    }

    /** Switches to a server: everything shown belongs to the previous one and is dropped. */
    fun show(profileId: String) {
        val open = unlocked ?: return
        clearData()
        activeId = profileId
        vault.activeId = profileId
        val store = open.store(profileId)
        val session = store.load()
        if (session == null) {
            signedOut = true
            return
        }
        client = PasswClient(store, session)
        reload()
    }

    fun reload() {
        val current = client ?: return
        loading?.cancel()
        busy = true
        message = null
        loading = viewModelScope.launch {
            try {
                val me = withContext(Dispatchers.IO) { current.userId() }
                val (nextProjects, nextSecrets) = withContext(Dispatchers.IO) { current.projects() to current.secrets() }
                if (client !== current) return@launch
                userId = me
                projects = nextProjects
                secrets = nextSecrets
                loaded = true
                val known = projectId == SHARED || nextProjects.any { it.id == projectId }
                if (!known) projectId = (nextProjects.firstOrNull { it.isPersonal } ?: nextProjects.firstOrNull())?.id ?: SHARED
                collapsed = folded.getStringSet(foldedKey(), emptySet()).orEmpty().toSet()
                loadCategories()
                loadLayout()
            } catch (e: Exception) {
                if (client === current) fail(e)
            } finally {
                if (client === current) busy = false
            }
        }
    }

    fun selectProject(id: String) {
        projectId = id
        categoryId = ""
        categories = emptyList()
        loadCategories()
    }

    fun selectCategory(id: String) {
        categoryId = id
    }

    /** Without categories the list still works, so a failure only hides the filter. */
    private fun loadCategories() {
        val current = client ?: return
        val asked = projectId
        if (asked.isEmpty() || asked == SHARED) return
        viewModelScope.launch {
            val found = runCatching { withContext(Dispatchers.IO) { current.categories(asked) } }.getOrNull() ?: return@launch
            if (client === current && projectId == asked) categories = found
        }
    }

    /** [note] is what to say once they are shown: why they were read again. */
    private fun loadLayout(note: String? = null) {
        val current = client ?: return
        layoutReady = false
        viewModelScope.launch {
            try {
                val fresh = withContext(Dispatchers.IO) { current.layout() }
                if (client !== current) return@launch
                layout = fresh
                layoutReady = true
                layoutMessage = note
            } catch (e: Exception) {
                if (client === current) layoutMessage = "Folders could not be loaded."
            }
        }
    }

    /** Saved on the server, so the extension and the web app show the same folders. */
    fun saveLayout(next: Layout) {
        val current = client ?: return
        val previous = layout ?: return
        if (!layoutReady) return
        layoutReady = false
        layoutMessage = null
        layout = next
        viewModelScope.launch {
            try {
                val saved = withContext(Dispatchers.IO) { current.saveLayout(next) }
                if (client !== current) return@launch
                layout = saved
                layoutReady = true
            } catch (e: Exception) {
                if (client !== current) return@launch
                layout = previous
                if ((e as? ApiException)?.status == 401) {
                    fail(e)
                    return@launch
                }
                loadLayout(
                    if ((e as? ApiException)?.status == 409) {
                        "Folders changed on another device. Check them and try again."
                    } else {
                        describe(e)
                    },
                )
            }
        }
    }

    fun toggleGroup(groupId: String) {
        collapsed = if (groupId in collapsed) collapsed - groupId else collapsed + groupId
        folded.edit().putStringSet(foldedKey(), collapsed).apply()
    }

    private fun foldedKey() = "$activeId/$userId"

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

    fun newSecret(title: String = "", url: String = "") {
        val own = projects.firstOrNull { it.isPersonal }?.id.orEmpty()
        val target = if (projects.any { it.id == projectId }) projectId else own
        message = null
        stale = false
        editor = Editor(null, null, SecretDraft(target, title = title, url = url))
    }

    /** [address] replaces the saved login page in the form; nothing changes until it is saved. */
    fun editSecret(secret: Secret, before: Revealed, address: String? = null) {
        message = null
        stale = false
        // Older entries may have a domain but no address: offer it, so saving keeps the domain.
        val url = address ?: before.url.ifEmpty { if (secret.domain.isEmpty()) "" else "https://${secret.domain}" }
        editor = Editor(
            secret, before,
            SecretDraft(secret.projectId, secret.title, secret.username, before.password, url, before.notes),
        )
    }

    fun closeEditor() {
        editor = null
        stale = false
        message = null
    }

    fun save(draft: SecretDraft, revokeShares: Boolean, onSaved: (Secret) -> Unit = {}) {
        val current = client ?: return
        val open = editor ?: return
        if (saving) return
        saving = true
        message = null
        viewModelScope.launch {
            try {
                val saved = withContext(Dispatchers.IO) {
                    val secret = open.secret
                    if (secret == null) current.create(createBody(draft))
                    else current.update(secret.id, updateBody(secret, open.before!!, draft, revokeShares))
                }
                if (client !== current) return@launch
                secrets = secrets.filter { it.id != saved.id } + saved
                if (projectId != SHARED && saved.projectId != projectId) selectProject(saved.projectId)
                closeEditor()
                onSaved(saved)
                // The answer to a write may leave out who it is shared with; read the list again.
                reload()
            } catch (e: Exception) {
                if (client !== current) return@launch
                val status = (e as? ApiException)?.status
                when (status) {
                    401 -> fail(e)
                    409 -> {
                        stale = true
                        message = "This entry has changed. Close and open it again before editing."
                    }
                    403 -> message = "You cannot write to this project."
                    400 -> message = "The server did not accept these values."
                    else -> message = describe(e)
                }
            } finally {
                saving = false
            }
        }
    }

    private fun fail(error: Exception) {
        if ((error as? ApiException)?.status == 401) {
            val open = unlocked
            val id = activeId
            clearData()
            // Keep the server in the list, without its dead tokens.
            open?.let { vault.dropSession(id) }
            signedOut = true
        } else {
            message = describe(error)
        }
    }

    fun lock() {
        if (unlocked == null) return
        unlocked = null
        adding = false
        clearData()
        screen = Screen.Locked
    }

    /** Removes the shown server; the last one takes the whole stored sign-in with it. */
    fun disconnectServer() {
        val current = client
        vault.remove(activeId)
        appLinks.forget(activeId)
        profiles = vault.profiles()
        if (current != null) logoutQuietly(current)
        if (profiles.isEmpty()) forgetAll(null) else show(vault.activeId)
    }

    /** From the lock screen, where the tokens cannot be read: those sessions end by themselves. */
    fun disconnectAll() = forgetAll(null)

    private fun forgetAll(reason: String?) {
        unlocked = null
        adding = false
        clearData()
        vault.clear()
        appLinks.clear()
        profiles = emptyList()
        activeId = ""
        message = reason
        screen = Screen.Connect
    }

    private fun clearData() {
        loading?.cancel()
        client = null
        signedOut = false
        secrets = emptyList()
        projects = emptyList()
        projectId = ""
        categories = emptyList()
        categoryId = ""
        userId = ""
        layout = null
        layoutReady = false
        layoutMessage = null
        collapsed = emptySet()
        editor = null
        saving = false
        stale = false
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
        val away = leftAt?.let { SystemClock.elapsedRealtime() - it }
        leftAt = null
        if (away == null) return
        // What was changed elsewhere meanwhile shows up, as when the extension is opened again.
        if (away >= LOCK_AFTER_MS) lock() else if (editor == null) reload()
    }

    override fun onCleared() {
        handler.removeCallbacks(autoLock)
    }

    private fun memoryStore(session: Session) = object : SessionStore {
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

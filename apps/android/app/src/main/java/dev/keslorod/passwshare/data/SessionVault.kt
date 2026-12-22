package dev.keslorod.passwshare.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.security.SecureRandom
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The only thing kept on the phone: the session tokens of each server, never a password.
 *
 * They are encrypted with a random data key, and that key is wrapped by a Keystore key that the system
 * releases only right after a fingerprint or screen-lock check. The data key lives in memory while the
 * app is unlocked, so another server or a rotated token can be saved without prompting again.
 */
class SessionVault(context: Context) {
    private val prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE)

    init {
        migrateSingleServer()
    }

    val isConnected: Boolean get() = prefs.contains(WRAPPED_KEY) && profiles().isNotEmpty()

    fun profiles(): List<Profile> {
        val list = JSONArray(prefs.getString(PROFILES, "[]"))
        return List(list.length()) { list.getJSONObject(it).let { p -> Profile(p.getString("id"), p.getString("url")) } }
    }

    /** The server shown last. */
    var activeId: String
        get() {
            val saved = prefs.getString(ACTIVE, "").orEmpty()
            val all = profiles()
            return if (all.any { it.id == saved }) saved else all.firstOrNull()?.id.orEmpty()
        }
        set(value) {
            prefs.edit().putString(ACTIVE, value).apply()
        }

    /** Cipher to authenticate before [create]; drops whatever was stored and makes a fresh Keystore key. */
    fun cipherForNewSession(): Cipher {
        clear()
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(true)
                .setUserAuthenticationParameters(
                    0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL,
                )
                .build(),
        )
        return Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, generator.generateKey()) }
    }

    fun create(authenticated: Cipher): Unlocked {
        val dataKey = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val wrapped = authenticated.doFinal(dataKey)
        prefs.edit()
            .putString(WRAPPED_IV, encode(authenticated.iv))
            .putString(WRAPPED_KEY, encode(wrapped))
            .commit()
        return Unlocked(SecretKeySpec(dataKey, "AES")).also { dataKey.fill(0) }
    }

    /** Cipher to authenticate before [unlock]. Throws when the screen lock was removed or changed. */
    fun cipherForUnlock(): Cipher {
        val keystore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        val key = keystore.getKey(ALIAS, null) as SecretKey
        val iv = decode(prefs.getString(WRAPPED_IV, null)!!)
        return Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv)) }
    }

    fun unlock(authenticated: Cipher): Unlocked {
        val dataKey = authenticated.doFinal(decode(prefs.getString(WRAPPED_KEY, null)!!))
        return Unlocked(SecretKeySpec(dataKey, "AES")).also { dataKey.fill(0) }
    }

    /** Forgets one server. */
    fun remove(profileId: String) {
        prefs.edit()
            .putString(PROFILES, toJson(profiles().filter { it.id != profileId }))
            .remove("$BLOB.$profileId").remove("$BLOB_IV.$profileId")
            .commit()
    }

    /** Drops the tokens of a session the server ended; the server stays in the list. */
    fun dropSession(profileId: String) {
        prefs.edit().remove("$BLOB.$profileId").remove("$BLOB_IV.$profileId").commit()
    }

    fun clear() {
        prefs.edit().clear().commit()
        runCatching { KeyStore.getInstance(KEYSTORE).apply { load(null) }.deleteEntry(ALIAS) }
    }

    /** Reading and writing sessions, possible once the data key was released. */
    inner class Unlocked(private val dataKey: SecretKeySpec) {
        fun store(profileId: String): SessionStore = object : SessionStore {
            override fun load(): Session? {
                val blob = prefs.getString("$BLOB.$profileId", null) ?: return null
                val iv = prefs.getString("$BLOB_IV.$profileId", null) ?: return null
                // A key from before "disconnect and connect again" cannot open the new blob.
                return runCatching {
                    val cipher = Cipher.getInstance(TRANSFORMATION)
                    cipher.init(Cipher.DECRYPT_MODE, dataKey, GCMParameterSpec(128, decode(iv)))
                    Session.fromJson(cipher.doFinal(decode(blob)).toString(Charsets.UTF_8))
                }.getOrNull()
            }

            override fun save(session: Session) {
                // A late token rotation must not bring back a server that was removed meanwhile.
                if (!prefs.contains(WRAPPED_KEY) || profiles().none { it.id == profileId }) return
                val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, dataKey) }
                val blob = cipher.doFinal(session.toJson().toByteArray())
                // commit, not apply: losing a rotated refresh token would end the session.
                prefs.edit().putString("$BLOB_IV.$profileId", encode(cipher.iv))
                    .putString("$BLOB.$profileId", encode(blob)).commit()
            }
        }

        /** Adds a server, or renews the sign-in of the same account on a server already there. */
        fun save(session: Session): Profile {
            val existing = profiles().firstOrNull {
                it.apiBaseUrl == session.apiBaseUrl && (store(it.id).load()?.email ?: session.email) == session.email
            }
            val profile = existing ?: Profile(UUID.randomUUID().toString(), session.apiBaseUrl)
            if (existing == null) prefs.edit().putString(PROFILES, toJson(profiles() + profile)).commit()
            store(profile.id).save(session)
            activeId = profile.id
            return profile
        }
    }

    /** The first version kept one server under unsuffixed keys; the data key and its wrapping stay. */
    private fun migrateSingleServer() {
        val url = prefs.getString("apiBaseUrl", null) ?: return
        val blob = prefs.getString(BLOB, null)
        val iv = prefs.getString(BLOB_IV, null)
        val edit = prefs.edit().remove("apiBaseUrl").remove(BLOB).remove(BLOB_IV)
        if (blob != null && iv != null) {
            val id = UUID.randomUUID().toString()
            edit.putString(PROFILES, toJson(listOf(Profile(id, url))))
                .putString("$BLOB.$id", blob).putString("$BLOB_IV.$id", iv)
        }
        edit.commit()
    }

    private fun toJson(profiles: List<Profile>): String =
        JSONArray(profiles.map { JSONObject().put("id", it.id).put("url", it.apiBaseUrl) }).toString()

    private fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun decode(text: String): ByteArray = Base64.decode(text, Base64.NO_WRAP)

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "passwshare-session"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val PROFILES = "profiles"
        const val ACTIVE = "active"
        const val WRAPPED_IV = "wrappedIv"
        const val WRAPPED_KEY = "wrappedKey"
        const val BLOB_IV = "blobIv"
        const val BLOB = "blob"
    }
}

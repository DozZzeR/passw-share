package dev.keslorod.passwshare.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The only thing kept on the phone: the session tokens, never a password.
 *
 * They are encrypted with a random data key, and that key is wrapped by a Keystore key that the system
 * releases only right after a fingerprint or screen-lock check. The data key lives in memory while the
 * app is unlocked, so token rotation can be saved without prompting again.
 */
class SessionVault(context: Context) {
    private val prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE)

    val isConnected: Boolean get() = prefs.contains(WRAPPED_KEY) && prefs.contains(BLOB)
    val apiBaseUrl: String get() = prefs.getString(URL_KEY, "").orEmpty()

    /** Cipher to authenticate before [create]; makes a fresh Keystore key. */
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

    fun create(authenticated: Cipher, session: Session): SessionStore {
        val dataKey = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val wrapped = authenticated.doFinal(dataKey)
        val store = Unlocked(SecretKeySpec(dataKey, "AES"))
        prefs.edit()
            .putString(URL_KEY, session.apiBaseUrl)
            .putString(WRAPPED_IV, encode(authenticated.iv))
            .putString(WRAPPED_KEY, encode(wrapped))
            .commit()
        store.save(session)
        dataKey.fill(0)
        return store
    }

    /** Cipher to authenticate before [unlock]. Throws when the screen lock was removed or changed. */
    fun cipherForUnlock(): Cipher {
        val keystore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        val key = keystore.getKey(ALIAS, null) as SecretKey
        val iv = decode(prefs.getString(WRAPPED_IV, null)!!)
        return Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv)) }
    }

    fun unlock(authenticated: Cipher): SessionStore {
        val dataKey = authenticated.doFinal(decode(prefs.getString(WRAPPED_KEY, null)!!))
        return Unlocked(SecretKeySpec(dataKey, "AES")).also { dataKey.fill(0) }
    }

    fun clear() {
        prefs.edit().clear().commit()
        runCatching { KeyStore.getInstance(KEYSTORE).apply { load(null) }.deleteEntry(ALIAS) }
    }

    private inner class Unlocked(private val dataKey: SecretKeySpec) : SessionStore {
        override fun load(): Session? {
            val blob = prefs.getString(BLOB, null) ?: return null
            val iv = prefs.getString(BLOB_IV, null) ?: return null
            // A key from before "disconnect and connect again" cannot open the new blob.
            return runCatching {
                val cipher = Cipher.getInstance(TRANSFORMATION)
                cipher.init(Cipher.DECRYPT_MODE, dataKey, GCMParameterSpec(128, decode(iv)))
                Session.fromJson(cipher.doFinal(decode(blob)).toString(Charsets.UTF_8))
            }.getOrNull()
        }

        override fun save(session: Session) {
            if (!prefs.contains(WRAPPED_KEY)) return
            val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, dataKey) }
            val blob = cipher.doFinal(session.toJson().toByteArray())
            // commit, not apply: losing a rotated refresh token would end the session.
            prefs.edit().putString(BLOB_IV, encode(cipher.iv)).putString(BLOB, encode(blob)).commit()
        }
    }

    private fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun decode(text: String): ByteArray = Base64.decode(text, Base64.NO_WRAP)

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "passwshare-session"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val URL_KEY = "apiBaseUrl"
        const val WRAPPED_IV = "wrappedIv"
        const val WRAPPED_KEY = "wrappedKey"
        const val BLOB_IV = "blobIv"
        const val BLOB = "blob"
    }
}

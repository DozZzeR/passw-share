package dev.keslorod.passwshare

import android.app.Activity
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import javax.crypto.Cipher

/** Fingerprint or screen-lock PIN; the system releases the Keystore key only on success. */
class Authenticator(private val activity: Activity) {
    private var prompt: CancellationSignal? = null

    fun authenticate(title: String, cipher: Cipher, onSuccess: (Cipher) -> Unit, onFailure: (String) -> Unit) {
        prompt?.cancel()
        val signal = CancellationSignal().also { prompt = it }
        BiometricPrompt.Builder(activity)
            .setTitle(title)
            .setAllowedAuthenticators(Authenticators.BIOMETRIC_STRONG or Authenticators.DEVICE_CREDENTIAL)
            .build()
            .authenticate(
                BiometricPrompt.CryptoObject(cipher), signal, activity.mainExecutor,
                object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        val unlocked = result.cryptoObject?.cipher
                        if (unlocked != null) onSuccess(unlocked) else onFailure("Not confirmed.")
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        // A prompt replaced by a newer one reports here too and must not undo anything.
                        if (prompt === signal) onFailure("Not confirmed: $errString")
                    }
                },
            )
    }
}

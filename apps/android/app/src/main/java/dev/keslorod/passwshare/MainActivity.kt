package dev.keslorod.passwshare

import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Bundle
import android.os.CancellationSignal
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import dev.keslorod.passwshare.ui.App
import javax.crypto.Cipher

class MainActivity : ComponentActivity() {
    private val model: AppViewModel by viewModels()
    private var prompt: CancellationSignal? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // No screenshots, screen recording or preview in the recent apps list.
        if (!BuildConfig.ALLOW_SCREENSHOTS) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        setContent {
            App(
                model = model,
                onUnlock = {
                    model.cipherForUnlock()?.let { authenticate("Unlock PasswShare", it, model::unlock, model::showMessage) }
                },
                onSeal = {
                    model.cipherForSealing()?.let {
                        authenticate("Protect this connection", it, model::seal) { reason -> model.abandonSignIn(reason) }
                    }
                },
            )
        }
    }

    override fun onStart() {
        super.onStart()
        model.onReturn()
    }

    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) model.onLeave()
    }

    /** Fingerprint or screen-lock PIN; the system releases the Keystore key only on success. */
    private fun authenticate(title: String, cipher: Cipher, onSuccess: (Cipher) -> Unit, onFailure: (String) -> Unit) {
        prompt?.cancel()
        val signal = CancellationSignal().also { prompt = it }
        BiometricPrompt.Builder(this)
            .setTitle(title)
            .setAllowedAuthenticators(Authenticators.BIOMETRIC_STRONG or Authenticators.DEVICE_CREDENTIAL)
            .build()
            .authenticate(
                BiometricPrompt.CryptoObject(cipher), signal, mainExecutor,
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

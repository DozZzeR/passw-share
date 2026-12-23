package dev.keslorod.passwshare

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import dev.keslorod.passwshare.ui.App

class MainActivity : ComponentActivity() {
    private val model: AppViewModel by viewModels()
    private val authenticator = Authenticator(this)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // No screenshots, screen recording or preview in the recent apps list.
        if (!BuildConfig.ALLOW_SCREENSHOTS) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        setContent {
            App(
                model = model,
                onUnlock = {
                    model.cipherForUnlock()?.let { authenticator.authenticate("Unlock PasswShare", it, model::unlock, model::showMessage) }
                },
                onSeal = {
                    model.cipherForSealing()?.let {
                        authenticator.authenticate("Protect this connection", it, model::seal) { reason -> model.abandonSignIn(reason) }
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
}

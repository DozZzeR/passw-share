package dev.keslorod.passwshare

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.service.autofill.Dataset
import android.view.WindowManager
import android.view.autofill.AutofillId
import android.view.autofill.AutofillManager
import android.view.autofill.AutofillValue
import android.widget.RemoteViews
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import dev.keslorod.passwshare.data.FillTarget
import dev.keslorod.passwshare.data.Revealed
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.ui.AutofillScreen

/** Opened from the autofill row: unlock, choose an entry, hand its values back to the system. */
class AutofillActivity : ComponentActivity() {
    private val model: AppViewModel by viewModels()
    private val authenticator = Authenticator(this)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!BuildConfig.ALLOW_SCREENSHOTS) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val app = intent.getStringExtra(APP)
        if (app == null) {
            finish()
            return
        }
        val target = intent.getStringExtra(HOST)?.let(FillTarget::Web) ?: FillTarget.App(app)
        setContent {
            AutofillScreen(
                model = model,
                target = target,
                appName = appName(app),
                onUnlock = {
                    model.cipherForUnlock()?.let {
                        authenticator.authenticate("Unlock PasswShare", it, model::unlock, model::showMessage)
                    }
                },
                onFill = ::fill,
                onClose = ::finish,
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

    private fun appName(packageName: String): String = runCatching {
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(packageName, 0)).toString()
    }.getOrDefault(packageName)

    private fun fill(secret: Secret, revealed: Revealed) {
        val values = listOf(USERNAME_ID to secret.username, PASSWORD_ID to revealed.password).mapNotNull { (key, value) ->
            intent.getParcelableExtra(key, AutofillId::class.java)?.takeIf { value.isNotEmpty() }?.to(value)
        }
        if (values.isEmpty()) {
            model.showMessage("This entry has nothing to put into these fields.")
            return
        }
        val row = RemoteViews(packageName, android.R.layout.simple_list_item_1)
        row.setTextViewText(android.R.id.text1, secret.title)
        @Suppress("DEPRECATION") // The replacement needs Android 13.
        val dataset = Dataset.Builder(row).apply {
            values.forEach { (id, value) -> setValue(id, AutofillValue.forText(value)) }
        }.build()
        setResult(Activity.RESULT_OK, Intent().putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, dataset))
        finish()
    }

    companion object {
        const val USERNAME_ID = "usernameId"
        const val PASSWORD_ID = "passwordId"
        const val APP = "app"
        const val HOST = "host"
    }
}

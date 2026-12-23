package dev.keslorod.passwshare.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.view.autofill.AutofillManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle

private fun manager(context: Context) = context.getSystemService(AutofillManager::class.java)

/** Read again each time the app comes back, e.g. from the system settings. */
@Composable
private fun autofillEnabled(): Boolean {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    var enabled by remember { mutableStateOf(manager(context)?.hasEnabledAutofillServices() == true) }
    LaunchedEffect(owner) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            enabled = manager(context)?.hasEnabledAutofillServices() == true
        }
    }
    return enabled
}

/** A card above the list until autofill is turned on or the card is dismissed. */
@Composable
fun AutofillHint(onSetUp: () -> Unit) {
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences("hints", Context.MODE_PRIVATE) }
    var dismissed by remember { mutableStateOf(prefs.getBoolean("autofill", false)) }
    if (dismissed || autofillEnabled() || manager(context)?.isAutofillSupported != true) return
    Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        Column(Modifier.padding(start = 16.dp, top = 12.dp, end = 8.dp)) {
            Text("Fill passwords in browsers and apps", style = MaterialTheme.typography.titleSmall)
            Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth()) {
                TextButton(onClick = { prefs.edit().putBoolean("autofill", true).apply(); dismissed = true }) {
                    Text("Not now")
                }
                TextButton(onClick = onSetUp) { Text("Set up") }
            }
        }
    }
}

private fun Context.tryStart(intent: Intent): Boolean = try {
    startActivity(intent)
    true
} catch (e: ActivityNotFoundException) {
    false
} catch (e: SecurityException) {
    false
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AutofillSheet(onDismiss: () -> Unit) {
    val context = LocalContext.current
    val enabled = autofillEnabled()
    var failed by remember { mutableStateOf<String?>(null) }
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            Modifier.padding(start = 24.dp, end = 24.dp, bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalAlignment = Alignment.Start,
        ) {
            Text("Autofill", style = MaterialTheme.typography.titleLarge)
            Text(
                if (enabled) "PasswShare is the autofill service of this phone."
                else "Android asks you to choose PasswShare as the autofill service.",
            )
            if (!enabled) {
                Button(
                    onClick = {
                        val request = Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE)
                            .setData(Uri.parse("package:${context.packageName}"))
                        if (!context.tryStart(request)) failed = "Open Settings and search for “Autofill service”."
                    },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                ) { Text("Turn on") }
            }
            Text("Chrome also needs this: Settings → Autofill services → Autofill using another service.")
            OutlinedButton(
                onClick = {
                    val chrome = Intent(Intent.ACTION_APPLICATION_PREFERENCES)
                        .addCategory(Intent.CATEGORY_DEFAULT)
                        .addCategory(Intent.CATEGORY_APP_BROWSER)
                        .addCategory(Intent.CATEGORY_PREFERENCE)
                        .setPackage("com.android.chrome")
                    if (!context.tryStart(chrome)) failed = "Open Chrome and go to its Settings."
                },
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            ) { Text("Open Chrome settings") }
            failed?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }
}

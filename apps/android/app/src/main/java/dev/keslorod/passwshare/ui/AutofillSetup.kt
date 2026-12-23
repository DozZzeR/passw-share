package dev.keslorod.passwshare.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.view.autofill.AutofillManager
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Password
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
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
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            Modifier.padding(start = 12.dp, top = 12.dp, end = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(Grid.iconGap), verticalAlignment = Alignment.CenterVertically,
        ) {
            SymbolIcon(Icons.Filled.Password)
            Text("Fill passwords in browsers and apps", style = MaterialTheme.typography.titleSmall)
        }
        Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
            TextButton(onClick = { prefs.edit().putBoolean("autofill", true).apply(); dismissed = true }) {
                Text("Not now")
            }
            TextButton(onClick = onSetUp) { Text("Set up") }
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

@Composable
fun AutofillSheet(onDismiss: () -> Unit) {
    val context = LocalContext.current
    val enabled = autofillEnabled()
    var failed by remember { mutableStateOf<String?>(null) }
    Sheet("Autofill", onDismiss) {
        Column(Modifier.padding(horizontal = Grid.edge), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                if (enabled) "PasswShare is the autofill service of this phone."
                else "Android asks you to choose PasswShare as the autofill service.",
            )
            if (!enabled) {
                MainButton(
                    "Turn on",
                    onClick = {
                        val request = Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE)
                            .setData(Uri.parse("package:${context.packageName}"))
                        if (!context.tryStart(request)) failed = "Open Settings and search for “Autofill service”."
                    },
                )
            }
            Text("Chrome also needs this: Settings → Autofill services → Autofill using another service.")
            SecondButton(
                "Open Chrome settings",
                onClick = {
                    val chrome = Intent(Intent.ACTION_APPLICATION_PREFERENCES)
                        .addCategory(Intent.CATEGORY_DEFAULT)
                        .addCategory(Intent.CATEGORY_APP_BROWSER)
                        .addCategory(Intent.CATEGORY_PREFERENCE)
                        .setPackage("com.android.chrome")
                    if (!context.tryStart(chrome)) failed = "Open Chrome and go to its Settings."
                },
            )
            failed?.let { ErrorNote(it) }
        }
    }
}

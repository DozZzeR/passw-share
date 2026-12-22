package dev.keslorod.passwshare.ui

import android.os.Build
import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import dev.keslorod.passwshare.AppViewModel
import dev.keslorod.passwshare.CLIPBOARD_CLEAR_SECONDS
import dev.keslorod.passwshare.copySensitive
import dev.keslorod.passwshare.data.Revealed
import dev.keslorod.passwshare.data.Secret
import kotlinx.coroutines.delay

private const val SHOWN_FOR_MS = 30_000L
private const val MASK = "••••••••••"

/** One entry. The password is fetched only when the user asks to see or copy it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SecretSheet(
    model: AppViewModel,
    secret: Secret,
    onDismiss: () -> Unit,
    onEdit: (Revealed) -> Unit,
) {
    val context = LocalContext.current
    var revealed by remember(secret.id) { mutableStateOf<Revealed?>(null) }
    var shown by remember(secret.id) { mutableStateOf(false) }

    LaunchedEffect(shown) {
        if (shown) {
            delay(SHOWN_FOR_MS)
            shown = false
        }
    }

    fun withRevealed(action: (Revealed) -> Unit) {
        revealed?.let(action) ?: model.reveal(secret.id) { revealed = it; action(it) }
    }

    fun copy(value: String, what: String) {
        copySensitive(context, value)
        // From Android 13 the system confirms a copy itself.
        if (Build.VERSION.SDK_INT < 33) {
            Toast.makeText(context, "$what copied. Clipboard clears in $CLIPBOARD_CLEAR_SECONDS s.", Toast.LENGTH_SHORT).show()
        }
    }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(horizontal = 24.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(secret.title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                // Editing needs what is inside, so it is read first (and the server records that).
                TextButton(onClick = { withRevealed(onEdit) }) { Text("Edit") }
            }
            if (secret.knownBy.isNotEmpty()) {
                Text("Has access: ${secret.knownBy.joinToString { it.name }}",
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            model.message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (secret.username.isNotEmpty()) {
                ValueRow("Username", secret.username) { copy(secret.username, "Username") }
            }
            ValueRow(
                "Password",
                if (shown) revealed?.password.orEmpty() else MASK,
                mono = true,
                extra = {
                    IconButton(onClick = { if (shown) shown = false else withRevealed { shown = true } }) {
                        Icon(
                            if (shown) Icons.Filled.VisibilityOff else Icons.Filled.Visibility,
                            contentDescription = if (shown) "Hide password" else "Show password",
                        )
                    }
                },
            ) { withRevealed { copy(it.password, "Password") } }
            if (secret.domain.isNotEmpty()) ValueRow("Site", secret.domain) { copy(secret.domain, "Site") }
            // Address, notes and extra fields arrive with the password, so they appear once it was fetched.
            revealed?.let { details ->
                if (details.url.isNotEmpty()) ValueRow("Address", details.url) { copy(details.url, "Address") }
                if (details.notes.isNotEmpty()) ValueRow("Notes", details.notes) { copy(details.notes, "Notes") }
                details.fields.forEach { (name, value) -> ValueRow(name, value) { copy(value, name) } }
            }
        }
    }
}

@Composable
private fun ValueRow(
    label: String,
    value: String,
    mono: Boolean = false,
    extra: @Composable () -> Unit = {},
    onCopy: () -> Unit,
) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value, style = MaterialTheme.typography.bodyLarge, fontFamily = if (mono) FontFamily.Monospace else null)
        }
        extra()
        IconButton(onClick = onCopy) { Icon(Icons.Filled.ContentCopy, contentDescription = "Copy ${label.lowercase()}") }
    }
}

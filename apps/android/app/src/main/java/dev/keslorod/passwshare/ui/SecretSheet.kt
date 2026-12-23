package dev.keslorod.passwshare.ui

import android.os.Build
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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

    Sheet(title = null, onDismiss = onDismiss) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = Grid.edge),
            horizontalArrangement = Arrangement.spacedBy(Grid.iconGap),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LetterIcon(secret.title)
            Text(secret.title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
            // Editing needs what is inside, so it is read first (and the server records that).
            FilledTonalButton(
                onClick = { withRevealed(onEdit) }, shape = MaterialTheme.shapes.small,
                modifier = Modifier.heightIn(min = Grid.touch),
            ) {
                Icon(Icons.Filled.Edit, contentDescription = null, modifier = Modifier.padding(end = 8.dp).size(20.dp))
                Text("Edit")
            }
        }
        model.message?.let { ErrorNote(it, Modifier.padding(start = Grid.edge, end = Grid.edge, top = 12.dp)) }
        // Address, notes and extra fields arrive with the password, so they appear once it was fetched.
        val more = revealed?.let { details ->
            (listOf("Address" to details.url, "Notes" to details.notes) + details.fields).filter { it.second.isNotEmpty() }
        }.orEmpty()
        Surface(
            Modifier.fillMaxWidth().padding(horizontal = Grid.edge, vertical = 12.dp),
            shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column {
                if (secret.username.isNotEmpty()) {
                    ValueRow("Username", secret.username) { copy(secret.username, "Username") }
                    HorizontalDivider()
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
                if (secret.domain.isNotEmpty()) {
                    HorizontalDivider()
                    ValueRow("Site", secret.domain) { copy(secret.domain, "Site") }
                }
                more.forEach { (name, value) ->
                    HorizontalDivider()
                    ValueRow(name, value) { copy(value, name) }
                }
            }
        }
        if (secret.knownBy.isNotEmpty()) {
            Text(
                "Has access: ${secret.knownBy.joinToString { it.name }}",
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = Grid.edge),
            )
        }
    }
}

/** The whole row copies, as in the extension. */
@Composable
private fun ValueRow(
    label: String,
    value: String,
    mono: Boolean = false,
    extra: @Composable () -> Unit = {},
    onCopy: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().clickable(onClickLabel = "Copy ${label.lowercase()}", onClick = onCopy)
            .heightIn(min = 56.dp).padding(start = Grid.edge, end = Grid.iconButtonEnd),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value, style = MaterialTheme.typography.bodyLarge, fontFamily = if (mono) FontFamily.Monospace else null)
        }
        extra()
        IconButton(onClick = onCopy) { Icon(Icons.Filled.ContentCopy, contentDescription = "Copy ${label.lowercase()}") }
    }
}

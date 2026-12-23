package dev.keslorod.passwshare.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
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
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import dev.keslorod.passwshare.AppViewModel

@Composable
fun LockScreen(model: AppViewModel, onUnlock: () -> Unit, canDisconnect: Boolean = true) {
    var confirming by remember { mutableStateOf(false) }
    val owner = LocalLifecycleOwner.current
    // Ask once when the app is in front; after a refusal the button does it.
    LaunchedEffect(owner) {
        var asked = false
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            if (!asked) {
                asked = true
                onUnlock()
            }
        }
    }

    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = Grid.edge, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier.size(72.dp).background(MaterialTheme.colorScheme.primaryContainer, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                Icons.Filled.Lock, contentDescription = null, modifier = Modifier.size(32.dp),
                tint = MaterialTheme.colorScheme.onPrimaryContainer,
            )
        }
        Text("PasswShare is locked", style = MaterialTheme.typography.titleLarge)
        Text(model.profiles.joinToString("\n") { it.label }, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        model.message?.let { ErrorNote(it) }
        MainButton("Unlock", onUnlock)
        if (canDisconnect) TextButton(onClick = { confirming = true }) { Text("Disconnect this phone") }
    }

    if (confirming) DisconnectDialog(onDismiss = { confirming = false }) { confirming = false; model.disconnectAll() }
}

@Composable
fun DisconnectDialog(onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Disconnect this phone?") },
        text = { Text("Every saved sign-in is removed from the phone. Your passwords stay on the servers.") },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text("Disconnect", color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

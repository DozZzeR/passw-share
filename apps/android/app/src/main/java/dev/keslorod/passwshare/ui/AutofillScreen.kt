package dev.keslorod.passwshare.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.keslorod.passwshare.AppViewModel
import dev.keslorod.passwshare.Screen
import dev.keslorod.passwshare.data.FillTarget
import dev.keslorod.passwshare.data.Revealed
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.forHost
import dev.keslorod.passwshare.data.search

@Composable
fun AutofillScreen(
    model: AppViewModel,
    target: FillTarget,
    appName: String,
    onUnlock: () -> Unit,
    onFill: (Secret, Revealed) -> Unit,
    onClose: () -> Unit,
) {
    PasswTheme {
        Surface(Modifier.fillMaxSize()) {
            when (model.screen) {
                Screen.Locked -> LockScreen(model, onUnlock, canDisconnect = false)
                Screen.Connect -> Notice("Open PasswShare and connect to your server first.", onClose)
                Screen.Vault -> Chooser(model, target, appName, onFill, onClose)
            }
        }
    }
}

@Composable
private fun Notice(text: String, onClose: () -> Unit) {
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text, textAlign = TextAlign.Center)
        Button(onClick = onClose) { Text("Close") }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Chooser(
    model: AppViewModel,
    target: FillTarget,
    appName: String,
    onFill: (Secret, Revealed) -> Unit,
    onClose: () -> Unit,
) {
    var query by remember(model.activeId) { mutableStateOf("") }
    val appKey = remember(target) { (target as? FillTarget.App)?.let { model.appLinks.appKey(it.packageName) } }
    val linked = appKey?.let { model.appLinks.linked(it, model.activeId) }.orEmpty()

    val choose = { secret: Secret ->
        model.reveal(secret.id) { revealed ->
            if (appKey != null) model.appLinks.link(appKey, model.activeId, secret.id)
            onFill(secret, revealed)
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Fill password") },
                navigationIcon = { IconButton(onClick = onClose) { Icon(Icons.Filled.Close, contentDescription = "Close") } },
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            Text(
                when (target) {
                    is FillTarget.Web -> target.host
                    // The package name shows which app really asks, whatever it calls itself.
                    is FillTarget.App -> "$appName\n${target.packageName}"
                },
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
            if (model.profiles.size > 1) {
                Picker(
                    "Server", model.profiles.map { it.id to it.label }, model.activeId, model::show,
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                )
            }
            if (target is FillTarget.App) {
                OutlinedTextField(
                    query, { query = it }, singleLine = true,
                    label = { Text("Search") },
                    leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                )
            }
            if (model.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            model.message?.let { ErrorLine(it) }

            val (used, others) = when (target) {
                is FillTarget.Web -> forHost(model.secrets, target.host) to emptyList()
                is FillTarget.App -> search(model.secrets, query).partition { it.id in linked }
            }
            when {
                model.signedOut -> Hint("Your session on this server has ended. Open PasswShare and sign in again.")
                model.busy && !model.loaded -> Unit
                !model.loaded -> Button(onClick = model::reload, modifier = Modifier.padding(16.dp)) { Text("Reload") }
                used.isEmpty() && others.isEmpty() -> Hint(
                    if (target is FillTarget.Web) {
                        "No password for this site here. To use one, set this address in it."
                    } else {
                        "Nothing found."
                    },
                )
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    if (target is FillTarget.App && used.isNotEmpty()) item { Section("Used with this app") }
                    items(used, key = { it.id }) { Entry(it) { choose(it) } }
                    if (used.isNotEmpty() && others.isNotEmpty()) item { Section("Other passwords") }
                    items(others, key = { it.id }) { Entry(it) { choose(it) } }
                }
            }
        }
    }
}

@Composable
private fun Hint(text: String) {
    Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp))
}

@Composable
private fun Section(text: String) {
    Text(
        text, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
    )
}

@Composable
private fun Entry(secret: Secret, onClick: () -> Unit) {
    val second = listOf(secret.username, secret.domain).filter { it.isNotEmpty() }.joinToString(" · ")
    ListItem(
        headlineContent = { Text(secret.title) },
        supportingContent = if (second.isEmpty()) null else ({ Text(second) }),
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.clickable(onClick = onClick),
    )
}

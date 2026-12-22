package dev.keslorod.passwshare.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keslorod.passwshare.AppViewModel
import dev.keslorod.passwshare.data.search

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VaultScreen(model: AppViewModel) {
    var query by remember { mutableStateOf("") }
    var menu by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf<String?>(null) }
    val projectNames = model.projects.associate { it.id to if (it.isPersonal) "My Vault" else it.name }
    val shown = search(model.secrets, query)

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Secrets") },
                actions = {
                    IconButton(onClick = model::reload) { Icon(Icons.Filled.Refresh, contentDescription = "Reload") }
                    IconButton(onClick = model::lock) { Icon(Icons.Filled.Lock, contentDescription = "Lock") }
                    Box {
                        IconButton(onClick = { menu = true }) { Icon(Icons.Filled.MoreVert, contentDescription = "More") }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(text = { Text(model.email) }, enabled = false, onClick = {})
                            DropdownMenuItem(
                                text = { Text("Disconnect this phone") },
                                onClick = { menu = false; confirming = true },
                            )
                        }
                    }
                },
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            OutlinedTextField(
                query, { query = it }, singleLine = true,
                placeholder = { Text("Search") },
                leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                trailingIcon = if (query.isEmpty()) null else {
                    { IconButton(onClick = { query = "" }) { Icon(Icons.Filled.Close, contentDescription = "Clear search") } }
                },
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            )
            if (model.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (selected == null) model.message?.let {
                Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(16.dp))
            }
            if (shown.isEmpty() && !model.busy) {
                Column(
                    Modifier.fillMaxSize().padding(24.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        when {
                            !model.loaded -> "The list could not be loaded."
                            query.isNotBlank() -> "Nothing matches “$query”."
                            else -> "No secrets yet. Add them in the web interface or the browser extension."
                        },
                        textAlign = TextAlign.Center,
                    )
                    Button(onClick = { if (query.isNotBlank() && model.loaded) query = "" else model.reload() }) {
                        Text(if (query.isNotBlank() && model.loaded) "Clear search" else "Reload")
                    }
                }
            } else {
                LazyColumn(Modifier.fillMaxSize()) {
                    items(shown, key = { it.id }) { secret ->
                        ListItem(
                            headlineContent = { Text(secret.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            supportingContent = {
                                Text(
                                    listOf(secret.username, secret.domain).filter { it.isNotEmpty() }.joinToString(" · "),
                                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                                )
                            },
                            overlineContent = projectNames[secret.projectId]?.let { name -> { Text(name) } },
                            modifier = Modifier.clickable { model.showMessage(null); selected = secret.id },
                        )
                        HorizontalDivider()
                    }
                }
            }
        }
    }

    model.secrets.firstOrNull { it.id == selected }?.let { secret ->
        SecretSheet(model, secret, onDismiss = { selected = null; model.showMessage(null) })
    }
    if (confirming) DisconnectDialog(onDismiss = { confirming = false }) { confirming = false; model.disconnect() }
}

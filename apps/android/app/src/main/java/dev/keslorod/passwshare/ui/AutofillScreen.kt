package dev.keslorod.passwshare.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Android
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Dns
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.unit.dp
import dev.keslorod.passwshare.AppViewModel
import dev.keslorod.passwshare.Screen
import dev.keslorod.passwshare.data.FillTarget
import dev.keslorod.passwshare.data.Revealed
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.forHost
import dev.keslorod.passwshare.data.loginDomain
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
    val appKey = remember(target) { (target as? FillTarget.App)?.let { model.appLinks.appKey(it.packageName) } }
    // Kept here so it is still so after the editor closes.
    var choosingExisting by remember(model.activeId) { mutableStateOf(false) }
    val address = (target as? FillTarget.Web)?.let { siteAddress(it.host) }

    val fill = { secret: Secret, revealed: Revealed ->
        if (appKey != null) model.appLinks.link(appKey, model.activeId, secret.id)
        onFill(secret, revealed)
    }

    PasswTheme {
        Surface(Modifier.fillMaxSize()) {
            val editor = model.editor
            when {
                model.screen == Screen.Locked -> LockScreen(model, onUnlock, canDisconnect = false)
                model.screen == Screen.Connect -> Notice("Open PasswShare and connect to your server first.", onClose)
                editor != null -> {
                    val old = editor.secret?.domain.orEmpty()
                    val moves = target is FillTarget.Web && old.isNotEmpty() && !old.equals(target.host, ignoreCase = true)
                    EditorScreen(
                        model, editor,
                        note = if (moves) "This entry is filled on $old. Saving moves it to the address below." else null,
                    ) { saved, draft ->
                        // Saved for another site than this page: it must not be put into this one.
                        if (target is FillTarget.Web && loginDomain(draft.url) != target.host) {
                            model.showMessage("Saved. Its login page is another site, so it was not filled here.")
                        } else {
                            fill(
                                saved.copy(username = draft.username.trim()),
                                Revealed(draft.password, draft.url, draft.notes, emptyList()),
                            )
                        }
                    }
                }
                else -> Chooser(
                    model, target, appName, appKey, choosingExisting,
                    onChoosingExisting = { choosingExisting = it },
                    onChoose = { secret -> model.reveal(secret.id) { fill(secret, it) } },
                    onEdit = { secret -> model.reveal(secret.id) { model.editSecret(secret, it, address.takeIf { _ -> choosingExisting }) } },
                    onNew = {
                        val title = (target as? FillTarget.Web)?.host ?: appName
                        model.newSecret(title, address.orEmpty())
                    },
                    onClose = onClose,
                )
            }
        }
    }
}

/** The login page offered for a site autofill asked about; plain http only reaches it for this computer. */
private fun siteAddress(host: String): String =
    if (host == "localhost" || host == "127.0.0.1") "http://$host" else "https://$host"

@Composable
private fun Notice(text: String, onClose: () -> Unit) =
    Empty(Icons.Filled.Dns, text, Modifier.fillMaxSize().safeDrawingPadding(), "Close", onClose)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Chooser(
    model: AppViewModel,
    target: FillTarget,
    appName: String,
    appKey: String?,
    /** A site with no entry of its own: pick one of the others and give it this address. */
    choosingExisting: Boolean,
    onChoosingExisting: (Boolean) -> Unit,
    onChoose: (Secret) -> Unit,
    onEdit: (Secret) -> Unit,
    onNew: () -> Unit,
    onClose: () -> Unit,
) {
    var query by remember(model.activeId, choosingExisting) { mutableStateOf("") }
    val linked = appKey?.let { model.appLinks.linked(it, model.activeId) }.orEmpty()
    val back = { onChoosingExisting(false) }
    BackHandler(enabled = choosingExisting, onBack = back)

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(if (choosingExisting) "Add this site to" else "Fill password") },
                navigationIcon = {
                    if (choosingExisting) {
                        IconButton(onClick = back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") }
                    } else {
                        IconButton(onClick = onClose) { Icon(Icons.Filled.Close, contentDescription = "Close") }
                    }
                },
            )
        },
        bottomBar = {
            if (model.loaded && !model.signedOut && !choosingExisting) {
                Column(
                    Modifier.navigationBarsPadding().imePadding().padding(horizontal = Grid.edge, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(Grid.gap),
                ) {
                    if (target is FillTarget.Web) SecondButton("Use an existing password", { onChoosingExisting(true) })
                    MainButton("New password", onNew, icon = Icons.Filled.Add)
                }
            }
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = Grid.edge, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(Grid.iconGap), verticalAlignment = Alignment.CenterVertically,
            ) {
                SymbolIcon(if (target is FillTarget.Web) Icons.Filled.Language else Icons.Filled.Android)
                Column {
                    Text(if (target is FillTarget.Web) target.host else appName, style = MaterialTheme.typography.titleMedium)
                    // The package name shows which app really asks, whatever it calls itself.
                    if (target is FillTarget.App) {
                        Text(
                            target.packageName, style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
            if (model.profiles.size > 1) {
                Picker(
                    "Server", model.profiles.map { Option(it.id, it.label, Icons.Filled.Dns) }, model.activeId, model::show,
                    Modifier.padding(horizontal = Grid.edge, vertical = 4.dp),
                )
            }
            if (target is FillTarget.App || choosingExisting) {
                SearchField(query, { query = it }, Modifier.padding(vertical = 4.dp))
            }
            if (model.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            model.message?.let { ErrorNote(it, Modifier.padding(horizontal = Grid.edge, vertical = 4.dp)) }

            val (used, others) = when {
                choosingExisting -> emptyList<Secret>() to search(model.secrets, query)
                target is FillTarget.Web -> forHost(model.secrets, target.host) to emptyList()
                else -> search(model.secrets, query).partition { it.id in linked }
            }
            when {
                model.signedOut -> Empty(
                    Icons.AutoMirrored.Filled.Logout,
                    "Your session on this server has ended. Open PasswShare and sign in again.",
                )
                model.busy && !model.loaded -> Unit
                !model.loaded -> Empty(
                    Icons.Filled.Refresh, "The list could not be loaded.", action = "Reload", onClick = model::reload,
                )
                used.isEmpty() && others.isEmpty() ->
                    if (target is FillTarget.Web && !choosingExisting) Empty(Icons.Filled.Key, "No password for this site yet.")
                    else Empty(Icons.Filled.SearchOff, "Nothing found.")
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    if (target is FillTarget.App && used.isNotEmpty()) item { Section("Used with this app") }
                    items(used, key = { it.id }) { Entry(it, { onChoose(it) }, { onEdit(it) }) }
                    if (used.isNotEmpty() && others.isNotEmpty()) item { Section("Other passwords") }
                    items(others, key = { it.id }) {
                        // Choosing one for a new site opens it in the form; saving then fills it.
                        if (choosingExisting) Entry(it, { onEdit(it) }) else Entry(it, { onChoose(it) }, { onEdit(it) })
                    }
                }
            }
        }
    }
}

@Composable
private fun Section(text: String) {
    Text(
        text, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = Grid.edge, vertical = 8.dp),
    )
}

@Composable
private fun Entry(secret: Secret, onClick: () -> Unit, onEdit: (() -> Unit)? = null) = EntryRow(
    secret, onClick,
    trailing = onEdit?.let {
        {
            IconButton(onClick = it) {
                Icon(
                    Icons.Filled.Edit, contentDescription = "Edit ${secret.title}",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    },
)

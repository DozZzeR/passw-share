package dev.keslorod.passwshare.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Password
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import dev.keslorod.passwshare.SHARED
import dev.keslorod.passwshare.data.GROUP_NAME_MAX
import dev.keslorod.passwshare.data.Group
import dev.keslorod.passwshare.data.Layout
import dev.keslorod.passwshare.data.MAX_GROUPS
import dev.keslorod.passwshare.data.SORT_AZ
import dev.keslorod.passwshare.data.SORT_MANUAL
import dev.keslorod.passwshare.data.SORT_ZA
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.UNFILED
import dev.keslorod.passwshare.data.addFolder
import dev.keslorod.passwshare.data.groupEntries
import dev.keslorod.passwshare.data.moveEntry
import dev.keslorod.passwshare.data.moveFolder
import dev.keslorod.passwshare.data.removeFolder
import dev.keslorod.passwshare.data.renameFolder
import dev.keslorod.passwshare.data.search
import dev.keslorod.passwshare.data.stepEntry
import java.util.UUID

private val sortNames = listOf(SORT_AZ to "A–Z", SORT_ZA to "Z–A", SORT_MANUAL to "Manual")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VaultScreen(model: AppViewModel) {
    var query by remember(model.activeId) { mutableStateOf("") }
    var selected by remember(model.activeId) { mutableStateOf<String?>(null) }
    var organizing by remember(model.activeId, model.projectId) { mutableStateOf(false) }
    var removing by remember { mutableStateOf(false) }
    var autofill by remember { mutableStateOf(false) }

    val known = model.projects.map { it.id }.toSet()
    val inProject = model.secrets.filter {
        if (model.projectId == SHARED) it.projectId !in known else it.projectId == model.projectId
    }
    val shown = search(
        inProject.filter { model.categoryId.isEmpty() || it.categoryId == model.categoryId }, query,
    )
    val layout = model.layout.takeIf { model.inOwnVault }
    BackHandler(enabled = organizing) { organizing = false }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { ServerSwitcher(model) { removing = true } },
                actions = {
                    if (!model.signedOut) {
                        IconButton(onClick = model::reload) { Icon(Icons.Filled.Refresh, contentDescription = "Reload") }
                    }
                    IconButton(onClick = { autofill = true }) { Icon(Icons.Filled.Password, contentDescription = "Autofill") }
                    IconButton(onClick = model::lock) { Icon(Icons.Filled.Lock, contentDescription = "Lock") }
                },
            )
        },
        floatingActionButton = {
            if (model.loaded && !organizing && model.projects.isNotEmpty()) {
                ExtendedFloatingActionButton(
                    onClick = model::newSecret,
                    // The extended button hides its text from screen readers, so the icon carries the name.
                    icon = { Icon(Icons.Filled.Add, contentDescription = "Add password") },
                    text = { Text("Add password") },
                )
            }
        },
    ) { padding ->
        if (model.signedOut) {
            Empty("Your session on this server has ended.", "Sign in again", Modifier.padding(padding)) {
                model.addServer(model.profile?.apiBaseUrl.orEmpty())
            }
            return@Scaffold
        }
        Column(Modifier.fillMaxSize().padding(padding)) {
            AutofillHint { autofill = true }
            if (model.projects.isNotEmpty()) {
                Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Picker(
                        "Project",
                        model.projects.map { it.id to it.label } + (SHARED to "Shared with me"),
                        model.projectId, model::selectProject, Modifier.weight(1f),
                    )
                    if (model.categories.isNotEmpty()) {
                        Picker(
                            "Category",
                            listOf("" to "All categories") + model.categories.map { it.id to it.name },
                            model.categoryId, model::selectCategory, Modifier.weight(1f),
                        )
                    }
                }
            }
            OutlinedTextField(
                query, { query = it }, singleLine = true,
                placeholder = { Text("Search") },
                leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                trailingIcon = if (query.isEmpty()) null else {
                    { IconButton(onClick = { query = "" }) { Icon(Icons.Filled.Close, contentDescription = "Clear search") } }
                },
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            )
            if (layout != null) GroupTools(model, layout, organizing) { organizing = it }
            if (model.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (selected == null) model.message?.let { ErrorLine(it) }
            if (model.inOwnVault) model.layoutMessage?.let { ErrorLine(it) }

            when {
                shown.isEmpty() && !(layout != null && (organizing || layout.folders.isNotEmpty())) -> if (!model.busy) {
                    when {
                        !model.loaded -> Empty("The list could not be loaded.", "Reload", onClick = model::reload)
                        query.isNotBlank() -> Empty("Nothing matches “$query”.", "Clear search") { query = "" }
                        else -> Empty("Nothing here yet.", "Add password", onClick = model::newSecret)
                    }
                }
                else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
                    val open = { secret: Secret -> model.showMessage(null); selected = secret.id }
                    if (layout == null || (layout.folders.isEmpty() && !organizing)) {
                        val flat = if (layout?.sort == SORT_ZA) shown.reversed() else shown
                        items(flat, key = { it.id }) { SecretRow(it, onClick = { open(it) }) }
                    } else {
                        val groups = groupEntries(shown, layout)
                        val filtering = query.isNotBlank() || model.categoryId.isNotEmpty()
                        groups.forEach { group ->
                            val visible = organizing || group.items.isNotEmpty() || (!filtering && group.id != UNFILED)
                            if (!visible) return@forEach
                            val expanded = organizing || filtering || group.id !in model.collapsed
                            item(key = "group:${group.id}") {
                                GroupHeader(model, layout, group, expanded, organizing, filtering)
                            }
                            if (expanded) {
                                items(group.items, key = { it.id }) { secret ->
                                    SecretRow(
                                        secret,
                                        onClick = if (organizing) null else ({ open(secret) }),
                                        trailing = if (!organizing) null else {
                                            { MoveMenu(model, layout, groups, group.id, secret) }
                                        },
                                    )
                                }
                            }
                        }
                        if (organizing) item(key = "new-group") { NewGroup(model, layout) }
                    }
                }
            }
        }
    }

    model.secrets.firstOrNull { it.id == selected }?.let { secret ->
        SecretSheet(
            model, secret,
            onDismiss = { selected = null; model.showMessage(null) },
            onEdit = { details -> selected = null; model.editSecret(secret, details) },
        )
    }
    if (autofill) AutofillSheet { autofill = false }
    if (removing) {
        AlertDialog(
            onDismissRequest = { removing = false },
            title = { Text("Disconnect ${model.profile?.label}?") },
            text = { Text("Its saved sign-in is removed from the phone. The passwords stay on the server.") },
            confirmButton = {
                TextButton(onClick = { removing = false; model.disconnectServer() }) {
                    Text("Disconnect", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { removing = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun ServerSwitcher(model: AppViewModel, onRemove: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { open = true }) {
            Text(
                model.profile?.label.orEmpty(), style = MaterialTheme.typography.titleMedium,
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false),
            )
            Icon(Icons.Filled.ArrowDropDown, contentDescription = "Switch server")
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            model.profiles.forEach { profile ->
                DropdownMenuItem(
                    text = { Text(profile.label) },
                    trailingIcon = if (profile.id != model.activeId) null else {
                        { Icon(Icons.Filled.Check, contentDescription = "Selected") }
                    },
                    onClick = { open = false; if (profile.id != model.activeId) model.show(profile.id) },
                )
            }
            HorizontalDivider()
            if (model.email.isNotEmpty()) DropdownMenuItem(text = { Text(model.email) }, enabled = false, onClick = {})
            DropdownMenuItem(text = { Text("Add server") }, onClick = { open = false; model.addServer() })
            DropdownMenuItem(text = { Text("Disconnect this server") }, onClick = { open = false; onRemove() })
        }
    }
}

@Composable
private fun GroupTools(model: AppViewModel, layout: Layout, organizing: Boolean, onOrganize: (Boolean) -> Unit) {
    var sorting by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
        Box {
            TextButton(onClick = { sorting = true }, enabled = model.layoutReady) {
                Text("Sort: ${sortNames.firstOrNull { it.first == layout.sort }?.second.orEmpty()}")
            }
            DropdownMenu(expanded = sorting, onDismissRequest = { sorting = false }) {
                sortNames.forEach { (sort, name) ->
                    DropdownMenuItem(
                        text = { Text(name) },
                        onClick = { sorting = false; model.saveLayout(layout.copy(sort = sort)) },
                    )
                }
            }
        }
        TextButton(onClick = { onOrganize(!organizing) }) { Text(if (organizing) "Done" else "Edit groups") }
    }
}

@Composable
private fun GroupHeader(
    model: AppViewModel,
    layout: Layout,
    group: Group,
    expanded: Boolean,
    organizing: Boolean,
    filtering: Boolean,
) {
    var menu by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf(false) }
    val at = layout.folders.indexOfFirst { it.id == group.id }
    ListItem(
        leadingContent = { if (group.id != UNFILED) Icon(Icons.Filled.Folder, contentDescription = null) },
        headlineContent = {
            Text(
                "${group.name} · ${group.items.size}", style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.primary,
            )
        },
        trailingContent = {
            if (organizing && group.id != UNFILED) {
                Box {
                    IconButton(onClick = { menu = true }) {
                        Icon(Icons.Filled.MoreVert, contentDescription = "Group ${group.name} actions")
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(
                            text = { Text("Rename") }, enabled = model.layoutReady,
                            onClick = { menu = false; renaming = true },
                        )
                        DropdownMenuItem(
                            text = { Text("Move up") }, enabled = model.layoutReady && at > 0,
                            onClick = { menu = false; model.saveLayout(layout.moveFolder(group.id, at - 1)) },
                        )
                        DropdownMenuItem(
                            text = { Text("Move down") },
                            enabled = model.layoutReady && at < layout.folders.lastIndex,
                            onClick = { menu = false; model.saveLayout(layout.moveFolder(group.id, at + 1)) },
                        )
                        DropdownMenuItem(
                            text = { Text("Delete group", color = MaterialTheme.colorScheme.error) },
                            enabled = model.layoutReady,
                            onClick = { menu = false; model.saveLayout(layout.removeFolder(group.id)) },
                        )
                    }
                }
            } else if (!organizing && !filtering) {
                Icon(
                    if (expanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                    contentDescription = if (expanded) "Collapse" else "Expand",
                )
            }
        },
        modifier = if (organizing || filtering) Modifier else Modifier.clickable { model.toggleGroup(group.id) },
    )
    HorizontalDivider()
    if (renaming) {
        NameDialog("Rename group", group.name, "Rename", onDismiss = { renaming = false }) { name ->
            renaming = false
            model.saveLayout(layout.renameFolder(group.id, name))
        }
    }
}

@Composable
private fun SecretRow(secret: Secret, onClick: (() -> Unit)?, trailing: (@Composable () -> Unit)? = null) {
    val details = listOf(secret.username, secret.domain).filter { it.isNotEmpty() }.joinToString(" · ")
    ListItem(
        headlineContent = { Text(secret.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        supportingContent = if (details.isEmpty()) null else {
            { Text(details, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        },
        trailingContent = trailing,
        modifier = if (onClick == null) Modifier else Modifier.clickable(onClick = onClick),
    )
    HorizontalDivider()
}

@Composable
private fun MoveMenu(model: AppViewModel, layout: Layout, groups: List<Group>, groupId: String, secret: Secret) {
    var open by remember { mutableStateOf(false) }
    val up = layout.stepEntry(groups, secret.id, -1)
    val down = layout.stepEntry(groups, secret.id, 1)
    Box {
        TextButton(onClick = { open = true }, enabled = model.layoutReady) { Text("Move") }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(text = { Text("Up") }, enabled = up != null, onClick = { open = false; up?.let(model::saveLayout) })
            DropdownMenuItem(text = { Text("Down") }, enabled = down != null, onClick = { open = false; down?.let(model::saveLayout) })
            HorizontalDivider()
            (layout.folders.map { it.id to it.name } + (UNFILED to "Unfiled"))
                .filter { it.first != groupId }
                .forEach { (id, name) ->
                    DropdownMenuItem(
                        text = { Text("To $name") },
                        onClick = { open = false; model.saveLayout(layout.moveEntry(secret.id, id)) },
                    )
                }
        }
    }
}

@Composable
private fun NewGroup(model: AppViewModel, layout: Layout) {
    var naming by remember { mutableStateOf(false) }
    OutlinedButton(
        onClick = { naming = true },
        enabled = model.layoutReady && layout.folders.size < MAX_GROUPS,
        modifier = Modifier.fillMaxWidth().padding(16.dp).heightIn(min = 48.dp),
    ) {
        Icon(Icons.Filled.Add, contentDescription = null, modifier = Modifier.padding(end = 8.dp))
        Text("New group")
    }
    if (naming) {
        NameDialog("New group", "", "Add", onDismiss = { naming = false }) { name ->
            naming = false
            model.saveLayout(layout.addFolder(name, UUID.randomUUID().toString()))
        }
    }
}

@Composable
private fun NameDialog(title: String, initial: String, action: String, onDismiss: () -> Unit, onDone: (String) -> Unit) {
    var name by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            OutlinedTextField(name, { name = it.take(GROUP_NAME_MAX) }, label = { Text("Group name") }, singleLine = true)
        },
        confirmButton = { TextButton(onClick = { onDone(name) }, enabled = name.isNotBlank()) { Text(action) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
internal fun ErrorLine(text: String) {
    Text(text, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
}

@Composable
private fun Empty(text: String, action: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Column(
        modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text, textAlign = TextAlign.Center)
        Button(onClick = onClick) { Text(action) }
    }
}

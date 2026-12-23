package dev.keslorod.passwshare.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.automirrored.filled.Sort
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CreateNewFolder
import androidx.compose.material.icons.filled.Dns
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Password
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keslorod.passwshare.AppViewModel
import dev.keslorod.passwshare.SHARED
import dev.keslorod.passwshare.data.GROUP_NAME_MAX
import dev.keslorod.passwshare.data.Layout
import dev.keslorod.passwshare.data.MAX_GROUPS
import dev.keslorod.passwshare.data.SORT_AZ
import dev.keslorod.passwshare.data.SORT_MANUAL
import dev.keslorod.passwshare.data.SORT_ZA
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.UNFILED
import dev.keslorod.passwshare.data.addFolder
import dev.keslorod.passwshare.data.groupEntries
import dev.keslorod.passwshare.data.search
import java.util.UUID

private val sortNames = listOf(SORT_AZ to "A–Z", SORT_ZA to "Z–A", SORT_MANUAL to "Manual")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VaultScreen(model: AppViewModel) {
    var query by remember(model.activeId) { mutableStateOf("") }
    var selected by remember(model.activeId) { mutableStateOf<String?>(null) }
    var organizing by remember(model.activeId, model.projectId) { mutableStateOf(false) }
    var moving by remember(model.activeId, model.projectId) { mutableStateOf<String?>(null) }
    var removing by remember { mutableStateOf(false) }
    var autofill by remember { mutableStateOf(false) }

    val inProject = inProject(model, model.projectId)
    val shown = search(
        inProject.filter { model.categoryId.isEmpty() || it.categoryId == model.categoryId }, query,
    )
    val filtering = query.isNotBlank() || model.categoryId.isNotEmpty()
    val layout = model.layout.takeIf { model.inOwnVault }
    // Shown flat first, the list would jump into folders a moment later.
    val awaitingGroups = model.inOwnVault && model.layout == null && model.layoutMessage == null
    val clear = { query = ""; model.selectCategory("") }
    BackHandler(enabled = organizing) { organizing = false }

    Scaffold(
        topBar = {
            if (organizing) {
                TopAppBar(
                    title = { Text("Edit groups") },
                    actions = { TextButton(onClick = { organizing = false }) { Text("Done") } },
                )
            } else {
                TopAppBar(
                    title = { ServerSwitcher(model) { removing = true } },
                    actions = {
                        IconButton(onClick = model::lock) { Icon(Icons.Filled.Lock, contentDescription = "Lock") }
                        MoreMenu(model) { autofill = true }
                    },
                )
            }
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
            Empty(
                Icons.AutoMirrored.Filled.Logout, "Your session on this server has ended.",
                Modifier.fillMaxSize().padding(padding), "Sign in again",
            ) { model.addServer(model.profile?.apiBaseUrl.orEmpty()) }
            return@Scaffold
        }
        Column(Modifier.fillMaxSize().padding(padding)) {
            SearchField(query, { query = it })
            // Its place is kept, so the list does not jump when loading starts and ends.
            Box(Modifier.fillMaxWidth().padding(top = 4.dp).height(4.dp)) {
                if (model.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            }
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
                item(key = "top") {
                    Column(
                        Modifier.padding(horizontal = Grid.edge, vertical = 4.dp),
                        verticalArrangement = Arrangement.spacedBy(Grid.gap),
                    ) {
                        if (selected == null) model.message?.let { ErrorNote(it) }
                        if (model.inOwnVault) model.layoutMessage?.let { ErrorNote(it) }
                        if (!organizing) {
                            AutofillHint { autofill = true }
                            if (model.projects.isNotEmpty()) ProjectPicker(model)
                        }
                    }
                }
                if (!organizing && model.categories.isNotEmpty()) item(key = "categories") { CategoryChips(model) }
                if (model.loaded && !awaitingGroups) {
                    item(key = "tools") {
                        ListTools(
                            model, layout, if (filtering) "${shown.size} of ${inProject.size}" else passwords(shown.size),
                            organizing,
                        ) {
                            model.selectCategory("")
                            organizing = true
                        }
                    }
                }

                val open = { secret: Secret -> model.showMessage(null); selected = secret.id }
                val tree = layout != null && (organizing || layout.folders.isNotEmpty())
                when {
                    !model.loaded -> if (!model.busy) item(key = "empty") {
                        Empty(Icons.Filled.Refresh, "The list could not be loaded.", action = "Reload", onClick = model::reload)
                    }
                    awaitingGroups -> Unit
                    shown.isEmpty() && filtering -> item(key = "empty") {
                        Empty(
                            Icons.Filled.SearchOff,
                            if (query.isBlank()) "No passwords in this category." else "Nothing matches “$query”.",
                            action = "Show all", onClick = clear,
                        )
                    }
                    tree -> tree(model, layout!!, shown, organizing, filtering, open) { moving = it.id }
                    shown.isEmpty() -> item(key = "empty") {
                        // Entries shared one by one are given by others, so there is nothing to add here.
                        if (model.projectId == SHARED) Empty(Icons.Filled.Share, "Passwords others share with you appear here.")
                        else Empty(Icons.Filled.Key, "No passwords here yet.", action = "Add password", onClick = model::newSecret)
                    }
                    else -> items(if (layout?.sort == SORT_ZA) shown.reversed() else shown, key = { it.id }) {
                        EntryRow(it, onClick = { open(it) })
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
    val moved = shown.firstOrNull { it.id == moving }
    if (moved != null && layout != null) MoveSheet(model, layout, groupEntries(shown, layout), moved) { moving = null }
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

private fun inProject(model: AppViewModel, projectId: String): List<Secret> {
    if (projectId != SHARED) return model.secrets.filter { it.projectId == projectId }
    val known = model.projects.map { it.id }.toSet()
    return model.secrets.filter { it.projectId !in known }
}

/** The groups as folders with their entries hanging on a line below. */
private fun LazyListScope.tree(
    model: AppViewModel,
    layout: Layout,
    shown: List<Secret>,
    organizing: Boolean,
    filtering: Boolean,
    onOpen: (Secret) -> Unit,
    onMove: (Secret) -> Unit,
) {
    if (organizing) item(key = "new-group") { NewGroup(model, layout) }
    groupEntries(shown, layout).forEach { group ->
        // While filtering only what matched counts; Unfiled is not a folder, so it hides when empty.
        if (group.items.isEmpty() && (filtering || (group.id == UNFILED && !organizing))) return@forEach
        val expanded = organizing || filtering || group.id !in model.collapsed
        item(key = "group:${group.id}") {
            GroupHeader(model, layout, group, expanded, organizing, canFold = !organizing && !filtering)
        }
        if (!expanded) return@forEach
        if (group.items.isEmpty()) item(key = "empty:${group.id}") { EmptyGroup() }
        itemsIndexed(group.items, key = { _, it -> it.id }) { i, secret ->
            val branch = if (i == group.items.lastIndex) Branch.Last else Branch.Middle
            if (organizing) MovableRow(secret, branch, model.layoutReady) { onMove(secret) }
            else EntryRow(secret, onClick = { onOpen(secret) }, branch = branch)
        }
    }
}

/** Title and account of the shown server; opens the list of servers. */
@Composable
private fun ServerSwitcher(model: AppViewModel, onRemove: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Row(
        Modifier.clickable(onClickLabel = "Switch server", role = Role.DropdownList) { open = true }.padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f, fill = false)) {
            Text(
                model.profile?.label.orEmpty(), style = MaterialTheme.typography.titleMedium,
                maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            // The bar has a fixed height: with large text only the server fits, the account is in the list.
            if (model.email.isNotEmpty() && LocalDensity.current.fontScale <= 1.3f) {
                Text(
                    model.email, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Icon(
            Icons.Filled.ExpandMore, contentDescription = "Switch server", modifier = Modifier.padding(start = 4.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    if (open) {
        Sheet("Servers", onDismiss = { open = false }) { close ->
            model.profiles.forEach { profile ->
                val shown = profile.id == model.activeId
                OptionRow(Option(profile.id, profile.label, Icons.Filled.Dns, if (shown) model.email else ""), shown) {
                    close { if (!shown) model.show(profile.id) }
                }
            }
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            ActionRow("Add server", Icons.Filled.Add) { close { model.addServer() } }
            ActionRow("Disconnect ${model.profile?.label}", Icons.AutoMirrored.Filled.Logout, danger = true) { close(onRemove) }
        }
    }
}

@Composable
private fun MoreMenu(model: AppViewModel, onAutofill: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }) { Icon(Icons.Filled.MoreVert, contentDescription = "More") }
        Menu(expanded = open, onDismiss = { open = false }) {
            DropdownMenuItem(
                text = { Text("Reload") }, enabled = !model.signedOut,
                leadingIcon = { Icon(Icons.Filled.Refresh, contentDescription = null) },
                onClick = { open = false; model.reload() },
            )
            DropdownMenuItem(
                text = { Text("Autofill") },
                leadingIcon = { Icon(Icons.Filled.Password, contentDescription = null) },
                onClick = { open = false; onAutofill() },
            )
        }
    }
}

@Composable
private fun ProjectPicker(model: AppViewModel) {
    val options = model.projects.map {
        Option(
            it.id, it.label, if (it.isPersonal) Icons.Filled.Person else Icons.Filled.Groups,
            "${passwords(inProject(model, it.id).size)} · ${it.summary}",
        )
    } + Option(SHARED, "Shared with me", Icons.Filled.Share, "${passwords(inProject(model, SHARED).size)} · Given to you one by one.")
    Picker("Project", options, model.projectId, model::selectProject)
}

@Composable
private fun CategoryChips(model: AppViewModel) {
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = Grid.edge),
        horizontalArrangement = Arrangement.spacedBy(Grid.gap),
    ) {
        (listOf("" to "All") + model.categories.map { it.id to it.name }).forEach { (id, name) ->
            val chosen = id == model.categoryId
            FilterChip(
                selected = chosen,
                // Tapping the chosen category again shows everything.
                onClick = { model.selectCategory(if (chosen) "" else id) },
                label = { Text(name) },
                leadingIcon = if (!chosen) null else {
                    { Icon(Icons.Filled.Check, contentDescription = null) }
                },
            )
        }
    }
}

/** How much is shown, and in one's own vault its order and the way to the groups. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ListTools(model: AppViewModel, layout: Layout?, count: String, organizing: Boolean, onOrganize: () -> Unit) {
    var sorting by remember { mutableStateOf(false) }
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = Grid.edge, vertical = 4.dp).heightIn(min = Grid.touch),
        horizontalArrangement = Arrangement.SpaceBetween,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(count, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (layout == null) return@FlowRow
        Row(horizontalArrangement = Arrangement.spacedBy(Grid.gap)) {
            Box {
                AssistChip(
                    onClick = { sorting = true }, enabled = model.layoutReady,
                    label = { Text(sortNames.firstOrNull { it.first == layout.sort }?.second.orEmpty()) },
                    leadingIcon = { Icon(Icons.AutoMirrored.Filled.Sort, contentDescription = "Sort") },
                    trailingIcon = { Icon(Icons.Filled.ArrowDropDown, contentDescription = null) },
                )
                Menu(expanded = sorting, onDismiss = { sorting = false }) {
                    sortNames.forEach { (sort, name) ->
                        DropdownMenuItem(
                            text = { Text(name) },
                            trailingIcon = if (sort != layout.sort) null else {
                                { Icon(Icons.Filled.Check, contentDescription = "Selected") }
                            },
                            onClick = { sorting = false; model.saveLayout(layout.copy(sort = sort)) },
                        )
                    }
                }
            }
            if (!organizing) {
                AssistChip(
                    onClick = onOrganize,
                    label = { Text("Edit groups") },
                    leadingIcon = { Icon(Icons.Filled.FolderOpen, contentDescription = null) },
                )
            }
        }
    }
}

@Composable
private fun NewGroup(model: AppViewModel, layout: Layout) {
    var naming by remember { mutableStateOf(false) }
    SecondButton(
        "New group", { naming = true }, Modifier.padding(horizontal = Grid.edge, vertical = 4.dp),
        enabled = model.layoutReady && layout.folders.size < MAX_GROUPS, icon = Icons.Filled.CreateNewFolder,
    )
    if (naming) {
        NameDialog("New group", "", "Add", onDismiss = { naming = false }) { name ->
            naming = false
            model.saveLayout(layout.addFolder(name, UUID.randomUUID().toString()))
        }
    }
}

@Composable
internal fun NameDialog(title: String, initial: String, action: String, onDismiss: () -> Unit, onDone: (String) -> Unit) {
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

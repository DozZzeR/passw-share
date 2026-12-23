package dev.keslorod.passwshare.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.DriveFileMove
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Inbox
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keslorod.passwshare.AppViewModel
import dev.keslorod.passwshare.data.Group
import dev.keslorod.passwshare.data.Layout
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.UNFILED
import dev.keslorod.passwshare.data.moveEntry
import dev.keslorod.passwshare.data.moveFolder
import dev.keslorod.passwshare.data.removeFolder
import dev.keslorod.passwshare.data.renameFolder
import dev.keslorod.passwshare.data.stepEntry

/** A folder: arrow, open or closed folder, name and how many are inside. The whole bar folds it. */
@Composable
internal fun GroupHeader(
    model: AppViewModel,
    layout: Layout,
    group: Group,
    expanded: Boolean,
    organizing: Boolean,
    canFold: Boolean,
) {
    val colors = MaterialTheme.colorScheme
    val folder = group.id != UNFILED
    val ink = if (folder) colors.primary else colors.onSurfaceVariant
    Surface(
        modifier = Modifier.fillMaxWidth().padding(start = Grid.edge, end = Grid.edge, top = Grid.gap),
        shape = MaterialTheme.shapes.small,
        color = if (folder) colors.primaryContainer.copy(alpha = 0.55f) else colors.surfaceContainerHighest.copy(alpha = 0.55f),
        border = BorderStroke(1.dp, if (folder) colors.primary.copy(alpha = 0.35f) else colors.outlineVariant),
    ) {
        Row(
            Modifier
                .then(
                    if (!canFold) Modifier else Modifier
                        .clickable(onClickLabel = if (expanded) "Collapse" else "Expand") { model.toggleGroup(group.id) }
                        .semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" },
                )
                .heightIn(min = Grid.touch).padding(start = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // The arrow stands over the tree line, the folder over the icons of its entries.
            Box(Modifier.size(24.dp)) {
                if (canFold) {
                    Icon(
                        if (expanded) Icons.Filled.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight,
                        contentDescription = null, tint = ink,
                    )
                }
            }
            Box(Modifier.width(Grid.icon), contentAlignment = Alignment.Center) {
                Icon(folderIcon(folder, expanded && group.items.isNotEmpty()), contentDescription = null, tint = ink)
            }
            Text(
                group.name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(start = Grid.iconGap, end = 8.dp),
            )
            Count(group.items.size)
            if (organizing && folder) GroupMenu(model, layout, group)
        }
    }
}

private fun folderIcon(folder: Boolean, open: Boolean): ImageVector = when {
    !folder -> Icons.Filled.Inbox
    open -> Icons.Filled.FolderOpen
    else -> Icons.Filled.Folder
}

@Composable
private fun Count(count: Int) {
    Surface(
        Modifier.padding(end = 12.dp).clearAndSetSemantics { contentDescription = passwords(count) },
        shape = MaterialTheme.shapes.small, color = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
    ) {
        Text(
            "$count", style = MaterialTheme.typography.labelMedium, textAlign = TextAlign.Center,
            modifier = Modifier.widthIn(min = 28.dp).padding(horizontal = 8.dp, vertical = 4.dp),
        )
    }
}

@Composable
private fun GroupMenu(model: AppViewModel, layout: Layout, group: Group) {
    var menu by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf(false) }
    val at = layout.folders.indexOfFirst { it.id == group.id }
    val ready = model.layoutReady
    Box {
        IconButton(onClick = { menu = true }) {
            Icon(Icons.Filled.MoreVert, contentDescription = "Group ${group.name} actions")
        }
        Menu(expanded = menu, onDismiss = { menu = false }) {
            DropdownMenuItem(
                text = { Text("Rename") }, enabled = ready,
                leadingIcon = { Icon(Icons.Filled.Edit, contentDescription = null) },
                onClick = { menu = false; renaming = true },
            )
            DropdownMenuItem(
                text = { Text("Move up") }, enabled = ready && at > 0,
                leadingIcon = { Icon(Icons.Filled.ArrowUpward, contentDescription = null) },
                onClick = { menu = false; model.saveLayout(layout.moveFolder(group.id, at - 1)) },
            )
            DropdownMenuItem(
                text = { Text("Move down") }, enabled = ready && at < layout.folders.lastIndex,
                leadingIcon = { Icon(Icons.Filled.ArrowDownward, contentDescription = null) },
                onClick = { menu = false; model.saveLayout(layout.moveFolder(group.id, at + 1)) },
            )
            HorizontalDivider()
            DropdownMenuItem(
                text = { Text("Delete group", color = MaterialTheme.colorScheme.error) }, enabled = ready,
                leadingIcon = { Icon(Icons.Filled.Delete, contentDescription = null, tint = MaterialTheme.colorScheme.error) },
                onClick = { menu = false; model.saveLayout(layout.removeFolder(group.id)) },
            )
        }
    }
    if (renaming) {
        NameDialog("Rename group", group.name, "Rename", onDismiss = { renaming = false }) { name ->
            renaming = false
            model.saveLayout(layout.renameFolder(group.id, name))
        }
    }
}

@Composable
internal fun EmptyGroup() {
    Box(
        Modifier.fillMaxWidth().treeLine(Branch.Last).heightIn(min = 40.dp).padding(start = Grid.nested, end = Grid.edge),
        contentAlignment = Alignment.CenterStart,
    ) {
        Text("Empty", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** While editing groups a tap anywhere on the row moves the entry. */
@Composable
internal fun MovableRow(secret: Secret, branch: Branch, enabled: Boolean, onMove: () -> Unit) {
    EntryRow(secret, onClick = { if (enabled) onMove() }, branch = branch, onClickLabel = "Move") {
        IconButton(onClick = onMove, enabled = enabled) {
            Icon(
                Icons.AutoMirrored.Filled.DriveFileMove, contentDescription = "Move ${secret.title}",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** Steps leave the sheet open, to go several places at once; choosing a group closes it. */
@Composable
internal fun MoveSheet(model: AppViewModel, layout: Layout, groups: List<Group>, secret: Secret, onDismiss: () -> Unit) {
    val current = groups.firstOrNull { group -> group.items.any { it.id == secret.id } } ?: return
    val up = layout.stepEntry(groups, secret.id, -1)
    val down = layout.stepEntry(groups, secret.id, 1)
    val ready = model.layoutReady
    Sheet("Move “${secret.title}”", onDismiss) { close ->
        Text(
            "${current.name} · ${current.items.indexOfFirst { it.id == secret.id } + 1} of ${current.items.size}",
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = Grid.edge),
        )
        ActionRow("One place up", Icons.Filled.ArrowUpward, enabled = ready && up != null) { up?.let(model::saveLayout) }
        ActionRow("One place down", Icons.Filled.ArrowDownward, enabled = ready && down != null) { down?.let(model::saveLayout) }
        HorizontalDivider(Modifier.padding(vertical = 8.dp))
        (layout.folders.map { it.id to it.name } + (UNFILED to "Unfiled")).forEach { (id, name) ->
            OptionRow(Option(id, name, folderIcon(id != UNFILED, false)), id == current.id) {
                close { if (id != current.id) model.saveLayout(layout.moveEntry(secret.id, id)) }
            }
        }
    }
}

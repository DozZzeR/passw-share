package dev.keslorod.passwshare.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.clickable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

class Option(val id: String, val name: String, val icon: ImageVector, val note: String = "")

/** One of many (project, server): a field that shows the choice and opens the list from the bottom. */
@Composable
fun Picker(
    label: String,
    options: List<Option>,
    selected: String,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    var open by remember { mutableStateOf(false) }
    val current = options.firstOrNull { it.id == selected }
    Surface(
        onClick = { open = true },
        shape = MaterialTheme.shapes.small,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier.fillMaxWidth().semantics { role = Role.DropdownList },
    ) {
        Row(
            Modifier.heightIn(min = 56.dp).padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(Grid.iconGap),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            current?.let { SymbolIcon(it.icon) }
            Column(Modifier.weight(1f)) {
                Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(
                    current?.name.orEmpty(), style = MaterialTheme.typography.titleMedium,
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
            Icon(Icons.Filled.ExpandMore, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    if (open) {
        Sheet(label, onDismiss = { open = false }) { close ->
            options.forEach { option ->
                OptionRow(option, option.id == selected) { close { if (option.id != selected) onSelect(option.id) } }
            }
        }
    }
}

/** The one bottom sheet of the app. `close` slides it away first, then runs what was chosen. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Sheet(
    title: String?,
    onDismiss: () -> Unit,
    content: @Composable ColumnScope.(close: (then: () -> Unit) -> Unit) -> Unit,
) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val close = { then: () -> Unit ->
        scope.launch { state.hide() }.invokeOnCompletion {
            // Left the screen while closing: the choice belongs to something no longer shown.
            if (it == null) {
                onDismiss()
                then()
            }
        }
        Unit
    }
    ModalBottomSheet(
        onDismissRequest = onDismiss, sheetState = state,
        containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom = 16.dp)) {
            if (title != null) {
                Text(
                    title, style = MaterialTheme.typography.titleLarge,
                    maxLines = 2, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(start = Grid.edge, end = Grid.edge, bottom = 8.dp),
                )
            }
            content(close)
        }
    }
}

@Composable
fun OptionRow(option: Option, selected: Boolean, onClick: () -> Unit) {
    SheetRow(
        option.name, option.icon, option.note,
        modifier = Modifier.selectable(selected, role = Role.RadioButton, onClick = onClick),
        selected = selected,
    )
}

@Composable
fun ActionRow(
    text: String,
    icon: ImageVector,
    enabled: Boolean = true,
    danger: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    SheetRow(
        text, icon, "",
        modifier = Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        color = when {
            !enabled -> colors.onSurface.copy(alpha = 0.38f)
            danger -> colors.error
            else -> colors.onSurface
        },
    )
}

@Composable
private fun SheetRow(
    text: String,
    icon: ImageVector,
    note: String,
    modifier: Modifier,
    selected: Boolean = false,
    color: Color = MaterialTheme.colorScheme.onSurface,
) {
    val colors = MaterialTheme.colorScheme
    Row(
        modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = Grid.edge, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(Grid.iconGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (selected) SymbolIcon(icon) else SymbolIcon(icon, colors.surfaceContainerHighest, color.copy(alpha = color.alpha * 0.8f))
        Column(Modifier.weight(1f)) {
            Text(text, style = MaterialTheme.typography.bodyLarge, color = color)
            if (note.isNotEmpty()) {
                Text(
                    note, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant,
                    maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (selected) Icon(Icons.Filled.Check, contentDescription = null, tint = colors.primary)
    }
}

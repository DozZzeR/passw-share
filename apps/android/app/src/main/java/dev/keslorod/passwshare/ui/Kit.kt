package dev.keslorod.passwshare.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keslorod.passwshare.data.Secret

/* The parts every screen is built from: one look for one thing. */

/** Where a row stands in its folder; the tree line ends at the last one. */
enum class Branch { Middle, Last }

/** The line from the folder's arrow down to this row, with a turn towards the row itself. */
@Composable
fun Modifier.treeLine(branch: Branch): Modifier {
    val color = MaterialTheme.colorScheme.outline
    return drawBehind {
        val x = Grid.treeLine.toPx()
        val end = Grid.nested.toPx() - 4.dp.toPx()
        val middle = size.height / 2
        val radius = 6.dp.toPx()
        val stroke = Stroke(1.dp.toPx())
        val turn = Path().apply {
            moveTo(x, 0f)
            lineTo(x, middle - radius)
            quadraticTo(x, middle, x + radius, middle)
            lineTo(end, middle)
        }
        drawPath(turn, color, style = stroke)
        if (branch == Branch.Middle) drawLine(color, Offset(x, 0f), Offset(x, size.height), stroke.width)
    }
}

@Composable
fun LetterIcon(title: String) {
    Box(
        Modifier.size(Grid.icon).background(MaterialTheme.colorScheme.surfaceContainerHighest, MaterialTheme.shapes.small)
            // A picture of the title next to it: nothing to read out.
            .clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        Text(
            (title.trim().firstOrNull() ?: '?').uppercase(),
            style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
fun SymbolIcon(
    icon: ImageVector,
    background: Color = MaterialTheme.colorScheme.primaryContainer,
    tint: Color = MaterialTheme.colorScheme.onPrimaryContainer,
) {
    Box(
        Modifier.size(Grid.icon).background(background, MaterialTheme.shapes.small),
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp)) }
}

/** An entry in any list. [branch] puts it inside a folder. */
@Composable
fun EntryRow(
    secret: Secret,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    branch: Branch? = null,
    onClickLabel: String? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val details = listOf(secret.username, secret.domain).filter { it.isNotEmpty() }.joinToString(" · ")
    Row(
        modifier.fillMaxWidth().clickable(onClickLabel = onClickLabel, onClick = onClick)
            .then(if (branch == null) Modifier else Modifier.treeLine(branch))
            .heightIn(min = 56.dp)
            .padding(
                start = if (branch == null) Grid.edge else Grid.nested,
                end = if (trailing == null) Grid.edge else Grid.iconButtonEnd,
            ),
        horizontalArrangement = Arrangement.spacedBy(Grid.iconGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        LetterIcon(secret.title)
        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
            Text(secret.title, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (details.isNotEmpty()) {
                Text(
                    details, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        trailing?.invoke(this)
    }
}

@Composable
fun SearchField(query: String, onChange: (String) -> Unit, modifier: Modifier = Modifier) {
    OutlinedTextField(
        query, onChange, singleLine = true,
        placeholder = { Text("Search") },
        leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
        trailingIcon = if (query.isEmpty()) null else {
            { IconButton(onClick = { onChange("") }) { Icon(Icons.Filled.Close, contentDescription = "Clear search") } }
        },
        colors = OutlinedTextFieldDefaults.colors(
            focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow,
            unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow,
            unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
        ),
        modifier = modifier.fillMaxWidth().padding(horizontal = Grid.edge),
    )
}

@Composable
fun PasswordField(value: String, onChange: (String) -> Unit) {
    var visible by remember { mutableStateOf(false) }
    OutlinedTextField(
        value, onChange, label = { Text("Password") }, singleLine = true,
        visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
        trailingIcon = {
            IconButton(onClick = { visible = !visible }) {
                Icon(
                    if (visible) Icons.Filled.VisibilityOff else Icons.Filled.Visibility,
                    contentDescription = if (visible) "Hide password" else "Show password",
                )
            }
        },
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
fun MainButton(text: String, onClick: () -> Unit, enabled: Boolean = true, icon: ImageVector? = null) {
    Button(
        onClick, Modifier.fillMaxWidth().heightIn(min = Grid.touch), enabled = enabled, shape = MaterialTheme.shapes.small,
    ) { ButtonContent(text, icon) }
}

@Composable
fun SecondButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: ImageVector? = null,
) {
    OutlinedButton(
        onClick, modifier.fillMaxWidth().heightIn(min = Grid.touch), enabled = enabled, shape = MaterialTheme.shapes.small,
    ) { ButtonContent(text, icon) }
}

@Composable
private fun ButtonContent(text: String, icon: ImageVector?) {
    if (icon != null) Icon(icon, contentDescription = null, modifier = Modifier.padding(end = 8.dp).size(20.dp))
    Text(text)
}

/** Something went wrong; without its own margins, so it fits a list, a form or a sheet. */
@Composable
fun ErrorNote(text: String, modifier: Modifier = Modifier) =
    Note(text, Icons.Filled.ErrorOutline, MaterialTheme.colorScheme.errorContainer, MaterialTheme.colorScheme.onErrorContainer, modifier)

@Composable
fun Note(text: String, icon: ImageVector, background: Color, content: Color, modifier: Modifier = Modifier) {
    Surface(modifier.fillMaxWidth(), shape = MaterialTheme.shapes.small, color = background, contentColor = content) {
        Row(Modifier.padding(12.dp), horizontalArrangement = Arrangement.spacedBy(Grid.iconGap)) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(20.dp))
            Text(text, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/** Nothing to show: what this place is for and the one step that helps. */
@Composable
fun Empty(
    icon: ImageVector,
    text: String,
    modifier: Modifier = Modifier,
    action: String? = null,
    onClick: () -> Unit = {},
) {
    Column(
        modifier.fillMaxWidth().padding(horizontal = Grid.edge, vertical = 48.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(icon, contentDescription = null, modifier = Modifier.size(48.dp), tint = MaterialTheme.colorScheme.outline)
        Text(text, textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (action != null) {
            Button(onClick, Modifier.heightIn(min = Grid.touch), shape = MaterialTheme.shapes.small) { Text(action) }
        }
    }
}

fun passwords(count: Int) = if (count == 1) "1 password" else "$count passwords"

/** A short menu at its button; the edge keeps it apart from the cards below it. */
@Composable
fun Menu(expanded: Boolean, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    DropdownMenu(
        expanded, onDismiss, containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant), content = content,
    )
}

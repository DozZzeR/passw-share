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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import dev.keslorod.passwshare.AppViewModel
import dev.keslorod.passwshare.Editor
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.SecretDraft
import dev.keslorod.passwshare.data.isValidSecretUrl
import dev.keslorod.passwshare.data.loginDomain

/** Add a new entry or change an existing one. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EditorScreen(
    model: AppViewModel,
    editor: Editor,
    /** Something to know before saving. */
    note: String? = null,
    onSaved: (Secret, SecretDraft) -> Unit = { _, _ -> },
) {
    var draft by remember(editor) { mutableStateOf(editor.draft) }
    var visible by remember(editor) { mutableStateOf(false) }
    var revokeChoice by remember(editor) { mutableStateOf<Boolean?>(null) }
    var discarding by remember(editor) { mutableStateOf(false) }

    val knownBy = editor.secret?.knownBy.orEmpty()
    // Changing the password proposes revoking current shares until the user decides, as on the web.
    val revoke = revokeChoice ?: (knownBy.isNotEmpty() && draft.password != editor.before?.password)
    val leave = { if (draft != editor.draft) discarding = true else model.closeEditor() }
    BackHandler(onBack = leave)

    val badUrl = draft.url.isNotBlank() && !isValidSecretUrl(draft.url)
    val ready = draft.title.isNotBlank() && draft.password.isNotEmpty() && draft.projectId.isNotEmpty() && !badUrl

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(if (editor.secret == null) "New password" else "Edit") },
                navigationIcon = {
                    IconButton(onClick = leave) { Icon(Icons.Filled.Close, contentDescription = "Close") }
                },
            )
        },
        bottomBar = {
            Column(Modifier.navigationBarsPadding().imePadding().padding(16.dp)) {
                model.message?.let {
                    Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(bottom = 8.dp))
                }
                if (model.saving) LinearProgressIndicator(Modifier.fillMaxWidth().padding(bottom = 8.dp))
                if (!ready) {
                    Text(
                        if (badUrl) "Fix the login page address to save." else "A title and a password are needed.",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(bottom = 8.dp),
                    )
                }
                Button(
                    onClick = { model.save(draft, revoke) { onSaved(it, draft) } },
                    enabled = ready && !model.saving && !model.stale,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                ) { Text("Save") }
            }
        },
    ) { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            note?.let { Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            if (editor.secret == null) {
                Picker(
                    "Project", model.projects.map { it.id to it.label }, draft.projectId,
                    { draft = draft.copy(projectId = it) },
                )
                if (model.projects.any { it.id == draft.projectId && !it.isPersonal }) {
                    Text("Shared project: its members will see this.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            OutlinedTextField(
                draft.title, { draft = draft.copy(title = it) }, label = { Text("Title") }, singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                draft.username, { draft = draft.copy(username = it) }, label = { Text("Username") }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, autoCorrectEnabled = false),
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                draft.password, { draft = draft.copy(password = it) }, label = { Text("Password") }, singleLine = true,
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
            if (knownBy.isNotEmpty()) {
                Row(
                    Modifier.fillMaxWidth().toggleable(revoke, role = Role.Checkbox) { revokeChoice = it },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Checkbox(revoke, onCheckedChange = null, modifier = Modifier.padding(end = 12.dp))
                    Text("Revoke access (${knownBy.size}: ${knownBy.joinToString { it.name }})")
                }
                if (!revoke) Text("They will still be able to read the new password.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            OutlinedTextField(
                draft.url, { draft = draft.copy(url = it) }, label = { Text("Login page (optional)") }, singleLine = true,
                isError = badUrl,
                supportingText = {
                    Text(
                        when {
                            badUrl -> "Use a full address, for example https://example.com/login"
                            else -> loginDomain(draft.url)?.let { "Autofill on $it" } ?: "No login page: no autofill on sites"
                        },
                    )
                },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                draft.notes, { draft = draft.copy(notes = it) }, label = { Text("Notes (encrypted, optional)") },
                minLines = 3, modifier = Modifier.fillMaxWidth().padding(bottom = 16.dp),
            )
        }
    }

    if (discarding) {
        AlertDialog(
            onDismissRequest = { discarding = false },
            title = { Text("Discard changes?") },
            confirmButton = {
                TextButton(onClick = { discarding = false; model.closeEditor() }) {
                    Text("Discard", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { discarding = false }) { Text("Keep editing") } },
        )
    }
}

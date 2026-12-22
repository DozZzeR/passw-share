package dev.keslorod.passwshare.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import dev.keslorod.passwshare.AppViewModel
import dev.keslorod.passwshare.BuildConfig
import dev.keslorod.passwshare.data.ConnectString
import dev.keslorod.passwshare.data.apiBaseUrl
import dev.keslorod.passwshare.data.parseConnectString

@Composable
fun ConnectScreen(model: AppViewModel) {
    val context = LocalContext.current
    var server by remember { mutableStateOf(model.addAddress) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var visible by remember { mutableStateOf(false) }
    var scanning by remember { mutableStateOf(false) }
    var scanned by remember { mutableStateOf<ConnectString?>(null) }

    val askCamera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) scanning = true
        else model.showMessage("Without the camera, sign in with your password below.")
    }
    val scan = {
        model.showMessage(null)
        if (context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) scanning = true
        else askCamera.launch(Manifest.permission.CAMERA)
    }

    if (scanning) {
        BackHandler { scanning = false }
        ScanScreen(
            onClose = { scanning = false },
            onText = { text ->
                val connect = parseConnectString(text, BuildConfig.DEBUG)
                scanning = false
                if (connect == null) model.showMessage("This is not a PasswShare connect code.") else scanned = connect
            },
        )
        return
    }

    // A scanned code names a server, so the user confirms it before anything is sent.
    scanned?.let { connect ->
        AlertDialog(
            onDismissRequest = { scanned = null },
            title = { Text("Connect to this server?") },
            text = { Text(connect.apiBaseUrl) },
            confirmButton = { TextButton(onClick = { scanned = null; model.signIn(connect) }) { Text("Connect") } },
            dismissButton = { TextButton(onClick = { scanned = null }) { Text("Cancel") } },
        )
    }

    val address = apiBaseUrl(server, BuildConfig.DEBUG)
    val ready = address != null && email.isNotBlank() && password.isNotEmpty() && (!model.needsCode || code.isNotBlank())

    Column(
        Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(if (model.adding) "Add a server" else "PasswShare", style = MaterialTheme.typography.headlineMedium)
        if (model.adding) TextButton(onClick = model::cancelAdding) { Text("Back to passwords") }
        Text(
            "On a computer where you are signed in, open “Connected clients”, press “Show QR code to connect” and scan it.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Button(onClick = scan, enabled = !model.busy, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
            Icon(Icons.Filled.QrCodeScanner, contentDescription = null, modifier = Modifier.padding(end = 8.dp))
            Text("Scan QR code")
        }
        Text("or sign in with your password", color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.align(Alignment.CenterHorizontally))

        model.message?.let { Text(it, color = MaterialTheme.colorScheme.error) }

        OutlinedTextField(
            server, { server = it; model.resetSignIn() }, label = { Text("Server address") }, singleLine = true,
            placeholder = { Text("vault.example.com") },
            isError = server.isNotBlank() && address == null,
            supportingText = if (server.isNotBlank() && address == null) {
                { Text("Use an https:// address.") }
            } else null,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            email, { email = it; model.resetSignIn() }, label = { Text("Email") }, singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, autoCorrectEnabled = false),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            password, { password = it }, label = { Text("Password") }, singleLine = true,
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
        if (model.needsCode) {
            OutlinedTextField(
                code, { code = it }, label = { Text("Two-factor code") }, singleLine = true,
                supportingText = { Text("6 digits from your authenticator app, or a recovery code.") },
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        OutlinedButton(
            onClick = { model.signIn(address!!, email, password, code); code = "" },
            enabled = ready && !model.busy,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        ) { Text("Sign in") }
        if (model.busy) CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
    }
}

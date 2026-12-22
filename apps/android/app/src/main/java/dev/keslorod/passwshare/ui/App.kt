package dev.keslorod.passwshare.ui

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import dev.keslorod.passwshare.AppViewModel
import dev.keslorod.passwshare.Screen

@Composable
fun App(model: AppViewModel, onUnlock: () -> Unit, onSeal: () -> Unit) {
    PasswTheme {
        Surface(Modifier.fillMaxSize()) {
            // A sign-in that succeeded is sealed right away.
            LaunchedEffect(model.pending) { if (model.pending != null) onSeal() }
            when (model.screen) {
                Screen.Connect -> ConnectScreen(model)
                Screen.Locked -> LockScreen(model, onUnlock)
                Screen.Vault -> VaultScreen(model)
            }
        }
    }
}

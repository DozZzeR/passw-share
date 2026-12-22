package dev.keslorod.passwshare.ui

import androidx.activity.compose.BackHandler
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
            // A first sign-in that succeeded is sealed right away.
            LaunchedEffect(model.pending) { if (model.pending != null) onSeal() }
            val editor = model.editor
            when {
                model.screen == Screen.Connect -> ConnectScreen(model)
                model.screen == Screen.Locked -> LockScreen(model, onUnlock)
                model.adding -> {
                    BackHandler(onBack = model::cancelAdding)
                    ConnectScreen(model)
                }
                editor != null -> EditorScreen(model, editor)
                else -> VaultScreen(model)
            }
        }
    }
}

package dev.keslorod.passwshare.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val light = lightColorScheme(
    primary = Color(0xFF1F6FEB), onPrimary = Color.White,
    primaryContainer = Color(0xFFDCE8FF), onPrimaryContainer = Color(0xFF0B2F66),
    background = Color(0xFFF6F8FA), surface = Color(0xFFF6F8FA), onSurface = Color(0xFF1C2128),
    surfaceContainerLow = Color.White, surfaceContainer = Color.White, onSurfaceVariant = Color(0xFF59636E),
)

private val dark = darkColorScheme(
    primary = Color(0xFF4C93FF), onPrimary = Color(0xFF00142E),
    primaryContainer = Color(0xFF13325C), onPrimaryContainer = Color(0xFFD6E6FF),
    background = Color(0xFF0D1117), surface = Color(0xFF0D1117), onSurface = Color(0xFFE6EDF3),
    surfaceContainerLow = Color(0xFF161B22), surfaceContainer = Color(0xFF161B22),
    surfaceContainerHighest = Color(0xFF21262D), onSurfaceVariant = Color(0xFF9DA7B3),
)

@Composable
fun PasswTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) dark else light, content = content)
}

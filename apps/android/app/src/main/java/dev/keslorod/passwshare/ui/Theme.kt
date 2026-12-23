package dev.keslorod.passwshare.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

// The palette of apps/shared/theme.css. Every role the app shows is set: an unset one falls back to
// Material's purple.
private val light = lightColorScheme(
    primary = Color(0xFF1F6FEB), onPrimary = Color.White,
    primaryContainer = Color(0xFFDCE8FF), onPrimaryContainer = Color(0xFF0B2F66),
    secondary = Color(0xFF59636E), onSecondary = Color.White,
    secondaryContainer = Color(0xFFDCE8FF), onSecondaryContainer = Color(0xFF0B2F66),
    background = Color(0xFFF4F6F9), onBackground = Color(0xFF1F2328),
    surface = Color(0xFFF4F6F9), onSurface = Color(0xFF1F2328),
    surfaceVariant = Color(0xFFE7EBF0), onSurfaceVariant = Color(0xFF59636E),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color.White, surfaceContainer = Color.White,
    surfaceContainerHigh = Color.White, surfaceContainerHighest = Color(0xFFE7EBF0),
    outline = Color(0xFF818B95), outlineVariant = Color(0xFFD0D7DE),
    error = Color(0xFFCF222E), onError = Color.White,
    errorContainer = Color(0xFFFFEBE9), onErrorContainer = Color(0xFF82071E),
)

private val dark = darkColorScheme(
    primary = Color(0xFF4C93FF), onPrimary = Color(0xFF00142E),
    primaryContainer = Color(0xFF13325C), onPrimaryContainer = Color(0xFFD6E6FF),
    secondary = Color(0xFF9DA7B3), onSecondary = Color(0xFF0D1117),
    secondaryContainer = Color(0xFF13325C), onSecondaryContainer = Color(0xFFD6E6FF),
    background = Color(0xFF0D1117), onBackground = Color(0xFFE6EDF3),
    surface = Color(0xFF0D1117), onSurface = Color(0xFFE6EDF3),
    surfaceVariant = Color(0xFF21262D), onSurfaceVariant = Color(0xFF9DA7B3),
    surfaceContainerLowest = Color(0xFF0D1117), surfaceContainerLow = Color(0xFF161B22),
    surfaceContainer = Color(0xFF161B22), surfaceContainerHigh = Color(0xFF1C2128),
    surfaceContainerHighest = Color(0xFF262C34),
    outline = Color(0xFF6E7681), outlineVariant = Color(0xFF30363D),
    error = Color(0xFFFF7B72), onError = Color(0xFF3C0A08),
    errorContainer = Color(0xFF3C1618), onErrorContainer = Color(0xFFFFC1BB),
)

private val shapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp), // fields, menus
    small = RoundedCornerShape(8.dp), // buttons, chips, avatars, folder headers
    medium = RoundedCornerShape(12.dp), // cards
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(20.dp), // sheets, dialogs
)

private val typography = Typography().run {
    copy(
        headlineMedium = headlineMedium.copy(fontWeight = FontWeight.SemiBold),
        titleLarge = titleLarge.copy(fontWeight = FontWeight.SemiBold),
        titleMedium = titleMedium.copy(fontWeight = FontWeight.SemiBold),
        titleSmall = titleSmall.copy(fontWeight = FontWeight.SemiBold),
    )
}

/**
 * The columns everything lines up on, in dp from the left edge of the screen:
 * 16 edge | 36 folder arrow and tree line | 48 icon in a folder | 92 text in a folder.
 */
object Grid {
    val edge = 16.dp
    val gap = 8.dp
    val icon = 32.dp
    val iconGap = 12.dp
    val treeLine = 36.dp
    val nested = 48.dp
    val touch = 48.dp
    /** End padding of a row that ends with an icon button: its picture then ends at [edge]. */
    val iconButtonEnd = 4.dp
}

@Composable
fun PasswTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (isSystemInDarkTheme()) dark else light,
        shapes = shapes, typography = typography, content = content,
    )
}

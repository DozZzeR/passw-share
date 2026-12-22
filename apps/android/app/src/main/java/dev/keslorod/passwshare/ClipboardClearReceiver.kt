package dev.keslorod.passwshare

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PersistableBundle

const val CLIPBOARD_CLEAR_SECONDS = 45

/**
 * Wipes the clipboard a while after a secret was copied. An alarm rather than a timer, because a
 * backgrounded process may be frozen. The clipboard cannot be read from the background, so whatever
 * is in it by then is cleared.
 */
class ClipboardClearReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        context.getSystemService(ClipboardManager::class.java).clearPrimaryClip()
    }
}

fun copySensitive(context: Context, value: String) {
    val clip = ClipData.newPlainText("PasswShare", value)
    // Keeps the value out of the system's copy preview and keyboard history (the key exists from 33).
    clip.description.extras = PersistableBundle().apply {
        val key = if (Build.VERSION.SDK_INT >= 33) ClipDescription.EXTRA_IS_SENSITIVE else "android.content.extra.IS_SENSITIVE"
        putBoolean(key, true)
    }
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
    val clear = PendingIntent.getBroadcast(
        context, 0, Intent(context, ClipboardClearReceiver::class.java),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    context.getSystemService(AlarmManager::class.java)
        .set(AlarmManager.RTC, System.currentTimeMillis() + CLIPBOARD_CLEAR_SECONDS * 1000L, clear)
}

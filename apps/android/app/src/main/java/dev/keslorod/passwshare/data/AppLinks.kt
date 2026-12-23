package dev.keslorod.passwshare.data

import android.content.Context
import android.content.pm.PackageManager
import java.security.MessageDigest

/**
 * Which entry the user picked for which app. An app is its package together with its signing
 * certificate, so another app under the same name does not inherit the choice. Only ids are kept.
 */
class AppLinks(private val context: Context) {
    private val prefs = context.getSharedPreferences("applinks", Context.MODE_PRIVATE)

    /** Null when the app cannot be identified; nothing is remembered for it then. */
    fun appKey(packageName: String): String? = try {
        val info = context.packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        info.signingInfo?.apkContentsSigners?.map { certificate ->
            MessageDigest.getInstance("SHA-256").digest(certificate.toByteArray()).joinToString("") { "%02x".format(it) }
        }?.sorted()?.takeIf { it.isNotEmpty() }?.let { "$packageName|${it.joinToString(",")}" }
    } catch (e: PackageManager.NameNotFoundException) {
        null
    }

    fun linked(appKey: String, profileId: String): Set<String> = prefs.getStringSet(appKey, emptySet()).orEmpty()
        .filter { it.substringBefore('/') == profileId }.map { it.substringAfter('/') }.toSet()

    fun link(appKey: String, profileId: String, secretId: String) {
        val all = prefs.getStringSet(appKey, emptySet()).orEmpty()
        prefs.edit().putStringSet(appKey, all + "$profileId/$secretId").apply()
    }

    fun forget(profileId: String) {
        val edit = prefs.edit()
        prefs.all.keys.forEach { key ->
            val kept = prefs.getStringSet(key, emptySet()).orEmpty().filter { it.substringBefore('/') != profileId }
            if (kept.isEmpty()) edit.remove(key) else edit.putStringSet(key, kept.toSet())
        }
        edit.apply()
    }

    fun clear() {
        prefs.edit().clear().apply()
    }
}

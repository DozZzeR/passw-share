package dev.keslorod.passwshare

import android.app.PendingIntent
import android.app.assist.AssistStructure
import android.content.Intent
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.Dataset
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveRequest
import android.view.View
import android.view.autofill.AutofillId
import android.widget.RemoteViews
import dev.keslorod.passwshare.data.FieldInfo
import dev.keslorod.passwshare.data.FillTarget
import dev.keslorod.passwshare.data.SessionVault
import dev.keslorod.passwshare.data.fillTarget
import dev.keslorod.passwshare.data.findLoginFields
import java.util.concurrent.atomic.AtomicInteger

/**
 * Offers one "Fill from PasswShare" row on sign-in fields. It holds no secrets: the row opens
 * [AutofillActivity], which asks for the fingerprint and reveals only the chosen entry.
 */
class PasswAutofillService : AutofillService() {
    override fun onFillRequest(request: FillRequest, cancellationSignal: CancellationSignal, callback: FillCallback) {
        callback.onSuccess(response(request.fillContexts.last().structure))
    }

    // Saving passwords typed elsewhere is not offered.
    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) = callback.onSuccess()

    private fun response(structure: AssistStructure): FillResponse? {
        val app = structure.activityComponent.packageName
        if (app == packageName || !SessionVault(this).isConnected) return null

        val fields = mutableListOf<Pair<AutofillId, FieldInfo>>()
        repeat(structure.windowNodeCount) { collect(structure.getWindowNodeAt(it).rootViewNode, "", "", fields) }
        val found = findLoginFields(fields.map { it.second }) ?: return null
        val target = fillTarget(app, fields[found.password ?: found.username!!].second) ?: return null

        val open = Intent(this, AutofillActivity::class.java)
            .putExtra(AutofillActivity.USERNAME_ID, found.username?.let { fields[it].first })
            .putExtra(AutofillActivity.PASSWORD_ID, found.password?.let { fields[it].first })
            .putExtra(AutofillActivity.APP, app)
            .putExtra(AutofillActivity.HOST, (target as? FillTarget.Web)?.host)
        val sender = PendingIntent.getActivity(
            this, requests.incrementAndGet(), open,
            // Mutable: the system adds its own extras when it starts the activity.
            PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_CANCEL_CURRENT,
        ).intentSender

        val row = RemoteViews(packageName, android.R.layout.simple_list_item_1)
        row.setTextViewText(android.R.id.text1, getString(R.string.autofill_row))
        @Suppress("DEPRECATION") // The replacement needs Android 13.
        val dataset = Dataset.Builder(row).apply {
            found.all.forEach { setValue(fields[it].first, null) }
            setAuthentication(sender)
        }.build()
        return FillResponse.Builder().addDataset(dataset).build()
    }

    /** Visible text fields, top to bottom, each with the site of the frame it sits in. */
    private fun collect(
        node: AssistStructure.ViewNode,
        domain: String,
        scheme: String,
        into: MutableList<Pair<AutofillId, FieldInfo>>,
    ) {
        if (node.visibility != View.VISIBLE) return
        val ownDomain = node.webDomain.orEmpty()
        val webDomain = ownDomain.ifEmpty { domain }
        val webScheme = if (ownDomain.isEmpty()) scheme else node.webScheme.orEmpty()

        val id = node.autofillId
        val html = node.htmlInfo
        val isInput = html?.tag.equals("input", ignoreCase = true)
        if (id != null && node.autofillType == View.AUTOFILL_TYPE_TEXT && (isInput || node.childCount == 0)) {
            val attributes = html?.attributes.orEmpty().associate { it.first.lowercase() to it.second }
            val htmlType = attributes["type"].orEmpty()
            if (htmlType.lowercase() !in setOf("hidden", "submit", "button", "checkbox", "radio")) {
                into += id to FieldInfo(
                    hints = node.autofillHints?.toList().orEmpty(),
                    htmlType = htmlType,
                    autocomplete = attributes["autocomplete"].orEmpty(),
                    names = listOfNotNull(node.idEntry, attributes["name"], attributes["id"], node.hint),
                    inputType = node.inputType,
                    webDomain = webDomain,
                    webScheme = webScheme,
                )
            }
        }
        repeat(node.childCount) { collect(node.getChildAt(it), webDomain, webScheme, into) }
    }

    private companion object {
        val requests = AtomicInteger()
    }
}

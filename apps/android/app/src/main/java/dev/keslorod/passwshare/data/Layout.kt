package dev.keslorod.passwshare.data

import org.json.JSONArray
import org.json.JSONObject
import java.text.Collator

/*
 * The personal folders ("groups") shared with the web app and the browser extension: the same rules as
 * apps/shared/layout.mjs, so an arrangement made on one of them looks the same on the others.
 * Entry ids that are not visible right now are kept as they are.
 */

const val UNFILED = ""
const val SORT_AZ = "title-asc"
const val SORT_ZA = "title-desc"
const val SORT_MANUAL = "manual"
const val MAX_GROUPS = 100
const val GROUP_NAME_MAX = 80

data class Folder(val id: String, val name: String, val entries: List<String>)

data class Layout(val version: Int, val sort: String, val folders: List<Folder>) {
    fun toJson(): JSONObject = JSONObject().put("version", version).put("sort", sort).put(
        "folders",
        JSONArray(folders.map { JSONObject().put("id", it.id).put("name", it.name).put("entries", JSONArray(it.entries)) }),
    )
}

fun parseLayout(body: String): Layout = JSONObject(body).let { json ->
    val folders = json.getJSONArray("folders")
    Layout(
        json.getInt("version"),
        json.getString("sort"),
        List(folders.length()) { i ->
            val folder = folders.getJSONObject(i)
            val entries = folder.getJSONArray("entries")
            Folder(folder.getString("id"), folder.getString("name"), List(entries.length()) { entries.getString(it) })
        },
    )
}

data class Group(val id: String, val name: String, val items: List<Secret>)

/** Groups in layout order, then Unfiled. With manual sort a group keeps its saved order; Unfiled is by title. */
fun groupEntries(items: List<Secret>, layout: Layout): List<Group> {
    val collator = Collator.getInstance()
    val byTitle = Comparator<Secret> { a, b -> collator.compare(a.title, b.title).takeIf { it != 0 } ?: a.id.compareTo(b.id) }
    val ordered = if (layout.sort == SORT_ZA) byTitle.reversed() else byTitle
    val remaining = items.associateBy { it.id }.toMutableMap()
    val groups = layout.folders.map { folder ->
        val inside = folder.entries.mapNotNull { remaining.remove(it) }
        Group(folder.id, folder.name, if (layout.sort == SORT_MANUAL) inside else inside.sortedWith(ordered))
    }
    return groups + Group(UNFILED, "Unfiled", remaining.values.sortedWith(ordered))
}

fun Layout.addFolder(name: String, id: String) = copy(folders = folders + Folder(id, name.trim(), emptyList()))

fun Layout.renameFolder(folderId: String, name: String) =
    copy(folders = folders.map { if (it.id == folderId) it.copy(name = name.trim()) else it })

/** The group goes away; its entries fall back to Unfiled. No entry is deleted. */
fun Layout.removeFolder(folderId: String) = copy(folders = folders.filter { it.id != folderId })

fun Layout.moveFolder(folderId: String, index: Int): Layout {
    val folder = folders.firstOrNull { it.id == folderId } ?: return this
    val rest = folders - folder
    val at = index.coerceIn(0, rest.size)
    return copy(folders = rest.take(at) + folder + rest.drop(at))
}

/**
 * Moves an entry into a group ([UNFILED] takes it out of every group), before [beforeId] when that entry
 * is in the target group, otherwise at the end. Reordering inside a group switches to manual sort.
 */
fun Layout.moveEntry(entryId: String, folderId: String, beforeId: String? = null): Layout {
    val source = folders.firstOrNull { entryId in it.entries }
    val next = folders.map { folder ->
        val entries = folder.entries - entryId
        if (folder.id != folderId) return@map folder.copy(entries = entries)
        val at = beforeId?.let { entries.indexOf(it) } ?: -1
        val position = if (at < 0) entries.size else at
        folder.copy(entries = entries.take(position) + entryId + entries.drop(position))
    }
    val reordered = folderId != UNFILED && source?.id == folderId
    return copy(folders = next, sort = if (reordered) SORT_MANUAL else sort)
}

/**
 * One step up (-1) or down (+1) over the groups as [shown]: inside a group the entry swaps with its
 * neighbour; past a group's edge it goes to the next group. Null when there is nowhere to go.
 */
fun Layout.stepEntry(shown: List<Group>, entryId: String, delta: Int): Layout? {
    val g = shown.indexOfFirst { group -> group.items.any { it.id == entryId } }
    if (g < 0) return null
    val group = shown[g]
    val i = group.items.indexOfFirst { it.id == entryId }
    if (group.id != UNFILED && i + delta in group.items.indices) {
        // Freeze the shown order first, so a step from A–Z order moves exactly one place.
        val frozen = freezeOrder(group)
        val neighbour = group.items[i + delta].id
        if (delta < 0) return frozen.moveEntry(entryId, group.id, neighbour)
        val rest = frozen.folders.first { it.id == group.id }.entries - entryId
        return frozen.moveEntry(entryId, group.id, rest.getOrNull(rest.indexOf(neighbour) + 1))
    }
    val next = shown.getOrNull(g + delta) ?: return null
    if (next.id == UNFILED) return moveEntry(entryId, UNFILED)
    return moveEntry(entryId, next.id, if (delta > 0) next.items.firstOrNull()?.id else null)
}

/** Saves the shown order of a group as its manual order (hidden ids stay after the shown ones). */
private fun Layout.freezeOrder(group: Group): Layout {
    if (sort == SORT_MANUAL || group.id == UNFILED) return this
    val shownIds = group.items.map { it.id }
    return copy(
        folders = folders.map { folder ->
            if (folder.id == group.id) folder.copy(entries = shownIds + (folder.entries - shownIds.toSet())) else folder
        },
    )
}

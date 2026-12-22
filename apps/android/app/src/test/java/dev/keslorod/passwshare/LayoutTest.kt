package dev.keslorod.passwshare

import dev.keslorod.passwshare.data.Folder
import dev.keslorod.passwshare.data.Group
import dev.keslorod.passwshare.data.Layout
import dev.keslorod.passwshare.data.SORT_AZ
import dev.keslorod.passwshare.data.SORT_MANUAL
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.UNFILED
import dev.keslorod.passwshare.data.addFolder
import dev.keslorod.passwshare.data.groupEntries
import dev.keslorod.passwshare.data.moveEntry
import dev.keslorod.passwshare.data.moveFolder
import dev.keslorod.passwshare.data.parseLayout
import dev.keslorod.passwshare.data.removeFolder
import dev.keslorod.passwshare.data.renameFolder
import dev.keslorod.passwshare.data.stepEntry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The same cases as apps/shared/layout.test.mjs: the phone and the extension must agree. */
class LayoutTest {
    private fun entry(id: String, title: String) = Secret(id, "p", title, "", "")

    private val base = Layout(
        3, SORT_AZ,
        listOf(Folder("w", "Work", listOf("b", "a", "hidden")), Folder("h", "Home", emptyList())),
    )
    private val items = listOf(entry("a", "Alpha"), entry("b", "Beta"), entry("c", "Gamma"), entry("d", "Delta"))
    private fun ids(groups: List<Group>) = groups.map { group -> group.id to group.items.map { it.id } }
    private fun entries(layout: Layout, folder: Int) = layout.folders[folder].entries

    @Test
    fun `groups follow layout order with Unfiled last and manual keeps the saved order`() {
        assertEquals(
            listOf("w" to listOf("a", "b"), "h" to emptyList(), UNFILED to listOf("d", "c")),
            ids(groupEntries(items, base)),
        )
        assertEquals("w" to listOf("b", "a"), ids(groupEntries(items, base.copy(sort = SORT_MANUAL)))[0])
    }

    @Test
    fun `folder edits keep the version and hidden entries`() {
        val edited = base.addFolder("  Bank ", "k").moveFolder("k", 0).renameFolder("k", "Banks")
        assertEquals(listOf("Banks", "Work", "Home"), edited.folders.map { it.name })
        assertEquals(listOf("k", "h"), edited.removeFolder("w").folders.map { it.id })
        assertEquals(3, edited.version)
    }

    @Test
    fun `moving entries between and inside groups`() {
        val moved = base.moveEntry("c", "h")
        assertEquals(listOf("c"), entries(moved, 1))
        assertEquals(SORT_AZ, moved.sort)
        val reordered = base.moveEntry("a", "w", "b")
        assertEquals(listOf("a", "b", "hidden"), entries(reordered, 0))
        assertEquals(SORT_MANUAL, reordered.sort)
        assertEquals(listOf("b", "hidden"), entries(base.moveEntry("a", UNFILED), 0))
    }

    @Test
    fun `steps move one place, then across group edges`() {
        val shown = groupEntries(items, base)
        val down = base.stepEntry(shown, "a", 1)!!
        assertEquals(listOf("b", "a", "hidden"), entries(down, 0))
        assertEquals(SORT_MANUAL, down.sort)
        assertEquals(listOf("b"), entries(base.stepEntry(shown, "b", 1)!!, 1))
        assertEquals(listOf("d"), entries(base.stepEntry(shown, "d", -1)!!, 1))
        assertNull(base.stepEntry(shown, "a", -1))
    }

    @Test
    fun `a layout survives the trip to JSON and back`() {
        assertEquals(base, parseLayout(base.toJson().toString()))
    }
}

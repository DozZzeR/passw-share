package dev.keslorod.passwshare

import dev.keslorod.passwshare.data.Person
import dev.keslorod.passwshare.data.Revealed
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.SecretDraft
import dev.keslorod.passwshare.data.createBody
import dev.keslorod.passwshare.data.isValidSecretUrl
import dev.keslorod.passwshare.data.loginDomain
import dev.keslorod.passwshare.data.updateBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SecretFormTest {
    @Test
    fun `the domain comes from the login page`() {
        assertEquals("mail.example.com", loginDomain("https://Mail.Example.com/login?x=1"))
        assertEquals("example.com", loginDomain("example.com/login"))
        assertNull(loginDomain("intranet"))
        assertNull(loginDomain(""))
    }

    @Test
    fun `only http addresses without credentials are saved`() {
        assertTrue(isValidSecretUrl("https://example.com/login"))
        assertFalse(isValidSecretUrl("javascript:alert(1)"))
        assertFalse(isValidSecretUrl("https://me:pw@example.com"))
        assertFalse(isValidSecretUrl("example.com"))
    }

    @Test
    fun `a new entry carries only what was filled in`() {
        val body = createBody(SecretDraft("p1", " Mail ", "", "pw", "", "  "))
        assertEquals("Mail", body.getString("title"))
        assertFalse(body.has("url") || body.has("domain") || body.has("username"))
        assertFalse(body.getJSONObject("payload").has("notes"))
    }

    @Test
    fun `an edit keeps extra fields and says which shares were seen`() {
        val secret = Secret("s", "p", "Old", "", "", version = 4, knownBy = listOf(Person("u2", "Dana")))
        val before = Revealed("old", "", "", listOf("pin" to "1234"))
        val body = updateBody(secret, before, SecretDraft("p", "New", "me", "new"), revokeShares = true)
        assertEquals(4, body.getInt("expectedVersion"))
        assertEquals("1234", body.getJSONObject("payload").getJSONObject("fields").getString("pin"))
        assertEquals("u2", body.getJSONArray("sharesSeen").getString(0))
        assertTrue(body.getBoolean("revokeShares"))
    }
}

package dev.keslorod.passwshare

import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.apiBaseUrl
import dev.keslorod.passwshare.data.parseConnectString
import dev.keslorod.passwshare.data.parseRevealed
import dev.keslorod.passwshare.data.parseSecrets
import dev.keslorod.passwshare.data.search
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ParsingTest {
    @Test
    fun `server address gets https and the api path`() {
        assertEquals("https://vault.example.com/api", apiBaseUrl(" vault.example.com ", false))
        assertEquals("https://vault.example.com:8443/api", apiBaseUrl("https://Vault.Example.com:8443/", false))
        assertEquals("https://vault.example.com/pws/api", apiBaseUrl("https://vault.example.com/pws/api/", false))
    }

    @Test
    fun `plain http and decorated addresses are refused`() {
        assertNull(apiBaseUrl("http://vault.example.com/api", true))
        assertNull(apiBaseUrl("http://10.0.2.2:3000", false))
        assertNull(apiBaseUrl("https://user:pw@vault.example.com", false))
        assertNull(apiBaseUrl("https://vault.example.com/api?x=1", false))
        assertNull(apiBaseUrl("ftp://vault.example.com", false))
        assertNull(apiBaseUrl("not a url", false))
        assertEquals("http://10.0.2.2:3000/api", apiBaseUrl("http://10.0.2.2:3000", true))
    }

    @Test
    fun `connect string from the web interface`() {
        val parsed = parseConnectString(
            "passwshare://connect?api=https%3A%2F%2Fvault.example.com%2Fapi&code=abcdefghijklmnop1234", false,
        )!!
        assertEquals("https://vault.example.com/api", parsed.apiBaseUrl)
        assertEquals("abcdefghijklmnop1234", parsed.code)
        assertNull(parseConnectString("https://vault.example.com", false))
        assertNull(parseConnectString("passwshare://connect?api=http%3A%2F%2Fevil.test&code=abcdefghijklmnop1234", false))
        assertNull(parseConnectString("passwshare://connect?api=https%3A%2F%2Fa.test&code=short", false))
        assertNull(parseConnectString("passwshare://connect?api=%zz&code=abcdefghijklmnop1234", false))
    }

    @Test
    fun `missing and null fields are empty, and every search word has to match`() {
        val secrets = parseSecrets(
            """[{"id":"1","projectId":"p","title":"GitHub","domain":"github.com","username":"dana","version":1},
                {"id":"2","projectId":"p","title":"Bank","domain":null,"version":1}]""",
        )
        assertEquals(Secret("2", "p", "Bank", "", ""), secrets[1])
        assertEquals(listOf("Bank", "GitHub"), search(secrets, "  ").map { it.title })
        assertEquals(listOf("GitHub"), search(secrets, "git DANA").map { it.title })
        assertEquals(emptyList<Secret>(), search(secrets, "git bank"))

        val revealed = parseRevealed("""{"password":"pw","url":null,"fields":{"pin":"1234"}}""")
        assertEquals("pw", revealed.password)
        assertEquals("", revealed.url)
        assertEquals(listOf("pin" to "1234"), revealed.fields)
    }
}

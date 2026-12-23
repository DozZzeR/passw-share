package dev.keslorod.passwshare

import android.text.InputType
import dev.keslorod.passwshare.data.FieldInfo
import dev.keslorod.passwshare.data.FillTarget
import dev.keslorod.passwshare.data.LoginFields
import dev.keslorod.passwshare.data.Secret
import dev.keslorod.passwshare.data.fillTarget
import dev.keslorod.passwshare.data.findLoginFields
import dev.keslorod.passwshare.data.forHost
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LoginFormTest {
    private val password = FieldInfo(htmlType = "password")
    private val nameAbove = FieldInfo(names = listOf("field1"))

    @Test
    fun pageWithNameAndPassword() {
        val search = FieldInfo(htmlType = "search")
        assertEquals(LoginFields(1, 2), findLoginFields(listOf(search, nameAbove, password)))
    }

    @Test
    fun anEmailFieldWinsOverAPlainOneNearerThePassword() {
        val email = FieldInfo(htmlType = "email")
        assertEquals(LoginFields(0, 2), findLoginFields(listOf(email, nameAbove, password)))
    }

    @Test
    fun nativePasswordFieldIsKnownByItsInputType() {
        val secret = FieldInfo(inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        assertEquals(LoginFields(0, 1), findLoginFields(listOf(nameAbove, secret)))
    }

    @Test
    fun choosingANewPasswordIsNotASignIn() {
        assertNull(findLoginFields(listOf(nameAbove, FieldInfo(htmlType = "password", autocomplete = "new-password"))))
    }

    @Test
    fun nameAloneNeedsAClearSignal() {
        assertNull(findLoginFields(listOf(nameAbove)))
        assertNull(findLoginFields(listOf(FieldInfo(htmlType = "email"))))
        assertEquals(LoginFields(0, null), findLoginFields(listOf(FieldInfo(autocomplete = "username"))))
    }

    @Test
    fun nameFromAnotherFrameStaysOut() {
        val outside = FieldInfo(names = listOf("login"), webDomain = "other.example")
        assertEquals(LoginFields(null, 1), findLoginFields(listOf(outside, password.copy(webDomain = "example.com"))))
    }

    @Test
    fun onlyBrowsersMayNameASite() {
        val page = FieldInfo(webDomain = "Example.com", webScheme = "https")
        assertEquals(FillTarget.Web("example.com"), fillTarget("com.android.chrome", page))
        assertEquals(FillTarget.App("evil.app"), fillTarget("evil.app", page))
    }

    @Test
    fun plainHttpAndUnknownSitesGetNothing() {
        assertNull(fillTarget("com.android.chrome", FieldInfo(webDomain = "example.com", webScheme = "http")))
        assertNull(fillTarget("com.android.chrome", FieldInfo()))
        assertEquals(
            FillTarget.Web("localhost"),
            fillTarget("com.android.chrome", FieldInfo(webDomain = "localhost:3000", webScheme = "http")),
        )
    }

    @Test
    fun siteEntriesMatchTheExactHost() {
        val entries = listOf("example.com", "login.example.com", "example.com.evil.test", "").mapIndexed { i, domain ->
            Secret("$i", "p", "t$i", domain, "u")
        }
        assertEquals(listOf("0"), forHost(entries, "example.com").map { it.id })
    }
}

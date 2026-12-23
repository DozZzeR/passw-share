# PasswShare for Android

What the browser extension does, on the phone, plus autofill (no vault backup files):

- several servers, switched from the title;
- projects, “Shared with me” and categories;
- reveal, copy, add and edit passwords (no deleting, as in the extension);
- personal groups (**Edit groups**) and sort order. They are kept on the server, so the phone, the extension
  and the web app show the same ones. A change made meanwhile elsewhere is not overwritten.

## Connecting

- **QR code:** on a computer where you are signed in, open **Connected clients**, press
  **Show QR code to connect** and tap **Scan QR code** on the phone.
- **Password:** server address (`https://…`; `/api` is added when there is no path), email, password and,
  if turned on, the two-factor code.

## Autofill

Turn it on in the menu at the top of the list (⋮ → **Autofill**). Chrome also needs **Settings → Autofill services →
Autofill using another service**.

Tap a sign-in field, pick **Fill from PasswShare**, confirm with the fingerprint and choose the entry. Only the
chosen password is read from the server.

- **In a browser** only entries whose domain is exactly the site's host are offered, as in the extension, and
  only on `https`.
- **In an app** you choose the entry yourself the first time. The app (with its signing certificate) is then
  remembered for that entry on this phone.

From the same screen you can add an entry (**New password**, with the site's address already in it) or change
one (the pencil). For a site with no entry, **Use an existing password** opens a chosen entry with this address
filled in; saving it moves the entry to this site. After saving, the fields are filled.

The phone does not offer to save passwords typed elsewhere.

## What stays on the phone

Only the session tokens of each server, never passwords. They are encrypted with a key that the Android Keystore releases
after a fingerprint or screen-lock check, so a screen lock is required. For autofill the phone also remembers
which entry ids go with which app. The app locks after a minute in the
background, blocks screenshots, and clears the clipboard 45 seconds after a copy (whatever is in it then).
The session ends after 7 days without use and 90 days after sign-in. Changing the account password ends it
at once, which is what to do if the phone is lost.

Android 11 or newer.

## Publish on your server

From Windows, in the repository:

```powershell
powershell -ExecutionPolicy Bypass -File apps\android\publish.ps1
```

It builds a signed release and copies it to `docker/apk/` on the server (`-Server hetzner` is the default
SSH host). **Connected clients** then offers the download. The first run creates the signing key in
`~/.passwshare/release.jks` with its password in `apps/android/keystore.properties`. Back both up:
Android only updates an installed app with a build signed by the same key.

## Build

Needs the Android SDK (`local.properties` with `sdk.dir=…`).

```bash
cd apps/android
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

The APK is in `app/build/outputs/apk/debug/`. Debug builds also accept `http://localhost` and
`http://10.0.2.2` for a local API; `-PallowScreenshots` lets a debug build be screenshotted.

# PasswShare for Android

Stage 1: connect to your server, browse and search secrets, reveal and copy. No autofill or editing yet.

## Connecting

- **QR code:** on a computer where you are signed in, open **Connected clients**, press
  **Show QR code to connect** and tap **Scan QR code** on the phone.
- **Password:** server address (`https://…`; `/api` is added when there is no path), email, password and,
  if turned on, the two-factor code.

## What stays on the phone

Only the session tokens, never passwords. They are encrypted with a key that the Android Keystore releases
after a fingerprint or screen-lock check, so a screen lock is required. The app locks after a minute in the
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

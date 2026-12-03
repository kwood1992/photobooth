# photobooth

## Watched folder

Images dropped into the watched folder are ingested into the gallery automatically. The folder is chosen in this order:

1. `watchedFolder` in the app config (`booth.json`)
2. the `PHOTOBOOTH_WATCH_DIR` environment variable
3. `~/Pictures/Photobooth` (created if missing)

JPEG, PNG, TIFF, HEIC and WebP files are supported. Duplicate file contents (by SHA-256) are ignored.

## Consent metadata

When **Consent → Write keyword to photo** is enabled, each delivered photo gets a
`Consent=Yes` or `Consent=No` keyword in its XMP metadata:

- **JPEG**: the XMP packet is embedded in the JPEG's APP1 segment, so Lightroom Classic
  and other editors show the keyword directly. The file bytes change, and the stored
  SHA-256 is updated so the watcher does not ingest the same photo again.
- **Other formats**: a standard `<name>.xmp` sidecar is written next to the photo. The
  old `<photo>.jpg.xmp` name is still read and migrated to the standard name.

Only the `Consent=` keyword is replaced; unrelated XMP keywords and properties are
preserved.

## macOS kiosk notes

- The admin window opens above the fullscreen kiosk and on every Space, so the admin
  shortcut (default `⌥⌘A`) shows it immediately instead of requiring a Space swipe.
- Native kiosk mode hides the Dock and the menu bar while the kiosk is on screen, and the
  kiosk window is hidden from the Mission Control overview. `⌘Tab` still switches apps;
  an unattended Mac should use Single App Mode or Guided Access (see below).
- F3 and the `Control`+arrow Mission Control/Space shortcuts are claimed while the kiosk
  runs when macOS allows it; registration can fail on some systems.
- Trackpad Space/Mission Control gestures and Mission Control itself are system features
  that an Electron app cannot disable. For an unattended Mac, turn off **System Settings
  → Trackpad → More Gestures → Mission Control** and **Swipe between full-screen
  applications**, or run the Mac in Single App Mode via MDM/Guided Access.

## macOS installation (unsigned builds)

If macOS says **“Santa Photo Booth is damaged and can’t be opened”** on an Apple-silicon
Mac, the download is usually intact — the quarantine flag is set on an unsigned build.
After dragging the app to `/Applications`, run:

```sh
xattr -cr "/Applications/Santa Photo Booth.app"
```

Then open the app again. `-c` clears the extended attributes (including
`com.apple.quarantine`) and `-r` applies it to the whole app bundle. Only do this for a
build you downloaded from this project's Releases page.

To remove only the quarantine flag instead:

```sh
xattr -dr com.apple.quarantine "/Applications/Santa Photo Booth.app"
```

## Email setup (recommended)

Use **Gmail** with an App Password: enable 2-Step Verification on the Google account, then create a 16-character App Password at `myaccount.google.com/apppasswords` and paste it into the admin panel's SMTP password field. Use the full Gmail address as the SMTP user. A normal Google sign-in password will be rejected.

If that page says **“The setting that you are looking for is not available for your account”**, add a phone number or authenticator app under 2-Step Verification — a passkey or security key on its own does not qualify, even though Google reports 2-Step Verification as on. Confirm you are signed into the same Gmail address you are configuring, wait a few minutes, then reload the App Passwords page. The admin panel's Email tab shows this same guidance under **Setup guide: Gmail**.

## Microsoft OAuth (personal and work)

Select **Microsoft OAuth (personal / work)** in the admin Email panel. It signs in through Microsoft Entra with PKCE and sends using SASL XOAUTH2 — no SMTP password is stored.

One-time setup in the [Microsoft Entra admin centre](https://entra.microsoft.com):

1. Create an **App registration** named `Santa Photo Booth`. For supported account types choose **Accounts in any organizational directory and personal Microsoft accounts** so both Hotmail/Outlook.com and Microsoft 365 mailboxes can sign in.
2. Under **Authentication → Add a platform → Mobile and desktop applications**, add redirect URI `http://localhost/callback`. The app listens on a random local port; Microsoft ignores the port when matching localhost.
3. Under **API permissions → Add a permission → APIs my organization uses → Office 365 Exchange Online → Delegated permissions**, add `SMTP.Send`. `offline_access` is requested automatically so the sign-in survives restarts. Work tenants may require an administrator to grant consent.
4. Paste the **Application (client) ID** into the admin field. Leave **Tenant** as `common`.
5. Click **Sign in with Microsoft**, approve in the browser, then **Save changes** and **Send test email**.

The app automatically chooses `smtp-mail.outlook.com` for personal Hotmail/Live/Outlook.com addresses and `smtp.office365.com` for Microsoft 365 addresses (both port 587 / STARTTLS). Access and refresh tokens are encrypted with the OS keychain where available; if no keychain is unlocked, the admin panel warns that they are only base64-obfuscated. Tokens refresh silently and are never written to `booth.json`.

Basic-password SMTP for Microsoft accounts is not supported by this build: Microsoft disables it for personal accounts and is retiring it in Microsoft 365. If a mailbox has SMTP AUTH disabled by policy, use another sending provider.

## Email body template

The Email tab has a **Body format** choice: **Plain text** (default) or **HTML**. Both use the same template with `{{email}}`, `{{name}}`, `{{count}}`, `{{photoCount}}` and `{{date}}` tokens; unknown tokens become empty. `{{name}}` is empty because the kiosk does not ask guests for a name.

HTML templates can use ordinary markup such as `<p>`, `<br>` and `<strong>`. Token values are escaped so guest-supplied text cannot inject markup, and a plain-text alternative is generated automatically for text-only clients. **Send test email** asks for confirmation, saves the current settings, then queues a test message using the template with sample values. The result appears in the Outbox tab (labelled `test`), where failures can be retried with **Resend**.

## Retries and rate limits

Failed deliveries retry after **5 → 10 → 15 → 30 → 60 minutes**, with 60 minutes used for every later attempt. Admin → Delivery has **Retry delays (minutes)** to change that list (comma separated) and **Rate-limit fallback (minutes)**. Changes take effect without restarting.

If the SMTP server reports throttling (for example `421 4.7.0`, `450`, `452`, “too many messages” or “rate limit”), the app parses a stated duration such as `try again in 5 minutes` or `Retry-After: 120` and pauses **all** sending until then. If no duration is given it uses the fallback (15 minutes by default). **Resend** in the Outbox tab retries a failed message immediately.

## Packaging & release

Electron Builder packages the app from `build/icon.png` (512×512 PNG; it converts it to
`.icns`/`.ico`). The app has no native modules, so `npmRebuild` is off. Automatic electron-builder
publishing is disabled; the release workflow uploads artifacts to GitHub Releases itself.

Build locally:

- `npm run dist` — distributables for the current host (macOS `.dmg`/`.zip`, Windows NSIS installer
  **and** a standalone portable `.exe` that needs no installation, Linux `.AppImage`/`.deb`)

The portable `.exe` keeps its settings, photo index and email queue in a `photobooth-data`
folder beside the executable (so they survive a restart and travel with it). Auto-launch at
login is skipped in portable mode.
- `npm run dist:mac`, `npm run dist:win`, `npm run dist:linux` — one platform only
- `npm run dist:dir` — fast unpacked build for a smoke check

To cut a release, tag and push it:

```sh
git tag v0.2.0 && git push origin v0.2.0
```

The `Release` workflow also accepts `workflow_dispatch`; run it on a tag if you want a manual
re-release. CI (`.github/workflows/ci.yml`) runs the tests on macOS, Windows and Linux on every
push/PR; the release workflow re-runs `npm test` before building, so a red test blocks a release.

macOS builds are codesigned and notarized when these repository secrets are set:

- `CSC_LINK` — base64-encoded `.p12` Developer ID Application certificate
- `CSC_KEY_PASSWORD` — password for that certificate
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` — notarization credentials

If any are absent (for example in a fork), the macOS job still produces an unsigned `.dmg`/`.zip`
and the release proceeds. `build/entitlements.mac.plist` grants the hardened-runtime exceptions
Chromium/V8 needs (JIT, unsigned executable memory, library validation disabled). Windows builds
are unsigned by default; optionally set `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` for a signed
installer.

# photobooth

## Watched folder

Images dropped into the watched folder are ingested into the gallery automatically. The folder is chosen in this order:

1. `watchedFolder` in the app config (`booth.json`)
2. the `PHOTOBOOTH_WATCH_DIR` environment variable
3. `~/Pictures/Photobooth` (created if missing)

JPEG, PNG, TIFF, HEIC and WebP files are supported. Duplicate file contents (by SHA-256) are ignored.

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

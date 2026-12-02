# Memory Records Free

A local-first memory journal for text, photos, and video clips.

Capture a memory, add its date, tags, emotion, and optional memory year, then
find it again using search, sorting, grouping, and Surprise Me.

Learn about the development philosophy and discover the full set of apps at
the [portfolio showcase](https://portfolio-showcase-marcsebastienb.replit.app).

## Download for Android

Get the signed APK from [GitHub Releases](https://github.com/Marcseb/Memory-records-free/releases/latest).
Only published releases are visible to everyone. Back up your memories before
updating, and install over the existing free edition without uninstalling it.

## Features

- Text notes, photos, video clips, and text dictation using the device keyboard
- Dates, memory years, tags, emotions, search, sorting, grouping, and year ranks
- A **Top / Search** shortcut above the bottom navigation bar
- Surprise Me and sharing a memory as an image card
- Recoverable editing drafts after backgrounding or an accidental app closure
- Optional biometric app lock with a PIN fallback
- Verified local snapshots, with automatic checks deferred until two quiet
  foreground minutes on the Memories screen
- Complete `.mrbak` backup and restore, JSON export/import, and backup reminders

Photo GPS coordinates are saved when readable. The Map screen is temporarily
disabled.

## Privacy and backups

The journal works without an app account or an application server. Memories
are stored on the device. **Memory Records Free does not use cookies.**
Exporting, sharing, opening external websites, device backups, and keyboard
dictation can involve services you choose, under their own privacy policies.

Local snapshots stay on the phone. Keep a verified Complete backup outside
the phone before uninstalling, clearing storage, or changing installations.
JSON backups contain records and tags, not the media file contents.

See the [app guide](artifacts/memory-records/README.md) and
[privacy policy draft](PRIVACY_POLICY.md). The policy still requires publisher
and contact details and a final release audit before Google Play submission.

## Source and builds

This source tree is dedicated to the free/core app. It needs no backend or
database service. Its native Android build runs independently of the
development computer.

| Setting | Value |
|---|---|
| App name | Memory Records Free |
| Android package | `app.memoryrecords.free` |
| Source version | `1.0.10` |
| Android version code | `3` |
| License | GPL-3.0-only |

Developer prerequisites: Node.js 24, pnpm 11.28.5, and Android Studio with
JDK 17 and the SDK components selected during native preparation.

From the extracted repository root:

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
pnpm run android:check
pnpm run android:prepare
```

Then open `artifacts/memory-records/android` in Android Studio.
The Android folder is generated locally; it is not included in the source
archive. See the [Android build guide](artifacts/memory-records/ANDROID_BUILD.md)
for signing, installing an APK, and generating a Play AAB.

For updates, increase the app version and Android version code in
`artifacts/memory-records/app.json`, regenerate the Android project, and sign
with the same private key. Never commit signing keys, passwords, personal
memories, exports, or machine-local files.

## License

Licensed **GPL-3.0-only**. See [LICENSE](LICENSE). Retain required notices and
provide the corresponding source under the license when distributing binaries.

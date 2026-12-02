# Memory Records Free — Android build guide

This guide builds `app.memoryrecords.free`. The current source version is
`1.0.10`, Android version code `3`.

This maintenance release restores the Photo / Video / Note chooser and the
note editor, including viewing and editing saved notes. Rebuild the signed APK
from these sources; an existing 1.0.9 APK does not change when source is updated.

## Prepare the source

Use Node.js 24, pnpm 11.28.5, Android Studio, and JDK 17. Install the SDK
platform, build tools, NDK, and CMake versions requested by the generated
project. Do not upgrade Gradle or the Android Gradle Plugin independently of
the project's Expo/React Native toolchain.

From the extracted repository root:

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
pnpm run android:check
pnpm run android:prepare
```

The final command generates `artifacts/memory-records/android`. It backs up an
existing generated native project before regenerating it. Keep signing keys
outside that folder and outside this repository.

## Android Studio

1. Open `artifacts/memory-records/android`.
2. Set the Gradle JDK to JDK 17 and wait for a successful sync.
3. Confirm application ID `app.memoryrecords.free`, version name, and version
   code in the generated app configuration.
4. For a device-testing APK: **Build → Generate Signed App Bundle or APK → APK**.
   Select the **release** variant and your signing key.
5. For Google Play: select **Android App Bundle** instead and create a signed
   release `.aab`.

Keep the signing key, its alias, and passwords backed up securely. An update
must use the same application ID and signing key. Never commit these secrets.

## Future updates

1. Update the source and `app.json` version; increase Android `versionCode`.
2. Repeat the checks and native preparation above.
3. Build and sign with the same key.
4. Install the new APK over the old app, or distribute the new AAB through Play.

Make a verified Complete backup before testing an update. Do not uninstall or
clear app storage to update an existing installation.

## Release checks

Test the actual signed release on Android: text/photo/video capture, editing
draft recovery, search, tags, emotions, sharing, app lock, snapshots, Complete
backup/restore, and JSON import/export. Check denied/revoked photo and location
permissions, offline startup, cancellation, and low-storage cases.

Inspect the merged release manifest and native libraries. Confirm the current
Google Play target-API and page-size requirements in Play Console; an Expo SDK
number alone does not prove compliance. Broad photo access and media-location
access require review against Play's current photo/video permissions policy.
Maps are disabled, so no Maps key is needed.

Complete the [privacy policy](../../PRIVACY_POLICY.md), set its public HTTPS
URL in Play Console and in-app Help, and verify its claims against the signed
bundle. Review Android system backup/data-extraction behavior. Complete Data
safety, content rating, app access, audience, and any applicable testing and
production-access requirements truthfully.

This source package is not evidence of Google Play approval or successful
native release testing.

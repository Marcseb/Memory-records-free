# Memory Records Free — app guide

## Capture and find memories

Create a text, photo, or video memory. Add its date, tags, emotion, and optional
memory year. **Dictate** opens a text-input control for your device keyboard's
speech input; availability and connectivity depend on that keyboard.

Use search, sorting, grouping, year ranks, and Surprise Me to revisit memories.
The search field scrolls with the list. Tap **Top / Search** above the bottom
bar to return to it quickly.

**Share as image card** uses an attached photo when available, or emotion
artwork otherwise, with a note excerpt and date. Choose the destination in the
system share sheet.

Photo GPS coordinates are saved when readable. The optional current-location
fallback may not be where the photo was taken. The Map screen is disabled.

## Editing drafts

Changes to a saved memory are kept as a separate local draft. After
backgrounding or accidentally closing the app, the editor restores the draft.
The saved memory changes only after **Save**; **Cancel** discards the draft.

## App lock

Enable optional biometrics and a PIN fallback in Settings → App Security.
Keep your PIN private. This lock controls access to the app; it does not
encrypt exported backup archives.

## Local snapshots

Automatic checks wait for two quiet foreground minutes on the Memories screen
after changes. Capture, import, restore, and export defer these checks.
Settings → Local Snapshot History lets you create a snapshot immediately,
restore a verified point, or remove an older point.

Snapshots remain on the phone. They do not replace a portable backup.

## Complete backup and JSON

Settings → Backup & Restore offers:

- **Complete backup:** a `.mrbak` archive with records, settings, and accessible
  media. Save a copy outside the phone.
- **Complete restore:** validates the archive and stages its media before
  merging. Matching record IDs return to the backup version; unrelated current
  records remain.
- **JSON export/import:** records and tags, without media contents.

Before the first Complete backup, the reminder waits until three memories
exist. Later it is due after 30 days or 25 distinct changes, whichever comes
first. You can snooze it for seven days. Restoring data prompts a fresh backup
recommendation.

Keep the original installation until a transferred backup and its media have
been verified. Different installations use separate private storage.

## Privacy, help, and source

Memory Records Free does not use cookies. External websites, device backups,
keyboard services, and share destinations have their own privacy practices.

The in-app Help screen links to this edition's source, license, and privacy
policy. The [policy draft](../../PRIVACY_POLICY.md) needs publisher/contact
details and a signed-release audit before Google Play submission.

Visit the [portfolio showcase](https://portfolio-showcase-marcsebastienb.replit.app)
for the development philosophy and the full set of apps.

For developers, see [ANDROID_BUILD.md](ANDROID_BUILD.md) and the
[repository README](../../README.md).

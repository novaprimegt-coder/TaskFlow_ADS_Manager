# TaskFlow ADS — Google Drive storage adapter

Drive stores the private original for every new image, GIF and video. Only the server holds Drive credentials.

- GitHub Pages: interface and repository.
- Supabase: current delivery, financial and audience data. Current Firestore catalog and synchronization remain intact until an explicit verified transition.
- Firebase: authenticate the advertiser with verified Firebase ID token; never trust UID supplied by the browser.
- Google Drive: originals in a dedicated authorized folder, private by default. No anonymous sharing or public folder permission is created.

Configure DRIVE_CLIENT_ID, DRIVE_CLIENT_SECRET, DRIVE_REFRESH_TOKEN, DRIVE_FOLDER_ID in a server-side secret manager, not in the repository or browser. Scope: https://www.googleapis.com/auth/drive.file. The owner's explicit OAuth consent with offline access is required. External Testing refresh tokens expire after 7 days. A folder created by another OAuth client may not be authorized under drive.file: verifyFolder must succeed; use Google Picker to grant this client access or create an app-owned folder after authorization. Never silently widen scope to full Drive.

Adapter supports resumable sessions, 256 KiB alignment, chunks up to 8 MiB, 500 MiB limit, metadata/owner verification, private range reads. Session URLs are credentials and must be kept server-side.

Test with `node --test services/media-drive/*.test.mjs`.

## Live authorization check (2026-12-10)
The server renewed the owner's OAuth token successfully. The previous configured folder was not visible under drive.file; a private app-owned folder was created and verified. The adapter resolves only a unique folder with appProperties taskflowPurpose=adsMediaV1212 if the configured folder returns 404. No broader scope is requested. A real 68-byte PNG upload was completed, verified and read with a byte-range HTTP 206; returned bytes matched the source. The diagnostic asset alone was moved to Trash and the temporary diagnostic endpoint disabled. This is a storage transport test, not a production campaign or full-size media performance test. The current OAuth token was issued in Testing mode and expires after seven days; renew after publishing the OAuth app. No credentials or folder IDs are committed.

## Playback order

Wait for the Drive receipt, then verify the same file through an expiring owner preview. Store the stable playback URL only. If playback fails, try Firebase once the Drive checks finish, then Vercel Blob only if both playback paths are unavailable. Missing authorization or a missing receipt preserves the draft for retry. Legacy campaigns keep their validated URLs and any verified Full HD renditions.

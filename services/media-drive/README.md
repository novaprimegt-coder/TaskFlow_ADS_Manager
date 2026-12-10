# TaskFlow ADS — Google Drive storage adapter (V12.12 preparation)

Server-only foundation, not enabled in production. Existing Blob/Firebase files and delivery are unchanged.

- GitHub Pages: interface and repository.
- Supabase: current delivery, financial and audience data. Current Firestore catalog and synchronization remain intact until an explicit verified transition.
- Firebase: authenticate the advertiser with verified Firebase ID token; never trust UID supplied by the browser.
- Google Drive: originals in a dedicated authorized folder, private by default. No anonymous sharing or public folder permission is created.

Configure DRIVE_CLIENT_ID, DRIVE_CLIENT_SECRET, DRIVE_REFRESH_TOKEN, DRIVE_FOLDER_ID in a server-side secret manager, not in the repository or browser. Scope: https://www.googleapis.com/auth/drive.file. The owner's explicit OAuth consent with offline access is required. External Testing refresh tokens expire after 7 days. A folder created by another OAuth client may not be authorized under drive.file: verifyFolder must succeed; use Google Picker to grant this client access or create an app-owned folder after authorization. Never silently widen scope to full Drive.

Adapter supports resumable sessions, 256 KiB alignment, chunks up to 8 MiB, 500 MiB limit, metadata/owner verification, private range reads. Session URLs are credentials and must be kept server-side.

Before wiring to manager: implement authenticated server routes, per-owner storage and request quotas, bind resumable sessions to verified Firebase uid/campaign/creative/size, verify media bytes/duration/dimensions using current validation, persist verified Drive file IDs and metadata in Supabase with RLS, authorize owner previews or approved campaigns before serving, add bounded cache/edge delivery and expiration, preserve existing playback URLs until actual end-to-end upload/playback tests pass. A Drive folder is not a CDN. Never count a failed or unapproved creative as an impression. Do not publish this adapter as a public file proxy.

Test: node --test services/media-drive/drive-client.test.mjs (mock Google responses; live authorization and uploads not tested).

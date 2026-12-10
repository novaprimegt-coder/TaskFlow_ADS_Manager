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

## Live authorization check (2026-12-10)
The server renewed the owner's OAuth token successfully. The previous configured folder was not visible under drive.file; a private app-owned folder was created and verified. The adapter resolves only a unique folder with appProperties taskflowPurpose=adsMediaV1212 if the configured folder returns 404. No broader scope is requested. A real 68-byte PNG upload was completed, verified and read with a byte-range HTTP 206; returned bytes matched the source. The diagnostic asset alone was moved to Trash and the temporary diagnostic endpoint disabled. This is a storage transport test, not a production campaign or full-size media performance test. The current OAuth token was issued in Testing mode and expires after seven days; renew after publishing the OAuth app. No credentials or folder IDs are committed.

## Manager integration candidate
Originals are stored privately in Drive before confirming any new creative; the existing verified Blob/Firebase copies remain the playback delivery path, independent of Drive latency and token outages. Existing creatives are not migrated or modified. A dedicated service-only Supabase registry tracks uploads; Firebase signed identity and commercial profile are required. Chunks are capped at 4 MiB, with retries and status recovery, daily quota 1 GiB/12 uploads per advertiser, 3 GiB/100 uploads globally. The registry never returns a Google session URI or OAuth credentials. Google testing token expiration still requires owner renewal. Before launching: deploy additive registry and isolated Edge Function, verify authenticated upload/negative tests and live media transport; existing main remains unchanged.

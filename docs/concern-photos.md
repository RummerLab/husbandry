# Concern photos (#161)

Lab members can attach up to three photos to the **New Concerns** field of an AM or PM LSS entry
(for example, redness or lesions). The photos give a visual record over time and help when
compiling UAEs. A **Share to WhatsApp** button also sends them to the lab group with a ready-made
caption, so the group stays the alert channel.

## How it works

1. **On the device:** each photo is resized to at most 1,600 px and re-encoded as a JPEG
   (about 200–400 KB). Re-encoding drops EXIF data, including location.
2. **Saving:** photos are written to IndexedDB *before* the record is saved, so a saved record
   never silently loses its photos. Each photo carries the record's submission ID.
3. **Syncing:** after each record sync pass, queued photos upload one at a time to `POST /api/photo`
   (multipart, at most 2 MiB). A live upload deletes the photo's bytes from the device. Mock
   acknowledgements (preview, local development, or not yet configured) keep photos queued, like
   records. Permanent rejections (400, 411, 413, 415, and 422) are kept and skipped, never deleted.
4. **On the server:** the photo goes to a private Google Drive folder, and one row is appended to the
   master workbook's **`Photos`** tab. Operational tabs and their column layouts are unchanged.
   Uploads are idempotent by photo ID: a retry finds the earlier Drive file (`husbandryPhotoId`
   app property) rather than uploading again, and `husbandrySheetRow=true` records that its row
   was written. Rows are written with `RAW`, so concern text is never evaluated as a formula.

`Photos` tab columns: Date, Shift, Initials, Concern, Photo Link, Photo ID, Submission ID,
Client Device ID, Photo Taken At (UTC), and Server Received At (UTC).

## Why the lab Google account

Service accounts have no Drive storage of their own, so the existing service account cannot own
uploaded files. Uploads therefore run as the **lab Google account** (free plan, 15 GB), using a
refresh token with the narrow `drive.file` scope (only files this app creates). `drive.file` can
only upload into folders the app created, so the authorisation script creates the folder.

If the lab later has a Google Workspace **Shared Drive**, leave `GOOGLE_DRIVE_REFRESH_TOKEN` empty,
add the service account to the Shared Drive as a Content manager, and set the folder ID to a folder
there. The service account then uploads with the `drive` scope.

## Setup (once)

1. In Google Cloud, open the existing Lab Overview OAuth client and add
   `http://localhost:53682/oauth2callback` to its **Authorised redirect URIs**.
2. Set the OAuth consent screen's publishing status to **In production**. In *Testing*, Google
   expires refresh tokens after 7 days and uploads would stop. `drive.file` is not a sensitive
   scope, so this needs no Google review.
3. On a computer with a browser, with `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` in `.env`:
   ```bash
   node --env-file=.env scripts/authorise-drive.mjs
   ```
   Sign in as the **lab** Google account. The script creates the **Room 12 Concern Photos** folder
   and prints `GOOGLE_DRIVE_PHOTOS_FOLDER_ID` and `GOOGLE_DRIVE_REFRESH_TOKEN`.
4. Share that folder (Viewer) with the people who can see the master sheet. Keep it private otherwise.
5. Create the `Photos` tab (service account, master workbook):
   ```bash
   node --env-file=.env scripts/setup-photos.mjs          # dry run
   node --env-file=.env scripts/setup-photos.mjs --apply
   ```
6. Add both values to Vercel **Production** environment variables and redeploy. The photo picker
   appears once the folder is configured. Never give Preview these values.

Until step 6, the picker is hidden in Production and uploads are mocked in Preview and local development.

## WhatsApp

Posting to the lab group automatically is not supported. Meta's Groups API needs an Official
Business Account, caps groups at 8 participants, and only reaches groups the business number
created. Unofficial automation breaches WhatsApp's terms and risks the number being banned.
The share button uses the phone's share sheet (`navigator.share` with files) instead, and only
appears where the browser supports sharing images.

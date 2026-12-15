import { google, type drive_v3, type sheets_v4 } from 'googleapis';
import { Readable } from 'node:stream';
import { photoFileName, type PhotoMeta } from '../photoMeta';
import { getSheetsWriteClient, getSheetsWritePolicy } from './sheets';

/**
 * Concern photos (#161): uploads to a private Google Drive folder and records one row per photo
 * in the master workbook's `Photos` tab. Operational tabs and their column layouts are untouched.
 */
export const PHOTOS_TAB = 'Photos';
/** Keep in sync with scripts/setup-photos.mjs (a test checks this). */
export const PHOTOS_HEADERS = ['Date', 'Shift', 'Initials', 'Concern', 'Photo Link', 'Photo ID', 'Submission ID', 'Client Device ID', 'Photo Taken At (UTC)', 'Server Received At (UTC)'];

const PHOTO_ID_KEY = 'husbandryPhotoId';
const ROW_WRITTEN_KEY = 'husbandrySheetRow';

function env(name: string): string {
	return typeof process !== 'undefined' ? (process.env[name] || '').trim() : '';
}

export type PhotoAuthMode = 'lab-account' | 'service-account';
export type PhotoUploadPolicy =
	| { kind: 'live'; folderId: string; auth: PhotoAuthMode }
	| { kind: 'mock'; reason: 'preview' | 'development' | 'credentials' | 'photos-not-configured' };

/**
 * Same environment protections as record writes (#59, #68), then the Drive folder.
 * A refresh token means uploads run as the lab Google account (files count against its storage);
 * without one, the service account uploads, which only works into a Shared Drive folder.
 */
export function getPhotoUploadPolicy(): PhotoUploadPolicy {
	const sheets = getSheetsWritePolicy();
	if (sheets.kind === 'mock') return sheets;
	const folderId = env('GOOGLE_DRIVE_PHOTOS_FOLDER_ID');
	if (!folderId) return { kind: 'mock', reason: 'photos-not-configured' };
	if (env('GOOGLE_DRIVE_REFRESH_TOKEN')) {
		if (!env('GOOGLE_OAUTH_CLIENT_ID') || !env('GOOGLE_OAUTH_CLIENT_SECRET')) return { kind: 'mock', reason: 'photos-not-configured' };
		return { kind: 'live', folderId, auth: 'lab-account' };
	}
	return { kind: 'live', folderId, auth: 'service-account' };
}

/** Whether the photo picker is offered: live uploads are configured, or a non-production mock for testing. */
export function photosOffered(): boolean {
	const policy = getPhotoUploadPolicy();
	return policy.kind === 'live' || policy.reason === 'preview' || policy.reason === 'development';
}

function getDriveClient(auth: PhotoAuthMode): drive_v3.Drive {
	if (auth === 'lab-account') {
		const client = new google.auth.OAuth2(env('GOOGLE_OAUTH_CLIENT_ID'), env('GOOGLE_OAUTH_CLIENT_SECRET'));
		client.setCredentials({ refresh_token: env('GOOGLE_DRIVE_REFRESH_TOKEN') });
		return google.drive({ version: 'v3', auth: client });
	}
	const key = env('GOOGLE_PRIVATE_KEY').replace(/\\n/g, '\n');
	const jwt = new google.auth.JWT({ email: env('GOOGLE_SERVICE_ACCOUNT_EMAIL'), key, scopes: ['https://www.googleapis.com/auth/drive'] });
	return google.drive({ version: 'v3', auth: jwt });
}

export type PhotoUploadResult = { mode: 'live'; fileId: string; link: string; duplicate: boolean } | { mode: 'mock'; message: string };

const MOCK_MESSAGES: Record<Extract<PhotoUploadPolicy, { kind: 'mock' }>['reason'], string> = {
	preview: 'Mock upload: preview deployments do not write to Google Drive.',
	development: 'Mock upload: local development does not write to Google Drive.',
	credentials: 'Mock upload: Google credentials are not configured.',
	'photos-not-configured': 'Mock upload: the concern photo folder is not configured.'
};

/** Refuse to write until scripts/setup-photos.mjs has created the tab; the photo stays queued (503). */
export async function assertPhotosTab(sheets: sheets_v4.Sheets, spreadsheetId: string): Promise<void> {
	const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: `'${PHOTOS_TAB}'!1:1` }).catch(() => null);
	const labels = response?.data.values?.[0] || [];
	if (!PHOTOS_HEADERS.every((label, i) => labels[i] === label)) throw new Error('Photos tab or headers missing. Run scripts/setup-photos.mjs first.');
}

export function formatPhotoRow(meta: PhotoMeta, link: string, receivedAt: string): string[] {
	return [meta.date, meta.shift, meta.initials, meta.caption, link, meta.id, meta.submissionId, meta.clientDeviceId, meta.takenAt, receivedAt];
}

/**
 * Idempotent by photo ID: a retry finds the earlier Drive file instead of uploading again, and
 * the file's `husbandrySheetRow` property records that its Photos row was written.
 */
export async function uploadConcernPhoto(meta: PhotoMeta, jpeg: Uint8Array, deps?: { drive?: drive_v3.Drive; sheets?: sheets_v4.Sheets; now?: () => Date }): Promise<PhotoUploadResult> {
	const policy = getPhotoUploadPolicy();
	if (policy.kind === 'mock') return { mode: 'mock', message: MOCK_MESSAGES[policy.reason] };
	const { folderId } = policy;
	const drive = deps?.drive ?? getDriveClient(policy.auth);
	const sheets = deps?.sheets ?? getSheetsWriteClient();
	const spreadsheetId = env('GOOGLE_SHEET_ID');
	// Check the tab before uploading so a missing tab never leaves an orphaned file.
	await assertPhotosTab(sheets, spreadsheetId);

	const existing = await drive.files.list({
		q: `'${folderId}' in parents and appProperties has { key='${PHOTO_ID_KEY}' and value='${meta.id}' } and trashed = false`,
		fields: 'files(id,webViewLink,appProperties)', pageSize: 1, supportsAllDrives: true, includeItemsFromAllDrives: true
	});
	let file = existing.data.files?.[0];
	const duplicate = Boolean(file);
	if (!file) {
		const created = await drive.files.create({
			requestBody: { name: photoFileName(meta), parents: [folderId], mimeType: 'image/jpeg', description: meta.caption, appProperties: { [PHOTO_ID_KEY]: meta.id, [ROW_WRITTEN_KEY]: 'false' } },
			media: { mimeType: 'image/jpeg', body: Readable.from(Buffer.from(jpeg)) },
			fields: 'id,webViewLink,appProperties', supportsAllDrives: true
		});
		file = created.data;
	}
	if (!file.id) throw new Error('Drive did not return a file ID.');
	const link = file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`;
	if (file.appProperties?.[ROW_WRITTEN_KEY] !== 'true') {
		await sheets.spreadsheets.values.append({
			spreadsheetId, range: `'${PHOTOS_TAB}'!A:A`,
			// RAW: captions are typed by people and must never be evaluated as formulas.
			valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS',
			requestBody: { values: [formatPhotoRow(meta, link, (deps?.now?.() ?? new Date()).toISOString())] }
		});
		await drive.files.update({ fileId: file.id, requestBody: { appProperties: { [ROW_WRITTEN_KEY]: 'true' } }, supportsAllDrives: true });
	}
	return { mode: 'live', fileId: file.id, link, duplicate };
}

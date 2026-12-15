import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { drive_v3, sheets_v4 } from 'googleapis';
import { looksLikeJpeg, newPhotoId, photoFileName, photoMetaIssues, shareCaption, type PhotoMeta } from '../src/lib/photoMeta';
import { photosForSubmission } from '../src/lib/photoQueue';
import { getPhotoUploadPolicy, PHOTOS_HEADERS, PHOTOS_TAB, uploadConcernPhoto } from '../src/lib/server/drivePhotos';
import { PHOTOS_TABS } from '../scripts/setup-photos.mjs';
import { POST } from '../src/routes/api/photo/+server';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const meta = (overrides: Partial<PhotoMeta> = {}): PhotoMeta => ({
	id: newPhotoId(), submissionId: 'sub_1234', date: '2026-12-08', initials: 'JR', shift: 'AM',
	caption: 'Redness on HO103, tank 4', clientDeviceId: 'device_abc', takenAt: '2026-12-08T00:10:00.000Z', ...overrides
});

function live() {
	vi.stubEnv('VERCEL_ENV', '');
	vi.stubEnv('NODE_ENV', 'test');
	vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL', 'sync@example.iam.gserviceaccount.com');
	vi.stubEnv('GOOGLE_PRIVATE_KEY', 'key');
	vi.stubEnv('GOOGLE_SHEET_ID', 'sheet123');
	vi.stubEnv('GOOGLE_DRIVE_PHOTOS_FOLDER_ID', 'folder123');
	vi.stubEnv('GOOGLE_DRIVE_REFRESH_TOKEN', 'refresh');
	vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', 'client');
	vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'secret');
}

function fakes(existing?: drive_v3.Schema$File) {
	const drive = {
		files: {
			list: vi.fn(async () => ({ data: { files: existing ? [existing] : [] } })),
			create: vi.fn(async () => ({ data: { id: 'file1', webViewLink: 'https://drive.google.com/file/d/file1/view', appProperties: { husbandrySheetRow: 'false' } } })),
			update: vi.fn(async () => ({ data: {} }))
		}
	};
	const sheets = {
		spreadsheets: { values: {
			get: vi.fn(async () => ({ data: { values: [PHOTOS_HEADERS] } })),
			append: vi.fn(async () => ({ data: {} }))
		} }
	};
	return { drive, sheets, deps: { drive: drive as unknown as drive_v3.Drive, sheets: sheets as unknown as sheets_v4.Sheets, now: () => new Date('2026-12-08T00:11:00.000Z') } };
}

beforeEach(() => vi.unstubAllEnvs());
afterEach(() => vi.unstubAllEnvs());

describe('concern photo metadata (#161)', () => {
	it('accepts complete metadata and explains what is wrong otherwise', () => {
		expect(photoMetaIssues(meta())).toEqual([]);
		expect(photoMetaIssues(meta({ id: 'photo_nope' }))).toContain('Photo ID is invalid.');
		expect(photoMetaIssues(meta({ shift: 'XX' as 'AM' }))).toContain('Shift must be AM or PM.');
		expect(photoMetaIssues(meta({ caption: 'x'.repeat(1001) })).length).toBe(1);
		expect(photoMetaIssues(null)).toEqual(['Photo details are missing.']);
	});

	it('recognises JPEG bytes only', () => {
		expect(looksLikeJpeg(JPEG)).toBe(true);
		expect(looksLikeJpeg(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
	});

	it('never puts the concern text in the Drive file name', () => {
		const name = photoFileName(meta({ initials: 'J.R.' }));
		expect(name).toMatch(/^2026-12-08 AM JR [0-9a-f]{8}\.jpg$/);
		expect(name).not.toContain('Redness');
	});

	it('builds a WhatsApp caption from the entry', () => {
		expect(shareCaption('2026-12-08', 'AM', 'JR', ' Redness on HO103 ')).toBe('Room 12 concern (2026-12-08 AM, JR): Redness on HO103');
		expect(shareCaption('2026-12-08', 'PM', '', '')).toBe('Room 12 concern (2026-12-08 PM)');
	});

	it('pairs draft photos with the LSS record and its shift initials', () => {
		const blob = new Blob([JPEG]);
		const items = photosForSubmission({ id: 'sub_1', date: '2026-12-08', initials: 'Lab Member', submittedAt: '2026-12-08T00:10:00.000Z', lss: { shiftPart: 'PM', amInitials: '', pmInitials: 'KW', concerns: 'Lesion' } }, 'device_1', [{ id: 'photo_x', blob }]);
		expect(items).toEqual([{ blob, meta: { id: 'photo_x', submissionId: 'sub_1', date: '2026-12-08', initials: 'KW', shift: 'PM', caption: 'Lesion', clientDeviceId: 'device_1', takenAt: '2026-12-08T00:10:00.000Z' } }]);
		expect(photosForSubmission({ id: 'sub_2', date: '2026-12-08', initials: 'JR', submittedAt: '' }, 'd', [{ id: 'photo_y', blob }])).toEqual([]);
	});
});

describe('Photos tab and Drive uploads (#161)', () => {
	it('keeps the setup script in step with the server', () => {
		expect(PHOTOS_TABS).toEqual([{ tab: PHOTOS_TAB, headers: PHOTOS_HEADERS }]);
	});

	it('uses mock uploads in preview, local development, and until the folder is configured', () => {
		live();
		expect(getPhotoUploadPolicy()).toEqual({ kind: 'live', folderId: 'folder123', auth: 'lab-account' });
		vi.stubEnv('GOOGLE_DRIVE_REFRESH_TOKEN', '');
		expect(getPhotoUploadPolicy()).toEqual({ kind: 'live', folderId: 'folder123', auth: 'service-account' });
		vi.stubEnv('GOOGLE_DRIVE_PHOTOS_FOLDER_ID', '');
		expect(getPhotoUploadPolicy()).toEqual({ kind: 'mock', reason: 'photos-not-configured' });
		live();
		vi.stubEnv('VERCEL_ENV', 'preview');
		expect(getPhotoUploadPolicy()).toEqual({ kind: 'mock', reason: 'preview' });
		live();
		vi.stubEnv('NODE_ENV', 'development');
		expect(getPhotoUploadPolicy()).toEqual({ kind: 'mock', reason: 'development' });
	});

	it('uploads once, writes one RAW row, and marks the file as recorded', async () => {
		live();
		const { drive, sheets, deps } = fakes();
		const photo = meta({ caption: '=IMPORTXML("http://x")' });
		const result = await uploadConcernPhoto(photo, JPEG, deps);
		expect(result).toEqual({ mode: 'live', fileId: 'file1', link: 'https://drive.google.com/file/d/file1/view', duplicate: false });
		expect(drive.files.create).toHaveBeenCalledOnce();
		const create = drive.files.create.mock.calls[0] as unknown as [{ requestBody: { parents: string[]; appProperties: Record<string, string> } }];
		expect(create[0].requestBody.parents).toEqual(['folder123']);
		expect(create[0].requestBody.appProperties.husbandryPhotoId).toBe(photo.id);
		const append = sheets.spreadsheets.values.append.mock.calls[0] as unknown as [{ valueInputOption: string; requestBody: { values: string[][] } }];
		expect(append[0].valueInputOption).toBe('RAW');
		expect(append[0].requestBody.values[0]).toEqual(['2026-12-08', 'AM', 'JR', '=IMPORTXML("http://x")', 'https://drive.google.com/file/d/file1/view', photo.id, 'sub_1234', 'device_abc', '2026-12-08T00:10:00.000Z', '2026-12-08T00:11:00.000Z']);
		expect(drive.files.update).toHaveBeenCalledWith({ fileId: 'file1', requestBody: { appProperties: { husbandrySheetRow: 'true' } }, supportsAllDrives: true });
	});

	it('retries never upload a second file or write a second row', async () => {
		live();
		const recorded = fakes({ id: 'file1', webViewLink: 'link', appProperties: { husbandrySheetRow: 'true' } });
		expect(await uploadConcernPhoto(meta(), JPEG, recorded.deps)).toMatchObject({ mode: 'live', duplicate: true });
		expect(recorded.drive.files.create).not.toHaveBeenCalled();
		expect(recorded.sheets.spreadsheets.values.append).not.toHaveBeenCalled();

		const unrecorded = fakes({ id: 'file1', webViewLink: 'link', appProperties: { husbandrySheetRow: 'false' } });
		await uploadConcernPhoto(meta(), JPEG, unrecorded.deps);
		expect(unrecorded.drive.files.create).not.toHaveBeenCalled();
		expect(unrecorded.sheets.spreadsheets.values.append).toHaveBeenCalledOnce();
	});

	it('refuses to upload before the Photos tab exists, so no file is orphaned', async () => {
		live();
		const { drive, sheets, deps } = fakes();
		sheets.spreadsheets.values.get.mockResolvedValueOnce({ data: { values: [] } });
		await expect(uploadConcernPhoto(meta(), JPEG, deps)).rejects.toThrow(/setup-photos/);
		expect(drive.files.list).not.toHaveBeenCalled();
	});
});

describe('/api/photo', () => {
	const post = (body: BodyInit, headers: Record<string, string> = {}) => POST({ request: new Request('https://husbandry.test/api/photo', { method: 'POST', body, headers }) } as Parameters<typeof POST>[0]);
	const form = (photoMeta: unknown, bytes: Uint8Array = JPEG) => {
		const data = new FormData();
		data.append('meta', JSON.stringify(photoMeta));
		data.append('photo', new Blob([bytes as BlobPart], { type: 'image/jpeg' }), 'photo.jpg');
		return data;
	};
	async function send(data: FormData) {
		const request = new Request('https://husbandry.test/api/photo', { method: 'POST', body: data });
		const bytes = await request.arrayBuffer();
		return post(bytes, { 'content-type': request.headers.get('content-type')!, 'content-length': String(bytes.byteLength) });
	}

	it('rejects non-multipart and oversized requests', async () => {
		expect((await post('{}', { 'content-type': 'application/json' })).status).toBe(415);
		expect((await post('x', { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(5 * 1024 * 1024) })).status).toBe(413);
	});

	it('rejects incomplete details and non-JPEG files', async () => {
		expect((await send(form({ ...meta(), initials: '' }))).status).toBe(422);
		expect((await send(form(meta(), new Uint8Array([0x89, 0x50, 0x4e, 0x47])))).status).toBe(415);
	});

	it('acknowledges a mock upload while photos are not configured, so the photo stays queued', async () => {
		vi.stubEnv('NODE_ENV', 'test');
		const response = await send(form(meta()));
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ success: true, mode: 'mock' });
	});
});

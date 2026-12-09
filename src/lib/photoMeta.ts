/**
 * Concern photos (#161): shared metadata contract between the device queue and `/api/photo`.
 * Photos travel separately from records (records stay small, JSON-only and 128 KiB-bounded),
 * and each photo names the submission it was saved with.
 */

/** Long edge after on-device resizing; enough to see redness or lesions, small enough to queue offline. */
export const PHOTO_MAX_EDGE = 1600;
/** JPEG quality for on-device re-encoding (which also drops camera EXIF data, including location). */
export const PHOTO_JPEG_QUALITY = 0.82;
/** Upper bound for one resized photo. Real photos are ~200–400 KB; Vercel's request limit is ~4.5 MB. */
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
/** Photos per LSS entry. */
export const MAX_PHOTOS_PER_ENTRY = 3;
export const MAX_CAPTION_LENGTH = 1000;

export type PhotoShift = 'AM' | 'PM';

export interface PhotoMeta {
	/** `photo_<uuid>`; the server's idempotency key, so retries never create a second Drive file. */
	id: string;
	submissionId: string;
	date: string;
	initials: string;
	shift: PhotoShift;
	/** The LSS "New Concerns" text the photo was saved with. */
	caption: string;
	clientDeviceId: string;
	takenAt: string;
}

const PHOTO_ID = /^photo_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;

export function newPhotoId(): string {
	return `photo_${crypto.randomUUID()}`;
}

/** Shared validation; returns plain-language problems, empty when the metadata is acceptable. */
export function photoMetaIssues(value: unknown): string[] {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return ['Photo details are missing.'];
	const meta = value as Record<string, unknown>;
	const issues: string[] = [];
	const text = (key: string) => typeof meta[key] === 'string' ? meta[key] as string : null;
	if (!PHOTO_ID.test(text('id') ?? '')) issues.push('Photo ID is invalid.');
	if (!SAFE_ID.test(text('submissionId') ?? '')) issues.push('Submission ID is invalid.');
	if (!DATE.test(text('date') ?? '')) issues.push('Date must be YYYY-MM-DD.');
	const initials = text('initials');
	if (!initials || !initials.trim() || initials.length > 20) issues.push('Initials are required.');
	if (meta.shift !== 'AM' && meta.shift !== 'PM') issues.push('Shift must be AM or PM.');
	const caption = text('caption');
	if (caption === null || caption.length > MAX_CAPTION_LENGTH) issues.push(`Caption must be at most ${MAX_CAPTION_LENGTH} characters.`);
	if (!SAFE_ID.test(text('clientDeviceId') ?? '')) issues.push('Device ID is invalid.');
	const takenAt = text('takenAt');
	if (!takenAt || takenAt.length > 40 || Number.isNaN(Date.parse(takenAt))) issues.push('Photo time is invalid.');
	return issues;
}

/** JPEG files start with FF D8 FF; the device always re-encodes to JPEG before queueing. */
export function looksLikeJpeg(bytes: Uint8Array): boolean {
	return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/** Drive file name: sortable by date, readable in the folder, never containing the caption. */
export function photoFileName(meta: Pick<PhotoMeta, 'id' | 'date' | 'shift' | 'initials'>): string {
	const initials = meta.initials.replace(/[^A-Za-z0-9]/g, '').slice(0, 10) || 'NA';
	return `${meta.date} ${meta.shift} ${initials} ${meta.id.slice(6, 14)}.jpg`;
}

/** Caption for the WhatsApp share sheet, e.g. "Room 12 concern (2026-12-08 AM, JR): redness on HO103". */
export function shareCaption(date: string, shift: PhotoShift, initials: string, concerns: string): string {
	const who = initials.trim() ? `, ${initials.trim()}` : '';
	const what = concerns.trim() ? `: ${concerns.trim()}` : '';
	return `Room 12 concern (${date} ${shift}${who})${what}`;
}

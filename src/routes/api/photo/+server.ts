import { json } from '@sveltejs/kit';
import { randomUUID } from 'node:crypto';
import type { RequestHandler } from './$types';
import { enforceRateLimit } from '../../../lib/server/rateLimit';
import { uploadConcernPhoto } from '../../../lib/server/drivePhotos';
import { looksLikeJpeg, MAX_PHOTO_BYTES, photoMetaIssues, type PhotoMeta } from '../../../lib/photoMeta';

/** Multipart overhead allowance on top of the photo itself. */
const MAX_REQUEST_BYTES = MAX_PHOTO_BYTES + 64 * 1024;
const noStore = { 'Cache-Control': 'no-store' };

/** Concern photo upload (#161): one resized JPEG plus its metadata, sent from the device's photo queue. */
export const POST: RequestHandler = async ({ request }) => {
	const limited = await enforceRateLimit(request, 'submit');
	if (limited) return limited;
	if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'multipart/form-data') {
		return json({ success: false, error: 'Send photos as multipart/form-data.' }, { status: 415, headers: noStore });
	}
	const length = Number(request.headers.get('content-length') || NaN);
	if (!Number.isFinite(length)) return json({ success: false, error: 'Content-Length is required.' }, { status: 411, headers: noStore });
	if (length > MAX_REQUEST_BYTES) return json({ success: false, error: 'Photo exceeds the 2 MiB limit.' }, { status: 413, headers: noStore });

	let meta: PhotoMeta;
	let jpeg: Uint8Array;
	try {
		const form = await request.formData();
		const rawMeta = form.get('meta');
		const photo = form.get('photo');
		const parsed: unknown = typeof rawMeta === 'string' ? JSON.parse(rawMeta) : null;
		const issues = photoMetaIssues(parsed);
		if (issues.length) return json({ success: false, error: 'Photo details are incomplete.', details: issues }, { status: 422, headers: noStore });
		if (!(photo instanceof Blob) || photo.size === 0) return json({ success: false, error: 'Photo file is missing.' }, { status: 400, headers: noStore });
		if (photo.size > MAX_PHOTO_BYTES) return json({ success: false, error: 'Photo exceeds the 2 MiB limit.' }, { status: 413, headers: noStore });
		jpeg = new Uint8Array(await photo.arrayBuffer());
		if (!looksLikeJpeg(jpeg)) return json({ success: false, error: 'Photos must be JPEG images.' }, { status: 415, headers: noStore });
		meta = parsed as PhotoMeta;
	} catch {
		return json({ success: false, error: 'Invalid photo upload.' }, { status: 400, headers: noStore });
	}

	try {
		const result = await uploadConcernPhoto(meta, jpeg);
		if (result.mode === 'mock') return json({ success: true, id: meta.id, mode: 'mock', message: result.message }, { headers: noStore });
		// The Drive link is not returned: only lab members with folder access should open photos.
		return json({ success: true, id: meta.id, mode: 'live', message: result.duplicate ? 'Photo was already uploaded.' : 'Photo uploaded.' }, { headers: noStore });
	} catch (err: unknown) {
		const correlationId = randomUUID();
		// Never log photo bytes, captions, or provider request objects.
		console.error('Photo upload failed', { correlationId, errorType: err instanceof Error ? err.name : 'UnknownError' });
		return json({ success: false, code: 'PHOTO_UPLOAD_FAILED', error: 'Photo could not be uploaded. It stays on this device and will retry.', correlationId }, { status: 503, headers: { ...noStore, 'Retry-After': '60' } });
	}
};

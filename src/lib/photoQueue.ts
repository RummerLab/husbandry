import { getSyncPause } from './syncPause';
import { MAX_PHOTO_BYTES, PHOTO_JPEG_QUALITY, PHOTO_MAX_EDGE, type PhotoMeta } from './photoMeta';

/**
 * Concern photo queue (#161). Photos are too large for localStorage, so they wait in IndexedDB
 * until they upload, then their bytes are deleted from the device (the Drive file and the
 * `Photos` row are the record). Rejected uploads are retained and skipped, never deleted.
 */
const DB_NAME = 'rummerlab-photos';
const STORE = 'photos';
export const PHOTO_QUEUE_EVENT = 'rummerlab-photo-queue-changed';

export interface QueuedPhoto {
	id: string;
	meta: PhotoMeta;
	blob: Blob;
	queuedAt: string;
	syncError?: string;
	/** Permanent rejection (400/411/413/415/422): kept for review, never retried automatically. */
	syncBlocked?: boolean;
}

function openDb(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		if (typeof indexedDB === 'undefined') { reject(new Error('Photo storage is unavailable on this device.')); return; }
		const request = indexedDB.open(DB_NAME, 1);
		request.onupgradeneeded = () => { request.result.createObjectStore(STORE, { keyPath: 'id' }); };
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error('Photo storage could not be opened.'));
	});
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
	const db = await openDb();
	try {
		return await new Promise<T | undefined>((resolve, reject) => {
			const tx = db.transaction(STORE, mode);
			const request = run(tx.objectStore(STORE));
			// Resolve on commit, so a resolved write is durable.
			tx.oncomplete = () => resolve(request ? request.result : undefined);
			tx.onerror = () => reject(tx.error ?? new Error('Photo storage failed.'));
			tx.onabort = () => reject(tx.error ?? new Error('Photo storage was interrupted.'));
		});
	} finally { db.close(); }
}

function notify(): void {
	if (typeof window !== 'undefined') window.dispatchEvent(new Event(PHOTO_QUEUE_EVENT));
}

export async function listQueuedPhotos(): Promise<QueuedPhoto[]> {
	return (await withStore<QueuedPhoto[]>('readonly', store => store.getAll() as IDBRequest<QueuedPhoto[]>)) ?? [];
}

/** Durable boundary for photos: resolves only once every photo is committed to device storage. */
export async function queuePhotos(items: { meta: PhotoMeta; blob: Blob }[]): Promise<void> {
	if (!items.length) return;
	const queuedAt = new Date().toISOString();
	await withStore('readwrite', store => { for (const { meta, blob } of items) store.put({ id: meta.id, meta, blob, queuedAt } satisfies QueuedPhoto); });
	notify();
}

export async function photoQueueCounts(): Promise<{ pending: number; blocked: number }> {
	const photos = await listQueuedPhotos();
	return { pending: photos.filter(p => !p.syncBlocked).length, blocked: photos.filter(p => p.syncBlocked).length };
}

/** Resize to at most PHOTO_MAX_EDGE and re-encode as JPEG, which also drops EXIF (including location). */
export async function resizePhoto(file: Blob): Promise<Blob> {
	const source = await decode(file);
	try {
		const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(source.width, source.height));
		const width = Math.max(1, Math.round(source.width * scale));
		const height = Math.max(1, Math.round(source.height * scale));
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext('2d');
		if (!context) throw new Error('This browser cannot prepare photos.');
		context.drawImage(source.image, 0, 0, width, height);
		for (const quality of [PHOTO_JPEG_QUALITY, 0.7, 0.55]) {
			const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
			if (blob && blob.size <= MAX_PHOTO_BYTES) return blob;
		}
		throw new Error('Photo is too large even after resizing.');
	} finally { source.close(); }
}

async function decode(file: Blob): Promise<{ image: CanvasImageSource; width: number; height: number; close: () => void }> {
	if (typeof createImageBitmap === 'function') {
		try {
			// Browsers apply the camera's EXIF orientation here, so portrait photos stay upright.
			const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
			return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
		} catch { /* Fall back to an <img> decode (e.g. older Safari or HEIC handled by the image element). */ }
	}
	const url = URL.createObjectURL(file);
	try {
		const image = new Image();
		image.src = url;
		await image.decode();
		return { image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(url) };
	} catch {
		URL.revokeObjectURL(url);
		throw new Error('This photo format could not be opened. Try taking the photo again with the camera.');
	}
}

let inFlight: Promise<{ uploaded: number; errors: string[] }> | undefined;
export function syncPendingPhotos(): Promise<{ uploaded: number; errors: string[] }> {
	if (inFlight) return inFlight;
	inFlight = drain().finally(() => { inFlight = undefined; notify(); });
	return inFlight;
}

const PERMANENT = new Set([400, 411, 413, 415, 422]);

async function drain(): Promise<{ uploaded: number; errors: string[] }> {
	const errors: string[] = [];
	let uploaded = 0;
	if (getSyncPause()) return { uploaded, errors };
	const pending = (await listQueuedPhotos()).filter(p => !p.syncBlocked).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
	for (const photo of pending) {
		if (getSyncPause()) break;
		const body = new FormData();
		body.append('meta', JSON.stringify(photo.meta));
		body.append('photo', photo.blob, `${photo.id}.jpg`);
		let response: Response;
		try {
			response = await fetch('/api/photo', { method: 'POST', body, signal: AbortSignal.timeout(60000) });
		} catch {
			errors.push('Photo upload failed: no connection.');
			break; // Offline or timed out: try again on the next sync.
		}
		const result = await response.json().catch(() => null) as { success?: boolean; mode?: string; error?: string } | null;
		if (response.ok && result?.success && result.mode === 'live') {
			await withStore('readwrite', store => { store.delete(photo.id); });
			uploaded++;
			continue;
		}
		if (response.ok && result?.mode === 'mock') continue; // Mock acknowledgements stay queued, like records.
		const message = result?.error || `Photo upload failed (${response.status}).`;
		errors.push(message);
		if (PERMANENT.has(response.status)) {
			await withStore('readwrite', store => { store.put({ ...photo, syncBlocked: true, syncError: message }); });
			continue;
		}
		// Authentication, rate limits, and server faults: leave the photo queued and stop this pass.
		await withStore('readwrite', store => { store.put({ ...photo, syncError: message }); });
		break;
	}
	return { uploaded, errors };
}

/** Pair draft photos with the LSS record they are saved with (pure, so it is testable without a browser). */
export function photosForSubmission(payload: { id: string; date: string; initials: string; submittedAt: string; lss?: { shiftPart: 'AM' | 'PM'; amInitials: string; pmInitials: string; concerns: string } }, deviceId: string, photos: { id: string; blob: Blob }[]): { meta: PhotoMeta; blob: Blob }[] {
	const lss = payload.lss;
	if (!lss || !photos.length) return [];
	const initials = (lss.shiftPart === 'AM' ? lss.amInitials : lss.pmInitials) || payload.initials;
	return photos.map(photo => ({
		blob: photo.blob,
		meta: { id: photo.id, submissionId: payload.id, date: payload.date, initials, shift: lss.shiftPart, caption: lss.concerns.slice(0, 1000), clientDeviceId: deviceId, takenAt: payload.submittedAt }
	}));
}

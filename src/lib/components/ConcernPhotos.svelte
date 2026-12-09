<script lang="ts" module>
	export interface DraftPhoto {
		id: string;
		blob: Blob;
		url: string;
	}
</script>

<script lang="ts">
	import { MAX_PHOTOS_PER_ENTRY, newPhotoId, shareCaption, type PhotoShift } from '../photoMeta';
	import { resizePhoto } from '../photoQueue';

	interface Props {
		photos: DraftPhoto[];
		date: string;
		shift: PhotoShift;
		initials: string;
		concerns: string;
	}

	let { photos = $bindable([]), date, shift, initials, concerns }: Props = $props();
	let busy = $state(false);
	let message = $state('');
	let input = $state<HTMLInputElement>();
	let full = $derived(photos.length >= MAX_PHOTOS_PER_ENTRY);

	const shareFiles = () => photos.map((photo, i) => new File([photo.blob], `concern-${date}-${shift}-${i + 1}.jpg`, { type: 'image/jpeg' }));
	let canShare = $derived(photos.length > 0 && typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && navigator.canShare({ files: shareFiles() }));

	async function addPhotos(event: Event) {
		const files = Array.from((event.currentTarget as HTMLInputElement).files ?? []);
		if (!files.length) return;
		busy = true;
		message = '';
		try {
			const room = MAX_PHOTOS_PER_ENTRY - photos.length;
			if (files.length > room) message = `Only ${MAX_PHOTOS_PER_ENTRY} photos can be attached to one entry.`;
			const added: DraftPhoto[] = [];
			for (const file of files.slice(0, room)) {
				const blob = await resizePhoto(file);
				added.push({ id: newPhotoId(), blob, url: URL.createObjectURL(blob) });
			}
			photos = [...photos, ...added];
		} catch (error) {
			message = error instanceof Error ? error.message : 'Photo could not be added.';
		} finally {
			busy = false;
			if (input) input.value = '';
		}
	}

	function removePhoto(id: string) {
		const photo = photos.find(p => p.id === id);
		if (photo) URL.revokeObjectURL(photo.url);
		photos = photos.filter(p => p.id !== id);
	}

	async function share() {
		message = '';
		try {
			await navigator.share({ files: shareFiles(), text: shareCaption(date, shift, initials, concerns) });
		} catch (error) {
			// Closing the share sheet is not an error.
			if (!(error instanceof DOMException && error.name === 'AbortError')) message = 'Sharing is not available here. Post the photo in the WhatsApp group as usual.';
		}
	}

</script>

<div class="concern-photos">
	<label class="photo-label" for="concern-photo-input-{shift}">Photos of the concern (optional)</label>
	<p class="photo-hint">Up to {MAX_PHOTOS_PER_ENTRY} photos (e.g. redness or lesions). They upload to the lab's private photo folder when this entry syncs, and wait on this device while offline.</p>

	{#if photos.length}
		<ul class="thumbs">
			{#each photos as photo, i (photo.id)}
				<li>
					<img src={photo.url} alt="Concern photo {i + 1}" />
					<button type="button" class="remove" onclick={() => removePhoto(photo.id)} aria-label="Remove photo {i + 1}">Remove</button>
				</li>
			{/each}
		</ul>
	{/if}

	<div class="photo-actions">
		<input
			bind:this={input}
			id="concern-photo-input-{shift}"
			class="visually-hidden"
			type="file"
			accept="image/*"
			multiple
			disabled={busy || full}
			onchange={addPhotos}
		/>
		<button type="button" class="photo-btn" disabled={busy || full} onclick={() => input?.click()}>
			{busy ? 'Preparing photo…' : full ? 'Photo limit reached' : 'Add photo'}
		</button>
		{#if canShare}
			<button type="button" class="photo-btn share" onclick={share}>Share to WhatsApp</button>
		{/if}
	</div>
	{#if message}<p class="photo-message" role="status">{message}</p>{/if}
</div>

<style>
	.concern-photos { margin-top: 0.75rem; display: flex; flex-direction: column; gap: 0.5rem; min-width: 0; }
	.photo-label { font-weight: 600; }
	.photo-hint, .photo-message { margin: 0; font-size: 0.875rem; color: var(--text-muted, #475569); }
	.photo-message { color: var(--danger, #b91c1c); }
	.thumbs { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr)); gap: 0.5rem; }
	.thumbs li { display: flex; flex-direction: column; gap: 0.25rem; min-width: 0; }
	.thumbs img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 0.5rem; border: 1px solid var(--border, #cbd5e1); }
	.photo-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
	.photo-btn, .remove { min-height: 48px; padding: 0 1rem; border-radius: 0.5rem; border: 1px solid var(--border, #cbd5e1); background: #fff; font: inherit; font-weight: 600; cursor: pointer; }
	.photo-btn.share { background: #128c7e; border-color: #128c7e; color: #fff; }
	.photo-btn:disabled { opacity: 0.6; cursor: not-allowed; }
	.visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
</style>

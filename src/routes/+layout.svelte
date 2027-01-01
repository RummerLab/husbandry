<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from '$app/env';
	import { goto, preloadData } from '$app/navigation';
	import { injectSpeedInsights } from '@vercel/speed-insights/sveltekit-next';
	import { startPageViewAnalytics } from '../lib/analytics';
	import { sanitizeSpeedInsightsEvent, speedInsightsAllowed } from '../lib/speedInsights';
	import { labOverviewToReopen, reopenLabOverview } from '../lib/lastPage';
	let { children } = $props();
	// Cookieless page-view counts only; fire-and-forget so it can never block forms or sync.
	onMount(() => { startPageViewAnalytics(window, document, !import.meta.env.DEV); });
	// Read before mounting: on off-days the home page rewrites its own URL as it mounts.
	const reopenHref = browser ? labOverviewToReopen(window) : null;
	let reopening = $state(false);
	onMount(() => {
		if (!reopenHref) return;
		reopening = true;
		return reopenLabOverview(window, reopenHref, {
			preload: async href => { const result = await preloadData(href); return result.type === 'loaded' && result.status === 200; },
			open: href => goto(href, { replace: true }),
			settled: () => { reopening = false; }
		});
	});
	// Core Web Vitals per route (cookieless). Must run during component init; never blocks forms or sync.
	if (browser && speedInsightsAllowed(window.location, import.meta.env.DEV)) {
		try { injectSpeedInsights({ beforeSend: sanitizeSpeedInsightsEvent }); } catch { /* never block the app */ }
	}
</script>

<div class="app-root">
	{@render children()}
</div>
{#if reopening}
	<p class="reopening" role="status">Reopening Lab Overview… Tap anywhere to stay here.</p>
{/if}

<style>
	:root {
		color-scheme: light;
		--font: 'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
		--page: #f5f7fa;
		--surface: #ffffff;
		--surface-2: #eef2f7;
		--ink: #13213a;
		--ink-2: #3a4a5f;
		--muted: #66748a;
		--hairline: #e3e8ef;
		--grid: #e8ecf2;
		--accent: #1d5fb8;
		--accent-ink: #1a4f99;
		--accent-wash: #e8f0fb;
		--navy: #0b1a30;
		--navy-2: #102a4c;
		--on-navy: #f2f6fb;
		--on-navy-2: #b9c7da;
		--good: #0a7f2e;
		--good-bg: #f0fdf4;
		--good-border: #86efac;
		--warn: #a15c00;
		--warn-bg: #fffbeb;
		--warn-border: #fde68a;
		--bad: #c0392b;
		--bad-bg: #fef2f2;
		--bad-border: #fca5a5;
		--shadow: 0 1px 3px rgba(16, 32, 56, 0.06), 0 4px 16px rgba(16, 32, 56, 0.04);
		--shadow-lg: 0 4px 20px rgba(16, 32, 56, 0.08);
		--radius: 10px;
	}

	:global(*),
	:global(*::before),
	:global(*::after) {
		box-sizing: border-box;
	}

	:global(body) {
		margin: 0;
		padding: 0;
		font-family: var(--font);
		background: var(--page);
		color: var(--ink);
		-webkit-font-smoothing: antialiased;
		-moz-osx-font-smoothing: grayscale;
	}

	.app-root {
		min-height: 100vh;
		display: flex;
		flex-direction: column;
	}

	.reopening {
		position: fixed;
		z-index: 1000;
		left: 50%;
		bottom: calc(16px + env(safe-area-inset-bottom));
		transform: translateX(-50%);
		width: max-content;
		max-width: calc(100vw - 32px);
		margin: 0;
		padding: 12px 16px;
		border-radius: var(--radius);
		background: var(--navy);
		color: var(--on-navy);
		font-size: 0.9rem;
		text-align: center;
		box-shadow: var(--shadow-lg);
		pointer-events: none;
	}
</style>

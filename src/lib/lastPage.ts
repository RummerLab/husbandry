import { isStandalone } from './installHint';

/**
 * The installed app always launches at `/`, so it remembers when Lab Overview was the last page used
 * and reopens it. Only the room name is stored: never lab data, a URL, or who was signed in.
 */
export type OverviewRoom = 'room12' | 'room6';
export const LAST_PAGE_KEY = 'rummerlab_last_overview_room';
/** Give up on a slow connection rather than changing the page long after launch. */
export const REOPEN_TIMEOUT_MS = 15_000;
const INTERACTIONS = ['pointerdown', 'keydown', 'input', 'click'] as const;

export function rememberLabOverview(win: Window, room: OverviewRoom): void {
	try { if (isStandalone(win)) win.localStorage.setItem(LAST_PAGE_KEY, room); } catch { /* A convenience only. */ }
}

/** Tabs share storage with the installed app. Only sign-out should clear it across display modes. */
export function forgetLabOverview(win: Window, reason: 'leave' | 'signedOut' = 'leave'): void {
	if (reason === 'leave' && !isStandalone(win)) return;
	try { win.localStorage.removeItem(LAST_PAGE_KEY); } catch { /* A convenience only. */ }
}

/** The Lab Overview link to reopen on this launch, or null. Deep links such as `/?tab=history` always win. */
export function labOverviewToReopen(win: Window): string | null {
	if (win.location.pathname !== '/' || win.location.search || !isStandalone(win)) return null;
	try {
		const room = win.localStorage.getItem(LAST_PAGE_KEY);
		return room === 'room6' ? '/insights?room=room6' : room === 'room12' ? '/insights' : null;
	} catch { return null; }
}

/** Sheets failures render an error page with HTTP 200. Keep the form available in that case. */
export function overviewReady(result: { type: string; status: number; data?: { [key: string]: unknown } }): boolean {
	return result.type === 'loaded' && result.status === 200 &&
		(result.data?.state === 'loaded' || result.data?.state === 'signedOut');
}

interface ReopenActions {
	/** Resolves true only when the page is ready to show. */
	preload: (href: string) => Promise<boolean>;
	open: (href: string) => unknown;
	/** The attempt is over, whether or not the page opened. */
	settled: () => void;
}

/**
 * Load Lab Overview behind the recording form, then open it. Drafts live in memory, so the first
 * interaction cancels reopening. When offline, the form stays and the next launch tries again.
 */
export function reopenLabOverview(win: Window, href: string, { preload, open, settled }: ReopenActions): () => void {
	let waiting = true;
	const settle = () => {
		if (!waiting) return;
		waiting = false;
		clearTimeout(timer);
		settled();
	};
	const stopListening = () => { for (const type of INTERACTIONS) win.removeEventListener(type, interacted, true); };
	// Using the form makes it the last page used, even after a failed attempt.
	const interacted = () => { stopListening(); forgetLabOverview(win); settle(); };
	const timer = setTimeout(settle, REOPEN_TIMEOUT_MS);
	for (const type of INTERACTIONS) win.addEventListener(type, interacted, true);
	void (async () => {
		const ready = await preload(href).catch(() => false);
		if (waiting && ready) { stopListening(); void open(href); }
		settle();
	})();
	return () => { stopListening(); settle(); };
}

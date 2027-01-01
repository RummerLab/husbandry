import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { forgetLabOverview, LAST_PAGE_KEY, labOverviewToReopen, overviewReady, rememberLabOverview, reopenLabOverview, REOPEN_TIMEOUT_MS } from '../src/lib/lastPage';

function fakeWindow({ path = '/', standalone = true, stored = null as string | null } = {}) {
	const values = new Map<string, string>(stored === null ? [] : [[LAST_PAGE_KEY, stored]]);
	return Object.assign(new EventTarget(), {
		location: new URL(path, 'https://example.test'),
		navigator: {},
		matchMedia: () => ({ matches: standalone }),
		localStorage: {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => { values.set(key, value); },
			removeItem: (key: string) => { values.delete(key); }
		}
	}) as unknown as Window;
}
const flush = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it.each([['room12', '/insights'], ['room6', '/insights?room=room6']] as const)('reopens Lab Overview on %s when the installed app launches', (room, href) => {
	const win = fakeWindow();
	rememberLabOverview(win, room);
	expect(labOverviewToReopen(win)).toBe(href);
	forgetLabOverview(win);
	expect(labOverviewToReopen(win)).toBeNull();
});

it('ignores browser tabs, deep links, other pages, and unknown stored values', () => {
	expect(labOverviewToReopen(fakeWindow({ stored: 'room12', standalone: false }))).toBeNull();
	expect(labOverviewToReopen(fakeWindow({ stored: 'room12', path: '/?tab=history' }))).toBeNull();
	expect(labOverviewToReopen(fakeWindow({ stored: 'room12', path: '/help' }))).toBeNull();
	expect(labOverviewToReopen(fakeWindow({ stored: 'https://evil.test' }))).toBeNull();
	expect(labOverviewToReopen(fakeWindow())).toBeNull();
});

it('remembers only in the installed app, and tolerates unavailable storage', () => {
	const tab = fakeWindow({ standalone: false });
	rememberLabOverview(tab, 'room6');
	expect(tab.localStorage.getItem(LAST_PAGE_KEY)).toBeNull();
	const broken = { ...fakeWindow(), location: new URL('https://example.test/'), navigator: {}, matchMedia: () => ({ matches: true }), get localStorage(): Storage { throw new Error('blocked'); } } as unknown as Window;
	expect(() => { rememberLabOverview(broken, 'room6'); forgetLabOverview(broken); }).not.toThrow();
	expect(labOverviewToReopen(broken)).toBeNull();
});

it('opens the page once it has loaded', async () => {
	const win = fakeWindow({ stored: 'room12' }), open = vi.fn(), settled = vi.fn();
	reopenLabOverview(win, '/insights', { preload: async () => true, open, settled });
	await flush();
	expect(open).toHaveBeenCalledExactlyOnceWith('/insights');
	expect(settled).toHaveBeenCalledOnce();
});

it.each(['pointerdown', 'keydown', 'input', 'click'])('never leaves a form once someone has started using it (%s)', async type => {
	const win = fakeWindow({ stored: 'room12' }), open = vi.fn(), settled = vi.fn();
	let finish!: (ok: boolean) => void;
	reopenLabOverview(win, '/insights', { preload: () => new Promise(resolve => { finish = resolve; }), open, settled });
	win.dispatchEvent(new Event(type));
	expect(settled).toHaveBeenCalledOnce();
	finish(true);
	await flush();
	expect(open).not.toHaveBeenCalled();
	// The recording form is now the last page used.
	expect(labOverviewToReopen(win)).toBeNull();
});

it.each([['failed', async () => false], ['rejected', async () => { throw new Error('offline'); }]])('stays on the recording form when loading %s, and tries again next launch', async (_, preload) => {
	const win = fakeWindow({ stored: 'room6' }), open = vi.fn(), settled = vi.fn();
	reopenLabOverview(win, '/insights?room=room6', { preload, open, settled });
	await flush();
	expect(open).not.toHaveBeenCalled();
	expect(settled).toHaveBeenCalledOnce();
	expect(labOverviewToReopen(win)).toBe('/insights?room=room6');
	win.dispatchEvent(new Event('pointerdown'));
	expect(labOverviewToReopen(win)).toBeNull();
});

it('gives up on a slow connection, and on teardown', async () => {
	for (const stop of [async () => { await vi.advanceTimersByTimeAsync(REOPEN_TIMEOUT_MS); }, async (cancel: () => void) => cancel()]) {
		const win = fakeWindow({ stored: 'room12' }), open = vi.fn();
		let finish!: (ok: boolean) => void;
		const cancel = reopenLabOverview(win, '/insights', { preload: () => new Promise(resolve => { finish = resolve; }), open, settled: () => {} });
		await stop(cancel);
		finish(true);
		await flush();
		expect(open).not.toHaveBeenCalled();
		expect(labOverviewToReopen(win)).toBe('/insights');
	}
});

it('preserves the installed room when leaving a browser tab, but clears it on sign-out', () => {
	const tab = fakeWindow({ standalone: false, stored: 'room6' });
	forgetLabOverview(tab);
	expect(tab.localStorage.getItem(LAST_PAGE_KEY)).toBe('room6');
	forgetLabOverview(tab, 'signedOut');
	expect(tab.localStorage.getItem(LAST_PAGE_KEY)).toBeNull();
});

it('only reopens a working overview or its sign-in page, even when Sheets errors return HTTP 200', () => {
	const result = { type: 'loaded', status: 200 };
	for (const state of ['readFailed', 'sourceUnconfigured', 'unconfigured']) {
		expect(overviewReady({ ...result, data: { state } })).toBe(false);
	}
	for (const state of ['loaded', 'signedOut']) {
		expect(overviewReady({ ...result, data: { state } })).toBe(true);
	}
	expect(overviewReady({ type: 'error', status: 500 })).toBe(false);
});

import { describe, expect, it, vi } from 'vitest';
import type { sheets_v4 } from 'googleapis';
import { createOAuthState, createSession, getAdminConfig, googleAuthUrl, parseAdminEmails, readOAuthState, readSession, safeReturnTo, SESSION_SECONDS } from '../src/lib/server/adminAuth';
import {
	buildOverview, countAttentionFlags, feedColumns, missingDailyChecks, missingRoom6DailyChecks, normaliseDate,
	readMasterSheet, readTabIds, summariseConcerns, summariseEggActivity, summariseFeeding, summarisePalpation,
	summariseRoom6Ammonia, summariseRoom6Eggs, summariseRoom6Lss, summariseRoom6WaterQuality, summariseWaterQuality
} from '../src/lib/server/insights';
import {
	formatFeedsRow, formatLSSRow, formatRoom6AmmoniaRow, formatRoom6EggsRow, formatRoom6LssRow,
	formatRoom6WaterQualityRow, formatTanksEggsRow, formatWaterQualityRow
} from '../src/lib/server/rows';
import { createEmptyForms } from '../src/lib/formDefaults';
import { createOfflineCache } from '../src/lib/offlineCache';
import { ROOM6_TABS, tankTaskKey } from '../src/lib/room6Config';
import { ROOM12_TANKS } from '../src/lib/tanksConfig';
import { NOT_MEASURED } from '../src/lib/validation';

const SECRET = 'x'.repeat(40);
const env = { GOOGLE_OAUTH_CLIENT_ID: 'client.apps.googleusercontent.com', GOOGLE_OAUTH_CLIENT_SECRET: 'secret', AUTH_SECRET: SECRET, INSIGHTS_ADMIN_EMAILS: 'JodieRummer@gmail.com, emily@example.org' };

describe('administrator sign-in', () => {
	it('is off unless fully configured with a long secret and at least one admin', () => {
		expect(getAdminConfig(env)?.admins).toEqual(new Set(['jodierummer@gmail.com', 'emily@example.org']));
		expect(getAdminConfig({ ...env, AUTH_SECRET: 'short' })).toBeNull();
		expect(getAdminConfig({ ...env, INSIGHTS_ADMIN_EMAILS: '' })).toBeNull();
		expect(getAdminConfig({ ...env, GOOGLE_OAUTH_CLIENT_SECRET: '' })).toBeNull();
		expect(parseAdminEmails('a@b.co; not-an-email\nc@d.org')).toEqual(new Set(['a@b.co', 'c@d.org']));
	});

	it('accepts only signed, unexpired sessions for emails still on the allowlist', () => {
		const config = getAdminConfig(env)!;
		const now = Date.parse('2026-11-09T00:00:00Z');
		const cookie = createSession('JodieRummer@gmail.com', 'Jodie', SECRET, now);
		expect(readSession(cookie, config, now)?.email).toBe('jodierummer@gmail.com');
		expect(readSession(cookie, config, now + SESSION_SECONDS * 1000 + 1)).toBeNull();
		expect(readSession(cookie.replace(/.$/, c => (c === 'A' ? 'B' : 'A')), config, now)).toBeNull();
		expect(readSession(createSession('jodierummer@gmail.com', 'J', 'y'.repeat(40), now), config, now)).toBeNull();
		const revoked = getAdminConfig({ ...env, INSIGHTS_ADMIN_EMAILS: 'emily@example.org' });
		expect(readSession(cookie, revoked, now)).toBeNull();
		expect(readSession(cookie, null, now)).toBeNull();
	});

	it('binds the OAuth callback to the state cookie and uses PKCE', () => {
		const config = getAdminConfig(env)!;
		const { cookie, state, challenge } = createOAuthState(SECRET, '/insights');
		expect(readOAuthState(cookie, state, SECRET)?.verifier).toBeTruthy();
		expect(readOAuthState(cookie, 'other-state', SECRET)).toBeNull();
		expect(readOAuthState(cookie, state, SECRET, Date.now() + 11 * 60 * 1000)).toBeNull();
		// Encrypted: the PKCE verifier is not readable from the cookie, and tampering or a wrong key fails.
		const saved = readOAuthState(cookie, state, SECRET)!;
		expect(cookie).not.toContain(saved.verifier);
		expect(Buffer.from(cookie.split('.')[2], 'base64url').toString('utf8')).not.toContain('verifier');
		expect(readOAuthState(cookie.slice(0, -2) + (cookie.endsWith('A') ? 'BB' : 'AA'), state, SECRET)).toBeNull();
		expect(readOAuthState(cookie, state, 'z'.repeat(40))).toBeNull();
		const url = new URL(googleAuthUrl(config, 'https://husbandry.rummerlab.com/auth/google/callback', state, challenge));
		expect(url.searchParams.get('code_challenge_method')).toBe('S256');
		expect(url.searchParams.get('scope')).toBe('openid email profile');
	});

	it('never redirects off-site after sign-in', () => {
		expect(safeReturnTo('/insights')).toBe('/insights');
		for (const bad of ['https://evil.example', '//evil.example', '/\\evil', '', null]) expect(safeReturnTo(bad)).toBe('/insights');
	});
});

// Build sheet rows with the app's own formatters so the overview reads exactly what the app writes.
const forms = (date: string) => createEmptyForms(date, 'TT');
function wqRow(date: string, values: Record<string, string>) {
	return formatWaterQualityRow({ ...forms(date).waterQuality, tempA: '27', tempB: '27.2', pHA: '8.1', pHB: '8.2', salinityA: '35', salinityB: '35', doA: '95', doB: '96', ...values }).map(String);
}

describe('lab overview summaries', () => {
	const today = '2026-11-09';

	it('reads app and Australian sheet dates', () => {
		expect(normaliseDate('2026-11-09')).toBe('2026-11-09');
		expect(normaliseDate('9/11/2026')).toBe('2026-11-09');
		expect(normaliseDate('Monday')).toBeNull();
	});

	it('summarises recent water quality and flags out-of-range readings', () => {
		const rows = [wqRow('2026-11-09', { tempA: '31' }), wqRow('2026-11-08', { isWeeklyCheck: true as unknown as string, alkA: '120', alkB: '118', weeklypHA: '8.2', weeklypHB: '8.2', nh3A: '0.25', nh3B: '0', no2A: '0', no2B: '0', no3A: '10', no3B: '12', po4A: '0.5', po4B: '0.4' }), wqRow('2026-10-01', {})];
		const wq = summariseWaterQuality(rows, today);
		expect(wq.map(d => d.date)).toEqual(['2026-11-09', '2026-11-08']);
		expect(wq[0].readings.tempA).toMatchObject({ value: 31, flagged: true });
		expect(wq[0].readings.tempB.flagged).toBe(false);
		expect(wq[1].weekly).toBe(true);
		expect(wq[1].readings.nh3A.flagged).toBe(true);
		expect(wq[1].readings.doA.value).toBe(95);
	});

	it('reports each female’s latest palpation and when she last held eggs', () => {
		const row = (date: string, values: Record<string, string>) => formatTanksEggsRow({ ...forms(date).tanksEggs, ...values }).map(String);
		const rows = [row('2026-11-01', { palpationHO103: 'L' }), row('2026-11-09', { palpationHO103: '0', palpationHO117: 'B' }), row('2026-11-05', { palpationHO103: 'R' })];
		const p = summarisePalpation(rows);
		expect(p.find(f => f.female === 'HO103')).toMatchObject({ latest: '0', latestDate: '2026-11-09', lastEggsDate: '2026-11-05', lastEggs: 'R' });
		expect(p.find(f => f.female === 'HO117')).toMatchObject({ latest: 'B', lastEggsDate: '2026-11-09' });
	});

	it('lists egg activity, moves and LSS concerns, and finds days missing a daily check', () => {
		const te = (date: string, values: Record<string, string>) => formatTanksEggsRow({ ...forms(date).tanksEggs, ...values }).map(String);
		const eggs = summariseEggActivity([te('2026-11-09', { newEggs: '2', newEggTag: 'E12' }), te('2026-11-08', {}), te('2026-11-07', { moveDescription: 'Pup', moveFrom: 'T1', moveTo: 'T3', moveQty: '1' })], today);
		expect(eggs.map(e => e.date)).toEqual(['2026-11-09', '2026-11-07']);
		expect(eggs[1].move).toBe('Pup from T1 to T3 ×1');
		const lss = (date: string, values: Record<string, string>) => formatLSSRow({ ...forms(date).lss, ...values }).map(String);
		const concerns = summariseConcerns([lss('2026-11-09', { animalsChecked: 'N', concerns: 'HO105 lethargic' }), lss('2026-11-08', { animalsChecked: 'Y' })], today);
		expect(concerns).toEqual([{ date: '2026-11-09', initials: 'TT', animalsNormal: 'N', text: 'HO105 lethargic', notes: '' }]);
		expect(missingDailyChecks([lss('2026-11-09', {}), lss('2026-11-07', {})], today, 3)).toEqual(['2026-11-08']);
	});

	it('finds every tank’s fed and uneaten columns from the real Feeds layout', () => {
		const cols = feedColumns();
		expect(cols).toHaveLength(15);
		expect(cols.map(c => c.id)).not.toContain('historic_tank6_green_lid');
		expect(cols.map(c => c.id)).not.toContain('historic_tank7');
		for (const c of cols) { expect(c.fed).toBeGreaterThan(1); expect(c.uneaten).toBeGreaterThan(c.fed); }
		expect(new Set(cols.flatMap(c => [c.fed, c.uneaten])).size).toBe(cols.length * 2);
	});

	it('flags tanks that ate nothing on two or more recent days', () => {
		const feed = (date: string, fed: string, uneaten: string) => formatFeedsRow({ date, initials: 'TT', notes: '', tanks: Object.fromEntries(ROOM12_TANKS.map(t => [t.id, { amountFed: t.id === 'tank1' ? fed : '10', meds: {}, uneatenGrams: t.id === 'tank1' ? uneaten : '2' }])) }).map(String);
		const feeding = summariseFeeding([feed('2026-11-09', '10', '10'), feed('2026-11-08', '0', '0'), feed('2026-11-07', '10', '4')], today);
		const tank1 = feeding.find(t => t.id === 'tank1')!;
		expect(tank1.days.map(d => d.eaten)).toEqual([0, 0, 6]);
		expect(tank1.flagged).toBe(true);
		expect(feeding.find(t => t.id !== 'tank1')!.flagged).toBe(false);
		expect(feeding).toHaveLength(15);
		expect(feeding.map(t => t.name)).not.toContain('Historic Tank 6 (Green Lid)');
		expect(feeding.map(t => t.name)).not.toContain('Historic Tank 7');
	});

	it('builds a full overview from an empty sheet without errors', () => {
		const o = buildOverview({ lss: [], tanksEggs: [], feeds: [], waterQuality: [] }, today);
		expect(o.missingDailyChecks).toHaveLength(14);
		expect(o.waterQuality).toEqual([]);
		expect(o.room6.missingDailyChecks).toHaveLength(14);
		expect(o.room6.waterQuality).toEqual([]);
	});

	it('summarises Room 6 water quality, flags excursions, and keeps Not measured unflagged', () => {
		const r6Wq = (date: string, values: Record<string, string>) => formatRoom6WaterQualityRow({
			...forms(date).room6WaterQuality,
			temp: '26.5', salinity: '35', pH: NOT_MEASURED, dissolvedOxygen: '90',
			...values
		}).map(String);
		const rows = [
			r6Wq('2026-11-09', { temp: '31', nh3: '0.25', no3: '15' }),
			r6Wq('2026-11-08', {}),
			r6Wq('2026-10-01', { temp: '20' })
		];
		const wq = summariseRoom6WaterQuality(rows, today);
		expect(wq.map(d => d.date)).toEqual(['2026-11-09', '2026-11-08']);
		expect(wq[0].weekly).toBe(true);
		expect(wq[0].readings.temp).toMatchObject({ value: 31, flagged: true });
		expect(wq[0].readings.nh3).toMatchObject({ value: 0.25, flagged: true });
		expect(wq[0].readings.pH).toMatchObject({ value: null, raw: '', flagged: false });
		expect(wq[1].weekly).toBe(false);
		expect(wq[1].readings.salinity.flagged).toBe(false);
	});

	it('sorts Room 6 ammonia + nitrite spot checks newest first and flags non-zero values', () => {
		const r6Nh3 = (date: string, time: string, ammonia: string, nitrite: string, notes = '') =>
			formatRoom6AmmoniaRow({ ...forms(date).room6Ammonia, time, ammonia, nitrite, notes }).map(String);
		const checks = summariseRoom6Ammonia([
			r6Nh3('2026-11-08', '18:00', '0', '0'),
			r6Nh3('2026-11-09', '07:00', '0', '0'),
			r6Nh3('2026-11-09', '14:30', '0.25', '0.1', 'Retest in 2 h')
		], today);
		expect(checks.map(c => `${c.date} ${c.time}`)).toEqual(['2026-11-09 14:30', '2026-11-09 07:00', '2026-11-08 18:00']);
		expect(checks[0].ammonia.flagged).toBe(true);
		expect(checks[0].nitrite.flagged).toBe(true);
		expect(checks[0].notes).toBe('Retest in 2 h');
		expect(checks[1].ammonia.flagged).toBe(false);
		expect(checks[1].nitrite.flagged).toBe(false);
	});

	it('summarises Room 6 LSS maintenance, flags flow problems, and tracks missing days', () => {
		const r6Lss = (date: string, values: Record<string, string>) => formatRoom6LssRow({
			...forms(date).room6Lss,
			sumpWaterChange: '50%',
			sumpTopUp: 'Fresh',
			biofilterFlowAir: 'Y',
			biofilterFlowWater: 'Y',
			tankFlowAir: 'Y',
			tankFlowWater: 'Y',
			...values
		}).map(String);
		const lss = summariseRoom6Lss([
			r6Lss('2026-11-09', { tankFlowWater: 'N', notes: 'Pump blocked, cleared', sumpVac: 'Y', [tankTaskKey('1', 'siphon')]: 'Y', [tankTaskKey('8', 'scrubWalls')]: 'Y' }),
			r6Lss('2026-11-07', { sumpWaterChange: 'None', sumpTopUp: 'None' })
		], today);
		expect(lss[0].flowProblems).toEqual(['Tank water flow']);
		expect(lss[0].maintenance).toEqual(['Sump 50% change', 'Top up (Fresh)', 'Sump vac', 'Tanks cleaned: 1, 8']);
		expect(lss[1].flowProblems).toEqual([]);
		expect(lss[1].maintenance).toEqual([]);
		expect(missingRoom6DailyChecks([r6Lss('2026-11-09', {}), r6Lss('2026-11-07', {})], today, 3)).toEqual(['2026-11-08']);

		const withoutLssTab = buildOverview({ lss: [], tanksEggs: [], feeds: [], waterQuality: [], room6MissingTabs: [ROOM6_TABS.room6Lss] }, today);
		expect(withoutLssTab.room6.missingDailyChecks).toEqual([]);
	});

	it('lists Room 6 egg checks, flags unviable eggs, and skips blank rows', () => {
		const r6Eggs = (date: string, values: Record<string, string>) => formatRoom6EggsRow({
			...forms(date).room6Eggs,
			candling: 'N', windCount: '0', newCount: '0', embryoCount: '0', deadCount: '0',
			...values
		}).map(String);
		const eggs = summariseRoom6Eggs([
			r6Eggs('2026-11-09', { candling: 'Y', deadCount: '1', deadIds: 'HO080' }),
			r6Eggs('2026-11-08', {}),
			r6Eggs('2026-11-07', { newCount: '2', newIds: 'AM013 + HO079' })
		], today);
		expect(eggs.map(e => e.date)).toEqual(['2026-11-09', '2026-11-07']);
		expect(eggs[0].hasDeadEggs).toBe(true);
		expect(eggs[0].deadCount).toBe(1);
		expect(eggs[0].deadIds).toBe('HO080');
		expect(eggs[1].hasDeadEggs).toBe(false);
		expect(eggs[1].newCount).toBe(2);
	});

	it('counts attention flags separately for Room 12 and Room 6', () => {
		const r6LssRow = formatRoom6LssRow({ ...forms(today).room6Lss, biofilterFlowAir: 'N', notes: 'Airline detached' }).map(String);
		const r6EggRow = formatRoom6EggsRow({ ...forms(today).room6Eggs, candling: 'Y', windCount: '0', newCount: '0', embryoCount: '0', deadCount: '1', deadIds: 'HO080' }).map(String);
		const r6Nh3Row = formatRoom6AmmoniaRow({ ...forms(today).room6Ammonia, time: '09:00', ammonia: '0.25', nitrite: '0' }).map(String);
		const r6WqRow = formatRoom6WaterQualityRow({ ...forms(today).room6WaterQuality, temp: '31', salinity: '35', pH: '8.1', dissolvedOxygen: '90', alk: NOT_MEASURED, weeklypH: NOT_MEASURED, nh3: NOT_MEASURED, no2: NOT_MEASURED, no3: NOT_MEASURED, po4: NOT_MEASURED }).map(String);

		const overview = buildOverview({
			lss: [],
			tanksEggs: [],
			feeds: [],
			waterQuality: [wqRow(today, { tempA: '31' })],
			room6Lss: [r6LssRow],
			room6Eggs: [r6EggRow],
			room6Ammonia: [r6Nh3Row],
			room6WaterQuality: [r6WqRow]
		}, today);
		const counts = countAttentionFlags(overview);
		expect(counts.room12).toEqual({ bad: 1, warn: 1, total: 2 });
		// Room 6: 1 missing-days group + 1 flow problem + 1 unviable egg = 3 bad; 1 WQ day + 1 ammonia check = 2 warn.
		expect(counts.room6).toEqual({ bad: 3, warn: 2, total: 5 });
	});

	it('reads Room 6 tabs when present and records missing Room 6 tabs without failing Room 12', async () => {
		const allTitles = ['LSS Checks', 'Tanks + Eggs', 'Feeds', 'Water Quality', ...Object.values(ROOM6_TABS)];
		const partialTitles = ['LSS Checks', 'Tanks + Eggs', 'Feeds', 'Water Quality', ROOM6_TABS.room6Ammonia];
		const sheetsClient = (titles: string[]) => {
			const batchGet = vi.fn(async ({ ranges }: { ranges: string[] }) => ({
				data: { valueRanges: ranges.map(r => ({ values: [[r]] })) }
			}));
			const get = vi.fn(async () => ({
				data: { sheets: titles.map((title, sheetId) => ({ properties: { title, sheetId } })) }
			}));
			return { client: { spreadsheets: { get, values: { batchGet } } } as unknown as sheets_v4.Sheets, batchGet };
		};

		const full = sheetsClient(allTitles);
		const fullTabs = await readTabIds(full.client, 'sheet');
		expect(fullTabs.map(t => t.title)).toEqual(allTitles);
		const fullData = await readMasterSheet(full.client, 'sheet', fullTabs.map(t => t.title));
		expect(fullData.room6MissingTabs).toEqual([]);
		expect(full.batchGet.mock.calls[0][0].ranges).toHaveLength(8);

		const partial = sheetsClient(partialTitles);
		const partialTabs = await readTabIds(partial.client, 'sheet');
		const partialData = await readMasterSheet(partial.client, 'sheet', partialTabs.map(t => t.title));
		expect(partialData.room6MissingTabs).toEqual([ROOM6_TABS.room6Eggs, ROOM6_TABS.room6WaterQuality, ROOM6_TABS.room6Lss]);
		expect(partialData.room6Eggs).toEqual([]);
		expect(partialData.room6Ammonia).toHaveLength(1);
		expect(partial.batchGet.mock.calls[0][0].ranges).toHaveLength(5);
	});
});

it('never serves the Lab Overview or sign-in from the offline cache', () => {
	const cache = createOfflineCache({} as CacheStorage, fetch, 'https://husbandry.rummerlab.com', 'v1', []);
	const nav = (path: string) => ({ method: 'GET', mode: 'navigate', url: `https://husbandry.rummerlab.com${path}` }) as Request;
	expect(cache.handles(nav('/insights'))).toBe(false);
	expect(cache.handles(nav('/auth/google/callback?code=x'))).toBe(false);
	expect(cache.handles(nav('/'))).toBe(true);
});

it('builds a Looker Studio create link with one data source per tab', async () => {
	const { lookerStudioCreateUrl } = await import('../src/lib/server/insights');
	const url = new URL(lookerStudioCreateUrl('SHEET', [{ title: 'Water Quality', sheetId: 7 }, { title: 'Feeds', sheetId: 9 }]));
	expect(url.origin + url.pathname).toBe('https://lookerstudio.google.com/reporting/create');
	expect(url.searchParams.get('ds.ds0.worksheetId')).toBe('7');
	expect(url.searchParams.get('ds.ds1.datasourceName')).toBe('Feeds');
	expect(url.searchParams.get('ds.ds1.spreadsheetId')).toBe('SHEET');
});

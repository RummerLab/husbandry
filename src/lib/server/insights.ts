import type { sheets_v4 } from 'googleapis';
import { ROOM6_CLEAN_TASKS, ROOM6_HEADERS, ROOM6_LSS_TANKS, ROOM6_TABS } from '../room6Config';
import { ROOM12_TANKS } from '../tanksConfig';
import { formatFeedsRow } from './rows';
import { FEEDING_FLAG_DAYS, FEMALES, LOW_INTAKE_GRAMS, OVERVIEW_DAYS, outOfRange, WATER_QUALITY_RANGES } from '../insightsConfig';

/**
 * Lab Overview (#66, #149): read-only summaries of the master sheet for allowlisted administrators.
 * Pure functions take raw sheet rows (header row removed) so they can be tested without Google.
 */
export type Row = string[];
export interface SheetData {
	lss: Row[];
	tanksEggs: Row[];
	feeds: Row[];
	waterQuality: Row[];
	room6Eggs?: Row[];
	room6WaterQuality?: Row[];
	room6Lss?: Row[];
	room6Ammonia?: Row[];
	room6MissingTabs?: string[];
}

const ROOM12_TABS = { lss: 'LSS Checks', tanksEggs: 'Tanks + Eggs', feeds: 'Feeds', waterQuality: 'Water Quality' } as const;

/** Accept app dates (YYYY-MM-DD) and Australian sheet dates (D/M/YYYY). */
export function normaliseDate(value: string | undefined): string | null {
	const v = (value || '').trim();
	let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
	if (m) return v;
	m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
	if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
	return null;
}
const num = (value: string | undefined): number | null => {
	const v = (value || '').trim();
	return /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : null;
};
export function daysBefore(today: string, days: number): string {
	const d = new Date(`${today}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() - days);
	return d.toISOString().slice(0, 10);
}
/** Rows with a parseable date inside the window (inclusive), newest first. */
function recent(rows: Row[], today: string, days: number): { date: string; row: Row }[] {
	const from = daysBefore(today, days - 1);
	return rows
		.map(row => ({ date: normaliseDate(row[0]), row }))
		.filter((r): r is { date: string; row: Row } => !!r.date && r.date >= from && r.date <= today)
		.sort((a, b) => b.date.localeCompare(a.date));
}

// ---------- Water quality ----------
export interface WaterReading { value: number | null; raw: string; flagged: boolean }
export interface WaterQualityDay { date: string; initials: string; weekly: boolean; readings: Record<string, WaterReading>; notes: string }
const WQ_COLUMNS: Record<string, number> = {
	tempA: 2, tempB: 3, pHA: 4, pHB: 5, salinityA: 6, salinityB: 7, doA: 8, doB: 9,
	alkA: 10, alkB: 11, weeklypHA: 12, weeklypHB: 13, nh3A: 14, nh3B: 15, no2A: 16, no2B: 17, no3A: 18, no3B: 19, po4A: 20, po4B: 21
};
const rangeKey = (field: string) => (field.startsWith('weeklypH') ? 'pH' : field.slice(0, -1));

export function summariseWaterQuality(rows: Row[], today: string, days = OVERVIEW_DAYS): WaterQualityDay[] {
	return recent(rows, today, days).map(({ date, row }) => {
		const readings: Record<string, WaterReading> = {};
		for (const [field, col] of Object.entries(WQ_COLUMNS)) {
			const raw = (row[col] || '').trim();
			const value = num(raw);
			readings[field] = { value, raw, flagged: outOfRange(value, WATER_QUALITY_RANGES[rangeKey(field)]) };
		}
		return { date, initials: row[1] || '', weekly: Object.keys(WQ_COLUMNS).slice(8).some(f => readings[f].raw !== ''), readings, notes: row[22] || '' };
	});
}

// ---------- Palpation ----------
export interface PalpationStatus { female: string; latest: string; latestDate: string; lastEggsDate: string | null; lastEggs: string }
export function summarisePalpation(rows: Row[]): PalpationStatus[] {
	const dated = rows.map(row => ({ date: normaliseDate(row[0]), row })).filter((r): r is { date: string; row: Row } => !!r.date).sort((a, b) => b.date.localeCompare(a.date));
	return FEMALES.map((female, i) => {
		const col = 2 + i;
		const withValue = dated.filter(r => (r.row[col] || '').trim() !== '');
		const latest = withValue[0];
		const eggs = withValue.find(r => ['L', 'R', 'B'].includes((r.row[col] || '').trim().toUpperCase()));
		return { female, latest: latest ? latest.row[col].trim() : '', latestDate: latest?.date || '', lastEggsDate: eggs?.date || null, lastEggs: eggs ? eggs.row[col].trim() : '' };
	});
}

// ---------- Eggs, moves and concerns ----------
export interface EggActivity { date: string; initials: string; newEggs: string; newEggTag: string; windEggs: string; embryos: string; candling: string; deadEggTag: string; move: string; notes: string }
export function summariseEggActivity(rows: Row[], today: string, days = OVERVIEW_DAYS): EggActivity[] {
	const nonZero = (v: string | undefined) => !!v && v.trim() !== '' && v.trim() !== '0';
	return recent(rows, today, days)
		.map(({ date, row }) => ({
			date, initials: row[1] || '', windEggs: row[7] || '', newEggs: row[8] || '', newEggTag: row[9] || '', embryos: row[10] || '', candling: row[11] || '', deadEggTag: row[12] || '',
			move: [row[17], row[18] && `from ${row[18]}`, row[19] && `to ${row[19]}`, row[20] && `×${row[20]}`].filter(Boolean).join(' '),
			notes: row[16] || ''
		}))
		.filter(a => nonZero(a.newEggs) || nonZero(a.windEggs) || nonZero(a.deadEggTag) || a.embryos === 'Y' || a.candling === 'Y' || a.move !== '' || a.notes.trim() !== '');
}

export interface Concern { date: string; initials: string; animalsNormal: 'Y' | 'N' | ''; text: string; notes: string }
export function summariseConcerns(rows: Row[], today: string, days = OVERVIEW_DAYS): Concern[] {
	return recent(rows, today, days).map(({ date, row }) => {
		const col20 = (row[19] || '').trim();
		const m = /^All animals sighted & normal: ([YN])\.?\s*(.*)$/s.exec(col20);
		return { date, initials: [row[1], row[2]].filter(Boolean).join(' / '), animalsNormal: (m ? m[1] : '') as 'Y' | 'N' | '', text: m ? m[2] : col20, notes: (row[20] || '').trim() };
	}).filter(c => c.animalsNormal === 'N' || c.text !== '' || c.notes !== '');
}

/**
 * Dates in the window with no daily welfare check: the ethics approval requires a check every day.
 * Only rows with AM initials count; a PM-only LSS row (blank Col 2) carries no welfare check.
 */
export function missingDailyChecks(rows: Row[], today: string, days = OVERVIEW_DAYS): string[] {
	const present = new Set(rows.filter(row => (row[1] || '').trim()).map(row => normaliseDate(row[0])).filter(Boolean));
	return Array.from({ length: days }, (_, i) => daysBefore(today, i)).filter(date => !present.has(date));
}

// ---------- Feeding ----------
/** Column of each tank's fed amount and uneaten grams, derived from the real row formatter. */
export function feedColumns(): { id: string; name: string; fed: number; uneaten: number }[] {
	const tanks = Object.fromEntries(ROOM12_TANKS.map(t => [t.id, { amountFed: `FED:${t.id}`, meds: {}, uneatenGrams: `UNEATEN:${t.id}` }]));
	const row = formatFeedsRow({ date: 'D', initials: 'I', tanks, notes: 'N' });
	return ROOM12_TANKS.map(t => ({ id: t.id, name: t.name, fed: row.indexOf(`FED:${t.id}`), uneaten: row.indexOf(`UNEATEN:${t.id}`) }));
}

export interface TankFeeding { id: string; name: string; days: { date: string; fed: number | null; uneaten: number | null; eaten: number | null }[]; lowIntakeDays: number; flagged: boolean }
export function summariseFeeding(rows: Row[], today: string, days = 7): TankFeeding[] {
	const window = recent(rows, today, days);
	return feedColumns().map(tank => {
		const perDay = window.map(({ date, row }) => {
			const fed = num(row[tank.fed]);
			const uneaten = num(row[tank.uneaten]);
			return { date, fed, uneaten, eaten: fed === null ? null : Math.max(0, fed - (uneaten ?? 0)) };
		});
		const lowIntakeDays = perDay.filter(d => d.eaten !== null && d.eaten <= LOW_INTAKE_GRAMS).length;
		return { id: tank.id, name: tank.name, days: perDay, lowIntakeDays, flagged: lowIntakeDays >= FEEDING_FLAG_DAYS };
	});
}

// ---------- Room 6 (#149) ----------
const readMetric = (rawValue: string | undefined, rangeKeyName?: string): WaterReading => {
	const raw = (rawValue || '').trim();
	const value = num(raw);
	return { value, raw, flagged: rangeKeyName ? outOfRange(value, WATER_QUALITY_RANGES[rangeKeyName]) : false };
};

export interface Room6WaterQualityDay { date: string; initials: string; weekly: boolean; readings: Record<string, WaterReading>; notes: string }
const R6_WQ_HEADERS = ROOM6_HEADERS.room6WaterQuality;
const R6_WQ_FIELDS: { key: string; col: number; range?: string }[] = [
	{ key: 'temp', col: R6_WQ_HEADERS.indexOf('Temp (°C)'), range: 'temp' },
	{ key: 'pH', col: R6_WQ_HEADERS.indexOf('pH'), range: 'pH' },
	{ key: 'salinity', col: R6_WQ_HEADERS.indexOf('Salinity (ppt)'), range: 'salinity' },
	{ key: 'do', col: R6_WQ_HEADERS.indexOf('DO%'), range: 'do' },
	{ key: 'alk', col: R6_WQ_HEADERS.indexOf('Alk (dKH)') },
	{ key: 'weeklypH', col: R6_WQ_HEADERS.indexOf('pH (weekly)'), range: 'pH' },
	{ key: 'nh3', col: R6_WQ_HEADERS.indexOf('NH3 (ppm)'), range: 'nh3' },
	{ key: 'no2', col: R6_WQ_HEADERS.indexOf('NO2 (ppm)'), range: 'no2' },
	{ key: 'no3', col: R6_WQ_HEADERS.indexOf('NO3 (ppm)'), range: 'no3' },
	{ key: 'po4', col: R6_WQ_HEADERS.indexOf('PO4 (ppm)'), range: 'po4' }
];
const R6_WQ_WEEKLY_KEYS = ['alk', 'weeklypH', 'nh3', 'no2', 'no3', 'po4'];

export function summariseRoom6WaterQuality(rows: Row[], today: string, days = OVERVIEW_DAYS): Room6WaterQualityDay[] {
	const initialsCol = R6_WQ_HEADERS.indexOf('Initials');
	const notesCol = R6_WQ_HEADERS.indexOf('Notes');
	return recent(rows, today, days).map(({ date, row }) => {
		const readings: Record<string, WaterReading> = {};
		for (const field of R6_WQ_FIELDS) {
			readings[field.key] = readMetric(row[field.col], field.range);
		}
		return {
			date,
			initials: (row[initialsCol] || '').trim(),
			weekly: R6_WQ_WEEKLY_KEYS.some(key => readings[key].raw !== ''),
			readings,
			notes: (row[notesCol] || '').trim()
		};
	});
}

export interface Room6AmmoniaCheck { date: string; time: string; initials: string; ammonia: WaterReading; nitrite: WaterReading; notes: string }
const R6_AMMONIA_HEADERS = ROOM6_HEADERS.room6Ammonia;

export function summariseRoom6Ammonia(rows: Row[], today: string, days = OVERVIEW_DAYS): Room6AmmoniaCheck[] {
	const timeCol = R6_AMMONIA_HEADERS.indexOf('Time');
	const initialsCol = R6_AMMONIA_HEADERS.indexOf('Initials');
	const nh3Col = R6_AMMONIA_HEADERS.indexOf('Ammonia (ppm)');
	const no2Col = R6_AMMONIA_HEADERS.indexOf('Nitrite (ppm)');
	const notesCol = R6_AMMONIA_HEADERS.indexOf('Notes');
	return recent(rows, today, days)
		.map(({ date, row }) => ({
			date,
			time: (row[timeCol] || '').trim(),
			initials: (row[initialsCol] || '').trim(),
			ammonia: readMetric(row[nh3Col], 'nh3'),
			nitrite: readMetric(row[no2Col], 'no2'),
			notes: (row[notesCol] || '').trim()
		}))
		.sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time));
}

export interface Room6LssCheck { date: string; initials: string; flowProblems: string[]; maintenance: string[]; notes: string }
const R6_LSS_HEADERS = ROOM6_HEADERS.room6Lss;
const R6_FLOW_CHECKS: { col: number; label: string }[] = [
	{ col: R6_LSS_HEADERS.indexOf('Biofilter Flow: Air'), label: 'Biofilter air flow' },
	{ col: R6_LSS_HEADERS.indexOf('Biofilter Flow: Water'), label: 'Biofilter water flow' },
	{ col: R6_LSS_HEADERS.indexOf('Tank Flow: Air'), label: 'Tank air flow' },
	{ col: R6_LSS_HEADERS.indexOf('Tank Flow: Water'), label: 'Tank water flow' }
];
const R6_LSS_TICKS: { col: number; label: string }[] = [
	{ col: R6_LSS_HEADERS.indexOf('Sump: Vac'), label: 'Sump vac' },
	{ col: R6_LSS_HEADERS.indexOf('Biofilter: Clean'), label: 'Biofilter clean' },
	{ col: R6_LSS_HEADERS.indexOf('Gutters: Vac'), label: 'Gutters vac' },
	{ col: R6_LSS_HEADERS.indexOf('Gutters: Scrub'), label: 'Gutters scrub' }
];

function formatWaterChange(value: string | undefined): string {
	const v = (value || '').trim();
	if (!v || v === '0' || v.toLowerCase() === 'none') return '';
	if (v.endsWith('%')) return v;
	const n = num(v);
	return n !== null && n > 0 && n <= 1 ? `${Math.round(n * 100)}%` : v;
}

export function summariseRoom6Lss(rows: Row[], today: string, days = OVERVIEW_DAYS): Room6LssCheck[] {
	const initialsCol = R6_LSS_HEADERS.indexOf('Initials');
	const waterChangeCol = R6_LSS_HEADERS.indexOf('Sump: Water Change');
	const topUpCol = R6_LSS_HEADERS.indexOf('Sump: Top Up');
	const notesCol = R6_LSS_HEADERS.indexOf('Notes');
	return recent(rows, today, days).map(({ date, row }) => {
		const flowProblems = R6_FLOW_CHECKS
			.filter(flow => (row[flow.col] || '').trim().toUpperCase() === 'N')
			.map(flow => flow.label);
		const maintenance: string[] = [];
		const waterChange = formatWaterChange(row[waterChangeCol]);
		if (waterChange) maintenance.push(`Sump ${waterChange} change`);
		const topUp = (row[topUpCol] || '').trim();
		if (topUp && topUp.toLowerCase() !== 'none') maintenance.push(`Top up (${topUp})`);
		for (const tick of R6_LSS_TICKS) {
			if ((row[tick.col] || '').trim().toUpperCase() === 'Y') maintenance.push(tick.label);
		}
		const tanksCleaned = ROOM6_LSS_TANKS
			.filter(tank => tank.tasks.some(task => {
				const col = R6_LSS_HEADERS.indexOf(`${tank.name}: ${ROOM6_CLEAN_TASKS[task]}`);
				return (row[col] || '').trim().toUpperCase() === 'Y';
			}))
			.map(tank => tank.id);
		if (tanksCleaned.length) maintenance.push(`Tanks cleaned: ${tanksCleaned.join(', ')}`);
		return {
			date,
			initials: (row[initialsCol] || '').trim(),
			flowProblems,
			maintenance,
			notes: (row[notesCol] || '').trim()
		};
	});
}

/** Dates in the window with no Room 6 LSS check (Col 1 = Date, Col 2 = Initials). */
export function missingRoom6DailyChecks(rows: Row[], today: string, days = OVERVIEW_DAYS): string[] {
	return missingDailyChecks(rows, today, days);
}

export interface Room6EggActivity {
	date: string;
	initials: string;
	candling: string;
	windCount: number;
	windIds: string;
	newCount: number;
	newIds: string;
	embryoCount: number;
	embryoIds: string;
	deadCount: number;
	deadIds: string;
	hasDeadEggs: boolean;
	notes: string;
}
const R6_EGG_HEADERS = ROOM6_HEADERS.room6Eggs;
const positiveCount = (value: string | undefined): number => {
	const n = num(value);
	return n !== null && n > 0 ? n : 0;
};
const nonZeroText = (value: string | undefined): boolean => {
	const v = (value || '').trim();
	return v !== '' && v !== '0';
};

export function summariseRoom6Eggs(rows: Row[], today: string, days = OVERVIEW_DAYS): Room6EggActivity[] {
	const initialsCol = R6_EGG_HEADERS.indexOf('Initials');
	const candlingCol = R6_EGG_HEADERS.indexOf('Candling completed');
	const windCountCol = R6_EGG_HEADERS.indexOf('Wind eggs (how many)');
	const windIdsCol = R6_EGG_HEADERS.indexOf('Wind eggs (IDs)');
	const newCountCol = R6_EGG_HEADERS.indexOf('New eggs (how many)');
	const newIdsCol = R6_EGG_HEADERS.indexOf('New eggs (IDs)');
	const embryoCountCol = R6_EGG_HEADERS.indexOf('Embryos developed (how many)');
	const embryoIdsCol = R6_EGG_HEADERS.indexOf('Embryos developed (IDs)');
	const deadCountCol = R6_EGG_HEADERS.indexOf('Unviable eggs (how many)');
	const deadIdsCol = R6_EGG_HEADERS.indexOf('Unviable eggs (IDs)');
	const notesCol = R6_EGG_HEADERS.indexOf('Notes');

	return recent(rows, today, days)
		.map(({ date, row }) => {
			const candling = (row[candlingCol] || '').trim().toUpperCase();
			const windCount = positiveCount(row[windCountCol]);
			const windIds = (row[windIdsCol] || '').trim();
			const newCount = positiveCount(row[newCountCol]);
			const newIds = (row[newIdsCol] || '').trim();
			const embryoCount = positiveCount(row[embryoCountCol]);
			const embryoIds = (row[embryoIdsCol] || '').trim();
			const deadCount = positiveCount(row[deadCountCol]);
			const deadIds = (row[deadIdsCol] || '').trim();
			const hasDeadEggs = deadCount > 0 || nonZeroText(deadIds);
			const notes = (row[notesCol] || '').trim();
			return { date, initials: (row[initialsCol] || '').trim(), candling, windCount, windIds, newCount, newIds, embryoCount, embryoIds, deadCount, deadIds, hasDeadEggs, notes };
		})
		.filter(e =>
			e.candling === 'Y'
			|| e.windCount > 0 || nonZeroText(e.windIds)
			|| e.newCount > 0 || nonZeroText(e.newIds)
			|| e.embryoCount > 0 || nonZeroText(e.embryoIds)
			|| e.hasDeadEggs
			|| e.notes !== ''
		);
}

// ---------- Looker Studio ----------
/** One-click "create report" link (Looker Studio Linking API) with one data source per tab. Admin-only: it contains the sheet ID. */
export function lookerStudioCreateUrl(spreadsheetId: string, tabs: { title: string; sheetId: number }[]): string {
	const params = new URLSearchParams({ 'c.mode': 'edit', 'r.reportName': 'RummerLab Husbandry Insights' });
	tabs.forEach((tab, i) => {
		params.set(`ds.ds${i}.connector`, 'googleSheets');
		params.set(`ds.ds${i}.spreadsheetId`, spreadsheetId);
		params.set(`ds.ds${i}.worksheetId`, String(tab.sheetId));
		params.set(`ds.ds${i}.datasourceName`, tab.title);
	});
	return `https://lookerstudio.google.com/reporting/create?${params}`;
}

// ---------- Reader ----------
type SheetKey = keyof Omit<SheetData, 'room6MissingTabs'>;

export async function readMasterSheet(sheets: sheets_v4.Sheets, spreadsheetId: string, existingTitles?: Iterable<string>): Promise<SheetData> {
	const available = existingTitles ? new Set(existingTitles) : null;
	const requested: { key: SheetKey; title: string }[] = (Object.entries(ROOM12_TABS) as [SheetKey, string][])
		.map(([key, title]) => ({ key, title }));
	const room6MissingTabs: string[] = [];

	for (const [key, title] of Object.entries(ROOM6_TABS) as [SheetKey, string][]) {
		if (available === null || available.has(title)) {
			requested.push({ key, title });
		} else {
			room6MissingTabs.push(title);
		}
	}

	const ranges = requested.map(r => `'${r.title}'!A2:CZ`);
	const result = (await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges, valueRenderOption: 'FORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' })).data.valueRanges || [];
	const data: SheetData = { lss: [], tanksEggs: [], feeds: [], waterQuality: [], room6Eggs: [], room6WaterQuality: [], room6Lss: [], room6Ammonia: [], room6MissingTabs };
	requested.forEach((entry, i) => {
		data[entry.key] = (result[i]?.values || []).map(r => r.map(v => String(v ?? '')));
	});
	return data;
}

export async function readTabIds(sheets: sheets_v4.Sheets, spreadsheetId: string): Promise<{ title: string; sheetId: number }[]> {
	const meta = (await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties(sheetId,title)' })).data;
	const wanted = new Set<string>([...Object.values(ROOM12_TABS), ...Object.values(ROOM6_TABS)]);
	return (meta.sheets || []).map(s => ({ title: s.properties?.title || '', sheetId: s.properties?.sheetId ?? -1 })).filter(t => wanted.has(t.title) && t.sheetId >= 0);
}

export interface AttentionCounts { bad: number; warn: number; total: number }

export interface Room6Overview {
	waterQuality: Room6WaterQualityDay[];
	ammonia: Room6AmmoniaCheck[];
	lss: Room6LssCheck[];
	eggs: Room6EggActivity[];
	missingDailyChecks: string[];
	missingTabs: string[];
	counts: { eggs: number; waterQuality: number; lss: number; ammonia: number };
}

export function countAttentionFlags(overview: {
	missingDailyChecks: string[];
	concerns: Concern[];
	feeding: TankFeeding[];
	waterQuality: WaterQualityDay[];
	room6: Room6Overview;
}): { room12: AttentionCounts; room6: AttentionCounts } {
	const r12Bad = (overview.missingDailyChecks.length > 0 ? 1 : 0) + overview.concerns.filter(c => c.animalsNormal === 'N').length;
	const r12Warn = overview.feeding.filter(t => t.flagged).length + overview.waterQuality.filter(d => Object.values(d.readings).some(r => r.flagged)).length;
	const r6Bad = (overview.room6.missingDailyChecks.length > 0 ? 1 : 0)
		+ overview.room6.lss.filter(l => l.flowProblems.length > 0).length
		+ overview.room6.eggs.filter(e => e.hasDeadEggs).length;
	const r6Warn = overview.room6.waterQuality.filter(d => Object.values(d.readings).some(r => r.flagged)).length
		+ overview.room6.ammonia.filter(a => a.ammonia.flagged || a.nitrite.flagged).length;
	return {
		room12: { bad: r12Bad, warn: r12Warn, total: r12Bad + r12Warn },
		room6: { bad: r6Bad, warn: r6Warn, total: r6Bad + r6Warn }
	};
}

export function buildOverview(data: SheetData, today: string) {
	const missingTabs = data.room6MissingTabs ?? [];
	const room6Eggs = data.room6Eggs ?? [];
	const room6WaterQuality = data.room6WaterQuality ?? [];
	const room6Lss = data.room6Lss ?? [];
	const room6Ammonia = data.room6Ammonia ?? [];
	const room6: Room6Overview = {
		waterQuality: summariseRoom6WaterQuality(room6WaterQuality, today),
		ammonia: summariseRoom6Ammonia(room6Ammonia, today),
		lss: summariseRoom6Lss(room6Lss, today),
		eggs: summariseRoom6Eggs(room6Eggs, today),
		missingDailyChecks: missingTabs.includes(ROOM6_TABS.room6Lss) ? [] : missingRoom6DailyChecks(room6Lss, today),
		missingTabs,
		counts: {
			eggs: room6Eggs.length,
			waterQuality: room6WaterQuality.length,
			lss: room6Lss.length,
			ammonia: room6Ammonia.length
		}
	};
	const base = {
		today,
		days: OVERVIEW_DAYS,
		waterQuality: summariseWaterQuality(data.waterQuality, today),
		palpation: summarisePalpation(data.tanksEggs),
		eggs: summariseEggActivity(data.tanksEggs, today),
		concerns: summariseConcerns(data.lss, today),
		missingDailyChecks: missingDailyChecks(data.lss, today),
		feeding: summariseFeeding(data.feeds, today),
		counts: { lss: data.lss.length, tanksEggs: data.tanksEggs.length, feeds: data.feeds.length, waterQuality: data.waterQuality.length },
		room6
	};
	return { ...base, flags: countAttentionFlags(base) };
}
export type Overview = ReturnType<typeof buildOverview>;

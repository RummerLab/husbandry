import { google } from 'googleapis';
import { pathToFileURL } from 'node:url';
import { planAllRoom6Setup, readTabsSetup } from './setup-room6.mjs';

// Keep in sync with src/lib/server/drivePhotos.ts (a test checks this).
export const PHOTOS_TABS = [
	{ tab: 'Photos', headers: ['Date', 'Shift', 'Initials', 'Concern', 'Photo Link', 'Photo ID', 'Submission ID', 'Client Device ID', 'Photo Taken At (UTC)', 'Server Received At (UTC)'] }
];

/** Concern photos (#161): create the `Photos` tab with the same restartable phases as the Room 6 setup. */
export async function setupPhotosTab(sheets, spreadsheetId, apply = false) {
	const read = () => readTabsSetup(sheets, spreadsheetId, PHOTOS_TABS.map(t => t.tab));
	const initial = planAllRoom6Setup(await read(), PHOTOS_TABS);
	if (!apply) return { state: 'dryRun', operations: initial.length };
	if (!initial.length) return { state: 'complete', operations: 0 };
	await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: initial } });
	const headers = planAllRoom6Setup(await read(), PHOTOS_TABS);
	if (headers.length) await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: headers } });
	if (planAllRoom6Setup(await read(), PHOTOS_TABS).length) throw new Error('Photos setup needs reinspection; rerun dry-run before applying again');
	return { state: 'complete', operations: initial.length + headers.length };
}

async function main() {
	const apply = process.argv.includes('--apply');
	if (process.argv.slice(2).some(arg => arg !== '--apply')) throw new Error('Usage: node --env-file=.env scripts/setup-photos.mjs [--apply]');
	const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
	const key = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
	const spreadsheetId = process.env.GOOGLE_SHEET_ID?.trim();
	if (!email || !key || !spreadsheetId) throw new Error('Service account credentials and GOOGLE_SHEET_ID are required');
	const sheets = google.sheets({ version: 'v4', auth: new google.auth.JWT({ email, key, scopes: ['https://www.googleapis.com/auth/spreadsheets'] }) });
	const result = await setupPhotosTab(sheets, spreadsheetId, apply);
	console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', ...result }, null, 2));
	console.log(apply ? 'Photos tab ready.' : 'No writes performed. Re-run with --apply.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });

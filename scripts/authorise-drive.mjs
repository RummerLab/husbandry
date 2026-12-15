import { google } from 'googleapis';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

/**
 * Concern photos (#161): one-off authorisation of the LAB Google account for photo uploads.
 *
 * Run on a computer with a browser, signed in as the lab Google account:
 *   node --env-file=.env scripts/authorise-drive.mjs
 *
 * It uses the existing Lab Overview OAuth client (GOOGLE_OAUTH_CLIENT_ID / _SECRET), whose
 * authorised redirect URIs must include http://localhost:53682/oauth2callback. It asks only for
 * the `drive.file` scope (files this app creates), creates the "Room 12 Concern Photos" folder
 * unless GOOGLE_DRIVE_PHOTOS_FOLDER_ID is already set, and prints the two values to store in Vercel.
 * The refresh token is a secret: paste it straight into Vercel and never commit or share it.
 */
export const PORT = 53682;
export const REDIRECT_URI = `http://localhost:${PORT}/oauth2callback`;
export const SCOPES = ['https://www.googleapis.com/auth/drive.file'];
export const FOLDER_NAME = 'Room 12 Concern Photos';

function waitForCode(expectedState) {
	return new Promise((resolve, reject) => {
		const server = createServer((req, res) => {
			const url = new URL(req.url || '/', REDIRECT_URI);
			if (url.pathname !== '/oauth2callback') { res.writeHead(404).end(); return; }
			const error = url.searchParams.get('error');
			const code = url.searchParams.get('code');
			const ok = !error && code && url.searchParams.get('state') === expectedState;
			res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8' }).end(ok ? 'Authorised. You can close this tab and return to the terminal.' : 'Authorisation failed. Return to the terminal.');
			server.close();
			if (ok) resolve(code); else reject(new Error(error ? `Google returned: ${error}` : 'Authorisation response did not match this request.'));
		});
		server.listen(PORT, '127.0.0.1');
		server.on('error', reject);
	});
}

async function main() {
	const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
	const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) throw new Error('GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are required (the Lab Overview OAuth client).');
	const oauth = new google.auth.OAuth2(clientId, clientSecret, REDIRECT_URI);
	const state = crypto.randomUUID();
	// prompt=consent guarantees a refresh token even if this account authorised the app before.
	const url = oauth.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES, state });
	console.log('Sign in as the LAB Google account (not a personal one) and approve access:\n');
	console.log(url, '\n');
	const code = await waitForCode(state);
	const { tokens } = await oauth.getToken(code);
	if (!tokens.refresh_token) throw new Error('Google did not return a refresh token. Remove the app from the account\'s third-party access page and run this again.');
	oauth.setCredentials(tokens);
	let folderId = process.env.GOOGLE_DRIVE_PHOTOS_FOLDER_ID?.trim();
	if (!folderId) {
		// drive.file can only upload into folders this app created, so the script creates it.
		const drive = google.drive({ version: 'v3', auth: oauth });
		const folder = await drive.files.create({ requestBody: { name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }, fields: 'id,webViewLink' });
		folderId = folder.data.id;
		console.log(`Created Drive folder "${FOLDER_NAME}": ${folder.data.webViewLink}`);
		console.log('Share it (Viewer) with the people who can see the master sheet. Keep it private otherwise.\n');
	}
	console.log('Add these to Vercel (Production) environment variables:\n');
	console.log(`GOOGLE_DRIVE_PHOTOS_FOLDER_ID=${folderId}`);
	console.log(`GOOGLE_DRIVE_REFRESH_TOKEN=${tokens.refresh_token}`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });

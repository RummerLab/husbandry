<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import type { PageData } from './$types';
	import { WATER_QUALITY_RANGES } from '../../lib/insightsConfig';
	import { homeTabUrl } from '../../lib/homeTab';
	import { forgetLabOverview, rememberLabOverview, type OverviewRoom } from '../../lib/lastPage';
	import SiteHeader from '../../lib/components/SiteHeader.svelte';

	let { data }: { data: PageData } = $props();
	let roomUrl = $derived(homeTabUrl(page));
	let activeRoom = $state<OverviewRoom>(untrack(() => data.initialRoom));
	let previousSearch = untrack(() => roomUrl.search);

	$effect(() => {
		const search = roomUrl.search;
		if (search === previousSearch) return;
		previousSearch = search;
		const room = new URLSearchParams(search).get('room');
		if (room === 'room6' || room === 'room12') activeRoom = room;
	});

	// The installed app reopens here if it is closed on this page. Signed-out visits are never remembered,
	// so nobody else's launch lands on a sign-in page.
	$effect(() => {
		if (data.signedIn) rememberLabOverview(window, activeRoom);
		else forgetLabOverview(window, 'signedOut');
	});
	// Runs when moving to another page in the app, but not when the app is closed.
	onMount(() => () => forgetLabOverview(window));

	async function selectRoom(room: OverviewRoom) {
		activeRoom = room;
		const next = new URL(roomUrl.href);
		next.searchParams.delete('refresh');
		if (next.searchParams.get('room') !== room) {
			next.searchParams.set('room', room);
			try {
				await goto(`${next.pathname}${next.search}${next.hash}`, { state: page.state, shallow: true, replace: true, reset: false });
			} catch {
				// URL synchronisation must not undo an immediate tab switch.
			}
		}
	}

	const routine = [
		{ key: 'temp', label: 'Temp °C' },
		{ key: 'salinity', label: 'Salinity' },
		{ key: 'pH', label: 'pH' },
		{ key: 'do', label: 'DO %' }
	];
	const weekly = [
		{ key: 'alk', label: 'Alk' },
		{ key: 'weeklypH', label: 'pH (wk)' },
		{ key: 'nh3', label: 'NH3' },
		{ key: 'no2', label: 'NO2' },
		{ key: 'no3', label: 'NO3' },
		{ key: 'po4', label: 'PO4' }
	];
	const rangeText = (key: string) => {
		const r = WATER_QUALITY_RANGES[key === 'weeklypH' ? 'pH' : key];
		if (!r) return '';
		if (r.min !== undefined && r.max !== undefined) return `${r.min}–${r.max}`;
		return r.min !== undefined ? `≥ ${r.min}` : `≤ ${r.max}`;
	};
	const shortDate = (iso: string) => {
		const d = new Date(`${iso}T00:00:00Z`);
		return isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(d);
	};
	let latestWeekly = $derived(data.signedIn && data.overview ? data.overview.waterQuality.find(d => d.weekly) : undefined);
	let latestRoom6Weekly = $derived(data.signedIn && data.overview ? data.overview.room6.waterQuality.find(d => d.weekly) : undefined);
	let flaggedTanks = $derived(data.signedIn && data.overview ? data.overview.feeding.filter(t => t.flagged) : []);
	let feedDates = $derived(data.signedIn && data.overview ? [...new Set(data.overview.feeding.flatMap(t => t.days.map(d => d.date)))].sort().reverse() : []);
	let signInHref = $derived(data.initialRoom === 'room6' ? '/auth/google?returnTo=%2Finsights%3Froom%3Droom6' : '/auth/google?returnTo=/insights');
	let refreshHref = $derived(activeRoom === 'room6' ? '/insights?room=room6&refresh' : '/insights?refresh');
</script>

<svelte:head>
	<title>Lab Overview · RummerLab Husbandry</title>
	<meta name="robots" content="noindex, nofollow, noarchive" />
</svelte:head>

<SiteHeader highlight="insights" />

<div class="page">
	<header class="top">
		<h1>Lab Overview</h1>
		<p class="sub">All Room 12 and Room 6 records from the master spreadsheet. Visible only to named lab administrators.</p>
	</header>

	{#if data.message}
		<p class="notice" role="status">{data.message}</p>
	{/if}

	{#if !data.signedIn}
		<section class="card signin">
			{#if data.configured}
				<p>Sign in with an approved Google account to see lab-wide records.</p>
				<a class="btn primary" href={signInHref} rel="external">Sign in with Google</a>
			{:else}
				<p>Lab Overview sign-in isn't configured on this deployment yet. See <code>docs/lab-overview.md</code>.</p>
			{/if}
		</section>
	{:else}
		<section class="card who">
			<span>Signed in as <strong>{data.admin.name || data.admin.email}</strong> ({data.admin.email})</span>
			<div class="actions">
				{#if data.sheetUrl}<a class="btn" href={data.sheetUrl} target="_blank" rel="noopener noreferrer">Master sheet ↗</a>{/if}
				{#if data.lookerStudioUrl}<a class="btn" href={data.lookerStudioUrl} target="_blank" rel="noopener noreferrer">Looker Studio ↗</a>
				{:else if data.lookerCreateUrl}<a class="btn" href={data.lookerCreateUrl} target="_blank" rel="noopener noreferrer" title="Creates a new Looker Studio report connected to the master-sheet tabs. Save it, then set LOOKER_STUDIO_URL.">Create Looker Studio report ↗</a>{/if}
				<a class="btn" href={refreshHref} rel="external">Refresh</a>
				<form method="POST" action="/auth/signout"><button class="btn" type="submit">Sign out</button></form>
			</div>
		</section>

		{#if data.error}
			<p class="notice error" role="alert">{data.error}</p>
		{:else if data.overview}
			{@const o = data.overview}
			{@const r6 = o.room6}
			{@const room12Rows = o.counts.lss + o.counts.tanksEggs + o.counts.feeds + o.counts.waterQuality}
			{@const room6Rows = r6.counts.eggs + r6.counts.waterQuality + r6.counts.lss + r6.counts.ammonia}

			<div class="room-tabs" role="tablist" aria-label="Overview room">
				<button
					type="button"
					role="tab"
					id="tab-room12"
					aria-controls="panel-room12"
					aria-selected={activeRoom === 'room12'}
					class="room-tab"
					class:active={activeRoom === 'room12'}
					onclick={() => selectRoom('room12')}
				>
					<span class="room-label"><strong>Room 12</strong><small>Breeding colony</small></span>
					{#if o.flags.room12.total > 0}
						<span class="pill" class:bad={o.flags.room12.bad > 0} class:warn={o.flags.room12.bad === 0}>{o.flags.room12.total} flagged</span>
					{:else}
						<span class="pill good">All clear</span>
					{/if}
				</button>
				<button
					type="button"
					role="tab"
					id="tab-room6"
					aria-controls="panel-room6"
					aria-selected={activeRoom === 'room6'}
					class="room-tab"
					class:active={activeRoom === 'room6'}
					onclick={() => selectRoom('room6')}
				>
					<span class="room-label"><strong>Room 6</strong><small>Egg room</small></span>
					{#if r6.missingTabs.length === 4}
						<span class="pill muted">Not set up</span>
					{:else if o.flags.room6.total > 0}
						<span class="pill" class:bad={o.flags.room6.bad > 0} class:warn={o.flags.room6.bad === 0}>{o.flags.room6.total} flagged</span>
					{:else}
						<span class="pill good">All clear</span>
					{/if}
				</button>
			</div>

			<p class="meta">Up to {o.today} (Brisbane) · last {o.days} days · loaded {data.loadedAt ? new Date(data.loadedAt).toLocaleTimeString('en-AU', { timeZone: 'Australia/Brisbane', hour: 'numeric', minute: '2-digit' }) : ''} · {activeRoom === 'room12' ? `${room12Rows} Room 12` : `${room6Rows} Room 6`} rows in the sheet</p>

			{#if activeRoom === 'room12'}
			<div id="panel-room12" role="tabpanel" aria-labelledby="tab-room12" class="panel">
			<section class="card attention" aria-labelledby="attention">
				<h2 id="attention">Needs attention</h2>
				<ul>
					{#if o.missingDailyChecks.length}
						<li class="bad"><strong>{o.missingDailyChecks.length} day(s) without a daily LSS check:</strong> {o.missingDailyChecks.map(shortDate).join(', ')}</li>
					{/if}
					{#each o.concerns.filter(c => c.animalsNormal === 'N') as c}
						<li class="bad"><strong>{shortDate(c.date)}: animals not all sighted/normal</strong> ({c.initials}) {c.text}</li>
					{/each}
					{#each flaggedTanks as t}
						<li class="warn"><strong>{t.name}:</strong> ate nothing on {t.lowIntakeDays} of the last {t.days.length} recorded day(s)</li>
					{/each}
					{#each o.waterQuality.filter(d => Object.values(d.readings).some(r => r.flagged)) as d}
						<li class="warn"><strong>{shortDate(d.date)} water quality out of range:</strong> {Object.entries(d.readings).filter(([, r]) => r.flagged).map(([k, r]) => `${k} ${r.raw}`).join(', ')}</li>
					{/each}
					{#if o.flags.room12.total === 0}
						<li class="good">Nothing flagged in the last {o.days} days.</li>
					{/if}
				</ul>
			</section>

			<section class="card" aria-labelledby="wq">
				<h2 id="wq">Water quality (last {o.days} days)</h2>
				{#if o.waterQuality.length}
					<div class="scroll">
						<table>
							<thead>
								<tr><th>Date</th>{#each routine as p}<th colspan="2">{p.label}<br /><small>{rangeText(p.key)}</small></th>{/each}<th>By</th></tr>
								<tr class="sides"><th></th>{#each routine as _}<th>A</th><th>B</th>{/each}<th></th></tr>
							</thead>
							<tbody>
								{#each o.waterQuality as d}
									<tr>
										<td>{shortDate(d.date)}{#if d.weekly} <span class="tag">wk</span>{/if}</td>
										{#each routine as p}
											{#each ['A', 'B'] as side}
												{@const r = d.readings[`${p.key}${side}`]}
												<td class:flag={r?.flagged}>{r?.raw || '–'}</td>
											{/each}
										{/each}
										<td>{d.initials}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
					{#if latestWeekly}
						<h3>Latest weekly chemistry · {shortDate(latestWeekly.date)}</h3>
						<div class="scroll">
							<table>
								<thead><tr><th>Side</th>{#each weekly as p}<th>{p.label}<br /><small>{rangeText(p.key)}</small></th>{/each}</tr></thead>
								<tbody>
									{#each ['A', 'B'] as side}
										<tr><td>{side}</td>{#each weekly as p}{@const r = latestWeekly.readings[`${p.key}${side}`]}<td class:flag={r?.flagged}>{r?.raw || '–'}</td>{/each}</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{/if}
					<p class="hint">Highlighted values are outside <strong>provisional</strong> ranges (<code>src/lib/insightsConfig.ts</code>); confirm them with the lab.</p>
				{:else}
					<p class="empty">No water quality records in the last {o.days} days.</p>
				{/if}
			</section>

			<section class="card" aria-labelledby="palp">
				<h2 id="palp">Females: palpation</h2>
				<div class="scroll">
					<table>
						<thead><tr><th>Female</th><th>Latest</th><th>Checked</th><th>Last holding eggs</th></tr></thead>
						<tbody>
							{#each o.palpation as p}
								<tr>
									<td><strong>{p.female}</strong></td>
									<td class:holding={['L', 'R', 'B'].includes(p.latest.toUpperCase())}>{p.latest || '–'}</td>
									<td>{p.latestDate ? shortDate(p.latestDate) : '–'}</td>
									<td>{p.lastEggsDate ? `${shortDate(p.lastEggsDate)} (${p.lastEggs})` : 'not recorded'}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				<p class="hint">0 = none · L = left · R = right · B = both.</p>
			</section>

			<section class="card" aria-labelledby="feed">
				<h2 id="feed">Feeding: grams eaten (fed − uneaten), last 7 days</h2>
				{#if feedDates.length}
					<div class="scroll">
						<table>
							<thead><tr><th>Tank</th>{#each feedDates as date}<th>{shortDate(date)}</th>{/each}</tr></thead>
							<tbody>
								{#each o.feeding as t}
									<tr class:flagrow={t.flagged}>
										<td>{t.name}</td>
										{#each feedDates as date}
											{@const d = t.days.find(x => x.date === date)}
											<td class:flag={d?.eaten === 0} title={d ? `fed ${d.fed ?? '–'} g, uneaten ${d.uneaten ?? '–'} g` : ''}>{d?.eaten ?? '–'}</td>
										{/each}
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{:else}
					<p class="empty">No feeding records in the last 7 days.</p>
				{/if}
			</section>

			<section class="card" aria-labelledby="eggs">
				<h2 id="eggs">Eggs, embryos and moves</h2>
				{#if o.eggs.length}
					<ul class="list">
						{#each o.eggs as e}
							<li>
								<strong>{shortDate(e.date)}</strong> ({e.initials})
								{#if e.newEggs && e.newEggs !== '0'}· new eggs {e.newEggs}{e.newEggTag && e.newEggTag !== '0' ? ` (tag ${e.newEggTag})` : ''}{/if}
								{#if e.windEggs && e.windEggs !== '0'}· wind eggs {e.windEggs}{/if}
								{#if e.embryos === 'Y'}· new embryos{/if}
								{#if e.candling === 'Y'}· candled{/if}
								{#if e.deadEggTag && e.deadEggTag !== '0'}· unviable egg {e.deadEggTag}{/if}
								{#if e.move}· move: {e.move}{/if}
								{#if e.notes}<div class="note">{e.notes}</div>{/if}
							</li>
						{/each}
					</ul>
				{:else}
					<p class="empty">No egg activity, moves or notes in the last {o.days} days.</p>
				{/if}
			</section>

			<section class="card" aria-labelledby="concerns">
				<h2 id="concerns">LSS concerns and notes</h2>
				{#if o.concerns.length}
					<ul class="list">
						{#each o.concerns as c}
							<li class:badtext={c.animalsNormal === 'N'}>
								<strong>{shortDate(c.date)}</strong> ({c.initials}){c.animalsNormal ? ` · animals normal: ${c.animalsNormal}` : ''}
								{#if c.text}<div class="note">{c.text}</div>{/if}
								{#if c.notes}<div class="note">{c.notes}</div>{/if}
							</li>
						{/each}
					</ul>
				{:else}
					<p class="empty">No concerns or notes in the last {o.days} days.</p>
				{/if}
			</section>
			</div>
			{:else}
			<div id="panel-room6" role="tabpanel" aria-labelledby="tab-room6" class="panel">
			{#if r6.missingTabs.length > 0}
				<p class="notice" role="status">Room 6 tabs not yet set up in the master sheet: {r6.missingTabs.join(', ')}. Run <code>scripts/setup-room6.mjs --apply</code> to create them.</p>
			{/if}

			<section class="card attention" aria-labelledby="r6-attention">
				<h2 id="r6-attention">Needs attention</h2>
				<ul>
					{#if r6.missingDailyChecks.length}
						<li class="bad"><strong>{r6.missingDailyChecks.length} day(s) without a Room 6 LSS check:</strong> {r6.missingDailyChecks.map(shortDate).join(', ')}</li>
					{/if}
					{#each r6.lss.filter(l => l.flowProblems.length > 0) as l}
						<li class="bad"><strong>{shortDate(l.date)}: flow problem</strong> ({l.initials}) — {l.flowProblems.join(', ')}{l.notes ? ` · ${l.notes}` : ''}</li>
					{/each}
					{#each r6.eggs.filter(e => e.hasDeadEggs) as e}
						<li class="bad"><strong>{shortDate(e.date)}: {e.deadCount > 0 ? `${e.deadCount} unviable egg(s)` : 'unviable egg(s) recorded'}</strong> ({e.initials}){e.deadIds ? ` — ${e.deadIds}` : ''}</li>
					{/each}
					{#each r6.ammonia.filter(a => a.ammonia.flagged || a.nitrite.flagged) as a}
						<li class="warn"><strong>{shortDate(a.date)}{a.time ? ` ${a.time}` : ''} ammonia/nitrite out of range:</strong> {[a.ammonia.flagged && `NH3 ${a.ammonia.raw} ppm`, a.nitrite.flagged && `NO2 ${a.nitrite.raw} ppm`].filter(Boolean).join(', ')}</li>
					{/each}
					{#each r6.waterQuality.filter(d => Object.values(d.readings).some(r => r.flagged)) as d}
						<li class="warn"><strong>{shortDate(d.date)} water quality out of range:</strong> {Object.entries(d.readings).filter(([, r]) => r.flagged).map(([k, r]) => `${k} ${r.raw}`).join(', ')}</li>
					{/each}
					{#if r6.missingTabs.length === 4}
						<li class="muted-item">Room 6 tabs are not set up in the master sheet yet.</li>
					{:else if o.flags.room6.total === 0}
						<li class="good">Nothing flagged in the last {o.days} days.</li>
					{/if}
				</ul>
			</section>

			<section class="card" aria-labelledby="r6-wq">
				<h2 id="r6-wq">Water quality (last {o.days} days)</h2>
				{#if r6.waterQuality.length}
					<div class="scroll">
						<table>
							<thead>
								<tr><th>Date</th>{#each routine as p}<th>{p.label}<br /><small>{rangeText(p.key)}</small></th>{/each}<th>By</th></tr>
							</thead>
							<tbody>
								{#each r6.waterQuality as d}
									<tr>
										<td>{shortDate(d.date)}{#if d.weekly} <span class="tag">wk</span>{/if}</td>
										{#each routine as p}
											{@const r = d.readings[p.key]}
											<td class:flag={r?.flagged}>{r?.raw || '–'}</td>
										{/each}
										<td>{d.initials}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
					{#if latestRoom6Weekly}
						<h3>Latest weekly chemistry · {shortDate(latestRoom6Weekly.date)}</h3>
						<div class="scroll">
							<table>
								<thead><tr>{#each weekly as p}<th>{p.label}<br /><small>{rangeText(p.key)}</small></th>{/each}</tr></thead>
								<tbody>
									<tr>{#each weekly as p}{@const r = latestRoom6Weekly.readings[p.key]}<td class:flag={r?.flagged}>{r?.raw || '–'}</td>{/each}</tr>
								</tbody>
							</table>
						</div>
					{/if}
					<p class="hint">Highlighted values are outside <strong>provisional</strong> ranges (<code>src/lib/insightsConfig.ts</code>); confirm them with the lab.</p>
				{:else}
					<p class="empty">No Room 6 water quality records in the last {o.days} days.</p>
				{/if}
			</section>

			<section class="card" aria-labelledby="r6-ammonia">
				<h2 id="r6-ammonia">Ammonia + Nitrite checks (last {o.days} days)</h2>
				{#if r6.ammonia.length}
					<div class="scroll">
						<table>
							<thead>
								<tr>
									<th>Date</th>
									<th>Time</th>
									<th>Ammonia (ppm)<br /><small>{rangeText('nh3')}</small></th>
									<th>Nitrite (ppm)<br /><small>{rangeText('no2')}</small></th>
									<th>By</th>
									<th class="wrap">Notes</th>
								</tr>
							</thead>
							<tbody>
								{#each r6.ammonia as a}
									<tr>
										<td>{shortDate(a.date)}</td>
										<td>{a.time || '–'}</td>
										<td class:flag={a.ammonia.flagged}>{a.ammonia.raw || '–'}</td>
										<td class:flag={a.nitrite.flagged}>{a.nitrite.raw || '–'}</td>
										<td>{a.initials}</td>
										<td class="wrap">{a.notes || '–'}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{:else}
					<p class="empty">No ammonia or nitrite checks in the last {o.days} days.</p>
				{/if}
			</section>

			<section class="card" aria-labelledby="r6-eggs">
				<h2 id="r6-eggs">Egg checks (last {o.days} days)</h2>
				{#if r6.eggs.length}
					<ul class="list">
						{#each r6.eggs as e}
							<li class:badtext={e.hasDeadEggs}>
								<strong>{shortDate(e.date)}</strong> ({e.initials})
								{#if e.newCount > 0 || (e.newIds && e.newIds !== '0')}· new eggs {e.newCount}{e.newIds ? ` (${e.newIds})` : ''}{/if}
								{#if e.windCount > 0 || (e.windIds && e.windIds !== '0')}· wind eggs {e.windCount}{e.windIds ? ` (${e.windIds})` : ''}{/if}
								{#if e.embryoCount > 0 || (e.embryoIds && e.embryoIds !== '0')}· embryos {e.embryoCount}{e.embryoIds ? ` (${e.embryoIds})` : ''}{/if}
								{#if e.candling === 'Y'}· candled{/if}
								{#if e.hasDeadEggs}· unviable eggs {e.deadCount}{e.deadIds ? ` (${e.deadIds})` : ''}{/if}
								{#if e.notes}<div class="note">{e.notes}</div>{/if}
							</li>
						{/each}
					</ul>
				{:else}
					<p class="empty">No Room 6 egg activity or notes in the last {o.days} days.</p>
				{/if}
			</section>

			<section class="card" aria-labelledby="r6-lss">
				<h2 id="r6-lss">LSS and maintenance (last {o.days} days)</h2>
				{#if r6.lss.length}
					<ul class="list">
						{#each r6.lss as l}
							<li class:badtext={l.flowProblems.length > 0}>
								<strong>{shortDate(l.date)}</strong> ({l.initials})
								{#if l.flowProblems.length}· Flow problem: {l.flowProblems.join(', ')}{:else}· Flows: OK{/if}
								{#if l.maintenance.length}· {l.maintenance.join(' · ')}{/if}
								{#if l.notes}<div class="note">{l.notes}</div>{/if}
							</li>
						{/each}
					</ul>
				{:else}
					<p class="empty">No Room 6 LSS records in the last {o.days} days.</p>
				{/if}
			</section>
			</div>
			{/if}
		{/if}
	{/if}
</div>

<style>
	.page { box-sizing: border-box; width: 100%; min-width: 0; max-width: 1040px; margin: 0 auto; padding: 1.25rem 1rem 3rem; display: flex; flex-direction: column; gap: 1rem; font-family: var(--font); color: var(--ink); }
	.top h1 { margin: 0 0 0.2rem; font-size: 1.5rem; }
	.sub, .meta, .hint { color: var(--muted); font-size: 0.85rem; margin: 0; }
	.panel { display: flex; flex-direction: column; gap: 1rem; min-width: 0; }
	.room-tabs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.6rem; }
	.room-tab { min-height: 48px; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.6rem 0.85rem; border: 1.5px solid var(--hairline); border-radius: 10px; background: var(--surface); color: var(--ink); font: inherit; text-align: left; cursor: pointer; }
	.room-tab.active { border-color: var(--accent); background: var(--accent-wash); }
	.room-tab:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
	.room-label { display: flex; flex-direction: column; min-width: 0; }
	.room-label strong { font-size: 0.95rem; }
	.room-label small { font-size: 0.78rem; color: var(--muted); }
	.pill { display: inline-flex; align-items: center; padding: 0.15rem 0.55rem; border-radius: 999px; font-size: 0.75rem; font-weight: 700; white-space: nowrap; }
	.pill.bad { background: var(--bad-bg); color: var(--bad); }
	.pill.warn { background: var(--warn-bg); color: var(--warn); }
	.pill.good { background: var(--good-bg); color: var(--good); }
	.pill.muted { background: var(--surface-2); color: var(--muted); }
	.card { background: var(--surface); border: 1px solid var(--hairline); border-radius: 10px; padding: 1rem; min-width: 0; }
	.card h2 { margin: 0 0 0.75rem; font-size: 1.05rem; }
	.card h3 { margin: 1rem 0 0.5rem; font-size: 0.95rem; }
	.signin { display: flex; flex-direction: column; gap: 0.75rem; align-items: flex-start; }
	.who { display: flex; flex-wrap: wrap; gap: 0.75rem; justify-content: space-between; align-items: center; font-size: 0.88rem; }
	.actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
	.actions form { margin: 0; }
	.btn { display: inline-flex; align-items: center; min-height: 44px; padding: 0 0.9rem; border-radius: 7px; border: 1px solid var(--hairline); background: var(--surface-2); color: var(--ink); font: inherit; font-size: 0.85rem; font-weight: 600; text-decoration: none; cursor: pointer; }
	.btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
	.notice { padding: 0.75rem 1rem; border-radius: 8px; background: var(--warn-bg); border: 1px solid var(--warn-border); color: var(--warn); margin: 0; }
	.notice.error { background: var(--bad-bg); border-color: var(--bad-border); color: var(--bad); }
	.attention ul { margin: 0; padding-left: 1.1rem; display: flex; flex-direction: column; gap: 0.4rem; font-size: 0.9rem; }
	.attention .bad { color: var(--bad); }
	.attention .warn { color: var(--warn); }
	.attention .good { color: var(--good); list-style: none; margin-left: -1.1rem; }
	.attention .muted-item { color: var(--muted); list-style: none; margin-left: -1.1rem; }
	.scroll { max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
	table { border-collapse: collapse; width: 100%; font-size: 0.82rem; font-variant-numeric: tabular-nums; }
	th, td { padding: 0.4rem 0.45rem; border-bottom: 1px solid var(--grid); text-align: center; white-space: nowrap; }
	th:first-child, td:first-child { text-align: left; position: sticky; left: 0; background: var(--surface); }
	th.wrap, td.wrap { text-align: left; white-space: normal; min-width: 10rem; }
	th { color: var(--ink-2); font-weight: 700; }
	th small { font-weight: 500; color: var(--muted); }
	.sides th { font-size: 0.75rem; color: var(--muted); }
	td.flag { background: var(--bad-bg); color: var(--bad); font-weight: 700; }
	td.holding { background: var(--good-bg); color: var(--good); font-weight: 700; }
	tr.flagrow td:first-child { color: var(--warn); font-weight: 700; }
	.tag { font-size: 0.68rem; background: var(--accent-wash); color: var(--accent-ink); border-radius: 4px; padding: 0 0.3rem; }
	.list { margin: 0; padding-left: 1.1rem; display: flex; flex-direction: column; gap: 0.5rem; font-size: 0.88rem; }
	.list .note { color: var(--ink-2); white-space: pre-wrap; overflow-wrap: anywhere; }
	.badtext { color: var(--bad); }
	.empty { color: var(--muted); font-size: 0.88rem; margin: 0; }
	code { font-size: 0.8em; }
</style>

/**
 * I2 mounted Grand Hall on WebGPU (production World components):
 * cold open in the Stage host with both Levels in one pose and the imported
 * GLB screen, finite idle, Stage readings (Lift, cutaway, Slice) and reset with
 * no producer work, the three edits with orbit during recovery, Undo back to
 * the opened pixels, allocation pressure with a complete coarser field,
 * recovery, and a cold open of the edited source in detached Preview matching
 * the live edited pixels (no stale install). Then the readable witnesses: the
 * installed irradiance at named receivers, the same states at an interior
 * display exposure (a display change only: no optical work), an illuminated
 * low-sun Hall, and the negative control (the backend fallback World, whose
 * unoccluded hemisphere stands in for wrong indirect light), with a labelled
 * contact sheet. Run from apps/editor: node tests/e2e/i2-qualification/mounted.mjs [out] [webgpu]
 *
 * WebGL2 is unsupported for G4 qualification: a non-webgpu argument exits with status 2
 * and reason `webgpu-required` rather than launching WebGL2 qualification.
 */
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { decodePng } from '../d8c-probe/requal/png.mjs';

const out = process.argv[2];
const only = process.argv.slice(3);
const unsupported = only.filter((backend) => backend !== 'webgpu');
if (unsupported.length > 0) {
	console.error(
		`I2 qualification requires WebGPU (webgpu-required); unsupported backend: ${unsupported.join(', ')}`,
	);
	process.exit(2);
}
const backends = only.length ? only : ['webgpu'];
if (out) await mkdir(out, { recursive: true });
const server = await createServer({
	configFile: resolve('tests/e2e/i2-qualification/vite.config.ts'),
	server: { host: '127.0.0.1', port: 5389 },
	logLevel: 'error',
});
/** Display exposure for interior readings, over the metered exterior gain (EV). */
const INTERIOR_EV = 4;
/** Fixed display exposure for the low-sun witness and its control (EV). */
const SUNLIT_EV = 2;
const failures = [];
const report = {};
let browser;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function difference(a, b) {
	const x = decodePng(a),
		y = decodePng(b);
	let max = 0,
		sum = 0,
		over = 0;
	for (let i = 0; i < x.data.length; i++) {
		if (i % 4 === 3) continue;
		const d = Math.abs(x.data[i] - y.data[i]);
		max = Math.max(max, d);
		sum += d;
		if (d > 8) over += 1;
	}
	const n = (x.data.length * 3) / 4;
	return { max, mean: sum / n, over8: over / n };
}
/** The counters that move only when the producer does work. */
const work = (s) => {
	const k = s.skylight;
	return JSON.stringify([
		k?.publications,
		k?.jobQueue?.starts,
		k?.surface?.captures,
		k?.surface?.residency?.plans,
		k?.bounce?.publications,
		k?.bounce?.d1?.iterations,
	]);
};
const summary = (s) => {
	const k = s.skylight ?? {};
	const surface = k.surface ?? {};
	return {
		installed: k.installed?.level ?? null,
		provisional: k.provisional,
		failed: k.failed,
		surface: {
			charts: surface.charts,
			samples: surface.samples,
			capacity: surface.capacity,
			traced: surface.traced,
			reused: surface.reused,
			omitted: surface.omitted,
			trimmed: surface.trimmed,
			gpuBytes: surface.gpuBytes,
			retainedBytes: surface.retainedBytes,
			leaseBytes: surface.leaseBytes,
			approximation: surface.approximation,
			residency: surface.residency,
			pressure: surface.pressure,
			traceMs: surface.traceMs,
			captureMs: surface.captureMs,
		},
		jobQueue: k.jobQueue,
		bounce: k.bounce && {
			installed: k.bounce.installed,
			provisional: k.bounce.provisional,
			failed: k.bounce.failed,
			fine: k.bounce.fine,
			settledMs: k.bounce.settledMs,
		},
		capacity: s.capacity,
		memory: s.memory,
	};
};
const HALL_GALLERY = 'gallery floor by the south clerestory';
/** A labelled grid of the meaningful states, rendered by the same browser. */
async function contactSheet(browser, path, title, cells) {
	const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 1 });
	const figure = ([png, label, note]) =>
		`<figure><img src="data:image/png;base64,${png.toString('base64')}"><figcaption><b>${label}</b><br>${note}</figcaption></figure>`;
	await page.setContent(
		`<style>body{margin:12px;font:13px system-ui;background:#fff;color:#111}h1{font-size:16px;margin:0 0 8px}` +
			`main{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}figure{margin:0}img{width:100%;display:block}` +
			`figcaption{padding:3px 0}</style><h1>${title}</h1><main>${cells.map(figure).join('')}</main>`,
	);
	await writeFile(path, await page.screenshot({ fullPage: true }));
	await page.close();
}
try {
	await server.listen();
	browser = await chromium.launch({
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	for (const backend of backends) {
		const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
		const errors = [];
		page.on('pageerror', (e) => (console.error(String(e).slice(0, 800)), errors.push(String(e))));
		page.on('console', (m) => m.type() === 'error' && (console.error(m.text().slice(0, 800)), errors.push(m.text())));
		const expect = (ok, message) => ok || failures.push(`${backend}: ${message}`);
		const read = () => page.evaluate(() => window.i2Read());
		const ready = (s) =>
			s.skylight?.installed &&
			!s.skylight.provisional &&
			!s.skylight.work &&
			!s.skylight.retiring &&
			!s.skylight.surface?.pendingPlan &&
			s.skylight.bounce?.installed &&
			!s.skylight.bounce.provisional;
		/** Settled: ready, and no producer counter moved across two reads 1 s apart. */
		const settle = async (when, timeout = Number(process.env.I2_SETTLE_MS ?? 600_000)) => {
			const deadline = Date.now() + timeout;
			const start = Date.now();
			let previous = null;
			let state;
			await sleep(800);
			do {
				state = await read();
				if (state.skylight?.failed || state.skylight?.bounce?.failed) break;
				if (ready(state) && previous && work(previous) === work(state)) {
					return { ...state, waitedMs: Date.now() - start };
				}
				previous = ready(state) ? state : null;
				await sleep(1000);
			} while (Date.now() < deadline);
			failures.push(`${backend}: ${when}: unsettled ${JSON.stringify(summary(state)).slice(0, 600)}`);
			return { ...state, waitedMs: Date.now() - start };
		};
		const shot = async (name) => {
			const png = await page.screenshot();
			if (out) await writeFile(join(out, `${backend}-${name}.png`), png);
			return png;
		};
		/** The installed field's identity and the per-receiver irradiance, with the pixel each lands on. */
		const receivers = async (png) => {
			const image = png && decodePng(png);
			const r = await page.evaluate(() => window.i2Illumination(window.i2Receivers));
			const at = (p) => (image && p ? Array.from(image.data.subarray((p[1] * image.width + p[0]) * 4, (p[1] * image.width + p[0]) * 4 + 3)) : null);
			return { ...r, receivers: r.receivers.map((x) => ({ ...x, srgb: at(x.pixel) })) };
		};
		const fieldOf = async () => (await page.evaluate(() => window.i2Illumination([]))).field;
		/**
		 * A display exposure change: shot at `ev`, then back to the calibrated
		 * response. It must move no producer counter, field or ledger byte.
		 */
		const exposed = async (name, ev) => {
			const [s0, f0] = [await read(), await fieldOf()];
			await page.evaluate((v) => window.i2Exposure(v), ev);
			await sleep(1500);
			const png = await shot(name);
			const [s1, f1] = [await read(), await fieldOf()];
			await page.evaluate(() => window.i2Exposure(null));
			await sleep(1000);
			const same = work(s0) === work(s1) && JSON.stringify(f0) === JSON.stringify(f1) && JSON.stringify(s0.capacity.used) === JSON.stringify(s1.capacity.used);
			expect(same, `${name}: exposure moved optics ${work(s0)} → ${work(s1)} ${JSON.stringify(f0)} → ${JSON.stringify(f1)}`);
			return { png, ev, counters: work(s1), field: f1 };
		};
		/** Settled without a skylight (the control): two equal frames 1.5 s apart. */
		const still = async (name) => {
			let previous = await page.screenshot();
			for (let i = 0; i < 30; i++) {
				await sleep(1500);
				const next = await page.screenshot();
				if (difference(previous, next).max === 0) return shot(name);
				previous = next;
			}
			failures.push(`${backend}: ${name}: never still`);
			return shot(name);
		};
		const pose = async (name) => {
			const p = await page.evaluate(() => window.i2Poses);
			return page.evaluate(([a, b]) => window.i2Camera(a, b), [p[name].position, p[name].target]);
		};
		await page.goto(`${server.resolvedUrls.local[0]}tests/e2e/i2-qualification/mounted.html?backend=${backend}`);
		await page.waitForFunction(() => typeof window.i2Read === 'function', null, { timeout: 120_000 });
		const row = (report[backend] = {});

		// 1. Cold open: complete coarse field, fine pages for the pose, the GLB screen.
		const cold = await settle('cold open');
		expect(cold.backend === backend, `backend ${cold.backend}`);
		expect(cold.screenMeshes >= 1, `imported screen meshes ${cold.screenMeshes}`);
		expect(cold.skylight.surface.omitted === 0, `omitted ${cold.skylight.surface.omitted}`);
		expect(cold.skylight.surface.approximation.resident > 0, 'no fine pages in the opening pose');
		const opened = await shot('opened');
		row.cold = { ...summary(cold), waitedMs: cold.waitedMs };

		// 2. Finite idle: rendering every frame, the producer does nothing.
		const before = work(cold);
		await sleep(4000);
		const idle = await read();
		expect(work(idle) === before, `idle moved ${before} → ${work(idle)}`);
		row.idle = { counters: work(idle), seconds: 4 };

		// 2a. Installed irradiance at the receivers, and the opened state at the interior
		// exposure. Exposure is display only, and the calibrated frame returns exactly.
		row.receivers = await receivers(opened);
		// The exterior horizontal illuminance the metered gain π/E_out implies.
		row.meteredLux = Math.round(Math.PI / row.receivers.exposure);
		const openedInterior = await exposed('opened-interior', INTERIOR_EV);
		row.interior = { ev: INTERIOR_EV, receivers: await receivers(openedInterior.png), returned: difference(opened, await shot('opened-returned')) };
		expect(row.interior.returned.max <= 8, `exposure return ${JSON.stringify(row.interior.returned)}`);

		// 2b. Stage readings: Lift the roof, cut the gallery walls, Slice below the roof.
		// Presentation only: the producer does no work and the field is unchanged; reset
		// returns the opened pixels.
		await page.evaluate(() => window.i2Reading(true));
		await sleep(3000);
		const reading = await read();
		const readingShot = await shot('stage-reading');
		await page.evaluate(() => window.i2Reading(false));
		await sleep(3000);
		const reset = await read();
		row.stageReading = {
			counters: [work(reading), work(reset)],
			pixels: difference(opened, readingShot),
			reset: difference(opened, await shot('stage-reset')),
		};
		expect(work(reading) === before && work(reset) === before, `stage reading moved the producer ${before} → ${work(reading)} → ${work(reset)}`);
		expect(row.stageReading.pixels.mean > 1, `stage reading drew nothing ${JSON.stringify(row.stageReading.pixels)}`);
		expect(row.stageReading.reset.max <= 8, `stage reset ${JSON.stringify(row.stageReading.reset)}`);

		// 3. Move an opening upstairs, orbiting while it recovers.
		const pre = (await read()).skylight;
		await page.evaluate(() => window.i2Show('opening'));
		for (const [name, wait] of [['lower', 350], ['both', 450], ['lower', 900], ['both', 250]]) {
			await sleep(wait);
			await pose(name);
		}
		const opening = await settle('opening edit');
		const post = opening.skylight;
		row.opening = {
			...summary(opening),
			waitedMs: opening.waitedMs,
			interrupted: {
				jobAborts: post.jobQueue.aborts - pre.jobQueue.aborts,
				residencyAborts: post.surface.residency.aborts - pre.surface.residency.aborts,
				staleRefusals: post.surface.residency.staleRefusals - pre.surface.residency.staleRefusals,
			},
		};
		expect(opening.skylight.surface.omitted === 0, 'opening: field incomplete');

		// 4. Change a Finish downstairs; 5. turn off a fixture out of view.
		await page.evaluate(() => window.i2Show('finish'));
		const finish = await settle('finish edit');
		row.finish = { ...summary(finish), waitedMs: finish.waitedMs };
		await page.evaluate(() => window.i2Show('fixture'));
		const fixture = await settle('fixture edit');
		row.fixture = { ...summary(fixture), waitedMs: fixture.waitedMs };
		const edited = await shot('edited');

		// 6. Undo the three edits, one at a time, back to the opened source.
		for (const name of ['finish', 'opening', 'base']) {
			await page.evaluate((n) => window.i2Show(n), name);
			await settle(`undo to ${name}`);
		}
		const undone = await read();
		row.undo = { ...summary(undone), pixels: difference(opened, await shot('undone')) };
		expect(row.undo.pixels.max <= 8, `undo: pixels ${JSON.stringify(row.undo.pixels)}`);
		const undoneInterior = await exposed('undone-interior', INTERIOR_EV);
		row.undo.interiorPixels = difference(openedInterior.png, undoneInterior.png);
		expect(row.undo.interiorPixels.max <= 8, `undo (interior): pixels ${JSON.stringify(row.undo.interiorPixels)}`);
		const unpressured = undone.skylight.surface.approximation;

		// 7. Allocation pressure: the next geometric epoch has room for 55 % of the
		// installed surface field (a same-size view replan writes in place, so
		// pressure is applied where a new field is admitted).
		const ledger = undone.capacity;
		const lf = ledger.owners['lf-surface'] ?? { gpu: 0, cpu: 0 };
		const limits = { gpu: Math.floor(ledger.used.gpu - 0.45 * lf.gpu), cpu: Math.floor(ledger.used.cpu - 0.45 * lf.cpu) };
		await page.evaluate((l) => window.i2Limits(l), limits);
		await page.evaluate(() => window.i2Show('opening'));
		await pose('lower');
		await sleep(600);
		await pose('both');
		const pressured = await settle('pressure');
		const approx = pressured.skylight.surface.approximation;
		row.pressure = { limits, ...summary(pressured), pixels: difference(opened, await shot('pressure')) };
		// This step's own shedding, against the state it started from.
		expect(
			approx.fineSlots < unpressured.fineSlots || approx.coarseLevel > unpressured.coarseLevel,
			`pressure: no halving or coarsening ${JSON.stringify(unpressured)} → ${JSON.stringify(approx)}`,
		);
		expect(pressured.skylight.surface.omitted === 0, 'pressure: no complete field');
		expect(
			pressured.capacity.owners['lf-surface'].gpu + (pressured.capacity.used.gpu - pressured.capacity.owners['lf-surface'].gpu) <= limits.gpu ||
				pressured.capacity.overruns > 0,
			'pressure: over limit without an overrun record',
		);

		// 8. Recovery: headroom returns; the next accepted geometry retries the full budget.
		await page.evaluate(() => window.i2Limits({ gpu: 64 * 2 ** 20, cpu: 128 * 2 ** 20 }));
		await page.evaluate(() => window.i2Show('base'));
		const recovered = await settle('recovery');
		row.recovery = summary(recovered);
		expect(
			recovered.skylight.surface.approximation.fineSlots === cold.skylight.surface.approximation.fineSlots &&
				recovered.skylight.surface.approximation.coarseLevel === cold.skylight.surface.approximation.coarseLevel,
			`recovery: ${JSON.stringify(recovered.skylight.surface.approximation)}`,
		);
		await page.evaluate(() => window.i2Show('fixture'));
		const live = await settle('live edited');
		const liveEdited = await shot('live-edited');
		const liveInterior = await exposed('live-edited-interior', INTERIOR_EV);

		// 9. Cold open of the edited source in detached Preview: the same field and
		// pixels as the live Stage (no stale install).
		await page.evaluate(() => window.i2Cold('fixture', 'preview'));
		await page.waitForFunction(() => typeof window.i2Read === 'function', null, { timeout: 60_000 });
		const reopened = await settle('cold edited');
		const coldEdited = await shot('cold-edited');
		row.coldEdited = {
			...summary(reopened),
			waitedMs: reopened.waitedMs,
			pixels: difference(liveEdited, coldEdited),
			editedVsLive: difference(edited, liveEdited),
		};
		expect(row.coldEdited.pixels.max <= 8, `cold vs live pixels ${JSON.stringify(row.coldEdited.pixels)}`);
		const coldInterior = await exposed('cold-edited-interior', INTERIOR_EV);
		row.coldEdited.interiorPixels = difference(liveInterior.png, coldInterior.png);
		expect(row.coldEdited.interiorPixels.max <= 8, `cold vs live (interior) pixels ${JSON.stringify(row.coldEdited.interiorPixels)}`);
		// The same complete field and budget; which slots hold pages depends on history.
		const field = (s) => ({ charts: s.skylight.surface.charts, capacity: s.skylight.surface.capacity, coarseLevel: s.skylight.surface.approximation.coarseLevel, fineSlots: s.skylight.surface.approximation.fineSlots });
		expect(
			JSON.stringify(field(reopened)) === JSON.stringify(field(live)),
			`cold vs live field ${JSON.stringify(field(reopened))} vs ${JSON.stringify(field(live))}`,
		);
		const peak = Math.max(
			...[cold, opening, finish, fixture, pressured, recovered, live, reopened].map((s) => s.capacity.peak.gpu),
		);
		row.peakOpticalGpuBytes = peak;
		const states = [cold, opening, finish, fixture, pressured, recovered, live, reopened];
		row.peakOpticalCpuBytes = Math.max(...states.map((s) => s.capacity.peak.cpu));
		row.settledOpticalCpuBytes = { cold: cold.capacity.used.cpu, recovered: recovered.capacity.used.cpu };
		// Overruns of the live Stage ledger across the journey, and of the fresh Preview one.
		row.cpuOverruns = { live: live.capacity.overruns, coldPreview: reopened.capacity.overruns };
		// Settled state fits the 128 MiB worker/CPU trial; transient edit peaks are metered as overruns.
		expect(cold.capacity.used.cpu <= 128 * 2 ** 20, `settled optical CPU ${cold.capacity.used.cpu}`);

		// 10. The illuminated witness: low sun through the east window, at a fixed
		// exposure, and the negative control at the same exposure for each matched pair.
		await page.evaluate(() => window.i2Cold('sunlit', 'stage'));
		await page.waitForFunction(() => typeof window.i2Read === 'function', null, { timeout: 60_000 });
		const sunlit = await settle('sunlit');
		const sunlitShot = await exposed('sunlit', SUNLIT_EV);
		row.sunlit = { hour: await page.evaluate(() => window.i2SunlitHour), ev: SUNLIT_EV, ...summary(sunlit), receivers: await receivers(sunlitShot.png) };
		// The control World: no LF/D1; the fallback hemisphere lights the interior as if outdoors.
		const control = {};
		for (const [name, ev, qualified] of [
			['sunlit', SUNLIT_EV, sunlitShot.png],
			['base', INTERIOR_EV, openedInterior.png],
			['base', null, opened],
		]) {
			await page.evaluate((n) => window.i2Cold(n, 'stage', false), name);
			await page.waitForFunction(() => typeof window.i2Read === 'function', null, { timeout: 60_000 });
			await page.evaluate((v) => window.i2Exposure(v), ev);
			const label = `control-${name}-${ev === null ? 'metered' : 'ev' + ev}`;
			const png = await still(label);
			const pixels = difference(qualified, png);
			control[label] = { ...pixels, png };
			// The gate that passes Undo and cold-vs-live (max ≤ 8) must reject the control.
			expect(pixels.max > 8 && pixels.over8 > 0.05, `${label}: control indistinguishable ${JSON.stringify(pixels)}`);
		}
		row.control = Object.fromEntries(Object.entries(control).map(([k, { png, ...v }]) => [k, v]));
		const delta = (d) => `max Δ ${d.max}, ${(100 * d.over8).toFixed(1)} % px > 8`;
		const lux = (rows, name) => Math.round(rows.receivers.find((x) => x.name === name)?.total ?? NaN);
		if (out)
			await contactSheet(browser, join(out, `${backend}-contact-sheet.png`), `I2 Grand Hall · ${backend}`, [
				[opened, `Noon, metered for the exterior (gain π/E_out): the qualified control`, `gallery floor ${lux(row.receivers, HALL_GALLERY)} lx · DF ≈ ${(100 * lux(row.receivers, HALL_GALLERY) / row.meteredLux).toFixed(1)} %`],
				[openedInterior.png, `Noon opened, interior exposure +${INTERIOR_EV} EV (display only)`, `no optical work · field ${openedInterior.field?.generation}`],
				[undoneInterior.png, `Undo of the three edits, +${INTERIOR_EV} EV`, `vs opened: ${delta(row.undo.interiorPixels)}`],
				[liveInterior.png, `Live edited (Stage), +${INTERIOR_EV} EV`, `vs opened: ${delta(difference(openedInterior.png, liveInterior.png))}`],
				[coldInterior.png, `Cold edited (detached Preview), +${INTERIOR_EV} EV`, `vs live: ${delta(row.coldEdited.interiorPixels)}`],
				[sunlitShot.png, `Low sun, ${Math.floor(row.sunlit.hour)}:${String(Math.round((row.sunlit.hour % 1) * 60)).padStart(2, '0')} local, through the east window, +${SUNLIT_EV} EV`, `qualified LF + D1`],
				[control[`control-sunlit-ev${SUNLIT_EV}`].png, `Negative control: fallback World, same sun, +${SUNLIT_EV} EV`, `vs witness: ${delta(control[`control-sunlit-ev${SUNLIT_EV}`])}`],
				[control[`control-base-ev${INTERIOR_EV}`].png, `Negative control: noon, +${INTERIOR_EV} EV`, `vs qualified: ${delta(control[`control-base-ev${INTERIOR_EV}`])}`],
				[control['control-base-metered'].png, `Negative control: noon, exterior-metered`, `vs qualified: ${delta(control['control-base-metered'])}`],
			]);
		row.errors = errors.slice(0, 5);
		expect(peak <= 64 * 2 ** 20, `optical GPU peak ${peak}`);
		expect(errors.length === 0, `page errors ${errors.slice(0, 3).join(' | ')}`);
		await page.close();
	}
} finally {
	await browser?.close();
	await server.close();
}
console.log(JSON.stringify({ report, failures }, null, 1));
if (out) await writeFile(join(out, 'mounted.json'), JSON.stringify({ report, failures }, null, 1));
if (failures.length) process.exitCode = 1;

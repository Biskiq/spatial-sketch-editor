/**
 * D1 on the production Stage binding: the LF6 qualification specimen and page
 * (tests/e2e/lf6-qualification) mount the production World optical scope, which now
 * fills LF's display bank from D1 on both backends. This runner checks the binding's
 * lifecycle and the physical direction of its readings; magnitudes against matched
 * multibounce and depth-one references are the node lanes' job (README).
 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const port = process.env.LF6_PORT ?? '5355';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the qualification evidence');
await mkdir(output, { recursive: true });
const url = (query = '') => `http://localhost:${port}/tests/e2e/lf6-qualification/index.html${query}`;
const INTERIOR = ['ceiling', 'floor-recess', 'floor-east', 'plinth-face', 'back-wall', 'west-wall', 'east-wall'];
const PATCHES = ['exposed', ...INTERIOR];
const REFERENCE = { primary: 4096, nested: 32 };

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
const failures = [];
const reports = {};
const references = new Map();
try {
	for (const backend of (process.env.LF6_BACKENDS ?? 'webgpu,webgl2').split(',')) {
		const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
		const errors = [];
		page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
		page.on('pageerror', (e) => errors.push(String(e)));
		if (backend === 'webgl2')
			await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
		const expect = (ok, message) => ok || failures.push(`${backend}: ${message}`);
		const open = async (query) => {
			await page.goto(url(query));
			await page.waitForFunction(() => window.lf6?.ready(), null, { timeout: 60_000 });
		};
		const stats = () => page.evaluate(() => window.lf6.stats());
		const settle = () =>
			page.waitForFunction(() => {
				const s = window.lf6.stats();
				if (s?.failed || s?.bounce?.failed) return true;
				return !s?.work && s?.installed?.level === 'settled' && s.bounce.installed;
			}, null, { timeout: 300_000 });
		const set = (partial) => page.evaluate((next) => window.lf6.set(next), partial);
		const measure = async (name, { reference = true } = {}) => {
			await settle();
			const [after, reading, state] = await Promise.all([
				stats(),
				page.evaluate(() => window.lf6.read()),
				page.evaluate(() => window.lf6.state()),
			]);
			const key = JSON.stringify(state);
			if (reference && !references.has(key))
				references.set(key, await page.evaluate((o) => window.lf6.reference(o), REFERENCE));
			expect(after.bounce.transport === 'd1', `${name}: the Stage binds D1`);
			expect(!after.failed && !after.bounce.failed, `${name}: settled without failure (${after.bounce.failed})`);
			expect(after.bounce.d1?.level === 'fine', `${name}: the fine level is installed`);
			return { name, state, stats: after, reading, reference: references.get(key)?.patches ?? null };
		};
		const scale = (s) => s.reference.exposed.mean;
		/** Multibounce adds light: never below the depth-one reference by more than the band. */
		const above = (s, names = PATCHES, limit = 0.1, base = scale(s)) => {
			for (const n of names)
				expect(s.reading[n].mean >= s.reference[n].mean - limit * base,
					`${s.name}/${n}: ${s.reading[n].mean.toFixed(1)} ≥ depth-one ${s.reference[n].mean.toFixed(1)} − ${limit}×${base.toFixed(1)}`);
		};
		const sealed = (s, base) => {
			for (const n of INTERIOR)
				expect(s.reading[n].median <= 0.01 * base && s.reading[n].p95 <= 0.01 * base, `${s.name}/${n}: ≤1% at median and p95`);
		};
		const same = (a, b, limit, base, label) => {
			for (const n of PATCHES) {
				const d = Math.max(...a.reading[n].rgb.map((v, k) => Math.abs(v - b.reading[n].rgb[k])));
				expect(d <= limit * base, `${label}/${n}: ${d.toFixed(2)} ≤ ${limit}×${base.toFixed(1)}`);
			}
		};
		const chroma = (rgb) => rgb[0] / rgb[1];

		// 1 · Cold epoch: coarse publishes first, then fine.
		const t0 = Date.now();
		await open('');
		assert.equal(await page.evaluate(() => window.lf6.backend), backend);
		const initial = await measure('open-west');
		const firstMs = Date.now() - t0;
		expect(initial.stats.bounce.coarse >= 1 && initial.stats.bounce.fine >= 1, 'coarse then fine publications');
		above(initial);
		const direct = await page.evaluate(() => window.lf6.readDirect());
		for (const n of INTERIOR)
			expect(initial.reading[n].mean > direct[n].mean, `open-west/${n}: D1 adds indirect light to LF5's direct sky`);
		await open('');
		const again = await measure('reopen', { reference: false });
		same(again, initial, 1e-3, scale(initial), 'deterministic reopen');
		await page.screenshot({ path: join(output, `${backend}-open-west.png`) });

		// 2 · Orbit and idle: the installed product is camera-independent and idle is free.
		const before = await stats();
		for (let step = 0; step < 6; step += 1) await page.evaluate((s) => window.lf6.orbit(s), step);
		await page.waitForTimeout(1000);
		const orbited = await measure('orbited', { reference: false });
		expect(orbited.stats.bounce.publications === before.bounce.publications && orbited.stats.faces === before.faces,
			'orbit and idle issue no optical work');
		same(orbited, again, 1e-4, scale(initial), 'orbit');

		// 3 · Sealed: every interior reading goes dark; the exterior card is unchanged.
		await set({ opening: 'sealed' });
		const closed = await measure('sealed');
		sealed(closed, initial.reading.exposed.median);
		await page.screenshot({ path: join(output, `${backend}-sealed.png`) });

		// 4 · Vivid wall reddens the neutral plinth more than depth one does.
		await set({ opening: 'west', vivid: true });
		const gaps = page.evaluate(() => window.lf6.frameGaps(1500));
		const vivid = await measure('vivid');
		const duringSolve = await gaps;
		above(vivid);
		const bleed = { neutral: chroma(initial.reading['plinth-face'].rgb), vivid: chroma(vivid.reading['plinth-face'].rgb), depthOne: chroma(vivid.reference['plinth-face'].rgb) };
		expect(bleed.vivid > 1.5 * bleed.neutral, 'the vivid Finish reddens the plinth');
		expect(bleed.vivid >= 0.9 * bleed.depthOne, 'multibounce bleed is at least the depth-one bleed');
		await page.screenshot({ path: join(output, `${backend}-vivid.png`) });

		// 5 · Undo/Redo return the same products.
		await set({ vivid: false });
		const undone = await measure('undo', { reference: false });
		same(undone, again, 0.01, scale(initial), 'undo');
		await set({ vivid: true });
		const redone = await measure('redo', { reference: false });
		same(redone, vivid, 0.01, scale(initial), 'redo');

		// 6 · An accepted edit during the solve: the stale product is retired and never
		// installed; the final state publishes.
		const mid = await stats();
		await set({ vivid: false });
		const retired = await page.waitForFunction(() => !window.lf6.stats().bounce.installed, null, { timeout: 2000 }).then(() => true, () => false);
		expect(retired, 'an accepted radiance edit retires the installed product before the next frame settles');
		await page.waitForTimeout(150);
		await set({ vivid: true });
		const recovered = await measure('superseded', { reference: false });
		expect(recovered.stats.bounce.superseded + recovered.stats.bounce.cancellations > mid.bounce.superseded + mid.bounce.cancellations,
			'the superseded solve was cancelled or refused');
		same(recovered, vivid, 0.01, scale(initial), 'after supersession');

		// 7 · Practical at night: reflected lamp light appears and disappears.
		await set({ opening: 'sealed', vivid: false, night: true, practical: true });
		const lit = await measure('night-practical');
		const lamp = Math.max(...INTERIOR.map((n) => lit.reference[n].mean));
		above(lit, INTERIOR, 0.1, lamp);
		await set({ practical: false });
		const dark = await measure('night-off', { reference: false });
		sealed(dark, lamp);

		// 8 · Late import, occluder in the beam, late alpha decode, remote blocker.
		await set({ night: false, opening: 'west', vivid: true });
		await settle();
		const late = await stats();
		await page.evaluate(() => window.lf6.loadOccluder('far'));
		const far = await measure('occluder-far');
		expect(far.stats.bounce.publications > late.bounce.publications, 'late import republishes');
		await set({ occluder: 'near' });
		const near = await measure('occluder-near');
		const plinth = (s) => s['plinth-face'].mean;
		expect(plinth(near.reading) < 0.8 * plinth(far.reading), 'the occluder in the beam removes reflected light');
		const solid = await stats();
		await page.evaluate(() => window.lf6.decodeCutout());
		const cutout = await measure('occluder-cutout');
		expect(cutout.stats.bounce.publications > solid.bounce.publications, 'late alpha coverage republishes');
		expect(plinth(cutout.reading) > plinth(near.reading), 'the cutout admits part of the beam back');
		// The cut-out is base-colour alpha (no alphaMap): textured, so provisional, with no channel label.
		expect(cutout.stats.bounce.d1.labels.includes('textured-reflectance') && cutout.stats.bounce.d1.quality === 'provisional',
			'a textured import is published provisional');
		const remoteBefore = await stats();
		await set({ remote: 1 });
		const remote = await measure('remote-blocker', { reference: false });
		expect(remote.stats.bounce.publications > remoteBefore.bounce.publications, 'a remote blocker republishes');

		// 9 · Detached Preview pauses work and resumes the same product.
		await set({ remote: 0 });
		await page.evaluate(() => window.lf6.preview(true));
		await page.waitForFunction(() => !window.lf6.stats().work);
		const quiet = await stats();
		await page.waitForTimeout(500);
		const paused = await stats();
		expect(paused.faces === quiet.faces && paused.bounce.publications === quiet.bounce.publications, 'Preview pauses optical work');
		await page.evaluate(() => window.lf6.preview(false));
		const resumed = await measure('resumed', { reference: false });
		same(resumed, cutout, 0.01, scale(initial), 'resume');

		// 10 · Cold Save/Load reproduces the epoch.
		const saved = await page.evaluate(() => window.lf6.state());
		await open(`?state=${encodeURIComponent(JSON.stringify(saved))}`);
		const cold = await measure('cold-load', { reference: false });
		same(cold, resumed, 0.01, scale(initial), 'cold Save/Load');

		// 11 · A fresh detached Preview Canvas publishes its own D1 product.
		await page.addInitScript(() => {
			window.__BISKIQ_PERF__ = { enabled: true };
		});
		await page.goto(url('?preview'));
		await page.waitForFunction(() => window.__BISKIQ_PERF_RECORDS__?.some((r) => r.name === 'skylight:bounce' && r.detail.level === 'fine'), null, { timeout: 180_000 });
		const preview = await page.evaluate(() => window.__BISKIQ_PERF_RECORDS__.filter((r) => r.name === 'skylight:bounce'));
		expect(preview.some((r) => r.detail.backend === backend), 'fresh Preview publishes its own D1 product');
		expect(!errors.length, 'no browser or GPU validation errors');

		const scenarios = [initial, orbited, closed, vivid, undone, redone, recovered, lit, dark, far, near, cutout, remote, resumed, cold];
		reports[backend] = {
			backend,
			firstMs,
			scenarios: Object.fromEntries(scenarios.map(({ name, state, stats: s, reading, reference }) => [name, { state, reading, reference, bounce: s.bounce }])),
			direct,
			bleed,
			duringSolve,
			preview,
			errors,
			failures: failures.filter((m) => m.startsWith(backend)),
		};
		await writeFile(join(output, `${backend}.json`), JSON.stringify(reports[backend], null, 2));
		console.log(backend, JSON.stringify({ failures: reports[backend].failures, firstMs, bleed, duringSolve }));
		await page.close();
	}
	// D1 runs on the CPU worker, so both backends display the same product.
	const [a, b] = Object.values(reports);
	if (a && b) {
		const base = a.scenarios['open-west'].reference.exposed.mean;
		for (const name of Object.keys(a.scenarios)) {
			const worst = Math.max(...PATCHES.map((p) => Math.abs(a.scenarios[name].reading[p].mean - b.scenarios[name].reading[p].mean)));
			if (worst > 0.02 * base) failures.push(`parity: ${name} differs by ${((100 * worst) / base).toFixed(2)}% of exposed`);
		}
	}
} finally {
	await browser.close();
}
await writeFile(join(output, 'failures.json'), JSON.stringify(failures, null, 2));
if (failures.length) {
	console.error(failures.join('\n'));
	process.exitCode = 1;
}

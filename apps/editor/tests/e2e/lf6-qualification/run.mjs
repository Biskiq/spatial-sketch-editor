import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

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
const references = new Map();
const reports = {};
try {
	for (const backend of (process.env.LF6_BACKENDS ?? 'webgpu,webgl2').split(',')) {
		const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
		const errors = [];
		const error = (message) => {
			errors.push(String(message));
			if (errors.length < 6) console.error(backend, String(message).slice(0, 2500));
		};
		page.on('console', (message) => {
			if (message.type() === 'error') error(message.text());
		});
		page.on('pageerror', error);
		if (backend === 'webgl2') {
			await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
		}
		const expect = (ok, message) => {
			if (!ok) failures.push(`${backend}: ${message}`);
		};
		const open = async (query) => {
			await page.goto(url(query));
			await page.waitForFunction(() => window.lf6?.ready(), null, { timeout: 60_000 });
		};
		const stats = () => page.evaluate(() => window.lf6.stats());
		const settle = () =>
			page.waitForFunction(() => {
				const s = window.lf6.stats();
				if (s?.failed || s?.bounce?.failed) return true;
				return !s?.work && s?.installed?.level === 'settled' && (s.bounce.installed || s.bounce.withheld);
			}, null, { timeout: 180_000 });
		const set = (partial) => page.evaluate((next) => window.lf6.set(next), partial);
		/** Settled readings with the matched reference for the same frozen state. */
		const measure = async (name, { reference = true } = {}) => {
			await settle();
			const [after, reading, state] = await Promise.all([
				stats(),
				page.evaluate(() => window.lf6.read()),
				page.evaluate(() => window.lf6.state()),
			]);
			const key = JSON.stringify(state);
			if (reference && !references.has(key)) {
				references.set(key, await page.evaluate((options) => window.lf6.reference(options), REFERENCE));
			}
			expect(!after.failed && !after.bounce.failed, `${name}: settled without failure`);
			expect(after.bounce.unsupportedParticipants === 0, `${name}: every participant has a capture variant`);
			return { name, state, stats: after, reading, reference: references.get(key)?.patches ?? null };
		};
		const scale = (scenario) => scenario.reference.exposed.mean;
		/** Absolute irradiance error against the fixed exposed grey reference. */
		const matches = (scenario, names = PATCHES, limit = 0.1, base = scale(scenario)) => {
			for (const name of names) {
				const read = scenario.reading[name].mean;
				const want = scenario.reference[name].mean;
				expect(Math.abs(read - want) <= limit * base,
					`${scenario.name}/${name}: |${read.toFixed(1)} − ${want.toFixed(1)}| ≤ ${limit} × ${base.toFixed(1)}`);
				expect(scenario.reference[name].repeatRange <= 0.01 * base,
					`${scenario.name}/${name}: reference repeat range below 1% of the scale`);
			}
		};
		const sealed = (scenario, base) => {
			for (const name of INTERIOR) {
				expect(scenario.reading[name].median <= 0.01 * base, `${scenario.name}/${name}: median ≤1%`);
				expect(scenario.reading[name].p95 <= 0.01 * base, `${scenario.name}/${name}: p95 ≤1%`);
			}
		};
		const same = (a, b, limit, base, label) => {
			for (const name of PATCHES) {
				const delta = Math.max(...a.reading[name].rgb.map((value, k) => Math.abs(value - b.reading[name].rgb[k])));
				expect(delta <= limit * base, `${label}/${name}: ${delta.toFixed(2)} ≤ ${limit} × ${base.toFixed(1)}`);
			}
		};
		const chroma = (rgb) => rgb[0] / rgb[1];
		const idle = async (label) => {
			const before = await stats();
			await page.waitForTimeout(1000);
			const after = await stats();
			expect(after.faces === before.faces && after.bounce.faces === before.bounce.faces
				&& after.surface.captures === before.surface.captures, `${label}: idle issues no optical work`);
			return { faces: after.faces - before.faces, bounceFaces: after.bounce.faces - before.bounce.faces };
		};

		// 1 · Cold first epoch: west skylight open, neutral finishes, day.
		await open('');
		assert.equal(await page.evaluate(() => window.lf6.backend), backend);
		// 0 · The capture lobe on representative physical finishes, this backend.
		const pbr = await page.evaluate(() => window.lf6.pbr());
		for (const [name, rows] of Object.entries(pbr.finishes)) {
			for (const { mu, measured, expected } of rows)
				expect(Math.abs(measured - expected) <= 0.005, `pbr: ${name} at μ ${mu}: ${measured.toFixed(4)} vs ${expected.toFixed(4)}`);
		}
		for (const [name, black] of Object.entries(pbr.unqualified)) expect(black, `pbr: ${name} is unqualified`);
		if (backend === 'webgl2') {
			// LF6 qualifies on WebGPU only. WebGL2 withholds the bounce and its
			// display must be exactly LF5's direct-sky field, never a partial bounce.
			const degraded = {};
			for (const [name, state] of [['open-west', {}], ['sealed', { opening: 'sealed' }], ['vivid', { opening: 'west', vivid: true }]]) {
				if (Object.keys(state).length) await set(state);
				const scenario = await measure(name, { reference: false });
				const direct = await page.evaluate(() => window.lf6.readDirect());
				const worst = Math.max(...PATCHES.map((patch) => Math.abs(scenario.reading[patch].mean - direct[patch].mean)));
				expect(scenario.stats.bounce.withheld && !scenario.stats.bounce.installed && scenario.stats.bounce.faces === 0,
					`${name}: bounce withheld with no capture work`);
				expect(worst <= 1e-3 * Math.max(direct.exposed.mean, 1), `${name}: display equals LF5 (${worst.toFixed(3)} lx)`);
				degraded[name] = { reading: scenario.reading, bounce: scenario.stats.bounce };
			}
			await page.screenshot({ path: join(output, `${backend}-withheld.png`) });
			expect(!errors.length, 'no browser or GPU validation errors');
			const report = { backend, withheld: degraded, pbr, errors, failures: failures.filter((m) => m.startsWith(backend)) };
			reports[backend] = report;
			await writeFile(join(output, `${backend}.json`), JSON.stringify(report, null, 2));
			console.log(backend, JSON.stringify({ failures: report.failures }));
			await page.close();
			continue;
		}
		const initial = await measure('open-west');
		matches(initial);
		await page.screenshot({ path: join(output, `${backend}-open-west.png`) });
		const idleWork = await idle('open-west');

		// 2 · Camera independence: an orbit consumes the installed field.
		const orbitGaps = [];
		for (let step = 0; step < 6; step += 1) {
			await page.evaluate((s) => window.lf6.orbit(s), step);
			orbitGaps.push(await page.evaluate(() => window.lf6.frameGaps(150)));
		}
		const orbited = await measure('orbited', { reference: false });
		expect(orbited.stats.bounce.publications === initial.stats.bounce.publications
			&& orbited.stats.bounce.faces === initial.stats.bounce.faces
			&& orbited.stats.faces === initial.stats.faces, 'orbit issues no optical work');
		same(initial, orbited, 1e-4, scale(initial), 'orbit');
		await page.screenshot({ path: join(output, `${backend}-orbit.png`) });

		// 3 · Move the opening: falloff follows the light to the east skylight.
		await set({ opening: 'east' });
		const moved = await measure('open-east');
		matches(moved);
		for (const name of INTERIOR) {
			const want = moved.reference[name].mean - initial.reference[name].mean;
			const got = moved.reading[name].mean - initial.reading[name].mean;
			if (Math.abs(want) > 0.02 * scale(initial)) {
				expect(Math.sign(got) === Math.sign(want), `${name}: moving the opening changes it with the reference's sign`);
			}
		}

		// 4 · Close the opening: removed energy disappears, no bounce survives.
		await set({ opening: 'sealed' });
		const closed = await measure('sealed');
		sealed(closed, initial.reading.exposed.median);
		matches(closed, ['exposed']);
		await page.screenshot({ path: join(output, `${backend}-sealed.png`) });

		// 5 · Vivid wall over a neutral plinth: colour bleed of the expected sign.
		await set({ opening: 'west', vivid: true });
		const frameDuringBounce = page.evaluate(() => window.lf6.frameGaps(1500));
		const vivid = await measure('vivid');
		const bounceGaps = await frameDuringBounce;
		matches(vivid);
		const bleed = {
			neutral: chroma(initial.reading['plinth-face'].rgb),
			vivid: chroma(vivid.reading['plinth-face'].rgb),
			referenceNeutral: chroma(initial.reference['plinth-face'].rgb),
			referenceVivid: chroma(vivid.reference['plinth-face'].rgb),
		};
		expect(bleed.vivid > 1.5 * bleed.neutral && bleed.referenceVivid > 1.5 * bleed.referenceNeutral,
			'the vivid Finish reddens the neutral plinth');
		expect(Math.abs(bleed.vivid - bleed.referenceVivid) <= 0.1 * bleed.referenceVivid, 'bleed chroma within 10% of the reference');
		await page.screenshot({ path: join(output, `${backend}-vivid.png`) });

		// 6 · Cyclic Undo/Redo returns the same accepted products.
		await set({ vivid: false });
		const undone = await measure('undo', { reference: false });
		same(undone, initial, 0.01, scale(initial), 'undo');
		await set({ vivid: true });
		const redone = await measure('redo', { reference: false });
		same(redone, vivid, 0.01, scale(initial), 'redo');

		// 7 · Commit then Undo during the bounce: cancel, never install the stale result.
		const before = await stats();
		await set({ vivid: false });
		const detached = await page.waitForFunction(() => !window.lf6.stats().bounce.installed, null, { timeout: 2000 })
			.then(() => true, () => false);
		expect(detached, 'an accepted radiance edit detaches the bounce before its next frame settles');
		await page.waitForFunction((faces) => window.lf6.stats().bounce.faces > faces, before.bounce.faces, { timeout: 60_000 });
		await set({ vivid: true });
		const recovered = await measure('cancelled', { reference: false });
		expect(recovered.stats.bounce.cancellations + recovered.stats.bounce.superseded
			> before.bounce.cancellations + before.bounce.superseded, 'the superseded bounce was cancelled');
		expect(recovered.stats.bounce.publications === before.bounce.publications + 1,
			'only the final accepted state was published');
		same(recovered, vivid, 0.01, scale(initial), 'after cancellation');

		// 8 · Practical at night: its reflected light appears and disappears.
		await set({ opening: 'sealed', vivid: false, night: true, practical: true });
		const lit = await measure('night-practical');
		const lamp = Math.max(...INTERIOR.map((name) => lit.reference[name].mean));
		matches(lit, INTERIOR, 0.1, lamp);
		await page.screenshot({ path: join(output, `${backend}-night-practical.png`) });
		await set({ practical: false });
		const dark = await measure('night-off');
		sealed(dark, lamp);

		// 9 · Late imported occluder, then moved into the Sun beam.
		await set({ night: false, opening: 'west', vivid: true });
		await settle();
		const late = await stats();
		await page.evaluate(() => window.lf6.loadOccluder('far'));
		const far = await measure('occluder-far');
		expect(far.stats.bounce.publications > late.bounce.publications,
			'the late import invalidates and republishes the bounce');
		matches(far);
		await set({ occluder: 'near' });
		const near = await measure('occluder-near');
		matches(near);
		const drop = (s) => s['plinth-face'].mean;
		expect(drop(near.reading) < 0.8 * drop(far.reading) && drop(near.reference) < 0.8 * drop(far.reference),
			'the occluder in the beam removes reflected light from the plinth');
		await page.screenshot({ path: join(output, `${backend}-occluder.png`) });

		// 9b · Late alpha decode: the occluder's texture decodes in place (same
		// mesh, material and texture; new image and source version).
		const solid = await stats();
		await page.evaluate(() => window.lf6.decodeCutout());
		const cutout = await measure('occluder-cutout');
		expect(cutout.stats.bounce.publications > solid.bounce.publications, 'late alpha coverage republishes the bounce');
		matches(cutout);
		expect(drop(cutout.reading) > drop(near.reading) && drop(cutout.reading) < drop(far.reading)
			&& drop(cutout.reference) > drop(near.reference), 'the cutout admits part of the beam back');

		// 10 · A blocker moved in another space still invalidates the whole product.
		const remoteBefore = await stats();
		await set({ remote: 1 });
		const remote = await measure('remote-blocker');
		expect(remote.stats.bounce.publications > remoteBefore.bounce.publications, 'remote blocker republishes the bounce');
		matches(remote);

		// 11 · Detached Preview pauses work and resumes the same product.
		await set({ remote: 0 });
		await page.waitForFunction((faces) => window.lf6.stats().faces > faces || window.lf6.stats().bounce.faces > 0,
			remote.stats.faces);
		await page.evaluate(() => window.lf6.preview(true));
		await page.waitForFunction(() => !window.lf6.stats().work);
		const quiet = await stats();
		await page.waitForTimeout(300);
		const paused = await stats();
		expect(paused.faces === quiet.faces && paused.bounce.faces === quiet.bounce.faces, 'Preview pauses optical work');
		await page.evaluate(() => window.lf6.preview(false));
		const resumed = await measure('resumed', { reference: false });
		same(resumed, cutout, 0.01, scale(initial), 'resume');

		// 12 · Cold Save/Load of the authored state reproduces the epoch.
		const saved = await page.evaluate(() => window.lf6.state());
		await open(`?state=${encodeURIComponent(JSON.stringify(saved))}`);
		const cold = await measure('cold-load', { reference: false });
		same(cold, resumed, 0.01, scale(initial), 'cold Save/Load');
		expect(!errors.length, 'no browser or GPU validation errors');

		// 13 · A fresh detached Preview installs its own bounce epoch.
		await page.addInitScript(() => {
			window.__BISKIQ_PERF__ = { enabled: true };
		});
		await page.goto(url('?preview'));
		await page.waitForFunction(() => window.__BISKIQ_PERF_RECORDS__?.some((record) => record.name === 'skylight:bounce'),
			null, { timeout: 90_000 });
		const preview = await page.evaluate(() => window.__BISKIQ_PERF_RECORDS__.filter((record) => record.name.startsWith('skylight:')));
		expect(preview.some((record) => record.name === 'skylight:bounce' && record.detail.backend === backend),
			'fresh detached Preview installs its own bounce');
		await page.screenshot({ path: join(output, `${backend}-preview.png`) });
		expect(!errors.length, 'no Preview browser or GPU validation errors');

		const scenarios = [initial, orbited, moved, closed, vivid, undone, redone, recovered, lit, dark, far, near, cutout, remote, resumed, cold];
		const report = {
			backend,
			scenarios: Object.fromEntries(scenarios.map(({ name, state, stats: s, reading, reference }) => [
				name,
				{ state, reading, reference, bounce: s.bounce, lf5: { tiers: s.tiers, surface: s.surface, faces: s.faces } },
			])),
			bleed,
			pbr,
			lamp,
			idleWork,
			viewport: { orbit: orbitGaps, duringBounce: bounceGaps },
			preview,
			errors,
			failures: failures.filter((message) => message.startsWith(backend)),
		};
		reports[backend] = report;
		await writeFile(join(output, `${backend}.json`), JSON.stringify(report, null, 2));
		console.log(backend, JSON.stringify({ failures: report.failures, bleed, viewport: report.viewport.duringBounce }));
		await page.close();
	}
	// Cross-backend parity applies only where both backends run the bounce.
	const backends = Object.values(reports).filter((report) => report.scenarios);
	if (backends.length === 2) {
		const [a, b] = backends;
		const parity = {};
		for (const name of Object.keys(a.scenarios)) {
			const base = a.scenarios['open-west'].reference.exposed.mean;
			const worst = Math.max(...PATCHES.map((patch) => Math.abs(a.scenarios[name].reading[patch].mean - b.scenarios[name].reading[patch].mean)));
			parity[name] = worst / base;
			if (worst > 0.02 * base) failures.push(`parity: ${name} differs by ${(100 * worst / base).toFixed(2)}% of exposed`);
		}
		await writeFile(join(output, 'parity.json'), JSON.stringify(parity, null, 2));
	}
} finally {
	await browser.close();
}
assert.deepEqual(failures, []);

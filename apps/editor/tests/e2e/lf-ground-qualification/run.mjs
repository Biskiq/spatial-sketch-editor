// LF ground qualification: final-canvas witnesses for the ground repair.
//   npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
//   node tests/e2e/lf-ground-qualification/run.mjs /tmp/lf-ground
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = process.env.LFG_PORT ?? '5355';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the qualification evidence');
await mkdir(output, { recursive: true });

const utc = (hour, minute) => Math.floor(Date.UTC(2025, 2, 20, hour, minute) / 1000);
const INSTANTS = { noon: utc(16, 20), golden: utc(22, 30), civilDusk: utc(23, 40) };
// World points on the final canvas (exterior pose).
const POINTS = {
	open: [5.5, 0, 12], openWest: [-5, 0, 9], openEast: [16, 0, 9],
	court1: [5.5, 0, 1], court2: [5.5, 0, 2.5], courtEdge: [5.5, 0, 3.9],
	outside1: [5.5, 0, 4.4], outside2: [5.5, 0, 5.5], outside3: [5.5, 0, 7.5],
	roof: [2, 3.1, 2],
};
const INTERIOR = { floor: [1.2, 0.1, 2.8], wall: [0.1, 1.4, 2.6] };
const srgb = (x) => {
	const v = Math.max(0, Math.min(1, x));
	return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
};
const luma = (rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
// The presenter's transfer (reproduction.ts): scene-linear × gain → spatial-v1
// shoulder (above the 0.75 knee, on the max channel) → sRGB OETF → 8 bits.
const KNEE = 0.75;
const shoulder = (rgb, response) => {
	if (response !== 'spatial') return rgb.map((v) => Math.min(1, Math.max(0, v)));
	const m = Math.max(...rgb);
	if (m <= KNEE) return rgb;
	const d = m - KNEE;
	const s = KNEE + ((1 - KNEE) * d) / (d + 1 - KNEE);
	return rgb.map((v) => (v * s) / m);
};
const present = (linear, response) => shoulder(linear, response).map(srgb);
const decode = (code) => { const e = code / 255; return e <= 0.04045 ? e / 12.92 : ((e + 0.055) / 1.055) ** 2.4; };
/** Invert the presenter: 8-bit sRGB → exposed scene-linear (shoulder undone). */
const unpresent = (rgb, response) => {
	const shown = rgb.map(decode);
	const m = Math.max(...shown);
	if (response !== 'spatial' || m <= KNEE) return shown;
	const t = m - KNEE;
	const d = (t * (1 - KNEE)) / (1 - KNEE - t);
	return shown.map((v) => (v * (KNEE + d)) / m);
};
// Courtyard ground: LF5 sky (never more than open sky) plus, on WebGPU, LF6's one
// bounce off the white walls, within 10 % (+3 levels) of open ground in code value.
const courtWithin = (court, open, backend) => luma(court) <= luma(open) * (backend === 'webgpu' ? 1.1 : 1) + 3;
const same = (a, b, tolerance) => a.every((v, c) => Math.abs(v - b[c]) <= tolerance);
// E1: open ground seen through the World's aerial perspective, T·groundRadiance + S,
// graded by the look gain; one expectation per world point.
const viewedGround = async (page, points, gain) => {
	const linear = await page.evaluate((p) => window.lfg.viewedGround(Object.values(p)), points);
	return Object.fromEntries(Object.keys(points).map((key, i) => [key, linear[i].map((value) => srgb(value * gain))]));
};

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
const failures = [];
const reports = {};
try {
	for (const backend of ['webgpu', 'webgl2']) {
		for (const response of ['calibrated', 'spatial']) {
			const tag = `${backend}-${response}`;
			const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
			const errors = [];
			page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
			page.on('pageerror', (error) => errors.push(String(error)));
			if (backend === 'webgl2') await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
			await page.goto(`http://localhost:${port}/tests/e2e/lf-ground-qualification/index.html?response=${response}`);
			await page.waitForFunction(() => window.lfg !== undefined, null, { timeout: 60_000 });
			assert.equal(await page.evaluate(() => window.lfg.backend), backend);
			const expect = (ok, message) => { if (!ok) failures.push(`${tag}: ${message}`); };
			// Settled on a product newer than `after` (an LF5 installed key), when given.
			const settled = (after) => page.waitForFunction((previous) => {
				const s = window.lfg.state();
				const k = window.lfg.stats();
				if (s.kind !== 'geographic') return !s.pending && s.kind !== null;
				return !s.pending && s.quality === 'full' && (k?.failed || (!k?.work && k?.installed?.level === 'settled' && k.installed.key !== previous));
			}, after ?? null, { timeout: 120_000 }).then(() => page.evaluate(() => window.lfg.redraw()));
			const shoot = async (name, points) => {
				const at = await page.evaluate((p) => window.lfg.project(Object.values(p)), points);
				const buffer = await page.screenshot({ path: join(output, `${tag}-${name}.png`) });
				const image = sharp(buffer);
				const { width } = await image.metadata();
				const raw = await image.removeAlpha().raw().toBuffer();
				const read = {};
				Object.keys(points).forEach((key, index) => {
					const { x, y } = at[index];
					const acc = [0, 0, 0]; let n = 0;
					for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
						const i = ((Math.round(y) + dy) * width + Math.round(x) + dx) * 3;
						acc[0] += raw[i]; acc[1] += raw[i + 1]; acc[2] += raw[i + 2]; n++;
					}
					read[key] = acc.map((v) => Math.round(v / n));
				});
				return read;
			};
			const report = { backend, response, instants: {}, errors };
			await settled();
			for (const [name, instant] of Object.entries(INSTANTS)) {
				const previous = await page.evaluate(() => window.lfg.stats()?.installed?.key);
				const changed = (await page.evaluate(() => window.lfg.state().sunAltitude)) !== null;
				await page.evaluate((t) => window.lfg.setTime(t), instant);
				await settled(changed && name !== 'noon' ? previous : undefined);
				const state = await page.evaluate(() => window.lfg.state());
				const canvas = await shoot(name, POINTS);
				const snapshot = await page.evaluate((p) => window.lfg.snapshot(Object.values(p)), POINTS);
				await page.evaluate(() => window.lfg.redraw());
				const viewed = await viewedGround(page, POINTS, state.gain);
				const expected = viewed.open;
				report.instants[name] = { state, canvas, snapshot, expected, viewed };
				expect(Math.abs(state.exposure - state.gain) <= 1e-9 * Math.max(1, state.gain) || state.gain === 1, `${name}: presenter exposure is the look gain`);
				for (const key of ['open', 'openWest', 'openEast']) {
					expect(canvas[key].every((v, c) => Math.abs(v - viewed[key][c]) <= 4), `${name}: ${key} ${canvas[key]} ≈ graded viewed ground ${viewed[key]}`);
				}
				expect(luma(canvas.open) >= 20, `${name}: open ground is visible (${canvas.open})`);
				for (const key of ['court1', 'court2', 'courtEdge']) {
					expect(luma(canvas[key]) > 0 && courtWithin(canvas[key], canvas.open, backend), `${name}: courtyard ${key} ${canvas[key]} lit, within open ground plus bounce`);
				}
				// Negative control: a second open-sky term stacked on the lattice read
				// doubles scene-linear illumination. After the OETF (and the Spatial
				// shoulder) that is ≈ +30–40 % in code value, not 2×; the check must
				// still refuse it at this operating point.
				const openLinear = unpresent(canvas.open, response);
				const doubled = present(openLinear.map((v) => 2 * v), response);
				const courtLinear = unpresent(canvas.court2, response);
				report.instants[name].doubling = { doubled, codeRatio: luma(doubled) / luma(canvas.open), courtLinearRatio: luma(courtLinear) / luma(openLinear) };
				expect(!courtWithin(doubled, canvas.open, backend), `${name}: allowance refuses a doubled open-sky term (${doubled} vs open ${canvas.open})`);
				expect(snapshot !== null && snapshot.encoding === 'srgb8' || state.gain === 1, `${name}: graded snapshot`);
				Object.keys(POINTS).forEach((key, index) => {
					const s = snapshot?.pixels[index];
					if (s === null) return; // outside the snapshot's 16:10 frame
					expect(s && s.every((v, c) => Math.abs(v - canvas[key][c]) <= 6), `${name}: snapshot ${key} ${s} ≈ canvas ${canvas[key]}`);
				});
			}
			const dusk = report.instants.civilDusk.state.sunAltitude;
			expect(dusk < 0 && dusk > -6, `civil dusk Sun altitude ${dusk}`);

			// Enclosed receiver at civil dusk (no direct Sun): sealed Rooms stay dark.
			await page.evaluate(() => { window.lfg.pose('interior'); return window.lfg.redraw(); });
			const interior = await shoot('civilDusk-interior', INTERIOR);
			report.interior = interior;
			for (const key of Object.keys(INTERIOR)) {
				expect(luma(interior[key]) <= Math.max(3, 0.02 * luma(report.instants.civilDusk.canvas.open)), `sealed ${key} ${interior[key]} stays dark`);
			}
			await page.evaluate(() => { window.lfg.pose('exterior'); return window.lfg.redraw(); });

			// Exposure-only edits: no optical or visibility work, graded ground follows.
			const before = await page.evaluate(() => ({ producer: window.lfg.producer(), stats: window.lfg.stats() }));
			await page.evaluate(() => window.lfg.setHold(-12));
			await page.evaluate(() => window.lfg.redraw());
			const held = await page.evaluate(() => window.lfg.state());
			const heldCanvas = await shoot('civilDusk-held', { open: POINTS.open });
			const after = await page.evaluate(() => ({ producer: window.lfg.producer(), stats: window.lfg.stats() }));
			report.held = { state: held, canvas: heldCanvas, before, after };
			expect(after.producer.fullBuilds === before.producer.fullBuilds && after.producer.coarseBuilds === before.producer.coarseBuilds, 'exposure-only: zero optical builds');
			expect(after.stats.faces === before.stats.faces && after.stats.publications === before.stats.publications, 'exposure-only: zero skylight work');
			expect(held.gain === 2 ** -12 && Math.abs(held.exposure - held.gain) < 1e-12, 'held gain reaches the presenter');
			await page.evaluate(() => window.lfg.setHold(null));

			// A geographic edit during a held (genuinely pending) evaluation keeps one
			// coherent frame; after release the final frame is one new generation.
			const pendingEdit = async (label, instant, points = POINTS) => {
				const previousKey = await page.evaluate(() => window.lfg.stats()?.installed?.key);
				const steady = await page.evaluate(() => window.lfg.state());
				const steadyCanvas = await shoot(`${label}-before`, points);
				const servedBefore = await page.evaluate((p) => window.lfg.served(Object.values(p)), points);
				await page.evaluate(() => window.lfg.hold());
				await page.evaluate((t) => window.lfg.setTime(t), instant);
				await page.evaluate(() => window.lfg.redraw());
				const during = await page.evaluate(() => window.lfg.state());
				const duringKey = await page.evaluate(() => window.lfg.stats()?.installed?.key);
				const duringCanvas = await shoot(`${label}-during`, points);
				const servedDuring = await page.evaluate((p) => window.lfg.served(Object.values(p)), points);
				const stillHeld = await page.evaluate(() => window.lfg.state().pending);
				await page.evaluate(() => window.lfg.release());
				await settled(previousKey);
				const next = await page.evaluate(() => window.lfg.state());
				const nextKey = await page.evaluate(() => window.lfg.stats()?.installed?.key);
				const nextCanvas = await shoot(`${label}-after`, points);
				const servedAfter = await page.evaluate((p) => window.lfg.served(Object.values(p)), points);
				expect(during.pending && stillHeld, `${label}: the held edit is pending`);
				expect(during.opticalKey === steady.opticalKey && during.gain === steady.gain && during.exposure === steady.exposure, `${label}: pending keeps the accepted product and its gain`);
				expect(duringKey === previousKey, `${label}: pending keeps the accepted lattice (${duringKey})`);
				for (const key of Object.keys(points)) {
					expect(same(duringCanvas[key], steadyCanvas[key], 2), `${label}: pending ${key} ${duringCanvas[key]} = accepted ${steadyCanvas[key]}`);
				}
				expect(next.opticalKey !== steady.opticalKey && Math.abs(next.exposure - next.gain) <= 1e-9 * next.gain, `${label}: the next product lands with its own gain`);
				expect(typeof nextKey === 'string' && nextKey.includes(next.opticalKey), `${label}: the final lattice is the shown product's (${nextKey})`);
				const expected = (await viewedGround(page, { open: points.open }, next.gain)).open;
				expect(same(nextCanvas.open, expected, 4), `${label}: final open ground ${nextCanvas.open} ≈ ${expected}`);
				for (const key of ['court1', 'court2', 'courtEdge'].filter((k) => k in points)) {
					expect(courtWithin(nextCanvas[key], nextCanvas.open, backend), `${label}: final courtyard ${key} ${nextCanvas[key]} within open ${nextCanvas.open}`);
				}
				// The Experience snapshot service follows the product shown at each moment.
				Object.keys(points).forEach((key, index) => {
					for (const [phase, served, canvas] of [['before', servedBefore, steadyCanvas], ['during', servedDuring, duringCanvas], ['after', servedAfter, nextCanvas]]) {
						const s = served?.pixels[index];
						if (s === null) continue;
						expect(s && same(s, canvas[key], 6), `${label}: ${phase} served snapshot ${key} ${s} ≈ canvas ${canvas[key]}`);
					}
				});
				return { steady, during, duringKey, previousKey, next, nextKey, expected, steadyCanvas, duringCanvas, nextCanvas, servedBefore, servedDuring, servedAfter };
			};
			const duskKey = await page.evaluate(() => window.lfg.stats()?.installed?.key);
			await page.evaluate((t) => window.lfg.setTime(t), INSTANTS.noon);
			await settled(duskKey);
			report.pending = await pendingEdit('pending', INSTANTS.golden + 600);

			// Held-exposure civil-dusk witness: exposure held at the noon baseline, a
			// pending edit to civil dusk retains noon, then lands near-black at noon gain.
			const goldenKey = await page.evaluate(() => window.lfg.stats()?.installed?.key);
			await page.evaluate((t) => window.lfg.setTime(t), INSTANTS.noon);
			await settled(goldenKey);
			const noonGain = await page.evaluate(() => window.lfg.state().gain);
			await page.evaluate((ev) => window.lfg.setHold(ev), Math.log2(noonGain));
			await page.evaluate(() => window.lfg.redraw());
			const heldDusk = await pendingEdit('held-dusk', INSTANTS.civilDusk + 300);
			report.heldDusk = heldDusk;
			expect([heldDusk.next.gain, heldDusk.steady.gain].every((g) => Math.abs(g - noonGain) <= 1e-12 * noonGain), 'held-dusk: the noon gain holds across the edit');
			const duskLinear = (await page.evaluate((p) => window.lfg.viewedGround([p]), POINTS.open))[0].map((value) => value * noonGain);
			const openShown = unpresent(heldDusk.nextCanvas.open, response);
			expect(duskLinear.every((v, c) => Math.abs(openShown[c] - v) <= Math.max(2 / 255 / 12.92, 0.15 * v)), `held-dusk: open ground linear ${openShown.map((v) => v.toExponential(2))} ≈ ${duskLinear.map((v) => v.toExponential(2))}`);
			expect(luma(heldDusk.nextCanvas.open) <= 12, `held-dusk: open ground is near-black at noon gain (${heldDusk.nextCanvas.open})`);
			await page.evaluate(() => window.lfg.setHold(null));

			// Empty World: deleting the last geometry publishes a valid no-lattice
			// outcome (not a stuck pending, not a failure), forgets the obsolete
			// lattice extent, and later geographic edits still publish.
			const GROUND = { open: POINTS.open, openWest: POINTS.openWest, court1: POINTS.court1, court2: POINTS.court2, courtEdge: POINTS.courtEdge, outside1: POINTS.outside1 };
			const published = (level, after) => page.waitForFunction(([want, previous]) => {
				const s = window.lfg.state();
				const k = window.lfg.stats();
				return !s.pending && !k?.work && k?.installed?.level === want && k.installed.key.includes(s.opticalKey) && k.installed.key !== previous;
			}, [level, after ?? null], { timeout: 120_000 }).then(() => page.evaluate(() => window.lfg.redraw()));
			const groundMatches = async (label, canvas, state) => {
				const viewed = await viewedGround(page, GROUND, state.gain);
				for (const key of Object.keys(GROUND)) {
					expect(same(canvas[key], viewed[key], 4), `${label}: ${key} ${canvas[key]} ≈ viewed open ground ${viewed[key]} (no obsolete lattice extent)`);
				}
				return viewed.open;
			};
			await page.evaluate(() => window.lfg.setGeometry(false));
			await published('empty');
			const emptyState = await page.evaluate(() => window.lfg.state());
			const emptyCanvas = await shoot('empty', GROUND);
			const emptyExpected = await groundMatches('empty', emptyCanvas, emptyState);
			const emptyStats = await page.evaluate(() => window.lfg.stats());
			expect(!emptyStats.failed, `empty: no failure (${emptyStats.failed})`);
			const emptyKey = emptyStats.installed.key;
			await page.evaluate((t) => window.lfg.setTime(t), INSTANTS.golden + 1200);
			await published('empty', emptyKey).catch(() => expect(false, 'empty: a geographic edit publishes (not blocked by the gate)'));
			const emptyEdit = await page.evaluate(() => window.lfg.state());
			const emptyEditCanvas = await shoot('empty-edit', GROUND);
			expect(emptyEdit.opticalKey !== emptyState.opticalKey, 'empty: the edit lands a new product');
			await groundMatches('empty edit', emptyEditCanvas, emptyEdit);
			await page.evaluate(() => window.lfg.setGeometry(true));
			await published('settled'); // same product, now with its lattice
			const restored = await page.evaluate(() => window.lfg.state());
			const restoredCanvas = await shoot('restored', GROUND);
			const restoredExpected = restored.ground.map((value) => srgb(value * restored.gain));
			expect(same(restoredCanvas.open, restoredExpected, 4), `restored: open ground ${restoredCanvas.open} ≈ ${restoredExpected}`);
			for (const key of ['court1', 'court2', 'courtEdge']) {
				expect(courtWithin(restoredCanvas[key], restoredCanvas.open, backend), `restored: courtyard ${key} ${restoredCanvas[key]} within open ${restoredCanvas.open}`);
			}
			report.empty = { emptyState, emptyCanvas, emptyExpected, emptyEdit, emptyEditCanvas, restored, restoredCanvas };

			// Stylized control.
			await page.evaluate(() => window.lfg.stylized());
			await settled();
			report.stylized = { state: await page.evaluate(() => window.lfg.state()), canvas: await shoot('stylized', POINTS) };
			expect(report.stylized.state.exposure === 1 || response === 'spatial', 'stylized presents at unit gain');

			expect(!errors.length, `no browser or GPU errors (${errors.slice(0, 2).join(' | ')})`);
			report.failures = failures.filter((message) => message.startsWith(tag));
			reports[tag] = report;
			await writeFile(join(output, `${tag}.json`), JSON.stringify(report, null, 2));
			const brief = Object.fromEntries(Object.entries(report.instants).map(([k, v]) => [k, { alt: v.state.sunAltitude?.toFixed(1), gain: v.state.gain.toExponential(2), expected: v.expected, open: v.canvas.open, court: v.canvas.court2, edge: v.canvas.courtEdge, out: v.canvas.outside1, snapOpen: v.snapshot?.pixels[0] }]));
			console.log(tag, JSON.stringify({ brief, interior: report.interior, stylized: report.stylized.canvas.open, failures: report.failures }));
			await page.close();
		}
	}
} finally {
	await browser.close();
}
await writeFile(join(output, 'summary.json'), JSON.stringify({ failures }, null, 2));
assert.deepEqual(failures, []);

// E1 visible-output witness: final sRGB canvas and the graded Stage snapshot on
// both backends, for the qualification cases (noon, horizon, −3°, −6°, −12°,
// two lunar phases, a 3000 m site and an elevated camera). Every case checks:
//   sky misses  = present(gain · field(direction))        (no double atmosphere)
//   open ground = present(gain · (T(0,d)·Lg + S(0,d)))     (aerial perspective)
//   graded snapshot = final canvas at the same world points
// and records the product's photometric readings and evaluation costs.
//   npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
//   node tests/e2e/e1-qualification/witness.mjs /tmp/e1-witness
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = process.env.LFG_PORT ?? '5355';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the witness evidence');
await mkdir(output, { recursive: true });

const TORONTO = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };
const HIGH = { ...TORONTO, elevation: 3000 };
// Instants from the LF4 ephemeris (2025-03-20 dusk at Toronto; two Moons).
const CASES = [
	{ name: 'noon', site: TORONTO, t: 1742487600, body: 'sun' },
	{ name: 'horizon', site: TORONTO, t: 1742513138, body: 'sun' },
	{ name: 'sun-3', site: TORONTO, t: 1742514135, body: 'sun' },
	{ name: 'sun-6', site: TORONTO, t: 1742515134, body: 'sun' },
	{ name: 'sun-12', site: TORONTO, t: 1742517152, body: 'sun' },
	{ name: 'moon-full', site: TORONTO, t: 1744521600, body: 'moon' },
	{ name: 'moon-quarter', site: TORONTO, t: 1741308600, body: 'moon' },
	{ name: 'site3000-sun-3', site: HIGH, t: 1742514135, body: 'sun' },
	{ name: 'camera300-sun-3', site: TORONTO, t: 1742514135, body: 'sun', eyeHeight: 300 },
];
const CENTER = [5, 0, 2];

const srgb = (x) => {
	const v = Math.max(0, Math.min(1, x));
	return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
};
const KNEE = 0.75;
const shoulder = (rgb, response) => {
	if (response !== 'spatial') return rgb.map((v) => Math.min(1, Math.max(0, v)));
	const m = Math.max(...rgb);
	if (m <= KNEE) return rgb;
	const d = m - KNEE;
	const s = KNEE + ((1 - KNEE) * d) / (d + 1 - KNEE);
	return rgb.map((v) => (v * s) / m);
};
const present = (linear, gain, response) => shoulder(linear.map((v) => v * gain), response).map(srgb);
const worst = (a, b) => Math.max(...a.map((v, c) => Math.abs(v - b[c])));
const decode = (code) => { const e = code / 255; return e <= 0.04045 ? e / 12.92 : ((e + 0.055) / 1.055) ** 2.4; };
// Calibrated snapshots are linear 8-bit bytes before the shared sRGB encode
// (StageSnapshotRenderer): compare them in linear steps of 1/255.
const snapshotAgrees = (snapshot, canvas, response) => response === 'spatial'
	? worst(snapshot, canvas) <= 2
	: snapshot.every((v, c) => Math.abs(decode(v) - decode(canvas[c])) <= 1.5 / 255);

/** Pose toward the body's azimuth, pitched up 8°, the two Rooms between eye and sky. */
function framing(direction, eyeHeight) {
	const h = Math.hypot(direction[0], direction[2]) > 1e-6 ? [direction[0], 0, direction[2]] : [0, 0, -1];
	const len = Math.hypot(h[0], h[2]);
	const f = [h[0] / len, 0, h[2] / len];
	const side = [-f[2], 0, f[0]];
	const eye = [CENTER[0] - f[0] * 25, eyeHeight, CENTER[2] - f[2] * 25];
	const pitch = (eyeHeight > 10 ? -5 : 8) * (Math.PI / 180);
	const target = [eye[0] + f[0] * 10, eye[1] + Math.tan(pitch) * 10, eye[2] + f[2] * 10];
	const sky = {};
	for (const [label, el, az] of [['sky8', 8, 0], ['sky15', 15, 0], ['sky25', 25, 0], ['sky15L', 15, -30], ['sky15R', 15, 30]]) {
		if (eyeHeight > 10 && el > 15) continue;
		const a = (az * Math.PI) / 180;
		const e = (el * Math.PI) / 180;
		const dx = f[0] * Math.cos(a) + side[0] * Math.sin(a);
		const dz = f[2] * Math.cos(a) + side[2] * Math.sin(a);
		sky[label] = [eye[0] + 1000 * Math.cos(e) * dx, eye[1] + 1000 * Math.sin(e), eye[2] + 1000 * Math.cos(e) * dz];
	}
	// Open ground ahead, clear of the Rooms' shadows (20° below an elevated eye).
	const near = eyeHeight > 10 ? eyeHeight / Math.tan((20 * Math.PI) / 180) : 12;
	const ground = {
		groundL: [eye[0] + f[0] * near - side[0] * 8, 0, eye[2] + f[2] * near - side[2] * 8],
		groundR: [eye[0] + f[0] * near + side[0] * 8, 0, eye[2] + f[2] * near + side[2] * 8],
	};
	return { eye, target, sky, ground };
}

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
			page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
			page.on('pageerror', (e) => errors.push(String(e)));
			if (backend === 'webgl2') await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
			await page.goto(`http://localhost:${port}/tests/e2e/lf-ground-qualification/index.html?response=${response}&directional=1`);
			await page.waitForFunction(() => window.lfg !== undefined, null, { timeout: 60_000 });
			const expect = (ok, message) => { if (!ok) failures.push(`${tag}: ${message}`); };
			if ((await page.evaluate(() => window.lfg.backend)) !== backend) failures.push(`${tag}: backend mismatch`);
			const settled = (after) => page.waitForFunction((previous) => {
				const s = window.lfg.state();
				const k = window.lfg.stats();
				if (s.kind !== 'geographic') return false;
				// E1: the shown product is the qualified directional transport, not the preview.
				return !s.pending && s.quality === 'full' && s.validity?.transport === 'directional' && s.opticalKey !== previous && (k?.failed || (!k?.work && k?.installed?.level === 'settled'));
			}, after ?? null, { timeout: 180_000 }).then(() => page.evaluate(() => window.lfg.redraw()));
			const report = { backend, response, cases: {}, errors };
			await settled(null);
			let shown = { site: TORONTO, t: 1742487600 };
			for (const c of CASES) {
				const moved = shown.site !== c.site || shown.t !== c.t;
				shown = c;
				const previous = moved ? await page.evaluate(() => window.lfg.state().opticalKey) : null;
				const before = (await page.evaluate(() => window.lfg.timings())).length;
				const started = Date.now();
				await page.evaluate(([site, t]) => window.lfg.setSite(site, t), [c.site, c.t]);
				await settled(previous);
				const settleMs = Date.now() - started;
				const direction = await page.evaluate((b) => window.lfg.bodyDirection(b), c.body);
				const pose = framing(direction, c.eyeHeight ?? 1.6);
				await page.evaluate(([eye, target]) => window.lfg.lookFrom(eye, target), [pose.eye, pose.target]);
				await page.evaluate(() => window.lfg.redraw());
				const state = await page.evaluate(() => window.lfg.state());
				const readings = await page.evaluate(() => window.lfg.readings());
				const points = { ...pose.sky, ...pose.ground };
				const at = await page.evaluate((p) => window.lfg.project(Object.values(p)), points);
				const buffer = await page.screenshot({ path: join(output, `${tag}-${c.name}-canvas.png`) });
				const image = sharp(buffer);
				const { width } = await image.metadata();
				const raw = await image.removeAlpha().raw().toBuffer();
				const canvas = {};
				Object.keys(points).forEach((key, i) => {
					const acc = [0, 0, 0];
					for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
						const j = ((Math.round(at[i].y) + dy) * width + Math.round(at[i].x) + dx) * 3;
						acc[0] += raw[j]; acc[1] += raw[j + 1]; acc[2] += raw[j + 2];
					}
					canvas[key] = acc.map((v) => Math.round(v / 25));
				});
				const skyLinear = await page.evaluate((p) => window.lfg.skyToward(Object.values(p)), pose.sky);
				const groundLinear = await page.evaluate((p) => window.lfg.viewedGround(Object.values(p)), pose.ground);
				const expected = {};
				Object.keys(pose.sky).forEach((key, i) => { expected[key] = present(skyLinear[i], state.gain, response); });
				Object.keys(pose.ground).forEach((key, i) => { expected[key] = present(groundLinear[i], state.gain, response); });
				const served = await page.evaluate((p) => window.lfg.served(Object.values(p)), points);
				const png = await page.evaluate(() => window.lfg.servedPng());
				if (png) await writeFile(join(output, `${tag}-${c.name}-snapshot.png`), Buffer.from(png.split(',')[1], 'base64'));
				await page.evaluate(() => window.lfg.redraw());
				const timings = (await page.evaluate(() => window.lfg.timings())).slice(before);
				const checks = {};
				Object.keys(points).forEach((key, i) => {
					const sky = key.startsWith('sky');
					const tolerance = sky ? 3 : 4;
					const d = worst(canvas[key], expected[key]);
					const s = served?.pixels?.[i] ? worst(served.pixels[i], canvas[key]) : null;
					checks[key] = { canvas: canvas[key], expected: expected[key], snapshot: served?.pixels?.[i] ?? null, canvasError: d, snapshotError: s };
					expect(d <= tolerance, `${c.name} ${key}: canvas ${canvas[key]} vs ${sky ? 'field' : 'T·Lg+S'} ${expected[key]} (±${tolerance})`);
					expect(s !== null && snapshotAgrees(served.pixels[i], canvas[key], response), `${c.name} ${key}: snapshot ${served?.pixels?.[i]} vs canvas ${canvas[key]}`);
				});
				report.cases[c.name] = { site: c.site, utcSeconds: c.t, pose, state, readings, checks, settleMs, timings };
				console.log(`${tag} ${c.name.padEnd(16)} gain ${state.gain.toPrecision(3)} meter ${readings?.meterIlluminance.toPrecision(4)} lx settle ${settleMs} ms evals ${timings.map((t) => `${t.quality[0]}${Math.round(t.ms)}`).join(' ')} worst canvas ${Math.max(...Object.values(checks).map((v) => v.canvasError))} snapshot ${Math.max(...Object.values(checks).map((v) => v.snapshotError ?? 99))}`);
			}
			// Orbit: the accepted product at Sun −6° seen from eight azimuths. A camera
			// change must evaluate nothing and rebuild no skylight, and every pose's
			// sky and open ground must match the same field and aerial table.
			{
				const dusk = CASES.find((c) => c.name === 'sun-6');
				const previous = await page.evaluate(() => window.lfg.state().opticalKey);
				await page.evaluate(([site, t]) => window.lfg.setSite(site, t), [dusk.site, dusk.t]);
				await settled(previous);
				const before = await page.evaluate(() => ({ evaluations: window.lfg.evaluations(), key: window.lfg.state().opticalKey, scheduler: window.lfg.scheduler(), skylight: window.lfg.stats() }));
				const orbit = [];
				const sun = await page.evaluate(() => window.lfg.bodyDirection('sun'));
				const sunAz = Math.atan2(sun[0], -sun[2]);
				for (let k = 0; k < 8; k += 1) {
					const a = sunAz + (k * Math.PI) / 4;
					const direction = [Math.sin(a), 0, -Math.cos(a)];
					const pose = framing(direction, 1.6);
					await page.evaluate(([eye, target]) => window.lfg.lookFrom(eye, target), [pose.eye, pose.target]);
					await page.evaluate(() => window.lfg.redraw());
					const points = { ...pose.sky, ...pose.ground };
					const at = await page.evaluate((p) => window.lfg.project(Object.values(p)), points);
					const buffer = await page.screenshot();
					if (k % 2 === 0) await writeFile(join(output, `${tag}-orbit-${k * 45}.png`), buffer);
					const image = sharp(buffer);
					const { width } = await image.metadata();
					const raw = await image.removeAlpha().raw().toBuffer();
					const gain = (await page.evaluate(() => window.lfg.state())).gain;
					const skyLinear = await page.evaluate((p) => window.lfg.skyToward(Object.values(p)), pose.sky);
					const groundLinear = await page.evaluate((p) => window.lfg.viewedGround(Object.values(p)), pose.ground);
					const errorsAt = {};
					Object.keys(points).forEach((key, i) => {
						const acc = [0, 0, 0];
						for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
							const j = ((Math.round(at[i].y) + dy) * width + Math.round(at[i].x) + dx) * 3;
							acc[0] += raw[j]; acc[1] += raw[j + 1]; acc[2] += raw[j + 2];
						}
						const canvas = acc.map((v) => Math.round(v / 25));
						const sky = key.startsWith('sky');
						const linear = sky ? skyLinear[Object.keys(pose.sky).indexOf(key)] : groundLinear[Object.keys(pose.ground).indexOf(key)];
						const d = worst(canvas, present(linear, gain, response));
						errorsAt[key] = d;
						expect(d <= (sky ? 3 : 4), `orbit ${k * 45}° ${key}: canvas ${canvas} vs expected ${present(linear, gain, response)}`);
					});
					orbit.push({ azimuthFromSun: k * 45, worst: Math.max(...Object.values(errorsAt)), errors: errorsAt });
				}
				const after = await page.evaluate(() => ({ evaluations: window.lfg.evaluations(), key: window.lfg.state().opticalKey, scheduler: window.lfg.scheduler(), skylight: window.lfg.stats() }));
				expect(after.evaluations === before.evaluations, `orbit evaluated ${after.evaluations - before.evaluations} products`);
				expect(after.key === before.key, 'orbit changed the optical product');
				expect(after.scheduler.requested === before.scheduler.requested, 'orbit requested an evaluation');
				report.orbit = { before, after, poses: orbit };
				console.log(`${tag} orbit 8 poses worst ${Math.max(...orbit.map((o) => o.worst))} codes, evaluations +${after.evaluations - before.evaluations}`);
			}
			expect(errors.length === 0, `console errors: ${errors.join(' | ')}`);
			reports[tag] = report;
			await page.close();
		}
	}
} finally {
	await browser.close();
	await writeFile(join(output, 'witness.json'), `${JSON.stringify({ failures, reports }, null, 1)}\n`);
}
console.log(JSON.stringify({ failures }, null, 1));
if (failures.length > 0) process.exitCode = 1;

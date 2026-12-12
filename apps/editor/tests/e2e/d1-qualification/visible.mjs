/**
 * One focused visible-output comparison: the multibounce magnitude D1 puts in
 * linear patch readings reaches what a person sees, on the presented canvas, the
 * graded Stage snapshot and a fresh detached Preview.
 *
 * A · LF6 specimen on the Stage binding (vivid Finish, west opening). At interior
 *     poses, per visible patch: the linear D1 reading L, LF5's direct sky alone D
 *     (bank withdrawn) and the matched depth-one reference R. The canvas and the
 *     graded snapshot are read with the bank and without it. The canvas must carry
 *     the linear ratio L/D (the bank's whole magnitude, through the presenter), the
 *     snapshot must match the canvas, and the canvas must not be below the visible
 *     depth-one prediction D·R/D.
 * B · One compiled Layout court on the Stage binding and in a fresh detached
 *     Preview: the Preview publishes the Stage's fine bank (quality and mean
 *     lattice irradiance), and the Stage canvas is measurably above its
 *     bank-withdrawn frame.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const port = process.env.D1_PORT ?? '5355';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the qualification evidence');
await mkdir(output, { recursive: true });
const base = `http://localhost:${port}/tests/e2e`;
const REFERENCE = { primary: 4096, nested: 32 };
const POSES = [
	{ eye: [4.2, 1.6, 3.4], target: [1.0, 0.9, 1.0] },
	{ eye: [1.2, 1.4, 0.25], target: [3.5, 1.8, 3.8] },
];
/** Screen fractions sampled on the court's Stage canvas. */
const GRID = [0.2, 0.35, 0.5, 0.65, 0.8, 0.92].flatMap((x) => [0.45, 0.8, 0.92].map((y) => [x, y]));

const toLinear = (v) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toCode = (l) => 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);
const levels = (a, b) => Math.max(...a.map((v, c) => Math.abs(v - b[c])));

async function shoot(page, at, path) {
	const buffer = await page.screenshot(path ? { path } : {});
	const image = sharp(buffer);
	const { width } = await image.metadata();
	const raw = await image.removeAlpha().raw().toBuffer();
	return at.map(({ x, y }) => {
		const acc = [0, 0, 0];
		for (let dy = -2; dy <= 2; dy++)
			for (let dx = -2; dx <= 2; dx++) {
				const i = ((Math.round(y) + dy) * width + Math.round(x) + dx) * 3;
				for (let c = 0; c < 3; c++) acc[c] += raw[i + c];
			}
		return acc.map((v) => Math.round(v / 25));
	});
}

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
const failures = [];
const reports = {};
try {
	for (const backend of (process.env.D1_BACKENDS ?? 'webgpu,webgl2').split(',')) {
		const expect = (ok, message) => ok || failures.push(`${backend}: ${message}`);
		const errors = [];
		const page = async () => {
			const p = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
			p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
			p.on('pageerror', (e) => errors.push(String(e)));
			await p.addInitScript(() => {
				window.__BISKIQ_PERF__ = { enabled: true };
			});
			if (backend === 'webgl2')
				await p.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
			return p;
		};
		const settled = (p, api) =>
			p.waitForFunction(
				(name) => {
					const s = window[name]?.stats();
					if (s?.failed || s?.bounce?.failed) return true;
					return !s?.work && s?.installed?.level === 'settled' && s.bounce.installed && s.bounce.d1?.level === 'fine';
				},
				api,
				{ timeout: 300_000 },
			);

		// A · LF6 specimen: linear → canvas → graded snapshot, against depth-one.
		const specimen = [];
		for (const [index, pose] of POSES.entries()) {
			const p = await page();
			const state = encodeURIComponent(JSON.stringify({ vivid: true }));
			await p.goto(`${base}/lf6-qualification/index.html?state=${state}`);
			await p.waitForFunction(() => window.lf6?.ready(), null, { timeout: 60_000 });
			await settled(p, 'lf6');
			await p.evaluate(({ eye, target }) => window.lf6.view(eye, target), pose);
			await p.evaluate(() => window.lf6.redraw());
			const patches = await p.evaluate(() => window.lf6.patches());
			const visible = patches.filter((patch) => {
				const toEye = patch.point.map((v, i) => pose.eye[i] - v);
				return patch.normal.reduce((s, n, i) => s + n * toEye[i], 0) > 0;
			});
			const points = visible.map((patch) => patch.point);
			const at = await p.evaluate((q) => window.lf6.project(q), points);
			const inFrame = (i) => at[i].unoccluded && at[i].x > 20 && at[i].x < 940 && at[i].y > 20 && at[i].y < 580;
			const exposure = await p.evaluate(() => window.lf6.exposure());
			const linear = await p.evaluate(() => window.lf6.read());
			const reference = (await p.evaluate((o) => window.lf6.reference(o), REFERENCE)).patches;
			const canvas = await shoot(p, at, join(output, `${backend}-specimen-${index}.png`));
			const snapshot = await p.evaluate((q) => window.lf6.snapshot(q), points);
			const direct = await p.evaluate(() => window.lf6.readDirect());
			await p.evaluate(() => window.lf6.redraw());
			const canvasDirect = await shoot(p, at, join(output, `${backend}-specimen-${index}-withdrawn.png`));
			const snapshotDirect = await p.evaluate((q) => window.lf6.snapshot(q), points);
			for (const [i, patch] of visible.entries()) {
				if (!inFrame(i) || snapshot.pixels[i] === null) continue;
				const n = patch.name;
				const L = linear[n].rgb;
				const D = direct[n].rgb;
				const R = reference[n].rgb;
				const C = canvas[i];
				const Cd = canvasDirect[i];
				// Lambert exitance read back as π·L: the canvas is exposure · reading / π, encoded.
				const channels = [0, 1, 2].filter((c) => C[c] >= 8 && C[c] <= 247);
				const predicted = L.map((v) => toCode(Math.min(1, (exposure * v) / Math.PI)));
				const depthOne = R.map((v) => toCode(Math.min(1, (exposure * v) / Math.PI)));
				const withdrawnPredicted = D.map((v) => toCode(Math.min(1, (exposure * v) / Math.PI)));
				const row = {
					pose: index, patch: n, canvas: C, withdrawn: Cd, snapshot: snapshot.pixels[i],
					snapshotWithdrawn: snapshotDirect.pixels[i], predicted: predicted.map(Math.round),
					depthOne: depthOne.map(Math.round), withdrawnPredicted: withdrawnPredicted.map(Math.round), exposure, linear: L, direct: D, reference: R, channels,
				};
				specimen.push(row);
				expect(levels(snapshot.pixels[i], C) <= 6, `specimen ${n}@${index}: snapshot ${snapshot.pixels[i]} ≈ canvas ${C}`);
				expect(levels(snapshotDirect.pixels[i], Cd) <= 6, `specimen ${n}@${index}: withdrawn snapshot ≈ canvas`);
				expect(channels.every((c) => C[c] > Cd[c]), `specimen ${n}@${index}: the bank brightens the canvas ${Cd} → ${C}`);
				for (const c of channels)
					expect(Math.abs(Cd[c] - withdrawnPredicted[c]) <= Math.max(4, 0.06 * Cd[c]),
						`specimen ${n}@${index}/${c}: withdrawn canvas ${Cd[c]} is LF5's reading (${withdrawnPredicted[c].toFixed(1)})`);
				for (const c of channels) {
					expect(Math.abs(C[c] - predicted[c]) <= Math.max(4, 0.06 * C[c]),
						`specimen ${n}@${index}/${c}: canvas ${C[c]} is the linear multibounce reading (${predicted[c].toFixed(1)})`);
					expect(C[c] >= depthOne[c] - 4, `specimen ${n}@${index}/${c}: canvas ${C[c]} ≥ visible depth-one ${depthOne[c].toFixed(1)}`);
				}
			}
			expect(snapshot.encoding === 'srgb8', 'the graded snapshot is display-encoded');
			await p.close();
		}
		const checked = specimen.filter((r) => r.channels.length > 0);
		// Discriminating: a depth-one bank would not reach these canvas values.
		const beyond = checked.filter((r) => r.channels.some((c) => r.canvas[c] - r.depthOne[c] >= 8)).length;
		expect(beyond >= 3, `the canvas exceeds visible depth-one by ≥ 8 levels on at least three patches (${beyond})`);
		expect(new Set(checked.map((r) => r.patch)).size >= 4, `at least four interior patches carry the ratio (${checked.map((r) => r.patch)})`);

		// B · One compiled Layout on the Stage binding and in a fresh detached Preview.
		// Preview enters the same pose through a Camera Cut.
		const fine = (p) =>
			p.waitForFunction(
				() => window.__BISKIQ_PERF_RECORDS__?.some((r) => r.name === 'skylight:bounce' && r.detail.level === 'fine'),
				null,
				{ timeout: 300_000 },
			).then(() => p.evaluate(() => window.__BISKIQ_PERF_RECORDS__.filter((r) => r.name === 'skylight:bounce').map((r) => r.detail)));
		const stage = await page();
		await stage.goto(`${base}/d1-qualification/visible/index.html`);
		await stage.waitForFunction(() => window.d1v !== undefined, null, { timeout: 60_000 });
		await settled(stage, 'd1v');
		const stageBank = (await fine(stage)).filter((d) => d.level === 'fine').at(-1);
		await stage.evaluate(() => window.d1v.redraw());
		const at = GRID.map(([x, y]) => ({ x: x * 960, y: y * 600 }));
		const court = await shoot(stage, at, join(output, `${backend}-court-stage.png`));
		const snapshot = await stage.evaluate(() => window.d1v.snapshot());
		await stage.evaluate(() => window.d1v.withdraw());
		await stage.evaluate(() => window.d1v.redraw());
		const courtDirect = await shoot(stage, at, join(output, `${backend}-court-withdrawn.png`));
		const snapshotDirect = await stage.evaluate(() => window.d1v.snapshot());
		await stage.close();
		const preview = await page();
		await preview.goto(`${base}/d1-qualification/visible/index.html?preview`);
		const previewBank = (await fine(preview)).filter((d) => d.level === 'fine').at(-1);
		const visitor = await shoot(preview, at, join(output, `${backend}-court-preview.png`));
		await preview.close();
		// Frozen higher-density control: identical geometry and light, all 49/64/49
		// original side charts admitted without joining (see README). Re-frozen under
		// the E1 directional atmosphere; the Ψ-era control was [41,38,34] / [97,80,61].
		const i = GRID.findIndex(([x, y]) => x === 0.92 && y === 0.45);
		const wall = { stage: court[i], withdrawn: courtDirect[i], snapshot, snapshotDirect, preview: visitor[i] };
		expect(stageBank.backend === backend && previewBank.backend === backend, 'requested court backends');
		expect(levels(wall.withdrawn, [43, 43, 43]) <= 4, `direct wall vs unmerged strips: ${wall.withdrawn}`);
		expect(levels(wall.stage, [97, 84, 69]) <= 4, `D1 wall vs unmerged strips: ${wall.stage}`);
		expect(levels(snapshot, wall.stage) <= 4 && levels(snapshotDirect, wall.withdrawn) <= 4,
			'graded wall snapshots track both Stage frames');
		expect(levels(wall.preview, wall.stage) <= 4, `Preview wall vs Stage: ${wall.preview}`);
		const lifted = at.filter((_, i) => court[i].some((v, c) => v - courtDirect[i][c] >= 3 && v < 250)).length;
		expect(lifted >= 3, `the court's bank lifts the Stage canvas (${lifted}/${GRID.length} grid points)`);
		expect(stageBank.irradiance > 0, `the Stage court publishes a non-zero bank (${stageBank.irradiance})`);
		expect(previewBank.quality === stageBank.quality, `Preview quality ${previewBank.quality} = Stage ${stageBank.quality}`);
		expect(Math.abs(previewBank.irradiance - stageBank.irradiance) <= 0.02 * stageBank.irradiance,
			`Preview bank ${previewBank.irradiance} = Stage bank ${stageBank.irradiance} within 2%`);

		reports[backend] = {
			specimen,
			court: { wall, grid: GRID, stage: court, withdrawn: courtDirect, lifted, stageBank, previewBank },
			errors,
		};
		expect(errors.length === 0, `no page errors (${errors.slice(0, 3)})`);
		console.log(backend, JSON.stringify({ checked: checked.length, lifted, failures: failures.filter((f) => f.startsWith(backend)).length }));
	}
} finally {
	await browser.close();
}
await writeFile(join(output, 'visible.json'), JSON.stringify({ failures, reports }, null, '\t'));
if (failures.length) {
	console.error(failures.join('\n'));
	process.exit(1);
}
console.log('D1 visible multibounce: canvas, graded snapshot and detached Preview carry the bank');

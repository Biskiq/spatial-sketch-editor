import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = process.env.LF5_PORT ?? '5355';
const penetrating = process.env.LF5_PENETRATION === '1';
const settleTimeout = Number(process.env.LF5_SETTLE_TIMEOUT_MS ?? 120_000);
const selectedBackend = process.env.LF5_BACKEND;
const backends = selectedBackend ? [selectedBackend] : ['webgpu', 'webgl2'];
if (backends.some((backend) => backend !== 'webgpu' && backend !== 'webgl2')) {
	throw new Error(`Unsupported LF5_BACKEND: ${selectedBackend}`);
}
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the qualification evidence');
await mkdir(output, { recursive: true });

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
const failures = [];
try {
	for (const backend of backends) {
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
		await page.goto(`http://localhost:${port}/tests/e2e/lf5-qualification/index.html${penetrating ? '?penetration' : ''}`);
		await page.waitForFunction(() => window.lf5?.ready(), null, { timeout: 45_000 });
		assert.equal(await page.evaluate(() => window.lf5.backend), backend);
		// Cold Vite/worker compile plus the D1 fine solve can exceed 60 s on the
		// first page of a fresh dev server; 120 s keeps the gate stable without
		// changing any accuracy or settled-state assertion. A loaded host can
		// raise only the wait through LF5_SETTLE_TIMEOUT_MS.
		const settle = () => page.waitForFunction(() => {
			const stats = window.lf5.stats();
			return stats?.failed || (!stats?.work && stats?.installed?.level === 'settled');
		}, null, { timeout: settleTimeout });
		const read = () => page.evaluate(async () => ({ stats: window.lf5.stats(), reading: await window.lf5.read() }));
		const expect = (ok, message) => { if (!ok) failures.push(`${backend}: ${message}`); };
		await settle();
		const sealed = await read();
		await page.evaluate(() => window.lf5.orbit());
		await page.screenshot({ path: join(output, `${backend}-sealed.png`) });
		const faces = await page.evaluate(async () => {
			const out = [];
			for (const point of [[4.9, 3, 2], [5.1, 5, -1], [1.1, 0.5, 0.5]]) out.push(await window.lf5.checkFaces(point));
			return out;
		});

		await page.evaluate(() => window.lf5.cutout());
		await settle();
		const cutout = await read();
		await page.screenshot({ path: join(output, `${backend}-cutout.png`) });

		await page.evaluate(() => window.lf5.open());
		await settle();
		const open = await read();
		await page.screenshot({ path: join(output, `${backend}-open.png`) });
		const drawCost = await page.evaluate(() => window.lf5.drawCost());

		await page.evaluate(() => window.lf5.setExposure(-11));
		await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
		const exposed = await page.evaluate(() => window.lf5.stats());
		await page.evaluate(() => window.lf5.relight());
		await page.waitForFunction(
			(key) => window.lf5.stats().installed?.key !== undefined && window.lf5.stats().installed.key !== key,
			open.stats.installed.key,
		);
		await settle();
		const relit = await read();

		await page.evaluate(() => window.lf5.close());
		await page.waitForFunction((faces) => {
			const stats = window.lf5.stats();
			return stats.work && stats.faces > faces;
		}, relit.stats.faces);
		await page.evaluate(() => window.lf5.preview(true));
		await page.waitForFunction(() => !window.lf5.stats().work);
		const quiescent = await page.evaluate(() => window.lf5.stats());
		await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
		const paused = await page.evaluate(() => window.lf5.stats());
		await page.evaluate(() => window.lf5.preview(false));
		await settle();
		const resealed = await read();

		for (const scenario of [sealed, cutout, open, relit, resealed]) {
			expect(scenario.stats.installed?.level === 'settled' && !scenario.stats.failed, 'a complete settled product');
			const { result, reference } = scenario.reading;
			expect(Math.abs(result.exposed.mean - reference.exposed.mean) <= 0.10 * reference.exposed.mean, 'exterior error ≤10%');
			expect(result.exposed.mean > 0, 'exterior support');
			for (const name of ['upper', 'ceiling-seam']) {
				expect(result[name].median <= 0.01 * result.exposed.median, `${name} median ≤1%`);
				expect(result[name].p95 <= 0.01 * result.exposed.median, `${name} p95 ≤1%`);
			}
		}
		for (const scenario of [sealed, resealed]) {
			const patches = ['near', 'recess', 'to-window', 'away-from-window', 'native-shell', 'native-furnishing', 'imported-furnishing'];
			if (penetrating) patches.push('continuous-floor-seam', 'continuous-wall-seam');
			for (const name of patches) {
				expect(scenario.reading.result[name].median <= 0.01 * scenario.reading.result.exposed.median, `${name} sealed median ≤1%`);
				expect(scenario.reading.result[name].p95 <= 0.01 * scenario.reading.result.exposed.median, `${name} sealed p95 ≤1%`);
			}
		}
		for (const scenario of [cutout, open, relit]) {
			const { result, reference } = scenario.reading;
			expect(Math.abs(result.near.mean - reference.near.mean) <= 0.10 * reference.exposed.mean, 'window error ≤10% of exposed reference');
			for (const name of ['to-window', 'native-shell', 'native-furnishing', 'imported-furnishing']) {
				expect(result[name].mean > 0 && Math.abs(result[name].mean - reference[name].mean)
					<= 0.10 * reference.exposed.mean, `${name} has support and error ≤10% of exposed reference`);
			}
			expect(result.near.mean > result.recess.mean && result.recess.mean > 0, 'near window brightens more than recess, with support at both');
			expect(result['to-window'].mean > result['away-from-window'].mean
				&& reference['to-window'].mean > reference['away-from-window'].mean, 'dominant incident hemisphere');
		}
		if (penetrating) {
			for (const [scenario, name] of [
				[sealed, 'continuous-wall-outside'], [open, 'continuous-wall-seam'], [open, 'continuous-floor-seam'],
			]) {
				const { result, reference } = scenario.reading;
				expect(result[name].mean > 0 && Math.abs(result[name].mean - reference[name].mean) <= 0.10 * reference.exposed.mean,
					`${name} retains accurate positive support when lit`);
			}
		}
		expect(cutout.reading.result.near.mean < open.reading.result.near.mean, 'cutout blocks more than real open edge');
		expect(open.stats.faces === exposed.faces && open.stats.publications === exposed.publications, 'display exposure issues zero optical work');
		expect(relit.stats.faces === open.stats.faces && relit.stats.surface.captures === open.stats.surface.captures,
			'same geometry relight acquires neither sparse nor surface visibility');
		expect(open.stats.surface.samples > 0 && open.stats.surface.omitted === 0 && !open.stats.provisional, 'surface cache covers the matched specimen');
		expect(paused.faces === quiescent.faces && paused.cancellations > relit.stats.cancellations,
			'in-flight cancellation stops visibility work during preview');
		expect(faces.flat().every(({missing, extra, maxDistanceError}) =>
			missing === 0 && extra === 0 && maxDistanceError < 0.04), 'directional masks and metric hits agree with independent intersections');
		expect(!errors.length, 'no browser or GPU validation errors');
		await page.addInitScript(() => { window.__BISKIQ_PERF__ = { enabled: true }; });
		await page.goto(`http://localhost:${port}/tests/e2e/lf5-qualification/index.html?preview`);
		await page.waitForFunction(() => window.__BISKIQ_PERF_RECORDS__?.some((record) => record.name === 'skylight:settled'),
			null, { timeout: 45_000 });
		const preview = await page.evaluate(() => window.__BISKIQ_PERF_RECORDS__.filter((record) => record.name === 'skylight:coarse' || record.name === 'skylight:settled'));
		expect(preview.length === 2 && preview.every((record) => record.detail.backend === backend), 'fresh detached Preview installs its own coarse and settled epochs');
		await page.screenshot({ path: join(output, `${backend}-preview.png`) });
		expect(!errors.length, 'no Preview browser or GPU validation errors');
		const report = { backend, drawCost, preview, sealed, cutout, open, faces, exposed, relit, paused, resealed, errors,
			failures: failures.filter((message) => message.startsWith(backend)) };
		await writeFile(join(output, `${backend}.json`), JSON.stringify(report, null, 2));
		console.log(backend, JSON.stringify({ sealed: sealed.reading, cutout: cutout.reading, open: open.reading, failures: report.failures }));
		await page.close();
	}
} finally {
	await browser.close();
}
assert.deepEqual(failures, []);

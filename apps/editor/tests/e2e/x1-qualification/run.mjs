import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * X1 · GPU qualification: physical, illustrated and painterly plates of the
 * same World on a real renderer, on both backends, plus the overlay's cost.
 *
 * A server must already be running:
 *   npx vite --port 5355 --strictPort
 * then:
 *   node tests/e2e/x1-qualification/run.mjs tests/e2e/x1-qualification/evidence
 */
const port = process.env.X1_PORT ?? '5355';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the qualification evidence');
await mkdir(output, { recursive: true });
const url = (query) => `http://localhost:${port}/tests/e2e/x1-qualification/index.html${query}`;

const STEPS = [0, 1, 2, 3, 4];
const failures = [];
const reports = {};
const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
try {
	for (const backend of (process.env.X1_BACKENDS ?? 'webgpu,webgl2').split(',')) {
		const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 1 });
		const errors = [];
		page.on('console', (message) => {
			if (message.type() === 'error') errors.push(message.text());
		});
		page.on('pageerror', (error) => errors.push(String(error)));
		if (backend === 'webgl2') await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
		const expect = (ok, message) => {
			if (!ok) failures.push(`${backend}: ${message}`);
		};
		await page.goto(url(backend === 'webgl2' ? '?forceWebgl=1' : ''));
		await page.waitForFunction(() => window.x1?.ready(), null, { timeout: 90_000 });
		expect((await page.evaluate(() => window.x1.backend())) === backend, 'the requested backend is live');

		const shot = (name) => page.screenshot({ path: join(output, `${backend}-${name}.png`) });
		const stats = () => page.evaluate(() => window.x1.stats());
		const layouts = await page.evaluate(() => window.x1.layoutStats());
		expect(layouts.every((entry) => entry.marks > 0), 'both recipes lay marks');

		await page.evaluate(() => window.x1.set('physical'));
		await page.evaluate(() => window.x1.orbit(2));
		await shot('physical');
		const physical = await stats();
		expect(physical.marks === 0 && physical.segments === 0, 'the physical plate draws no style overlay');

		await page.evaluate(() => window.x1.set('illustrated'));
		await page.evaluate(() => window.x1.orbit(2));
		const illustrated = await stats();
		await shot('illustrated');
		expect(illustrated.marks > 0, 'the illustrated plate draws marks');
		expect(illustrated.segments > 0, 'the illustrated plate draws keyed ink');
		const illustratedLayout = layouts.find((entry) => entry.kind === 'illustrated');
		expect(illustrated.marks === illustratedLayout.marks, 'the drawn mark count is the qualified layout');
		for (const step of STEPS) {
			await page.evaluate((value) => window.x1.orbit(value), step);
			await shot(`illustrated-orbit-${step}`);
		}

		await page.evaluate(() => window.x1.set('painterly'));
		await page.evaluate(() => window.x1.orbit(2));
		const painterly = await stats();
		await shot('painterly');
		expect(painterly.marks > 0 && painterly.marks !== illustrated.marks, 'the painterly plate is a distinct layout');
		for (const step of STEPS) {
			await page.evaluate((value) => window.x1.orbit(value), step);
			await shot(`painterly-orbit-${step}`);
		}

		const cost = await page.evaluate(() => window.x1.cost());
		expect(Object.values(cost).every((value) => Number.isFinite(value) && value > 0), 'frame cost is measured');
		expect(cost.illustrated < cost.physical * 4, 'the illustrated overlay stays within a bounded frame budget');
		expect(cost.painterly < cost.physical * 4, 'the painterly overlay stays within a bounded frame budget');
		expect(errors.length === 0, `no browser or shader errors: ${errors.slice(0, 3).join(' | ')}`);

		const report = {
			backend,
			plates: { physical, illustrated, painterly },
			layouts,
			cost,
			errors,
			failures: failures.filter((message) => message.startsWith(backend)),
		};
		reports[backend] = report;
		await writeFile(join(output, `${backend}.json`), JSON.stringify(report, null, 2));
		console.log(backend, JSON.stringify({ cost, layouts, failures: report.failures }));
		await page.close();
	}
} finally {
	await browser.close();
}
assert.deepEqual(failures, []);

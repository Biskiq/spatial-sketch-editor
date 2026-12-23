/**
 * Exact surface raster qualification on observed WebGPU: compares silhouettes, samples,
 * depth, position, normal, facing and shadow maps with an independent double-precision
 * intersection at the same sample positions. Exits non-zero on any failed case.
 *
 * node apps/editor/tests/e2e/exact-surface/raster.mjs [out.json]
 */
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const server = await createServer({
	configFile: resolve(here, 'vite.config.ts'),
	server: { host: '127.0.0.1', port: 5397 },
	logLevel: 'error',
});
await server.listen();
let browser;
try {
	browser = await chromium.launch({
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(String(error)));
	page.on('console', (message) => {
		if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text());
	});
	await page.goto(`${server.resolvedUrls.local[0]}tests/e2e/exact-surface/raster.html`);
	await page.waitForFunction(() => typeof window.runExactSurface === 'function', null, {
		timeout: 60_000,
	});
	const report = await page.evaluate(() => window.runExactSurface());
	report.errors = errors;
	if (process.argv[2]) await writeFile(resolve(process.argv[2]), `${JSON.stringify(report, null, 2)}\n`);
	for (const c of report.cases) console.log(c.pass ? 'pass' : 'FAIL', c.name, JSON.stringify(c.measured));
	console.log(JSON.stringify({ backend: report.backend, wgsl: report.wgsl, timing: report.timing }));
	for (const error of errors.slice(0, 6)) console.error('PAGE', error.slice(0, 1500));
	if (errors.length > 0 || report.cases.some((c) => !c.pass)) process.exitCode = 1;
} finally {
	await browser?.close();
	await server.close();
}

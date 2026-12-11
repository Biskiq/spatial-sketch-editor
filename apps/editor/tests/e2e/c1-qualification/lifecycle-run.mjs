// C1 rendered production lifecycle witness on observed WebGPU and forced WebGL2.
// Usage (from apps/editor): node tests/e2e/c1-qualification/lifecycle-run.mjs [OUTPUT_DIR]
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'tests/e2e/c1-qualification/evidence');
await mkdir(out, { recursive: true });
const server = await createServer({
	configFile: resolve('tests/e2e/c1-qualification/vite.config.ts'),
	server: { host: '127.0.0.1', port: 5359, strictPort: false },
	logLevel: 'silent',
});
await server.listen();
const address = server.httpServer?.address();
const port = typeof address === 'object' && address ? address.port : 5359;
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'] });
const reports = {};
let failed = false;
try {
	for (const backend of ['webgpu', 'webgl2']) {
		const page = await browser.newPage({ viewport: { width: 640, height: 400 }, deviceScaleFactor: 1 });
		const errors = [];
		page.on('pageerror', (err) => errors.push(String(err)));
		page.on('response', (res) => {
			if (res.status() >= 400) errors.push(`HTTP ${res.status()} ${new URL(res.url()).pathname}`);
		});
		page.on('console', (msg) => {
			if (msg.type() === 'error') errors.push(msg.text());
		});
		if (backend === 'webgl2') {
			await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }));
		}
		await page.goto(`http://127.0.0.1:${port}/tests/e2e/c1-qualification/lifecycle.html?backend=${backend}`);
		await page.waitForFunction(() => 'c1Lifecycle' in window, null, { timeout: 90_000 });
		const result = await page.evaluate(() => window.c1Lifecycle.run());
		if (result.backend !== backend) throw new Error(`Expected backend ${backend}, observed ${result.backend}`);
		const { frames, ...report } = result;
		for (const name of ['lifecycle-s1-frames', 'lifecycle-s2-frame-change', 'lifecycle-s0-assigned-default', 'lifecycle-s3-overrides', 'lifecycle-s4-preview', 'lifecycle-s5c-resized-again', 'lifecycle-s7-detached-preview']) {
			if (frames[name]) await writeFile(join(out, `${backend}-${name}.png`), Buffer.from(frames[name], 'base64'));
		}
		report.errors = errors;
		await writeFile(join(out, `${backend}-lifecycle.json`), JSON.stringify(report, null, 2));
		reports[backend] = report;
		const bad = Object.entries(report.checks).filter(([, v]) => v !== true).map(([k]) => k);
		if (bad.length > 0 || errors.length > 0) failed = true;
		console.log(backend, JSON.stringify({ elapsedMs: report.elapsedMs, failing: bad, errors }));
		await page.close();
	}
} finally {
	await browser.close();
	await server.close();
}
if (failed && !process.env.C1_NO_ASSERT) process.exit(1);

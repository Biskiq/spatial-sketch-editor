import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'tests/e2e/c2-qualification/evidence');
await mkdir(out, { recursive: true });

const server = await createServer({
	configFile: resolve('tests/e2e/c2-qualification/vite.config.ts'),
	server: { host: '127.0.0.1', port: 5362, strictPort: false },
	logLevel: 'silent',
});
await server.listen();
const address = server.httpServer?.address();
const port = typeof address === 'object' && address ? address.port : 5362;

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});

const reports = {};
let failed = false;
try {
	for (const backend of ['webgpu', 'webgl2']) {
		const page = await browser.newPage({ viewport: { width: 800, height: 420 }, deviceScaleFactor: 1 });
		const errors = [];
		page.on('pageerror', (err) => errors.push(String(err)));
		page.on('console', (msg) => {
			if (msg.type() === 'error') errors.push(msg.text());
		});
		page.on('response', (res) => {
			if (res.status() >= 400) errors.push(`HTTP ${res.status()} ${res.url()}`);
		});
		if (backend === 'webgl2') {
			await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }));
		}
		await page.goto(`http://127.0.0.1:${port}/tests/e2e/c2-qualification/index.html?backend=${backend}`);
		await page.waitForFunction(() => 'c2Qual' in window, null, { timeout: 90_000 });
		const result = await page.evaluate(() => window.c2Qual.run());
		if (result.backend !== backend) throw new Error(`Expected backend ${backend}, observed ${result.backend}`);
		const { frames, ...report } = result;
		for (const [name, png] of Object.entries(frames ?? {})) {
			await writeFile(join(out, `${backend}-${name}.png`), Buffer.from(png, 'base64'));
		}
		report.errors = errors;
		await writeFile(join(out, `${backend}.json`), JSON.stringify(report, null, 2));
		reports[backend] = report;
		console.log(backend, JSON.stringify({ elapsedMs: report.elapsedMs, checks: report.checks, parity: report.parity, capture: report.capture, artwork: report.artwork, errors }));
		await page.close();
		if (errors.length > 0) failed = true;
		for (const ok of Object.values(report.checks)) if (!ok) failed = true;
	}
	await writeFile(join(out, 'summary.json'), JSON.stringify(reports, null, 2));
} finally {
	await browser.close();
	await server.close();
}
if (failed && !process.env.C2_NO_ASSERT) {
	console.error('C2 qualification failed a gate or recorded a page error');
	process.exit(1);
}

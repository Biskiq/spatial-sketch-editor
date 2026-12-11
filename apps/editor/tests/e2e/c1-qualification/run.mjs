import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'tests/e2e/c1-qualification/evidence');
await mkdir(out, { recursive: true });

const server = await createServer({
	configFile: resolve('tests/e2e/c1-qualification/vite.config.ts'),
	server: { host: '127.0.0.1', port: 5358, strictPort: false },
	logLevel: 'silent',
});
await server.listen();
const address = server.httpServer?.address();
const port = typeof address === 'object' && address ? address.port : 5358;

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});

const reports = {};
try {
	for (const backend of ['webgpu', 'webgl2']) {
		const page = await browser.newPage({ viewport: { width: 800, height: 520 }, deviceScaleFactor: 1 });
		const errors = [];
		page.on('pageerror', (err) => {
			errors.push(String(err));
			console.error(`[${backend} pageerror]`, err);
		});
		page.on('console', (msg) => {
			if (msg.type() === 'error') {
				errors.push(msg.text());
				console.error(`[${backend} console.error]`, msg.text());
			}
		});
		if (backend === 'webgl2') {
			await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }));
		}
		await page.goto(`http://127.0.0.1:${port}/tests/e2e/c1-qualification/index.html?backend=${backend}`);
		await page.waitForFunction(() => 'c1Qual' in window, null, { timeout: 90_000 });
		const result = await page.evaluate(() => window.c1Qual.run());
		if (result.backend !== backend) {
			throw new Error(`Expected backend ${backend}, observed ${result.backend}`);
		}
		const { frames, ...report } = result;
		for (const [name, png] of Object.entries(frames ?? {})) {
			await writeFile(join(out, `${backend}-${name}.png`), Buffer.from(png, 'base64'));
		}
		await writeFile(join(out, `${backend}.json`), JSON.stringify(report, null, 2));
		await writeFile(join(out, `${backend}-console.json`), JSON.stringify(errors, null, 2));
		reports[backend] = report;
		console.log(
			backend,
			JSON.stringify({
				elapsedMs: report.elapsedMs,
				checks: report.checks,
				parity: report.parity,
				seam: report.seam,
				bevel: report.bevel,
				grazing: report.grazing.summary,
				coldReopen: report.coldReopen,
				errors: errors.length,
			}),
		);
		await page.close();
	}

	const summary = {
		webgpuChecks: reports.webgpu.checks,
		webgl2Checks: reports.webgl2.checks,
		webgpuParity: reports.webgpu.parity,
		webgl2Parity: reports.webgl2.parity,
		webgpuSeam: reports.webgpu.seam,
		webgl2Seam: reports.webgl2.seam,
		webgpuBevel: reports.webgpu.bevel,
		webgl2Bevel: reports.webgl2.bevel,
		webgpuGrazing: reports.webgpu.grazing.summary,
		webgl2Grazing: reports.webgl2.grazing.summary,
		webgpuColdReopen: reports.webgpu.coldReopen,
		webgl2ColdReopen: reports.webgl2.coldReopen,
		vertexLayoutComparison: reports.webgpu.vertexLayoutComparison,
	};
	await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2));

	for (const backend of ['webgpu', 'webgl2']) {
		for (const [check, ok] of Object.entries(reports[backend].checks)) {
			if (!ok) throw new Error(`${backend} failed check: ${check}`);
		}
	}
} finally {
	await browser.close();
	await server.close();
}

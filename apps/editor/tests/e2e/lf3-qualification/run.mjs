import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = process.env.LF3_PORT ?? '5343';
const out = process.argv[2];
if (!out) throw new Error('Provide a directory for the qualification evidence');
await mkdir(out, { recursive: true });

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
try {
	for (const backend of ['webgpu', 'webgl2']) {
		const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
		const errors = [];
		page.on('pageerror', (error) => {
			errors.push(String(error));
			console.error(backend, error);
		});
		page.on('console', (message) => {
			if (message.type() === 'error') {
				errors.push(message.text());
				console.error(backend, message.text());
			}
		});
		if (backend === 'webgl2') {
			await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }));
		}
		await page.goto(`http://127.0.0.1:${port}/tests/e2e/lf3-qualification/index.html?backend=${backend}`);
		await page.waitForFunction(() => 'lf3' in window, null, { timeout: 60_000 });
		await page.screenshot({ path: join(out, `${backend}-page.png`) });
		const result = await page.evaluate(() => window.lf3.run());
		if (result.backend !== backend) throw new Error(`Expected ${backend}, observed ${result.backend}`);
		const { frames, ...report } = result;
		for (const [name, png] of Object.entries(frames ?? {})) {
			await writeFile(join(out, `${backend}-${name}.png`), Buffer.from(png, 'base64'));
		}
		await writeFile(join(out, `${backend}.json`), JSON.stringify(report, null, 2));
		await writeFile(join(out, `${backend}-console.json`), JSON.stringify(errors, null, 2));
		console.log(backend, JSON.stringify({
			elapsedMs: report.elapsedMs,
			parallax: report.parallax?.separation,
			shadow: report.shadow?.delta,
			teardown: report.teardown?.liveProducts,
			phases: [report.initial?.phase, report.final?.phase],
		}));
		await page.close();
	}
} finally {
	await browser.close();
}

import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { resolve } from 'node:path';
const server = await createServer({
	configFile: resolve('tests/e2e/e2-observatory/vite.config.ts'),
	server: { host: '127.0.0.1', port: 5387 },
	logLevel: 'error',
});
let browser;
try {
	await server.listen();
	browser = await chromium.launch({
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	for (const backend of ['webgpu', 'webgl2']) {
		const page = await browser.newPage();
		const errors = [];
		page.on('pageerror', (e) => {
			console.error(e);
			errors.push(String(e));
		});
		page.on('console', (m) => {
			if (m.type() === 'error') {
				errors.push(m.text());
				console.error(m.text().slice(0, 1000));
			}
		});
		await page.goto(
			server.resolvedUrls.local[0] + 'tests/e2e/e2-observatory/index.html?' + backend + (process.argv.includes('--composition') ? '&composition' : ''),
		);
		await page.waitForFunction(() => window.witness !== undefined, null, { timeout: 300000 });
		const r = await page.evaluate(() => window.witness);
		console.log(backend, JSON.stringify(r, null, 1));
		if (errors.length || r.backend !== backend || !r.ok) process.exitCode = 1;
		await page.close();
	}
} finally {
	await browser?.close();
	await server.close();
}

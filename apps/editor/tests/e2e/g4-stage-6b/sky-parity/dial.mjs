/**
 * G4 Stage 6b WS9 · how long a changed sky takes in the app's own scheduler and worker, and what the page feels.
 *
 *   node apps/editor/tests/e2e/g4-stage-6b/sky-parity/dial.mjs [seconds of each drag]
 *
 * Once with the GPU and once without. Fails when a sky does not end qualified, or a GPU sky begins as a preview.
 */
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const editor = resolve(here, '../../../..');
const req = createRequire(join(editor, 'package.json'));
const { createServer } = await import(req.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
const { chromium } = req('playwright');
const seconds = Number(process.argv[2] ?? 4);
const server = await createServer({
	root: editor,
	configFile: join(here, '../vite.config.ts'),
	server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
	logLevel: 'error',
});
await server.listen();
let failed = false;
try {
	for (const [name, args] of [
		['gpu', ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']],
		['cpu', ['--disable-features=WebGPU', '--disable-gpu']],
	]) {
		const browser = await chromium.launch({ args });
		try {
			const page = await browser.newPage();
			page.on('pageerror', (error) => {
				failed = true;
				console.error(String(error).slice(0, 500));
			});
			await page.goto(`${server.resolvedUrls.local[0]}${relative(editor, here).replaceAll('\\', '/')}/dial.html`);
			await page.waitForFunction(() => window.dialSky, null, { timeout: 60_000 });
			const result = await page.evaluate((s) => window.dialSky(s), seconds);
			console.log(name, JSON.stringify(result, null, 1));
			if (name === 'gpu' && JSON.stringify(result).includes('preview')) failed = true;
		} finally {
			await browser.close();
		}
	}
} finally {
	await server.close();
}
process.exitCode = failed ? 1 : 0;

/**
 * T2 P7 — thin-pane optical probe runner.
 *
 * Bundles the probe once, serves it on loopback, and runs it on the packaged
 * Chromium with WebGPU and with WebGL2. It prints one JSON object per backend and
 * exits 0 only when every backend passes the approved fidelity and pass gates.
 */
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '.build');
await mkdir(outDir, { recursive: true });

await build({
	entryPoints: [join(here, 'probe-entry.ts')],
	bundle: true,
	format: 'esm',
	platform: 'browser',
	outfile: join(outDir, 'probe.js'),
	logLevel: 'silent',
});

const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#000}</style></head><body><script type="module" src="/probe.js"></script></body></html>`;
await writeFile(join(outDir, 'index.html'), html);

const server = createServer(async (request, response) => {
	const name = request.url === '/' ? 'index.html' : request.url.slice(1);
	try {
		const body = await readFile(join(outDir, name));
		response.writeHead(200, {
			'content-type': name.endsWith('.js') ? 'text/javascript' : 'text/html',
		});
		response.end(body);
	} catch {
		response.writeHead(404).end();
	}
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}/`;

const browser = await chromium.launch({
	args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
});

const results = [];
for (const backend of ['webgpu', 'webgl2']) {
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(String(error)));
	try {
		await page.goto(origin, { waitUntil: 'load' });
		const support = await page.evaluate(() => ({
			webgpu: typeof navigator.gpu !== 'undefined',
			webgl2: Boolean(document.createElement('canvas').getContext('webgl2')),
		}));
		const measured = await page.evaluate((target) => window.runProbe(target), backend);
		results.push({ ...measured, support, errors });
	} catch (error) {
		results.push({ backend, verdict: 'unavailable', error: String(error), errors });
	}
	await page.close();
}

await browser.close();
server.close();

for (const result of results) console.log(JSON.stringify(result));
const allPass = results.every(
	(result) =>
		result.verdict === 'pass' &&
		result.rows.every((row) => row.transmissionPasses <= 1),
);
process.exit(allPass ? 0 : 1);

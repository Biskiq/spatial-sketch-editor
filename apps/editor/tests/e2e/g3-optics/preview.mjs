/**
 * G3 · actual Live Preview (`VisitorPreviewSurface`) browser witness on both
 * WebGPU and WebGL2. Spawns Vite for `preview/index.html`, opens it in packaged
 * Chromium with perf marks enabled, and verifies that D1 fine settles and G3
 * publishes a real `d1`-closed view tile with owned pixels and zero page errors.
 */
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const editorDir = join(here, '../../..');
const port = Number(process.env.G3_PREVIEW_PORT ?? 5363);
const url = `http://127.0.0.1:${port}/tests/e2e/g3-optics/preview/index.html`;

const vite = spawn(
	'npx',
	[
		'vite',
		'--config',
		'tests/e2e/g3-optics/vite.preview.config.ts',
		'--host',
		'127.0.0.1',
		'--port',
		String(port),
		'--strictPort',
	],
	{
		cwd: editorDir,
		stdio: ['ignore', 'pipe', 'pipe'],
	},
);

async function waitForServer(timeoutMs = 30_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const res = await fetch(url);
			if (res.ok) return;
		} catch {}
		await new Promise((r) => setTimeout(r, 250));
	}
	throw new Error(`Vite preview server did not start at ${url}`);
}

const results = [];
try {
	await waitForServer();
	const browser = await chromium.launch({
		headless: true,
		args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
	});
	try {
		for (const backend of ['webgpu', 'webgl2']) {
			const page = await browser.newPage({
				viewport: { width: 640, height: 420 },
				deviceScaleFactor: 1,
			});
			const errors = [];
			page.on('pageerror', (e) => errors.push(String(e)));
			page.on('console', (m) => {
				if (m.type() === 'error') errors.push(m.text());
			});
			await page.addInitScript(() => {
				window.__BISKIQ_PERF__ = { enabled: true };
			});
			if (backend === 'webgl2')
				await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
			await page.goto(url, { waitUntil: 'load' });
			try {
				await page.waitForFunction(
					() => {
						const recs = window.__BISKIQ_PERF_RECORDS__ ?? [];
						return recs.some((r) => r.name === 'g3:pass' && r.detail?.final === true);
					},
					null,
					{ timeout: Number(process.env.G3_PREVIEW_TIMEOUT ?? 120_000) },
				);
			} catch (err) {
				const diag = await page.evaluate(() => ({
					records: window.__BISKIQ_PERF_RECORDS__ ?? [],
					body: document.body.innerText.slice(0, 400),
				}));
				console.error('PREVIEW DIAG:', backend, JSON.stringify({ errors, ...diag }, null, 2));
				throw err;
			}
			const records = await page.evaluate(() => window.__BISKIQ_PERF_RECORDS__ ?? []);
			const d1Fine = records.filter((r) => r.name === 'skylight:bounce' && r.detail?.level === 'fine').at(-1)?.detail ?? null;
			const g3Final = records.filter((r) => r.name === 'g3:pass' && r.detail?.final === true).at(-1)?.detail ?? null;
			const gates = {
				d1FinePublished: d1Fine !== null,
				g3FinalPublished: g3Final !== null,
				backendMatches: g3Final?.backend === backend,
				g3OwnedPixels: (g3Final?.owned ?? 0) > 50,
				realD1Closure: g3Final?.closure === 'd1' && (g3Final?.closures ?? 0) > 0,
				cappedConservative:
					g3Final?.width === 480 &&
					Array.isArray(g3Final?.labels) &&
					g3Final.labels.includes('tile-resolution-capped'),
				zeroPageErrors: errors.length === 0,
			};
			results.push({
				backend,
				pass: Object.values(gates).every(Boolean),
				gates,
				d1Fine,
				g3Final,
				errors,
			});
			await page.close();
		}
	} finally {
		await browser.close();
	}
} finally {
	vite.kill('SIGTERM');
}

const out = process.argv[2];
if (out) await writeFile(out, JSON.stringify(results, null, 2));
for (const r of results) console.log(JSON.stringify(r));
process.exit(results.every((r) => r.pass) ? 0 : 1);

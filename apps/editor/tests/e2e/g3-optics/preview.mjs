/**
 * G3 · actual Live Preview (`VisitorPreviewSurface`) browser witness on both
 * WebGPU and WebGL2. Spawns Vite for `preview/index.html`, opens it in packaged
 * Chromium with perf marks enabled, and verifies that D1 fine settles and G3
 * publishes a real `d1`-closed view tile with owned pixels and zero page errors.
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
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

const evidenceDir = process.argv[2] ? dirname(process.argv[2]) : join(here, 'evidence');
await mkdir(evidenceDir, { recursive: true });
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
			await page.waitForFunction(
				() => (window.__biskiqSolidNavigation?.().bindings ?? 0) > 0,
				null,
				{ timeout: Number(process.env.G3_NAVIGATION_TIMEOUT ?? 60_000) },
			);
			const records = await page.evaluate(() => window.__BISKIQ_PERF_RECORDS__ ?? []);
			const navigation = await page.evaluate(() => window.__biskiqSolidNavigation?.() ?? null);
			const keepExploring = page.getByRole('button', { name: 'Keep exploring' });
			if (await keepExploring.isVisible().catch(() => false)) {
				await keepExploring.click();
				await page.waitForTimeout(400);
				const close = page.getByRole('button', { name: /close/i }).first();
				if (await close.isVisible().catch(() => false)) await close.click();
				else await page.keyboard.press('Escape');
				await page.waitForTimeout(400);
			}
			const restShot = join(evidenceDir, `navigation-preview-${backend}-rest.png`);
			await page.screenshot({ path: restShot });
			// Continuous camera drag: the settled G3 tile hides on motion and the
			// navigation material is the only solid-transmission producer.
			const canvas = page.locator('canvas').first();
			const box = await canvas.boundingBox();
			const finalCountBefore = records.filter(
				(r) => r.name === 'g3:pass' && r.detail?.final === true,
			).length;
			if (box) {
				const cx = box.x + box.width / 2;
				const cy = box.y + box.height / 2;
				await page.mouse.move(cx, cy);
				await page.mouse.down();
				for (let i = 1; i <= 30; i += 1) {
					await page.mouse.move(cx + i * 2, cy + i * 0.5);
					await page.waitForTimeout(16);
				}
				await page.screenshot({
					path: join(evidenceDir, `navigation-preview-${backend}-moving.png`),
				});
				await page.mouse.up();
			}
			const movingRecords = await page.evaluate(() => window.__BISKIQ_PERF_RECORDS__ ?? []);
			const movingNavigation = await page.evaluate(
				() => window.__biskiqSolidNavigation?.() ?? null,
			);
			const finalCountMoving = movingRecords.filter(
				(r) => r.name === 'g3:pass' && r.detail?.final === true,
			).length;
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
				navigationBound: (navigation?.bindings ?? 0) > 0,
				navigationTable: (navigation?.tables ?? 0) > 0 && (navigation?.bytes ?? 0) > 0,
				navigationLabels:
					Array.isArray(navigation?.labels) &&
					navigation.labels.includes('solid-navigation-table') &&
					navigation.labels.includes('solid-navigation-raster'),
				navigationMovingBound: (movingNavigation?.bindings ?? 0) > 0,
				navigationTileHiddenOnMotion: finalCountMoving === finalCountBefore,
				zeroPageErrors: errors.length === 0,
			};
			results.push({
				backend,
				pass: Object.values(gates).every(Boolean),
				gates,
				d1Fine,
				g3Final,
				navigation,
				movingNavigation,
				screenshots: [
					`navigation-preview-${backend}-rest.png`,
					`navigation-preview-${backend}-moving.png`,
				],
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

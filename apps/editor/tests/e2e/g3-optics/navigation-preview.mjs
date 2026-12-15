/**
 * G3 navigation · actual detached Preview (`VisitorPreviewSurface`) browser
 * witness on WebGPU and WebGL2.
 *
 * Opens the G3 Preview fixture with `?nav=1`: two identical closed
 * `optical-solid/v1` glass blocks share one captured mesh and one medium, so
 * the navigation stage must share a single object-local exit table across both
 * occurrences. The runner waits for the settled G3 tile, dismisses the tour
 * overlay, screenshots the rest frame, drags the camera continuously, and
 * screenshots the moving frame while the settled tile is hidden. It also reads
 * the production `__biskiqSolidNavigation` diagnostics and checks that the
 * table stayed bound and the tile did not publish a new final pass in motion.
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const editorDir = join(here, '../../..');
const port = Number(process.env.G3_NAVIGATION_PREVIEW_PORT ?? 5364);
const url = `http://127.0.0.1:${port}/tests/e2e/g3-optics/preview/index.html?nav=1`;
const out = process.argv[2];
const evidenceDir = out ? dirname(out) : join(here, 'evidence');
await mkdir(evidenceDir, { recursive: true });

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
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error(`Vite navigation preview server did not start at ${url}`);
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
			page.on('pageerror', (error) => errors.push(String(error)));
			page.on('console', (message) => {
				if (message.type() === 'error') errors.push(message.text());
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
						const records = window.__BISKIQ_PERF_RECORDS__ ?? [];
						return records.some((record) => record.name === 'g3:pass' && record.detail?.final === true);
					},
					null,
					{ timeout: Number(process.env.G3_PREVIEW_TIMEOUT ?? 120_000) },
				);
				await page.waitForFunction(
					() => (window.__biskiqSolidNavigation?.().bindings ?? 0) >= 2,
					null,
					{ timeout: Number(process.env.G3_NAVIGATION_TIMEOUT ?? 60_000) },
				);
			} catch (error) {
				const diagnostics = await page.evaluate(() => ({
					records: window.__BISKIQ_PERF_RECORDS__ ?? [],
					navigation: window.__biskiqSolidNavigation?.() ?? null,
					body: document.body.innerText.slice(0, 400),
				}));
				console.error('NAVIGATION PREVIEW DIAG:', backend, JSON.stringify({ errors, ...diagnostics }, null, 2));
				throw error;
			}
			const keepExploring = page.getByRole('button', { name: 'Keep exploring' });
			if (await keepExploring.isVisible().catch(() => false)) {
				await keepExploring.click();
				await page.waitForTimeout(400);
				const close = page.getByRole('button', { name: /close/i }).first();
				if (await close.isVisible().catch(() => false)) await close.click();
				else await page.keyboard.press('Escape');
				await page.waitForTimeout(400);
			}
			const records = await page.evaluate(() => window.__BISKIQ_PERF_RECORDS__ ?? []);
			const navigation = await page.evaluate(() => window.__biskiqSolidNavigation?.() ?? null);
			await page.screenshot({ path: join(evidenceDir, `navigation-gallery-${backend}-rest.png`) });
			const finalCountBefore = records.filter(
				(record) => record.name === 'g3:pass' && record.detail?.final === true,
			).length;
			const canvas = page.locator('canvas').first();
			const box = await canvas.boundingBox();
			if (box) {
				const cx = box.x + box.width / 2;
				const cy = box.y + box.height / 2;
				await page.mouse.move(cx, cy);
				await page.mouse.down();
				for (let i = 1; i <= 30; i += 1) {
					await page.mouse.move(cx + i * 2, cy + i * 0.5);
					await page.waitForTimeout(16);
				}
				await page.screenshot({ path: join(evidenceDir, `navigation-gallery-${backend}-moving.png`) });
				await page.mouse.up();
			}
			const movingRecords = await page.evaluate(() => window.__BISKIQ_PERF_RECORDS__ ?? []);
			const movingNavigation = await page.evaluate(() => window.__biskiqSolidNavigation?.() ?? null);
			const finalCountMoving = movingRecords.filter(
				(record) => record.name === 'g3:pass' && record.detail?.final === true,
			).length;
			const g3Final =
				records.filter((record) => record.name === 'g3:pass' && record.detail?.final === true).at(-1)
					?.detail ?? null;
			const gates = {
				g3FinalPublished: g3Final !== null,
				backendMatches: g3Final?.backend === backend,
				navigationSharedTable: navigation?.tables === 1 && (navigation?.bindings ?? 0) >= 2,
				navigationBytes: (navigation?.bytes ?? 0) > 0,
				navigationLabels:
					Array.isArray(navigation?.labels) &&
					navigation.labels.includes('solid-navigation-table') &&
					navigation.labels.includes('solid-navigation-raster'),
				navigationMovingBound: (movingNavigation?.bindings ?? 0) >= 2,
				navigationTileHiddenOnMotion: finalCountMoving === finalCountBefore,
				zeroPageErrors: errors.length === 0,
			};
			results.push({
				backend,
				pass: Object.values(gates).every(Boolean),
				gates,
				g3Final,
				navigation,
				movingNavigation,
				screenshots: [
					`navigation-gallery-${backend}-rest.png`,
					`navigation-gallery-${backend}-moving.png`,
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

if (out) await writeFile(out, JSON.stringify(results, null, 2));
for (const result of results) console.log(JSON.stringify(result));
process.exit(results.every((result) => result.pass) ? 0 : 1);

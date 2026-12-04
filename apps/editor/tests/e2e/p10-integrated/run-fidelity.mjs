import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const [editor = 'http://localhost:5173', output = 'apps/editor/tests/e2e/p10-integrated/evidence'] = process.argv.slice(2);
const origin = new URL(editor).origin;
const GALLERY_A = 'project:f59cec66-deba-4d06-a970-de0ebaa440fa';
const TMP = '/tmp/biskiq-p10-fidelity';

await mkdir(output, { recursive: true });
await mkdir(TMP, { recursive: true });

function rgbToLab(r, g, b) {
	const lin = (c) => {
		const s = c / 255;
		return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	const rl = lin(r);
	const gl = lin(g);
	const bl = lin(b);
	const x = (0.4124 * rl + 0.3576 * gl + 0.1805 * bl) / 0.95047;
	const y = (0.2126 * rl + 0.7152 * gl + 0.0722 * bl) / 1.0;
	const z = (0.0193 * rl + 0.1192 * gl + 0.9505 * bl) / 1.08883;
	const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
	const fx = f(x);
	const fy = f(y);
	const fz = f(z);
	return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function deltaE76(rgb1, rgb2) {
	const [L1, a1, b1] = rgbToLab(...rgb1);
	const [L2, a2, b2] = rgbToLab(...rgb2);
	return Math.hypot(L1 - L2, a1 - a2, b1 - b2);
}

async function samplePatches(pngBuffer) {
	const patches = {
		centerFloor: { left: 560, top: 520, width: 320, height: 220 },
		artworkWall: { left: 480, top: 260, width: 480, height: 240 },
		upperSky: { left: 520, top: 100, width: 400, height: 140 },
	};
	const out = {};
	for (const [name, rect] of Object.entries(patches)) {
		const { data, info } = await sharp(pngBuffer).extract(rect).removeAlpha().raw().toBuffer({ resolveWithObject: true });
		let r = 0;
		let g = 0;
		let b = 0;
		const n = info.width * info.height;
		for (let i = 0; i < data.length; i += 3) {
			r += data[i];
			g += data[i + 1];
			b += data[i + 2];
		}
		const meanRgb = [+(r / n).toFixed(2), +(g / n).toFixed(2), +(b / n).toFixed(2)];
		const luminance = +((0.2126 * meanRgb[0] + 0.7152 * meanRgb[1] + 0.0722 * meanRgb[2]) / 255).toFixed(4);
		out[name] = { meanRgb, luminance };
	}
	return out;
}

const report = {
	capturedAt: new Date().toISOString(),
	editor: origin,
	projectId: GALLERY_A,
	backends: {},
	comparisons: {},
};

const buffers = { stage: {}, preview: {}, prepared: {} };
const viteProc = spawn('npx', ['vite', '--config', 'vite.d8c-probe.config.ts', '--port', '5380', '--strictPort'], {
	cwd: resolve('apps/editor'),
	stdio: 'ignore',
});
for (let i = 0; i < 40; i += 1) {
	try {
		const res = await fetch('http://127.0.0.1:5380/tests/e2e/p10-integrated/prepared-gallery.html');
		if (res.ok) break;
	} catch {}
	await new Promise((r) => setTimeout(r, 250));
}

try {
for (const backend of ['webgpu', 'webgl2']) {
	const browser = await chromium.launch({
		headless: true,
		args: backend === 'webgpu' ? ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'] : [],
	});
	try {
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		if (backend === 'webgl2') {
			await context.addInitScript(() => {
				Object.defineProperty(navigator, 'gpu', { configurable: true, get: () => undefined });
			});
		}
		await context.addInitScript(() => {
			window.__BISKIQ_PERF__ = { enabled: true };
		});
		const page = await context.newPage();
		page.setDefaultTimeout(60_000);

		await page.goto(origin);
		await page.getByText('Signed in as google:e2e-local-developer').waitFor();

		// 1. Settled Living Stage
		await page.goto(`${origin}/project/${encodeURIComponent(GALLERY_A)}/spatial`);
		const stageHost = page.locator('[data-canvas-host="stage"][data-phase="ready"]');
		await stageHost.waitFor({ state: 'attached', timeout: 120_000 });
		assert.equal(await stageHost.getAttribute('data-backend'), backend);
		await page.waitForTimeout(800);
		const stageStats = await page.evaluate(() => window.__BISKIQ_STAGE_STATS__?.() ?? null);
		buffers.stage[backend] = await page.screenshot({ path: join(TMP, `stage-${backend}.png`) });

		// 2. Detached Preview (guided View 1, zero Stage marks)
		await page.getByRole('button', { name: 'Preview', exact: true }).click();
		const previewHost = page.locator('[data-canvas-host="preview"][data-phase="ready"]');
		assert.equal(await previewHost.getAttribute('data-backend', { timeout: 120_000 }), backend);
		await page.getByRole('button', { name: /Take the guided tour/ }).click();
		await page.waitForTimeout(1200);
		assert.equal(await page.getByRole('application', { name: 'Spatial stage' }).count(), 0);
		buffers.preview[backend] = await page.screenshot({ path: join(TMP, `preview-${backend}.png`) });

		// 3. Prepared Gallery (test-only prepared-gallery.html at identical View 1 pose)
		const prepPage = await context.newPage();
		const prepErrors = [];
		prepPage.on('pageerror', (err) => prepErrors.push(err.message));
		prepPage.on('console', (msg) => {
			if (msg.type() === 'error') prepErrors.push(msg.text());
		});
		prepPage.setDefaultTimeout(60_000);
		await prepPage.route('**/api/**', async (route) => {
			const url = new URL(route.request().url());
			const res = await context.request.fetch(`${origin}${url.pathname}${url.search}`);
			await route.fulfill({
				status: res.status(),
				headers: res.headers(),
				body: await res.body(),
			});
		});
		await prepPage.goto(`http://127.0.0.1:5380/tests/e2e/p10-integrated/prepared-gallery.html?projectId=${encodeURIComponent(GALLERY_A)}`);
		const prepHost = prepPage.locator('[data-canvas-host="preview"][data-phase="ready"]');
		await prepHost.waitFor({ state: 'attached', timeout: 60_000 }).catch(() => {});
		const deadline = Date.now() + 20_000;
		let mountedState = null;
		while (Date.now() < deadline) {
			mountedState = await prepPage.evaluate(() => window.p5ReadMountedWorld?.() ?? null);
			if (mountedState?.backend === backend && mountedState?.keys?.length > 0) break;
			await prepPage.waitForTimeout(200);
		}
		assert.equal(mountedState?.backend, backend, `Prepared gallery backend mismatch: ${JSON.stringify({ mountedState, prepErrors })}`);
		await prepPage.waitForTimeout(1000);
		buffers.prepared[backend] = await prepPage.screenshot({ path: join(output, `gallery-a-prepared-${backend}.png`) });

		report.backends[backend] = {
			stageBackend: backend,
			previewBackend: backend,
			preparedBackend: mountedState.backend,
			preparedStats: mountedState.stats,
			stageStats,
			patches: {
				stage: await samplePatches(buffers.stage[backend]),
				preview: await samplePatches(buffers.preview[backend]),
				prepared: await samplePatches(buffers.prepared[backend]),
			},
		};
	} finally {
		await browser.close();
	}
}
} finally {
	viteProc.kill('SIGTERM');
}

for (const patchName of ['centerFloor', 'artworkWall', 'upperSky']) {
	report.comparisons[patchName] = {
		webgpuPreviewVsPreparedDeltaE: +deltaE76(
			report.backends.webgpu.patches.preview[patchName].meanRgb,
			report.backends.webgpu.patches.prepared[patchName].meanRgb,
		).toFixed(2),
		webgl2PreviewVsPreparedDeltaE: +deltaE76(
			report.backends.webgl2.patches.preview[patchName].meanRgb,
			report.backends.webgl2.patches.prepared[patchName].meanRgb,
		).toFixed(2),
		preparedWebgpuVsWebgl2DeltaE: +deltaE76(
			report.backends.webgpu.patches.prepared[patchName].meanRgb,
			report.backends.webgl2.patches.prepared[patchName].meanRgb,
		).toFixed(2),
		previewWebgpuVsWebgl2DeltaE: +deltaE76(
			report.backends.webgpu.patches.preview[patchName].meanRgb,
			report.backends.webgl2.patches.preview[patchName].meanRgb,
		).toFixed(2),
	};
}

await writeFile(join(output, 'p10-matched-fidelity.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));

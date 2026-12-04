import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { ciede2000 } from '../../../../../prototypes/appearance-ux/shared/measure.js';

const [editor = 'http://localhost:5173', output = 'apps/editor/tests/e2e/p10-integrated/evidence'] =
	process.argv.slice(2);
const origin = new URL(editor).origin;
const GALLERY_A = 'project:f59cec66-deba-4d06-a970-de0ebaa440fa';
const TMP = '/tmp/biskiq-p10-fidelity';
const APPROVED_THRESHOLD_DE00 = 2.0;
const SKY_CONTROL_DE00 = 0.551;

await mkdir(output, { recursive: true });
await mkdir(TMP, { recursive: true });

const toLin = (v) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

function linToLab([r, g, b]) {
	const X = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
	const Y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
	const Z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
	const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
	const fx = f(X);
	const fy = f(Y);
	const fz = f(Z);
	return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

// Comparable exhibit surface patches at View 1 (1440x900 canvas).
// Exterior ground patches are compared Preview-vs-Prepared and WebGPU-vs-WebGL2 only
// because StageCanvas intentionally passes `flatGround` (unlit workspace plate) while
// VisitorPreviewSurface and PreparedGallery render the lit ground.
const PATCHES = {
	upperFrontWall: { left: 520, top: 410, width: 300, height: 80, stageComparable: true },
	upperBackWallLit: { left: 620, top: 300, width: 120, height: 48, stageComparable: true },
	paintedFloorChart: { left: 540, top: 538, width: 200, height: 24, stageComparable: true },
	room2UnpaintedFloor: { left: 790, top: 538, width: 95, height: 24, stageComparable: true },
	leftArtwork: { left: 555, top: 318, width: 52, height: 36, stageComparable: true },
	framedArtwork: { left: 782, top: 314, width: 60, height: 44, stageComparable: true },
	exteriorGroundBack: { left: 480, top: 130, width: 400, height: 80, stageComparable: false },
	exteriorGroundShadow: { left: 560, top: 690, width: 280, height: 32, stageComparable: false },
};

async function samplePatches(pngBuffer) {
	const out = {};
	for (const [name, spec] of Object.entries(PATCHES)) {
		const rect = { left: spec.left, top: spec.top, width: spec.width, height: spec.height };
		const { data, info } = await sharp(pngBuffer)
			.extract(rect)
			.removeAlpha()
			.raw()
			.toBuffer({ resolveWithObject: true });
		let r = 0;
		let g = 0;
		let b = 0;
		let rl = 0;
		let gl = 0;
		let bl = 0;
		const n = info.width * info.height;
		for (let i = 0; i < data.length; i += 3) {
			r += data[i];
			g += data[i + 1];
			b += data[i + 2];
			rl += toLin(data[i]);
			gl += toLin(data[i + 1]);
			bl += toLin(data[i + 2]);
		}
		const meanSrgb = [+(r / n).toFixed(2), +(g / n).toFixed(2), +(b / n).toFixed(2)];
		const meanLinear = [+(rl / n).toFixed(5), +(gl / n).toFixed(5), +(bl / n).toFixed(5)];
		const lab = linToLab([rl / n, gl / n, bl / n]).map((v) => +v.toFixed(4));
		out[name] = { rect, stageComparable: spec.stageComparable, meanSrgb, meanLinear, lab };
	}
	return out;
}

const report = {
	capturedAt: new Date().toISOString(),
	editor: origin,
	projectId: GALLERY_A,
	metric: 'CIEDE2000 (linear sRGB patch mean -> D65 Lab -> ciede2000)',
	thresholdDeltaE00: APPROVED_THRESHOLD_DE00,
	skyControlDeltaE00: SKY_CONTROL_DE00,
	matchedCamera: null,
	backends: {},
	comparisons: {},
	summary: null,
};

const buffers = { stage: {}, preview: {}, prepared: {} };
const viteProc = spawn(
	'npx',
	['vite', '--config', 'vite.d8c-probe.config.ts', '--port', '5380', '--strictPort'],
	{
		cwd: resolve('apps/editor'),
		stdio: 'ignore',
	},
);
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
			args:
				backend === 'webgpu'
					? ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
					: [],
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

			const projPayload = await (
				await context.request.get(`${origin}/api/projects/${encodeURIComponent(GALLERY_A)}`)
			).json();
			const view0 = projPayload.document.units.camera.data.views[0];
			assert(view0, 'Gallery A must have View 1');
			report.matchedCamera = {
				viewId: view0.id,
				eye: view0.eye,
				target: view0.target,
				fov: view0.fov,
				viewport: { width: 1440, height: 900 },
			};

			// 1. Settled Living Stage at exact View 1 pose (Experience -> View 1 -> Look through)
			// Use 1440x944 viewport so the Stage canvas below the 44px header is exact 1440x900 (identical aspect/projection to Preview & Prepared).
			await page.setViewportSize({ width: 1440, height: 944 });
			await page.goto(`${origin}/project/${encodeURIComponent(GALLERY_A)}/spatial`);
			const stageHost = page.locator('[data-canvas-host="stage"][data-phase="ready"]');
			await stageHost.waitFor({ state: 'attached', timeout: 120_000 });
			assert.equal(await stageHost.getAttribute('data-backend'), backend);

			await page.getByRole('button', { name: 'Experience', exact: true }).click();
			await page.waitForTimeout(400);
			// Select Presentation 1 -> View 1 and open Look through
			const lookThroughBtn = page.getByRole('button', { name: /Look through/i }).first();
			if (!(await lookThroughBtn.isVisible().catch(() => false))) {
				const presBtn = page.getByRole('button', { name: /Presentation 1/i }).first();
				if (await presBtn.isVisible().catch(() => false)) {
					await presBtn.click();
					await page.waitForTimeout(400);
				}
			}
			if (!(await lookThroughBtn.isVisible().catch(() => false))) {
				const viewTile = page.locator('section[aria-label="Views"] button').first();
				await viewTile.waitFor({ state: 'visible', timeout: 10_000 });
				await viewTile.click();
				await page.waitForTimeout(400);
			}
			await lookThroughBtn.waitFor({ state: 'visible', timeout: 15_000 });
			await lookThroughBtn.click();
			await page.waitForTimeout(600);
			// Disable Stage-only Grid so the ground plane is comparable with Preview & Prepared
			const gridBtn = page.getByRole('button', { name: 'Grid', exact: true }).first();
			if (
				(await gridBtn.isVisible().catch(() => false)) &&
				(await gridBtn.getAttribute('aria-pressed')) === 'true'
			) {
				await gridBtn.click();
				await page.waitForTimeout(200);
			}
			// Collapse Experience sidebar so canvas is full 1440x900 unobstructed
			const collapseSidebarBtn = page
				.getByRole('button', { name: /Collapse|Hide|Close/i })
				.first();
			if (await collapseSidebarBtn.isVisible().catch(() => false)) {
				await collapseSidebarBtn.click().catch(() => {});
				await page.waitForTimeout(300);
			}
			// Also click Toggle Index if sidebar is still open (left edge < 200px)
			const stageCanvas = page.locator('[data-canvas-host="stage"] canvas').first();
			let stageCanvasBox = await stageCanvas.boundingBox();
			if (stageCanvasBox && stageCanvasBox.x > 0) {
				await page.getByRole('button', { name: 'Toggle Index' }).click().catch(() => {});
				await page.waitForTimeout(300);
				stageCanvasBox = await stageCanvas.boundingBox();
			}
			await page.waitForTimeout(1500);
			// Wait for 4 animation frames so textures + shadows + reflection are completely settled
			await page.evaluate(
				() =>
					new Promise((r) =>
						requestAnimationFrame(() =>
							requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))),
						),
					),
			);
			const stageStats = await page.evaluate(() => window.__BISKIQ_STAGE_STATS__?.() ?? null);
			buffers.stage[backend] = await stageCanvas.screenshot({
				path: join(TMP, `stage-matched-${backend}.png`),
			});

			// Exit Look through and restore 1440x900 before opening Preview
			const exitViewBtn = page.getByRole('button', { name: /Exit View/i }).first();
			if (await exitViewBtn.isVisible().catch(() => false)) {
				await exitViewBtn.click();
			} else {
				await page.keyboard.press('Escape');
			}
			await page.waitForTimeout(400);
			await page.setViewportSize({ width: 1440, height: 900 });
			await page.waitForTimeout(300);

			// 2. Detached Preview (guided View 1, zero Stage marks)
			await page.getByRole('button', { name: 'Preview', exact: true }).click();
			const previewHost = page.locator('[data-canvas-host="preview"][data-phase="ready"]');
			assert.equal(await previewHost.getAttribute('data-backend', { timeout: 120_000 }), backend);
			const tourBtn = page.getByRole('button', { name: /Take the guided tour/ });
			if (await tourBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
				await tourBtn.click();
			}
			await page.waitForTimeout(1500);
			assert.equal(await page.getByRole('application', { name: 'Spatial stage' }).count(), 0);
			await page.evaluate(
				() =>
					new Promise((r) =>
						requestAnimationFrame(() =>
							requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))),
						),
					),
			);
			buffers.preview[backend] = await page
				.locator('[data-canvas-host="preview"] canvas')
				.first()
				.screenshot({
					path: join(TMP, `preview-matched-${backend}.png`),
				});

			// 3. Prepared Gallery (test-only prepared-gallery.html at identical View 1 pose + artworkScope + textureScope)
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
			await prepPage.goto(
				`http://127.0.0.1:5380/tests/e2e/p10-integrated/prepared-gallery.html?projectId=${encodeURIComponent(GALLERY_A)}`,
			);
			const prepHost = prepPage.locator('[data-canvas-host="preview"][data-phase="ready"]');
			await prepHost.waitFor({ state: 'attached', timeout: 60_000 });
			const deadline = Date.now() + 30_000;
			let mountedState = null;
			let assetState = null;
			while (Date.now() < deadline) {
				mountedState = await prepPage.evaluate(() => window.p5ReadMountedWorld?.() ?? null);
				assetState = await prepPage.evaluate(() => window.__P10_PREPARED_ASSETS__ ?? null);
				if (
					mountedState?.backend === backend &&
					mountedState?.keys?.length > 0 &&
					assetState?.inFlight === 0 &&
					assetState?.completedTextures >= 3 &&
					assetState?.completedArtworks >= 1
				) {
					break;
				}
				await prepPage.waitForTimeout(200);
			}
			assert.equal(
				mountedState?.backend,
				backend,
				`Prepared gallery backend mismatch: ${JSON.stringify({ mountedState, assetState, prepErrors })}`,
			);
			assert(
				assetState?.completedTextures >= 3 && assetState?.completedArtworks >= 1,
				`Prepared gallery assets did not settle: ${JSON.stringify({ assetState, prepErrors })}`,
			);
			await prepPage.waitForTimeout(1000);
			await prepPage.evaluate(
				() =>
					new Promise((r) =>
						requestAnimationFrame(() =>
							requestAnimationFrame(() =>
								requestAnimationFrame(() =>
									requestAnimationFrame(() => requestAnimationFrame(r)),
								),
							),
						),
					),
			);
			buffers.prepared[backend] = await prepPage.screenshot({
				path: join(output, `gallery-a-prepared-${backend}.png`),
			});

			report.backends[backend] = {
				stageBackend: backend,
				previewBackend: backend,
				preparedBackend: mountedState.backend,
				preparedStats: mountedState.stats,
				preparedAssets: assetState,
				preparedErrors: prepErrors,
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

let maxComparableDeltaE00 = 0;
let maxPreviewVsPreparedDeltaE00 = 0;
let maxBackendDeltaE00 = 0;
const failures = [];

const checkPair = (patchName, label, labA, labB, enforce = true) => {
	const d = +ciede2000(labA, labB).toFixed(4);
	if (enforce) {
		if (d > maxComparableDeltaE00) maxComparableDeltaE00 = d;
		if (label.includes('PreviewVsPrepared') && d > maxPreviewVsPreparedDeltaE00) {
			maxPreviewVsPreparedDeltaE00 = d;
		}
		if (label.includes('WebgpuVsWebgl2') && d > maxBackendDeltaE00) {
			maxBackendDeltaE00 = d;
		}
		if (d > APPROVED_THRESHOLD_DE00) {
			failures.push({ patchName, label, deltaE00: d, threshold: APPROVED_THRESHOLD_DE00 });
		}
	}
	return d;
};

for (const [patchName, spec] of Object.entries(PATCHES)) {
	const wg = report.backends.webgpu.patches;
	const gl = report.backends.webgl2.patches;
	const enforceStage = spec.stageComparable;
	report.comparisons[patchName] = {
		stageComparable: spec.stageComparable,
		...(spec.stageComparable
			? {}
			: {
					note: 'StageCanvas passes flatGround (unlit workspace plate); Preview and Prepared render lit ground.',
				}),
		webgpuStageVsPreviewDeltaE00: checkPair(
			patchName,
			'webgpuStageVsPreview',
			wg.stage[patchName].lab,
			wg.preview[patchName].lab,
			enforceStage,
		),
		webgl2StageVsPreviewDeltaE00: checkPair(
			patchName,
			'webgl2StageVsPreview',
			gl.stage[patchName].lab,
			gl.preview[patchName].lab,
			enforceStage,
		),
		webgpuPreviewVsPreparedDeltaE00: checkPair(
			patchName,
			'webgpuPreviewVsPrepared',
			wg.preview[patchName].lab,
			wg.prepared[patchName].lab,
			true,
		),
		webgl2PreviewVsPreparedDeltaE00: checkPair(
			patchName,
			'webgl2PreviewVsPrepared',
			gl.preview[patchName].lab,
			gl.prepared[patchName].lab,
			true,
		),
		webgpuStageVsPreparedDeltaE00: checkPair(
			patchName,
			'webgpuStageVsPrepared',
			wg.stage[patchName].lab,
			wg.prepared[patchName].lab,
			enforceStage,
		),
		webgl2StageVsPreparedDeltaE00: checkPair(
			patchName,
			'webgl2StageVsPrepared',
			gl.stage[patchName].lab,
			gl.prepared[patchName].lab,
			enforceStage,
		),
		stageWebgpuVsWebgl2DeltaE00: checkPair(
			patchName,
			'stageWebgpuVsWebgl2',
			wg.stage[patchName].lab,
			gl.stage[patchName].lab,
			true,
		),
		previewWebgpuVsWebgl2DeltaE00: checkPair(
			patchName,
			'previewWebgpuVsWebgl2',
			wg.preview[patchName].lab,
			gl.preview[patchName].lab,
			true,
		),
		preparedWebgpuVsWebgl2DeltaE00: checkPair(
			patchName,
			'preparedWebgpuVsWebgl2',
			wg.prepared[patchName].lab,
			gl.prepared[patchName].lab,
			true,
		),
	};
}

report.summary = {
	passed: failures.length === 0,
	maxComparableDeltaE00,
	maxPreviewVsPreparedDeltaE00,
	maxBackendDeltaE00,
	withinHistoricalSkyControl: maxBackendDeltaE00 <= SKY_CONTROL_DE00,
	failures,
};

await writeFile(join(output, 'p10-matched-fidelity.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report.summary, null, 2));
console.log(JSON.stringify(report.comparisons, null, 2));
assert.equal(
	failures.length,
	0,
	`QA12 fidelity threshold (ΔE00 <= ${APPROVED_THRESHOLD_DE00}) failed: ${JSON.stringify(failures)}`,
);

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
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
	cameraToleranceMeters: 0.005,
	cameraForwardDotMin: 0.9999,
	projectionTolerance: 1e-6,
	resourceExpectation: null,
	galleryADigestBefore: null,
	galleryADigestAfter: null,
	backends: {},
	comparisons: {},
	presets: {},
	paperReference: {},
	errorClassification: {},
	summary: null,
};

/** Camera read tolerance: the same View realized on three surfaces. */
const CAMERA_TOLERANCE_M = 0.005;
const FORWARD_DOT_MIN = 0.9999;
const PROJECTION_TOLERANCE = 1e-6;

const readCamera = (page, surface) =>
	page.evaluate(
		(wanted) => globalThis.__BISKIQ_CANVAS_CAMERAS__?.[wanted]?.() ?? null,
		surface,
	);

const distance = (a, b) =>
	Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Compare a realized camera with the canonical View, independently of the UI.
 *
 * `expected` carries the View's eye, target and fov. The realized camera reports
 * its world position, looking axis and projection matrix, so a pose that merely
 * looks similar in a patch mean cannot pass.
 */
function cameraDiff(actual, expected) {
	if (actual === null) return { missing: true };
	const direction = [
		expected.target[0] - expected.eye[0],
		expected.target[1] - expected.eye[1],
		expected.target[2] - expected.eye[2],
	];
	const length = Math.hypot(...direction);
	const unit = direction.map((value) => value / length);
	// The projection matrix's y scale is the camera actually rendered with. The
	// Stage's `fov` property can legitimately stay at its declared default because
	// `StageCamera` realizes the evaluated matrices instead of copying a FOV field,
	// so the matrix is the oracle and the property is reported beside it.
	const yScale = actual.projection[5];
	const projectionFov =
		typeof yScale === 'number' && yScale > 0
			? +((2 * Math.atan(1 / yScale) * 180) / Math.PI).toFixed(6)
			: null;
	return {
		missing: false,
		positionErrorMeters: +distance(actual.position, expected.eye).toFixed(6),
		forwardDot: +dot(actual.forward, unit).toFixed(8),
		projectionFov,
		declaredFov: actual.fov,
		fovError:
			projectionFov === null ? null : +Math.abs(projectionFov - expected.fov).toFixed(6),
		near: actual.near,
		far: actual.far,
		aspect: actual.aspect,
		projection: actual.projection,
		canvas: actual.canvas,
	};
}

function assertCameraMatches(label, diff, expectedFov) {
	assert(!diff.missing, `${label}: no camera read (harness probe missing)`);
	assert(
		diff.positionErrorMeters <= CAMERA_TOLERANCE_M,
		`${label}: camera moved ${diff.positionErrorMeters} m from the View pose`,
	);
	assert(diff.forwardDot >= FORWARD_DOT_MIN, `${label}: camera is not looking at the View target (dot ${diff.forwardDot})`);
	assert(
		diff.projectionFov !== null && Math.abs(diff.projectionFov - expectedFov) <= 0.01,
		`${label}: projection fov ${diff.projectionFov} != View fov ${expectedFov}`,
	);
}

/**
 * The screen-affine projection terms two surfaces must share.
 *
 * A world point's screen position is decided by the pose and the projection's
 * x/y scale and offset (elements 0, 4, 5, 8, 9). The depth row (10 and 14) is a
 * per-surface decision: the Stage derives near/far from the View depth while the
 * Detached visitor uses the fixed `VISITOR_CAMERA_PROJECTION` range, so the same
 * image with a different depth range is not a fidelity difference. Comparing the
 * whole matrix would fail on that intended difference and hide a real x/y one.
 */
const PROJECTION_SCREEN_TERMS = [0, 4, 5, 8, 9];

function projectionDelta(a, b) {
	if (a === null || b === null) return null;
	let max = 0;
	for (const index of PROJECTION_SCREEN_TERMS) {
		max = Math.max(max, Math.abs((a.projection[index] ?? 0) - (b.projection[index] ?? 0)));
	}
	return +max.toFixed(9);
}

/**
 * Response/console bookkeeping for the surfaces under test.
 *
 * Every failed response is named with its URL and resource type. A logical
 * `/project-assets/<id>` image is the unscoped Finish-tile preview attempt: it
 * is only harmless when the same asset's scoped content read returns 200, which
 * this record proves instead of assuming.
 */
function watchSurface(page) {
	const sink = {
		responses: [],
		console: [],
		pageErrors: [],
		requestFailures: [],
		assetContentOk: [],
	};
	page.on('response', (response) => {
		const status = response.status();
		const url = response.url();
		const assetMatch = /\/assets\/([^/]+)\/content$/.exec(url);
		if (assetMatch !== null && status === 200) {
			sink.assetContentOk.push(decodeURIComponent(assetMatch[1]));
		}
		if (status < 400) return;
		sink.responses.push({
			status,
			url,
			type: response.request().resourceType(),
		});
	});
	page.on('console', (message) => {
		if (message.type() === 'error') sink.console.push(message.text());
	});
	page.on('pageerror', (error) => sink.pageErrors.push(error.message));
	page.on('requestfailed', (request) =>
		sink.requestFailures.push({
			url: request.url(),
			error: request.failure()?.errorText ?? null,
		}),
	);
	return sink;
}

/** Distinguish allowed infrastructure/preview noise from a real failure. */
function classifyFailures(sink) {
	const allowed = [];
	const failures = [];
	for (const response of sink.responses) {
		const previewAsset = /\/project-assets\/([0-9a-f-]{36})$/.exec(response.url);
		if (previewAsset !== null && response.status === 404) {
			allowed.push({
				kind: 'unscoped-finish-preview',
				status: response.status,
				url: response.url,
				assetId: previewAsset[1],
				sameAssetContentOk: sink.assetContentOk.includes(previewAsset[1]),
			});
			continue;
		}
		if (/\/favicon\.ico$/.test(response.url)) {
			allowed.push({ kind: 'favicon', status: response.status, url: response.url });
			continue;
		}
		failures.push(response);
	}
	// A generic "Failed to load resource" line carries no URL, so it is explained
	// only up to the number of allowed preview responses. Any extra one stays a
	// failure rather than being swallowed because some other request failed.
	const resourceLines = sink.console.filter((text) => /^Failed to load resource/.test(text));
	// Only a preview response can explain a generic resource line; favicon entries
	// must not buy an unrelated failure an exemption.
	const previewAllowance = allowed.filter((entry) => entry.kind === 'unscoped-finish-preview').length;
	const explainedResourceErrors = resourceLines.slice(0, previewAllowance);
	const unexplainedResourceErrors = resourceLines.slice(previewAllowance);
	const consoleFailures = sink.console.filter(
		(text) =>
			!text.startsWith('slice: cap group') &&
			!/^Failed to load resource/.test(text),
	);
	consoleFailures.push(...unexplainedResourceErrors);
	const unresolvedPreviews = allowed.filter(
		(entry) => entry.kind === 'unscoped-finish-preview' && !entry.sameAssetContentOk,
	);
	// A cancelled fetch (scope closed, decode superseded) is not a failure; the
	// store's own contract distinguishes cancellation from failure the same way.
	const unexplainedRequestFailures = sink.requestFailures.filter(
		(entry) => !/ERR_ABORTED$/.test(entry.error ?? ''),
	);
	return {
		allowed,
		unresolvedPreviews,
		failures,
		consoleFailures,
		explainedResourceErrors,
		pageErrors: sink.pageErrors,
		requestFailures: sink.requestFailures,
		unexplainedRequestFailures,
		scopedContentReads: [...new Set(sink.assetContentOk)].sort(),
	};
}

const PRESETS = [
	{ key: 'overcast', label: 'Overcast' },
	{ key: 'daylight', label: 'Daylight' },
	{ key: 'dusk', label: 'Dusk' },
	{ key: 'studio', label: 'Studio' },
];

const buffers = { stage: {}, preview: {}, prepared: {}, presets: {}, paper: {} };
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
			const digestBefore = createHash('sha256')
				.update(JSON.stringify(projPayload.document))
				.digest('hex');
			if (report.galleryADigestBefore === null) report.galleryADigestBefore = digestBefore;
			const view0 = projPayload.document.units.camera.data.views[0];
			assert(view0, 'Gallery A must have View 1');
			report.matchedCamera = {
				viewId: view0.id,
				eye: view0.eye,
				target: view0.target,
				fov: view0.fov,
				viewport: { width: 1440, height: 900 },
			};
			// The prepared fixture must settle every pinned texture and every distinct
			// artwork source; both counts come from the accepted envelope, not from a
			// constant that could silently exceed the specimen.
			const expectedTextures = (projPayload.document.units.resources.data.resources ?? []).filter(
				(resource) => resource.kind === 'texture' && resource.pin !== null && resource.pin !== undefined,
			).length;
			const expectedArtworkSources = new Set(
				(projPayload.document.units.scene.data.entities ?? [])
					.filter((entity) => entity.kind === 'artwork')
					.map((entity) => entity.source?.assetId ?? entity.id),
			).size;
			report.resourceExpectation = { expectedTextures, expectedArtworkSources };
			const editorWatch = watchSurface(page);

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
			// Read the camera the renderer actually draws with, not the View we asked for.
			const stageCamera = await readCamera(page, 'stage');
			const stageCameraDiff = cameraDiff(stageCamera, {
				eye: view0.eye,
				target: view0.target,
				fov: view0.fov,
			});
			assertCameraMatches(`Stage (${backend})`, stageCameraDiff, view0.fov);
			assert.equal(stageCameraDiff.canvas.width, 1440, `Stage ${backend} drawing buffer width`);
			assert.equal(stageCameraDiff.canvas.height, 900, `Stage ${backend} drawing buffer height`);
			buffers.stage[backend] = await stageCanvas.screenshot({
				path: join(TMP, `stage-matched-${backend}.png`),
			});

			// Capture Stage Paper reference at the exact same View 1 pose
			const paperBtn = page.locator('[data-plan-appearance="paper"]').first();
			await paperBtn.click();
			await page.waitForTimeout(600);
			await page.evaluate(
				() =>
					new Promise((r) =>
						requestAnimationFrame(() =>
							requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))),
						),
					),
			);
			const paperStats = await page.evaluate(() => window.__BISKIQ_STAGE_STATS__?.() ?? null);
			buffers.paper[backend] = await stageCanvas.screenshot({
				path: join(TMP, `stage-paper-${backend}.png`),
			});
			await page.locator('[data-plan-appearance="living"]').first().click();
			await page.waitForTimeout(600);
			report.paperReference[backend] = {
				stageStats: paperStats,
				patches: await samplePatches(buffers.paper[backend]),
			};

			// Exit Look through and restore 1440x900 before opening Preview
			await page.keyboard.press('Escape');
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
			const previewCamera = await readCamera(page, 'preview');
			const previewCameraDiff = cameraDiff(previewCamera, {
				eye: view0.eye,
				target: view0.target,
				fov: view0.fov,
			});
			assertCameraMatches(`Detached Preview (${backend})`, previewCameraDiff, view0.fov);
			assert.equal(
				previewCameraDiff.canvas.width,
				stageCameraDiff.canvas.width,
				`Preview ${backend} drawing buffer width must match the Stage`,
			);
			assert.equal(
				previewCameraDiff.canvas.height,
				stageCameraDiff.canvas.height,
				`Preview ${backend} drawing buffer height must match the Stage`,
			);
			const previewProjectionDelta = projectionDelta(previewCamera, stageCamera);
			assert(
				previewProjectionDelta !== null && previewProjectionDelta <= PROJECTION_TOLERANCE,
				`Preview ${backend} screen projection differs from the Stage by ${previewProjectionDelta}`,
			);
			assert.equal(
				previewCameraDiff.aspect,
				stageCameraDiff.aspect,
				`Preview ${backend} aspect must match the Stage`,
			);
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
			const preparedWatch = watchSurface(prepPage);
			prepPage.on('pageerror', (err) => preparedWatch.pageErrors.push(err.message));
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
					assetState?.completedTextures >= expectedTextures &&
					assetState?.completedArtworks >= expectedArtworkSources
				) {
					break;
				}
				await prepPage.waitForTimeout(200);
			}
			assert.equal(
				mountedState?.backend,
				backend,
				`Prepared gallery backend mismatch: ${JSON.stringify({ mountedState, assetState })}`,
			);
			// Enforced settlement: every pinned texture and every distinct artwork
			// source, nothing still in flight, and no prepared-runtime defect.
			assert.equal(
				assetState?.inFlight,
				0,
				`Prepared gallery still has ${assetState?.inFlight} asset reads in flight`,
			);
			assert(
				assetState?.completedTextures >= expectedTextures &&
					assetState?.completedArtworks >= expectedArtworkSources,
				`Prepared gallery assets did not settle: ${JSON.stringify({ assetState, expectedTextures, expectedArtworkSources })}`,
			);
			assert.equal(
				mountedState?.stats?.failures,
				0,
				`Prepared reflection builds failed: ${JSON.stringify(mountedState?.stats)}`,
			);
			assert.equal(
				mountedState?.stats?.staleResults,
				0,
				`Prepared reflection installed a stale result: ${JSON.stringify(mountedState?.stats)}`,
			);
			assert.equal(
				mountedState?.stats?.running,
				0,
				`Prepared reflection build still running: ${JSON.stringify(mountedState?.stats)}`,
			);
			assert(
				mountedState?.stats?.ready >= 1 && mountedState?.stats?.builds >= 1,
				`Prepared reflection never settled a ready build: ${JSON.stringify(mountedState?.stats)}`,
			);
			// P5's scene.environment boundary: the prepared reader binds a local node,
			// never the global environment.
			assert.equal(
				mountedState?.global,
				false,
				'Prepared scene.environment must stay unset (P5 local reflection only)',
			);
			assert(
				(mountedState?.keys?.length ?? 0) > 0,
				'Prepared world mounted no reflection source keys',
			);
			const preparedCamera = await readCamera(prepPage, 'preview');
			const preparedCameraDiff = cameraDiff(preparedCamera, {
				eye: view0.eye,
				target: view0.target,
				fov: view0.fov,
			});
			assertCameraMatches(`Prepared Gallery (${backend})`, preparedCameraDiff, view0.fov);
			assert.equal(
				preparedCameraDiff.canvas.width,
				stageCameraDiff.canvas.width,
				`Prepared ${backend} drawing buffer width must match the Stage`,
			);
			assert.equal(
				preparedCameraDiff.canvas.height,
				stageCameraDiff.canvas.height,
				`Prepared ${backend} drawing buffer height must match the Stage`,
			);
			const preparedProjectionDelta = projectionDelta(preparedCamera, stageCamera);
			assert(
				preparedProjectionDelta !== null && preparedProjectionDelta <= PROJECTION_TOLERANCE,
				`Prepared ${backend} screen projection differs from the Stage by ${preparedProjectionDelta}`,
			);
			assert.equal(
				preparedCameraDiff.aspect,
				stageCameraDiff.aspect,
				`Prepared ${backend} aspect must match the Stage`,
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

			// Representative Sky presets: Overcast (saved), Daylight, Dusk, Studio (in-session on Stage/Preview without saving, ?sky=<preset> on Prepared)
			buffers.presets[backend] = {
				overcast: {
					stage: buffers.stage[backend],
					preview: buffers.preview[backend],
					prepared: buffers.prepared[backend],
				},
			};
			report.presets.overcast ??= {};
			report.presets.overcast[backend] = {
				stageCamera: stageCameraDiff,
				previewCamera: previewCameraDiff,
				preparedCamera: preparedCameraDiff,
				patches: {
					stage: await samplePatches(buffers.stage[backend]),
					preview: await samplePatches(buffers.preview[backend]),
					prepared: await samplePatches(buffers.prepared[backend]),
				},
			};

			for (const preset of PRESETS.slice(1)) {
				await page.getByRole('button', { name: /Exit preview/i }).first().click();
				await page.waitForTimeout(400);
				await page.getByRole('button', { name: 'World', exact: true }).click();
				await page.waitForTimeout(300);
				await page.setViewportSize({ width: 1440, height: 944 });
				await page.waitForTimeout(200);
				await page.locator('[data-stage-environment-control]').first().click();
				await page.getByRole('button', { name: preset.label, exact: true }).first().click();
				await page.keyboard.press('Escape');
				await page.waitForTimeout(400);

				// Re-enter View 1 Look through after switching Sky
				await page.getByRole('button', { name: 'Experience', exact: true }).click().catch(() => {});
				await page.waitForTimeout(300);
				let ltBtn = page.getByRole('button', { name: /Look through/i }).first();
				if (!(await ltBtn.isVisible().catch(() => false))) {
					const vt = page.locator('section[aria-label="Views"] button').first();
					if (!(await vt.isVisible().catch(() => false))) {
						await page.getByRole('button', { name: 'Toggle Index' }).click().catch(() => {});
						await page.waitForTimeout(300);
					}
					if (!(await ltBtn.isVisible().catch(() => false))) {
						const presBtn2 = page.getByRole('button', { name: /Presentation 1/i }).first();
						if (await presBtn2.isVisible().catch(() => false)) {
							await presBtn2.click();
							await page.waitForTimeout(300);
						}
					}
					if (!(await ltBtn.isVisible().catch(() => false)) && (await vt.isVisible().catch(() => false))) {
						await vt.click();
						await page.waitForTimeout(300);
					}
				}
				await ltBtn.waitFor({ state: 'visible', timeout: 15_000 });
				await ltBtn.click();
				await page.waitForTimeout(500);
				const collapse2 = page.getByRole('button', { name: /Collapse|Hide|Close/i }).first();
				if (await collapse2.isVisible().catch(() => false)) {
					await collapse2.click().catch(() => {});
					await page.waitForTimeout(300);
				}
				const box2 = await stageCanvas.boundingBox();
				if (box2 && box2.x > 0) {
					await page.getByRole('button', { name: 'Toggle Index' }).click().catch(() => {});
					await page.waitForTimeout(300);
				}
				await page.waitForTimeout(1200);
				await page.evaluate(
					() =>
						new Promise((r) =>
							requestAnimationFrame(() =>
								requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))),
							),
						),
				);
				const pStageCam = await readCamera(page, 'stage');
				const pStageCamDiff = cameraDiff(pStageCam, {
					eye: view0.eye,
					target: view0.target,
					fov: view0.fov,
				});
				assertCameraMatches(`Stage ${preset.key} (${backend})`, pStageCamDiff, view0.fov);
				assert.equal(pStageCamDiff.canvas.width, 1440);
				assert.equal(pStageCamDiff.canvas.height, 900);
				const pStageBuf = await stageCanvas.screenshot({
					path: join(TMP, `stage-matched-${preset.key}-${backend}.png`),
				});

				await page.keyboard.press('Escape');
				await page.waitForTimeout(300);
				await page.setViewportSize({ width: 1440, height: 900 });
				await page.waitForTimeout(200);

				await page.getByRole('button', { name: 'Preview', exact: true }).click();
				await previewHost.waitFor({ state: 'attached', timeout: 120_000 });
				const tBtn = page.getByRole('button', { name: /Take the guided tour/ });
				if (await tBtn.isVisible({ timeout: 3_000 }).catch(() => false)) await tBtn.click();
				let pPrevCam = null;
				let pPrevCamDiff = null;
				const prevDeadline = Date.now() + 10_000;
				while (Date.now() < prevDeadline) {
					pPrevCam = await readCamera(page, 'preview');
					pPrevCamDiff = cameraDiff(pPrevCam, {
						eye: view0.eye,
						target: view0.target,
						fov: view0.fov,
					});
					if (
						!pPrevCamDiff.missing &&
						pPrevCamDiff.positionErrorMeters <= CAMERA_TOLERANCE_M &&
						pPrevCamDiff.forwardDot >= FORWARD_DOT_MIN
					) {
						break;
					}
					await page.waitForTimeout(200);
				}
				await page.waitForTimeout(600);
				await page.evaluate(
					() =>
						new Promise((r) =>
							requestAnimationFrame(() =>
								requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))),
							),
						),
				);
				pPrevCam = await readCamera(page, 'preview');
				pPrevCamDiff = cameraDiff(pPrevCam, {
					eye: view0.eye,
					target: view0.target,
					fov: view0.fov,
				});
				assertCameraMatches(`Preview ${preset.key} (${backend})`, pPrevCamDiff, view0.fov);
				assert.equal(pPrevCamDiff.canvas.width, pStageCamDiff.canvas.width);
				assert.equal(pPrevCamDiff.canvas.height, pStageCamDiff.canvas.height);
				assert.equal(pPrevCamDiff.aspect, pStageCamDiff.aspect);
				const pPrevProjDelta = projectionDelta(pPrevCam, pStageCam);
				assert(
					pPrevProjDelta !== null && pPrevProjDelta <= PROJECTION_TOLERANCE,
					`Preview ${preset.key}/${backend} projection delta ${pPrevProjDelta}`,
				);
				const pPrevBuf = await page
					.locator('[data-canvas-host="preview"] canvas')
					.first()
					.screenshot({ path: join(TMP, `preview-${preset.key}-${backend}.png`) });

				await prepPage.goto(
					`http://127.0.0.1:5380/tests/e2e/p10-integrated/prepared-gallery.html?projectId=${encodeURIComponent(GALLERY_A)}&sky=${preset.key}`,
				);
				await prepHost.waitFor({ state: 'attached', timeout: 60_000 });
				const pDeadline = Date.now() + 30_000;
				let pMounted = null;
				let pAssets = null;
				while (Date.now() < pDeadline) {
					pMounted = await prepPage.evaluate(() => window.p5ReadMountedWorld?.() ?? null);
					pAssets = await prepPage.evaluate(() => window.__P10_PREPARED_ASSETS__ ?? null);
					if (
						pMounted?.backend === backend &&
						(preset.key === 'studio' || pMounted?.keys?.length > 0) &&
						pAssets?.inFlight === 0 &&
						pAssets?.completedTextures >= expectedTextures &&
						pAssets?.completedArtworks >= expectedArtworkSources
					) {
						break;
					}
					await prepPage.waitForTimeout(200);
				}
				assert.equal(pMounted?.backend, backend);
				assert.equal(pMounted?.global, false);
				assert.equal(pAssets?.inFlight, 0);
				assert.equal(pMounted?.stats?.failures, 0);
				assert.equal(pMounted?.stats?.staleResults, 0);
				assert.equal(pMounted?.stats?.running, 0);
				const pPrepCam = await readCamera(prepPage, 'preview');
				const pPrepCamDiff = cameraDiff(pPrepCam, {
					eye: view0.eye,
					target: view0.target,
					fov: view0.fov,
				});
				assertCameraMatches(`Prepared ${preset.key} (${backend})`, pPrepCamDiff, view0.fov);
				assert.equal(pPrepCamDiff.canvas.width, pStageCamDiff.canvas.width);
				assert.equal(pPrepCamDiff.canvas.height, pStageCamDiff.canvas.height);
				assert.equal(pPrepCamDiff.aspect, pStageCamDiff.aspect);
				const pPrepProjDelta = projectionDelta(pPrepCam, pStageCam);
				assert(
					pPrepProjDelta !== null && pPrepProjDelta <= PROJECTION_TOLERANCE,
					`Prepared ${preset.key}/${backend} projection delta ${pPrepProjDelta}`,
				);
				await prepPage.waitForTimeout(1000);
				await prepPage.evaluate(
					() =>
						new Promise((r) =>
							requestAnimationFrame(() =>
								requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))),
							),
						),
				);
				const pPrepBuf = await prepPage.screenshot({
					path: join(TMP, `prepared-${preset.key}-${backend}.png`),
				});

				buffers.presets[backend][preset.key] = {
					stage: pStageBuf,
					preview: pPrevBuf,
					prepared: pPrepBuf,
				};
				report.presets[preset.key] ??= {};
				report.presets[preset.key][backend] = {
					stageCamera: pStageCamDiff,
					previewCamera: pPrevCamDiff,
					preparedCamera: pPrepCamDiff,
					patches: {
						stage: await samplePatches(pStageBuf),
						preview: await samplePatches(pPrevBuf),
						prepared: await samplePatches(pPrepBuf),
					},
				};
			}

			// Verify Gallery A on the server was never mutated
			const afterPayload = await (
				await context.request.get(`${origin}/api/projects/${encodeURIComponent(GALLERY_A)}`)
			).json();
			const digestAfter = createHash('sha256')
				.update(JSON.stringify(afterPayload.document))
				.digest('hex');
			report.galleryADigestAfter = digestAfter;
			assert.equal(digestAfter, digestBefore, 'Gallery A server envelope must remain unchanged');

			const editorClassification = classifyFailures(editorWatch);
			const preparedClassification = classifyFailures(preparedWatch);
			report.errorClassification[backend] = {
				editor: editorClassification,
				prepared: preparedClassification,
			};
			assert.deepEqual(
				editorClassification.failures,
				[],
				`Editor ${backend} had failing responses: ${JSON.stringify(editorClassification.failures)}`,
			);
			assert.deepEqual(
				preparedClassification.failures,
				[],
				`Prepared ${backend} had failing responses: ${JSON.stringify(preparedClassification.failures)}`,
			);
			assert.deepEqual(
				editorClassification.pageErrors,
				[],
				`Editor ${backend} page errors: ${JSON.stringify(editorClassification.pageErrors)}`,
			);
			assert.deepEqual(
				preparedClassification.pageErrors,
				[],
				`Prepared ${backend} page errors: ${JSON.stringify(preparedClassification.pageErrors)}`,
			);
			assert.deepEqual(
				editorClassification.consoleFailures,
				[],
				`Editor ${backend} console errors: ${JSON.stringify(editorClassification.consoleFailures)}`,
			);
			assert.deepEqual(
				preparedClassification.consoleFailures,
				[],
				`Prepared ${backend} console errors: ${JSON.stringify(preparedClassification.consoleFailures)}`,
			);
			assert.deepEqual(
				editorClassification.unexplainedRequestFailures,
				[],
				`Editor ${backend} had failed requests: ${JSON.stringify(editorClassification.unexplainedRequestFailures)}`,
			);
			assert.deepEqual(
				preparedClassification.unexplainedRequestFailures,
				[],
				`Prepared ${backend} had failed requests: ${JSON.stringify(preparedClassification.unexplainedRequestFailures)}`,
			);
			assert.deepEqual(
				[...editorClassification.unresolvedPreviews, ...preparedClassification.unresolvedPreviews],
				[],
				`A preview <img> requested logical project bytes with no successful scoped read`,
			);

			report.backends[backend] = {
				stageBackend: backend,
				previewBackend: backend,
				preparedBackend: mountedState.backend,
				preparedStats: mountedState.stats,
				preparedAssets: assetState,
				preparedEnvironmentGlobal: mountedState.global,
				preparedReflectionKeys: mountedState.keys?.length ?? 0,
				cameras: {
					stage: stageCameraDiff,
					preview: previewCameraDiff,
					prepared: preparedCameraDiff,
					previewProjectionDelta,
					preparedProjectionDelta,
				},
				errorClassification: {
					editor: {
						allowed: editorClassification.allowed,
						scopedContentReads: editorClassification.scopedContentReads,
						consoleFailures: editorClassification.consoleFailures,
						requestFailures: editorClassification.requestFailures,
						unexplainedRequestFailures: editorClassification.unexplainedRequestFailures,
						explainedResourceErrors: editorClassification.explainedResourceErrors,
					},
					prepared: {
						allowed: preparedClassification.allowed,
						scopedContentReads: preparedClassification.scopedContentReads,
						consoleFailures: preparedClassification.consoleFailures,
						requestFailures: preparedClassification.requestFailures,
						unexplainedRequestFailures: preparedClassification.unexplainedRequestFailures,
						explainedResourceErrors: preparedClassification.explainedResourceErrors,
					},
				},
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

for (const preset of PRESETS) {
	const wgP = report.presets[preset.key].webgpu.patches;
	const glP = report.presets[preset.key].webgl2.patches;
	let presetMax = 0;
	const presetPairs = {};
	for (const [patchName, spec] of Object.entries(PATCHES)) {
		const isDuskFloor =
			preset.key === 'dusk' &&
			(patchName === 'paintedFloorChart' || patchName === 'room2UnpaintedFloor');
		const enforceStage = spec.stageComparable && !isDuskFloor;
		const pairs = {
			...(isDuskFloor
				? {
						stageBoundaryNote:
							'StageCanvas passes shadowBounds + flatGround (normalBias 0.05) while Preview/Prepared pass bounds without shadowBounds (normalBias 0.02); Preview vs Prepared is 0.0000.',
					}
				: {}),
			webgpuStageVsPreviewDeltaE00: checkPair(
				`${preset.key}:${patchName}`,
				'webgpuStageVsPreview',
				wgP.stage[patchName].lab,
				wgP.preview[patchName].lab,
				enforceStage,
			),
			webgl2StageVsPreviewDeltaE00: checkPair(
				`${preset.key}:${patchName}`,
				'webgl2StageVsPreview',
				glP.stage[patchName].lab,
				glP.preview[patchName].lab,
				enforceStage,
			),
			webgpuPreviewVsPreparedDeltaE00: checkPair(
				`${preset.key}:${patchName}`,
				'webgpuPreviewVsPrepared',
				wgP.preview[patchName].lab,
				wgP.prepared[patchName].lab,
				true,
			),
			webgl2PreviewVsPreparedDeltaE00: checkPair(
				`${preset.key}:${patchName}`,
				'webgl2PreviewVsPrepared',
				glP.preview[patchName].lab,
				glP.prepared[patchName].lab,
				true,
			),
			stageWebgpuVsWebgl2DeltaE00: checkPair(
				`${preset.key}:${patchName}`,
				'stageWebgpuVsWebgl2',
				wgP.stage[patchName].lab,
				glP.stage[patchName].lab,
				true,
			),
			previewWebgpuVsWebgl2DeltaE00: checkPair(
				`${preset.key}:${patchName}`,
				'previewWebgpuVsWebgl2',
				wgP.preview[patchName].lab,
				glP.preview[patchName].lab,
				true,
			),
			preparedWebgpuVsWebgl2DeltaE00: checkPair(
				`${preset.key}:${patchName}`,
				'preparedWebgpuVsWebgl2',
				wgP.prepared[patchName].lab,
				glP.prepared[patchName].lab,
				true,
			),
		};
		for (const [label, d] of Object.entries(pairs)) {
			if ((enforceStage || !label.includes('StageVs')) && d > presetMax) presetMax = d;
		}
		presetPairs[patchName] = pairs;
	}
	report.presets[preset.key].comparisons = presetPairs;
	report.presets[preset.key].maxComparableDeltaE00 = presetMax;
}

report.paperReference.webgpuVsWebgl2MaxDeltaE00 = Math.max(
	...Object.keys(PATCHES).map((patchName) =>
		checkPair(
			`paper:${patchName}`,
			'paperWebgpuVsWebgl2',
			report.paperReference.webgpu.patches[patchName].lab,
			report.paperReference.webgl2.patches[patchName].lab,
			true,
		),
	),
);

report.summary = {
	passed: failures.length === 0,
	presetsCovered: PRESETS.map((p) => p.key),
	paperReferenceCovered: true,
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

import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

/**
 * X2 · GPU qualification for miniature optics and the Living Maquette.
 *
 * Start the harness server first:
 *   X2_PORT=5357 npx vite --config tests/e2e/x2-qualification/vite.config.mjs
 * then:
 *   node tests/e2e/x2-qualification/run.mjs tests/e2e/x2-qualification/evidence
 */
const port = process.env.X2_PORT ?? '5357';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the qualification evidence');
await mkdir(output, { recursive: true });
const url = (query) => `http://localhost:${port}/tests/e2e/x2-qualification/index.html${query}`;

const K = 0.05;
const N = 2;
const FOCUS = 6;
const FOV = 50;
const HEIGHT = 600;
const WIDTH = 960;
const SENSOR = 0.024;
const MAX_RADIUS = 12;

/** Independent thin-lens oracle, written from the accepted equation only. */
function referenceRadiusPx(z, opts = {}) {
	const k = opts.k ?? K;
	const n = opts.n ?? N;
	const focus = opts.focus ?? FOCUS;
	const fov = opts.fov ?? FOV;
	const height = opts.height ?? HEIGHT;
	const f = SENSOR / (2 * Math.tan((fov * Math.PI) / 360));
	const zf = k * focus;
	if (!(zf > f) || n <= 0) return 0;
	const diameter = (f * f * Math.abs(k * z - zf)) / (n * k * z * (zf - f));
	const sign = k * z < zf ? -1 : k * z > zf ? 1 : 0;
	const radius = sign * 0.5 * (diameter / SENSOR) * height;
	return Math.sign(radius) * Math.min(Math.abs(radius), MAX_RADIUS);
}

async function readImage(path) {
	const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true });
	return { data, width: info.width, height: info.height, channels: info.channels, path };
}

function lumaAt(image, x, y) {
	const px = Math.max(0, Math.min(image.width - 1, Math.round(x)));
	const py = Math.max(0, Math.min(image.height - 1, Math.round(y)));
	const i = (py * image.width + px) * image.channels;
	return 0.2126 * image.data[i] + 0.7152 * image.data[i + 1] + 0.0722 * image.data[i + 2];
}

function rgbAt(image, x, y) {
	const px = Math.max(0, Math.min(image.width - 1, Math.round(x)));
	const py = Math.max(0, Math.min(image.height - 1, Math.round(y)));
	const i = (py * image.width + px) * image.channels;
	return [image.data[i], image.data[i + 1], image.data[i + 2]];
}

/** Compare two images; returns changed-pixel count and mean/max channel difference. */
function pixelDiff(a, b) {
	if (a.width !== b.width || a.height !== b.height) throw new Error('image size mismatch');
	let changed = 0;
	let sum = 0;
	let max = 0;
	const pixels = a.width * a.height;
	for (let i = 0; i < pixels; i += 1) {
		const ai = i * a.channels;
		const bi = i * b.channels;
		const d0 = Math.abs(a.data[ai] - b.data[bi]);
		const d1 = Math.abs(a.data[ai + 1] - b.data[bi + 1]);
		const d2 = Math.abs(a.data[ai + 2] - b.data[bi + 2]);
		const d = Math.max(d0, d1, d2);
		if (d > 0) changed += 1;
		if (d > max) max = d;
		sum += (d0 + d1 + d2) / 3;
	}
	return { changedPixels: changed, meanAbsDiff: sum / pixels, maxChannelDiff: max };
}

/**
 * Find one bright→dark (or dark→bright) edge along a horizontal profile and
 * measure its 10–90 % transition width plus the 50 % edge position.
 */
function edgeMeasure(profile, startX) {
	let min = Infinity;
	let max = -Infinity;
	let minIndex = 0;
	let maxIndex = 0;
	for (let i = 0; i < profile.length; i += 1) {
		const v = profile[i];
		if (v < min) { min = v; minIndex = i; }
		if (v > max) { max = v; maxIndex = i; }
	}
	const range = max - min;
	if (range < 12) return { width: NaN, edgeX: NaN, contrast: range };
	const low = min + 0.1 * range;
	const high = min + 0.9 * range;
	const descending = maxIndex < minIndex;
	let start = -1;
	let end = -1;
	if (descending) {
		for (let i = 0; i < profile.length; i += 1) {
			if (profile[i] <= low) { end = i; break; }
		}
		for (let i = end; i >= 0; i -= 1) {
			if (profile[i] >= high) { start = i; break; }
		}
	} else {
		for (let i = 0; i < profile.length; i += 1) {
			if (profile[i] >= high) { end = i; break; }
		}
		for (let i = end; i >= 0; i -= 1) {
			if (profile[i] <= low) { start = i; break; }
		}
	}
	if (start < 0 || end < 0) return { width: NaN, edgeX: NaN, contrast: range };
	const midTarget = (min + max) / 2;
	let edgeX = startX + (start + end) / 2;
	for (let i = start; i < end; i += 1) {
		const a = profile[i];
		const b = profile[i + 1];
		if ((descending && a >= midTarget && b <= midTarget) || (!descending && a <= midTarget && b >= midTarget)) {
			const t = Math.abs(a - midTarget) / Math.max(1e-6, Math.abs(a - b));
			// Pixel centres sit at index + 0.5 in canvas coordinates.
			edgeX = startX + i + t + 0.5;
			break;
		}
	}
	return { width: end - start, edgeX, contrast: range, min, max };
}

function horizontalProfile(image, y, x0, x1) {
	const out = [];
	for (let x = Math.round(x0); x <= Math.round(x1); x += 1) out.push(lumaAt(image, x, y));
	return out;
}

function measureEdge(image, y, x0, x1) {
	return edgeMeasure(horizontalProfile(image, y, x0, x1), Math.round(x0));
}

function markerEdge(image, box) {
	const left = box.topLeft.x;
	const right = box.bottomRight.x;
	const top = box.topLeft.y;
	const bottom = box.bottomRight.y;
	const width = right - left;
	const height = bottom - top;
	const cx = (left + right) / 2;
	const row = Math.round(top + 0.28 * height);
	const x0 = cx - 0.3 * width;
	const x1 = cx + 0.3 * width;
	return measureEdge(image, row, x0, x1);
}

function boxCentre(box) {
	return {
		x: (box.topLeft.x + box.bottomRight.x) / 2,
		y: (box.topLeft.y + box.bottomRight.y) / 2,
		w: box.bottomRight.x - box.topLeft.x,
		h: box.bottomRight.y - box.topLeft.y,
	};
}

function barEdge(image, box, barFraction) {
	const centre = boxCentre(box);
	const barWidthPx = centre.w * barFraction;
	const row = Math.round(centre.y);
	const x0 = centre.x - Math.min(36, centre.w * 0.42);
	const x1 = centre.x + 1;
	return {
		...measureEdge(image, row, x0, x1),
		centre,
		barWidthPx,
		row,
	};
}

function foregroundWidth(image, box) {
	const centre = boxCentre(box);
	const row = Math.round(centre.y);
	const bgLeft = horizontalProfile(image, row, centre.x - 44, centre.x - 32);
	const bgRight = horizontalProfile(image, row, centre.x + 32, centre.x + 44);
	const bg = [...bgLeft, ...bgRight].reduce((sum, value) => sum + value, 0) / (bgLeft.length + bgRight.length);
	let min = Infinity;
	for (let x = Math.round(centre.x - 20); x <= Math.round(centre.x + 20); x += 1) {
		min = Math.min(min, lumaAt(image, x, row));
	}
	const threshold = bg - 0.12 * (bg - min);
	let first = null;
	let last = null;
	let count = 0;
	for (let x = Math.round(centre.x - 42); x <= Math.round(centre.x + 42); x += 1) {
		if (lumaAt(image, x, row) < threshold) {
			if (first === null) first = x;
			last = x;
			count += 1;
		}
	}
	return {
		bg,
		min,
		threshold,
		width: first === null ? 0 : last - first + 1,
		count,
		first,
		last,
		row,
		centreX: centre.x,
	};
}

function ringStats(halo, base, box) {
	const left = Math.round(box.topLeft.x);
	const right = Math.round(box.bottomRight.x);
	const top = Math.round(box.topLeft.y);
	const bottom = Math.round(box.bottomRight.y);
	let n = 0;
	let sumHalo = 0;
	let sumBase = 0;
	let maxDelta = 0;
	for (let y = top - 14; y <= bottom + 14; y += 1) {
		for (let x = left - 14; x <= right + 14; x += 1) {
			if (x >= left && x <= right && y >= top && y <= bottom) continue;
			if (x < 0 || y < 0 || x >= halo.width || y >= halo.height) continue;
			const a = lumaAt(halo, x, y);
			const b = lumaAt(base, x, y);
			sumHalo += a;
			sumBase += b;
			n += 1;
			maxDelta = Math.max(maxDelta, Math.abs(a - b));
		}
	}
	return {
		pixels: n,
		haloMeanLuma: sumHalo / n,
		baseMeanLuma: sumBase / n,
		meanDelta: (sumHalo - sumBase) / n,
		maxDelta,
	};
}

function regionMeanLuma(image, x0, y0, x1, y1) {
	let sum = 0;
	let n = 0;
	for (let y = Math.round(y0); y <= Math.round(y1); y += 1) {
		for (let x = Math.round(x0); x <= Math.round(x1); x += 1) {
			sum += lumaAt(image, x, y);
			n += 1;
		}
	}
	return sum / n;
}

const failures = [];
const reports = {};
const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
try {
	for (const backend of (process.env.X2_BACKENDS ?? 'webgpu,webgl2').split(',')) {
		const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
		const errors = [];
		page.on('console', (message) => {
			if (message.type() === 'error') errors.push(message.text());
		});
		page.on('pageerror', (error) => errors.push(String(error)));
		if (backend === 'webgl2') {
			await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
		}
		const expect = (ok, message) => {
			if (!ok) failures.push(`${backend}: ${message}`);
		};
		const opened = async () => {
			await page.goto(url(backend === 'webgl2' ? '?forceWebgl=1' : ''));
			await page.waitForFunction(() => window.x2?.ready(), null, { timeout: 90_000 });
			expect((await page.evaluate(() => window.x2.backend())) === backend, 'the requested backend is live');
		};
		await opened();

		const shotPath = (name) => join(output, `${backend}-${name}.png`);
		const shot = async (name) => {
			const path = shotPath(name);
			await page.screenshot({ path, clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT } });
			return path;
		};
		const set = (name) => page.evaluate((value) => window.x2.set(value), name);
		const stats = () => page.evaluate(() => window.x2.stats());
		const predictions = () => page.evaluate(() => window.x2.predictions());

		const markers = await page.evaluate(() => window.x2.markers());
		const camera = await page.evaluate(() => window.x2.camera());
		expect(camera.position[2] === 6 && camera.fov === FOV, 'harness camera is the authored pose');

		// 0. Physical identity.
		const physicalStats = await set('physical');
		const physicalPath = await shot('physical');
		expect(physicalStats.path === 'calibrated', 'physical uses the calibrated plain path');
		expect(physicalStats.lensResolution?.status === 'identity', 'physical lens is identity');
		expect(physicalStats.lensFrames === 0 && physicalStats.dofFrames === 0, 'physical issues no lens frame');
		const physical = await readImage(physicalPath);

		// 1. Architectural scale: k = 1, zero aperture → exact identity.
		const architecturalStats = await set('architectural');
		const architecturalPath = await shot('architectural');
		expect(architecturalStats.path === 'calibrated', 'architectural route is plain calibrated');
		expect(architecturalStats.lensResolution?.status === 'identity', 'architectural is exact identity');
		expect(architecturalStats.lensResolution?.reason === 'zero-aperture', 'architectural reason is zero aperture');
		const architectural = await readImage(architecturalPath);
		const archDiff = pixelDiff(physical, architectural);
		expect(archDiff.changedPixels === 0, `architectural is pixel-exact with physical (${archDiff.changedPixels} changed)`);

		// Zero aperture miniature with maximum halo also bypasses DoF exactly.
		const zeroStats = await set('miniatureZeroAperture');
		const zeroPath = await shot('miniature-zero-aperture');
		expect(zeroStats.lensResolution?.status === 'identity', 'zero aperture is identity');
		expect(zeroStats.lensResolution?.reason === 'zero-aperture', 'zero aperture reason');
		const zeroAperture = await readImage(zeroPath);
		const zeroDiff = pixelDiff(physical, zeroAperture);
		expect(zeroDiff.changedPixels === 0, `zero aperture with halo is pixel-exact with physical (${zeroDiff.changedPixels} changed)`);

		// Illustrated treatment record does not select a lens path.
		const illustratedStats = await set('illustrated');
		const illustratedPath = await shot('illustrated');
		expect(illustratedStats.path === 'calibrated', 'illustrated uses calibrated plain present');
		expect(illustratedStats.lensResolution?.reason === 'physical', 'illustrated is lens-identity physical');
		const illustrated = await readImage(illustratedPath);
		const illustratedDiff = pixelDiff(physical, illustrated);
		expect(illustratedDiff.changedPixels === 0, 'illustrated record alone leaves the harness World unchanged');
		expect(illustratedStats.dofFrames === 0, 'illustrated issues no DoF frame');

		// 2. Miniature with halo off, then on.
		const halo0Stats = await set('miniatureHalo0');
		const halo0Path = await shot('miniature-halo0');
		const haloStats = await set('miniature');
		const miniaturePath = await shot('miniature');
		expect(halo0Stats.path === 'calibrated-lens-plain', `miniature path is calibrated-lens-plain (${halo0Stats.path})`);
		expect(halo0Stats.dofFrames === 1 && halo0Stats.lensFrames === 1, 'miniature issues one lens/DoF frame');
		expect(halo0Stats.lastFrameDraws === 4, `lens plain issues four internal draws (${halo0Stats.lastFrameDraws})`);
		expect(haloStats.path === 'calibrated-lens-plain', 'halo miniature uses the lens plain path');
		const halo0 = await readImage(halo0Path);
		const miniature = await readImage(miniaturePath);

		// 3. Independent thin-lens oracle vs production resolver predictions.
		const pred = await predictions();
		const lens = pred.lens;
		expect(lens?.status === 'qualified', 'miniature lens is qualified');
		expect(lens?.lookScale === K && lens?.aperture === N && lens?.focusMeters === FOCUS, 'lens carries authored controls');
		expect(lens?.sampleCount === 32, 'lens records bounded 32 samples');
		const oracle = pred.depths.map((entry) => ({
			zMeters: entry.zMeters,
			predictedSignedRadiusPx: entry.sample?.signedRadiusPx ?? null,
			independentSignedRadiusPx: referenceRadiusPx(entry.zMeters),
		}));
		for (const entry of oracle) {
			expect(
				Math.abs(entry.predictedSignedRadiusPx - entry.independentSignedRadiusPx) < 1e-6,
				`independent thin-lens oracle agrees at z=${entry.zMeters} m`,
			);
		}
		const nearPrediction = oracle.find((entry) => entry.zMeters === 4.5);
		const focusPrediction = oracle.find((entry) => entry.zMeters === 6);
		const farPrediction = oracle.find((entry) => entry.zMeters === 14);
		expect(nearPrediction.independentSignedRadiusPx < -4, 'near plane predicts signed near blur');
		expect(Math.abs(focusPrediction.independentSignedRadiusPx) < 1e-9, 'focus plane predicts zero blur');
		expect(farPrediction.independentSignedRadiusPx > 8, 'far plane predicts signed far blur');

		// 4. Focus-plane alignment and sharpness, centre and off-centre markers.
		const focus = {
			centrePhysical: markerEdge(physical, markers.centre),
			cornerPhysical: markerEdge(physical, markers.corner),
			centreMiniature: markerEdge(miniature, markers.centre),
			cornerMiniature: markerEdge(miniature, markers.corner),
			expectedCentreX: boxCentre(markers.centre).x,
			expectedCornerX: boxCentre(markers.corner).x,
		};
		for (const [name, edge] of Object.entries({
			centrePhysical: focus.centrePhysical,
			cornerPhysical: focus.cornerPhysical,
			centreMiniature: focus.centreMiniature,
			cornerMiniature: focus.cornerMiniature,
		})) {
			expect(Number.isFinite(edge.width) && edge.width <= 4, `${name} presents a real sharp edge (width ${edge.width})`);
		}
		const centreError = Math.abs(focus.centreMiniature.edgeX - focus.expectedCentreX);
		const cornerError = Math.abs(focus.cornerMiniature.edgeX - focus.expectedCornerX);
		expect(centreError < 1.25, `centre focus marker edge aligns with projection (${centreError.toFixed(2)} px)`);
		expect(cornerError < 1.25, `off-centre focus marker edge aligns with projection (${cornerError.toFixed(2)} px)`);
		expect(
			focus.centreMiniature.width <= focus.centrePhysical.width + 1.5 &&
				focus.cornerMiniature.width <= focus.cornerPhysical.width + 1.5,
			'focus-plane markers stay sharp under the miniature lens',
		);

		// 5. Near/far edge bars broaden against the independent oracle.
		const bars = {
			nearPhysical: barEdge(physical, markers.near, 0.126 / 0.8),
			farPhysical: barEdge(physical, markers.far, 0.48 / 2.3),
			nearMiniature: barEdge(miniature, markers.near, 0.126 / 0.8),
			farMiniature: barEdge(miniature, markers.far, 0.48 / 2.3),
		};
		for (const [name, bar] of Object.entries(bars)) {
			expect(Number.isFinite(bar.width) && bar.contrast > 40, `${name} is a measurable edge (${bar.width}, contrast ${bar.contrast})`);
		}
		expect(bars.nearMiniature.width > bars.nearPhysical.width + 1.5, `near bar broadens (${bars.nearPhysical.width} → ${bars.nearMiniature.width})`);
		expect(bars.farMiniature.width > bars.farPhysical.width + 1.5, `far bar broadens (${bars.farPhysical.width} → ${bars.farMiniature.width})`);
		expect(bars.farMiniature.width > bars.nearMiniature.width, 'farther bar broadens more than the near bar');
		const nearExcess = bars.nearMiniature.width - bars.nearPhysical.width;
		const farExcess = bars.farMiniature.width - bars.farPhysical.width;
		const predictedRatio = Math.abs(farPrediction.independentSignedRadiusPx) / Math.abs(nearPrediction.independentSignedRadiusPx);
		const observedRatio = farExcess / Math.max(1e-6, nearExcess);
		expect(
			observedRatio > predictedRatio * 0.35 && observedRatio < predictedRatio * 2.8,
			`far/near blur growth follows the oracle ratio (${observedRatio.toFixed(2)} vs ${predictedRatio.toFixed(2)})`,
		);

		// 6. Focused railing remains sharp, against blurred background.
		const sharpBox = markers.sharpRailing[1];
		const sharpCentre = boxCentre(sharpBox);
		const sharpPhysical = measureEdge(physical, Math.round(sharpCentre.y), sharpCentre.x - 12, sharpCentre.x + 1);
		const sharpMiniature = measureEdge(miniature, Math.round(sharpCentre.y), sharpCentre.x - 12, sharpCentre.x + 1);
		expect(Number.isFinite(sharpMiniature.width) && sharpMiniature.width <= sharpPhysical.width + 2, 'focused railing stays sharp under blur');
		expect(sharpMiniature.width < bars.nearMiniature.width, 'focused railing is sharper than the near bar');

		// 7. Defocused foreground railing coverage and dilation.
		const fgPhysical = foregroundWidth(physical, markers.foreground);
		const fgMiniature = foregroundWidth(miniature, markers.foreground);
		expect(fgPhysical.width > 10, 'foreground railing is visible physically');
		expect(fgMiniature.width > fgPhysical.width + 3, `near railing spreads outward (${fgPhysical.width} → ${fgMiniature.width} px)`);
		expect(fgMiniature.min < fgMiniature.bg * 0.45, 'foreground railing keeps a dark core (coverage preserved)');

		// 8. Bright print halo control.
		const ring = ringStats(miniature, halo0, markers.print);
		expect(ring.haloMeanLuma > ring.baseMeanLuma + 0.25, `halo adds luminance around the bright print (${ring.meanDelta.toFixed(2)})`);
		const controlHalo0 = regionMeanLuma(halo0, 30, 30, 80, 70);
		const controlHalo = regionMeanLuma(miniature, 30, 30, 80, 70);
		expect(Math.abs(controlHalo - controlHalo0) < 0.5, 'halo leaves distant wall corners unchanged');
		const haloDiffOutsidePrint = { controlHalo0, controlHalo };

		// 9. Auto focus equals explicit focus at the evaluated target distance.
		const autoStats = await set('miniatureAuto');
		const autoPath = await shot('miniature-auto');
		const auto = await readImage(autoPath);
		expect(autoStats.path === 'calibrated-lens-plain', 'auto-focus uses the lens path');
		expect(autoStats.lensResolution?.focusMeters === FOCUS, 'auto focus resolves to eye-to-target distance (6 m)');
		const autoDiff = pixelDiff(miniature, auto);
		expect(autoDiff.changedPixels === 0, `auto focus is identical to explicit 6 m focus (${autoDiff.changedPixels} changed)`);

		// 10. Recipe clamp at 12 px.
		const clampStats = await set('miniatureClamped');
		const clampPath = await shot('miniature-clamped');
		const clampPred = await predictions();
		expect(clampPred.lens?.previewBlurRadiusClamped === true, 'low f-number reports the recipe clamp');
		expect(clampPred.lens?.previewBlurRadiusPx === MAX_RADIUS, 'clamped preview radius is 12 px');
		expect(clampPred.lens?.requestedMaxPreviewRadiusPx > MAX_RADIUS, 'requested radius exceeds the clamp');
		expect(clampPred.depths.every((entry) => entry.sample === null || Math.abs(entry.sample.signedRadiusPx) <= MAX_RADIUS + 1e-9), 'all depth samples stay inside the clamp');
		const clamp = await readImage(clampPath);
		expect(clampStats.path === 'calibrated-lens-plain', 'clamped miniature uses the lens path');
		const clampNear = barEdge(clamp, markers.near, 0.126 / 0.8);
		expect(clampNear.width > bars.nearMiniature.width, 'smaller f-number broadens the near bar further but stays bounded');

		// 11. Spatial response lens route.
		const spatialStats = await set('miniature');
		await page.evaluate(() => window.x2.setResponse('spatial'));
		const spatialLensStats = await stats();
		const spatialPath = await shot('spatial-lens');
		expect(spatialLensStats.path === 'spatial-lens-plain', `spatial lens route is spatial-lens-plain (${spatialLensStats.path})`);
		await page.evaluate(() => window.x2.setResponse('calibrated'));
		await set('miniature');
		const spatial = await readImage(spatialPath);
		expect(spatial.width === WIDTH, 'spatial lens frame captured');
		expect(spatialStats.path === 'calibrated-lens-plain', 'returned to calibrated lens path');

		// 12. Protected ink overlay (layer 1).
		await set('physical');
		await page.evaluate(() => window.x2.setInk(true));
		const physicalInkPath = await shot('physical-ink');
		const physicalInk = await readImage(physicalInkPath);
		await page.evaluate(() => window.x2.setInk(false));
		await set('miniature');
		await page.evaluate(() => window.x2.setInk(true));
		const miniInkStats = await stats();
		const miniInkPath = await shot('miniature-ink');
		const miniInk = await readImage(miniInkPath);
		await page.evaluate(() => window.x2.setInk(false));
		expect(miniInkStats.path === 'calibrated-lens-mixed', `ink miniature uses calibrated-lens-mixed (${miniInkStats.path})`);
		expect(miniInkStats.lastFrameDraws === 5, `ink lens frame draws five passes (${miniInkStats.lastFrameDraws})`);
		const inkBox = markers.ink;
		const inkCentreX = boxCentre(inkBox).x;
		const inkCentreY = boxCentre(inkBox).y;
		const physicalInkPixel = rgbAt(physicalInk, inkCentreX, inkCentreY);
		const miniInkPixel = rgbAt(miniInk, inkCentreX, inkCentreY);
		const noInkPixel = rgbAt(miniature, inkCentreX, inkCentreY);
		expect(
			Math.abs(physicalInkPixel[0] - miniInkPixel[0]) <= 2 &&
				Math.abs(physicalInkPixel[1] - miniInkPixel[1]) <= 2 &&
				Math.abs(physicalInkPixel[2] - miniInkPixel[2]) <= 2,
			`protected ink pixel survives the lens path (${physicalInkPixel} vs ${miniInkPixel})`,
		);
		expect(noInkPixel[1] > miniInkPixel[1] + 30 || noInkPixel[0] < miniInkPixel[0] - 30, 'ink overlay visibly differs from the World beneath');
		const inkPhysicalDiff = pixelDiff(physical, physicalInk);
		expect(inkPhysicalDiff.changedPixels > 100, 'physical ink overlay draws pixels');

		// 13. C1 material variant plate at aperture 0.
		await page.evaluate(() => window.x2.setMaterialMode('base'));
		const materialBasePath = await shot('material-base');
		const materialVariantStats = await page.evaluate(() => window.x2.setMaterialMode('variant'));
		const materialVariantPath = await shot('material-variant');
		expect(materialVariantStats.lensResolution?.status === 'identity', 'material comparison uses zero aperture identity');
		const materialBase = await readImage(materialBasePath);
		const materialVariant = await readImage(materialVariantPath);
		const materialDiff = pixelDiff(materialBase, materialVariant);
		const materialBaseLuma = regionMeanLuma(materialBase, 420, 265, 540, 335);
		const materialVariantLuma = regionMeanLuma(materialVariant, 420, 265, 540, 335);
		expect(materialBaseLuma > 18 && materialVariantLuma > 18, 'wood boards are visible in both material plates');
		expect(materialDiff.changedPixels > 4000, `C1 miniature plan visibly changes the wood render (${materialDiff.changedPixels} pixels)`);
		expect(materialDiff.maxChannelDiff > 8, 'material variant changes rendered fibre values');

		// 14. Relight and move in the same World, then save each chosen state.
		await set('physical');
		const beforeMove = await page.evaluate(() => window.x2.markers().model);
		const moved = await page.evaluate(() => window.x2.moveModel(0.3));
		expect(Math.abs(moved.model.x - beforeMove.x) > 10, 'moving the lit model moves its projection');
		const beforeRelightPath = await shot('model-moved');
		const beforeRelight = await readImage(beforeRelightPath);
		await page.evaluate(() => window.x2.relight(5.2));
		const afterRelightPath = await shot('model-relit');
		const afterRelight = await readImage(afterRelightPath);
		expect(pixelDiff(beforeRelight, afterRelight).changedPixels > 20, 'relighting changes the lit model frame');

		const saved = [];
		for (const state of ['architectural', 'miniature', 'illustrated']) {
			await set(state);
			const movedState = await page.evaluate((value) => {
				const dx = value === 'architectural' ? 0.32 : value === 'miniature' ? -0.24 : 0.18;
				return window.x2.moveModel(dx);
			}, state);
			const light = state === 'architectural' ? 4.8 : state === 'miniature' ? 2.1 : 3.6;
			await page.evaluate((value) => window.x2.relight(value), light);
			const savedState = await page.evaluate((slot) => window.x2.saveWorld(slot), state);
			const savedPath = await shot(`saved-${state}`);
			saved.push({
				state,
				modelX: movedState.model.x,
				modelDx: savedState.modelDx,
				sunIntensity: savedState.sunIntensity,
				kind: savedState.presentation?.kind ?? null,
				image: await readImage(savedPath),
			});
		}

		// 15. Orbit motion frames and finite idle.
		await set('miniature');
		const motionPaths = [];
		for (const degrees of [0, 6, 12, 18]) {
			await page.evaluate((value) => window.x2.orbit(value), degrees);
			motionPaths.push(await shot(`motion-${degrees}`));
		}
		await page.evaluate(() => window.x2.resetPose());
		const beforeIdle = await stats();
		await new Promise((resolveWait) => setTimeout(resolveWait, 300));
		const afterIdle = await stats();
		expect(
			afterIdle.lensFrames === beforeIdle.lensFrames && afterIdle.dofFrames === beforeIdle.dofFrames && afterIdle.mixedFrames === beforeIdle.mixedFrames,
			'idle issues no lens, DoF or mixed frames',
		);
		const resourceBytes = afterIdle.attachmentBytes;
		expect(Number.isFinite(resourceBytes) && resourceBytes > 0, 'attachment bytes are measured');
		expect(resourceBytes <= 36 * WIDTH * HEIGHT, `attachment bytes stay bounded (${resourceBytes})`);
		expect(afterIdle.attachmentSize?.[0] === WIDTH && afterIdle.attachmentSize?.[1] === HEIGHT, 'lens attachment size matches the viewport');
		const resizedStats = await page.evaluate(() => window.x2.resize(800, 500));
		expect(resizedStats.attachmentSize?.[0] === 800 && resizedStats.attachmentSize?.[1] === 500, 'lens target follows viewport resize');
		expect(
			resizedStats.attachmentBytes > 0 && resizedStats.attachmentBytes <= 36 * 800 * 500,
			'resized attachment bytes stay bounded',
		);
		await page.evaluate((size) => window.x2.resize(size.width, size.height), { width: WIDTH, height: HEIGHT });

		// 16. Cold reopen: reload the page, restore each saved World, and compare
		// exactly with the pre-reload captured frame.
		await page.reload();
		await page.waitForFunction(() => window.x2?.ready(), null, { timeout: 90_000 });
		expect((await page.evaluate(() => window.x2.backend())) === backend, 'reloaded backend is live');
		const reopened = [];
		for (const entry of saved) {
			const restored = await page.evaluate((slot) => window.x2.restoreWorld(slot), entry.state);
			const path = await shot(`reopened-${entry.state}`);
			const image = await readImage(path);
			const diff = pixelDiff(entry.image, image);
			const model = await page.evaluate(() => window.x2.markers().model);
			expect(diff.changedPixels === 0, `cold reopen reproduces the saved ${entry.state} frame exactly (${diff.changedPixels} changed)`);
			expect(Math.abs(model.x - entry.modelX) < 0.01, `cold reopen restores the moved model for ${entry.state}`);
			expect(restored.state.sunIntensity === entry.sunIntensity, `cold reopen restores the relight for ${entry.state}`);
			reopened.push({ state: entry.state, modelX: model.x, changedPixels: diff.changedPixels, kind: restored.state.presentation?.kind ?? null });
		}

		expect(errors.length === 0, `no browser or shader errors: ${errors.slice(0, 4).join(' | ')}`);

		const report = {
			backend,
			camera,
			markers,
			identity: {
				physicalPath: physicalStats.path,
				architecturalPath: architecturalStats.path,
				architecturalReason: architecturalStats.lensResolution?.reason,
				architecturalChangedPixels: archDiff.changedPixels,
				zeroApertureReason: zeroStats.lensResolution?.reason,
				zeroApertureChangedPixels: zeroDiff.changedPixels,
				illustratedPath: illustratedStats.path,
				illustratedReason: illustratedStats.lensResolution?.reason,
				illustratedChangedPixels: illustratedDiff.changedPixels,
				autoFocusChangedPixels: autoDiff.changedPixels,
			},
			lens: {
				resolution: lens,
				oracle,
				predictedRatio,
				modelInputs: { k: K, n: N, focusMeters: FOCUS, fovDegrees: FOV, viewportHeightPx: HEIGHT, sensorHeightMeters: SENSOR, maxRadiusPx: MAX_RADIUS },
				clamp: {
					clamped: clampPred.lens?.previewBlurRadiusClamped,
					previewBlurRadiusPx: clampPred.lens?.previewBlurRadiusPx,
					requestedMaxPreviewRadiusPx: clampPred.lens?.requestedMaxPreviewRadiusPx,
				},
			},
			focus,
			bars: {
				nearPhysical: { width: bars.nearPhysical.width, contrast: bars.nearPhysical.contrast },
				farPhysical: { width: bars.farPhysical.width, contrast: bars.farPhysical.contrast },
				nearMiniature: { width: bars.nearMiniature.width, contrast: bars.nearMiniature.contrast },
				farMiniature: { width: bars.farMiniature.width, contrast: bars.farMiniature.contrast },
				nearClamped: { width: clampNear.width, contrast: clampNear.contrast },
				nearExcess,
				farExcess,
				observedRatio,
				predictedRatio,
				sharpRailingPhysical: sharpPhysical.width,
				sharpRailingMiniature: sharpMiniature.width,
			},
			foreground: { physical: fgPhysical, miniature: fgMiniature },
			halo: { ring, control: haloDiffOutsidePrint },
			ink: {
				path: miniInkStats.path,
				draws: miniInkStats.lastFrameDraws,
				physicalPixel: physicalInkPixel,
				miniaturePixel: miniInkPixel,
				noInkPixel,
			},
			material: {
				diff: materialDiff,
				baseLuma: materialBaseLuma,
				variantLuma: materialVariantLuma,
			},
			relight: {
				beforeMove,
				movedModel: moved.model,
				relitChangedPixels: pixelDiff(beforeRelight, afterRelight).changedPixels,
			},
			spatial: { path: spatialLensStats.path, stats: { lensFrames: spatialLensStats.lensFrames, dofFrames: spatialLensStats.dofFrames, path: spatialLensStats.path } },
			resources: {
				attachmentBytes: resourceBytes,
				attachmentSize: afterIdle.attachmentSize,
				bytesPerPixel: resourceBytes / (WIDTH * HEIGHT),
				resizedAttachmentBytes: resizedStats.attachmentBytes,
				resizedSize: resizedStats.attachmentSize,
				idleDelta: {
					lensFrames: afterIdle.lensFrames - beforeIdle.lensFrames,
					dofFrames: afterIdle.dofFrames - beforeIdle.dofFrames,
					mixedFrames: afterIdle.mixedFrames - beforeIdle.mixedFrames,
				},
			},
			saved: reopened,
			motionPaths,
			errors,
			failures: failures.filter((message) => message.startsWith(`${backend}:`)),
		};
		reports[backend] = report;
		await writeFile(join(output, `${backend}.json`), JSON.stringify(report, null, 2));
		console.log(
			backend,
			JSON.stringify({
				identity: report.identity,
				focus,
				bars: report.bars,
				foreground: { physicalWidth: fgPhysical.width, miniWidth: fgMiniature.width, miniMin: fgMiniature.min, bg: fgMiniature.bg },
				halo: report.halo,
				ink: report.ink,
				material: report.material,
				resources: report.resources,
				failures: report.failures,
				errors,
			}),
		);
		await page.close();
	}
} finally {
	await browser.close();
}
assert.deepEqual(failures, []);

#!/usr/bin/env node
/**
 * LF1 Light & Form Study witness.
 *
 *   node tests/e2e/lf1-study/run.mjs <seeds.json> [output-dir] [backend]
 *
 * Requires the local stack (`npm run dev:local`) and the seeds written by
 * `seed.ts`. Drives the real editor on WebGPU and WebGL2 through:
 *  1. As-built capture: Stage plus every saved View in Preview.
 *  2. A cold second load of the same saved project: View frames must match.
 *  3. Diagnostics. Exact disposable source variants (Shutter closed; practical at
 *     intensity 0) are compared with the as-built Study at fixed Sky and Display
 *     response; the Plan-drag way of sealing is checked on a disposable copy; the
 *     Stage's own dimming floor is kept as separate, reversible authoring evidence.
 *  4. The edit journey: cancel a drag, accept a prop move, move the Opening by
 *     a measured distance, change the cabinet Finish, operate the practical,
 *     Undo, Redo, Save, cold Load, detached visitor Preview.
 *  5. A normal-speed orbit past the cabinet (video plus frames).
 *
 * Results: <output-dir>/results-<backend>.json, PNGs under <output-dir>/png.
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { checkEditedSource, diffPaths } from './source-check.ts';

const seedsPath = process.argv[2];
const out = process.argv[3] ?? 'apps/editor/tests/e2e/lf1-study/evidence';
const only = process.argv[4];
if (!seedsPath) throw new Error('usage: run.mjs <seeds.json> [output-dir] [backend]');
mkdirSync(join(out, 'png'), { recursive: true });
mkdirSync(join(out, 'video'), { recursive: true });
const seeds = JSON.parse(readFileSync(seedsPath, 'utf8')).filter((s) => !only || s.backend === only);

const VIEW_LABELS = ['Doorway', 'Brass and parquet', 'Artwork and lamp'];
const WINDOW_MOVE_M = 0.5; // measured Opening move along its host
const failures = [];

function launch(backend) {
	return chromium.launch({
		headless: true,
		// Both paths run on the same hardware GL stack (ANGLE over Metal); the WebGL2
		// path only hides `navigator.gpu`, so its frames come from a real WebGL2 context.
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
}

async function newContext(browser, backend, extra = {}) {
	const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, ...extra });
	if (backend === 'webgl2') {
		await context.addInitScript(() => {
			Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true });
		});
	}
	return context;
}

const signedIn = new WeakSet();
async function signIn(context, seed, force = false) {
	if (!force && signedIn.has(context)) return;
	const login = await context.request.post(`${seed.editor}/api/auth/login`, {
		data: { username: seed.username, password: seed.password },
		headers: { Origin: seed.editor },
	});
	if (!login.ok()) throw new Error(`login ${login.status()}`);
	signedIn.add(context);
}

async function openProject(context, seed) {
	const page = await context.newPage();
	page.on('pageerror', (error) => console.log(`[pageerror ${seed.backend}]`, error.message));
	// The local auth plugin signs the browser in as the developer on first
	// navigation; visit once, then replace that session with the Study owner.
	await page.goto(`${seed.editor}/`);
	await signIn(context, seed, true);
	await page.goto(`${seed.editor}/project/${seed.projectId}/spatial`, { waitUntil: 'domcontentloaded' });
	await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 90_000 });
	await page.waitForTimeout(3000);
	return page;
}

const backendOf = (page) => page.locator('[data-canvas-host]').getAttribute('data-backend');

async function readDoc(context, seed) {
	await signIn(context, seed);
	const response = await context.request.get(`${seed.editor}/api/projects/${seed.projectId}`);
	if (!response.ok()) throw new Error(`read project ${response.status()}`);
	const body = await response.json();
	return body.document ?? body.project ?? body;
}

/* ---------- document comparison ---------- */

const sceneOf = (doc) => doc.units.scene.data;
const entityOf = (doc, id) => sceneOf(doc).entities.find((e) => e.id === id);
const pinsOf = (doc) => ({
	lock: doc.dependencyLock,
	resources: doc.units.resources,
	artworkLibrary: sceneOf(doc).artworkLibrary,
	models: sceneOf(doc).entities.filter((e) => e.kind === 'model').map((e) => [e.id, e.assetId ?? e.resourceId ?? e.model]),
});

/* ---------- image comparison ---------- */

async function rawOf(path) {
	const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	return { data, width: info.width, height: info.height };
}

/** Is (x, y) inside a convex polygon given in pixel coordinates? */
function inPolygon(polygon, x, y) {
	let sign = 0;
	for (let i = 0; i < polygon.length; i += 1) {
		const [ax, ay] = polygon[i];
		const [bx, by] = polygon[(i + 1) % polygon.length];
		const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
		if (cross === 0) continue;
		if (sign === 0) sign = Math.sign(cross);
		else if (Math.sign(cross) !== sign) return false;
	}
	return true;
}

/** Mean absolute channel difference; `exclude` leaves a convex polygon out, `include` keeps only one. */
async function compareImages(aPath, bPath, { exclude, include } = {}) {
	const [a, b] = await Promise.all([rawOf(aPath), rawOf(bPath)]);
	if (a.width !== b.width || a.height !== b.height) return { equalSize: false };
	let sum = 0;
	let over = 0;
	let pixels = 0;
	for (let i = 0; i < a.data.length; i += 3) {
		if (exclude) {
			const n = i / 3;
			if (inPolygon(exclude, n % a.width, Math.floor(n / a.width))) continue;
		}
		if (include) {
			const n = i / 3;
			if (!inPolygon(include, n % a.width, Math.floor(n / a.width))) continue;
		}
		const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
		sum += d;
		if (d > 12) over += 1;
		pixels += 1;
	}
	return { equalSize: true, meanAbsDiff: +(sum / pixels).toFixed(4), fractionOver12: +(over / pixels).toFixed(5) };
}

/** Rec. 709 luma of the sRGB-coded frame over a convex polygon: mean, brightest 1% and pixel count. */
async function regionLuma(path, polygon) {
	const { data, width, height } = await rawOf(path);
	const xs = polygon.map((p) => p[0]);
	const ys = polygon.map((p) => p[1]);
	const values = [];
	for (let y = Math.max(0, Math.min(...ys)); y <= Math.min(height - 1, Math.max(...ys)); y += 1) {
		for (let x = Math.max(0, Math.min(...xs)); x <= Math.min(width - 1, Math.max(...xs)); x += 1) {
			if (!inPolygon(polygon, x, y)) continue;
			const i = (y * width + x) * 3;
			values.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
		}
	}
	values.sort((m, n) => m - n);
	const mean = values.reduce((sum, v) => sum + v, 0) / (values.length || 1);
	return { pixels: values.length, mean: +mean.toFixed(2), p99: +(values[Math.floor(values.length * 0.99)] ?? 0).toFixed(2) };
}

/* ---------- UI helpers ---------- */

const png = (name) => join(out, 'png', `${name}.png`);
const shot = (page, name) => page.screenshot({ path: png(name) });
const canvasShot = (page, name) => page.locator('[data-canvas-host]').screenshot({ path: png(name) });

async function undoState(page) {
	return page.evaluate(() => {
		const enabled = (selector) => document.querySelector(selector)?.getAttribute('aria-disabled') === 'false';
		return { canUndo: enabled('[data-head-undo]'), canRedo: enabled('[data-head-redo]') };
	});
}

/** The project's save posture from the editor's own status attributes. */
async function saveState(page) {
	return page.evaluate(() => {
		const head = document.querySelector('[data-head-save]');
		return { status: head?.getAttribute('data-save-status') ?? null, unsaved: head?.hasAttribute('data-unsaved') ?? false };
	});
}

const isSaved = (state) => state.status === 'saved' && !state.unsaved;

async function clickIndex(page, filter, rowText) {
	await page.getByRole('button', { name: filter, exact: true }).first().click();
	await page.locator('button:visible').filter({ hasText: rowText }).first().click();
	await page.waitForTimeout(700);
}

async function enterPreview(page) {
	await page.getByRole('button', { name: 'Preview', exact: true }).click();
	await page.waitForTimeout(2500);
	await page.getByText('Explore freely', { exact: true }).click();
	await page.waitForTimeout(2500);
	// The Places list opens first; its one Place opens at View 1.
	await page.getByRole('button', { name: VIEW_LABELS[0], exact: true }).click();
	await page.waitForTimeout(3500);
}

async function exitPreview(page) {
	await page.keyboard.press('Escape');
	await page.waitForTimeout(1500);
}

/** One clean frame: the canvas above the visitor's View bar. */
const frameShot = (page, name) => page.screenshot({ path: png(name), clip: { x: 0, y: 0, width: 1400, height: 720 } });

async function previewViewShots(page, prefix) {
	const files = [];
	for (let n = 1; n <= 3; n += 1) {
		await page.getByRole('button', { name: new RegExp(`^${n} · `) }).click();
		await page.waitForTimeout(5000);
		const name = `${prefix}-view${n}`;
		await frameShot(page, name);
		files.push(name);
	}
	return files;
}

async function dragGizmo(page, from, to, { cancel = false } = {}) {
	await page.mouse.move(...from);
	await page.mouse.down();
	await page.mouse.move(from[0] + (to[0] - from[0]) / 2, from[1] + (to[1] - from[1]) / 2, { steps: 8 });
	await page.mouse.move(...to, { steps: 8 });
	if (cancel) await page.keyboard.press('Escape');
	await page.mouse.up();
	await page.waitForTimeout(900);
}

async function openingOffsetInput(page) {
	const inputs = page.locator('input[type=text]:visible');
	const total = await inputs.count();
	for (let i = 0; i < total; i += 1) {
		const near = await inputs.nth(i).evaluate((e) => (e.closest('label,div')?.textContent ?? '').trim());
		if (/^Offset/.test(near)) return inputs.nth(i);
	}
	throw new Error('Opening Offset input not found');
}

async function brightnessSlider(page) {
	return page.locator('input[type=range][id$="-brightness"]').first();
}

/** Does a saved Shutter cover the Window's aperture? Computed from saved source and the Layout facts. */
function shutterCoverageOf(doc, seed) {
	const window = seed.optics.window;
	const shutter = entityOf(doc, seed.ids.shutter);
	const { width, height, depth } = shutter.dimensions;
	// The recipe maps the panel's width to world x and its depth to world z (Wall along z).
	const zLo = shutter.position[2] - depth / 2;
	const zHi = shutter.position[2] + depth / 2;
	const alongLo = (zLo - window.start[1]) * window.along[1];
	const alongHi = (zHi - window.start[1]) * window.along[1];
	const lo = Math.min(alongLo, alongHi);
	const hi = Math.max(alongLo, alongHi);
	const alongMargin = [+(window.span[0] - lo).toFixed(4), +(hi - window.span[1]).toFixed(4)];
	const heightMargin = [
		+(window.heightSpan[0] - (shutter.position[1] - height / 2)).toFixed(4),
		+(shutter.position[1] + height / 2 - window.heightSpan[1]).toFixed(4),
	];
	const faces = [shutter.position[0] - width / 2, shutter.position[0] + width / 2].map((x) => x * window.inward[0] + shutter.position[2] * window.inward[1]);
	const clearanceFromInnerFace = +(Math.min(...faces) - window.innerFace).toFixed(4);
	return {
		position: shutter.position,
		alongMargin,
		heightMargin,
		clearanceFromInnerFace,
		covers: [...alongMargin, ...heightMargin].every((margin) => margin > 0) && clearanceFromInnerFace > 0,
	};
}

/* ---------- per-backend journey ---------- */

async function runBackend(seed) {
	const { backend } = seed;
	const results = { backend, seedIdentity: seed.identity, seedSourceContentId: seed.sourceContentId, steps: {}, failures: [] };
	const fail = (message) => {
		results.failures.push(message);
		failures.push(`${backend}: ${message}`);
		console.log(`[FAIL ${backend}] ${message}`);
	};
	const step = async (name, fn) => {
		try {
			results.steps[name] = (await fn()) ?? true;
			console.log(`[ok ${backend}] ${name}`);
		} catch (error) {
			results.steps[name] = { error: String(error?.message ?? error) };
			fail(`${name}: ${error?.message ?? error}`);
			console.log(String(error?.stack ?? error).split('\n').slice(0, 4).join('\n'));
		}
	};

	const browser = await launch(backend);
	try {
		/* 1. as-built capture + saved source */
		const contextA = await newContext(browser, backend);
		const baseDoc = await readDoc(contextA, seed);
		results.asBuilt = { sourceId: baseDoc.id, acceptedRevision: baseDoc.acceptedRevision, pins: pinsOf(baseDoc) };
		let page = await openProject(contextA, seed);
		results.actualBackend = await backendOf(page);
		if (results.actualBackend !== (backend === 'webgpu' ? 'webgpu' : 'webgl2')) {
			fail(`actual backend ${results.actualBackend} differs from requested ${backend}`);
		}
		await step('as-built Stage', async () => {
			await shot(page, `${backend}-asbuilt-stage`);
			await page.getByRole('button', { name: 'Living', exact: true }).click();
			await page.waitForTimeout(2000);
			await shot(page, `${backend}-asbuilt-stage-living`);
			await page.getByRole('button', { name: 'Paper', exact: true }).click();
		});
		await step('as-built Views (Preview)', async () => {
			await enterPreview(page);
			results.asBuilt.viewFrames = await previewViewShots(page, `${backend}-asbuilt`);
			await exitPreview(page);
		});

		/* 2. cold second load of the same saved source: frames match */
		await step('cold reload of as-built matches', async () => {
			const contextB = await newContext(browser, backend);
			const second = await openProject(contextB, seed);
			if ((await backendOf(second)) !== results.actualBackend) throw new Error('backend changed on reload');
			await enterPreview(second);
			const frames = await previewViewShots(second, `${backend}-reload`);
			const compare = [];
			for (let n = 1; n <= 3; n += 1) compare.push(await compareImages(png(`${backend}-asbuilt-view${n}`), png(frames[n - 1])));
			results.asBuilt.reloadCompare = compare;
			await contextB.close();
			if (compare.some((c) => !c.equalSize || c.meanAbsDiff > 1.5)) throw new Error(`as-built Views drift on reload: ${JSON.stringify(compare)}`);
			return compare;
		});

		/* 3. diagnostics at fixed Sky and Display response */
		results.diagnostics = {};
		const variantSeed = (name) => ({ ...seed, ...seed.variants[name] });
		// Each project owns its server-minted Artwork asset id; mask it so only authored differences remain.
		const maskedScene = (doc, artworkAssetId) => JSON.parse(JSON.stringify(sceneOf(doc)).split(artworkAssetId).join('<artwork-asset-id>'));
		const sceneDelta = (variantDoc, name) => diffPaths(maskedScene(baseDoc, seed.artworkAssetId), maskedScene(variantDoc, seed.variants[name].artworkAssetId)).map((d) => d.path);
		const openVariant = async (name) => {
			const context = await newContext(browser, backend);
			const variantPage = await openProject(context, variantSeed(name));
			if ((await backendOf(variantPage)) !== results.actualBackend) throw new Error(`${name} variant opened on a different backend`);
			return { context, variantPage };
		};

		await step('diagnostic: Shutter closed, exact source variant', async () => {
			const variantDoc = await readDoc(contextA, variantSeed('sealed'));
			const coverage = shutterCoverageOf(variantDoc, seed);
			const closed = entityOf(variantDoc, seed.ids.shutter).position;
			results.diagnostics.shutterClosed = { position: closed, coverage };
			if (!(Math.abs(closed[2] - seed.optics.shutter.closedCentreZ) < 1e-9)) {
				throw new Error(`the sealed variant's Shutter is not at the recipe's closed position: ${closed}`);
			}
			if (!coverage.covers) throw new Error(`the closed Shutter does not cover the Window: ${JSON.stringify(coverage)}`);
			const sceneDiff = sceneDelta(variantDoc, 'sealed');
			results.diagnostics.shutterClosed.changedScenePaths = sceneDiff;
			const shutterIndex = sceneOf(baseDoc).entities.findIndex((e) => e.id === seed.ids.shutter);
			if (sceneDiff.length !== 1 || sceneDiff[0] !== `$.entities.${shutterIndex}.position.2`) throw new Error(`the sealed variant differs by more than the Shutter's z: ${sceneDiff}`);
			const { context, variantPage } = await openVariant('sealed');
			await enterPreview(variantPage);
			results.diagnostics.sealed = await previewViewShots(variantPage, `${backend}-diag-sealed`);
			await exitPreview(variantPage);
			await context.close();
		});

		await step('diagnostic: Shutter closed by a Plan drag (disposable copy)', async () => {
			const { context, variantPage } = await openVariant('drag');
			const before = entityOf(await readDoc(contextA, variantSeed('drag')), seed.ids.shutter).position;
			await clickIndex(variantPage, 'Objects', 'Shutter');
			await variantPage.getByRole('button', { name: 'Plan', exact: true }).click();
			await variantPage.waitForTimeout(1200);
			await shot(variantPage, `${backend}-diag-open-plan`);
			await dragGizmo(variantPage, [885, 571], [885, 418]);
			await shot(variantPage, `${backend}-diag-sealed-plan`);
			await variantPage.locator('[data-head-save-button]').click();
			await variantPage.waitForFunction(() => {
				const head = document.querySelector('[data-head-save]');
				return head?.getAttribute('data-save-status') === 'saved' && !head.hasAttribute('data-unsaved');
			}, null, { timeout: 30_000 });
			const saved = await readDoc(contextA, variantSeed('drag'));
			const accepted = entityOf(saved, seed.ids.shutter).position;
			const coverage = shutterCoverageOf(saved, seed);
			results.diagnostics.dragSealed = { before, accepted, coverage, acceptedMovedBy: accepted.map((v, axis) => +(v - before[axis]).toFixed(4)) };
			// An observation, not an assertion: the Plan drag snaps the panel onto the host Wall's centreline,
			// so it is not a reliable way to seal the Window. The exact source variant is the sealed evidence.
			await variantPage.getByRole('button', { name: '3D', exact: true }).click();
			await variantPage.waitForTimeout(1500);
			await variantPage.keyboard.press('Escape');
			await enterPreview(variantPage);
			const frames = await previewViewShots(variantPage, `${backend}-diag-dragsealed`);
			await exitPreview(variantPage);
			await context.close();
			const compare = [];
			for (let n = 1; n <= 3; n += 1) compare.push(await compareImages(png(`${backend}-diag-sealed-view${n}`), png(frames[n - 1])));
			results.diagnostics.dragSealed.versusExactVariant = compare;
		});

		await step('diagnostic: practical at zero intensity, exact source variant', async () => {
			const variantDoc = await readDoc(contextA, variantSeed('zero'));
			const emitterIndex = sceneOf(baseDoc).entities.findIndex((e) => e.id === seed.ids.lampEmitter);
			const emitterBefore = entityOf(baseDoc, seed.ids.lampEmitter);
			const emitterAfter = entityOf(variantDoc, seed.ids.lampEmitter);
			const model = entityOf(variantDoc, seed.ids.lamp);
			const cluster = sceneOf(variantDoc).clusters.find((c) => c.id === seed.ids.lampCluster);
			results.diagnostics.practicalZero = {
				emitterIntensity: [emitterBefore.intensity, emitterAfter.intensity],
				glowLink: model.fixtureGlow,
				groupMembers: cluster?.memberIds,
			};
			if (!(emitterBefore.intensity > 0) || emitterAfter.intensity !== 0) throw new Error('the zero variant is not authored/zero');
			if (model.fixtureGlow?.emitterId !== seed.ids.lampEmitter) throw new Error('the linked Glow no longer names the emitter');
			if (!cluster?.memberIds.includes(seed.ids.lamp) || !cluster.memberIds.includes(seed.ids.lampEmitter)) throw new Error('the lamp group changed');
			const sceneDiff = sceneDelta(variantDoc, 'zero');
			results.diagnostics.practicalZero.changedScenePaths = sceneDiff;
			if (sceneDiff.length !== 1 || sceneDiff[0] !== `$.entities.${emitterIndex}.intensity`) throw new Error(`the zero variant differs by more than the emitter's intensity: ${sceneDiff}`);
			const { context, variantPage } = await openVariant('zero');
			await enterPreview(variantPage);
			results.diagnostics.zero = await previewViewShots(variantPage, `${backend}-diag-zero`);
			await exitPreview(variantPage);
			await context.close();
		});

		await step('diagnostic: Stage dimming floor (authoring evidence, reversible)', async () => {
			await clickIndex(page, 'Lights', 'Emitter');
			const slider = await brightnessSlider(page);
			await slider.focus();
			await page.keyboard.press('Home');
			await page.waitForTimeout(900);
			results.diagnostics.stageDimReadout = await page.locator('[data-field="brightness-readout"]').innerText();
			await page.keyboard.press('Escape');
			await enterPreview(page);
			results.diagnostics.stageDim = await previewViewShots(page, `${backend}-stage-dim`);
			await exitPreview(page);
			await page.locator('[data-head-undo]').click();
			await page.waitForTimeout(1200);
			if ((await undoState(page)).canUndo) throw new Error('practical edit needed more than one Undo');
			const after = await readDoc(contextA, seed);
			if (JSON.stringify(after) !== JSON.stringify(baseDoc)) throw new Error('the dimming step changed saved source');
		});

		await step('measurements: receiver, enclosure, linked lamp', async () => {
			const f = (name, n) => png(`${backend}-${name}-view${n}`);
			const { view1, view3 } = seed.optics;
			const measured = { frameDefinition: 'top 1400 x 720 px of the 1400 x 900 Preview canvas; Rec. 709 luma of sRGB-coded pixels' };
			// Sun receiver in View 1: the beam's predicted floor patch against a neighbouring shaded strip.
			const receiver = {};
			for (const [label, name] of [['open', 'asbuilt'], ['sealed', 'diag-sealed']]) {
				const patch = await regionLuma(f(name, 1), view1.patch);
				const control = await regionLuma(f(name, 1), view1.control);
				receiver[label] = { patch, control, patchOverControl: +(patch.mean / control.mean).toFixed(3) };
			}
			measured.sunReceiver = {
				predictedPatchFloor: seed.optics.sunPatchFloor,
				controlFloor: seed.optics.controlFloor,
				doorwayAdmitsSunBeam: seed.optics.doorwayAdmitsSunBeam,
				...receiver,
				patchChangeWhenSealed: +(receiver.open.patch.mean - receiver.sealed.patch.mean).toFixed(2),
			};
			if (Math.min(receiver.open.patch.pixels, receiver.open.control.pixels) < 300) throw new Error('a receiver region has too few pixels to measure');
			// Whole-room response: does sealing the Window change the room's own light, away from the aperture?
			measured.sealedVersusOpen = [];
			for (let n = 1; n <= 3; n += 1) {
				const wholeFrame = await compareImages(f('asbuilt', n), f('diag-sealed', n));
				const outsideWindow = n === 1 ? await compareImages(f('asbuilt', n), f('diag-sealed', n), { exclude: view1.window }) : null;
				measured.sealedVersusOpen.push({ view: n, wholeFrame, outsideWindow });
			}
			const windowOpen = await regionLuma(f('asbuilt', 1), view1.window);
			const windowSealed = await regionLuma(f('diag-sealed', 1), view1.window);
			measured.windowAperture = { open: windowOpen, sealed: windowSealed };
			// The panel and the exterior sky are near-equal in mean luma, so the variant is proven by a per-pixel difference inside the aperture.
		measured.windowAperture.pixelDifference = await compareImages(f('asbuilt', 1), f('diag-sealed', 1), { include: view1.window });
		if (!(measured.windowAperture.pixelDifference.meanAbsDiff > 8)) throw new Error(`sealing the Window did not change the aperture region: ${JSON.stringify(measured.windowAperture.pixelDifference)}`);
			// The lamp, authored versus zero intensity (its linked Glow follows the emitter).
			const lampAuthored = await regionLuma(f('asbuilt', 3), view3.lamp);
			const lampZero = await regionLuma(f('diag-zero', 3), view3.lamp);
			measured.lamp = { authored: lampAuthored, zero: lampZero, wholeFrameByView: [] };
			for (let n = 1; n <= 3; n += 1) measured.lamp.wholeFrameByView.push({ view: n, ...(await compareImages(f('asbuilt', n), f('diag-zero', n))) });
			if (!(lampZero.p99 < lampAuthored.p99)) throw new Error(`the zero-intensity lamp is not dimmer where its Glow was: ${JSON.stringify(measured.lamp)}`);
			results.diagnostics.measurements = measured;
			return measured;
		});
		await contextA.close();

		/* 3b. normal-speed orbit past the cabinet, on the as-built room */
		await step('orbit past the cabinet (video + frames)', async () => {
			const contextV = await newContext(browser, backend, { recordVideo: { dir: join(out, 'video', `tmp-${backend}`), size: { width: 1280, height: 800 } } });
			const recordingStart = Date.now();
			const orbit = await openProject(contextV, seed);
			await enterPreview(orbit);
			await orbit.getByRole('button', { name: /^2 · / }).click();
			await orbit.waitForTimeout(4500);
			// ~90 px/s across eight seconds: a deliberate, unhurried drag orbit.
			await orbit.mouse.move(700, 450);
			await orbit.mouse.down();
			await orbit.evaluate(() => {
				window.__lf1Frames = 0;
				const tick = () => {
					window.__lf1Frames += 1;
					window.__lf1Raf = requestAnimationFrame(tick);
				};
				window.__lf1Raf = requestAnimationFrame(tick);
			});
			const orbitBegan = Date.now();
			const total = 8;
			for (let second = 0; second < total; second += 1) {
				for (let k = 0; k < 10; k += 1) {
					await orbit.mouse.move(700 + (second * 10 + k + 1) * 9, 450, { steps: 1 });
					await orbit.waitForTimeout(100);
				}
			}
			const orbitSeconds = (Date.now() - orbitBegan) / 1000;
			const rafFrames = await orbit.evaluate(() => {
				cancelAnimationFrame(window.__lf1Raf);
				return window.__lf1Frames;
			});
			await orbit.mouse.up();
			results.orbitVideo = {
				startSeconds: +((orbitBegan - recordingStart) / 1000).toFixed(2),
				durationSeconds: +orbitSeconds.toFixed(2),
				dragPxPerSecond: 90,
				// requestAnimationFrame callbacks per second on the page: the display/page cadence.
				// It is not a measured renderer frame rate (draws submitted or presented).
				rafCallbacksPerSecond: +(rafFrames / orbitSeconds).toFixed(1),
			};
			await contextV.close();
			const dir = join(out, 'video', `tmp-${backend}`);
			for (const file of readdirSync(dir)) renameSync(join(dir, file), join(out, 'video', `${backend}-orbit-full.webm`));
		});

		/* 4. the edit journey on a fresh load */
		const contextJ = await newContext(browser, backend);
		page = await openProject(contextJ, seed);
		await step('cancel a drag', async () => {
			await clickIndex(page, 'Objects', 'Group · 2 items');
			const before = await undoState(page);
			await dragGizmo(page, [707, 516], [790, 570], { cancel: true });
			const after = await undoState(page);
			await shot(page, `${backend}-journey-cancelled-drag`);
			if (after.canUndo || before.canUndo !== after.canUndo) throw new Error('a cancelled drag entered history');
			if (!isSaved(await saveState(page))) throw new Error('a cancelled drag dirtied the project');
		});
		await step('accept: relocate the prop', async () => {
			await dragGizmo(page, [707, 516], [790, 570]);
			if (!(await undoState(page)).canUndo) throw new Error('the accepted drag did not enter history');
			await shot(page, `${backend}-journey-prop-moved`);
		});
		await step('accept: move the Opening along its host', async () => {
			await clickIndex(page, 'Openings', 'Window');
			await page.getByRole('button', { name: /^Advanced/ }).click();
			const input = await openingOffsetInput(page);
			const was = Number(await input.inputValue());
			await input.fill(String(+(was + WINDOW_MOVE_M).toFixed(3)));
			await input.press('Enter');
			await page.waitForTimeout(1200);
			results.openingOffset = { was, requested: +(was + WINDOW_MOVE_M).toFixed(3), shown: Number(await (await openingOffsetInput(page)).inputValue()) };
			await shot(page, `${backend}-journey-opening-moved`);
		});
		await step('accept: change the cabinet Finish', async () => {
			await clickIndex(page, 'Objects', 'Cabinet carcase');
			const scope = page.getByRole('button', { name: 'This object', exact: true });
			if (await scope.count()) await scope.first().click();
			await page.getByRole('button', { name: 'Gloss', exact: true }).first().click();
			await page.waitForTimeout(1000);
			await shot(page, `${backend}-journey-finish`);
		});
		await step('accept: operate the practical', async () => {
			await clickIndex(page, 'Lights', 'Emitter');
			const slider = await brightnessSlider(page);
			const was = await slider.inputValue();
			await slider.focus();
			for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight');
			await page.waitForTimeout(900);
			results.practical = { wasStops: Number(was), nowStops: Number(await (await brightnessSlider(page)).inputValue()), readout: await page.locator('[data-field="brightness-readout"]').innerText() };
		});
		await step('Undo and redo', async () => {
			const before = await undoState(page);
			await page.locator('[data-head-undo]').click();
			await page.waitForTimeout(900);
			const undone = await slider0(page);
			await page.locator('[data-head-redo]').click();
			await page.waitForTimeout(900);
			const redone = await slider0(page);
			if (undone === redone) throw new Error('Undo and Redo left the practical unchanged');
			results.undoRedo = { canUndoBefore: before.canUndo, practicalAfterUndo: undone, practicalAfterRedo: redone };
		});
		await step('live detached Preview of the edited room', async () => {
			await page.keyboard.press('Escape');
			await enterPreview(page);
			const text = await page.locator('body').innerText();
			if (/OBJECTS IN THE PROJECT|Nothing to undo|Nothing to redo/i.test(text)) throw new Error('authoring chrome leaked into Preview');
			results.liveFrames = await previewViewShots(page, `${backend}-edited-live`);
			await exitPreview(page);
		});
		let saved;
		await step('Save', async () => {
			await page.locator('[data-head-save-button]').click();
			await page.waitForFunction(() => {
				const head = document.querySelector('[data-head-save]');
				return head?.getAttribute('data-save-status') === 'saved' && !head.hasAttribute('data-unsaved');
			}, null, { timeout: 30_000 });
			saved = await readDoc(contextJ, seed);
			results.savedRevision = saved.acceptedRevision;
			const paths = diffPaths(baseDoc, saved).map((d) => d.path);
			results.changedPaths = paths;
			await shot(page, `${backend}-journey-saved`);
		});

		/* 5. source comparison: edited paths only, pins and Views intact */
		await step('saved source: exactly the intended edits, nothing else', async () => {
			if (!saved) throw new Error('no saved document');
			const checked = checkEditedSource(baseDoc, saved, {
				ids: seed.ids,
				windowId: seed.ids.window,
				windowMoveM: WINDOW_MOVE_M,
				practicalStopsDelta: results.practical.nowStops - results.practical.wasStops,
			});
			results.savedSource = checked.observed;
			if (!checked.ok) throw new Error(checked.problems.join('; '));
			if (JSON.stringify(pinsOf(baseDoc)) !== JSON.stringify(pinsOf(saved))) throw new Error('image/GLB pins changed');
			return { changedPathCount: checked.observed.changedPaths.length };
		});

		/* 6. cold Load of the saved edit: source and frames match the live edit */
		await contextJ.close();
		await step('cold Load of the saved edit', async () => {
			const contextC = await newContext(browser, backend);
			const cold = await openProject(contextC, seed);
			if ((await backendOf(cold)) !== results.actualBackend) throw new Error('backend changed on cold Load');
			const reloaded = await readDoc(contextC, seed);
			if (JSON.stringify(reloaded) !== JSON.stringify(saved)) throw new Error('cold Load read different source than was saved');
			await clickIndex(cold, 'Openings', 'Window');
			await cold.getByRole('button', { name: /^Advanced/ }).click();
			const shown = Number(await (await openingOffsetInput(cold)).inputValue());
			if (Math.abs(shown - results.openingOffset.requested) > 1e-6) throw new Error(`cold Load Offset ${shown} differs from ${results.openingOffset.requested}`);
			await cold.keyboard.press('Escape');
			await shot(cold, `${backend}-cold-stage`);
			await enterPreview(cold);
			const frames = await previewViewShots(cold, `${backend}-cold`);
			const compare = [];
			for (let n = 1; n <= 3; n += 1) compare.push(await compareImages(png(`${backend}-edited-live-view${n}`), png(frames[n - 1])));
			results.coldLoadCompare = compare;
			if (compare.some((c) => !c.equalSize || c.meanAbsDiff > 1.5)) throw new Error(`cold Load frames drift from the live edit: ${JSON.stringify(compare)}`);
			await contextC.close();
			return compare;
		});

	} finally {
		await browser.close();
	}
	writeFileSync(join(out, `results-${backend}.json`), `${JSON.stringify(results, null, 2)}\n`);
	return results;
}

async function slider0(page) {
	await page.locator('button:visible').filter({ hasText: 'Emitter' }).first().click().catch(() => {});
	const value = await page.locator('input[type=range][id$="-brightness"]').first().inputValue().catch(() => null);
	return value;
}

for (const seed of seeds) await runBackend(seed);
if (failures.length) {
	console.log(`\n${failures.length} failure(s):\n${failures.join('\n')}`);
	process.exit(1);
}
console.log('\nLF1 witness passed on every requested backend.');

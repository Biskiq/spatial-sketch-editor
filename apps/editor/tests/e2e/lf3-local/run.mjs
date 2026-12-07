#!/usr/bin/env node
/**
 * LF3 · local reflection witness.
 *
 *   node tests/e2e/lf3-local/run.mjs <seeds.json> [output-dir] [backend]
 *
 * Requires the local stack and the LF1 seeds. On each observed backend it:
 *  - opens the Study and waits for an installed local cube;
 *  - captures saved Views in Preview with the capture active;
 *  - turns the producer off through the DEV control (the binding becomes its
 *    accepted analytic fallback) and captures the same Views;
 *  - turns it on again and checks the cube re-installs coherently;
 *  - churns enable/disable to observe cancellation and bounded live targets.
 *
 * The photometric pair is the independent reference: the fallback is P5's
 * accepted field at the same Sky and Display response, and the only difference
 * is the local box-projected radiance. Frames are the top 1400 × 720 px.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const seedsPath = process.argv[2];
const out = process.argv[3] ?? '/tmp/lf3-evidence';
const only = process.argv[4];
if (!seedsPath) throw new Error('usage: run.mjs <seeds.json> [output-dir] [backend]');
mkdirSync(join(out, 'png'), { recursive: true });
const seeds = JSON.parse(readFileSync(seedsPath, 'utf8')).filter((seed) => !only || seed.backend === only);
const VIEW_LABELS = ['Doorway', 'Brass and parquet', 'Artwork and lamp'];
const FRAME = { width: 1400, height: 720 };

async function newContext(browser, backend) {
	const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
	if (backend === 'webgl2') {
		await context.addInitScript(() => {
			Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true });
		});
	}
	return context;
}

async function signIn(context, seed) {
	const login = await context.request.post(`${seed.editor}/api/auth/login`, {
		data: { username: seed.username, password: seed.password },
		headers: { Origin: seed.editor },
	});
	if (!login.ok()) throw new Error(`login ${login.status()}`);
}

async function openProject(context, seed) {
	const page = await context.newPage();
	page.on('dialog', (dialog) => dialog.accept());
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(message.text());
	});
	await page.goto(`${seed.editor}/`);
	await signIn(context, seed);
	await page.goto(`${seed.editor}/project/${seed.projectId}/spatial`, { waitUntil: 'domcontentloaded' });
	await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 120_000 });
	await page.waitForTimeout(3000);
	return { page, errors };
}

async function enterPreview(page) {
	await page.getByRole('button', { name: 'Preview', exact: true }).click();
	await page.waitForTimeout(2500);
	await page.getByText('Explore freely', { exact: true }).click();
	await page.waitForTimeout(2500);
	await page.getByRole('button', { name: VIEW_LABELS[0], exact: true }).click();
	await page.waitForTimeout(3500);
}

async function control(page) {
	await page.waitForFunction(
		() => window.__biskiqLocalReflectionControl !== undefined,
		null,
		{ timeout: 120_000 },
	);
}

async function state(page) {
	return page.evaluate(() => window.__biskiqLocalReflectionControl.state());
}

async function settle(page) {
	await page.evaluate(() => window.__biskiqLocalReflectionControl.settled());
	await page.waitForTimeout(500);
}

async function waitFor(page, predicate, label) {
	const started = Date.now();
	while (Date.now() - started < 90_000) {
		const next = await state(page);
		if (predicate(next)) return next;
		await page.waitForTimeout(400);
	}
	throw new Error(`timed out waiting for ${label}: ${JSON.stringify(await state(page))}`);
}

const frameShot = (page, name) =>
	page.screenshot({ path: join(out, 'png', `${name}.png`), clip: { x: 0, y: 0, ...FRAME } });

async function raw(path) {
	const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	return { data, width: info.width, height: info.height };
}

function luma(rgb) {
	return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

async function compare(left, right) {
	const a = await raw(left);
	const b = await raw(right);
	if (a.width !== b.width || a.height !== b.height) throw new Error('frame sizes differ');
	let sum = 0;
	let max = 0;
	let changed = 0;
	let leftLuma = 0;
	let rightLuma = 0;
	let signed = 0;
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -1;
	let maxY = -1;
	for (let index = 0; index < a.data.length; index += 3) {
		const l = [a.data[index], a.data[index + 1], a.data[index + 2]];
		const r = [b.data[index], b.data[index + 1], b.data[index + 2]];
		const delta = Math.abs(luma(l) - luma(r));
		sum += delta;
		max = Math.max(max, delta);
		if (delta > 2) {
			changed += 1;
			signed += luma(r) - luma(l);
			const pixel = index / 3;
			const x = pixel % a.width;
			const y = Math.floor(pixel / a.width);
			minX = Math.min(minX, x);
			minY = Math.min(minY, y);
			maxX = Math.max(maxX, x);
			maxY = Math.max(maxY, y);
		}
		leftLuma += luma(l);
		rightLuma += luma(r);
	}
	const pixels = a.data.length / 3;
	return {
		meanAbsDiff: +(sum / pixels).toFixed(4),
		maxAbsDiff: +max.toFixed(2),
		changedPixels: changed,
		changedFraction: +(changed / pixels).toFixed(5),
		meanSignedOnChanged: changed === 0 ? 0 : +(signed / changed).toFixed(2),
		changeBox: changed === 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
		meanLuma: [+(leftLuma / pixels).toFixed(2), +(rightLuma / pixels).toFixed(2)],
	};
}

const results = {};

for (const seed of seeds) {
	const backend = seed.backend;
	const record = { backend, requested: backend };
	results[backend] = record;
	const browser = await chromium.launch({
		headless: true,
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	const context = await newContext(browser, backend);
	const { page, errors } = await openProject(context, seed);
	try {
		record.actualBackend = await page
			.locator('[data-canvas-host]')
			.getAttribute('data-backend');
		if (record.actualBackend !== backend) throw new Error(`observed ${record.actualBackend}, requested ${backend}`);

		await control(page);
		record.stage = await waitFor(
			page,
			(next) => next.phase === 'local' && next.local.installs > 0,
			'local install on the Stage',
		);

		await enterPreview(page);
		await control(page);
		record.preview = await waitFor(
			page,
			(next) => next.phase === 'local' && next.local.installs > 0,
			'local install in Preview',
		);

		const localFrames = [];
		const analyticFrames = [];
		for (let n = 1; n <= 3; n += 1) {
			await page.getByRole('button', { name: new RegExp(`^${n} · `) }).click();
			await page.waitForTimeout(3500);
			await settle(page);
			localFrames.push(await frameShot(page, `${backend}-view${n}-local`));
		}

		// Off: the same binding holds the accepted analytic fallback. Nothing is
		// rebuilt; the producer stops and a requested fallback is installed.
		await page.evaluate(() => window.__biskiqLocalReflectionControl.setEnabled(false));
		await settle(page);
		await page.waitForTimeout(1000);
		record.fallback = await state(page);
		if (record.fallback.phase === 'local') throw new Error('the producer stayed local after disable');
		for (let n = 1; n <= 3; n += 1) {
			await page.getByRole('button', { name: new RegExp(`^${n} · `) }).click();
			await page.waitForTimeout(2500);
			analyticFrames.push(await frameShot(page, `${backend}-view${n}-analytic`));
		}
		record.photometric = [];
		for (let n = 0; n < 3; n += 1) {
			record.photometric.push({
				view: n + 1,
				...(await compare(localFrames[n], analyticFrames[n])),
			});
		}

		// On again: a new accepted cube, same handle, no material rebuild.
		const before = record.fallback.local.installs;
		await page.evaluate(() => window.__biskiqLocalReflectionControl.setEnabled(true));
		record.reinstall = await waitFor(
			page,
			(next) => next.phase === 'local' && next.local.installs > before,
			'reinstall after enable',
		);
		await settle(page);
		await frameShot(page, `${backend}-view3-reinstalled`);
		record.reinstallComparison = await compare(
			analyticFrames[2],
			join(out, 'png', `${backend}-view3-reinstalled.png`),
		);

		// The captured cube's own scene-linear faces: non-black, finite, and one
		// face per direction. This is the inspection transfer's payload.
		record.faces = await page.evaluate(() => window.__biskiqLocalReflectionControl.faces());

		// Parallax A/B on the same installed cube: only the box projection is off.
		// Two translated saved poses show the correction is receiver/view dependent,
		// not a frozen screen-space shift.
		record.parallaxPoses = [];
		for (const n of [2, 1]) {
			await page.getByRole('button', { name: new RegExp(`^${n} · `) }).click();
			await page.waitForTimeout(3000);
			await settle(page);
			await frameShot(page, `${backend}-view${n}-projected`);
			await page.evaluate(() => window.__biskiqLocalReflectionControl.setProjectionEnabled(false));
			await page.waitForTimeout(1200);
			await frameShot(page, `${backend}-view${n}-raw`);
			record.parallaxPoses.push({
				view: n,
				...(await compare(
					join(out, 'png', `${backend}-view${n}-raw.png`),
					join(out, 'png', `${backend}-view${n}-projected.png`),
				)),
			});
			await page.evaluate(() => window.__biskiqLocalReflectionControl.setProjectionEnabled(true));
		}
		record.parallax = record.parallaxPoses[0];

		// Navigation is not an optical source identity: orbiting changes neither
		// the capture key nor the installed product.
		const navBefore = await state(page);
		await page.mouse.move(700, 400);
		await page.mouse.down();
		await page.mouse.move(880, 455, { steps: 14 });
		await page.mouse.up();
		await page.waitForTimeout(1800);
		const navAfter = await state(page);
		record.navigation = {
			installs: [navBefore.local.installs, navAfter.local.installs],
			builds: [navBefore.store.builds, navAfter.store.builds],
			staleResults: navAfter.store.staleResults - navBefore.store.staleResults,
			keyUnchanged: navBefore.key === navAfter.key,
			phase: navAfter.phase,
		};
		if (!record.navigation.keyUnchanged || record.navigation.installs[0] !== record.navigation.installs[1])
			throw new Error('camera navigation changed the optical capture');
		if (record.navigation.builds[0] !== record.navigation.builds[1])
			throw new Error('camera navigation built a local reflection');
		if (record.navigation.staleResults !== 0)
			throw new Error('camera navigation produced a stale reflection result');

		// Churn: every change of the accepted source supersedes the in-flight unit.
		const churnStart = record.reinstall.local;
		const churnStartState = await state(page);
		for (let index = 0; index < 8; index += 1) {
			await page.evaluate(
				(enabled) => window.__biskiqLocalReflectionControl.setEnabled(enabled),
				index % 2 === 0,
			);
			await page.waitForTimeout(40);
		}
		await page.evaluate(() => window.__biskiqLocalReflectionControl.setEnabled(true));
		await settle(page);
		const churn = await waitFor(
			page,
			(next) => next.phase === 'local',
			'final install after churn',
		);
		record.churn = {
			before: churnStart.captures,
			after: churn.local.captures,
			cancelledFaces: churn.local.cancelledFaces - churnStart.cancelledFaces,
			staleCaptures: churn.local.staleCaptures - churnStart.staleCaptures,
			builds: churn.store.builds - churnStartState.store.builds,
			staleResults: churn.store.staleResults - churnStartState.store.staleResults,
			superseded: churn.store.superseded,
			liveTargets: churn.local.liveTargets,
			liveBytes: churn.local.liveBytes,
			peakLiveBytes: churn.local.peakLiveBytes,
			resources: churn.local.resources,
			peakReady: churn.store.peakReady,
			ready: churn.store.ready,
			installs: churn.local.installs,
		};
		// This World inspection: the brass pull's swatch receives the accepted
		// cube's faces through the Stage transfer and builds its own PMREM.
		await page.keyboard.press('Escape');
		await page.waitForFunction(
			() => window.__biskiqLocalReflectionControl.state().globalLiveProducts <= 1,
			null,
			{ timeout: 15_000 },
		);
		record.teardown = await state(page);
		if (record.teardown.globalLiveProducts !== 1)
			throw new Error(
				`Preview teardown left ${record.teardown.globalLiveProducts} local products`,
			);
		await page.getByRole('button', { name: 'Objects', exact: true }).first().click();
		await page.locator('button:visible').filter({ hasText: 'Brass pull' }).first().click();
		await page.getByRole('button', { name: /Edit material/ }).first().click();
		await page.waitForSelector('[data-library-inspect]', { timeout: 30_000 });
		await page.getByRole('button', { name: /This World/ }).first().click();
		await page.waitForFunction(
			() => globalThis.__biskiqInspectionReflection?.().localBuilds > 0,
			null,
			{ timeout: 60_000 },
		);
		record.inspection = await page.evaluate(() => globalThis.__biskiqInspectionReflection?.());
		await page.screenshot({
			path: join(out, 'png', `${backend}-inspection-this-world.png`),
			clip: { x: 0, y: 0, ...FRAME },
		});
		await page.getByRole('button', { name: 'Studio', exact: true }).click();
		await page.waitForTimeout(1200);
		await page.getByRole('button', { name: /This World/ }).first().click();
		await page.waitForTimeout(1200);
		record.inspectionReuse = await page.evaluate(() => globalThis.__biskiqInspectionReflection?.());
		// The inspector can already be in its This World card; Escape closes the
		// material editor without depending on which footer variant is mounted.
		await page.keyboard.press('Escape');
		await page.waitForTimeout(800);
		if (record.inspection.lastKind !== 'local' || record.inspection.localBuilds !== 1)
			throw new Error(`inspection did not take the local transfer: ${JSON.stringify(record.inspection)}`);
		if (record.inspectionReuse.localBuilds !== 1 || record.inspectionReuse.cached !== 1)
			throw new Error('inspection rebuilt instead of reusing the accepted local cube');

		// Accepted edit, Undo and Redo each replace the optical world; each must
		// install a new cube for the same qualified Room.
		await page.getByRole('button', { name: 'Objects', exact: true }).first().click();
		await page.locator('button:visible').filter({ hasText: 'Group · 2 items' }).first().click();
		await page.waitForTimeout(800);
		const beforeEdit = await state(page);
		await page.mouse.move(707, 516);
		await page.mouse.down();
		await page.mouse.move(750, 545, { steps: 6 });
		await page.mouse.move(790, 570, { steps: 8 });
		await page.mouse.up();
		const edit = await waitFor(
			page,
			(next) => next.local.installs > beforeEdit.local.installs && next.phase === 'local',
			'install after an accepted edit',
		);
		await page.locator('[data-head-undo]').click();
		const undo = await waitFor(
			page,
			(next) => next.local.installs > edit.local.installs && next.phase === 'local',
			'install after Undo',
		);
		await page.locator('[data-head-redo]').click();
		const redo = await waitFor(
			page,
			(next) => next.local.installs > undo.local.installs && next.phase === 'local',
			'install after Redo',
		);
		const world = (next) => ({
			box: next.key?.split('|')[0] ?? null,
			roomId: next.roomId,
			originChoice: next.originChoice,
		});
		record.editJourney = {
			before: beforeEdit.local.installs,
			edit: edit.local.installs,
			undo: undo.local.installs,
			redo: redo.local.installs,
			beforeWorld: world(beforeEdit),
			editWorld: world(edit),
			undoWorld: world(undo),
			redoWorld: world(redo),
		};
		if (record.editJourney.undoWorld.roomId !== record.editJourney.beforeWorld.roomId)
			throw new Error('Undo did not return the qualified Room');

		// A cold Canvas generation rebuilds the same optical selection.
		await page.reload({ waitUntil: 'domcontentloaded' });
		await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 120_000 });
		await control(page);
		record.cold = await waitFor(
			page,
			(next) => next.phase === 'local' && next.local.installs > 0,
			'local install on a cold load',
		);

		record.errors = errors.filter(
			(line) => !/favicon|WebGPU|GPU stall|unsaved changes/i.test(line),
		).slice(0, 10);
		record.final = await state(page);
		writeFileSync(join(out, `results-${backend}.json`), JSON.stringify(record, null, 2));
		if (
			record.churn.resources.activeTargets !== 2 ||
			record.churn.resources.stagingTargets !== 0 ||
			record.churn.resources.pendingRetirementTargets !== 0 ||
			record.churn.resources.pooledTargets > 2 ||
			record.churn.resources.scratchTargets > 1
		)
			throw new Error(
				`local resources out of bounds: ${JSON.stringify(record.churn.resources)}`,
			);
		if (record.churn.peakReady > 3) throw new Error(`reflection store peaked at ${record.churn.peakReady}`);
		if (record.faces === null || record.faces.perFace.some((face) => !face.finite || face.max === 0))
			throw new Error(`the captured faces are unavailable or black: ${JSON.stringify(record.faces)}`);
		if (record.parallax.changedPixels === 0) throw new Error('box projection made no pixel difference');
		if (record.photometric.every((pair) => pair.changedPixels === 0))
			throw new Error('the local cube made no photometric difference on any View');
		console.log(JSON.stringify({
			backend,
			actual: record.actualBackend,
			stage: { installs: record.stage.local.installs, faces: record.stage.local.faces, filterMs: record.stage.local.filterMs },
			photometric: record.photometric,
			reinstall: { installs: record.reinstall.local.installs, liveBytes: record.reinstall.local.liveBytes },
			churn: record.churn,
			errors: record.errors,
		}, null, 2));
	} finally {
		await context.close();
		await browser.close();
	}
}

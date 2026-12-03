#!/usr/bin/env node
/**
 * P7 Stage optical acceptance witness.
 *
 *   node tests/e2e/p7-stage/run.mjs [output-dir]
 *
 * Requires the local stack (`npm run dev:local`) and `/tmp/p7-optical-seeds.json`
 * from `seed.ts`. Drives the real editor on WebGPU and WebGL2 through the
 * approved P7 views: optical Preview places (Cutout floor, authored Glow,
 * linked fixtures at zero/nominal/saturation, unlinked copy, legacy artwork),
 * Studio treatments, a uniform-only emitter edit with material/texture/
 * geometry retention, Save, Undo, and a cold reload. Numerical observations
 * come from `window.__BISKIQ_STAGE_STATS__` (gated by `__BISKIQ_PERF__`) and
 * from the PNG captures themselves; constructor tests are not used here.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const out = process.argv[2] ?? 'tests/e2e/p7-stage/evidence';
mkdirSync(join(out, 'png'), { recursive: true });
const seeds = JSON.parse(readFileSync('/tmp/p7-optical-seeds.json', 'utf8'));
const stack = JSON.parse(readFileSync(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8'));
const api = `http://localhost:${stack.ports.api}`;
const results = { capturedAt: new Date().toISOString(), backends: {}, limitations: [] };
const failures = [];

function fail(backend, message) {
	failures.push(`${backend}: ${message}`);
	console.log(`[FAIL ${backend}] ${message}`);
}

async function launch(backend) {
	const browser = await chromium.launch({
		headless: true,
		args:
			backend === 'webgpu'
				? ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
				: []
	});
	// Tall viewport: the Preview footer covers the bottom band, and the fixture
	// shade sits below the housing. Matched across every capture and backend.
	const context = await browser.newContext({ viewport: { width: 1400, height: 1200 } });
	if (backend === 'webgl2') {
		await context.addInitScript(() => {
			Object.defineProperty(navigator, 'gpu', { configurable: true, get: () => undefined });
		});
	}
	await context.addInitScript(() => {
		window.__BISKIQ_PERF__ = { enabled: true };
	});
	return { browser, context };
}

const waitReady = async (page) => {
	await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 45_000 });
	await page.waitForFunction(() => typeof window.__BISKIQ_STAGE_STATS__ === 'function', null, {
		timeout: 20_000
	});
	await sleep(1200);
};

const stats = (page) => page.evaluate(() => window.__BISKIQ_STAGE_STATS__?.() ?? null);

async function cardText(page) {
	return (await page.getByRole('complementary', { name: 'Selected subject' }).innerText()).replace(/\n+/g, ' | ');
}

async function selectSubject(page, name) {
	const projectCrumb = page
		.getByRole('navigation', { name: 'Project locator' })
		.getByRole('button', { name: 'Project', exact: true });
	if ((await projectCrumb.count()) > 0) {
		await projectCrumb.click();
		await sleep(400);
	}
	const filter = page.getByPlaceholder(/Filter places and things/);
	await filter.fill(name);
	await sleep(450);
	await page
		.getByRole('navigation', { name: 'Project locator' })
		.getByText(name, { exact: true })
		.first()
		.click();
	await sleep(650);
}

async function setRange(page, field, value) {
	await page.locator(`input[type="range"][data-field="${field}"]`).evaluate((el, next) => {
		el.value = next;
		el.dispatchEvent(new Event('input', { bubbles: true }));
		el.dispatchEvent(new Event('change', { bubbles: true }));
	}, value);
	await sleep(900);
}

async function openFinishEditor(page) {
	await page.locator('[data-finish-edit-material]').click();
	await page.waitForSelector('[data-material-editor-mode="finish"]', { timeout: 10_000 });
	await sleep(700);
}

async function closeFinishEditor(page) {
	await page.locator('[data-material-editor-done]').click();
	await sleep(700);
}

async function readOptical(page) {
	const family = await page.locator('[data-material-editor-optical-family]').inputValue();
	const strength = page.locator('[data-material-editor-optical-strength]');
	const cutoff = page.locator('[data-material-editor-optical-cutoff]');
	return {
		family,
		strength: (await strength.count()) > 0 ? await strength.inputValue() : null,
		cutoff: (await cutoff.count()) > 0 ? await cutoff.inputValue() : null,
		refusal: (await page.locator('[data-material-editor-optical-refusal]').count()) > 0
			? await page.locator('[data-material-editor-optical-refusal]').innerText()
			: null
	};
}

async function setOpticalNumber(page, selector, value) {
	await page.locator(selector).evaluate((el, next) => {
		el.value = next;
		el.dispatchEvent(new Event('change', { bubbles: true }));
	}, String(value));
	await sleep(1300);
}

async function setOpticalFamily(page, value) {
	await page.locator('[data-material-editor-optical-family]').selectOption(value);
	await sleep(1300);
}

/** The saved document, read back through the ordinary project route. */
async function projectDocument(context, seed) {
	const response = await context.request.get(`${api}/projects/${encodeURIComponent(seed.projectId)}`, {
		headers: { Origin: seed.editor }
	});
	if (response.status() !== 200) throw new Error(`project read ${response.status()}`);
	return (await response.json()).document;
}

async function waitForMaterialCreated(page, before) {
	await page.waitForFunction(
		(expected) => (window.__BISKIQ_STAGE_STATS__?.().materials.created ?? 0) > expected,
		before,
		{ timeout: 12_000 }
	);
}

async function selectWallPart(page, wallSourceId, surfaceKey) {
	await page.getByPlaceholder(/Filter places and things/).fill('');
	const wallRow = page.locator(`[data-source-id="${wallSourceId}"] .item-row`);
	if ((await wallRow.count()) === 0) {
		// Walls live inside their Room's scope; the project index shows rooms.
		await page.locator('#world-location-toggle').click();
		await page
			.locator('#world-locations')
			.getByText('Draft Room 1', { exact: true })
			.click();
		await sleep(600);
	}
	await wallRow.click();
	await sleep(700);
	const parts = page.locator('[data-finish-part]');
	const expected = `surface:${surfaceKey}`;
	const index = await parts.evaluateAll(
		(elements, value) => elements.findIndex((element) => element.getAttribute('data-finish-part') === value),
		expected
	);
	// A Wall with one Finish shared by its two sides shows that Finish directly;
	// separate per-side Finishes are expanded through their part rows.
	if (index >= 0) {
		await parts.nth(index).click();
		await sleep(700);
	}
}

async function enterPreview(page) {
	await page.getByRole('button', { name: 'Preview', exact: true }).click();
	await sleep(1100);
	const welcome = page.getByText('Explore freely', { exact: true });
	if (await welcome.isVisible().catch(() => false)) {
		await welcome.click();
		await sleep(700);
	}
	// Open the Places panel if Explore landed on the bare visitor view. The
	// panel can already be open and its overlay intercepts its own toggle.
	const placesPanel = page.locator('aside[aria-label="Places"]');
	if (!(await placesPanel.isVisible().catch(() => false))) {
		await page
			.getByRole('button', { name: /Places/ })
			.last()
			.evaluate((el) => el.click());
		await sleep(500);
	}
}

async function exitPreview(page) {
	const exit = page.getByRole('button', { name: /Exit preview/ });
	if (await exit.isVisible().catch(() => false)) await exit.click();
	else await page.keyboard.press('Escape');
	await waitReady(page);
}

async function openPlace(page, label) {
	// Places panel buttons read exactly `Authored surfaces`; the settled footer
	// nav reads `2 · Authored surfaces`. Accept either without touching 3D.
	const place = page.getByRole('button', { name: new RegExp(label) }).first();
	await place.click();
	await sleep(1500);
}

async function capture(page, backend, name, record) {
	const path = join(out, 'png', `${backend}-${name}.png`);
	const buffer = await page.screenshot({ path });
	record.screenshots.push(`${backend}-${name}.png`);
	return measure(buffer, name);
}

/** Mean luminance and bright-pixel fraction of the rendered canvas centre. */
async function measure(buffer, name) {
	const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
	const startX = Math.floor(info.width * 0.28);
	const endX = Math.floor(info.width * 0.76);
	const startY = Math.floor(info.height * 0.23);
	const endY = Math.floor(info.height * 0.83);
	let sum = 0;
	let bright = 0;
	let count = 0;
	for (let y = startY; y < endY; y += 2) {
		for (let x = startX; x < endX; x += 2) {
			const at = (y * info.width + x) * info.channels;
			const luminance = (data[at] * 0.2126 + data[at + 1] * 0.7152 + data[at + 2] * 0.0722) / 255;
			sum += luminance;
			if (luminance > 0.82) bright += 1;
			count += 1;
		}
	}
	return { view: name, meanLuminance: +(sum / count).toFixed(4), brightFraction: +(bright / count).toFixed(4) };
}

async function setTreatment(page, name) {
	await page.locator('button').filter({ hasText: 'Studio' }).last().click();
	await sleep(500);
	await page.getByText('Looks', { exact: true }).click();
	await sleep(350);
	await page.getByRole('button', { name, exact: true }).click();
	await sleep(1200);
	await page.keyboard.press('Escape');
	await sleep(700);
}

async function runBackend(seed) {
	const backend = seed.backend;
	const record = {
		backend,
		observedBackend: null,
		placed: seed.projectId,
		card: {},
		stats: {},
		metrics: {},
		screenshots: [],
		steps: []
	};
	results.backends[backend] = record;
	const { browser, context } = await launch(backend);
	const page = await context.newPage();
	page.on('pageerror', (error) => {
		record.steps.push({ step: 'pageerror', detail: (error.stack ?? error.message).slice(0, 800) });
	});

	try {
		const login = await context.request.post(`${api}/auth/login`, {
			data: { username: seed.username, password: seed.password },
			headers: { Origin: seed.editor }
		});
		if (login.status() !== 200) throw new Error(`login ${login.status()}`);

		await page.goto(`${seed.editor}/project/${encodeURIComponent(seed.projectId)}/spatial`, {
			waitUntil: 'domcontentloaded'
		});
		await waitReady(page);
		record.observedBackend = await page.locator('[data-canvas-host]').getAttribute('data-backend');
		if (record.observedBackend !== backend) fail(backend, `observed ${record.observedBackend}`);
		record.stats.startup = await stats(page);
		record.metrics.stage = await capture(page, backend, 'stage-startup', record);

		// Shared Finish reach on a native Glow entity.
		await selectSubject(page, 'Authored Glow Box');
		record.card.glow = await cardText(page);
		// Two native objects and both sides of one Layout wall share this Finish.
		if (!record.card.glow.includes('Shared by 4')) fail(backend, `Glow Finish did not report its four mixed share sites: ${record.card.glow}`);
		record.metrics.glowCard = await capture(page, backend, 'glow-card', record);

		// Insert: save this Finish to My library, apply it to its own object, and
		// observe an independent Finish (“only here”) rather than a fourth share.
		await page.getByRole('button', { name: 'Save to My library' }).click();
		await sleep(1000);
		record.card.savedToLibrary = (await page.locator('body').innerText()).slice(0, 220);
		await page.locator('button').filter({ hasText: 'Library' }).last().click();
		await sleep(400);
		const library = page.getByRole('dialog', { name: 'Library' });
		await library.getByRole('button', { name: /My library/ }).click();
		await sleep(400);
		await library.getByRole('button', { name: /^Ember Glow/ }).first().click();
		await sleep(1400);
		record.card.inserted = await cardText(page);
		if (!record.card.inserted.includes('only here')) {
			fail(backend, `Insert did not create an independent Finish: ${record.card.inserted}`);
		}
		record.metrics.inserted = await capture(page, backend, 'insert-independent', record);
		await page.getByRole('button', { name: 'Undo' }).click();
		await sleep(1000);
		if ((await page.getByRole('complementary', { name: 'Selected subject' }).count()) === 0) {
			await selectSubject(page, 'Authored Glow Box');
		}
		record.card.insertUndo = await cardText(page);
		if (!record.card.insertUndo.includes('Shared by 4')) {
			fail(backend, `Undo did not restore the shared Finish: ${record.card.insertUndo}`);
		}
		record.metrics.insertUndo = await capture(page, backend, 'insert-undo', record);
		await page.getByPlaceholder(/Filter places and things/).fill('');

		// Assigned Finish optical editing: the same Finish editor now owns the
		// recipe-level family. All moves the shared Finish to one revised immutable
		// definition, keeping its identity, mixed Scene/Layout reach and every
		// assignment's Align; This forks an independent Finish. Each completed
		// change is one Finish patch and one Undo.
		const wallSourceId = `layout:wall:${seed.wallId}`;
		record.opticalEdit = { retention: {} };
		await selectSubject(page, 'Authored Glow Box');
		await openFinishEditor(page);
		// Let the opening swatch draw finish before the baseline.
		await sleep(1500);
		const glowBefore = await stats(page);
		record.opticalEdit.glowBefore = await readOptical(page);
		if (record.opticalEdit.glowBefore.family !== 'pbr-glow/v1') {
			fail(backend, `authored Glow did not open in its family: ${JSON.stringify(record.opticalEdit.glowBefore)}`);
		}
		await setOpticalNumber(page, '[data-material-editor-optical-strength]', 0.25);
		await sleep(1500);
		// Read the Stage before reopening the editor: its preview swatch is its own
		// material and is not part of the assigned surfaces' retention.
		const glowAfter = await stats(page);
		await closeFinishEditor(page);
		await openFinishEditor(page);
		record.opticalEdit.glowShared = await readOptical(page);
		record.opticalEdit.retention.glow = {
			created: glowAfter.materials.created - glowBefore.materials.created,
			acquired: glowAfter.materials.acquired - glowBefore.materials.acquired,
			textures: glowAfter.textures - glowBefore.textures,
			geometry: glowAfter.geometries - glowBefore.geometries,
			programs: glowAfter.programs - glowBefore.programs
		};
		if (record.opticalEdit.glowShared.strength !== '0.25') {
			fail(backend, `shared Glow strength did not reach 0.25: ${JSON.stringify(record.opticalEdit.glowShared)}`);
		}
		if (record.opticalEdit.retention.glow.textures !== 0 || record.opticalEdit.retention.glow.geometry !== 0) {
			fail(backend, `shared Glow edit disturbed textures/geometry: ${JSON.stringify(record.opticalEdit.retention.glow)}`);
		}
		await closeFinishEditor(page);
		record.card.glowShared = await cardText(page);
		record.metrics.glowShared = await capture(page, backend, 'glow-shared-edit', record);

		// The window above includes the open editor's swatch, which leases its own
		// transient material from the same store. Replay the exact revision with
		// nothing selected (no swatch, no Card tile): the Finish id is the emission
		// owner and every key input is unchanged, so Undo and Redo of the All
		// revision must be uniform updates on the surfaces' existing materials.
		const replay = async (button) => {
			await page.keyboard.press('Escape');
			await sleep(1500);
			const quiet = await stats(page);
			await page.getByRole('button', { name: button }).click();
			await sleep(1500);
			const settled = await stats(page);
			const delta = {
				created: settled.materials.created - quiet.materials.created,
				acquired: settled.materials.acquired - quiet.materials.acquired,
				disposed: settled.materials.disposed - quiet.materials.disposed,
				textures: settled.textures - quiet.textures,
				geometry: settled.geometries - quiet.geometries,
				programs: settled.programs - quiet.programs
			};
			await selectSubject(page, 'Authored Glow Box');
			await openFinishEditor(page);
			const optical = await readOptical(page);
			await closeFinishEditor(page);
			return { delta, optical };
		};
		record.opticalEdit.retention.glowUndo = await replay('Undo');
		record.opticalEdit.retention.glowRedo = await replay('Redo');
		for (const [name, expected] of [
			['glowUndo', '0.7'],
			['glowRedo', '0.25']
		]) {
			const { delta, optical } = record.opticalEdit.retention[name];
			if (optical.strength !== expected) {
				fail(backend, `${name} did not reach ${expected}: ${JSON.stringify(optical)}`);
			}
			if (delta.created !== 0 || delta.acquired !== 0 || delta.disposed !== 0) {
				fail(backend, `${name} of the shared Glow revision reacquired materials: ${JSON.stringify(delta)}`);
			}
			if (delta.textures > 0 || delta.geometry > 0 || delta.programs > 0) {
				fail(backend, `${name} of the shared Glow revision allocated GPU resources: ${JSON.stringify(delta)}`);
			}
		}

		// The other native user of the shared Finish received the same revision.
		await selectSubject(page, 'Authored Glow Form');
		await openFinishEditor(page);
		record.opticalEdit.nativeShared = await readOptical(page);
		if (record.opticalEdit.nativeShared.strength !== '0.25') {
			fail(backend, `shared native Glow did not reach every object: ${JSON.stringify(record.opticalEdit.nativeShared)}`);
		}
		await closeFinishEditor(page);
		await page.getByPlaceholder(/Filter places and things/).fill('');

		// The Layout wall sides are users of the same Finish: the mixed-reach All
		// revision reached them. Read it through the ordinary wall-part Card, then
		// make an independent revision on This.
		await selectWallPart(page, wallSourceId, seed.glowSurfaceKey);
		record.card.glowLayout = await cardText(page);
		await openFinishEditor(page);
		record.opticalEdit.layoutBefore = await readOptical(page);
		if (record.opticalEdit.layoutBefore.strength !== '0.25') {
			fail(backend, `mixed-reach Glow revision did not reach the Layout wall: ${JSON.stringify(record.opticalEdit.layoutBefore)}`);
		}
		record.metrics.glowLayoutShared = await capture(page, backend, 'glow-layout-before', record);
		await closeFinishEditor(page);

		// This on the Layout wall: an independent recipe revision, then Undo back
		// to the shared Finish, then reapply so the cold Load has it.
		await page.locator('[data-finish-reach-this]').click();
		await sleep(400);
		await openFinishEditor(page);
		const layoutBefore = await stats(page);
		await setOpticalNumber(page, '[data-material-editor-optical-strength]', 0.45);
		await waitForMaterialCreated(page, layoutBefore.materials.created);
		record.opticalEdit.layoutIndependent = await readOptical(page);
		if (record.opticalEdit.layoutIndependent.strength !== '0.45') {
			fail(backend, `independent Layout Glow did not reach 0.45: ${JSON.stringify(record.opticalEdit.layoutIndependent)}`);
		}
		await closeFinishEditor(page);
		record.card.glowIndependent = await cardText(page);
		if (!record.card.glowIndependent.includes('only here')) {
			fail(backend, `Layout Glow did not become independent: ${record.card.glowIndependent}`);
		}
		record.metrics.glowIndependent = await capture(page, backend, 'glow-layout-independent', record);
		await page.getByRole('button', { name: 'Undo' }).click();
		await sleep(1000);
		await selectWallPart(page, wallSourceId, seed.glowSurfaceKey);
		await openFinishEditor(page);
		record.opticalEdit.layoutUndo = await readOptical(page);
		if (record.opticalEdit.layoutUndo.strength !== '0.25') {
			fail(backend, `Undo did not restore the shared Layout Glow: ${JSON.stringify(record.opticalEdit.layoutUndo)}`);
		}
		await closeFinishEditor(page);
		await page.locator('[data-finish-reach-this]').click();
		await sleep(400);
		await openFinishEditor(page);
		await setOpticalNumber(page, '[data-material-editor-optical-strength]', 0.45);
		await sleep(800);
		record.opticalEdit.layoutReapplied = await readOptical(page);
		await closeFinishEditor(page);

		// Cutout threshold through the creator workflow. The same revised recipe
		// reaches the shared floor; the carrier texture must not be re-uploaded.
		await selectSubject(page, 'Cutout Carrier Box');
		await openFinishEditor(page);
		// Let the opening swatch draw release its carrier views before the baseline.
		await sleep(1500);
		const cutoutBefore = await stats(page);
		record.opticalEdit.cutoutBefore = await readOptical(page);
		await setOpticalNumber(page, '[data-material-editor-optical-cutoff]', 0.65);
		await waitForMaterialCreated(page, cutoutBefore.materials.created);
		record.opticalEdit.cutoutAfter = await readOptical(page);
		const cutoutAfter = await stats(page);
		record.opticalEdit.retention.cutout = {
			created: cutoutAfter.materials.created - cutoutBefore.materials.created,
			acquired: cutoutAfter.materials.acquired - cutoutBefore.materials.acquired,
			textures: cutoutAfter.textures - cutoutBefore.textures,
			geometry: cutoutAfter.geometries - cutoutBefore.geometries,
			programs: cutoutAfter.programs - cutoutBefore.programs
		};
		if (record.opticalEdit.cutoutAfter.cutoff !== '0.65') {
			fail(backend, `Cutout threshold did not reach 0.65: ${JSON.stringify(record.opticalEdit.cutoutAfter)}`);
		}
		if (record.opticalEdit.retention.cutout.textures !== 0) {
			fail(backend, `Cutout revision re-uploaded its carrier: ${JSON.stringify(record.opticalEdit.retention.cutout)}`);
		}
		record.metrics.cutoutEdited = await capture(page, backend, 'cutout-threshold', record);
		await closeFinishEditor(page);

		// A verified RGB-only carrier must refuse Cutout before an assignment is
		// written. The family selector stays on the accepted opaque recipe.
		await selectSubject(page, 'RGB-only Panel');
		await sleep(900);
		await openFinishEditor(page);
		record.opticalEdit.rgbBefore = await readOptical(page);
		await sleep(1500);
		const rgbBeforeStats = await stats(page);
		await setOpticalFamily(page, 'pbr-cutout/v1');
		record.opticalEdit.rgbRefusal = await readOptical(page);
		const rgbAfterStats = await stats(page);
		record.opticalEdit.rgbWrite = {
			created: rgbAfterStats.materials.created - rgbBeforeStats.materials.created,
			acquired: rgbAfterStats.materials.acquired - rgbBeforeStats.materials.acquired,
			textures: rgbAfterStats.textures - rgbBeforeStats.textures
		};
		if (!record.opticalEdit.rgbRefusal.refusal?.includes('RGBA base-colour image')) {
			fail(backend, `RGB-only Cutout was not refused before write: ${JSON.stringify(record.opticalEdit.rgbRefusal)}`);
		}
		if (record.opticalEdit.rgbWrite.created !== 0 || record.opticalEdit.rgbWrite.textures !== 0) {
			fail(backend, `RGB-only Cutout wrote before refusing: ${JSON.stringify(record.opticalEdit.rgbWrite)}`);
		}
		record.metrics.rgbRefusal = await capture(page, backend, 'rgb-cutout-refusal', record);
		await closeFinishEditor(page);
		await openFinishEditor(page);
		record.opticalEdit.rgbAfterClose = await readOptical(page);
		if (record.opticalEdit.rgbAfterClose.family !== 'pbr-metallic-roughness/v1') {
			fail(backend, `RGB-only Cutout left a pending family: ${JSON.stringify(record.opticalEdit.rgbAfterClose)}`);
		}
		await closeFinishEditor(page);
		await page.getByPlaceholder(/Filter places and things/).fill('');

		// Preview places: one matched capture per optical witness.
		await enterPreview(page);
		await capture(page, backend, 'preview-welcome', record);
		const views = [
			['Overall optical', 'view-overall'],
			['Authored surfaces', 'view-authored'],
			['Legacy artwork', 'view-artwork'],
			['Cutout carrier', 'view-cutout'],
			['Layout Glow wall', 'view-wall-glow'],
			['Layout Glow zero wall', 'view-wall-zero'],
			['Nominal fixture', 'view-fixture-nominal'],
			['Zero fixture', 'view-fixture-zero'],
			['Saturation fixture', 'view-fixture-saturation'],
			['Unlinked fixture', 'view-fixture-unlinked']
		];
		for (const [label, name] of views) {
			await openPlace(page, label);
			record.metrics[name] = await capture(page, backend, name, record);
		}
		await exitPreview(page);

		// Flat colour and Clay are carrier-only: the Cutout holes must stay and
		// every surface becomes a single solid treatment colour, then recover.
		for (const [treatment, name] of [
			['Flat colour', 'flat'],
			['Clay', 'clay']
		]) {
			await setTreatment(page, treatment);
			await enterPreview(page);
			// The close Cutout carrier shows whether a treatment keeps the alpha
			// silhouette and holes, rather than only recolouring a solid surface.
			await openPlace(page, 'Cutout carrier');
			record.metrics[`treatment-${name}`] = await capture(page, backend, `treatment-${name}`, record);
			await exitPreview(page);
		}
		await setTreatment(page, 'Natural');
		await enterPreview(page);
		await openPlace(page, 'Cutout carrier');
		record.metrics['treatment-natural'] = await capture(page, backend, 'treatment-natural', record);
		await exitPreview(page);

		// Uniform-only edit: emitter brightness must not reacquire materials,
		// rebuild geometry or upload textures. Calls may change because the
		// fixture glow changes.
		await selectSubject(page, 'Fixture Emitter 1');
		record.card.emitterBefore = await cardText(page);
		if (!record.card.emitterBefore.includes('Brightness | 1×')) {
			throw new Error('seed is not fresh: Fixture Emitter 1 is not at 1×; rerun seed.ts');
		}
		record.stats.beforeEmission = await stats(page);
		record.metrics.emitterBefore = await capture(page, backend, 'emitter-before', record);
		await setRange(page, 'brightness', '1');
		record.card.emitterAfter = await cardText(page);
		if (!record.card.emitterAfter.includes('Brightness | 2×')) fail(backend, 'emitter did not reach 2×');
		record.stats.afterEmission = await stats(page);
		record.metrics.emitterAfter = await capture(page, backend, 'emitter-after', record);
		const beforeMaterials = record.stats.beforeEmission.materials;
		const afterMaterials = record.stats.afterEmission.materials;
		record.retention = {
			created: afterMaterials.created - beforeMaterials.created,
			acquired: afterMaterials.acquired - beforeMaterials.acquired,
			geometry: record.stats.afterEmission.geometries - record.stats.beforeEmission.geometries,
			textures: record.stats.afterEmission.textures - record.stats.beforeEmission.textures,
			programs: record.stats.afterEmission.programs - record.stats.beforeEmission.programs,
			calls: record.stats.afterEmission.calls - record.stats.beforeEmission.calls
		};
		if (record.retention.created !== 0 || record.retention.acquired !== 0) {
			fail(backend, `uniform edit reacquired materials: ${JSON.stringify(record.retention)}`);
		}
		if (record.retention.geometry !== 0 || record.retention.textures !== 0) {
			fail(backend, `uniform edit changed geometry/texture counts: ${JSON.stringify(record.retention)}`);
		}
		if (record.retention.programs !== 0) {
			fail(backend, `uniform edit compiled a pipeline: ${JSON.stringify(record.retention)}`);
		}

		// Undo the uniform edit, then redo through a second edit and save.
		await page.getByRole('button', { name: 'Undo' }).click();
		await sleep(900);
		record.card.undo = await cardText(page);
		if (!record.card.undo.includes('Brightness | 1×')) fail(backend, `Undo did not restore 1×: ${record.card.undo}`);
		record.stats.afterUndo = await stats(page);
		record.metrics.emitterUndo = await capture(page, backend, 'emitter-undo', record);
		await setRange(page, 'brightness', '1');
		await page.locator('[data-head-save-button]').click();
		await page.waitForSelector('[data-head-save][data-save-status="saved"]', { timeout: 40_000 });
		record.card.saved = await cardText(page);

		// Cold Load: a fresh document must keep the edited uniform and render it.
		await page.reload({ waitUntil: 'domcontentloaded' });
		await waitReady(page);
		record.stats.coldLoad = await stats(page);
		await selectSubject(page, 'Fixture Emitter 1');
		record.card.coldLoad = await cardText(page);
		if (!record.card.coldLoad.includes('Brightness | 2×')) fail(backend, 'cold Load lost emitter brightness');
		record.metrics.coldLoad = await capture(page, backend, 'cold-load', record);

		// Cold Load must keep both recipe revisions and their independent/shared
		// reach, plus the Cutout threshold. The RGB-only Finish stays opaque.
		await selectSubject(page, 'Authored Glow Box');
		await openFinishEditor(page);
		record.opticalEdit.persistedNative = await readOptical(page);
		if (record.opticalEdit.persistedNative.strength !== '0.25') {
			fail(backend, `cold Load lost shared native Glow: ${JSON.stringify(record.opticalEdit.persistedNative)}`);
		}
		await closeFinishEditor(page);
		await selectWallPart(page, wallSourceId, seed.glowSurfaceKey);
		await openFinishEditor(page);
		record.opticalEdit.persistedLayout = await readOptical(page);
		if (record.opticalEdit.persistedLayout.strength !== '0.45') {
			fail(backend, `cold Load lost independent Layout Glow: ${JSON.stringify(record.opticalEdit.persistedLayout)}`);
		}
		record.metrics.glowPersisted = await capture(page, backend, 'glow-persisted', record);
		await closeFinishEditor(page);

		// The saved document: the shared Finish kept its id and sparse override on
		// a revised definition; the forked wall side and its unforked neighbour
		// both kept their assignment (the fork its Align); no definition is left
		// without a Finish, and each definition has exactly one lock.
		const document = await projectDocument(context, seed);
		const scene = document.units.scene.data;
		const resources = document.units.resources.data.resources;
		const sharedGlow = scene.materials.find((finish) => finish.id === 'finish-glow');
		const wallSide = (side) =>
			scene.surfaceFinishes.find(
				(entry) => entry.surface.kind === 'wall-side' && entry.surface.wallId === seed.wallId && entry.surface.side === side
			);
		const forkedSide = wallSide('left');
		const forkId = forkedSide?.finish.materialInstanceId;
		const fork = scene.materials.find((finish) => finish.id === forkId);
		const definitions = resources.filter((resource) => resource.kind === 'material').map((resource) => resource.id);
		const bases = new Set(scene.materials.flatMap((finish) => ('material' in finish.base ? [finish.base.material] : [])));
		const locks = document.dependencyLock.entries.filter((entry) => entry.domain === 'resource:material');
		record.opticalEdit.persistedDocument = {
			sharedGlow,
			fork,
			forkedSide,
			unforkedSide: wallSide('right'),
			definitions,
			materialLocks: locks.map((entry) => entry.subjectId)
		};
		if (sharedGlow === undefined || sharedGlow.base.material === undefined || sharedGlow.overrides?.roughness !== 0.4) {
			fail(backend, `shared Glow Finish lost its identity or override: ${JSON.stringify(sharedGlow)}`);
		}
		if (forkId === 'finish-glow' || fork === undefined || fork.overrides?.roughness !== 0.4) {
			fail(backend, `This did not fork an independent Glow Finish: ${JSON.stringify(record.opticalEdit.persistedDocument)}`);
		}
		if (JSON.stringify(forkedSide?.alignment) !== JSON.stringify(seed.glowWallAlignment)) {
			fail(backend, `forked wall side lost its Align: ${JSON.stringify(forkedSide)}`);
		}
		if (wallSide('right')?.finish.materialInstanceId !== 'finish-glow') {
			fail(backend, `unforked wall side left the shared Finish: ${JSON.stringify(wallSide('right'))}`);
		}
		if (definitions.some((id) => !bases.has(id)) || definitions.length !== locks.length || locks.some((entry) => !definitions.includes(entry.subjectId))) {
			fail(backend, `material definitions or locks were not collected: ${JSON.stringify(record.opticalEdit.persistedDocument)}`);
		}
		await selectSubject(page, 'Cutout Carrier Box');
		await openFinishEditor(page);
		record.opticalEdit.persistedCutout = await readOptical(page);
		if (record.opticalEdit.persistedCutout.cutoff !== '0.65') {
			fail(backend, `cold Load lost Cutout threshold: ${JSON.stringify(record.opticalEdit.persistedCutout)}`);
		}
		await closeFinishEditor(page);
		await selectSubject(page, 'RGB-only Panel');
		await sleep(800);
		await openFinishEditor(page);
		record.opticalEdit.persistedRgb = await readOptical(page);
		if (record.opticalEdit.persistedRgb.family !== 'pbr-metallic-roughness/v1') {
			fail(backend, `cold Load wrote an RGB-only Cutout: ${JSON.stringify(record.opticalEdit.persistedRgb)}`);
		}
		await closeFinishEditor(page);
		await page.getByPlaceholder(/Filter places and things/).fill('');
		await enterPreview(page);
		await openPlace(page, 'Nominal fixture');
		record.metrics.coldNominal = await capture(page, backend, 'cold-fixture-nominal', record);
		await exitPreview(page);

		// Old-vs-new capture comparison: same view, matched crop.
		const nominal = record.metrics['view-fixture-nominal'];
		const zero = record.metrics['view-fixture-zero'];
		const saturation = record.metrics['view-fixture-saturation'];
		const unlinked = record.metrics['view-fixture-unlinked'];
		record.optical = {
			nominalLuminance: nominal.meanLuminance,
			zeroLuminance: zero.meanLuminance,
			saturationLuminance: saturation.meanLuminance,
			unlinkedLuminance: unlinked.meanLuminance,
			nominalVsZero: +(nominal.meanLuminance - zero.meanLuminance).toFixed(4),
			saturationVsNominal: +(saturation.meanLuminance - nominal.meanLuminance).toFixed(4),
			unlinkedVsNominal: +(unlinked.meanLuminance - nominal.meanLuminance).toFixed(4),
			nominalBrightFraction: nominal.brightFraction,
			saturationBrightFraction: saturation.brightFraction
		};
		if (!(nominal.meanLuminance > zero.meanLuminance)) {
			fail(backend, `nominal fixture is not brighter than zero: ${JSON.stringify(record.optical)}`);
		}
		if (!(saturation.meanLuminance > nominal.meanLuminance)) {
			fail(backend, `saturation fixture is not brighter than nominal: ${JSON.stringify(record.optical)}`);
		}
		if (!(unlinked.meanLuminance < nominal.meanLuminance)) {
			fail(backend, `unlinked fixture emits like a linked one: ${JSON.stringify(record.optical)}`);
		}
	} catch (error) {
		fail(backend, `run aborted: ${(error.stack ?? error.message).slice(0, 1800)}`);
		await page.screenshot({ path: join(out, 'png', `${backend}-aborted.png`) }).catch(() => {});
	} finally {
		await browser.close();
	}
}

for (const seed of seeds) {
	console.log(`\n=== ${seed.backend} ===`);
	await runBackend(seed);
}

results.failures = failures;
	results.limitations.push(
		'Optical fields are edited through the existing Finish editor: authored Glow strength on one Finish shared by two native objects and both sides of a Layout wall (one side Aligned), and Cutout threshold on the carrier box. The All revision is one scene-finish-patch that moves the Finish to a revised definition; the This fork on the Aligned wall side is checked in the saved document. Align is inert on the mapless Glow recipe, so it is read back from the document rather than the captures.',
		'The linked-fixture uniform edit is exercised through the real emitter Brightness control; authored-material Glow and Layout Glow are separately edited through Optical.',
		'Insert is covered by Save to My library plus applying that saved Finish back to its own object, yielding an independent Finish and Undo back to the shared one. Detached reuse was not driven as a separate action: only the Stage canvas and the visitor Preview were opened, never a detached second Stage.',
	'Verified RGB-only Cutout refusal is captured in production: choosing Cutout on the RGB-only panel shows the RGBA carrier requirement with no material or texture write, and reopening the editor shows the accepted Metallic-Roughness Finish. Unknown-to-verified repair remains covered by representation and carrier tests.',
	'Cutout binary coverage, equal threshold and colour/depth/shadow alignment are observed from the Cutout floor and box captures; the binary threshold is not numerically probed in the browser.',
	'Flat colour and Clay are captured from the visitor Preview on the real Stage backend; their individual pixel values are not asserted, only retention of the Cutout holes and treatment change.'
);
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`\nwrote ${join(out, 'results.json')}`);
if (failures.length > 0) {
	console.error(`\n${failures.length} failure(s):\n${failures.join('\n')}`);
	process.exitCode = 1;
}

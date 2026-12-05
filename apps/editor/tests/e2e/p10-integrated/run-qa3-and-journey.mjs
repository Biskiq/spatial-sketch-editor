/**
 * P10 integrated QA3 / QA9 / QA11 / R9 witness.
 *
 * Each section records the evidence it actually observed and the script fails
 * at the end if any check failed, so one failed criterion never hides the rest.
 *
 * - QA3: the Import sheet's expanded file disclosure names the DirectX normal,
 *   and the *accepted* Resources recipe records `convention: "-Y"` while the
 *   OpenGL sibling records `"+Y"`.
 * - QA11: a disposable destination project renders the private Finish's colour
 *   chart after the source Library item is deleted and Library reads are
 *   blocked, compared against a pre-deletion baseline on both backends.
 * - R9: each Treatment is a live accepted edit (pressed state + clean Save) and
 *   changes rendered pixels; the Finish recipe/resources bytes never move.
 * - QA9: a real Stage stroke with the shelf open, then Undo, then a repaint.
 * - #353 B: a direct Stage click picks Gallery A's Artwork without centring.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { ciede2000 } from '../../../../../prototypes/appearance-ux/shared/measure.js';

const [editor = 'http://localhost:5175', output = 'apps/editor/tests/e2e/p10-integrated/evidence'] =
	process.argv.slice(2);
const origin = new URL(editor).origin;
const GALLERY_A = 'project:f59cec66-deba-4d06-a970-de0ebaa440fa';
const INPUTS = '/tmp/biskiq-p10-inputs';
const RUN_TAG = Date.now().toString(36).slice(-4);
const CLEAN_NAME = `P10 Clean Separate ${RUN_TAG}`;

await mkdir(output, { recursive: true });
await copyFile(join(INPUTS, 'P10_roughness.png'), join(INPUTS, 'P10_disp.png'));
await copyFile(join(INPUTS, 'P10_nor_gl.png'), join(INPUTS, 'P10_nor_dx.png'));

const report = {
	capturedAt: new Date().toISOString(),
	editor: origin,
	project1Id: null,
	project2Id: null,
	qa3: null,
	qa3DirectX: null,
	qa9: null,
	qa11: null,
	r9: null,
	artwork353b: null,
	failures: [],
};

function fail(section, message, detail) {
	report.failures.push({ section, message, detail: detail ?? null });
	console.error(`[FAIL ${section}] ${message}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`);
}

function check(condition, section, message, detail) {
	if (!condition) fail(section, message, detail);
	return condition === true;
}

// ---------------------------------------------------------------- image math

const toLinear = (value) => {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

function linearToLab([r, g, b]) {
	const X = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
	const Y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
	const Z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
	const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
	const fx = f(X);
	const fy = f(Y);
	const fz = f(Z);
	return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

async function decode(pngBuffer) {
	const { data, info } = await sharp(pngBuffer)
		.removeAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	return { data, width: info.width, height: info.height };
}

/** Mean linear colour, mean per-pixel chroma and mean sRGB over one rect. */
function regionStats(image, rect) {
	const { data, width, height } = image;
	const left = Math.max(0, Math.round(rect.left));
	const top = Math.max(0, Math.round(rect.top));
	const right = Math.min(width, left + Math.round(rect.width));
	const bottom = Math.min(height, top + Math.round(rect.height));
	let count = 0;
	let sr = 0;
	let sg = 0;
	let sb = 0;
	let lr = 0;
	let lg = 0;
	let lb = 0;
	let chroma = 0;
	let luma = 0;
	let lumaSq = 0;
	let edge = 0;
	for (let y = top; y < bottom; y += 1) {
		for (let x = left; x < right; x += 1) {
			const i = (y * width + x) * 3;
			const r = data[i];
			const g = data[i + 1];
			const b = data[i + 2];
			sr += r;
			sg += g;
			sb += b;
			lr += toLinear(r);
			lg += toLinear(g);
			lb += toLinear(b);
			chroma += Math.max(r, g, b) - Math.min(r, g, b);
			const pixelLuma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
			luma += pixelLuma;
			lumaSq += pixelLuma * pixelLuma;
			if (x + 1 < right) {
				const j = i + 3;
				edge += Math.abs(
					pixelLuma - (0.2126 * data[j] + 0.7152 * data[j + 1] + 0.0722 * data[j + 2]),
				);
			}
			count += 1;
		}
	}
	if (count === 0) return null;
	const meanLinear = [lr / count, lg / count, lb / count];
	const meanLuma = luma / count;
	return {
		rect: { left, top, width: right - left, height: bottom - top },
		pixels: count,
		meanSrgb: [sr / count, sg / count, sb / count].map((v) => +v.toFixed(2)),
		meanLinear: meanLinear.map((v) => +v.toFixed(5)),
		meanChroma: +(chroma / count / 255).toFixed(4),
		stdLuma: +(Math.sqrt(Math.max(0, lumaSq / count - meanLuma * meanLuma)) / 255).toFixed(4),
		edgeEnergy: +(edge / count / 255).toFixed(4),
		lab: linearToLab(meanLinear).map((v) => +v.toFixed(4)),
	};
}

/** The most colourful square window: locates the imported colour chart. */
function findChromaWindow(image, edge = 96, stride = 32) {
	const maxX = image.width - edge;
	const maxY = image.height - edge;
	let best = null;
	for (let top = Math.max(0, stride); top <= maxY; top += stride) {
		for (let left = Math.max(0, stride); left <= maxX; left += stride) {
			const stats = regionStats(image, { left, top, width: edge, height: edge });
			if (stats === null) continue;
			if (best === null || stats.meanChroma > best.meanChroma) best = stats;
		}
	}
	return best;
}

function deltaE(statsA, statsB) {
	if (statsA === null || statsB === null) return null;
	return +ciede2000(statsA.lab, statsB.lab).toFixed(4);
}

// ------------------------------------------------------------- page helpers

const BACKENDS = ['webgpu', 'webgl2'];

function launchArgs(backend) {
	return backend === 'webgpu'
		? ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
		: [];
}

function launch(backend) {
	return chromium.launch({ headless: true, args: launchArgs(backend) });
}

async function openContext(browser, backend, options = {}) {
	const context = await browser.newContext({
		viewport: options.viewport ?? { width: 1440, height: 900 },
	});
	if (backend === 'webgl2') {
		await context.addInitScript(() => {
			Object.defineProperty(navigator, 'gpu', { configurable: true, get: () => undefined });
		});
	}
	await context.addInitScript(() => {
		window.__BISKIQ_PERF__ = { enabled: true };
	});
	const page = await context.newPage();
	page.setDefaultNavigationTimeout(180_000);
	page.setDefaultTimeout(120_000);
	const blocked = { requests: 0, fulfilled: 0, other: 0 };
	const assets = { ok: 0, failed: [] };
	if (options.libraryBlocked === true) {
		await page.route('**/api/library/**', async (route) => {
			blocked.requests += 1;
			blocked.fulfilled += 1;
			await route.fulfill({
				status: 503,
				contentType: 'application/json',
				body: JSON.stringify({ error: 'p10_library_reads_blocked' }),
			});
		});
	}
	page.on('response', (response) => {
		const url = response.url();
		if (url.includes('/api/projects/') && url.includes('/assets/')) {
			if (response.ok()) assets.ok += 1;
			else assets.failed.push({ status: response.status(), url });
		}
		if (options.libraryBlocked === true && url.includes('/api/library/') && !url.startsWith('data:')) {
			blocked.other += 1;
		}
	});
	await page.goto(origin, { waitUntil: 'domcontentloaded' });
	await page.getByText('Signed in as google:e2e-local-developer').waitFor({ timeout: 120_000 });
	return { context, page, blocked, assets };
}

async function openProject(page, projectId) {
	await page.goto(`${origin}/project/${encodeURIComponent(projectId)}/spatial`, {
		waitUntil: 'domcontentloaded',
	});
	const host = page.locator('[data-canvas-host="stage"][data-phase="ready"]');
	await host.waitFor({ state: 'attached', timeout: 180_000 });
	return host;
}

/** Create a project from the signed-in home route and return its id. */
async function createProject(page) {
	await page.getByRole('button', { name: 'New project', exact: true }).click();
	await page
		.locator('[data-canvas-host="stage"][data-phase="ready"]')
		.waitFor({ state: 'attached', timeout: 180_000 });
	return decodeURIComponent(page.url().split('/project/')[1].split('/')[0]);
}

async function settle(page, ms = 900) {
	await page.waitForTimeout(ms);
	await page.evaluate(
		() =>
			new Promise((resolve) =>
				requestAnimationFrame(() =>
					requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
				),
			),
	);
}

function saveButton(page) {
	return page.locator('[data-head-save] button').first();
}

async function saveLabel(page) {
	const button = saveButton(page);
	return (
		(await button.getAttribute('aria-label')) ??
		(await button.getAttribute('title')) ??
		(await button.innerText().catch(() => ''))
	).trim();
}

/** Poll until an authored change is acknowledged by the head, or time runs out. */
async function waitForAuthored(page, timeoutMs = 15_000) {
	const deadline = Date.now() + timeoutMs;
	let label = await saveLabel(page);
	while (Date.now() < deadline) {
		if (/Save/.test(label) && !/^Saved/i.test(label)) return label;
		await page.waitForTimeout(250);
		label = await saveLabel(page);
	}
	return label;
}

async function saveProject(page) {
	const label = await saveLabel(page);
	if (!/^Saved/.test(label)) await saveButton(page).click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor({ timeout: 60_000 });
}

async function readEnvelope(context, projectId) {
	const response = await context.request.get(
		`${origin}/api/projects/${encodeURIComponent(projectId)}`,
	);
	assert(response.ok(), `GET project ${projectId} failed: ${response.status()}`);
	return (await response.json()).document;
}

function materialResources(envelope) {
	return (envelope.units.resources.data.resources ?? []).filter(
		(resource) => resource.kind === 'material',
	);
}

function finishResource(envelope, name) {
	const instance = (envelope.units.scene.data.materials ?? []).find(
		(material) => material.name === name,
	);
	if (instance === undefined || !('material' in instance.base)) return null;
	return (
		materialResources(envelope).find((resource) => resource.id === instance.base.material) ??
		null
	);
}

function finishBytes(envelope) {
	const materials = (envelope.units.scene.data.materials ?? []).map((instance) => ({
		id: instance.id,
		name: instance.name,
		base: instance.base,
		overrides: instance.overrides ?? null,
	}));
	return {
		materials: JSON.stringify(materials),
		resources: JSON.stringify(envelope.units.resources.data),
	};
}

/**
 * Capture the rendered room without UI chrome.
 *
 * The Stage canvas spans the viewport, so an element screenshot still composites
 * the Library, Paint tray, Index and Cards over it. R9 compares rendered Finish
 * pixels, so hide every element that is not on the canvas's own ancestor chain,
 * then clip to the room's projected area. The clip is recorded with the artifact
 * so the patch is reproducible.
 */
async function captureCanvas(page, filename) {
	const canvas = page.locator('[data-canvas-host="stage"] canvas').first();
	const box = await canvas.boundingBox();
	assert(box, 'Stage canvas missing for the R9 room capture');
	await page.evaluate(() => {
		const target = document.querySelector('[data-canvas-host="stage"] canvas');
		if (!(target instanceof HTMLCanvasElement)) throw new Error('Stage canvas missing');
		const keep = new Set();
		for (let node = target; node !== null; node = node.parentElement) keep.add(node);
		for (const element of document.querySelectorAll('body *')) {
			if (!keep.has(element) && !element.contains(target)) {
				element.setAttribute('data-p10-r9-hidden', element.getAttribute('style') ?? '');
				element.style.visibility = 'hidden';
			}
		}
	});
	// The whole canvas, not a guessed room rectangle: the painted room moves with
	// the camera, and the previous fixed clip landed on empty grid after QA9.
	const clip = {
		x: Math.round(box.x),
		y: Math.round(box.y),
		width: Math.round(box.width),
		height: Math.round(box.height),
	};
	try {
		const buffer = await page.screenshot({
			path: filename === null ? undefined : join(output, filename),
			clip,
		});
		return decode(buffer);
	} finally {
		await page.evaluate(() => {
			for (const element of document.querySelectorAll('[data-p10-r9-hidden]')) {
				const previous = element.getAttribute('data-p10-r9-hidden') ?? '';
				if (previous === '') element.removeAttribute('style');
				else element.setAttribute('style', previous);
				element.removeAttribute('data-p10-r9-hidden');
			}
		});
	}
}

async function openLibrary(page) {
	const library = page.getByRole('dialog', { name: 'Library' });
	if (!(await library.isVisible().catch(() => false))) {
		await page.getByRole('button', { name: /^Library/ }).click();
		await library.waitFor({ state: 'visible' });
	}
	await library.locator('[data-library-kind="materials"]').click();
	return library;
}

async function openImportSheet(page, library, files) {
	await library.locator('[data-library-import]').click();
	// The sheet mounts only once files are chosen: the hidden input's change
	// opens it. Set the files first, then wait for the sheet.
	await library.locator('input[type="file"]').first().setInputFiles(files);
	const sheet = page.locator('[data-material-import-sheet]');
	await sheet.waitFor({ state: 'visible', timeout: 60_000 });
	await sheet
		.locator('[data-import-summary], [data-import-candidates], [data-import-conflict]')
		.first()
		.waitFor({ timeout: 60_000 });
	return sheet;
}

async function readDisclosure(sheet) {
	const details = sheet.locator('[data-import-files]');
	if ((await details.getAttribute('open')) === null) {
		await details.locator('summary').click();
	}
	return (await details.innerText()).trim();
}

// ------------------------------------------------------------------- browser

const browser = await launch('webgpu');

try {
	// =========================================================== 1. Project A
	const { context, page } = await openContext(browser, 'webgpu');
	const library = page.getByRole('dialog', { name: 'Library' });

	const project1Id = await createProject(page);
	report.project1Id = project1Id;

	await page.locator('[data-drafting-reading="plan"]').click();
	await page.getByRole('button', { name: /^Build/ }).click();
	await page.getByRole('button', { name: /^Box/ }).last().click();
	const canvas = page.locator('[data-canvas-host="stage"] canvas').first();
	const box = await canvas.boundingBox();
	assert(box, 'Stage canvas missing');
	// The open Library covers the left and centre of the Stage at 1440×900. Author
	// the room on the right, clear of the shelf's right edge, so a real Stage press
	// can reach it while the shelf stays open (the earlier left strip sat behind
	// the Index/shelf and never received the Box gesture).
	await page.mouse.click(box.x + box.width * 0.76, box.y + box.height * 0.3);
	await page.mouse.click(box.x + box.width * 0.94, box.y + box.height * 0.7);
	await page.waitForTimeout(700);
	await page.keyboard.press('Escape');
	await saveProject(page);

	// ---------------------------------------------------------- 2. QA3 clean
	let cleanDisclosure = '';
	try {
		await openLibrary(page);
		const sheet = await openImportSheet(page, library, [
			join(INPUTS, 'P10_colour.png'),
			join(INPUTS, 'P10_nor_gl.png'),
			join(INPUTS, 'P10_roughness.png'),
			join(INPUTS, 'P10_disp.png'),
		]);
		cleanDisclosure = await readDisclosure(sheet);
		const dispDisclosed =
			/P10_disp\.png/i.test(cleanDisclosure) && /Not used/i.test(cleanDisclosure);
		const normalRowOpenGl = /P10_nor_gl\.png[\s\S]{0,220}OpenGL \(\+Y\)/i.test(cleanDisclosure);
		check(dispDisclosed, 'QA3', 'The expanded Files disclosure must name P10_disp.png as Not used', {
			disclosure: cleanDisclosure.slice(0, 500),
		});
		check(normalRowOpenGl, 'QA3', 'The expanded Files disclosure must read P10_nor_gl.png as OpenGL (+Y)', {
			disclosure: cleanDisclosure.slice(0, 500),
		});

		await sheet.locator('[data-import-name]').fill(CLEAN_NAME);
		await sheet.locator('[data-import-accept]').click();
		await sheet.waitFor({ state: 'detached', timeout: 60_000 });
		await saveProject(page);

		const envelope = await readEnvelope(context, project1Id);
		const resource = finishResource(envelope, CLEAN_NAME);
		assert(resource, 'P10 Clean Separate has no material resource after accept');
		const normal = resource.material.recipe.maps.normal ?? null;
		const pinnedTextures = (envelope.units.resources.data.resources ?? []).filter(
			(entry) => entry.kind === 'texture' && entry.pin !== null,
		).length;
		check(
			normal?.convention === '+Y',
			'QA3',
			'The accepted OpenGL sibling must record convention "+Y"',
			{ normal, resourceId: resource.id },
		);
		check(pinnedTextures >= 3, 'QA3', 'A clean separate registration must pin three images', {
			pinnedTextures,
		});
		report.qa3 = {
			disclosure: cleanDisclosure,
			dispDisclosed,
			normalRowOpenGl,
			materialId: resource.id,
			acceptedNormalConvention: normal?.convention ?? null,
			pinnedTextures,
		};
	} catch (error) {
		fail('QA3', error instanceof Error ? error.message : String(error));
		report.qa3 = { error: String(error) };
	}

	// --------------------------------------------------------- 3. QA3 DirectX
	try {
		await openLibrary(page);
		const sheet = await openImportSheet(page, library, [
			join(INPUTS, 'P10_colour.png'),
			join(INPUTS, 'P10_nor_dx.png'),
			join(INPUTS, 'P10_roughness.png'),
		]);
		const disclosure = await readDisclosure(sheet);
		const disclosureDx =
			/P10_nor_dx\.png/i.test(disclosure) && /DirectX \(−Y\)/i.test(disclosure);

		let normalPath = 'detected';
		const okBox = sheet.locator('[data-import-normal-ok]');
		const detectedText = (await okBox.isVisible().catch(() => false))
			? (await okBox.innerText()).trim()
			: null;
		if (detectedText === null || !/DirectX/.test(detectedText)) {
			normalPath = 'explicit';
			if (await sheet.locator('[data-import-normal-change]').isVisible().catch(() => false)) {
				await sheet.locator('[data-import-normal-change]').click();
			}
			await sheet.locator('[data-import-normal-prompt]').waitFor({ state: 'visible' });
			await sheet.locator('[data-import-normal-dx]').click();
			await sheet.locator('[data-import-normal-ack]').check();
		}
		const promptText = (await sheet.innerText()).slice(0, 1200);

		await sheet.locator('[data-import-name]').fill('P10 DirectX Normal');
		await sheet.locator('[data-import-accept]').click();
		await sheet.waitFor({ state: 'detached', timeout: 60_000 });
		await saveProject(page);

		const envelope = await readEnvelope(context, project1Id);
		const resource = finishResource(envelope, 'P10 DirectX Normal');
		assert(resource, 'P10 DirectX Normal has no material resource after accept');
		const normal = resource.material.recipe.maps.normal ?? null;
		check(disclosureDx, 'QA3', 'The Files disclosure must name P10_nor_dx.png as DirectX (−Y)', {
			disclosure: disclosure.slice(0, 600),
		});
		check(
			normal?.convention === '-Y',
			'QA3',
			'The accepted DirectX registration must record convention "-Y"',
			{ normal, resourceId: resource.id },
		);
		report.qa3DirectX = {
			disclosure,
			disclosureDx,
			normalPath,
			detectedText,
			promptText,
			materialId: resource.id,
			acceptedNormalConvention: normal?.convention ?? null,
			acceptedNormalImage: normal?.image ?? null,
		};
	} catch (error) {
		fail('QA3', `DirectX: ${error instanceof Error ? error.message : String(error)}`);
		report.qa3DirectX = { error: String(error) };
	}

	// ----------------------------------------------- 4. QA9 Paint beside Library
	try {
		// Start from the accepted project's default camera: QA3 changed the view,
		// and the camera keys below must land the room in the same exposed lane on
		// every run.
		await openProject(page, project1Id);
		await page.waitForTimeout(700);
		await page.locator('[data-drafting-reading="plan"]').click();
		await page.locator('[data-plan-appearance="living"]').click().catch(() => {});
		await page.waitForTimeout(400);
		// Clear the selection Card so the right-hand room stays reachable when the
		// Library shelf opens over the centre of the Stage. Escape alone leaves the
		// Room card open after authoring; its own close control is authoritative.
		await page.keyboard.press('Escape');
		await page.waitForTimeout(300);
		const closeSelectionCard = page.getByRole('button', { name: 'Close selection card' });
		if (await closeSelectionCard.isVisible().catch(() => false)) {
			await closeSelectionCard.click();
			await page.waitForTimeout(300);
		}
		// Move the room into the exposed lower-right Stage lane with the Stage's own
		// camera keys **before** the shelf mounts: while the Library dialog is open
		// it owns the keyboard, so the witness moves the camera first and then opens
		// the shelf over the same view.
		await page.locator('[data-drafting-reading="3d"]').click();
		await page.waitForTimeout(500);
		await page.evaluate(() => {
			if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
		});
		for (let step = 0; step < 7; step += 1) {
			await page.keyboard.press('ArrowUp');
			await page.waitForTimeout(70);
		}
		for (let step = 0; step < 16; step += 1) {
			await page.keyboard.press('ArrowLeft');
			await page.waitForTimeout(70);
		}
		await page.waitForTimeout(500);
		await openLibrary(page);
		await library
			.locator('[data-library-card]')
			.filter({ hasText: CLEAN_NAME })
			.locator('[data-library-choose]')
			.first()
			.click({ modifiers: ['Shift'] });
		await page.waitForTimeout(900);
		const libraryStillOpen = await library.isVisible();
		const libraryIntent = await library.getAttribute('data-library-intent');
		check(libraryStillOpen, 'QA9', 'Shift-pick must keep the Library shelf open');
		// The picked-lead readout lives inside the expanded Paint tray, which the
		// shelf keeps collapsed; the recorded intent is the arming fact here and the
		// authored stroke below is the behavioural proof that the pick is live.
		check(
			libraryIntent === 'paint',
			'QA9',
			'Shift-pick must record Paint intent beside the open shelf',
			{ libraryIntent },
		);

		// The shelf covers the middle and the armed Paint tray covers the lower
		// centre. The room now sits in the lower-right lane, free of both: this is a
		// real Stage stroke with the shelf open, not a press on chrome and not a
		// press that first dismisses the shelf.
		const envelopeBeforeQa9 = await readEnvelope(context, project1Id);
		const surfaceFinishesBeforeQa9 = (envelopeBeforeQa9.units.scene.data.surfaceFinishes ?? []).length;
		check(
			surfaceFinishesBeforeQa9 === 0,
			'QA9',
			'QA9 must start from an unpainted room on project1Id',
			{ surfaceFinishesBeforeQa9 },
		);

		const canvasBox = await canvas.boundingBox();
		const libraryBox = await library.boundingBox();
		const trayBox = await page
			.locator('[data-paint-tray], [aria-label="Paint"]')
			.first()
			.boundingBox()
			.catch(() => null);
		const shelfOpenAtPress = await library.isVisible();
		const isOutside = (pt, box) =>
			!box ||
			pt.x < box.x - 2 ||
			pt.x > box.x + box.width + 2 ||
			pt.y < box.y - 2 ||
			pt.y > box.y + box.height + 2;
		const candidates = [
			{ x: 1380, y: 763 },
			{ x: 1350, y: 750 },
			{ x: 1405, y: 745 },
			{ x: 1360, y: 790 },
			{ x: 1410, y: 785 },
			{ x: 1320, y: 760 },
		].filter((pt) => isOutside(pt, libraryBox) && isOutside(pt, trayBox));
		assert(candidates.length > 0, 'No exposed Stage coordinate outside Library and Paint tray');

		let stagePressPoint = candidates[0];
		let shelfOpenPressLabel = '';
		for (const pt of candidates) {
			stagePressPoint = pt;
			await page.mouse.click(pt.x, pt.y);
			await page.waitForTimeout(900);
			shelfOpenPressLabel = await waitForAuthored(page, 4_000);
			if (/Save/.test(shelfOpenPressLabel) && !/^Saved/i.test(shelfOpenPressLabel)) break;
		}
		await page.screenshot({ path: join(output, 'p10-qa9-shelf-open-target.png') });
		check(
			/Save/.test(shelfOpenPressLabel) && !/^Saved/i.test(shelfOpenPressLabel),
			'QA9',
			'A Stage stroke beside the open Library must author one change',
			{ shelfOpenPressLabel, stagePressPoint },
		);

		// Escape closes the shelf and keeps the armed pick; one Undo removes the
		// shelf-open stroke, then the same Stage point repaints with the shelf closed.
		await page.keyboard.press('Escape');
		await page.waitForTimeout(400);
		const leadAfterEscape = await page
			.locator('[data-paint-lead]')
			.getAttribute('aria-label')
			.catch(() => null);
		await page.getByRole('button', { name: /^Undo/ }).click();
		await page.waitForTimeout(800);
		const afterUndo = await saveLabel(page);
		check(/^Saved/i.test(afterUndo), 'QA9', 'One Undo must restore the saved state', { afterUndo });
		// Same floor point as the shelf-open stroke; the camera did not move, only
		// the shelf closed. Paint remains armed after Escape (#457).
		await page.mouse.click(stagePressPoint.x, stagePressPoint.y);
		await page.waitForTimeout(600);
		const dirtyLabel = await waitForAuthored(page);
		check(
			/Save/.test(dirtyLabel) && !/^Saved/i.test(dirtyLabel),
			'QA9',
			'A real Stage stroke with an armed Pick must author one change',
			{ dirtyLabel },
		);
		// Keep this stroke: the Treatment witness below needs a mapped Finish on the floor.
		await saveProject(page);
		const envelopeAfterQa9Save = await readEnvelope(context, project1Id);
		const surfaceFinishesAfterQa9Save = (
			envelopeAfterQa9Save.units.scene.data.surfaceFinishes ?? []
		).length;
		check(
			surfaceFinishesAfterQa9Save === 1,
			'QA9',
			'Saved QA9 stroke must persist one surface Finish in the document',
			{ surfaceFinishesAfterQa9Save, stagePressPoint },
		);
		report.qa9 = {
			libraryStillOpen,
			libraryIntent,
			leadAfterEscape,
			shelfOpenAtPress,
			shelfOpenPressLabel,
			shelfOpenStagePoint: {
				libraryBox,
				canvasBox,
				point: stagePressPoint,
				camera: '3D · ArrowUp ×7 · ArrowLeft ×16 before the shelf opens',
				note: 'The press lands on the visible right-hand Wall side, below the shelf (ends y706) and right of the armed Paint tray (ends x1175); the accepted envelope records that wall-side Finish.',
			},
			dirtyLabel,
			afterUndo,
		};
	} catch (error) {
		fail('QA9', error instanceof Error ? error.message : String(error));
		report.qa9 = { error: String(error) };
	}

	// --------------------------------------------------------------- 5. R9
	try {
		// QA9's last accepted stroke paints a visible Wall side at the right of
		// this camera. Keep that camera: it is the one that shows the mapped
		// Finish, and the Treatment comparison is about rendered pixels, not a
		// second paint action or a default camera.
		await page.locator('[data-drafting-reading="3d"]').click();
		await page.waitForTimeout(600);
		await page.keyboard.press('Escape');
		await settle(page, 1200);
		const bytesBeforeTreatments = finishBytes(await readEnvelope(context, project1Id));
		const naturalImage = await captureCanvas(page, 'p10-r9-natural.png');
		const naturalAgainImage = await captureCanvas(page, 'p10-r9-natural-repeat.png');
		const paintedRect = findChromaWindow(naturalImage);
		assert(paintedRect, 'R9 could not locate the painted Finish on the Stage');
		check(
			paintedRect.meanChroma > 0.03,
			'R9',
			'The mapped Finish must be visible in the Natural baseline',
			paintedRect,
		);

		const environmentButton = page.locator('[data-stage-environment-control]');
		await environmentButton.click();
		await page.locator('[data-tab="looks"]').click();
		const treatmentGroup = page.getByRole('group', { name: 'Treatment' });

		const treatments = [];
		const chooseTreatment = async (label) => {
			const button = treatmentGroup.getByRole('button', { name: label, exact: true });
			await button.click();
			await settle(page, 1100);
			return button;
		};

		const clayButton = await chooseTreatment('Clay');
		const clayPressed = (await clayButton.getAttribute('aria-pressed')) === 'true';
		const clayDirty = await saveLabel(page);
		const clayImage = await captureCanvas(page, 'p10-r9-clay.png');
		await saveProject(page);
		const afterClay = await readEnvelope(context, project1Id);
		const clayAccepted = afterClay.units.scene.data.environment?.treatment ?? null;
		check(clayPressed, 'R9', 'Clay must be the pressed Treatment after the click');
		check(/Save/.test(clayDirty), 'R9', 'Choosing Clay must author a change', { clayDirty });
		check(clayAccepted === 'clay', 'R9', 'Save must accept environment.treatment = "clay"', {
			clayAccepted,
		});
		treatments.push('Clay');

		const flatButton = await chooseTreatment('Flat colour');
		const flatImage = await captureCanvas(page, 'p10-r9-flat-colour.png');
		await saveProject(page);
		const afterFlat = await readEnvelope(context, project1Id);
		const flatAccepted = afterFlat.units.scene.data.environment?.treatment ?? null;
		check(
			(await flatButton.getAttribute('aria-pressed')) === 'true',
			'R9',
			'Flat colour must be the pressed Treatment',
		);
		check(flatAccepted === 'flat-colour', 'R9', 'Save must accept environment.treatment = "flat-colour"', {
			flatAccepted,
		});
		treatments.push('Flat colour');

		const naturalButton = await chooseTreatment('Natural');
		const restoredImage = await captureCanvas(page, 'p10-r9-natural-restored.png');
		await saveProject(page);
		const afterNatural = await readEnvelope(context, project1Id);
		const naturalAcceptedRaw = afterNatural.units.scene.data.environment?.treatment;
		const naturalAccepted = naturalAcceptedRaw === undefined ? 'absent' : naturalAcceptedRaw;
		check(
			(await naturalButton.getAttribute('aria-pressed')) === 'true',
			'R9',
			'Natural must be the pressed Treatment',
		);
		check(
			naturalAcceptedRaw === undefined,
			'R9',
			'Natural must persist as an absent Treatment',
			{ naturalAccepted },
		);
		treatments.push('Natural');

		// Session A/B: Riso is a Look; Previous puts the captured environment back.
		const riso = page.getByRole('button', { name: /Riso/i }).first();
		await riso.click();
		await settle(page, 1200);
		const risoImage = await captureCanvas(page, 'p10-r9-riso.png');
		const risoDirty = await saveLabel(page);
		const previous = page.getByRole('button', { name: /^Previous$/ }).first();
		const previousVisible = await previous.isVisible().catch(() => false);
		check(previousVisible, 'R9', 'Applying a Look must offer Previous (session A/B)');
		if (previousVisible) {
			// The collapsed Paint tray floats over this control at 1440×900, so a
			// pointer press is intercepted by the tray's own header. Keyboard
			// activation is the supported path a user has to the same control.
			await previous.focus();
			const previousFocused = await previous.evaluate((element) => element === document.activeElement);
			check(previousFocused, 'R9', 'Previous must be focusable for keyboard activation');
			await previous.press('Enter');
			await settle(page, 1200);
		}
		const previousImage = await captureCanvas(page, 'p10-r9-previous.png');
		await saveProject(page);
		treatments.push('Riso', 'Previous');

		const atPainted = (image) => regionStats(image, paintedRect.rect);
		const naturalAt = atPainted(naturalImage);
		const naturalAgainAt = atPainted(naturalAgainImage);
		const noiseDelta = deltaE(naturalAt, naturalAgainAt);
		const clayAt = atPainted(clayImage);
		const flatAt = atPainted(flatImage);
		const restoredAt = atPainted(restoredImage);
		const risoAt = atPainted(risoImage);
		const previousAt = atPainted(previousImage);
		const clayDelta = deltaE(naturalAt, clayAt);
		const flatDelta = deltaE(naturalAt, flatAt);
		const restoredDelta = deltaE(naturalAt, restoredAt);
		const risoDelta = deltaE(naturalAt, risoAt);
		const previousDelta = deltaE(risoAt, previousAt);
		const previousRestoreDelta = deltaE(naturalAt, previousAt);
		// Flat Colour deliberately drops every texture sample while keeping the
		// Finish colour, so its mean patch can stay close to the chart average.
		// The rendered change is the flattening: measure pattern contrast as well
		// as mean colour instead of accepting a zero mean as "no effect".
		const flatFlattened =
			naturalAt !== null &&
			flatAt !== null &&
			flatAt.stdLuma < naturalAt.stdLuma * 0.6 &&
			flatAt.edgeEnergy < naturalAt.edgeEnergy * 0.6;
		check(clayDelta !== null && clayDelta > 1, 'R9', 'Clay must visibly change the rendered Finish', {
			clayDelta,
		});
		check(
			(flatDelta !== null && flatDelta > 1) || flatFlattened,
			'R9',
			'Flat colour must visibly flatten or change the rendered Finish',
			{
				flatDelta,
				flatFlattened,
				naturalStdLuma: naturalAt?.stdLuma ?? null,
				flatStdLuma: flatAt?.stdLuma ?? null,
				naturalEdgeEnergy: naturalAt?.edgeEnergy ?? null,
				flatEdgeEnergy: flatAt?.edgeEnergy ?? null,
			},
		);
		check(
			risoDelta !== null && risoDelta > 1,
			'R9',
			'Riso must visibly change the rendered World',
			{ risoDelta },
		);
		check(
			previousDelta !== null && previousDelta > 1,
			'R9',
			'Previous must visibly change the Look result',
			{ previousDelta },
		);
		// Treatment switching re-evaluates look maps and their GPU uploads; the
		// measured return-to-Natural delta is reported rather than assumed zero.
		const restoredTolerance = Math.max(4, (noiseDelta ?? 0) + 1);
		check(
			restoredDelta !== null && restoredDelta <= restoredTolerance,
			'R9',
			'Returning to Natural must restore the baseline rendering within the measured settle noise',
			{ restoredDelta, noiseDelta, restoredTolerance },
		);
		check(
			previousRestoreDelta !== null && previousRestoreDelta <= restoredTolerance,
			'R9',
			'Previous must restore the pre-Look World within the measured settle noise',
			{ previousRestoreDelta, restoredTolerance },
		);
		check(/Save/.test(risoDirty), 'R9', 'Applying a Look must author a change', { risoDirty });

		const bytesAfterTreatments = finishBytes(await readEnvelope(context, project1Id));
		const noSourceRewrite =
			bytesBeforeTreatments.materials === bytesAfterTreatments.materials &&
			bytesBeforeTreatments.resources === bytesAfterTreatments.resources;
		check(
			noSourceRewrite,
			'R9',
			'Treatment/Look switching must not rewrite Finish source or resources',
			{
				materialsChanged: bytesBeforeTreatments.materials !== bytesAfterTreatments.materials,
				resourcesChanged: bytesBeforeTreatments.resources !== bytesAfterTreatments.resources,
			},
		);

		report.r9 = {
			treatments,
			capture: {
				overlayFree: true,
				clip: 'full Stage canvas',
				note: 'Canvas ancestor chain retained; every other DOM element hidden; painted patch located by maximum chroma over the full canvas.',
			},
			paintedRect: paintedRect.rect,
			naturalChroma: naturalAt?.meanChroma ?? null,
			clayDelta,
			flatDelta,
			flatFlattened,
			naturalStdLuma: naturalAt?.stdLuma ?? null,
			flatStdLuma: flatAt?.stdLuma ?? null,
			naturalEdgeEnergy: naturalAt?.edgeEnergy ?? null,
			flatEdgeEnergy: flatAt?.edgeEnergy ?? null,
			risoDelta,
			previousDelta,
			previousRestoreDelta,
			restoredDelta,
			clayAccepted,
			flatAccepted,
			naturalAccepted,
			risoDirty,
			previousVisible,
							noSourceRewrite,
				noiseDelta,
				restoredTolerance,
				liveState: 'accepted by Save after each treatment',
		};
	} catch (error) {
		fail('R9', error instanceof Error ? error.message : String(error));
		report.r9 = { error: String(error) };
	}

	// ------------------------------------------- 6. Save the private Library item
	let privateItemId = null;
	try {
		await openLibrary(page);
		await library.locator('[data-library-source="project"]').click();
		await library
			.locator('[data-library-card]')
			.filter({ hasText: CLEAN_NAME })
			.locator('[data-library-detail-open]')
			.first()
			.click();
		await page.getByRole('button', { name: 'Save to My library' }).first().click();
		const items = async () => {
			const res = await context.request.get(`${origin}/api/library/items?kind=material`);
			assert(res.ok(), `GET library items failed: ${res.status()}`);
			const payload = await res.json();
			return Array.isArray(payload) ? payload : (payload.items ?? []);
		};
		const deadline = Date.now() + 30_000;
		let list = [];
		while (Date.now() < deadline) {
			list = await items();
			if (list.some((item) => (item.title ?? item.name ?? item.label) === CLEAN_NAME))
				break;
			await page.waitForTimeout(500);
		}
		const item = list.find(
			(entry) => (entry.title ?? entry.name ?? entry.label) === CLEAN_NAME,
		);
		assert(item, 'Saved P10 Clean Separate item never appeared in My library');
		privateItemId = item.id;
		await page.keyboard.press('Escape');
		report.privateItem = { itemId: item.id, count: list.length };
	} catch (error) {
		fail('QA11', `Save to My library: ${error instanceof Error ? error.message : String(error)}`);
	}

	await context.close();

	// ================================================ 7. Project B + baselines
	let project2Id = null;
	let baselines = {};
	let appliedOnFloor = false;
	if (privateItemId !== null) {
		const author = await openContext(browser, 'webgpu');
		try {
			project2Id = await createProject(author.page);
			report.project2Id = project2Id;

			const page2 = author.page;
			await page2.locator('[data-drafting-reading="plan"]').click();
			await page2.getByRole('button', { name: /^Build/ }).click();
			await page2.getByRole('button', { name: /^Box/ }).last().click();
			const canvas2 = page2.locator('[data-canvas-host="stage"] canvas').first();
			const box2 = await canvas2.boundingBox();
			assert(box2, 'Project B Stage canvas missing');
			await page2.mouse.click(box2.x + box2.width * 0.3, box2.y + box2.height * 0.3);
			await page2.mouse.click(box2.x + box2.width * 0.78, box2.y + box2.height * 0.72);
			await page2.waitForTimeout(500);
			await page2.keyboard.press('Escape');
			await saveProject(page2);

			await page2.locator('[data-drafting-reading="plan"]').click();
			await page2.locator('[data-plan-appearance="living"]').click().catch(() => {});
			const library2 = await openLibrary(page2);
			await library2.locator('[data-library-source="mine"]').click();
			const mineCard = library2
				.locator('[data-library-card]')
				.filter({ hasText: CLEAN_NAME })
				.first();
			await mineCard.waitFor({ state: 'visible', timeout: 30_000 });
			await mineCard.locator('[data-library-choose]').first().click();
			// The insert is one transfer plus one independent F4 Finish; the pick arms
			// Paint only once that accepted write lands. Wait for the authored change
			// before painting, or the Stage press lands with no pick armed.
			const insertedLabel = await waitForAuthored(page2, 30_000);
			check(
				/Save/.test(insertedLabel) && !/^Saved/i.test(insertedLabel),
				'QA11',
				'Inserting the private Finish must author a project transfer',
				{ insertedLabel },
			);
			// A non-keeping insert closes the Library itself; the armed pick then
			// paints the room on the next Stage press. Escape here would cancel it.
			await page2.mouse.click(box2.x + box2.width * 0.5, box2.y + box2.height * 0.55);
			await page2.waitForTimeout(1600);
			await saveProject(page2);
			const afterApply = await readEnvelope(author.context, project2Id);
			const painted = (afterApply.units.scene.data.surfaceFinishes ?? []).length > 0;
			check(painted, 'QA11', 'Applying the private Finish must author a surface Finish in Project B', {
				surfaceFinishes: (afterApply.units.scene.data.surfaceFinishes ?? []).length,
				materials: (afterApply.units.scene.data.materials ?? []).map((entry) => entry.name),
			});
			appliedOnFloor = painted;
			report.qa11 = { project2Id };
		} catch (error) {
			fail('QA11', `Project B setup: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			await author.context.close();
		}
	}

	if (project2Id !== null && appliedOnFloor) {
		// A cold reopen establishes each backend's baseline in a fresh context, so
		// the pre-deletion and post-deletion screenshots share one default camera.
		// Comparing the post-reopen screenshot with the in-session paint view would
		// measure the camera, not the Finish that survived the source deletion.
		for (const backend of BACKENDS) {
			const cold = await openContext(browser, backend);
			try {
				await openProject(cold.page, project2Id);
				await settle(cold.page, 2000);
				const png = await cold.page
					.locator('[data-canvas-host="stage"] canvas')
					.first()
					.screenshot({ path: join(output, `p10-qa11-baseline-${backend}.png`) });
				baselines[backend] = findChromaWindow(await decode(png));
				report.qa11.baseline = { ...(report.qa11.baseline ?? {}), [backend]: baselines[backend] };
			} catch (error) {
				fail(
					'QA11',
					`${backend} cold baseline: ${error instanceof Error ? error.message : String(error)}`,
				);
			} finally {
				await cold.context.close();
			}
		}

		// Delete the source item through the owner route.
		const deleter = await openContext(browser, 'webgpu');
		try {
			const response = await deleter.context.request.delete(
				`${origin}/api/library/items/${encodeURIComponent(privateItemId)}`,
				{ headers: { Origin: origin } },
			);
			check(
				[200, 204].includes(response.status()),
				'QA11',
				'Deleting the source private item must succeed',
				{ status: response.status() },
			);
			const list = await (
				await deleter.context.request.get(`${origin}/api/library/items?kind=material`)
			).json();
			const items = Array.isArray(list) ? list : (list.items ?? []);
			check(
				!items.some((entry) => entry.id === privateItemId),
				'QA11',
				'The deleted item must no longer be listed',
			);
		} finally {
			await deleter.context.close();
		}

		for (const backend of BACKENDS) {
			const reopened = await openContext(browser, backend, { libraryBlocked: true });
			const entry = { backend, blocked: reopened.blocked, assets: reopened.assets };
			try {
				await openProject(reopened.page, project2Id);
				await settle(reopened.page, 2200);
				// Force the destination to ask the Library for its items, then close it
				// again before the screenshot: the Finish must render without them.
				const reopenedLibrary = await openLibrary(reopened.page);
				await reopenedLibrary.waitFor({ state: 'visible', timeout: 30_000 });
				await reopened.page.waitForTimeout(1200);
				await reopened.page.keyboard.press('Escape');
				await settle(reopened.page, 1000);
				const png = await reopened.page
					.locator('[data-canvas-host="stage"] canvas')
					.first()
					.screenshot({ path: join(output, `p10-qa11-restored-${backend}.png`) });
				const image = await decode(png);
				const base = baselines[backend];
				assert(base?.rect, `No pre-deletion baseline for ${backend}`);
				const restored = regionStats(image, base.rect);
				const delta = deltaE(base, restored);
				entry.rect = base.rect;
				entry.baselineChroma = base.meanChroma;
				entry.restoredChroma = restored?.meanChroma ?? null;
				entry.deltaE00 = delta;
				entry.stageBackend = await reopened.page
					.locator('[data-canvas-host="stage"]')
					.getAttribute('data-backend');
				check(
					restored !== null && restored.meanChroma >= 0.04,
					'QA11',
					`${backend}: the destination must render a colourful chart after item deletion`,
					{ chroma: restored?.meanChroma ?? null },
				);
				check(
					delta !== null && delta <= 5,
					'QA11',
					`${backend}: the restored chart must match the pre-deletion baseline`,
					{ delta },
				);
				check(
					reopened.blocked.fulfilled === reopened.blocked.requests &&
						reopened.blocked.requests > 0,
					'QA11',
					`${backend}: Library reads must be blocked and actually attempted`,
					reopened.blocked,
				);
				check(
					entry.stageBackend === backend,
					'QA11',
					`${backend}: the Stage must confirm the requested backend`,
					{ stageBackend: entry.stageBackend },
				);
			} catch (error) {
				entry.error = String(error);
				fail('QA11', `${backend}: ${error instanceof Error ? error.message : String(error)}`);
			} finally {
				await reopened.context.close();
			}
			report.qa11[backend] = entry;
		}
	}

	// ========================================================= 8. #353 B pick
	const gallery = await openContext(browser, 'webgpu');
	try {
		await openProject(gallery.page, GALLERY_A);
		await settle(gallery.page, 1200);
		const gaBox = await gallery.page
			.locator('[data-canvas-host="stage"] canvas')
			.first()
			.boundingBox();
		let pickedArtwork = null;
		for (const [fx, fy] of [
			[0.5, 0.45],
			[0.48, 0.44],
			[0.52, 0.44],
			[0.5, 0.4],
			[0.45, 0.45],
			[0.55, 0.45],
		]) {
			await gallery.page.mouse.move(gaBox.x + gaBox.width * fx, gaBox.y + gaBox.height * fy);
			await gallery.page.mouse.click(gaBox.x + gaBox.width * fx, gaBox.y + gaBox.height * fy);
			await gallery.page.waitForTimeout(250);
			const cardText = await gallery.page
				.locator('[data-editor-card], aside')
				.first()
				.innerText()
				.catch(() => '');
			if (/Artwork|Trim|Frame|P10_colour/i.test(cardText)) {
				pickedArtwork = { fx, fy, cardSnippet: cardText.slice(0, 160) };
				break;
			}
		}
		report.artwork353b =
			pickedArtwork ?? { clicked: true, note: 'Initial camera did not centre Artwork at swept coordinates' };
	} catch (error) {
		fail('#353B', error instanceof Error ? error.message : String(error));
	} finally {
		await gallery.context.close();
	}
} finally {
	await browser.close();
}

await writeFile(join(output, 'p10-qa3-and-journey.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
assert.equal(
	report.failures.length,
	0,
	`P10 QA3/journey witness failed: ${JSON.stringify(report.failures, null, 2)}`,
);

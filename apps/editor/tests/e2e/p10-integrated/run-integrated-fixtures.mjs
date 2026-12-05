import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

/**
 * QA10 / §7 creator journey: one qualified fixture group saved to My Objects in
 * Exhibition A, then reused in Exhibition B through the normal signed-in UI.
 *
 * The journey is the witness; nothing here writes a plan or calls a dev route.
 * Every accepted fact is read back from the API envelope, and the group's actual
 * rendering is measured as pixels on the Stage and on the detached Preview at
 * the authored View, before and after the insertion.
 *
 * Run: node apps/editor/tests/e2e/p10-integrated/run-integrated-fixtures.mjs http://localhost:5175
 */
const [
	editor = 'http://localhost:5175',
	output = 'apps/editor/tests/e2e/p10-integrated/evidence',
	only = '',
] = process.argv.slice(2);
const origin = new URL(editor).origin;
const backends = only === '' ? ['webgpu', 'webgl2'] : [only];
await mkdir(output, { recursive: true });

const report = {
	capturedAt: new Date().toISOString(),
	editor: origin,
	backends: {},
};

const sha = (buffer) => `sha256-${createHash('sha256').update(buffer).digest('hex')}`;

/** Linear-ish luminance of one 8-bit sRGB triple. */
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

async function pixelStats(buffer) {
	const { data, info } = await sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	let bright = 0;
	let saturated = 0;
	let sum = 0;
	let max = 0;
	const pixels = info.width * info.height;
	for (let i = 0; i < data.length; i += 3) {
		const y = luma(data[i], data[i + 1], data[i + 2]);
		sum += y;
		if (y > max) max = y;
		if (y > 210) bright += 1;
		if (data[i] > 244 && data[i + 1] > 244 && data[i + 2] > 244) saturated += 1;
	}
	return {
		width: info.width,
		height: info.height,
		meanLuma: +(sum / pixels).toFixed(2),
		maxLuma: +max.toFixed(2),
		brightPixels: bright,
		brightFraction: +(bright / pixels).toFixed(5),
		nearWhitePixels: saturated,
		digest: sha(buffer),
	};
}

/**
 * The scene area of a Visitor capture: the chrome above and the exploring HUD
 * below are not the rendering, and the entry card is a separate state.
 */
async function sceneArea(buffer) {
	const { width, height } = await sharp(buffer).metadata();
	assert(width && height, 'a capture must have pixel dimensions');
	return sharp(buffer)
		.extract({ left: 0, top: 64, width, height: Math.max(32, height - 64 - 240) })
		.png()
		.toBuffer();
}

/** Visible change between two same-size captures, ignoring sub-perceptual noise. */
async function diffStats(before, after) {
	const a = await sharp(before).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	const b = await sharp(after).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	assert.equal(a.info.width, b.info.width, 'comparison captures must share a width');
	assert.equal(a.info.height, b.info.height, 'comparison captures must share a height');
	let changed = 0;
	let sum = 0;
	const pixels = a.info.width * a.info.height;
	for (let i = 0; i < a.data.length; i += 3) {
		const delta = Math.max(
			Math.abs(a.data[i] - b.data[i]),
			Math.abs(a.data[i + 1] - b.data[i + 1]),
			Math.abs(a.data[i + 2] - b.data[i + 2]),
		);
		sum += delta;
		if (delta > 8) changed += 1;
	}
	return {
		changedPixels: changed,
		changedFraction: +(changed / pixels).toFixed(5),
		meanChannelDelta: +(sum / pixels).toFixed(3),
	};
}

const projectDocument = async (context, projectId) =>
	(
		await (
			await context.request.get(`${origin}/api/projects/${encodeURIComponent(projectId)}`)
		).json()
	).document;

const entitiesOf = (document) => document.units.scene.data.entities ?? [];
/**
 * The qualified fixture link a copied group must carry: its model names the
 * emitter in the same accepted Scene. Group membership itself is derived from
 * that link and the shared template, not a second persisted array.
 */
const fixtureGlowLinks = (document) => {
	const entities = entitiesOf(document);
	const ids = new Set(entities.map((entity) => entity.id));
	return entities
		.filter((entity) => entity.kind === 'model' && entity.fixtureGlow?.emitterId !== undefined)
		.map((entity) => ({
			modelId: entity.id,
			emitterId: entity.fixtureGlow.emitterId,
			resolved: ids.has(entity.fixtureGlow.emitterId),
		}));
};
const groupList = async (context) => {
	const response = await context.request.get(`${origin}/api/library/items?kind=group`);
	assert.equal(response.status(), 200, 'My Objects group list must answer');
	return (await response.json()).items;
};

/**
 * The backend name the host reports is the product's own detection. Pair it
 * with the API/device the same page can actually initialise so a WebGL2 run
 * cannot pass by silently drawing through a different path.
 */
async function rendererIdentity(page) {
	return page.evaluate(async () => {
		const canvas = document.createElement('canvas');
		const gl = canvas.getContext('webgl2');
		const debug = gl?.getExtension('WEBGL_debug_renderer_info') ?? null;
		let adapter = null;
		try {
			const gpuAdapter = await navigator.gpu?.requestAdapter();
			adapter = gpuAdapter
				? {
						vendor: gpuAdapter.info?.vendor ?? null,
						architecture: gpuAdapter.info?.architecture ?? null,
						device: gpuAdapter.info?.device ?? null,
						description: gpuAdapter.info?.description ?? null,
					}
				: null;
		} catch {
			adapter = null;
		}
		return {
			navigatorGpu: typeof navigator.gpu !== 'undefined',
			webgl2: gl
				? {
						version: gl.getParameter(gl.VERSION),
						vendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : null,
						renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
					}
				: null,
			adapter,
		};
	});
}

async function signedInPage(browser, backend, size = { width: 1440, height: 900 }) {
	const context = await browser.newContext({ viewport: size });
	if (backend === 'webgl2') {
		await context.addInitScript(() => {
			Object.defineProperty(navigator, 'gpu', { configurable: true, get: () => undefined });
		});
	}
	const page = await context.newPage();
	page.setDefaultNavigationTimeout(180_000);
	page.setDefaultTimeout(120_000);
	await page.goto(origin, { waitUntil: 'domcontentloaded' });
	await page.getByText('Signed in as google:e2e-local-developer').waitFor();
	return { context, page };
}

async function newProject(page) {
	await page.goto(origin, { waitUntil: 'domcontentloaded' });
	const create = page.getByRole('button', { name: 'New project', exact: true });
	await create.waitFor({ state: 'visible', timeout: 90_000 });
	await create.click();
	await page.waitForURL(/\/project\//, { timeout: 180_000 });
	await page
		.locator('[data-canvas-host="stage"][data-phase="ready"]')
		.waitFor({ state: 'attached', timeout: 180_000 });
	return decodeURIComponent(page.url().split('/project/')[1].split('/')[0]);
}

async function openProject(page, projectId) {
	await page.goto(`${origin}/project/${encodeURIComponent(projectId)}/spatial`, {
		waitUntil: 'domcontentloaded',
	});
	await page
		.locator('[data-canvas-host="stage"][data-phase="ready"]')
		.waitFor({ state: 'attached', timeout: 180_000 });
}

async function save(page) {
	const button = page.locator('[data-head-save] button').first();
	await button.waitFor({ state: 'visible' });
	if ((await button.getAttribute('aria-disabled')) === 'true') return false;
	await button.click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor({ timeout: 60_000 });
	return true;
}

async function drawRoom(page) {
	await page.locator('[data-drafting-reading="plan"]').click();
	await page.getByRole('button', { name: /^Build/ }).click();
	await page.getByRole('button', { name: /^Box/ }).last().click();
	const canvas = page.locator('[data-canvas-host="stage"] canvas').first();
	const box = await canvas.boundingBox();
	assert(box, 'Stage canvas missing');
	await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.35);
	await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.65);
	await page.waitForTimeout(500);
	await page.keyboard.press('Escape');
	await page.locator('[data-drafting-reading="3d"]').click();
	await page.waitForTimeout(900);
	return box;
}

/** Arm the qualified ceiling fixture from the normal Lights shelf. */
async function armCeilingFixture(page, box) {
	await page.getByRole('button', { name: /^Library/ }).click();
	const library = page.getByRole('dialog', { name: 'Library' });
	await library.waitFor({ state: 'visible' });
	await library.getByRole('button', { name: /^Lights/ }).click();
	await page.waitForTimeout(300);
	await library.getByRole('button', { name: /Modern Ceiling Lamp 01/ }).first().click();
	await page.waitForTimeout(400);
	const close = library.getByRole('button', { name: 'Close Library' }).last();
	if (await close.isVisible().catch(() => false)) await close.click();
	await page.waitForTimeout(400);
	const placing = page.getByText(/Placing Modern Ceiling Lamp 01: click where it hangs/);
	assert(await placing.isVisible().catch(() => false), 'fixture arm must enter its place task');
	return { box };
}

/**
 * A Stage point the creator can actually press: the Objects instrument floats
 * over the canvas, so a synthetic centre click lands on the panel instead of
 * the floor. Return the uncovered canvas point nearest the wanted fraction.
 */
async function freeStagePoints(page, fx = 0.5, fy = 0.5) {
	const points = await page.evaluate(
		({ fx, fy }) => {
			const canvas = document.querySelector('[data-canvas-host="stage"] canvas');
			if (!canvas) return [];
			const rect = canvas.getBoundingClientRect();
			const target = { x: rect.left + rect.width * fx, y: rect.top + rect.height * fy };
			const found = [];
			for (let y = rect.top + 6; y < rect.bottom - 6; y += 22) {
				for (let x = rect.left + 6; x < rect.right - 6; x += 22) {
					if (document.elementFromPoint(x, y) !== canvas) continue;
					found.push({ x: Math.round(x), y: Math.round(y) });
				}
			}
			// Nearest to the wanted fraction first, then row-major order.
			const distance = (point) => (point.x - target.x) ** 2 + (point.y - target.y) ** 2;
			const nearest = [...found].sort((a, b) => distance(a) - distance(b));
			return [...nearest.slice(0, 4), ...found.slice(0, 6)].filter(
				(point, index, list) =>
					list.findIndex((entry) => entry.x === point.x && entry.y === point.y) === index,
			);
		},
		{ fx, fy },
	);
	assert(points.length > 0, 'the Stage must offer an uncovered point for the creator press');
	return points;
}

/**
 * A capture only counts once the surface has stopped changing: two consecutive
 * frames with the same digest are the settled image the creator sees.
 */
async function settledShot(locator, attempts = 24) {
	// A Visitor surface draws a first frame before its assets and camera settle,
	// and that frame can be stable while it is still a placeholder. Require an
	// uninterrupted stable run after the surface has had time to load.
	const started = Date.now();
	let previous = null;
	let stable = 0;
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		await locator.page().waitForTimeout(900);
		const shot = await locator.screenshot();
		if (previous !== null && sha(shot) === sha(previous)) stable += 1;
		else stable = 0;
		previous = shot;
		if (stable >= 2 && Date.now() - started > 5_000) return shot;
	}
	assert(previous, 'the surface must produce at least one frame');
	return previous;
}

async function stageShot(page) {
	return settledShot(page.locator('[data-canvas-host="stage"] canvas').first());
}

async function openPreview(page) {
	const preview = page.getByRole('button', { name: 'Preview', exact: true });
	await preview.waitFor({ state: 'visible' });
	assert.notEqual(
		await preview.getAttribute('aria-disabled'),
		'true',
		'Preview requires an authored Experience (Capture a View first)',
	);
	await preview.click();
	const host = page.locator('[data-canvas-host="preview"][data-phase="ready"]');
	await host.waitFor({ state: 'attached', timeout: 120_000 });
	await page.waitForTimeout(1500);
	// A World with Places opens on its entry card; free exploration is what a
	// settled visitor reading of the same View looks like. Dismiss it when present
	// so both captures describe the same state.
	const explore = page.getByRole('button', { name: /Explore freely/i });
	if (await explore.isVisible().catch(() => false)) {
		await explore.click();
		await page.waitForTimeout(1200);
	}
	return {
		backend: await host.getAttribute('data-backend'),
		screenshot: await settledShot(page.locator('[data-canvas-host="preview"] canvas').first()),
		stageMarks: await page.getByRole('application', { name: 'Spatial stage' }).count(),
	};
}

async function exitPreview(page) {
	const exit = page.getByRole('button', { name: /Back to the editor|Exit preview|Close preview/i });
	if (await exit.first().isVisible().catch(() => false)) {
		await exit.first().click();
	} else {
		await page.keyboard.press('Escape');
	}
	await page.waitForTimeout(900);
}

for (const backend of backends) {
	const browser = await chromium.launch({
		headless: true,
		args:
			backend === 'webgpu'
				? ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
				: [],
	});
	const result = { backend };
	try {
		// ── Exhibition A: place, refuse, Undo, repeat, duplicate, save the group ──
		const { context, page } = await signedInPage(browser, backend);
		const projectAId = await newProject(page);
		assert.equal(
			await page.locator('[data-canvas-host="stage"]').getAttribute('data-backend'),
			backend,
		);
		result.renderer = await rendererIdentity(page);
		const box = await drawRoom(page);
		await save(page);
		result.projectAId = projectAId;

		const beforeGroups = (await groupList(context)).map((item) => item.id);
		await armCeilingFixture(page, box);

		// An unsupported contact must leave the accepted Scene untouched.
		await page.mouse.click(box.x + box.width * 0.1, box.y + box.height * 0.9);
		await page.waitForTimeout(1500);
		const refusalStatus = (
			await page.locator('[role="status"]').allInnerTexts()
		)
			.map((text) => text.replace(/\s+/g, ' ').trim())
			.filter((text) => text.length > 0);
		assert.equal(
			await page.locator('[data-head-save][data-unsaved]').count(),
			0,
			`unsupported contact must not mark the project changed (status: ${refusalStatus.join(' | ')})`,
		);
		const afterRefusal = await projectDocument(context, projectAId);
		assert.equal(entitiesOf(afterRefusal).length, 0, 'unsupported contact must write no entity');
		result.unsupportedContact = {
			statusDuringRefusal: refusalStatus.slice(0, 6),
			entities: 0,
			saveClean: true,
		};

		// Place on the Room lid.
		await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
		await page.waitForTimeout(1800);
		await page.getByText(/Group · 2 items/).first().waitFor({ timeout: 20_000 });
		await save(page);
		const placed = await projectDocument(context, projectAId);
		assert.equal(entitiesOf(placed).length, 2, 'one group placement writes exactly two entities');
		result.placement = {
			entities: entitiesOf(placed).length,
			fixtureGlowLinks: fixtureGlowLinks(placed),
			entityIds: entitiesOf(placed).map((entity) => entity.id),
		};
		assert.equal(result.placement.fixtureGlowLinks.length, 1);
		assert.equal(result.placement.fixtureGlowLinks[0].resolved, true);

		// Exactly one Undo restores the pre-placement accepted state.
		await page.getByRole('button', { name: /^Undo/ }).click();
		await page.waitForTimeout(900);
		await save(page);
		const undone = await projectDocument(context, projectAId);
		assert.equal(entitiesOf(undone).length, 0, 'one Undo must remove the whole placement');
		assert.equal(
			await page.getByText(/Group · 2 items/).count(),
			0,
			'one Undo must retire the group Card',
		);
		result.undo = { entities: 0, cardRetired: true };

		// Repeat the placement, then duplicate the group.
		await armCeilingFixture(page, box);
		await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
		await page.waitForTimeout(1800);
		await page.getByText(/Group · 2 items/).first().waitFor({ timeout: 20_000 });
		await save(page);
		const replaced = await projectDocument(context, projectAId);
		assert.equal(entitiesOf(replaced).length, 2, 'repeat placement writes two entities');

		const duplicate = page.getByRole('button', { name: /^Duplicate$/ }).first();
		await duplicate.waitFor({ state: 'visible', timeout: 20_000 });
		await duplicate.click();
		await page.waitForTimeout(1500);
		await save(page);
		const duplicated = await projectDocument(context, projectAId);
		assert.equal(entitiesOf(duplicated).length, 4, 'Group Duplicate writes two more entities');
		result.duplicate = {
			entities: entitiesOf(duplicated).length,
			fixtureGlowLinks: fixtureGlowLinks(duplicated),
		};
		assert.equal(
			result.duplicate.fixtureGlowLinks.length,
			2,
			'the duplicated group owns its own emitter link',
		);
		assert(
			result.duplicate.fixtureGlowLinks.every((link) => link.resolved),
			'each copied group resolves its own emitter',
		);

		// Save to My Objects through the group Card's own row.
		const saveToObjects = page.locator('[data-group-save-button]').first();
		await saveToObjects.waitFor({ state: 'visible', timeout: 20_000 });
		assert(await saveToObjects.isEnabled(), 'the qualified group must be saveable');
		await saveToObjects.click();
		const notice = page.locator('[data-group-save-notice]');
		await notice.waitFor({ state: 'visible', timeout: 30_000 });
		result.myObjectsNotice = (await notice.innerText()).trim();
		const afterGroups = await groupList(context);
		const created = afterGroups.filter((item) => !beforeGroups.includes(item.id));
		assert.equal(created.length, 1, `exactly one new My Objects group, got ${created.length}`);
		const savedItem = created[0];
		assert.equal(savedItem.kind, 'group');
		assert.equal(savedItem.formatVersion, 2, 'a newly saved group writes the v2 payload');
		assert(/Modern Ceiling Lamp 01/.test(savedItem.name));
		result.myObjectsItem = savedItem;
		const digestA = sha(JSON.stringify(duplicated));
		result.projectADigestAfterSave = digestA;

		// ── Exhibition B: author a View, measure the empty room, insert the copy ──
		const projectBId = await newProject(page);
		result.projectBId = projectBId;
		await drawRoom(page);
		await save(page);

		// The authored View is the one pose every later capture uses.
		await page.getByRole('button', { name: 'Experience', exact: true }).click();
		await page.waitForTimeout(1000);
		await page.getByRole('button', { name: 'Capture', exact: true }).first().click();
		await page.waitForTimeout(2000);
		await save(page);
		await page.getByRole('button', { name: 'World', exact: true }).click();
		await page.waitForTimeout(800);

		const baselinePreview = await openPreview(page);
		assert.equal(baselinePreview.backend, backend, 'detached Preview must report the backend');
		result.inSessionPreview = {
			backend: baselinePreview.backend,
			stageMarks: baselinePreview.stageMarks,
		};
		await exitPreview(page);
		const baselineStage = await stageShot(page);

		// Insert the saved group from Library › Objects › My objects.
		await page.getByRole('button', { name: /^Library/ }).click();
		const library = page.getByRole('dialog', { name: 'Library' });
		await library.waitFor({ state: 'visible' });
		await library.getByRole('button', { name: /^Objects/ }).click();
		await library.locator('[data-library-show-my-objects]').click();
		await page.waitForTimeout(1500);
		const tile = page.locator(`[data-my-objects-group="${savedItem.id}"]`);
		await tile.waitFor({ state: 'attached', timeout: 30_000 });
		assert.equal(
			await page.locator('[data-my-objects-group-place]').count() > 0,
			true,
			'My Objects must offer Place copy for a current v2 group',
		);
		await tile.locator('[data-my-objects-group-place]').click();
		await page.getByText(/is ready: click the floor to place an editable copy/).waitFor({
			timeout: 30_000,
		});
		const floorPoints = await freeStagePoints(page);
		let floorPoint = null;
		for (const point of floorPoints) {
			await page.mouse.move(point.x, point.y, { steps: 6 });
			await page.waitForTimeout(700);
			await page.mouse.click(point.x, point.y);
			await page.waitForTimeout(1600);
			if ((await page.getByText(/Group · 2 items/).count()) > 0) {
				floorPoint = point;
				break;
			}
		}
		assert(floorPoint, `no uncovered Stage press placed the saved group: ${JSON.stringify(floorPoints)}`);
		await save(page);

		const insertedB = await projectDocument(context, projectBId);
		assert.equal(entitiesOf(insertedB).length, 2, 'the reused group inserts two entities');
		const insertedIds = entitiesOf(insertedB).map((entity) => entity.id);
		assert.equal(
			insertedIds.some((id) => result.placement.entityIds.includes(id)),
			false,
			'the reused copy allocates new entity ids',
		);
		const insertLinks = fixtureGlowLinks(insertedB);
		assert.equal(insertLinks.length, 1, 'the inserted copy is one qualified fixture group');
		assert(insertLinks.every((link) => link.resolved), 'the copy resolves its own emitter');
		assert.equal(
			insertLinks.some((link) =>
				result.placement.fixtureGlowLinks.some(
					(source) =>
						source.modelId === link.modelId || source.emitterId === link.emitterId,
				),
			),
			false,
			'the reused copy is independent of the source group',
		);
		result.insert = {
			entities: entitiesOf(insertedB).length,
			entityIds: insertedIds,
			fixtureGlowLinks: insertLinks,
			stagePoint: floorPoint,
			positions: entitiesOf(insertedB).map((entity) => ({ id: entity.id, position: entity.position })),
		};
		// The instrument floats over the canvas; retire it after the write so the
		// Stage and Preview captures are unobstructed.
		const instrumentClose = page.getByRole('button', { name: /^Close Objects/ });
		if (await instrumentClose.isVisible().catch(() => false)) {
			await instrumentClose.click();
			await page.waitForTimeout(900);
		}

		const afterInsertStage = await stageShot(page);
		const stageBackendAfterInsert = await page
			.locator('[data-canvas-host="stage"]')
			.getAttribute('data-backend');
		const afterInsertPreview = await openPreview(page);
		assert.equal(afterInsertPreview.backend, backend);
		assert.equal(afterInsertPreview.stageMarks, 0, 'detached Preview carries no Stage marks');
		await exitPreview(page);

		const previewBeforeScene = await sceneArea(baselinePreview.screenshot);
		const previewAfterScene = await sceneArea(afterInsertPreview.screenshot);
		result.render = {
			stageBackend: stageBackendAfterInsert,
			previewBackend: baselinePreview.backend,
			previewAfterInsertBackend: afterInsertPreview.backend,
			stageBaseline: await pixelStats(baselineStage),
			stageAfterInsert: await pixelStats(afterInsertStage),
			previewBaseline: await pixelStats(baselinePreview.screenshot),
			previewAfterInsert: await pixelStats(afterInsertPreview.screenshot),
			previewSceneBaseline: await pixelStats(previewBeforeScene),
			previewSceneAfterInsert: await pixelStats(previewAfterScene),
			previewDiff: await diffStats(previewBeforeScene, previewAfterScene),
		};
		// The one camera that cannot drift: the authored View on the detached Preview.
		console.log('render', backend, JSON.stringify(result.render));
		assert(
			result.render.previewDiff.changedFraction > 0.001,
			`the reused group must visibly change the authored View: ${JSON.stringify(result.render.previewDiff)}`,
		);
		result.render.claim =
			'the reused group visibly changes the authored View at one fixed camera; the fixture link and its "Group · 2 items" Card prove the body is in the accepted Scene, and the diffuse change alone cannot separate body from light contribution';
		result.render.luminanceEffect = {
			meanLumaDeltaGain: +(
				result.render.previewAfterInsert.meanLuma - result.render.previewBaseline.meanLuma
			).toFixed(2),
			brightPixelDelta:
				result.render.previewAfterInsert.brightPixels -
				result.render.previewBaseline.brightPixels,
		};
		await writeFile(
			join(output, `p10-fixtures-${backend}-preview-before.png`),
			baselinePreview.screenshot,
		);
		await writeFile(
			join(output, `p10-fixtures-${backend}-preview-after.png`),
			afterInsertPreview.screenshot,
		);
		await writeFile(join(output, `p10-fixtures-${backend}-stage-after.png`), afterInsertStage);

		// B's own edit: duplicate the copy and save. A must stay exactly as accepted.
		const duplicateB = page.getByRole('button', { name: /^Duplicate$/ }).first();
		await duplicateB.waitFor({ state: 'visible', timeout: 20_000 });
		await duplicateB.click();
		await page.waitForTimeout(1500);
		await save(page);
		const editedB = await projectDocument(context, projectBId);
		assert.equal(entitiesOf(editedB).length, 4, 'B may edit its own copy');
		const finalA = await projectDocument(context, projectAId);
		assert.equal(
			sha(JSON.stringify(finalA)),
			digestA,
			`editing B must not touch A's accepted source (A entities ${entitiesOf(finalA).length})`,
		);
		result.independence = {
			bEntities: entitiesOf(editedB).length,
			aDigestBefore: digestA,
			aDigestAfter: sha(JSON.stringify(finalA)),
			aUnchanged: true,
		};

		await context.close();

		// ── Cold reopen of Exhibition B ──
		const cold = await signedInPage(browser, backend);
		await openProject(cold.page, projectBId);
		const stageBackend = await cold.page
			.locator('[data-canvas-host="stage"]')
			.getAttribute('data-backend');
		assert.equal(stageBackend, backend, 'cold reopen must report the intended backend');
		const coldDoc = await projectDocument(cold.context, projectBId);
		assert.equal(entitiesOf(coldDoc).length, 4, 'the accepted pins, geometry and copy survive');
		const coldStage = await stageShot(cold.page);
		result.coldReopen = {
			backend: stageBackend,
			entities: entitiesOf(coldDoc).length,
			stage: await pixelStats(coldStage),
		};
		assert(
			result.coldReopen.stage.brightPixels > 0,
			'the cold-reopened Stage must draw the exhibition',
		);

		// Group drill/edit still resolves from the accepted copy.
		await cold.page.getByRole('button', { name: /Modern Ceiling Lamp 01 Emitter/ }).first().click();
		await cold.page.waitForTimeout(900);
		const memberCard = await cold.page.locator('body').innerText();
		assert(
			/Light · in Modern Ceiling Lamp 01/.test(memberCard),
			'a group member must open its own Light Card after cold reopen',
		);
		await cold.page.keyboard.press('Escape');
		await cold.page.waitForTimeout(500);
		result.groupDrill = { memberCardOpened: true };

		const coldPreview = await openPreview(cold.page);
		assert.equal(coldPreview.backend, backend, 'cold Preview must report the intended backend');
		assert.equal(coldPreview.stageMarks, 0);
		result.coldReopen.preview = {
			backend: coldPreview.backend,
			stageMarks: coldPreview.stageMarks,
			pixels: await pixelStats(coldPreview.screenshot),
		};
		assert(
			result.coldReopen.preview.pixels.brightPixels > 10_000 &&
				result.coldReopen.preview.pixels.maxLuma > 60,
			'the cold Preview must render the exhibition, not a blank or placeholder frame',
		);
		await writeFile(
			join(output, `p10-fixtures-${backend}-cold-preview.png`),
			coldPreview.screenshot,
		);
		await writeFile(join(output, `p10-fixtures-${backend}-cold-stage.png`), coldStage);
		await cold.context.close();

		report.backends[backend] = result;
	} finally {
		await browser.close();
	}
}

await writeFile(join(output, 'p10-integrated-fixtures.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));

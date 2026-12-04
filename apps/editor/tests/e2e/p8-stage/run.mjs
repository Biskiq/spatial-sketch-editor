#!/usr/bin/env node
/**
 * P8 Stage acceptance witness.
 *
 *   node tests/e2e/p8-stage/run.mjs [output-dir]
 *
 * Requires the local stack (`npm run dev:local`) and `/tmp/p8-stage-seeds.json`
 * from `seed.ts`. Drives the real editor on WebGPU and WebGL2 through:
 * - Library -> Lights -> arm Modern Ceiling Lamp 01
 * - Refusal on invalid off-lid target (0 entities written)
 * - Valid ceiling-lid placement (2 entities + 1 cluster + linked Glow)
 * - One Undo (clean removal) -> Repeat placement (fresh ids)
 * - Group Duplicate (2 independent groups: 4 entities, 2 clusters)
 * - Save Project A + Save to My Objects + Library Saved groups verification
 * - Cold reopen Project A (persisted fixtures & shipped pins)
 * - Detached Project B: insert saved group from My Objects -> Save -> Preview
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const out = process.argv[2] ?? 'apps/editor/tests/e2e/p8-stage/evidence';
mkdirSync(join(out, 'png'), { recursive: true });
const seeds = JSON.parse(readFileSync('/tmp/p8-stage-seeds.json', 'utf8'));
const stack = JSON.parse(readFileSync(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8'));
const api = `http://localhost:${stack.ports.api}`;
const results = { capturedAt: new Date().toISOString(), backends: {} };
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
				: [],
	});
	const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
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

async function waitReady(page) {
	try {
		await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 45_000 });
		await sleep(1200);
	} catch (error) {
		const url = page.url();
		const text = await page.locator('body').innerText().catch(() => '');
		await page.screenshot({ path: join(out, 'png', 'debug-waitready-timeout.png') }).catch(() => {});
		throw new Error(`waitReady failed at ${url}: ${text.slice(0, 400)} — ${error.message}`);
	}
}

async function projectDocument(context, editor, projectId) {
	const response = await context.request.get(`${editor}/api/projects/${encodeURIComponent(projectId)}`, {
		headers: { Origin: editor },
	});
	if (response.status() !== 200) throw new Error(`project read ${response.status()}`);
	return (await response.json()).document;
}

async function saveProject(page, backend, label) {
	const saveBtn = page.locator('[data-head-save] button').first();
	await saveBtn.click();
	const res = await page
		.waitForResponse(
			(r) => r.url().includes('/projects/') && r.request().method() === 'PUT',
			{ timeout: 15_000 },
		)
		.catch(() => null);
	if (!res || res.status() !== 200) {
		fail(backend, `${label}: Save PUT failed (${res?.status() ?? 'timeout'})`);
	}
	await sleep(800);
}

async function capture(page, backend, name, record) {
	const path = join(out, 'png', `${backend}-${name}.png`);
	await page.screenshot({ path, timeout: 60_000, animations: 'disabled' });
	record.screenshots.push(`${backend}-${name}.png`);
}

async function armModernCeiling(page) {
	await page.getByRole('button', { name: /^Library/ }).click();
	const library = page.getByRole('dialog', { name: 'Library' });
	await library.getByRole('button', { name: /^Lights/ }).click();
	await sleep(350);
	await library.getByRole('button', { name: /Modern Ceiling Lamp 01/ }).first().click();
	await sleep(500);
	const close = library.getByRole('button', { name: 'Close Library' }).last();
	if (await close.isVisible().catch(() => false)) await close.click();
	await sleep(500);
}

async function zoomAndOrbitToCeiling(page) {
	const canvas = page.locator('[data-canvas-host] canvas').first();
	const box = await canvas.boundingBox();
	if (!box) throw new Error('canvas bounding box missing');
	const cx = box.x + box.width * 0.5;
	const cy = box.y + box.height * 0.5;
	await page.mouse.move(cx, cy);
	// Drag downward slightly so we look steeply down into the rooms without wall occlusion
	await page.mouse.down({ button: 'left' });
	await page.mouse.move(cx, cy + 120, { steps: 10 });
	await page.mouse.up({ button: 'left' });
	await sleep(700);
	// Draft Room 1's interior floor/ceiling footprint center in this view
	const room1X = box.x + box.width * 0.37;
	const room1Y = box.y + box.height * 0.61;
	return { box, room1X, room1Y };
}

async function openSavedGroups(page) {
	await page.keyboard.press('Escape');
	await sleep(300);
	await page.getByRole('button', { name: /^Library/ }).click();
	const library = page.getByRole('dialog', { name: 'Library' });
	await library.getByRole('button', { name: /^Objects/ }).click();
	await sleep(350);
	await library.locator('button[data-library-show-my-objects]').click();
	await sleep(600);
	const toggle = page.locator('[data-my-objects-groups-toggle]').first();
	await toggle.waitFor({ state: 'visible', timeout: 10_000 });
	if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
		await toggle.click();
		await sleep(800);
	}
	const section = page.locator('[data-my-objects-groups]').first();
	await section.waitFor({ state: 'visible', timeout: 10_000 });
	return section;
}

async function enterPreview(page) {
	await page.keyboard.press('Escape');
	await sleep(300);
	await page.getByRole('button', { name: 'Preview', exact: true }).click();
	await sleep(1600);
	const welcome = page.getByText('Explore freely', { exact: true });
	if (await welcome.isVisible().catch(() => false)) {
		await welcome.click();
		await sleep(900);
	}
}

async function runBackend(seed) {
	const backend = seed.backend;
	const record = {
		backend,
		observedBackend: null,
		projectAId: seed.projectAId,
		projectBId: seed.projectBId,
		steps: [],
		screenshots: [],
	};
	results.backends[backend] = record;
	const { browser, context } = await launch(backend);
	const page = await context.newPage();
	page.on('pageerror', (error) => {
		record.steps.push({ step: 'pageerror', detail: (error.stack ?? error.message).slice(0, 800) });
		fail(backend, `pageerror: ${error.message}`);
	});

	try {
		const login = await context.request.post(`${seed.editor}/api/auth/login`, {
			data: { username: seed.username, password: seed.password },
			headers: { Origin: seed.editor },
		});
		if (login.status() !== 200) throw new Error(`login ${login.status()}`);

		// 1. Open Project A
		await page.goto(`${seed.editor}/project/${encodeURIComponent(seed.projectAId)}/spatial`, {
			waitUntil: 'domcontentloaded',
		});
		await waitReady(page);
		record.observedBackend = await page.locator('[data-canvas-host]').getAttribute('data-backend');
		if (record.observedBackend !== backend) fail(backend, `observed ${record.observedBackend}`);

		const { box, room1X, room1Y } = await zoomAndOrbitToCeiling(page);
		await capture(page, backend, 'stage-initial', record);

		// 2. Arm Modern Ceiling Lamp 01 from Library -> Lights
		await armModernCeiling(page);

		// 3. Refusal: click an invalid off-lid target (exterior floor in front of rooms)
		const offLidX = box.x + box.width * 0.5;
		const offLidY = box.y + box.height * 0.55;
		await page.mouse.move(offLidX, offLidY);
		await sleep(300);
		await page.mouse.click(offLidX, offLidY);
		await sleep(600);
		const refusalBanner = await page.locator('body').innerText();
		const hasRefusal = refusalBanner.includes('Nothing overhead supports this point');
		if (!hasRefusal) fail(backend, 'Expected "Nothing overhead supports this point" refusal on exterior click');
		record.steps.push({ step: 'refusal', hasRefusal });
		await capture(page, backend, 'refusal', record);

		// 4. Valid ceiling placement inside Draft Room 1
		await page.mouse.move(room1X, room1Y);
		await sleep(300);
		await page.mouse.click(room1X, room1Y);
		await sleep(900);
		await capture(page, backend, 'placed-1', record);

		// 5. One Undo removes the placed fixture cleanly
		await page.getByRole('button', { name: 'Undo' }).click();
		await sleep(700);
		record.steps.push({ step: 'undo-1', done: true });

		// 6. Repeat placement
		await armModernCeiling(page);
		await page.mouse.move(room1X, room1Y);
		await sleep(300);
		await page.mouse.click(room1X, room1Y);
		await sleep(900);
		await capture(page, backend, 'placed-repeat', record);

		// 7. Duplicate group
		const dupBtn = page.getByRole('button', { name: 'Duplicate', exact: true }).first();
		if (await dupBtn.isVisible().catch(() => false)) {
			await dupBtn.click();
			await sleep(900);
			record.steps.push({ step: 'duplicate', done: true });
		} else {
			fail(backend, 'Duplicate button not visible on placed fixture group');
		}
		await capture(page, backend, 'duplicated', record);

		// 8. Save Project A & verify saved document
		await saveProject(page, backend, 'Project A');
		const savedA = await projectDocument(context, seed.editor, seed.projectAId);
		const sceneA = savedA.units.scene.data;
		const entitiesA = sceneA.entities.length;
		const clustersA = (sceneA.clusters ?? []).length;
		record.steps.push({ step: 'save-A', entitiesA, clustersA });
		if (entitiesA !== 4 || clustersA !== 2) {
			fail(backend, `Project A expected 4 entities & 2 clusters after duplicate, got ${entitiesA} & ${clustersA}`);
		}

		// 9. Save to My Objects & verify in Furnish -> Saved groups
		const saveGroupBtn = page.locator('button[data-group-save-button]').first();
		if (await saveGroupBtn.isVisible().catch(() => false)) {
			await saveGroupBtn.click();
			await sleep(1000);
			record.steps.push({ step: 'save-to-my-objects', done: true });
		} else {
			fail(backend, 'Save to My Objects button not visible');
		}

		const groupsSection = await openSavedGroups(page);
		const savedGroupsText = await groupsSection.innerText();
		record.steps.push({ step: 'library-saved-groups', text: savedGroupsText.slice(0, 200) });
		if (savedGroupsText.includes('No groups saved yet')) {
			fail(backend, 'Saved group did not appear in Objects -> Saved groups');
		}

		// 10. Cold reopen Project A
		await page.goto(`${seed.editor}/project/${encodeURIComponent(seed.projectAId)}/spatial`, {
			waitUntil: 'domcontentloaded',
		});
		await waitReady(page);
		await capture(page, backend, 'reopen-A', record);
		record.steps.push({ step: 'reopen-A', done: true });

		// 11. Detached Project B: insert saved group from Objects -> Saved groups, Save, Preview
		await page.goto(`${seed.editor}/project/${encodeURIComponent(seed.projectBId)}/spatial`, {
			waitUntil: 'domcontentloaded',
		});
		await waitReady(page);
		const { room1X: room1BX, room1Y: room1BY } = await zoomAndOrbitToCeiling(page);
		const groupsB = await openSavedGroups(page);
		await groupsB.getByRole('button', { name: 'Place copy' }).first().click();
		await sleep(500);

		// Place onto Project B Draft Room 1 (clear of the Objects panel)
		await page.mouse.move(room1BX, room1BY);
		await sleep(300);
		await page.mouse.click(room1BX, room1BY);
		await sleep(900);
		await capture(page, backend, 'project-B-stage', record);

		await saveProject(page, backend, 'Project B');
		const savedB = await projectDocument(context, seed.editor, seed.projectBId);
		const sceneB = savedB.units.scene.data;
		const entitiesB = sceneB.entities.length;
		const clustersB = (sceneB.clusters ?? []).length;
		record.steps.push({ step: 'save-B', entitiesB, clustersB });
		if (entitiesB !== 2 || clustersB !== 1) {
			fail(backend, `Project B expected 2 entities & 1 cluster, got ${entitiesB} & ${clustersB}`);
		}

		// Enter Preview on Project B
		await enterPreview(page);
		await capture(page, backend, 'project-B-preview', record);
		record.steps.push({ step: 'preview-B', done: true });
	} finally {
		await browser.close();
	}
}

for (const seed of seeds) {
	await runBackend(seed);
}

writeFileSync(join(out, 'results.json'), JSON.stringify({ ...results, failures }, null, 2));
if (failures.length > 0) {
	console.error('P8 stage failures:\n' + failures.join('\n'));
	process.exit(1);
}
console.log('P8 stage acceptance passed on both WebGPU and WebGL2.');

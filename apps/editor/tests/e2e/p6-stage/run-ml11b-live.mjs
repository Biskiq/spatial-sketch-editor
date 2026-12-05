#!/usr/bin/env node
/**
 * ML11b live WebGPU creator journey.
 *
 * Requires the local stack and an empty project seeded by `ml11b-live-seed.ts`.
 * Drives the real editor: raise the Height Sheet to 2.6 m, draw and continue a
 * raised ring in 3D, close and finish it, author another raised Wall in Plan,
 * edit a Wall's height, Save, reload and verify persistence.
 *
 *   ML11B_PROJECT_ID=<id> ML11B_COOKIE='name=value' \
 *     node tests/e2e/p6-stage/run-ml11b-live.mjs [output-dir]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const out = process.argv[2] ?? 'tests/e2e/p6-stage/evidence/ml11b-live';
mkdirSync(out, { recursive: true });
const stack = JSON.parse(
	readFileSync(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8')
);
const editor = `http://localhost:${stack.ports.editor}`;
const api = `http://localhost:${stack.ports.api}`;
const projectId = process.env.ML11B_PROJECT_ID;
const cookiePair = process.env.ML11B_COOKIE;
if (!projectId || !cookiePair) throw new Error('ML11B_PROJECT_ID and ML11B_COOKIE are required');
const separator = cookiePair.indexOf('=');
const cookie = {
	name: cookiePair.slice(0, separator),
	value: cookiePair.slice(separator + 1),
	domain: 'localhost',
	path: '/',
	httpOnly: true,
	sameSite: 'Lax'
};

const record = {
	capturedAt: new Date().toISOString(),
	projectId,
	editor,
	backend: null,
	heightBefore: null,
	heightAfter: null,
	chain: { clicks: [], close: false, finish: false },
	plan: { reading: null, clicks: [], finish: false, refusal: null },
	created: {},
	edit: {},
	saved: {},
	reloaded: {},
	errors: [],
	captures: []
};
const failures = [];
const fail = (key, message) => {
	failures.push(`${key}: ${message}`);
	console.log(`[FAIL ${key}] ${message}`);
};

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addCookies([cookie]);
await context.addInitScript(() => {
	window.__BISKIQ_PERF__ = { enabled: true };
});
const page = await context.newPage();
page.setDefaultTimeout(120_000);
page.on('pageerror', (error) => record.errors.push((error.stack ?? error.message).slice(0, 1200)));
page.on('console', (message) => {
	if (message.type() === 'error') record.errors.push(message.text().slice(0, 1200));
});

async function shot(name) {
	await page.screenshot({ path: join(out, `${name}.png`) });
	record.captures.push(`${name}.png`);
}

async function cardText() {
	const card = page.getByRole('complementary', { name: 'Selected subject' });
	if (!(await card.isVisible().catch(() => false))) return '';
	return (await card.innerText()).replace(/\n+/g, ' | ');
}

async function openProject() {
	await page.goto(`${editor}/project/${encodeURIComponent(projectId)}/spatial`, {
		waitUntil: 'domcontentloaded'
	});
	await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 90_000 });
	await page.waitForFunction(() => typeof window.__BISKIQ_SHADOW_STATS__ === 'function', null, {
		timeout: 20_000
	});
}

try {
	await openProject();
	record.backend = await page.locator('[data-canvas-host]').getAttribute('data-backend');
	if (record.backend !== 'webgpu') fail('backend', `observed ${record.backend}`);
	record.bodyBefore = (await page.locator('body').innerText()).slice(0, 5000);
	await shot('01-open');

	// A 3D reading, where the Height Sheet's plane is a real ray/plane hit.
	const threeD = page.locator('[data-drafting-reading="3d"]');
	if (await threeD.count()) {
		await threeD.click();
		await sleep(800);
	}
	const slider = page.getByRole('slider', { name: 'Working horizon above the level floor' });
	record.heightBefore = Number(await slider.getAttribute('aria-valuenow'));
	await slider.focus();
	for (let index = 0; index < 5; index += 1) await page.keyboard.press('Shift+ArrowUp');
	for (let index = 0; index < 2; index += 1) await page.keyboard.press('ArrowUp');
	await sleep(500);
	record.heightAfter = Number(await slider.getAttribute('aria-valuenow'));
	if (Math.abs(record.heightAfter - 2.6) > 1e-9) {
		fail('height-sheet', `expected 2.6 m, observed ${record.heightAfter}`);
	}
	await shot('02-height-2.6');

	// Ink, raised chain. A fifth point continues the four-corner ring before it closes.
	const canvas = page.locator('[data-canvas-host]');
	const box = await canvas.boundingBox();
	if (box === null) throw new Error('no canvas box');
	const cx = box.width / 2;
	const cy = box.height / 2;
	// Focus the Stage away from the Index plate, then arm Ink with its key.
	await canvas.click({ position: { x: cx, y: cy } });
	await page.keyboard.press('p');
	await sleep(500);
	const points = [
		[cx - 150, cy - 100],
		[cx + 40, cy - 100],
		[cx + 150, cy - 20],
		[cx + 60, cy + 100],
		[cx - 150, cy + 100]
	];
	for (const [x, y] of points) {
		await canvas.click({ position: { x, y } });
		record.chain.clicks.push([Math.round(x), Math.round(y)]);
		await sleep(350);
	}
	await shot('03-chain-hover');
	const close = page.locator('[data-ink-close]');
	if ((await close.getAttribute('disabled')) !== null) fail('close', 'Close ring stayed disabled');
	await close.click();
	record.chain.close = true;
	await sleep(1800);
	const finish = page.locator('[data-ink-finish]');
	if ((await finish.getAttribute('disabled')) === null) {
		await finish.click();
		record.chain.finish = true;
		await sleep(1500);
	}
	record.bodyAfterChain = (await page.locator('body').innerText()).slice(0, 8000);
	record.cardAfterChain = await cardText();
	await shot('04-chain-finished');

	// The finished chain is an acceptable status if the palette reports it.
	const refusal = await page.locator('.refusal, [role="status"].refusal').allInnerTexts();
	record.refusals = refusal;
	if (refusal.some((text) => text.trim().length > 0)) fail('chain-refused', refusal.join(' | '));
	if (!/Room 1/.test(record.bodyAfterChain)) fail('chain-commit', 'Room 1 did not appear');

	// Plan at the same raised horizon: creation must not depend on the 3D reading's
	// near plane. Two free presses author one new Wall while the 3D chain above
	// stays untouched.
	const planButton = page.locator('[data-drafting-reading="plan"]');
	await planButton.click();
	await sleep(1400);
	record.plan.reading = await planButton.getAttribute('aria-pressed');
	if (record.plan.reading !== 'true')
		fail('plan-reading', `expected Plan pressed, observed ${record.plan.reading}`);
	const planPoints = [
		[cx + 240, cy + 190],
		[cx + 390, cy + 190]
	];
	for (const [x, y] of planPoints) {
		await canvas.click({ position: { x, y } });
		record.plan.clicks.push([Math.round(x), Math.round(y)]);
		await sleep(350);
	}
	record.plan.body = (await page.locator('body').innerText()).slice(0, 8000);
	record.plan.refusal =
		record.plan.body
			.split('\n')
			.find((line) => line.trim() === 'That press does not land on the working plane.') ?? null;
	if (record.plan.refusal !== null) fail('plan-press', record.plan.refusal);
	const planFinish = page.locator('[data-ink-finish]');
	if ((await planFinish.getAttribute('disabled')) !== null)
		fail('plan-finish', 'Finish stayed disabled after the Plan chain');
	else {
		await planFinish.click();
		record.plan.finish = true;
		await sleep(1600);
	}
	await shot('05-plan-created');

	// Edit the selected Wall's height through the Card, then Save and reload.
	const heightField = page.locator('[data-field="height"]').first();
	await heightField.waitFor({ state: 'visible', timeout: 20_000 });
	await heightField.fill('2.8');
	await heightField.press('Enter');
	await sleep(1200);
	record.edit.height = await heightField.inputValue();
	await shot('06-wall-edited');

	const save = page.locator('[data-head-save-button]');
	await save.click();
	await page.waitForFunction(
		() => document.querySelector('[data-head-save]')?.getAttribute('data-save-status') === 'saved',
		null,
		{ timeout: 90_000 }
	);
	record.saved.status = await page.locator('[data-head-save]').getAttribute('data-save-status');

	const response = await context.request.get(`${editor}/api/projects/${projectId}`);
	if (!response.ok()) fail('fetch-saved', `GET project ${response.status()}`);
	const payload = await response.json();
	writeFileSync(join(out, 'saved-project.json'), JSON.stringify(payload, null, 2));
	const layout = payload.document?.units?.layout?.data;
	record.saved.formatVersion = payload.document?.units?.layout?.header?.formatVersion;
	record.saved.walls = layout?.walls?.map((wall) => ({
		id: wall.id,
		baseOffset: wall.baseOffset,
		height: wall.height
	}));
	record.saved.rooms = layout?.rooms?.length;
	record.saved.levels = layout?.levels?.map((level) => level.elevation);
	if ((layout?.walls?.length ?? 0) !== 6) fail('saved-walls', `expected 6, got ${layout?.walls?.length}`);
	if (!layout?.walls?.every((wall) => wall.baseOffset === 2.6)) {
		fail('saved-base', JSON.stringify(layout?.walls?.map((wall) => wall.baseOffset)));
	}
	if (layout?.walls?.some((wall) => wall.height === 2.8) !== true) {
		fail('saved-edit', 'edited height 2.8 is absent');
	}
	if (record.saved.formatVersion !== 15) {
		fail('saved-format', `expected 15, got ${record.saved.formatVersion}`);
	}

	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 90_000 });
	await sleep(1500);
	record.reloaded.backend = await page.locator('[data-canvas-host]').getAttribute('data-backend');
	record.reloaded.body = (await page.locator('body').innerText()).slice(0, 5000);
	if (!/Room 1/.test(record.reloaded.body)) fail('reload-room', 'Room 1 did not survive reload');
	await shot('07-reloaded');

	writeFileSync(join(out, 'journey.json'), JSON.stringify(record, null, 2));
	console.log(JSON.stringify({ failures, record }, null, 2));
} catch (error) {
	record.errors.push(String(error?.stack ?? error));
	await shot('99-failure').catch(() => {});
	writeFileSync(join(out, 'journey.json'), JSON.stringify(record, null, 2));
	console.error(error);
	process.exitCode = 1;
} finally {
	await browser.close();
	if (failures.length > 0) process.exitCode = 1;
}

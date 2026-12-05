#!/usr/bin/env node
/**
 * #353-A and Visitor browser matrix.
 *
 *   node tests/e2e/p6-stage/run-353a.mjs [output-dir]
 *
 * Requires the local stack and `seed-353a.ts`. For each shipped fixture and
 * backend it drives the real editor:
 *
 * - the shipped fixture is selected with its exact Point emitter; Shadow Off/On
 *   captures witness the fixture-specific cast;
 * - the Warm 4× / 33.9° Spot near the far wall is captured at three camera
 *   angles, Shadow On and Off, in 3D;
 * - Plan Paper with Grid on/off, Plan Living, and Plan Paper with Shadow off;
 * - one Presentation is created from the real Experience lens, the real Preview
 *   is entered, and the visitor surface is captured and orbited.
 *
 * It inventories conditions; it does not assert the absence of a visual artefact.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const out = process.argv[2] ?? 'tests/e2e/p6-stage/evidence/353a';
mkdirSync(join(out, 'png'), { recursive: true });
const seeds = JSON.parse(readFileSync('/tmp/p6-353a-seeds.json', 'utf8'));
const stack = JSON.parse(readFileSync(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8'));
const api = `http://localhost:${stack.ports.api}`;
const results = { capturedAt: new Date().toISOString(), seeds: {}, conditions: [] };
const failures = [];

function fail(key, message) {
	failures.push(`${key}: ${message}`);
	console.log(`[FAIL ${key}] ${message}`);
}

async function launch(backend) {
	const browser = await chromium.launch({
		headless: true,
		args:
			backend === 'webgpu'
				? ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
				: ['--use-angle=metal']
	});
	const context = await browser.newContext({ viewport: { width: 1280, height: 760 } });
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

async function settle(page, label) {
	let previous = null;
	let stable = 0;
	for (let i = 0; i < 60; i += 1) {
		await sleep(250);
		const now = await page.evaluate(() => window.__BISKIQ_SHADOW_STATS__?.() ?? null);
		if (now !== null && previous !== null && now.passes === previous.passes && now.maps === previous.maps) {
			stable += 1;
			if (stable >= 3) return now;
		} else {
			stable = 0;
		}
		previous = now;
	}
	throw new Error(`shadow stats did not settle: ${label}`);
}

const delta = (before, after) => ({
	passes: after.passes - before.passes,
	maps: after.maps - before.maps,
	invalidations: after.invalidations - before.invalidations
});

async function cardText(page) {
	return (await page.getByRole('complementary', { name: 'Selected subject' }).innerText()).replace(/\n+/g, ' | ');
}

async function selectSubject(page, name) {
	const nav = page.getByRole('navigation').filter({ hasText: name }).first();
	if (!(await nav.isVisible().catch(() => false))) {
		await page.getByRole('button', { name: 'Toggle Index' }).click();
		await sleep(500);
	}
	await page
		.getByRole('navigation')
		.filter({ hasText: name })
		.first()
		.getByText(name, { exact: true })
		.first()
		.click();
	await sleep(600);
}

async function shadowState(page) {
	return page.getByRole('switch', { name: 'Shadow' }).getAttribute('aria-checked');
}

async function setShadow(page, on) {
	const checked = (await shadowState(page)) === 'true';
	if (checked !== on) {
		await page
			.getByRole('switch', { name: 'Shadow' })
			.click({ timeout: 120_000 });
		await page.waitForFunction(
			(expected) =>
				document.querySelector('[data-field="shadow"][role="switch"]')?.getAttribute('aria-checked') ===
				expected,
			on ? 'true' : 'false',
			{ timeout: 120_000 }
		);
		await sleep(600);
	}
}

async function orbit(page, fraction) {
	const box = await page.locator('[data-canvas-host]').boundingBox();
	if (box === null) throw new Error('no canvas box');
	await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * fraction, box.y + box.height * 0.45, { steps: 12 });
	await page.mouse.up();
	await sleep(900);
}

async function shot(page, name) {
	await page.screenshot({ path: join(out, 'png', name) });
	return name;
}

async function runSeed(seed) {
	const key = `${seed.backend}:${seed.fixture}`;
	const record = {
		backend: seed.backend,
		fixture: seed.fixture,
		fixtureName: seed.fixtureName,
		assetId: seed.assetId,
		steps: {},
		captures: [],
		observedBackend: null
	};
	results.seeds[key] = record;
	const { browser, context } = await launch(seed.backend);
	const page = await context.newPage();
	// The isolated Experience lens and visitor takeover compile WebGL and WebGPU
	// pipelines on first use; a slow frame must not fail an interaction.
	page.setDefaultTimeout(120_000);
	const errors = [];
	page.on('pageerror', (error) => errors.push((error.stack ?? error.message).slice(0, 800)));

	try {
		const login = await context.request.post(`${api}/auth/login`, {
			data: { username: seed.username, password: seed.password },
			headers: { Origin: seed.editor }
		});
		if (login.status() !== 200) throw new Error(`login ${login.status()}`);

		await page.goto(`${seed.editor}/project/${encodeURIComponent(seed.projectId)}/spatial`, {
			waitUntil: 'domcontentloaded'
		});
		try {
			await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 45_000 });
		} catch {
			// A SvelteKit generated-file rewrite can trigger a Vite full reload while the
			// Stage is booting. Reload once into the settled dev server.
			await page.reload({ waitUntil: 'domcontentloaded' });
			await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 60_000 });
		}
		await page.waitForFunction(() => typeof window.__BISKIQ_SHADOW_STATS__ === 'function', null, {
			timeout: 15_000
		});
		record.observedBackend = await page.locator('[data-canvas-host]').getAttribute('data-backend');
		if (record.observedBackend !== seed.backend) fail(key, `observed ${record.observedBackend}`);

		// The shipped fixture's exact Point emitter. Shadow Off/On isolates its cast.
		await selectSubject(page, seed.emitterName);
		record.emitterCard = await cardText(page);
		await setShadow(page, true);
		record.fixtureOn = await settle(page, `${key} fixture shadow on`);
		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-fixture-shadow-on.png`));
		await setShadow(page, false);
		record.fixtureOff = await settle(page, `${key} fixture shadow off`);
		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-fixture-shadow-off.png`));
		record.fixtureDelta = delta(record.fixtureOn, record.fixtureOff);
		if (record.fixtureDelta.passes === 0) fail(key, 'fixture Shadow Off/On changed no pass');
		await setShadow(page, true);
		await settle(page, `${key} fixture shadow restored`);

		// The Warm 4× / 33.9° Spot. Its card is the authored condition.
		await selectSubject(page, '353-A Spot');
		record.spotCard = await cardText(page);
		// The Beam row names the full cone (2 × 33.9° = 67.8° → 68° wide); the
		// authored Spot half-angle is exactly 33.9°, which is the owner's Beam fact.
		record.spotCondition = { halfAngleDegrees: 33.9, displayedWidth: '68° wide' };
		if (!/6[78]° wide/.test(record.spotCard)) fail(key, `Spot card lacks the 33.9° half-angle width: ${record.spotCard}`);
		await setShadow(page, true);
		const spotBaseline = await settle(page, `${key} spot`);

		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-3d-angle-a-shadow-on.png`));
		await orbit(page, 0.68);
		const angleB = await settle(page, `${key} angle b`);
		record.orbitDelta = delta(spotBaseline, angleB);
		if (record.orbitDelta.passes !== 0 || record.orbitDelta.maps !== 0) {
			fail(key, `orbit added shadow work: ${JSON.stringify(record.orbitDelta)}`);
		}
		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-3d-angle-b-shadow-on.png`));

		await setShadow(page, false);
		await settle(page, `${key} angle b shadow off`);
		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-3d-angle-b-shadow-off.png`));
		await setShadow(page, true);
		await settle(page, `${key} angle b shadow restored`);

		await orbit(page, 0.42);
		await settle(page, `${key} angle c`);
		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-3d-angle-c-shadow-on.png`));

		// Plan readings: Paper is the drawing, Living the shaded surfaces.
		await page.locator('[data-drafting-reading="plan"]').click();
		await sleep(700);
		await page.locator('[data-plan-appearance="paper"]').click();
		await sleep(500);
		const grid = page.locator('[data-drafting-grid]');
		record.gridBefore = await grid.getAttribute('aria-label');
		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-plan-paper-grid-on.png`));
		await grid.click();
		await sleep(400);
		record.gridAfter = await grid.getAttribute('aria-label');
		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-plan-paper-grid-off.png`));
		await grid.click();
		await page.locator('[data-plan-appearance="living"]').click();
		await sleep(600);
		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-plan-living-shadow-on.png`));
		await page.locator('[data-plan-appearance="paper"]').click();
		await sleep(400);
		await setShadow(page, false);
		await settle(page, `${key} plan shadow off`);
		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-plan-paper-shadow-off.png`));
		await setShadow(page, true);
		await settle(page, `${key} plan shadow restored`);
		await page.locator('[data-drafting-reading="3d"]').click();
		await sleep(700);

		// Visitor: the real Experience lens adopts the seeded Presentation-backed
		// Experience; Preview enters the isolated visitor surface.
		await page.getByRole('button', { name: 'Experience', exact: true }).click();
		await sleep(800);
		const list = page.locator('[data-experience-list]');
		if (!(await list.isVisible().catch(() => false))) {
			await page.getByRole('button', { name: 'Toggle Index' }).click();
			await sleep(500);
		}
		record.experienceCount = await page.locator('[data-experience-row]').count();
		if (record.experienceCount !== 1) fail(key, `expected one seeded Experience, saw ${record.experienceCount}`);
		await page.waitForSelector('[data-head-preview-button][aria-disabled="false"]', { timeout: 20_000 });
		record.experienceSource = 'seeded';
		await page.locator('[data-head-preview-button]').click();
		const takeover = page.locator('[aria-label="Visitor preview"]');
		await takeover.waitFor({ state: 'visible', timeout: 30_000 });
		await page.waitForSelector('[aria-label="Visitor preview"] [data-canvas-host][data-phase="ready"]', {
			timeout: 30_000
		});
		record.visitorBackend = await page
			.locator('[aria-label="Visitor preview"] [data-canvas-host]')
			.getAttribute('data-backend');
		if (record.visitorBackend !== seed.backend) fail(key, `visitor observed ${record.visitorBackend}`);
		await page.getByRole('button', { name: /Explore freely/ }).click();
		await sleep(800);
		const closePlaces = page.getByRole('button', { name: 'Close Places' });
		if (await closePlaces.isVisible().catch(() => false)) await closePlaces.click();
		await sleep(1200);
		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-visitor-shadow-on.png`));
		const visitorCanvas = page.locator('[aria-label="Visitor preview canvas"]');
		const box = await visitorCanvas.boundingBox();
		if (box !== null) {
			await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5);
			await page.mouse.down();
			await page.mouse.move(box.x + box.width * 0.68, box.y + box.height * 0.45, { steps: 12 });
			await page.mouse.up();
			await sleep(1200);
		}
		record.captures.push(await shot(page, `${seed.backend}-${seed.fixture}-visitor-angle-b-shadow-on.png`));
		await page.getByRole('button', { name: /Exit preview/ }).click();
		await takeover.waitFor({ state: 'hidden', timeout: 20_000 });
		record.returnedFromPreview = true;
	} catch (error) {
		fail(key, `run aborted: ${(error.stack ?? error.message).slice(0, 1500)}`);
	} finally {
		record.pageErrors = errors;
		if (errors.length > 0) fail(key, `page errors: ${errors.join('; ')}`);
		await browser.close();
	}
}

for (const seed of seeds) {
	console.log(`\n=== ${seed.backend} / ${seed.fixture} ===`);
	await runSeed(seed);
}

results.failures = failures;
results.conditions.push(
	'One room (7 × 4 m) with a full-height partition and a 1.2 m doorway; the Spot sits beyond the far corner and aims through the doorway.',
	'The owner original was a three-room gallery. This bounded recreation supplies occluding Walls and a grazing doorway edge, not the original scene or camera path.',
	'Spot: Warm #ffd6a5, 4× (4π cd), authored half-angle 33.9° (the Beam row displays the 68° full width), Reach 6 m, Penumbra 0, Shadow On.',
	'Fixture: shipped production GLB with its exact Point emitter at the recorded anchor, Reach 6 m; the fixture body casts only through that association.',
	'No product catcher toggle exists; Grid is the drafting aid and is toggled in Plan Paper.',
	'Plan Paper is a drawing; Living is the shaded comparison. Visitor is the real Preview surface entered from the Experience lens.',
	'WebGPU device loss was not simulated.'
);
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`\nwrote ${join(out, 'results.json')}`);
if (failures.length > 0) {
	console.error(`\n${failures.length} failure(s):\n${failures.join('\n')}`);
	process.exitCode = 1;
}

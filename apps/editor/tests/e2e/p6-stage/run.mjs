#!/usr/bin/env node
/**
 * P6 Stage acceptance witness.
 *
 *   node tests/e2e/p6-stage/run.mjs [output-dir]
 *
 * Requires the local stack (`npm run dev:local`) and the seeded extreme-Reach
 * projects from `seed-extreme.ts`. Drives the real editor on WebGPU and WebGL2:
 *
 * - historical Reach 2,000,000 m is refused by the Shadow row, light unchanged;
 * - re-entering 6 m restores it (1 Point pass / 6 Point maps, isolated from the
 *   Daylight Sun by a Shadow-off control change);
 * - orbit settles without new shadow passes; finite/Unlimited Reach and Undo
 *   each re-render one Point pass; one Spot renders one pass / one map;
 * - Save/reload keeps Reach, Beam and Shadow; Plan Paper/Living captures the
 *   #353-A view-angle comparisons; WebGL2 loses and recovers its context.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const out = process.argv[2] ?? 'tests/e2e/p6-stage/evidence';
mkdirSync(join(out, 'png'), { recursive: true });
const seeds = JSON.parse(readFileSync('/tmp/p6-extreme-seeds.json', 'utf8'));
const stack = JSON.parse(readFileSync(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8'));
const api = `http://localhost:${stack.ports.api}`;
const results = { capturedAt: new Date().toISOString(), backends: {}, conditions: [] };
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
			if (stable >= 3) {
				console.log(`[settle ${label}]`, now);
				return now;
			}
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
	await page.getByRole('navigation').filter({ hasText: name }).first().getByText(name, { exact: true }).first().click();
	await sleep(600);
}

async function setRange(page, field, value) {
	await page.locator(`input[type="range"][data-field="${field}"]`).evaluate((el, next) => {
		el.value = next;
		el.dispatchEvent(new Event('input', { bubbles: true }));
		el.dispatchEvent(new Event('change', { bubbles: true }));
	}, value);
	await sleep(600);
}

async function setSkyDaylight(page) {
	await page.getByRole('button', { name: /^Environment/ }).click();
	await page.getByRole('button', { name: 'Daylight', exact: true }).click();
	await page.keyboard.press('Escape');
	await sleep(1200);
}

async function addSpot(page) {
	await page.getByRole('button', { name: /^Library/ }).click();
	const library = page.getByRole('dialog', { name: 'Library' });
	await library.getByRole('button', { name: /^Lights/ }).click();
	await library.getByRole('button', { name: /^Spot/ }).click();
	const close = library.getByRole('button', { name: 'Close Library' }).last();
	if (await close.isVisible().catch(() => false)) await close.click();
	await page.mouse.click(720, 380);
	await sleep(1500);
}

async function runBackend(seed) {
	const backend = seed.backend;
	const record = { backend, steps: [], observedBackend: null, screenshots: [], card: {}, deltas: {} };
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
		await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 30_000 });
		await page.waitForFunction(() => typeof window.__BISKIQ_SHADOW_STATS__ === 'function', null, {
			timeout: 15_000
		});
		record.observedBackend = await page.locator('[data-canvas-host]').getAttribute('data-backend');
		if (record.observedBackend !== backend) fail(backend, `observed ${record.observedBackend}`);

		await setSkyDaylight(page);
		await selectSubject(page, 'Extreme Point');
		record.card.refusal = await cardText(page);
		record.card.shadowChecked = await page.getByRole('switch', { name: 'Shadow' }).getAttribute('aria-checked');
		if (!record.card.refusal.includes('Shadow unavailable: Reach is outside')) {
			fail(backend, 'historical Reach was not refused');
		}
		if (record.card.shadowChecked !== 'true') fail(backend, 'authored Shadow was not preserved');
		record.baseline = await settle(page, `${backend} refusal`);

		// Recovery: 6 m restores one Point pass and six maps, plus the Sun's settled pass/map.
		await setRange(page, 'reach', '0.77897');
		record.card.recovered = await cardText(page);
		if (record.card.recovered.includes('Shadow unavailable')) fail(backend, 'recovery kept refusal');
		if (!record.card.recovered.includes('6.0 m')) fail(backend, 'recovery did not read 6.0 m');
		const recovered = await settle(page, `${backend} recovery`);
		record.deltas.recovery = delta(record.baseline, recovered);

		// Shadow off: a control change re-renders only the environment Sun.
		const shadow = page.getByRole('switch', { name: 'Shadow' });
		if ((await shadow.getAttribute('aria-checked')) === 'true') await shadow.click();
		await sleep(600);
		const shadowOffSettled = await settle(page, `${backend} shadow off`);
		await setRange(page, 'reach', '0.69897');
		const noPoint = await settle(page, `${backend} reach while off`);
		record.deltas.shadowOffChange = delta(shadowOffSettled, noPoint);
		if (record.deltas.shadowOffChange.passes !== 1 || record.deltas.shadowOffChange.maps !== 1) {
			fail(backend, `shadow-off change was ${JSON.stringify(record.deltas.shadowOffChange)}, expected 1/1`);
		}

		// Shadow on: the same change is one Point pass, six Point maps, plus the Sun.
		await shadow.click();
		await sleep(600);
		const shadowOnSettled = await settle(page, `${backend} shadow on`);
		await setRange(page, 'reach', '0.60206');
		const withPoint = await settle(page, `${backend} reach while on`);
		record.deltas.shadowOnChange = delta(shadowOnSettled, withPoint);
		if (record.deltas.shadowOnChange.passes !== 2 || record.deltas.shadowOnChange.maps !== 7) {
			fail(backend, `shadow-on change was ${JSON.stringify(record.deltas.shadowOnChange)}, expected 2/7 (Sun 1/1 + Point 1/6)`);
		}

		// Orbit: no new shadow passes once settled.
		const beforeOrbit = withPoint;
		const box = await page.locator('[data-canvas-host]').boundingBox();
		if (box === null) throw new Error('no canvas box');
		await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.45, { steps: 12 });
		await page.mouse.up();
		const afterOrbit = await settle(page, `${backend} orbit`);
		record.deltas.orbit = delta(beforeOrbit, afterOrbit);
		if (record.deltas.orbit.passes !== 0 || record.deltas.orbit.maps !== 0) {
			fail(backend, `orbit added shadow work: ${JSON.stringify(record.deltas.orbit)}`);
		}

		// Unlimited, then Undo back to the finite Reach.
		await setRange(page, 'reach', '1.94897000433602');
		record.card.unlimited = await cardText(page);
		if (!record.card.unlimited.includes('Unlimited')) fail(backend, 'Unlimited did not read');
		const unlimited = await settle(page, `${backend} unlimited`);
		record.deltas.unlimited = delta(afterOrbit, unlimited);
		await page.getByRole('button', { name: 'Undo' }).click();
		await sleep(800);
		record.card.undo = await cardText(page);
		if (!record.card.undo.includes('4.0 m')) fail(backend, `Undo did not restore 4.0 m: ${record.card.undo}`);
		const undone = await settle(page, `${backend} undo`);
		record.deltas.undo = delta(unlimited, undone);

		// One Spot: one pass, one map (plus the Sun).
		await addSpot(page);
		await selectSubject(page, 'Spot light');
		record.card.spot = await cardText(page);
		await page.getByRole('button', { name: /^Advanced/ }).click();
		await sleep(300);
		record.card.spotAdvanced = await cardText(page);
		const spotShadow = page.getByRole('switch', { name: 'Shadow' });
		if ((await spotShadow.getAttribute('aria-checked')) === 'true') await spotShadow.click();
		await sleep(600);
		const spotSettled = await settle(page, `${backend} spot off`);
		await spotShadow.click();
		await sleep(600);
		const spotChanged = await settle(page, `${backend} spot on`);
		record.deltas.spot = delta(spotSettled, spotChanged);
		if (record.deltas.spot.passes !== 3 || record.deltas.spot.maps !== 8) {
			fail(backend, `Spot change was ${JSON.stringify(record.deltas.spot)}, expected 3/8 (Sun 1/1 + Point 1/6 + Spot 1/1)`);
		}

		// Save and reload.
		await page.locator('[data-head-save-button]').click();
		await page.waitForSelector('[data-head-save][data-save-status="saved"]', { timeout: 30_000 });
		await page.waitForSelector('[data-unsaved-work]', { state: 'detached', timeout: 30_000 }).catch(() => {});
		await page.reload({ waitUntil: 'domcontentloaded' });
		await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 30_000 });
		await page.waitForFunction(() => typeof window.__BISKIQ_SHADOW_STATS__ === 'function', null, {
			timeout: 15_000
		});
		await selectSubject(page, 'Extreme Point');
		record.card.reopenedPoint = await cardText(page);
		if (!record.card.reopenedPoint.includes('4.0 m')) fail(backend, 'Point Reach did not persist');
		if ((await page.getByRole('switch', { name: 'Shadow' }).getAttribute('aria-checked')) !== 'true') {
			fail(backend, 'Point Shadow did not persist');
		}
		await selectSubject(page, 'Spot light');
		record.card.reopenedSpot = await cardText(page);
		if ((await page.getByRole('switch', { name: 'Shadow' }).getAttribute('aria-checked')) !== 'true') {
			fail(backend, 'Spot Shadow did not persist');
		}
		record.afterReopen = await settle(page, `${backend} reopen`);

		// #353-A comparisons: Plan Paper/Living and grid, with Shadow on.
		await page.locator('[data-drafting-reading="plan"]').click();
		await sleep(700);
		record.card.planAppearance = {
			living: await page.locator('[data-plan-appearance="living"]').getAttribute('aria-pressed'),
			paper: await page.locator('[data-plan-appearance="paper"]').getAttribute('aria-pressed')
		};
		await page.locator('[data-plan-appearance="living"]').click();
		await sleep(500);
		record.screenshots.push(`${backend}-plan-living-shadow-on.png`);
		await page.screenshot({ path: join(out, 'png', `${backend}-plan-living-shadow-on.png`) });
		await page.locator('[data-plan-appearance="paper"]').click();
		await sleep(500);
		record.screenshots.push(`${backend}-plan-paper-shadow-on.png`);
		await page.screenshot({ path: join(out, 'png', `${backend}-plan-paper-shadow-on.png`) });
		const gridButton = page.locator('[data-drafting-grid]');
		record.card.gridBefore = await gridButton.getAttribute('aria-label');
		await gridButton.click();
		await sleep(400);
		record.card.gridAfter = await gridButton.getAttribute('aria-label');
		record.screenshots.push(`${backend}-plan-paper-grid-toggled.png`);
		await page.screenshot({ path: join(out, 'png', `${backend}-plan-paper-grid-toggled.png`) });
		await gridButton.click();

		// Shadow off in Plan Paper, then back to 3D.
		await selectSubject(page, 'Extreme Point');
		const planShadow = page.getByRole('switch', { name: 'Shadow' });
		if ((await planShadow.getAttribute('aria-checked')) === 'true') await planShadow.click();
		await sleep(500);
		record.screenshots.push(`${backend}-plan-paper-shadow-off.png`);
		await page.screenshot({ path: join(out, 'png', `${backend}-plan-paper-shadow-off.png`) });
		await page.locator('[data-drafting-reading="3d"]').click();
		await sleep(700);

		// WebGL2 only: a real context loss removes the canvas and offers Try again;
		// the reload is the product's recovery path, and shadows must still work.
		if (backend === 'webgl2') {
			await page.evaluate(() => {
				for (const canvas of document.querySelectorAll('[data-canvas-host] canvas')) {
					canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
				}
			});
			await page.waitForFunction(
				() => document.querySelector('[data-canvas-host]')?.dataset.phase === 'unavailable',
				null,
				{ timeout: 15_000 }
			);
			record.card.afterLoss = {
				phase: await page.locator('[data-canvas-host]').getAttribute('data-phase'),
				canvases: await page.locator('[data-canvas-host] canvas').count(),
				body: (await page.locator('body').innerText()).slice(0, 300).replace(/\n+/g, ' | ')
			};
			await page.getByRole('button', { name: /^(Retry|Try again)$/ }).click();
			await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 45_000 });
			await page.waitForFunction(() => typeof window.__BISKIQ_SHADOW_STATS__ === 'function', null, {
				timeout: 15_000
			});
			record.card.recoveredBackend = await page.locator('[data-canvas-host]').getAttribute('data-backend');
			await selectSubject(page, 'Extreme Point');
			const recoveredShadow = page.getByRole('switch', { name: 'Shadow' });
			if ((await recoveredShadow.getAttribute('aria-checked')) !== 'true') await recoveredShadow.click();
			await sleep(600);
			const postRecoveryBase = await settle(page, `${backend} post-recovery`);
			await setRange(page, 'reach', '0.47712');
			const afterRecovery = await settle(page, `${backend} context recovery`);
			record.deltas.contextRecovery = delta(postRecoveryBase, afterRecovery);
			if (record.deltas.contextRecovery.passes !== 3 || record.deltas.contextRecovery.maps !== 8) {
				fail(backend, `post-recovery change was ${JSON.stringify(record.deltas.contextRecovery)}, expected 3/8 (Sun 1/1 + Point 1/6 + Spot 1/1)`);
			}
			record.screenshots.push(`${backend}-context-recovered.png`);
			await page.screenshot({ path: join(out, 'png', `${backend}-context-recovered.png`) });
		}
	} catch (error) {
		fail(backend, `run aborted: ${(error.stack ?? error.message).slice(0, 1500)}`);
	} finally {
		await browser.close();
	}
}

for (const seed of seeds) {
	console.log(`\n=== ${seed.backend} ===`);
	await runBackend(seed);
}

results.failures = failures;
results.conditions.push(
	'Authored lights render only with a Sky; Daylight includes one Sun shadow pass/map in every invalidation.',
	'Point-only cost is isolated by comparing an identical Reach change with Shadow off (1/1) and on (2/7 in Daylight).',
	'No product catcher toggle exists; Grid is the drafting aid. Visitor comparison needs a Preview Experience and was not reachable in this seeded project.',
	'WebGPU device loss was not simulated; only the WebGL2 context-loss path was exercised.'
);
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`\nwrote ${join(out, 'results.json')}`);
if (failures.length > 0) {
	console.error(`\n${failures.length} failure(s):\n${failures.join('\n')}`);
	process.exitCode = 1;
}

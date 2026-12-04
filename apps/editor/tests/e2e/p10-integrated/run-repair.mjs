import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const [editor = 'http://localhost:5175', output = 'apps/editor/tests/e2e/p10-integrated/evidence'] =
	process.argv.slice(2);
const origin = new URL(editor).origin;
const INPUTS = '/tmp/biskiq-p10-inputs';

await mkdir(output, { recursive: true });

const report = {
	capturedAt: new Date().toISOString(),
	editor: origin,
	projectId: null,
	colourAssetId: null,
	backends: {},
};

async function createSignedInContext(browser, backend) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	if (backend === 'webgl2') {
		await context.addInitScript(() => {
			Object.defineProperty(navigator, 'gpu', { configurable: true, get: () => undefined });
		});
	}
	const page = await context.newPage();
	page.setDefaultTimeout(45_000);
	await page.goto(origin);
	await page.getByText('Signed in as google:e2e-local-developer').waitFor();
	return { context, page };
}

// Author one disposable two-room project with an imported 3-image Finish on Room 1's floor
// and a healthy unpainted Room 2 sibling.
const setupBrowser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
let projectId;
let colourAssetId;
let colourSha256;
try {
	const { context, page } = await createSignedInContext(setupBrowser, 'webgpu');
	await page.getByRole('button', { name: 'New project', exact: true }).click();
	await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
	projectId = decodeURIComponent(page.url().split('/project/')[1].split('/')[0]);

	await page.locator('[data-drafting-reading="plan"]').click();
	await page.getByRole('button', { name: /^Build/ }).click();
	await page.getByRole('button', { name: /^Box/ }).last().click();
	const canvas = page.locator('[data-canvas-host="stage"] canvas').first();
	const box = await canvas.boundingBox();
	assert(box, 'Stage canvas missing');

	// Room 1 (left)
	await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.35);
	await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.65);
	await page.waitForTimeout(300);
	// Room 2 (right, healthy sibling)
	await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.35);
	await page.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.65);
	await page.waitForTimeout(400);
	await page.keyboard.press('Escape');
	await page.locator('[data-head-save] button').first().click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();

	// Import 3-image Finish
	await page.getByRole('button', { name: /^Library/ }).click();
	const library = page.getByRole('dialog', { name: 'Library' });
	await library.waitFor({ state: 'visible' });
	await library.locator('[data-library-kind="materials"]').click();
	await library.locator('[data-library-import]').click();
	await page.locator('input[type="file"]').first().setInputFiles([
		join(INPUTS, 'P10_colour.png'),
		join(INPUTS, 'P10_nor_gl.png'),
		join(INPUTS, 'P10_roughness.png'),
	]);
	await page.locator('[data-import-name]').fill('P10 Repair Glaze');
	await page.locator('[data-import-accept]').click();
	await page.locator('[data-import-accept]').waitFor({ state: 'detached', timeout: 20_000 });
	await page.waitForTimeout(400);

	// Paint Room 1 floor in Living Plan
	await page.locator('[data-plan-appearance="living"]').click().catch(() => {});
	if (!(await library.isVisible().catch(() => false))) {
		await page.getByRole('button', { name: /^Library/ }).click();
		await library.waitFor({ state: 'visible' });
	}
	await library.locator('[data-library-kind="materials"]').click();
	await library
		.locator('[data-library-card]')
		.filter({ hasText: 'P10 Repair Glaze' })
		.locator('[data-library-choose]')
		.first()
		.click();
	await page.waitForTimeout(300);
	await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5);
	await page.waitForTimeout(500);
	await page.keyboard.press('Escape');
	await page.locator('[data-head-save] button').first().click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();

	const doc = (
		await (
			await context.request.get(`${origin}/api/projects/${encodeURIComponent(projectId)}`)
		).json()
	).document;
	const finish = (doc.units.scene.data.materials ?? []).find((m) => m.name === 'P10 Repair Glaze');
	assert(finish, 'P10 Repair Glaze not found in Scene materials');
	const colourBytes = await readFile(join(INPUTS, 'P10_colour.png'));
	colourSha256 = createHash('sha256').update(colourBytes).digest('hex');
	const resources = doc.units.resources.data.resources;
	const colourResource = resources.find(
		(r) =>
			r.kind === 'texture' &&
			r.pin &&
			(r.pin.hash === colourSha256 ||
				r.pin.hash === `sha256-${colourSha256}` ||
				r.pin.hash === `sha256:${colourSha256}`),
	);
	assert(
		colourResource?.pin,
		`Expected pinned P10_colour.png texture resource matching ${colourSha256}`,
	);
	colourAssetId = decodeURIComponent(colourResource.pin.locator.split('/').at(-1));
	report.projectId = projectId;
	report.colourAssetId = colourAssetId;
	await context.close();
} finally {
	await setupBrowser.close();
}

for (const backend of ['webgpu', 'webgl2']) {
	const browser = await chromium.launch({
		headless: true,
		args:
			backend === 'webgpu'
				? ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
				: [],
	});
	try {
		// 1. R2 Strict Cold Byte-Mismatch Refusal & Exact Restoration
		const coldR2 = {
			strictRefusalShown: false,
			stageBlocked: false,
			wrongFileRefused: false,
			exactFileRestoredStage: false,
			restoredBackend: null,
		};
		{
			const { context, page } = await createSignedInContext(browser, backend);
			let tamper = true;
			await page.route('**/api/projects/*/assets/**', async (route) => {
				const url = decodeURIComponent(route.request().url());
				if (url.includes(colourAssetId)) {
					if (url.includes('/repair')) {
						const body = route.request().postDataBuffer() ?? Buffer.alloc(0);
						const gotHash = createHash('sha256').update(body).digest('hex');
						if (gotHash !== colourSha256) {
							await route.fulfill({
								status: 409,
								contentType: 'application/json',
								headers: { 'cache-control': 'no-store' },
								body: JSON.stringify({
									code: 'image_mismatch',
									error: 'image_mismatch',
									message: 'Uploaded bytes do not match saved pin.',
								}),
							});
							return;
						}
						const res = await route.fetch();
						if (res.ok()) tamper = false;
						await route.fulfill({ response: res });
						return;
					}
					if (route.request().method() === 'GET' && url.includes('/content') && tamper) {
						await route.fulfill({
							status: 200,
							contentType: 'image/png',
							headers: { 'cache-control': 'no-store' },
							body: Buffer.from('corrupted-bytes-for-p10-cold-r2'),
						});
						return;
					}
				}
				await route.continue();
			});

			await page.goto(`${origin}/project/${encodeURIComponent(projectId)}/spatial`);
			const repairBtn = page.locator('[data-boot-repair-image]');
			await repairBtn.waitFor({ state: 'visible', timeout: 25_000 });
			const bodyText = await page.locator('body').innerText();
			coldR2.strictRefusalShown = /Project unavailable/i.test(bodyText) && /does not match the saved image/i.test(bodyText);
			coldR2.stageBlocked = (await page.locator('[data-canvas-host="stage"][data-phase="ready"]').count()) === 0;
			assert(coldR2.strictRefusalShown, `Expected R2 cold refusal, got: ${bodyText.slice(0, 300)}`);
			assert(coldR2.stageBlocked, 'Stage must not mount when cold byte-mismatch occurs');

			if (backend === 'webgpu') {
				await page.screenshot({ path: join(output, 'p10-repair-r2-cold-refusal-webgpu.png') });
			}

			// Supply wrong file -> must stay refused with explicit [data-boot-repair-error]
			const fcWrong = page.waitForEvent('filechooser');
			await repairBtn.click();
			await (await fcWrong).setFiles(join(INPUTS, 'P10_roughness.png'));
			const bootErr = page.locator('[data-boot-repair-error]');
			await bootErr.waitFor({ state: 'visible', timeout: 10_000 });
			coldR2.wrongFileRefused = true;
			coldR2.wrongFileError = (await bootErr.innerText()).trim();
			assert.equal(await page.locator('[data-canvas-host="stage"][data-phase="ready"]').count(), 0);

			// Supply exact original file -> must restore and open ready Stage
			const fcExact = page.waitForEvent('filechooser');
			await repairBtn.click();
			await (await fcExact).setFiles(join(INPUTS, 'P10_colour.png'));
			const stageHost = page.locator('[data-canvas-host="stage"][data-phase="ready"]');
			await stageHost.waitFor({ state: 'attached', timeout: 60_000 });
			coldR2.exactFileRestoredStage = true;
			coldR2.restoredBackend = await stageHost.getAttribute('data-backend');
			assert.equal(coldR2.restoredBackend, backend);
			await context.close();
		}

		// 2. R1 Live Fault (first-acquire 410 after cold gate) -> Drawer + Card + failed Retry + clean Retry (U6 row 16)
		const liveRetry = {
			stageBackend: null,
			drawerOpened: false,
			issueCode: null,
			affectedTargetsText: null,
			humanReadableTarget: false,
			healthySiblingExcluded: false,
			cardActions: [],
			failedRetryKeptIssue: false,
			retryRecovered: false,
			repairedDrawerEntry: null,
		};
		{
			const { context, page } = await createSignedInContext(browser, backend);
			let getCount = 0;
			let failLive = true;
			await page.route('**/api/projects/*/assets/*/content*', async (route) => {
				const url = decodeURIComponent(route.request().url());
				if (route.request().method() === 'GET' && url.includes(colourAssetId)) {
					getCount += 1;
					// Allow GET #1 (cold open pin verification), then fail live texture-scope acquire with transient 503 for Retry
					if (getCount >= 2 && failLive) {
						await route.fulfill({
							status: 503,
							contentType: 'application/json',
							headers: { 'cache-control': 'no-store' },
							body: JSON.stringify({ error: 'storage_unavailable' }),
						});
						return;
					}
				}
				await route.continue();
			});

			await page.goto(`${origin}/project/${encodeURIComponent(projectId)}/spatial`);
			const stageHost = page.locator('[data-canvas-host="stage"][data-phase="ready"]');
			await stageHost.waitFor({ state: 'attached', timeout: 60_000 });
			liveRetry.stageBackend = await stageHost.getAttribute('data-backend');
			assert.equal(liveRetry.stageBackend, backend);

			const issuesBtn = page.getByRole('button', { name: /to repair — Appearance issues/i });
			await issuesBtn.waitFor({ state: 'visible', timeout: 25_000 });
			await issuesBtn.click();

			const drawer = page.locator('[data-repair-drawer]');
			await drawer.waitFor({ state: 'visible', timeout: 10_000 });
			liveRetry.drawerOpened = true;
			const issueEl = drawer.locator('[data-repair-issue]').first();
			await issueEl.waitFor({ state: 'visible', timeout: 10_000 });
			liveRetry.issueCode = await issueEl.getAttribute('data-repair-issue');
			liveRetry.affectedTargetsText = (await issueEl.locator('.diag-users').innerText()).trim();
			liveRetry.humanReadableTarget =
				/Room 1|Floor/i.test(liveRetry.affectedTargetsText) &&
				!/^room:[a-f0-9-]+$/i.test(liveRetry.affectedTargetsText);
			liveRetry.healthySiblingExcluded = !/Room 2/i.test(liveRetry.affectedTargetsText);
			assert(
				liveRetry.humanReadableTarget,
				`Expected human-readable target label, got: ${liveRetry.affectedTargetsText}`,
			);
			assert(
				liveRetry.healthySiblingExcluded,
				`Healthy Room 2 should not be listed as affected: ${liveRetry.affectedTargetsText}`,
			);

			if (backend === 'webgpu') {
				await page.screenshot({ path: join(output, 'p10-repair-r1-live-drawer-webgpu.png') });
			}

			await issueEl.locator('[data-repair-open-card]').click();
			const diag = page.locator('[data-finish-diag]').first();
			await diag.waitFor({ state: 'visible', timeout: 15_000 });
			liveRetry.cardActions = await diag.locator('[data-diag-action]').allInnerTexts();
			assert(
				liveRetry.cardActions.some((t) => /Retry/i.test(t)),
				`Missing Retry action: ${liveRetry.cardActions}`,
			);

			// Failed Retry while 410 still active
			await diag.locator('[data-diag-action="retry"]').click();
			await page.waitForTimeout(2500);
			liveRetry.failedRetryKeptIssue = await diag.isVisible();
			assert(liveRetry.failedRetryKeptIssue, 'Failed Retry must keep diagnostic open');

			// Lift 410 and click Retry -> verify recovery
			failLive = false;
			await diag.locator('[data-diag-action="retry"]').click();
			await diag.waitFor({ state: 'detached', timeout: 25_000 });
			liveRetry.retryRecovered = true;

			const drawerBtn = page.getByRole('button', { name: /Appearance issues/i }).first();
			if (!(await drawer.isVisible().catch(() => false)) && (await drawerBtn.isVisible().catch(() => false))) {
				await drawerBtn.click();
				await drawer.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
			}
			if (await drawer.locator('[data-repair-fixed]').first().isVisible().catch(() => false)) {
				liveRetry.repairedDrawerEntry = (
					await drawer.locator('[data-repair-fixed]').first().innerText()
				).trim();
			}
			await context.close();
		}

		// 3. R1 Live Relink refusal (wrong bytes) & exact-bytes Relink recovery with clean history (U6 row 17)
		const liveRelink = {
			wrongBytesRefused: false,
			refusalMessage: null,
			exactRelinkRecovered: false,
			saveStillCleanAfterRelink: false,
		};
		{
			const { context, page } = await createSignedInContext(browser, backend);
			let getCount = 0;
			let failLive = true;
			await page.route('**/api/projects/*/assets/**', async (route) => {
				const url = decodeURIComponent(route.request().url());
				if (url.includes(colourAssetId)) {
					if (url.includes('/repair')) {
						const body = route.request().postDataBuffer() ?? Buffer.alloc(0);
						const gotHash = createHash('sha256').update(body).digest('hex');
						if (gotHash !== colourSha256) {
							await route.fulfill({
								status: 409,
								contentType: 'application/json',
								headers: { 'cache-control': 'no-store' },
								body: JSON.stringify({
									code: 'image_mismatch',
									error: 'image_mismatch',
									message: 'Uploaded bytes do not match saved pin.',
								}),
							});
							return;
						}
						const res = await route.fetch();
						if (res.ok()) failLive = false;
						await route.fulfill({ response: res });
						return;
					}
					if (route.request().method() === 'GET' && url.includes('/content')) {
						getCount += 1;
						if (getCount >= 2 && failLive) {
							await route.fulfill({
								status: 410,
								contentType: 'application/json',
								headers: { 'cache-control': 'no-store' },
								body: JSON.stringify({ error: 'asset_content_missing' }),
							});
							return;
						}
					}
				}
				await route.continue();
			});

			await page.goto(`${origin}/project/${encodeURIComponent(projectId)}/spatial`);
			await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ state: 'attached', timeout: 60_000 });
			const issuesBtn = page.getByRole('button', { name: /to repair — Appearance issues/i });
			await issuesBtn.waitFor({ state: 'visible', timeout: 25_000 });
			await issuesBtn.click();
			await page.locator('[data-repair-open-card]').first().click();

			const diag = page.locator('[data-finish-diag]').first();
			await diag.waitFor({ state: 'visible', timeout: 15_000 });
			const relinkBtn = diag.locator('[data-diag-action="relink"]');
			await relinkBtn.waitFor({ state: 'visible', timeout: 10_000 });

			const fcWrong = page.waitForEvent('filechooser');
			await relinkBtn.click();
			await (await fcWrong).setFiles(join(INPUTS, 'P10_roughness.png'));
			const refusalEl = diag.locator('[data-diag-refusal]');
			await refusalEl.waitFor({ state: 'visible', timeout: 10_000 });
			liveRelink.wrongBytesRefused = true;
			liveRelink.refusalMessage = (await refusalEl.innerText()).trim();

			const fcExact = page.waitForEvent('filechooser');
			await relinkBtn.click();
			await (await fcExact).setFiles(join(INPUTS, 'P10_colour.png'));
			await diag.waitFor({ state: 'detached', timeout: 25_000 });
			liveRelink.exactRelinkRecovered = true;
			liveRelink.saveStillCleanAfterRelink = await page
				.getByRole('button', { name: 'Saved', exact: true })
				.isVisible()
				.catch(() => false);
			assert(liveRelink.saveStillCleanAfterRelink, 'Exact-bytes Relink must keep Save clean (history: none)');
			await context.close();
		}

		// 4. Live deliberate fallback ("Use colour instead") + single Undo (U6 row 17)
		const liveFallback = {
			fallbackApplied: false,
			saveDirtyAfterFallback: false,
			undoRestored: false,
		};
		{
			const { context, page } = await createSignedInContext(browser, backend);
			let getCount = 0;
			await page.route('**/api/projects/*/assets/*/content*', async (route) => {
				const url = decodeURIComponent(route.request().url());
				if (route.request().method() === 'GET' && url.includes(colourAssetId)) {
					getCount += 1;
					if (getCount >= 2) {
						await route.fulfill({
							status: 410,
							contentType: 'application/json',
							headers: { 'cache-control': 'no-store' },
							body: JSON.stringify({ error: 'asset_content_missing' }),
						});
						return;
					}
				}
				await route.continue();
			});

			await page.goto(`${origin}/project/${encodeURIComponent(projectId)}/spatial`);
			await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ state: 'attached', timeout: 60_000 });
			const issuesBtn = page.getByRole('button', { name: /to repair — Appearance issues/i });
			await issuesBtn.waitFor({ state: 'visible', timeout: 25_000 });
			await issuesBtn.click();
			await page.locator('[data-repair-open-card]').first().click();

			const diag = page.locator('[data-finish-diag]').first();
			await diag.waitFor({ state: 'visible', timeout: 15_000 });
			const useColourBtn = diag.getByRole('button', { name: /Use colour instead/i });
			await useColourBtn.waitFor({ state: 'visible', timeout: 10_000 });
			await useColourBtn.click();
			await diag.waitFor({ state: 'detached', timeout: 15_000 });
			liveFallback.fallbackApplied = true;

			const saveBtn = page.locator('[data-head-save] button').first();
			const saveLabel =
				(await saveBtn.getAttribute('aria-label')) ?? (await saveBtn.getAttribute('title')) ?? '';
			liveFallback.saveDirtyAfterFallback = /Save changes/i.test(saveLabel);
			assert(liveFallback.saveDirtyAfterFallback, `Expected Save changes after Use colour instead, got ${saveLabel}`);

			await page.getByRole('button', { name: /^Undo/ }).click();
			await page.waitForTimeout(600);
			liveFallback.undoRestored = await page
				.getByRole('button', { name: 'Saved', exact: true })
				.isVisible()
				.catch(() => false);
			assert(liveFallback.undoRestored, 'Single Undo must restore pre-fallback saved state');
			await context.close();
		}

		report.backends[backend] = { coldR2, liveRetry, liveRelink, liveFallback };
	} finally {
		await browser.close();
	}
}

await writeFile(join(output, 'p10-repair-witnesses.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));

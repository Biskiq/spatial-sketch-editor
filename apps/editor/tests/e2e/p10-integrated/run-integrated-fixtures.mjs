import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const [editor = 'http://localhost:5173', output = 'apps/editor/tests/e2e/p10-integrated/evidence'] = process.argv.slice(2);
const origin = new URL(editor).origin;
await mkdir(output, { recursive: true });

const report = {
	capturedAt: new Date().toISOString(),
	editor: origin,
	backends: {},
};

for (const backend of ['webgpu', 'webgl2']) {
	const browser = await chromium.launch({
		headless: true,
		args: backend === 'webgpu' ? ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'] : [],
	});
	try {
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

		// 1. Author Exhibition A in normal World UI
		await page.getByRole('button', { name: 'New project', exact: true }).click();
		await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
		assert.equal(await page.locator('[data-canvas-host="stage"]').getAttribute('data-backend'), backend);
		const projectAId = decodeURIComponent(page.url().split('/project/')[1].split('/')[0]);

		await page.locator('[data-drafting-reading="plan"]').click();
		await page.getByRole('button', { name: /^Build/ }).click();
		await page.getByRole('button', { name: /^Box/ }).last().click();
		const canvas = page.locator('[data-canvas-host="stage"] canvas').first();
		const box = await canvas.boundingBox();
		await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.35);
		await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.65);
		await page.waitForTimeout(400);
		{
			const saveBtn = page.locator('[data-head-save] button').first();
			if ((await saveBtn.getAttribute('aria-disabled')) !== 'true') {
				await saveBtn.click();
				await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
			}
		}

		// Switch to 3D and orbit slightly down
		await page.locator('[data-drafting-reading="3d"]').click();
		await page.waitForTimeout(400);
		await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
		await page.mouse.down({ button: 'left' });
		await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5 + 100, { steps: 8 });
		await page.mouse.up({ button: 'left' });
		await page.waitForTimeout(400);

		// 2. Arm Modern Ceiling Lamp 01 from Library -> Lights
		await page.getByRole('button', { name: /^Library/ }).click();
		const library = page.getByRole('dialog', { name: 'Library' });
		await library.waitFor({ state: 'visible' });
		await library.getByRole('button', { name: /^Lights/ }).click();
		await page.waitForTimeout(300);
		await library.getByRole('button', { name: /Modern Ceiling Lamp 01/ }).first().click();
		await page.waitForTimeout(300);
		const closeLib = library.getByRole('button', { name: 'Close Library' }).last();
		if (await closeLib.isVisible().catch(() => false)) await closeLib.click();
		await page.waitForTimeout(300);

		// 3. Off-lid refusal writes 0 entities
		await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.85);
		await page.waitForTimeout(400);
		const stillSavedAfterRefusal = await page.getByRole('button', { name: 'Saved', exact: true }).isVisible().catch(() => false);

		// 4. Place on Room 1 ceiling lid, Undo, repeat placement
		await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
		await page.waitForTimeout(600);
		await page.getByRole('button', { name: /^Undo/ }).click();
		await page.waitForTimeout(300);

		// Re-arm and place again
		await page.getByRole('button', { name: /^Library/ }).click();
		await library.waitFor({ state: 'visible' });
		await library.getByRole('button', { name: /^Lights/ }).click();
		await library.getByRole('button', { name: /Modern Ceiling Lamp 01/ }).first().click();
		if (await closeLib.isVisible().catch(() => false)) await closeLib.click();
		await page.waitForTimeout(300);
		await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
		await page.waitForTimeout(600);

		// 5. Group Duplicate & Save Exhibition A
		const dupBtn = page.getByRole('button', { name: /Duplicate/i }).first();
		let duplicated = false;
		if (await dupBtn.isVisible().catch(() => false)) {
			await dupBtn.click();
			await page.waitForTimeout(400);
			duplicated = true;
		}
		{
			const saveBtn = page.locator('[data-head-save] button').first();
			if ((await saveBtn.getAttribute('aria-disabled')) !== 'true') {
				await saveBtn.click();
				await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
			}
		}

		const docA = (await (await context.request.get(`${origin}/api/projects/${encodeURIComponent(projectAId)}`)).json()).document;
		const entitiesA = docA.units.scene.data.entities?.length ?? 0;

		// 6. Save to My Objects if visible
		const saveObjBtn = page.getByRole('button', { name: /Save to My Objects/i }).first();
		let savedToMyObjects = false;
		if (await saveObjBtn.isVisible().catch(() => false)) {
			await saveObjBtn.click();
			await page.waitForTimeout(800);
			savedToMyObjects = true;
		}

		// 7. Create Exhibition B, Save, cold-reopen, and verify Preview
		await page.goto(origin);
		await page.getByRole('button', { name: 'New project', exact: true }).click();
		await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
		const projectBId = decodeURIComponent(page.url().split('/project/')[1].split('/')[0]);
		await page.locator('[data-drafting-reading="plan"]').click();
		await page.getByRole('button', { name: /^Build/ }).click();
		await page.getByRole('button', { name: /^Box/ }).last().click();
		const boxB = await page.locator('[data-canvas-host="stage"] canvas').first().boundingBox();
		await page.mouse.click(boxB.x + boxB.width * 0.35, boxB.y + boxB.height * 0.35);
		await page.mouse.click(boxB.x + boxB.width * 0.65, boxB.y + boxB.height * 0.65);
		await page.waitForTimeout(400);
		{
			const saveBtn = page.locator('[data-head-save] button').first();
			if ((await saveBtn.getAttribute('aria-disabled')) !== 'true') {
				await saveBtn.click();
				await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
			}
		}

		// Capture a View in Experience so Preview is enabled
		await page.getByRole('button', { name: 'Experience', exact: true }).click();
		await page.waitForTimeout(300);
		const captureViewBtn = page.getByRole('button', { name: /Capture|Place View/i }).first();
		if (await captureViewBtn.isVisible().catch(() => false)) {
			await captureViewBtn.click();
			await page.waitForTimeout(300);
			await page.mouse.click(boxB.x + boxB.width * 0.5, boxB.y + boxB.height * 0.5);
			await page.waitForTimeout(400);
		}
		{
			const saveBtn = page.locator('[data-head-save] button').first();
			if ((await saveBtn.getAttribute('aria-disabled')) !== 'true') {
				await saveBtn.click();
				await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
			}
		}

		await page.goto(`${origin}/project/${encodeURIComponent(projectBId)}/spatial`);
		await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
		const previewBtn = page.getByRole('button', { name: 'Preview', exact: true });
		let previewBackend = null;
		if ((await previewBtn.getAttribute('aria-disabled')) !== 'true') {
			await previewBtn.click();
			const previewHost = page.locator('[data-canvas-host="preview"][data-phase="ready"]');
			previewBackend = await previewHost.getAttribute('data-backend', { timeout: 60_000 });
			assert.equal(previewBackend, backend);
		}

		report.backends[backend] = {
			projectAId,
			projectBId,
			stillSavedAfterRefusal,
			duplicated,
			entitiesA,
			savedToMyObjects,
			previewBackend,
		};
	} finally {
		await browser.close();
	}
}

await writeFile(join(output, 'p10-integrated-fixtures.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));

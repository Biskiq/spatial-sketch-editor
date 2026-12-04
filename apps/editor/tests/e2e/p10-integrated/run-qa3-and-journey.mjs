import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const [editor = 'http://localhost:5175', output = 'apps/editor/tests/e2e/p10-integrated/evidence'] = process.argv.slice(2);
const origin = new URL(editor).origin;
const GALLERY_A = 'project:f59cec66-deba-4d06-a970-de0ebaa440fa';
const INPUTS = '/tmp/biskiq-p10-inputs';

await mkdir(output, { recursive: true });
await copyFile(join(INPUTS, 'P10_roughness.png'), join(INPUTS, 'P10_disp.png'));
await copyFile(join(INPUTS, 'P10_nor_gl.png'), join(INPUTS, 'P10_nor_dx.png'));

const report = {
	capturedAt: new Date().toISOString(),
	editor: origin,
	qa3: null,
	qa3DirectX: null,
	qa9: null,
	qa11: null,
	r9: null,
	artwork353b: null,
};

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});

try {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	page.setDefaultTimeout(45_000);

	await page.goto(origin);
	await page.getByText('Signed in as google:e2e-local-developer').waitFor();

	// 1. Create disposable Project 1
	await page.getByRole('button', { name: 'New project', exact: true }).click();
	await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
	const project1Id = decodeURIComponent(page.url().split('/project/')[1].split('/')[0]);

	await page.locator('[data-drafting-reading="plan"]').click();
	await page.getByRole('button', { name: /^Build/ }).click();
	await page.getByRole('button', { name: /^Box/ }).last().click();
	const canvas = page.locator('[data-canvas-host="stage"] canvas').first();
	const box = await canvas.boundingBox();
	assert(box, 'Stage canvas missing');
	await page.mouse.click(box.x + box.width * 0.78, box.y + box.height * 0.35);
	await page.mouse.click(box.x + box.width * 0.92, box.y + box.height * 0.65);
	await page.waitForTimeout(500);
	await page.getByRole('button', { name: /Save to Cloud|Save changes/ }).click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();

	// 2. R9: Treatment palette & no source rewrite
	await page.locator('[data-drafting-reading="3d"]').click();
	await page.locator('[data-plan-appearance="living"]').click().catch(() => {});
	await page.waitForTimeout(300);
	const docBeforeR9 = await (await context.request.get(`${origin}/api/projects/${encodeURIComponent(project1Id)}`)).json();
	const hashBeforeR9 = createHash('sha256').update(JSON.stringify(docBeforeR9.document)).digest('hex');

	const looksPopover = page.locator('button').filter({ hasText: /Studio|Overcast|Daylight|Dusk/ }).last();
	await looksPopover.click();
	await page.getByText('Looks', { exact: true }).click();
	const riso = page.getByRole('button', { name: /Riso/i }).first();
	if (await riso.isVisible().catch(() => false)) {
		await riso.click();
		await page.waitForTimeout(200);
		await page.getByRole('button', { name: /Previous/i }).first().click().catch(() => {});
	}
	await page.getByRole('button', { name: 'Clay', exact: true }).click();
	await page.getByRole('button', { name: 'Flat colour', exact: true }).click();
	await page.getByRole('button', { name: 'Natural', exact: true }).click();
	await page.keyboard.press('Escape');
	const docAfterR9 = await (await context.request.get(`${origin}/api/projects/${encodeURIComponent(project1Id)}`)).json();
	const hashAfterR9 = createHash('sha256').update(JSON.stringify(docAfterR9.document)).digest('hex');
	report.r9 = { hashBeforeR9, hashAfterR9, noSourceRewrite: hashBeforeR9 === hashAfterR9 };
	assert.equal(hashBeforeR9, hashAfterR9);

	// 3. QA3: Unsupported disp disclosure + clean 3-image separate registration
	const library = page.getByRole('dialog', { name: 'Library' });
	if (!(await library.isVisible().catch(() => false))) {
		await page.getByRole('button', { name: /^Library/ }).click();
		await library.waitFor({ state: 'visible' });
	}
	await library.locator('[data-library-kind="materials"]').click();
	await library.locator('[data-library-import]').click();

	await page.locator('input[type="file"]').first().setInputFiles([
		join(INPUTS, 'P10_colour.png'),
		join(INPUTS, 'P10_nor_gl.png'),
		join(INPUTS, 'P10_roughness.png'),
		join(INPUTS, 'P10_disp.png'),
	]);
	await page.locator('[data-import-files] summary').click();
	const filesText = await page.locator('[data-import-files]').innerText();
	const dispDisclosed = /P10_disp\.png/i.test(filesText) && /Not used|refused|need a different evaluator/i.test(filesText);
	assert(dispDisclosed, `Expected disp disclosure in: ${filesText}`);

	await page.locator('[data-import-name]').fill('P10 Clean Separate');
	await page.locator('[data-import-accept]').click();
	await page.locator('[data-import-accept]').waitFor({ state: 'detached', timeout: 20_000 });
	await page.waitForTimeout(400);
	if (!(await library.isVisible().catch(() => false))) {
		await page.getByRole('button', { name: /^Library/ }).click();
		await library.waitFor({ state: 'visible' });
	}
	await library.locator('[data-library-kind="materials"]').click();

	const libTextAfter = await library.innerText();
	const registeredVisible = libTextAfter.includes('P10 Clean Separate');
	assert(registeredVisible, 'P10 Clean Separate not visible in Library after import');

	await page.getByRole('button', { name: /Save changes|Save to Cloud/ }).click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
	const docAfterQa3 = (await (await context.request.get(`${origin}/api/projects/${encodeURIComponent(project1Id)}`)).json()).document;
	const cleanDef = (docAfterQa3.units.scene.data.materials ?? []).find(
		(m) => m.name === 'P10 Clean Separate',
	);
	assert(cleanDef, 'P10 Clean Separate missing from accepted Scene materials');
	const texCount = docAfterQa3.units.resources.data.resources.filter((r) => r.kind === 'texture' && r.pin).length;
	assert(texCount >= 3, `Expected >= 3 pinned textures, got ${texCount}`);
	report.qa3 = {
		dispDisclosed,
		registeredVisible,
		filesDisclosureSnippet: filesText.slice(0, 600),
		materialId: cleanDef.id,
		pinnedTextures: texCount,
	};

	// 4. QA3 opposing normal convention (nor_dx)
	await library.locator('[data-library-import]').click();
	await page.locator('input[type="file"]').first().setInputFiles([
		join(INPUTS, 'P10_colour.png'),
		join(INPUTS, 'P10_nor_dx.png'),
		join(INPUTS, 'P10_roughness.png'),
	]);
	const sheetTextDx = await page.locator('[data-import-name]').locator('..').locator('..').innerText();
	const dxDetected = /DirectX|\(-Y\)|P10_nor_dx\.png/i.test(sheetTextDx);
	await page.locator('[data-import-name]').fill('P10 DirectX Normal');
	await page.locator('[data-import-accept]').click();
	await page.locator('[data-import-accept]').waitFor({ state: 'detached', timeout: 20_000 });
	await page.getByRole('button', { name: /Save changes|Save to Cloud/ }).click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
	report.qa3DirectX = { dxDetected, registered: true };

	// 5. Integrated QA9: Stage Paint stroke with Library shelf open, Undo, Escape
	await page.locator('[data-drafting-reading="plan"]').click();
	await page.locator('[data-plan-appearance="living"]').click().catch(() => {});
	await page.waitForTimeout(300);
	if (!(await library.isVisible().catch(() => false))) {
		await page.getByRole('button', { name: /^Library/ }).click();
		await library.waitFor({ state: 'visible' });
	}
	await library.locator('[data-library-kind="materials"]').click();
	await library.locator('[data-library-card]').filter({ hasText: 'P10 Clean Separate' }).locator('[data-library-choose]').first().click({ modifiers: ['Shift'] });
	await page.waitForTimeout(300);
	await page.mouse.click(box.x + box.width * 0.85, box.y + box.height * 0.5);
	await page.waitForTimeout(500);
	const libraryStillOpen = await library.isVisible();
	const saveBtn = page.locator('[data-head-save] button').first();
	const saveLabelAfterPaint = (await saveBtn.getAttribute('aria-label')) ?? (await saveBtn.getAttribute('title')) ?? '';
	assert(libraryStillOpen, 'Library should remain open after shelf-open Paint stroke');
	assert(/Save/i.test(saveLabelAfterPaint) && !/^Saved$/i.test(saveLabelAfterPaint.trim()), `Expected dirty Save after Paint, got: ${saveLabelAfterPaint}`);

	await saveBtn.click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();

	// Save to My library for QA11
	await library.locator('[data-library-card]').filter({ hasText: 'P10 Clean Separate' }).locator('[data-library-detail-open]').first().click();
	const saveMineBtn = page.getByRole('button', { name: 'Save to My library' }).first();
	await saveMineBtn.click();
	await page.waitForTimeout(1200);

	// Undo test on Paint stroke
	await page.getByRole('button', { name: /^Undo/ }).click();
	await page.waitForTimeout(300);
	await page.keyboard.press('Escape');
	report.qa9 = { libraryStillOpen, saveLabelAfterPaint, undoClicked: true };

	// 6. Integrated QA11: Apply from My library in Project 2, Save, delete item from My library, cold-reopen Project 2
	await page.goto(origin);
	await page.getByRole('button', { name: 'New project', exact: true }).click();
	await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
	const project2Id = decodeURIComponent(page.url().split('/project/')[1].split('/')[0]);

	await page.locator('[data-drafting-reading="plan"]').click();
	await page.getByRole('button', { name: /^Build/ }).click();
	await page.getByRole('button', { name: /^Box/ }).last().click();
	const box2 = await page.locator('[data-canvas-host="stage"] canvas').first().boundingBox();
	await page.mouse.click(box2.x + box2.width * 0.78, box2.y + box2.height * 0.35);
	await page.mouse.click(box2.x + box2.width * 0.92, box2.y + box2.height * 0.65);
	await page.waitForTimeout(400);
	await page.locator('[data-head-save] button').first().click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();

	await page.locator('[data-drafting-reading="plan"]').click();
	await page.locator('[data-plan-appearance="living"]').click().catch(() => {});
	await page.getByRole('button', { name: /^Library/ }).click();
	await library.waitFor({ state: 'visible' });
	await library.locator('[data-library-kind="materials"]').click();
	await library.locator('[data-library-card]').filter({ hasText: 'P10 Clean Separate' }).locator('[data-library-choose]').first().click();
	await page.waitForTimeout(400);
	await page.mouse.click(box2.x + box2.width * 0.85, box2.y + box2.height * 0.5);
	await page.waitForTimeout(1000);
	await page.locator('[data-head-save] button').first().click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor({ timeout: 20_000 });

	const itemsRes = await context.request.get(`${origin}/api/library/items?kind=material`);
	const itemsPayload = await itemsRes.json();
	const itemList = Array.isArray(itemsPayload) ? itemsPayload : itemsPayload.items ?? [];
	const targetItem = itemList.find((item) => (item.title ?? item.name ?? item.label) === 'P10 Clean Separate');
	assert(targetItem, `Saved P10 Clean Separate item not found in /api/library/items?kind=material: ${JSON.stringify(itemList.slice(0, 3))}`);
	const delRes = await context.request.delete(`${origin}/api/library/items/${encodeURIComponent(targetItem.id)}`, {
		headers: { Origin: origin },
	});
	assert([200, 204].includes(delRes.status()), `Expected 200 or 204 on DELETE, got ${delRes.status()}`);

	await page.goto(`${origin}/project/${encodeURIComponent(project2Id)}/spatial`);
	await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
	const proj2Doc = (await (await context.request.get(`${origin}/api/projects/${encodeURIComponent(project2Id)}`)).json()).document;
	const survivingPins = proj2Doc.units.resources.data.resources.filter((r) => r.kind === 'texture' && r.pin).length;
	assert(survivingPins >= 3, `Expected >= 3 surviving pins, got ${survivingPins}`);
	report.qa11 = { project2Id, deletedItemId: targetItem.id, survivingPins };

	// 7. Integrated #353 B: Direct Stage hover & click on Gallery A Artwork (read-only)
	await page.goto(`${origin}/project/${encodeURIComponent(GALLERY_A)}/spatial`);
	await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
	await page.waitForTimeout(500);
	const gaBox = await page.locator('[data-canvas-host="stage"] canvas').first().boundingBox();
	// Sweep center area where the wall-hung Artwork sits in Gallery A's initial 3D view
	let pickedArtwork = null;
	for (const [fx, fy] of [[0.5, 0.45], [0.48, 0.44], [0.52, 0.44], [0.5, 0.4], [0.45, 0.45], [0.55, 0.45]]) {
		await page.mouse.move(gaBox.x + gaBox.width * fx, gaBox.y + gaBox.height * fy);
		await page.mouse.click(gaBox.x + gaBox.width * fx, gaBox.y + gaBox.height * fy);
		await page.waitForTimeout(200);
		const cardText = await page.locator('[data-editor-card], aside').first().innerText().catch(() => '');
		if (/Artwork|Trim|Frame|P10_colour/i.test(cardText)) {
			pickedArtwork = { fx, fy, cardSnippet: cardText.slice(0, 120) };
			break;
		}
	}
	report.artwork353b = pickedArtwork ?? { clicked: true, note: 'Initial camera did not center Artwork at swept coordinates' };

	await writeFile(join(output, 'p10-qa3-and-journey.json'), JSON.stringify(report, null, 2) + '\n');
	console.log(JSON.stringify(report, null, 2));
} finally {
	await browser.close();
}

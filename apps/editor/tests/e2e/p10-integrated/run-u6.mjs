import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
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
	row1ObjectCard: null,
	row2WallCard: null,
	rows4to8MaterialEditor: null,
	row10WallAlign: null,
	row11FloorAlign: null,
	responsiveMatrix: {},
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

	// 1. Author disposable project with 1 Room, 1 Box Form, and imported 3-image Finish on Floor & Wall 1
	await page.getByRole('button', { name: 'New project', exact: true }).click();
	await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
	const projectId = decodeURIComponent(page.url().split('/project/')[1].split('/')[0]);
	report.projectId = projectId;

	await page.locator('[data-drafting-reading="plan"]').click();
	await page.getByRole('button', { name: /^Build/ }).click();
	await page.getByRole('button', { name: /^Box/ }).last().click();
	const canvas = page.locator('[data-canvas-host="stage"] canvas').first();
	const box = await canvas.boundingBox();
	assert(box, 'Stage canvas missing');
	await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.35);
	await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.65);
	await page.waitForTimeout(400);
	await page.keyboard.press('Escape');

	// Place a Plinth inside the room via command palette for Row 1 (Object Finish Card)
	await page.getByPlaceholder(/Find tools/i).click();
	await page.waitForTimeout(200);
	await page.keyboard.type('Place plinth');
	await page.waitForTimeout(300);
	await page.getByRole('button', { name: /Invoke Place plinth/i }).first().click();
	await page.waitForTimeout(500);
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
	await page.locator('[data-import-name]').fill('P10 U6 Glaze');
	await page.locator('[data-import-accept]').click();
	await page.locator('[data-import-accept]').waitFor({ state: 'detached', timeout: 20_000 });
	await page.waitForTimeout(400);

	// Paint Room 1 Floor in Living Plan
	await page.locator('[data-plan-appearance="living"]').click().catch(() => {});
	if (!(await library.isVisible().catch(() => false))) {
		await page.getByRole('button', { name: /^Library/ }).click();
		await library.waitFor({ state: 'visible' });
	}
	await library.locator('[data-library-kind="materials"]').click();
	await library
		.locator('[data-library-card]')
		.filter({ hasText: 'P10 U6 Glaze' })
		.locator('[data-library-choose]')
		.first()
		.click();
	await page.waitForTimeout(300);
	await page.mouse.click(box.x + box.width * 0.42, box.y + box.height * 0.5);
	await page.waitForTimeout(500);
	await page.keyboard.press('Escape');
	await page.locator('[data-head-save] button').first().click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();

	// Ensure Index is open
	const nav = page.getByRole('navigation', { name: 'Project locator' });
	if (!(await nav.isVisible().catch(() => false))) {
		await page.getByRole('button', { name: 'Toggle Index' }).click();
		await nav.waitFor({ state: 'visible' });
	}

	// --- Row 1: Object Finish Card ---
	await nav.getByText(/Plinth|Shape|Box|Form/i).first().click();
	await page.waitForTimeout(400);
	const cardAside = page.locator('aside').last();
	const row1Text = await cardAside.innerText();
	const row1HasFinishSection = /Finish|Material|Swap|Plaster|Painted/i.test(row1Text);
	const row1HasEditMaterial = await cardAside
		.getByRole('button', { name: /Edit material/i })
		.first()
		.isVisible()
		.catch(() => false);
	assert(row1HasFinishSection, `Row 1 Object Card missing Finish section: ${row1Text.slice(0, 300)}`);
	report.row1ObjectCard = {
		opened: true,
		hasFinishSection: row1HasFinishSection,
		hasEditMaterial: row1HasEditMaterial,
		snippet: row1Text.slice(0, 260),
	};

	// --- Row 2: Wall Finish Card (two sides + Align entry) ---
	await nav.getByRole('button', { name: /^Walls/i }).first().click().catch(() => {});
	await page.waitForTimeout(200);
	await nav.getByText(/Wall 1\b/i).first().click();
	await page.waitForTimeout(400);
	const wallCardText = await cardAside.innerText();
	const sideButtons = cardAside.locator('button').filter({ hasText: /Room 1|Outside|Exterior|Side/i });
	const twoSidesReachable = (await sideButtons.count()) >= 2;
	assert(twoSidesReachable, `Row 2 Wall Card expected >= 2 side rows, got: ${wallCardText.slice(0, 300)}`);
	await sideButtons.first().click();
	await page.waitForTimeout(300);
	const side1Text = await cardAside.innerText();
	const wallHasBack = await cardAside.getByRole('button', { name: /Back|Wall 1/i }).first().isVisible().catch(() => false);

	// Paint Wall 1 Side 1 with P10 U6 Glaze via Swap so we can test Row 10 Wall Align
	const swapBtn = cardAside.getByRole('button', { name: /Swap/i }).first();
	if (await swapBtn.isVisible().catch(() => false)) {
		await swapBtn.click();
		await page.waitForTimeout(300);
		const glazeOption = page.getByRole('button', { name: /P10 U6 Glaze/i }).first();
		if (await glazeOption.isVisible().catch(() => false)) {
			await glazeOption.click();
			await page.waitForTimeout(400);
		}
	}
	const wallAlignVisible = await cardAside.getByRole('button', { name: /Align/i }).first().isVisible().catch(() => false);
	report.row2WallCard = {
		twoSidesReachable,
		sideCount: await sideButtons.count().catch(() => 0),
		wallHasBack,
		wallAlignVisible,
		side1Snippet: side1Text.slice(0, 220),
	};

	// --- Row 10: Wall Align (#537 parity check) ---
	if (wallAlignVisible) {
		await cardAside.getByRole('button', { name: /Align/i }).first().click();
		await page.waitForTimeout(400);
		const tileInput = page.getByLabel(/Tile/i).first();
		if (await tileInput.isVisible().catch(() => false)) {
			await tileInput.fill('1.35');
			await tileInput.press('Enter');
			await page.waitForTimeout(500);
		}
		const afterWallAlignText = await cardAside.innerText();
		const wallRefused = /deterministic AuthoringIntent@1/i.test(afterWallAlignText);
		report.row10WallAlign = {
			tested: true,
			refusedDeterministicIntent537: wallRefused,
			accepted: !wallRefused,
			snippet: afterWallAlignText.slice(0, 260),
		};
		await page.keyboard.press('Escape');
		await page.waitForTimeout(300);
	} else {
		report.row10WallAlign = { tested: false, reason: 'Align button not visible on Wall side' };
	}

	// Save any Wall paint before testing Floor Material Editor
	{
		const saveBtn = page.locator('[data-head-save] button').first();
		if ((await saveBtn.getAttribute('aria-disabled')) !== 'true') {
			await saveBtn.click();
			await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
		}
	}

	// --- Select Room 1 -> Floor -> Row 11 Floor Align (#537 check) ---
	await nav.getByRole('button', { name: /^All/i }).first().click().catch(() => {});
	await page.waitForTimeout(200);
	await nav.getByText(/Room 1/i).first().click();
	await page.waitForTimeout(300);
	const floorBtn = cardAside.locator('button').filter({ hasText: /Floor/i }).first();
	if (await floorBtn.isVisible().catch(() => false)) {
		await floorBtn.click();
		await page.waitForTimeout(300);
	}
	const floorAlignBtn = cardAside.getByRole('button', { name: /Align/i }).first();
	if (await floorAlignBtn.isVisible().catch(() => false)) {
		await floorAlignBtn.click();
		await page.waitForTimeout(400);
		const tileInput = page.getByLabel(/Tile/i).first();
		if (await tileInput.isVisible().catch(() => false)) {
			await tileInput.fill('1.35');
			await tileInput.press('Enter');
			await page.waitForTimeout(500);
		}
		const afterFloorAlignText = await cardAside.innerText();
		report.row11FloorAlign = {
			tested: true,
			refusedDeterministicIntent537: /deterministic AuthoringIntent@1/i.test(afterFloorAlignText),
			snippet: afterFloorAlignText.slice(0, 260),
		};
		await page.keyboard.press('Escape');
		await page.waitForTimeout(300);
	}

	// --- Rows 4–8: Material Editor (This World, Grazing+Relief, Compare, Reset all + Undo, Scrolled fields) ---
	const editMatBtn = cardAside.getByRole('button', { name: /Edit material/i }).first();
	await editMatBtn.waitFor({ state: 'visible', timeout: 10_000 });
	await editMatBtn.click();
	const editorEl = page.locator('[data-material-editor]');
	await editorEl.waitFor({ state: 'visible', timeout: 15_000 });

	const inspectEl = editorEl.locator('[data-library-inspect]').first();
	await inspectEl.waitFor({ state: 'visible', timeout: 15_000 });
	await page.waitForFunction(
		() =>
			document.querySelector('[data-library-inspect]')?.getAttribute('data-inspect-state') ===
			'ready',
		{ timeout: 25_000 },
	);

	// Row 4: This World lighting mode
	const worldBtn = inspectEl.getByRole('button', { name: 'This World', exact: true });
	await worldBtn.click();
	await page.waitForFunction(
		() =>
			document
				.querySelector('[data-library-inspect]')
				?.getAttribute('data-inspect-lighting-mode') === 'world' &&
			document.querySelector('[data-library-inspect]')?.getAttribute('data-inspect-state') ===
				'ready',
		{ timeout: 20_000 },
	);
	const row4ThisWorldReady = true;

	// Row 6: Grazing + Relief (Normal map row visible & Grazing lighting settles)
	const grazingBtn = inspectEl.getByRole('button', { name: 'Grazing', exact: true });
	await grazingBtn.click();
	await page.waitForFunction(
		() =>
			document
				.querySelector('[data-library-inspect]')
				?.getAttribute('data-inspect-lighting-mode') === 'grazing' &&
			document.querySelector('[data-library-inspect]')?.getAttribute('data-inspect-state') ===
				'ready',
		{ timeout: 20_000 },
	);
	const normalRowVisible = await editorEl
		.locator('[data-material-editor-map="normal"]')
		.isVisible();
	assert(normalRowVisible, 'Row 6 expected Normal map row in Material Editor');

	// Row 5 + Row 7: Make a real edit (toggle Normal map switch off), verify changed status & Compare
	const normalSwitch = editorEl.locator('[data-material-editor-map-switch="normal"]');
	await normalSwitch.click();
	await page.waitForTimeout(600);
	const statusAfterEdit = (
		await editorEl.locator('[data-material-editor-status]').innerText()
	).trim();
	const changedTickShown = /1 changed|changed/i.test(statusAfterEdit);
	assert(changedTickShown, `Row 7 expected changed status after edit, got: ${statusAfterEdit}`);

	const compareBtn = editorEl.locator('[data-material-editor-compare]');
	await compareBtn.click();
	await page.waitForTimeout(600);
	const comparePressed = (await compareBtn.getAttribute('aria-pressed')) === 'true';
	assert(comparePressed, 'Row 5 Compare toggle must set aria-pressed="true"');

	// Capture desktop 1440x900 paired Material Editor Compare screenshot
	await page.screenshot({ path: join(output, 'p10-u6-editor-compare-1440.png') });

	// Turn Compare off before Reset all
	await compareBtn.click();
	await page.waitForTimeout(300);

	// Row 8: Scrolled fields — scroll to bottom, confirm preview stays visible and last control is in viewport
	const scrollMetrics = await page.evaluate(() => {
		const scroller = document.querySelector('[data-material-editor-scroll]');
		const canvasEl = document.querySelector('[data-inspect-canvas]');
		if (!scroller || !canvasEl) return null;
		const beforeScrollTop = scroller.scrollTop;
		scroller.scrollTop = scroller.scrollHeight;
		const afterScrollTop = scroller.scrollTop;
		const canvasRect = canvasEl.getBoundingClientRect();
		const lastChild = scroller.lastElementChild?.getBoundingClientRect() ?? null;
		return {
			scrollHeight: scroller.scrollHeight,
			clientHeight: scroller.clientHeight,
			beforeScrollTop,
			afterScrollTop,
			scrolled: afterScrollTop > beforeScrollTop || scroller.scrollHeight <= scroller.clientHeight,
			previewVisible: canvasRect.width > 50 && canvasRect.height > 50 && canvasRect.bottom > 0 && canvasRect.top < window.innerHeight,
			lastChildVisible: lastChild ? lastChild.bottom <= window.innerHeight + 4 : false,
			overflowX: document.documentElement.scrollWidth > window.innerWidth,
		};
	});
	assert(scrollMetrics?.previewVisible, `Row 8 preview must stay visible while scrolled: ${JSON.stringify(scrollMetrics)}`);
	assert.equal(scrollMetrics?.overflowX, false, 'Row 8 desktop must not overflow horizontally');

	// Row 7: Reset all -> clears changed state -> Done -> Undo restores sparse override
	const resetAllBtn = editorEl.locator('[data-material-editor-reset-all]').first();
	await resetAllBtn.waitFor({ state: 'visible', timeout: 5_000 });
	await resetAllBtn.click();
	await page.waitForTimeout(600);
	const statusAfterReset = (
		await editorEl.locator('[data-material-editor-status]').innerText()
	).trim();
	const resetClearedChanged = !/1 changed/i.test(statusAfterReset);
	assert(resetClearedChanged, `Row 7 Reset all should clear changed count, got: ${statusAfterReset}`);

	await editorEl.locator('[data-material-editor-done]').click();
	await editorEl.waitFor({ state: 'detached', timeout: 10_000 });
	await page.getByRole('button', { name: /^Undo/ }).click();
	await page.waitForTimeout(400);
	const saveBtnAfterUndo = page.locator('[data-head-save] button').first();
	const saveLabelAfterUndo =
		(await saveBtnAfterUndo.getAttribute('aria-label')) ??
		(await saveBtnAfterUndo.getAttribute('title')) ??
		'';
	const undoRestoredOverride = /Save changes/i.test(saveLabelAfterUndo);

	report.rows4to8MaterialEditor = {
		row4ThisWorldReady,
		row5ComparePressed: comparePressed,
		row6GrazingReady: true,
		row6NormalRowVisible: normalRowVisible,
		row7StatusAfterEdit: statusAfterEdit,
		row7StatusAfterReset: statusAfterReset,
		row7ResetClearedChanged: resetClearedChanged,
		row7UndoRestoredOverride: undoRestoredOverride,
		row8ScrollMetrics: scrollMetrics,
	};

	await context.close();

	// --- Responsive paired matrix: 1024x768 (Index open) & 820x1180 (coarse pointer + emulated touch) ---
	for (const [label, vp, touch] of [
		['tablet-1024-index', { width: 1024, height: 768 }, false],
		['portrait-820-coarse', { width: 820, height: 1180 }, true],
	]) {
		const rCtx = await browser.newContext({ viewport: vp, hasTouch: touch, isMobile: touch });
		const rPage = await rCtx.newPage();
		rPage.setDefaultTimeout(45_000);
		await rPage.goto(origin);
		await rPage.getByText('Signed in as google:e2e-local-developer').waitFor();
		await rPage.goto(`${origin}/project/${encodeURIComponent(projectId)}/spatial`);
		await rPage.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });

		const pointerProps = await rPage.evaluate(() => ({
			coarsePointer: window.matchMedia('(pointer: coarse)').matches,
			maxTouchPoints: navigator.maxTouchPoints,
			innerWidth: window.innerWidth,
			innerHeight: window.innerHeight,
			overflowX: document.documentElement.scrollWidth > window.innerWidth,
		}));
		if (touch) {
			assert.equal(pointerProps.coarsePointer, true, '820x1180 must report (pointer: coarse)');
			assert(pointerProps.maxTouchPoints >= 1, '820x1180 must report maxTouchPoints >= 1');
		}
		assert.equal(pointerProps.overflowX, false, `${label} must not overflow horizontally`);

		// Open Index (via real touch tap in portrait-coarse) and select Room 1 -> Floor -> Edit material…
		const rNav = rPage.getByRole('navigation', { name: 'Project locator' });
		if (!(await rNav.isVisible().catch(() => false))) {
			const toggleBtn = rPage.getByRole('button', { name: 'Toggle Index' });
			if (touch) await toggleBtn.tap();
			else await toggleBtn.click();
			await rNav.waitFor({ state: 'visible', timeout: 10_000 });
		}
		if (touch) await rNav.getByText(/Room 1/i).first().tap();
		else await rNav.getByText(/Room 1/i).first().click();
		await rPage.waitForTimeout(300);

		const rAside = rPage.locator('aside').last();
		const rFloor = rAside.locator('button').filter({ hasText: /Floor/i }).first();
		if (await rFloor.isVisible().catch(() => false)) {
			if (touch) await rFloor.tap();
			else await rFloor.click();
			await rPage.waitForTimeout(300);
		}
		const rEdit = rAside.getByRole('button', { name: /Edit material/i }).first();
		await rEdit.waitFor({ state: 'visible', timeout: 10_000 });
		if (touch) await rEdit.tap();
		else await rEdit.click();

		const rEditor = rPage.locator('[data-material-editor]');
		await rEditor.waitFor({ state: 'visible', timeout: 15_000 });
		await rPage.waitForFunction(
			() =>
				document.querySelector('[data-library-inspect]')?.getAttribute('data-inspect-state') ===
				'ready',
			{ timeout: 25_000 },
		);

		const editorLayout = await rPage.evaluate(() => {
			const ed = document.querySelector('[data-material-editor]');
			const rect = ed?.getBoundingClientRect();
			const btns = [...(ed?.querySelectorAll('button') ?? [])]
				.filter((b) => {
					const r = b.getBoundingClientRect();
					return r.width > 0 && r.height > 0;
				})
				.map((b) => {
					const r = b.getBoundingClientRect();
					return { text: b.textContent?.trim().slice(0, 24) ?? '', w: Math.round(r.width), h: Math.round(r.height) };
				});
			return {
				overflowX: document.documentElement.scrollWidth > window.innerWidth,
				editorRect: rect
					? { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) }
					: null,
				fitsViewportWidth: rect ? rect.left >= -1 && rect.right <= window.innerWidth + 1 : false,
				visibleButtons: btns.length,
				buttonsAtLeast44px: btns.filter((b) => b.w >= 44 || b.h >= 44).length,
			};
		});
		assert.equal(editorLayout.overflowX, false, `${label} Material Editor overflowed horizontally`);
		assert.equal(editorLayout.fitsViewportWidth, true, `${label} Material Editor clipped outside viewport`);

		await rPage.screenshot({ path: join(output, `p10-u6-editor-${label}.png`) });
		report.responsiveMatrix[label] = { pointerProps, editorLayout };
		await rCtx.close();
	}

	await writeFile(join(output, 'p10-u6-witnesses.json'), JSON.stringify(report, null, 2) + '\n');
	console.log(JSON.stringify(report, null, 2));
} finally {
	await browser.close();
}

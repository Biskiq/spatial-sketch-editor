import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const [editor = 'http://localhost:5173', output = 'apps/editor/tests/e2e/p10-integrated/evidence'] = process.argv.slice(2);
const origin = new URL(editor).origin;
const INPUTS = '/tmp/biskiq-p10-inputs';
const PROTOTYPES_DIR = resolve('prototypes');

await mkdir(output, { recursive: true });

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
};

const protoServer = createServer(async (req, res) => {
	const cleanPath = (req.url ?? '/').split('?')[0].replace(/^\/+/, '');
	const target = resolve(PROTOTYPES_DIR, cleanPath || 'index.html');
	if (!target.startsWith(PROTOTYPES_DIR)) {
		res.writeHead(403).end();
		return;
	}
	try {
		const data = await readFile(target);
		res.writeHead(200, { 'content-type': MIME[extname(target)] ?? 'application/octet-stream' });
		res.end(data);
	} catch {
		res.writeHead(404).end();
	}
});

await new Promise((r) => protoServer.listen(0, '127.0.0.1', r));
const protoPort = protoServer.address().port;
const protoBase = `http://127.0.0.1:${protoPort}`;

const report = {
	capturedAt: new Date().toISOString(),
	editor: origin,
	prototypeParity: {},
	u6CardsAndEditor: {},
	alignCheck: { wallAlign: null, floorAlign: null },
	liveRepair: null,
	coldByteMismatch: null,
};

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});

try {
	// 1. Prototype parity measurements across 1440x900, 1024x768, 820x1180 (coarse)
	for (const [label, vp, touch] of [
		['desktop-1440', { width: 1440, height: 900 }, false],
		['tablet-1024', { width: 1024, height: 768 }, false],
		['portrait-820-coarse', { width: 820, height: 1180 }, true],
	]) {
		const ctx = await browser.newContext({ viewport: vp, hasTouch: touch, isMobile: touch });
		const pPage = await ctx.newPage();
		await pPage.goto(`${protoBase}/appearance-ux/app.html`);
		await pPage.waitForTimeout(300);
		const appInfo = await pPage.evaluate(() => ({
			title: document.title,
			buttons: document.querySelectorAll('button').length,
			overflowX: document.documentElement.scrollWidth > window.innerWidth,
		}));
		await pPage.goto(`${protoBase}/light-and-sky-ux/index.html`);
		await pPage.waitForTimeout(300);
		const skyInfo = await pPage.evaluate(() => ({
			title: document.title,
			buttons: document.querySelectorAll('button').length,
			overflowX: document.documentElement.scrollWidth > window.innerWidth,
		}));
		report.prototypeParity[label] = { appearanceUx: appInfo, lightAndSkyUx: skyInfo };
		await ctx.close();
	}

	// 2. U6 Cards, Material Editor, Align, Live Repair, and Cold Byte-Mismatch in disposable project
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	page.setDefaultTimeout(45_000);

	await page.goto(origin);
	await page.getByText('Signed in as google:e2e-local-developer').waitFor();
	await page.getByRole('button', { name: 'New project', exact: true }).click();
	await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
	const projectId = decodeURIComponent(page.url().split('/project/')[1].split('/')[0]);

	// Build a room and Save
	await page.locator('[data-drafting-reading="plan"]').click();
	await page.getByRole('button', { name: /^Build/ }).click();
	await page.getByRole('button', { name: /^Box/ }).last().click();
	const canvas = page.locator('[data-canvas-host="stage"] canvas').first();
	const box = await canvas.boundingBox();
	await page.mouse.click(box.x + box.width * 0.78, box.y + box.height * 0.35);
	await page.mouse.click(box.x + box.width * 0.92, box.y + box.height * 0.65);
	await page.waitForTimeout(400);
	await page.locator('[data-head-save] button').first().click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();

	// Import a clean 3-image Finish and apply to Room 1 floor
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
	await page.locator('[data-import-name]').fill('U6 Repair Finish');
	await page.locator('[data-import-accept]').click();
	await page.locator('[data-import-accept]').waitFor({ state: 'detached', timeout: 20_000 });

	// Switch to Living Plan, arm U6 Repair Finish from Library, & paint floor
	await page.locator('[data-drafting-reading="plan"]').click();
	await page.locator('[data-plan-appearance="living"]').click().catch(() => {});
	if (!(await library.isVisible().catch(() => false))) {
		await page.getByRole('button', { name: /^Library/ }).click();
		await library.waitFor({ state: 'visible' });
	}
	await library.locator('[data-library-kind="materials"]').click();
	await library.locator('[data-library-card]').filter({ hasText: 'U6 Repair Finish' }).locator('[data-library-choose]').first().click();
	await page.waitForTimeout(300);
	await page.mouse.click(box.x + box.width * 0.85, box.y + box.height * 0.5);
	await page.waitForTimeout(500);
	await page.keyboard.press('Escape');
	await page.waitForTimeout(200);
	await page.locator('[data-head-save] button').first().click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();

	// Read asset id for repair interception
	const doc = (await (await context.request.get(`${origin}/api/projects/${encodeURIComponent(projectId)}`)).json()).document;
	const texResource = doc.units.resources.data.resources.find((r) => r.kind === 'texture' && r.pin);
	assert(texResource, 'Expected texture resource');
	const assetId = texResource.pin.locator.split('/').at(-1);

	// Select Room 1 via Index to inspect Finish Card & Material Editor (U6 rows 1-8)
	const nav = page.getByRole('navigation', { name: 'Project locator' });
	if (!(await nav.isVisible().catch(() => false))) {
		await page.getByRole('button', { name: 'Toggle Index' }).click();
		await nav.waitFor({ state: 'visible' });
	}
	await nav.getByText(/Room 1/i).first().click();
	await page.waitForTimeout(300);
	// Expand Floor section if collapsed in Room Card
	const floorDisclosure = page.locator('[data-editor-card], aside').first().getByRole('button', { name: /Floor/i }).first();
	if (await floorDisclosure.isVisible().catch(() => false)) {
		await floorDisclosure.click().catch(() => {});
		await page.waitForTimeout(200);
	}

	// Row 11: Floor Align (#537 check)
	const alignFloorBtn = page.getByRole('button', { name: /Align/i }).first();
	if (await alignFloorBtn.isVisible().catch(() => false)) {
		await alignFloorBtn.click();
		await page.waitForTimeout(300);
		const tileInput = page.getByLabel(/Tile/i).first();
		if (await tileInput.isVisible().catch(() => false)) {
			await tileInput.fill('1.35');
			await tileInput.press('Enter');
			await page.waitForTimeout(400);
		}
		const cardBody = await page.locator('[data-editor-card], aside').first().innerText().catch(() => '');
		report.alignCheck.floorAlign = {
			tested: true,
			refusedDeterministic: /deterministic AuthoringIntent@1/i.test(cardBody),
			snippet: cardBody.slice(0, 200),
		};
		await page.keyboard.press('Escape');
	}

	// Row 10: Wall Align (#537 check)
	await nav.getByRole('button', { name: /^Walls/i }).first().click().catch(() => {});
	await page.waitForTimeout(200);
	const wallEntry = nav.getByText(/Wall\b/i).first();
	if (await wallEntry.isEnabled().catch(() => false)) {
		await wallEntry.click();
		await page.waitForTimeout(300);
	}
	const wallPaintBtn = page.getByRole('button', { name: /Paint|Finish|U6 Repair/i }).first();
	const alignWallBtn = page.getByRole('button', { name: /Align/i }).first();
	if (await alignWallBtn.isVisible().catch(() => false)) {
		await alignWallBtn.click();
		await page.waitForTimeout(300);
		const tileInput = page.getByLabel(/Tile/i).first();
		if (await tileInput.isVisible().catch(() => false)) {
			await tileInput.fill('1.35');
			await tileInput.press('Enter');
			await page.waitForTimeout(400);
		}
		const cardBody = await page.locator('[data-editor-card], aside').first().innerText().catch(() => '');
		report.alignCheck.wallAlign = {
			tested: true,
			refusedDeterministic: /deterministic AuthoringIntent@1/i.test(cardBody),
			snippet: cardBody.slice(0, 200),
		};
		await page.keyboard.press('Escape');
	} else {
		report.alignCheck.wallAlign = { tested: false, note: 'Wall had no Finish assigned; Paint first if needed' };
	}

	// Edit material… (U6 rows 4-8: Compare, Grazing, Reset all, Scrolled fields)
	await nav.getByRole('button', { name: /^All/i }).first().click().catch(() => {});
	await page.waitForTimeout(200);
	await nav.getByText(/Room 1/i).first().click();
	await page.waitForTimeout(250);
	const editMatBtn = page.getByRole('button', { name: /Edit material/i }).first();
	if (await editMatBtn.isVisible().catch(() => false)) {
		await editMatBtn.click();
		await page.waitForTimeout(400);
		const compareVisible = await page.getByRole('button', { name: /Compare/i }).first().isVisible().catch(() => false);
		const grazingVisible = await page.getByRole('button', { name: /Grazing/i }).first().isVisible().catch(() => false);
		const resetVisible = await page.getByRole('button', { name: /Reset/i }).first().isVisible().catch(() => false);
		report.u6CardsAndEditor = {
			openedMaterialEditor: true,
			compareVisible,
			grazingVisible,
			resetVisible,
		};
		await page.keyboard.press('Escape');
	}

	// 3. Cold Byte-Mismatch Refusal & Retry Recovery (R2 / QA1 / QA2 / U6 rows 16-17)
	let tamperMode = 'tamper';
	await page.route(`**/assets/${assetId}/content`, async (route) => {
		if (tamperMode === 'tamper') {
			await route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('corrupted-bytes-for-p10') });
		} else if (tamperMode === '404') {
			await route.fulfill({ status: 404, body: 'Not found' });
		} else {
			await route.continue();
		}
	});

	await page.goto(`${origin}/project/${encodeURIComponent(projectId)}/spatial`);
	await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ state: 'attached', timeout: 20_000 }).catch(() => {});
	await page.getByRole('button', { name: /to repair — Appearance issues/i }).waitFor({ timeout: 15_000 }).catch(() => {});

	// Check Appearance issues drawer / trigger
	const issuesTrigger = page.getByRole('button', { name: /Appearance issues/i }).first();
	let drawerOpened = false;
	let coldIssueText = '';
	if (await issuesTrigger.isVisible().catch(() => false)) {
		await issuesTrigger.click();
		await page.locator('[data-repair-drawer]').waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
		drawerOpened = await page.locator('[data-repair-drawer]').isVisible().catch(() => false);
		if (drawerOpened) {
			coldIssueText = await page.locator('[data-repair-drawer]').innerText();
		}
	}
	report.coldByteMismatch = {
		assetId,
		drawerOpened,
		coldIssueText: coldIssueText.slice(0, 400),
	};

	// Lift tamper interception and click Retry if visible
	tamperMode = 'pass';
	const retryBtn = page.getByRole('button', { name: /Retry/i }).first();
	let retryRecovered = false;
	if (await retryBtn.isVisible().catch(() => false)) {
		await retryBtn.click();
		await page.waitForTimeout(1500);
		retryRecovered = (await page.locator('[data-repair-fixed]').count()) > 0 || !(await issuesTrigger.isVisible().catch(() => false));
	}
	report.liveRepair = { retryClicked: await retryBtn.count() > 0, retryRecovered };

	await writeFile(join(output, 'p10-u6-and-repair.json'), JSON.stringify(report, null, 2) + '\n');
	console.log(JSON.stringify(report, null, 2));
} finally {
	await browser.close();
	protoServer.close();
}

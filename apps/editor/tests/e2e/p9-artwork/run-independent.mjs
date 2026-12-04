/**
 * P9 production browser witnesses. Use the local stack with auto auth and a
 * saved project with 40 verified images, a placed EXIF 6.jpg and a captured Experience view.
 * Usage: node apps/editor/tests/e2e/p9-artwork/run-independent.mjs PROJECT_URL OUT_DIR
 * Pass the local editor origin instead of PROJECT_URL to seed a fresh gallery.
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { seedGallery } from './seed-gallery.mjs';

const [input, output] = process.argv.slice(2);
let projectUrl = input;
assert(projectUrl && output, 'Provide the saved local project URL and output directory.');
await mkdir(output, { recursive: true });
const decodePick = await readFile(new URL('./decoded-pick.js', import.meta.url), 'utf8');
const results = [];
// A replaced source is a new verified original in the project's Artwork shelf.
let extraProjectImages = 0;
// When the harness seeds from the editor origin, each backend gets its own
// project so the finish-assignment wall never changes the next backend's view.
const seedPerBackend = new URL(input).pathname === '/';
const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
try {
	for (const backend of ['webgpu', 'webgl2']) {
		if (seedPerBackend && backend !== 'webgpu') {
			projectUrl = input;
			extraProjectImages = 0;
		}
		const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
		try {
			if (backend === 'webgl2') {
				await context.addInitScript(() => {
					Object.defineProperty(navigator, 'gpu', { configurable: true, get: () => undefined });
				});
			}
			const page = await context.newPage();
			page.setDefaultTimeout(60_000);
			const errors = [];
			page.on('pageerror', (error) => errors.push(error.message));
			await page.goto(new URL('/', projectUrl).href);
			await page.getByRole('button', { name: 'Projects', exact: true }).waitFor();
			if (new URL(projectUrl).pathname === '/') projectUrl = await seedGallery(page);
			await page.goto(projectUrl, { waitUntil: 'domcontentloaded' });
			const stage = page.locator('[data-canvas-host="stage"][data-phase="ready"]');
			try {
				await stage.waitFor({ timeout: 120_000 });
			} catch (error) {
				const canvas = page.locator('[data-canvas-host="stage"]');
				console.error('Stage startup', {
					url: page.url(),
					phase: await canvas.evaluateAll((nodes) => nodes.map((node) => node.dataset.phase)),
					body: await page.locator('body').innerText(),
					errors,
				});
				throw error;
			}
			assert.equal(await stage.getAttribute('data-backend'), backend);
			const picking = await page.evaluate(decodePick);
			await page.getByRole('button', { name: 'Artwork EXIF 6.jpg.' }).click();
			await page.getByRole('textbox', { name: 'Height cm' }).waitFor();
			const trim = await exerciseTrim(page, stage, backend);
			const sourceDisplay = await exerciseSourceDisplay(page, backend);
			const mountedPicking = await exerciseMountedPicking(page, backend);
			const useAsFinish = await exerciseUseAsFinish(page, stage, backend);
			const pendingContent = new Set();
			let peakContent = 0;
			let largestShelf = 0;
			page.on('request', (request) => {
				if (!/\/assets\/[^/]+\/content(?:\?|$)/.test(request.url())) return;
				pendingContent.add(request);
				peakContent = Math.max(peakContent, pendingContent.size);
			});
			page.on('requestfinished', (request) => pendingContent.delete(request));
			page.on('requestfailed', (request) => pendingContent.delete(request));
			// One terminal-looking thumbnail read fails, then Retry recovers it.
			let failurePending = true;
			let notifyFailed;
			const failedOnce = new Promise((resolve) => (notifyFailed = resolve));
			await page.route(/\/assets\/[^/]+\/content(?:\?|$)/, async (route) => {
				if (failurePending) {
					failurePending = false;
					const assetId = /\/assets\/([^/]+)\/content/.exec(route.request().url())?.[1] ?? '';
					await route.abort('failed');
					notifyFailed(assetId);
					return;
				}
				await route.continue();
			});
			await page.locator('[data-world-library-key]').click();
			await page.locator('[data-library-kind=artwork]').click();
			assert.equal(
				await page.locator('[data-library-artwork]').count(),
				40 + extraProjectImages,
				'The shelf keeps every seeded original plus each replacement source.'
			);
			const failedAsset = await failedOnce;
			assert(failedAsset.length > 0, 'One shelf thumbnail read must fail for the Retry witness.');
			const failedRow = page.locator('article').filter({
				has: page.locator(`[data-library-artwork="${failedAsset}"]`)
			});
			await failedRow.getByRole('status').waitFor();
			const reason = await failedRow.getByRole('status').innerText();
			assert.match(reason, /Cloud request failed/);
			const retry = failedRow.getByRole('button', { name: 'Retry thumbnail' });
			await retry.waitFor();
			await page.screenshot({ path: join(output, `thumbnail-retry-${backend}.png`) });
			await retry.click();
			await failedRow.locator('canvas').waitFor({ state: 'attached' });
			await failedRow.getByRole('status').waitFor({ state: 'hidden' });
			const shelfRetry = { assetId: failedAsset, reason, retry: true, recovered: true };
			const thumbnails = page.locator('.artwork canvas');
			await thumbnails.first().waitFor({ state: 'attached' });
			const first = await thumbnails.first().elementHandle();
			const counts = [];
			const scroller = page.locator('.lb-grid-wrap');
			for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
				await scroller.evaluate((node, value) => {
					node.scrollTop = value * (node.scrollHeight - node.clientHeight);
				}, fraction);
				await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
				const sizes = await thumbnails.evaluateAll((nodes) => nodes.map((node) => [node.width, node.height]));
				assert(sizes.length <= 32);
				assert(sizes.every(([width, height]) => width <= 128 && height <= 128));
				counts.push(sizes.length);
				largestShelf = Math.max(largestShelf, sizes.length);
			}
			await page.waitForFunction((node) => !node.isConnected && node.width === 0, first);
			await thumbnails.first().waitFor({ state: 'attached' });
			await page.screenshot({ path: join(output, `gallery-${backend}.png`) });
			await page.locator('[data-world-library-key]').click();
			assert.equal(await thumbnails.count(), 0);
			assert(peakContent > 0 && peakContent <= 2);
			assert(largestShelf > 0);
			const replacement = await exerciseReplaceAndUndo(page, stage, backend, trim.fittedHeightCm);
			extraProjectImages += 1;
			await resetTrim(page, stage);
			assert.equal(await page.getByRole('textbox', { name: 'Height cm' }).inputValue(), '66.6667');
			await page.screenshot({ path: join(output, `exif-${backend}.png`) });
			assert.deepEqual(errors, []);
			results.push({
				backend,
				picking,
				trim,
				sourceDisplay,
				mountedPicking,
				replacement,
				useAsFinish,
				shelfRetry,
				thumbnailCounts: counts,
				peakContent,
				errors,
			});
		} finally {
			await context.close();
		}
	}
} finally {
	await browser.close();
	await writeFile(join(output, 'independent.json'), JSON.stringify(results, null, 2) + '\n');
}
console.log(JSON.stringify(results, null, 2));

async function exerciseTrim(page, stage, backend) {
	const artwork = page.getByRole('button', { name: 'Artwork EXIF 6.jpg.' });
	const height = page.getByRole('textbox', { name: 'Height cm' });
	const open = page.getByRole('button', { name: 'Crop and Straighten' });
	const editor = page.getByRole('region', { name: 'Crop and Straighten', exact: true });
	const action = (name) => editor.getByRole('button', { name, exact: true });
	const slider = editor.getByRole('slider');
	const save = async () => {
		const button = page.getByRole('button', { name: /Save changes|Save to Cloud/ });
		if ((await button.count()) === 0) return;
		await button.first().click();
		await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
	};
	await open.click();
	const landscape = await readTrimSource(editor);
	assertSourceAspect(landscape, 1.5, 'landscape original');
	assert(landscape.box.width > landscape.box.height);
	await page.screenshot({ path: join(output, `trim-source-landscape-${backend}.png`) });
	await action('Reset').click();
	await action('Apply').click();
	assert.equal(await height.inputValue(), '66.6667');

	async function gesture() {
		await open.click();
		const edge = await action('Crop right').boundingBox();
		const x = edge.x + edge.width / 2;
		const y = edge.y + edge.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x - 32, y, { steps: 8 });
		await page.mouse.up();
		await slider.press('End');
		assert.equal(await slider.inputValue(), '15');
	}
	await gesture();
	await action('Cancel').click();
	assert.equal(await height.inputValue(), '66.6667');
	await gesture();
	await page.keyboard.press('Escape');
	await editor.waitFor({ state: 'hidden' });
	assert.equal(await height.inputValue(), '66.6667');
	await gesture();
	const previewHeight = await height.inputValue();
	assert(Number(previewHeight) > 66.6667);
	await page.screenshot({ path: join(output, `trim-preview-${backend}.png`) });
	await action('Apply').click();
	await editor.waitFor({ state: 'hidden' });
	const fitted = await height.inputValue();
	assert.equal(fitted, previewHeight);
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	assert.equal(await height.inputValue(), '66.6667');
	await page.getByRole('button', { name: 'Redo', exact: true }).click();
	assert.equal(await height.inputValue(), fitted);
	await save();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
	await page.reload();
	await stage.waitFor();
	await artwork.click();
	assert.equal(await height.inputValue(), fitted);
	await open.click();
	assert.equal(await slider.inputValue(), '15');
	await action('Cancel').click();
	await page.screenshot({ path: join(output, `trim-reopened-${backend}.png`) });

	await page.getByRole('button', { name: 'Experience', exact: true }).click();
	await page.locator('[data-head-preview-button]').click();
	const visitor = page.locator('[aria-label="Visitor preview"] [data-canvas-host][data-phase="ready"]');
	await visitor.waitFor({ timeout: 90_000 });
	assert.equal(await visitor.getAttribute('data-backend'), backend);
	await page.getByRole('button', { name: /Explore freely/ }).click();
	const closePlaces = page.getByRole('button', { name: 'Close Places' });
	if (await closePlaces.isVisible()) await closePlaces.click();
	await page.evaluate(() => Promise.all(document.getAnimations()
		.filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime))
		.map((animation) => animation.finished.catch(() => {}))));
	await page.screenshot({ path: join(output, `trim-visitor-${backend}.png`) });
	await page.reload();
	await stage.waitFor();
	await page.getByRole('button', { name: 'World', exact: true }).click();
	await artwork.click();
	assert.equal(await height.inputValue(), fitted);
	await open.click();
	assert.equal(await slider.inputValue(), '15');
	await action('Cancel').click();
	return { fittedHeightCm: Number(fitted), visitorBackend: backend, landscape };
}

async function readTrimSource(editor) {
	const canvas = editor.locator('[data-artwork-source]');
	await editor.locator('[data-artwork-source-status="ready"]').waitFor({ timeout: 60_000 });
	const frame = editor.locator('[data-artwork-source-frame]');
	const box = await frame.boundingBox();
	const aspect = Number(await frame.getAttribute('data-artwork-source-aspect'));
	const size = await canvas.evaluate((node) => [node.width, node.height]);
	return { aspect, box, canvas: { width: size[0], height: size[1] } };
}

function assertSourceAspect(display, expected, label) {
	assert(Math.abs(display.aspect - expected) < 0.02, `${label} aspect ${display.aspect}`);
	const rendered = display.box.width / display.box.height;
	assert(Math.abs(rendered - display.aspect) < 0.02, `${label} rendered aspect ${rendered}`);
	const intrinsic = display.canvas.width / display.canvas.height;
	assert(Math.abs(intrinsic - display.aspect) < 0.02, `${label} canvas aspect ${intrinsic}`);
}

async function exerciseSourceDisplay(page, backend) {
	const height = page.getByRole('textbox', { name: 'Height cm' });
	const open = page.getByRole('button', { name: 'Crop and Straighten' });
	const editor = page.getByRole('region', { name: 'Crop and Straighten', exact: true });
	const action = (name) => editor.getByRole('button', { name, exact: true });

	await page.getByRole('button', { name: 'Artwork Portrait quadrants.png.' }).click();
	await height.waitFor();
	await open.click();
	const portrait = await readTrimSource(editor);
	const displayCanvas = await editor.locator('[data-artwork-source]').elementHandle();
	assertSourceAspect(portrait, 90 / 130, 'portrait original');
	assert(portrait.box.height > portrait.box.width);
	const quadrants = await editor.locator('[data-artwork-source]').evaluate((canvas) => {
		const context = canvas.getContext('2d');
		const at = (x, y) =>
			Array.from(context.getImageData(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1).data).slice(0, 3).join(',');
		return [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)];
	});
	assert.equal(new Set(quadrants).size, 4, 'The oriented source must show all four quadrants.');
	await page.screenshot({ path: join(output, `trim-source-portrait-${backend}.png`) });
	await action('Cancel').click();
	await page.waitForFunction(
		(node) => !node.isConnected || (node.width === 0 && node.height === 0),
		displayCanvas,
	);
	return { portrait, landscape: null, quadrants: quadrants.length, released: true };
}

async function exerciseMountedPicking(page, backend) {
	const height = page.getByRole('textbox', { name: 'Height cm' });
	const cutout = page.getByRole('button', { name: 'Artwork Cutout window.png.' });
	await cutout.click();
	await height.waitFor();
	const grips = page.getByRole('button', { name: 'Resize Artwork' });
	await grips.first().waitFor();
	const corners = await grips.evaluateAll((nodes) =>
		nodes.map((node) => {
			const rect = node.getBoundingClientRect();
			return [rect.x + rect.width / 2, rect.y + rect.height / 2];
		}),
	);
	assert.equal(corners.length, 4, 'A selected Artwork must expose its four Stage grips.');
	// The overlay orders its corners BL, TL, TR, BR (world y is up, screen y down).
	const [bl, tl, tr, br] = corners;
	const at = (s, t) => [
		(1 - s) * (1 - t) * tl[0] + s * (1 - t) * tr[0] + s * t * br[0] + (1 - s) * t * bl[0],
		(1 - s) * (1 - t) * tl[1] + s * (1 - t) * tr[1] + s * t * br[1] + (1 - s) * t * bl[1],
	];
	const hole = at(0.3, 0.5);
	const opaque = at(0.5, 0.08);
	const fault = at(0.5, 0.9);
	const click = async ([x, y]) => page.mouse.click(x, y);
	const portrait = page.getByRole('button', { name: 'Artwork Portrait quadrants.png.' });
	const selectedName = async () => {
		const name = page.locator('[aria-label="Selected subject"] h2.name');
		return (await name.count()) === 0 ? '' : (await name.first().innerText()).trim();
	};
	const waitSelected = (name) =>
		page.waitForFunction((expected) =>
			document.querySelector('[aria-label="Selected subject"] h2.name')?.textContent?.trim() === expected,
			name,
			{ timeout: 5000 },
		);

	// Select a known other subject, then click through the cutout's clear centre.
	await portrait.click();
	await waitSelected('Portrait quadrants.png');
	await click(hole);
	await page.waitForTimeout(350);
	assert.notEqual(await selectedName(), 'Cutout window.png', 'A clear texel must not pick the cutout.');
	await click(opaque);
	await waitSelected('Cutout window.png');

	let notice = '';
	let status = '';
	let retry = null;
	await portrait.click();
	await waitSelected('Portrait quadrants.png');
	await injectAlphaFault(page);
	try {
		await click(fault);
		const noticeNode = page.locator('p.stage-note[role="status"]');
		await noticeNode.waitFor();
		notice = await noticeNode.innerText();
		assert.match(notice, /Artwork image transparency could not be read for picking/);
		assert.notEqual(await selectedName(), 'Cutout window.png');
		await cutout.click();
		await waitSelected('Cutout window.png');
		const statusNode = page.locator('[data-artwork-picking-unavailable]');
		await statusNode.waitFor();
		status = await statusNode.innerText();
		assert.match(status, /Transparent pixels can’t be picked/);
		retry = page.getByRole('button', { name: 'Retry image', exact: true });
		await retry.waitFor();
		await page.screenshot({ path: join(output, `picking-failure-${backend}.png`) });
	} finally {
		await restoreAlphaFault(page);
	}
	await retry.click();
	await page.locator('[data-artwork-picking-unavailable]').waitFor({ state: 'hidden' });
	await page.waitForTimeout(1200);
	await portrait.click();
	await waitSelected('Portrait quadrants.png');
	await click(hole);
	await page.waitForTimeout(350);
	assert.notEqual(await selectedName(), 'Cutout window.png', 'Retry must restore transparent pass-through.');
	let recovered = false;
	for (let attempt = 0; attempt < 20; attempt++) {
		await click(opaque);
		if ((await selectedName()) === 'Cutout window.png') {
			recovered = true;
			break;
		}
		await page.waitForTimeout(250);
	}
	assert(recovered, 'Retry image must restore picking on the same mounted Stage.');
	await page.screenshot({ path: join(output, `picking-retry-${backend}.png`) });
	return {
		corners: corners.length,
		transparentPassThrough: true,
		opaquePicked: true,
		notice,
		status,
		retry: true,
		recovered: true,
	};
}

async function injectAlphaFault(page) {
	await page.evaluate(() => {
		const original = CanvasRenderingContext2D.prototype.getImageData;
		window.__p9AlphaReadback = original;
		CanvasRenderingContext2D.prototype.getImageData = function (x, y, width, height) {
			// Only the Artwork alpha cache reads through its 64 px scratch canvas.
			if (this.canvas?.width === 64 && this.canvas?.height === 64)
				throw new Error('P9 injected alpha readback failure');
			return original.call(this, x, y, width, height);
		};
	});
}

async function restoreAlphaFault(page) {
	await page.evaluate(() => {
		const original = window.__p9AlphaReadback;
		if (original) CanvasRenderingContext2D.prototype.getImageData = original;
		delete window.__p9AlphaReadback;
	});
}

async function exerciseReplaceAndUndo(page, stage, backend, expectedBefore) {
	const height = page.getByRole('textbox', { name: 'Height cm' });
	const width = page.getByRole('textbox', { name: 'Width cm' });
	const open = page.getByRole('button', { name: 'Crop and Straighten' });
	const editor = page.getByRole('region', { name: 'Crop and Straighten', exact: true });
	const action = (name) => editor.getByRole('button', { name, exact: true });
	await page.getByRole('button', { name: 'Artwork EXIF 6.jpg.' }).click();
	await height.waitFor();
	const before = await height.inputValue();
	const beforeWidth = await width.inputValue();
	assert.equal(Number(before), Number(expectedBefore));
	assert.equal(beforeWidth, '100');
	const replace = page.getByRole('button', { name: 'Replace image and reset crop', exact: true });
	await replace.waitFor();
	const chooser = page.waitForEvent('filechooser');
	await replace.click();
	await (await chooser).setFiles({
		name: 'Square.png',
		mimeType: 'image/png',
		buffer: Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
			'base64',
		),
	});
	await page.getByRole('button', { name: 'Replace image', exact: true }).waitFor();
	const replaced = await height.inputValue();
	const replacedWidth = await width.inputValue();
	assert(
		replacedWidth !== beforeWidth || replaced !== before,
		'Replacing the source must publish the new aspect.',
	);
	await open.click();
	assert.equal(await editor.getByRole('slider').inputValue(), '0');
	const square = await readTrimSource(editor);
	assertSourceAspect(square, 1, 'replacement original');
	await action('Cancel').click();
	await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
	await page.waitForTimeout(150);
	assert.equal(await height.inputValue(), before);
	assert.equal(await width.inputValue(), beforeWidth);
	await open.click();
	assert.equal(await editor.getByRole('slider').inputValue(), '15');
	await action('Cancel').click();
	await page.screenshot({ path: join(output, `replace-undo-${backend}.png`) });
	return { before, beforeWidth, replaced, replacedWidth, undo: before, trimAfterUndo: 15 };
}

async function exerciseUseAsFinish(page, stage, backend) {
	const height = page.getByRole('textbox', { name: 'Height cm' });
	// The seed has no architecture: draw a real wall now, after every earlier
	// witness, so the finish assignment lands on a paintable Stage surface.
	await page.getByRole('button', { name: 'Build', exact: true }).click();
	await page.locator('button[title="Draw a Wall chain; close a Room."]').click();
	await page.mouse.click(360, 790);
	await page.waitForTimeout(300);
	await page.mouse.click(560, 790);
	await page.waitForTimeout(600);
	const wallFinish = page.getByRole('button', { name: 'Finish', exact: true });
	if (await wallFinish.isEnabled()) await wallFinish.click();
	await page.keyboard.press('Escape');
	await page.waitForTimeout(300);
	await page.locator('[data-world-select]').click();
	await page.waitForFunction(
		() => document.querySelector('[data-world-toolbar]')?.getAttribute('data-active-tool') === 'select'
	);
	await page.waitForTimeout(400);
	await page.getByRole('button', { name: 'Artwork EXIF 6.jpg.' }).click();
	await height.waitFor();
	await page.locator('[data-world-library-key]').click();
	await page.locator('[data-library-kind=artwork]').click();
	const row = page.locator('article').filter({ has: page.locator('[data-library-artwork]') }).filter({ hasText: 'EXIF 6.jpg' });
	await row.getByRole('button', { name: 'Use as Finish', exact: true }).click();
	const lead = page.locator('[data-paint-lead]');
	await lead.waitFor();
	const label = (await lead.getAttribute('aria-label'))?.replace(/^Picked · /, '') ?? '';
	assert(label.length > 0);
	// The wall drawn above stands lower-left of the mounted artworks.
	await page.mouse.click(415, 650);
	const notice = page.locator('[data-erase-notice]');
	await notice.waitFor();
	const painted = (await notice.textContent()) ?? '';
	assert.match(painted, /EXIF 6\.jpg/);
	await page.getByRole('button', { name: /Save changes|Save to Cloud/ }).click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
	await page.reload();
	await stage.waitFor();
	await page.getByRole('button', { name: 'World', exact: true }).click();
	await page.locator('[data-world-library-key]').click();
	await page.locator('[data-library-kind=materials]').click();
	const finish = page.locator('[data-library-card]').filter({ hasText: label }).first();
	await finish.waitFor();
	const usage = finish.locator('[data-library-users]');
	await usage.waitFor();
	const users = await usage.innerText();
	assert.equal(users, '1', 'The painted surface must use the Finish exactly once.');
	await page.screenshot({ path: join(output, `use-as-finish-${backend}.png`) });
	await page.locator('[data-world-library-key]').click();
	return { label, painted, usage: Number(users) };
}

async function resetTrim(page, stage) {
	const height = page.getByRole('textbox', { name: 'Height cm' });
	const exif = page.getByRole('button', { name: 'Artwork EXIF 6.jpg.' });
	if (!(await exif.isVisible())) await page.locator('[data-world-library-key]').click();
	await exif.click();
	await height.waitFor();
	await page.getByRole('button', { name: 'Crop and Straighten' }).click();
	const editor = page.getByRole('region', { name: 'Crop and Straighten', exact: true });
	await editor.getByRole('button', { name: 'Reset', exact: true }).click();
	await editor.getByRole('button', { name: 'Apply', exact: true }).click();
	await page.getByRole('button', { name: 'Save changes', exact: true }).click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
}

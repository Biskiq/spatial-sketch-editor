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
const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
try {
	for (const backend of ['webgpu', 'webgl2']) {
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
			assert.equal(await page.getByRole('textbox', { name: 'Height cm' }).inputValue(), '66.6667');
			await page.screenshot({ path: join(output, `exif-${backend}.png`) });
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
			assert.equal(await page.locator('[data-library-artwork]').count(), 40);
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
			assert.deepEqual(errors, []);
			results.push({ backend, picking, trim, shelfRetry, thumbnailCounts: counts, peakContent, errors });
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
	const save = () => page.getByRole('button', { name: 'Save changes', exact: true }).click();
	await open.click();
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
	await open.click();
	await action('Reset').click();
	await action('Apply').click();
	await save();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
	return { fittedHeightCm: Number(fitted), visitorBackend: backend };
}

// Inspect one existing browser-authored project on the two P8 renderer modes.
// Usage: node apps/editor/tests/e2e/p10-integrated/inspect-stage.mjs EDITOR PROJECT_ID OUTPUT_DIR
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const [editor, projectId, output, mode] = process.argv.slice(2);
assert(editor && projectId && output, 'Expected EDITOR PROJECT_ID OUTPUT_DIR');
const origin = new URL(editor).origin;
assert.equal(new URL(origin).hostname, 'localhost', 'Use the isolated developer stack');
assert([undefined, 'preview', 'block-library'].includes(mode), 'Unknown witness mode');
await mkdir(output, { recursive: true });

const records = [];
const selectedBackend = process.env.P10_BACKEND;
assert([undefined, 'webgpu', 'webgl2'].includes(selectedBackend), 'Unknown backend filter');
for (const [expectedBackend, touch] of [
	['webgpu', false],
	['webgl2', false],
	['webgpu', true],
	['webgl2', true],
]) {
	if (selectedBackend && selectedBackend !== expectedBackend) continue;
	const browser = await chromium.launch({
		headless: true,
		args: expectedBackend === 'webgpu'
			? ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
			: [],
	});
	const name = expectedBackend + (touch ? '-portrait-touch' : '-desktop');
	try {
		const viewport = touch ? { width: 820, height: 1180 } : { width: 1440, height: 900 };
		const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
		if (expectedBackend === 'webgl2') {
			await context.addInitScript(() => {
				Object.defineProperty(navigator, 'gpu', { configurable: true, get: () => undefined });
			});
		}
		let libraryReadsBlocked = 0;
		if (mode === 'block-library') {
			await context.route('**/api/library/items**', async (route) => {
				if (route.request().method() !== 'GET') return route.continue();
				libraryReadsBlocked += 1;
				await route.abort();
			});
		}
		const page = await context.newPage();
		page.setDefaultTimeout(60_000);
		const diagnostics = [];
		page.on('pageerror', (error) => diagnostics.push(error.message));
		page.on('console', (message) => {
			if (['warning', 'error'].includes(message.type())) diagnostics.push(message.text());
		});
		await page.goto(origin);
		await page.getByText('Signed in as google:e2e-local-developer').waitFor();
		await page.goto(`${origin}/project/${encodeURIComponent(projectId)}/spatial`);
		const host = page.locator('[data-canvas-host="stage"][data-phase="ready"]');
		try {
			await host.waitFor({ state: 'attached', timeout: 120_000 });
		} catch (error) {
			const stages = await page.locator('[data-canvas-host]').evaluateAll((nodes) =>
				nodes.map((node) => ({ phase: node.dataset.phase, backend: node.dataset.backend })),
			);
			await page.screenshot({ path: join(output, `${name}-unready.png`), timeout: 5000 }).catch(() => {});
			await writeFile(join(output, `${name}-unready.json`), JSON.stringify({
				url: page.url(), stages, diagnostics, body: (await page.locator('body').innerText()).slice(0, 1500),
			}, null, 2) + '\n');
			throw new Error(`Stage unready at ${page.url()} with ${JSON.stringify(stages)}`, { cause: error });
		}
		const observedBackend = await host.getAttribute('data-backend');
		assert.equal(observedBackend, expectedBackend);
		const input = await page.evaluate(() => ({
			width: innerWidth,
			height: innerHeight,
			coarse: matchMedia('(pointer: coarse)').matches,
			touchPoints: navigator.maxTouchPoints,
			userAgent: navigator.userAgent,
		}));
		assert.equal(input.width, viewport.width);
		assert.equal(input.height, viewport.height);
		assert.equal(input.coarse, touch);
		assert.equal(input.touchPoints > 0, touch);
		const response = await context.request.get(`${origin}/api/projects/${encodeURIComponent(projectId)}`);
		assert.equal(response.status(), 200);
		const { document } = await response.json();
		assert(document, 'Expected accepted project document');
		const pins = [];
		for (const resource of document.units.resources.data.resources) {
			if (resource.kind !== 'texture' || !resource.pin) continue;
			const { locator, hash, size } = resource.pin;
			assert.match(locator, /^\/project-assets\/[a-z0-9-]+$/);
			const assetId = locator.split('/').at(-1);
			const bytes = await context.request.get(
				`${origin}/api/projects/${encodeURIComponent(projectId)}/assets/${assetId}/content`,
			);
			assert.equal(bytes.status(), 200, locator);
			const body = await bytes.body();
			assert.equal(body.length, size, locator);
			assert.equal('sha256-' + createHash('sha256').update(body).digest('hex'), hash, locator);
			pins.push({ locator, hash, size });
		}
		const stateHash = createHash('sha256').update(JSON.stringify(document)).digest('hex');
		if (records.length) assert.equal(stateHash, records[0].stateHash);
		else await writeFile(join(output, 'accepted-document.json'), JSON.stringify(document, null, 2) + '\n');
		await page.screenshot({ path: join(output, `${name}.png`) });

		let pointer;
		if (touch) {
			await page.evaluate(() => {
				window.p10Pointer = new Promise((resolve) => {
					document.addEventListener('pointerdown', (event) => resolve({
						type: event.pointerType,
						trusted: event.isTrusted,
						target: event.target.closest('button')?.getAttribute('aria-label'),
					}), { once: true });
				});
			});
			await page.getByRole('button', { name: 'Toggle Index' }).tap();
			await page.getByRole('navigation', { name: 'Project locator' }).waitFor();
			pointer = await page.evaluate(() => window.p10Pointer);
			assert.deepEqual(pointer, { type: 'touch', trusted: true, target: 'Toggle Index' });
			await page.screenshot({ path: join(output, `${name}-index.png`) });
		}
		let previewBackend;
		if (mode === 'preview') {
			const preview = page.getByRole('button', { name: 'Preview', exact: true });
			if (touch) await preview.tap();
			else await preview.click();
			const previewHost = page.locator('[data-canvas-host="preview"][data-phase="ready"]');
			try {
				previewBackend = await previewHost.getAttribute('data-backend', { timeout: 120_000 });
				assert.equal(previewBackend, expectedBackend);
				const tour = page.getByRole('button', { name: /Take the guided tour/ });
				if (touch) await tour.tap();
				else await tour.click();
			} catch (error) {
				await writeFile(join(output, `${name}-preview-unready.json`), JSON.stringify({
					observedBackend, previewBackend, diagnostics,
					body: (await page.locator('body').innerText({ timeout: 5000 }).catch(() => '')).slice(0, 1500),
				}, null, 2) + '\n');
				throw error;
			}
			assert.equal(await page.getByRole('application', { name: 'Spatial stage' }).count(), 0);
			await page.screenshot({ path: join(output, `${name}-preview.png`) });
		}
		if (mode === 'block-library') {
			const coldLibraryReads = libraryReadsBlocked;
			const probe = await page.evaluate(async () => {
				try {
					await fetch('/api/library/items');
					return 'fulfilled';
				} catch {
					return 'blocked';
				}
			});
			assert.equal(probe, 'blocked');
			assert.equal(libraryReadsBlocked, coldLibraryReads + 1);
		}
		records.push({ name, observedBackend, previewBackend, input, pointer, stateHash, pins, libraryReadsBlocked });
	} finally {
		await browser.close();
		await writeFile(join(output, 'stage-observations.json'), JSON.stringify(records, null, 2) + '\n');
	}
}

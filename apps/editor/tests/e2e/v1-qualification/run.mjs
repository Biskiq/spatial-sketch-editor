import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const output = process.argv[2];
assert.ok(output, 'Provide an evidence JSON path');
const port = process.env.V1_PORT ?? '5358';
const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
try {
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.stack ?? String(error)));
	page.on('console', (message) => { if (message.type() === 'error') errors.push(message.location().url + ' ' + message.text()); });
	let resumeForm;
	const held = new Promise((resolve) => { resumeForm = resolve; });
	await page.route('**/scene-form-support.ts*', async (route) => {
		await held;
		await route.continue();
	});
	await page.goto(`http://localhost:${port}/tests/e2e/v1-qualification/index.html`);
	await page.waitForFunction(() => typeof window.v1Qualification === 'function');
	const { results, scope } = await page.evaluate(() => window.v1Qualification());
	assert.deepEqual(results.map(({ backend }) => backend), ['webgpu', 'webgl2']);
	assert.deepEqual(scope, { registration: true, acceptedMove: true, released: true });
	const [pending] = await Promise.all([
		page.evaluate(() => window.v1PendingForm()),
		page.waitForRequest('**/scene-form-support.ts*', { timeout: 5000 }),
	]).finally(resumeForm);
	await page.waitForFunction(() => window.v1FormRealized());
	const realized = await page.evaluate(() => window.v1ReadRealizedForm());
	assert.deepEqual(errors, []);
	await writeFile(output, JSON.stringify({ chromium: browser.version(), results, scope, sceneReadiness: { ...pending, realized } }, null, 2) + '\n');
	console.log(results.map(({ backend, covered, rejected, depthSamples, worstMetres }) =>
		({ backend, covered, rejected, depthSamples, worstMetres })));
} finally {
	await browser.close();
}

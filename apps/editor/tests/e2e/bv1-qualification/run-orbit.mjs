import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const url = process.env.ORBIT_URL ?? 'http://localhost:5356/tests/e2e/bv1-qualification/orbit.html';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the qualification evidence');
await mkdir(output, { recursive: true });

const browser = await chromium.launch({ headless: true });
try {
	const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
	const errors = [];
	page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
	page.on('pageerror', (e) => errors.push(String(e)));
	await page.goto(url);
	await page.waitForFunction(() => window.orbitQualification?.controls() !== undefined, null, { timeout: 60_000 });
	await page.waitForTimeout(250);

	const camera = () => page.evaluate(() => window.orbitQualification.camera());
	const target = () => page.evaluate(() => window.orbitQualification.target());
	const start = await camera();
	const startTarget = await target();

	// Orbit: left drag rotates the camera around its target.
	await page.mouse.move(480, 300);
	await page.mouse.down({ button: 'left' });
	await page.mouse.move(620, 340, { steps: 12 });
	await page.mouse.up({ button: 'left' });
	await page.waitForTimeout(100);
	const orbited = await camera();
	assert.notDeepEqual(orbited, start, 'orbit moves the camera');

	// Pan: right drag moves the camera and its target together.
	const beforePanTarget = await target();
	await page.mouse.move(480, 300);
	await page.mouse.down({ button: 'right' });
	await page.mouse.move(540, 330, { steps: 10 });
	await page.mouse.up({ button: 'right' });
	await page.waitForTimeout(100);
	const panned = await camera();
	const pannedTarget = await target();
	assert.notDeepEqual(pannedTarget, beforePanTarget, 'pan moves the target');

	// Zoom: the wheel changes the camera distance.
	const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
	const beforeZoom = distance(panned, pannedTarget);
	await page.mouse.move(480, 300);
	await page.mouse.wheel(0, 240);
	await page.waitForTimeout(100);
	const zoomed = await camera();
	const zoomedTarget = await target();
	const afterZoom = distance(zoomed, zoomedTarget);
	assert.ok(Math.abs(afterZoom - beforeZoom) > 1e-3, 'wheel changes the camera distance');

	// Teardown: the real controls and canvas release without errors.
	await page.evaluate(() => window.__orbitTeardown());
	await page.waitForFunction(() => document.querySelector('canvas') === null, null, { timeout: 10_000 });
	await page.waitForTimeout(100);
	assert.equal(errors.length, 0, `browser errors: ${errors.join('; ')}`);

	await writeFile(join(output, 'orbit.json'), JSON.stringify({ url, start, orbited, panned, pannedTarget, zoomed, errors }, null, 2));
	await page.close();
} finally {
	await browser.close();
}
console.log('BV1 real OrbitControls flow OK');

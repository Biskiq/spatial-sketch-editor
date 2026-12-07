/**
 * Narrow base-head differential: does the first accepted Scene edit of a session cost an
 * extra shadow rebuild on the base head too? Runs the same three Sky Haze steps (one
 * keyboard gesture each) against whichever editor the seed names and prints the per-edit
 * deltas of the harness-gated shadow counters.
 *
 *   node first-edit-differential.mjs <seeds.json> <label> [backend]
 */
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';

const [seedsPath, label, only = 'webgl2'] = process.argv.slice(2);
const seed = JSON.parse(readFileSync(seedsPath, 'utf8')).find((s) => s.backend === only);
const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
await ctx.addInitScript(() => {
	window.__BISKIQ_PERF__ = { enabled: true };
});
if (only === 'webgl2') await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true }));
const page = await ctx.newPage();
await page.goto(`${seed.editor}/`);
const login = await ctx.request.post(`${seed.editor}/api/auth/login`, { data: { username: seed.username, password: seed.password }, headers: { Origin: seed.editor } });
if (!login.ok()) throw new Error(`login ${login.status()}`);
await page.goto(`${seed.editor}/project/${seed.projectId}/spatial`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 90_000 });
await page.waitForTimeout(3000);

const read = () => page.evaluate(() => ({ ...(window.__BISKIQ_SHADOW_STATS__?.() ?? {}), update: window.__BISKIQ_PERF_WORK__?.counts?.['render:shadow-update'] ?? 0 }));
const settled = async () => {
	let prev = JSON.stringify(await read());
	for (let i = 0; i < 8; i += 1) {
		await page.waitForTimeout(1500);
		const next = JSON.stringify(await read());
		if (next === prev) return JSON.parse(next);
		prev = next;
	}
	throw new Error('never settled');
};
const control = page.locator('[data-stage-environment-control]');
if ((await control.getAttribute('aria-expanded')) !== 'true') await control.click();
await page.waitForTimeout(800);
const haze = page.locator('.range:has-text("Haze") input[type="range"]').first();
const start = Number(await haze.inputValue());
const rows = [];
let before = await settled();
for (const [i, key] of (start >= 100 ? ['ArrowLeft', 'ArrowRight', 'ArrowLeft'] : ['ArrowRight', 'ArrowLeft', 'ArrowRight']).entries()) {
	await haze.focus();
	await page.keyboard.press(key);
	await page.waitForTimeout(3000);
	const after = await settled();
	rows.push({ edit: i + 1, passes: after.passes - before.passes, maps: after.maps - before.maps, invalidations: after.invalidations - before.invalidations, shadowUpdate: after.update - before.update });
	before = after;
}
console.log(JSON.stringify({ label, backend: only, rows }));
await browser.close();

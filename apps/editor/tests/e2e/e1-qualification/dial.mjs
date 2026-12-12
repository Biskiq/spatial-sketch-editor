// E1 time-dial responsiveness, asynchronous preparation and resource lifetimes
// in a real browser (see dial/entry.ts).
//   npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
//   node tests/e2e/e1-qualification/dial.mjs /tmp/e1-dial
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = process.env.LFG_PORT ?? '5355';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the dial evidence');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ args: ['--enable-precise-memory-info'] });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
page.on('console', (message) => {
	if (message.type() === 'error') errors.push(message.text());
});
await page.goto(`http://127.0.0.1:${port}/tests/e2e/e1-qualification/dial/index.html`);
await page.waitForFunction(() => document.getElementById('log')?.textContent === 'ready');
const record = await page.evaluate(() => window.__e1Dial.run());
record.errors = errors;
const idle = record.idle.stats;
const checks = {
	upgraded: record.upgradedAfterMs !== null && record.recipeChange.upgradeMs !== null,
	recipeChangeAbandons: record.recipeChange.firstRunning && record.recipeChange.abandoned === 1,
	residencyMirrorsRealm: idle.directionalRecipes <= 2,
	workersReleased: idle.preparation.liveWorkers === 0 && record.disposed.preparation.liveWorkers === 0,
	noErrors: errors.length === 0,
	denseQualifies: record.dense.qualifyMs !== null,
	// Steps advance within blocks: at least 5 distinct progress readings before the table is ready.
	denseProgresses:
		new Set(record.dense.progress.filter(([, done, total]) => total > 0 && done < total).map((s) => s[3])).size >= 5,
	denseCancels:
		record.dense.cancellation.abandoned === 1 &&
		record.dense.cancellation.releaseMs !== null &&
		record.dense.cancellation.noUpgradeAfterCancel,
};
record.failures = Object.entries(checks)
	.filter(([, ok]) => !ok)
	.map(([name]) => name);
await writeFile(join(output, 'dial.json'), `${JSON.stringify(record, null, 1)}\n`);
console.log(JSON.stringify(record, null, 1));
await browser.close();
if (record.failures.length > 0) process.exit(1);

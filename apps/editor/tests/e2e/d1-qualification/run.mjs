import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const output = process.argv[2];
assert.ok(output, 'Provide an evidence JSON path');
const port = process.env.D1_PORT ?? '5359';
const browser = await chromium.launch({ headless: true });
try {
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.stack ?? String(error)));
	page.on('console', (message) => { if (message.type() === 'error') errors.push(message.location().url + ' ' + message.text()); });
	await page.goto(`http://localhost:${port}/tests/e2e/d1-qualification/index.html`);
	await page.waitForFunction(() => typeof window.d1Qualification === 'function');
	const result = await page.evaluate(() => window.d1Qualification());
	assert.deepEqual(errors, []);
	await writeFile(output, JSON.stringify({ chromium: browser.version(), ...result }, null, 2) + '\n');
	console.log(JSON.stringify(result, null, 1));
} finally {
	await browser.close();
}

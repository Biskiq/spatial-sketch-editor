#!/usr/bin/env node
/**
 * Generate the catalogue's 192×192 engineering reference derivatives (E7).
 * They are regression references, not product thumbnails.
 *
 * Each entry is drawn by the inspection host on the current test-only tile
 * harness (`tests/e2e/material-tiles/`), twice, in separate page loads on
 * WebGPU; differing bytes fail the run. The harness's `engineeringTile` keeps
 * the original E7 key and rig (sphere, no sample-tile framing, 192 px). Files
 * are named by entry and key, and the manifest records each file's SHA-256.
 *
 * Usage (from `apps/editor`):
 *   npx vite --config vite.material-tiles.config.ts   # serves 127.0.0.1:5331
 *   node scripts/generate-material-thumbnails.mjs
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const BASE_URL = process.env.MATERIAL_TILES_BASE_URL ?? 'http://127.0.0.1:5331';
const BACKEND = 'webgpu';
const OUT = fileURLToPath(new URL('../static/material-thumbnails/', import.meta.url));
const MANIFEST = fileURLToPath(new URL('../src/lib/content/material-thumbnails.json', import.meta.url));

let versions;

function launch() {
	return chromium.launch({
		headless: true,
		args: ['--enable-unsafe-webgpu', '--enable-features=WebGPU', '--use-angle=metal', '--disable-gpu-sandbox'],
	});
}

async function openHarness(browser) {
	const context = await browser.newContext({ viewport: { width: 320, height: 240 }, deviceScaleFactor: 1 });
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(String(error)));
	try {
		await page.goto(`${BASE_URL}/tests/e2e/material-tiles/index.html`, { waitUntil: 'domcontentloaded' });
		await page.waitForSelector('main[data-tiles-ready="true"]', { timeout: 240_000 });
	} catch (error) {
		await context.close();
		throw new Error(`${error instanceof Error ? error.message : error}\n${errors.join('\n')}`);
	}
	return { context, page };
}

async function capture(browser) {
	const { context, page } = await openHarness(browser);
	try {
		const observed = await page.locator('main').getAttribute('data-tiles-backend');
		if (observed !== BACKEND) throw new Error(`expected ${BACKEND}, observed ${observed}`);
		versions = await page.evaluate(() => window.materialInspection.versions);
		const ids = await page.evaluate(() => window.materialInspection.catalogue);
		const rows = [];
		for (const id of ids) {
			const result = await page.evaluate((entry) => window.materialInspection.engineeringTile(entry), id);
			if (result.status !== 'ready') throw new Error(`${id}: ${JSON.stringify(result.issues)}`);
			rows.push({ id, key: result.key, png: Buffer.from(result.png) });
		}
		return rows;
	} finally {
		await context.close();
	}
}

const browser = await launch();
try {
	const first = await capture(browser);
	const second = await capture(browser);
	first.forEach((row, index) => {
		const again = second[index];
		if (again.key !== row.key || !again.png.equals(row.png)) throw new Error(`${row.id} is not deterministic`);
	});
	const previous = JSON.parse(readFileSync(MANIFEST, 'utf8')).thumbnails;
	mkdirSync(OUT, { recursive: true });
	const thumbnails = first.map(({ id, key, png }) => {
		const file = `${id}-${key}.png`;
		writeFileSync(`${OUT}${file}`, png);
		return {
			id,
			key,
			file,
			width: png.readUInt32BE(16),
			height: png.readUInt32BE(20),
			geometry: 'sphere',
			sha256: createHash('sha256').update(png).digest('hex'),
		};
	});
	const current = new Set(thumbnails.map((row) => row.file));
	// Only a file this manifest itself listed is ever removed.
	for (const { file } of previous) {
		if (!current.has(file)) rmSync(`${OUT}${basename(file)}`, { force: true });
	}
	const manifest = {
		schemaVersion: 1,
		generatedBy: 'apps/editor/scripts/generate-material-thumbnails.mjs',
		purpose: 'engineering-reference',
		backend: BACKEND,
		versions,
		thumbnails,
	};
	writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, '\t')}\n`);
	console.log(`${thumbnails.length} engineering reference derivatives written`);
} finally {
	await browser.close();
}

#!/usr/bin/env node
/**
 * LF3 · off-camera screen witness.
 *
 *   node tests/e2e/lf3-local/screen.mjs <lf1-seeds.json> [output-dir] [backend]
 *
 * Builds two otherwise identical Study copies whose only difference is the
 * colour of one off-camera planar card behind the saved Views. In Preview the
 * card is not in frame; its radiance is only in the captured room. Any frame
 * difference is therefore the card's reflection, and its bounding box says
 * which receiver carries it and on which side.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const seedsPath = process.argv[2];
const out = process.argv[3] ?? '/tmp/lf3-evidence';
const only = process.argv[4];
if (!seedsPath) throw new Error('usage: screen.mjs <seeds.json> [output-dir] [backend]');
mkdirSync(join(out, 'png'), { recursive: true });
const seeds = JSON.parse(readFileSync(seedsPath, 'utf8')).filter((seed) => !only || seed.backend === only);
const FRAME = { width: 1400, height: 720 };

async function open(context, seed, projectId) {
	const page = await context.newPage();
	page.on('dialog', (dialog) => dialog.accept());
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await page.goto(`${seed.editor}/`);
	const login = await context.request.post(`${seed.editor}/api/auth/login`, {
		data: { username: seed.username, password: seed.password },
		headers: { Origin: seed.editor },
	});
	if (!login.ok()) throw new Error(`login ${login.status()}`);
	await page.goto(`${seed.editor}/project/${projectId}/spatial`, { waitUntil: 'domcontentloaded' });
	await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 120_000 });
	await page.waitForFunction(
		() => window.__biskiqLocalReflectionControl?.state().phase === 'local',
		null,
		{ timeout: 120_000 },
	);
	await page.getByRole('button', { name: 'Preview', exact: true }).click();
	await page.waitForTimeout(2500);
	await page.getByText('Explore freely', { exact: true }).click();
	// The entry card can outlive the click by a frame; an exit control is the
	// product-state proof that Preview, not the Stage, owns the Canvas below.
	await page.getByRole('button', { name: /Exit preview/ }).waitFor({ timeout: 30_000 });
	await page.waitForTimeout(2500);
	// Preview owns a replacement generation; its local capture is independent
	// from the Stage one just waited for.
	await page.waitForFunction(
		() => {
			const state = window.__biskiqLocalReflectionControl?.state();
			return state?.phase === 'local' && state.local.installs > 0;
		},
		null,
		{ timeout: 120_000 },
	);
	return { page, errors };
}

async function frame(page, name) {
	await page.getByRole('button', { name: /Brass and parquet/ }).click();
	await page.waitForTimeout(3500);
	await page.evaluate(() => window.__biskiqLocalReflectionControl.settled());
	await page.waitForTimeout(500);
	await page.screenshot({ path: join(out, 'png', `${name}.png`), clip: { x: 0, y: 0, ...FRAME } });
}

async function compare(aPath, bPath) {
	const a = await sharp(aPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	const b = await sharp(bPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	let max = 0;
	let changed = 0;
	let signed = 0;
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -1;
	let maxY = -1;
	for (let index = 0; index < a.data.length; index += 3) {
		const l = 0.2126 * a.data[index] + 0.7152 * a.data[index + 1] + 0.0722 * a.data[index + 2];
		const r = 0.2126 * b.data[index] + 0.7152 * b.data[index + 1] + 0.0722 * b.data[index + 2];
		const delta = Math.abs(l - r);
		max = Math.max(max, delta);
		if (delta > 2) {
			changed += 1;
			signed += r - l;
			const pixel = index / 3;
			const x = pixel % a.info.width;
			const y = Math.floor(pixel / a.info.width);
			minX = Math.min(minX, x);
			minY = Math.min(minY, y);
			maxX = Math.max(maxX, x);
			maxY = Math.max(maxY, y);
		}
	}
	const pixels = a.data.length / 3;
	return {
		maxAbsDiff: +max.toFixed(2),
		changedPixels: changed,
		changedFraction: +(changed / pixels).toFixed(5),
		meanSignedOnChanged: changed === 0 ? 0 : +(signed / changed).toFixed(2),
		changeBox: changed === 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
	};
}

const results = {};
for (const seed of seeds) {
	const backend = seed.backend;
	const browser = await chromium.launch({
		headless: true,
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
	if (backend === 'webgl2') {
		await context.addInitScript(() => {
			Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true });
		});
	}
	try {
		const red = await open(context, seed, seed.variants.screenRed.projectId);
		await frame(red.page, `${backend}-screen-red`);
		await red.page.close();
		const neutral = await open(context, seed, seed.variants.screenNeutral.projectId);
		await frame(neutral.page, `${backend}-screen-neutral`);
		await neutral.page.close();
		// The removable control: the same Study copy without the card.
		const without = await open(context, seed, seed.variants.drag.projectId);
		await frame(without.page, `${backend}-screen-none`);
		await without.page.close();
		const record = {
			backend,
			redVsNeutral: await compare(
				join(out, 'png', `${backend}-screen-neutral.png`),
				join(out, 'png', `${backend}-screen-red.png`),
			),
			neutralVsNone: await compare(
				join(out, 'png', `${backend}-screen-none.png`),
				join(out, 'png', `${backend}-screen-neutral.png`),
			),
			errors: [...red.errors, ...neutral.errors, ...without.errors].slice(0, 8),
		};
		// This witness is allowed to succeed only when the card is both seen in
		// the reflection and gone from it, on the brass pull of the cabinet.
		if (record.redVsNeutral.changedPixels < 100)
			throw new Error('the red card did not appear in the reflected brass pull');
		if (record.neutralVsNone.changedPixels < 100)
			throw new Error('removing the neutral card did not change the reflected brass pull');
		for (const [name, box] of [
			['red vs neutral', record.redVsNeutral.changeBox],
			['neutral vs none', record.neutralVsNone.changeBox],
		]) {
			if (
				box === null ||
				box.x < 600 ||
				box.x + box.width > 800 ||
				box.y < 460 ||
				box.y + box.height > 510
			)
				throw new Error(
					`${name} changed outside the predicted brass pull: ${JSON.stringify(box)}`,
				);
		}
		results[backend] = record;
		writeFileSync(join(out, `screen-${backend}.json`), JSON.stringify(record, null, 2));
		console.log(JSON.stringify(record, null, 2));
	} finally {
		await context.close();
		await browser.close();
	}
}

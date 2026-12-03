#!/usr/bin/env node
/**
 * P6 occlusion / close-caster witness.
 *
 *   node tests/e2e/p6-shadows/run.mjs <output-dir> [base-url]
 *
 * Runs the real renderer probe page with the shipped Hanging fixture. Three
 * projected patches are sampled from paired Shadow-On/Off captures:
 *
 * - `negative`: a narrow Spot aimed away from the lid/Wall/receiver. The beam
 *   never reaches those patches, so a live measurement must be flat (<= 0.005).
 * - `positive`: the same fixture with its Point emitter. The lid patch is inside
 *   the shade's shadow, so On and Off must differ visibly; this proves the
 *   negative comparison is sensitive to an actual shadow.
 * - `nearby`: the Point is moved 1 mm off the recorded fixture anchor. No fixture
 *   association exists, the ordinary 0.5 m near plane keeps the close shade out
 *   of the map, and the lid patch must return to flat.
 *
 * The qualified Point also reports its actual Reach, shadow near/far and the
 * nearest caster vertex distance. Reach is authored (6 m); caster distance is
 * measured geometry. The two are not the same value.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { decodePng } from '../d8c-probe/requal/png.mjs';

const out = process.argv[2];
const base = process.argv[3] ?? 'http://127.0.0.1:5321';
if (!out) throw new Error('usage: run.mjs <output-dir> [base-url]');
mkdirSync(join(out, 'png'), { recursive: true });

const LUT = new Float64Array(256);
for (let i = 0; i < 256; i += 1) {
	const c = i / 255;
	LUT[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function patchMean(image, patch, radius = 4) {
	let lin = 0;
	let n = 0;
	let min = 255;
	let max = 0;
	const x0 = Math.max(0, Math.round(patch.x) - radius);
	const x1 = Math.min(image.width - 1, Math.round(patch.x) + radius);
	const y0 = Math.max(0, Math.round(patch.y) - radius);
	const y1 = Math.min(image.height - 1, Math.round(patch.y) + radius);
	for (let y = y0; y <= y1; y += 1) {
		for (let x = x0; x <= x1; x += 1) {
			const i = (y * image.width + x) * 4;
			const r = image.data[i];
			const g = image.data[i + 1];
			const b = image.data[i + 2];
			lin += 0.2126 * LUT[r] + 0.7152 * LUT[g] + 0.0722 * LUT[b];
			n += 1;
			const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
			min = Math.min(min, luma);
			max = Math.max(max, luma);
		}
	}
	return n === 0 ? { n: 0, meanLin: null } : {
		n,
		meanLin: Number((lin / n).toFixed(6)),
		minLuma: min,
		maxLuma: max,
	};
}

const common = {
	candidate: 'hanging-production',
	source: 'shipped',
	variant: 'production',
	world: 'salon',
	paint: '1',
	ceiling: 'lid',
	floor: 'layout',
	view: 'p6',
	p6: '1',
	hud: '0',
	intensity: String(Math.PI * 4),
};

const scenarios = [
	{
		id: 'negative-spot',
		description: 'Spot 33.9° aimed down; lid/Wall/receiver are outside the beam.',
		params: { ...common, kind: 'spot', aim: 'down', angle: '33.9', penumbra: '0', range: '6', shadow: '1', bodyShadow: '1' },
	},
	{
		id: 'positive-point',
		description: 'Point at the recorded bulb; shade occludes the lid patch.',
		params: { ...common, kind: 'point', anchor: 'bulb', range: '6', shadow: '1', bodyShadow: '1' },
	},
	{
		id: 'nearby-point',
		description: 'Point 1 mm off the recorded anchor; no fixture association, ordinary near plane.',
		params: { ...common, kind: 'point', anchor: 'bulb', nudge: '0.001,0,0', range: '6', shadow: '1', bodyShadow: '1' },
	},
	{
		id: 'close-caster',
		description: 'Qualified Point; measured caster distance with authored Reach 6 m.',
		params: { ...common, kind: 'point', anchor: 'bulb', range: '6', shadow: '1', bodyShadow: '1' },
		recordOnly: true,
	},
];

async function open(context, params) {
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(`console: ${message.text()}`);
	});
	const query = new URLSearchParams(params);
	await page.goto(`${base}/tests/e2e/d8c-probe/index-fixture.html?${query}`, { waitUntil: 'domcontentloaded' });
	await page.waitForFunction(() => window.__D8C_READY__ !== undefined, null, { polling: 250, timeout: 30_000 });
	const record = await page.evaluate(() =>
		Promise.race([
			window.__D8C_READY__.then((r) => JSON.parse(JSON.stringify(r))),
			new Promise((_, reject) => setTimeout(() => reject(new Error('ready timeout 75s')), 75_000)),
		]).catch((error) => ({ status: 'failed', error: String(error), late: JSON.parse(JSON.stringify(window.__D8C_PROBE__ ?? null)) })),
	);
	if (record.status !== 'ready') throw new Error(`${params.state ?? 'on'} did not become ready: ${record.error}`);
	await page.waitForFunction(() => window.__P6_PATCHES__ !== undefined, null, { polling: 100, timeout: 10_000 });
	const patches = await page.evaluate(() => JSON.parse(JSON.stringify(window.__P6_PATCHES__)));
	return { page, record, patches, errors };
}

async function capture(scenario, backend, context, state) {
	const { page, record, patches, errors } = await open(context, {
		...scenario.params,
		// Shadow Off keeps the light: it removes only the shadow map. `state=off`
		// would remove the light and compare illumination against no illumination.
		state: 'on',
		shadow: state === 'off' ? '0' : scenario.params.shadow,
	});
	await page.evaluate(() => window.__D8C_FRAMES__(10));
	const screenshot = await page.screenshot({ type: 'png' });
	const file = `${scenario.id}__${backend}__${state}.png`;
	writeFileSync(join(out, 'png', file), screenshot);
	await page.close();
	return { record, patches, errors, file, image: decodePng(screenshot) };
}

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});

const results = { generatedAt: new Date().toISOString(), base, scenarios: {} };

try {
	for (const backend of ['webgpu', 'webgl2']) {
		const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
		if (backend === 'webgl2') {
			await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }));
		}
		for (const scenario of scenarios) {
			const on = await capture(scenario, backend, context, 'on');
			const off = scenario.recordOnly ? null : await capture(scenario, backend, context, 'off');
			const patches = {};
			for (const name of ['lid', 'wall', 'receiver']) {
				const onPatch = patchMean(on.image, on.patches[name]);
				const offPatch = off === null ? null : patchMean(off.image, off.patches[name]);
				patches[name] = {
					world: on.patches[name].world,
					screen: { x: on.patches[name].x, y: on.patches[name].y },
					visible: on.patches[name].visible,
					on: onPatch,
					off: offPatch,
					onMinusOff: offPatch?.meanLin == null ? null : Number((onPatch.meanLin - offPatch.meanLin).toFixed(6)),
				};
			}
			const entry = {
				description: scenario.description,
				params: scenario.params,
				backend,
				observedBackend: on.record.backend,
				on: on.record,
				off: off?.record ?? null,
				patches,
				errors: [...on.errors, ...(off?.errors ?? [])],
			};
			results.scenarios[`${scenario.id}@${backend}`] = entry;
			const d = (name) => entry.patches[name].onMinusOff;
			console.log(`[${backend}] ${scenario.id}: ΔL lid=${d('lid')} wall=${d('wall')} receiver=${d('receiver')} near=${on.record.emitterAudit?.shadowNear} reach=${on.record.emitterAudit?.reach} caster=${on.record.emitterAudit?.casterDistanceMeters}`);
		}
		await context.close();
	}

	const failures = [];
	for (const [key, entry] of Object.entries(results.scenarios)) {
		if (entry.errors.length > 0) failures.push(`${key}: page errors: ${entry.errors.join('; ')}`);
		if (entry.observedBackend !== entry.backend) {
			failures.push(`${key}: requested ${entry.backend}, renderer reported ${entry.observedBackend}`);
		}
		if (!entry.patches.lid.visible || !entry.patches.wall.visible || !entry.patches.receiver.visible) {
			failures.push(`${key}: a patch is off-screen`);
		}
		if (key.startsWith('negative-spot@')) {
			for (const name of ['lid', 'wall', 'receiver']) {
				const value = Math.abs(entry.patches[name].onMinusOff ?? Number.POSITIVE_INFINITY);
				if (value > 0.005) failures.push(`${key}: ${name} On-Off ${value} exceeds 0.005`);
				if (!(entry.patches[name].off?.meanLin > 0.01)) {
					failures.push(`${key}: ${name} Off patch is not illuminated`);
				}
			}
		}
		if (key.startsWith('positive-point@')) {
			const value = Math.abs(entry.patches.lid.onMinusOff ?? 0);
			if (value < 0.02) failures.push(`${key}: lid positive control ${value} did not move (need >= 0.02)`);
			for (const name of ['wall', 'receiver']) {
				const other = Math.abs(entry.patches[name].onMinusOff ?? 0);
				if (other < 0.005) failures.push(`${key}: ${name} positive control ${other} did not move (need >= 0.005)`);
			}
			if (entry.on.emitterAudit?.shadowNear !== 0.02) failures.push(`${key}: qualified near ${entry.on.emitterAudit?.shadowNear} != 0.02`);
			const caster = entry.on.emitterAudit?.casterDistanceMeters;
			if (!(caster > 0 && caster < 0.1)) failures.push(`${key}: caster distance ${caster} is not a close (<0.1 m) witness`);
			const glass = entry.on.fixtureParts?.find((part) => /glass/i.test(part.material ?? ''));
			if (glass?.castShadow !== false) failures.push(`${key}: glass primitive is not excluded from casting`);
		}
		if (key.startsWith('close-caster@')) {
			const caster = entry.on.emitterAudit?.casterDistanceMeters;
			if (!(caster > 0 && caster < 0.1)) failures.push(`${key}: caster distance ${caster} is not a close (<0.1 m) witness`);
			if (entry.on.emitterAudit?.shadowNear !== 0.02) failures.push(`${key}: close caster near ${entry.on.emitterAudit?.shadowNear} != 0.02`);
			if (entry.on.emitterAudit?.reach !== 6) failures.push(`${key}: authored Reach ${entry.on.emitterAudit?.reach} != 6`);
		}
		if (key.startsWith('nearby-point@')) {
			const value = Math.abs(entry.patches.lid.onMinusOff ?? Number.POSITIVE_INFINITY);
			if (value > 0.005) failures.push(`${key}: nearby lid On-Off ${value} exceeds 0.005 (unexpected self-shadow)`);
			if (entry.on.emitterAudit?.shadowNear !== 0.375) failures.push(`${key}: nearby near ${entry.on.emitterAudit?.shadowNear} != 0.375`);
		}
	}
	results.failures = failures;
	writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
	if (failures.length > 0) {
		console.error(failures.join('\n'));
		process.exitCode = 1;
	}
} finally {
	await browser.close();
}

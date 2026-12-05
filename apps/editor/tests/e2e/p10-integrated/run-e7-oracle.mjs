/**
 * P10 E7 World-vs-Stage & neutral-metal oracle on the current build.
 *
 * Runs the P5 parity harness (`tests/e2e/p5-reflection/index.html?parity`) on
 * both WebGPU and WebGL2, measuring:
 *   1. E7 World-vs-Stage (`daylight`, `overcast`, `dusk`, `studio` × `interior`,
 *      `exterior`, `ambiguous`): CIEDE2000 <= 2.0 between Stage and This World
 *      inspection with identical subject, anchor, and sampled lighting.
 *   2. Neutral metal fidelity (`finish`, `imported-standard`, `imported-physical`):
 *      CIEDE2000 <= 2.0 and 0 changed pixels on neutral targets.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { ciede2000, patchLabs } from '../../../../../prototypes/appearance-ux/shared/measure.js';

const output = process.argv[2] ?? 'apps/editor/tests/e2e/p10-integrated/evidence';
await mkdir(output, { recursive: true });

async function decodeRgba(base64Png) {
	const { data, info } = await sharp(Buffer.from(base64Png, 'base64'))
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	return { data, width: info.width, height: info.height };
}

async function inspectionDelta(frames, key, a, b) {
	const first = await decodeRgba(frames[`${key}-${a}`]);
	const second = await decodeRgba(frames[`${key}-${b}`]);
	const labs = patchLabs(second.data, second.width);
	const maxDelta = Math.max(...patchLabs(first.data, first.width).map((lab, i) => ciede2000(lab, labs[i])));
	return { maxDelta: +maxDelta.toFixed(5), first, second };
}

const viteProc = spawn(
	'npx',
	['vite', '--config', 'vite.d8c-probe.config.ts', '--port', '5381', '--strictPort'],
	{ cwd: resolve('apps/editor'), stdio: 'ignore' },
);

for (let i = 0; i < 40; i += 1) {
	try {
		const res = await fetch('http://127.0.0.1:5381/tests/e2e/p5-reflection/index.html');
		if (res.ok) break;
	} catch {}
	await new Promise((r) => setTimeout(r, 250));
}

const report = {
	capturedAt: new Date().toISOString(),
	thresholdDeltaE00: 2.0,
	backends: {},
	violations: [],
};

try {
	for (const backend of ['webgpu', 'webgl2']) {
		const browser = await chromium.launch({
			headless: true,
			args:
				backend === 'webgpu'
					? ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
					: [],
		});
		try {
			const context = await browser.newContext({ viewport: { width: 960, height: 600 } });
			if (backend === 'webgl2') {
				await context.addInitScript(() => {
					Object.defineProperty(navigator, 'gpu', { configurable: true, get: () => undefined });
				});
			}
			const page = await context.newPage();
			const pageErrors = [];
			page.on('pageerror', (err) => pageErrors.push(err.message));
			await page.goto('http://127.0.0.1:5381/tests/e2e/p5-reflection/index.html?parity');
			await page.waitForFunction(() => 'p5Proof' in window, { timeout: 60_000 });
			const { frames, ...parity } = await page.evaluate(() => window.p5Proof);
			assert.equal(parity.backend, backend, `Expected ${backend}, got ${parity.backend}`);
			assert.deepEqual(pageErrors, [], `Page errors on ${backend}: ${JSON.stringify(pageErrors)}`);

			const selection = {};
			for (const [preset, subjects] of Object.entries(parity.selection)) {
				selection[preset] = {};
				for (const [witness, reading] of Object.entries(subjects)) {
					const { maxDelta } = await inspectionDelta(frames, `e7-${preset}-${witness}`, 'stage', 'inspection');
					if (maxDelta > 2.0) {
						report.violations.push(`${backend}/${preset}/${witness}: E7 deltaE00 ${maxDelta} > 2.0`);
					}
					const { texture, ...semantic } = reading;
					selection[preset][witness] = {
						...semantic,
						localTarget: texture !== null,
						deltaE00: maxDelta,
					};
				}
			}

			const neutralMetal = {};
			for (const [preset, stats] of Object.entries(parity.neutral)) {
				const materials = {};
				for (const material of ['finish', 'imported-standard', 'imported-physical']) {
					const name = `neutral-${preset}-${material}`;
					const { maxDelta, first, second } = await inspectionDelta(frames, name, 'baseline', 'stage');
					let changedPixels = 0;
					for (let i = 0; i < first.data.length; i += 4) {
						if (
							first.data[i] !== second.data[i] ||
							first.data[i + 1] !== second.data[i + 1] ||
							first.data[i + 2] !== second.data[i + 2] ||
							first.data[i + 3] !== second.data[i + 3]
						) {
							changedPixels += 1;
						}
					}
					if (maxDelta > 2.0 || changedPixels > 0) {
						report.violations.push(`${backend}/${preset}/${material}: neutral metal deltaE00=${maxDelta}, changedPixels=${changedPixels}`);
					}
					materials[material] = { deltaE00: maxDelta, changedPixels };
				}
				neutralMetal[preset] = { ...stats, materials };
			}

			report.backends[backend] = {
				backend: parity.backend,
				selection,
				neutralMetal,
			};
		} finally {
			await browser.close();
		}
	}
} finally {
	viteProc.kill('SIGTERM');
}

report.passed = report.violations.length === 0;
await writeFile(join(output, 'p10-e7-world-oracle.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ passed: report.passed, violations: report.violations }, null, 2));
assert.equal(report.violations.length, 0, `E7 oracle failed: ${JSON.stringify(report.violations)}`);

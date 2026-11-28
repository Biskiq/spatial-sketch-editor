#!/usr/bin/env node
/**
 * D8c.2 cold browser model load.
 *
 *   node cold-load.mjs [out.json]
 *
 * `visitor-cold-runtime.arch.case.ts` validates release references — ids,
 * registry entries and pins — without loading bytes. That is not browser model
 * loading. This script closes that specific gap: it opens the probe page with
 * `source=shipped`, so `FixtureProbe` resolves each catalogue asset id through
 * `getShippedModelByAssetId`, fetches the checked-in `/models/fixtures/*.glb`
 * URL and loads it through the product visitor entity renderer with no editor
 * session. It asserts readiness, a drawn model, the expected material count and
 * that the HTTP response is the pinned byte size.
 *
 * It runs the two fixtures on both backends (four loads) and writes
 * `evidence/requal/cold-browser-load.json`. It does not capture a sweep.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const outPath = process.argv[2] ?? join(here, '..', 'evidence', 'requal', 'cold-browser-load.json');
const base = process.env.D8C_PROBE_BASE ?? 'http://127.0.0.1:5321';
const production = JSON.parse(
	readFileSync(resolve(here, '../../../../assets-source/models/fixtures-production.json'), 'utf8')
);
const candidates = {
	'fixture-hanging-industrial': 'hanging-production',
	'fixture-lantern-chandelier-01': 'lantern-production'
};
const fixtures = production.fixtures.map((fixture) => {
	const candidate = candidates[fixture.id];
	if (candidate === undefined) throw new Error(`no probe candidate for ${fixture.id}`);
	return {
		assetId: fixture.id,
		candidate,
		productionFile: fixture.productionFile,
		sha256: fixture.sha256,
		byteSize: fixture.byteSize,
		materialCount: fixture.materials,
		intensity: String(Number(fixture.emitter.intensity.toFixed(6)))
	};
});

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
});
const runs = [];
let failed = false;
try {
	for (const backend of ['webgpu', 'webgl2']) {
		const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
		if (backend === 'webgl2') {
			await context.addInitScript(() => {
				Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
			});
		}
		for (const fixture of fixtures) {
			const page = await context.newPage();
			const errors = [];
			const pageErrors = [];
			page.on('pageerror', (error) => pageErrors.push(error.message));
			page.on('console', (message) => {
				if (message.type() === 'error') errors.push(message.text());
			});
			const repoPath = (url) => {
				try {
					return new URL(url).pathname;
				} catch {
					return url;
				}
			};
			const responsePromise = page
				.waitForResponse((response) => repoPath(response.url()) === fixture.productionFile, {
					timeout: 30_000
				})
				.catch(() => null);
			const query = new URLSearchParams({
				candidate: fixture.candidate,
				world: 'salon',
				variant: 'production',
				source: 'shipped',
				view: 'close',
				state: 'on',
				paint: '1',
				anchor: 'bulb',
				kind: 'point',
				intensity: fixture.intensity,
				range: '6',
				hud: '0'
			});
			const url = `${base}/tests/e2e/d8c-probe/index-fixture.html?${query}`;
			let record = null;
			let thrown = null;
			try {
				await page.goto(url, { waitUntil: 'domcontentloaded' });
				await page.waitForFunction(() => window.__D8C_READY__ !== undefined, null, {
					polling: 250,
					timeout: 30_000
				});
				record = await page.evaluate(() =>
					Promise.race([
						window.__D8C_READY__.then((value) => JSON.parse(JSON.stringify(value))),
						new Promise((_, reject) => setTimeout(() => reject(new Error('ready timeout 75s')), 75_000))
					])
				);
			} catch (error) {
				thrown = String(error);
			}
			const response = await responsePromise;
			const body = response === null ? null : await response.body().catch(() => null);
			const result = {
				backend,
				assetId: fixture.assetId,
				candidate: fixture.candidate,
				url,
				productionFile: fixture.productionFile,
				http: {
					status: response?.status() ?? null,
					contentType: response?.headers()['content-type'] ?? null,
					contentLength: response?.headers()['content-length'] ?? null
				},
				bodyBytes: body?.byteLength ?? null,
				sha256: body === null ? null : createHash('sha256').update(body).digest('hex'),
				ready: record?.status ?? null,
				modelDrawn: record?.modelDrawn ?? false,
				observedBackend: record?.backend ?? null,
				modelUrl: record?.scenario?.modelUrl ?? null,
				source: record?.scenario?.source ?? null,
				materials: record?.materials?.length ?? null,
				expectedMaterials: fixture.materialCount,
				expectedSha256: fixture.sha256,
				expectedByteSize: fixture.byteSize,
				pageErrors,
				consoleErrors: errors,
				error: thrown
			};
			const checks = [
				result.ready === 'ready',
				result.modelDrawn === true,
				result.modelUrl === fixture.productionFile,
				result.source === 'shipped',
				result.observedBackend === backend,
				result.materials === fixture.materialCount,
				result.http.status === 200,
				result.bodyBytes === fixture.byteSize,
				result.sha256 === fixture.sha256,
				pageErrors.length === 0,
				result.consoleErrors.length === 0
			];
			result.passed = checks.every(Boolean);
			if (!result.passed) failed = true;
			runs.push(result);
			console.log(
				fixture.assetId,
				backend,
				result.passed ? 'passed' : 'FAILED',
				`ready=${result.ready}`,
				`http=${result.http.status}/${result.bodyBytes}`,
				`materials=${result.materials}/${fixture.materialCount}`,
				result.error ?? pageErrors[0] ?? ''
			);
			await page.close();
		}
		await context.close();
	}
} finally {
	await browser.close();
}

const evidence = {
	formatVersion: 1,
	stage: 'D8c.2 cold browser model load',
	base,
	counts: { fixtures: fixtures.length, runs: runs.length, passed: runs.filter((run) => run.passed).length },
	runs,
	passed: !failed
};
writeFileSync(outPath, `${JSON.stringify(evidence, null, 1)}\n`);
console.log(`wrote ${outPath}`);
if (failed) process.exitCode = 1;

/**
 * G4 Stage 3c mounted Cabinet qualification runner (WebGPU only).
 *
 * Usage (from repo root):
 *   node apps/editor/tests/e2e/g4-stage-3c/mounted.mjs [outDir] [webgpu]
 *
 * WebGL2 is unsupported for G4: a non-webgpu argument exits with status 2 and
 * reason `webgpu-required` rather than launching WebGL2 qualification.
 *
 * Exercises the real production `<CanvasHost>` + `<WorldReflectionScope>` paths
 * on both Stage and detached Visitor Preview, verifies live D1 non-zero
 * reflectance/closure/bounce, drives the real `<WorldReflectionScope {caustic}>`
 * seam, runs the 2×2 Primary Caustic convergence & independent CPU
 * Snell/Fresnel reference comparison, captures matched ON/OFF controls for every
 * optical witness, tests invalidation/fallback/refusal/Preview-isolation/
 * Preview-G4-enabled/dispose, writes compact contact sheets and `mounted.json`,
 * and exits non-zero on any failed gate.
 */
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const editorDir = resolve(import.meta.dirname, '../../..');
const outArg = process.argv[2];
const out = outArg ? resolve(outArg) : null;
const requested = process.argv.slice(3);
const unsupported = requested.filter((backend) => backend !== 'webgpu');
if (unsupported.length > 0) {
	console.error(
		`G4 Stage 3c qualification requires WebGPU (webgpu-required); unsupported backend: ${unsupported.join(', ')}`,
	);
	process.exit(2);
}
const backends = ['webgpu'];

if (out) await mkdir(out, { recursive: true });

const server = await createServer({
	root: editorDir,
	configFile: join(editorDir, 'tests/e2e/g4-stage-3c/vite.config.ts'),
	server: { host: '127.0.0.1', port: 0 },
	logLevel: 'error',
});

const failures = [];
const report = {};
let browser;

async function diffPng(page, a, b) {
	const aB64 = a.toString('base64');
	const bB64 = b.toString('base64');
	return page.evaluate(
		async ([sa, sb]) => {
			const load = async (b64) => {
				const res = await fetch(`data:image/png;base64,${b64}`);
				const blob = await res.blob();
				const bmp = await createImageBitmap(blob);
				const c = new OffscreenCanvas(bmp.width, bmp.height);
				const ctx = c.getContext('2d');
				ctx.drawImage(bmp, 0, 0);
				return ctx.getImageData(0, 0, bmp.width, bmp.height);
			};
			const x = await load(sa);
			const y = await load(sb);
			if (x.width !== y.width || x.height !== y.height) {
				return { max: 255, mean: 255, over2: 1, over8: 1 };
			}
			let max = 0;
			let sum = 0;
			let over2 = 0;
			let over8 = 0;
			for (let i = 0; i < x.data.length; i += 4) {
				const dr = Math.abs(x.data[i] - y.data[i]);
				const dg = Math.abs(x.data[i + 1] - y.data[i + 1]);
				const db = Math.abs(x.data[i + 2] - y.data[i + 2]);
				const d = Math.max(dr, dg, db);
				max = Math.max(max, d);
				sum += dr + dg + db;
				if (d > 2) over2++;
				if (d > 8) over8++;
			}
			const pixels = x.width * x.height;
			return {
				max,
				mean: Number((sum / (pixels * 3)).toFixed(4)),
				over2: Number((over2 / pixels).toFixed(4)),
				over8: Number((over8 / pixels).toFixed(4)),
			};
		},
		[aB64, bB64],
	);
}

async function contactSheet(browserInstance, filePath, title, sections) {
	const page = await browserInstance.newPage({
		viewport: { width: 1720, height: 1200 },
		deviceScaleFactor: 1,
	});
	const figure = ([png, label, note]) =>
		`<figure><img src="data:image/png;base64,${png.toString('base64')}"><figcaption><b>${label}</b><br>${note}</figcaption></figure>`;
	const sectionHtml = sections
		.map(
			([heading, cells]) =>
				`<section><h2>${heading}</h2><div class="grid">${cells.map(figure).join('')}</div></section>`,
		)
		.join('');
	await page.setContent(
		`<!doctype html><html><head><style>` +
			`body{margin:16px;font:12px/1.35 system-ui,sans-serif;background:#f4f5f7;color:#1b1d1f}` +
			`h1{font-size:17px;margin:0 0 12px}` +
			`h2{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#4a5159;margin:14px 0 6px}` +
			`.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}` +
			`figure{margin:0;background:#fff;border:1px solid #d7d9dc;border-radius:4px;overflow:hidden}` +
			`img{width:100%;display:block;background:#111}` +
			`figcaption{padding:6px 8px;font-size:11px}` +
			`</style></head><body><h1>${title}</h1>${sectionHtml}</body></html>`,
	);
	await writeFile(filePath, await page.screenshot({ fullPage: true }));
	await page.close();
}

const fmt = (n) => (typeof n === 'number' ? Number(n.toPrecision(5)) : n);

try {
	await server.listen();
	const baseUrl = server.resolvedUrls.local[0];
	browser = await chromium.launch({
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});

	for (const backend of backends) {
		const page = await browser.newPage({
			viewport: { width: 1280, height: 480 },
			deviceScaleFactor: 1,
		});
		// Enable runtime-gated perf marks so we observe real production provideG3Stage g3:pass records.
		await page.addInitScript(() => {
			globalThis.__BISKIQ_PERF__ = { enabled: true };
		});
		const errors = [];
		const shaderIssues = [];
		page.on('pageerror', (e) => errors.push(String(e).slice(0, 600)));
		page.on('console', (m) => {
			const text = m.text();
			if (text.startsWith('[trace:')) console.log(`[${backend}] ${text}`);
			if (m.type() === 'error') errors.push(text.slice(0, 600));
			if (/wgsl|glsl|shader|compile error|pipeline/i.test(text) && m.type() !== 'debug') {
				shaderIssues.push(text.slice(0, 400));
			}
		});
		const expect = (ok, msg) => {
			if (!ok) failures.push(`${backend}: ${msg}`);
		};

		await page.goto(`${baseUrl}tests/e2e/g4-stage-3c/mounted.html?backend=${backend}`);
		await page.waitForFunction(
			() =>
				typeof window.g4Stage?.prepare === 'function' &&
				typeof window.g4Preview?.prepare === 'function',
			null,
			{ timeout: 60_000 },
		);

		const stageInit = await page.evaluate(() => window.g4Stage.prepare());
		const previewInit = await page.evaluate(() => window.g4Preview.prepare());
		const actualBackend = stageInit.backend;
		const row = (report[backend] = {
			requestedBackend: backend,
			actualBackend,
			previewBackend: previewInit.backend,
			scopeCausticBound: {
				stage: stageInit.scopeCausticBound,
				previewIsolated: previewInit.scopeCausticBound,
			},
			device: stageInit.device,
			fieldSummary: stageInit.fieldSummary,
			liveD1: stageInit.liveD1,
			closureCheck: stageInit.closureCheck,
			marks: {
				stageMask: stageInit.markLayerBit,
				previewMask: previewInit.markLayerBit,
			},
			shots: {},
		});

		expect(stageInit.backend === backend, `stage backend ${stageInit.backend} !== ${backend}`);
		expect(previewInit.backend === backend, `preview backend ${previewInit.backend} !== ${backend}`);
		expect(stageInit.scopeCausticBound === true, 'stage WorldReflectionScope caustic not bound');
		expect(previewInit.scopeCausticBound === false, 'isolated preview must not bind caustic');
		expect(previewInit.overlayVisible === false, 'isolated preview overlay must stay hidden');
		expect(previewInit.textureBytes === 0, 'isolated preview overlay must have 0 bytes');
		expect(previewInit.stage === null, 'isolated preview must have no local caustic stage');
		expect(stageInit.liveD1?.readbackOk === true, 'live D1 readback failed');
		expect(stageInit.closureCheck?.available === true, 'live DiffuseHost closure missing');
		expect(
			stageInit.closureCheck?.ordinaryStrictlyPositive === true,
			`live D1 ordinaryMaxExitance must be > 0 (got ${stageInit.closureCheck?.ordinaryMaxExitance})`,
		);
		expect(
			stageInit.closureCheck?.combinedStrictlyGreater === true,
			`combined D1 did not exceed ordinary (${stageInit.closureCheck?.combinedMaxExitance} vs ${stageInit.closureCheck?.ordinaryMaxExitance})`,
		);
		expect(
			stageInit.closureCheck?.bounceStrictlyPositive === true,
			`live D1 caustic bounce must be > 0 (got ${stageInit.liveD1?.maxBounceExitance})`,
		);

		const stageClip = { x: 0, y: 0, width: 640, height: 480 };
		const previewClip = { x: 640, y: 0, width: 640, height: 480 };
		const shot = async (clip = stageClip) => page.screenshot({ clip });

		// Real <WorldReflectionScope {caustic}> -> provideG3Stage -> scene.worker.ts seam test!
		const scopeSeam = await page.evaluate(() => window.g4Stage.runScopeSeamTest());
		row.scopeSeam = scopeSeam;
		expect(scopeSeam.readsDelta > 0, 'WorldReflectionScope did not poll caustic.read()');
		expect(scopeSeam.nonNullReadsDelta > 0, 'WorldReflectionScope never saw non-null caustic request');
		expect(
			scopeSeam.sawG4CapacityOwner === true,
			'WorldReflectionScope did not admit g4-caustic-publication capacity lease',
		);
		expect(
			scopeSeam.afterInvalidateHasG4Owner === false,
			'WorldReflectionScope did not release g4-caustic-publication lease on lens-removed',
		);
		expect(
			scopeSeam.afterClearCapacityUsed.gpu === 0 && scopeSeam.afterClearCapacityUsed.cpu === 0,
			`WorldReflectionScope leaked capacity after clear: ${JSON.stringify(scopeSeam.afterClearCapacityUsed)}`,
		);

		// Consistent display exposure across matched controls (spatial-v1 EV 0).
		await page.evaluate(() => window.g4Expose(0));
		const sectionConvergence = [];
		const sectionOptics = [];
		const sectionControls = [];
		const sectionLifecycle = [];

		// ── Section 1: Decisive 2×2 Primary Caustic convergence (EV 0, spatial-v1) ──
		const p64_2 = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'primary', causticEnabled: true, width: 64, height: 48, spp: 2 }),
		);
		const p64_2Png = await shot();
		const p64_32 = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'primary', causticEnabled: true, width: 64, height: 48, spp: 32 }),
		);
		const p64_32Png = await shot();
		const hiW = 256;
		const hiH = 192;
		const hiSpp = 32;
		const p256_32Off = await page.evaluate(
			([w, h, s]) =>
				window.g4Stage.runShot({
					pose: 'primary',
					causticEnabled: false,
					width: w,
					height: h,
					spp: s,
					storeAs: 'primary-hi-off',
				}),
			[hiW, hiH, hiSpp],
		);
		const p256_32OffPng = await shot();
		const p256_32On = await page.evaluate(
			([w, h, s]) =>
				window.g4Stage.runShot({
					pose: 'primary',
					causticEnabled: true,
					width: w,
					height: h,
					spp: s,
					storeAs: 'primary-hi-on',
				}),
			[hiW, hiH, hiSpp],
		);
		const p256_32OnPng = await shot();
		const p256Delta = await diffPng(page, p256_32OffPng, p256_32OnPng);
		const p256LinDiff = await page.evaluate(() =>
			window.g4Stage.linearDiff('primary-hi-on', 'primary-hi-off', 0.25),
		);
		const p256LinDiffPng = Buffer.from(p256LinDiff.pngBase64, 'base64');
		if (!p256_32On.pass?.g4) {
			throw new Error(
				`primary-hi-on missing g4: caustic=${JSON.stringify(p256_32On.status?.stage?.caustic)} closure=${p256_32On.pass?.closure} labels=${JSON.stringify(p256_32On.pass?.labels)} liveD1=${JSON.stringify(row.liveD1)} closureCheck=${JSON.stringify(row.closureCheck)}`,
			);
		}
		const refCheck = await page.evaluate(() =>
			window.g4Stage.compareStoredPassToReference('primary-hi-on'),
		);

		expect(p256_32On.pass?.g4?.sums?.retainedQ > 0, 'primary 256×192@32 retainedQ must be > 0');
		expect(p256_32On.pass?.g4?.additiveOk === true, 'primary 256×192@32 additive check failed');
		expect(p256Delta.max > 8, `primary 256×192@32 ON/OFF delta too small (${p256Delta.max})`);
		expect(p256LinDiff.maxLinearDelta > 0.1, `primary linear diff too small (${p256LinDiff.maxLinearDelta})`);
		expect(
			refCheck.comparison.centroidErrorM < 0.12,
			`primary retainedQ centroid error ${refCheck.comparison.centroidErrorM} m >= 0.12 m`,
		);
		row.primaryConvergence = {
			low64_2: p64_2.pass,
			low64_32: p64_32.pass,
			hi256_32Off: p256_32Off.pass,
			hi256_32On: p256_32On.pass,
			deltaVsOff: p256Delta,
			linearDiff: {
				width: p256LinDiff.width,
				height: p256LinDiff.height,
				gain: p256LinDiff.gain,
				maxLinearDelta: p256LinDiff.maxLinearDelta,
				meanLinearDelta: p256LinDiff.meanLinearDelta,
				positivePixels: p256LinDiff.positivePixels,
			},
			snellReference: refCheck,
		};
		sectionConvergence.push([
			p64_2Png,
			'Primary · 64×48 @ 2 spp (G4 ON)',
			`owned ${p64_2.pass?.owned} · Q ${fmt(p64_2.pass?.g4?.sums?.retainedQ)} · sampling noise`,
		]);
		sectionConvergence.push([
			p64_32Png,
			'Primary · 64×48 @ 32 spp (G4 ON)',
			`owned ${p64_32.pass?.owned} · Q ${fmt(p64_32.pass?.g4?.sums?.retainedQ)} · converged low-res`,
		]);
		sectionConvergence.push([
			p256_32OnPng,
			`Primary · ${hiW}×${hiH} @ ${hiSpp} spp (G4 ON)`,
			`Q ${fmt(p256_32On.pass?.g4?.sums?.retainedQ)} · addErr ${fmt(p256_32On.pass?.g4?.maxAdditiveError)} · refΔc ${refCheck.comparison.centroidErrorM}m`,
		]);
		sectionConvergence.push([
			p256_32OffPng,
			`Primary control · ${hiW}×${hiH} @ ${hiSpp} spp (G4 OFF)`,
			`ordinary G3 · Δmax ${p256Delta.max}, mean ${p256Delta.mean} (lin Δmax ${p256LinDiff.maxLinearDelta})`,
		]);

		// ── Section 2: Optical witnesses (linear diff, Mirror ON/OFF, Indirect ON/OFF) ──
		sectionOptics.push([
			p256LinDiffPng,
			'Primary linear (ON − OFF) × 0.25',
			`maxLin ${p256LinDiff.maxLinearDelta} · mean ${p256LinDiff.meanLinearDelta} · fluxErr ${(refCheck.comparison.fluxRelativeError * 100).toFixed(1)}%`,
		]);

		const floorOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'diffuse-floor', causticEnabled: true, width: 128, height: 96, spp: 16 }),
		);
		const floorOnPng = await shot();
		const floorQualifiedRatio = floorOn.pass?.g4
			? floorOn.pass.g4.qualifiedPixels / Math.max(1, floorOn.pass.g4.ownedPixels)
			: 0;
		expect(floorQualifiedRatio >= 0.97, `diffuse floor qualified ratio ${floorQualifiedRatio} < 0.97`);
		expect(
			floorOn.pass?.g4?.coverage?.qualified === (floorOn.pass?.g4?.refusedPixels === 0),
			'diffuse floor coverage.qualified must match refusedPixels === 0',
		);
		expect(floorOn.pass?.g4?.sums?.retainedQ > 0, 'diffuse floor Q must be > 0');
		row.shots.diffuseFloor = { on: floorOn.pass };
		sectionOptics.push([
			floorOnPng,
			'Diffuse floor overhead (G4 ON)',
			`128×96 @ 16 spp · ${floorOn.pass?.g4?.qualifiedPixels}/${floorOn.pass?.g4?.ownedPixels} qual · Q ${fmt(floorOn.pass?.g4?.sums?.retainedQ)}`,
		]);

		const mirrorOff = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'mirror', causticEnabled: false, width: 160, height: 120, spp: 16 }),
		);
		const mirrorOffPng = await shot();
		const mirrorOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'mirror', causticEnabled: true, width: 160, height: 120, spp: 16 }),
		);
		const mirrorOnPng = await shot();
		const mirrorDelta = await diffPng(page, mirrorOffPng, mirrorOnPng);
		expect(mirrorOn.pass?.g4?.additiveOk === true, 'mirror additive failed');
		expect(mirrorOn.pass?.g4?.sums?.retainedQ > 0, 'mirror Q must be > 0');
		row.shots.mirror = { on: mirrorOn.pass, offOwned: mirrorOff.pass?.owned, deltaVsOff: mirrorDelta };
		sectionOptics.push([
			mirrorOnPng,
			'Mirror reflection (G4 ON)',
			`160×120 @ 16 spp · Q ${fmt(mirrorOn.pass?.g4?.sums?.retainedQ)} · live D1 closure`,
		]);
		sectionOptics.push([
			mirrorOffPng,
			'Mirror control (G4 OFF)',
			`ordinary G3 · Δmax ${mirrorDelta.max}, mean ${mirrorDelta.mean}`,
		]);

		// ── Section 3: Straight pane, slat occlusion, remote D1 bounce (+4 EV), mixed Q/U ──
		const straightOff = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'straight', causticEnabled: false, width: 128, height: 96, spp: 16 }),
		);
		const straightOffPng = await shot();
		const straightOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'straight', causticEnabled: true, width: 128, height: 96, spp: 16 }),
		);
		const straightOnPng = await shot();
		const straightDelta = await diffPng(page, straightOffPng, straightOnPng);
		expect(straightOn.pass?.g4?.sums?.retainedQ > 0, 'straight pane Q must be > 0');
		row.shots.straight = {
			on: straightOn.pass,
			offOwned: straightOff.pass?.owned,
			deltaVsOff: straightDelta,
		};
		sectionControls.push([
			straightOnPng,
			'Straight-pane blue transmission (ON)',
			`128×96 @ 16 spp · Q ${fmt(straightOn.pass?.g4?.sums?.retainedQ)} · Δmax ${straightDelta.max}`,
		]);
		sectionControls.push([
			straightOffPng,
			'Straight-pane control (G4 OFF)',
			`ordinary G3 · pane occludes sun shadow ray`,
		]);

		const slatOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'slat', causticEnabled: true, width: 128, height: 96, spp: 16 }),
		);
		const slatOnPng = await shot();
		const frac = slatOn.pass?.g4?.fractional;
		expect(frac && frac.boundaryPixels > 0, 'slat must produce boundary pixels');
		expect(
			frac && frac.foregroundExcluded + frac.surfaceBoundaryExcluded > 0,
			'slat must exclude foreground/boundary probes',
		);
		row.shots.slat = { on: slatOn.pass };
		sectionControls.push([
			slatOnPng,
			'Foreground slat occlusion & fractional edge',
			`owned ${slatOn.pass?.owned} · frac ${slatOn.pass?.g4?.fractionalPixels} · fgExcl ${frac?.foregroundExcluded ?? 0}`,
		]);

		const indirectOff = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'indirect', causticEnabled: false, width: 128, height: 96, spp: 16 }),
		);
		const indirectOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'indirect', causticEnabled: true, width: 128, height: 96, spp: 16 }),
		);
		const indirectOnPng = await shot();
		expect(indirectOn.pass?.g4?.additiveOk === true, 'indirect additive failed');
		expect(indirectOn.pass?.g4?.sums?.retainedQ > 0, 'indirect Q must be > 0');
		row.shots.indirect = { on: indirectOn.pass, offOwned: indirectOff.pass?.owned };
		sectionControls.push([
			indirectOnPng,
			'Indirect oblique view (G4 ON)',
			`128×96 @ 16 spp · Q ${fmt(indirectOn.pass?.g4?.sums?.retainedQ)}`,
		]);

		// ── Section 4: Remote D1 bounce (+4 EV ON vs OFF), Mixed Q/U ON vs OFF, Preview ──
		await page.evaluate(() => window.g4Expose(4));
		const remoteOff = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'remote-bounce', causticEnabled: false, width: 128, height: 96, spp: 16 }),
		);
		const remoteOffPng = await shot();
		const remoteOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'remote-bounce', causticEnabled: true, width: 128, height: 96, spp: 16 }),
		);
		const remoteOnPng = await shot();
		const remoteDelta = await diffPng(page, remoteOffPng, remoteOnPng);
		expect(remoteOn.pass?.g4?.sums?.retainedQ > 0, 'remote bounce Q must be > 0');
		expect(
			remoteOn.remoteBouncePatch?.localExitance?.every((v) => v === 0),
			`remote localExitance must be 0 (got ${JSON.stringify(remoteOn.remoteBouncePatch?.localExitance)})`,
		);
		expect(
			remoteOn.remoteBouncePatch?.bounceExitance?.some((v) => v > 0),
			`remote bounceExitance must be > 0 (got ${JSON.stringify(remoteOn.remoteBouncePatch?.bounceExitance)})`,
		);
		row.shots.remoteBounce = {
			ev: 4,
			on: remoteOn.pass,
			remoteBouncePatch: remoteOn.remoteBouncePatch,
			deltaVsOff: remoteDelta,
		};
		sectionLifecycle.push([
			remoteOnPng,
			'Remote D1 bounce · shadowed +Z (+4 EV ON)',
			`local 0 · bounce ${fmt(remoteOn.remoteBouncePatch?.bounceExitance?.[0])} · Δmax ${remoteDelta.max}`,
		]);
		sectionLifecycle.push([
			remoteOffPng,
			'Remote bounce control · +Z (+4 EV OFF)',
			`ordinary G3 at same +4 EV · dim sky fill`,
		]);

		await page.evaluate(() => window.g4Expose(0));
		const mixedOff = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'mixed-qu', causticEnabled: false, width: 128, height: 96, spp: 16 }),
		);
		const mixedOn = await page.evaluate(() =>
			window.g4Stage.runShot({
				pose: 'mixed-qu',
				causticEnabled: true,
				mixedQU: true,
				width: 128,
				height: 96,
				spp: 16,
			}),
		);
		const mixedOnPng = await shot();
		expect(mixedOn.pass?.g4?.sums?.retainedQ > 0, 'mixed Q/U retainedQ must be > 0');
		expect(mixedOn.pass?.g4?.sums?.explicitU > 0, 'mixed Q/U explicitU must be > 0');
		expect(mixedOn.pass?.g4?.additiveOk === true, 'mixed Q/U additive failed');
		row.shots.mixedQU = {
			uEventSource: 'declared-stage-3c-fixture',
			on: mixedOn.pass,
			offOwned: mixedOff.pass?.owned,
		};
		sectionLifecycle.push([
			mixedOnPng,
			'Mixed Q/U (declared box U + sphere floor Q)',
			`Q ${fmt(mixedOn.pass?.g4?.sums?.retainedQ)} · U ${fmt(mixedOn.pass?.g4?.sums?.explicitU)}`,
		]);

		// Lens removal & roughness edits -> immediate stale-result invalidation.
		await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'primary', causticEnabled: true, width: 64, height: 48, spp: 2 }),
		);
		const lensRemoved = await page.evaluate(() =>
			window.g4Stage.editAndInvalidate({ lensPresent: false }),
		);
		expect(lensRemoved.state === 'invalid', `lensRemoved state ${lensRemoved.state}`);
		expect(lensRemoved.reason === 'lens-removed', `lensRemoved reason ${lensRemoved.reason}`);
		expect(lensRemoved.overlayVisible === false, 'lensRemoved left overlay visible');
		expect(lensRemoved.textureBytes === 0, 'lensRemoved leaked textureBytes');
		expect(lensRemoved.ghostFrames === 0, 'lensRemoved left ghost frames');
		expect(
			lensRemoved.capacity.used.cpu === 0 && lensRemoved.capacity.used.gpu === 0,
			`lensRemoved leaked capacity ${JSON.stringify(lensRemoved.capacity.used)}`,
		);

		await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'primary', causticEnabled: true, width: 64, height: 48, spp: 2 }),
		);
		const roughEdit = await page.evaluate(() =>
			window.g4Stage.editAndInvalidate({ roughness: 0.28 }),
		);
		expect(roughEdit.state === 'invalid', `roughEdit state ${roughEdit.state}`);
		expect(roughEdit.reason === 'roughness-changed', `roughEdit reason ${roughEdit.reason}`);
		expect(roughEdit.overlayVisible === false, 'roughEdit left overlay visible');
		expect(roughEdit.textureBytes === 0, 'roughEdit leaked textureBytes');
		expect(roughEdit.ghostFrames === 0, 'roughEdit left ghost frames');
		row.edits = { lensRemoved, roughnessChanged: roughEdit };

		// No-D1 labelled fallback control.
		const noD1 = await page.evaluate(() =>
			window.g4Stage.runShot({
				pose: 'primary',
				causticEnabled: true,
				noD1: true,
				sceneRevision: 'cabinet-nod1',
				width: 64,
				height: 48,
				spp: 2,
			}),
		);
		expect(noD1.pass?.g4?.coverage?.noD1 === true, 'noD1 flag missing');
		expect(noD1.pass?.g4?.coverage?.closureMiss === true, 'noD1 closureMiss flag missing');
		expect(noD1.pass?.g4?.coverage?.qualified === false, 'noD1 must be unqualified');
		row.noD1Fallback = { labels: noD1.pass?.labels, coverage: noD1.pass?.g4?.coverage };

		// Refused GPU overlay generation (zero retry loops, ordinary-only fallback).
		const refusedOverlay = await page.evaluate(() => window.g4Stage.testRefusedOverlay());
		expect(refusedOverlay.state === 'withheld', `refusedOverlay state ${refusedOverlay.state}`);
		expect(refusedOverlay.reason === 'allocation-refused', `refusedOverlay reason ${refusedOverlay.reason}`);
		expect(refusedOverlay.installDelta === 1, `refusedOverlay retry-looped: installDelta=${refusedOverlay.installDelta}`);
		expect(refusedOverlay.immediateOverlayVisible === false, 'refusedOverlay left overlay visible immediately');
		expect(refusedOverlay.immediateTextureBytes === 0, 'refusedOverlay leaked textureBytes immediately');
		expect(refusedOverlay.causticOverlayBytes === 0, 'refusedOverlay retained caustic overlayBytes');
		expect(refusedOverlay.fallbackHasG4 === false, 'refusedOverlay fallback tile carried G4 payload');
		row.refusedOverlay = refusedOverlay;

		// Detached Preview isolation witness (no caustic prop).
		await page.evaluate(() => window.g4Preview.pose('primary'));
		const previewIsoPng = await shot(previewClip);
		const previewIsoStatus = await page.evaluate(() => window.g4Preview.read());
		const stagePreDispose = await page.evaluate(() => window.g4Stage.read());
		expect(previewIsoStatus.overlayVisible === false, 'isolated preview overlay must stay hidden');
		expect(previewIsoStatus.textureBytes === 0, 'isolated preview must have 0 overlay bytes');
		expect(previewIsoStatus.capacity.used.gpu === 0, 'isolated preview must have 0 caustic GPU bytes');
		expect(previewIsoStatus.scopeCausticBound === false, 'isolated preview must not bind caustic');
		expect(previewIsoStatus.stage === null, 'isolated preview must not carry caustic stage');
		expect(
			stagePreDispose.overlayUuid !== null && previewIsoStatus.overlayUuid !== stagePreDispose.overlayUuid,
			'isolated preview and stage must not share an overlay instance',
		);
		row.detachedPreview = {
			isolated: {
				overlays: previewIsoStatus.overlays,
				overlayVisible: previewIsoStatus.overlayVisible,
				textureBytes: previewIsoStatus.textureBytes,
				capacityUsed: previewIsoStatus.capacity.used,
				markLayerBit: previewIsoStatus.markLayerBit,
				isolatedFromStage: previewIsoStatus.overlayUuid !== stagePreDispose.overlayUuid,
			},
		};

		// Positive G4-enabled detached Preview witness (independent opt-in caustic binding).
		await page.evaluate(() => window.g4MountPreviewCaustic());
		await page.waitForFunction(() => typeof window.g4PreviewCaustic?.prepare === 'function', null, {
			timeout: 30_000,
		});
		const prevG4Init = await page.evaluate(() => window.g4PreviewCaustic.prepare());
		const prevG4On = await page.evaluate(() =>
			window.g4PreviewCaustic.runShot({
				pose: 'primary',
				causticEnabled: true,
				width: 96,
				height: 72,
				spp: 8,
			}),
		);
		const prevG4Png = await shot(previewClip);
		const prevG4Invalid = await page.evaluate(() =>
			window.g4PreviewCaustic.editAndInvalidate({ lensPresent: false }),
		);
		const prevG4Dispose = await page.evaluate(() => window.g4PreviewCaustic.dispose());
		await page.evaluate(() => window.g4UnmountPreviewCaustic());

		expect(prevG4Init.scopeCausticBound === true, 'G4-enabled preview scope caustic not bound');
		expect(prevG4On.pass?.g4?.sums?.retainedQ > 0, 'G4-enabled preview retainedQ must be > 0');
		expect(prevG4On.pass?.g4?.additiveOk === true, 'G4-enabled preview additive check failed');
		expect(prevG4Invalid.state === 'invalid', `G4-enabled preview invalid state ${prevG4Invalid.state}`);
		expect(prevG4Invalid.textureBytes === 0, 'G4-enabled preview leaked bytes on invalidation');
		expect(prevG4Dispose.capacity.used.gpu === 0 && prevG4Dispose.capacity.used.cpu === 0, 'G4-enabled preview leaked capacity on dispose');
		expect(prevG4Dispose.capacity.leases === 0, 'G4-enabled preview leaked leases on dispose');
		row.detachedPreview.causticEnabled = {
			scopeCausticBound: prevG4Init.scopeCausticBound,
			pass: prevG4On.pass,
			invalidated: {
				state: prevG4Invalid.state,
				reason: prevG4Invalid.reason,
				textureBytes: prevG4Invalid.textureBytes,
				ghostFrames: prevG4Invalid.ghostFrames,
			},
			dispose: {
				overlayVisible: prevG4Dispose.overlayVisible,
				textureBytes: prevG4Dispose.textureBytes,
				capacityUsed: prevG4Dispose.capacity.used,
				leases: prevG4Dispose.capacity.leases,
			},
		};
		sectionLifecycle.push([
			prevG4Png,
			'Detached Preview · G4 enabled (opt-in)',
			`96×72 @ 8 spp · Q ${fmt(prevG4On.pass?.g4?.sums?.retainedQ)} · iso mark ${previewIsoStatus.markLayerBit}`,
		]);

		// Final resource retirement (dispose Stage + isolated Preview).
		const stageAfterDispose = await page.evaluate(() => window.g4Stage.dispose());
		const previewAfterDispose = await page.evaluate(() => window.g4Preview.dispose());
		expect(stageAfterDispose.overlayVisible === false, 'stage overlay visible after dispose');
		expect(stageAfterDispose.textureBytes === 0, 'stage textureBytes > 0 after dispose');
		expect(
			stageAfterDispose.capacity.used.cpu === 0 && stageAfterDispose.capacity.used.gpu === 0,
			`stage leaked capacity after dispose: ${JSON.stringify(stageAfterDispose.capacity.used)}`,
		);
		expect(stageAfterDispose.capacity.leases === 0, 'stage leaked leases after dispose');
		row.dispose = {
			stage: {
				overlayVisible: stageAfterDispose.overlayVisible,
				textureBytes: stageAfterDispose.textureBytes,
				causticState: stageAfterDispose.stage?.caustic?.state ?? null,
				capacityUsed: stageAfterDispose.capacity.used,
				leases: stageAfterDispose.capacity.leases,
			},
			previewIsolated: {
				capacityUsed: previewAfterDispose.capacity.used,
				leases: previewAfterDispose.capacity.leases,
			},
		};

		const unexpectedErrors = errors.filter((msg) => !/favicon\.ico/i.test(msg));
		row.shaderIssues = shaderIssues;
		row.errors = unexpectedErrors;
		expect(unexpectedErrors.length === 0, `page errors: ${unexpectedErrors.slice(0, 3).join(' | ')}`);

		if (out) {
			await contactSheet(
				browser,
				join(out, `${backend}-contact-sheet.png`),
				`G4 Stage 3c Mounted Cabinet Qualification · ${backend} (actual: ${actualBackend})`,
				[
					['1 · Primary caustic convergence (EV 0, spatial-v1)', sectionConvergence],
					['2 · Linear ON−OFF delta, overhead floor & Mirror ON/OFF (EV 0)', sectionOptics],
					['3 · Straight-pane blue transmission ON/OFF, slat occlusion & indirect view (EV 0)', sectionControls],
					['4 · Remote D1 bounce (+4 EV ON/OFF), Mixed Q/U & G4-enabled Preview', sectionLifecycle],
				],
			);
		}
		await page.close();
	}
} finally {
	await browser?.close();
	await server.close();
}

const summary = { backends, failures, report };
if (out) {
	await writeFile(join(out, 'mounted.json'), JSON.stringify(summary, null, 2));
}
console.log(JSON.stringify(summary, null, 2));
if (failures.length > 0) process.exitCode = 1;

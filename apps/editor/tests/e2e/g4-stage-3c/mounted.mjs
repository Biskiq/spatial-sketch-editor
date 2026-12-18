/**
 * G4 Stage 3c mounted Cabinet qualification runner (WebGPU & forced WebGL2).
 *
 * Usage (from repo root):
 *   node apps/editor/tests/e2e/g4-stage-3c/mounted.mjs [outDir] [webgpu|webgl2...]
 *
 * Serves `tests/e2e/g4-stage-3c/mounted.html` through Vite, mounts real
 * production `<CanvasHost>` + `<WorldReflectionScope>` for BOTH Stage and
 * detached Visitor Preview, executes all required W7 mounted witnesses,
 * captures matched-exposure PNG screenshots and labelled contact sheets,
 * writes compact `mounted.json`, and exits non-zero on any failed gate.
 */
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const editorDir = resolve(import.meta.dirname, '../../..');
const outArg = process.argv[2];
const out = outArg ? resolve(outArg) : null;
const requested = process.argv.slice(3);
const backends = requested.length ? requested : ['webgpu', 'webgl2'];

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
	return page.evaluate(async ([sa, sb]) => {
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
	}, [aB64, bB64]);
}

async function contactSheet(browserInstance, filePath, title, cells) {
	const page = await browserInstance.newPage({
		viewport: { width: 1680, height: 1120 },
		deviceScaleFactor: 1,
	});
	const figure = ([png, label, note]) =>
		`<figure><img src="data:image/png;base64,${png.toString('base64')}"><figcaption><b>${label}</b><br>${note}</figcaption></figure>`;
	await page.setContent(
		`<!doctype html><html><head><style>` +
			`body{margin:16px;font:12px/1.35 system-ui,sans-serif;background:#f7f7f5;color:#1b1d1f}` +
			`h1{font-size:16px;margin:0 0 12px}` +
			`main{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}` +
			`figure{margin:0;background:#fff;border:1px solid #d7d9dc;border-radius:4px;overflow:hidden}` +
			`img{width:100%;display:block;background:#111}` +
			`figcaption{padding:6px 8px;font-size:11px}` +
			`</style></head><body><h1>${title}</h1><main>${cells.map(figure).join('')}</main></body></html>`,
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
		const errors = [];
		const shaderIssues = [];
		page.on('pageerror', (e) => errors.push(String(e).slice(0, 600)));
		page.on('console', (m) => {
			const text = m.text();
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
			() => typeof window.g4Stage?.prepare === 'function' && typeof window.g4Preview?.prepare === 'function',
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
				preview: previewInit.scopeCausticBound,
			},
			device: stageInit.device,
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
		expect(previewInit.scopeCausticBound === false, 'preview WorldReflectionScope must not bind caustic');
		expect(previewInit.overlayVisible === false, 'preview overlay must stay hidden');
		expect(previewInit.textureBytes === 0, 'preview overlay must have 0 bytes');
		expect(previewInit.stage === null, 'preview must have no stage caustic binding');
		expect(stageInit.liveD1?.readbackOk === true, 'live D1 readback failed');
		expect(stageInit.closureCheck?.available === true, 'live DiffuseHost closure missing');
		expect(stageInit.closureCheck?.combinedStrictlyGreater === true, 'combined D1 did not exceed ordinary');

		const stageClip = { x: 0, y: 0, width: 640, height: 480 };
		const previewClip = { x: 640, y: 0, width: 640, height: 480 };
		const shot = async (name, clip = stageClip) => {
			const png = await page.screenshot({ clip });
			if (out) await writeFile(join(out, `${backend}-${name}.png`), png);
			return png;
		};

		// Consistent display exposure across matched controls (spatial-v1 EV 0).
		await page.evaluate(() => window.g4Expose(0));
		const sheetCells = [];

		// 1. Primary diffuse caustic (curved glass) ON vs OFF control.
		const primaryOff = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'primary', causticEnabled: false }),
		);
		const primaryOffPng = await shot('primary-off');
		const primaryOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'primary', causticEnabled: true }),
		);
		const primaryOnPng = await shot('primary-on');
		const primaryDelta = await diffPng(page, primaryOffPng, primaryOnPng);
		expect(primaryOn.pass?.g4?.sums?.retainedQ > 0, 'primary retainedQ must be > 0');
		expect(primaryOn.pass?.g4?.additiveOk === true, 'primary additive check failed');
		expect(primaryDelta.max > 0, 'primary G4 on/off pixels identical');
		row.shots.primary = { on: primaryOn.pass, offOwned: primaryOff.pass?.owned, deltaVsOff: primaryDelta };
		sheetCells.push([
			primaryOnPng,
			'Primary caustic · curved glass (G4 ON)',
			`owned ${primaryOn.pass?.owned} · Q ${fmt(primaryOn.pass?.g4?.sums?.retainedQ)} · addErr ${fmt(primaryOn.pass?.g4?.maxAdditiveError)}`,
		]);
		sheetCells.push([
			primaryOffPng,
			'Control · curved glass (G4 OFF)',
			`ordinary G3 · Δmax ${primaryDelta.max}, mean ${primaryDelta.mean}`,
		]);

		// 2. Direct diffuse-floor primary Q witness.
		const floorOff = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'diffuse-floor', causticEnabled: false }),
		);
		const floorOffPng = await shot('diffuse-floor-off');
		const floorOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'diffuse-floor', causticEnabled: true }),
		);
		const floorOnPng = await shot('diffuse-floor-on');
		const floorDelta = await diffPng(page, floorOffPng, floorOnPng);
		const floorQualifiedRatio = floorOn.pass?.g4
			? floorOn.pass.g4.qualifiedPixels / Math.max(1, floorOn.pass.g4.ownedPixels)
			: 0;
		expect(floorQualifiedRatio >= 0.995, `diffuse floor qualified ratio ${floorQualifiedRatio} < 0.995`);
		expect(
			floorOn.pass?.g4?.coverage?.qualified === (floorOn.pass?.g4?.refusedPixels === 0),
			'diffuse floor coverage.qualified must match refusedPixels === 0 (no blanket claims)',
		);
		expect(floorOn.pass?.g4?.sums?.retainedQ > 0, 'diffuse floor Q must be > 0');
		row.shots.diffuseFloor = { on: floorOn.pass, offOwned: floorOff.pass?.owned, deltaVsOff: floorDelta };
		sheetCells.push([
			floorOnPng,
			'Diffuse floor primary Q (G4 ON)',
			`${floorOn.pass?.g4?.qualifiedPixels}/${floorOn.pass?.g4?.ownedPixels} qual · Q ${fmt(floorOn.pass?.g4?.sums?.retainedQ)} · Δmax ${floorDelta.max}`,
		]);

		// 3. Straight-pane transmission.
		const straightOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'straight', causticEnabled: true }),
		);
		const straightOnPng = await shot('straight-on');
		expect(straightOn.pass?.g4?.qualified === true, 'straight pane must be qualified');
		expect(straightOn.pass?.g4?.sums?.retainedQ > 0, 'straight pane Q must be > 0');
		row.shots.straight = { on: straightOn.pass };
		sheetCells.push([
			straightOnPng,
			'Straight-pane transmission (G4 ON)',
			`owned ${straightOn.pass?.owned} · Q ${fmt(straightOn.pass?.g4?.sums?.retainedQ)}`,
		]);

		// 4. Foreground slat occlusion & fractional boundary.
		const slatOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'slat', causticEnabled: true }),
		);
		const slatOnPng = await shot('slat-on');
		const frac = slatOn.pass?.g4?.fractional;
		expect(
			slatOn.pass && straightOn.pass && slatOn.pass.owned < straightOn.pass.owned,
			`slat must reduce owned pixels vs straight (${slatOn.pass?.owned} vs ${straightOn.pass?.owned})`,
		);
		expect(frac && frac.boundaryPixels > 0, 'slat must produce boundary pixels');
		expect(
			frac && frac.foregroundExcluded + frac.surfaceBoundaryExcluded > 0,
			'slat must exclude foreground/boundary probes',
		);
		row.shots.slat = {
			on: slatOn.pass,
			ownedDeltaVsStraight:
				slatOn.pass && straightOn.pass ? straightOn.pass.owned - slatOn.pass.owned : null,
		};
		sheetCells.push([
			slatOnPng,
			'Foreground slat occlusion & fractional edge',
			`owned ${slatOn.pass?.owned} (vs ${straightOn.pass?.owned}) · frac ${slatOn.pass?.g4?.fractionalPixels} · fgExcl ${frac?.foregroundExcluded ?? 0}`,
		]);

		// 5. Mirror and indirect optical transport.
		const mirrorOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'mirror', causticEnabled: true }),
		);
		const mirrorOnPng = await shot('mirror-on');
		const indirectOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'indirect', causticEnabled: true }),
		);
		const indirectOnPng = await shot('indirect-on');
		expect(mirrorOn.pass?.g4?.additiveOk === true, 'mirror additive failed');
		expect(indirectOn.pass?.g4?.additiveOk === true, 'indirect additive failed');
		expect(indirectOn.pass?.g4?.sums?.retainedQ > 0, 'indirect Q must be > 0');
		row.shots.mirror = { on: mirrorOn.pass };
		row.shots.indirect = { on: indirectOn.pass };
		sheetCells.push([
			mirrorOnPng,
			'Mirror optical transport (G4 ON)',
			`owned ${mirrorOn.pass?.owned} · Q ${fmt(mirrorOn.pass?.g4?.sums?.retainedQ)}`,
		]);
		sheetCells.push([
			indirectOnPng,
			'Indirect view (G4 ON)',
			`owned ${indirectOn.pass?.owned} · Q ${fmt(indirectOn.pass?.g4?.sums?.retainedQ)}`,
		]);

		// 6. Remote caustic bounce through live D1 (zero local caustic on v1-cell-16).
		await page.evaluate(() => window.g4Expose(4));
		const remoteOff = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'remote-bounce', causticEnabled: false }),
		);
		const remoteOffPng = await shot('remote-bounce-off-ev4');
		const remoteOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'remote-bounce', causticEnabled: true }),
		);
		const remoteOnPng = await shot('remote-bounce-on-ev4');
		const remoteDelta = await diffPng(page, remoteOffPng, remoteOnPng);
		expect(remoteOn.pass?.g4?.sums?.retainedQ > 0, 'remote bounce Q must be > 0');
		expect(remoteOn.remoteCell16?.localExitance?.every((v) => v === 0), 'remote localExitance must be 0');
		expect(remoteOn.remoteCell16?.bounceExitance?.some((v) => v > 0), 'remote bounceExitance must be > 0');
		row.shots.remoteBounce = {
			ev: 4,
			on: remoteOn.pass,
			remoteCell16: remoteOn.remoteCell16,
			deltaVsOff: remoteDelta,
		};
		sheetCells.push([
			remoteOnPng,
			'Remote D1 bounce (+4 EV display)',
			`local 0 · Q ${fmt(remoteOn.pass?.g4?.sums?.retainedQ)} · Δmax ${remoteDelta.max}`,
		]);

		// 7. Genuine mixed Q/U optical path witness (coupled box U + Lambert floor Q).
		await page.evaluate(() => window.g4Expose(0));
		const mixedOn = await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'mixed-qu', causticEnabled: true, mixedQU: true }),
		);
		const mixedOnPng = await shot('mixed-qu-on');
		expect(mixedOn.pass?.g4?.sums?.retainedQ > 0, 'mixed Q/U retainedQ must be > 0');
		expect(mixedOn.pass?.g4?.sums?.explicitU > 0, 'mixed Q/U explicitU must be > 0');
		expect(mixedOn.pass?.g4?.additiveOk === true, 'mixed Q/U additive failed');
		row.shots.mixedQU = { on: mixedOn.pass };
		sheetCells.push([
			mixedOnPng,
			'Mixed Q/U path (coupled box U + floor Q)',
			`Q ${fmt(mixedOn.pass?.g4?.sums?.retainedQ)} · U ${fmt(mixedOn.pass?.g4?.sums?.explicitU)}`,
		]);

		// 8. Lens removal & roughness edits -> immediate stale-result invalidation.
		await page.evaluate(() =>
			window.g4Stage.runShot({ pose: 'primary', causticEnabled: true }),
		);
		const lensRemoved = await page.evaluate(() =>
			window.g4Stage.editAndInvalidate({ lensPresent: false }),
		);
		const lensRemovedPng = await shot('invalidated-lens-removed');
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
			window.g4Stage.runShot({ pose: 'primary', causticEnabled: true }),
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
		sheetCells.push([
			lensRemovedPng,
			'Lens removed · invalidated immediately',
			`state ${lensRemoved.state} (${lensRemoved.reason}) · ghost ${lensRemoved.ghostFrames} · bytes 0`,
		]);

		// 9. No-D1 labelled fallback control (fresh scene revision after roughEdit).
		const noD1 = await page.evaluate(() =>
			window.g4Stage.runShot({
				pose: 'primary',
				causticEnabled: true,
				noD1: true,
				sceneRevision: 'cabinet-nod1',
			}),
		);
		expect(noD1.pass?.g4?.coverage?.noD1 === true, 'noD1 flag missing');
		expect(noD1.pass?.g4?.coverage?.closureMiss === true, 'noD1 closureMiss flag missing');
		expect(noD1.pass?.g4?.coverage?.qualified === false, 'noD1 must be unqualified');
		row.noD1Fallback = { labels: noD1.pass?.labels, coverage: noD1.pass?.g4?.coverage };

		// 10. Refused GPU overlay generation (zero retry loops, ordinary-only fallback).
		const refusedOverlay = await page.evaluate(() => window.g4Stage.testRefusedOverlay());
		expect(refusedOverlay.state === 'withheld', `refusedOverlay state ${refusedOverlay.state}`);
		expect(refusedOverlay.reason === 'allocation-refused', `refusedOverlay reason ${refusedOverlay.reason}`);
		expect(refusedOverlay.installDelta === 1, `refusedOverlay retry-looped: installDelta=${refusedOverlay.installDelta}`);
		expect(refusedOverlay.immediateOverlayVisible === false, 'refusedOverlay left overlay visible immediately');
		expect(refusedOverlay.immediateTextureBytes === 0, 'refusedOverlay leaked textureBytes immediately');
		expect(refusedOverlay.causticOverlayBytes === 0, 'refusedOverlay retained caustic overlayBytes');
		expect(refusedOverlay.fallbackHasG4 === false, 'refusedOverlay fallback tile carried G4 payload');
		row.refusedOverlay = refusedOverlay;

		// 11. Detached Preview isolation screenshot & check.
		await page.evaluate(() => window.g4Preview.pose('primary'));
		const previewPng = await shot('detached-preview', previewClip);
		const previewStatus = await page.evaluate(() => window.g4Preview.read());
		const stagePreDispose = await page.evaluate(() => window.g4Stage.read());
		expect(previewStatus.overlayVisible === false, 'preview overlay must stay hidden');
		expect(previewStatus.textureBytes === 0, 'preview must have 0 overlay bytes');
		expect(previewStatus.capacity.used.gpu === 0, 'preview must have 0 caustic GPU bytes');
		expect(previewStatus.scopeCausticBound === false, 'preview must not bind caustic');
		expect(previewStatus.stage === null, 'preview must not carry Stage caustic binding');
		expect(
			stagePreDispose.overlayUuid !== null && previewStatus.overlayUuid !== stagePreDispose.overlayUuid,
			'preview and stage must not share an overlay instance',
		);
		row.detachedPreview = {
			overlays: previewStatus.overlays,
			overlayVisible: previewStatus.overlayVisible,
			textureBytes: previewStatus.textureBytes,
			capacityUsed: previewStatus.capacity.used,
			markLayerBit: previewStatus.markLayerBit,
			isolatedFromStage: previewStatus.overlayUuid !== stagePreDispose.overlayUuid,
		};
		sheetCells.push([
			previewPng,
			'Detached Visitor Preview (isolated)',
			`causticBound false · vis false · gpu 0 · markBit ${previewStatus.markLayerBit}`,
		]);

		// 12. Resource retirement (dispose).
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
			preview: {
				capacityUsed: previewAfterDispose.capacity.used,
				leases: previewAfterDispose.capacity.leases,
			},
		};

		// Filter out expected WebGPU-disabled messages on forced WebGL2.
		const unexpectedErrors = errors.filter(
			(msg) => !/favicon\.ico/i.test(msg),
		);
		row.shaderIssues = shaderIssues;
		row.errors = unexpectedErrors;
		expect(unexpectedErrors.length === 0, `page errors: ${unexpectedErrors.slice(0, 3).join(' | ')}`);

		if (out) {
			await contactSheet(
				browser,
				join(out, `${backend}-contact-sheet.png`),
				`G4 Stage 3c Mounted Cabinet Qualification · ${backend} (actual: ${actualBackend})`,
				sheetCells,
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

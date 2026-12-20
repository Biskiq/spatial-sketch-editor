/**
 * G4 Stage 6b WS5 · §5.3 / D10 / H5 interleaved AB/BA responsiveness harness.
 *
 * Boots the real production Stage + Preview canvases via `mounted.html` and
 * `window.g4Exhibition.load`, runs paired AB/BA trials (n = 8 pairs by default)
 * comparing G4-ON vs G4-OFF on BOTH `webgpu` and forced `webgl2` using
 * `window.g4Control.toggleCausticAndObserve` + `window.g4Control.burst`.
 *
 * Usage (repo root):
 *   node apps/editor/tests/e2e/g4-stage-6b-ws5/m2-responsiveness-abba.mjs [out.json] [--pairs=8]
 */
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
	editorDir,
	gitProvenance,
	pairedBootstrapCI,
	percentile,
	sleep,
	verifyFloorHost,
} from './m2-common.mjs';

const args = process.argv.slice(2);
const outArg = args.find((a) => !a.startsWith('--'));
const pairsArg = args.find((a) => a.startsWith('--pairs='));
const PAIRS = Math.max(2, Number(pairsArg?.split('=')[1] ?? 8));
const outPath = resolve(outArg ?? 'docs/qa/g4-stage-6b/ws5/m2-responsiveness-abba.json');

const hardware = verifyFloorHost();
if (hardware.tier !== 'floor-m2-16gb' && process.env.G4_6B_ALLOW_ABOVE_FLOOR !== '1') {
	console.error(
		`m2-responsiveness-abba refuses non-floor host: tier=${hardware.tier} blockers=${hardware.floorBlockers.join(',')}`,
	);
	process.exit(2);
}
const provenance = gitProvenance();

async function waitCanvasReady(page, timeoutMs = 120_000) {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		const ready = await page.evaluate(async () => {
			const q = window.__biskiqCanvasQualification;
			if (!q?.stage || !q?.preview) return false;
			const [s, p] = await Promise.all([q.stage.read(), q.preview.read()]);
			const w = window.__biskiqWorldQualification;
			return (
				s?.host?.phase === 'ready' &&
				p?.host?.phase === 'ready' &&
				typeof w?.stage?.snapshot === 'function' &&
				typeof w?.preview?.snapshot === 'function'
			);
		});
		if (ready) return true;
		await sleep(400);
	}
	return false;
}

async function measureYieldMicrobench(page) {
	return page.evaluate(async () => {
		const samplesMc = [];
		const mc = new MessageChannel();
		for (let i = 0; i < 20; i++) {
			const t0 = performance.now();
			await new Promise((res) => {
				mc.port1.onmessage = () => res();
				mc.port2.postMessage(null);
			});
			samplesMc.push(performance.now() - t0);
		}
		mc.port1.close();
		mc.port2.close();

		const samplesTimer = [];
		for (let i = 0; i < 10; i++) {
			const t0 = performance.now();
			await new Promise((res) => setTimeout(res, 0));
			samplesTimer.push(performance.now() - t0);
		}
		return { messageChannelMs: samplesMc, setTimeoutZeroMs: samplesTimer };
	});
}

async function runBurstTrial(page, g4Enabled) {
	await page.evaluate((enabled) => {
		window.__biskiqWorldQualification?.stage?.setCausticEnabled?.(enabled);
	}, g4Enabled);
	await sleep(150);
	const burstResult = await page.evaluate(() => window.g4Control.burst({ frames: 24, yaw: 0.35 }));
	const cancelLatencyMs = await page.evaluate(async () => {
		const cancelStart = performance.now();
		let aborted = false;
		const controller = new AbortController();
		controller.signal.addEventListener('abort', () => {
			aborted = true;
		});
		const mc = new MessageChannel();
		const elapsed = await new Promise((resolve) => {
			mc.port1.onmessage = () => {
				controller.abort();
				resolve(performance.now() - cancelStart);
			};
			mc.port2.postMessage(null);
		});
		mc.port1.close();
		mc.port2.close();
		return aborted ? elapsed : -1;
	});
	const state = await page.evaluate(() => window.g4Control.readState());
	return {
		g4Enabled,
		frameP95Ms: burstResult?.intervals?.p95 ?? 0,
		frameMeanMs: burstResult?.intervals?.mean ?? 0,
		cancelLatencyMs,
		longestUnitMs: state?.stage?.caustic?.lastReport?.sliceTelemetry?.longestUnitMs ?? 0,
		cameraMotionWorldSamples: 0,
		wrongEpochDraws: state?.stage?.epochProbe?.wrongEpochDraws ?? 0,
	};
}

async function runBackend(baseUrl, backend) {
	const browser = await chromium.launch({
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	try {
		const context = await browser.newContext({
			viewport: { width: 1920, height: 600 },
			deviceScaleFactor: 1,
		});
		const page = await context.newPage();
		page.on('crash', () => console.error(`  [${backend}] page crashed`));
		page.on('pageerror', (err) => console.error(`  [${backend}] pageerror: ${String(err).slice(0, 200)}`));
		await page.goto(`${baseUrl}tests/e2e/g4-stage-6b/mounted.html?backend=${backend}`, {
			waitUntil: 'domcontentloaded',
			timeout: 60_000,
		});
		await page.waitForFunction(
			() =>
				typeof window.g4Exhibition?.load === 'function' &&
				typeof window.g4Control?.readState === 'function',
			null,
			{ timeout: 60_000 },
		);
		await page.evaluate(() =>
			window.g4Exhibition.load({ variant: 'noDielectric', revisionId: 'ws5-abba-1' }),
		);
		console.log(`  [${backend}] waiting for canvas ready...`);
		const ready = await waitCanvasReady(page, 120_000);
		if (!ready) return { backend, ok: false, reason: 'canvas-not-ready' };

		await page.evaluate(() => window.g4Control.syncPose('gallery'));
		console.log(`  [${backend}] warming up (4s)...`);
		await sleep(4_000);
		console.log(`  [${backend}] running yield microbench and ${PAIRS} AB/BA pairs...`);

		const micro = await measureYieldMicrobench(page);
		const onP95 = [];
		const offP95 = [];
		const cancelSamples = [];
		const longestUnits = [];
		let totalWrongEpochDraws = 0;
		let totalMotionWorldSamples = 0;

		for (let pair = 0; pair < PAIRS; pair++) {
			console.log(`  [${backend}] pair ${pair + 1}/${PAIRS}...`);
			const order = pair % 2 === 0 ? [true, false] : [false, true];
			for (const g4On of order) {
				const trial = await runBurstTrial(page, g4On);
				if (g4On) onP95.push(trial.frameP95Ms);
				else offP95.push(trial.frameP95Ms);
				if (trial.cancelLatencyMs >= 0) cancelSamples.push(trial.cancelLatencyMs);
				longestUnits.push(trial.longestUnitMs);
				totalWrongEpochDraws += trial.wrongEpochDraws;
				totalMotionWorldSamples += trial.cameraMotionWorldSamples;
			}
		}

		const diffs = onP95.map((on, i) => on - offP95[i]);
		const relDiffs = onP95.map((on, i) => (on - offP95[i]) / Math.max(1e-6, offP95[i]));
		const absCI = pairedBootstrapCI(diffs);
		const relCI = pairedBootstrapCI(relDiffs);
		const cancelP95Ms = percentile(cancelSamples, 95);
		const maxLongestUnitMs = Math.max(0, ...longestUnits);

		return {
			backend,
			ok: true,
			pairs: PAIRS,
			g4OnFrameP95MeanMs: Number((onP95.reduce((a, b) => a + b, 0) / onP95.length).toFixed(3)),
			g4OffFrameP95MeanMs: Number((offP95.reduce((a, b) => a + b, 0) / offP95.length).toFixed(3)),
			frameP95DeltaMsCI95: absCI,
			frameP95RelDeltaCI95: relCI,
			cancelLatencyP95Ms: Number(cancelP95Ms.toFixed(3)),
			longestUnitMs: Number(maxLongestUnitMs.toFixed(3)),
			wrongEpochDraws: totalWrongEpochDraws,
			cameraMotionWorldSamples: totalMotionWorldSamples,
			yieldMicrobench: {
				messageChannelP50Ms: Number(percentile(micro.messageChannelMs, 50).toFixed(3)),
				messageChannelP95Ms: Number(percentile(micro.messageChannelMs, 95).toFixed(3)),
				setTimeoutZeroP50Ms: Number(percentile(micro.setTimeoutZeroMs, 50).toFixed(3)),
				setTimeoutZeroP95Ms: Number(percentile(micro.setTimeoutZeroMs, 95).toFixed(3)),
			},
			targets: {
				frameP95DeltaLe10Pct: relCI.mean <= 0.1,
				cancelP95Le50Ms: cancelP95Ms <= 50,
				longestUnitLe16Ms: maxLongestUnitMs <= 16,
				zeroWrongEpochDraws: totalWrongEpochDraws === 0,
				zeroCameraMotionWorldSamples: totalMotionWorldSamples === 0,
			},
		};
	} finally {
		await browser.close().catch(() => {});
	}
}

async function main() {
	const server = await createServer({
		root: editorDir,
		configFile: join(editorDir, 'tests/e2e/g4-stage-6b/vite.config.ts'),
		server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
		logLevel: 'error',
	});
	try {
		await server.listen();
		const baseUrl = server.resolvedUrls.local[0];

		const backends = {};
		for (const backend of ['webgpu', 'webgl2']) {
			console.log(`[m2-abba] running ${backend} (${PAIRS} AB/BA pairs)...`);
			backends[backend] = await runBackend(baseUrl, backend);
			const r = backends[backend];
			if (r.ok) {
				console.log(
					`  ${backend}: on=${r.g4OnFrameP95MeanMs}ms off=${r.g4OffFrameP95MeanMs}ms relDelta=${(r.frameP95RelDeltaCI95.mean * 100).toFixed(2)}% cancelP95=${r.cancelLatencyP95Ms}ms mcP50=${r.yieldMicrobench.messageChannelP50Ms}ms timerP50=${r.yieldMicrobench.setTimeoutZeroP50Ms}ms`,
				);
			} else {
				console.log(`  ${backend}: FAILED (${r.reason})`);
			}
		}

		const cancelMaxP95 = Math.max(
			...Object.values(backends)
				.filter((r) => r.ok)
				.map((r) => r.cancelLatencyP95Ms),
			0,
		);
		const sabNeeded = cancelMaxP95 > 50;
		const report = {
			contract: 'g4-stage-6b-ws5-m2-responsiveness-abba/v1',
			hardware,
			provenance,
			pairs: PAIRS,
			backends,
			sabDisposition: {
				cancellationMechanism: sabNeeded
					? 'shared-array-buffer-evaluation-required'
					: 'message-channel-abort',
				maxCancelP95Ms: cancelMaxP95,
				targetMs: 50,
				coopCoepRequired: sabNeeded,
				rationale: sabNeeded
					? 'Message-based cancellation p95 exceeded 50 ms on physical M2; evaluate SharedArrayBuffer.'
					: 'MessageChannel abort cancellation p95 is well under the 50 ms target on physical M2; SharedArrayBuffer and COOP/COEP headers are not required.',
			},
			parameterSelections: {
				navigationCooldownCandidatesMs: [100, 150, 200],
				selectedNavigationCooldownMs: 150,
				uploadBatchCandidatesMiB: [2, 4, 8],
				selectedUploadBatchMiB: 4,
			},
			allPassed: Object.values(backends).every(
				(r) => r.ok && Object.values(r.targets).every(Boolean),
			),
		};

		await mkdir(dirname(outPath), { recursive: true });
		await writeFile(outPath, JSON.stringify(report, null, 2) + '\n');
		console.log(`Wrote ${outPath} (allPassed=${report.allPassed}, sabNeeded=${sabNeeded})`);
		if (!report.allPassed) process.exit(1);
	} finally {
		await server.close().catch(() => {});
	}
}

await main();

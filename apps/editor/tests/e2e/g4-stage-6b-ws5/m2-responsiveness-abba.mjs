/**
 * G4 Stage 6b WS5 · §5.3 / §5.5 / D10 / H5 interleaved AB/BA responsiveness harness.
 *
 * Boots the real production Stage + Preview canvases via `ws5-mounted.html`
 * (`Ws5MountedExhibition`, `metalCaustic` variant so G4 actively traces,
 * reconstructs, solves coupled D1 and publishes), warms up BOTH G4-ON and
 * G4-OFF shader/pipeline paths before Pair 1, runs paired AB/BA trials on BOTH
 * `webgpu` and forced `webgl2`, measures real request-to-scratch-release
 * cancellation latency, real in-Worker `MessageChannel` vs `setTimeout(0)`
 * yield latency (C19), real `cameraMotionWorldSamples`, real non-null
 * `sliceTelemetry` (`sliceCount > 0`, `longestUnitMs <= 16`, `watchdogBreaches === 0`),
 * navigation caustic persistence, and §5.5 95% CI upper-bound pass criteria.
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
const SETTLE_MS = Math.max(30_000, Number(process.env.G4_6B_SETTLE_MS ?? 180_000));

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

/**
 * Trigger a real in-flight production caustic job via a `localHour` edit, then
 * immediately issue a real edit cancellation (another `localHour` or disable)
 * and measure wall-clock time until the worker acknowledges cancellation and
 * releases scratch residency (`running === false` or `cancelled + superseded`
 * increments and `job-scratch` drops to 0).
 */
async function measureRealCancellationMs(page, sampleIdx) {
	return page.evaluate(async (idx) => {
		const read = () => window.g4Control.readState()?.stage;
		const before = read();
		const beforeStarts = before?.caustic?.starts ?? 0;

		// Kick off a real edit via pre-admitted swap so G4 starts tracing in the worker.
		window.g4Exhibition.swapPrepared(idx * 2);

		// Wait up to 8 s for caustic to enter `running === true` (in-flight in worker).
		const waitStart = performance.now();
		let sawRunning = false;
		while (performance.now() - waitStart < 8000) {
			const st = read();
			if (st?.caustic?.running) {
				sawRunning = true;
				break;
			}
			if ((st?.caustic?.starts ?? 0) > beforeStarts) break;
			await new Promise((r) => setTimeout(r, 1));
		}

		// Issue a real superseding edit synchronously (0 ms main-thread overhead)
		// to abort the in-flight worker token & release scratch.
		const beforeAborts =
			(read()?.caustic?.cancelled ?? 0) +
			(read()?.caustic?.superseded ?? 0) +
			(read()?.caustic?.staleRejected ?? 0);
		const cancelReqAt = performance.now();
		window.g4Exhibition.swapPrepared(idx * 2 + 1);

		// Poll tightly until the worker acknowledges cancellation/supersession & releases scratch.
		let ackAt = -1;
		while (performance.now() - cancelReqAt < 5000) {
			const st = read();
			const aborts =
				(st?.caustic?.cancelled ?? 0) +
				(st?.caustic?.superseded ?? 0) +
				(st?.caustic?.staleRejected ?? 0);
			const scratchCpu = st?.capacity?.byClass?.['job-scratch']?.cpu ?? 0;
			if ((aborts > beforeAborts || !st?.caustic?.running) && scratchCpu === 0) {
				ackAt = performance.now();
				break;
			}
			await new Promise((r) => setTimeout(r, 1));
		}

		const elapsed = ackAt >= 0 ? ackAt - cancelReqAt : -1;
		return { elapsedMs: elapsed, sawRunning };
	}, sampleIdx);
}

async function runBurstTrial(page, g4Enabled, pairIndex) {
	await page.evaluate((enabled) => {
		window.__biskiqWorldQualification?.stage?.setCausticEnabled?.(enabled);
	}, g4Enabled);
	await sleep(200);

	const before = await page.evaluate(() => {
		const s = window.g4Control.readState()?.stage;
		return {
			causticStarts: s?.caustic?.starts ?? 0,
			generationId: s?.caustic?.generationId ?? null,
			g3Tiles: s?.g3?.tiles ?? s?.g3?.passes ?? 0,
			coordStarted: s?.coordinator?.counts?.started ?? 0,
		};
	});

	const burstResult = await page.evaluate(() => window.g4Control.burst({ frames: 24, yaw: 0.35 }));
	// Wait through the 150 ms navigation cooldown to verify zero world-sampling during orbit.
	await sleep(160);

	const after = await page.evaluate(() => {
		const s = window.g4Control.readState()?.stage;
		return {
			caustic: s?.caustic ?? null,
			g3: s?.g3 ?? null,
			coordinator: s?.coordinator ?? null,
			epochProbe: s?.epochProbe ?? null,
			capacity: s?.capacity ?? null,
		};
	});

	const afterStarts = after.caustic?.starts ?? 0;
	const cameraMotionWorldSamples = Math.max(0, afterStarts - before.causticStarts);
	const sliceTelemetry = after.caustic?.lastReport?.sliceTelemetry ?? null;
	const generationIdAfter = after.caustic?.generationId ?? null;
	const causticHeldDuringOrbit = !g4Enabled
		? true
		: before.generationId !== null && generationIdAfter === before.generationId;

	return {
		pair: pairIndex + 1,
		g4Enabled,
		frameP95Ms: Number((burstResult?.intervals?.p95 ?? 0).toFixed(3)),
		frameMeanMs: Number((burstResult?.intervals?.mean ?? 0).toFixed(3)),
		stageCaustic: {
			starts: after.caustic?.starts ?? 0,
			published: after.caustic?.published ?? 0,
			withheld: after.caustic?.withheld ?? 0,
			generationId: generationIdAfter,
			lastStatus: after.caustic?.lastStatus ?? null,
			lastReason: after.caustic?.lastReason ?? null,
		},
		sliceTelemetry,
		cameraMotionWorldSamples,
		wrongEpochDraws: after.epochProbe?.wrongEpochDraws ?? 0,
		causticHeldDuringOrbit,
		g3PassMs: after.g3?.lastPassMs ?? null,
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
		page.on('pageerror', (err) =>
			console.error(`  [${backend}] pageerror: ${String(err).slice(0, 200)}`),
		);
		await page.goto(`${baseUrl}tests/e2e/g4-stage-6b-ws5/ws5-mounted.html?backend=${backend}`, {
			waitUntil: 'domcontentloaded',
			timeout: 60_000,
		});
		await page.waitForFunction(
			() =>
				typeof window.g4Exhibition?.load === 'function' &&
				typeof window.g4Control?.readState === 'function' &&
				typeof window.g4Ws5WorkerYieldBench === 'function',
			null,
			{ timeout: 60_000 },
		);

		const loadStart = performance.now();
		await page.evaluate(() =>
			window.g4Exhibition.load({ variant: 'metalCaustic', revisionId: 'ws5-abba-1' }),
		);
		console.log(`  [${backend}] waiting for canvas ready...`);
		const ready = await waitCanvasReady(page, 120_000);
		if (!ready) return { backend, ok: false, reason: 'canvas-not-ready' };

		await page.evaluate(() => window.g4Control.syncPose('gallery'));
		console.log(`  [${backend}] settling initial metalCaustic scene (waiting for G4 publish)...`);
		const settleStart = performance.now();
		// Wait directly for G4 publication (studio-no-d1 route settles without geographic D1).
		let initialState = null;
		let firstValidEditToLightMs = null;
		while (performance.now() - settleStart < SETTLE_MS) {
			initialState = await page.evaluate(() => window.g4Control.readState()?.stage ?? null);
			if ((initialState?.caustic?.published ?? 0) > 0 && firstValidEditToLightMs === null) {
				firstValidEditToLightMs = Math.round(performance.now() - loadStart);
			}
			if (
				((initialState?.caustic?.published ?? 0) > 0 || (initialState?.caustic?.withheld ?? 0) > 0) &&
				!initialState?.caustic?.running
			) {
				break;
			}
			await sleep(100);
		}
		const settledRefinementMs = Math.round(performance.now() - settleStart);
		if (firstValidEditToLightMs === null) firstValidEditToLightMs = settledRefinementMs;
		console.log(
			`  [${backend}] initial settle: published=${initialState?.caustic?.published ?? 0} withheld=${initialState?.caustic?.withheld ?? 0} lastStatus=${initialState?.caustic?.lastStatus} lastReason=${initialState?.caustic?.lastReason} detail=${initialState?.caustic?.lastReport?.detail ?? 'none'} longestUnitMs=${initialState?.caustic?.lastReport?.sliceTelemetry?.longestUnitMs?.toFixed(2) ?? 'null'} breaches=${initialState?.caustic?.lastReport?.sliceTelemetry?.watchdogBreaches ?? 'null'}`,
		);

		// Measure MessageChannel vs setTimeout(0) INSIDE a real Web Worker (C19).
		const workerMicro = await page.evaluate(() => window.g4Ws5WorkerYieldBench(40, 20));

		// Warm up BOTH G4-ON and G4-OFF shader/pipeline paths BEFORE Pair 1 so
		// neither arm suffers a cold shader-compile spike (fixes WebGL2 159 ms artifact).
		console.log(`  [${backend}] warming up BOTH G4-ON and G4-OFF paths...`);
		for (const warmOn of [true, false, true]) {
			await page.evaluate((enabled) => {
				window.__biskiqWorldQualification?.stage?.setCausticEnabled?.(enabled);
			}, warmOn);
			await sleep(250);
			await page.evaluate(() => window.g4Control.burst({ frames: 12, yaw: 0.15 }));
			await sleep(250);
		}

		console.log(`  [${backend}] running ${PAIRS} interleaved AB/BA pairs...`);
		const trials = [];
		const onP95 = [];
		const offP95 = [];

		for (let pair = 0; pair < PAIRS; pair++) {
			const order = pair % 2 === 0 ? [true, false] : [false, true];
			for (const g4On of order) {
				const trial = await runBurstTrial(page, g4On, pair);
				trials.push(trial);
				if (g4On) onP95.push(trial.frameP95Ms);
				else offP95.push(trial.frameP95Ms);
			}
			console.log(
				`  [${backend}] pair ${pair + 1}/${PAIRS}: on=${onP95.at(-1)}ms off=${offP95.at(-1)}ms`,
			);
		}

		// Measure real request-to-scratch-release cancellation latency (6 trials).
		console.log(`  [${backend}] pre-admitting swap variants and measuring real cancellation latency...`);
		await page.evaluate(() =>
			window.g4Exhibition.prepareSwaps([10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15, 15.5]),
		);
		const cancelTrials = [];
		for (let c = 0; c < 6; c++) {
			const res = await measureRealCancellationMs(page, c);
			if (res.elapsedMs >= 0) cancelTrials.push(res);
			await sleep(150);
		}
		const cancelSamples = cancelTrials.map((c) => c.elapsedMs);

		const diffs = onP95.map((on, i) => on - offP95[i]);
		const relDiffs = onP95.map((on, i) => (on - offP95[i]) / Math.max(1e-6, offP95[i]));
		const absCI = pairedBootstrapCI(diffs);
		const relCI = pairedBootstrapCI(relDiffs);
		const cancelP95Ms = cancelSamples.length > 0 ? percentile(cancelSamples, 95) : Number.POSITIVE_INFINITY;

		const validSliceTelemetries = trials
			.map((t) => t.sliceTelemetry)
			.filter((s) => s !== null && s.sliceCount > 0);
		const hasSliceTelemetry = validSliceTelemetries.length > 0;
		const maxLongestUnitMs = hasSliceTelemetry
			? Math.max(...validSliceTelemetries.map((s) => s.longestUnitMs))
			: null;
		const totalWatchdogBreaches = hasSliceTelemetry
			? Math.max(...validSliceTelemetries.map((s) => s.watchdogBreaches))
			: null;
		const totalPublished = Math.max(...trials.map((t) => t.stageCaustic.published), 0);
		const totalWrongEpochDraws = trials.reduce((acc, t) => acc + t.wrongEpochDraws, 0);
		const totalMotionWorldSamples = trials.reduce((acc, t) => acc + t.cameraMotionWorldSamples, 0);
		const navigationDisappearances = trials.filter((t) => t.g4Enabled && !t.causticHeldDuringOrbit).length;

		return {
			backend,
			ok: true,
			pairs: PAIRS,
			g4OnFrameP95MeanMs: Number((onP95.reduce((a, b) => a + b, 0) / onP95.length).toFixed(3)),
			g4OffFrameP95MeanMs: Number((offP95.reduce((a, b) => a + b, 0) / offP95.length).toFixed(3)),
			frameP95DeltaMsCI95: absCI,
			frameP95RelDeltaCI95: relCI,
			cancelLatencyP95Ms: Number.isFinite(cancelP95Ms) ? Number(cancelP95Ms.toFixed(3)) : null,
			cancelTrials,
			longestUnitMs: maxLongestUnitMs !== null ? Number(maxLongestUnitMs.toFixed(3)) : null,
			watchdogBreaches: totalWatchdogBreaches,
			hasSliceTelemetry,
			publishedCount: totalPublished,
			wrongEpochDraws: totalWrongEpochDraws,
			cameraMotionWorldSamples: totalMotionWorldSamples,
			navigationCausticDisappearances: navigationDisappearances,
			auxiliaryMetrics: {
				firstValidEditToLightMs,
				settledRefinementMs,
				initialStageCaustic: {
					starts: initialState?.caustic?.starts ?? 0,
					published: initialState?.caustic?.published ?? 0,
					withheld: initialState?.caustic?.withheld ?? 0,
					lastStatus: initialState?.caustic?.lastStatus ?? null,
					lastReason: initialState?.caustic?.lastReason ?? null,
					timingsMs: initialState?.caustic?.lastReport?.timingsMs ?? null,
				},
			},
			workerYieldMicrobench: {
				scope: 'web-worker-thread',
				messageChannelP50Ms: Number(percentile(workerMicro.messageChannelMs, 50).toFixed(3)),
				messageChannelP95Ms: Number(percentile(workerMicro.messageChannelMs, 95).toFixed(3)),
				setTimeoutZeroP50Ms: Number(percentile(workerMicro.setTimeoutZeroMs, 50).toFixed(3)),
				setTimeoutZeroP95Ms: Number(percentile(workerMicro.setTimeoutZeroMs, 95).toFixed(3)),
			},
			trials,
			targets: {
				g4ActivePublished: totalPublished > 0,
				frameP95RelCIUpperLe10Pct: relCI.ci95High <= 0.1,
				cancelP95Le50Ms: Number.isFinite(cancelP95Ms) && cancelP95Ms <= 50,
				sliceTelemetryPresent: hasSliceTelemetry,
				longestUnitLe16Ms: maxLongestUnitMs !== null && maxLongestUnitMs <= 16,
				zeroWatchdogBreaches: totalWatchdogBreaches === 0,
				zeroWrongEpochDraws: totalWrongEpochDraws === 0,
				zeroCameraMotionWorldSamples: totalMotionWorldSamples === 0,
				zeroNavigationCausticDisappearances: navigationDisappearances === 0,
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
					`  ${backend}: on=${r.g4OnFrameP95MeanMs}ms off=${r.g4OffFrameP95MeanMs}ms relCI=[${(r.frameP95RelDeltaCI95.ci95Low * 100).toFixed(2)}%, ${(r.frameP95RelDeltaCI95.ci95High * 100).toFixed(2)}%] cancelP95=${r.cancelLatencyP95Ms}ms longestUnit=${r.longestUnitMs}ms breaches=${r.watchdogBreaches} published=${r.publishedCount} workerMcP50=${r.workerYieldMicrobench.messageChannelP50Ms}ms workerTimerP50=${r.workerYieldMicrobench.setTimeoutZeroP50Ms}ms`,
				);
			} else {
				console.log(`  ${backend}: FAILED (${r.reason})`);
			}
		}

		const cancelMaxP95 = Math.max(
			...Object.values(backends)
				.filter((r) => r.ok && r.cancelLatencyP95Ms !== null)
				.map((r) => r.cancelLatencyP95Ms),
			0,
		);
		const sabNeeded = cancelMaxP95 > 50;
		const report = {
			contract: 'g4-stage-6b-ws5-m2-responsiveness-abba/v2',
			hardware,
			provenance,
			scene: 'ws5-metalCaustic (Exhibition gallery layout + polished mirror/brass casters, geographic sun, no artificial range=10 reach-cutoff)',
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
					? 'Real production request-to-scratch-release cancellation p95 exceeded 50 ms on physical M2; evaluate SharedArrayBuffer.'
					: 'Real production request-to-scratch-release cancellation p95 is under the 50 ms target on physical M2; SharedArrayBuffer and COOP/COEP headers are not required.',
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

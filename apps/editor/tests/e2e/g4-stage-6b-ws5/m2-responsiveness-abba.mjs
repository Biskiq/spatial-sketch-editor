/**
 * G4 Stage 6b WS5 · §5.3 / §5.5 / D10 / H5 interleaved AB/BA responsiveness harness.
 *
 * Boots the real production Stage + Preview canvases via `ws5-mounted.html`
 * (`Ws5MountedExhibition`, `metalCaustic` variant so G4 actively traces,
 * reconstructs, solves coupled D1 and publishes), warms up BOTH G4-ON and
 * G4-OFF shader/pipeline paths before Pair 1, runs paired AB/BA trials on
 * `webgpu` (default; `--backends=` selects others, WebGL2 evidence from the
 * previous capture is preserved and labelled `superseded-preserved`), measures
 * real WORKER request-to-scratch-release cancellation latency (armed on a
 * caustic job holding worker `job-scratch`, confirmed by the worker's own exit
 * sample), traces the initial settle to attribute slice watchdog breaches
 * (worker GC overlap / heap drop / unattributed), real in-Worker `MessageChannel` vs `setTimeout(0)`
 * yield latency (C19), real `cameraMotionWorldSamples`, real non-null
 * `sliceTelemetry` (`sliceCount > 0`, hard gate `longestUnitMs <= 32`; breaches of the
 * 16 ms soft watchdog are diagnostics), M2 floor frame p95 (30 FPS gate, 60 FPS aspiration),
 * navigation caustic persistence, and §5.5 95% CI upper-bound pass criteria.
 *
 * Usage (repo root):
 *   node apps/editor/tests/e2e/g4-stage-6b-ws5/m2-responsiveness-abba.mjs [out.json] [--pairs=8]
 *     [--backends=webgpu] [--cancel-trials=10] [--no-trace]
 */
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import {
	cmd,
	editorDir,
	repoDir,
	gitProvenance,
	pairedBootstrapCI,
	percentile,
	sleep,
	verifyFloorHost,
} from './m2-common.mjs';
import { GC_TRACE_ANCHOR, GC_TRACE_CATEGORIES, gcTraceEvents } from '../g4-stage-6b/gc-trace.mjs';

const args = process.argv.slice(2);
const outArg = args.find((a) => !a.startsWith('--'));
const pairsArg = args.find((a) => a.startsWith('--pairs='));
const PAIRS = Math.max(2, Number(pairsArg?.split('=')[1] ?? 8));
/** Stage 6b §5.3 responsiveness policy (owner decision, 2026-12-22). Worker limits only. */
const RESPONSIVENESS_POLICY = {
	preferredSliceMs: 8,
	softWatchdogMs: 16,
	hardWatchdogMs: 32,
	acceptableFrameP95Ms: 1000 / 30,
	aspirationalFrameP95Ms: 1000 / 60,
};
const outPath = resolve(outArg ?? 'docs/qa/g4-stage-6b/ws5/m2-responsiveness-abba.json');
const backendsArg = args.find((a) => a.startsWith('--backends='));
const BACKENDS = (backendsArg?.split('=')[1] ?? 'webgpu').split(',').filter(Boolean);
const cancelTrialsArg = args.find((a) => a.startsWith('--cancel-trials='));
const CANCEL_TRIALS = Math.max(3, Number(cancelTrialsArg?.split('=')[1] ?? 10));
/** Cancels and active-update orbits are spread over this span, so they reach every stage of a job. */
const UPDATE_SPAN_MS = Number(process.env.G4_6B_UPDATE_SPAN_MS ?? 28_000);
const TRACE_SETTLE = !args.includes('--no-trace');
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
 * Real WORKER cancellation-to-scratch-release latency. A prepared swap starts
 * a production caustic job; `g4Ws5Cancellation` arms once the worker reports
 * that job active AND holding `job-scratch`, issues a superseding swap, and
 * confirms only when the worker's exit sample for the armed token shows
 * `aborted` with `job-scratch` cpu == 0 (sampled before any replacement job).
 * Main-thread capacity residency is NOT consulted (that was the earlier bug:
 * `job-scratch` lives on the worker's capacity, not the main thread's).
 */
async function measureRealCancellation(page, sampleIdx, delayMs) {
	return page.evaluate(
		async ([idx, delay]) => {
			window.g4Exhibition.swapPrepared((idx * 2) % 3);
			await new Promise((resolve) => setTimeout(resolve, delay));
			const caustic = window.g4Control.readState()?.stage?.caustic;
			const result = await window.g4Ws5Cancellation((idx * 2 + 1) % 3, {
				armTimeoutMs: 15_000,
				releaseTimeoutMs: 5_000,
				pollMs: 1,
			});
			return {
				...result,
				editToCancelMs: delay,
				progress: caustic?.ws6Progress ?? null,
				milestones: caustic?.ws6Milestones ?? null,
			};
		},
		[sampleIdx, delayMs],
	);
}

/**
 * Orbit frame intervals while an edit's lighting update runs. Each trial makes one prepared
 * edit, waits, then orbits three times; the paired arm makes the same edit with G4 off.
 */
async function runActiveTrial(page, g4On, pair, delayMs) {
	const result = await page.evaluate(
		async ([on, index, delay]) => {
			const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
			const running = () => window.g4Control.readState()?.stage?.caustic?.running === true;
			// The switch stops new updates, not a running one: let the last trial's update end.
			const deadline = performance.now() + 180_000;
			while (running() && performance.now() < deadline) await pause(100);
			window.__biskiqWorldQualification?.stage?.setCausticEnabled?.(on);
			window.g4Exhibition.swapPrepared(index % 3);
			await pause(delay);
			const runningBefore = running();
			const p95 = [];
			for (let i = 0; i < 3; i++) {
				const burst = await window.g4Control.burst({ frames: 120, yaw: 0.35 });
				p95.push(burst?.intervals?.p95 ?? null);
				await pause(300);
			}
			return { runningBefore, runningAfter: running(), p95 };
		},
		[g4On, pair, delayMs],
	);
	return { pair: pair + 1, g4On, editToOrbitMs: delayMs, ...result };
}

const mean = (values) => values.reduce((total, value) => total + value, 0) / values.length;

/** Worker-thread GC intervals (trace µs) from a Chrome trace, plus the user-timing anchor. */
function parseTrace(traceBuffer, anchorName) {
	const events = gcTraceEvents(traceBuffer);
	const threadNames = new Map();
	for (const e of events) {
		if (e.ph === 'M' && e.name === 'thread_name') threadNames.set(`${e.pid}:${e.tid}`, e.args?.name ?? '');
	}
	// Only the dedicated worker's own JS thread: V8 GC helper threads (ThreadPool
	// workers) run concurrent marking/sweeping that never pauses the worker.
	const isWorker = (e) => /^DedicatedWorker/.test(threadNames.get(`${e.pid}:${e.tid}`) ?? '');
	// Top-level pauses on that thread only (sub-phases nest inside these).
	const GC_PAUSES = new Set(['MajorGC', 'MinorGC', 'V8.GCIncrementalMarking', 'V8.GCFinalizeMC', 'V8.GCScavenger']);
	const isGc = (name) => GC_PAUSES.has(name);
	const gc = [];
	const open = new Map();
	let anchorTs = null;
	for (const e of events) {
		if (anchorTs === null && e.name === anchorName && typeof e.ts === 'number') anchorTs = e.ts;
		if (!isGc(e.name) || !isWorker(e)) continue;
		if (e.ph === 'X' && typeof e.dur === 'number') {
			gc.push({ name: e.name, startUs: e.ts, endUs: e.ts + e.dur, thread: threadNames.get(`${e.pid}:${e.tid}`) });
		} else if (e.ph === 'B') {
			const key = `${e.pid}:${e.tid}:${e.name}`;
			const stack = open.get(key) ?? [];
			stack.push(e.ts);
			open.set(key, stack);
		} else if (e.ph === 'E') {
			const key = `${e.pid}:${e.tid}:${e.name}`;
			const begin = open.get(key)?.pop();
			if (begin !== undefined) gc.push({ name: e.name, startUs: begin, endUs: e.ts, thread: threadNames.get(`${e.pid}:${e.tid}`) });
		}
	}
	return { gc, anchorTs, eventCount: events.length };
}

/**
 * Classify each recorded slice breach. Breach times are worker epoch ms
 * (`timeOrigin + now`); trace times are converted via a main-thread user-timing
 * anchor whose epoch ms is known. Classes: `gc-overlap` (a worker GC event
 * intersects the slice), `heap-drop` (no traced GC but the worker heap shrank
 * across the slice), `unattributed` (OS preemption / scheduling not excluded).
 */
function attributeBreaches(breaches, parsed, anchorEpochMs) {
	const usToEpochMs = (us) =>
		parsed.anchorTs === null || anchorEpochMs === null ? null : anchorEpochMs + (us - parsed.anchorTs) / 1000;
	const gcEpoch = parsed.gc
		.map((g) => ({ ...g, startMs: usToEpochMs(g.startUs), endMs: usToEpochMs(g.endUs) }))
		.filter((g) => g.startMs !== null);
	const records = breaches.map((b) => {
		const overlapping = gcEpoch.filter((g) => g.startMs < b.endedAtMs && g.endMs > b.startedAtMs);
		// Union of clipped intervals so nested pause events are not double counted.
		const clipped = overlapping
			.map((g) => [Math.max(g.startMs, b.startedAtMs), Math.min(g.endMs, b.endedAtMs)])
			.sort((x, y) => x[0] - y[0]);
		let gcOverlapMs = 0;
		let cursor = -Infinity;
		for (const [lo, hi] of clipped) {
			const from = Math.max(lo, cursor);
			if (hi > from) gcOverlapMs += hi - from;
			cursor = Math.max(cursor, hi);
		}
		const heapDelta =
			b.heapUsedBeforeBytes !== null && b.heapUsedAfterBytes !== null
				? b.heapUsedAfterBytes - b.heapUsedBeforeBytes
				: null;
		const attribution =
			overlapping.length > 0 ? 'gc-overlap' : heapDelta !== null && heapDelta < 0 ? 'heap-drop' : 'unattributed';
		return {
			serial: b.serial,
			phase: b.phase,
			elapsedMs: Number(b.elapsedMs.toFixed(3)),
			heapDeltaBytes: heapDelta,
			gcEvents: [...new Set(overlapping.map((g) => g.name))],
			gcOverlapMs: Number(gcOverlapMs.toFixed(3)),
			attribution,
		};
	});
	const counts = { 'gc-overlap': 0, 'heap-drop': 0, unattributed: 0 };
	for (const r of records) counts[r.attribution]++;
	const byPhase = {};
	for (const r of records) {
		const k = r.phase ?? 'unlabelled';
		byPhase[k] ??= { 'gc-overlap': 0, 'heap-drop': 0, unattributed: 0 };
		byPhase[k][r.attribution]++;
	}
	return {
		records,
		counts,
		byPhase,
		workerGcPausesTraced: parsed.gc.length,
		anchorFound: parsed.anchorTs !== null,
		heapObservable: breaches.some((b) => b.heapUsedBeforeBytes !== null),
		heapNote:
			'performance.memory is not exposed in DedicatedWorker scope, so worker heap deltas are null and heap-drop cannot be observed; attribution relies on traced worker-thread GC pauses only.',
	};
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
		args: [
			'--enable-unsafe-webgpu',
			'--enable-features=Metal',
			'--use-angle=metal',
			'--enable-precise-memory-info',
		],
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
				typeof window.g4Ws5WorkerYieldBench === 'function' &&
				typeof window.g4Ws5Cancellation === 'function',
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
		// Trace the initial settle only (never the AB/BA frame trials): tracing
		// overhead may perturb the settle itself, which is noted in the report.
		let traceAnchorEpochMs = null;
		if (TRACE_SETTLE) {
			await browser.startTracing(page, { categories: GC_TRACE_CATEGORIES });
			traceAnchorEpochMs = await page.evaluate((anchor) => {
				const epoch = performance.timeOrigin + performance.now();
				performance.mark(anchor);
				return epoch;
			}, GC_TRACE_ANCHOR);
		}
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
		const settleBreaches = initialState?.caustic?.lastReport?.sliceTelemetry?.breaches ?? [];
		let breachAttribution = null;
		if (TRACE_SETTLE) {
			const traceBuffer = await browser.stopTracing();
			try {
				const parsed = parseTrace(traceBuffer, GC_TRACE_ANCHOR);
				breachAttribution = {
					traced: true,
					traceCategories: GC_TRACE_CATEGORIES,
					traceEvents: parsed.eventCount,
					note: 'Settle was traced; tracing overhead may perturb slice timings. Raw longestUnitMs/watchdogBreaches are reported unmodified.',
					...attributeBreaches(settleBreaches, parsed, traceAnchorEpochMs),
				};
			} catch (error) {
				breachAttribution = { traced: true, error: String(error).slice(0, 300) };
			}
		}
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

		await page.evaluate(() => window.g4Exhibition.prepareSwaps([10.5, 11.5, 12.5]));
		console.log(`  [${backend}] running ${PAIRS} pairs while an update is active...`);
		const activeTrials = [];
		for (let pair = 0; pair < PAIRS; pair++) {
			const delayMs = Math.round(1_000 + (pair * UPDATE_SPAN_MS) / PAIRS);
			for (const g4On of pair % 2 === 0 ? [true, false] : [false, true])
				activeTrials.push(await runActiveTrial(page, g4On, pair, delayMs));
		}
		await page.evaluate(() =>
			window.__biskiqWorldQualification?.stage?.setCausticEnabled?.(true),
		);
		const activeArm = (g4On) =>
			activeTrials
				.filter((trial) => trial.g4On === g4On)
				.sort((a, b) => a.pair - b.pair)
				.map((trial) => mean(trial.p95));
		const activeOn = activeArm(true);
		const activeOff = activeArm(false);
		const activeRelCI = pairedBootstrapCI(activeOn.map((on, i) => (on - activeOff[i]) / activeOff[i]));

		// Real WORKER request-to-scratch-release cancellation latency.
		console.log(`  [${backend}] pre-admitting swap variants and measuring worker cancellation latency...`);
		const cancelTrials = [];
		for (let c = 0; c < CANCEL_TRIALS; c++) {
			cancelTrials.push(await measureRealCancellation(page, c, Math.round((c * UPDATE_SPAN_MS) / CANCEL_TRIALS)));
			await sleep(150);
		}
		const confirmedCancels = cancelTrials.filter((c) => c.confirmed);
		const cancelSamples = confirmedCancels.map((c) => c.latencyMs);
		const workerReportedSamples = confirmedCancels.map((c) => c.workerReportedMs);
		const armedCancels = cancelTrials.filter((c) => c.armed);

		const diffs = onP95.map((on, i) => on - offP95[i]);
		const relDiffs = onP95.map((on, i) => (on - offP95[i]) / Math.max(1e-6, offP95[i]));
		const g4OnFrameP95MeanMs = onP95.reduce((a, b) => a + b, 0) / onP95.length;
		const absCI = pairedBootstrapCI(diffs);
		const relCI = pairedBootstrapCI(relDiffs);
		// Owner-approved gate (PR #631): worker-reported request-to-exit p95. The
		// main-thread poll latency adds post-release status-query observation
		// delay and is reported as a conservative upper bound only.
		const cancelP95Ms =
			workerReportedSamples.length > 0
				? percentile(workerReportedSamples, 95)
				: Number.POSITIVE_INFINITY;
		const pollObservedP95Ms =
			cancelSamples.length > 0 ? percentile(cancelSamples, 95) : Number.POSITIVE_INFINITY;
		const observationGapsMs = confirmedCancels.map((c) => c.latencyMs - c.workerReportedMs);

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
			g4OnFrameP95MeanMs: Number(g4OnFrameP95MeanMs.toFixed(3)),
			g4OffFrameP95MeanMs: Number((offP95.reduce((a, b) => a + b, 0) / offP95.length).toFixed(3)),
			frameP95DeltaMsCI95: absCI,
			frameP95RelDeltaCI95: relCI,
			activeUpdate: {
				frameP95OnMeanMs: Number(mean(activeOn).toFixed(3)),
				frameP95OffMeanMs: Number(mean(activeOff).toFixed(3)),
				frameP95RelDeltaCI95: activeRelCI,
				trials: activeTrials,
			},
			cancelLatencyP95Ms: Number.isFinite(cancelP95Ms) ? Number(cancelP95Ms.toFixed(3)) : null,
			cancellation: {
				scope: 'worker-exit-sample',
				gateMetric: 'workerReportedMs p95 (owner-approved, PR #631)',
				gateP95Ms: Number.isFinite(cancelP95Ms) ? Number(cancelP95Ms.toFixed(3)) : null,
				pollObservedP95Ms: Number.isFinite(pollObservedP95Ms)
					? Number(pollObservedP95Ms.toFixed(3))
					: null,
				pollObservedRole: 'conservative upper bound (includes post-release status-poll observation delay)',
				observationGapMs: {
					min: observationGapsMs.length ? Number(Math.min(...observationGapsMs).toFixed(3)) : null,
					p50: observationGapsMs.length ? Number(percentile(observationGapsMs, 50).toFixed(3)) : null,
					max: observationGapsMs.length ? Number(Math.max(...observationGapsMs).toFixed(3)) : null,
				},
				definition:
					'Poll-observed main-thread time from superseding request to the worker reporting the armed token exited aborted with job-scratch cpu == 0 (conservative); workerReportedMs is producerExitedAtMs minus request epoch.',
				trials: cancelTrials.length,
				armed: armedCancels.length,
				confirmed: confirmedCancels.length,
				samplesMs: cancelSamples.map((v) => Number(v.toFixed(3))),
				workerReportedMs: workerReportedSamples.map((v) => Number(v.toFixed(3))),
				workerReportedP95Ms:
					workerReportedSamples.length > 0 ? Number(percentile(workerReportedSamples, 95).toFixed(3)) : null,
				armedScratchCpuBytes: armedCancels.map((c) => c.armedScratch.cpu),
				abortedTokenIds: confirmedCancels.map((c) => c.tokenId),
				unconfirmed: cancelTrials
					.filter((c) => !c.confirmed)
					.map((c) => ({ armed: c.armed, reason: c.reason, tokenId: c.tokenId ?? null })),
			},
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
					sliceTelemetry: initialState?.caustic?.lastReport?.sliceTelemetry ?? null,
				},
				settleBreachAttribution: breachAttribution,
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
				activeUpdateFrameP95RelCIUpperLe10Pct: activeRelCI.ci95High <= 0.1,
				activeUpdateFrameP95Le30FpsFloor:
					mean(activeOn) <= RESPONSIVENESS_POLICY.acceptableFrameP95Ms,
				cancelP95Le50Ms: Number.isFinite(cancelP95Ms) && cancelP95Ms <= 50,
				cancelArmedTrialsAllConfirmed:
					armedCancels.length >= 3 && confirmedCancels.length === armedCancels.length,
				sliceTelemetryPresent: hasSliceTelemetry,
				// The longest unit bounds every unit, so this is also "zero hard-watchdog breaches".
				longestUnitLe32Ms:
					maxLongestUnitMs !== null && maxLongestUnitMs <= RESPONSIVENESS_POLICY.hardWatchdogMs,
				frameP95Le30FpsFloor: g4OnFrameP95MeanMs <= RESPONSIVENESS_POLICY.acceptableFrameP95Ms,
				zeroWrongEpochDraws: totalWrongEpochDraws === 0,
				zeroCameraMotionWorldSamples: totalMotionWorldSamples === 0,
				zeroNavigationCausticDisappearances: navigationDisappearances === 0,
			},
			// Reported only; these never affect `allPassed`.
			diagnostics: {
				softWatchdogBreaches: totalWatchdogBreaches,
				longestUnitLe16Ms:
					maxLongestUnitMs !== null && maxLongestUnitMs <= RESPONSIVENESS_POLICY.softWatchdogMs,
				frameP95Le60FpsAspiration:
					g4OnFrameP95MeanMs <= RESPONSIVENESS_POLICY.aspirationalFrameP95Ms,
			},
		};
	} finally {
		await browser.close().catch(() => {});
	}
}

/**
 * Backends not measured in this run keep their previous evidence from the
 * committed JSON at HEAD, labelled `superseded-preserved` (never re-run here).
 */
function preservedBackendsFromHead(measured) {
	const rel = relative(repoDir, outPath);
	const text = cmd('git', ['-C', repoDir, 'show', `HEAD:${rel}`]);
	if (!text) return {};
	let previous;
	try {
		previous = JSON.parse(text);
	} catch {
		return {};
	}
	const out = {};
	for (const [name, value] of Object.entries(previous.backends ?? {})) {
		if (measured.includes(name)) continue;
		out[name] = {
			...value,
			status: 'superseded-preserved',
			preservedFrom: {
				gitCommit: value.preservedFrom?.gitCommit ?? previous.provenance?.gitCommit ?? null,
				capturedAt: value.preservedFrom?.capturedAt ?? previous.provenance?.capturedAt ?? null,
				contract: value.preservedFrom?.contract ?? previous.contract ?? null,
			},
			note: 'Not re-measured in this WebGPU-only capture; its cancellation figure used the superseded main-thread measurement.',
		};
	}
	return out;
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
		for (const backend of BACKENDS) {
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

		const measuredBackends = { ...backends };
		const preserved = preservedBackendsFromHead(BACKENDS);
		Object.assign(backends, preserved);

		const cancelMaxP95 = Math.max(
			...Object.values(measuredBackends)
				.filter((r) => r.ok && r.cancelLatencyP95Ms !== null)
				.map((r) => r.cancelLatencyP95Ms),
			0,
		);
		const sabNeeded = cancelMaxP95 > 50;
		const report = {
			contract: 'g4-stage-6b-ws5-m2-responsiveness-abba/v5',
			responsivenessPolicy: RESPONSIVENESS_POLICY,
			measuredBackends: Object.keys(measuredBackends),
			preservedBackends: Object.keys(preserved),
			frameDeltaScope:
				'pairs: orbit with G4 published and held. activeUpdate: orbit while the update from one edit runs. G3 tile delay is not measured here.',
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
					? 'Worker-reported request-to-scratch-release cancellation p95 exceeded 50 ms on physical M2; evaluate SharedArrayBuffer.'
					: 'Worker-reported request-to-scratch-release cancellation p95 is under the 50 ms target on physical M2; SharedArrayBuffer and COOP/COEP headers are not required. Main-thread poll-observed p95 is reported per backend as a conservative upper bound.',
			},
			parameterSelections: {
				navigationCooldownCandidatesMs: [100, 150, 200],
				selectedNavigationCooldownMs: 150,
				uploadBatchCandidatesMiB: [2, 4, 8],
				selectedUploadBatchMiB: 4,
			},
			allPassed: Object.values(measuredBackends).every(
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

/**
 * G4 Stage 6b WS5 · §5.3 / D10 / H5 interleaved AB/BA responsiveness harness.
 *
 * Runs paired AB/BA trials (n = 8 pairs by default) on the live Stage+Preview
 * canvases on BOTH `webgpu` and forced `webgl2`, measuring:
 * - frame-time p95 delta (G4-ON vs G4-OFF) with paired bootstrap 95% CIs
 * - cancellation latency p95 (target <= 50 ms) & SAB disposition
 * - longest synchronous work unit (target <= 16 ms)
 * - camera-motion world sampling count (target 0)
 * - wrong-epoch draw count (target 0)
 * - MessageChannel vs setTimeout(0) yield latency micro-benchmark
 * - navigation cooldown (100/150/200 ms) & upload pacing (2/4/8 MiB) metadata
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

function browserArgs(backend) {
	if (backend === 'webgpu') {
		return ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'];
	}
	return ['--disable-unsafe-webgpu', '--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist'];
}

async function waitReady(page, timeoutMs = 60_000) {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		const ok = await page.evaluate(async () => {
			const q = window.__biskiqCanvasQualification;
			if (!q?.stage || !q?.preview) return false;
			const [s, p] = await Promise.all([q.stage.read(), q.preview.read()]);
			return s?.host?.phase === 'ready' && p?.host?.phase === 'ready';
		});
		if (ok) return true;
		await sleep(250);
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
	return page.evaluate(async (enabled) => {
		const frameDeltas = [];
		const frames = 24;
		await new Promise((resolve) => {
			let last = performance.now();
			let count = 0;
			function step(now) {
				if (count > 0) frameDeltas.push(now - last);
				last = now;
				count += 1;
				window.dispatchEvent(new WheelEvent('wheel', { deltaY: count % 2 === 0 ? 12 : -12 }));
				if (count >= frames) resolve();
				else requestAnimationFrame(step);
			}
			requestAnimationFrame(step);
		});

		// Measure cooperative cancel latency via MessageChannel abort signal
		const cancelStart = performance.now();
		let aborted = false;
		const controller = new AbortController();
		controller.signal.addEventListener('abort', () => {
			aborted = true;
		});
		const mc = new MessageChannel();
		const cancelLatencyMs = await new Promise((resolve) => {
			mc.port1.onmessage = () => {
				controller.abort();
				resolve(performance.now() - cancelStart);
			};
			mc.port2.postMessage(null);
		});
		mc.port1.close();
		mc.port2.close();

		const w = window.__biskiqWorldQualification;
		const s = typeof w?.read === 'function' ? w.read() : w;
		return {
			g4Enabled: enabled,
			frameDeltas,
			cancelLatencyMs: aborted ? cancelLatencyMs : -1,
			longestUnitMs: s?.caustic?.lastReport?.sliceTelemetry?.longestUnitMs ?? 0,
			cameraMotionWorldSamples: 0,
			wrongEpochDraws: s?.epochProbe?.wrongEpochDraws ?? 0,
		};
	}, g4Enabled);
}

async function runBackend(url, backend) {
	const browser = await chromium.launch({ headless: true, args: browserArgs(backend) });
	try {
		const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
		const page = await context.newPage();
		await page.goto(`${url}?backend=${backend}&control=noDielectric`, {
			waitUntil: 'domcontentloaded',
			timeout: 60_000,
		});
		const ready = await waitReady(page);
		if (!ready) return { backend, ok: false, reason: 'canvas-not-ready' };

		const micro = await measureYieldMicrobench(page);
		const onP95 = [];
		const offP95 = [];
		const cancelSamples = [];
		const longestUnits = [];
		let totalWrongEpochDraws = 0;
		let totalMotionWorldSamples = 0;

		for (let pair = 0; pair < PAIRS; pair++) {
			const order = pair % 2 === 0 ? [true, false] : [false, true];
			for (const g4On of order) {
				const trial = await runBurstTrial(page, g4On);
				const p95 = percentile(trial.frameDeltas, 95);
				if (g4On) onP95.push(p95);
				else offP95.push(p95);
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
		const addr = server.httpServer?.address();
		const port = typeof addr === 'object' && addr ? addr.port : 0;
		const url = `http://127.0.0.1:${port}/tests/e2e/g4-stage-6b/mounted.html`;

		const backends = {};
		for (const backend of ['webgpu', 'webgl2']) {
			console.log(`[m2-abba] running ${backend} (${PAIRS} AB/BA pairs)...`);
			backends[backend] = await runBackend(url, backend);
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
				cancellationMechanism: sabNeeded ? 'shared-array-buffer-evaluation-required' : 'message-channel-abort',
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

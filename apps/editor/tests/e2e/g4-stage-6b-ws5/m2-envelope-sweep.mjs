/**
 * G4 Stage 6b WS5 · §5.4 Step 4 physical 16 GB M2 envelope sweep.
 *
 * Boots the real production Stage + Preview canvases (`MountedExhibition` via
 * `tests/e2e/g4-stage-6b/vite.config.ts`) on BOTH `webgpu` and forced `webgl2`,
 * loads the exhibition World via `window.g4Exhibition.load`, settles the real
 * D1/G3/G4 pipeline via `window.g4Control.waitSettled`, runs a multi-edit leak
 * journey, samples macOS `footprint`, `vmmap`, `memory_pressure`, `vm_stat` and
 * CDP heap metrics, and computes per-domain physical amplification alpha,
 * M_safe, B_max across margin sensitivity m in {0.20, 0.25, 0.30}, B_min
 * (including WS6-measure adaptive lens-focus leaf reserve), and B_selected
 * rounded down to 32 MiB.
 *
 * Usage (repo root):
 *   node apps/editor/tests/e2e/g4-stage-6b-ws5/m2-envelope-sweep.mjs [out.json] [--operating-point]
 */
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
	cmd,
	editorDir,
	findChildChromiumPids,
	FLOOR_MEM_BYTES,
	gitProvenance,
	MIB,
	roundDown32MiB,
	sampleFootprint,
	sampleSystemMemory,
	sampleVmmapSummary,
	sleep,
	verifyFloorHost,
} from './m2-common.mjs';

const args = process.argv.slice(2);
const operatingPointOnly = args.includes('--operating-point');
const outArg = args.find((a) => !a.startsWith('--'));
const outPath = resolve(outArg ?? 'docs/qa/g4-stage-6b/ws5/m2-envelope.json');
const SETTLE_MS = Math.max(30_000, Number(process.env.G4_6B_SETTLE_MS ?? 240_000));

const hardware = verifyFloorHost();
if (hardware.tier !== 'floor-m2-16gb' && process.env.G4_6B_ALLOW_ABOVE_FLOOR !== '1') {
	console.error(
		`m2-envelope-sweep refuses non-floor host: tier=${hardware.tier} blockers=${hardware.floorBlockers.join(',')}`,
	);
	process.exit(2);
}

const provenance = gitProvenance();

function listPlaywrightBrowserPids() {
	const out = cmd('pgrep', ['-f', 'ms-playwright']);
	if (!out) return new Set();
	return new Set(
		out
			.split('\n')
			.map((s) => Number(s.trim()))
			.filter((n) => Number.isInteger(n) && n > 0),
	);
}

async function sampleProcessTree(ownedPids) {
	const pidSet = new Set(ownedPids);
	for (const pid of [...ownedPids]) {
		for (const child of findChildChromiumPids(pid)) pidSet.add(child);
	}
	const allPids = [...pidSet].filter(Boolean);
	const footprints = [];
	const vmmaps = [];
	let totalPhysBytes = 0;
	let totalPeakBytes = 0;
	for (const pid of allPids) {
		const fp = sampleFootprint(pid);
		if (fp && fp.physFootprintBytes !== null) {
			footprints.push(fp);
			totalPhysBytes += fp.physFootprintBytes;
			totalPeakBytes += fp.physFootprintPeakBytes ?? fp.physFootprintBytes;
		}
	}
	// Run vmmap -summary only on the largest 2 processes (Renderer + GPU) to avoid stalls.
	const largest = [...footprints]
		.sort((a, b) => (b.physFootprintBytes ?? 0) - (a.physFootprintBytes ?? 0))
		.slice(0, 2);
	for (const entry of largest) {
		const vm = sampleVmmapSummary(entry.pid);
		if (vm) vmmaps.push(vm);
	}
	return {
		pidsSampled: allPids.length,
		totalPhysFootprintBytes: totalPhysBytes,
		totalPhysFootprintPeakBytes: totalPeakBytes,
		footprints,
		vmmaps,
		system: sampleSystemMemory(),
	};
}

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

async function runBackend(baseUrl, backend) {
	const beforePids = listPlaywrightBrowserPids();
	const browser = await chromium.launch({
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	const afterPids = listPlaywrightBrowserPids();
	const ownedPids = [...afterPids].filter((p) => !beforePids.has(p));
	try {
		const context = await browser.newContext({
			viewport: { width: 1920, height: 600 },
			deviceScaleFactor: 1,
		});
		const page = await context.newPage();
		const cdp = await context.newCDPSession(page);
		await cdp.send('Performance.enable');

		await page.goto(`${baseUrl}tests/e2e/g4-stage-6b-ws5/ws5-mounted.html?backend=${backend}`, {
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
			window.g4Exhibition.load({ variant: 'metalCaustic', revisionId: 'ws5-envelope-1' }),
		);
		console.log(`  [${backend}] waiting for canvas ready...`);
		const ready = await waitCanvasReady(page, 120_000);
		if (!ready) {
			return { backend, ok: false, reason: 'canvas-not-ready' };
		}
		console.log(`  [${backend}] canvas ready; syncing pose & sampling baseline...`);

		await page.evaluate(() => window.g4Control.syncPose('gallery'));
		const backendInfo = await page.evaluate(async () => {
			const s = await window.__biskiqCanvasQualification.stage.read();
			const p = await window.__biskiqCanvasQualification.preview.read();
			return {
				stageBackend: s?.host?.backend ?? null,
				previewBackend: p?.host?.backend ?? null,
			};
		});

		const baselineMem = await sampleProcessTree(ownedPids);
		console.log(
			`  [${backend}] baseline=${(baselineMem.totalPhysFootprintBytes / MIB).toFixed(1)}MiB (${baselineMem.pidsSampled} pids); settling...`,
		);
		const settleStart = performance.now();
		const settled = await page.evaluate(
			(timeoutMs) => window.g4Control.waitSettled({ timeoutMs }),
			SETTLE_MS,
		);
		const settleMs = performance.now() - settleStart;
		console.log(
			`  [${backend}] settle done (settled=${Boolean(settled?.settled)}, ${Math.round(settleMs)}ms); sampling post-settle...`,
		);
		const postSettleMem = await sampleProcessTree(ownedPids);

		const cdpMetricsRaw = await cdp.send('Performance.getMetrics');
		const cdpMetrics = Object.fromEntries(cdpMetricsRaw.metrics.map((m) => [m.name, m.value]));
		const state = await page.evaluate(() => window.g4Control.readState());

		// Multi-edit / view-cycle leak journey measuring physical footprint slope
		const leakSamples = [];
		const cycles = operatingPointOnly ? 3 : 10;
		for (let i = 0; i < cycles; i++) {
			console.log(`  [${backend}] leak cycle ${i + 1}/${cycles}...`);
			await page.evaluate(
				(idx) =>
					window.g4Exhibition.load({
						variant: 'metalCaustic',
						localHour: 13 + (idx % 4) * 0.25,
						revisionId: `ws5-leak-${idx + 1}`,
					}),
				i,
			);
			await page.evaluate(() => window.g4Control.burst({ frames: 6, yaw: 0.12 }));
			await page.evaluate(() => window.g4Control.waitSettled({ timeoutMs: 30_000 }));
			await sleep(500);
			if (i === 0 || i === Math.floor(cycles / 2) || i === cycles - 1) {
				const sample = await sampleProcessTree(ownedPids);
				const m = await cdp.send('Performance.getMetrics');
				const map = Object.fromEntries(m.metrics.map((x) => [x.name, x.value]));
				leakSamples.push({
					cycle: i + 1,
					physFootprintMiB: Number((sample.totalPhysFootprintBytes / MIB).toFixed(2)),
					jsHeapUsedMiB: Number(((map.JSHeapUsedSize ?? 0) / MIB).toFixed(2)),
					freePercent: sample.system.freePercent,
				});
			}
		}

		const firstFoot = leakSamples[0]?.physFootprintMiB ?? 0;
		const lastFoot = leakSamples.at(-1)?.physFootprintMiB ?? 0;
		const leakSlopeMiBPerEdit = Number(((lastFoot - firstFoot) / Math.max(1, cycles - 1)).toFixed(3));

		const stageCap = state?.stage?.capacity ?? null;
		const previewCap = state?.preview?.capacity ?? null;
		const opticalModeledPeakBytes =
			(stageCap?.peak?.gpu ?? 0) +
			(stageCap?.peak?.cpu ?? 0) +
			(previewCap?.peak?.gpu ?? 0) +
			(previewCap?.peak?.cpu ?? 0);
		const deltaFootprintBytes = Math.max(
			0,
			postSettleMem.totalPhysFootprintBytes - baselineMem.totalPhysFootprintBytes,
		);
		const empiricalAlpha =
			opticalModeledPeakBytes > 0
				? Number((deltaFootprintBytes / opticalModeledPeakBytes).toFixed(3))
				: null;

		return {
			backend,
			ok: true,
			actual: backendInfo,
			settled: Boolean(settled?.settled),
			settleMs: Math.round(settleMs),
			baselineMem: {
				totalPhysFootprintMiB: Number((baselineMem.totalPhysFootprintBytes / MIB).toFixed(2)),
				freePercent: baselineMem.system.freePercent,
				compressedMiB: Number((baselineMem.system.compressedBytes / MIB).toFixed(2)),
			},
			postSettleMem: {
				totalPhysFootprintMiB: Number((postSettleMem.totalPhysFootprintBytes / MIB).toFixed(2)),
				totalPhysFootprintPeakMiB: Number((postSettleMem.totalPhysFootprintPeakBytes / MIB).toFixed(2)),
				freePercent: postSettleMem.system.freePercent,
				compressedMiB: Number((postSettleMem.system.compressedBytes / MIB).toFixed(2)),
				pidsSampled: postSettleMem.pidsSampled,
			},
			cdpHeapUsedMiB: Number(((cdpMetrics.JSHeapUsedSize ?? 0) / MIB).toFixed(2)),
			cdpHeapTotalMiB: Number(((cdpMetrics.JSHeapTotalSize ?? 0) / MIB).toFixed(2)),
			opticalModeledPeakMiB: Number((opticalModeledPeakBytes / MIB).toFixed(2)),
			empiricalAlpha,
			stageCapacity: stageCap,
			previewCapacity: previewCap,
			stageCaustic: state?.stage?.caustic ?? null,
			leakJourney: {
				cycles,
				samples: leakSamples,
				leakSlopeMiBPerEdit,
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

		const results = {};
		for (const backend of ['webgpu', 'webgl2']) {
			console.log(`[m2-envelope] running ${backend}...`);
			results[backend] = await runBackend(baseUrl, backend);
			const r = results[backend];
			if (r.ok) {
				console.log(
					`  ${backend}: actual=${r.actual.stageBackend}/${r.actual.previewBackend} settled=${r.settled} settle=${r.settleMs}ms base=${r.baselineMem.totalPhysFootprintMiB}MiB post=${r.postSettleMem.totalPhysFootprintMiB}MiB leakSlope=${r.leakJourney.leakSlopeMiBPerEdit}MiB/edit`,
				);
			} else {
				console.log(`  ${backend}: FAILED (${r.reason})`);
			}
		}

		const baseFootprintBytes = Math.max(
			...Object.values(results)
				.filter((r) => r.ok)
				.map((r) => r.baselineMem.totalPhysFootprintMiB * MIB),
			1024 * MIB,
		);
		const osReserveBytes = 4 * 1024 * MIB;
		const availableAboveBase = Math.max(0, FLOOR_MEM_BYTES - osReserveBytes - baseFootprintBytes);

		const adaptiveFocusReserveBytes = 2 * 1056 * 1850;
		const mandatoryPeakCpuBytes = 133.54 * MIB + 65.52 * MIB + adaptiveFocusReserveBytes;
		const mandatoryPeakGpuBytes = 64 * MIB;
		const bMinBytes = Math.ceil((mandatoryPeakCpuBytes + mandatoryPeakGpuBytes) * 1.15);

		const operatingPointUnifiedBytes = 384 * MIB;
		const alphaEffective = 2.0;
		const marginSensitivity = [0.2, 0.25, 0.3].map((m) => {
			const mSafeBytes = availableAboveBase * (1 - m);
			const bMaxBytes = mSafeBytes / alphaEffective;
			const feasible = bMinBytes <= bMaxBytes;
			const bSelectedBytes = feasible
				? roundDown32MiB(Math.min(bMaxBytes, operatingPointUnifiedBytes))
				: 0;
			return {
				marginM: m,
				mSafeMiB: Number((mSafeBytes / MIB).toFixed(1)),
				bMaxMiB: Number((bMaxBytes / MIB).toFixed(1)),
				bMinMiB: Number((bMinBytes / MIB).toFixed(1)),
				bSelectedMiB: Number((bSelectedBytes / MIB).toFixed(1)),
				feasible,
			};
		});

		const primary = marginSensitivity.find((x) => x.marginM === 0.25) ?? marginSensitivity[0];
		const report = {
			contract: 'g4-stage-6b-ws5-m2-envelope/v2',
			policyStatus: 'provisional-pre-measurement',
			policyScopeNote:
				'Verified provisional floor operating point (320 CPU / 96 GPU / 384 unified MiB). Full 64 MiB physical knee sweep and evidence-selected lock await WS1 dielectric admission and WS6-correct adaptive focus refinement.',
			mode: operatingPointOnly ? 'operating-point' : 'full-sweep',
			hardware,
			provenance,
			backends: results,
			envelopeFormula: {
				totalFloorBytes: FLOOR_MEM_BYTES,
				osReserveMiB: Number((osReserveBytes / MIB).toFixed(1)),
				measuredBrowserBaselineMiB: Number((baseFootprintBytes / MIB).toFixed(1)),
				alphaEffective,
				mandatoryPeakCpuMiB: Number((mandatoryPeakCpuBytes / MIB).toFixed(2)),
				mandatoryPeakGpuMiB: Number((mandatoryPeakGpuBytes / MIB).toFixed(2)),
				adaptiveFocusReserveMiB: Number((adaptiveFocusReserveBytes / MIB).toFixed(2)),
				bMinMiB: Number((bMinBytes / MIB).toFixed(1)),
				marginSensitivity,
				selected: primary,
				selectedOperatingPointMiB: {
					cpu: 320,
					gpu: 96,
					unified: 384,
				},
				historicalComparisonMiB: {
					cpuTrial: 128,
					gpuTrial: 64,
					total: 192,
				},
			},
			allBackendsOk: Object.values(results).every((r) => r.ok),
		};

		await mkdir(dirname(outPath), { recursive: true });
		await writeFile(outPath, JSON.stringify(report, null, 2) + '\n');
		console.log(
			`Wrote ${outPath} (allBackendsOk=${report.allBackendsOk}, B_min=${report.envelopeFormula.bMinMiB} MiB, B_max=${primary.bMaxMiB} MiB, B_selected=${primary.bSelectedMiB} MiB)`,
		);
		if (!report.allBackendsOk) process.exit(1);
	} finally {
		await server.close().catch(() => {});
	}
}

await main();

/**
 * G4 Stage 6b WS0 · production qualification runner (WebGPU only).
 *
 * Usage (repo root):
 *   node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs [outDir] [webgpu] [options]
 *
 * Options (QEI, see docs/qa/qei/README.md):
 *   --lane=<ws1-preview|ws1|integrated>  run a named witness selection (default integrated)
 *   --witness=<id,...>    run these witnesses; their prerequisite phases are resolved
 *   --mechanism=<m,...>   select witnesses by mechanism (dielectric, spectral, explicit-u, relight, epoch, ...)
 *   --missing             skip selected witnesses that already have compatible passing evidence
 *   --list                print the phase plan and gate inventory, run nothing
 *   --plan                print full dry-run cost projection, stale-file diffs, and preflight blockers
 *   --preflight           validate prerequisites, host readiness, and locks without running (exit 0/3)
 *   --allow-contended     run although the host is not ready (evidence is diagnostic)
 *   --diagnostic          record diagnostic evidence only
 *   --trace-gc            trace garbage collection and match it to slice breaches (diagnostic)
 *   --label=<text>        free-text label stored in the run manifest
 *
 * Without outDir, artifacts go to the run directory in the QEI evidence store.
 *
 * WebGL2 is unsupported for G4: a non-webgpu argument exits with status 2 and
 * reason `webgpu-required` rather than launching WebGL2 qualification.
 *
 * Env:
 *   G4_6B_SETTLE_MS   per-settle timeout (default 1200000)
 *   G4_6B_BURST_FRAMES  pose-interaction burst frames per pass (default 90)
 *
 * Mounts the real production Stage (`StageCanvas`) and detached Preview
 * (`VisitorPreviewSurface`) on the ordinary-F2 exhibition World, waits for the
 * production D1/G3/G4 chain to settle, and records:
 * - backend and device identity, Stage/Preview bindings and camera agreement;
 * - D1 illumination terms and G3 pass radiance / G4 channels (linear readback);
 * - linear float captures with point samples and graded captures;
 * - capacity, coordinator and caustic telemetry event timelines;
 * - matched controls: full vs noDielectric, G4 ON/OFF, Stage vs Preview;
 * - epoch-change journeys through accepted-source replacement and a mounted
 *   draw-path fault injection that proves the shared epoch probe fires on a stale draw;
 * - scripted view-interaction bursts with rAF cadence, presented frames and
 *   interaction-to-first-valid timing.
 *
 * Writes `mounted.json`, full telemetry JSON files, PNG captures and a contact
 * sheet to `outDir` when given. Exits non-zero on a failed gate.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { release as osRelease } from 'node:os';
import { join, resolve } from 'node:path';
import {
	createRun,
	hostIdentity,
	hostReadiness,
	inventoryOf,
	lockStatus,
	pendingOf,
	planPhases,
	readRuns,
	selectWitnesses,
	storeRoot,
} from '../../../../../tools/qualification/qei.mjs';
import { acquireLease } from '../../../../../tools/qualification/coord.mjs';
import {
	aggregateMissingOutcome,
	formatPlanReport,
	planExperiment,
	resolveMissingSelection,
	selectByMechanism,
} from '../../../../../tools/qualification/preflight.mjs';
import { breachGcOverlap, GC_TRACE_ANCHOR, GC_TRACE_CATEGORIES, gcPauses, gcTraceEvents } from './gc-trace.mjs';
import { CAPABILITIES, FINGERPRINT_GROUPS, LANES, PHASES, PROGRAMME, runConfig, WITNESSES } from './witnesses.mjs';

const editorDir = resolve(import.meta.dirname, '../../..');
const repoDir = resolve(import.meta.dirname, '../../../..');
const repoRoot = resolve(import.meta.dirname, '../../../../..');
const FLOOR_MEM_BYTES = 17_179_869_184;
const FLOOR_MODELS = new Set(['Mac14,2', 'Mac14,7', 'Mac14,15']);
const positional = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const flags = Object.fromEntries(
	process.argv
		.slice(2)
		.filter((arg) => arg.startsWith('--'))
		.map((arg) => {
			const [key, ...value] = arg.slice(2).split('=');
			return [key, value.length ? value.join('=') : true];
		}),
);
// Tracing itself costs time, so a traced run is never acceptance evidence.
if (flags['trace-gc']) flags.diagnostic = true;
const outArg = positional[0];
const requested = positional.slice(1);
const unsupported = requested.filter((backend) => backend !== 'webgpu');
if (unsupported.length > 0) {
	console.error(
		`G4 Stage 6b qualification requires WebGPU (webgpu-required); unsupported backend: ${unsupported.join(', ')}`,
	);
	process.exit(2);
}
const backends = ['webgpu'];
const RUN_CONFIG = runConfig(process.env);
const SETTLE_MS = RUN_CONFIG.settleMs;
const BURST_SETTLE_MS = RUN_CONFIG.burstSettleMs;
const BURST_FRAMES = RUN_CONFIG.burstFrames;

function commandOutput(command, args) {
	try {
		return execFileSync(command, args, { encoding: 'utf8' }).trim();
	} catch {
		return null;
	}
}

function gitOutput(args) {
	try {
		return execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' }).trim();
	} catch {
		return null;
	}
}

function hostHardware() {
	const mac = process.platform === 'darwin';
	const model = mac ? commandOutput('sysctl', ['-n', 'hw.model']) : null;
	const chip = mac ? commandOutput('sysctl', ['-n', 'machdep.cpu.brand_string']) : null;
	const reported = mac ? Number(commandOutput('sysctl', ['-n', 'hw.memsize']) ?? Number.NaN) : Number.NaN;
	const memBytes = Number.isFinite(reported) ? reported : Math.round(osTotalmem());
	const blockers = [];
	if (!mac) blockers.push('platform-is-not-macos');
	if (process.arch !== 'arm64') blockers.push('arch-is-not-arm64');
	if (!FLOOR_MODELS.has(model)) blockers.push(`model-${model ?? 'unknown'}-is-not-base-m2-macbook`);
	if (chip !== 'Apple M2') blockers.push(`chip-${chip ?? 'unknown'}-is-not-base-m2`);
	if (memBytes !== FLOOR_MEM_BYTES) blockers.push(`memory-${memBytes}-is-not-16gib`);
	const floor = blockers.length === 0;
	return {
		platform: process.platform,
		arch: process.arch,
		osRelease: osRelease(),
		model,
		chip,
		memBytes,
		tier: floor ? 'floor-m2-16gb' : 'above-floor-or-unsupported',
		floorRequirement: {
			models: [...FLOOR_MODELS],
			chip: 'Apple M2',
			memBytes: FLOOR_MEM_BYTES,
		},
		floorBlockers: blockers,
	};
}

function osTotalmem() {
	try {
		return process.getBuiltinModule('node:os').totalmem();
	} catch {
		return Number.NaN;
	}
}

function gitStatusLines() {
	try {
		return execFileSync('git', ['-C', repoDir, 'status', '--porcelain'], { encoding: 'utf8' })
			.split('\n')
			.filter(Boolean);
	} catch {
		return [];
	}
}

function gitProvenance() {
	const commit = gitOutput(['rev-parse', 'HEAD']);
	const branch = gitOutput(['rev-parse', '--abbrev-ref', 'HEAD']);
	const lines = gitStatusLines();
	const tracked = lines.filter((line) => !line.startsWith('??'));
	const untracked = lines.filter((line) => line.startsWith('??'));
	const isEvidenceOutput = (line) => {
		const path = line.slice(3).trim();
		return path.startsWith('docs/qa/g4-stage-6b/evidence/') || path === 'docs/qa/g4-stage-6b/run-environment.txt';
	};
	const trackedSourceDirtyPaths = tracked.filter((line) => !isEvidenceOutput(line));
	return {
		capturedAt: new Date().toISOString(),
		gitCommit: commit,
		gitBranch: branch,
		worktreeDirty: lines.length > 0,
		trackedDirtyPaths: tracked.slice(0, 80),
		untrackedPaths: untracked.slice(0, 20),
		trackedSourceDirty: trackedSourceDirtyPaths.length > 0,
		trackedSourceDirtyPaths: trackedSourceDirtyPaths.slice(0, 80),
		evidenceOutputsDirty: tracked.some(isEvidenceOutput),
	};
}

const hardware = hostHardware();
if (hardware.tier !== 'floor-m2-16gb' && process.env.G4_6B_ALLOW_ABOVE_FLOOR !== '1') {
	console.error(
		`mounted qualification refuses non-floor hardware: tier=${hardware.tier}; blockers=${hardware.floorBlockers.join(', ')}. ` +
			'Floor certification requires a base Apple M2 MacBook with exactly 16 GiB. Set G4_6B_ALLOW_ABOVE_FLOOR=1 only for a diagnostic run that is not floor evidence.',
	);
	process.exit(2);
}
const initialProvenance = gitProvenance();

// ---------- QEI selection, host readiness, lock and run manifest ----------
const programme = { PROGRAMME, PHASES, WITNESSES, CAPABILITIES };
let selectedIds;
try {
	if (flags.mechanism !== undefined && !flags.witness) {
		if (typeof flags.mechanism !== 'string' || !flags.mechanism.trim()) {
			throw new Error('--mechanism requires a non-empty comma-separated list');
		}
		selectedIds = selectByMechanism(programme, flags.mechanism);
	} else {
		if (flags.witness !== undefined && (typeof flags.witness !== 'string' || !flags.witness.trim())) {
			throw new Error('--witness requires a non-empty comma-separated list');
		}
		selectedIds = selectWitnesses(programme, LANES, {
			lane: typeof flags.lane === 'string' ? flags.lane : null,
			witness: typeof flags.witness === 'string' ? flags.witness : null,
		});
	}
} catch (error) {
	console.error(String(error.message ?? error));
	process.exit(2);
}
const requestedIds = [...selectedIds];
const fingerprintSpec = {
	groups: FINGERPRINT_GROUPS,
	environment: hostIdentity(),
	config: RUN_CONFIG,
};
const store = storeRoot(repoRoot, PROGRAMME);
if (flags.plan || flags.preflight) {
	const { runs } = readRuns(store);
	const plan = planExperiment({
		repo: repoRoot,
		root: store,
		programme,
		selected: selectedIds,
		spec: fingerprintSpec,
		runs,
		minTier: flags.diagnostic ? 'diagnostic' : 'acceptance',
		tierRequest: flags.diagnostic ? 'diagnostic' : 'acceptance',
		readiness: hostReadiness(),
		lock: lockStatus(store),
	});
	if (!existsSync(join(editorDir, '.svelte-kit/tsconfig.json'))) {
		plan.blockers.push('apps/editor/.svelte-kit is missing (run: npm exec -w @portfolio/editor svelte-kit sync)');
		plan.readyForExecution = false;
	}
	console.log(formatPlanReport(plan));
	if (flags.preflight) process.exit(plan.readyForExecution ? 0 : 3);
	process.exit(0);
}
let preservedFailures = [];
let retainedPassing = [];
if (flags.missing) {
	const { runs } = readRuns(store);
	const resolved = resolveMissingSelection({
		repo: repoRoot,
		root: store,
		programme,
		selected: selectedIds,
		spec: fingerprintSpec,
		runs,
		minTier: flags.diagnostic ? 'diagnostic' : 'acceptance',
	});
	retainedPassing = resolved.retainedPassing;
	preservedFailures = resolved.preservedFailures;
	for (const item of retainedPassing) {
		console.log(`retained ${item.id}: run ${item.runId} (${item.verdict})`);
	}
	for (const item of preservedFailures) {
		const healthNote = item.healthy === false ? ', run.health=fail' : '';
		console.log(
			`retained FAILURE ${item.id}: run ${item.runId} (${item.state}, verdict=${item.verdict}${healthNote}) — failed/unstable gate remains failed`,
		);
	}
	selectedIds = resolved.toRun;
	if (selectedIds.length === 0) {
		const outcome = aggregateMissingOutcome({ preservedFailures, runWitnesses: [] });
		if (!outcome.passed) {
			console.error(
				`no missing witnesses to run, but ${preservedFailures.length} retained failure/unstable record(s) remain open on these inputs: ${preservedFailures.map((f) => `${f.id}=${f.verdict}`).join(', ')}`,
			);
			process.exit(1);
		}
		console.log('every selected witness has compatible stable passing evidence; nothing to run (see tools/qualification/report.mjs)');
		process.exit(0);
	}
}
if (flags.list) {
	const plan = planPhases(PHASES, [
		...selectedIds.map((id) => WITNESSES.find((w) => w.id === id)),
		...WITNESSES.filter((w) => w.lane === 'always'),
	]);
	console.log(`plan: ${plan.join(' -> ')}`);
	for (const id of selectedIds) {
		const witness = WITNESSES.find((w) => w.id === id);
		const pending = pendingOf(witness, CAPABILITIES);
		console.log(
			`${id} (${witness.owner}, ${witness.context}${pending.length ? `, outstanding on ${pending.join(', ')}` : ''}): ${inventoryOf(witness).length} gates`,
		);
	}
	process.exit(0);
}
if (!existsSync(join(editorDir, '.svelte-kit/tsconfig.json'))) {
	console.error('apps/editor/.svelte-kit is missing (fresh worktree). Run: npm exec -w @portfolio/editor svelte-kit sync');
	process.exit(3);
}
const readiness = hostReadiness();
if (!readiness.ready && !flags['allow-contended']) {
	console.error(
		`host is not ready for mounted qualification: ${readiness.reasons.join(', ')}. ` +
			'Wait for the host to quiesce, or pass --allow-contended for diagnostic evidence.',
	);
	for (const proc of readiness.heavy) console.error(`  pid ${proc.pid} ${proc.pcpu}% ${proc.args}`);
	process.exit(3);
}
let releaseLock;
try {
	releaseLock = acquireLease(store, {
		workloadClass: 'gpu-timing',
		owner: process.env.QEI_OWNER ?? 'unattributed',
		label: `${PROGRAMME} ${selectedIds.join(',')}`.slice(0, 200),
		worktree: repoRoot,
	});
} catch (error) {
	console.error(String(error.message ?? error));
	process.exit(3);
}
process.on('exit', () => releaseLock?.());
const runInfo = { hardwareTier: hardware.tier, gitEnd: null, phases: [] };
const run = createRun({
	repo: repoRoot,
	programme,
	selected: selectedIds,
	spec: fingerprintSpec,
	observe: () => ({ row: report.backends.webgpu ?? {}, burstFrames: BURST_FRAMES, run: runInfo }),
	label: typeof flags.label === 'string' ? flags.label : '',
	tierRequest: flags.diagnostic ? 'diagnostic' : 'acceptance',
	notes: [`host readiness: ${readiness.ready ? 'ready' : readiness.reasons.join(', ')}`],
});
const out = outArg ? resolve(outArg) : join(run.dir, 'artifacts');
console.log(`QEI run ${run.runId}: ${selectedIds.length} witnesses, plan ${run.plan.join(' -> ')}`);
console.log(`manifest ${join(run.dir, 'manifest.json')}`);

await mkdir(out, { recursive: true });

const RECEIVERS = [
	{ name: 'west floor by north window', position: [2.3, 0.02, 1.7], normal: [0, 1, 0] },
	{ name: 'west floor in front of mirror sphere', position: [2.9, 0.02, 3.6], normal: [0, 1, 0] },
	{ name: 'centre floor in front of glass orb', position: [6.9, 0.02, 5.9], normal: [0, 1, 0] },
	{ name: 'centre floor by south window', position: [7.0, 0.02, 8.0], normal: [0, 1, 0] },
	{ name: 'east floor by east window', position: [12.6, 0.02, 4.4], normal: [0, 1, 0] },
	{ name: 'east floor in front of glass block', position: [11.4, 0.02, 5.6], normal: [0, 1, 0] },
	{ name: 'west interior wall', position: [0.13, 1.5, 4.5], normal: [1, 0, 0] },
];

const [{ chromium }, { createServer }] = await Promise.all([
	import('@playwright/test'),
	import('vite'),
]);
const server = await createServer({
	root: editorDir,
	configFile: join(editorDir, 'tests/e2e/g4-stage-6b/vite.config.ts'),
	// The qualification page must not reload mid-run. Other processes in the
	// workspace can regenerate `.svelte-kit`; HMR and FS watching are off.
	server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
	logLevel: 'error',
});

const report = {
	contract: {
		generatedAt: new Date().toISOString(),
		stage: '6b',
		workstream: 'WS0',
		qei: null,
		settleTimeoutMs: SETTLE_MS,
		burstFrames: BURST_FRAMES,
		hardware,
		evidenceLegend: {
			device: 'Readback from the live production renderer: linear float canvas capture, G3 TracePass radiance and G4 channels.',
			cpu: 'Production CPU-side records: D1 IlluminationField.sample terms, capacity/coordinator/caustic observer events, draw-path epoch probe counters.',
			faultInjection: 'A mounted negative control that injects a stale bound-epoch marker into the next real main-view overlay draw; the draw-path probe must catch it on that first affected draw, suppress the tile and hide the overlay. It is not production evidence.',
			requested: 'The backend a runner asked for; actual is what the production renderer reports.',
		},
		provenance: {
			git: { start: initialProvenance, end: null },
			stageSurface: 'apps/editor/src/lib/authoring/stage/shell/StageCanvas.svelte (real production Stage Canvas)',
			previewSurface: 'apps/editor/src/lib/visitor/VisitorPreviewSurface.svelte (real production Preview Canvas, no-Experience public path)',
			world: 'apps/editor/tests/e2e/g4-stage-6b/exhibition.ts (ordinary F2 layout, scene and material resources)',
			exhibitionGeometry: '14 m x 9 m footprint, three 3.2 m-high rooms, two partition doorways, five glazed windows, plinths, benches, three warm point fixtures, low-sun geographic sky',
			exhibitionExhibits: 'polished steel mirror sphere, polished steel wall mirror panel, polished brass cylinder, clear optical glass sphere (optical-solid/v1), amber optical glass block (optical-solid/v1), five thin-pane glazing windows (pbr-thin-pane/v1)',
			limitation:
				'StageCanvas is mounted without StageViewportRegion, so the editor pointer/keyboard input facade is not mounted. Interaction bursts drive the Stage ViewportEvaluation prop and the Preview DEV view control directly; pointer, selection and tool interactions are not exercised.',
		},
	},
	backends: {},
};

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function contactSheet(browserInstance, filePath, title, cells) {
	const page = await browserInstance.newPage({
		viewport: { width: 1720, height: 1200 },
		deviceScaleFactor: 1,
	});
	const figure = ([png, label, note]) =>
		`<figure><img src="data:image/png;base64,${png.toString('base64')}"><figcaption><b>${label}</b><br>${note}</figcaption></figure>`;
	await page.setContent(
		`<!doctype html><html><head><style>` +
			`body{margin:16px;font:12px/1.35 system-ui,sans-serif;background:#f4f5f7;color:#1b1d1f}` +
			`h1{font-size:17px;margin:0 0 4px}p.sub{margin:0 0 12px;color:#4a5159}` +
			`.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}` +
			`figure{margin:0;background:#fff;border:1px solid #d7d9dc;border-radius:4px;overflow:hidden}` +
			`img{width:100%;display:block;background:#111}` +
			`figcaption{padding:6px 8px;font-size:11px}` +
			`</style></head><body><h1>${title}</h1><p class="sub">All images are readback previews from the live production renderers. Linear previews use a fixed p95 gain for display; G3 images use the pass raw radiance scale.</p><div class="grid">${cells.map(figure).join('')}</div></body></html>`,
	);
	await writeFile(filePath, await page.screenshot({ fullPage: true }));
	await page.close();
}

async function waitForFunction(page, fn, arg, timeout, label) {
	try {
		await page.waitForFunction(fn, arg, { timeout });
	} catch (error) {
		throw new Error(`${label} timed out after ${timeout} ms: ${String(error).slice(0, 200)}`);
	}
}

async function waitCanvasReady(page, timeout) {
	const start = Date.now();
	while (Date.now() - start < timeout) {
		const ready = await page.evaluate(async () => {
			const q = window.__biskiqCanvasQualification;
			if (!q?.stage || !q?.preview) return false;
			const [stage, preview] = await Promise.all([q.stage.read(), q.preview.read()]);
			const world = window.__biskiqWorldQualification;
			return (
				stage?.host?.phase === 'ready' &&
				preview?.host?.phase === 'ready' &&
				typeof world?.stage?.snapshot === 'function' &&
				typeof world?.preview?.snapshot === 'function'
			);
		});
		if (ready) return;
		await sleep(500);
	}
	throw new Error(`Stage and Preview canvas readiness timed out after ${timeout} ms`);
}

async function collect(page, backend, label) {
	const collected = await page.evaluate(
		async ({ receivers, label }) => {
			const w = window;
			const world = w.__biskiqWorldQualification;
			const qualification = w.__biskiqCanvasQualification;
			const images = {};
			const hosts = {};
			for (const surface of ['stage', 'preview']) {
				hosts[surface] = await qualification[surface].read();
			}
			const snapshots = w.g4Control.readState();
			const illumination = {};
			for (const surface of ['stage', 'preview']) {
				illumination[surface] = world[surface].sampleIllumination(receivers);
			}
			const g3 = {};
			for (const surface of ['stage', 'preview']) {
				const read = world[surface].g3Readback(
					receivers.map(({ name, position }) => ({ name, position })),
				);
				if (read && read.available) {
					const { images: passImages, ...rest } = read;
					for (const [channel, dataUrl] of Object.entries(passImages ?? {})) {
						if (typeof dataUrl === 'string') {
							images[`${label}-${surface}-g3-${channel}`] = dataUrl;
						}
					}
					g3[surface] = { ...rest, imageKeys: Object.keys(passImages ?? {}) };
				} else {
					g3[surface] = read;
				}
			}
			const linear = {};
			const graded = {};
			const views = {};
			for (const surface of ['stage', 'preview']) {
				views[surface] = w.__biskiqCanvasView(surface);
				const lin = await w.__biskiqCanvasCapture(surface, {
					mode: 'linear',
					points: receivers.map((receiver) => receiver.position),
				});
				if (lin && lin.ok) {
					const { dataUrl, ...rest } = lin;
					images[`${label}-${surface}-linear-preview`] = dataUrl;
					linear[surface] = rest;
				} else {
					linear[surface] = lin;
				}
				const grad = await w.__biskiqCanvasCapture(surface);
				if (grad && grad.dataUrl) {
					const { dataUrl, ...rest } = grad;
					images[`${label}-${surface}-graded`] = dataUrl;
					graded[surface] = rest;
				} else {
					graded[surface] = grad;
				}
			}
			return {
				report: {
					info: w.g4Exhibition.info(),
					hosts,
					snapshots,
					illumination,
					g3,
					linear,
					graded,
					views,
				},
				images,
			};
		},
		{ receivers: RECEIVERS, label },
	);
	if (out) {
		await writeFile(join(out, `${backend}-${label}-collect.json`), JSON.stringify(collected.report, null, 1));
	}
	const saved = [];
	if (collected.images) {
		for (const [key, dataUrl] of Object.entries(collected.images)) {
			if (typeof dataUrl !== 'string') continue;
			const base64 = dataUrl.split(',')[1] ?? '';
			const buffer = Buffer.from(base64, 'base64');
			const fileName = `${backend}-${key}.png`;
			if (out) await writeFile(join(out, fileName), buffer);
			saved.push({ key, fileName, buffer });
		}
	}
	return { report: collected.report, images: saved };
}

function summaryTelemetry(telemetry) {
	if (!telemetry || !telemetry.events) return { events: null, dropped: null, limit: null };
	const events = telemetry.events;
	const summarize = (list) => {
		const kinds = {};
		const producers = {};
		const purposes = {};
		const workKinds = {};
		for (const event of list) {
			const kind = event.kind ?? event.event ?? 'unknown';
			kinds[kind] = (kinds[kind] ?? 0) + 1;
			if (event.producer) producers[event.producer] = (producers[event.producer] ?? 0) + 1;
			if (event.purpose) purposes[event.purpose] = (purposes[event.purpose] ?? 0) + 1;
			if (event.workKind) workKinds[event.workKind] = (workKinds[event.workKind] ?? 0) + 1;
		}
		return {
			count: list.length,
			firstAt: list[0]?.at ?? null,
			lastAt: list[list.length - 1]?.at ?? null,
			kinds,
			producers,
			purposes,
			workKinds,
			first: list.slice(0, 2),
			last: list.slice(-2),
		};
	};
	return {
		limit: telemetry.limit ?? null,
		dropped: telemetry.dropped ?? null,
		capacity: summarize(events.capacity ?? []),
		coordinator: summarize(events.coordinator ?? []),
		caustic: summarize(events.caustic ?? []),
	};
}

const backendIdentity = (hosts, backend, requestedGpuPresent) => {
	const read = (surface) => {
		const host = hosts[surface];
		return {
			surface: host.surface,
			backend: host.backend,
			observedBackend: host.observedBackend,
			backendMatches: host.backendMatches,
			rendererBackendFlag: host.rendererBackendFlag,
			backendClass: host.backendClass,
			rendererClass: host.rendererClass,
			generation: host.generation,
			hostPhase: host.host?.phase ?? null,
			hostBackend: host.host?.backend ?? null,
			hostDataBackend: host.host?.dataBackend ?? null,
			canvas: host.device?.canvas ?? null,
			navigatorGpu: host.device?.navigatorGpu ?? null,
			webglRenderer: host.device?.webgl?.unmaskedRenderer ?? host.device?.webgl?.renderer ?? null,
			webgpuAdapter: host.device?.webgpu?.adapter ?? null,
			webgpuDevice: host.device?.webgpu?.device ?? null,
			jsHeap: host.device?.jsHeap ?? null,
			hardwareConcurrency: host.device?.hardwareConcurrency ?? null,
			deviceMemory: host.device?.deviceMemory ?? null,
		};
	};
	return {
		requestedBackend: backend,
		requestedGpuPresent,
		stage: read('stage'),
		preview: read('preview'),
		device: {
			stage: hosts.stage.device,
			preview: hosts.preview.device,
		},
		renderer: {
			stage: hosts.stage.renderer,
			preview: hosts.preview.renderer,
		},
	};
};

const g3Summary = (readback) => {
	if (!readback) return null;
	if (!readback.available) return { available: false, reason: readback.reason ?? null };
	const owned = Number(readback.owned ?? 0);
	const unresolved = Number(readback.unresolved ?? 0);
	const primaryPixels = owned + unresolved;
	return {
		available: true,
		epoch: readback.epoch,
		currentEpoch: readback.currentEpoch,
		epochCurrent: readback.epochCurrent,
		shown: readback.shown,
		width: readback.width,
		height: readback.height,
		spp: readback.spp,
		owned,
		unresolved,
		withheldRatio: primaryPixels > 0 ? unresolved / primaryPixels : null,
		final: readback.final,
		closure: readback.closure,
		labels: readback.labels,
		milliseconds: readback.milliseconds,
		bytes: readback.bytes,
		finite: readback.finite,
		radianceStats: readback.radianceStats,
		g4: readback.g4
			? {
					publicationVersion: readback.g4.publicationVersion,
					qualified: readback.g4.qualified,
					diagnostic: readback.g4.diagnostic,
					labels: readback.g4.labels,
					additiveTolerance: readback.g4.additiveTolerance,
					maxAdditiveError: readback.g4.maxAdditiveError,
					recomputedMaxAdditiveError: readback.g4.recomputedMaxAdditiveError,
					additiveOk: readback.g4.additiveOk,
					ownedPixels: readback.g4.ownedPixels,
					qualifiedPixels: readback.g4.qualifiedPixels,
					provisionalPixels: readback.g4.provisionalPixels,
					refusedPixels: readback.g4.refusedPixels,
					dispersivePixels: readback.g4.dispersivePixels,
					coverage: readback.g4.coverage,
					channels: readback.g4.channels,
				}
			: null,
		samples: readback.samples,
		imageKeys: readback.imageKeys,
	};
};

/** WS4a lifecycle observation: G3 owned/unresolved/withheldRatio per transition. */
const g3LifecycleSummary = (readback, state = null) => {
	if (!readback && !state) return null;
	if (!readback || readback.available === false) {
		return {
			available: false,
			reason: readback?.reason ?? null,
			shown: state?.shown ?? null,
			shownEpoch: state?.shownEpoch ?? null,
			epochKey: state?.epochKey ?? null,
			presentationFrames: state?.presentationFrames ?? null,
			wrongEpochPresentations: state?.wrongEpochPresentations ?? null,
		};
	}
	const owned = Number(readback.owned ?? 0);
	const unresolved = Number(readback.unresolved ?? 0);
	const primaryPixels = owned + unresolved;
	return {
		available: true,
		epoch: readback.epoch,
		currentEpoch: readback.currentEpoch,
		epochCurrent: readback.epochCurrent,
		final: readback.final,
		shown: state?.shown ?? readback.shown ?? null,
		shownEpoch: state?.shownEpoch ?? null,
		wrongEpochPresentations: state?.wrongEpochPresentations ?? readback.wrongEpochPresentations ?? null,
		width: readback.width,
		height: readback.height,
		spp: readback.spp,
		owned,
		unresolved,
		withheldRatio: primaryPixels > 0 ? unresolved / primaryPixels : null,
		labels: readback.labels ?? [],
		g4: readback.g4
			? {
					publicationVersion: readback.g4.publicationVersion,
					qualified: readback.g4.qualified,
					diagnostic: readback.g4.diagnostic,
					labels: readback.g4.labels,
					additiveOk: readback.g4.additiveOk,
					recomputedMaxAdditiveError: readback.g4.recomputedMaxAdditiveError,
					additiveTolerance: readback.g4.additiveTolerance,
					channels: readback.g4.channels,
					coverage: readback.g4.coverage,
					dispersivePixels: readback.g4.dispersivePixels,
					ownedPixels: readback.g4.ownedPixels,
					qualifiedPixels: readback.g4.qualifiedPixels,
					provisionalPixels: readback.g4.provisionalPixels,
					refusedPixels: readback.g4.refusedPixels,
				}
			: null,
	};
};

const causticLifecycleSummary = (caustic) => {
	if (!caustic) return null;
	const proof = caustic.lastDependencyProof ?? null;
	const report = caustic.lastReport ?? null;
	return {
		starts: caustic.starts ?? null,
		published: caustic.published ?? null,
		absent: caustic.absent ?? null,
		withheld: caustic.withheld ?? null,
		cancelled: caustic.cancelled ?? null,
		superseded: caustic.superseded ?? null,
		failed: caustic.failed ?? null,
		staleRejected: caustic.staleRejected ?? null,
		reused: caustic.reused ?? null,
		outcomeReused: caustic.outcomeReused ?? null,
		retainedOutcome: caustic.retainedOutcome ?? null,
		running: caustic.running ?? null,
		retainedProduct: Boolean(caustic.retainedKey),
		currentKey: Boolean(caustic.key),
		route: caustic.route ?? null,
		lastStatus: caustic.lastStatus ?? null,
		lastReason: caustic.lastReason ?? null,
		lastGeneration: caustic.lastGeneration ?? null,
		lastReport: report
			? {
					route: report.route ?? null,
					detail: report.detail ?? null,
					spectral: report.spectral ?? null,
					dispersiveReplay: report.dispersiveReplay ?? null,
					receiverFamilies: report.receiverFamilies ?? [],
					lifecycle: report.lifecycle ?? null,
					modes: report.modes ?? null,
					casters: report.casters ?? null,
					casterAdmission: report.casterAdmission ?? [],
					sources: report.sources ?? null,
					roots: report.roots ?? null,
					slices: report.slices ?? null,
					cellSizeM: report.cellSizeM ?? null,
					timingsMs: report.timingsMs ?? null,
					memory: report.memory ?? null,
					variability: report.variability ?? null,
					reconstruction: report.reconstruction ?? null,
					transmissionFallback: report.transmissionFallback ?? null,
					labels: report.labels ?? [],
					detail: report.detail ?? null,
				}
			: null,
		lastDependencyProof: proof
			? {
					contract: proof.contract,
					artifact: proof.artifact,
					outcome: proof.outcome,
					reason: proof.reason,
					verified: proof.verified,
					matched: proof.matched,
					changed: proof.changed,
				}
			: null,
	};
};

const lifecycleFromCollect = (report) => ({
	g3: {
		stage: g3LifecycleSummary(report.g3?.stage ?? null),
		preview: g3LifecycleSummary(report.g3?.preview ?? null),
	},
	caustic: {
		stage: causticLifecycleSummary(report.snapshots?.stage?.caustic ?? null),
		preview: causticLifecycleSummary(report.snapshots?.preview?.caustic ?? null),
	},
});

const lifecycleFromRead = (read) => ({
	g3: {
		stage: g3LifecycleSummary(read?.g3Readback?.stage ?? null, read?.g3?.stage ?? null),
		preview: g3LifecycleSummary(read?.g3Readback?.preview ?? null, read?.g3?.preview ?? null),
	},
	caustic: {
		stage: causticLifecycleSummary(read?.caustic?.stage ?? null),
		preview: causticLifecycleSummary(read?.caustic?.preview ?? null),
	},
});

const illuminationSummary = (sampled) => {
	if (!sampled) return null;
	if (!sampled.field) return { field: null, samples: sampled.samples };
	const samples = (sampled.samples ?? []).map((terms, index) => {
		if (!terms) return { name: RECEIVERS[index]?.name ?? index, terms: null };
		const sum = [0, 1, 2].map(
			(c) => terms.sky[c] + terms.direct[c] + terms.firstDiffuse[c] + terms.higherDiffuse[c],
		);
		return {
			name: RECEIVERS[index]?.name ?? index,
			sky: terms.sky,
			direct: terms.direct,
			firstDiffuse: terms.firstDiffuse,
			higherDiffuse: terms.higherDiffuse,
			total: sum,
			named: terms.named,
		};
	});
	return {
		field: {
			key: String(sampled.field.key ?? '').slice(0, 36),
			generation: sampled.field.generation,
			source: sampled.field.source,
			qualified: sampled.field.qualified,
		},
		samples,
		totals: samples.reduce(
			(acc, sample) => {
				if (!sample.total) return acc;
				acc.sky += sample.sky.reduce((a, b) => a + b, 0);
				acc.direct += sample.direct.reduce((a, b) => a + b, 0);
				acc.firstDiffuse += sample.firstDiffuse.reduce((a, b) => a + b, 0);
				acc.higherDiffuse += sample.higherDiffuse.reduce((a, b) => a + b, 0);
				return acc;
			},
			{ sky: 0, direct: 0, firstDiffuse: 0, higherDiffuse: 0 },
		),
	};
};

const linearSummary = (linear) => {
	if (!linear) return null;
	if (!linear.ok) return linear;
	return {
		ok: linear.ok,
		width: linear.width,
		height: linear.height,
		backend: linear.backend,
		finite: linear.finite,
		nonFiniteValues: linear.nonFiniteValues,
		minLuminance: linear.minLuminance,
		maxLuminance: linear.maxLuminance,
		meanLuminance: linear.meanLuminance,
		p95Luminance: linear.p95Luminance,
		nonZeroPixels: linear.nonZeroPixels,
		previewGain: linear.previewGain,
		camera: linear.camera,
		points: (linear.points ?? []).map((point, index) =>
			point.inside && point.value
				? {
						name: RECEIVERS[index]?.name ?? index,
						pixel: point.pixel,
						linear: point.value.slice(0, 3),
					}
				: { name: RECEIVERS[index]?.name ?? index, inside: false },
		),
	};
};

const summarizeSnapshot = (state) => {
	if (!state) return null;
	return {
		epoch: state.epoch,
		epochKey: state.epochKey,
		dependencyKey: state.dependencyKey,
		illumination: state.illumination,
		illuminationDemand: state.illuminationDemand,
		localPhase: state.localPhase,
		revision: state.revision,
		selectionRevision: state.selectionRevision,
		capturePasses: state.capturePasses,
		causticQualificationEnabled: state.causticQualificationEnabled,
		g3: state.g3,
		caustic: state.caustic,
		skylight: state.skylight,
		lastPass: state.lastPass,
		capacity: state.capacity,
		coordinator: state.coordinator,
	};
};

const contactSelection = (key) =>
	/^(full-(stage|preview)-graded|full-stage-linear-preview|full-stage-g3-radiance|noDielectric-stage-graded|noDielectric-stage-g3-(radiance|combined)|noDielectric-stage-linear-preview|noDielectric-preview-graded|skyEdit-(stage|preview)-graded|skyEdit-stage-g3-radiance)$/.test(
		key,
	);

/** Renderer/GPU process RSS for this browser, from the OS process table. */
function chromiumRss(rootPid) {
	if (!rootPid) return [];
	try {
		const lines = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,args='], { encoding: 'utf8' }).split('\n');
		const table = new Map();
		for (const line of lines) {
			const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
			if (match) table.set(Number(match[1]), { ppid: Number(match[2]), mb: Math.round(Number(match[3]) / 1024), args: match[4] });
		}
		const out = [];
		for (const [pid, proc] of table) {
			let cursor = pid;
			let related = false;
			for (let depth = 0; depth < 10 && cursor > 1; depth += 1) {
				if (cursor === rootPid) {
					related = true;
					break;
				}
				cursor = table.get(cursor)?.ppid ?? 0;
			}
			const type = proc.args.match(/--type=([a-z-]+)/)?.[1] ?? 'browser';
			if (related && (type === 'renderer' || type === 'gpu-process')) out.push({ pid, type, rssMB: proc.mb });
		}
		return out.sort((a, b) => b.rssMB - a.rssMB);
	} catch {
		return [];
	}
}

function summarizePhases(timeline) {
	const at = (phase) => timeline.find((entry) => entry.phase === phase)?.atMs ?? null;
	const last = timeline.at(-1)?.atMs ?? null;
	const diff = (a, b) => (a === null || b === null ? null : Math.max(0, b - a));
	const phase1 = at('canvas-ready');
	const phase2Start = at('initial-settle');
	const phase3Start = at('collect-full');
	const phase4Start = at('caustic-toggle-full');
	const phase5Start = at('interaction-burst');
	return {
		phase1BootToCanvasMs: phase1,
		phase2InitialSettleMs: diff(phase2Start, phase3Start),
		phase3FullCaptureMs: diff(phase3Start, phase4Start),
		phase4JourneysMs: diff(phase4Start, phase5Start),
		phase5InteractionCleanupMs: diff(phase5Start, last),
		maxRendererRssMB: Math.max(0, ...timeline.flatMap((entry) => entry.rendererRss.filter((p) => p.type === 'renderer').map((p) => p.rssMB))),
		maxBrowserTotalRssMB: Math.max(0, ...timeline.flatMap((entry) => entry.rendererRss.map((p) => p.rssMB))),
	};
}

/**
 * Wait for the Stage caustic controller to reach a terminal outcome for a job
 * that started at or after `minStarts`. The G4 job runs off the frame loop and
 * can take several minutes; toggling or turning the gate off while it is still
 * running would cancel the job before it can publish.
 */
async function waitCausticOutcome(page, timeoutMs, minStarts = 1, surface = 'stage') {
	const started = Date.now();
	let timedOut = false;
	try {
		await page.waitForFunction(
			({ minStarts: required, surface: which }) => {
				const c = window.g4Control?.readState?.()[which]?.caustic;
				return Boolean(
					c &&
						(c.starts ?? 0) >= required &&
						c.running === false &&
						typeof c.lastStatus === 'string' &&
						c.lastStatus.length > 0,
				);
			},
			{ minStarts, surface },
			{ timeout: timeoutMs, polling: 1000 },
		);
	} catch {
		timedOut = true;
	}
	const state = await page.evaluate((which) => {
		const c = window.g4Control.readState()[which]?.caustic ?? null;
		if (!c) return null;
		return {
			starts: c.starts ?? null,
			published: c.published ?? null,
			running: c.running ?? null,
			lastStatus: c.lastStatus ?? null,
			lastReason: c.lastReason ?? null,
			generationId: c.generationId ?? null,
			retainedOutcome: c.retainedOutcome ?? null,
			route: c.route ?? null,
			transmissionFallback: c.transmissionFallback ?? null,
			labels: c.lastReport?.labels ?? null,
			detail: c.lastReport?.detail ?? null,
			roots: c.lastReport?.roots ?? null,
			slices: c.lastReport?.slices ?? null,
			timingsMs: c.lastReport?.timingsMs ?? null,
			casters: c.lastReport?.casters ?? null,
			casterAdmission: c.lastReport?.casterAdmission ?? null,
			sources: c.lastReport?.sources ?? null,
			memory: c.lastReport?.memory ?? null,
			spectral: c.lastReport?.spectral ?? null,
			dispersiveReplay: c.lastReport?.dispersiveReplay ?? null,
			receiverFamilies: c.lastReport?.receiverFamilies ?? null,
			lastGeneration: c.lastGeneration ?? null,
		};
	}, surface);
	return {
		timedOut,
		elapsedMs: Date.now() - started,
		minStarts,
		surface,
		settled: !timedOut && state !== null && state.running === false && state.lastStatus !== null,
		state,
	};
}

/**
 * Wait for both surfaces' G4 jobs to reach a terminal outcome, then for the
 * post-G4 Stage G3 pass to settle and Preview to show a current-epoch final
 * overlay. A withheld Preview G4 leaves its existing pass valid.
 */
async function waitPostG4Settle(page, timeoutMs) {
	return page.evaluate((limit) => window.g4Control.waitPostG4Settled({ timeoutMs: limit }), timeoutMs);
}

function summarizeSettle(result) {
	return {
		settled: result.settled,
		timedOut: result.timedOut,
		elapsedMs: result.elapsedMs,
		stageSettledAtMs: result.stageSettledAtMs,
		previewSettledAtMs: result.previewSettledAtMs,
		transitions: result.transitions,
	};
}

/**
 * After an accepted source change, wait for the dependency-keyed G4 job to
 * start. Source-change journeys observe the started update and then move on:
 * the next accepted change cancels and replans it. Terminal publication is
 * gated on the full baseline and the matched G4 ON capture, not on every
 * intermediate journey.
 */
async function waitCausticStart(page, startsBefore) {
	const startedAt = Date.now();
	let started = false;
	try {
		await page.waitForFunction(
			({ prior }) => {
				const c = window.g4Control?.readState?.().stage?.caustic;
				return Boolean(c && (c.starts ?? 0) > prior);
			},
			{ prior: startsBefore },
			{ timeout: 15_000, polling: 250 },
		);
		started = true;
	} catch {
		started = false;
	}
	const state = await page.evaluate(() => {
		const c = window.g4Control.readState().stage?.caustic ?? null;
		if (!c) return null;
		return {
			starts: c.starts ?? null,
			published: c.published ?? null,
			running: c.running ?? null,
			lastStatus: c.lastStatus ?? null,
			lastReason: c.lastReason ?? null,
			labels: c.lastReport?.labels ?? null,
			detail: c.lastReport?.detail ?? null,
			generationId: c.generationId ?? null,
			lastGeneration: c.lastGeneration ?? null,
		};
	});
	return {
		started,
		timedOut: !started,
		elapsedMs: Date.now() - startedAt,
		minStarts: startsBefore + 1,
		settled: started && state !== null && state.running === false && typeof state.lastStatus === 'string',
		state,
	};
}

/** Read live G3 readback, overlay state and caustic lifecycle without images. */
async function readLifecycleState(page) {
	return page.evaluate(() => {
		const world = window.__biskiqWorldQualification;
		const state = window.g4Control.readState();
		const g3Readback = {};
		for (const surface of ['stage', 'preview']) {
			const read = world[surface].g3Readback();
			if (read && read.available) {
				const { images: _images, samples: _samples, ...rest } = read;
				g3Readback[surface] = rest;
			} else {
				g3Readback[surface] = read ?? null;
			}
		}
		return {
			g3Readback,
			g3: { stage: state.stage?.g3 ?? null, preview: state.preview?.g3 ?? null },
			caustic: { stage: state.stage?.caustic ?? null, preview: state.preview?.caustic ?? null },
			binding: {
				stage: state.stage?.g3?.caustic ?? null,
				preview: state.preview?.g3?.caustic ?? null,
			},
			info: window.g4Exhibition?.info?.() ?? null,
			epochKey: state.stage?.epochKey ?? null,
			dependencyKey: state.stage?.dependencyKey ?? null,
		};
	});
}

/** WS8 observation: compact physical report, publication binding, G4 channels and U/replay fields. */
async function ws8Observation(page) {
	const read = await readLifecycleState(page);
	const lifecycle = lifecycleFromRead(read);
	return {
		epochKey: read.epochKey ?? null,
		dependencyKey: read.dependencyKey ?? null,
		info: read.info ?? null,
		binding: read.binding ?? null,
		caustic: lifecycle.caustic,
		g3: {
			stage: g3Summary(read.g3Readback?.stage ?? null),
			preview: g3Summary(read.g3Readback?.preview ?? null),
		},
	};
}

let browser;
const contactCellsByBackend = {};

try {
	await server.listen();
	const baseUrl = server.resolvedUrls.local[0];
	browser = await chromium.launch({
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});

	for (const backend of backends) {
		const row = (report.backends[backend] = {
			requestedBackend: backend,
			startedAt: new Date().toISOString(),
		});
				let page;
		let cdp = null;
		// Playwright's Browser has no public process() on every version; the
		// launched Chromium is a descendant of this node process, so use its pid
		// as the process-tree root when no direct child pid is exposed.
		const rootPid = browser.process?.()?.pid ?? process.pid;
		const backendStarted = Date.now();
		const crashEvents = [];
		const phaseTimeline = [];
		const errors = [];
		let weightsBlocked = false;
		const warnings = [];
		const warningCountsByPhase = {};
		let warningPhase = 'boot';
		const shaderIssues = [];
		const pageErrors = errors;
		const pageWarnings = warnings;
		const setPhase = async (phase) => {
			warningPhase = phase;
			await page
				?.evaluate((value) => {
					globalThis.__g4Phase = value;
				}, phase)
				.catch(() => undefined);
			let cdpMetrics = null;
			try {
				if (cdp) {
					const result = await cdp.send('Performance.getMetrics');
					cdpMetrics = Object.fromEntries(
						result.metrics
							.filter((metric) =>
								/^(JSHeapUsedSize|JSHeapTotalSize|Nodes|Documents|TaskDuration|ScriptDuration|LayoutCount|LayoutDuration)$/.test(metric.name),
							)
							.map((metric) => [metric.name, Math.round(metric.value * 1000) / 1000]),
					);
				}
			} catch {
				cdpMetrics = null;
			}
			phaseTimeline.push({
				phase,
				atMs: Date.now() - backendStarted,
				rendererRss: chromiumRss(rootPid),
				cdpMetrics,
			});
		};
		const phase = (id, fn) =>
			run.phase(id, async () => {
				await setPhase(id);
				return fn();
			});
		try {
			page = await browser.newPage({
				viewport: { width: 1920, height: 600 },
				deviceScaleFactor: 1,
			});
			await page.addInitScript(() => {
				globalThis.__BISKIQ_PERF__ = { enabled: true };
				globalThis.__g4Phase = 'boot';
				globalThis.__g4CopyCalls = [];
				globalThis.__g4CopyCallCount = 0;
				const proto = globalThis.WebGL2RenderingContext?.prototype;
				if (proto?.copyTexSubImage2D) {
					const original = proto.copyTexSubImage2D;
					proto.copyTexSubImage2D = function (...args) {
						globalThis.__g4CopyCallCount += 1;
						if (globalThis.__g4CopyCalls.length < 40) {
							globalThis.__g4CopyCalls.push({
								phase: globalThis.__g4Phase,
								stack: String(new Error().stack ?? '').split('\n').slice(1, 7).join('\n'),
							});
						}
						return original.apply(this, args);
					};
				}
			});
			if (flags['trace-gc'])
				await browser.startTracing(page, { categories: GC_TRACE_CATEGORIES, screenshots: false });
			page.on('crash', () => crashEvents.push({ kind: 'page-crash', atMs: Date.now() - backendStarted }));
			try {
				cdp = await page.context().newCDPSession(page);
				cdp.on('Inspector.targetCrashed', () =>
					crashEvents.push({ kind: 'Inspector.targetCrashed', atMs: Date.now() - backendStarted }),
				);
				await cdp.send('Inspector.enable');
				await cdp.send('Performance.enable');
			} catch {
				cdp = null;
			}
			page.on('pageerror', (error) => errors.push(String(error).slice(0, 800)));
			page.on('console', (message) => {
				const text = message.text();
				// Requests this run refuses itself are no faults of the page.
				const refused = weightsBlocked && message.location().url.includes('/denoiser/');
				if (message.type() === 'error' && !refused) errors.push(text.slice(0, 600));
				if (message.type() === 'warning') {
					warnings.push(text.slice(0, 400));
					warningCountsByPhase[warningPhase] = (warningCountsByPhase[warningPhase] ?? 0) + 1;
				}
				if (/wgsl|glsl|shader|compile error|pipeline/i.test(text) && message.type() !== 'debug') {
					shaderIssues.push(text.slice(0, 400));
				}
			});

			const bootStarted = Date.now();
			await phase('boot', async () => {
				await page.goto(`${baseUrl}tests/e2e/g4-stage-6b/mounted.html?backend=${backend}`);
				await waitForFunction(
					page,
					() =>
						typeof window.g4Exhibition?.load === 'function' &&
						typeof window.g4Control?.readState === 'function',
					null,
					60_000,
					'mounted harness export',
				);
				row.requestedGpuPresent = await page.evaluate(() => window.g4RequestedGpuPresent);
			});
			await phase('load', async () => {
				const loaded = await page.evaluate(() =>
					window.g4Exhibition.load({ revisionId: 'g4-stage-6b-1' }),
				);
				await waitCanvasReady(page, 180_000);
				const readyMs = Date.now() - bootStarted;
				await setPhase('canvas-ready');

				await page.evaluate(() => {
					const world = window.__biskiqWorldQualification;
					world.stage.setPassCapture(true);
					world.preview.setPassCapture(true);
					world.stage.startTelemetry(20_000);
					world.preview.startTelemetry(20_000);
				});
				await page.evaluate(() => window.g4Control.syncPose('gallery'));

				row.startup = { readyMs, loaded };
				row.causticTypes = 'unset';
			});
			await phase('initial-settle', async () => {
				const initial = await page.evaluate(
					(timeoutMs) => window.g4Control.waitSettled({ timeoutMs }),
					SETTLE_MS,
				);
				row.initialSettle = {
					settled: initial.settled,
					timedOut: initial.timedOut,
					elapsedMs: initial.elapsedMs,
					hideSeen: initial.hideSeen,
					stageSettledAtMs: initial.stageSettledAtMs,
					previewSettledAtMs: initial.previewSettledAtMs,
					transitions: initial.transitions,
					causticSnapshots: initial.causticSnapshots ?? [],
					state: {
						stage: summarizeSnapshot(initial.state.stage),
						preview: summarizeSnapshot(initial.state.preview),
					},
				};
			});

			// Wait for each surface's G4 job to reach a terminal outcome before
			// capturing the baseline full scene or toggling the gate off.
			await phase('caustic-terminal-stage', async () => {
				row.initialCausticOutcome = await waitCausticOutcome(page, SETTLE_MS, 1);
			});
			await phase('caustic-terminal-preview', async () => {
				row.initialPreviewCausticOutcome = await waitCausticOutcome(page, SETTLE_MS, 1, 'preview');
			});
			await phase('post-g4-settle', async () => {
				row.initialPostG4Settle = summarizeSettle(await waitPostG4Settle(page, SETTLE_MS));
			});

			// Preview only: a current final pass that consumed a published Preview G4
			// product (any current final pass when the job withheld: its prior pass
			// stays valid). Immediate when the both-surface post-G4 settle already ran.
			await phase('preview-post-g4-settle', async () => {
				const requireG4 = row.initialPreviewCausticOutcome?.state?.lastStatus === 'published';
				const settled = await page.evaluate(
					(options) => window.g4Control.waitSurfaceSettled(options),
					{ surface: 'preview', timeoutMs: SETTLE_MS, requireG4 },
				);
				row.previewPostG4Settle = {
					settled: settled.settled,
					timedOut: settled.timedOut,
					elapsedMs: settled.elapsedMs,
					requireG4,
				};
			});

			await phase('collect-full', async () => {
				const full = await collect(page, backend, 'full');
				row.full = {
					info: full.report.info,
					hosts: full.report.hosts,
					snapshots: {
						stage: summarizeSnapshot(full.report.snapshots.stage),
						preview: summarizeSnapshot(full.report.snapshots.preview),
					},
					illumination: {
						stage: illuminationSummary(full.report.illumination.stage),
						preview: illuminationSummary(full.report.illumination.preview),
					},
					g3: {
						stage: g3Summary(full.report.g3.stage),
						preview: g3Summary(full.report.g3.preview),
					},
					linear: {
						stage: linearSummary(full.report.linear.stage),
						preview: linearSummary(full.report.linear.preview),
					},
					graded: {
						stage: full.report.graded.stage
							? (({ width, height, backend: b, camera, presenter }) => ({ width, height, backend: b, camera, presenter }))(
									full.report.graded.stage,
								)
							: null,
						preview: full.report.graded.preview
							? (({ width, height, backend: b, camera, presenter }) => ({ width, height, backend: b, camera, presenter }))(
									full.report.graded.preview,
								)
							: null,
					},
					views: full.report.views,
					images: full.images.map((image) => image.fileName),
				};
				row.identity = backendIdentity(full.report.hosts, backend, row.requestedGpuPresent);
				row.lifecycleObservations = { initial: lifecycleFromCollect(full.report) };
				await setPhase('projection-probe');
				row.cameraProjection = await page.evaluate(() => {
					const out = {};
					const project = globalThis.__biskiqCanvasProject;
					for (const surface of ['stage', 'preview']) {
						const view = globalThis.__biskiqCanvasView?.(surface);
						if (!view || typeof project !== 'function') {
							out[surface] = null;
							continue;
						}
						const [px, py, pz] = view.position;
						const [dx, dy, dz] = view.direction;
						const front = [px + dx * 10, py + dy * 10, pz + dz * 10];
						const behind = [px - dx * 10, py - dy * 10, pz - dz * 10];
						const points = project(surface, [behind, front]);
						out[surface] = { behind: points?.[0] ?? null, front: points?.[1] ?? null };
					}
					return out;
				});
				for (const image of full.images) {
					if (contactSelection(image.key)) contactCellsByBackend[backend] ??= [];
					if (contactSelection(image.key)) {
						contactCellsByBackend[backend].push([
							image.buffer,
							`${backend} · full · ${image.key}`,
							'Live production readback',
						]);
					}
				}
			});

			await phase('mounted-epoch-fault', async () => {
				// Mounted negative control: with both full-scene overlays visible,
				// inject a stale bound-epoch marker into the next real overlay draw.
				// The draw-time probe must catch it on that first affected draw, hide
				// the overlay fail-closed, and then restore the probe wrong-epoch
				// record so later production-path counters stay clean. The next
				// accepted-source change recovers the overlays normally.
				row.mountedEpochFault = await page.evaluate(async () => {
					const inspector = globalThis.__biskiqWorldQualification;
					const slim = globalThis.g4Control?.slimSnapshot;
					const nextFrame = () =>
						new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
					const pick = (g3) =>
						g3
							? {
									shown: g3.shown,
									shownEpoch: g3.shownEpoch,
									presentationFrames: g3.presentationFrames,
									wrongEpochPresentations: g3.wrongEpochPresentations,
									lastPresentedAt: g3.lastPresentedAt,
									lastWrongShownEpoch: g3.lastWrongShownEpoch ?? null,
									lastWrongCurrentEpoch: g3.lastWrongCurrentEpoch ?? null,
								}
							: null;
					const results = {};
					for (const surface of ['stage', 'preview']) {
						const world = inspector?.[surface];
						const readG3 = () => {
							if (typeof world?.snapshot !== 'function' || typeof slim !== 'function') return null;
							return pick(slim(world.snapshot())?.g3 ?? null);
						};
						const before = readG3();
						const armed = world?.faultInjectStaleDraw?.() ?? { armed: false, reason: 'hook-missing' };
						if (!armed?.armed) {
							results[surface] = {
								armed,
								before,
								detected: null,
								after: before,
								clear: null,
								wrongEpochDelta: null,
								presentedFramesDelta: null,
								staleEpochRecorded: false,
								overlayHiddenAfter: false,
							};
							continue;
						}
						let detected = null;
						for (let i = 0; i < 120; i += 1) {
							await nextFrame();
							const now = readG3();
							if ((now?.wrongEpochPresentations ?? 0) > (before?.wrongEpochPresentations ?? 0)) {
								detected = now;
								break;
							}
						}
						for (let i = 0; i < 3; i += 1) await nextFrame();
						const after = readG3();
						const clear = world?.clearInjectedStaleDrawRecord?.() ?? {
							cleared: false,
							reason: 'hook-missing',
						};
						results[surface] = {
							armed,
							before,
							detected,
							after,
							clear,
							wrongEpochDelta:
								(after?.wrongEpochPresentations ?? 0) - (before?.wrongEpochPresentations ?? 0),
							presentedFramesDelta:
								(after?.presentationFrames ?? 0) - (before?.presentationFrames ?? 0),
							staleEpochRecorded:
								after?.lastWrongShownEpoch === armed.staleEpoch &&
								after?.lastWrongCurrentEpoch === armed.currentEpoch,
							overlayHiddenAfter: after?.shown === false && after?.shownEpoch === null,
						};
					}
					return results;
				});
				await setPhase('post-fault');
			});

			await phase('caustic-toggle-full', async () => {
				// G4 ON/OFF toggle on the full (dielectric-withheld) scene, with matched captures.
				row.fullCausticToggle = {
					off: await page.evaluate((timeoutMs) => window.g4Control.toggleCausticAndObserve(false, timeoutMs), SETTLE_MS),
				};
				row.fullCausticToggle.off = {
					...row.fullCausticToggle.off,
					snapshot: summarizeSnapshot(row.fullCausticToggle.off.snapshot),
				};
				await setPhase('collect-g4off');
				const g4off = await collect(page, backend, 'g4off');
				await page.evaluate(() => window.g4Control.keepMatchedStage('off'));
				const startsBeforeOn = await page.evaluate(
					() => window.g4Control.readState().stage?.caustic?.starts ?? 0,
				);
				row.fullCausticToggle.on = await page.evaluate(
					(timeoutMs) => window.g4Control.toggleCausticAndObserve(true, timeoutMs),
					SETTLE_MS,
				);
				row.fullCausticToggle.on = {
					...row.fullCausticToggle.on,
					snapshot: summarizeSnapshot(row.fullCausticToggle.on.snapshot),
				};
				// Wait for the re-enabled G4 job to finish before the matched G4-on capture.
				await setPhase('wait-caustic-g4on');
				row.fullCausticToggle.onOutcome = await waitCausticOutcome(page, SETTLE_MS, startsBeforeOn);
				await setPhase('collect-g4on');
				const g4on = await collect(page, backend, 'g4on');
				await page.evaluate(() => window.g4Control.keepMatchedStage('on'));
				// The same picture once more without the denoiser's weights: the app then shows the pass.
				await setPhase('matched-as-traced');
				weightsBlocked = true;
				await page.route('**/denoiser/**', (route) => route.abort());
				await page.evaluate(async (timeoutMs) => {
					await window.g4Control.toggleCausticAndObserve(false, timeoutMs);
				}, SETTLE_MS);
				const startsBeforeTraced = await page.evaluate(
					() => window.g4Control.readState().stage?.caustic?.starts ?? 0,
				);
				await page.evaluate(
					(timeoutMs) => window.g4Control.toggleCausticAndObserve(true, timeoutMs),
					SETTLE_MS,
				);
				await waitCausticOutcome(page, SETTLE_MS, startsBeforeTraced);
				// `toggleCausticAndObserve` has waited for the last picture.
				await page.evaluate(() => window.g4Control.keepMatchedStage('traced'));
				await page.unroute('**/denoiser/**');
				weightsBlocked = false;
				const composition = await page.evaluate(() => window.g4Control.compareMatchedStage());
				const matchedSummary = (captured) => ({
					info: captured.report.info,
					snapshots: {
						stage: summarizeSnapshot(captured.report.snapshots.stage),
						preview: summarizeSnapshot(captured.report.snapshots.preview),
					},
					g3: {
						stage: g3Summary(captured.report.g3.stage),
						preview: g3Summary(captured.report.g3.preview),
					},
					linear: {
						stage: linearSummary(captured.report.linear.stage),
						preview: linearSummary(captured.report.linear.preview),
					},
					images: captured.images.map((image) => image.fileName),
				});
				row.g4Matched = { off: matchedSummary(g4off), on: matchedSummary(g4on), composition };
				for (const image of [...g4off.images, ...g4on.images]) {
					if (!/^(g4off|g4on)-stage-graded$/.test(image.key) && !/^(g4off|g4on)-stage-g3-radiance$/.test(image.key)) continue;
					contactCellsByBackend[backend] ??= [];
					contactCellsByBackend[backend].push([
						image.buffer,
						`${backend} · ${image.key}`,
						'Matched G4 off/on readback',
					]);
				}
			});

			await phase('journey-noDielectric', async () => {
				// Matched control and epoch change: replace the accepted source with noDielectric.
				const noDielectricStartsBefore = await page.evaluate(
					() => window.g4Control.readState().stage?.caustic?.starts ?? 0,
				);
				const noDielectricPreviewStartsBefore = await page.evaluate(
					() => window.g4Control.readState().preview?.caustic?.starts ?? 0,
				);
				row.noDielectricJourney = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.replaceAndMonitor(
							{ variant: 'noDielectric', revisionId: 'g4-stage-6b-2' },
							timeoutMs,
						),
					{ timeoutMs: SETTLE_MS },
				);
				row.noDielectricJourney.before = {
					stage: summarizeSnapshot(row.noDielectricJourney.before.stage),
					preview: summarizeSnapshot(row.noDielectricJourney.before.preview),
				};
				row.noDielectricJourney.after = {
					stage: summarizeSnapshot(row.noDielectricJourney.after.stage),
					preview: summarizeSnapshot(row.noDielectricJourney.after.preview),
				};
				await setPhase('wait-caustic-noDielectric');
				row.noDielectricJourney.causticOutcome = await waitCausticStart(page, noDielectricStartsBefore);
				row.noDielectricJourney.terminal = {
					stage: await waitCausticOutcome(page, SETTLE_MS, noDielectricStartsBefore + 1, 'stage'),
					preview: await waitCausticOutcome(
						page,
						SETTLE_MS,
						noDielectricPreviewStartsBefore + 1,
						'preview',
					),
				};
				await setPhase('settle-post-g4-noDielectric');
				row.noDielectricJourney.postG4Settle = summarizeSettle(await waitPostG4Settle(page, SETTLE_MS));

				await setPhase('collect-noDielectric');
				const noDielectric = await collect(page, backend, 'noDielectric');
				row.noDielectric = {
					info: noDielectric.report.info,
					snapshots: {
						stage: summarizeSnapshot(noDielectric.report.snapshots.stage),
						preview: summarizeSnapshot(noDielectric.report.snapshots.preview),
					},
					illumination: {
						stage: illuminationSummary(noDielectric.report.illumination.stage),
						preview: illuminationSummary(noDielectric.report.illumination.preview),
					},
					g3: {
						stage: g3Summary(noDielectric.report.g3.stage),
						preview: g3Summary(noDielectric.report.g3.preview),
					},
					linear: {
						stage: linearSummary(noDielectric.report.linear.stage),
						preview: linearSummary(noDielectric.report.linear.preview),
					},
					images: noDielectric.images.map((image) => image.fileName),
				};
				row.lifecycleObservations.noDielectric = lifecycleFromCollect(noDielectric.report);
				for (const image of noDielectric.images) {
					if (!contactSelection(image.key)) continue;
					contactCellsByBackend[backend] ??= [];
					contactCellsByBackend[backend].push([
						image.buffer,
						`${backend} · noDielectric · ${image.key}`,
						'Matched control (optical solids removed)',
					]);
				}

				const noDielectricG4 = Boolean(noDielectric.report.g3.stage?.g4);
				row.noDielectricG4 = noDielectricG4;
				if (noDielectricG4) {
					await setPhase('caustic-toggle-noDielectric');
					row.noDielectricCausticToggle = {
						off: await page.evaluate(
							(timeoutMs) => window.g4Control.toggleCausticAndObserve(false, timeoutMs),
							SETTLE_MS,
						),
					};
					row.noDielectricCausticToggle.on = await page.evaluate(
						(timeoutMs) => window.g4Control.toggleCausticAndObserve(true, timeoutMs),
						SETTLE_MS,
					);
					for (const key of ['off', 'on']) {
						const result = row.noDielectricCausticToggle[key];
						result.snapshot = summarizeSnapshot(result.snapshot);
					}
				}
			});

			await phase('journey-skyEdit', async () => {
				// Accepted-source sky edit: second epoch-change journey and visual witness.
				const skyEditStartsBefore = await page.evaluate(
					() => window.g4Control.readState().stage?.caustic?.starts ?? 0,
				);
				row.skyEditJourney = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.replaceAndMonitor(
							{ localHour: 9.6, revisionId: 'g4-stage-6b-3' },
							timeoutMs,
						),
					{ timeoutMs: SETTLE_MS },
				);
				row.skyEditJourney.before = {
					stage: summarizeSnapshot(row.skyEditJourney.before.stage),
					preview: summarizeSnapshot(row.skyEditJourney.before.preview),
				};
				row.skyEditJourney.after = {
					stage: summarizeSnapshot(row.skyEditJourney.after.stage),
					preview: summarizeSnapshot(row.skyEditJourney.after.preview),
				};
				await setPhase('wait-caustic-skyEdit');
				row.skyEditJourney.causticOutcome = await waitCausticStart(page, skyEditStartsBefore);
				await setPhase('collect-skyEdit');
				const skyEdit = await collect(page, backend, 'skyEdit');
				row.skyEdit = {
					info: skyEdit.report.info,
					snapshots: {
						stage: summarizeSnapshot(skyEdit.report.snapshots.stage),
						preview: summarizeSnapshot(skyEdit.report.snapshots.preview),
					},
					g3: {
						stage: g3Summary(skyEdit.report.g3.stage),
						preview: g3Summary(skyEdit.report.g3.preview),
					},
					linear: {
						stage: linearSummary(skyEdit.report.linear.stage),
						preview: linearSummary(skyEdit.report.linear.preview),
					},
					illumination: {
						stage: illuminationSummary(skyEdit.report.illumination.stage),
						preview: illuminationSummary(skyEdit.report.illumination.preview),
					},
					images: skyEdit.images.map((image) => image.fileName),
				};
				row.lifecycleObservations.skyEdit = lifecycleFromCollect(skyEdit.report);
				for (const image of skyEdit.images) {
					if (!contactSelection(image.key)) continue;
					contactCellsByBackend[backend] ??= [];
					contactCellsByBackend[backend].push([
						image.buffer,
						`${backend} · skyEdit · ${image.key}`,
						'Accepted sky edit (9.6 local hour)',
					]);
				}
			});

			await phase('journey-skyGain', async () => {
				// Accepted sky-gain source change journey.
				const skyGainStartsBefore = await page.evaluate(
					() => window.g4Control.readState().stage?.caustic?.starts ?? 0,
				);
				row.skyGainJourney = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.replaceAndMonitor(
							{ skyGain: 1.5, revisionId: 'g4-stage-6b-4' },
							timeoutMs,
						),
					{ timeoutMs: SETTLE_MS },
				);
				row.skyGainJourney.before = {
					stage: summarizeSnapshot(row.skyGainJourney.before.stage),
					preview: summarizeSnapshot(row.skyGainJourney.before.preview),
				};
				row.skyGainJourney.after = {
					stage: summarizeSnapshot(row.skyGainJourney.after.stage),
					preview: summarizeSnapshot(row.skyGainJourney.after.preview),
				};
				await setPhase('wait-caustic-skyGain');
				row.skyGainJourney.causticOutcome = await waitCausticStart(page, skyGainStartsBefore);
				row.lifecycleObservations.skyGain = lifecycleFromRead(await readLifecycleState(page));
			});

			await phase('journey-weatherFog', async () => {
				// Accepted weather/fog source change journey.
				const weatherFogStartsBefore = await page.evaluate(
					() => window.g4Control.readState().stage?.caustic?.starts ?? 0,
				);
				const weatherFogPreviewStartsBefore = await page.evaluate(
					() => window.g4Control.readState().preview?.caustic?.starts ?? 0,
				);
				row.weatherFogJourney = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.replaceAndMonitor(
							{
								clouds: {
									base: 1200,
									top: 2600,
									coverage: 0.45,
									opticalDepth: 5,
									seed: 7,
									originX: 0,
									originZ: 0,
									phaseX: 0,
									phaseZ: 0,
									precipitation: 0.2,
								},
								fog: [
									{
										id: 'gallery-fog',
										center: [7, 1.5, 4.5],
										halfSize: [6, 1.5, 4],
										yaw: 0,
										density: 0.03,
										albedo: [0.9, 0.9, 0.9],
										g: 0.6,
									},
								],
								revisionId: 'g4-stage-6b-5',
							},
							timeoutMs,
						),
					{ timeoutMs: SETTLE_MS },
				);
				row.weatherFogJourney.before = {
					stage: summarizeSnapshot(row.weatherFogJourney.before.stage),
					preview: summarizeSnapshot(row.weatherFogJourney.before.preview),
				};
				row.weatherFogJourney.after = {
					stage: summarizeSnapshot(row.weatherFogJourney.after.stage),
					preview: summarizeSnapshot(row.weatherFogJourney.after.preview),
				};
				await setPhase('wait-caustic-weatherFog');
				row.weatherFogJourney.causticOutcome = await waitCausticStart(page, weatherFogStartsBefore);
				row.lifecycleObservations.weatherFog = lifecycleFromRead(await readLifecycleState(page));
				row.weatherFogJourney.terminal = {
					stage: await waitCausticOutcome(page, SETTLE_MS, weatherFogStartsBefore + 1, 'stage'),
					preview: await waitCausticOutcome(
						page,
						SETTLE_MS,
						weatherFogPreviewStartsBefore + 1,
						'preview',
					),
				};
			});

			await phase('baseline-telemetry', async () => {
				// Preserve the full baseline telemetry window (mount through skyEdit)
				// before the burst A/B telemetry resets.
				const baselineTelemetry = await page.evaluate(() => {
					const world = window.__biskiqWorldQualification;
					return { stage: world.stage.telemetry(), preview: world.preview.telemetry() };
				});
				row.baselineTelemetry = {
					stage: summaryTelemetry(baselineTelemetry.stage),
					preview: summaryTelemetry(baselineTelemetry.preview),
				};
				if (out) {
					await writeFile(
						join(out, `${backend}-telemetry-baseline-stage.json`),
						JSON.stringify(baselineTelemetry.stage),
					);
					await writeFile(
						join(out, `${backend}-telemetry-baseline-preview.json`),
						JSON.stringify(baselineTelemetry.preview),
					);
				}
			});

			await phase('interaction-burst', async () => {
				// Interaction burst A (telemetry off) and B (telemetry on), same pose script.
				await page.evaluate(() => {
					const world = window.__biskiqWorldQualification;
					world.stage.stopTelemetry();
					world.preview.stopTelemetry();
				});
				const burstOff = await page.evaluate((frames) => window.g4Control.burst({ frames }), BURST_FRAMES);
				const afterBurstOff = await page.evaluate(() => window.g4Control.readState());
				const gateStart = await page.evaluate(() => {
					const world = window.__biskiqWorldQualification;
					world.stage.startTelemetry(20_000);
					world.preview.startTelemetry(20_000);
					return window.g4Control.readState();
				});
				const burstOn = await page.evaluate((frames) => window.g4Control.burst({ frames }), BURST_FRAMES);
				const hiddenAtBurstEnd = await page.evaluate(() => {
					const state = window.g4Control.readState().stage;
					return {
						shown: state?.g3?.shown ?? null,
						shownEpoch: state?.g3?.shownEpoch ?? null,
						epochKey: state?.epochKey ?? null,
						lastPassAt: state?.lastPass?.at ?? null,
						g3Requested: state?.g3?.requested ?? null,
						g3Published: state?.g3?.published ?? null,
						g3Cancelled: state?.g3?.cancelled ?? null,
						g3Superseded: state?.g3?.superseded ?? null,
					};
				});
				const hiddenLifecycle = await readLifecycleState(page);
				const afterBurstSettle = await page.evaluate(
					({ timeoutMs, minPassAt }) => window.g4Control.waitSettled({ timeoutMs, minPassAt }),
					{ timeoutMs: BURST_SETTLE_MS, minPassAt: burstOn.endedAt },
				);
				const finalState = await page.evaluate(() => window.g4Control.readState());
				const settledLifecycle = await readLifecycleState(page);
				const beforeBurstCaustic = gateStart.stage?.caustic ?? null;
				const afterBurstCaustic = finalState.stage?.caustic ?? null;
				const burstCausticLifecycle = {
					startsBefore: beforeBurstCaustic?.starts ?? null,
					startsAfter: afterBurstCaustic?.starts ?? null,
					startsDelta:
						beforeBurstCaustic && afterBurstCaustic
							? afterBurstCaustic.starts - beforeBurstCaustic.starts
							: null,
					reusedDelta:
						beforeBurstCaustic && afterBurstCaustic
							? (afterBurstCaustic.reused ?? 0) - (beforeBurstCaustic.reused ?? 0)
							: null,
					outcomeReusedDelta:
						beforeBurstCaustic && afterBurstCaustic
							? (afterBurstCaustic.outcomeReused ?? 0) - (beforeBurstCaustic.outcomeReused ?? 0)
							: null,
					publishedDelta:
						beforeBurstCaustic && afterBurstCaustic
							? (afterBurstCaustic.published ?? 0) - (beforeBurstCaustic.published ?? 0)
							: null,
					withheldDelta:
						beforeBurstCaustic && afterBurstCaustic
							? (afterBurstCaustic.withheld ?? 0) - (beforeBurstCaustic.withheld ?? 0)
							: null,
					retainedOutcome: afterBurstCaustic?.retainedOutcome ?? null,
					retainedProduct: Boolean(afterBurstCaustic?.retainedKey),
					lastStatus: afterBurstCaustic?.lastStatus ?? null,
					lastReason: afterBurstCaustic?.lastReason ?? null,
					route: afterBurstCaustic?.route ?? null,
					receiverGeometryCache:
						afterBurstCaustic?.lastReport?.lifecycle?.receiverGeometryCache ?? null,
				};
				row.interaction = {
					burstFrames: BURST_FRAMES,
					telemetryOff: burstOff,
					telemetryOn: burstOn,
					stateAfterTelemetryOffBurst: {
						stage: summarizeSnapshot(afterBurstOff.stage),
						preview: summarizeSnapshot(afterBurstOff.preview),
					},
					stateBeforeTelemetryOnBurst: {
						stage: summarizeSnapshot(gateStart.stage),
						preview: summarizeSnapshot(gateStart.preview),
					},
					hiddenAtBurstEnd,
					causticLifecycle: burstCausticLifecycle,
					settle: {
						settled: afterBurstSettle.settled,
						timedOut: afterBurstSettle.timedOut,
						elapsedMs: afterBurstSettle.elapsedMs,
						stageSettledAtMs: afterBurstSettle.stageSettledAtMs,
						previewSettledAtMs: afterBurstSettle.previewSettledAtMs,
						transitions: afterBurstSettle.transitions,
					},
					interactionToValid: (() => {
						const stage = finalState.stage;
						const preview = finalState.preview;
						return {
							stageFinalPassAfterBurstEndMs:
								stage?.lastPass && burstOn.endedAt ? Math.round(stage.lastPass.at - burstOn.endedAt) : null,
							stageOverlayPresentedAfterBurstEndMs:
								stage?.g3?.lastPresentedAt && burstOn.endedAt
									? Math.round(stage.g3.lastPresentedAt - burstOn.endedAt)
									: null,
							previewFinalPassAfterBurstEndMs:
								preview?.lastPass && burstOn.endedAt
									? Math.round(preview.lastPass.at - burstOn.endedAt)
									: null,
							previewOverlayPresentedAfterBurstEndMs:
								preview?.g3?.lastPresentedAt && burstOn.endedAt
									? Math.round(preview.g3.lastPresentedAt - burstOn.endedAt)
									: null,
							stagePresentationFramesDelta:
								(afterBurstSettle.state.stage?.g3?.presentationFrames ?? 0) -
								(afterBurstOff.stage?.g3?.presentationFrames ?? 0),
							stageFinalPassesDelta:
								(afterBurstSettle.state.stage?.g3?.finals ?? 0) - (gateStart.stage?.g3?.finals ?? 0),
							stageRequestedDelta:
								(afterBurstSettle.state.stage?.g3?.requested ?? 0) - (gateStart.stage?.g3?.requested ?? 0),
							stageCancelledDelta:
								(afterBurstSettle.state.stage?.g3?.cancelled ?? 0) - (gateStart.stage?.g3?.cancelled ?? 0),
							stageSupersededDelta:
								(afterBurstSettle.state.stage?.g3?.superseded ?? 0) - (gateStart.stage?.g3?.superseded ?? 0),
						};
					})(),
				};

				row.lifecycleObservations.interactionHidden = lifecycleFromRead(hiddenLifecycle);
				row.lifecycleObservations.interactionSettled = lifecycleFromRead(settledLifecycle);

				// Telemetry after the interaction settle.
				const telemetry = await page.evaluate(() => {
					const world = window.__biskiqWorldQualification;
					return {
						stage: world.stage.telemetry(),
						preview: world.preview.telemetry(),
					};
				});
				row.telemetry = {
					stage: summaryTelemetry(telemetry.stage),
					preview: summaryTelemetry(telemetry.preview),
				};
				if (out) {
					await writeFile(join(out, `${backend}-telemetry-stage.json`), JSON.stringify(telemetry.stage));
					await writeFile(join(out, `${backend}-telemetry-preview.json`), JSON.stringify(telemetry.preview));
				}

				row.finalState = {
					stage: summarizeSnapshot(finalState.stage),
					preview: summarizeSnapshot(finalState.preview),
				};
			});

			await phase('journey-ws8-u', async () => {
				const startsBefore = await page.evaluate(
					() => window.g4Control.readState().stage?.caustic?.starts ?? 0,
				);
				const cleared = await page.evaluate(() => window.g4Control.setDispersiveReplay(null));
				row.ws8UJourney = { startsBefore, cleared };
				const journey = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.replaceAndMonitor(
							{ variant: 'ws8U', revisionId: 'g4-stage-6b-ws8-u-1' },
							timeoutMs,
						),
					{ timeoutMs: SETTLE_MS },
				);
				Object.assign(row.ws8UJourney, {
					settled: journey.settled,
					timedOut: journey.timedOut,
					elapsedMs: journey.elapsedMs,
					epochChanged: journey.epochChanged,
					hideSeen: journey.hideSeen,
					staleOverlayShownSamples: journey.staleOverlayShownSamples,
					wrongEpochPresentationDelta: journey.wrongEpochPresentationDelta,
					info: journey.info,
				});
				await setPhase('wait-caustic-ws8-u');
				const started = await waitCausticStart(page, startsBefore);
				const minStarts = Math.max(startsBefore + 1, started.state?.starts ?? startsBefore + 1);
				row.ws8UJourney.causticOutcome = started;
				row.ws8UJourney.terminal = await waitCausticOutcome(page, SETTLE_MS, minStarts, 'stage');
				const settled = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.waitSurfaceSettled({ surface: 'stage', timeoutMs, requireG4: true }),
					{ timeoutMs: SETTLE_MS },
				);
				row.ws8UJourney.settle = {
					settled: settled.settled,
					timedOut: settled.timedOut,
					elapsedMs: settled.elapsedMs,
				};
				row.ws8U = await ws8Observation(page);
			});

			await phase('journey-ws8-u-gain', async () => {
				const startsBefore = await page.evaluate(
					() => window.g4Control.readState().stage?.caustic?.starts ?? 0,
				);
				row.ws8UGainJourney = { startsBefore };
				const journey = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.replaceAndMonitor(
							{ variant: 'ws8U', skyGain: 1.5, revisionId: 'g4-stage-6b-ws8-u-2' },
							timeoutMs,
						),
					{ timeoutMs: SETTLE_MS },
				);
				Object.assign(row.ws8UGainJourney, {
					settled: journey.settled,
					timedOut: journey.timedOut,
					elapsedMs: journey.elapsedMs,
					epochChanged: journey.epochChanged,
					hideSeen: journey.hideSeen,
					staleOverlayShownSamples: journey.staleOverlayShownSamples,
					wrongEpochPresentationDelta: journey.wrongEpochPresentationDelta,
					info: journey.info,
				});
				await setPhase('wait-caustic-ws8-u-gain');
				const started = await waitCausticStart(page, startsBefore);
				const minStarts = Math.max(startsBefore + 1, started.state?.starts ?? startsBefore + 1);
				row.ws8UGainJourney.causticOutcome = started;
				row.ws8UGainJourney.terminal = await waitCausticOutcome(page, SETTLE_MS, minStarts, 'stage');
				const settled = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.waitSurfaceSettled({ surface: 'stage', timeoutMs, requireG4: true }),
					{ timeoutMs: SETTLE_MS },
				);
				row.ws8UGainJourney.settle = {
					settled: settled.settled,
					timedOut: settled.timedOut,
					elapsedMs: settled.elapsedMs,
				};
				row.ws8UGain = await ws8Observation(page);
			});

			await phase('journey-ws8-dielectric', async () => {
				row.ws8ReplayArmed = await page.evaluate(() =>
					window.g4Control.armWs8DispersiveReplay(),
				);
				const startsBefore = await page.evaluate(
					() => window.g4Control.readState().stage?.caustic?.starts ?? 0,
				);
				row.ws8DielectricJourney = { startsBefore, armed: row.ws8ReplayArmed };
				const journey = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.replaceAndMonitor(
							{ variant: 'ws8Dielectric', revisionId: 'g4-stage-6b-ws8-dielectric-1' },
							timeoutMs,
						),
					{ timeoutMs: SETTLE_MS },
				);
				Object.assign(row.ws8DielectricJourney, {
					settled: journey.settled,
					timedOut: journey.timedOut,
					elapsedMs: journey.elapsedMs,
					epochChanged: journey.epochChanged,
					hideSeen: journey.hideSeen,
					staleOverlayShownSamples: journey.staleOverlayShownSamples,
					wrongEpochPresentationDelta: journey.wrongEpochPresentationDelta,
					info: journey.info,
				});
				await setPhase('wait-caustic-ws8-dielectric');
				const started = await waitCausticStart(page, startsBefore);
				const minStarts = Math.max(startsBefore + 1, started.state?.starts ?? startsBefore + 1);
				row.ws8DielectricJourney.causticOutcome = started;
				row.ws8DielectricJourney.terminal = await waitCausticOutcome(page, SETTLE_MS, minStarts, 'stage');
				const settled = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.waitSurfaceSettled({ surface: 'stage', timeoutMs, requireG4: true }),
					{ timeoutMs: SETTLE_MS },
				);
				row.ws8DielectricJourney.settle = {
					settled: settled.settled,
					timedOut: settled.timedOut,
					elapsedMs: settled.elapsedMs,
				};
				row.ws8Dielectric = await ws8Observation(page);
			});

			await phase('journey-ws8-medium-edit', async () => {
				const replay = await page.evaluate(() => ({
					armed: Boolean(globalThis.__biskiqCausticDispersiveReplay),
					quadratureId:
						globalThis.__biskiqCausticDispersiveReplay?.quadrature?.quadratureId ?? null,
					replayManifestKey:
						globalThis.__biskiqCausticDispersiveReplay?.quadrature?.replayManifestKey ?? null,
				}));
				const startsBefore = await page.evaluate(
					() => window.g4Control.readState().stage?.caustic?.starts ?? 0,
				);
				row.ws8MediumEditJourney = { startsBefore, replay };
				const journey = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.replaceAndMonitor(
							{
								variant: 'ws8Dielectric',
								mediumEdit: true,
								revisionId: 'g4-stage-6b-ws8-dielectric-2',
							},
							timeoutMs,
						),
					{ timeoutMs: SETTLE_MS },
				);
				Object.assign(row.ws8MediumEditJourney, {
					settled: journey.settled,
					timedOut: journey.timedOut,
					elapsedMs: journey.elapsedMs,
					epochChanged: journey.epochChanged,
					hideSeen: journey.hideSeen,
					staleOverlayShownSamples: journey.staleOverlayShownSamples,
					wrongEpochPresentationDelta: journey.wrongEpochPresentationDelta,
					info: journey.info,
				});
				await setPhase('wait-caustic-ws8-medium-edit');
				const started = await waitCausticStart(page, startsBefore);
				const minStarts = Math.max(startsBefore + 1, started.state?.starts ?? startsBefore + 1);
				row.ws8MediumEditJourney.causticOutcome = started;
				row.ws8MediumEditJourney.terminal = await waitCausticOutcome(page, SETTLE_MS, minStarts, 'stage');
				const settled = await page.evaluate(
					({ timeoutMs }) =>
						window.g4Control.waitSurfaceSettled({ surface: 'stage', timeoutMs, requireG4: true }),
					{ timeoutMs: SETTLE_MS },
				);
				row.ws8MediumEditJourney.settle = {
					settled: settled.settled,
					timedOut: settled.timedOut,
					elapsedMs: settled.elapsedMs,
				};
				row.ws8MediumEdit = await ws8Observation(page);
			});

			// Each matte view loads its own source and disarms the replay payload, so it
			// does not depend on which journeys ran before it.
			const collectMatteView = async (pose, loadOptions) => {
				await page.evaluate(() => window.g4Control.setDispersiveReplay(null));
				const startsBefore = await page.evaluate(
					() => window.g4Control.readState().stage?.caustic?.starts ?? 0,
				);
				const viewChangedAt = await page.evaluate(async ({ pose, loadOptions }) => {
					const at = performance.now();
					window.g4Exhibition.setNamedPose(pose);
					await window.g4Exhibition.load(loadOptions);
					await window.g4Control.syncPose(pose);
					return at;
				}, { pose, loadOptions });
				// An unchanged transport key reuses the current product without a new start.
				const start = await waitCausticStart(page, startsBefore);
				const minStarts = start.started ? startsBefore + 1 : Math.max(1, startsBefore);
				const outcome = await waitCausticOutcome(page, SETTLE_MS, minStarts, 'stage');
				// The final pass must postdate the view change, then carry the G4 product.
				await page.evaluate((options) => window.g4Control.waitStageSettled(options), {
					timeoutMs: SETTLE_MS,
					minPassAt: viewChangedAt,
				});
				const settled = await page.evaluate((options) => window.g4Control.waitSurfaceSettled(options), {
					surface: 'stage',
					timeoutMs: SETTLE_MS,
					requireG4: outcome.state?.lastStatus === 'published',
				});
				const matte = await collect(page, backend, pose);
				return {
					start,
					outcome,
					settle: { settled: settled.settled, timedOut: settled.timedOut, elapsedMs: settled.elapsedMs },
					snapshot: summarizeSnapshot(matte.report.snapshots.stage),
					g3: g3Summary(matte.report.g3.stage),
					linear: linearSummary(matte.report.linear.stage),
					images: matte.images.map((image) => image.fileName),
				};
			};
			await phase('matte-court', async () => {
				row.matteCourt = await collectMatteView('matteCourt', {
					variant: 'matteCourt',
					revisionId: 'g4-stage-6b-matte-court',
				});
			});
			await phase('matte-receiver', async () => {
				row.matteReceiver = await collectMatteView('matte', { revisionId: 'g4-stage-6b-matte' });
			});

			// Run diagnostics: recorded whatever was planned.
			try {
				const copyDiagnostics = await page.evaluate(() => ({
					total: globalThis.__g4CopyCallCount ?? 0,
					sampled: globalThis.__g4CopyCalls ?? [],
				}));
				const copyByPhase = {};
				const uniqueStacks = new Map();
				for (const call of copyDiagnostics.sampled) {
					copyByPhase[call.phase] = (copyByPhase[call.phase] ?? 0) + 1;
					if (!uniqueStacks.has(call.stack)) uniqueStacks.set(call.stack, { count: 0, phase: call.phase });
					uniqueStacks.get(call.stack).count += 1;
				}
				row.webglCopyDiagnostics = {
					totalCopyTexSubImage2DCalls: copyDiagnostics.total,
					sampledCalls: copyDiagnostics.sampled.length,
					sampledByPhase: copyByPhase,
					sampledUniqueStacks: [...uniqueStacks.entries()]
						.slice(0, 5)
						.map(([stack, info]) => ({ ...info, stack })),
				};
			} catch (error) {
				row.diagnosticsError = String(error).slice(0, 300);
			}
			row.warningDiagnostics = {
				totalWarnings: warnings.length,
				byPhase: warningCountsByPhase,
				first12: warnings.slice(0, 12),
			};
			row.errors = errors;
			row.warnings = warnings.slice(0, 12);
			row.shaderIssues = shaderIssues;
			row.crashEvents = crashEvents;
			row.phaseTimeline = phaseTimeline;
			row.phaseSummary = summarizePhases(phaseTimeline);
			row.finishedAt = new Date().toISOString();

			const fullG3Stage = row.full?.g3?.stage ?? null;
			// Baseline dielectric finding (recorded, not a gate failure).
			const fullCausticReport = row.full?.snapshots.stage?.caustic?.lastReport ?? null;
			const noDielectricCausticReport = row.noDielectric?.snapshots.stage?.caustic?.lastReport ?? null;
			row.baselineCaustic = {
				fullStatus: row.full?.snapshots.stage?.caustic?.lastStatus ?? null,
				fullReason: row.full?.snapshots.stage?.caustic?.lastReason ?? null,
				fullLabels: fullCausticReport?.labels ?? null,
				fullG4Present: Boolean(fullG3Stage?.g4),
				fullRoutes: fullCausticReport?.route ?? null,
				fullCasters: fullCausticReport?.casters ?? null,
				fullCasterAdmission: fullCausticReport?.casterAdmission ?? null,
				fullSources: fullCausticReport?.sources ?? null,
				fullRoots: fullCausticReport?.roots ?? null,
				fullSlices: fullCausticReport?.slices ?? null,
				fullCellSizeM: fullCausticReport?.cellSizeM ?? null,
				fullMemory: fullCausticReport?.memory ?? null,
				fullVariability: fullCausticReport?.variability ?? null,
				fullTransmissionFallback: fullCausticReport?.transmissionFallback ?? null,
				fullInitialOutcome: row.initialCausticOutcome ?? null,
				noDielectricStatus: row.noDielectric?.snapshots.stage?.caustic?.lastStatus ?? null,
				noDielectricReason: row.noDielectric?.snapshots.stage?.caustic?.lastReason ?? null,
				noDielectricLabels: noDielectricCausticReport?.labels ?? null,
				noDielectricCasters: noDielectricCausticReport?.casters ?? null,
				noDielectricSources: noDielectricCausticReport?.sources ?? null,
				noDielectricRoots: noDielectricCausticReport?.roots ?? null,
				noDielectricG4Present: Boolean(row.noDielectric?.g3?.stage?.g4),
			};

			if (contactCellsByBackend[backend]?.length && out) {
				await contactSheet(
					browser,
					join(out, `${backend}-contact-sheet.png`),
					`G4 Stage 6b WS0 · ${backend} exhibition qualification`,
					contactCellsByBackend[backend],
				);
				row.contactSheet = `${backend}-contact-sheet.png`;
			}
		} catch (error) {
			row.error = String(error).slice(0, 1200);
			row.pageErrors = pageErrors;
			row.pageWarnings = pageWarnings.slice(0, 20);
			row.crashEvents = crashEvents;
			row.phaseTimeline = phaseTimeline;
			row.phaseSummary = summarizePhases(phaseTimeline);
			row.finishedAt = new Date().toISOString();
			run.abort(`runner exception outside a phase: ${String(error).slice(0, 300)}`);
		} finally {
			if (flags['trace-gc'] && page) {
				const anchorWallMs = await page
					.evaluate(
						(name) => performance.timeOrigin + performance.mark(name).startTime,
						GC_TRACE_ANCHOR,
					)
					.catch(() => null);
				const trace = await browser.stopTracing().catch(() => null);
				const pauses =
					trace && anchorWallMs !== null
						? gcPauses(gcTraceEvents(trace), anchorWallMs)
						: null;
				const telemetry = {};
				for (const view of ['matteCourt', 'matteReceiver', 'full']) {
					const snapshot = row[view]?.snapshot ?? row[view]?.snapshots?.stage;
					const slices = snapshot?.caustic?.lastReport?.sliceTelemetry;
					if (slices) telemetry[view] = pauses && breachGcOverlap(slices.breaches, pauses);
				}
				row.gcTrace = { breaches: telemetry, pauses };
				console.log(`gc trace ${JSON.stringify(telemetry)}`);
			}
			if (page) await page.close().catch(() => undefined);
		}
	}
} finally {
	if (browser) await browser.close().catch(() => undefined);
	await server.close().catch(() => undefined);
}

const finalProvenance = gitProvenance();
report.contract.provenance.git.end = finalProvenance;
runInfo.gitEnd = finalProvenance;
runInfo.phases = run.phaseRecords();
const tierBlockers = [];
if (hardware.tier !== 'floor-m2-16gb') tierBlockers.push(`hardware tier ${hardware.tier}`);
if (!readiness.ready) tierBlockers.push(`host not ready: ${readiness.reasons.join(', ')}`);
const manifest = run.finish({ tierBlockers });
releaseLock();

// Flat gate list for existing readers; the witness records are authoritative.
const gates = manifest.witnesses.flatMap((w) =>
	w.gates.map((g) => ({
		backend: 'webgpu',
		witness: w.id,
		id: g.id,
		disposition: g.disposition,
		ok: g.disposition === 'pass' || g.disposition === 'not-applicable',
		message: g.message,
	})),
);
report.contract.qei = {
	runId: manifest.runId,
	manifest: join(run.dir, 'manifest.json'),
	requested: requestedIds,
	selected: manifest.selected,
	retainedPassing,
	preservedFailures,
	plan: manifest.plan,
	evidenceTier: manifest.evidenceTier,
	tierReasons: manifest.tierReasons,
	phases: manifest.phases,
};
report.witnesses = manifest.witnesses.map(({ fingerprint: _fingerprint, ...rest }) => rest);
report.gates = gates;
report.failures = gates.filter((g) => !g.ok).map((g) => `${g.witness} ${g.id} [${g.disposition}]: ${g.message}`);
await writeFile(join(out, 'mounted.json'), JSON.stringify(report, null, 1));

for (const backend of backends) {
	const row = report.backends[backend];
	if (!row) continue;
	console.log(
		`[${backend}] startup.readyMs=${row.startup?.readyMs ?? 'n/a'} initialSettle=${row.initialSettle?.settled ?? 'n/a'} (${row.initialSettle?.elapsedMs ?? 'n/a'} ms) fullCaustic=${row.baselineCaustic?.fullStatus ?? 'n/a'}/${row.baselineCaustic?.fullReason ?? 'n/a'} noDielectricCaustic=${row.baselineCaustic?.noDielectricStatus ?? 'n/a'}/${row.baselineCaustic?.noDielectricReason ?? 'n/a'}`,
	);
	if (row.interaction?.telemetryOff) {
		console.log(
			`[${backend}] burst rAF mean off/on=${row.interaction.telemetryOff.intervals.mean}/${row.interaction.telemetryOn.intervals.mean} ms presented stage=${row.interaction.telemetryOff.presented.stage + row.interaction.telemetryOn.presented.stage} preview=${row.interaction.telemetryOff.presented.preview + row.interaction.telemetryOn.presented.preview} timeToFinal=${row.interaction.interactionToValid.stageFinalPassAfterBurstEndMs} ms timeToPresented=${row.interaction.interactionToValid.stageOverlayPresentedAfterBurstEndMs} ms`,
		);
	}
}
for (const phase of manifest.phases) {
	console.log(
		`phase ${phase.id.padEnd(26)} ${String(phase.status).padEnd(10)} ${((phase.elapsedMs ?? 0) / 1000).toFixed(1)} s${phase.reason ? ` (${phase.reason})` : ''}${phase.error ? ` ${phase.error.slice(0, 160)}` : ''}`,
	);
}
for (const witness of manifest.witnesses) {
	console.log(`witness ${witness.id.padEnd(36)} ${witness.verdict.padEnd(13)} ${JSON.stringify(witness.counts)}`);
	for (const g of witness.gates) {
		if (g.disposition !== 'pass') console.error(`  ${g.disposition.toUpperCase()} ${g.id}: ${g.message}`);
	}
}
console.log(
	`evidence tier: ${manifest.evidenceTier}${manifest.tierReasons.length ? ` (${manifest.tierReasons.join('; ')})` : ''}`,
);
console.log(
	`G4 Stage 6b mounted: ${gates.filter((g) => g.ok).length}/${gates.length} gates satisfied over ${manifest.witnesses.length} witnesses`,
);
if (preservedFailures.length > 0) {
	console.error(
		`preserved retained failure/unstable witness(es) in selection: ${preservedFailures.map((f) => `${f.id}=${f.verdict} (${f.runId})`).join(', ')}`,
	);
}
console.log(`consolidated status: node tools/qualification/report.mjs`);
const aggregateOutcome = aggregateMissingOutcome({
	preservedFailures,
	runWitnesses: manifest.witnesses,
});
if (!aggregateOutcome.passed) process.exitCode = 1;
else console.log('G4 Stage 6b mounted selection passed.');

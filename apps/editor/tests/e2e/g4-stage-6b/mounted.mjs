/**
 * G4 Stage 6b WS0 · production qualification runner (WebGPU only).
 *
 * Usage (repo root):
 *   node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs [outDir] [webgpu]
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
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { release as osRelease } from 'node:os';
import { join, resolve } from 'node:path';

const editorDir = resolve(import.meta.dirname, '../../..');
const repoDir = resolve(import.meta.dirname, '../../../..');
const FLOOR_MEM_BYTES = 17_179_869_184;
const FLOOR_MODELS = new Set(['Mac14,2', 'Mac14,7', 'Mac14,15']);
const outArg = process.argv[2];
const out = outArg ? resolve(outArg) : null;
const requested = process.argv.slice(3);
const unsupported = requested.filter((backend) => backend !== 'webgpu');
if (unsupported.length > 0) {
	console.error(
		`G4 Stage 6b qualification requires WebGPU (webgpu-required); unsupported backend: ${unsupported.join(', ')}`,
	);
	process.exit(2);
}
const backends = ['webgpu'];
const SETTLE_MS = Math.max(30_000, Number(process.env.G4_6B_SETTLE_MS ?? 1_200_000));
const BURST_SETTLE_MS = Math.max(
	30_000,
	Number(process.env.G4_6B_BURST_SETTLE_MS ?? SETTLE_MS),
);
const BURST_FRAMES = Math.max(2, Math.floor(Number(process.env.G4_6B_BURST_FRAMES ?? 90)));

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

if (out) await mkdir(out, { recursive: true });

const RECEIVERS = [
	{ name: 'west floor by north window', position: [2.3, 0.02, 1.7], normal: [0, 1, 0] },
	{ name: 'west floor in front of mirror sphere', position: [2.9, 0.02, 3.6], normal: [0, 1, 0] },
	{ name: 'centre floor in front of glass orb', position: [6.9, 0.02, 5.9], normal: [0, 1, 0] },
	{ name: 'centre floor by south window', position: [7.0, 0.02, 8.0], normal: [0, 1, 0] },
	{ name: 'east floor by east window', position: [12.6, 0.02, 4.4], normal: [0, 1, 0] },
	{ name: 'east floor in front of glass block', position: [11.4, 0.02, 5.6], normal: [0, 1, 0] },
	{ name: 'west interior wall', position: [0.13, 1.5, 4.5], normal: [1, 0, 0] },
];

const server = await createServer({
	root: editorDir,
	configFile: join(editorDir, 'tests/e2e/g4-stage-6b/vite.config.ts'),
	// The qualification page must not reload mid-run. Other processes in the
	// workspace can regenerate `.svelte-kit`; HMR and FS watching are off.
	server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
	logLevel: 'error',
});

const failures = [];
const report = {
	contract: {
		generatedAt: new Date().toISOString(),
		stage: '6b',
		workstream: 'WS0',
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

const gates = [];
function gate(backend, ok, message) {
	gates.push({ backend, ok: Boolean(ok), message });
	if (!ok) failures.push(`${backend}: ${message}`);
}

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
		lastReport: report
			? {
					route: report.route ?? null,
					lifecycle: report.lifecycle ?? null,
					casters: report.casters ?? null,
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
 * overlay. A G4 publication hides and reschedules the Stage overlay; Preview
 * is not given a minimum pass time because a withheld Preview G4 leaves its
 * existing pass valid.
 */
async function waitPostG4Settle(page, timeoutMs) {
	const stageMinPassAt = await page.evaluate(() => performance.now());
	return page.evaluate(
		({ timeoutMs: limit, stageMinPassAt: minAt }) =>
			window.g4Control.waitPostG4Settled({ timeoutMs: limit, stageMinPassAt: minAt }),
		{ timeoutMs, stageMinPassAt },
	);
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
		};
	});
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
				if (message.type() === 'error') errors.push(text.slice(0, 600));
				if (message.type() === 'warning') {
					warnings.push(text.slice(0, 400));
					warningCountsByPhase[warningPhase] = (warningCountsByPhase[warningPhase] ?? 0) + 1;
				}
				if (/wgsl|glsl|shader|compile error|pipeline/i.test(text) && message.type() !== 'debug') {
					shaderIssues.push(text.slice(0, 400));
				}
			});

			const bootStarted = Date.now();
			await page.goto(`${baseUrl}tests/e2e/g4-stage-6b/mounted.html?backend=${backend}`);
			await setPhase('boot');
			await waitForFunction(
				page,
				() =>
					typeof window.g4Exhibition?.load === 'function' &&
					typeof window.g4Control?.readState === 'function',
				null,
				60_000,
				'mounted harness export',
			);
			const requestedGpuPresent = await page.evaluate(() => window.g4RequestedGpuPresent);
			await setPhase('load');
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
			await setPhase('initial-settle');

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

			// Wait for the G4-on caustic job to reach a terminal outcome before
			// capturing the baseline full scene or toggling the gate off.
			await setPhase('wait-caustic-full');
			row.initialCausticOutcome = await waitCausticOutcome(page, SETTLE_MS, 1);
			row.initialPreviewCausticOutcome = await waitCausticOutcome(page, SETTLE_MS, 1, 'preview');
			await setPhase('settle-post-g4-full');
			row.initialPostG4Settle = summarizeSettle(await waitPostG4Settle(page, SETTLE_MS));

			await setPhase('collect-full');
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
			row.identity = backendIdentity(full.report.hosts, backend, requestedGpuPresent);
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

			// Mounted negative control: with both full-scene overlays visible,
			// inject a stale bound-epoch marker into the next real overlay draw.
			// The draw-time probe must catch it on that first affected draw, hide
			// the overlay fail-closed, and then restore the probe wrong-epoch
			// record so later production-path counters stay clean. The next
			// accepted-source change recovers the overlays normally.
			await setPhase('mounted-epoch-fault');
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

			// G4 ON/OFF toggle on the full (dielectric-withheld) scene, with matched captures.
			await setPhase('caustic-toggle-full');
			row.fullCausticToggle = {
				off: await page.evaluate((timeoutMs) => window.g4Control.toggleCausticAndObserve(false, timeoutMs), SETTLE_MS),
			};
			row.fullCausticToggle.off = {
				...row.fullCausticToggle.off,
				snapshot: summarizeSnapshot(row.fullCausticToggle.off.snapshot),
			};
			await setPhase('collect-g4off');
			const g4off = await collect(page, backend, 'g4off');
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
			row.g4Matched = { off: matchedSummary(g4off), on: matchedSummary(g4on) };
			for (const image of [...g4off.images, ...g4on.images]) {
				if (!/^(g4off|g4on)-stage-graded$/.test(image.key) && !/^(g4off|g4on)-stage-g3-radiance$/.test(image.key)) continue;
				contactCellsByBackend[backend] ??= [];
				contactCellsByBackend[backend].push([
					image.buffer,
					`${backend} · ${image.key}`,
					'Matched G4 off/on readback',
				]);
			}

			// Matched control and epoch change: replace the accepted source with noDielectric.
			await setPhase('journey-noDielectric');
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

			// Accepted-source sky edit: second epoch-change journey and visual witness.
			await setPhase('journey-skyEdit');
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

			// Accepted sky-gain source change journey.
			await setPhase('journey-skyGain');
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

			// Accepted weather/fog source change journey.
			await setPhase('journey-weatherFog');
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

			// Interaction burst A (telemetry off) and B (telemetry on), same pose script.
			await setPhase('interaction-burst');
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

			// ---------- Gates ----------
			const identity = row.identity;
			for (const surface of ['stage', 'preview']) {
				const read = identity[surface];
				gate(backend, read.backend === 'webgpu', `${surface} reported backend ${read.backend} is webgpu`);
				gate(
					backend,
					read.observedBackend === 'webgpu' && read.backendMatches === true,
					`${surface} observed backend ${read.observedBackend} matches reported (${read.backendMatches})`,
				);
				gate(
					backend,
					read.rendererBackendFlag === true,
					`${surface} renderer backend flag ${read.rendererBackendFlag} is a WebGPU backend`,
				);
				gate(
					backend,
					/webgpu/i.test(String(read.backendClass)),
					`${surface} backend class ${read.backendClass} is WebGPU`,
				);
				gate(backend, read.hostPhase === 'ready', `${surface} CanvasHost phase is ready (${read.hostPhase})`);
				gate(
					backend,
					read.canvas?.width === 960 && read.canvas?.height === 600,
					`${surface} drawing buffer is 960x600 (${read.canvas?.width}x${read.canvas?.height})`,
				);
				gate(backend, read.navigatorGpu === true, `${surface} navigator.gpu is available`);
				gate(backend, Boolean(read.webgpuAdapter), `${surface} reports a WebGPU adapter`);
			}
			gate(backend, requestedGpuPresent === true, 'navigator.gpu was available before boot');

			// Bindings, info and matched cameras.
			const info = full.report.info;
			gate(backend, info.geometry?.rooms === 3, `exhibition has 3 rooms (${info.geometry?.rooms})`);
			gate(backend, info.entityIds?.includes('exhibit-glass-orb'), 'full scene includes the optical glass orb');
			gate(backend, info.entityIds?.includes('exhibit-mirror-sphere'), 'full scene includes the polished mirror sphere');
			for (const surface of ['stage', 'preview']) {
				const probe = row.cameraProjection?.[surface];
				gate(
					backend,
					probe?.behind?.inFront === false && probe?.behind?.inside === false,
					`${surface} projection rejects a point behind the camera (inFront ${probe?.behind?.inFront}, inside ${probe?.behind?.inside})`,
				);
				gate(
					backend,
					probe?.front?.inFront === true && probe?.front?.inside === true,
					`${surface} projection accepts a point in front of the camera (inFront ${probe?.front?.inFront}, inside ${probe?.front?.inside})`,
				);
			}
			const views = full.report.views;
			const viewClose = (a, b, tolerance = 0.02) =>
				Array.isArray(a) && Array.isArray(b) && a.length === 3 && b.length === 3 &&
				Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tolerance;
			gate(backend, viewClose(views.stage?.position, info.pose?.eye), 'Stage camera matches the ViewportEvaluation eye');
			gate(backend, viewClose(views.preview?.position, views.stage?.position, 0.005), 'Preview camera matches the Stage camera position');
			const dot =
				views.preview?.direction && views.stage?.direction
					? views.preview.direction.reduce((sum, value, index) => sum + value * views.stage.direction[index], 0)
					: 0;
			gate(backend, dot > 0.9999, `Preview camera direction matches Stage (dot ${dot.toFixed(5)})`);
			gate(backend, views.preview?.fov === views.stage?.fov, `Preview fov ${views.preview?.fov} matches Stage fov ${views.stage?.fov}`);
			const projectionDiff = (() => {
				const a = views.stage?.projection;
				const b = views.preview?.projection;
				if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 16 || b.length !== 16) return null;
				let max = 0;
				for (let i = 0; i < 16; i += 1) max = Math.max(max, Math.abs(a[i] - b[i]));
				return max;
			})();
			gate(
				backend,
				typeof projectionDiff === 'number' && projectionDiff <= 1e-6,
				`Preview projection matches the Stage evaluated projection (max abs diff ${projectionDiff})`,
			);
				const genStage = full.report.hosts.stage.generation;
				const genPreview = full.report.hosts.preview.generation;
				gate(
					backend,
					Number.isInteger(genStage) && genStage >= 0 && full.report.hosts.stage.host.generation === genStage &&
						Number.isInteger(genPreview) && genPreview >= 0 && full.report.hosts.preview.host.generation === genPreview,
					`both surfaces report a consistent renderer generation (Stage ${genStage}, Preview ${genPreview})`,
				);

			// Initial settle and G3 pass readbacks.
			const fullG3Stage = row.full.g3.stage;
			const fullG3Preview = row.full.g3.preview;
			for (const [surface, g3, snap] of [
				['stage', fullG3Stage, full.report.snapshots.stage],
				['preview', fullG3Preview, full.report.snapshots.preview],
			]) {
				gate(backend, initial.settled, `initial D1/G3 settle completed for both surfaces (${surface} checked)`);
				gate(backend, g3?.available === true, `${surface} G3 pass readback is available`);
				if (g3?.available) {
					gate(backend, g3.final === true, `${surface} G3 pass is final`);
					gate(backend, g3.epochCurrent === true, `${surface} G3 pass is in the current epoch`);
					gate(backend, g3.finite === true, `${surface} G3 radiance is finite`);
					gate(backend, g3.radianceStats?.meanLuminance > 0, `${surface} G3 radiance is non-zero (${g3.radianceStats?.meanLuminance})`);
					gate(backend, g3.owned > 0, `${surface} G3 pass owns pixels (${g3.owned})`);
					if (g3.g4) {
						gate(
							backend,
							g3.g4.recomputedMaxAdditiveError <= g3.g4.additiveTolerance,
							`${surface} G4 additive decomposition holds (${g3.g4.recomputedMaxAdditiveError} <= ${g3.g4.additiveTolerance})`,
						);
					}
				}
				gate(backend, snap?.g3?.wrongEpochPresentations === 0, `${surface} made zero wrong-epoch presentations`);
				gate(backend, snap?.g3?.shown === true, `${surface} G3 overlay is shown after settle`);
				gate(backend, full.report.linear[surface]?.ok === true, `${surface} linear float capture succeeded`);
				const lin = row.full.linear[surface];
				gate(backend, lin?.finite === true, `${surface} linear capture is finite`);
				gate(backend, lin?.nonZeroPixels > 0, `${surface} linear capture has non-zero pixels (${lin?.nonZeroPixels})`);
				gate(backend, lin?.meanLuminance > 0, `${surface} linear mean luminance is positive`);
				const inside = (lin?.points ?? []).filter((point) => Array.isArray(point.linear));
				gate(backend, inside.length >= 3, `${surface} linear capture samples at least 3 receivers inside the view (${inside.length})`);
				gate(
					backend,
					inside.every((point) => point.linear.every((value) => Number.isFinite(value))),
					`${surface} linear point samples are finite`,
				);
				const d1 = row.full.illumination[surface];
				gate(backend, Boolean(d1?.field), `${surface} D1 illumination field is present`);
				if (d1?.field) {
					gate(
						backend,
						Object.values(d1.totals ?? {}).some((sum) => sum > 0),
						`${surface} D1 illumination terms are non-zero`,
					);
					gate(
						backend,
						Array.isArray(d1.samples?.[0]?.sky) && Array.isArray(d1.samples?.[0]?.direct) && Array.isArray(d1.samples?.[0]?.firstDiffuse) && Array.isArray(d1.samples?.[0]?.higherDiffuse),
						`${surface} D1 per-term samples have sky/direct/firstDiffuse/higherDiffuse`,
					);
					gate(
						backend,
						Array.isArray(d1.samples?.[0]?.total) && d1.samples[0].total.every((value) => Number.isFinite(value)),
						`${surface} D1 receiver totals are finite`,
					);
				}
			}
			gate(
				backend,
				row.full.linear.stage?.points?.some((point) => point.linear?.some((v) => v > 0)) &&
					row.full.linear.preview?.points?.some((point) => point.linear?.some((v) => v > 0)),
				'Stage and Preview linear samples contain positive radiance at visible receivers',
			);

			// Baseline dielectric finding (recorded, not a gate failure).
			const fullCausticReport = row.full.snapshots.stage?.caustic?.lastReport ?? null;
			const noDielectricCausticReport = row.noDielectric.snapshots.stage?.caustic?.lastReport ?? null;
			row.baselineCaustic = {
				fullStatus: row.full.snapshots.stage?.caustic?.lastStatus ?? null,
				fullReason: row.full.snapshots.stage?.caustic?.lastReason ?? null,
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
				noDielectricStatus: row.noDielectric.snapshots.stage?.caustic?.lastStatus ?? null,
				noDielectricReason: row.noDielectric.snapshots.stage?.caustic?.lastReason ?? null,
				noDielectricLabels: noDielectricCausticReport?.labels ?? null,
				noDielectricCasters: noDielectricCausticReport?.casters ?? null,
				noDielectricSources: noDielectricCausticReport?.sources ?? null,
				noDielectricRoots: noDielectricCausticReport?.roots ?? null,
				noDielectricG4Present: Boolean(row.noDielectric.g3.stage?.g4),
			};

			// WebGPU G4 publication, labels, witness coverage, memory ceiling,
			// additive decomposition/channels, matched G4 ON/OFF and convergence.
			const fullStageCaustic = row.full.snapshots.stage?.caustic ?? null;
			const fullInitialOutcome = row.initialCausticOutcome ?? null;
			gate(
				backend,
				fullInitialOutcome?.settled === true && fullInitialOutcome?.timedOut === false,
				`full-scene initial G4 job reaches a terminal outcome (settled=${fullInitialOutcome?.settled}, timedOut=${fullInitialOutcome?.timedOut}, elapsed=${fullInitialOutcome?.elapsedMs} ms)`,
			);
			gate(
				backend,
				fullInitialOutcome?.state?.lastStatus === 'published' && fullInitialOutcome?.state?.running === false,
				`full-scene initial G4 job publishes (status=${fullInitialOutcome?.state?.lastStatus}, reason=${fullInitialOutcome?.state?.lastReason})`,
			);
			gate(
				backend,
				fullStageCaustic?.lastStatus === 'published' && fullStageCaustic?.running === false,
				`full-scene Stage caustic status is published (status=${fullStageCaustic?.lastStatus}, reason=${fullStageCaustic?.lastReason})`,
			);
			gate(
				backend,
				fullStageCaustic?.transmissionFallback === null && fullCausticReport?.transmissionFallback === null,
				`full-scene G4 settles every admitted dielectric caster without preview fallback (state=${fullStageCaustic?.transmissionFallback}, report=${fullCausticReport?.transmissionFallback})`,
			);
			const fullG4Labels = Array.isArray(fullCausticReport?.labels) ? fullCausticReport.labels : [];
			gate(backend, fullG4Labels.includes('dielectric-caster-active'), `full-scene G4 report carries dielectric-caster-active (${fullG4Labels.join(', ')})`);
			gate(backend, fullG4Labels.includes('sky-caster-guided'), `full-scene G4 report carries sky-caster-guided (${fullG4Labels.join(', ')})`);
			const fullAdmission = Array.isArray(fullCausticReport?.casterAdmission)
				? fullCausticReport.casterAdmission
				: [];
			const admittedDielectric = fullAdmission.filter((entry) => entry.kind === 'dielectric' && entry.admitted);
			const admittedSpecular = fullAdmission.filter((entry) => entry.kind === 'specular' && entry.admitted);
			gate(
				backend,
				admittedDielectric.length >= 2 && admittedSpecular.length >= 1,
				`full-scene G4 mixes admitted dielectric (${admittedDielectric.length}) and specular (${admittedSpecular.length}) casters`,
			);
			gate(
				backend,
				Array.isArray(fullCausticReport?.casterAdmission) &&
					fullAdmission.every((entry) => entry.admitted === true),
				`full-scene G4 admits every participant caster without refusal (${fullAdmission.length} entries)`,
			);
			gate(backend, !fullG4Labels.includes('preview-approx-transmission'), 'full-scene G4 report carries no preview-approx-transmission fallback label');
			gate(
				backend,
				!fullG4Labels.some((label) => /refus|non-passive|allocation|invalid-root|unresolved/.test(label)),
				`full-scene G4 report carries no refusal or failure label (${fullG4Labels.join(', ')})`,
			);
			const fullSources = Array.isArray(fullCausticReport?.sources) ? fullCausticReport.sources : [];
			const fullVariability = fullCausticReport?.variability ?? null;
			gate(backend, fullSources.length === 6, `full-scene G4 report covers all six D1 sources (${fullSources.length})`);
			gate(backend, fullSources.includes('sky'), `full-scene G4 report transports the sky source through casters (${fullSources.join(', ')})`);
			gate(backend, fullVariability?.replicates === 8, `full-scene G4 report uses 8 IID replicates per source (${fullVariability?.replicates})`);
			gate(
				backend,
				fullVariability?.rootsPerReplicate === 4096,
				`full-scene G4 report uses 4096 roots per replicate (${fullVariability?.rootsPerReplicate})`,
			);
			const expectedRoots =
				fullSources.length * (fullVariability?.replicates ?? 0) * (fullVariability?.rootsPerReplicate ?? 0);
			gate(
				backend,
				expectedRoots === 6 * 8 * 4096 && fullCausticReport?.roots === expectedRoots,
				`full-scene G4 report completes every queued root (${fullCausticReport?.roots}/${expectedRoots})`,
			);
			const perSourceKeys = Object.keys(fullVariability?.perSource ?? {}).sort();
			gate(
				backend,
				JSON.stringify(perSourceKeys) === JSON.stringify([...fullSources].sort()),
				`full-scene G4 variability reports every source (${perSourceKeys.length}/${fullSources.length})`,
			);
			gate(backend, fullCausticReport?.cellSizeM === 0.125, `full-scene G4 report keeps the 0.125 m receiver cell size (${fullCausticReport?.cellSizeM})`);
			gate(backend, (fullCausticReport?.slices ?? 0) > 0, `full-scene G4 report commits slices (${fullCausticReport?.slices})`);
			const fullMemory = fullCausticReport?.memory ?? null;
			gate(
				backend,
				Number.isFinite(fullMemory?.ledgerPeakLiveCpuBytes) && fullMemory.ledgerPeakLiveCpuBytes > 0,
				`full-scene G4 report records ledger peak live CPU bytes (${fullMemory?.ledgerPeakLiveCpuBytes})`,
			);
			gate(
				backend,
				fullMemory?.ledgerPeakLiveCpuBytes <= fullMemory?.capacityCeilingCpuBytes,
				`full-scene G4 ledger peak live CPU stays within the ceiling (${fullMemory?.ledgerPeakLiveCpuBytes} <= ${fullMemory?.capacityCeilingCpuBytes})`,
			);
			gate(
				backend,
				fullMemory?.capacityPeakCpuBytes <= fullMemory?.capacityCeilingCpuBytes,
				`full-scene G4 worker capacity peak stays within the ceiling (${fullMemory?.capacityPeakCpuBytes} <= ${fullMemory?.capacityCeilingCpuBytes})`,
			);
			gate(backend, fullMemory?.denseQualificationMatrixBytes === 0, 'full-scene G4 report forms no dense qualification matrix');
			gate(
				backend,
				fullG3Stage?.final === true && fullG3Stage?.epochCurrent === true && fullG3Stage?.finite === true,
				fullG3Stage?.final === true
					? 'full Stage G3 pass is final, current and finite with G4 on'
					: `full Stage G3 pass is final, current and finite with G4 on (final=${fullG3Stage?.final}, epochCurrent=${fullG3Stage?.epochCurrent}, finite=${fullG3Stage?.finite})`,
			);
			gate(
				backend,
				fullG3Stage?.unresolved === 0,
				`full Stage G3 visual convergence leaves zero unresolved pixels with G4 on (${fullG3Stage?.unresolved})`,
			);
			gate(
				backend,
				fullG3Stage?.withheldRatio === 0,
				`full Stage G3 withheld ratio is zero with G4 on (${fullG3Stage?.withheldRatio})`,
			);

			const gateG4Product = (label, g4, requireQualified) => {
				gate(backend, Boolean(g4), `${label} G4 product is present`);
				if (!g4) return;
				if (requireQualified) {
					gate(backend, g4.qualified === true, `${label} G4 product is qualified (qualified=${g4.qualified}, diagnostic=${g4.diagnostic})`);
				}
				gate(backend, g4.diagnostic === false, `${label} G4 product is not diagnostic`);
				gate(
					backend,
					g4.additiveOk === true && g4.recomputedMaxAdditiveError <= g4.additiveTolerance,
					`${label} G4 additive decomposition holds (ok=${g4.additiveOk}, error=${g4.recomputedMaxAdditiveError} <= ${g4.additiveTolerance})`,
				);
				const channelNames = ['ordinary', 'retainedQ', 'explicitU', 'combined'];
				const channels = g4.channels ?? null;
				gate(
					backend,
					channelNames.every((name) => channels?.[name] && channels[name].nonFinite === 0),
					`${label} G4 channels are finite (ordinary=${channels?.ordinary?.nonFinite}, retainedQ=${channels?.retainedQ?.nonFinite}, explicitU=${channels?.explicitU?.nonFinite}, combined=${channels?.combined?.nonFinite})`,
				);
				gate(backend, (channels?.ordinary?.nonzero ?? 0) > 0, `${label} G4 ordinary channel is non-zero (${channels?.ordinary?.nonzero})`);
				gate(backend, (channels?.retainedQ?.nonzero ?? 0) > 0, `${label} G4 retainedQ channel is non-zero (${channels?.retainedQ?.nonzero})`);
				gate(backend, (channels?.combined?.nonzero ?? 0) > 0, `${label} G4 combined channel is non-zero (${channels?.combined?.nonzero})`);
				const partSum =
					(channels?.ordinary?.sum ?? Number.NaN) +
					(channels?.retainedQ?.sum ?? Number.NaN) +
					(channels?.explicitU?.sum ?? Number.NaN);
				const combinedSum = channels?.combined?.sum ?? Number.NaN;
				const identityError = Math.abs(combinedSum - partSum);
				const identityScale = Math.max(1, Math.abs(combinedSum));
				gate(
					backend,
					Number.isFinite(identityError) &&
						identityError <= Math.max(1e-6, g4.additiveTolerance * identityScale),
					`${label} G4 channel sums are additive (combined=${combinedSum}, parts=${partSum}, error=${identityError})`,
				);
				if (requireQualified) {
					gate(backend, g4.ownedPixels > 0, `${label} G4 owns receiver pixels (${g4.ownedPixels})`);
					gate(
						backend,
						g4.qualifiedPixels === g4.ownedPixels,
						`${label} G4 qualifies every owned pixel (${g4.qualifiedPixels}/${g4.ownedPixels})`,
					);
					gate(
						backend,
						g4.provisionalPixels === 0 && g4.refusedPixels === 0,
						`${label} G4 has no provisional or refused pixels (provisional=${g4.provisionalPixels}, refused=${g4.refusedPixels})`,
					);
					gate(backend, Boolean(g4.coverage), `${label} G4 coverage report is present`);
				}
			};
			gateG4Product('full-scene', fullG3Stage?.g4 ?? null, true);

			const matchedOffG4 = row.g4Matched.off?.g3?.stage?.g4 ?? null;
			const matchedOnG4 = row.g4Matched.on?.g3?.stage?.g4 ?? null;
			gate(
				backend,
				row.g4Matched.off?.snapshots?.stage?.causticQualificationEnabled === false,
				`matched G4 OFF capture records qualification disabled (${row.g4Matched.off?.snapshots?.stage?.causticQualificationEnabled})`,
			);
			gate(
				backend,
				row.g4Matched.on?.snapshots?.stage?.causticQualificationEnabled === true,
				`matched G4 ON capture records qualification enabled (${row.g4Matched.on?.snapshots?.stage?.causticQualificationEnabled})`,
			);
			gate(backend, matchedOffG4 === null, 'matched G4 OFF Stage pass carries no G4 channels');
			gate(backend, matchedOnG4 !== null, 'matched G4 ON Stage pass carries G4 channels');
			gateG4Product('matched G4 ON Stage', matchedOnG4, true);
			const offMeanLuminance = row.g4Matched.off?.linear?.stage?.meanLuminance ?? Number.NaN;
			const onMeanLuminance = row.g4Matched.on?.linear?.stage?.meanLuminance ?? Number.NaN;
			gate(
				backend,
				Number.isFinite(offMeanLuminance) && Number.isFinite(onMeanLuminance) && onMeanLuminance > offMeanLuminance,
				`matched G4 ON Stage linear capture adds positive radiance over G4 OFF (${offMeanLuminance} -> ${onMeanLuminance})`,
			);
			gate(
				backend,
				row.g4Matched.on?.linear?.stage?.finite === true && row.g4Matched.on?.linear?.stage?.nonZeroPixels > 0,
				`matched G4 ON Stage linear capture is finite and non-zero (${row.g4Matched.on?.linear?.stage?.nonZeroPixels})`,
			);

			// Mounted draw-path epoch fault injection negative control.
			for (const surface of ['stage', 'preview']) {
				const fault = row.mountedEpochFault?.[surface];
				gate(backend, fault?.armed?.armed === true, `${surface} mounted epoch fault injection armed on the visible overlay`);
				gate(
					backend,
					fault?.wrongEpochDelta === 1,
					`${surface} draw-path probe caught the injected stale epoch on exactly one affected draw (${fault?.wrongEpochDelta})`,
				);
				gate(
					backend,
					fault?.presentedFramesDelta === 1,
					`${surface} mounted fault injection reached exactly one real overlay draw (${fault?.presentedFramesDelta})`,
				);
				gate(
					backend,
					fault?.staleEpochRecorded === true,
					`${surface} draw-path probe recorded the injected stale epoch against the current epoch`,
				);
				gate(
					backend,
					fault?.overlayHiddenAfter === true,
					`${surface} stale injected overlay was suppressed and hidden fail-closed`,
				);
			}

			// Epoch journeys.
			for (const [name, journey] of [
				['noDielectric', row.noDielectricJourney],
				['skyEdit', row.skyEditJourney],
			]) {
				gate(backend, journey.settled === true, `${name} journey settled on both surfaces (${journey.timedOut ? 'timed out' : 'ok'})`);
				gate(backend, journey.epochChanged.stage === true, `${name} journey changed the Stage epoch`);
				gate(backend, journey.epochChanged.preview === true, `${name} journey changed the Preview epoch`);
				gate(backend, journey.hideSeen.stage === true, `${name} journey hid the stale Stage overlay during the change`);
				gate(backend, journey.hideSeen.preview === true, `${name} journey hid the stale Preview overlay during the change`);
				gate(backend, journey.wrongEpochPresentationDelta === 0, `${name} journey made zero wrong-epoch presentations`);
				gate(backend, journey.staleOverlayShownSamples === 0, `${name} journey never showed a stale overlay`);
				gate(
					backend,
					journey.after.stage?.g3?.shown === true && journey.after.stage?.g3?.shownEpoch === journey.after.stage?.epochKey,
					`${name} journey recovered Stage overlay on the new epoch`,
				);
				gate(
					backend,
					journey.after.preview?.g3?.shown === true && journey.after.preview?.g3?.shownEpoch === journey.after.preview?.epochKey,
					`${name} journey recovered Preview overlay on the new epoch`,
				);
			}
			const fullEpoch = full.report.snapshots.stage?.epochKey;
			gate(backend, row.noDielectricJourney.after.stage?.epochKey !== fullEpoch, 'noDielectric replacement changed the Stage epoch key');
			gate(
				backend,
				row.noDielectric.g3.stage?.available === true && row.noDielectric.g3.stage?.epochCurrent === true,
				'noDielectric G3 readback is current after the epoch change',
			);
			gate(backend, !row.noDielectric.info.entityIds?.includes('exhibit-glass-orb'), 'noDielectric control removes the optical glass orb');
			gate(backend, row.noDielectric.info.entityIds?.includes('exhibit-mirror-sphere'), 'noDielectric control keeps the polished mirror sphere');
			gate(backend, row.noDielectric.info.sourceContentId !== info.sourceContentId, 'noDielectric source content identity differs from full');
			if (row.noDielectric.g3.stage?.g4) {
				const g4 = row.noDielectric.g3.stage.g4;
				gate(backend, g4.qualified === true || g4.labels?.length > 0, 'noDielectric G4 pass carries qualification labels');
				gate(
					backend,
					g4.recomputedMaxAdditiveError <= g4.additiveTolerance,
					`noDielectric G4 additive decomposition holds (${g4.recomputedMaxAdditiveError} <= ${g4.additiveTolerance})`,
				);
				gate(backend, g4.channels?.combined?.nonzero > 0, 'noDielectric G4 combined channel is non-zero');
			}

			// G4 ON/OFF matched control.
			const toggleOff = row.fullCausticToggle.off;
			const toggleOn = row.fullCausticToggle.on;
			gate(backend, toggleOff.set?.causticQualificationEnabled === false, 'G4 gate turns OFF on the full scene');
			gate(backend, toggleOn.set?.causticQualificationEnabled === true, 'G4 gate turns ON again on the full scene');
			gate(
				backend,
				toggleOff.previewIsolation?.unchanged === true,
				'G4 OFF on Stage leaves Preview pass state unchanged (requested/published/lastPass/caustic)',
			);
			gate(
				backend,
				toggleOn.previewIsolation?.unchanged === true,
				'G4 ON on Stage leaves Preview pass state unchanged (requested/published/lastPass/caustic)',
			);
			gate(backend, toggleOff.changed === true && toggleOff.settled === true, 'G4 OFF on the full scene schedules and settles a new Stage pass');
			gate(backend, toggleOn.changed === true && toggleOn.settled === true, 'G4 ON on the full scene schedules and settles a new Stage pass');
			gate(backend, toggleOff.final?.lastPass?.g4Labels === null, 'G4 OFF full-scene pass has no G4 channels/labels');
			gate(backend, Array.isArray(toggleOn.final?.lastPass?.g4Labels), 'G4 ON full-scene pass carries G4 labels');
			const g4OnOutcome = row.fullCausticToggle.onOutcome ?? null;
			gate(
				backend,
				g4OnOutcome?.settled === true && g4OnOutcome?.state?.lastStatus === 'published' && g4OnOutcome?.state?.running === false,
				`re-enabled full-scene G4 job settles published (settled=${g4OnOutcome?.settled}, status=${g4OnOutcome?.state?.lastStatus}, running=${g4OnOutcome?.state?.running}, reason=${g4OnOutcome?.state?.lastReason})`,
			);
			gate(
				backend,
				Boolean(g4OnOutcome?.state?.labels?.includes('dielectric-caster-active')) &&
					Boolean(g4OnOutcome?.state?.labels?.includes('sky-caster-guided')),
				`re-enabled full-scene G4 report keeps dielectric and sky caster labels (${g4OnOutcome?.state?.labels?.join(', ')})`,
			);
			if (row.noDielectricG4 && row.noDielectricCausticToggle) {
				const off = row.noDielectricCausticToggle.off;
				const on = row.noDielectricCausticToggle.on;
				gate(backend, off.changed === true && off.settled === true, 'G4 OFF on noDielectric schedules and settles a new Stage pass');
				gate(backend, off.final.lastPass?.g4Labels === null, 'G4 OFF pass has no G4 channels/labels');
				gate(backend, on.changed === true && on.settled === true, 'G4 ON on noDielectric schedules and settles a new Stage pass');
				gate(backend, Array.isArray(on.final.lastPass?.g4Labels), 'G4 ON pass carries G4 labels');
				gate(
					backend,
					off.previewIsolation?.unchanged === true && on.previewIsolation?.unchanged === true,
					'nonDielectric G4 toggles on Stage leave Preview pass state unchanged',
				);
			} else {
				row.g4ToggleNote =
					'noDielectric was captured while its dependency-keyed G4 update was running, so the noDielectric toggle gate did not schedule a new G3 pass; the full-scene G4 toggle gates cover ON/OFF.';
			}

			// Telemetry gates: the baseline window covers mount through skyEdit; the
			// post-burst window covers the telemetry-on interaction burst.
			const teleStage = row.baselineTelemetry.stage;
			const telePreview = row.baselineTelemetry.preview;
			const burstTeleStage = row.telemetry.stage;
			gate(backend, (teleStage.coordinator?.count ?? 0) > 0, 'Stage coordinator telemetry has events');
			gate(backend, (teleStage.capacity?.count ?? 0) > 0, 'Stage capacity telemetry has events');
			gate(backend, (teleStage.caustic?.count ?? 0) > 0, 'Stage caustic telemetry has events');
			gate(backend, (telePreview.coordinator?.count ?? 0) > 0, 'Preview coordinator telemetry has events');
			gate(backend, (burstTeleStage.coordinator?.count ?? 0) > 0, 'Stage burst telemetry has events');
			gate(
				backend,
				(teleStage.coordinator?.kinds?.completed ?? 0) > 0 && (teleStage.coordinator?.kinds?.started ?? 0) > 0,
				'Stage coordinator telemetry records started and completed events',
			);
			gate(
				backend,
				['reserve', 'commit', 'release'].some((kind) => (teleStage.capacity?.kinds?.[kind] ?? 0) > 0),
				'Stage capacity telemetry records residency ledger events',
			);
			gate(
				backend,
				(teleStage.caustic?.kinds?.start ?? 0) > 0 &&
					((teleStage.caustic?.kinds?.withheld ?? 0) > 0 ||
						(teleStage.caustic?.kinds?.published ?? 0) > 0 ||
						(teleStage.caustic?.kinds?.absent ?? 0) > 0),
				'Stage caustic telemetry records start and an outcome',
			);
			gate(
				backend,
				(teleStage.dropped?.capacity ?? 0) === 0 &&
					(teleStage.dropped?.coordinator ?? 0) === 0 &&
					(teleStage.dropped?.caustic ?? 0) === 0 &&
					(burstTeleStage.dropped?.capacity ?? 0) === 0 &&
					(burstTeleStage.dropped?.coordinator ?? 0) === 0 &&
					(burstTeleStage.dropped?.caustic ?? 0) === 0,
				'Stage telemetry recorded without dropping events',
			);
			gate(
				backend,
				teleStage.coordinator?.first?.every((event) => event.producer && event.purpose && event.workKind && event.epoch) ?? false,
				'Stage coordinator events carry producer/purpose/workKind/epoch attribution',
			);

			// Interaction burst gates.
			gate(backend, burstOff.frames === BURST_FRAMES && burstOn.frames === BURST_FRAMES, 'both interaction bursts ran all frames');
			gate(backend, burstOff.presented.stage > 0 && burstOff.presented.preview > 0, 'telemetry-off burst presented frames on both surfaces');
			gate(backend, burstOn.presented.stage > 0 && burstOn.presented.preview > 0, 'telemetry-on burst presented frames on both surfaces');
			gate(
				backend,
				afterBurstSettle.settled === true && finalState.stage?.lastPass?.at >= burstOn.endedAt,
				'a new final G3 pass settled after the burst',
			);
			gate(backend, finalState.stage?.g3?.shown === true, 'Stage overlay is shown after the interaction settle');
			gate(backend, finalState.stage?.g3?.wrongEpochPresentations === 0, 'Stage made zero wrong-epoch presentations after interaction');
			gate(backend, finalState.preview?.g3?.wrongEpochPresentations === 0, 'Preview made zero wrong-epoch presentations after interaction');

			// WS4a lifecycle observations and dependency-keyed reuse gates.
			const lifecycle = row.lifecycleObservations;
			for (const [name, sample] of [
				['initial', lifecycle.initial],
				['noDielectric', lifecycle.noDielectric],
				['skyEdit', lifecycle.skyEdit],
				['interactionSettled', lifecycle.interactionSettled],
			]) {
				for (const surface of ['stage', 'preview']) {
					const obs = sample?.g3?.[surface];
					gate(
						backend,
						obs?.available === true,
						`WS4a lifecycle ${name} ${surface} G3 readback is available`,
					);
					if (obs?.available) {
						gate(
							backend,
							Number.isFinite(obs.owned) &&
								Number.isFinite(obs.unresolved) &&
								Number.isFinite(obs.withheldRatio),
							`WS4a lifecycle ${name} ${surface} records owned/unresolved/withheldRatio`,
						);
						gate(
							backend,
							obs.epochCurrent === true,
							`WS4a lifecycle ${name} ${surface} G3 observation is in the current epoch`,
						);
						gate(
							backend,
							Array.isArray(obs.labels),
							`WS4a lifecycle ${name} ${surface} carries explicit coverage labels`,
						);
					}
				}
				gate(
					backend,
					sample?.caustic?.stage !== null && sample?.caustic?.stage !== undefined,
					`WS4a lifecycle ${name} records Stage caustic controller state`,
				);
			}
			gate(
				backend,
				lifecycle.interactionHidden?.g3?.stage !== null &&
					lifecycle.interactionHidden?.g3?.stage !== undefined,
				'WS4a interaction-hidden G3 observation is recorded',
			);
			gate(
				backend,
				row.interaction.hiddenAtBurstEnd?.shown === false,
				'Stage overlay is hidden at the end of the interaction burst',
			);
			gate(
				backend,
				lifecycle.interactionSettled?.g3?.stage?.final === true &&
					lifecycle.interactionSettled?.g3?.stage?.epochCurrent === true,
				'WS4a post-burst G3 observation is final and current',
			);
			gate(
				backend,
				(lifecycle.interactionSettled?.g3?.stage?.owned ?? 0) > 0,
				`WS4a post-burst G3 owned pixels are reported (${lifecycle.interactionSettled?.g3?.stage?.owned})`,
			);
			gate(
				backend,
				typeof lifecycle.interactionSettled?.g3?.stage?.withheldRatio === 'number',
				`WS4a post-burst G3 withheld ratio is reported (${lifecycle.interactionSettled?.g3?.stage?.withheldRatio})`,
			);
			gate(
				backend,
				row.interaction.causticLifecycle?.startsDelta === 0,
				`camera rest/interaction burst started no new G4 caustic updates (delta ${row.interaction.causticLifecycle?.startsDelta})`,
			);
			const initialStarts = lifecycle.initial?.caustic?.stage?.starts ?? null;
			const noDielectricStarts = lifecycle.noDielectric?.caustic?.stage?.starts ?? null;
			const skyEditStarts = lifecycle.skyEdit?.caustic?.stage?.starts ?? null;
			gate(
				backend,
				initialStarts !== null && noDielectricStarts === initialStarts + 1,
				`accepted noDielectric source change starts one dependency-keyed G4 update (${initialStarts} -> ${noDielectricStarts})`,
			);
			gate(
				backend,
				noDielectricStarts !== null && skyEditStarts === noDielectricStarts + 1,
				`accepted sky edit starts one dependency-keyed G4 update (${noDielectricStarts} -> ${skyEditStarts})`,
			);
			const skyGainStarts = lifecycle.skyGain?.caustic?.stage?.starts ?? null;
			const weatherFogStarts = lifecycle.weatherFog?.caustic?.stage?.starts ?? null;
			gate(
				backend,
				skyEditStarts !== null && skyGainStarts === skyEditStarts + 1,
				`accepted sky-gain edit starts one dependency-keyed G4 update (${skyEditStarts} -> ${skyGainStarts})`,
			);
			gate(
				backend,
				skyGainStarts !== null && weatherFogStarts === skyGainStarts + 1,
				`accepted weather/fog edit starts one dependency-keyed G4 update (${skyGainStarts} -> ${weatherFogStarts})`,
			);
			for (const [name, journey] of [
				['noDielectric', row.noDielectricJourney],
				['skyEdit', row.skyEditJourney],
				['skyGain', row.skyGainJourney],
				['weatherFog', row.weatherFogJourney],
			]) {
				gate(
					backend,
					journey.causticOutcome?.started === true && journey.causticOutcome?.timedOut === false,
					`${name} accepted source change starts its dependency-keyed G4 update (started=${journey.causticOutcome?.started})`,
				);
			}
			gate(backend, errors.length === 0, `no page errors were raised (${errors.length})`);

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
			gate(backend, false, `runner exception: ${String(error).slice(0, 300)}`);
		} finally {
			if (page) await page.close().catch(() => undefined);
		}
	}
} finally {
	if (browser) await browser.close().catch(() => undefined);
	await server.close().catch(() => undefined);
}

const finalProvenance = gitProvenance();
report.contract.provenance.git.end = finalProvenance;
for (const backend of backends) {
	gate(
		backend,
		report.contract.hardware?.tier === 'floor-m2-16gb',
		`host is the floor M2 16 GiB tier (tier ${report.contract.hardware?.tier})`,
	);
	gate(
		backend,
		finalProvenance.trackedSourceDirty === false,
		`recorded run has clean tracked source files (${finalProvenance.trackedSourceDirtyPaths.length} source paths dirty; evidence outputs may be dirty)`,
	);
}

report.gates = gates;
report.failures = failures;
if (out) {
	await writeFile(join(out, 'mounted.json'), JSON.stringify(report, null, 1));
}

const passed = gates.filter((item) => item.ok).length;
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
console.log(`G4 Stage 6b WS0 gates: ${passed}/${gates.length} passed`);
if (failures.length) {
	for (const failure of failures) console.error(`FAIL ${failure}`);
	process.exitCode = 1;
} else {
	console.log('G4 Stage 6b WS0 qualification passed.');
}

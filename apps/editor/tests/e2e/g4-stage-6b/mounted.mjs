/**
 * G4 Stage 6b WS0 · production qualification runner (WebGPU & forced WebGL2).
 *
 * Usage (repo root):
 *   node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs [outDir] [webgpu|webgl2...]
 *
 * Env:
 *   G4_6B_SETTLE_MS   per-settle timeout (default 600000)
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
 * - epoch-change journeys through accepted-source replacement and a synthetic
 *   negative control for the shared epoch probe;
 * - scripted view-interaction bursts with rAF cadence, presented frames and
 *   interaction-to-first-valid timing.
 *
 * Writes `mounted.json`, full telemetry JSON files, PNG captures and a contact
 * sheet to `outDir` when given. Exits non-zero on a failed gate.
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
const SETTLE_MS = Math.max(30_000, Number(process.env.G4_6B_SETTLE_MS ?? 600_000));
const BURST_SETTLE_MS = Math.max(
	30_000,
	Number(process.env.G4_6B_BURST_SETTLE_MS ?? Math.min(SETTLE_MS, 120_000)),
);
const BURST_FRAMES = Math.max(2, Math.floor(Number(process.env.G4_6B_BURST_FRAMES ?? 90)));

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
		evidenceLegend: {
			device: 'Readback from the live production renderer: linear float canvas capture, G3 TracePass radiance and G4 channels.',
			cpu: 'Production CPU-side records: D1 IlluminationField.sample terms, capacity/coordinator/caustic observer events, epoch probe counters.',
			synthetic: 'A labelled control that drives the shared epoch probe with known-good and known-stale observations; never a production frame.',
			requested: 'The backend a runner asked for; actual is what the production renderer reports.',
		},
		provenance: {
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
	return {
		available: true,
		epoch: readback.epoch,
		currentEpoch: readback.currentEpoch,
		epochCurrent: readback.epochCurrent,
		shown: readback.shown,
		width: readback.width,
		height: readback.height,
		spp: readback.spp,
		owned: readback.owned,
		resolved: readback.unresolved,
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
		const errors = [];
		const warnings = [];
		const shaderIssues = [];
		const pageErrors = errors;
		const pageWarnings = warnings;
		try {
			page = await browser.newPage({
				viewport: { width: 1920, height: 600 },
				deviceScaleFactor: 1,
			});
			await page.addInitScript(() => {
				globalThis.__BISKIQ_PERF__ = { enabled: true };
			});
			page.on('pageerror', (error) => errors.push(String(error).slice(0, 800)));
			page.on('console', (message) => {
				const text = message.text();
				if (message.type() === 'error') errors.push(text.slice(0, 600));
				if (message.type() === 'warning') warnings.push(text.slice(0, 400));
				if (/wgsl|glsl|shader|compile error|pipeline/i.test(text) && message.type() !== 'debug') {
					shaderIssues.push(text.slice(0, 400));
				}
			});

			const bootStarted = Date.now();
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
			const requestedGpuPresent = await page.evaluate(() => window.g4RequestedGpuPresent);
			const loaded = await page.evaluate(() =>
				window.g4Exhibition.load({ revisionId: 'g4-stage-6b-1' }),
			);
			await waitCanvasReady(page, 180_000);
			const readyMs = Date.now() - bootStarted;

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
				state: {
					stage: summarizeSnapshot(initial.state.stage),
					preview: summarizeSnapshot(initial.state.preview),
				},
			};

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

			// Synthetic negative control for the shared epoch probe.
			row.syntheticEpochProbe = await page.evaluate(() => window.g4SyntheticEpochProbe());

			// G4 ON/OFF toggle on the full (dielectric-withheld) scene.
			row.fullCausticToggle = {
				off: await page.evaluate((timeoutMs) => window.g4Control.toggleCausticAndObserve(false, timeoutMs), Math.min(SETTLE_MS, 120_000)),
			};
			row.fullCausticToggle.on = await page.evaluate(
				(timeoutMs) => window.g4Control.toggleCausticAndObserve(true, timeoutMs),
				Math.min(SETTLE_MS, 120_000),
			);
			row.fullCausticToggle.off = {
				...row.fullCausticToggle.off,
				snapshot: summarizeSnapshot(row.fullCausticToggle.off.snapshot),
			};
			row.fullCausticToggle.on = {
				...row.fullCausticToggle.on,
				snapshot: summarizeSnapshot(row.fullCausticToggle.on.snapshot),
			};

			// Matched control and epoch change: replace the accepted source with noDielectric.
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
			for (const image of skyEdit.images) {
				if (!contactSelection(image.key)) continue;
				contactCellsByBackend[backend] ??= [];
				contactCellsByBackend[backend].push([
					image.buffer,
					`${backend} · skyEdit · ${image.key}`,
					'Accepted sky edit (9.6 local hour)',
				]);
			}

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
			const afterBurstSettle = await page.evaluate(
				({ timeoutMs, minPassAt }) => window.g4Control.waitSettled({ timeoutMs, minPassAt }),
				{ timeoutMs: BURST_SETTLE_MS, minPassAt: burstOn.endedAt },
			);
			const finalState = await page.evaluate(() => window.g4Control.readState());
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
			row.errors = errors;
			row.warnings = warnings.slice(0, 12);
			row.shaderIssues = shaderIssues;
			row.finishedAt = new Date().toISOString();

			// ---------- Gates ----------
			const identity = row.identity;
			for (const surface of ['stage', 'preview']) {
				const read = identity[surface];
				gate(backend, read.backend === backend, `${surface} reported backend ${read.backend} is ${backend}`);
				gate(
					backend,
					read.observedBackend === backend && read.backendMatches === true,
					`${surface} observed backend ${read.observedBackend} matches reported (${read.backendMatches})`,
				);
				gate(
					backend,
					backend === 'webgpu' ? read.rendererBackendFlag === true : read.rendererBackendFlag !== true,
					`${surface} renderer backend flag ${read.rendererBackendFlag} is consistent with ${backend}`,
				);
				gate(
					backend,
					backend === 'webgpu'
						? /webgpu/i.test(String(read.backendClass))
						: /webgl/i.test(String(read.backendClass)),
					`${surface} backend class ${read.backendClass} is consistent with ${backend}`,
				);
				gate(backend, read.hostPhase === 'ready', `${surface} CanvasHost phase is ready (${read.hostPhase})`);
				gate(
					backend,
					read.canvas?.width === 960 && read.canvas?.height === 600,
					`${surface} drawing buffer is 960x600 (${read.canvas?.width}x${read.canvas?.height})`,
				);
				if (backend === 'webgl2') {
					gate(backend, read.navigatorGpu === false, `${surface} navigator.gpu is unavailable after forcing WebGL2`);
					gate(backend, Boolean(read.webglRenderer), `${surface} reports a WebGL debug renderer string`);
				} else {
					gate(backend, read.navigatorGpu === true, `${surface} navigator.gpu is available`);
					gate(backend, Boolean(read.webgpuAdapter), `${surface} reports a WebGPU adapter`);
				}
			}
			gate(backend, requestedGpuPresent === true, 'navigator.gpu existed before any backend forcing');

			// Bindings, info and matched cameras.
			const info = full.report.info;
			gate(backend, info.geometry?.rooms === 3, `exhibition has 3 rooms (${info.geometry?.rooms})`);
			gate(backend, info.entityIds?.includes('exhibit-glass-orb'), 'full scene includes the optical glass orb');
			gate(backend, info.entityIds?.includes('exhibit-mirror-sphere'), 'full scene includes the polished mirror sphere');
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
				noDielectricStatus: row.noDielectric.snapshots.stage?.caustic?.lastStatus ?? null,
				noDielectricReason: row.noDielectric.snapshots.stage?.caustic?.lastReason ?? null,
				noDielectricLabels: noDielectricCausticReport?.labels ?? null,
				noDielectricCasters: noDielectricCausticReport?.casters ?? null,
				noDielectricSources: noDielectricCausticReport?.sources ?? null,
				noDielectricRoots: noDielectricCausticReport?.roots ?? null,
				noDielectricG4Present: Boolean(row.noDielectric.g3.stage?.g4),
			};

			// Synthetic epoch probe negative control.
			const synthetic = row.syntheticEpochProbe;
			gate(backend, synthetic.controlMatch === false, 'synthetic epoch probe: matching frame is accepted');
			gate(backend, synthetic.detected === true, 'synthetic epoch probe: stale frame is detected');
			gate(backend, synthetic.recovered === false, 'synthetic epoch probe: recovered frame is accepted');
			gate(backend, synthetic.unpresentedStale === false, 'synthetic epoch probe: unpresented stale frame is not counted');
			gate(backend, synthetic.stats?.wrongEpochFrames === 1, `synthetic epoch probe counts exactly one wrong frame (${synthetic.stats?.wrongEpochFrames})`);
			gate(backend, synthetic.stats?.frames === 4 && synthetic.stats?.presentedFrames === 3, 'synthetic epoch probe frame counts are 4/3');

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
			if (row.noDielectricG4 && row.noDielectricCausticToggle) {
				const off = row.noDielectricCausticToggle.off;
				const on = row.noDielectricCausticToggle.on;
				gate(backend, off.changed === true && off.settled === true, 'G4 OFF on noDielectric schedules and settles a new pass');
				gate(backend, off.final.lastPass?.g4Labels === null, 'G4 OFF pass has no G4 channels/labels');
				gate(backend, on.changed === true && on.settled === true, 'G4 ON on noDielectric schedules and settles a new pass');
				gate(backend, Array.isArray(on.final.lastPass?.g4Labels), 'G4 ON pass carries G4 labels');
			} else {
				row.g4ToggleNote =
					'G4 is withheld on both the full and noDielectric scenes, so the gate toggles did not schedule a new G3 pass; the change is visible only in causticQualificationEnabled and controller status.';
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

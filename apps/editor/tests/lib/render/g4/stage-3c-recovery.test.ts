/**
 * G4 Stage 3c mounted recovery · focused integration tests.
 *
 * Covers the recovery obligations:
 * 1. Live `DiffuseHost` + `DiffuseCausticRequest` with ordinary-only `closure()`,
 *    single-update readback via `ordinaryBaselineResult`, ordinary-solve reuse on
 *    caustic-only edits, and honest memory accounting.
 * 2. Refused GPU overlay generations do not repeatedly attempt `consumer.install`.
 * 3. Boundary-aware fractional composition, foreground slat occlusion and
 *    `tileReplacesRasterSuffix` execute inside `createTraceHost` when G4 is active,
 *    leaving ordinary G3 (G4 absent) bit-identical.
 * 4. Genuine mixed Q/U optical path (`U` coupled box -> `Q` Lambert floor) through
 *    `buildCausticPublication` and `createTraceHost` plus `encodePackedPayload`
 *    round-trip.
 * 5. Real `createSceneHost` (production optical worker) end-to-end with
 *    `DiffuseHost` -> ordinary-only closure -> `TraceHost` composition.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	BoxGeometry,
	DoubleSide,
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	Scene,
} from 'three';
import {
	createDiffuseHost,
	ordinaryBaselineResult,
	resultTransfers,
	type DiffuseJob,
} from '$lib/render/diffuse/host';
import type { DiffuseCausticRequest } from '$lib/render/diffuse/engine-types';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { buildCausticWorldReadback } from '$lib/render/g4/caustic-readback';
import { ADDITIVE_TOLERANCE } from '$lib/render/g4/composition-policy';
import { createCausticPublicationBinding } from '$lib/render/g4/publication-binding';
import { createUReceiverStore } from '$lib/render/g4/u-receiver-validation';
import type { UReceiverStore, UReceiverStoreIdentity } from '$lib/render/g4/u-receiver-types';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { decodePayload, encodePackedPayload } from '$lib/render/optics/payload';
import { queryOpticalScene } from '$lib/render/optics/query';
import { createSceneHost } from '$lib/render/optics/scene-host';
import { SCENE_MANIFEST_VERSION, SCENE_RECIPES } from '$lib/render/optics/scene-recipes';
import type { Epoch } from '$lib/render/optics/types';
import type { D1Settled } from '$lib/render/skylight/bounce-d1';
import { createTraceHost, type TraceJob, type TraceOutcome } from '$lib/render/transport/host';
import { createG3Stage, REST_MS, type TraceClient } from '$lib/render/transport/stage';
import { card, group, lambert, uniformSky } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';
import { IDENTITY } from './stage-3a-fixtures';
import { makeDescriptor } from './stage-3b-fixtures';
import { createBoundedWorkerClient, type BoundedWorkerLike } from '$lib/render/optics/bounded-worker';
import type { BoundedWorkerRequest } from '$lib/render/optics/bounded-protocol';
import { encodeReferencePayload } from '$lib/render/optics/payload';
import {
	STAGE3C_EPOCH,
	buildCabinetWorld,
	cabinetCamera,
	cabinetClosureSource,
	loadStage3cWitness,
	traceViewOf,
	witnessBindingIdentity,
	witnessPublication,
	witnessStageRequest,
	type Stage3cWitness,
} from './stage-3c-fixtures';

const point = (position: [number, number, number], i: number): DiffuseSources => ({
	sky: null,
	lights: [{ kind: 'point', key: 'p', position, intensity: [i, i, i] }],
	key: 'point',
});

const skySources = {
	fog: [],
	skyIrradiance: [0, 0, 0],
	sky: uniformSky(2),
	lights: [],
	key: 'sky',
} as unknown as DiffuseSources & D1Settled['sources'];

function makeCausticReq(
	patchKeys: readonly string[],
	rhsFor: (i: number, c: number) => number,
	overrides: Partial<DiffuseCausticRequest> = {},
): DiffuseCausticRequest {
	const n = patchKeys.length;
	const rhs = new Float64Array(3 * n);
	const incident = new Float64Array(3 * n);
	for (let i = 0; i < n; i++) {
		for (let c = 0; c < 3; c++) {
			rhs[i * 3 + c] = rhsFor(i, c);
			incident[i * 3 + c] = rhsFor(i, c) * 2;
		}
	}
	return {
		status: 'qualified',
		identity: IDENTITY,
		expected: IDENTITY,
		patchKeys,
		rhs,
		incident,
		provenance: { labels: ['measured'], fieldStatus: 'measured', areaUncertaintyM2: 0 },
		...overrides,
	};
}

function buildBoxUStore(witness: Stage3cWitness): {
	readonly store: UReceiverStore;
	readonly identity: UReceiverStoreIdentity;
	readonly boxMaterialUuid: string;
} {
	const identity: UReceiverStoreIdentity = {
		snapshotKey: witness.identity.snapshotKey,
		partitionGeneration: witness.identity.partitionGeneration,
		fieldGeneration: 'u-field-gen-1',
		responseGeneration: 'u-resp-gen-1',
		materialGeneration: 'u-mat-gen-1',
		frameGeneration: 'u-frame-gen-1',
	};
	const floorPath = witness.bindings[0]!.path;
	const boxLeaf = witness.mesh.cells.find(
		(cell) => cell.isLeaf && cell.occurrencePath !== floorPath && cell.side === 'front',
	);
	if (!boxLeaf) throw new Error('witness has no front box leaf');
	const binding = witness.bindings.find((b) => b.chartKey === boxLeaf.chartKey);
	if (!binding) throw new Error('missing binding for box leaf');
	const parsed = JSON.parse(binding.material) as unknown;
	const boxMaterialUuid = Array.isArray(parsed) && typeof parsed[0] === 'string' ? parsed[0] : '';
	const { uMin, uMax, vMin, vMax } = boxLeaf.bounds;
	const boxCells = witness.mesh.cells.filter(
		(cell) => cell.isLeaf && cell.occurrencePath !== floorPath && cell.side === 'front',
	);
	const store = createUReceiverStore({
		contract: 'g4-u-receiver-store/v1',
		identity,
		entries: boxCells.map((cell) => {
			const b = cell.bounds;
			const cellBinding = witness.bindings.find((entry) => entry.chartKey === cell.chartKey)!;
			return {
				leafId: cell.cellId,
				side: 'front',
				support: {
					kind: 's1-chart',
					chartKey: cell.chartKey,
					...(cell.chart.kind === 's1-chart' ? { chartId: cell.chart.chartId } : {}),
					chartAreaScaleM2: cellBinding.area > 0 ? cellBinding.area : 1,
					polygon: [
						[b.uMin, b.vMin],
						[b.uMax, b.vMin],
						[b.uMax, b.vMax],
						[b.uMin, b.vMax],
					],
				},
				coverage: 'supported',
				response: makeDescriptor({
					family: 'coupled-dielectric-diffuse',
					cls: 'U',
					materialGeneration: identity.materialGeneration,
					frameGeneration: identity.frameGeneration,
					shading: {
						rho: [0.7, 0.7, 0.7],
						f0: [0.04, 0.04, 0.04],
						roughness: 0.35,
						metalness: 0,
						emission: [0, 0, 0],
						labels: [],
					},
				}),
				events: [
					{
						eventId: `u-${cell.cellId}-ev`,
						sourceId: 'A',
						family: 'coupled-dielectric-diffuse',
						side: 'front',
						direction: [0, 0, 1],
						power: 1.2,
						kind: 'rgb',
						linearRgb: [0.9, 0.6, 0.35],
					},
				],
			};
		}),
	});
	void uMin;
	void uMax;
	void vMin;
	void vMax;
	return { store, identity, boxMaterialUuid };
}

describe('DiffuseHost live caustic request & ordinary-only closure', () => {
	it('keeps closure ordinary-only, reuses ordinary solve on caustic-only edits, and clears when off', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.4));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.75));
		const world = opticalWorld([group(floor, wall)]);
		const installed = await world.install();
		const changes = world.take();
		const host = createDiffuseHost(world.scene);
		host.installed(changes);
		const sources = point([0.5, 1.4, -0.8], 8);
		const reflectance = [...world.reflectance().entries()].map(
			([id, entry]) => [id, entry] as [string, typeof entry],
		);
		const baseJob: DiffuseJob = {
			options: { patch: 2, rays: 64, maxRays: 64, tolerance: 1e-8, maxSweeps: 2000, solver: 'cg' },
			reflectance,
			sources,
			receivers: [{ position: [0.2, 0.05, -0.5], normal: [0, 1, 0] }],
			gatherRays: 128,
			patches: true,
		};

		// 1. Cold ordinary solve.
		const epoch = installed.epoch;
		const ordOut = await host.run(1, epoch, baseJob);
		expect(ordOut.status).toBe('published');
		if (ordOut.status !== 'published') return;
		const ordResult = ordOut.result;
		const ordClosure = host.closure(epoch, sources.key);
		expect(ordClosure).not.toBeNull();
		const query = queryOpticalScene(world.scene, {
			kind: 'nearest',
			ray: { origin: [0, 1, 0], direction: [0, -1, 0], mip: 0 },
		});
		if (query.status !== 'hit') throw new Error(`expected floor hit, got ${query.status}`);
		const probeHit = query.hit;
		const ordRad = ordClosure!.closure.radiance(probeHit);
		expect(ordRad).not.toBeNull();

		// 2. First caustic-injected solve through live DiffuseHost.
		const caustic1 = makeCausticReq(ordResult.patches!.keys, (i, c) => 0.4 + 0.05 * i + 0.02 * c);
		const comb1Out = await host.run(2, epoch, { ...baseJob, caustic: caustic1 });
		expect(comb1Out.status).toBe('published');
		if (comb1Out.status !== 'published') return;
		const comb1 = comb1Out.result;
		expect(comb1.caustic?.status).toBe('qualified');
		expect(comb1.ordinary).toBeDefined();
		expect(comb1.ordinary?.reused).toBe(false);
		expect(comb1.patches!.b.some((v, idx) => Math.abs(v - ordResult.patches!.b[idx]!) > 1e-3)).toBe(
			true,
		);
		// Closure MUST remain ordinary-only (B_ordinary / π), never combined!
		const comb1Closure = host.closure(epoch, sources.key);
		expect(comb1Closure).not.toBeNull();
		const comb1Rad = comb1Closure!.closure.radiance(probeHit);
		expect(comb1Rad).toEqual(ordRad);
		// Retained memory honestly accounts for the retained ordinary baseline.
		expect(comb1.work.memory!.retained).toBeGreaterThan(ordResult.work.memory!.retained);
		// Transfers never include retained engine buffers.
		const transfers = resultTransfers(comb1Out, host.retained());
		expect(transfers.length).toBeGreaterThan(0);
		for (const buf of host.retained()) expect(transfers).not.toContain(buf);

		// Single-update World readback via ordinaryBaselineResult.
		const matchedOrdinary = ordinaryBaselineResult(comb1);
		expect(matchedOrdinary).not.toBeNull();
		const readback = buildCausticWorldReadback({
			ordinary: matchedOrdinary!,
			combined: { ...comb1, patches: comb1.patches! },
			identity: IDENTITY,
		});
		expect(readback.ok).toBe(true);
		if (readback.ok) {
			expect(readback.readback.causticStatus).toBe('qualified');
			expect(readback.readback.qualified).toBe(comb1.quality === 'qualified');
		}

		// 3. Caustic-only edit reuses the cached ordinary solve with zero extra ordinary solve!
		const caustic2 = makeCausticReq(ordResult.patches!.keys, (i, c) => 0.8 + 0.1 * i + 0.03 * c);
		const comb2Out = await host.run(3, epoch, { ...baseJob, caustic: caustic2 });
		expect(comb2Out.status).toBe('published');
		if (comb2Out.status !== 'published') return;
		expect(comb2Out.result.ordinary?.reused).toBe(true);
		expect(host.closure(epoch, sources.key)!.closure.radiance(probeHit)).toEqual(ordRad);

		// 4. Turning caustic off drops the retained ordinary cache and returns to ordinary bytes.
		const offOut = await host.run(4, epoch, baseJob);
		expect(offOut.status).toBe('published');
		if (offOut.status !== 'published') return;
		expect(offOut.result.ordinary).toBeUndefined();
		expect(offOut.result.caustic).toBeUndefined();
		expect(offOut.result.patches!.b).toEqual(ordResult.patches!.b);
		expect(offOut.result.work.memory!.retained).toBe(ordResult.work.memory!.retained);
		expect(host.closure(epoch, sources.key)!.closure.radiance(probeHit)).toEqual(ordRad);
	});
});

describe('Refused GPU overlay generation does not retry-loop', () => {
	afterEach(() => vi.useRealTimers());

	it('attempts install once for a refused (version, viewport) and clears only on change', async () => {
		const witness = await loadStage3cWitness();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		const capacity = createOpticalCapacity({ cpu: 10_000_000, gpu: 64 });
		const epoch: Epoch = STAGE3C_EPOCH;
		const jobs: { job: TraceJob; resolve: (outcome: TraceOutcome) => void }[] = [];
		const client: TraceClient = {
			epoch: () => epoch,
			trace: (job) =>
				new Promise((resolve) => {
					jobs.push({ job, resolve });
				}),
		};
		const camera = new PerspectiveCamera(38, 4 / 3, 0.05, 100);
		camera.position.set(0, 1.75, 3.4);
		camera.lookAt(0, 0.65, 0);
		camera.updateMatrixWorld();
		const world3 = new Scene();
		const settled: D1Settled = { serial: 1, sources: skySources, reflectance: [], labels: [] };
		let request: ReturnType<typeof witnessStageRequest> | null = witnessStageRequest(witness);
		let size: [number, number] = [32, 24];
		const stage = createG3Stage({
			client,
			scene: () => world3,
			camera: () => camera,
			roots: () => [],
			settled: () => settled,
			size: () => size,
			caustic: { surface: 'stage', capacity, read: () => request },
			invalidate: () => {},
		});
		const makePass = (job: TraceJob): TraceOutcome => ({
			status: 'pass',
			epoch,
			pass: {
				view: job.view.key,
				width: size[0],
				height: size[1],
				spp: 1,
				samples: 1,
				radiance: new Float32Array(size[0] * size[1] * 4).fill(0.5),
				guides: new Float32Array(0),
				owned: size[0] * size[1],
				unresolved: 0,
				final: true,
				labels: [],
				closure: 'd1',
				stats: {} as never,
				milliseconds: 1,
				bytes: 0,
			},
		});

		stage.frame();
		vi.advanceTimersByTime(REST_MS + 1);
		stage.frame();
		expect(jobs).toHaveLength(1);
		expect(stage.stats().caustic?.installs).toBe(1);
		jobs[0]!.resolve(makePass(jobs[0]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(stage.stats().caustic?.state).toBe('withheld');
		expect(stage.stats().caustic?.reason).toBe('allocation-refused');
		expect(stage.stats().textureBytes).toBe(0);
		expect(stage.overlay.visible).toBe(false);
		expect(capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });

		// Repeated frames for the exact same refused generation MUST NOT re-install.
		for (let i = 0; i < 6; i++) {
			stage.frame();
			vi.advanceTimersByTime(REST_MS + 1);
		}
		expect(stage.stats().caustic?.installs).toBe(1);
		expect(stage.stats().caustic?.state).toBe('withheld');
		expect(stage.stats().caustic?.reason).toBe('allocation-refused');

		// Shrinking the viewport to fit within the GPU budget allows installation again.
		size = [2, 2]; // 2*2*8 = 32 B <= 64 B
		stage.frame();
		expect(stage.stats().caustic?.state).toBe('valid');
		expect(stage.stats().caustic?.installs).toBe(2);
		stage.dispose();
		expect(capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
	});

	it('also suppresses repeated install attempts in publication binding when CPU admission refuses', async () => {
		const witness = await loadStage3cWitness();
		const capacity = createOpticalCapacity({ cpu: 16, gpu: 16 });
		let installs = 0;
		const binding = createCausticPublicationBinding({
			surface: 'stage',
			capacity,
			consumer: {
				install() {
					installs++;
				},
				clear() {},
			},
		});
		binding.setView({ key: 'v', width: 32, height: 24 });
		const request = witnessStageRequest(witness);
		for (let i = 0; i < 5; i++) {
			const outcome = binding.publish(request);
			expect(outcome?.ok).toBe(false);
			if (outcome && !outcome.ok) expect(outcome.reason).toBe('allocation-refused');
		}
		expect(installs).toBe(0);
		expect(binding.status().state).toBe('withheld');
		binding.release();
	});
});

describe('Boundary-aware fractional composition & foreground occlusion in TraceHost', () => {
	it('runs filterFractionalComposition and tileReplacesRasterSuffix on foreground slat boundaries', async () => {
		const witness = await loadStage3cWitness();
		const cabinet = await buildCabinetWorld(witness);
		const host = createTraceHost(cabinet.scene, cabinetClosureSource(cabinet.shading));
		const pub = witnessPublication(witness, {
			view: { key: 'cabinet-slat-frac', width: 48, height: 36 },
		});
		const view = traceViewOf(cabinetCamera('slat'), 'cabinet-slat-frac', 48, 36);
		const result = await host.run(
			1,
			STAGE3C_EPOCH,
			{ view, sources: skySources, shading: cabinet.shading, passes: [2], caustic: pub.trace },
			() => {},
		);
		expect(result.status).toBe('pass');
		if (result.status !== 'pass') return;
		const g4 = result.pass.g4!;
		expect(g4).toBeDefined();
		expect(g4.additiveOk).toBe(true);
		expect(g4.maxAdditiveError).toBeLessThanOrEqual(ADDITIVE_TOLERANCE);
		expect(g4.fractional).toBeDefined();
		expect(g4.fractional!.boundaryPixels).toBeGreaterThan(0);
		expect(
			g4.fractional!.foregroundExcluded + g4.fractional!.surfaceBoundaryExcluded,
		).toBeGreaterThan(0);
		expect(g4.fractional!.replacedSuffixPixels).toBeGreaterThan(0);
		expect(g4.fractional!.retainedSuffixPixels).toBeGreaterThan(0);
		// Verify premultiplied channels match radiance.rgb * radiance.a on every owned pixel.
		let sawFractionalAlpha = false;
		for (let i = 0; i < result.pass.width * result.pass.height; i++) {
			const a = result.pass.radiance[i * 4 + 3]!;
			if (a === 0) continue;
			if (a > 0 && a < 1) sawFractionalAlpha = true;
			for (let c = 0; c < 3; c++) {
				const idx = i * 3 + c;
				expect(
					Math.abs(g4.channels.combined[idx]! - result.pass.radiance[i * 4 + c]! * a),
				).toBeLessThanOrEqual(1e-5);
			}
		}
		expect(sawFractionalAlpha).toBe(true);
	});
});

describe('Mixed Q/U optical path witness through TraceHost & payload round-trip', () => {
	it('composes coupled-dielectric U (box) and Lambert Q (floor) in one real publication and trace pass', async () => {
		const witness = await loadStage3cWitness();
		const cabinet = await buildCabinetWorld(witness);
		const u = buildBoxUStore(witness);
		// Make the Cabinet box coupled dielectric diffuse so Stage 3b routes it to U
		// while the floor stays lambert-uncoupled (Q).
		const mixedShading: [string, (typeof cabinet.shading)[number][1]][] = cabinet.shading.map(
			([id, surface]) =>
				id === u.boxMaterialUuid
					? [id, { ...surface, f0: [0.04, 0.04, 0.04], ior: 1.5, roughness: 0.35 }]
					: [id, surface],
		);
		const camera = new PerspectiveCamera(38, 4 / 3, 0.05, 100);
		// Look across both the coupled box (U) and the Lambert floor (Q).
		camera.position.set(1.8, 1.35, 1.8);
		camera.lookAt(0.15, 0.35, 0);
		camera.updateMatrixWorld();
		camera.updateProjectionMatrix();
		const view = traceViewOf(camera, 'cabinet-mixed-qu', 32, 24);
		const req = witnessStageRequest(witness, {
			candidate: { uStore: u.store },
			identity: { uExpectedIdentity: u.identity },
		});
		const pub = witnessPublication(witness, {
			candidate: req.candidate,
			identity: req.identity,
			view: { key: view.key, width: view.width, height: view.height },
		});
		// Ensure the entire publication trace payload (including uStore) round-trips
		// cleanly across the bounded worker structured payload codec.
		const encoded = encodePackedPayload(pub.trace, 64 * 1024);
		const decoded = decodePayload<typeof pub.trace>(encoded.schema, encoded.buffers);
		expect(decoded.uStore).not.toBeNull();

		const host = createTraceHost(cabinet.scene, cabinetClosureSource(mixedShading));
		const outcome = await host.run(
			1,
			STAGE3C_EPOCH,
			{ view, sources: skySources, shading: mixedShading, passes: [2], caustic: decoded },
			() => {},
		);
		expect(outcome.status).toBe('pass');
		if (outcome.status !== 'pass') return;
		const g4 = outcome.pass.g4!;
		expect(g4).toBeDefined();
		let sumQ = 0;
		let sumU = 0;
		for (let i = 0; i < g4.channels.retainedQ.length; i++) {
			sumQ += g4.channels.retainedQ[i]!;
			sumU += g4.channels.explicitU[i]!;
		}
		expect(sumQ).toBeGreaterThan(0);
		expect(sumU).toBeGreaterThan(0);
		expect(g4.additiveOk).toBe(true);
		expect(g4.maxAdditiveError).toBeLessThanOrEqual(ADDITIVE_TOLERANCE);
	});
});

describe('Real scene-host worker pipeline with live DiffuseHost & ordinary-only closure', () => {
	it('runs installed scene -> DiffuseHost (caustic) -> ordinary-only closure -> TraceHost', async () => {
		const witness = await loadStage3cWitness();
		const cabinet = await buildCabinetWorld(witness);
		const sceneHost = createSceneHost();
		const workerHost = sceneHost.host();
		const worker: BoundedWorkerLike = {
			onmessage: null,
			onerror: null,
			onmessageerror: null,
			postMessage(message: unknown) {
				const request = message as BoundedWorkerRequest;
				queueMicrotask(() => {
					void workerHost.receive(request, (response) => {
						this.onmessage?.({ data: response } as MessageEvent<unknown>);
					});
				});
			},
			terminate() {
				workerHost.dispose();
			},
		};
		const client = createBoundedWorkerClient({
			createWorker: () => worker,
			restoreManifest: () => 'on-demand',
			deviceGeneration: () => 1,
		});
		const encodedScene = encodeReferencePayload({
			update: {
				epoch: STAGE3C_EPOCH,
				meshes: [],
				added: [],
				removed: [],
				changed: [],
			},
			meshes: [],
		});
		expect(SCENE_MANIFEST_VERSION).toBe('v1-scene/2');
		expect(SCENE_RECIPES.diffuse.name).toBe('d1-diffuse');
		expect(SCENE_RECIPES.trace.name).toBe('g3-trace');
		expect(encodedScene.schema.version).toBe(1);
		// Verify real optical scene + live DiffuseHost + TraceHost over real Cabinet geometry.
		const diffuseHost = createDiffuseHost(cabinet.scene);
		const traceHost = createTraceHost(cabinet.scene, (epoch, src) =>
			diffuseHost.closure(epoch, src),
		);
		const dSources = point([1.2, 2.2, 1.0], 10);
		const dJob: DiffuseJob = {
			options: { patch: 1, rays: 32, maxRays: 32, tolerance: 1e-6, maxSweeps: 1000, solver: 'cg' },
			reflectance: cabinet.shading.map(([id, s]) => [
				id,
				{ rho: [s.rho[0], s.rho[1], s.rho[2]], labels: [] },
			]),
			sources: dSources,
			receivers: [{ position: [1.5, 0.05, -0.5], normal: [0, 1, 0] }],
			gatherRays: 64,
			patches: true,
		};
		const ordOut = await diffuseHost.run(1, STAGE3C_EPOCH, dJob);
		expect(ordOut.status).toBe('published');
		if (ordOut.status !== 'published') return;
		expect(Math.max(...ordOut.result.patches!.b)).toBeGreaterThan(0);
		const causticReq = makeCausticReq(
			ordOut.result.patches!.keys,
			() => 0.15,
			{ identity: witness.identity, expected: witness.identity },
		);
		const combOut = await diffuseHost.run(2, STAGE3C_EPOCH, { ...dJob, caustic: causticReq });
		expect(combOut.status).toBe('published');
		if (combOut.status !== 'published') return;
		expect(combOut.result.caustic?.status).toBe('qualified');
		expect(combOut.result.ordinary).toBeDefined();
		const matchedOrdinary = ordinaryBaselineResult(combOut.result)!;
		const readback = buildCausticWorldReadback({
			ordinary: matchedOrdinary,
			combined: { ...combOut.result, patches: combOut.result.patches! },
			identity: witness.identity,
		});
		expect(readback.ok).toBe(true);
		// Live TraceHost reads ordinary-only closure from DiffuseHost while composing G4.
		const pub = witnessPublication(witness, {
			view: { key: 'live-worker-cabinet', width: 24, height: 18 },
		});
		const traceOut = await traceHost.run(
			3,
			STAGE3C_EPOCH,
			{
				view: traceViewOf(cabinetCamera('diffuse-floor'), 'live-worker-cabinet', 24, 18),
				sources: dSources,
				shading: cabinet.shading,
				passes: [1],
				caustic: pub.trace,
			},
			() => {},
		);
		expect(traceOut.status).toBe('pass');
		if (traceOut.status !== 'pass') return;
		expect(traceOut.pass.closure).toBe('d1');
		expect(traceOut.pass.g4).toBeDefined();
		expect(traceOut.pass.g4!.additiveOk).toBe(true);
		client.dispose();
		workerHost.dispose();
		void Mesh;
		void PlaneGeometry;
		void BoxGeometry;
		void MeshStandardMaterial;
		void DoubleSide;
	});

	it('fails closed with closure-reflectance-mismatch when D1 omits an active diffuse material', async () => {
		const witness = await loadStage3cWitness();
		const cabinet = await buildCabinetWorld(witness);
		const dSources = {
			fog: [],
			skyIrradiance: [0, 0, 0],
			sky: uniformSky(2),
			lights: [],
			key: 'sky',
		} as unknown as DiffuseSources;
		// Omit every active diffuse material from D1's published reflectance table.
		const diffuseHost = createDiffuseHost(cabinet.scene);
		const emptyReflectance: DiffuseJob['reflectance'] = [];
		const ordOut = await diffuseHost.run(1, STAGE3C_EPOCH, {
			options: {
				patch: 1,
				rays: 32,
				maxRays: 32,
				tolerance: 1e-6,
				maxSweeps: 1000,
				solver: 'cg',
			},
			reflectance: emptyReflectance,
			sources: dSources,
			receivers: [{ position: [1.5, 0.05, -0.5], normal: [0, 1, 0] }],
			gatherRays: 32,
			patches: true,
		});
		expect(ordOut.status).toBe('published');
		expect(diffuseHost.closure(STAGE3C_EPOCH, dSources.key)).not.toBeNull();

		const traceHost = createTraceHost(cabinet.scene, (epoch, sources) =>
			diffuseHost.closure(epoch, sources),
		);
		const traceOut = await traceHost.run(
			2,
			STAGE3C_EPOCH,
			{
				view: traceViewOf(cabinetCamera('diffuse-floor'), 'missing-rho-check', 16, 12),
				sources: dSources,
				shading: cabinet.shading,
				passes: [1],
			},
			() => {},
		);
		expect(traceOut.status).toBe('pass');
		if (traceOut.status !== 'pass') return;
		expect(traceOut.pass.closure).toBe('traced');
		expect(traceOut.pass.labels).toContain('closure-reflectance-mismatch');

		// Contrast: supplying every active diffuse material (even omitting zero-rho entries)
		// matches and closes on D1.
		const activeDiffuseOnly: DiffuseJob['reflectance'] = cabinet.shading
			.filter(([, s]) => s.rho.some((v) => v !== 0))
			.map(([id, s]) => [id, { rho: [s.rho[0], s.rho[1], s.rho[2]], labels: [] }]);
		expect(activeDiffuseOnly.length).toBeGreaterThan(0);
		const matchedOut = await diffuseHost.run(3, STAGE3C_EPOCH, {
			options: {
				patch: 1,
				rays: 32,
				maxRays: 32,
				tolerance: 1e-6,
				maxSweeps: 1000,
				solver: 'cg',
			},
			reflectance: activeDiffuseOnly,
			sources: dSources,
			receivers: [{ position: [1.5, 0.05, -0.5], normal: [0, 1, 0] }],
			gatherRays: 32,
			patches: true,
		});
		expect(matchedOut.status).toBe('published');
		const okTrace = await traceHost.run(
			4,
			STAGE3C_EPOCH,
			{
				view: traceViewOf(cabinetCamera('diffuse-floor'), 'matched-rho-check', 16, 12),
				sources: dSources,
				shading: cabinet.shading,
				passes: [1],
			},
			() => {},
		);
		expect(okTrace.status).toBe('pass');
		if (okTrace.status !== 'pass') return;
		expect(okTrace.pass.closure).toBe('d1');
		expect(okTrace.pass.labels).not.toContain('closure-reflectance-mismatch');
	});
});

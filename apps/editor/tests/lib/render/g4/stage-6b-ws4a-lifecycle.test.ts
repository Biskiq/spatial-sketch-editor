/**
 * G4 Stage 6b WS4a · dependency-keyed lifecycle reuse, receiver geometry
 * reuse, the explicit studio/no-D1 route and non-glass W8 lifecycle journeys
 * through the production worker host.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	DirectionalLight,
	Group,
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	Scene,
} from 'three';
import type { FogVolume, SceneSkySource } from '@portfolio/project-model/units';
import { lambert } from '../diffuse/fixtures';
import { resolveNonGeoLighting, nonGeoRouteAvailable } from '$lib/render/transport/non-geo-lighting';
import { createG3Stage, REST_MS } from '$lib/render/transport/stage';
import { createTransportShadingMemo } from '$lib/render/transport/shading';
import type { TraceJob } from '$lib/render/transport/host';
import { participants } from '$lib/render/skylight/participants';
import { weatherScenes } from '$lib/render/weather/playback';
import { describeCausticLifecycle, SceneWorker, setup, until } from './stage-6a-worker-harness';
import {
	createCausticController,
	type CausticControllerClient,
} from '$lib/render/g4/caustic-controller';
import type { CausticJob, CausticOutcome, CausticReport } from '$lib/render/g4/caustic-producer';
import type { CausticStageRequest } from '$lib/render/g4/publication-binding';
import type { D1Settled } from '$lib/render/skylight/bounce-d1';

afterEach(() => {
	vi.unstubAllGlobals();
});

type Published = Extract<CausticOutcome, { status: 'published' }>;

function fieldSignature(field: Published['candidate']['field']) {
	return Object.fromEntries(
		Object.entries(field.cells)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([id, cell]) => [id, Array.from(cell.combinedValues)]),
	);
}

function lastReport(state: ReturnType<typeof setup>): CausticReport {
	const report = state.controller.stats().lastReport;
	expect(report).not.toBeNull();
	return report!;
}

/** In-process evidence access to the full payload of a published candidate. */
function candidatePayload(state: ReturnType<typeof setup>, request: CausticStageRequest) {
	const candidate = request.candidate;
	if (!('generation' in candidate)) return candidate;
	const inspected = state.worker().inspectGeneration(candidate.generation.generationId);
	if (!inspected) throw new Error('expected resident generation payload');
	return inspected.payload;
}

describe('Stage 6b WS4a lifecycle reuse (production worker host)', () => {
	it('reuses the verified product across a D1 transition and camera rest, then invalidates on physical changes', async () => {
		const state = setup();
		try {
			await state.settle();
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().starts).toBe(1);
			await until(
				() => state.controller.stats().published === 1,
				'initial publication',
				30_000,
				() => describeCausticLifecycle(state),
			);
			const published = state.frame();
			expect(published.state).toBe('valid');
			expect(published.qualified).toBe(true);
			expect(state.controller.stats().route).toBe('d1-coupled');
			const firstVersion = published.version;
			const retainedKey = state.controller.stats().retainedKey;
			expect(retainedKey).toBeTruthy();

			// Camera orbit and return: presentation only, no physical recomputation.
			for (const view of ['view-b', 'view-c', 'view-a']) {
				const status = state.frame(view);
				expect(status.state).toBe('valid');
				expect(status.qualified).toBe(true);
			}
			expect(state.controller.stats().starts).toBe(1);
			expect(state.worker().causticRequests).toBe(1);

			// D1 transition (display-page replan / camera rest): presentation clears
			// synchronously, the verified product is retained without a new solve.
			state.unsettle();
			const hidden = state.frame();
			expect(hidden.state).not.toBe('valid');
			expect(state.controller.read()).toBeNull();
			expect(state.controller.stats().running).toBe(false);
			expect(state.controller.stats().retainedKey).toBe(retainedKey);
			expect(state.controller.stats().starts).toBe(1);
			expect(state.clears.length).toBeGreaterThan(0);

			// Same physical dependencies return on a new D1 serial: reuse with proof.
			await state.settle();
			const restored = state.frame();
			expect(restored.state).toBe('valid');
			expect(restored.version).toBe(firstVersion);
			expect(restored.ghostFrames).toBe(0);
			expect(state.controller.stats().published).toBe(1);
			expect(state.controller.stats().starts).toBe(1);
			expect(state.controller.stats().reused).toBe(1);
			expect(state.controller.stats().lastDependencyProof).toMatchObject({
				artifact: 'caustic-product',
				outcome: 'reusable',
				reason: 'unchanged-physical-dependencies',
				changed: [],
				matched: ['epoch', 'capture', 'route', 'sources', 'shading'],
			});
			expect(state.worker().causticRequests).toBe(1);

			// Source/gain change is a physical dependency change: fail closed at once,
			// invalidate, and publish a new revision for the new revision key.
			(state.sources.lights as { irradiance: number[] }[])[0]!.irradiance = [5, 5, 5];
			(state.sources as { key: string }).key = 'sun@5';
			await state.settle();
			const invalid = state.frame();
			expect(invalid.state).not.toBe('valid');
			expect(invalid.ghostFrames).toBe(0);
			expect(state.controller.stats().lastDependencyProof).toMatchObject({
				outcome: 'invalidate',
				reason: 'changed:sources',
				changed: ['sources'],
				matched: ['epoch', 'capture', 'route', 'shading'],
			});
			await until(
				() => state.controller.stats().published === 2,
				'source-edit publication',
				30_000,
				() => describeCausticLifecycle(state),
			);
			const sourceEdited = state.frame();
			expect(sourceEdited.state).toBe('valid');
			expect(sourceEdited.version).not.toBe(firstVersion);
			expect(sourceEdited.reason).toBeNull();
			expect(state.controller.stats().starts).toBe(2);
			expect(state.worker().causticRequests).toBe(2);

			// Shading edit invalidates the transport product but not receiver geometry.
			state.mirrorMaterial.roughness = 0.15;
			const edited = state.frame();
			expect(edited.state).not.toBe('valid');
			expect(state.controller.stats().lastDependencyProof).toMatchObject({
				outcome: 'invalidate',
				reason: 'changed:shading',
				changed: ['shading'],
			});
			await until(
				() => state.controller.stats().published === 3,
				'shading publication',
				30_000,
				() => describeCausticLifecycle(state),
			);
			expect(state.frame().state).toBe('valid');
			expect(state.controller.stats().reused).toBe(1);
			expect(lastReport(state).lifecycle.receiverGeometryReused).toBe(true);
			expect(Math.max(...SceneWorker.residency)).toBe(1);
			expect(SceneWorker.residency.at(-1)).toBe(0);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('reuses receiver geometry per geometry epoch and evicts it on an epoch change', async () => {
		const state = setup();
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'initial publication');
			const first = lastReport(state);
			expect(first.lifecycle.receiverGeometryReused).toBe(false);
			expect(first.lifecycle.receiverGeometryKey).toBeTruthy();
			expect(first.lifecycle.receiverGeometryCache.builds).toBe(1);
			expect(first.lifecycle.receiverGeometryCache.reuses).toBe(0);
			expect(first.lifecycle.receiverGeometryCache.residentBytesModeled).toBeGreaterThan(0);
			expect(first.timingsMs.receivers).toBeGreaterThanOrEqual(0);
			const key = first.lifecycle.receiverGeometryKey!;

			// Shading change within the same geometry epoch: verified geometry reuse.
			state.mirrorMaterial.roughness = 0.15;
			state.frame();
			await until(() => state.controller.stats().published === 2, 'shading publication');
			expect(state.frame().state).toBe('valid');
			const second = lastReport(state);
			expect(second.lifecycle.receiverGeometryReused).toBe(true);
			expect(second.lifecycle.receiverGeometryKey).toBe(key);
			expect(second.lifecycle.receiverGeometryCache).toMatchObject({
				builds: 1,
				reuses: 1,
				invalidations: 0,
				releases: 0,
			});
			expect(second.lifecycle.receiverGeometryCache.lastProof).toMatchObject({
				artifact: 'receiver-geometry',
				outcome: 'reusable',
				reason: 'unchanged-geometry-dependencies',
				changed: [],
			});
			expect(second.timingsMs.receivers).toBeLessThanOrEqual(first.timingsMs.receivers);

			// Geometry epoch change: the old cached geometry is released and rebuilt.
			state.mirror.position.x = -1.2;
			state.mirror.updateMatrixWorld();
			state.queries.invalidate('source');
			expect(state.frame().state).not.toBe('valid');
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 3, 'epoch publication');
			expect(state.frame().state).toBe('valid');
			const third = lastReport(state);
			expect(third.lifecycle.receiverGeometryReused).toBe(false);
			expect(third.lifecycle.receiverGeometryKey).not.toBe(key);
			expect(third.lifecycle.receiverGeometryCache).toMatchObject({
				builds: 2,
				reuses: 1,
				invalidations: 1,
				releases: 1,
			});
			expect(third.lifecycle.receiverGeometryCache.lastProof?.key).toBe(
				third.lifecycle.receiverGeometryKey,
			);
			expect(third.lifecycle.receiverGeometryCache.residentBytesModeled).toBeGreaterThan(0);
			expect(state.controller.stats().published).toBe(3);
			expect(state.worker().causticRequests).toBe(3);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('executes the explicit studio/no-D1 route with qualified Q, no D1 terms and dependency-keyed reuse', async () => {
		let state!: ReturnType<typeof setup>;
		state = setup(undefined, {
			studio: () => ({ sources: state.sources, reflectance: state.reflectance }),
		});
		try {
			// Before an accepted optical capture exists, no route can start.
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().starts).toBe(0);
			await state.accept();
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().starts).toBe(1);
			await until(() => state.controller.stats().published === 1, 'studio publication');
			const published = state.frame();
			expect(published.state).toBe('valid');
			expect(published.reason, JSON.stringify(published.labels)).toBeNull();
			expect(published.qualified).toBe(true);

			const stats = state.controller.stats();
			expect(stats.route).toBe('studio-no-d1');
			const report = lastReport(state);
			expect(report.route).toBe('studio-no-d1');
			expect(report.lifecycle.route).toBe('studio-no-d1');
			expect(report.labels).toEqual(
				expect.arrayContaining(['studio-no-d1', 'explicit-diffuse-route']),
			);
			expect(report.variability?.meanFlux ?? 0).toBeGreaterThan(0);

			const request = state.controller.read();
			expect(request).not.toBeNull();
			const scope = JSON.parse(JSON.parse(request!.identity.sceneRevision)[0] as string) as string[];
			expect(scope[2]).toBe('studio-no-d1');
			const readback = candidatePayload(state, request!).readback;
			expect(readback.provenance.route).toBe('studio-no-d1');
			expect(readback.qualified).toBe(true);
			expect(readback.causticStatus).toBe('qualified');
			expect(readback.provenance.d1Certificate).toMatchObject({
				kind: 'explicit-no-d1',
				route: 'studio-no-d1',
				reason: 'no-d1-route',
			});
			// Explicit non-D1 route: no ordinary transport terms and no bounce.
			expect(readback.ordinary.patches.firstResponse.every((v) => v === 0)).toBe(true);
			expect(readback.ordinary.patches.bounce.every((v) => v === 0)).toBe(true);
			const causticPatches = readback.caustic.patches;
			expect(causticPatches).not.toBeNull();
			if (causticPatches) {
				expect(causticPatches.bounce.every((v) => v === 0)).toBe(true);
				expect(causticPatches.firstResponse.some((v) => v > 0)).toBe(true);
			}

			// View changes never start work on the studio route.
			for (const view of ['view-b', 'view-c', 'view-a']) expect(state.frame(view).state).toBe('valid');
			expect(state.controller.stats().starts).toBe(1);

			// Shading edit: invalidates shading only, reuses receiver geometry.
			state.mirrorMaterial.roughness = 0.15;
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().lastDependencyProof).toMatchObject({
				reason: 'changed:shading',
				changed: ['shading'],
			});
			await until(() => state.controller.stats().published === 2, 'studio shading publication');
			expect(state.frame().state).toBe('valid');
			expect(state.controller.stats().route).toBe('studio-no-d1');
			expect(lastReport(state).lifecycle.receiverGeometryReused).toBe(true);

			// Source edit: invalidates sources only.
			(state.sources.lights as { irradiance: number[] }[])[0]!.irradiance = [4, 4, 4];
			(state.sources as { key: string }).key = 'sun@4';
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().lastDependencyProof).toMatchObject({
				reason: 'changed:sources',
				changed: ['sources'],
			});
			await until(() => state.controller.stats().published === 3, 'studio source publication');
			expect(state.frame().state).toBe('valid');

			// Capture loss invalidates the retained product: no resurrection on ABA.
			state.queries.invalidate('source');
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().retainedKey).toBeNull();
			await state.accept();
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().starts).toBe(4);
			await until(() => state.controller.stats().published === 4, 'studio republish');
			expect(state.frame().state).toBe('valid');
			expect(state.controller.stats().route).toBe('studio-no-d1');
			expect(state.worker().causticRequests).toBe(4);
			expect(Math.max(...SceneWorker.residency)).toBe(1);
			expect(SceneWorker.residency.at(-1)).toBe(0);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('invalidates a real studio fog-only edit through the shared non-geo resolver', async () => {
		const fogScene = new Scene();
		const light = new DirectionalLight(0xffffff, 10);
		light.position.set(1, 1, 0);
		fogScene.add(light, light.target);
		const fogA: FogVolume = {
			id: 'studio-haze',
			center: [0, 1, 0],
			halfSize: [2, 1, 2],
			yaw: 0,
			density: 0.01,
			albedo: [0.8, 0.8, 0.8],
			g: 0,
		};
		const fogB: FogVolume = { ...fogA, density: 0.05 };
		weatherScenes.set(fogScene, { volumes: [fogA], view: null as never });
		let state!: ReturnType<typeof setup>;
		state = setup(undefined, { studio: () => resolveNonGeoLighting(fogScene, [state.root]) });
		try {
			fogScene.add(state.root);
			fogScene.updateMatrixWorld(true);
			expect(nonGeoRouteAvailable(null)).toBe(true);
			expect(nonGeoRouteAvailable({ preset: 'studio' } as SceneSkySource)).toBe(true);
			expect(nonGeoRouteAvailable({ preset: 'stylized' } as unknown as SceneSkySource)).toBe(false);
			await state.accept();
			expect(state.frame().state).not.toBe('valid');
			await until(() => state.controller.stats().published === 1, 'studio fog publication');
			expect(state.frame().state).toBe('valid');
			expect(state.controller.stats().route).toBe('studio-no-d1');
			const initialKey = resolveNonGeoLighting(fogScene, [state.root])?.sources.key ?? '';
			expect(initialKey).toContain('fog=');

			// Fog-only edit: same punctual lights, shading and geometry; the shared
			// physical source key changes and the old caustic field is invalidated.
			weatherScenes.set(fogScene, { volumes: [fogB], view: null as never });
			const editedKey = resolveNonGeoLighting(fogScene, [state.root])?.sources.key ?? '';
			expect(editedKey).not.toBe(initialKey);
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().lastDependencyProof).toMatchObject({
				outcome: 'invalidate',
				reason: 'changed:sources',
				changed: ['sources'],
				matched: ['epoch', 'capture', 'route', 'shading'],
			});
			await until(() => state.controller.stats().published === 2, 'studio fog publication');
			expect(state.frame().state).toBe('valid');
			expect(state.controller.stats().starts).toBe(2);
			expect(lastReport(state).lifecycle.receiverGeometryReused).toBe(true);
		} finally {
			weatherScenes.delete(fogScene);
			state.dispose();
		}
	}, 120_000);

	it('holds a studio transport rejection fail-closed without hot retry and recovers on capture re-accept', async () => {
		let state!: ReturnType<typeof setup>;
		state = setup(undefined, {
			studio: () => ({ sources: state.sources, reflectance: state.reflectance }),
		});
		try {
			await state.accept();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'studio initial publication');
			expect(state.frame().state).toBe('valid');

			// Start a studio update, then crash the worker mid-update.
			(state.sources as { key: string }).key = 'studio-crash-edit';
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().running).toBe(true);
			state.worker().onerror?.({ message: 'studio worker crash' });
			await until(() => !state.controller.stats().running, 'studio crashed update settled');
			const afterCrash = state.controller.stats().starts;
			expect(state.frame().state).not.toBe('valid');
			// Studio has no D1 serial to resettle: the rejected key is not hot-retried.
			expect(state.controller.stats().starts).toBe(afterCrash);
			expect(state.controller.read()).toBeNull();
			expect(state.controller.stats().starts).toBe(afterCrash);

			// Capture loss clears the blocked key; re-accept starts a fresh update.
			state.queries.invalidate('source');
			expect(state.frame().state).not.toBe('valid');
			await state.accept();
			expect(state.controller.read()).toBeNull();
			await until(() => state.controller.stats().published === 2, 'studio crash recovery publication');
			expect(state.frame().state).toBe('valid');
			expect(state.controller.stats().starts).toBe(afterCrash + 1);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('reuses coarsened receiver geometry across shading and source edits without self-eviction', async () => {
		// Dense enough that every epoch (the coarsened shading and source edits)
		// finds a non-zero caustic path instead of stochastic zero-caustic-rhs.
		const state = setup({
			replicates: 4,
			rootsPerReplicate: 512,
			cellSizeM: 0.0625,
			maxLeaves: 512,
		});
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'coarsened publication');
			expect(state.frame().state).toBe('valid');
			const first = lastReport(state);
			expect(first.cellSizeM).toBe(0.5);
			expect(first.labels).toContain('receiver-coarsened');
			expect(first.variability?.meanFlux ?? 0).toBeGreaterThan(0);
			expect(first.lifecycle.receiverGeometryReused).toBe(false);
			const geometryKey = first.lifecycle.receiverGeometryKey;
			expect(geometryKey).toBeTruthy();
			// The key is the requested budget, not the resolved coarsened cell size.
			const parsed = JSON.parse(geometryKey!) as unknown[];
			expect(parsed[3]).toBe(0.0625);
			expect(first.lifecycle.receiverGeometryCache).toMatchObject({
				builds: 1,
				reuses: 0,
				invalidations: 0,
				releases: 0,
			});

			// Shading edit in the same geometry epoch: reuse the coarsened entry.
			state.mirrorMaterial.roughness = 0.15;
			state.frame();
			await until(() => state.controller.stats().published === 2, 'coarsened shading publication');
			expect(state.frame().state).toBe('valid');
			const second = lastReport(state);
			expect(second.cellSizeM).toBe(0.5);
			expect(second.labels).toContain('receiver-coarsened');
			expect(second.variability?.meanFlux ?? 0).toBeGreaterThan(0);
			expect(second.lifecycle.receiverGeometryReused).toBe(true);
			expect(second.lifecycle.receiverGeometryKey).toBe(geometryKey);
			expect(second.lifecycle.receiverGeometryCache).toMatchObject({
				builds: 1,
				reuses: 1,
				invalidations: 0,
				releases: 0,
			});

			// A brighter source: its light is kept, with the coarsened receivers it lies on.
			(state.sources.lights as { irradiance: number[] }[])[0]!.irradiance = [5, 5, 5];
			(state.sources as { key: string }).key = 'sun@5';
			await state.settle();
			expect(state.frame().state).not.toBe('valid');
			await until(() => state.controller.stats().published === 3, 'coarsened source publication');
			expect(state.frame().state).toBe('valid');
			const third = lastReport(state);
			expect(third.cellSizeM).toBe(0.5);
			expect(third.labels).toContain('receiver-coarsened');
			expect(third.variability?.meanFlux ?? 0).toBeGreaterThan(0);
			expect(third.lifecycle.receiverGeometryReused).toBe(true);
			expect(third.lifecycle.receiverGeometryKey).toBe(geometryKey);
			expect(third.lifecycle.receiverGeometryCache).toMatchObject({
				builds: 1,
				reuses: 1,
				invalidations: 0,
				releases: 0,
			});
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('classifies deterministic zero caustic RHS as retained absent instead of superseded', async () => {
		const state = setup();
		try {
			// Black metal keeps the mirror a qualifying caster (metalness ≥ 0.5)
			// with zero Fresnel response; an IOR of 1 removes the floor surface's
			// residual dielectric lobe too. No forward root can then deposit a
			// caustic RHS, so D1 deterministically reports zero-caustic-rhs.
			state.mirrorMaterial.color.setRGB(0, 0, 0);
			state.mirrorMaterial.needsUpdate = true;
			(state.floorMaterial as unknown as { ior: number }).ior = 1;
			await state.settle();
			state.frame();
			await until(
				() => {
					const stats = state.controller.stats();
					return !stats.running && stats.starts >= 1 && stats.lastStatus !== null;
				},
				'zero-caustic-rhs outcome',
			);
			const refused = state.controller.stats();
			expect(refused.lastStatus).toBe('absent');
			expect(refused.lastReason).toBe('zero-caustic-rhs');
			expect(refused.superseded).toBe(0);
			expect(refused.retainedOutcome).toBe('absent');
			expect(refused.retainedKey).toBeNull();
			const refusedReport = lastReport(state);
			expect(refusedReport.labels).toContain('zero-caustic-rhs');
			expect(refusedReport.casters).toContain(state.mirrorMaterial.uuid);
			expect(refusedReport.variability?.meanFlux ?? -1).toBe(0);
			const refusalStarts = refused.starts;

			// The refusal is keyed to verified dependencies and survives a D1
			// transition on the same key without superseded retry suppression.
			state.unsettle();
			expect(state.frame().state).not.toBe('valid');
			await state.settle();
			expect(state.frame().state).not.toBe('valid');
			const reused = state.controller.stats();
			expect(reused.starts).toBe(refusalStarts);
			expect(reused.outcomeReused).toBe(1);
			expect(reused.retainedOutcome).toBe('absent');
			expect(reused.lastReason).toBe('zero-caustic-rhs');

			// A shading edit without a D1 serial advance still starts a fresh update.
			state.mirrorMaterial.roughness = 0.15;
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().starts).toBe(refusalStarts + 1);
			await until(
				() => {
					const stats = state.controller.stats();
					return (
						!stats.running && stats.starts === refusalStarts + 1 && stats.lastStatus !== null
					);
				},
				'zero-caustic-rhs shading edit outcome',
			);
			expect(state.controller.stats().lastStatus).toBe('absent');
			expect(state.controller.stats().lastReason).toBe('zero-caustic-rhs');
			expect(state.controller.stats().superseded).toBe(0);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('shares the transport shading memo between the G3 stage and controller on D1-coupled frames', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		const root = new Group();
		const material = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
		root.add(new Mesh(new PlaneGeometry(1, 1), material));
		root.updateMatrixWorld(true);
		const world = new Scene();
		const camera = new PerspectiveCamera(40, 1.5, 0.1, 100);
		camera.updateMatrixWorld();
		const epoch = { project: 'p', source: 1, assets: 1, acceptance: 1 };
		let settled: D1Settled = {
			serial: 1,
			sources: { sky: null, lights: [], key: 'sun' } as unknown as D1Settled['sources'],
			reflectance: [[material.uuid, { rho: [0, 0, 0], labels: [] }]],
			labels: [],
		};
		const shared = createTransportShadingMemo();
		const controller = createCausticController({
			client: {
				epoch: () => epoch,
				dependencyKey: () => 'dep-1',
				caustic: () => new Promise<CausticOutcome>(() => {}),
			},
			settled: () => settled,
			roots: () => [root],
			invalidate: () => {},
			shadingMemo: shared,
		});
		const traceJobs: TraceJob[] = [];
		const stage = createG3Stage({
			client: {
				epoch: () => epoch,
				trace: (job) => {
					traceJobs.push(job);
					return new Promise<never>(() => {});
				},
			},
			scene: () => world,
			camera: () => camera,
			roots: () => [root],
			settled: () => settled,
			size: () => [48, 32],
			caustic: { surface: 'stage', read: () => controller.read() },
			invalidate: () => {},
			shadingMemo: shared,
		});
		try {
			// The controller reads first in the stage frame; the stage's own shading
			// call then reuses the same D1-serial-keyed memo entry.
			stage.frame();
			expect(shared.stats()).toMatchObject({ builds: 1, reuses: 1 });
			expect(stage.stats().shadingMemo).toMatchObject({ builds: 1, reuses: 1 });
			expect(controller.stats().starts).toBe(1);
			const key = controller.stats().key;
			expect(key).toBeTruthy();

			// A D1 serial-only resettle builds one shared entry (not one per caller)
			// while the controller's physical dependency key stays fixed.
			settled = { ...settled, serial: 2 };
			stage.frame();
			expect(shared.stats()).toMatchObject({ builds: 2, reuses: 2 });
			expect(controller.stats().key).toBe(key);
			expect(controller.stats().starts).toBe(1);

			vi.advanceTimersByTime(REST_MS + 1);
			stage.frame();
			expect(traceJobs).toHaveLength(1);
			expect(traceJobs[0]!.shading).toEqual(shared(participants([root]), settled).table);
			expect(shared.stats().builds).toBe(2);
		} finally {
			stage.dispose();
			controller.dispose();
			vi.useRealTimers();
		}
	});

	it('releases receiver geometry when a snapshot epoch change ends in an early admission refusal', async () => {
		const state = setup();
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'initial publication');
			const first = lastReport(state);
			expect(first.lifecycle.receiverGeometryCache.residentKey).not.toBeNull();
			expect(first.lifecycle.receiverGeometryCache.residentBytesModeled).toBeGreaterThan(0);

			// Remove the only caustic caster and commit a new snapshot epoch. The
			// new update exits at admission (`no-caustic-caster`), before receivers.
			state.mirror.removeFromParent();
			state.root.updateMatrixWorld(true);
			state.queries.invalidate('source');
			expect(state.frame().state).not.toBe('valid');
			await state.settle();
			state.frame();
			await until(
				() => state.controller.stats().absent >= 1 || state.controller.stats().withheld >= 1,
				'early admission refusal',
			);
			expect(state.controller.stats().lastStatus).toBe('absent');
			expect(state.controller.stats().lastReason).toBe('no-caustic-caster');
			const refused = lastReport(state);
			expect(refused.labels).toContain('no-caustic-caster');
			expect(refused.lifecycle.receiverGeometryCache.residentKey).toBeNull();
			expect(refused.lifecycle.receiverGeometryCache.residentBytesModeled).toBe(0);
			expect(refused.lifecycle.receiverGeometryCache.releases).toBeGreaterThanOrEqual(1);
			await until(() => SceneWorker.residency.at(-1) === 0, 'early refusal releases worker');
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('recovers failed and worker-side cancelled outcomes on D1 resettlement without hot retry', async () => {
		const root = new Group();
		const mirrorMat = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
		root.add(new Mesh(new PlaneGeometry(1, 1), mirrorMat));
		const epoch = { project: 'p', source: 1, assets: 1, acceptance: 1 };
		let settled: D1Settled | null = {
			serial: 1,
			sources: { sky: null, lights: [], key: 'sun' } as unknown as D1Settled['sources'],
			reflectance: [[mirrorMat.uuid, { rho: [0, 0, 0], labels: [] }]],
			labels: [],
		};
		const calls: { resolve: (outcome: CausticOutcome) => void; signal?: AbortSignal; job: CausticJob }[] = [];
		const client: CausticControllerClient = {
			epoch: () => epoch,
			dependencyKey: () => 'dep-1',
			caustic: (job, _dependency, signal) =>
				new Promise<CausticOutcome>((resolve) => calls.push({ resolve, signal, job })),
		};
		const controller = createCausticController({
			client,
			settled: () => settled,
			roots: () => [root],
			invalidate: () => {},
		});
		const published = {
			status: 'published' as const,
			epoch,
			sourcesKey: 'sun',
			candidate: { readback: {} as never, field: {} as never, mesh: {} as never, bindings: [] },
			identity: {} as never,
			reflectance: [],
			casterKey: 'mirror',
			maxCasterRoughness: 0,
			report: { cellSizeM: 0.25 } as never,
		};
		try {
			// Failed execution: fail closed, never retain as a refusal, no hot retry.
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(1);
			calls.shift()!.resolve({
				status: 'failed',
				epoch,
				reason: 'worker-caustic-error',
				detail: 'boom',
			});
			await Promise.resolve();
			await Promise.resolve();
			expect(controller.stats().failed).toBe(1);
			expect(controller.stats().retainedOutcome).toBeNull();
			expect(controller.stats().key).toBeNull();
			expect(controller.stats().running).toBe(false);
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(1);

			// The next D1 serial recovers cleanly instead of returning a retained refusal.
			settled = { ...settled, serial: 2 };
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(2);
			const cancelledCall = calls.shift()!;
			expect(cancelledCall.signal?.aborted).toBe(false);
			cancelledCall.resolve({ status: 'cancelled', epoch, reason: 'worker-side-cancel' });
			await Promise.resolve();
			await Promise.resolve();
			expect(controller.stats().cancelled).toBe(1);
			expect(controller.stats().retainedOutcome).toBeNull();
			expect(controller.stats().key).toBeNull();
			expect(controller.stats().running).toBe(false);
			// Worker-side cancellation without a main-side abort must not strand the key.
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(2);

			// The next D1 serial recovers cleanly and publishes.
			settled = { ...settled, serial: 3 };
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(3);
			calls.shift()!.resolve(published);
			await Promise.resolve();
			await Promise.resolve();
			expect(controller.stats().published).toBe(1);
			expect(controller.read()).not.toBeNull();
		} finally {
			controller.dispose();
		}
	});

	it('invalidates on weather, remote-blocker and alpha-asset arrivals without stale presentation', async () => {
		const state = setup();
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'initial publication');
			expect(state.frame().state).toBe('valid');

			// Weather / fog: source key changes.
			(state.sources as { key: string }).key = 'sun+fog';
			await state.settle();
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().lastDependencyProof).toMatchObject({
				reason: 'changed:sources',
				changed: ['sources'],
			});
			await until(() => state.controller.stats().published === 2, 'weather publication');
			expect(state.frame().state).toBe('valid');

			// Remote blocker arrives: new epoch/geometry capture, receiver geometry rebuild.
			const blockerMaterial = new MeshStandardMaterial({ metalness: 1, roughness: 0.4 });
			(blockerMaterial as unknown as { uuid: string }).uuid = 'remote-blocker-material';
			const blocker = new Mesh(new PlaneGeometry(0.7, 0.7), blockerMaterial);
			blocker.uuid = 'remote-blocker';
			blocker.position.set(0.4, 1.5, 0.1);
			blocker.rotation.y = Math.PI / 2;
			state.root.add(blocker);
			state.root.updateMatrixWorld(true);
			state.reflectance.push([blockerMaterial.uuid, { rho: [0, 0, 0], labels: [] }]);
			const geometryKeyBefore = lastReport(state).lifecycle.receiverGeometryKey;
			state.queries.invalidate('source');
			expect(state.frame().state).not.toBe('valid');
			await state.settle();
			expect(state.frame().state).not.toBe('valid');
			await until(
				() => {
					const stats = state.controller.stats();
					return (
						stats.published === 3 ||
						(!stats.running && stats.starts >= 3 && stats.lastStatus !== null)
					);
				},
				'blocker outcome',
			);
			expect(state.controller.stats().lastStatus).toBe('published');
			const blockerStatus = state.frame();
			expect(blockerStatus.state).toBe('valid');
			expect(blockerStatus.ghostFrames).toBe(0);
			const blockerReport = lastReport(state);
			expect(blockerReport.lifecycle.receiverGeometryReused).toBe(false);
			expect(blockerReport.lifecycle.receiverGeometryKey).not.toBe(geometryKeyBefore);
			expect(state.controller.stats().lastDependencyProof?.changed).toEqual([]);

			// Alpha-material asset arrival: capture/material identity changes.
			state.floorMaterial.alphaTest = 0.5;
			state.floorMaterial.needsUpdate = true;
			state.queries.invalidate('assets');
			expect(state.frame().state).not.toBe('valid');
			await state.settle();
			expect(state.frame().state).not.toBe('valid');
			await until(() => state.controller.stats().published === 4, 'alpha publication');
			const alphaStatus = state.frame();
			expect(alphaStatus.state).toBe('valid');
			expect(alphaStatus.ghostFrames).toBe(0);
			expect(lastReport(state).lifecycle.receiverGeometryReused).toBe(false);
			expect(state.controller.stats().published).toBe(4);
			expect(SceneWorker.residency.at(-1)).toBe(0);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('recovers after accepted-state capture restore and converges a source scrub with no stale layer', async () => {
		const state = setup();
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'initial publication');
			const initial = state.frame();
			expect(initial.state).toBe('valid');
			const firstVersion = initial.version;

			// Start an edit, then restore the accepted state by capture loss and fresh
			// acceptance (the harness has no UI Escape action; this exercises the
			// controller cancel/clear path).
			state.mirrorMaterial.roughness = 0.15;
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().running).toBe(true);
			state.mirrorMaterial.roughness = 0;
			state.mirrorMaterial.needsUpdate = true;
			state.queries.invalidate('source');
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().running).toBe(false);
			expect(state.controller.stats().retainedKey).toBeNull();
			await state.settle();
			expect(state.frame().state).not.toBe('valid');
			await until(() => state.controller.stats().published === 2, 'post-escape publication');
			const recovered = state.frame();
			expect(recovered.state).toBe('valid');
			expect(recovered.ghostFrames).toBe(0);
			expect(recovered.version).not.toBe(firstVersion);
			expect(state.controller.stats().staleRejected + state.controller.stats().cancelled).toBeGreaterThanOrEqual(1);
			const startsBeforeScrub = state.controller.stats().starts;

			// Source scrub: each new key fails closed and supersedes the in-flight work;
			// only the final accepted key presents.
			for (const key of ['sun@2', 'sun@3', 'sun@4', 'sun@5', 'sun@6']) {
				(state.sources as { key: string }).key = key;
				await state.settle();
				const status = state.frame();
				expect(status.state, key).not.toBe('valid');
				expect(status.ghostFrames, key).toBe(0);
			}
			await until(() => {
				const stats = state.controller.stats();
				return (
					!stats.running &&
					stats.retainedKey !== null &&
					stats.retainedKey.includes('sun@6') &&
					stats.lastDependencyProof?.key === stats.retainedKey &&
					stats.lastDependencyProof.outcome === 'reusable'
				);
			}, 'scrub convergence');
			const settled = state.frame();
			expect(settled.state).toBe('valid');
			expect(settled.reason).toBeNull();
			expect(settled.ghostFrames).toBe(0);
			expect(lastReport(state).labels).not.toContain('stale');
			expect(state.controller.stats().starts).toBe(startsBeforeScrub + 5);
			expect(
				state.controller.stats().staleRejected +
					state.controller.stats().cancelled +
					state.controller.stats().superseded,
			).toBeGreaterThanOrEqual(5);
			expect(Math.max(...SceneWorker.residency)).toBe(1);
			expect(SceneWorker.residency.at(-1)).toBe(0);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('withholds cleanly under a constrained budget and holds no stale layer or residency', async () => {
		const geometryState = setup({
			replicates: 2,
			rootsPerReplicate: 32,
			cellSizeM: 0.25,
			maxLeaves: 1,
		});
		try {
			await geometryState.settle();
			expect(geometryState.frame().state).not.toBe('valid');
			await until(
				() =>
					geometryState.controller.stats().withheld === 1 ||
					geometryState.controller.stats().absent === 1,
				'receiver budget refusal',
			);
			const refused = geometryState.controller.stats();
			expect(refused.lastStatus).toBe('withheld');
			expect(refused.lastReason).toBe('receiver-leaf-budget-exceeded');
			expect(lastReport(geometryState).labels).toContain('receiver-leaf-budget-exceeded');
			expect(lastReport(geometryState).lifecycle.receiverGeometryKey).toBeNull();
			expect(lastReport(geometryState).lifecycle.receiverGeometryCache.builds).toBe(0);
			const after = geometryState.frame();
			expect(after.state).not.toBe('valid');
			expect(after.ghostFrames).toBe(0);
			await until(() => SceneWorker.residency.at(-1) === 0, 'geometric refusal releases worker');

			// A D1 transition with unchanged physical dependencies reuses the refusal
			// instead of recomputing transport or receiver geometry.
			geometryState.unsettle();
			expect(geometryState.frame().state).not.toBe('valid');
			await geometryState.settle();
			expect(geometryState.frame().state).not.toBe('valid');
			const retained = geometryState.controller.stats();
			expect(retained.starts).toBe(refused.starts);
			expect(retained.withheld).toBe(refused.withheld);
			expect(retained.outcomeReused).toBe(1);
			expect(retained.retainedOutcome).toBe('withheld');
			expect(retained.lastReason).toBe('receiver-leaf-budget-exceeded');
			expect(retained.lastDependencyProof).toMatchObject({
				outcome: 'reusable',
				reason: 'unchanged-physical-dependencies',
				verified: true,
				matched: ['epoch', 'capture', 'route', 'sources', 'shading'],
				changed: [],
			});

			// A physical dependency change still starts a new attempt.
			geometryState.mirrorMaterial.roughness = 0.15;
			expect(geometryState.frame().state).not.toBe('valid');
			expect(geometryState.controller.stats().starts).toBe(refused.starts + 1);
			await until(() => geometryState.controller.stats().withheld === 2, 'second refusal');
			await until(() => SceneWorker.residency.at(-1) === 0, 'second refusal releases worker');
		} finally {
			geometryState.dispose();
		}

		const forwardState = setup({
			replicates: 2,
			rootsPerReplicate: 32,
			cellSizeM: 0.25,
			cpuBytes: 1024,
		});
		try {
			await forwardState.settle();
			expect(forwardState.frame().state).not.toBe('valid');
			await until(
				() =>
					forwardState.controller.stats().withheld === 1 ||
					forwardState.controller.stats().absent === 1,
				'forward budget refusal',
			);
			const refused = forwardState.controller.stats();
			expect(refused.lastStatus).toBe('withheld');
			expect(refused.lastReason).toMatch(/^forward-/);
			expect(lastReport(forwardState).labels).toContain(refused.lastReason!);
			expect(lastReport(forwardState).lifecycle.receiverGeometryKey).toBeTruthy();
			const after = forwardState.frame();
			expect(after.state).not.toBe('valid');
			expect(after.ghostFrames).toBe(0);
			await until(() => SceneWorker.residency.at(-1) === 0, 'forward refusal releases worker');
		} finally {
			forwardState.dispose();
		}
	}, 120_000);

	it('cold replay in a fresh module scope reproduces the identical receiver geometry and caustic field', async () => {
		const coldBudget = { replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25 };
		// A fresh module scope is the production cold start: project scope, epoch and
		// sampling identities restart from the same values in both replays.
		const coldRun = async () => {
			vi.resetModules();
			const harness = await import('./stage-6a-worker-harness');
			const state = harness.setup(coldBudget, { deterministicMaterials: true });
			try {
				await state.settle();
				state.frame();
				await harness.until(
					() => state.controller.stats().published === 1,
					'cold replay publication',
				);
				expect(state.frame().state).toBe('valid');
				const request = state.controller.read();
				expect(request).not.toBeNull();
				const report = state.controller.stats().lastReport!;
				const payload = candidatePayload(state, request!);
				return { request: request!, report, payload, signature: fieldSignature(payload.field) };
			} finally {
				state.dispose();
			}
		};
		const replayA = await coldRun();
		const replayB = await coldRun();
		const fieldA = replayA.payload.field;
		const fieldB = replayB.payload.field;
		const readbackA = replayA.payload.readback;
		const readbackB = replayB.payload.readback;

		// Bit-identical cold parity for every field cell and deterministic contract.
		expect(replayB.signature).toEqual(replayA.signature);
		expect([...fieldB.cellIds]).toEqual([...fieldA.cellIds]);
		expect(fieldB.method).toBe(fieldA.method);
		expect(fieldB.basisKey).toBe(fieldA.basisKey);
		expect([...fieldB.channelUnits]).toEqual([...fieldA.channelUnits]);
		expect(replayB.payload.bindings.map((b) => b.patchKey)).toEqual(
			replayA.payload.bindings.map((b) => b.patchKey),
		);
		expect(replayB.request.identity.sceneRevision).toBe(replayA.request.identity.sceneRevision);
		expect(readbackB.provenance.snapshotKey).toBe(readbackA.provenance.snapshotKey);
		expect(readbackB.provenance.basisKey).toBe(readbackA.provenance.basisKey);
		expect(readbackB.causticStatus).toBe('qualified');
		expect(readbackB.qualified).toBe(true);
		const patchesA = readbackA.caustic.patches;
		const patchesB = readbackB.caustic.patches;
		expect(patchesA).not.toBeNull();
		expect(patchesB).not.toBeNull();
		if (patchesA && patchesB) {
			expect(Array.from(patchesB.firstResponse)).toEqual(Array.from(patchesA.firstResponse));
			expect(Array.from(patchesB.bounce)).toEqual(Array.from(patchesA.bounce));
		}
		expect(replayB.report.modes).toEqual(replayA.report.modes);
		expect(replayB.report.casters).toEqual(replayA.report.casters);
		expect(replayB.report.sources).toEqual(replayA.report.sources);
		expect(replayB.report.cellSizeM).toBe(replayA.report.cellSizeM);
		expect(replayB.report.roots).toBe(replayA.report.roots);
		const certA = readbackA.provenance.d1Certificate;
		const certB = readbackB.provenance.d1Certificate;
		expect(certB.kind).toBe(certA.kind);
		if (certA.kind === 'd1-physical' && certB.kind === 'd1-physical') {
			expect(certB.status).toBe(certA.status);
			expect(certB.quality).toBe(certA.quality);
		}
		expect(replayA.report.variability?.meanFlux ?? 0).toBeGreaterThan(0);
		expect(replayB.report.variability?.meanFlux).toBeCloseTo(replayA.report.variability!.meanFlux, 12);
		expect(replayB.report.variability?.perSource).toEqual(replayA.report.variability?.perSource);
	}, 120_000);

	it('represents two punctual sources separately and invalidates when one gain changes', async () => {
		let moonGain = 2.5;
		let state!: ReturnType<typeof setup>;
		state = setup({ replicates: 4, rootsPerReplicate: 2048, cellSizeM: 0.25 }, {
			studio: () => ({
				sources: {
					sky: null,
					key: `studio-two-source@${moonGain}`,
					lights: [
						...(state.sources.lights as unknown[]),
						{
							kind: 'distant',
							key: 'moon',
							direction: [0.8, 0.6, 0],
							irradiance: [moonGain, moonGain, moonGain],
						},
					],
				} as typeof state.sources,
				reflectance: state.reflectance,
			}),
		});
		try {
			await state.accept();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'two-source publication');
			expect(state.frame().state).toBe('valid');
			// Compare settled (100%) estimates, not the 12.5% first-valid stage.
			await until(
				() => !state.controller.stats().running,
				'two-source refinement idle',
				100_000,
				() => describeCausticLifecycle(state),
			);
			const first = lastReport(state);
			expect(first.labels).not.toContain('refining');
			expect(first.sources).toEqual(expect.arrayContaining(['sun', 'moon']));
			const before = first.variability;
			expect(before).not.toBeNull();
			expect(before!.perSource.sun?.flux ?? 0).toBeGreaterThan(0);
			expect(before!.perSource.moon?.flux ?? 0).toBeGreaterThan(0);
			expect(before!.meanFlux).toBeCloseTo(
				before!.perSource.sun!.flux + before!.perSource.moon!.flux,
				6,
			);
			expect(before!.perSource.sun?.standardError ?? -1).toBeGreaterThanOrEqual(0);

			// Change the moon gain by 2x: new source key, new publication, both sources still present.
			moonGain = 5;
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().lastDependencyProof).toMatchObject({
				reason: 'changed:sources',
				changed: ['sources'],
			});
			await until(() => state.controller.stats().published === 2, 'two-source gain publication');
			expect(state.frame().state).toBe('valid');
			await until(
				() => !state.controller.stats().running,
				'two-source gain refinement idle',
				100_000,
				() => describeCausticLifecycle(state),
			);
			expect(lastReport(state).labels).not.toContain('refining');
			const after = lastReport(state).variability;
			expect(after).not.toBeNull();
			expect(after!.perSource.sun?.flux ?? 0).toBeGreaterThan(0);
			expect(after!.perSource.moon?.flux ?? 0).toBeGreaterThan(
				(before!.perSource.moon?.flux ?? 0) * 1.4,
			);
			expect(state.controller.stats().route).toBe('studio-no-d1');
			expect(SceneWorker.residency.at(-1)).toBe(0);
		} finally {
			state.dispose();
		}
	}, 300_000);

	it('withholds with webgpu-required on an observed non-WebGPU backend', () => {
		let backend: string | null = 'webgl2';
		const controller = createCausticController({
			client: {
				epoch: () => ({ project: 'p', source: 1, assets: 1, acceptance: 1 }),
				dependencyKey: () => 'dep-1',
				caustic: () => {
					throw new Error('G4 must not start on a non-WebGPU backend');
				},
			},
			settled: () => null,
			roots: () => [],
			invalidate: () => {},
			backend: () => backend,
		});
		try {
			expect(controller.read()).toBeNull();
			expect(controller.read()).toBeNull();
			expect(controller.stats()).toMatchObject({
				starts: 0,
				withheld: 1,
				lastStatus: 'withheld',
				lastReason: 'webgpu-required',
				retainedOutcome: null,
				retainedKey: null,
			});
			backend = null;
			expect(controller.read()).toBeNull();
			expect(controller.stats().withheld).toBe(1);
		} finally {
			controller.dispose();
		}
	});
});

/**
 * Stage 6a · production integration through the real worker boundary.
 *
 * `createWorldOpticalQueries` is the production client; the worker endpoint
 * runs the production scene host in-process (payloads are encoded and decoded
 * exactly as across a real worker), so D1, the caustic producer and the G3
 * trace host share one resident scene. The main-thread caustic controller and
 * publication binding are the production ones. The W8 sequences below drive
 * edits, epochs, supersession, crash and disposal through that path.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	createCausticController,
	type CausticControllerClient,
} from '$lib/render/g4/caustic-controller';
import type { CausticJob, CausticOutcome } from '$lib/render/g4/caustic-producer';
import type { D1Settled } from '$lib/render/skylight/bounce-d1';
import { Group, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { SceneWorker, setup, until } from './stage-6a-worker-harness';

/** Merge-queue fast shards run this multi-transition case beside CPU-heavy files. */
const TRANSITION_WAIT_MS = 90_000;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('Stage 6a production integration (real worker host)', () => {
	it('publishes through the worker, holds on orbit, withholds on edits and never shows wrong-epoch light', async () => {
		const state = setup();
		try {
			// Nothing before D1 settles: G4 never runs ahead of its coupling.
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().starts).toBe(0);
			await state.settle();
			state.frame();
			expect(state.controller.stats().starts).toBe(1);
			await until(() => state.controller.stats().published === 1, 'first publication');
			const published = state.frame();
			expect(published.reason, JSON.stringify(published.labels)).toBeNull();
			expect(published.state).toBe('valid');
			expect(state.installs).toHaveLength(1);
			expect(state.invalidations()).toBeGreaterThan(0);

			// Orbit and resize: views change, no solve starts, the layer stays valid.
			for (const view of ['view-b', 'view-c', 'view-a']) {
				expect(state.frame(view).state).toBe('valid');
			}
			expect(state.controller.stats().starts).toBe(1);
			expect(state.worker().causticRequests).toBe(1);

			// Material edit: the mirror becomes rough. The layer is withheld at once
			// (strict valid→invalid), and the new update reports no caster.
			state.mirrorMaterial.roughness = 0.6;
			const edited = state.frame();
			expect(edited.state).not.toBe('valid');
			expect(edited.ghostFrames).toBe(0);
			await until(() => state.controller.stats().absent === 1, 'rough mirror absent');
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().lastReason).toBe('no-caustic-caster');

			// Undo (ABA): the original response returns; a cold update republishes.
			state.mirrorMaterial.roughness = 0;
			state.frame();
			await until(() => state.controller.stats().published === 2, 'undo republish');
			expect(state.frame().state).toBe('valid');

			// Accepted-epoch change: the held result belongs to the old epoch and is
			// withheld until D1 settles on the new one and G4 republishes for it.
			state.mirror.position.x = -1.2;
			state.mirror.updateMatrixWorld();
			state.queries.invalidate('source');
			expect(state.frame().state).not.toBe('valid');
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 3, 'new-epoch publication');
			expect(state.frame().state).toBe('valid');
			expect(state.frame().ghostFrames).toBe(0);
			// A source edit keeps the optics capture but is a new update: the binding
			// must install it as a new revision, never fail closed as an in-place edit.
			(state.sources.lights as { irradiance: number[] }[])[0]!.irradiance = [5, 5, 5];
			(state.sources as { key: string }).key = 'sun@5';
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 4, 'source-edit publication');
			const sourceEdited = state.frame();
			expect(sourceEdited.state).toBe('valid');
			expect(sourceEdited.reason).toBeNull();
			// One G4 producer resident at a time, and none once settled.
			expect(Math.max(...SceneWorker.residency)).toBe(1);
			expect(SceneWorker.residency.at(-1)).toBe(0);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('rejects superseded results and keeps one resident producer under rapid edits', async () => {
		const state = setup();
		try {
			await state.settle();
			for (let i = 0; i < 4; i++) {
				state.mirrorMaterial.roughness = i % 2 === 0 ? 0.05 : 0.1;
				state.frame();
				await new Promise((resolve) => setTimeout(resolve, 3));
			}
			const lastKey = state.controller.stats().key;
			await until(() => !state.controller.stats().running, 'settled after rapid edits');
			const stats = state.controller.stats();
			expect(stats.starts).toBe(4);
			expect(stats.staleRejected + stats.cancelled).toBeGreaterThanOrEqual(3);
			expect(stats.published).toBe(1);
			expect(stats.key).toBe(lastKey);
			expect(state.frame().state).toBe('valid');
			expect(Math.max(...SceneWorker.residency)).toBe(1);
			expect(SceneWorker.residency.at(-1)).toBe(0);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('recovers from a worker crash through D1 resettlement, and disposal leaves nothing resident', async () => {
		const state = setup();
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'first publication');
			const first = state.worker();
			// A crash mid-update: the replacement worker has no settled D1, so G4
			// waits for D1 to settle there rather than publishing on a lost solve.
			state.mirrorMaterial.roughness = 0.1;
			state.frame();
			first.onerror?.({ message: 'crash' });
			await until(() => !state.controller.stats().running, 'crashed update settled');
			expect(state.frame().state).not.toBe('valid');
			await state.settle();
			expect(state.worker()).not.toBe(first);
			state.frame();
			await until(() => state.controller.stats().published === 2, 'post-crash publication');
			expect(state.frame().state).toBe('valid');

			// Disposal mid-update: nothing publishes afterwards, the worker releases.
			state.mirrorMaterial.roughness = 0.05;
			state.frame();
			expect(state.controller.stats().running).toBe(true);
			state.controller.dispose();
			expect(state.controller.read()).toBeNull();
			await until(() => SceneWorker.residency.at(-1) === 0, 'worker released');
			expect(state.controller.stats().published).toBe(2);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('fails closed and aborts in-flight work during d1 === null across source, gain, albedo, weather and studio-sky transitions', async () => {
		const state = setup();
		try {
			await state.settle();
			state.frame();
			await until(
				() => state.controller.stats().published === 1,
				'initial publication',
				TRANSITION_WAIT_MS,
			);
			expect(state.frame().state).toBe('valid');

			// 1. Source transition while D1 is unsettled: read() returns null and clears current.
			state.unsettle();
			expect(state.controller.read()).toBeNull();
			expect(state.frame().state).not.toBe('valid');
			(state.sources as { key: string }).key = 'sun-moved';
			await state.settle();
			state.frame();
			await until(
				() => state.controller.stats().published === 2,
				'source transition',
				TRANSITION_WAIT_MS,
			);
			expect(state.frame().state).toBe('valid');

			// 2. Gain transition while a caustic job is in flight: unsettle aborts in-flight work.
			state.mirrorMaterial.roughness = 0.05;
			state.frame();
			expect(state.controller.stats().running).toBe(true);
			state.unsettle();
			expect(state.controller.read()).toBeNull();
			expect(state.controller.stats().running).toBe(false);
			expect(state.frame().state).not.toBe('valid');
			(state.sources.lights as { irradiance: number[] }[])[0]!.irradiance = [8, 8, 8];
			(state.sources as { key: string }).key = 'sun@8';
			await state.settle();
			state.frame();
			await until(
				() => state.controller.stats().published === 3,
				'gain transition',
				TRANSITION_WAIT_MS,
			);
			expect(state.frame().state).toBe('valid');

			// 3. Albedo transition: unsettle fails closed immediately.
			state.unsettle();
			expect(state.controller.read()).toBeNull();
			expect(state.frame().state).not.toBe('valid');
			state.reflectance[0]![1].rho = [0.6, 0.6, 0.6];
			await state.settle();
			state.frame();
			await until(
				() => state.controller.stats().published === 4,
				'albedo transition',
				TRANSITION_WAIT_MS,
			);
			expect(state.frame().state).toBe('valid');

			// 4. Weather transition: unsettle fails closed immediately.
			state.unsettle();
			expect(state.controller.read()).toBeNull();
			expect(state.frame().state).not.toBe('valid');
			(state.sources as { key: string }).key = 'sun@8+fog';
			await state.settle();
			state.frame();
			await until(
				() => state.controller.stats().published === 5,
				'weather transition',
				TRANSITION_WAIT_MS,
			);
			expect(state.frame().state).toBe('valid');

			// 5. Geographic-to-studio sky switch (d1 stays null): fails closed and starts no work.
			const startsBeforeStudio = state.controller.stats().starts;
			state.unsettle();
			expect(state.controller.read()).toBeNull();
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().starts).toBe(startsBeforeStudio);
			await until(
				() => SceneWorker.residency.at(-1) === 0,
				'worker idle after unsettle',
				TRANSITION_WAIT_MS,
			);
		} finally {
			state.dispose();
		}
	}, 180_000);

	it('does not resurrect pre-drop caustics on optical-capture ABA while d1 is null', async () => {
		const root = new Group();
		const mirrorMat = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
		root.add(new Mesh(new PlaneGeometry(1, 1), mirrorMat));
		const epoch = { project: 'p', source: 1, assets: 1, acceptance: 1 };
		let dependency: string | null = 'dep-A';
		let settled: D1Settled | null = {
			serial: 1,
			sources: { sky: null, lights: [], key: 'sun' } as unknown as D1Settled['sources'],
			reflectance: [[mirrorMat.uuid, { rho: [0, 0, 0], labels: [] }]],
			labels: [],
		};
		const pending: ((outcome: CausticOutcome) => void)[] = [];
		const client: CausticControllerClient = {
			epoch: () => epoch,
			dependencyKey: () => dependency,
			caustic: () => new Promise<CausticOutcome>((resolve) => pending.push(resolve)),
		};
		const controller = createCausticController({
			client,
			settled: () => settled,
			roots: () => [root],
			invalidate: () => {},
		});
		try {
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(1);
			pending.shift()!({
				status: 'published',
				epoch,
				sourcesKey: 'sun',
				candidate: { readback: {} as never, field: {} as never, mesh: {} as never, bindings: [] },
				identity: {} as never,
				reflectance: [],
				casterKey: 'mirror',
				maxCasterRoughness: 0,
				report: { cellSizeM: 0.25 } as never,
			});
			await Promise.resolve();
			expect(controller.read()).not.toBeNull();

			// Capture drops and D1 is unsettled: must fail closed.
			dependency = null;
			settled = null;
			expect(controller.read()).toBeNull();

			// Capture returns to the exact same dependency while D1 is still null: no resurrection.
			dependency = 'dep-A';
			expect(controller.read()).toBeNull();

			// Even when D1 returns with the same serial, pre-drop current is gone and a new solve starts.
			settled = {
				serial: 1,
				sources: { sky: null, lights: [], key: 'sun' } as unknown as D1Settled['sources'],
				reflectance: [[mirrorMat.uuid, { rho: [0, 0, 0], labels: [] }]],
				labels: [],
			};
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(2);
		} finally {
			controller.dispose();
		}
	});

	it('invalidates synchronously on material/roughness edit while retryAfter is active', async () => {
		const root = new Group();
		const mirrorMat = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
		root.add(new Mesh(new PlaneGeometry(1, 1), mirrorMat));
		const epoch = { project: 'p', source: 1, assets: 1, acceptance: 1 };
		const settled: D1Settled = {
			serial: 1,
			sources: { sky: null, lights: [], key: 'sun' } as unknown as D1Settled['sources'],
			reflectance: [[mirrorMat.uuid, { rho: [0, 0, 0], labels: [] }]],
			labels: [],
		};
		const calls: { job: CausticJob; signal?: AbortSignal; resolve: (o: CausticOutcome) => void }[] =
			[];
		const client: CausticControllerClient = {
			epoch: () => epoch,
			dependencyKey: () => 'dep-1',
			caustic: (job, _dep, signal) =>
				new Promise<CausticOutcome>((resolve) => calls.push({ job, signal, resolve })),
		};
		const controller = createCausticController({
			client,
			settled: () => settled,
			roots: () => [root],
			invalidate: () => {},
		});
		try {
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(1);
			// Supersede attempt 1 -> sets retryAfter for serial 1.
			calls.shift()!.resolve({ status: 'superseded', epoch, reason: 'd1-unsettled' });
			await Promise.resolve();
			expect(controller.stats().superseded).toBe(1);
			// Unchanged inputs on same serial: no hot retry.
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(1);

			// Material/roughness edit while retryAfter is active: clears retryAfter and starts fresh.
			mirrorMat.roughness = 0.15;
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(2);
			expect(controller.stats().running).toBe(true);
		} finally {
			controller.dispose();
		}
	});

	it('restarts the caustic solve after worker rejection even when all dependency keys are unchanged', async () => {
		const root = new Group();
		const mirrorMat = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
		root.add(new Mesh(new PlaneGeometry(1, 1), mirrorMat));
		const epoch = { project: 'p', source: 1, assets: 1, acceptance: 1 };
		let settled: D1Settled = {
			serial: 1,
			sources: { sky: null, lights: [], key: 'sun' } as unknown as D1Settled['sources'],
			reflectance: [[mirrorMat.uuid, { rho: [0, 0, 0], labels: [] }]],
			labels: [],
		};
		const calls: {
			resolve: (o: CausticOutcome) => void;
			reject: (err: Error) => void;
		}[] = [];
		const client: CausticControllerClient = {
			epoch: () => epoch,
			dependencyKey: () => 'dep-1',
			caustic: () =>
				new Promise<CausticOutcome>((resolve, reject) => calls.push({ resolve, reject })),
		};
		const controller = createCausticController({
			client,
			settled: () => settled,
			roots: () => [root],
			invalidate: () => {},
		});
		try {
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(1);
			// Reject (worker crash).
			calls.shift()!.reject(new Error('worker-crashed'));
			await Promise.resolve();
			await Promise.resolve();
			expect(controller.stats().running).toBe(false);
			expect(controller.stats().cancelled).toBe(1);
			expect(controller.stats().key).toBeNull();
			// Still on pre-crash serial: waits for D1 to resettle rather than spinning.
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(1);

			// D1 resettles with a new serial, but identical epoch, dependency, sources.key and shading.key.
			settled = { ...settled, serial: 2 };
			expect(controller.read()).toBeNull();
			expect(controller.stats().starts).toBe(2);
			calls.shift()!.resolve({
				status: 'published',
				epoch,
				sourcesKey: 'sun',
				candidate: { readback: {} as never, field: {} as never, mesh: {} as never, bindings: [] },
				identity: {} as never,
				reflectance: [],
				casterKey: 'mirror',
				maxCasterRoughness: 0,
				report: { cellSizeM: 0.25 } as never,
			});
			await Promise.resolve();
			expect(controller.stats().published).toBe(1);
			expect(controller.read()).not.toBeNull();
		} finally {
			controller.dispose();
		}
	});

	it('cancels previous coupled D1 and exits queued superseded causticProduct before Phase 1/2', async () => {
		const state = setup();
		try {
			await state.settle();
			// Trigger job 1, wait briefly so it is active in the worker, then rapidly queue job 2
			// and supersede job 2 with job 3 while job 2 is waiting on job 1's settlement.
			state.mirrorMaterial.roughness = 0.02;
			state.frame();
			await new Promise((resolve) => setTimeout(resolve, 10));
			state.mirrorMaterial.roughness = 0.04;
			state.frame();
			state.mirrorMaterial.roughness = 0.06;
			state.frame();

			await until(() => !state.controller.stats().running, 'superseded queue settled');
			const stats = state.controller.stats();
			expect(stats.starts).toBe(3);
			expect(stats.published).toBe(1);
			expect(stats.staleRejected + stats.cancelled).toBeGreaterThanOrEqual(2);
			expect(state.frame().state).toBe('valid');
			expect(Math.max(...SceneWorker.residency)).toBe(1);
			expect(SceneWorker.residency.at(-1)).toBe(0);
		} finally {
			state.dispose();
		}
	}, 120_000);
});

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
import { SceneWorker, setup, until } from './stage-6a-worker-harness';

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
});

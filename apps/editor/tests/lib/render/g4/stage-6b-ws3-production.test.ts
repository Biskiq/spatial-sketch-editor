/**
 * G4 Stage 6b WS3 · production worker-path evidence for resident generations.
 *
 * The production client, coordinator, controller, binding and scene host run
 * through the real bounded worker boundary (payloads encoded/decoded as across
 * a worker). These tests measure the actual transfer counters, verify the
 * worker-resident trace path, and prove obsolete generations are released and
 * fail closed at both main-thread publication and worker trace resolution.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { surfaceShading } from '$lib/render/transport/shading';
import type { TraceJob } from '$lib/render/transport/host';
import { SMALL_BUDGET, setup, until } from './stage-6a-worker-harness';

afterEach(() => {
	vi.unstubAllGlobals();
});

function traceView(state: ReturnType<typeof setup>) {
	const camera = new PerspectiveCamera(45, 4 / 3, 0.1, 50);
	camera.position.set(1.5, 1.4, 2);
	camera.lookAt(-1, 0.9, 0);
	camera.updateMatrixWorld(true);
	return {
		key: 'ws3-production-view',
		width: 24,
		height: 18,
		inverseProjection: camera.projectionMatrixInverse.elements.slice(),
		world: camera.matrixWorld.elements.slice(),
	};
}

function traceJob(state: ReturnType<typeof setup>, caustic?: TraceJob['caustic']): TraceJob {
	const shading = [
		[state.floorMaterial.uuid, surfaceShading(state.floorMaterial, [0.5, 0.5, 0.5])],
		[state.mirrorMaterial.uuid, surfaceShading(state.mirrorMaterial, [0, 0, 0])],
	] as TraceJob['shading'];
	return {
		view: traceView(state),
		sources: state.sources,
		shading,
		passes: [1],
		...(caustic ? { caustic } : {}),
	};
}

describe('Stage 6b WS3 · production resident generation path', () => {
	it('transfers a descriptor (not the field), traces by generation id, and holds on repeated frames', async () => {
		const state = setup();
		try {
			await state.settle();
			for (let i = 0; i < 4; i++) state.frame();
			await until(() => state.controller.stats().published === 1, 'first publication');
			const first = state.frame();
			expect(first.state).toBe('valid');
			const second = state.frame();
			expect(second.state).toBe('valid');
			const publication = state.binding.current();
			expect(publication?.trace.contract).toBe('g4-caustic-trace-reference/v1');
			if (!publication || publication.trace.contract !== 'g4-caustic-trace-reference/v1')
				throw new Error('expected resident trace reference');
			const trace = publication.trace;
			const controllerStats = state.controller.stats();
			expect(controllerStats.generationId).toBe(trace.generationId);
			expect(controllerStats.residentBytes).toBeGreaterThan(10_000);
			// Memoized publication and shading: repeated frames reuse the built table/publication.
			expect(second.publicationBuilds).toBe(1);
			expect(second.publicationReuses).toBeGreaterThanOrEqual(1);
			expect(controllerStats.shadingMemo.builds).toBe(1);
			expect(controllerStats.shadingMemo.reuses).toBeGreaterThanOrEqual(1);
			expect(controllerStats.releaseRequests).toBe(0);

			// WS0 transfer accounting: the caustic outcome reply is a small descriptor, not the field.
			type Transfer = {
				requests: number;
				requestBytes: number;
				responseBytes: number;
				pages: number;
				requestSchemaBytes: number;
				responseSchemaBytes: number;
			};
			const transfers = state.queries.stats().transfers as Record<string, Transfer>;
			const causticTransfer = transfers['g4-caustic']!;
			const causticResponseTotal =
				causticTransfer.responseBytes + causticTransfer.responseSchemaBytes;
			expect(causticTransfer.requests).toBe(1);
			expect(causticResponseTotal).toBeGreaterThan(0);
			expect(causticResponseTotal).toBeLessThan(controllerStats.residentBytes / 2);

			// The worker resolves the reference by ID and produces the G4-composed pass.
			const outcome = await state.queries.trace(traceJob(state, trace), () => {});
			expect(outcome.status).toBe('pass');
			if (outcome.status !== 'pass') return;
			expect(outcome.pass.labels).not.toContain('g4-generation-unavailable');
			expect(outcome.pass.labels).not.toContain('g4-provider-unavailable');
			expect(outcome.pass.g4).toBeDefined();
			if (outcome.pass.g4) {
				expect(outcome.pass.g4.publicationVersion).toBe(publication.version);
				expect(outcome.pass.g4.ownedPixels).toBeGreaterThan(0);
			}
			const traceTransfers = state.queries.stats().transfers as Record<string, Transfer>;
			const traceTransfer = traceTransfers['g3-trace']!;
			expect(traceTransfer.requestBytes + traceTransfer.requestSchemaBytes).toBeLessThan(
				controllerStats.residentBytes / 2,
			);
			expect(traceTransfer.requests).toBe(1);
			expect(traceTransfer.requestSchemaBytes).toBeGreaterThan(0);
			expect(traceTransfer.responseBytes).toBeGreaterThan(0);

			// Installed generation event is observable through WS0/WS3 worker telemetry.
			const events = state.generationEvents();
			expect(
				events.some(
					(event) => event.event === 'installed' && event.generationId === trace.generationId,
				),
			).toBe(true);
			expect(events.at(-1)!.stats.resident).toBe(1);
			expect(events.at(-1)!.stats.residentBytes).toBe(controllerStats.residentBytes);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('releases the old generation on supersession and rejects its trace reference fail-closed', async () => {
		const state = setup();
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'first publication');
			state.frame();
			const oldPublication = state.binding.current();
			if (!oldPublication || oldPublication.trace.contract !== 'g4-caustic-trace-reference/v1')
				throw new Error('expected resident trace reference');
			const oldTrace = oldPublication.trace;
			const oldGenerationId = oldTrace.generationId;
			const oldRequest = state.controller.read();
			expect(oldRequest).not.toBeNull();

			// Edit to a non-caster: the old token is released immediately and fail-closed.
			state.mirrorMaterial.roughness = 0.6;
			const withheld = state.frame();
			expect(withheld.state).not.toBe('valid');
			if (oldRequest) {
				state.binding.setView({ key: 'view-a', width: 48, height: 32 });
				const stale = state.binding.publish(oldRequest);
				expect(stale?.ok).toBe(false);
				if (stale && !stale.ok) {
					expect(stale.reason).toBe('superseded');
					expect(stale.labels).toContain('resident-released');
				}
			}
			expect(state.controller.stats().releaseRequests).toBeGreaterThanOrEqual(1);
			await until(() => state.controller.stats().absent === 1, 'rough mirror absent');
			await until(() => state.generationEvents().at(-1)?.stats.resident === 0, 'generation released');
			const events = state.generationEvents();
			expect(
				events.some(
					(event) =>
						event.event === 'released' &&
						event.generationId === oldGenerationId &&
						event.reason === 'controller-release',
				),
			).toBe(true);
			expect(events.at(-1)!.stats.resident).toBe(0);
			expect(events.at(-1)!.stats.residentBytes).toBe(0);

			// The obsolete reference is refused in the worker and cannot add light.
			const baseline = await state.queries.trace(traceJob(state), () => {});
			const obsolete = await state.queries.trace(traceJob(state, oldTrace), () => {});
			expect(baseline.status).toBe('pass');
			expect(obsolete.status).toBe('pass');
			if (baseline.status !== 'pass' || obsolete.status !== 'pass') return;
			expect(obsolete.pass.labels).toContain('g4-generation-unavailable');
			expect(obsolete.pass.labels).toContain('g4:generation-not-resident');
			expect(obsolete.pass.radiance).toEqual(baseline.pass.radiance);
			if (obsolete.pass.g4) {
				expect(obsolete.pass.g4.qualifiedPixels).toBe(0);
			}
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('releases the resident generation when a new snapshot commits and on controller disposal', async () => {
		const state = setup();
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'first publication');
			state.frame();
			const first = state.binding.current();
			if (!first || first.trace.contract !== 'g4-caustic-trace-reference/v1')
				throw new Error('expected resident trace reference');
			const firstId = first.trace.generationId;

			// Accepted epoch/source change: the committed snapshot releases the old generation.
			state.mirror.position.x = -1.2;
			state.mirror.updateMatrixWorld(true);
			state.queries.invalidate('source');
			const install = await state.queries.accept();
			expect(install.status).toBe('installed');
			await until(
				() =>
					state
						.generationEvents()
						.some(
							(event) =>
								event.event === 'released' &&
								event.generationId === firstId &&
								event.reason === 'snapshot-installed',
						),
				'snapshot release',
			);
			expect(state.generationEvents().at(-1)!.stats.resident).toBe(0);
			// The main-side controller token also fails closed for the old request.
			expect(state.controller.read()).toBeNull();
			expect(state.frame().state).not.toBe('valid');

			// Settle the new epoch and publish a fresh generation, then dispose.
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 2, 'post-epoch publication');
			const second = state.frame();
			expect(second.state).toBe('valid');
			const secondPublication = state.binding.current();
			if (!secondPublication || secondPublication.trace.contract !== 'g4-caustic-trace-reference/v1')
				throw new Error('expected second resident trace reference');
			expect(secondPublication.trace.generationId).not.toBe(firstId);
			const secondId = secondPublication.trace.generationId;
			state.controller.dispose();
			await until(
				() =>
					state
						.generationEvents()
						.some(
							(event) =>
								event.event === 'released' &&
								event.generationId === secondId &&
								event.reason === 'controller-release',
						),
				'dispose release',
			);
			expect(state.generationEvents().at(-1)!.stats.resident).toBe(0);
			expect(state.controller.stats().releasedGenerations).toBeGreaterThanOrEqual(2);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('releases a resident generation when a completed outcome is refused during cancellation', async () => {
		const state = setup();
		try {
			await state.settle();
			const worker = state.worker();
			const clientHandler = worker.onmessage;
			expect(clientHandler).toBeTruthy();
			let hold = true;
			const held: MessageEvent<unknown>[] = [];
			worker.onmessage = (event) => {
				if (hold) held.push(event as MessageEvent<unknown>);
				else clientHandler?.call(worker, event);
			};
			state.frame();
			await until(
				() => state.generationEvents().some((event) => event.event === 'installed'),
				'installed generation before cancellation',
			);
			// Make D1 unsettled and read a frame: the controller aborts the in-flight
			// caustic job before its completed response reaches main.
			state.unsettle();
			state.frame();
			await until(
				() =>
					state
						.generationEvents()
						.some(
							(event) =>
								event.event === 'released' && event.reason === 'delivery-cancelled',
						),
				'cancelled-delivery release',
			);
			hold = false;
			for (const event of held.splice(0)) clientHandler?.call(worker, event);
			await until(
				() => state.controller.stats().staleRejected >= 1,
				'controller stale rejection after held reply',
			);
			expect(state.generationEvents().at(-1)!.stats.resident).toBe(0);
			expect(state.generationEvents().at(-1)!.stats.residentBytes).toBe(0);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('invalidates a dead generation on worker crash and regenerates on the on-demand realm', async () => {
		const capacity = createOpticalCapacity();
		const state = setup(SMALL_BUDGET, { capacity });
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'first publication');
			state.frame();
			expect(state.binding.status().state).toBe('valid');
			const before = state.binding.current();
			if (!before || before.trace.contract !== 'g4-caustic-trace-reference/v1')
				throw new Error('expected resident trace reference');
			const oldId = before.trace.generationId;
			expect(capacity.stats().leases).toBe(1);
			const startsBefore = state.controller.stats().starts;
			const epochBeforeCrash = state.queries.epoch();
			const dependencyBeforeCrash = state.queries.dependencyKey();
			expect(dependencyBeforeCrash).not.toBeNull();
			const firstWorker = state.worker();

			// Crash while idle: the main-side D1, epoch and dependency keys stay unchanged.
			firstWorker.onerror?.({ message: 'crash-idle' });
			const afterCrash = state.frame();
			expect(afterCrash.state).not.toBe('valid');
			expect(state.queries.epoch()).toEqual(epochBeforeCrash);
			expect(state.queries.dependencyKey()).toBe(dependencyBeforeCrash);
			expect(state.binding.current()).toBeNull();
			expect(state.controller.stats().generationId).toBeNull();
			expect(state.controller.stats().residentBytes).toBe(0);
			expect(capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
			expect(capacity.stats().leases).toBe(0);
			// The controller starts a recovery job, which triggers on-demand snapshot restore.
			expect(state.controller.stats().starts).toBeGreaterThanOrEqual(startsBefore + 1);
			await until(() => !state.controller.stats().running, 'crash recovery attempt settled');

			// D1 resettles on the new realm; no scene edit is needed to regenerate G4.
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 2, 'post-crash publication');
			const recovered = state.frame();
			expect(recovered.state).toBe('valid');
			const after = state.binding.current();
			if (!after || after.trace.contract !== 'g4-caustic-trace-reference/v1')
				throw new Error('expected recovered resident trace reference');
			expect(after.trace.generationId).not.toBe(oldId);
			expect(capacity.stats().leases).toBe(1);
			expect(capacity.stats().used.cpu).toBeGreaterThan(0);

			// The new realm resolves the fresh generation and rejects the dead one.
			const fresh = await state.queries.trace(traceJob(state, after.trace), () => {});
			expect(fresh.status).toBe('pass');
			if (fresh.status === 'pass') {
				expect(fresh.pass.labels).not.toContain('g4-generation-unavailable');
				expect(fresh.pass.g4?.ownedPixels ?? 0).toBeGreaterThan(0);
			}
			const obsolete = await state.queries.trace(traceJob(state, before.trace), () => {});
			expect(obsolete.status).toBe('pass');
			if (obsolete.status === 'pass') {
				expect(obsolete.pass.labels).toContain('g4-generation-unavailable');
				if (obsolete.pass.g4) expect(obsolete.pass.g4.qualifiedPixels).toBe(0);
			}

			// Logical invalidation and worker acknowledgement are tracked separately.
			await until(() => state.controller.stats().pendingReleases === 0, 'release acknowledged');
			expect(state.controller.stats().releasedGenerations).toBeGreaterThanOrEqual(1);
			expect(state.controller.stats().acknowledgedReleases).toBeGreaterThanOrEqual(1);
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('starts one recovery attempt after a second crash enters passive fallback, not one per frame', async () => {
		const state = setup();
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'first publication');
			state.frame();
			const firstWorker = state.worker();

			firstWorker.onerror?.({ message: 'crash-1' });
			state.frame();
			await until(() => !state.controller.stats().running, 'first recovery attempt settled');
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 2, 'republication after first crash');
			await until(() => state.worker() !== firstWorker, 'replacement worker');
			state.frame();

			// A second crash in the same episode marks the bounded worker passive.
			state.worker().onerror?.({ message: 'crash-2' });
			expect(state.queries.stats().passiveFallback).toBe(true);
			const startsBefore = state.controller.stats().starts;
			state.frame();
			await until(() => !state.controller.stats().running, 'bounded recovery attempt settled');
			expect(state.controller.stats().starts).toBe(startsBefore + 1);
			const supersededBeforeFrames = state.controller.stats().superseded;

			// Repeated reads while residency stays null must not start a job per frame.
			for (let i = 0; i < 12; i++) state.frame();
			expect(state.controller.stats().starts).toBe(startsBefore + 1);
			expect(state.controller.stats().superseded).toBe(supersededBeforeFrames);
			expect(state.controller.stats().running).toBe(false);
			expect(state.binding.current()).toBeNull();
		} finally {
			state.dispose();
		}
	}, 120_000);

	it('queues and retries an unacknowledged release until the worker acknowledges it', async () => {
		const state = setup();
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'first publication');
			state.frame();
			const publication = state.binding.current();
			if (!publication || publication.trace.contract !== 'g4-caustic-trace-reference/v1')
				throw new Error('expected resident trace reference');
			const oldId = publication.trace.generationId;
			const worker = state.worker();
			const handler = worker.onmessage;
			expect(handler).toBeTruthy();
			const held: MessageEvent<unknown>[] = [];
			worker.onmessage = (event) => {
				held.push(event as MessageEvent<unknown>);
			};

			// Start an on-demand snapshot install and hold its acknowledgement so the
			// bounded client cannot accept new products while the install is pending.
			state.queries.invalidate('source');
			const installing = state.queries.accept();
			await until(
				() => state.queries.stats().bounded.pendingInstalls === 1,
				'pending snapshot install',
			);

			// The controller logically releases the old generation; delivery fails with
			// snapshot-install-pending and the ID stays queued instead of reported released.
			const withheld = state.frame();
			expect(withheld.state).not.toBe('valid');
			await until(() => state.controller.stats().releaseFailures >= 1, 'release failure counted');
			expect(state.controller.stats().releasedGenerations).toBeGreaterThanOrEqual(1);
			expect(state.controller.stats().releaseRequests).toBe(1);
			expect(state.controller.stats().releaseAttempts).toBe(1);
			expect(state.controller.stats().releaseFailures).toBe(1);
			expect(state.controller.stats().pendingReleases).toBe(1);
			expect(state.controller.stats().acknowledgedReleases).toBe(0);

			// Release the held acknowledgement; the queued release retries when ready.
			worker.onmessage = handler;
			for (const event of held.splice(0)) handler?.call(worker, event);
			await installing;
			await until(
				() => state.queries.stats().bounded.pendingInstalls === 0,
				'install acknowledgement processed',
			);
			state.unsettle();
			state.frame();
			await until(
				() => state.controller.stats().pendingReleases === 0,
				'release retried and acknowledged',
			);
			expect(state.controller.stats().releaseRequests).toBe(1);
			expect(state.controller.stats().releaseAttempts).toBe(2);
			expect(state.controller.stats().releaseFailures).toBe(1);
			expect(state.controller.stats().acknowledgedReleases).toBe(1);
			expect(state.controller.stats().generationId).toBeNull();
			// The snapshot commit already released the old generation in the worker.
			expect(
				state
					.generationEvents()
					.some(
						(event) =>
							event.event === 'released' &&
							event.generationId === oldId &&
							event.reason === 'snapshot-installed',
					),
			).toBe(true);
			expect(state.generationEvents().at(-1)!.stats.resident).toBe(0);
		} finally {
			state.dispose();
		}
	}, 120_000);
});

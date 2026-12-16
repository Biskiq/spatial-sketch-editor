/**
 * I1 · production consumer integration and gesture replay.
 *
 * `createWorldOpticalQueries` is the actual production worker client; the
 * coordinator is the actual per-Canvas scheduling authority; the worker side
 * hosts the actual OpticalScene install, cooperative query batches, D1 retained
 * diffuse host and G3 trace host. The replay scripts below drive the production
 * consumer API through normal and adversarial gestures and record visible
 * preview/final latency, wasted computation/transfer bytes, outstanding work,
 * queue peaks and settled idle.
 */
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PerspectiveCamera } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOpticalCoordinator } from '$lib/render/optics/coordinator';
import { createWorldOpticalQueries } from '$lib/render/optics/client';
import { OpticalScene } from '$lib/render/optics/scene';
import { createDiffuseHost, type DiffuseJob, type DiffuseOutcome } from '$lib/render/diffuse/host';
import { createTraceHost, type TraceJob, type TraceOutcome } from '$lib/render/transport/host';
import { queryOpticalScene } from '$lib/render/optics/query';
import type { Request, Response } from '$lib/render/optics/protocol';
import type { Epoch, Install } from '$lib/render/optics/types';
import { runCooperativeBatches } from '$lib/render/optics/cooperative';
import { planMeshUploads, MAX_OPTICAL_UPLOAD_BYTES, MAX_OPTICAL_UPLOAD_MESHES } from '$lib/render/optics/upload-batches';
import { uniformSky } from '../../../e2e/d1-qualification/fixtures';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import type { D1Settled } from '$lib/render/skylight/bounce-d1';

type WorkerMessage = Request;

class FakeSceneWorker {
	static instances: FakeSceneWorker[] = [];
	onmessage: ((event: MessageEvent<Response>) => void) | null = null;
	onerror: ((event: { message?: string }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	posted: { message: WorkerMessage; transfer: Transferable[] }[] = [];
	terminated = false;
	holdUpload = false;
	holdJobs = false;
	holdJobGate: Promise<void> = Promise.resolve();
	private releaseJobGate: () => void = () => {};
	private scene = new OpticalScene();
	private diffuse = createDiffuseHost(this.scene);
	private trace = createTraceHost(this.scene, (epoch, sources) => this.diffuse.closure(epoch, sources));
	private stagedId: number | null = null;
	private runSerial = 0;
	private active = new Map<number, { token: object; stopped: boolean; bytes: number }>();
	private awaitingCancel = new Set<number>();
	workerBytes = 0;
	wastedBytes = 0;
	workerWork = 0;
	wastedWork = 0;
	workerCancelled = 0;

	constructor() {
		FakeSceneWorker.instances.push(this);
	}

	postMessage(message: WorkerMessage, transfer: Transferable[] = []): void {
		this.posted.push({ message, transfer });
		queueMicrotask(() => void this.receive(message));
	}

	holdNextJobs(): void {
		this.holdJobs = true;
		this.holdJobGate = new Promise<void>((resolve) => {
			this.releaseJobGate = () => {
				this.holdJobs = false;
				resolve();
			};
		});
	}

	releaseJobs(): void {
		this.releaseJobGate();
	}

	terminate(): void {
		this.terminated = true;
		for (const active of this.active.values()) active.stopped = true;
	}

	respond(response: Response): void {
		this.onmessage?.({ data: response } as MessageEvent<Response>);
	}

	private completeJob(id: number): void {
		if (this.awaitingCancel.delete(id)) this.respond({ kind: 'cancel-ack', id });
	}

	private bytesOfTransfer(transfer: Transferable[]): number {
		return transfer.reduce<number>(
			(sum, entry) => sum + ('byteLength' in (entry as object) ? (entry as ArrayBuffer).byteLength : 0),
			0,
		);
	}

	private async receive(message: WorkerMessage): Promise<void> {
		if (this.terminated) return;
		if ((message.kind === 'diffuse' || message.kind === 'trace') && this.holdJobs) {
			const heldToken = {};
			this.active.set(message.id, { token: heldToken, stopped: false, bytes: 0 });
			await this.holdJobGate;
			if (this.terminated) return;
			const held = this.active.get(message.id);
			if (held?.token !== heldToken) return;
			if (held.stopped) {
				this.active.delete(message.id);
				if (message.kind === 'diffuse')
					this.respond({
						kind: 'diffuse',
						id: message.id,
						outcome: { status: 'cancelled', epoch: message.epoch, reason: 'cancelled' },
					});
				else
					this.respond({
						kind: 'trace',
						id: message.id,
						outcome: { status: 'cancelled', epoch: message.epoch, reason: 'cancelled' },
						final: true,
					});
				this.completeJob(message.id);
				return;
			}
		}
		if (message.kind === 'upload-meshes') {
			if (this.holdUpload) return;
			if (this.stagedId !== message.uploadId) {
				this.scene.discardStaged();
				this.stagedId = message.uploadId;
			}
			const staged = this.scene.stageMeshes(message.meshes);
			this.workerBytes += message.meshes.reduce(
				(sum, mesh) =>
					sum +
					mesh.position.byteLength +
					(mesh.index?.byteLength ?? 0) +
					Object.values(mesh.attributes).reduce((s, a) => s + a.values.byteLength, 0),
				0,
			);
			if (!staged.ok) {
				this.scene.discardStaged();
				this.stagedId = null;
			}
			this.respond({
				kind: 'upload-meshes',
				id: message.id,
				uploadId: message.uploadId,
				ok: staged.ok,
				...(staged.ok ? {} : { reason: staged.reason }),
			});
			return;
		}
		if (message.kind === 'install') {
			this.diffuse.interrupt();
			this.trace.interrupt();
			const result = this.scene.install(
				message.update,
				message.stagedMeshKeys === undefined ? undefined : { keys: message.stagedMeshKeys },
			);
			this.scene.discardStaged();
			this.stagedId = null;
			if (result.status === 'installed') this.diffuse.installed(result.bounds);
			else this.diffuse.reset();
			this.respond({ kind: 'install', id: message.id, result });
			return;
		}
		if (message.kind === 'cancel') {
			if (message.uploadId !== undefined && message.uploadId === this.stagedId) {
				this.scene.discardStaged();
				this.stagedId = null;
			}
			const active = this.active.get(message.id);
			if (active) {
				active.stopped = true;
				this.workerCancelled += 1;
				this.wastedWork += 1;
				this.wastedBytes += active.bytes;
				this.awaitingCancel.add(message.id);
			} else {
				this.awaitingCancel.delete(message.id);
				this.respond({ kind: 'cancel-ack', id: message.id });
			}
			this.diffuse.cancel(message.id);
			this.trace.cancel(message.id);
			return;
		}
		if (message.kind === 'query') {
			const token = {};
			this.active.set(message.id, { token, stopped: false, bytes: 0 });
			const ids = message.queries.map((_, index) => index);
			const { values, stopped } = await runCooperativeBatches(
				ids,
				(index) => queryOpticalScene(this.scene, message.queries[index]!),
				() => this.active.get(message.id)?.stopped === true || !this.scene.current(message.epoch),
				async () => {},
				{ min: 32, max: 128, budgetMs: 4 },
			);
			if (this.active.get(message.id)?.token !== token) return;
			this.active.delete(message.id);
			this.workerWork += values.length;
			this.respond({
				kind: 'query',
				id: message.id,
				results:
					stopped || values.length !== message.queries.length
						? message.queries.map(() => ({ status: 'uncertain', reason: 'superseded', work: { tlasNodes: 0, occurrences: 0, blasNodes: 0, triangles: 0 } }))
						: values,
			});
			this.completeJob(message.id);
			return;
		}
		if (message.kind === 'diffuse' || message.kind === 'trace') {
			const token = {};
			this.active.set(message.id, { token, stopped: false, bytes: 0 });
			this.runSerial += 1;
			const serial = this.runSerial;
			if (message.kind === 'diffuse') {
				const outcome = await this.diffuse.run(message.id, message.epoch, message.job);
				if (this.active.get(message.id)?.token !== token) return;
				this.active.delete(message.id);
				this.workerWork += serial;
				if (outcome.status === 'published') {
					const arrays = [
						outcome.result.receivers.direct,
						outcome.result.receivers.sky,
						outcome.result.receivers.bounceOne,
						outcome.result.receivers.remaining,
						outcome.result.receivers.uncertain,
						...(outcome.result.display ? [outcome.result.display.irradiance] : []),
					];
					this.workerBytes += arrays.reduce((sum, array) => sum + array.byteLength, 0);
				}
				this.respond({ kind: 'diffuse', id: message.id, outcome });
				this.completeJob(message.id);
			} else {
				const outcome = await this.trace.run(message.id, message.epoch, message.job, (pass) => {
					const active = this.active.get(message.id);
					if (active?.token !== token) return;
					if (pass.status === 'pass') {
						active.bytes += pass.pass.bytes;
						this.workerBytes += pass.pass.bytes;
					}
					this.respond({ kind: 'trace', id: message.id, outcome: pass, final: false });
				});
				if (this.active.get(message.id)?.token !== token) return;
				this.active.delete(message.id);
				this.workerWork += serial;
				if (outcome.status === 'pass') this.workerBytes += outcome.pass.bytes;
				this.respond({ kind: 'trace', id: message.id, outcome, final: true });
				this.completeJob(message.id);
			}
			this.workerBytes += this.bytesOfTransfer(this.posted.at(-1)?.transfer ?? []);
			return;
		}
	}
}

const EPOCH = { project: 'world:test', source: 1, assets: 0, acceptance: 0 };

function makeCoordinator() {
	const coordinator = createOpticalCoordinator({ interactionTargetMs: 24, idleResumeMs: 80 });
	coordinator.setDeviceGeneration(1);
	return coordinator;
}

function meshScene(count = 1) {
	const root = new Group();
	const material = new MeshStandardMaterial({ color: 0xcccccc });
	for (let index = 0; index < count; index += 1) {
		const mesh = new Mesh(new BoxGeometry(1, 1 + index * 0.001, 1), material);
		mesh.position.set(index * 1.1, 0, 0);
		mesh.uuid = `i1-gesture-${index}`;
		mesh.updateMatrixWorld();
		root.add(mesh);
	}
	return { root, material };
}

function setup(coordinator = makeCoordinator()) {
	const { root, material } = meshScene(2);
	const workers: FakeSceneWorker[] = [];
	class StubWorker extends FakeSceneWorker {
		constructor() {
			super();
			workers.push(this);
		}
	}
	vi.stubGlobal('Worker', StubWorker);
	const queries = createWorldOpticalQueries(() => [root], () => false, () => null, coordinator);
	return {
		root,
		material,
		queries,
		coordinator,
		worker: () => workers.at(-1)!,
		workers,
		dispose: () => {
			queries.dispose();
			coordinator.dispose();
			vi.unstubAllGlobals();
		},
	};
}

const sources = {
	fog: [],
	skyIrradiance: [0, 0, 0],
	sky: uniformSky(1),
	lights: [],
	key: 'sky-i1',
} as unknown as DiffuseSources & D1Settled['sources'];

function diffuseJob(level: 'coarse' | 'fine' = 'coarse'): DiffuseJob {
	return {
		options: { patch: 1, rays: 4, maxRays: 4, shadowRays: 2 },
		reflectance: [],
		sources,
		receivers: [],
		gatherRays: 0,
		display: { level, sites: [[0, 0, 0]], charts: null, sky: null },
	};
}

function traceJob(key = 'view-0', materialId?: string): TraceJob {
	const camera = new PerspectiveCamera(40, 48 / 32, 0.1, 100);
	camera.position.set(0, 0, 6);
	camera.lookAt(0, 0, 0);
	camera.updateMatrixWorld();
	camera.updateProjectionMatrix();
	return {
		view: {
			key,
			width: 48,
			height: 32,
			inverseProjection: camera.projectionMatrixInverse.elements.slice(),
			world: camera.matrixWorld.elements.slice(),
		},
		sources,
		shading: materialId
			? [
					[
						materialId,
						{
							rho: [0.5, 0.5, 0.5],
							f0: [0.9, 0.9, 0.9],
							roughness: 0.1,
							metalness: 1,
							emission: [0, 0, 0],
							labels: [],
						},
					],
				]
			: [],
		passes: [1, 4],
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
});

async function waitFor(check: () => boolean, timeoutMs = 1000): Promise<void> {
	const started = performance.now();
	while (!check()) {
		if (performance.now() - started > timeoutMs) throw new Error('waitFor timeout');
		await new Promise((resolve) => setTimeout(resolve, 2));
	}
}

describe('I1 production consumer integration', () => {
	it('plans bounded upload batches by bytes and mesh count and flags an unsplittable mesh', () => {
		const mesh = (key: string, bytes: number) => ({
			key,
			position: new Float32Array(bytes / 4),
			index: null,
			ranges: [],
			attributes: {},
		});
		const plan = planMeshUploads(
			Array.from({ length: 5 }, (_, i) => mesh(`m${i}`, 4)),
			8,
			2,
		);
		expect(plan.batches.map((batch) => batch.length)).toEqual([2, 2, 1]);
		expect(plan.peakBatchBytes).toBeLessThanOrEqual(8);
		const oversized = planMeshUploads([mesh('large', 32)]);
		expect(oversized.batches).toHaveLength(1);
		expect(oversized.peakMeshBytes).toBe(32);
		expect(oversized.peakBatchBytes).toBe(32);
		expect(MAX_OPTICAL_UPLOAD_BYTES).toBeGreaterThan(0);
		expect(MAX_OPTICAL_UPLOAD_MESHES).toBeGreaterThan(0);
	});

	it('stages real captured meshes in bounded batches and cancels a held upload without installing', async () => {
		const { root, material } = meshScene(18);
		const workers: FakeSceneWorker[] = [];
		class StubWorker extends FakeSceneWorker {
			constructor() {
				super();
				workers.push(this);
			}
		}
		vi.stubGlobal('Worker', StubWorker);
		const coordinator = makeCoordinator();
		const queries = createWorldOpticalQueries(() => [root], () => false, () => null, coordinator);
		try {
			const installed = await queries.accept();
			expect(installed.status).toBe('installed');
			const stats = queries.stats();
			expect(stats.uploadBatches).toBeGreaterThan(1);
			expect(stats.peakUploadBatchBytes).toBeLessThanOrEqual(MAX_OPTICAL_UPLOAD_BYTES);
			expect(stats.uploadBytes).toBeGreaterThan(0);
			const worker = workers.at(-1)!;
			const uploads = worker.posted.filter((entry) => entry.message.kind === 'upload-meshes');
			expect(uploads.length).toBe(stats.uploadBatches);
			for (const upload of uploads) {
				const message = upload.message as Extract<Request, { kind: 'upload-meshes' }>;
				expect(message.meshes.length).toBeLessThanOrEqual(MAX_OPTICAL_UPLOAD_MESHES);
				let bytes = 0;
				for (const transfer of upload.transfer) bytes += (transfer as ArrayBuffer).byteLength;
				expect(bytes).toBeLessThanOrEqual(MAX_OPTICAL_UPLOAD_BYTES);
			}
			const install = worker.posted.filter((entry) => entry.message.kind === 'install').at(-1)!
				.message as Extract<Request, { kind: 'install' }>;
			expect(install.update.meshes).toEqual([]);
			expect(install.stagedMeshKeys?.length).toBe(18);

			// A second accepted edit adds a mesh, then cancels its held upload: no install is sent.
			const before = worker.posted.length;
			const extra = new Mesh(new BoxGeometry(2, 2, 2), material);
			extra.uuid = 'i1-gesture-extra';
			extra.position.set(30, 0, 0);
			extra.updateMatrixWorld();
			root.add(extra);
			worker.holdUpload = true;
			queries.invalidate('source');
			const pending = queries.accept();
			await new Promise((resolve) => setTimeout(resolve, 20));
			queries.invalidate('source');
			const cancelled = await pending;
			expect(cancelled.status).toBe('superseded');
			expect(queries.stats().discardedUploads).toBeGreaterThan(0);
			const after = worker.posted.slice(before);
			expect(after.some((entry) => entry.message.kind === 'cancel')).toBe(true);
			expect(after.some((entry) => entry.message.kind === 'install')).toBe(false);
			worker.holdUpload = false;
			const recovered = await queries.accept();
			expect(recovered.status).toBe('installed');
		} finally {
			queries.dispose();
			coordinator.dispose();
			vi.unstubAllGlobals();
			material.dispose();
		}
	});

	it('keeps the admitted worker slot until the cancelled job sends cancel-ack', async () => {
		const state = setup();
		try {
			expect((await state.queries.accept()).status).toBe('installed');
			const worker = state.worker();
			worker.holdNextJobs();
			const cancelFirst = new AbortController();
			const first = state.queries.diffuse(diffuseJob(), cancelFirst.signal);
			await waitFor(() => worker.posted.some((entry) => entry.message.kind === 'diffuse'));
			const firstId = worker.posted.find((entry) => entry.message.kind === 'diffuse')!.message.id;
			const second = state.queries.trace(traceJob('after-cancel', state.material.uuid), () => {});
			await new Promise((resolve) => setTimeout(resolve, 10));
			expect(state.coordinator.stats()).toMatchObject({ activeWorkers: 1, queuedWorker: 1 });
			cancelFirst.abort('cancel-first');
			await waitFor(() =>
				worker.posted.some(
					(entry) => entry.message.kind === 'cancel' && entry.message.id === firstId,
				),
			);
			await new Promise((resolve) => setTimeout(resolve, 20));
			// No cancel-ack yet: the worker still owns the executed job, so the
			// replacement job must not start even though the caller aborted.
			expect(worker.posted.some((entry) => entry.message.kind === 'trace')).toBe(false);
			expect(state.coordinator.stats()).toMatchObject({
				activeWorkers: 1,
				queuedWorker: 1,
				peakActiveWorkers: 1,
			});
			worker.releaseJobs();
			await expect(first).resolves.toMatchObject({ status: 'cancelled' });
			const outcome = await second;
			expect(outcome.status).toBe('pass');
			expect(state.coordinator.stats()).toMatchObject({
				activeWorkers: 0,
				peakActiveWorkers: 1,
			});
		} finally {
			state.dispose();
		}
	});

	it('keeps the worker slot when cancel dispatch throws until the job settles', async () => {
		const state = setup();
		try {
			expect((await state.queries.accept()).status).toBe('installed');
			const worker = state.worker();
			worker.holdNextJobs();
			const cancelFirst = new AbortController();
			const first = state.queries.diffuse(diffuseJob(), cancelFirst.signal);
			let settled = false;
			void first.then(
				() => {
					settled = true;
				},
				() => {
					settled = true;
				},
			);
			await waitFor(() => worker.posted.some((entry) => entry.message.kind === 'diffuse'));
			const originalPost = worker.postMessage.bind(worker);
			let failCancel = true;
			worker.postMessage = (message, transfer = []) => {
				if (failCancel && message.kind === 'cancel') {
					failCancel = false;
					throw new Error('cancel-dispatch-failed');
				}
				originalPost(message, transfer);
			};
			const second = state.queries.trace(traceJob('after-cancel-dispatch', state.material.uuid), () => {});
			cancelFirst.abort('cancel-first');
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(settled).toBe(false);
			expect(worker.posted.some((entry) => entry.message.kind === 'cancel')).toBe(false);
			expect(worker.posted.some((entry) => entry.message.kind === 'trace')).toBe(false);
			expect(state.coordinator.stats()).toMatchObject({
				activeWorkers: 1,
				queuedWorker: 1,
				peakActiveWorkers: 1,
			});

			// The worker still owns execution until its terminal reply arrives.
			worker.releaseJobs();
			await expect(first).resolves.toMatchObject({ status: 'cancelled' });
			await expect(second).resolves.toMatchObject({ status: 'pass' });
			expect(state.coordinator.stats()).toMatchObject({
				activeWorkers: 0,
				peakActiveWorkers: 1,
			});
		} finally {
			state.dispose();
		}
	});

	it('releases a protected worker slot only on confirmed termination after cancel dispatch throws', async () => {
		const state = setup();
		try {
			expect((await state.queries.accept()).status).toBe('installed');
			const worker = state.worker();
			worker.holdNextJobs();
			const cancelFirst = new AbortController();
			const first = state.queries.diffuse(diffuseJob(), cancelFirst.signal);
			let settled = false;
			void first.then(
				() => {
					settled = true;
				},
				() => {
					settled = true;
				},
			);
			await waitFor(() => worker.posted.some((entry) => entry.message.kind === 'diffuse'));
			const originalPost = worker.postMessage.bind(worker);
			worker.postMessage = (message, transfer = []) => {
				if (message.kind === 'cancel') throw new Error('cancel-dispatch-failed');
				originalPost(message, transfer);
			};
			cancelFirst.abort('cancel-first');
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(settled).toBe(false);
			expect(state.coordinator.stats().activeWorkers).toBe(1);

			worker.onerror?.({ message: 'crash-while-protected' });
			await expect(first).resolves.toMatchObject({ status: 'cancelled' });
			await waitFor(() => state.coordinator.stats().activeWorkers === 0);
			const outcome = await state.queries.trace(
				traceJob('after-protected-crash', state.material.uuid),
				() => {},
			);
			expect(outcome.status).toBe('pass');
			expect(state.worker()).not.toBe(worker);
			expect(state.coordinator.stats().activeWorkers).toBe(0);
		} finally {
			state.dispose();
		}
	});

	it('releases the pending cancellation slot safely when the worker crashes', async () => {
		const state = setup();
		try {
			expect((await state.queries.accept()).status).toBe('installed');
			const worker = state.worker();
			worker.holdNextJobs();
			const cancelFirst = new AbortController();
			const first = state.queries.diffuse(diffuseJob(), cancelFirst.signal);
			await waitFor(() => worker.posted.some((entry) => entry.message.kind === 'diffuse'));
			const firstId = worker.posted.find((entry) => entry.message.kind === 'diffuse')!.message.id;
			cancelFirst.abort('cancel-first');
			await waitFor(() =>
				worker.posted.some(
					(entry) => entry.message.kind === 'cancel' && entry.message.id === firstId,
				),
			);
			expect(state.coordinator.stats().activeWorkers).toBe(1);
			// Terminating/dropping the worker releases the pending cancellation even
			// though no cancel-ack can arrive from the dead realm.
			worker.onerror?.({ message: 'crash-while-cancelling' });
			await expect(first).resolves.toMatchObject({ status: 'cancelled' });
			await waitFor(() => state.coordinator.stats().activeWorkers === 0);
			const outcome = await state.queries.trace(traceJob('after-crash-cancel', state.material.uuid), () => {});
			expect(outcome.status).toBe('pass');
			const replacement = state.worker();
			expect(replacement).not.toBe(worker);
			expect(state.coordinator.stats().activeWorkers).toBe(0);
		} finally {
			state.dispose();
		}
	});

	it('coalesces queued latest-only requests and fails over on worker crash', async () => {
		const setupState = setup();
		try {
			const installed = await setupState.queries.accept();
			expect(installed.status).toBe('installed');
			const worker = setupState.worker();
			worker.holdNextJobs();
			const first = setupState.queries.diffuse(diffuseJob());
			await new Promise((resolve) => setTimeout(resolve, 10));
			expect(worker.posted.some((entry) => entry.message.kind === 'diffuse')).toBe(true);
			const second = setupState.queries.diffuse(diffuseJob());
			const third = setupState.queries.diffuse(diffuseJob());
			await expect(second).resolves.toMatchObject({ status: 'cancelled', reason: 'coalesced' });
			expect(setupState.coordinator.stats().coalesced).toBeGreaterThan(0);
			worker.releaseJobs();
			const [firstOutcome, thirdOutcome] = await Promise.all([first, third]);
			expect(firstOutcome.status).not.toBe('superseded');
			expect(thirdOutcome.status).toBe('published');
			expect(setupState.coordinator.stats().activeTokens).toBe(0);
			expect(setupState.coordinator.stats().peakQueued).toBeGreaterThanOrEqual(1);

			// A trace request uses the same latest-only coalescing contract.
			worker.holdNextJobs();
			const traceA = setupState.queries.trace(traceJob('coalesce-view'), () => {});
			await new Promise((resolve) => setTimeout(resolve, 10));
			const traceB = setupState.queries.trace(traceJob('coalesce-view'), () => {});
			const traceC = setupState.queries.trace(traceJob('coalesce-view'), () => {});
			await expect(traceB).resolves.toMatchObject({ status: 'cancelled', reason: 'coalesced' });
			worker.releaseJobs();
			const [traceAOutcome, traceCOutcome] = await Promise.all([traceA, traceC]);
			expect(traceAOutcome.status).not.toBe('superseded');
			expect(traceCOutcome.status).toBe('pass');

			// Repeated worker failure falls back passively; a changed key restores the worker.
			worker.onerror?.({ message: 'crash' });
			const afterCrash = await setupState.queries.query([
				{ kind: 'nearest', ray: { origin: [0, 0, 5], direction: [0, 0, -1], mip: 0 } },
			]);
			expect(afterCrash[0]?.status).toBeDefined();
			const replacement = setupState.worker();
			expect(replacement).not.toBe(worker);
			replacement.onerror?.({ message: 'second crash' });
			expect(setupState.queries.stats().passiveFallback).toBe(true);
			const passive = await setupState.queries.accept();
			expect(passive.status).toBe('refused');
		} finally {
			setupState.dispose();
		}
	});
});

describe('I1 production gesture replay', () => {
	it('replays normal, reversal, edit/asset, Escape, Undo/Redo, hidden, device and slow-final gestures', async () => {
		{
			const state = setup();
			try {
				const replay: Record<string, unknown> = {};
				const installed = await state.queries.accept();
				expect(installed.status).toBe('installed');
				const initialBytes = state.queries.stats().uploadBytes;
				expect(initialBytes).toBeGreaterThan(0);
				const worker = state.worker();

				// Normal gesture: visible preview pass, then final current result.
				const normalPreview: string[] = [];
				const normalStart = performance.now();
				let previewMs = 0;
				const normal = await state.queries.trace(traceJob('view-normal', state.material.uuid), (outcome) => {
					if (outcome.status === 'pass') {
						if (normalPreview.length === 0) previewMs = performance.now() - normalStart;
						normalPreview.push(outcome.pass.view);
					}
				});
				expect(normal.status).toBe('pass');
				replay.normal = {
					previewMs,
					previewPasses: normalPreview.length,
					finalMs: performance.now() - normalStart,
					outstanding: state.coordinator.stats().queuedWorker + state.coordinator.stats().activeWorkers,
					queuePeak: state.coordinator.stats().peakQueued,
				};

								// Rapid reversals: a visible first pass arrives, then reversal cancels
				// the already-submitted trace; only the current view finishes.
				const reversalA = new AbortController();
				const firstReversal = state.queries.trace(
					traceJob('view-A', state.material.uuid),
					(outcome) => {
						if (outcome.status === 'pass' && !outcome.pass.final) reversalA.abort('reversal');
					},
					reversalA.signal,
				);
				const firstReversalOutcome = await firstReversal;
				const reversalB = new AbortController();
				const secondReversal = state.queries.trace(
					traceJob('view-B', state.material.uuid),
					(outcome) => {
						if (outcome.status === 'pass' && !outcome.pass.final) reversalB.abort('reversal');
					},
					reversalB.signal,
				);
				const secondReversalOutcome = await secondReversal;
				const finalReversal = state.queries.trace(traceJob('view-C', state.material.uuid), () => {});
				const reversals = await Promise.all([firstReversalOutcome, secondReversalOutcome, finalReversal]);
				expect(reversals[0]!.status).toBe('cancelled');
				expect(reversals[1]!.status).toBe('cancelled');
				expect(reversals[2]!.status).toBe('pass');
				replay.rapidReversals = {
					cancelled: state.coordinator.stats().cancelled,
					final: reversals[2]!.status,
					wastedWorkerCancellations: worker.workerCancelled,
					queuePeak: state.coordinator.stats().peakQueued,
				};

				// Overlapping edit and asset arrival: old epoch is rejected, new capture stages bounded upload.
				const overlapping = state.queries.diffuse(diffuseJob('coarse'));
				state.queries.invalidate('source');
				state.queries.invalidate('assets');
				const overlappingOutcome = await overlapping;
				expect(overlappingOutcome.status).not.toBe('published');
				const acceptedAfterEdits = await state.queries.accept();
				expect(acceptedAfterEdits.status).toBe('installed');
				replay.overlappingEditAndAsset = {
					staleOutcome: overlappingOutcome.status,
					rejectedJobs: state.queries.stats().rejectedJobs,
					uploadBatches: state.queries.stats().uploadBatches,
					uploadBytes: state.queries.stats().uploadBytes,
					peakUploadBatchBytes: state.queries.stats().peakUploadBatchBytes,
				};

				// Escape cancels speculative work through the production scheduling
				// authority and keeps accepted installed leases untouched. I1 does not
				// adopt anticipation/temporal producers, so the speculative unit is an
				// explicit preview-purpose request on the same accepted identity.
				const acceptedIdentity = state.coordinator.acceptedIdentity();
				expect(acceptedIdentity).not.toBeNull();
				const escapeToken = state.coordinator.open({
					...acceptedIdentity!,
					dependencySignature: 'escape-preview',
					producer: 'escape-preview-probe',
					producerVersion: '1',
					purpose: 'preview',
					deviceGeneration: state.coordinator.stats().deviceGeneration,
				});
				const escapeOutcome = state.coordinator.submit(escapeToken, {
					kind: 'worker',
					run: ({ signal }) =>
						new Promise<string>((resolve) => {
							signal.addEventListener('abort', () => resolve('speculative-stopped'));
						}),
				});
				state.coordinator.cancelSpeculative();
				expect(await escapeOutcome).toMatchObject({ status: 'cancelled', reason: 'escape' });
				expect(state.queries.stats().install?.status).toBe('installed');
				replay.escape = {
					outcome: 'cancelled',
					cancelled: state.coordinator.stats().cancelled,
					acceptedInstallPreserved: state.queries.stats().install?.status ?? null,
					outstanding: state.coordinator.stats().activeTokens,
				};

				// Undo/Redo: two accepted revisions arrive while work is pending; only final epoch publishes.
				state.queries.invalidate('source');
				const undo = state.queries.accept();
				state.queries.invalidate('source');
				const redo = state.queries.accept();
				const [undoResult, redoResult] = await Promise.all([undo, redo]);
				expect(redoResult.status).toBe('installed');
				expect(undoResult.status).toBe('superseded');
				replay.undoRedo = {
					undo: undoResult.status,
					redo: redoResult.status,
					rejectedJobs: state.queries.stats().rejectedJobs,
				};

				// Hidden recovery: hidden cancels and admits nothing; visibility return is an
				// explicit production resume path when the scheduler was throttled.
				const hiddenNow = performance.now();
				state.coordinator.noteInput(hiddenNow);
				state.coordinator.notePresentation(hiddenNow + 50);
				expect(state.coordinator.stats().throttled).toBe(true);
				state.coordinator.setHidden(true);
				const hiddenWork = state.queries.query([
					{ kind: 'nearest', ray: { origin: [0, 0, 5], direction: [0, 0, -1], mip: 0 } },
				]);
				const hiddenOutcome = await hiddenWork;
				expect(hiddenOutcome[0]?.status).toBe('uncertain');
				state.coordinator.setHidden(false);
				const resumed = await state.queries.accept();
				expect(resumed.status).toBe('installed');
				replay.hiddenRecovery = {
					backgroundResumes: state.coordinator.stats().backgroundResumes,
					restored: resumed.status,
					active: state.coordinator.stats().activeTokens,
				};
				expect(state.coordinator.stats().backgroundResumes).toBeGreaterThan(0);

				// Device replacement: old-generation work is cancelled; new generation reinstalls and completes.
				const oldGen = state.queries.diffuse(diffuseJob('coarse'));
				state.queries.setDeviceGeneration(2);
				const oldOutcome = await oldGen;
				expect(oldOutcome.status).not.toBe('published');
				const newGen = await state.queries.accept();
				expect(newGen.status).toBe('installed');
				replay.deviceReplacement = {
					oldOutcome: oldOutcome.status,
					deviceGeneration: state.coordinator.stats().deviceGeneration,
					accepted: newGen.status,
					installed: state.queries.stats().install?.status,
				};

				// Slow final gesture followed by complete inactivity reaches settled background result via one timer.
				const now = performance.now();
				state.coordinator.noteInput(now);
				state.coordinator.notePresentation(now + 50);
				expect(state.coordinator.stats().throttled).toBe(true);
				const slowNow = performance.now();
				state.coordinator.noteInput(slowNow);
				state.coordinator.notePresentation(slowNow + 50);
				const beforeIdleBase = state.coordinator.stats().idleRecoveries;
				const slow = state.queries.diffuse(diffuseJob('fine'));
				const beforeIdle = state.coordinator.stats();
				expect(beforeIdle.queuedWorker).toBeGreaterThanOrEqual(1);
				await new Promise((resolve) => setTimeout(resolve, 130));
				const slowOutcome = await slow;
				expect(slowOutcome.status).toBe('published');
				const finalStats = state.coordinator.stats();
				expect(finalStats).toMatchObject({
					activeTokens: 0,
					activeWorkers: 0,
					queuedWorker: 0,
					queuedGpu: 0,
					throttled: false,
					idleRecoveries: beforeIdleBase + 1,
				});
				replay.slowFinalGesture = {
					outcome: slowOutcome.status,
					idleRecoveries: finalStats.idleRecoveries,
					outstanding: finalStats.activeTokens,
					retiredTokens: finalStats.retiredTokens,
				};
				const aggregate = state.workers.reduce(
					(sum, entry) => ({
						workerWork: sum.workerWork + entry.workerWork,
						wastedWork: sum.wastedWork + entry.wastedWork,
						workerBytes: sum.workerBytes + entry.workerBytes,
						wastedBytes: sum.wastedBytes + entry.wastedBytes,
					}),
					{ workerWork: 0, wastedWork: 0, workerBytes: 0, wastedBytes: 0 },
				);
				replay.summary = {
					...aggregate,
					workerInstances: state.workers.length,
					coordinator: finalStats,
					client: state.queries.stats(),
					settledIdle: finalStats.activeTokens === 0 && finalStats.queuedWorker === 0 && finalStats.queuedGpu === 0,
				};
				expect(replay.normal).toMatchObject({ previewPasses: expect.any(Number) });
				expect(replay.summary).toMatchObject({ settledIdle: true });
				expect(finalStats.peakActiveGpuGroups).toBe(0);
				expect(finalStats.peakActiveWorkers).toBeLessThanOrEqual(1);
				expect(aggregate.wastedWork).toBeGreaterThan(0);
				console.log('I1_PRODUCTION_GESTURE_REPLAY', JSON.stringify(replay));
			} finally {
				state.dispose();
			}
		}
	});
});

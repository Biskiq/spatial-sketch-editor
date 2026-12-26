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
import type { DiffuseJob } from '$lib/render/diffuse/host';
import type { TraceJob } from '$lib/render/transport/host';
import type {
	BoundedWorkerRequest,
	BoundedWorkerResponse,
	RequestProduct,
} from '$lib/render/optics/bounded-protocol';
import type { BoundedWorkerHost } from '$lib/render/optics/bounded-worker-host';
import { createSceneHost } from '$lib/render/optics/scene-host';
import { planMeshUploads, MAX_OPTICAL_UPLOAD_BYTES, MAX_OPTICAL_UPLOAD_MESHES } from '$lib/render/optics/upload-batches';
import { uniformSky } from '../diffuse/fixtures';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import type { D1Settled } from '$lib/render/skylight/bounce-d1';

type Posted = { message: BoundedWorkerRequest; transfer: Transferable[] };

const isProduct = (message: BoundedWorkerRequest, producer?: string): message is RequestProduct =>
	message.family === 'request-product' && (producer === undefined || message.token.producer === producer);
const isCancelOf = (message: BoundedWorkerRequest, tokenId: number) =>
	message.family === 'cancel' && 'tokenId' in message && message.tokenId === tokenId;

/**
 * Worker-like endpoint running the actual production scene host in-process.
 * `holdNextJobs` parks product requests (and everything posted after them)
 * as a busy worker queue would; `holdUpload` parks an install until either
 * release or its abandonment arrives, which is then delivered right behind it
 * as a real worker processes Cancel during the integration's yields.
 */
class FakeSceneWorker {
	static instances: FakeSceneWorker[] = [];
	onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
	onerror: ((event: { message?: string }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	posted: Posted[] = [];
	terminated = false;
	holdUpload = false;
	private holdJobs = false;
	private parkedJobs: BoundedWorkerRequest[] = [];
	private parkedInstalls: BoundedWorkerRequest[] = [];
	private readonly host: BoundedWorkerHost;
	private readonly cancelled = new Set<number>();
	workerBytes = 0;
	wastedBytes = 0;
	workerWork = 0;
	wastedWork = 0;
	workerCancelled = 0;
	stagedBatches: { meshes: number; bytes: number }[] = [];

	constructor() {
		FakeSceneWorker.instances.push(this);
		this.host = createSceneHost({
			onStageBatch: (meshes, bytes) => this.stagedBatches.push({ meshes, bytes }),
			onJobSettled: (id, _recipe, cancelled) => {
				if (cancelled) {
					this.workerCancelled += 1;
					this.wastedWork += 1;
					this.cancelled.add(id);
				} else this.workerWork += 1;
			},
		}).host();
	}

	postMessage(message: BoundedWorkerRequest, transfer: Transferable[] = []): void {
		this.posted.push({ message, transfer });
		queueMicrotask(() => this.route(message));
	}

	holdNextJobs(): void {
		this.holdJobs = true;
	}

	releaseJobs(): void {
		this.holdJobs = false;
		const parked = this.parkedJobs;
		this.parkedJobs = [];
		for (const message of parked) this.deliver(message);
	}

	releaseUploads(): void {
		const parked = this.parkedInstalls;
		this.parkedInstalls = [];
		for (const message of parked) this.deliver(message);
	}

	terminate(): void {
		this.terminated = true;
		this.host.dispose();
	}

	private route(message: BoundedWorkerRequest): void {
		if (this.terminated) return;
		if (this.parkedJobs.length > 0 || (this.holdJobs && isProduct(message))) {
			this.parkedJobs.push(message);
			return;
		}
		if (this.holdUpload && message.family === 'install-snapshot') {
			this.parkedInstalls.push(message);
			return;
		}
		if (message.family === 'cancel' && 'installRequestId' in message) {
			const at = this.parkedInstalls.findIndex(
				(entry) =>
					entry.family === 'install-snapshot' && entry.requestId === message.installRequestId,
			);
			if (at >= 0) this.deliver(this.parkedInstalls.splice(at, 1)[0]!);
		}
		this.deliver(message);
	}

	private deliver(message: BoundedWorkerRequest): void {
		if (this.terminated) return;
		void this.host.receive(message, (response: BoundedWorkerResponse) => {
			if (this.terminated) return;
			if (response.family === 'product' && response.page !== undefined) {
				this.workerBytes += response.page.byteLength;
				if (this.cancelled.has(response.tokenId)) this.wastedBytes += response.page.byteLength;
			}
			this.onmessage?.({ data: response } as MessageEvent<unknown>);
		});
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

	it('installs a real capture as one acknowledged snapshot, stages it in bounded batches and abandons a held install', async () => {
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
			expect(stats.bounded).toMatchObject({ snapshotInstalls: 1, pendingInstalls: 0 });
			const worker = workers.at(-1)!;
			// The worker integrates the snapshot in the same bounded batches.
			expect(worker.stagedBatches.length).toBe(stats.uploadBatches);
			for (const batch of worker.stagedBatches) {
				expect(batch.meshes).toBeLessThanOrEqual(MAX_OPTICAL_UPLOAD_MESHES);
				expect(batch.bytes).toBeLessThanOrEqual(MAX_OPTICAL_UPLOAD_BYTES);
			}
			const installs = worker.posted.filter((entry) => entry.message.family === 'install-snapshot');
			expect(installs).toHaveLength(1);
			// Mesh bytes are transferred, never copied, and each buffer exactly once.
			const transfer = installs[0]!.transfer as ArrayBuffer[];
			expect(new Set(transfer).size).toBe(transfer.length);
			expect(transfer.reduce((sum, bytes) => sum + bytes.byteLength, 0)).toBeGreaterThanOrEqual(
				stats.uploadBytes,
			);

			// A second accepted edit adds a mesh, then abandons its held install: nothing installs.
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
			expect(after.some((entry) => entry.message.family === 'cancel')).toBe(true);
			expect(queries.stats().bounded.snapshotInstalls).toBe(1);
			worker.holdUpload = false;
			const recovered = await queries.accept();
			expect(recovered.status).toBe('installed');
			expect(queries.stats().bounded.snapshotInstalls).toBe(2);
		} finally {
			queries.dispose();
			coordinator.dispose();
			vi.unstubAllGlobals();
			material.dispose();
		}
	});

	it('leaves the work of the present alone when an old request was already stopped', async () => {
		const state = setup();
		try {
			expect((await state.queries.accept()).status).toBe('installed');
			const worker = state.worker();
			worker.holdNextJobs();
			const running = state.queries.diffuse(diffuseJob());
			await waitFor(() => worker.posted.some((entry) => isProduct(entry.message, 'd1-diffuse')));
			const old = diffuseJob();
			const stopped = await state.queries.diffuse(
				{ ...old, sources: { ...old.sources, key: 'before' } },
				AbortSignal.abort(),
			);
			expect(stopped.status).toBe('cancelled');
			worker.releaseJobs();
			await expect(running).resolves.not.toMatchObject({ status: 'superseded' });
			await expect(running).resolves.not.toMatchObject({ status: 'cancelled' });
		} finally {
			state.dispose();
		}
	});

	it('keeps the admitted worker slot until the cancelled product proves settlement', async () => {
		const state = setup();
		try {
			expect((await state.queries.accept()).status).toBe('installed');
			const worker = state.worker();
			worker.holdNextJobs();
			const cancelFirst = new AbortController();
			const first = state.queries.diffuse(diffuseJob(), cancelFirst.signal);
			await waitFor(() => worker.posted.some((entry) => isProduct(entry.message, 'd1-diffuse')));
			const firstId = (
				worker.posted.find((entry) => isProduct(entry.message, 'd1-diffuse'))!
					.message as RequestProduct
			).token.id;
			const second = state.queries.trace(traceJob('after-cancel', state.material.uuid), () => {});
			await new Promise((resolve) => setTimeout(resolve, 10));
			expect(state.coordinator.stats()).toMatchObject({ activeWorkers: 1, queuedWorker: 1 });
			cancelFirst.abort('cancel-first');
			await waitFor(() => worker.posted.some((entry) => isCancelOf(entry.message, firstId)));
			await new Promise((resolve) => setTimeout(resolve, 20));
			// No terminal reply yet: the worker still owns the job, so the
			// replacement must not start even though the caller aborted.
			expect(worker.posted.some((entry) => isProduct(entry.message, 'g3-trace'))).toBe(false);
			expect(state.queries.stats().bounded).toMatchObject({ cancellingRequests: 1 });
			expect(state.coordinator.stats()).toMatchObject({
				activeWorkers: 1,
				queuedWorker: 1,
				peakActiveWorkers: 1,
			});
			worker.releaseJobs();
			await expect(first).resolves.toMatchObject({ status: 'cancelled' });
			const outcome = await second;
			expect(outcome.status).toBe('pass');
			expect(state.queries.stats().bounded).toMatchObject({
				cancellingRequests: 0,
				activeRequests: 0,
				liveHandles: 0,
			});
			expect(state.coordinator.stats()).toMatchObject({
				activeWorkers: 0,
				peakActiveWorkers: 1,
			});
		} finally {
			state.dispose();
		}
	});

	it('treats a thrown cancel dispatch as realm termination: the slot frees only with the dead realm', async () => {
		const state = setup();
		try {
			expect((await state.queries.accept()).status).toBe('installed');
			const worker = state.worker();
			worker.holdNextJobs();
			const cancelFirst = new AbortController();
			const first = state.queries.diffuse(diffuseJob(), cancelFirst.signal);
			await waitFor(() => worker.posted.some((entry) => isProduct(entry.message, 'd1-diffuse')));
			const originalPost = worker.postMessage.bind(worker);
			worker.postMessage = (message, transfer = []) => {
				if (message.family === 'cancel') throw new Error('cancel-dispatch-failed');
				originalPost(message, transfer);
			};
			const second = state.queries.trace(traceJob('after-cancel-dispatch', state.material.uuid), () => {});
			cancelFirst.abort('cancel-first');
			await expect(first).resolves.toMatchObject({ status: 'cancelled' });
			// The realm that might still execute the job was terminated first.
			expect(worker.terminated).toBe(true);
			await expect(second).resolves.toMatchObject({ status: 'pass' });
			expect(state.worker()).not.toBe(worker);
			// The replacement ran only on a fresh realm after a whole reinstall.
			expect(state.queries.stats()).toMatchObject({ workerRestarts: 1, passiveFallback: false });
			expect(state.coordinator.stats()).toMatchObject({ activeWorkers: 0, peakActiveWorkers: 1 });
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
			await waitFor(() => worker.posted.some((entry) => isProduct(entry.message, 'd1-diffuse')));
			const firstId = (
				worker.posted.find((entry) => isProduct(entry.message, 'd1-diffuse'))!
					.message as RequestProduct
			).token.id;
			cancelFirst.abort('cancel-first');
			await waitFor(() => worker.posted.some((entry) => isCancelOf(entry.message, firstId)));
			expect(state.coordinator.stats().activeWorkers).toBe(1);
			// Terminating the realm releases the pending cancellation even though
			// no terminal reply can arrive from it.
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
			expect(worker.posted.some((entry) => isProduct(entry.message, 'd1-diffuse'))).toBe(true);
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

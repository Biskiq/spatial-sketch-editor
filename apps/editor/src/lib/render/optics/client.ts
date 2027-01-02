import type { Object3D } from 'three';
import { createOpticalCapture, type CaptureLease } from './capture';
import type { DiffuseJob, DiffuseOutcome, LiveKitOutcome, LiveKitRequest } from '../diffuse/host';
import type { CausticJob } from '../g4/caustic-producer';
import type {
	CausticReleaseAck,
	CausticResidentOutcome,
	CausticResidentPublished,
} from '../g4/resident-generation';
import type {
	Ws6AllocationReply,
	Ws6BaseRequester,
	Ws6MilestoneReply,
	Ws6MilestoneRequest,
} from '../g4/ws6-delivery';
import type { Ws6ProductionPlan } from '../g4/ws6-allocation';
import type { CausticNavigationOutcome, CausticNavigationRequest } from '../g4/navigation-display';
import type { TraceJob, TraceOutcome } from '../transport/host';
import {
	mostUrgent,
	opticalRequest,
	type OpticalCoordinator,
	type OpticalPurpose,
	type OpticalRequestDescriptor,
} from './coordinator';
import { createBoundedWorkerClient, type BoundedWorkerLike } from './bounded-worker';
import { MAX_BOUNDED_PAGE_BYTES, type BoundedHandle, type ProductToken } from './bounded-protocol';
import { decodePayload, encodePackedPayload, encodeReferencePayload } from './payload';
import type { CapacityBytes, CapacityDemand, CapacityLease, OpticalCapacity } from './capacity';
import type { ShelvedWorld, WorldShelf } from './world-shelf';
import {
	SCENE_MANIFEST_VERSION,
	SCENE_PAGE_RANGE,
	SCENE_RECIPES,
	type CausticAllocateOutput,
	type CausticCapacitySync,
	type CausticGenerationInput,
	type CausticGenerationOutput,
	type CausticInput,
	type CausticMilestoneOutput,
	type CausticStatusInput,
	type CausticStatusOutput,
	type CausticWorkerStatus,
	type QueryOutput,
	type SolidTableOutput,
	type WorkerHeld,
} from './scene-recipes';
import { LEFT, serveDevice } from './device-service';
import { createRecoveryBudget, healthyDevice, RELAY_FAILED } from './relay-recovery';
import { inGpuSlot, type SlotRun } from './gpu-slot';
import { offerDevice } from './lent-device';
import type { GpuDevice, ResidentPassTextures } from '../gpu-view/device';
import type { RelayPort, RelayReply } from '../gpu-view/device-relay';
import { planMeshUploads, POLICY_OPTICAL_UPLOAD_BYTES } from './upload-batches';
import {
	sameEpoch,
	uncertainty,
	type Epoch,
	type Install,
	type MeshBytes,
	type Query,
	type QueryResult,
	type SolidMedium,
} from './types';
import type { SolidExitTable } from './solid-exit-table';

export type SolidTableOutcome =
	| { status: 'ready'; table: SolidExitTable }
	| { status: 'refused'; reason: string }
	| { status: 'superseded' | 'cancelled' | 'error'; reason: string };

type Recipe = (typeof SCENE_RECIPES)[keyof typeof SCENE_RECIPES];

let nextWorldScope = 0;
const optionsSignalAborted = (signal?: AbortSignal) => signal?.aborted === true;
/** The scene dependency every product token of an installed snapshot carries. */
const SCENE_DEPENDENCY = 'v1-scene';

/** The thread of each worker, which may be replaced. */
const threads = new WeakMap<object, Worker>();
/** The Canvas that has a worker now, which gives its threads a device; none has one on the shelf. */
const owners = new WeakMap<
	object,
	{ connect(thread: Worker): void; disconnect(thread: Worker): void }
>();

const drawableSets = new WeakMap<CaptureLease, ReadonlySet<string>>();
function drawablesOf(lease: CaptureLease | null): ReadonlySet<string> | null {
	if (!lease) return null;
	let names = drawableSets.get(lease);
	if (!names) {
		names = new Set([...lease.drawables.values()].flat().filter((name) => name !== null));
		drawableSets.set(lease, names);
	}
	return names;
}

/** Mesh arrays are fresh capture scratch: only they transfer, everything else is copied. */
function meshBuffers(meshes: readonly MeshBytes[]): Set<ArrayBufferLike> {
	const owned = new Set<ArrayBufferLike>();
	for (const mesh of meshes) {
		owned.add(mesh.position.buffer);
		if (mesh.index) owned.add(mesh.index.buffer);
		for (const { values } of Object.values(mesh.attributes)) owned.add(values.buffer);
	}
	return owned;
}

/**
 * The production V1/D1/G3 worker client. Work crosses the boundary only as
 * I1's four bounded families: the accepted capture is an InstallSnapshot
 * whose acknowledgement carries the install result; every query, table, solve
 * and tile is a RequestProduct whose packed payload pages are released after
 * decoding; Cancel holds the coordinator's slot until the worker proves the
 * cancelled work settled; a crash restarts once and repeated failure keeps
 * passive fallback until the accepted key changes or Retry.
 */
export function createWorldOpticalQueries(
	roots: () => readonly Object3D[],
	suspended: () => boolean = () => false,
	incompleteGeometry: () => string | null = () => null,
	coordinator?: OpticalCoordinator,
	spawnWorker: () => Worker = () =>
		new Worker(new URL('./scene.worker.ts', import.meta.url), { type: 'module' }),
	capacity?: OpticalCapacity,
	/** Where the solved world goes when this view stops, and comes from when it starts. */
	shelf?: WorldShelf,
	/** The device that draws this Canvas, once it stands; the worker opens its own without. */
	canvasDevice?: () => Promise<GpuDevice | null>,
) {
	const capture = createOpticalCapture();
	const newEpoch = (): Epoch => ({
		project: 'world:' + ++nextWorldScope,
		source: 0,
		assets: 0,
		acceptance: 0,
	});
	let epoch: Epoch = newEpoch();
	/** Finished products that go along with the world, by name. */
	const kept = new Map<string, unknown>();
	const leaving = new Set<() => void>();
	let worldsTaken = 0;
	let worldsLeft = 0;
	let lease: CaptureLease | null = null;
	/** The accepted snapshot `lease` describes; any other means a full capture. */
	let leased: { readonly snapshotId: string; readonly generation: number } | null = null;
	let controller = new AbortController();
	let disposed = false;
	let settled: Install | null = null;
	let building: Promise<Install> | null = null;
	let queue = Promise.resolve();
	let tokenSerial = 0;
	let rejectedJobs = 0;
	let uploadBatches = 0;
	let uploadBytes = 0;
	let peakUploadBatchBytes = 0;
	let peakMeshUploadBytes = 0;
	let discardedUploads = 0;
	/** Main-thread committed-optical mirror lease for the worker-resident G4 generation. */
	let causticCommittedLease: CapacityLease | null = null;
	const releaseCausticCommittedLease = () => {
		causticCommittedLease?.release();
		causticCommittedLease = null;
	};
	const commitCausticCommittedBytes = (bytes: number) => {
		if (!capacity) return;
		const safeBytes = Math.max(0, Math.round(bytes));
		if (safeBytes === 0) {
			releaseCausticCommittedLease();
			return;
		}
		if (!causticCommittedLease || causticCommittedLease.released()) {
			causticCommittedLease = capacity.require(
				'g4-caustic-committed',
				{ gpu: 0, cpu: safeBytes },
				'committed-optical',
			);
		} else {
			causticCommittedLease.commit({ gpu: 0, cpu: safeBytes });
		}
		chargeWorker();
	};
	/** The rest of what the worker says it holds: only the page can add everything up. */
	let workerHeld: CapacityBytes = { gpu: 0, cpu: 0 };
	let workerLease: CapacityLease | null = null;
	const chargeWorker = () => {
		if (!capacity || disposed) return;
		workerLease ??= capacity.require('scene-worker', { gpu: 0, cpu: 0 }, 'committed-optical');
		workerLease.commit({
			gpu: workerHeld.gpu,
			cpu: Math.max(0, workerHeld.cpu - (causticCommittedLease?.bytes().cpu ?? 0)),
		});
	};
	let shortages = 0;
	const learn = (demand: CapacityDemand) => {
		const strained = demand.shortages > shortages || coordinator?.sustainedLatencyBreach() === true;
		shortages = demand.shortages;
		capacity?.learn(demand, strained);
	};
	const buildCausticCapacitySync = (): CausticCapacitySync | undefined => {
		if (!capacity) return undefined;
		const stats = capacity.stats();
		const worker = workerLease?.bytes() ?? { gpu: 0, cpu: 0 };
		const ownCommitted = worker.cpu + (causticCommittedLease?.bytes().cpu ?? 0);
		const others = capacity.others();
		const reach = capacity.reach();
		return {
			limits: stats.limits,
			...(reach ? { reach } : {}),
			externalUsed: {
				gpu: Math.max(0, stats.used.gpu - worker.gpu) + others.gpu,
				cpu: Math.max(0, stats.used.cpu - ownCommitted) + others.cpu,
			},
		};
	};
	const transfers = new Map<
		string,
		{
			requests: number;
			requestBytes: number;
			responseBytes: number;
			pages: number;
			requestSchemaBytes: number;
			responseSchemaBytes: number;
		}
	>();
	const transferOf = (producer: string) => {
		let entry = transfers.get(producer);
		if (!entry) {
			entry = {
				requests: 0,
				requestBytes: 0,
				responseBytes: 0,
				pages: 0,
				requestSchemaBytes: 0,
				responseSchemaBytes: 0,
			};
			transfers.set(producer, entry);
		}
		return entry;
	};
	// DEV-only WS0/WS3 telemetry: count JSON-schema bytes as well as binary pages.
	// Production builds keep binary counters without serializing payloads.
	const schemaBytes = (value: unknown): number => {
		if (!import.meta.env.DEV) return 0;
		try {
			return new TextEncoder().encode(JSON.stringify(value)).byteLength;
		} catch {
			return 0;
		}
	};
	/** A world taken over counts device generations from where its first view was. */
	let generationShift = 0;
	const generation = () => (coordinator?.stats().deviceGeneration ?? 0) + generationShift;
	let deviceService: ReturnType<typeof serveDevice> | null = null;
	let connected: Worker | null = null;
	/** Take the device back. What the GPU is not done with is charged to this Canvas until it is. */
	function endService(reason: string): void {
		relayGone = null;
		deviceAsked = null;
		connected = null;
		const service = deviceService;
		deviceService = null;
		if (service) closeService(service, reason);
	}
	/** Until the GPU is done with it, what a service made is charged to this Canvas. */
	function closeService(service: ReturnType<typeof serveDevice>, reason: string): void {
		const freed = service.close(reason);
		const gpu = service.stats().bufferBytes;
		if (!gpu) return;
		const left = capacity?.require('scene-worker-leaving', { gpu, cpu: 0 }, 'job-scratch');
		void freed.then(() => left?.release());
	}
	/** A thread that ended holds nothing more, whether or not another comes in its place. */
	function disconnectDevice(thread: Worker): void {
		if (connected !== thread) return;
		endService('worker-ended');
		workerHeld = { gpu: 0, cpu: 0 };
		chargeWorker();
	}
	const ownership = { connect: connectDevice, disconnect: disconnectDevice };
	/** Give a worker the device of this Canvas; what it had on another is lost. */
	function connectDevice(
		target: Worker,
		device = canvasDevice,
		/** There was a device, and it did not prove well: the worker is not to go on without one. */
		unwell?: () => void,
	): void {
		if (!device) return;
		endService('replaced');
		connected = target;
		// DEV-only control: the same work on a device of the worker's own.
		if (
			import.meta.env.DEV &&
			(globalThis as { __biskiqG4Device?: unknown }).__biskiqG4Device === 'private'
		) {
			target.postMessage({ kind: 'gpu-device', port: null });
			return;
		}
		const { port1, port2 } = new MessageChannel();
		target.postMessage({ kind: 'gpu-device', port: port2 }, [port2]);
		const asked = (deviceAsked = {});
		void device()
			.catch(() => null)
			.then((device) => {
				if (disposed || asked !== deviceAsked || (!device && unwell)) {
					port1.postMessage({ kind: 'lost', reason: 'left' } satisfies RelayReply);
					port1.close();
					if (!disposed && asked === deviceAsked) unwell?.();
					return;
				}
				const service = serveDevice({
					port: port1 as unknown as RelayPort,
					device,
					group: workerGroup,
					ended: (reason) => {
						if (reason === RELAY_FAILED && deviceService === service)
							recoverRelay(target, device, service);
					},
				});
				deviceService = service;
			});
	}
	const recoveries = createRecoveryBudget();
	/** Names the relay that holds the light of this World, and goes along with it. */
	let relayAttempt = 0;
	/** Set once no other relay is tried for this World. */
	let relayGone: { readonly again: () => void } | null = null;
	const relayListeners = new Set<() => void>();
	/** Another relay for the same worker; until the device proves well, whoever asks for it waits. */
	function recoverRelay(
		target: Worker,
		device: GpuDevice | null,
		failed: ReturnType<typeof serveDevice>,
	): void {
		if (disposed) return;
		const giveUp = () => {
			// The next World may ask less of the device, or other commands.
			relayGone = { again: () => recoverRelay(target, device, failed) };
			for (const tell of [...relayListeners]) tell();
		};
		if (!recoveries.take(`${generation()}:${epochKey(epoch)}`)) {
			giveUp();
			return;
		}
		const freed = failed.close(RELAY_FAILED);
		relayAttempt += 1;
		connectDevice(target, () => healthyDevice(device, freed), giveUp);
		for (const tell of [...relayListeners]) tell();
	}
	let deviceAsked: object | null = null;
	/** Services for threads of the page that belong to no Canvas, and what ends each. */
	const lent = new Set<(reason: string) => void>();
	const endLoans = (reason: string) => {
		for (const end of [...lent]) end(reason);
	};
	const withdrawDevice =
		canvasDevice && coordinator
			? offerDevice((port) => {
					let service: ReturnType<typeof serveDevice> | null = null;
					const end = (reason: string) => {
						if (!lent.delete(end)) return;
						if (service) return closeService(service, reason);
						port.postMessage({ kind: 'lost', reason } satisfies RelayReply, []);
						port.close();
					};
					lent.add(end);
					void canvasDevice()
						.catch(() => null)
						.then((device) => {
							if (lent.has(end)) service = serveDevice({ port, device, group: workerGroup });
						});
					return () => end('returned');
				})
			: () => {};
	const newWorker = () => {
		const client = createBoundedWorkerClient({
			createWorker: () => {
				const thread = spawnWorker();
				threads.set(client, thread);
				// Not this Canvas, when another has taken the World over since.
				owners.get(client)?.connect(thread);
				const terminate = thread.terminate.bind(thread);
				thread.terminate = () => {
					terminate();
					owners.get(client)?.disconnect(thread);
				};
				return thread as unknown as BoundedWorkerLike;
			},
			// The next accepted request recaptures the whole World on the new realm.
			restoreManifest: () => 'on-demand',
			deviceGeneration: generation,
		});
		owners.set(client, ownership);
		return client;
	};
	let worker = newWorker();
	/** What the worker is asked for now. */
	const serving: Set<{ readonly purpose: OpticalPurpose }> = new Set();
	async function served<T>(purpose: OpticalPurpose, run: () => Promise<T>): Promise<T> {
		const unit = { purpose };
		// The coordinator may be at it to start this very unit.
		const tell = () => queueMicrotask(() => coordinator?.wake());
		serving.add(unit);
		tell();
		try {
			return await run();
		} finally {
			serving.delete(unit);
			tell();
		}
	}
	/**
	 * What its GPU work is for: it comes in one order, so what is awaited most takes along all before it.
	 * What nobody waits for any more is short, and memory goes once it is done.
	 */
	const servedNow = () => mostUrgent([...serving].map(({ purpose }) => purpose)) ?? 'coarse';
	const workerGroup = (submit: () => void) => gpuGroup(submit, servedNow);
	/** GPU work of the worker, or of what shows its light, in the slot of this Canvas. */
	async function gpuGroup(
		submit: () => void | Promise<void>,
		purposeNow?: () => OpticalPurpose,
	): Promise<SlotRun | null> {
		if (coordinator)
			return inGpuSlot(
				coordinator,
				() => descriptorOf('optical-gpu', '1', 'refined', 'gpu'),
				() => disposed,
				submit,
				purposeNow,
			);
		await submit();
		return { error: null, retired: Promise.resolve(null) };
	}
	const stale = (expected: Epoch, signal: AbortSignal) =>
		signal.aborted || suspended() || !sameEpoch(epoch, expected);
	const revisionOf = (at: Epoch) => `${at.source}:${at.assets}:${at.acceptance}`;
	const revisionKey = () => revisionOf(epoch);
	const epochKey = (at: Epoch = epoch) => JSON.stringify(at);
	const snapshotIdOf = (at: Epoch) => `${at.project}/${revisionOf(at)}`;
	/** True while the worker's accepted snapshot is the one this client installed. */
	const resident = () => {
		const stats = worker.stats();
		return (
			leased !== null &&
			stats.snapshotId === leased.snapshotId &&
			stats.snapshotGeneration === leased.generation &&
			!stats.passiveFallback
		);
	};
	const currentInstall = () => (settled !== null && resident() ? settled : null);
	const passiveFor = (at: Epoch) => {
		const stats = worker.stats();
		return stats.passiveFallback && stats.passiveKey === epochKey(at);
	};

	function syncCoordinator(): void {
		coordinator?.bindAccepted({
			project: epoch.project,
			epoch,
			acceptedRevision: revisionKey(),
		});
	}
	syncCoordinator();

	/**
	 * One product on the accepted snapshot. Payload pages are decoded as they
	 * complete; non-final payloads go to `progress`. Leases are released once
	 * the final page arrived (the worker refuses Release of a live token).
	 */
	function product<T>(
		recipe: Recipe,
		at: Epoch,
		value: unknown,
		signal: AbortSignal,
		purpose: string,
		progress?: (value: T) => void,
	): Promise<T> {
		const snapshotId = worker.snapshotId();
		const asked = worker;
		if (snapshotId === null || !resident())
			return Promise.reject(new Error('snapshot-not-acknowledged'));
		if (signal.aborted) return Promise.reject(signal.reason ?? new Error('cancelled'));
		const encoded = encodePackedPayload(value, MAX_BOUNDED_PAGE_BYTES);
		const transfer = transferOf(recipe.name);
		transfer.requests += 1;
		transfer.requestBytes += encoded.buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0);
		transfer.requestSchemaBytes += schemaBytes(encoded.schema);
		const token: ProductToken = {
			id: ++tokenSerial,
			project: at.project,
			epoch: at,
			acceptedRevision: revisionOf(at),
			dependencySignature: SCENE_DEPENDENCY,
			producer: recipe.name,
			producerVersion: recipe.version,
			purpose,
			deviceGeneration: generation(),
		};
		const pages: ArrayBuffer[] = [];
		const leases: BoundedHandle[] = [];
		let result: { readonly value: T } | null = null;
		const request = worker.requestProduct(
			{
				family: 'request-product',
				token,
				snapshotId,
				recipe: {
					name: recipe.name,
					version: recipe.version,
					sourceMask: [],
					pathMask: [],
					pageRange: SCENE_PAGE_RANGE,
					resolution: 1,
					seedRange: [0, 0],
				},
				input: encoded.schema,
				inputBuffers: encoded.buffers,
			},
			{
				onPage: (page) => {
					transfer.responseBytes += page.byteLength;
					transfer.pages += 1;
					if (page.payload !== undefined) transfer.responseSchemaBytes += schemaBytes(page.payload);
					pages.push(page.bytes);
					leases.push(page.lease);
					if (page.payload === undefined) return;
					const decoded = decodePayload<T>(page.payload, pages);
					const { held, demand } = decoded as WorkerHeld;
					if (held && asked === worker) {
						workerHeld = held;
						chargeWorker();
						if (demand) learn(demand);
					}
					pages.length = 0;
					if (page.final) result = { value: decoded };
					else progress?.(decoded);
				},
			},
		);
		const abort = () => request.cancel();
		signal.addEventListener('abort', abort, { once: true });
		return request.promise.then(
			() => {
				signal.removeEventListener('abort', abort);
				asked.release(leases, token.id);
				if (result === null) throw new Error('product-without-payload');
				return result.value;
			},
			(error: unknown) => {
				signal.removeEventListener('abort', abort);
				throw error;
			},
		);
	}

	/**
	 * One worker job on the accepted World (D1 solve or G3 tile). Nothing from an
	 * obsolete epoch, or from geometry that became incomplete meanwhile, is
	 * delivered: progress included.
	 */
	/** Release a resident generation if a delivered outcome is discarded as stale/unfit. */
	async function discardResidentOutcome(value: unknown, at: Epoch): Promise<void> {
		if (!value || typeof value !== 'object') return;
		const outcome = value as {
			readonly status?: unknown;
			readonly generation?: { readonly generationId?: unknown };
		};
		if (outcome.status !== 'published') return;
		const generationId = outcome.generation?.generationId;
		if (typeof generationId !== 'string' || generationId.length === 0) return;
		try {
			await releaseCausticGeneration(generationId, at);
		} catch {
			// Worker cleanup on cancel/next job/snapshot is the fallback.
		}
	}

	async function work<O extends { status: string; epoch: Epoch }>(
		recipe: Recipe,
		job: unknown,
		purpose: string,
		signal?: AbortSignal,
		progress?: (outcome: O) => void,
		extraPayload?: Record<string, unknown>,
	): Promise<O | { status: 'cancelled' | 'superseded'; epoch: Epoch; reason: string }> {
		const expected = epoch;
		const lifetime = controller.signal;
		const combined = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
		const refused = (status: 'cancelled' | 'superseded', reason: string) => ({
			status,
			epoch: expected,
			reason,
		});
		if (combined.aborted) return refused('cancelled', 'cancelled');
		const install = await accept();
		if (stale(expected, combined)) return refused('superseded', 'obsolete-acceptance');
		if (install.status !== 'installed') return refused('superseded', install.reason);
		const fit = () => !stale(expected, combined) && incompleteGeometry() === null;
		try {
			const { outcome } = await product<{ outcome: O }>(
				recipe,
				expected,
				extraPayload ? { epoch: expected, job, ...extraPayload } : { epoch: expected, job },
				combined,
				purpose,
				(value) => {
					if (fit()) progress?.(value.outcome);
				},
			);
			if (stale(expected, combined)) {
				await discardResidentOutcome(outcome, expected);
				return refused('superseded', 'obsolete-acceptance');
			}
			// Geometry that became incomplete during the job makes the reply unfit, as for queries.
			const lost = incompleteGeometry();
			if (lost !== null) {
				await discardResidentOutcome(outcome, expected);
				return refused('superseded', 'incomplete-world:' + lost);
			}
			return outcome;
		} catch {
			rejectedJobs++;
			return combined.aborted
				? refused('cancelled', 'cancelled')
				: refused('superseded', 'worker-job-error');
		}
	}

	function invalidate(kind: 'source' | 'assets' = 'source') {
		if (disposed) return;
		controller.abort('superseded');
		controller = new AbortController();
		epoch = { ...epoch, [kind]: epoch[kind] + 1, acceptance: epoch.acceptance + 1 };
		settled = null;
		building = null;
		kept.clear();
		syncCoordinator();
		relayGone?.again();
	}

	/** Leave the solved world for the next view and start over; false when there is none to leave. */
	function handOver(): boolean {
		if (disposed || !shelf) return false;
		for (const keep of leaving) keep();
		const install = currentInstall();
		if (kept.size === 0 || install?.status !== 'installed' || !lease || !leased) return false;
		controller.abort('superseded');
		controller = new AbortController();
		shelf.put({
			worker,
			epoch,
			lease,
			leased,
			settled: install,
			tokenSerial,
			relayAttempt,
			held: workerHeld,
			causticBytes: causticCommittedLease?.bytes().cpu ?? 0,
			products: new Map(kept),
		});
		owners.delete(worker);
		worldsLeft += 1;
		kept.clear();
		releaseCausticCommittedLease();
		workerHeld = { gpu: 0, cpu: 0 };
		workerLease?.release();
		workerLease = null;
		generationShift = 0;
		endService(LEFT);
		worker = newWorker();
		lease = null;
		leased = null;
		settled = null;
		building = null;
		epoch = newEpoch();
		syncCoordinator();
		return true;
	}

	/** Go on with a world that another view solved: its epoch replaces this view's. */
	function takeOver(world: ShelvedWorld): void {
		controller.abort('superseded');
		controller = new AbortController();
		worker.dispose();
		worker = world.worker;
		owners.set(worker, ownership);
		const thread = threads.get(worker);
		if (thread) connectDevice(thread);
		generationShift = 0;
		generationShift = worker.stats().deviceGeneration - generation();
		({ epoch, lease, leased, settled, tokenSerial, relayAttempt } = world);
		building = null;
		kept.clear();
		for (const [name, value] of world.products) kept.set(name, value);
		workerHeld = world.held;
		commitCausticCommittedBytes(world.causticBytes);
		chargeWorker();
		worldsTaken += 1;
		syncCoordinator();
	}

	function accept(): Promise<Install> {
		const expected = epoch;
		const signal = controller.signal;
		const current = () => !disposed && !suspended() && !signal.aborted;
		const refused = (status: 'refused' | 'superseded', reason: string): Install => {
			rejectedJobs++;
			return { status, epoch: expected, reason };
		};
		if (!current()) return Promise.resolve(refused('refused', 'world-not-accepted'));
		if (passiveFor(expected)) return Promise.resolve(refused('refused', 'worker-passive-fallback'));
		const incomplete = incompleteGeometry();
		if (incomplete !== null)
			return Promise.resolve(refused('refused', 'incomplete-world:' + incomplete));
		const installed = currentInstall();
		if (installed?.status === 'installed' && sameEpoch(installed.epoch, expected))
			return Promise.resolve(installed);
		if (building) return building;
		const job = queue.then(async (): Promise<Install> => {
			if (!current()) return refused('superseded', 'obsolete-acceptance');
			try {
				// A delta is only valid against the snapshot the worker still holds.
				const base = resident() ? lease : null;
				const captured = await capture(roots(), expected, base, signal);
				if (!current()) return refused('superseded', 'obsolete-acceptance');
				const solved = resident() ? null : (shelf?.take(captured.lease, captured.drawn) ?? null);
				if (solved) {
					takeOver(solved);
					return refused('superseded', 'obsolete-acceptance');
				}
				const { update } = captured;
				const plan = planMeshUploads(update.meshes, POLICY_OPTICAL_UPLOAD_BYTES);
				uploadBatches += plan.batches.length;
				uploadBytes += plan.totalBytes;
				peakUploadBatchBytes = Math.max(peakUploadBatchBytes, plan.peakBatchBytes);
				peakMeshUploadBytes = Math.max(peakMeshUploadBytes, plan.peakMeshBytes);
				const owned = meshBuffers(update.meshes);
				const encoded = encodeReferencePayload(
					{ update: { ...update, meshes: [] }, meshes: update.meshes },
					(buffer) => owned.has(buffer),
				);
				const byteLength = encoded.buffers.reduce((sum, bytes) => sum + bytes.byteLength, 0);
				const snapshotId = snapshotIdOf(expected);
				const ack = await worker.installSnapshot(
					{
						family: 'install-snapshot',
						requestId: worker.nextRequestId(),
						epoch: expected,
						acceptedRevision: revisionOf(expected),
						dependencySignature: SCENE_DEPENDENCY,
						snapshotId,
						manifest: {
							version: SCENE_MANIFEST_VERSION,
							hash: epochKey(expected),
							geometryHash: '',
							coverageHash: '',
							textureHash: '',
							byteLength,
						},
						changed: encoded.buffers.map((bytes, index) => ({
							name: `c${index}`,
							bytes,
							byteLength: bytes.byteLength,
						})),
						content: encoded.schema,
						released: [],
					},
					{ signal },
				);
				if (!ack.ok) {
					// Abandoned installs never commit; other refusals force a whole recapture.
					if (ack.reason === 'cancelled') discardedUploads += 1;
					else {
						lease = null;
						leased = null;
					}
					return current()
						? refused('refused', ack.reason ?? 'install-refused')
						: refused('superseded', 'obsolete-acceptance');
				}
				const result = ack.detail as Install;
				lease = captured.lease;
				leased = { snapshotId, generation: worker.stats().snapshotGeneration };
				if (!current()) return refused('superseded', 'obsolete-acceptance');
				const lost = incompleteGeometry();
				if (lost !== null) return refused('refused', 'incomplete-world:' + lost);
				settled = result;
				return result;
			} catch (error) {
				return current()
					? refused('refused', error instanceof Error ? error.message : 'optical-capture-error')
					: refused('superseded', 'obsolete-acceptance');
			}
		});
		building = job;
		queue = job.then(() => {
			if (building === job) building = null;
		});
		return job;
	}

	async function queryDirect(
		queries: readonly Query[],
		signal?: AbortSignal,
	): Promise<QueryResult[]> {
		const expected = epoch;
		const lifetime = controller.signal;
		const combined = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
		const unavailable = (reason: string) => queries.map(() => uncertainty(reason));
		if (combined.aborted) return unavailable('cancelled');
		if (queries.length > 4096) return unavailable('query-batch-budget');
		if (passiveFor(expected)) return unavailable('worker-passive-fallback');
		const install = await accept();
		if (stale(expected, combined)) return unavailable('superseded');
		if (install.status !== 'installed') return unavailable(install.reason);
		try {
			const { results } = await product<QueryOutput>(
				SCENE_RECIPES.query,
				expected,
				{ epoch: expected, queries },
				combined,
				'visibility',
			);
			if (stale(expected, combined)) return unavailable('superseded');
			const incomplete = incompleteGeometry();
			if (incomplete !== null) return unavailable('incomplete-world:' + incomplete);
			return results.length === queries.length
				? results
				: unavailable('unexpected-worker-response');
		} catch {
			rejectedJobs++;
			return unavailable(combined.aborted ? 'cancelled' : 'worker-query-error');
		}
	}

	/**
	 * Admit a producer unit through the per-Canvas coordinator. The token id is
	 * checked at admission and again when the unit completes; cancellation of
	 * the caller or token aborts the worker request immediately.
	 */
	function descriptorOf(
		producer: string,
		producerVersion: string,
		purpose: OpticalPurpose,
		dependencySignature: string,
		extra: Partial<OpticalRequestDescriptor> = {},
	): OpticalRequestDescriptor {
		return opticalRequest({
			project: epoch.project,
			epoch,
			acceptedRevision: revisionKey(),
			dependencySignature,
			producer,
			producerVersion,
			purpose,
			deviceGeneration: coordinator?.stats().deviceGeneration ?? 0,
			...extra,
		});
	}

	async function coordinated<T extends { status: string; epoch: Epoch }>(
		descriptor: OpticalRequestDescriptor,
		signal: AbortSignal | undefined,
		run: (combinedSignal: AbortSignal, yieldQuantum: () => Promise<void>) => Promise<T>,
		options: {
			readonly fallbackEpoch?: Epoch;
			readonly coalesceKey?: string;
			/** It may run while a solve or a display does. */
			readonly beside?: boolean;
		} = {},
	): Promise<T> {
		const noopYield = async () => {};
		if (!coordinator) return run(signal ?? new AbortController().signal, noopYield);
		// What a stopped request depends on is of the past, and would end the current work.
		if (signal?.aborted)
			return {
				status: 'cancelled',
				epoch: options.fallbackEpoch ?? epoch,
				reason: 'cancelled',
			} as unknown as T;
		coordinator.bindAccepted({
			project: epoch.project,
			epoch,
			acceptedRevision: revisionKey(),
		});
		coordinator.setDependency(descriptor.producer, descriptor.dependencySignature);
		const token = coordinator.open(descriptor);
		const onAbort = () => coordinator.cancel(token, 'cancelled');
		signal?.addEventListener('abort', onAbort, { once: true });
		const combined = signal ? AbortSignal.any([signal, token.signal]) : token.signal;
		const outcome = await coordinator.submit(token, {
			kind: 'worker',
			producer: descriptor.producer,
			thread: 'optical-scene',
			...(options.beside ? { beside: true } : {}),
			...(options.coalesceKey === undefined ? {} : { coalesceKey: options.coalesceKey }),
			current: () => !signal?.aborted,
			run: ({ yieldQuantum }) =>
				served(descriptor.purpose, () => run(combined, yieldQuantum ?? noopYield)),
		});
		signal?.removeEventListener('abort', onAbort);
		if (outcome.status === 'completed') return outcome.value;
		const status =
			outcome.reason.includes('obsolete') || outcome.reason === 'superseded'
				? 'superseded'
				: 'cancelled';
		return {
			status,
			epoch: options.fallbackEpoch ?? epoch,
			reason: outcome.reason,
		} as unknown as T;
	}

	/** One retained diffuse epoch on the accepted World; never installs a stale result. */
	const diffuse = (job: DiffuseJob, signal?: AbortSignal): Promise<DiffuseOutcome> =>
		coordinated(
			descriptorOf(
				'diffuse-d1',
				'd1/1',
				job.display?.level === 'fine' ? 'refined' : 'coarse',
				job.sources.key,
				{
					coverage: `receivers:${job.receivers.length}`,
					resolution: job.gatherRays,
				},
			),
			signal,
			(combined) =>
				work<DiffuseOutcome>(
					SCENE_RECIPES.diffuse,
					job,
					job.display?.level === 'fine' ? 'refined' : 'coarse',
					combined,
				),
			{
				coalesceKey: `diffuse-d1|${job.display?.level ?? 'none'}|${job.sources.key}|${job.receivers.length}|${job.gatherRays}`,
				// Display rays read the light that a solve starts from, and change nothing of it.
				beside: job.display !== undefined,
			},
		);

	/** The solve on screen, so that the page can carry it through an edit of its lights. */
	const liveKit = (job: LiveKitRequest, signal?: AbortSignal): Promise<LiveKitOutcome> =>
		served('presentation', () =>
			work<LiveKitOutcome>(SCENE_RECIPES.liveKit, job, 'presentation', signal),
		);

	/** One G3 view tile: `onPass` receives each non-final pass of this epoch. */
	const trace = (
		job: TraceJob,
		onPass: (outcome: TraceOutcome) => void,
		signal?: AbortSignal,
	): Promise<TraceOutcome> =>
		coordinated(
			// The quick picture of first light is awaited as much as that light is.
			descriptorOf(
				'trace-g3',
				'g3/1',
				job.interim ? 'first-valid' : 'settled',
				`${job.sources.key}|${job.view.key}`,
				{
					coverage: `view:${job.view.key}`,
					resolution: `${job.view.width}x${job.view.height}`,
					view: {
						cameraKey: job.view.key,
						projection: `${job.view.width}x${job.view.height}:${job.view.inverseProjection.join(',')}`,
						viewport: [job.view.width, job.view.height],
						displayPurpose: 'stage',
					},
				},
			),
			signal,
			async (combined) => {
				const result = await work<TraceOutcome>(
					SCENE_RECIPES.trace,
					job,
					'settled',
					combined,
					(pass) => {
						onPass(pass);
					},
				);
				return result;
			},
			{
				coalesceKey: `trace-g3|${job.view.key}|${job.sources.key}|${job.view.width}x${job.view.height}`,
				beside: job.interim === true,
			},
		);

	/**
	 * G4 Stage 6a/6b · one caustic update on the accepted World. It never runs on
	 * camera motion: its dependency is the D1 source key and the caster key.
	 * Accepts WS5 progressive `purpose` ('first-valid' at rank 5a, 'refinement' at
	 * rank 5b WRR, or 'settled') and synchronizes per-Canvas UMA capacity limits.
	 */
	const caustic = (
		job: CausticJob,
		dependency: string,
		signal?: AbortSignal,
		options?: {
			readonly purpose?: 'first-valid' | 'refinement' | 'settled';
			readonly next?: CausticInput['next'];
		},
	): Promise<CausticResidentOutcome> => {
		const purpose = options?.purpose ?? 'settled';
		return coordinated(
			descriptorOf('caustic-g4', 'g4/1', purpose, dependency, {
				coverage: `sources:${job.sources.key}`,
			}),
			signal,
			async (combined, yieldQuantum) => {
				// Yield a quantum before starting background refinement if a higher-priority
				// or WRR-preferred peer is waiting.
				if (purpose === 'refinement') await yieldQuantum();
				if (combined.aborted) {
					return { status: 'cancelled', epoch, reason: 'cancelled' } as CausticResidentOutcome;
				}
				const capacitySync = buildCausticCapacitySync();
				const outcome = await work<CausticResidentOutcome>(
					SCENE_RECIPES.caustic,
					job,
					purpose,
					combined,
					undefined,
					{
						...(capacitySync ? { capacitySync } : {}),
						...(options?.next ? { next: options.next } : {}),
					},
				);
				if (outcome.status === 'published') {
					commitCausticCommittedBytes(outcome.generation.residentBytes);
				} else if (outcome.status === 'absent' || outcome.status === 'withheld') {
					releaseCausticCommittedLease();
				}
				return outcome;
			},
			{ coalesceKey: `caustic-g4|${purpose}|${dependency}` },
		);
	};

	/**
	 * WS6-correct · validation-pilot allocation preflight. Returns the canonical
	 * production plan and allocation summary, or null when cancelled/stale.
	 */
	const causticAllocate = async (
		job: CausticJob,
		dependency: string,
		signal?: AbortSignal,
		base?: Ws6BaseRequester<CausticResidentPublished>,
	): Promise<Ws6AllocationReply | null> => {
		const envelope = await coordinated<{
			status: string;
			epoch: Epoch;
			reply: Ws6AllocationReply | null;
		}>(
			descriptorOf('caustic-g4', 'g4/1', 'first-valid', dependency, {
				coverage: `sources:${job.sources.key}`,
				resolution: 0,
			}),
			signal,
			async (combined, yieldQuantum) => {
				if (combined.aborted) return { status: 'cancelled', epoch, reply: null };
				const expected = epoch;
				const install = await accept();
				if (stale(expected, combined) || install.status !== 'installed')
					return { status: 'cancelled', epoch, reply: null };
				const capacitySync = buildCausticCapacitySync();
				try {
					const { reply } = await product<CausticAllocateOutput>(
						SCENE_RECIPES.causticAllocate,
						expected,
						{
							epoch: expected,
							job,
							key: dependency,
							...(capacitySync ? { capacitySync } : {}),
							...(base ? { base: base.ids } : {}),
						},
						combined,
						'first-valid',
						// The light of the base comes before the plan, and is taken or given back as any is.
						(early) => {
							const candidate = early.base?.reply.candidate;
							if (!early.base || !candidate) return;
							if (!base || stale(expected, combined) || incompleteGeometry() !== null) {
								void discardResidentOutcome(
									{ status: 'published', generation: candidate.generation },
									expected,
								);
								return;
							}
							commitCausticCommittedBytes(candidate.generation.residentBytes);
							base.deliver(early.base);
						},
					);
					if (stale(expected, combined) || incompleteGeometry() !== null)
						return { status: 'cancelled', epoch, reply: null };
					return { status: 'published', epoch, reply };
				} catch {
					rejectedJobs++;
					return { status: 'cancelled', epoch, reply: null };
				}
			},
			{
				coalesceKey: `caustic-allocate|${dependency}`,
				fallbackEpoch: epoch,
			},
		);
		return 'reply' in envelope ? envelope.reply : null;
	};

	/**
	 * WS6-correct · one milestone on the single live producer continuation.
	 * Returns null on cancellation, supersession or transport error so the
	 * delivery transaction drops the continuation without installing.
	 */
	const causticMilestone = async (
		job: CausticJob,
		request: Ws6MilestoneRequest,
		plan: Ws6ProductionPlan,
		dependency: string,
		signal?: AbortSignal,
		options?: { readonly purpose?: 'first-valid' | 'refinement' | 'settled' },
	): Promise<Ws6MilestoneReply<CausticResidentPublished> | null> => {
		const purpose = options?.purpose ?? 'settled';
		const envelope = await coordinated<{
			status: string;
			epoch: Epoch;
			reply: Ws6MilestoneReply<CausticResidentPublished> | null;
		}>(
			descriptorOf('caustic-g4', 'g4/1', purpose, dependency, {
				coverage: `sources:${job.sources.key}`,
				resolution: request.step,
			}),
			signal,
			async (combined, yieldQuantum) => {
				if (purpose === 'refinement') await yieldQuantum();
				if (combined.aborted) return { status: 'cancelled', epoch, reply: null };
				const expected = epoch;
				const install = await accept();
				if (stale(expected, combined) || install.status !== 'installed')
					return { status: 'cancelled', epoch, reply: null };
				const capacitySync = buildCausticCapacitySync();
				try {
					const { reply } = await product<CausticMilestoneOutput>(
						SCENE_RECIPES.causticMilestone,
						expected,
						{
							epoch: expected,
							job,
							request,
							plan,
							...(capacitySync ? { capacitySync } : {}),
						},
						combined,
						purpose,
					);
					if (stale(expected, combined) || incompleteGeometry() !== null) {
						if (reply?.outcome === 'publication' && reply.candidate)
							await discardResidentOutcome(
								{ status: 'published', generation: reply.candidate.generation },
								expected,
							);
						return { status: 'cancelled', epoch, reply: null };
					}
					if (reply?.outcome === 'publication' && reply.candidate)
						commitCausticCommittedBytes(reply.candidate.generation.residentBytes);
					return { status: 'published', epoch, reply };
				} catch {
					rejectedJobs++;
					return { status: 'cancelled', epoch, reply: null };
				}
			},
			{
				coalesceKey: `caustic-milestone|${request.continuationId}|${request.step}|${dependency}`,
				fallbackEpoch: epoch,
			},
		);
		return 'reply' in envelope ? envelope.reply : null;
	};

	/**
	 * WS6 · release a live producer continuation and discard its unsealed
	 * prefix. Installed generations stay resident until released by ID.
	 */
	async function releaseCausticContinuation(
		continuationId: string,
		at: Epoch = epoch,
	): Promise<CausticReleaseAck> {
		if (disposed) return { acknowledged: false, reason: 'disposed' };
		if (worker.snapshotId() === null || !resident())
			return { acknowledged: false, reason: 'worker-not-resident' };
		try {
			const targetEpoch = sameEpoch(at, epoch) ? at : epoch;
			const result = await product<CausticGenerationOutput>(
				SCENE_RECIPES.causticGeneration,
				targetEpoch,
				{
					epoch: targetEpoch,
					operation: 'release-continuation',
					continuationId,
				} satisfies CausticGenerationInput,
				new AbortController().signal,
				'release',
			);
			return { acknowledged: true, released: result.released === true };
		} catch (error) {
			return {
				acknowledged: false,
				reason: error instanceof Error && error.message ? error.message : 'release-failed',
			};
		}
	}

	/**
	 * WS2 · raster navigation term on the accepted World. It reads the retained
	 * display state and one resident generation; camera motion never requests it.
	 */
	const causticNavigation = (
		job: CausticNavigationRequest,
		signal?: AbortSignal,
	): Promise<CausticNavigationOutcome> =>
		coordinated(
			descriptorOf(
				'g4-caustic-navigation',
				'g4/1',
				'presentation',
				`${job.generationId}|${job.epochKey}|${job.layoutKey}`,
				{
					coverage: `layout:${job.level}`,
					resolution: job.sites.length,
				},
			),
			signal,
			(combined) =>
				work<CausticNavigationOutcome>(
					SCENE_RECIPES.causticNavigation,
					job,
					'presentation',
					combined,
				),
			{ coalesceKey: `g4-caustic-navigation|${job.generationId}|${job.epochKey}|${job.layoutKey}` },
		);

	/**
	 * WS3 · release one worker-resident caustic generation by ID. The reply is a
	 * fixed-size acknowledgement; a stale release of an already replaced ID is
	 * harmless and never touches the current generation.
	 */
	async function releaseCausticGeneration(
		generationId: string,
		at: Epoch = epoch,
	): Promise<CausticReleaseAck> {
		if (disposed) return { acknowledged: false, reason: 'disposed' };
		if (worker.snapshotId() === null || !resident())
			return { acknowledged: false, reason: 'worker-not-resident' };
		try {
			// A release targets whatever snapshot the worker now holds: generation IDs
			// are unique per store attempt, so an old ID on a newer snapshot is safe.
			const targetEpoch = sameEpoch(at, epoch) ? at : epoch;
			const result = await product<CausticGenerationOutput & { stats?: unknown }>(
				SCENE_RECIPES.causticGeneration,
				targetEpoch,
				{
					epoch: targetEpoch,
					operation: 'release',
					generationId,
				} satisfies CausticGenerationInput,
				new AbortController().signal,
				'release',
			);
			if (result.released === true) releaseCausticCommittedLease();
			return { acknowledged: true, released: result.released === true };
		} catch (error) {
			return {
				acknowledged: false,
				reason: error instanceof Error && error.message ? error.message : 'release-failed',
			};
		}
	}

	/**
	 * WS5 qualification · worker-side `produceCaustic` lifecycle and `job-scratch`
	 * residency (the main-thread ledger never holds worker scratch). Null while the
	 * worker is not resident or the query fails.
	 */
	async function causticWorkerStatus(): Promise<CausticWorkerStatus | null> {
		if (disposed || worker.snapshotId() === null || !resident()) return null;
		try {
			const result = await product<CausticStatusOutput>(
				SCENE_RECIPES.causticStatus,
				epoch,
				{ epoch } satisfies CausticStatusInput,
				new AbortController().signal,
				'status',
			);
			return result.status;
		} catch {
			return null;
		}
	}

	async function executeSolidTable(
		mesh: string,
		medium: SolidMedium,
		materialIndices: readonly number[],
		callerSignal: AbortSignal | undefined,
		combined: AbortSignal,
	): Promise<SolidTableOutcome> {
		const expected = epoch;
		const aborted = (): SolidTableOutcome =>
			optionsSignalAborted(callerSignal)
				? { status: 'cancelled', reason: 'cancelled' }
				: { status: 'superseded', reason: 'superseded' };
		if (combined.aborted) return aborted();
		const install = await accept();
		if (stale(expected, combined) || install.status !== 'installed')
			return {
				status: 'superseded',
				reason: install.status === 'installed' ? 'superseded' : install.reason,
			};
		try {
			const response = await product<SolidTableOutput>(
				SCENE_RECIPES.solidTable,
				expected,
				{ epoch: expected, mesh, medium, materialIndices },
				combined,
				'visibility',
			);
			if (stale(expected, combined)) return aborted();
			const lost = incompleteGeometry();
			if (lost !== null) return { status: 'superseded', reason: 'incomplete-world:' + lost };
			if (response.table !== null) return { status: 'ready', table: response.table };
			const reason = response.reason ?? 'solid-table-refused';
			if (reason === 'superseded') return { status: 'superseded', reason };
			if (reason === 'cancelled') return { status: 'cancelled', reason };
			if (reason === 'solid-table-error' || reason === 'worker-table-error')
				return { status: 'error', reason };
			return { status: 'refused', reason };
		} catch {
			rejectedJobs++;
			if (combined.aborted) return aborted();
			return { status: 'error', reason: 'worker-table-error' };
		}
	}

	async function solidTable(
		mesh: string,
		medium: SolidMedium,
		materialIndices: readonly number[],
		signal?: AbortSignal,
	): Promise<SolidTableOutcome> {
		if (!coordinator) {
			return executeSolidTable(
				mesh,
				medium,
				materialIndices,
				signal,
				signal ?? new AbortController().signal,
			);
		}
		const descriptor = descriptorOf(
			'solid-table',
			'g3-nav/1',
			'visibility',
			`${mesh}|${medium.key}|${materialIndices.join(',')}`,
			{
				coverage: `mesh:${mesh}`,
				resolution: materialIndices.length,
			},
		);
		coordinator.bindAccepted({
			project: epoch.project,
			epoch,
			acceptedRevision: revisionKey(),
		});
		coordinator.setDependency(descriptor.producer, descriptor.dependencySignature);
		const token = coordinator.open(descriptor);
		const onAbort = () => coordinator.cancel(token, 'cancelled');
		signal?.addEventListener('abort', onAbort, { once: true });
		const combined = signal ? AbortSignal.any([signal, token.signal]) : token.signal;
		const outcome = await coordinator.submit(token, {
			kind: 'worker',
			producer: descriptor.producer,
			coalesceKey: `solid-table|${mesh}|${medium.key}|${materialIndices.join(',')}`,
			current: () => !signal?.aborted,
			run: () => executeSolidTable(mesh, medium, materialIndices, signal, combined),
		});
		signal?.removeEventListener('abort', onAbort);
		if (outcome.status === 'completed') return outcome.value;
		if (optionsSignalAborted(signal)) return { status: 'cancelled', reason: 'cancelled' };
		const superseded =
			outcome.reason.includes('obsolete') ||
			outcome.reason === 'superseded' ||
			outcome.reason.startsWith('incomplete-world:');
		return superseded
			? { status: 'superseded', reason: outcome.reason }
			: { status: 'cancelled', reason: outcome.reason };
	}

	async function query(queries: readonly Query[], signal?: AbortSignal): Promise<QueryResult[]> {
		if (!coordinator) return queryDirect(queries, signal);
		const descriptor = descriptorOf('optical-query', 'v1/1', 'visibility', epochKey(), {
			coverage: `queries:${queries.length}`,
		});
		coordinator.bindAccepted({
			project: epoch.project,
			epoch,
			acceptedRevision: revisionKey(),
		});
		coordinator.setDependency(descriptor.producer, descriptor.dependencySignature);
		const token = coordinator.open(descriptor);
		const onAbort = () => coordinator.cancel(token, 'cancelled');
		signal?.addEventListener('abort', onAbort, { once: true });
		const combined = signal ? AbortSignal.any([signal, token.signal]) : token.signal;
		const outcome = await coordinator.submit(token, {
			kind: 'worker',
			producer: 'optical-query',
			current: () => !signal?.aborted,
			run: () => queryDirect(queries, combined),
		});
		signal?.removeEventListener('abort', onAbort);
		if (outcome.status === 'completed') return outcome.value;
		return queries.map(() => uncertainty(outcome.reason));
	}

	return {
		accept,
		query,
		diffuse,
		liveKit,
		trace,
		caustic,
		causticAllocate,
		causticMilestone,
		releaseCausticContinuation,
		causticNavigation,
		releaseCausticGeneration,
		causticWorkerStatus,
		solidTable,
		/**
		 * Stable content identity of the accepted World's optical capture. This is
		 * the authority for geometry, asset and material-structure changes; it is
		 * null until an accepted install exists and after invalidation/release.
		 */
		dependencyKey: () => (settled?.status === 'installed' ? (lease?.dependency ?? null) : null),
		/** The current accepted epoch (G3 hides a tile of any other). */
		epoch: () => epoch,
		/**
		 * Identity of the live worker realm and accepted snapshot that owns resident
		 * products; null when residency is lost (crash, on-demand restore pending,
		 * invalidation or passive fallback).
		 */
		residencyKey: () => {
			if (!resident() || !leased) return null;
			const stats = worker.stats();
			return `${stats.realm}:${stats.acceptedRealm}:${leased.generation}:${leased.snapshotId}:${relayAttempt}`;
		},
		invalidate,
		stats: () => {
			const bounded = worker.stats();
			return {
				rejectedJobs,
				install: currentInstall(),
				dependency: settled?.status === 'installed' ? (lease?.dependency ?? null) : null,
				workerFailures: bounded.workerFailures,
				workerRestarts: bounded.restarts,
				passiveFallback: bounded.passiveFallback,
				uploadBatches,
				uploadBytes,
				peakUploadBatchBytes,
				peakMeshUploadBytes,
				discardedUploads,
				transfers: Object.fromEntries(
					[...transfers.entries()]
						.sort(([a], [b]) => a.localeCompare(b))
						.map(([producer, entry]) => [producer, { ...entry }]),
				),
				worldsTaken,
				worldsLeft,
				/** The bounded boundary itself: realm, snapshot, leases, cancellations. */
				bounded,
			};
		},
		/** Reset repeat-failure fallback after a changed key or explicit Retry. */
		retry(): void {
			if (disposed) return;
			worker.retry();
		},
		/** Renderer replacement: old-generation work cannot publish into it. */
		setDeviceGeneration(next: number): void {
			if (disposed) return;
			coordinator?.setDeviceGeneration(next);
			endLoans('replaced');
			// Keep immutable CPU data only: the next accept reinstalls the whole manifest.
			worker.setDeviceGeneration(next + generationShift);
			const thread = threads.get(worker);
			if (thread) connectDevice(thread);
			kept.clear();
			lease = null;
			leased = null;
			settled = null;
			building = null;
			syncCoordinator();
		},
		/** What the worker did on the device of this Canvas. */
		deviceStats: () => deviceService?.stats() ?? null,
		/** Lends textures of a view-tile pass that stayed on the Canvas. */
		residentPass: (key: string, names?: readonly (keyof ResidentPassTextures)[]) =>
			deviceService?.residentPass(key, names) ?? null,
		gpuGroup,
		coordinatorStats: () => coordinator?.stats() ?? null,
		handOver,
		/** Called before the world is left, to `keep` what is finished. */
		onHandOver(keep: () => void): () => void {
			leaving.add(keep);
			return () => leaving.delete(keep);
		},
		/** Called when a failed relay was given up for another: what it held on the GPU is gone. */
		onRelayReplaced(tell: () => void): () => void {
			relayListeners.add(tell);
			return () => relayListeners.delete(tell);
		},
		relayRecoveries: () => recoveries.total(),
		/** Whether the worker of this World is left without the device of a Canvas that has one. */
		relayFailed: () => relayGone !== null,
		/** A finished product of the accepted World that goes along with it. */
		/** False when no other view can take it: the caller still owns what it offered. */
		keep(name: string, value: unknown): boolean {
			if (disposed || !shelf || currentInstall()?.status !== 'installed') return false;
			kept.set(name, value);
			return true;
		},
		takeKept(name: string): unknown {
			const value = kept.get(name);
			kept.delete(name);
			return value;
		},
		/** The materials of the accepted World, by `drawableId`. */
		drawables: () => drawablesOf(lease),
		dispose() {
			if (disposed) return;
			handOver();
			disposed = true;
			withdrawDevice();
			endLoans('disposed');
			endService('disposed');
			releaseCausticCommittedLease();
			workerLease?.release();
			controller.abort('disposed');
			worker.dispose();
		},
	};
}

import type { Object3D } from 'three';
import { createOpticalCapture, type CaptureLease } from './capture';
import type { DiffuseJob, DiffuseOutcome } from '../diffuse/host';
import type { TraceJob, TraceOutcome } from '../transport/host';
import {
	opticalRequest,
	type OpticalCoordinator,
	type OpticalPurpose,
	type OpticalRequestDescriptor,
} from './coordinator';
import type { Request, Response } from './protocol';
import { planMeshUploads } from './upload-batches';
import {
	sameEpoch,
	uncertainty,
	type Epoch,
	type Install,
	type Query,
	type QueryResult,
	type SolidMedium,
} from './types';
import type { SolidExitTable } from './solid-exit-table';

export type SolidTableOutcome =
	| { status: 'ready'; table: SolidExitTable }
	| { status: 'refused'; reason: string }
	| { status: 'superseded' | 'cancelled' | 'error'; reason: string };

type WorkRequest = Exclude<Request, { kind: 'cancel' }>;
type Pending = {
	resolve(value: Response): void;
	reject(reason: unknown): void;
	/** Non-final G3 passes under the same id. */
	progress?(value: Response): void;
	/** True after cancellation was requested; normal replies are ignored. */
	cancelling: boolean;
	/** True when posting the cancel message threw; the worker may still own the job. */
	cancelDispatchFailed: boolean;
	/** The worker confirmed the cancelled job actually settled. */
	acknowledgeCancel(): void;
	/** The worker's terminal reply proves settlement after cancel dispatch failed. */
	retireCancelled(): void;
};
let nextWorldScope = 0;
const optionsSignalAborted = (signal?: AbortSignal) => signal?.aborted === true;

type JobHost = {
	epoch(): Epoch;
	lifetime(): AbortSignal;
	accept(): Promise<Install>;
	stale(expected: Epoch, signal: AbortSignal): boolean;
	request(
		message: WorkRequest,
		signal?: AbortSignal,
		progress?: (value: Response) => void,
	): Promise<Response>;
	incompleteGeometry(): string | null;
	id(): number;
	rejected(): void;
};

/**
 * One worker job on the accepted World (D1 solve or G3 tile). Nothing from an
 * obsolete epoch, or from geometry that became incomplete meanwhile, is
 * delivered: progress included.
 */
async function work<O extends { status: string; epoch: Epoch }>(
	host: JobHost,
	message: (id: number, epoch: Epoch) => WorkRequest,
	read: (response: Response) => O | null,
	signal?: AbortSignal,
	progress?: (outcome: O) => void,
): Promise<O | { status: 'cancelled' | 'superseded'; epoch: Epoch; reason: string }> {
	const expected = host.epoch();
	const lifetime = host.lifetime();
	const combined = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
	const refused = (status: 'cancelled' | 'superseded', reason: string) => ({
		status,
		epoch: expected,
		reason,
	});
	if (combined.aborted) return refused('cancelled', 'cancelled');
	const install = await host.accept();
	if (host.stale(expected, combined)) return refused('superseded', 'obsolete-acceptance');
	if (install.status !== 'installed') return refused('superseded', install.reason);
	const fit = () => !host.stale(expected, combined) && host.incompleteGeometry() === null;
	try {
		const response = await host.request(message(host.id(), expected), combined, (value) => {
			const outcome = read(value);
			if (outcome && fit()) progress?.(outcome);
		});
		if (host.stale(expected, combined)) return refused('superseded', 'obsolete-acceptance');
		// Geometry that became incomplete during the job makes the reply unfit, as for queries.
		const lost = host.incompleteGeometry();
		if (lost !== null) return refused('superseded', 'incomplete-world:' + lost);
		return read(response) ?? refused('cancelled', 'unexpected-worker-response');
	} catch {
		host.rejected();
		return combined.aborted
			? refused('cancelled', 'cancelled')
			: refused('superseded', 'worker-job-error');
	}
}

/** Mesh arrays are fresh capture scratch. Only the worker owns them after posting. */
function meshTransfers(meshes: readonly import('./types').MeshBytes[]): ArrayBuffer[] {
	return meshes.flatMap((mesh) =>
		[
			mesh.position,
			mesh.index,
			...Object.values(mesh.attributes).map(({ values }) => values),
		].flatMap((array) => (array ? [array.buffer as ArrayBuffer] : [])),
	);
}

function installTransfers(message: WorkRequest): ArrayBuffer[] {
	if (message.kind === 'install') return meshTransfers(message.update.meshes);
	if (message.kind === 'upload-meshes') return meshTransfers(message.meshes);
	return [];
}

export function createWorldOpticalQueries(
	roots: () => readonly Object3D[],
	suspended: () => boolean = () => false,
	incompleteGeometry: () => string | null = () => null,
	coordinator?: OpticalCoordinator,
	spawnWorker: () => Worker = () =>
		new Worker(new URL('./scene.worker.ts', import.meta.url), { type: 'module' }),
) {
	const capture = createOpticalCapture();
	const project = 'world:' + ++nextWorldScope;
	let epoch: Epoch = { project, source: 0, assets: 0, acceptance: 0 };
	let worker: Worker | null = null;
	let lease: CaptureLease | null = null;
	let controller = new AbortController();
	let disposed = false;
	let serial = 0;
	let settled: Install | null = null;
	let building: Promise<Install> | null = null;
	let queue = Promise.resolve();
	const pending = new Map<number, Pending>();
	let rejectedJobs = 0;
	let workerFailures = 0;
	let workerRestarts = 0;
	let passiveFallback = false;
	let passiveKey: string | null = null;
	let uploadSerial = 0;
	let uploadBatches = 0;
	let uploadBytes = 0;
	let peakUploadBatchBytes = 0;
	let peakMeshUploadBytes = 0;
	let discardedUploads = 0;
	const stale = (expected: Epoch, signal: AbortSignal) =>
		signal.aborted || suspended() || !sameEpoch(epoch, expected);
	const revisionKey = () => `${epoch.source}:${epoch.assets}:${epoch.acceptance}`;
	const epochKey = () => JSON.stringify(epoch);

	function syncCoordinator(): void {
		coordinator?.bindAccepted({
			project: epoch.project,
			epoch,
			acceptedRevision: revisionKey(),
		});
	}
	syncCoordinator();

	function clearPassiveFallbackOnChangedKey(): void {
		if (!passiveFallback) return;
		const key = epochKey();
		if (key === passiveKey) return;
		passiveFallback = false;
		passiveKey = null;
		workerRestarts = 0;
	}

	function dropWorker(reason: unknown): void {
		worker?.terminate();
		worker = null;
		lease = null;
		settled = null;
		building = null;
		for (const { reject } of pending.values()) reject(reason);
		pending.clear();
	}

	/**
	 * A crash retires the worker realm. Restart once from the current accepted
	 * manifest on the next request; repeated failure keeps passive fallback
	 * until the accepted key changes or Retry is called. No restart loop.
	 */
	function workerCrashed(reason: string): void {
		if (disposed) return;
		dropWorker(new Error(reason));
		workerFailures += 1;
		if (workerRestarts === 0) {
			workerRestarts += 1;
			return;
		}
		passiveFallback = true;
		passiveKey = epochKey();
	}

	function ensureWorker(): Worker {
		if (worker) return worker;
		const next = spawnWorker();
		worker = next;
		next.onmessage = ({ data }: MessageEvent<Response>) => {
			if (worker !== next) return;
			const entry = pending.get(data.id);
			if (data.kind === 'cancel-ack') {
				if (entry?.cancelling === true) entry.acknowledgeCancel();
				return;
			}
			if (entry === undefined) return;
			// While a cancellation is pending, normal replies cannot release the
			// scheduling slot; only the worker's cancel-ack or termination can —
			// unless cancel dispatch failed, when a terminal reply is the worker's
			// only evidence that the still-live job actually settled.
			if (entry.cancelling) {
				if (entry.cancelDispatchFailed) {
					if (data.kind === 'trace' && !data.final) return;
					entry.retireCancelled();
				}
				return;
			}
			if (data.kind === 'trace' && !data.final) entry.progress?.(data);
			else entry.resolve(data);
		};
		next.onerror = () => {
			if (worker === next) workerCrashed('optical-worker-error');
		};
		next.onmessageerror = () => {
			if (worker === next) workerCrashed('optical-worker-message-error');
		};
		return next;
	}

	function request(
		message: WorkRequest,
		signal?: AbortSignal,
		progress?: (value: Response) => void,
	) {
		if (passiveFallback) return Promise.reject(new Error('optical-worker-passive-fallback'));
		const target = ensureWorker();
		return new Promise<Response>((resolve, reject) => {
			let entry: Pending;
			const finish = () => {
				if (pending.get(message.id) === entry) pending.delete(message.id);
				signal?.removeEventListener('abort', abort);
			};
			const abort = () => {
				if (entry.cancelling || pending.get(message.id) !== entry) return;
				// Do not release the worker scheduling slot yet: the legacy worker
				// may still be executing this job. Keep the request registered until
				// its cancel-ack arrives, or until the worker is terminated/dropped.
				entry.cancelling = true;
				if (target !== worker) {
					finish();
					reject(signal?.reason ?? 'cancelled');
					return;
				}
				try {
					target.postMessage({
						kind: 'cancel',
						id: message.id,
						...(message.kind === 'upload-meshes' ? { uploadId: message.uploadId } : {}),
					} satisfies Request);
				} catch {
					// No cancel message was delivered; the worker may still execute this
					// job. Keep the request pending so the coordinator cannot release
					// the slot until a terminal reply or worker termination confirms
					// settlement.
					entry.cancelDispatchFailed = true;
				}
			};
			entry = {
				cancelling: false,
				cancelDispatchFailed: false,
				progress,
				resolve: (value) => {
					finish();
					resolve(value);
				},
				reject: (reason) => {
					finish();
					reject(reason);
				},
				acknowledgeCancel: () => {
					finish();
					reject(signal?.reason ?? 'cancelled');
				},
				retireCancelled: () => {
					finish();
					reject(signal?.reason ?? 'cancelled');
				},
			};
			try {
				signal?.throwIfAborted();
			} catch (error) {
				reject(error);
				return;
			}
			pending.set(message.id, entry);
			signal?.addEventListener('abort', abort, { once: true });
			try {
				target.postMessage(message, installTransfers(message));
			} catch (error) {
				finish();
				reject(error);
			}
		});
	}

	function invalidate(kind: 'source' | 'assets' = 'source') {
		if (disposed) return;
		controller.abort('superseded');
		controller = new AbortController();
		epoch = { ...epoch, [kind]: epoch[kind] + 1, acceptance: epoch.acceptance + 1 };
		settled = null;
		building = null;
		clearPassiveFallbackOnChangedKey();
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
		if (passiveFallback && passiveKey === epochKey())
			return Promise.resolve(refused('refused', 'worker-passive-fallback'));
		const incomplete = incompleteGeometry();
		if (incomplete !== null)
			return Promise.resolve(refused('refused', 'incomplete-world:' + incomplete));
		if (settled?.status === 'installed' && sameEpoch(settled.epoch, expected))
			return Promise.resolve(settled);
		if (building) return building;
		const job = queue.then(async (): Promise<Install> => {
			if (!current()) return refused('superseded', 'obsolete-acceptance');
			let uploadId: number | null = null;
			const discardUpload = () => {
				if (uploadId === null) return;
				const discarded = uploadId;
				uploadId = null;
				if (worker !== null) {
					try {
						worker.postMessage({ kind: 'cancel', id: -1, uploadId: discarded } satisfies Request);
					} catch {
						// A dead worker has already released its staged bytes.
					}
				}
				discardedUploads += 1;
			};
			try {
				const captured = await capture(roots(), expected, lease, signal);
				if (!current()) return refused('superseded', 'obsolete-acceptance');
				const update = captured.update;
				let stagedMeshKeys: string[] | undefined;
				if (update.meshes.length > 0) {
					const plan = planMeshUploads(update.meshes);
					uploadBatches += plan.batches.length;
					uploadBytes += plan.totalBytes;
					peakUploadBatchBytes = Math.max(peakUploadBatchBytes, plan.peakBatchBytes);
					peakMeshUploadBytes = Math.max(peakMeshUploadBytes, plan.peakMeshBytes);
					uploadId = ++uploadSerial;
					stagedMeshKeys = [];
					for (const batch of plan.batches) {
						if (!current()) {
							discardUpload();
							return refused('superseded', 'obsolete-acceptance');
						}
						const uploadResponse = await request(
							{ kind: 'upload-meshes', id: ++serial, uploadId, epoch: expected, meshes: batch },
							signal,
						);
						if (uploadResponse.kind !== 'upload-meshes' || !uploadResponse.ok) {
							throw new Error(
								uploadResponse.kind === 'upload-meshes'
									? (uploadResponse.reason ?? 'upload-failed')
									: 'unexpected-worker-response',
							);
						}
						stagedMeshKeys.push(...batch.map((mesh) => mesh.key));
					}
					if (!current()) {
						discardUpload();
						return refused('superseded', 'obsolete-acceptance');
					}
				}
				// Drain an in-flight install before preparing the next delta, even when its output is obsolete.
				const response = await request(
					stagedMeshKeys === undefined
						? { kind: 'install', id: ++serial, update }
						: {
								kind: 'install',
								id: ++serial,
								update: { ...update, meshes: [] },
								stagedMeshKeys,
							},
					signal,
				);
				uploadId = null;
				if (response.kind !== 'install') throw new Error('unexpected-worker-response');
				const result = response.result;
				if (result.status === 'installed') lease = captured.lease;
				else {
					dropWorker(new Error(result.reason));
					rejectedJobs++;
				}
				if (!current()) return refused('superseded', 'obsolete-acceptance');
				const incomplete = incompleteGeometry();
				if (incomplete !== null) return refused('refused', 'incomplete-world:' + incomplete);
				settled = result;
				return result;
			} catch (error) {
				discardUpload();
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
		if (passiveFallback) return unavailable('worker-passive-fallback');
		const install = await accept();
		if (stale(expected, combined)) return unavailable('superseded');
		if (install.status !== 'installed') return unavailable(install.reason);
		try {
			const response = await request(
				{ kind: 'query', id: ++serial, epoch: expected, queries },
				combined,
			);
			if (stale(expected, combined)) return unavailable('superseded');
			const incomplete = incompleteGeometry();
			if (incomplete !== null) return unavailable('incomplete-world:' + incomplete);
			return response.kind === 'query'
				? response.results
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
		run: (combinedSignal: AbortSignal) => Promise<T>,
		options: { readonly fallbackEpoch?: Epoch; readonly coalesceKey?: string } = {},
	): Promise<T> {
		if (!coordinator) return run(signal ?? new AbortController().signal);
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
			...(options.coalesceKey === undefined ? {} : { coalesceKey: options.coalesceKey }),
			current: () => !signal?.aborted,
			run: () => run(combined),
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

	const jobs: JobHost = {
		epoch: () => epoch,
		lifetime: () => controller.signal,
		accept,
		stale,
		request,
		incompleteGeometry,
		id: () => ++serial,
		rejected: () => void rejectedJobs++,
	};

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
				work(
					jobs,
					(id, at) => ({ kind: 'diffuse', id, epoch: at, job }),
					(r) => (r.kind === 'diffuse' ? r.outcome : null),
					combined,
				),
			{
				coalesceKey: `diffuse-d1|${job.display?.level ?? 'none'}|${job.sources.key}|${job.receivers.length}|${job.gatherRays}`,
			},
		);

	/** One G3 view tile: `onPass` receives each non-final pass of this epoch. */
	const trace = (
		job: TraceJob,
		onPass: (outcome: TraceOutcome) => void,
		signal?: AbortSignal,
	): Promise<TraceOutcome> =>
		coordinated(
			descriptorOf('trace-g3', 'g3/1', 'settled', `${job.sources.key}|${job.view.key}`, {
				coverage: `view:${job.view.key}`,
				resolution: `${job.view.width}x${job.view.height}`,
				view: {
					cameraKey: job.view.key,
					projection: `${job.view.width}x${job.view.height}:${job.view.inverseProjection.join(',')}`,
					viewport: [job.view.width, job.view.height],
					displayPurpose: 'stage',
				},
			}),
			signal,
			(combined) =>
				work(
					jobs,
					(id, at) => ({ kind: 'trace', id, epoch: at, job }),
					(r) => (r.kind === 'trace' ? r.outcome : null),
					combined,
					onPass,
				),
			{
				coalesceKey: `trace-g3|${job.view.key}|${job.sources.key}|${job.view.width}x${job.view.height}`,
			},
		);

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
			const response = await request(
				{
					kind: 'solid-table',
					id: ++serial,
					epoch: expected,
					mesh,
					medium,
					materialIndices,
				},
				combined,
			);
			if (stale(expected, combined)) return aborted();
			const lost = incompleteGeometry();
			if (lost !== null) return { status: 'superseded', reason: 'incomplete-world:' + lost };
			if (response.kind !== 'solid-table')
				return { status: 'error', reason: 'unexpected-worker-response' };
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
		trace,
		solidTable,
		/**
		 * Stable content identity of the accepted World's optical capture. This is
		 * the authority for geometry, asset and material-structure changes; it is
		 * null until an accepted install exists and after invalidation/release.
		 */
		dependencyKey: () => (settled?.status === 'installed' ? (lease?.dependency ?? null) : null),
		/** The current accepted epoch (G3 hides a tile of any other). */
		epoch: () => epoch,
		invalidate,
		stats: () => ({
			rejectedJobs,
			install: settled,
			dependency: settled?.status === 'installed' ? (lease?.dependency ?? null) : null,
			workerFailures,
			workerRestarts,
			passiveFallback,
			uploadBatches,
			uploadBytes,
			peakUploadBatchBytes,
			peakMeshUploadBytes,
			discardedUploads,
		}),
		/** Reset repeat-failure fallback after a changed key or explicit Retry. */
		retry(): void {
			if (disposed) return;
			passiveFallback = false;
			passiveKey = null;
			workerRestarts = 0;
			if (worker === null) return;
			dropWorker(new Error('optical-worker-retry'));
		},
		/** Renderer replacement: old-generation work cannot publish into it. */
		setDeviceGeneration(generation: number): void {
			if (disposed) return;
			coordinator?.setDeviceGeneration(generation);
			// Preserve only immutable CPU data: drop the realm and let the next
			// accepted request reinstall the current manifest on the new generation.
			if (worker !== null) dropWorker(new Error('device-generation-changed'));
			workerFailures = 0;
			workerRestarts = 0;
			passiveFallback = false;
			passiveKey = null;
			syncCoordinator();
		},
		coordinatorStats: () => coordinator?.stats() ?? null,
		dispose() {
			disposed = true;
			controller.abort('disposed');
			dropWorker(new Error('disposed'));
		},
	};
}

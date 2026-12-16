import type { Object3D } from 'three';
import { createOpticalCapture, type CaptureLease } from './capture';
import type { DiffuseJob, DiffuseOutcome } from '../diffuse/host';
import type { TraceJob, TraceOutcome } from '../transport/host';
import type { Request, Response } from './protocol';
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
function installTransfers(message: WorkRequest): ArrayBuffer[] {
	if (message.kind !== 'install') return [];
	return message.update.meshes.flatMap((mesh) =>
		[
			mesh.position,
			mesh.index,
			...Object.values(mesh.attributes).map(({ values }) => values),
		].flatMap((array) => (array ? [array.buffer as ArrayBuffer] : [])),
	);
}

/** The D1 and G3 job entry points over one World's job host. */
function jobApi(jobs: JobHost) {
	/** One retained diffuse epoch on the accepted World; never installs a stale result. */
	const diffuse = (job: DiffuseJob, signal?: AbortSignal): Promise<DiffuseOutcome> =>
		work(
			jobs,
			(id, at) => ({ kind: 'diffuse', id, epoch: at, job }),
			(r) => (r.kind === 'diffuse' ? r.outcome : null),
			signal,
		);
	/** One G3 view tile: `onPass` receives each non-final pass of this epoch. */
	const trace = (
		job: TraceJob,
		onPass: (outcome: TraceOutcome) => void,
		signal?: AbortSignal,
	): Promise<TraceOutcome> =>
		work(
			jobs,
			(id, at) => ({ kind: 'trace', id, epoch: at, job }),
			(r) => (r.kind === 'trace' ? r.outcome : null),
			signal,
			onPass,
		);
	return { diffuse, trace };
}

export function createWorldOpticalQueries(
	roots: () => readonly Object3D[],
	suspended: () => boolean = () => false,
	incompleteGeometry: () => string | null = () => null,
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
	const stale = (expected: Epoch, signal: AbortSignal) =>
		signal.aborted || suspended() || !sameEpoch(epoch, expected);

	function release(reason: unknown) {
		worker?.terminate();
		worker = null;
		lease = null;
		settled = null;
		for (const { reject } of pending.values()) reject(reason);
		pending.clear();
	}

	function request(
		message: WorkRequest,
		signal?: AbortSignal,
		progress?: (value: Response) => void,
	) {
		if (!worker) {
			worker = new Worker(new URL('./scene.worker.ts', import.meta.url), { type: 'module' });
			worker.onmessage = ({ data }: MessageEvent<Response>) => {
				const entry = pending.get(data.id);
				if (data.kind === 'trace' && !data.final) entry?.progress?.(data);
				else entry?.resolve(data);
			};
			worker.onerror = () => release(new Error('optical-worker-error'));
			worker.onmessageerror = () => release(new Error('optical-worker-message-error'));
		}
		const target = worker;
		return new Promise<Response>((resolve, reject) => {
			const finish = () => {
				pending.delete(message.id);
				signal?.removeEventListener('abort', abort);
			};
			const abort = () => {
				finish();
				if (target === worker)
					target.postMessage({ kind: 'cancel', id: message.id } satisfies Request);
				reject(signal?.reason);
			};
			signal?.throwIfAborted();
			pending.set(message.id, {
				progress,
				resolve: (value) => {
					finish();
					resolve(value);
				},
				reject: (reason) => {
					finish();
					reject(reason);
				},
			});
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
		const incomplete = incompleteGeometry();
		if (incomplete !== null)
			return Promise.resolve(refused('refused', 'incomplete-world:' + incomplete));
		if (settled?.status === 'installed' && sameEpoch(settled.epoch, expected))
			return Promise.resolve(settled);
		if (building) return building;
		const job = queue.then(async (): Promise<Install> => {
			if (!current()) return refused('superseded', 'obsolete-acceptance');
			try {
				const captured = await capture(roots(), expected, lease, signal);
				if (!current()) return refused('superseded', 'obsolete-acceptance');
				// Drain an in-flight install before preparing the next delta, even when its output is obsolete.
				const response = await request({ kind: 'install', id: ++serial, update: captured.update });
				if (response.kind !== 'install') throw new Error('unexpected-worker-response');
				const result = response.result;
				if (result.status === 'installed') lease = captured.lease;
				else {
					release(result.reason);
					rejectedJobs++;
				}
				if (!current()) return refused('superseded', 'obsolete-acceptance');
				const incomplete = incompleteGeometry();
				if (incomplete !== null) return refused('refused', 'incomplete-world:' + incomplete);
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

	async function solidTable(
		mesh: string,
		medium: SolidMedium,
		materialIndices: readonly number[],
		signal?: AbortSignal,
	): Promise<SolidTableOutcome> {
		const expected = epoch;
		const lifetime = controller.signal;
		const combined = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
		const aborted = (): SolidTableOutcome =>
			optionsSignalAborted(signal)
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

	async function query(queries: readonly Query[], signal?: AbortSignal): Promise<QueryResult[]> {
		const expected = epoch;
		const lifetime = controller.signal;
		const combined = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
		const unavailable = (reason: string) => queries.map(() => uncertainty(reason));
		if (combined.aborted) return unavailable('cancelled');
		if (queries.length > 4096) return unavailable('query-batch-budget');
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

	return {
		accept,
		query,
		solidTable,
		...jobApi(jobs),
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
		}),
		dispose() {
			disposed = true;
			controller.abort('disposed');
			release('disposed');
		},
	};
}

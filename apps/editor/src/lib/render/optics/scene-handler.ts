import { createDiffuseHost, resultTransfers } from '../diffuse/host';
import { createTraceHost, type TraceOutcome } from '../transport/host';
import { runCooperativeBatches } from './cooperative';
import type { Request, Response } from './protocol';
import { queryOpticalScene } from './query';
import { OpticalScene } from './scene';
import { uncertainty } from './types';

export type SceneWorkerSend = (response: Response, transfer?: Transferable[]) => void;

export type SceneWorkerHooks = {
	onJobStart?: (id: number, kind: string) => void;
	onJobSettled?: (id: number, kind: string, cancelled: boolean) => void;
	onCancel?: (id: number, active: boolean, kind: string | null) => void;
};

/** Production scene-worker request handler, separated from the Worker global for direct tests. */
export function createSceneWorkerHandler(
	sendResponse: SceneWorkerSend,
	hooks: SceneWorkerHooks = {},
) {
	const scene = new OpticalScene();
	const queries = new Map<number, object>();
	const solidTables = new Map<number, { cancelled: boolean }>();
	const diffuse = createDiffuseHost(scene);
	const trace = createTraceHost(scene, (epoch, sources) => diffuse.closure(epoch, sources));
	const traceTransfers = (outcome: TraceOutcome) =>
		outcome.status === 'pass' ? [outcome.pass.radiance.buffer as ArrayBuffer] : [];
	const send = (response: Response, transfer: Transferable[] = []) =>
		sendResponse(response, transfer);
	const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
	let stagedUploadId: number | null = null;
	type TrackedJob = { readonly kind: string; cancelRequested: boolean };
	const running = new Map<number, TrackedJob>();

	function beginJob(id: number, kind: string): TrackedJob {
		const job: TrackedJob = { kind, cancelRequested: false };
		running.set(id, job);
		hooks.onJobStart?.(id, kind);
		return job;
	}

	function finishJob(id: number, job: TrackedJob): void {
		if (running.get(id) === job) running.delete(id);
		hooks.onJobSettled?.(id, job.kind, job.cancelRequested);
		if (job.cancelRequested) send({ kind: 'cancel-ack', id });
	}

	async function runSolidTable(request: Extract<Request, { kind: 'solid-table' }>) {
		const { id, epoch } = request;
		const token = { cancelled: false };
		solidTables.set(id, token);
		await yieldTask();
		if (token.cancelled) {
			solidTables.delete(id);
			return;
		}
		if (!scene.current(epoch)) {
			solidTables.delete(id);
			send({ kind: 'solid-table', id, table: null, reason: 'superseded' });
			return;
		}
		try {
			const table = await scene.solidExitTableCooperative(
				request.mesh,
				request.medium,
				request.materialIndices,
				{
					cancelled: () => token.cancelled || !scene.current(epoch),
					sliceMs: 6,
				},
			);
			if (token.cancelled) {
				solidTables.delete(id);
				return;
			}
			if (!scene.current(epoch)) {
				solidTables.delete(id);
				send({ kind: 'solid-table', id, table: null, reason: 'superseded' });
				return;
			}
			send(
				{ kind: 'solid-table', id, table },
				table === null
					? []
					: [
							table.lookup.buffer as ArrayBuffer,
							table.support.buffer as ArrayBuffer,
							table.table.buffer as ArrayBuffer,
						],
			);
		} catch (error) {
			send({
				kind: 'solid-table',
				id,
				table: null,
				reason: error instanceof Error ? error.message : 'solid-table-error',
			});
		} finally {
			solidTables.delete(id);
		}
	}

	async function run(request: Extract<Request, { kind: 'query' }>) {
		const { id, epoch } = request;
		const token = {};
		queries.set(id, token);
		const ids = request.queries.map((_, index) => index);
		const { values, stopped } = await runCooperativeBatches(
			ids,
			(index) => queryOpticalScene(scene, request.queries[index]!),
			() => queries.get(id) !== token || !scene.current(epoch),
			yieldTask,
			{ min: 32, max: 128, budgetMs: 4 },
		);
		if (queries.get(id) !== token) return;
		queries.delete(id);
		if (stopped || values.length !== request.queries.length)
			send({ kind: 'query', id, results: request.queries.map(() => uncertainty('superseded')) });
		else send({ kind: 'query', id, results: values });
	}

	return (data: Request): void => {
		if (data.kind === 'upload-meshes') {
			if (stagedUploadId !== data.uploadId) {
				scene.discardStaged();
				stagedUploadId = data.uploadId;
			}
			const staged = scene.stageMeshes(data.meshes);
			if (!staged.ok) {
				scene.discardStaged();
				stagedUploadId = null;
			}
			send({
				kind: 'upload-meshes',
				id: data.id,
				uploadId: data.uploadId,
				ok: staged.ok,
				...(staged.ok ? {} : { reason: staged.reason }),
			});
		} else if (data.kind === 'install') {
			diffuse.interrupt();
			trace.interrupt();
			const result = scene.install(
				data.update,
				data.stagedMeshKeys === undefined ? undefined : { keys: data.stagedMeshKeys },
			);
			scene.discardStaged();
			stagedUploadId = null;
			if (result.status === 'installed') diffuse.installed(result.bounds);
			else diffuse.reset();
			send({ kind: 'install', id: data.id, result });
		} else if (data.kind === 'cancel') {
			// Only an upload cancellation discards that upload's staged meshes; an
			// unrelated job cancellation must not invalidate an in-progress install.
			if (data.uploadId !== undefined && data.uploadId === stagedUploadId) {
				scene.discardStaged();
				stagedUploadId = null;
			}
			queries.delete(data.id);
			diffuse.cancel(data.id);
			trace.cancel(data.id);
			const table = solidTables.get(data.id);
			if (table) table.cancelled = true;
			const job = running.get(data.id);
			hooks.onCancel?.(data.id, job !== undefined, job?.kind ?? null);
			if (job !== undefined) job.cancelRequested = true;
			else send({ kind: 'cancel-ack', id: data.id });
		} else if (data.kind === 'solid-table') {
			const job = beginJob(data.id, 'solid-table');
			void runSolidTable(data)
				.catch(() => {})
				.finally(() => finishJob(data.id, job));
		} else if (data.kind === 'trace') {
			const job = beginJob(data.id, 'trace');
			void trace
				.run(data.id, data.epoch, data.job, (outcome) =>
					send({ kind: 'trace', id: data.id, outcome, final: false }, traceTransfers(outcome)),
				)
				.then(
					(outcome) =>
						send({ kind: 'trace', id: data.id, outcome, final: true }, traceTransfers(outcome)),
					() =>
						send({
							kind: 'trace',
							id: data.id,
							final: true,
							outcome: { status: 'cancelled', epoch: data.epoch, reason: 'worker-trace-error' },
						}),
				)
				.catch(() => {})
				.finally(() => finishJob(data.id, job));
		} else if (data.kind === 'diffuse') {
			const job = beginJob(data.id, 'diffuse');
			void diffuse
				.run(data.id, data.epoch, data.job)
				.then(
					(outcome) =>
						send(
							{ kind: 'diffuse', id: data.id, outcome },
							resultTransfers(outcome, diffuse.retained()),
						),
					() =>
						send({
							kind: 'diffuse',
							id: data.id,
							outcome: { status: 'cancelled', epoch: data.epoch, reason: 'worker-diffuse-error' },
						}),
				)
				.catch(() => {})
				.finally(() => finishJob(data.id, job));
		} else {
			const job = beginJob(data.id, 'query');
			void run(data)
				.catch(() => {
					if (!queries.delete(data.id)) return;
					send({
						kind: 'query',
						id: data.id,
						results: data.queries.map(() => uncertainty('worker-query-error')),
					});
				})
				.catch(() => {})
				.finally(() => finishJob(data.id, job));
		}
	};
}

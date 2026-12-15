import { createDiffuseHost, resultTransfers } from '../diffuse/host';
import { createTraceHost, type TraceOutcome } from '../transport/host';
import type { Request, Response } from './protocol';
import { queryOpticalScene } from './query';
import { OpticalScene } from './scene';
import { uncertainty, type QueryResult } from './types';

const scene = new OpticalScene();
const queries = new Map<number, object>();
const solidTables = new Map<number, { cancelled: boolean }>();
const diffuse = createDiffuseHost(scene);
const trace = createTraceHost(scene, (epoch, sources) => diffuse.closure(epoch, sources));
const traceTransfers = (outcome: TraceOutcome) =>
	outcome.status === 'pass' ? [outcome.pass.radiance.buffer as ArrayBuffer] : [];
const send = (response: Response, transfer: Transferable[] = []) =>
	self.postMessage(response, { transfer });
const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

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
	const results: QueryResult[] = [];
	for (let i = 0; i < request.queries.length; i++) {
		if (i && i % 32 === 0) await yieldTask();
		if (queries.get(id) !== token) return;
		if (!scene.current(epoch)) {
			send({ kind: 'query', id, results: request.queries.map(() => uncertainty('superseded')) });
			queries.delete(id);
			return;
		}
		results.push(queryOpticalScene(scene, request.queries[i]!));
	}
	queries.delete(id);
	send({ kind: 'query', id, results });
}

self.onmessage = ({ data }: MessageEvent<Request>) => {
	if (data.kind === 'install') {
		diffuse.interrupt();
		trace.interrupt();
		const result = scene.install(data.update);
		if (result.status === 'installed') diffuse.installed(result.bounds);
		else diffuse.reset();
		send({ kind: 'install', id: data.id, result });
	} else if (data.kind === 'cancel') {
		queries.delete(data.id);
		diffuse.cancel(data.id);
		trace.cancel(data.id);
		const table = solidTables.get(data.id);
		if (table) table.cancelled = true;
	} else if (data.kind === 'solid-table') void runSolidTable(data);
	else if (data.kind === 'trace')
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
			);
	else if (data.kind === 'diffuse')
		void diffuse.run(data.id, data.epoch, data.job).then(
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
		);
	else
		void run(data).catch(() => {
			if (!queries.delete(data.id)) return;
			send({
				kind: 'query',
				id: data.id,
				results: data.queries.map(() => uncertainty('worker-query-error')),
			});
		});
};

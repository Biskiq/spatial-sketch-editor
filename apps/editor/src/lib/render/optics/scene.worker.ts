import type { Request, Response } from './protocol';
import { queryOpticalScene } from './query';
import { OpticalScene } from './scene';
import { uncertainty, type QueryResult } from './types';

const scene = new OpticalScene();
const queries = new Map<number, object>();
const send = (response: Response) => self.postMessage(response);
const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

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
	if (data.kind === 'install')
		send({ kind: 'install', id: data.id, result: scene.install(data.update) });
	else if (data.kind === 'cancel') queries.delete(data.id);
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

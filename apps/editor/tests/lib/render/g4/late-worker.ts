/** A helping worker's own code on this thread, answering after a delay and so out of order. */
import type { TileWorkerLike } from '$lib/render/transport/tile-helpers';
import { serveTiles, type TileMessage, type TilePort } from '$lib/render/transport/tile-worker';

export function lateWorker(
	onMessage: (message: TileMessage) => void,
	delayMs: () => number,
): TileWorkerLike {
	const port: TilePort = {
		onmessage: null,
		postMessage: (data) => {
			const copy = structuredClone(data);
			setTimeout(() => worker.onmessage?.({ data: copy }), delayMs());
		},
	};
	const worker: TileWorkerLike = {
		onmessage: null,
		onerror: null,
		terminate: () => void (port.onmessage = null),
		postMessage: (data) => {
			onMessage(data);
			const copy = structuredClone(data);
			setTimeout(() => port.onmessage?.({ data: copy }));
		},
	};
	serveTiles(port);
	return worker;
}

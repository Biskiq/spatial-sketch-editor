import type { TileWorkerLike } from '../transport/tile-helpers';
import { deviceFromOwner, lendDevice } from './device-port';
import { serveSceneHost } from './scene-host';

/** Gives each helper the device anew, once this worker has another one. */
const lent = new Set<() => void>();
// First, so that nobody else is asked about the page's device.
const openDevice = deviceFromOwner(self as unknown as Parameters<typeof deviceFromOwner>[0], () => {
	for (const again of lent) again();
});

serveSceneHost(
	self as unknown as Parameters<typeof serveSceneHost>[0],
	{},
	{
		openDevice,
		deviceLost: openDevice.lost,
		spawnTileWorker: () => {
			const worker = new Worker(new URL('../transport/tile.worker.ts', import.meta.url), {
				type: 'module',
			});
			let take = lendDevice(worker, openDevice);
			const again = () => {
				void take();
				take = lendDevice(worker, openDevice);
			};
			lent.add(again);
			const terminate = worker.terminate.bind(worker);
			worker.terminate = () => {
				lent.delete(again);
				const freed = take();
				terminate();
				return freed;
			};
			return worker as unknown as TileWorkerLike;
		},
	},
);

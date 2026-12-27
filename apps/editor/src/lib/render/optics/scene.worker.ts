import type { TileWorkerLike } from '../transport/tile-helpers';
import { deviceFromPage } from './device-port';
import { serveSceneHost } from './scene-host';

// First, so that nobody else is asked about the page's device.
const openDevice = deviceFromPage(self as unknown as Parameters<typeof deviceFromPage>[0]);

serveSceneHost(
	self as unknown as Parameters<typeof serveSceneHost>[0],
	{},
	{
		openDevice,
		spawnTileWorker: () =>
			new Worker(new URL('../transport/tile.worker.ts', import.meta.url), {
				type: 'module',
			}) as unknown as TileWorkerLike,
	},
);

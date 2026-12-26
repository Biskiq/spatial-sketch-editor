import type { TileWorkerLike } from '../transport/tile-helpers';
import { serveSceneHost } from './scene-host';

serveSceneHost(
	self as unknown as Parameters<typeof serveSceneHost>[0],
	{},
	{
		spawnTileWorker: () =>
			new Worker(new URL('../transport/tile.worker.ts', import.meta.url), {
				type: 'module',
			}) as unknown as TileWorkerLike,
	},
);

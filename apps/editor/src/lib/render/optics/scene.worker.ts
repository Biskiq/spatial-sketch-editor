import { HELPERS, type TileWorkerLike } from '../transport/tile-helpers';
import { serveSceneHost } from './scene-host';
import { helperPlaces } from './site-locks';

serveSceneHost(
	self as unknown as Parameters<typeof serveSceneHost>[0],
	{},
	{
		spawnTileWorker: () =>
			new Worker(new URL('../transport/tile.worker.ts', import.meta.url), {
				type: 'module',
			}) as unknown as TileWorkerLike,
		tileWorkerPlace: helperPlaces(navigator.locks, HELPERS),
	},
);

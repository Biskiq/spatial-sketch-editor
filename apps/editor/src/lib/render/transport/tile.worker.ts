import { serveTiles, type TilePort } from './tile-worker';

serveTiles(self as unknown as TilePort);

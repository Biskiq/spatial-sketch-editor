import { deviceFromOwner } from '../optics/device-port';
import { serveTiles, type TilePort } from './tile-worker';

// First, so that nobody else is asked about the device.
const openDevice = deviceFromOwner(self as unknown as Parameters<typeof deviceFromOwner>[0]);

serveTiles(self as unknown as TilePort, openDevice);

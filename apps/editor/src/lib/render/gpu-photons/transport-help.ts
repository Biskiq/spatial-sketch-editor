/** G4 WS9 · what the GPU does of a solve's light: its paths, and what its receivers gather. */
import type { PhotonHelp } from '../g4/solve-help';
import type { GpuDevice } from '../gpu-view/device';
import type { OpticalCapacity } from '../optics/capacity';
import { createGpuGatherTracer } from './gather-tracer';
import { createGpuPhotonTracer } from './photon-tracer';
import { createGpuResidentPhotons } from './resident-photons';

export function createGpuTransport(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
}): PhotonHelp & { warm(): void; release(): void } {
	const photons = createGpuPhotonTracer(options);
	const gathering = createGpuGatherTracer(options);
	const resident = createGpuResidentPhotons(options);
	return {
		begin: photons.begin,
		gather: gathering.gather,
		residentPhotons: resident.begin,
		release: photons.release,
		refused: () => photons.status().refused ?? gathering.status().refused,
		/** Compiles the kernels ahead of the first solve. */
		warm() {
			photons.warm();
			gathering.warm();
			resident.warm();
		},
	};
}

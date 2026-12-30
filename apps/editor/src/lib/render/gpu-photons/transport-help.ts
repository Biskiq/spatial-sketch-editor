/** G4 WS9 · what the GPU does of a solve's light: its paths, and what its receivers gather. */
import type { PathRecorder, PhotonHelp } from '../g4/solve-help';
import { resolveG4ExecutionMode } from '../g4/execution-mode';
import type { GpuDevice } from '../gpu-view/device';
import { sharedTableCounts } from '../gpu-view/shared-tables';
import type { OpticalCapacity } from '../optics/capacity';
import { createGpuGatherTracer } from './gather-tracer';
import { createGpuPhotonTracer } from './photon-tracer';
import { openDevice } from '../gpu-view/device';
import { createLightSolverOpener, type ResidentLightSolver } from './resident-light';
import { createGpuPilotSums, type PilotSumsStatus } from './pilot-sums';
import { createGpuResidentPhotons, type ResidentPhotonStatus } from './resident-photons';
import { createGpuLaneHelper } from './resident-reconstruct-gpu';

export function createGpuTransport(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
}): PhotonHelp &
	PathRecorder & {
		warm(): void;
		release(): void;
		/** What the resident stages did so far, and how many cells of a sky were gathered or taken over. */
		residentStatus(): ResidentPhotonStatus & {
			readonly gatherCellsKept: number;
			readonly gatherCellsAgain: number;
			readonly pilots: PilotSumsStatus;
			/** What was solved of the light, and what stayed; `null` before there is any. */
			readonly light: ReturnType<ResidentLightSolver['status']> | null;
			/** Tables of the World that all kernels here share. */
			readonly tables: ReturnType<typeof sharedTableCounts>;
		};
	} {
	const photons = createGpuPhotonTracer(options);
	const gathering = createGpuGatherTracer(options);
	const resident = createGpuResidentPhotons(options);
	const pilotSums = createGpuPilotSums(options);
	const lanes = createGpuLaneHelper(options);
	const openSolver = createLightSolverOpener({
		...options,
		device: options.device ?? openDevice,
		reconstructor: lanes.reconstructor,
	});
	let solver: ResidentLightSolver | null = null;
	const lightSolver = async () => (solver = (await openSolver()) ?? solver);
	return {
		lightSolver,
		begin: photons.begin,
		record: photons.record,
		ahead: true,
		pilots: pilotSums.pilots,
		gather: gathering.gather,
		residentPhotons: resident.begin,
		smoothers: () => {
			if (resolveG4ExecutionMode() === 'incumbent') return [];
			const helper = lanes.helper();
			return helper ? [helper] : [];
		},
		release() {
			photons.release();
			gathering.release();
			resident.release();
			pilotSums.release();
			lanes.release();
			solver?.clear();
		},
		refused: () => photons.status().refused ?? gathering.status().refused,
		residentStatus() {
			const { asked, kept } = gathering.status().repair;
			return {
				...resident.status(),
				gatherCellsKept: kept,
				gatherCellsAgain: asked - kept,
				pilots: pilotSums.status(),
				light: solver?.status() ?? null,
				tables: sharedTableCounts(),
			};
		},
		/** Compiles the kernels ahead of the first solve. */
		warm() {
			photons.warm();
			gathering.warm();
			resident.warm();
			pilotSums.warm();
			lanes.warm();
			void lightSolver();
		},
	};
}

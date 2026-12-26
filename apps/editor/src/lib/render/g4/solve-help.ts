/** G4 Stage 6b WS8 · what a production session asks of the workers that help it. */
import type { OpticalScene } from '../optics/scene';
import type { ForwardBlockTracer, ForwardHelper } from './forward-blocks';
import type { ForwardTransportContext } from './forward-transport';
import type { GatherSetup } from './gather-block';
import type { GatherHelper } from './gathered-light';
import type { OrderedRootRange } from './measure-types';
import type { PhotonRecords } from './photon-records';
import type { LaneHelper } from './shared-lanes';
import type { ForwardTracerSetup } from './ws6-caustic-continuation';

export type SolveHelp = {
	/**
	 * Get helpers ready for one session, in the background. `onRoom` is told whenever one of them
	 * can take more work. With `trace` they trace its photons; what the receivers gather may follow
	 * once the session knows it.
	 */
	beginSolve(
		scene: OpticalScene,
		trace: ForwardTracerSetup | null,
		onRoom: () => void,
	): {
		/** Why the GPU left its last task to the workers. */
		refused(): string | null;
		gather(setup: GatherSetup): void;
		/** What the session traces with, once it stands: helpers may trace from it. */
		trace(tracer: ForwardBlockTracer, contexts: readonly ForwardTransportContext[]): void;
		gatherers(): readonly GatherHelper[];
		tracers(): readonly ForwardHelper[];
		smoothers(): readonly LaneHelper[];
		end(): void;
	};
};

/** Whoever traces roots of one source without making blocks of them. */
export type PathRecorder = {
	record(input: {
		readonly scene: OpticalScene;
		readonly transport: ForwardTransportContext;
		/** Roots of the longest range. */
		readonly most: number;
	}): {
		/** `null` when it cannot trace them. */
		records(range: OrderedRootRange): Promise<PhotonRecords | null>;
		end(): void;
	};
};

/** Whoever traces the paths of a session from what the session itself traces with. */
export type PhotonHelp = {
	begin(input: {
		readonly scene: OpticalScene;
		readonly tracer: ForwardBlockTracer;
		readonly contexts: readonly ForwardTransportContext[];
		readonly onRoom: () => void;
	}): { helpers(): readonly ForwardHelper[]; end(): void };
	/** Gathers the light of the receivers' cells. */
	gather(input: {
		readonly scene: OpticalScene;
		readonly setup: GatherSetup;
		readonly onRoom: () => void;
	}): { helpers(): readonly GatherHelper[]; end(): void };
	/** Why it left its last task to the workers. */
	refused?(): string | null;
	/** Forget the paths kept for later solves. */
	release?(): void;
};

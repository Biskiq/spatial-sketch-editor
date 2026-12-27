/** G4 Stage 6b WS8 · what a production session asks of the workers that help it. */
import type { SliceClock } from '../optics/cooperative';
import type { OpticalScene } from '../optics/scene';
import type { SurfaceShading } from '../optics/types';
import type { ForwardBlockTracer, ForwardHelper } from './forward-blocks';
import type { ForwardTransportContext } from './forward-transport';
import type { GatherSetup } from './gather-block';
import type { GatherHelper } from './gathered-light';
import type { OrderedRootRange } from './measure-types';
import type { PhotonRecords } from './photon-records';
import type { KeptDeposit } from './production-u-store';
import type { ReceiverMesh } from './receiver-coverage';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import type { LaneHelper } from './shared-lanes';
import type { ForwardTracerSetup } from './ws6-caustic-continuation';
import type { Ws6ReplicateLeafSums, Ws6SparseReplicateSums } from './ws6-terminal-checks';

export type ResidentPhotonLedger = {
	readonly launchPower: number;
	readonly diffuseTerminatedPower: number;
	readonly absorbedPower: number;
	readonly escapedPower: number;
	readonly interceptedPower: number;
	readonly omittedMassBound: number;
	readonly rouletteResidual: number;
	readonly sensorPower: number;
	readonly queries: number;
	readonly coincident: number;
	readonly rouletteKills: number;
	readonly deposits: number;
	readonly truncated: number;
	readonly missed: number;
	readonly labels: readonly string[];
};

export type ResidentPhotonSourceResult = {
	readonly sourceId: string;
	readonly replicateSums: Ws6ReplicateLeafSums;
	readonly meanExtensive: Float64Array;
	readonly domainMoments: ReadonlyMap<
		string,
		{ readonly flux: readonly [number, number, number]; readonly covariance: number[][] | null }
	>;
	readonly uMoments: {
		readonly cells: Uint32Array;
		readonly moments: Float64Array;
		readonly bands: Float32Array;
	} | null;
	readonly ledger: ResidentPhotonLedger;
	/** Per-caster, per-replicate individual root statistics (`positiveRoots`, `absoluteTotal`, `maxAbsolute`). */
	readonly casterStats: ReadonlyMap<string, readonly Ws6SparseReplicateSums[]>;
	/** Per-aimed-box, per-replicate individual root statistics. */
	readonly aimedStats: ReadonlyMap<string, readonly Ws6SparseReplicateSums[]>;
	/** Exact CPU deposits from undecided GPU roots / non-separable U-leaves for U-collector replay. */
	readonly undecidedDeposits: readonly KeptDeposit[];
	readonly undecidedCount: number;
	readonly totalRoots: number;
	readonly elapsedMs: number;
};

export type ResidentPhotonBeginInput = {
	readonly scene: OpticalScene;
	readonly contexts: readonly ForwardTransportContext[];
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly leafPatchKeys: Readonly<Record<string, string>>;
	readonly shadingByMaterialId: ReadonlyMap<string, SurfaceShading>;
	readonly replicates: number;
};

export type ResidentPhotonSession = {
	readonly ready: Promise<boolean>;
	readonly accepts: (sourceId: string) => boolean;
	traceSource(input: {
		readonly sourceId: string;
		readonly replicates: number;
		readonly rootsPerReplicate: number;
		readonly firstOrdinal?: number;
		/** Optional planar replicate extensive sums to fold into GPU-resident i64 `accumLeaf`. */
		readonly planarReplicateSums?: Ws6ReplicateLeafSums | null;
		/** Counts the work of this thread. */
		readonly clock?: SliceClock;
		readonly stopped: () => boolean;
	}): Promise<ResidentPhotonSourceResult | null>;
	/** Fold signed telescoping sparse planar deltas (`sign = 1` add, `-1` remove) into GPU-resident `accumLeaf`. */
	foldPlanarSums?(input: {
		readonly sourceId: string;
		readonly planarReplicateSums: Ws6ReplicateLeafSums;
		readonly rootsPerReplicate: number;
		readonly sign?: 1 | -1;
	}): Promise<boolean>;
	end(): void;
};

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
		/** What the session traces with, once it stands: helpers may trace from it. The last call counts. */
		trace(tracer: ForwardBlockTracer, contexts: readonly ForwardTransportContext[]): void;
		/** Optional GPU-resident 64-bit integer photon accumulator (zero per-batch deposit maps). */
		residentPhotons?(input: Omit<ResidentPhotonBeginInput, 'scene'>): ResidentPhotonSession | null;
		gatherers(): readonly GatherHelper[];
		tracers(): readonly ForwardHelper[];
		smoothers(): readonly LaneHelper[];
		end(): void;
	};
};

/** What the pilots of two sources take on the GPU at once. */
export const PLANNING_AHEAD_BYTES = 64 * 2 ** 20;

/** Whoever traces roots of one source without making blocks of them. */
export type PathRecorder = {
	/** It has room for two sources at once. */
	readonly ahead?: boolean;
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
	/** Optional GPU-resident 64-bit integer photon accumulator. */
	residentPhotons?(input: ResidentPhotonBeginInput): ResidentPhotonSession;
	/** Optional GPU-resident double-float `ws6-neumann-1` lane reconstructor. */
	smoothers?(): readonly LaneHelper[];
	/** Why it left its last task to the workers. */
	refused?(): string | null;
	/** Forget the paths kept for later solves. */
	release?(): void;
};

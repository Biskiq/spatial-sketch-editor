/** G4 Stage 6b WS8 · what a production session asks of the workers that help it. */
import type { ScoredOfLight, ScoredTable } from '../gpu-photons/scored-counts';
import type { GpuBuffer, GpuDevice } from '../gpu-view/device';
import type { JointMoment } from './joint-moments';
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
import type { Ws6PilotSpread, Ws6ValidationRegions } from './ws6-adaptive-mesh';
import type { PartitionMoments } from './ws6-partition-choice';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import type { LaneHelper } from './shared-lanes';
import type { ResidentLightSolver } from '../gpu-photons/resident-light';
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
	/** What its roots are counted by; absent where nobody counted them. */
	readonly scored?: ScoredOfLight;
	readonly replicateSums: Ws6ReplicateLeafSums;
	readonly meanExtensive: Float64Array;
	readonly domainMoments: ReadonlyMap<
		string,
		{ readonly flux: readonly [number, number, number]; readonly covariance: number[][] | null }
	>;
	/** Of all domains together; the covariances of the domains do not add up to it. */
	readonly jointMoment: JointMoment;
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

/** Rows of light that were packed together. Nobody changes them, and Worlds may share them. */
export type KeptRun = {
	/** Monotonic immutable run identity for provenance checks without retaining GPU buffers. */
	readonly id?: number;
	/** Rows of `[replicate][cell]` with light: three 64-bit integers, in watts times `leafQ`. */
	readonly leafRows: PackedRows;
	/** Rows of cells with light: 40 integers, times `momentQ` but for the power, which is times `leafQ`. */
	readonly momentRows: PackedRows;
	/** Cells of the World that it was packed in, which the rows count by. */
	readonly cells: number;
	readonly bytes: number;
	holders(): number;
	hold(): void;
	letGo(): void;
};
/**
 * What photons of one source and prefix left on the GPU. Nobody changes it, and it stays while it is
 * held. After an edit the pages that it left alone are still those of the World before.
 */
export type KeptLight = {
	readonly device: GpuDevice;
	/** Cells of the World whose light this is. */
	readonly cells: number;
	readonly base: KeptRun;
	/** Pages whose light is not that of `base`; `null` when all of it is. */
	readonly replaced: {
		/** Rows by the cells of this World. */
		readonly run: KeptRun;
		/** Of every page of this World whether its light is in `run`, here and on the GPU. */
		readonly pages: Uint32Array;
		readonly pageFlags: GpuBuffer;
		/** Where the cells of `base` are in this World: `CellPlaces`, and the same on the GPU. */
		readonly places: { readonly words: Uint32Array; readonly leafCount: number };
		readonly placeRows: GpuBuffer;
	} | null;
	readonly leafQ: number;
	readonly momentQ: number;
	/** Immutable provenance of each leaf cell: owning `KeptRun` id and its leaf index within that run. */
	readonly cellOwner?: (cell: number) => { readonly runId: number; readonly slot: number };
	/** Of all that it reads, whoever else does as well. */
	readonly bytes: number;
	holders(): number;
	hold(): void;
	letGo(): void;
};
/** Rows of a larger field, in any order: `index` says where each belongs. */
export type PackedRows = {
	readonly count: number;
	readonly words: number;
	readonly index: GpuBuffer;
	readonly data: GpuBuffer;
};

type PhotonSummary = Pick<
	ResidentPhotonSourceResult,
	| 'sourceId'
	| 'ledger'
	| 'casterStats'
	| 'aimedStats'
	| 'undecidedDeposits'
	| 'undecidedCount'
	| 'totalRoots'
	| 'elapsedMs'
>;
/** The light of a source where it was traced. Whoever is given one lets go of `kept`. */
export type ResidentPhotonLight = PhotonSummary & {
	readonly rootsPerReplicate: number;
	readonly kept: KeptLight;
	/** `[slot, low, high, 0]` of the roots that the CPU had to finish, to add to the rows of cells. */
	readonly settled: Uint32Array | null;
	/** What its roots are counted by, for the goals that they lit; gone once they are counted. */
	readonly scored?: ScoredOfLight | undefined;
	/** Brings it to the CPU, for whoever cannot read it where it is. */
	mirror(stopped?: () => boolean): Promise<ResidentPhotonSourceResult | null>;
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
		/** The goals whose lit roots are counted; without them the notes of the roots are kept. */
		readonly scored?: ScoredTable;
		/** Counts the work of this thread. */
		readonly clock?: SliceClock;
		readonly stopped: () => boolean;
	}): Promise<ResidentPhotonSourceResult | null>;
	/** The same, but the light stays on the GPU. */
	traceLight?(
		input: Parameters<ResidentPhotonSession['traceSource']>[0],
	): Promise<ResidentPhotonLight | null>;
	end(): void;
};

/** What one source brought to receivers, of each batch. */
export type GatheredNotes = {
	/** Of each batch, its samples with light and the most that one of them brought. */
	readonly lit: Float64Array;
	readonly queries: number;
	/** `[batch][sheet][samples with light, total, most]`, of the sheets that were watched. */
	readonly sheetLit: Float64Array;
};
/**
 * Gathered light on the GPU: of every source 64-bit integers, first `[batch][cell][3]` of the light that
 * came straight and `[cell][40]` of what responses took. A distant source goes on with
 * `[batch][cell][3]` of what a mirror sent and `[cell][3]` shown.
 */
export type GatheredPlanes = {
	readonly device: GpuDevice;
	readonly buffer: GpuBuffer;
	readonly cells: number;
	readonly sheetPaths: readonly string[];
	/** Where the values of a source begin, how many it has (none without light), and what one is worth. */
	readonly at: readonly {
		readonly from: number;
		readonly count: number;
		readonly quantum: number;
	}[];
	/**
	 * Whether the GPU has reported a fault since they were begun: any of them may be unwritten then. It
	 * still answers once they are let go, and by itself, for whoever keeps what was made of them.
	 */
	failed(): boolean;
	/** `null` when some light is not in them, or they failed. */
	notes(): Promise<
		readonly { readonly direct: GatheredNotes; readonly reflected: GatheredNotes }[] | null
	>;
	/** Brings the values of a source here, for when the CPU has to go on with them; `null` as above. */
	read(source: number): Promise<Float64Array | null>;
	/** Optional immutable per-cell provenance lookup for canonical reuse verification. */
	readonly provenanceOf?: (source: number) =>
		| {
				readonly cellOwner: (
					cell: number,
				) => { readonly token: object; readonly slot: number } | null;
		  }
		| undefined;
	letGo(): void;
};
/** Values of one cell of one source in `GatheredPlanes`, and where its parts begin. */
export const GATHERED_PLANE = {
	direct: 0,
	moments: 24,
	/** All that a sky has. */
	sky: 64,
	reflected: 64,
	shown: 88,
	values: 91,
} as const;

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
		/** Whether the GPU is there to gather, as far as anybody knows before it is asked. */
		gathersOnDevice?(): boolean;
		/** With `keep` the light stays with whoever makes it, if it can: see `gathered`. */
		gather(
			setup: GatherSetup,
			options?: { readonly keep?: boolean; readonly samples?: readonly number[] },
		): void;
		/** The light that stayed, once all of it is gathered. Whoever asks lets go of it. */
		gathered?(): GatheredPlanes | null;
		/** What the session traces with, once it stands: helpers may trace from it. The last call counts. */
		trace(tracer: ForwardBlockTracer, contexts: readonly ForwardTransportContext[]): void;
		/** Optional GPU-resident 64-bit integer photon accumulator (zero per-batch deposit maps). */
		residentPhotons?(input: Omit<ResidentPhotonBeginInput, 'scene'>): ResidentPhotonSession | null;
		/** Whoever solves the light that stayed. */
		lightSolver?(): Promise<ResidentLightSolver | null>;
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
	/** It adds the pilots of a plan up as well. */
	readonly pilots?: PilotSummer['pilots'];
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

/** What the pilots of one light showed so far, by the casters they met and the boxes they aimed at. */
export type PilotTally = {
	/** By aim, those without one first. */
	readonly aims: readonly {
		readonly roots: number;
		readonly queries: number;
		/** Squared light of the rows over the areas of their cells. */
		readonly noise: number;
	}[];
	/** Per replicate, of the roots that met a caster first and lit something. */
	readonly casters: ReadonlyMap<string, readonly CasterPilots[]>;
};
export type CasterPilots = {
	readonly positiveRoots: number;
	readonly absoluteTotal: number;
	readonly absoluteSquares: number;
	readonly maxAbsolute: number;
};

/** Whoever traces the pilots of a plan and adds them up itself. `null` is always: it could not. */
export type PilotSession = {
	/** Another wave of these lights, and what each has shown with it. */
	trace(input: {
		readonly transports: readonly ForwardTransportContext[];
		readonly rootsPerReplicate: number;
		readonly clock: SliceClock;
		readonly stopped: () => boolean;
	}): Promise<readonly PilotTally[] | null>;
	/** One caster again from the rows themselves, for where the sums are too near a threshold to tell. */
	exactly(sourceId: string, caster: string): Promise<readonly CasterPilots[] | null>;
	/** What cells that may split would bring, and the light of every cell, `[replicate][cell]`. */
	cells(floorM: number): Promise<{
		readonly moments: PartitionMoments;
		readonly leafIds: readonly string[];
		readonly light: Float64Array;
	} | null>;
	/** What is left in the regions of the mesh that was chosen. */
	spread(
		regions: Ws6ValidationRegions,
		mesh: ReceiverMesh,
	): Promise<{ readonly channelCount: number; readonly spread: readonly Ws6PilotSpread[] } | null>;
	/** Resolves once this side holds nothing more for it, and never rejects. The GPU may still be at it. */
	end(): Promise<void>;
};

export type PilotSummer = {
	pilots(input: Omit<ResidentPhotonBeginInput, 'replicates'>, replicates: number): PilotSession;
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
		readonly keep?: boolean;
		/**
		 * Direct samples of each source in each batch. Light that stays may then be kept for the next
		 * World too, which takes over what no change came near.
		 */
		readonly samples?: readonly number[];
		readonly onRoom: () => void;
	}): {
		helpers(): readonly GatherHelper[];
		kept?(): GatheredPlanes | null;
		end(): void;
	};
	/** Optional GPU-resident 64-bit integer photon accumulator. */
	residentPhotons?(input: ResidentPhotonBeginInput): ResidentPhotonSession;
	/** Whoever solves light that stays on the GPU, from traced integers to pages of cells. */
	lightSolver?(): Promise<ResidentLightSolver | null>;
	/** Optional GPU-resident double-float `ws6-neumann-1` lane reconstructor. */
	smoothers?(): readonly LaneHelper[];
	/** Why it left its last task to the workers. */
	refused?(): string | null;
	/** Forget the paths kept for later solves. */
	release?(): void;
};

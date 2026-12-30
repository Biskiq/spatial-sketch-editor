/**
 * G4 Stage 6a · the production caustic producer, resident in the optical
 * scene worker beside D1 and G3.
 *
 * One update runs on one accepted V1 epoch, in five phases, each of which
 * observes cancellation and scene currency and releases what it holds:
 *
 *  1. **Admission.** A caustic needs a caster: an opaque specular reflector
 *     (`caustic-modes.ts`). With none the product is `absent`; a refractive
 *     solid withholds it (`ordinary-partition-unqualified`), because D1 keeps
 *     straight segments through glass open, so a refracted forward path would
 *     count that light twice.
 *  2. **Receivers.** Real V1 receiver charts at `cellSizeM` below the D1 patch
 *     size (coarsened by doubling under the leaf budget), with a declarative
 *     planar-chart resolver from actual hits to chart addresses.
 *  3. **Forward transport.** One IID plan per transported source (`R` complete
 *     replicates); a small independent validation pilot feeds the WS6
 *     allocator under the configured budget cap, an analytic geometry launch
 *     guide is bound for point/distant/sky sources, and root ranges of at most
 *     `sliceRoots` are reserved through the ownership ledger, traced,
 *     committed whole, and yielded between.
 *  4. **Reconstruction.** The WS6 `ws6-neumann-1` operator (four implicit
 *     Neumann steps with component Jacobi PCG); failed physical laws or
 *     solver checks withhold instead of falling back.
 *  5. **Coupling.** The Q-only RHS on D1's own retained patch set, a coupled
 *     D1 solve through the single D1 host (which keeps its ordinary closure),
 *     and the world readback. D1 must be settled on this epoch and source key
 *     first; a skylight D1 job supersedes this phase, never the reverse.
 *
 * The result is plain data for the main-thread publication binding. Nothing
 * here owns a second solver, scheduler or worker.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Ws6PartitionRefinement, Ws6ProductionPlan } from './ws6-allocation';
import type { AimsBySource, DesignStore } from './kept-design';
import { WS6_BROAD_RADIUS_SCALE } from './receiver-bandwidth';
import type { Ws6TerminalReport } from './ws6-terminal-checks';
import type { Ws6ReportElision } from './ws6-transfer-report';
import type { Ws6AccuracySummary } from './ws6-accuracy-summary';
import type { Ws6BaselineInventory } from './ws6-baseline-inventory';
import type { Ws6TerminalReplicates } from './ws6-attribution';
import type { Ws6TerminalReconciliation } from './ws6-terminal-reconciliation';
import type { Ws6CoverageReport, Ws6ProductionStrataReport } from './ws6-coverage-accounting';
import { runDirectCausticProduction } from './ws6-caustic-continuation';
import type { DiffuseJob } from '../diffuse/host';
import type { DiffuseCausticIdentity } from '../diffuse/engine-types';
import type { MemoryLedger } from '../diffuse/memory';
import type { DiffuseOptions, DiffuseSources, Rgb } from '../diffuse/types';
import { DISTANT_ANGULAR_RADIUS } from '../transport/lights';
import type { OpticalScene } from '../optics/scene';
import type { Epoch, SurfaceShading } from '../optics/types';
import type { CapacityLease, CapacityRefusal, OpticalCapacity } from '../optics/capacity';
import { OPTICAL_FLOOR_POLICY } from '../optics/resource-policy';
import { drainSteps, type SliceClockStats } from '../optics/cooperative';
import type { CausticWorldLabReadback } from './caustic-readback';
import type { ReceiverGeometryCacheStats } from './receiver-geometry-cache';

import type { CausticRoute } from './lifecycle-dependencies';
import type { PathRecorder, SolveHelp } from './solve-help';
import { DEFAULT_RELIGHT_TOP_K, type CausticRelightableStore } from './relightable-store';
import type { CausticModeSelection } from './caustic-modes';
import type { ForwardSkyField, ForwardSourceCandidate } from './forward-source-admission';
import { rehydrateSkyRadianceMap } from '../atmosphere/spectral/field';
import type { SkyInput } from '../skylight/atlas';
import {
	deriveForwardProducerRecipe,
	type ForwardTransportContext,
} from './forward-surface-address';
import { verifyReconstructedFieldScalingSteps } from './receiver-bridge';
import { digest128Steps } from './measure-stage';
import type { ReceiverMesh } from './receiver-coverage';
import type { ReconstructedReceiverField } from './receiver-reconstruction';
import { packedCells, packedRadii, sparseRows, type PackedSource } from './packed-field';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import { isSampledWhereSeen, type GatheredField } from './gathered-light';
import type { DaylightAir, FieldDaylight } from './received-daylight';
import { createSamplingPlan, type SamplingPlan, type SpectralSamplingSpec } from './sampling-plan';
import { createAcceptedSnapshot, type AcceptedSnapshot } from './snapshot';
import type { PathBudget } from './path-budgets';
import { G4_SPECTRAL_VERSION, G4_UNITS_VERSION } from './contract';
import { SPECTRAL_BUNDLE_LANES, spectralBundleSpec } from './wavelength-lanes';
import { projection } from '../transport/spectrum';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from './spectral-contract';
import type { EyeDispersiveReplayInput } from './eye-transport';
import type { ProductionReceiverFamilyReport } from './receiver-families';
import type { UReceiverStore, UReceiverStoreIdentity } from './u-receiver';
import type { SpectralDualMapper } from './measure-types';
import {
	type BasisLayout,
	createBasisLayout,
	resolveGain,
	type FieldUnits,
	type SourceUnits,
} from './units';
import type { BaseCells } from './receiver-areas';
import {
	createGeometryLaunchGuide,
	proposalOriginFromLaunchGuide,
	type LaunchBoxGeometry,
	type LaunchGuide,
} from './launch-guide';
import {
	widerWs6OperatorSteps,
	ws6NeumannOperatorFromMeshSteps,
	type Ws6KeptTopologies,
	resolveWs6MinimumCumulativeRoots,
	type Ws6LaneReconstructionResult,
	type Ws6NeumannOperator,
} from './ws6-reconstruction';
import type { KeptLanes } from './kept-lanes';
import type { KeptOverlaps } from './kept-overlaps';
import type { PilotRepairCache } from './pilot-repair';
import type { PlanarAhead, PlanarHelp } from './planar-ahead';
import { reconstructLanesSteps, type LaneHelper } from './shared-lanes';
import { worldKeyOf } from './world-objects';

export const CAUSTIC_PRODUCER_VERSION = 'g4-caustic-producer/1' as const;

/** Production budget. Every field is a resource bound, never an acceptance criterion. */
export type CausticBudget = {
	/** Complete IID replicates per source; U2 was qualified on the 8-replicate mean field. */
	readonly replicates: number;
	readonly rootsPerReplicate: number;
	/** Roots per committed range (ADR §7: 32–256), with a yield between ranges. */
	readonly sliceRoots: number;
	/** Receiver leaf edge (m), doubled up to the D1 patch size under `maxLeaves`. */
	readonly cellSizeM: number;
	readonly maxLeaves: number;
	/** Cells the mesh is coarsened to keep under while there are larger ones; `maxLeaves` when absent. */
	readonly coarsenAbove?: number;
	/** WS9 · coarsen area by area above `maxLeaves` instead of the whole World. */
	readonly cellsByArea?: boolean;
	/** WS9 · fixed numbers of paths for each source and glass object. */
	readonly pathBudgets?: boolean;
	/**
	 * Whole multiple of the samples that receivers gather. More roots leave those as they are, so a
	 * replay that asks why gathered light missed its goal has to ask for more of them too.
	 */
	readonly gatherScale?: number;
	/**
	 * How many times the base count of the others a source may have where the independent pilots ask
	 * for more than the base, and the mean over all sources that they may come to. 1 when absent:
	 * every source then keeps within its base count, `replicates * rootsPerReplicate`.
	 */
	readonly sourceHeadroom?: number;
	readonly workMultiple?: number;
	/** A GPU may give a cell fewer of the gathered samples, by a small gather of its own. */
	readonly adaptiveGather?: boolean;
	/** G4's worker CPU residency ceiling (ADR §7: 128 MiB). */
	readonly cpuBytes: number;
	readonly maxBounces: number;
	/** WS4b: retained per-source channels kept for gain-only relighting (provisional default 4). */
	readonly relightTopK: number;
};

export const DEFAULT_CAUSTIC_BUDGET: CausticBudget = Object.freeze({
	cellsByArea: true,
	pathBudgets: true,
	replicates: 8,
	rootsPerReplicate: 32_768,
	sourceHeadroom: 8,
	workMultiple: 3,
	adaptiveGather: true,
	sliceRoots: 256,
	cellSizeM: 0.125,
	maxLeaves: 131_072,
	cpuBytes: OPTICAL_FLOOR_POLICY.limits.cpu,
	maxBounces: 16,
	relightTopK: DEFAULT_RELIGHT_TOP_K,
});

/**
 * Cells of the first picture. A large scene gets a coarser one, so it appears in seconds and
 * leaves room for the settled product that is built while it is on screen.
 */
const FIRST_LIGHT_LEAVES = 16_384;

export const firstLightLeaves = (maxLeaves = DEFAULT_CAUSTIC_BUDGET.maxLeaves) =>
	Math.min(FIRST_LIGHT_LEAVES, maxLeaves);

export type CausticSpectralMode = 'spectral-first' | 'rgb-control';

export type CausticJob = {
	/** Accepted revision of the epoch (snapshot identity). */
	readonly revision: string;
	/**
	 * Spectral representation policy. Production default is spectral-first;
	 * `rgb-control` is the explicitly labelled comparison control only.
	 */
	readonly spectral?: CausticSpectralMode;
	/** Explicit physical execution route; absent defaults to the D1-coupled route. */
	readonly route?: CausticRoute;
	/** Exactly the settled D1 job's sources, reflectance and options. */
	readonly sources: DiffuseSources;
	readonly reflectance: DiffuseJob['reflectance'];
	readonly options: Partial<DiffuseOptions>;
	/** Surface response by drawable, as G3's trace job carries it. */
	readonly shading: [string, SurfaceShading][];
	readonly budget?: Partial<CausticBudget>;
	/**
	 * WS8 explicit dispersive eye-suffix replay data. It is validated against the
	 * common-node quadrature contract at admission and carried through publication
	 * only when a qualified dispersive dielectric caster is admitted.
	 */
	readonly dispersiveReplay?: EyeDispersiveReplayInput;
	/**
	 * WS6: optional independent design-epoch tag. First-light and later
	 * estimator runs use different tags so their roots and randomization ids
	 * never overlap in one denominator.
	 */
	readonly designEpochTag?: string;
	/**
	 * WS6: validation-pilot allocation summary produced by the canonical
	 * controller path. Continuation reports use it only when its `planKey` matches
	 * the frozen production plan; direct producer runs compute their own.
	 */
	readonly ws6Allocation?: CausticAllocationReport;
};

/**
 * Accepted 5c note 1: storage of the real matrix-free path, each figure
 * tagged by how it is known. `accounted` figures are sums of actual array
 * lengths or ledger/capacity bookkeeping; `modeled` figures are upper-bound
 * models. No dense operator is ever formed here.
 */
export type CausticMemoryReport = {
	/** Ownership ledger peaks over the update (accounted). */
	readonly ledgerPeakLiveCpuBytes: number;
	/** What the ledger was given, which is less than the capacity it shares. */
	readonly ledgerCeilingCpuBytes: number;
	readonly ledgerPeakReservedCpuBytes: number;
	/** Store statistics at reconstruction: one entry per lit leaf and domain of each replicate. */
	readonly storeMomentBytes: number;
	/** Receiver leaves and face links (accounted from array lengths). */
	readonly receiverLeaves: number;
	readonly receiverFaceLinks: number;
	/** Accounted receiver mesh structural bytes (`mesh.estimatedBytes`; excludes WeakMap/GC headroom). */
	readonly receiverMeshBytes: number;
	/** WS8: explicit-U event store retained in the candidate (accounted plain data). */
	readonly uStoreEntries: number;
	readonly uStoreEvents: number;
	readonly uStoreBytes: number;
	readonly uStoreWithheldReason: string | null;
	readonly uStoreWithheldLeaves: number;
	/** Accounted receiver wrapper bytes (patch bindings, leaf patch keys, summaries, solids; incremental to mesh). */
	readonly receiverWrapperBytes: number;
	/** Accounted support indexes kept beside the mesh: point lookup and patch restriction. */
	readonly receiverSupportBytes: number;
	/** Accounted total receiver footprint (mesh + wrapper + support). */
	readonly receiverAccountedBytes: number;
	/**
	 * Neumann graph adjacency, derived from the face-link count F: the internal
	 * face list (i, j, conductance, distance: 4 × 8 bytes) and two neighbour
	 * references per face (2 × 8 bytes), so 48·F. Engine object headers excluded.
	 */
	readonly graphAdjacencyBytes: number;
	/**
	 * Peak arrays live during one implicit Neumann step, derived from the cell
	 * count n: CG x, r, z, p, A·p and L·p, plus areas, diag, Laplacian diagonal,
	 * rhs and current, so 11 × n × 8 bytes.
	 */
	readonly cgTemporaryBytes: number;
	/** Reconstructed field arrays (accounted). */
	readonly fieldBytes: number;
	/** RHS resident reservation on the worker capacity (accounted). */
	readonly rhsResidentBytes: number;
	/** D1 coupled solve's reported retained and peak bytes (accounted by D1). */
	readonly d1RetainedBytes: number;
	readonly d1PeakBytes: number;
	/** D1 memory-category breakdown behind retained/peak (accepted 5c evidence). */
	readonly d1Memory: MemoryLedger | null;
	/** Modeled payload to the main thread: typed arrays + JSON text (modeled). */
	readonly transferBytesModeled: number;
	/** WS4b: retained relightable channels held for this result (count, not bytes). */
	readonly retainedChannels: number;
	/** WS4b: capacity lease bytes of the retained relight entry (accounted). */
	readonly retainedEntryBytes: number;
	/** WS4b: shared field bytes charged by the retained entry, not the generation. */
	readonly retainedFieldSharedBytes: number;
	/** WS4b: sources folded into the residual bucket (gain edits to them replay). */
	readonly retainedResidualSources: number;
	/** WS4b: true when forward transport was skipped by relight recombination. */
	readonly relightForwardSkipped: boolean;
	/** WS4b: receiver cells recombined from the retained field. */
	readonly relightRecombinedCells: number;
	/** Worker G4 capacity peak and ceiling (accounted). */
	readonly capacityPeakCpuBytes: number;
	readonly capacityCeilingCpuBytes: number;
	/** The dense `laws.matrix` estimate is a 5b/5c qualification artifact, never charged here. */
	readonly denseQualificationMatrixBytes: 0;
};

/**
 * Accepted 5c note 2: U2 holds for the R-replicate mean field, not for any one
 * replicate. These figures describe this one update; they gate nothing.
 * Variances are the store's sampling-law-aware covariances of each domain's
 * mean integrated flux (luminance-weighted); cross-domain covariance is not
 * read by the store and is omitted from the total.
 */
export type CausticVariabilityReport = {
	readonly replicates: number;
	readonly rootsPerReplicate: number;
	/** Per source: mean-field caustic flux (luminance, W) and its standard error. */
	readonly perSource: Readonly<
		Record<string, { readonly flux: number; readonly standardError: number }>
	>;
	readonly meanFlux: number;
	/** Standard error of the mean-field flux relative to its mean. */
	readonly meanFluxRelativeSe: number;
	/** Spread of one replicate's flux (relative SD = relative SE × √R): a single update's scale. */
	readonly singleReplicateRelativeSd: number;
	/** Omitted only where a single replicate made the light, whose roots are not kept one by one. */
	readonly crossDomainCovariance: 'joint' | 'omitted';
};

export type CausticReconstructionReport = {
	readonly selected: 'ws6-neumann-1';
	readonly recipe: 'ws6-neumann-1';
	readonly reason: string;
	/** Immutable operator identity (topology, metric, bandwidth and arithmetic). */
	readonly operatorKey: string;
	/** WS6 bandwidth radius table identity bound into the operator key. */
	readonly bandwidthKey: string;
	readonly steps: 4;
	readonly minimumCumulativeRoots: number;
	readonly laneCount: number;
	readonly iterations: number;
	readonly maxRelativeResidualInf: number;
	readonly massDrift: number;
	/**
	 * @deprecated Retained as null for older qualification readers that still
	 * read the replaced dual-solve guard field. Never populated by production.
	 */
	readonly patchRelativeL1?: null;
};

/** WS6 validation-pilot allocation summary for one production update. */
export type CausticAllocationSourceReport = {
	readonly sourceId: string;
	/** Allocated total production roots before the configured budget cap. */
	readonly allocatedRoots: number;
	/** Roots per replicate actually traced by production. */
	readonly actualRootsPerReplicate: number;
	readonly budgetCapped: boolean;
	readonly sparse: boolean;
	readonly unresolvedFlags: readonly string[];
};

export type CausticRootRange = {
	readonly sourceId: string;
	readonly replicateIndex: number;
	readonly firstOrdinal: number;
	readonly count: number;
};

export type CausticGatheredReport = {
	readonly sourceId: string;
	readonly samplesPerCell: number;
	readonly flux: readonly [number, number, number];
};

export type CausticAllocationReport = {
	readonly status: 'allocated' | 'refused';
	readonly reason: string | null;
	readonly planKey: string | null;
	readonly pilotReplicates: number;
	readonly pilotRootsPerReplicate: number;
	readonly sources: readonly CausticAllocationSourceReport[];
	readonly unresolvedFlags: readonly string[];
	readonly budgetCapped: boolean;
	/** Cells the design settled on, and what they cost with their support; sizes the updates. */
	readonly receiver: { readonly leaves: number; readonly bytes: number };
	/** What its pilots say of the field, for when the lights change their strength. */
	readonly fieldPilot?: import('./ws6-field-targets').Ws6FieldPilot;
	/** Slices of the design stage; the production run that follows adds its own to them. */
	readonly sliceTelemetry?: SliceClockStats;
};

/** A receiver size that arrived in an allocation report. */
export function validReceiverSize(value: unknown): value is CausticAllocationReport['receiver'] {
	const size = value as CausticAllocationReport['receiver'] | undefined;
	return Number.isSafeInteger(size?.leaves) && size!.leaves > 0 && size!.bytes >= 0;
}

export type CausticLifecycleRelightReport = {
	/** Whether this update traced transport or recombined retained transport. */
	readonly mode: 'traced' | 'recombined';
	readonly outcome:
		| 'traced'
		| 'retained'
		| 'retention-refused'
		| 'retention-unavailable'
		| 'recombined';
	readonly transportFingerprint: string | null;
	readonly topK: number;
	readonly retainedChannels: readonly string[];
	readonly residualSources: readonly string[];
	readonly retainedBytes: number;
	readonly retainedFieldBytes: number;
	readonly retainedEntryId: string | null;
	readonly retainedRootsPerReplicate: number | null;
	readonly gains: Readonly<Record<string, number>>;
	readonly statisticsRecomputed: boolean;
	readonly forwardSkipped: boolean;
	readonly missReason: string | null;
	readonly retainedMomentBytes: number;
	readonly recomputeCostMs: number;
};

export type CausticLifecycleReport = {
	readonly route: CausticRoute;
	readonly receiverGeometryKey: string | null;
	readonly receiverGeometryReused: boolean;
	readonly receiverGeometryCache: ReceiverGeometryCacheStats;
	readonly relight: CausticLifecycleRelightReport;
};

export type CausticSpectralReport = {
	readonly mode: CausticSpectralMode;
	readonly basisId: string;
	readonly basisKey: string;
	readonly dimension: number;
	readonly measureTag: string | null;
	readonly samplingKey: string | null;
	readonly responsePolicy: 'spectral-first-display-projection' | 'rgb-comparison-control';
};

/** Per-caster admission record (WS1c): admitted and refused casters are separate. */
export type CausticCasterAdmission = {
	readonly caster: string;
	readonly kind: 'specular' | 'dielectric';
	readonly occurrencePath: string | null;
	readonly revision: string;
	/** Every dielectric/rough-sheet material on the occurrence, sorted; empty for specular. */
	readonly materials: readonly string[];
	readonly admitted: boolean;
	readonly reason: string | null;
};

/** WS8 dispersive replay admission and identity summary. */
export type CausticDispersiveReplayReport = {
	/** True when an admitted dispersive dielectric caster needs explicit eye replay. */
	readonly required: boolean;
	/** True when a validated explicit replay payload was carried to publication. */
	readonly admitted: boolean;
	readonly reason: string | null;
	readonly quadratureId: string | null;
	readonly replayManifestKey: string | null;
	readonly nodeCount: number | null;
	/** Canonical spectral replay identity key (material and geometry bound). */
	readonly identityKey: string | null;
	readonly dielectricKey: string;
	readonly casterKey: string;
};

/** Planar cohort summary per source (evidence only). */
export type CausticPlanarReport = {
	readonly sourceId: string;
	readonly words: number;
	readonly drawsPerReplicate: number;
	readonly beamsEvaluated: number;
	readonly cellOverlaps: number;
	readonly fallbackOverlaps: number;
	readonly elapsedMs: number;
	readonly flux: readonly [number, number, number];
};

export type CausticReport = {
	readonly version: typeof CAUSTIC_PRODUCER_VERSION;
	readonly route: CausticRoute;
	readonly spectral: CausticSpectralReport;
	readonly dispersiveReplay: CausticDispersiveReplayReport;
	readonly receiverFamilies: readonly ProductionReceiverFamilyReport[];
	readonly lifecycle: CausticLifecycleReport;
	readonly modes: CausticModeSelection;
	readonly casters: readonly string[];
	/** WS1c per-caster admission: each caster is admitted or refused with its own reason. */
	readonly casterAdmission: readonly CausticCasterAdmission[];
	/**
	 * Labelled presentation-only raster transmission fallback (WS1c). It is never
	 * a D1 input and stands in only for casters G4 has not settled or refused;
	 * null when G4 holds the result for every dielectric caster.
	 */
	readonly transmissionFallback: 'preview-approx-transmission' | null;
	readonly sources: readonly string[];
	readonly untransported: readonly string[];
	/** The largest receiver cells, before refinement. */
	readonly cellSizeM: number | null;
	/** Areas whose cells are larger than asked for, with their size (`receiver-areas.ts`). */
	readonly coarserAreas: BaseCells['coarser'];
	readonly roots: number;
	/** The roots of a planned update as they were committed; empty where none were traced. */
	readonly rootRanges: readonly CausticRootRange[];
	/** Sources whose light the receivers gather, with the work that was done for each. */
	readonly gathered: readonly CausticGatheredReport[];
	/** Sources whose smooth-sheet -> planar-solid cohort was analytically integrated. */
	readonly planar?: readonly CausticPlanarReport[];
	readonly slices: number;
	readonly timingsMs: Readonly<Record<string, number>>;
	readonly memory: CausticMemoryReport | null;
	readonly variability: CausticVariabilityReport | null;
	readonly reconstruction: CausticReconstructionReport | null;
	/** WS6 validation-pilot allocation result for this update (null when not run). */
	readonly allocation?: CausticAllocationReport | null;
	/** Terminal accuracy checks of a sealed production plan; null before the final seal. */
	readonly terminal?: Ws6TerminalReport | null;
	/** Counts of the accuracy goals and of what nobody saw; null before the final seal. */
	readonly accuracy?: Ws6AccuracySummary | null;
	/** Six-family baseline inventory by stable physical ID; null unless an observer asked for tables. */
	readonly baselineInventory?: Ws6BaselineInventory | null;
	/** Every terminal objective by status and cause; null unless an observer asked for tables. */
	readonly reconciliation?: Ws6TerminalReconciliation | null;
	/** Every required stratum by name; null unless an observer asked for tables. */
	readonly strata?: Ws6ProductionStrataReport | null;
	/** Only on the copy that a worker sent without some of its details: those are elsewhere, not empty. */
	readonly transportElision?: Ws6ReportElision;
	/** Coverage gap trace from actual inputs, refusals and fallbacks to the drawn result. */
	readonly coverage?: Ws6CoverageReport | null;
	/** Geometry launch-guide key bound into guided transport, when applied. */
	readonly guideKey?: string | null;
	readonly sliceTelemetry?: SliceClockStats;
	readonly labels: readonly string[];
	/** The refusing contract's own message, when an update is withheld. */
	readonly detail: string | null;
};

export type CausticCandidatePayload = {
	readonly readback: CausticWorldLabReadback;
	readonly field: ReconstructedReceiverField;
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	/** WS4b: retained entry id charged for shared field arrays (if retained). */
	readonly retentionId?: string;
	/** WS4b: shared field bytes already charged by the retained entry. */
	readonly retainedFieldBytes?: number;
	/** Bytes of the U table that same entry already pays for. */
	readonly retainedUStoreBytes?: number;
	/** WS8: explicit-U response store for accepted coupled/sheen receivers. */
	readonly uStore?: UReceiverStore | null;
	readonly uExpectedIdentity?: UReceiverStoreIdentity | null;
	/** WS8: validated explicit dispersive eye-suffix replay payload. */
	readonly dispersiveReplay?: EyeDispersiveReplayInput;
};

export type CausticOutcome =
	| {
			readonly status: 'published';
			readonly epoch: Epoch;
			readonly sourcesKey: string;
			readonly candidate: CausticCandidatePayload;
			readonly identity: DiffuseCausticIdentity;
			/** Optical material id → diffuse reflectance, as D1 resolved it. */
			readonly reflectance: [string, { rho: Rgb }][];
			readonly casterKey: string;
			readonly maxCasterRoughness: number;
			readonly report: CausticReport;
			/** WS8: true when the published generation carries signed linear spectral lanes. */
			readonly spectralFirst?: boolean;
	  }
	| {
			readonly status: 'absent' | 'withheld';
			readonly epoch: Epoch;
			readonly sourcesKey: string;
			readonly reason: string;
			readonly report: CausticReport;
	  }
	| {
			readonly status: 'cancelled' | 'superseded';
			readonly epoch: Epoch;
			readonly reason: string;
	  }
	| {
			/** A producer fault, reported by the worker host: withheld, never retried on its own. */
			readonly status: 'failed';
			readonly epoch: Epoch;
			readonly reason: 'worker-caustic-error';
			readonly detail: string;
	  };

/** The D1 side the producer needs: the single worker D1 host. */
export type CausticD1Host = {
	closure(epoch: Epoch, sources: string): unknown;
	patches(epoch: Epoch, sources: string): import('../diffuse/exchange').PatchSet | null;
	busy(): boolean;
	/** WS5/C4 awaitable settle (zero polling). Optional for minimal mocks. */
	waitUntilIdle?(shouldStop?: () => boolean): Promise<boolean>;
	run(id: number, epoch: Epoch, job: DiffuseJob): Promise<import('../diffuse/host').DiffuseOutcome>;
};

/** Per-call observers (evidence only, never behaviour). */
export type CausticProducerObservers = {
	readonly onPhase?: (phase: string) => void;
	readonly onSlice?: (sourceId: string, replicate: number, roots: number) => void;
	/** After every exit: whether the store is released and the ledger/capacity hold nothing. */
	readonly onReleased?: (state: CausticReleaseState) => void;
	/**
	 * Optional shared worker OpticalCapacity ledger (WS5/C3). When omitted, a
	 * ledger bounded by `budget.cpuBytes` is created for this call only.
	 */
	readonly capacity?: OpticalCapacity;
	/** WS4b worker-owned relightable retention store integrated with `capacity`. */
	readonly relightable?: CausticRelightableStore;
	/** The design of the last solve, for one that it still fits. */
	readonly designs?: DesignStore;
	/** Valid spatial pilot repair cache keyed by launch density `D(x)` and 64-bit ray notes. */
	readonly pilotRepair?: PilotRepairCache;
	/** Planar light that is made while the plan of its solve is counted out. */
	readonly planarAhead?: PlanarAhead;
	/** Workers for it. */
	readonly planarHelp?: PlanarHelp;
	/** The aims of the last solve, for a planner that keeps no designs itself. */
	readonly aims?: AimsBySource | null;
	/** Reconstructed light of the last solve, for surfaces that an edit leaves as they were. */
	readonly lanes?: KeptLanes;
	/** Which cells lie under which patches. */
	readonly overlaps?: KeptOverlaps;
	/** Told when solved light had to come from the GPU for something that runs here. */
	readonly onLightBrought?: (bytes: number) => void;
	/** Optional GPU-resident Q-to-patch CSR projection on the Canvas device. */
	readonly projectQToPatches?: import('./caustic-rhs').GpuProjectQToPatches;
	/** Workers that gather light on receivers and trace photons beside this one. */
	readonly helpers?: SolveHelp;
	/** Traces the pilots of a plan with budgeted paths, where it can. */
	readonly paths?: PathRecorder;
	/** The cells that a plan has settled on, before it knows how many paths they take. */
	readonly onPartition?: (partition: Ws6PartitionRefinement) => void;
	/** Told of the first look of a plan as soon as nothing that is still to be planned can change it. */
	readonly beginLook?: (look: Ws6ProductionPlan) => void;
	/** Optional planar cohort telemetry summary (evidence only). */
	readonly onPlanarSummary?: (summary: {
		readonly words: number;
		readonly sources: readonly {
			readonly sourceId: string;
			readonly drawsPerReplicate: number;
			readonly beamsEvaluated: number;
			readonly cellOverlaps: number;
			readonly fallbackOverlaps: number;
			readonly elapsedMs: number;
			readonly flux: readonly [number, number, number];
		}[];
	}) => void;
	/** Complete six-family inventory at the final seal (evidence only). */
	readonly onTerminalInventory?: (inventory: Ws6BaselineInventory) => void;
	/** Per-source, per-technique production replicate values at the final seal (evidence only). */
	readonly onTerminalReplicates?: (capture: Ws6TerminalReplicates) => void;
	/** Optional per-objective terminal SE breakdown (evidence only). */
	readonly onTerminalBreakdown?: (
		entries: readonly {
			readonly objectiveId: string;
			readonly group: string;
			readonly se: number;
			readonly target: number;
			readonly bySource: readonly {
				readonly sourceId: string;
				readonly forwardSe: number;
				readonly gatherSe: number;
				readonly planarSe: number;
				readonly pilotScale: number;
				readonly gatherScale: number;
				readonly planarScale: number;
			}[];
		}[],
	) => void;
};

/**
 * Two-stage adaptive G4 refinement admission seam (adjudication C11, for WS6-correct).
 * The base trace reserves exactly; adaptive leaf refinement requests its
 * incremental bytes through the shared ledger. Refusal clamps to the base
 * envelope and returns the explicit `receiver-coarsened` label.
 */
export function admitAdaptiveRefinementIncrement(
	capacity: OpticalCapacity,
	incrementBytes: number,
	owner = 'g4-adaptive-refinement',
):
	| { readonly ok: true; readonly lease: CapacityLease }
	| {
			readonly ok: false;
			readonly label: 'receiver-coarsened';
			readonly refusal: CapacityRefusal | null;
	  } {
	const bytes = Math.max(0, Math.ceil(incrementBytes));
	const lease = capacity.reserve(owner, { gpu: 0, cpu: bytes }, 'job-scratch');
	if (lease) return { ok: true, lease };
	return {
		ok: false,
		label: 'receiver-coarsened',
		refusal: capacity.stats().lastRefusal,
	};
}

export type CausticReleaseState = {
	readonly storeReleased: boolean;
	readonly ledgerReservations: number;
	readonly ledgerResidentHoldings: number;
	readonly ledgerRetainedHoldings: number;
	readonly capacityUsedCpuBytes: number;
	readonly capacityLeases: number;
};

/**
 * Caster scan: opaque, smooth (`roughness ≤ 0.2`) and mirror-like (metal, or
 * specular luminance ≥ 0.5). Ordinary dielectric gloss (f0 ≈ 0.04) is not a
 * caster: its reflected caustic stays in G3's labelled omission (cost gate).
 */
export const CASTER_MAX_ROUGHNESS = 0.2;
export const CASTER_MIN_F0 = 0.5;

const LUMA = [0.2126, 0.7152, 0.0722] as const;

function luminance(rgb: readonly number[]): number {
	return LUMA[0] * rgb[0]! + LUMA[1] * rgb[1]! + LUMA[2] * rgb[2]!;
}

function rgbUnits(): SourceUnits {
	return {
		kind: 'radiometric',
		powerUnit: 'W',
		spectrumScale: 1,
		powerConversion: 1,
		spectral: { kind: 'rgb', space: 'linear-rec709', modelVersion: G4_SPECTRAL_VERSION },
	};
}

function fieldUnits(source: SourceUnits): FieldUnits {
	return { unitsVersion: G4_UNITS_VERSION, measure: 'incident-density', unit: 'W/m2', source };
}

export const CAUSTIC_BASIS = createBasisLayout({
	layoutVersion: 1,
	dimension: 3,
	channels: [
		{ id: 'r', kind: 'linear-rgb', signed: false, unit: 'rgb' },
		{ id: 'g', kind: 'linear-rgb', signed: false, unit: 'rgb' },
		{ id: 'b', kind: 'linear-rgb', signed: false, unit: 'rgb' },
	],
});

/**
 * The lanes one production run transports: every basis, unit and forward
 * sampling choice the kernel makes comes from here, so the kernel itself never
 * assumes RGB.
 */
export type CausticLanes = {
	readonly basis: BasisLayout;
	readonly units: SourceUnits;
	readonly forward: ForwardTransportContext['spectral'];
	readonly spectrumKey: string;
	/** Wavelength law every plan declares; absent when lanes are direct. */
	readonly spectralSampling?: SpectralSamplingSpec;
	/** Projects extensive spectral samples onto the basis; absent when lanes are direct. */
	readonly spectralDualMap?: SpectralDualMapper;
};

export const RGB_CONTROL_LANES: CausticLanes = Object.freeze<CausticLanes>({
	basis: CAUSTIC_BASIS,
	units: rgbUnits(),
	forward: { mode: 'rgb-control' },
	spectrumKey: 'rgb-linear-rec709',
});

/** Production lanes: signed Rec.709 duals sampled over the whole pinned domain. */
export const SPECTRAL_FIRST_LANES: CausticLanes = Object.freeze<CausticLanes>({
	basis: DEFAULT_SPECTRAL_BASIS.layout,
	units: DEFAULT_SPECTRAL_BASIS.units,
	forward: {
		mode: 'hero-wavelength-bundle',
		laneCount: SPECTRAL_BUNDLE_LANES,
		spectralBasisId: DEFAULT_SPECTRAL_BASIS.basisId,
		measureTag: SPECTRAL_MEASURE_TAG,
	},
	spectrumKey: 'spectral-dual-rec709',
	spectralSampling: spectralBundleSpec(),
	spectralDualMap: projection,
});

export function causticLanesFor(mode: CausticSpectralMode | undefined): CausticLanes {
	return mode === 'rgb-control' ? RGB_CONTROL_LANES : SPECTRAL_FIRST_LANES;
}

export type CasterScan = {
	readonly kind: 'casters' | 'none';
	readonly casters: string[];
	readonly maxRoughness: number;
	readonly dielectric: string[];
	readonly admission: CausticCasterAdmission[];
};

/**
 * Find casters and refractive solids among the participating occurrences, with
 * per-caster admission (WS1c). A dielectric occurrence is admitted when V1
 * admitted its solid volume (`solid.status === 'qualified'`); a refused or
 * unadmitted solid is refused with its own reason and never withholds the
 * scene's other casters. Specular casters keep the qualified smooth-metal test.
 */
export function scanCausticCasters(
	scene: OpticalScene,
	shading: ReadonlyMap<string, SurfaceShading>,
): CasterScan {
	const casters = new Set<string>();
	const dielectric = new Set<string>();
	const admission: CausticCasterAdmission[] = [];
	const specular = new Set<string>();
	let maxRoughness = 0;
	for (const [path, occurrence] of scene.occurrences) {
		const dielectricMaterials: string[] = [];
		const dielectricKeys: string[] = [];
		const roughSheetMaterials: string[] = [];
		const roughSheetKeys: string[] = [];
		for (const material of occurrence.materials) {
			if (!material) continue;
			if (material.surface.kind === 'dielectric') {
				dielectricMaterials.push(`${material.id}:${material.surface.medium.key}`);
				dielectricKeys.push(material.surface.medium.key);
				continue;
			}
			if (material.surface.kind === 'thin-sheet' && (material.surface.roughness ?? 0) > 0) {
				const face = material.surface;
				const colour = (face.sheetColour ?? face.transmission).join(',');
				roughSheetMaterials.push(`${material.id}:rough-sheet:${face.roughness}`);
				roughSheetKeys.push(`rough-sheet:${face.roughness}:${colour}`);
				maxRoughness = Math.max(maxRoughness, face.roughness);
				continue;
			}
			if (material.surface.kind !== 'opaque' || !material.drawableId) continue;
			const s = shading.get(material.drawableId);
			if (!s || !(s.roughness <= CASTER_MAX_ROUGHNESS)) continue;
			if (s.metalness >= 0.5 || luminance(s.f0) >= CASTER_MIN_F0) {
				specular.add(material.drawableId);
				maxRoughness = Math.max(maxRoughness, s.roughness);
			}
		}
		if (dielectricMaterials.length === 0 && roughSheetMaterials.length === 0) continue;
		const materials = [...new Set([...dielectricMaterials, ...roughSheetMaterials])].sort();
		const media = [...new Set([...dielectricKeys, ...roughSheetKeys])].sort();
		const solid = occurrence.solid;
		const admitted = dielectricMaterials.length === 0 ? true : solid?.status === 'qualified';
		const identity =
			admitted && dielectricMaterials.length === 1 && solid?.status === 'qualified'
				? solid.medium.key
				: materials.join(',');
		const caster = `${path}|${hashKey(identity)}`;
		const revision = `${path}|${media.join(',')}`;
		if (admitted) {
			dielectric.add(path);
			casters.add(caster);
			admission.push({
				caster,
				kind: 'dielectric',
				occurrencePath: path,
				revision,
				materials,
				admitted: true,
				reason: null,
			});
		} else {
			admission.push({
				caster,
				kind: 'dielectric',
				occurrencePath: path,
				revision,
				materials,
				admitted: false,
				reason: solid?.status === 'refused' ? solid.reason : 'solid-unadmitted',
			});
		}
	}
	for (const drawable of [...specular].sort()) {
		casters.add(drawable);
		admission.push({
			caster: drawable,
			kind: 'specular',
			occurrencePath: null,
			revision: drawable,
			materials: [],
			admitted: true,
			reason: null,
		});
	}
	const sorted = [...casters].sort();
	return {
		kind: sorted.length ? 'casters' : 'none',
		casters: sorted,
		maxRoughness,
		dielectric: [...dielectric].sort(),
		admission,
	};
}

/**
 * Lat-long cells of the G4 sky field. Cells of 3.75 degrees keep the irradiance of level and upright
 * surfaces within half a percent per channel; 15 degree cells lost a tenth of the red of a horizon.
 */
export const SKY_FIELD_COLUMNS = 96;
export const SKY_FIELD_ROWS = 48;
type SkyGrid = Extract<ForwardSkyField, { kind: 'lat-long-grid' }>;
/** Samples a cell's mean takes along each axis: most across elevation, where the sky changes fast. */
const SKY_CELL_COLUMNS = 2;
const SKY_CELL_ROWS = 8;

/**
 * Encode the frozen D1 sky radiance map into the complete G4 `ForwardSkyField` contract: each cell
 * holds its mean radiance over solid angle. Cells follow `evaluateForwardSkyField`: theta =
 * acos(d.y) from +Y, phi = atan2(d.z, d.x). Returns null if any sample is non-finite or negative,
 * so an unencodable sky is never fabricated.
 */
export function forwardSkyFieldFromInput(sky: SkyInput): SkyGrid | null {
	const field = rehydrateSkyRadianceMap(sky.field);
	const rgb = new Array<number>(SKY_FIELD_COLUMNS * SKY_FIELD_ROWS * 3);
	const dPhi = (2 * Math.PI) / (SKY_FIELD_COLUMNS * SKY_CELL_COLUMNS);
	const phis = Array.from({ length: SKY_FIELD_COLUMNS * SKY_CELL_COLUMNS }, (_, i) => {
		const phi = (i + 0.5) * dPhi;
		return [Math.cos(phi), Math.sin(phi)] as const;
	});
	const count = SKY_CELL_ROWS * SKY_CELL_COLUMNS;
	for (let j = 0; j < SKY_FIELD_ROWS; j++) {
		// Even steps in cosine share the cell's solid angle evenly.
		const top = Math.cos((j * Math.PI) / SKY_FIELD_ROWS);
		const step = (Math.cos(((j + 1) * Math.PI) / SKY_FIELD_ROWS) - top) / SKY_CELL_ROWS;
		for (let i = 0; i < SKY_FIELD_COLUMNS; i++) {
			const sum: Rgb = [0, 0, 0];
			for (let k = 0; k < count; k++) {
				const y = top + (Math.floor(k / SKY_CELL_COLUMNS) + 0.5) * step;
				const r = Math.sqrt(Math.max(0, 1 - y * y));
				const [cos, sin] = phis[i * SKY_CELL_COLUMNS + (k % SKY_CELL_COLUMNS)]!;
				const sample = field.sample([r * cos, y, r * sin]) as readonly number[];
				for (let c = 0; c < 3; c++) {
					const value = sample[c] ?? 0;
					if (!Number.isFinite(value) || value < 0) return null;
					sum[c]! += value;
				}
			}
			for (let c = 0; c < 3; c++) rgb[(j * SKY_FIELD_COLUMNS + i) * 3 + c] = sum[c]! / count;
		}
	}
	return { kind: 'lat-long-grid', columns: SKY_FIELD_COLUMNS, rows: SKY_FIELD_ROWS, rgb };
}

/**
 * The sky and the ground it lights, as two sources. An edit of the sky's brightness leaves the ground
 * as it is, so each keeps light that one factor can change. The horizon is a line between two rows.
 */
function skyHalves(field: SkyGrid): ForwardSourceCandidate[] {
	const horizon = (field.rows / 2) * field.columns * 3;
	if (field.rgb.slice(horizon).every((value) => value === 0))
		return [{ kind: 'sky', sourceId: 'sky', field }];
	const half = (lower: boolean) => ({
		...field,
		rgb: field.rgb.map((value, i) => (i >= horizon === lower ? value : 0)),
	});
	return [
		{ kind: 'sky', sourceId: 'sky', field: half(false) },
		{ kind: 'sky', sourceId: 'sky-ground', field: half(true) },
	];
}

/** Forward candidates for every D1 source family, now including the sky field. */
export function causticSourceCandidates(sources: DiffuseSources): {
	readonly candidates: ForwardSourceCandidate[];
	readonly untransported: string[];
} {
	const candidates: ForwardSourceCandidate[] = [];
	const untransported: string[] = [];
	for (const light of sources.lights) {
		if (light.kind === 'distant')
			candidates.push({
				kind: 'distant',
				sourceId: light.key,
				cone: { kind: 'cone', direction: light.direction, angularRadius: DISTANT_ANGULAR_RADIUS },
				irradiance: [...light.irradiance] as Rgb,
				cloud: Boolean(
					sources.sky?.field.weather?.bodies.some(
						(b) =>
							b.direction[0] * light.direction[0] +
								b.direction[1] * light.direction[1] +
								b.direction[2] * light.direction[2] >
							0.999999,
					),
				),
			});
		else if (light.kind === 'point') candidates.push({ kind: 'point', sourceId: light.key, light });
		else
			candidates.push({
				kind: 'rect',
				sourceId: light.key,
				emitter: light.emitter,
				radiance: [...light.radiance] as Rgb,
				shadow: light.shadow,
			});
	}
	if (sources.sky) {
		const field = forwardSkyFieldFromInput(sources.sky);
		if (field) candidates.push(...skyHalves(field));
		else untransported.push('sky');
	}
	return { candidates, untransported };
}

type Rect = [number, number, number, number];

/**
 * The exact union of half-open leaf rectangles as fewer rectangles: runs that
 * share a row and abut exactly (`uMax === uMin`, as subdivision computes both
 * from one formula) merge, then equal-width runs that abut in `v` merge. The
 * covered set is unchanged, so the resolver admits exactly the same hits; the
 * resolver descriptor, and every plan and coordinate key built on it, stays
 * small at fine receiver resolution.
 */
export function mergeRects(rects: readonly Rect[]): Rect[] {
	const byRow = new Map<string, Rect[]>();
	for (const r of rects) {
		const key = `${r[2]}|${r[3]}`;
		const row = byRow.get(key);
		if (row) row.push([...r] as Rect);
		else byRow.set(key, [[...r] as Rect]);
	}
	const runs: Rect[] = [];
	for (const row of byRow.values()) {
		row.sort((a, b) => a[0] - b[0]);
		let current = row[0]!;
		for (let i = 1; i < row.length; i++) {
			const next = row[i]!;
			if (next[0] === current[1]) current = [current[0], next[1], current[2], current[3]];
			else {
				runs.push(current);
				current = next;
			}
		}
		runs.push(current);
	}
	const byColumn = new Map<string, Rect[]>();
	for (const r of runs) {
		const key = `${r[0]}|${r[1]}`;
		const column = byColumn.get(key);
		if (column) column.push(r);
		else byColumn.set(key, [r]);
	}
	const merged: Rect[] = [];
	for (const column of byColumn.values()) {
		column.sort((a, b) => a[2] - b[2]);
		let current = column[0]!;
		for (let i = 1; i < column.length; i++) {
			const next = column[i]!;
			if (next[2] === current[3]) current = [current[0], current[1], current[2], next[3]];
			else {
				merged.push(current);
				current = next;
			}
		}
		merged.push(current);
	}
	return merged.sort((a, b) => a[2] - b[2] || a[0] - b[0]);
}

export function buildProducerSnapshot(
	scene: OpticalScene,
	epoch: Epoch,
	revision: string,
	lanes: CausticLanes,
): AcceptedSnapshot {
	// What is there keeps its name in a World that comes back; the epoch and the session do not.
	const key = worldKeyOf(scene);
	const participants = [...scene.occurrences.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([path, occurrence]) => ({
			path,
			meshRevision: occurrence.record.mesh,
			matrix: [...occurrence.record.world],
			parity: occurrence.parity,
			coverageDigest: `v1-cov:${key}`,
			descriptorKey: `v1-desc:${occurrence.record.mesh}`,
		}));
	return createAcceptedSnapshot({
		identityVersion: 1,
		epoch,
		acceptedRevision: { projectId: epoch.project, revisionId: revision },
		session: { id: 'optical-scene-worker', epoch: epoch.acceptance },
		pins: [{ key: 'v1-scene', expectedDigest: `v1:${key}`, actualDigest: `v1:${key}` }],
		contentDigests: [{ key: 'v1-scene', digest: `v1:${key}` }],
		units: fieldUnits(lanes.units),
		participants,
		coverage: {
			revision: `v1-cov:${key}`,
			contactRevision: `v1-contact:${key}`,
			complete: true,
			errors: [],
		},
	} as unknown as AcceptedSnapshot);
}

export type PilotPlanIdentity = {
	readonly measurementEpoch: string;
	readonly designEpoch: string;
	readonly proposalEpoch: string;
	readonly randomizationIds: readonly string[];
};

export function planForSource(
	lanes: CausticLanes,
	snapshotKey: string,
	source: ForwardTransportContext['source'],
	recipe: ReturnType<typeof deriveForwardProducerRecipe>,
	design: { readonly replicates: number; readonly rootsPerReplicate: number },
	designEpoch: string,
	launchGuide?: LaunchGuide,
	identity?: PilotPlanIdentity,
): SamplingPlan {
	return planFor(lanes, snapshotKey, source, recipe, design, designEpoch, launchGuide, identity);
}

export type Ws6PilotRole = 'discovery' | 'split-a' | 'split-b' | 'training' | 'validation';

/**
 * Independent pilot sampling plan. Pilot roles, epochs and randomization ids
 * are disjoint from production estimation plans and are never committed to
 * the production raw-measure store.
 */
export function planPilotForSource(
	lanes: CausticLanes,
	snapshotKey: string,
	source: ForwardTransportContext['source'],
	recipe: ReturnType<typeof deriveForwardProducerRecipe>,
	design: { readonly replicates: number; readonly rootsPerReplicate: number },
	designEpoch: string,
	role: Ws6PilotRole,
	launchGuide?: LaunchGuide,
	identity?: PilotPlanIdentity,
): SamplingPlan {
	if (identity && identity.randomizationIds.length !== design.replicates)
		throw new Error('Pilot plan identity replicate count mismatch.');
	const pilotEpoch = identity?.designEpoch ?? `${designEpoch}:pilot:${role}:${source.sourceId}`;
	const replicates = Array.from({ length: design.replicates }, (_, i) => ({
		replicateId: `r${i}`,
		randomizationId: identity
			? identity.randomizationIds[i]!
			: `${pilotEpoch}:${source.sourceId}:r${i}`,
	}));
	return createSamplingPlan({
		identityVersion: 1,
		recipeVersion: 1,
		dimensionMapVersion: 1,
		branchMapVersion: 1,
		snapshotKey,
		measurementEpoch: identity?.measurementEpoch ?? `pilot-measure:${pilotEpoch}`,
		sourceId: source.sourceId,
		units: lanes.units,
		...(lanes.spectralSampling ? { spectralSampling: lanes.spectralSampling } : {}),
		baseGain: source.storedGain,
		shapeKey: `${source.kind}:${source.sourceId}`,
		spectrumKey: lanes.spectrumKey,
		mediumKey: 'air',
		physicalRecipeKey: recipe.physicalRecipeKey,
		samplingRecipeKey: recipe.samplingRecipeKey,
		pdfFamily: recipe.pdfFamily,
		proposalEpoch: identity?.proposalEpoch ?? `pilot-proposal:${pilotEpoch}`,
		proposalKeys: [recipe.proposalKey],
		proposalOrigin: launchGuide
			? proposalOriginFromLaunchGuide(launchGuide)
			: { kind: 'analytic-fixed' },
		designKind: 'per-source-complete',
		purpose: role,
		designEpoch: pilotEpoch,
		replicates,
		plannedIntervals: replicates.map((r) => ({
			replicateId: r.replicateId,
			sequenceId: `seq-${r.replicateId}`,
			firstOrdinal: 0,
			count: design.rootsPerReplicate,
			samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
		})),
	});
}

function planFor(
	lanes: CausticLanes,
	snapshotKey: string,
	source: ForwardTransportContext['source'],
	recipe: ReturnType<typeof deriveForwardProducerRecipe>,
	design: { readonly replicates: number; readonly rootsPerReplicate: number },
	designEpoch: string,
	launchGuide?: LaunchGuide,
	identity?: PilotPlanIdentity,
): SamplingPlan {
	if (identity && identity.randomizationIds.length !== design.replicates)
		throw new Error('Pilot plan identity replicate count mismatch.');
	const effectiveDesignEpoch = identity?.designEpoch ?? designEpoch;
	const replicates = Array.from({ length: design.replicates }, (_, i) => ({
		replicateId: `r${i}`,
		randomizationId: identity
			? identity.randomizationIds[i]!
			: `${effectiveDesignEpoch}:${source.sourceId}:r${i}`,
	}));
	return createSamplingPlan({
		identityVersion: 1,
		recipeVersion: 1,
		dimensionMapVersion: 1,
		branchMapVersion: 1,
		snapshotKey,
		measurementEpoch: identity?.measurementEpoch ?? `measure:${effectiveDesignEpoch}`,
		sourceId: source.sourceId,
		units: lanes.units,
		...(lanes.spectralSampling ? { spectralSampling: lanes.spectralSampling } : {}),
		baseGain: source.storedGain,
		shapeKey: `${source.kind}:${source.sourceId}`,
		spectrumKey: lanes.spectrumKey,
		mediumKey: 'air',
		physicalRecipeKey: recipe.physicalRecipeKey,
		samplingRecipeKey: recipe.samplingRecipeKey,
		pdfFamily: recipe.pdfFamily,
		proposalEpoch: identity?.proposalEpoch ?? `proposal:${effectiveDesignEpoch}`,
		proposalKeys: [recipe.proposalKey],
		proposalOrigin: launchGuide
			? proposalOriginFromLaunchGuide(launchGuide)
			: { kind: 'analytic-fixed' },
		designKind: 'per-source-complete',
		purpose: 'estimation',
		designEpoch: effectiveDesignEpoch,
		replicates,
		plannedIntervals: replicates.map((r) => ({
			replicateId: r.replicateId,
			sequenceId: `seq-${r.replicateId}`,
			firstOrdinal: 0,
			count: design.rootsPerReplicate,
			samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
		})),
	});
}

/**
 * Legacy U2 estimator-disagreement threshold. The producer no longer selects
 * between dual estimators; `ws6-neumann-1` refuses on failed physical laws or
 * solver checks. Kept exported for historical qualification readers.
 */
export const U2_L1_BOUND = 0.08;

export type ProducerGuideRecipe = {
	readonly source: ForwardTransportContext['source'];
	readonly recipe: ReturnType<typeof deriveForwardProducerRecipe>;
	readonly launchGuide: LaunchGuide | undefined;
	readonly pathBudget: PathBudget | undefined;
};

/** Metres, per metre from the origin, below which a caster has no thickness. */
const FLAT_M = 1e-9;

/**
 * One box per admitted caster occurrence (dielectric by path, specular by drawable), in the order
 * of the paths. Refused casters have none. Flat casters keep one positive-area face pair.
 */
export function producerCasterBoxes(
	scene: OpticalScene,
	admission: readonly CausticCasterAdmission[],
): LaunchBoxGeometry[] {
	const dielectricByPath = new Map<string, string>();
	const specular = new Set<string>();
	for (const entry of admission) {
		if (!entry.admitted) continue;
		if (entry.kind === 'specular') specular.add(entry.caster);
		else if (entry.occurrencePath) dielectricByPath.set(entry.occurrencePath, entry.caster);
	}
	const boxes: LaunchBoxGeometry[] = [];
	const entries = [...scene.occurrences.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	for (const [path, occurrence] of entries) {
		const drawable = occurrence.materials.find(
			(material) =>
				material?.surface.kind === 'opaque' &&
				material.drawableId !== undefined &&
				specular.has(material.drawableId),
		)?.drawableId;
		const caster = dielectricByPath.get(path) ?? drawable;
		const bounds = occurrence.bounds;
		if (caster === undefined || !bounds || bounds.isEmpty()) continue;
		const min: [number, number, number] = [bounds.min.x, bounds.min.y, bounds.min.z];
		const max: [number, number, number] = [bounds.max.x, bounds.max.y, bounds.max.z];
		if (![...min, ...max].every(Number.isFinite)) continue;
		let positiveAxes = 0;
		for (let axis = 0; axis < 3; axis++) {
			// Turning a flat mirror leaves it a thickness of rounding. No path can aim at such an edge.
			const rounding = FLAT_M * Math.max(1, Math.abs(min[axis]!), Math.abs(max[axis]!));
			if (max[axis]! - min[axis]! <= rounding) max[axis] = min[axis]!;
			else positiveAxes += 1;
		}
		if (positiveAxes < 2) continue;
		boxes.push({ targetId: `${caster}:${path}`, occurrencePath: path, min, max });
	}
	return boxes;
}

/** Metres that an opening is taken to reach on either side of its pane. */
const OPENING_REACH_M = 0.15;

/**
 * The boxes with every pane's as deep as the opening it stands in. Light from outside meets the sides
 * of an opening and is reflected in through the pane. Where nothing aims there, such paths are left
 * to the few roots that start anywhere, and each of them weighs too much.
 */
function withOpenings(
	scene: OpticalScene,
	boxes: readonly LaunchBoxGeometry[],
	within: { readonly min: Vec3; readonly max: Vec3 },
): LaunchBoxGeometry[] {
	return boxes.map((box) => {
		const { materials } = scene.occurrences.get(box.occurrencePath)!;
		if (!materials.some((material) => material?.surface.kind === 'thin-sheet')) return box;
		const depth = ([0, 1, 2] as const).map((axis) => box.max[axis] - box.min[axis]);
		const axis = depth.indexOf(Math.min(...depth));
		const min = [...box.min] as [number, number, number];
		const max = [...box.max] as [number, number, number];
		min[axis] = Math.min(min[axis]!, Math.max(within.min[axis]!, min[axis]! - OPENING_REACH_M));
		max[axis] = Math.max(max[axis]!, Math.min(within.max[axis]!, max[axis]! + OPENING_REACH_M));
		return { ...box, min, max };
	});
}

/** Analytic geometry launch guide over the WS1-admitted casters. */
export function createProducerLaunchGuide(input: {
	readonly scene: OpticalScene;
	readonly admission: readonly CausticCasterAdmission[];
	readonly supportKey: string;
	/** For light from outside: what a box may reach to when it takes in the opening of a pane. */
	readonly openingsWithin?: { readonly min: Vec3; readonly max: Vec3 };
}): LaunchGuide | null {
	const casters = producerCasterBoxes(input.scene, input.admission);
	const boxes = input.openingsWithin
		? withOpenings(input.scene, casters, input.openingsWithin)
		: casters;
	if (boxes.length === 0) return null;
	const guide = createGeometryLaunchGuide({ supportKey: input.supportKey, boxes });
	return guide.ok ? guide.value : null;
}

export function ws6LaneFailureLabel(reason: string): string {
	if (
		reason === 'negative-physical-sum' ||
		reason === 'negative-physical-total' ||
		reason === 'positivity-violation' ||
		reason === 'mass-conservation-violation' ||
		reason === 'missing-required-stratum-roots' ||
		reason === 'nonfinite-extensive-sum' ||
		reason === 'dimension-mismatch'
	)
		return 'failed-physical-law';
	return 'invalid-solver';
}

/**
 * WS6 `ws6-neumann-1` production reconstruction over the committed raw field.
 * One pooled immutable operator serves every source/channel lane; solver,
 * positivity and mass failures refuse instead of falling back to identity.
 */
export type Ws6FieldInput = {
	readonly mesh: ReceiverMesh;
	readonly raw: import('./receiver-reconstruction').RawReceiverField;
	readonly committedBySource: Readonly<Record<string, readonly number[]>>;
	readonly sourceIds: readonly string[];
	/** Sources whose light has no fine detail; see `WS6_BROAD_RADIUS_SCALE`. */
	readonly broadSources?: ReadonlySet<string>;
	/** What `ws6FieldOperatorSteps` returned, when the caller already ran it. */
	readonly operators?: Ws6FieldOperators;
	/** Light that receivers gathered, by source, with its cells in the operator's order. */
	readonly gathered?: ReadonlyMap<string, GatheredField>;
	/** Mean extensive flux per leaf `[cell * dim + ch]` from the conditional planar integrator. */
	readonly planar?: ReadonlyMap<string, Float64Array>;
	/** Mean extensive flux per leaf + total roots + replicate sums from GPU-resident 64-bit integer photon accumulation. */
	readonly resident?: ReadonlyMap<
		string,
		Pick<
			import('./solve-help').ResidentPhotonSourceResult,
			'meanExtensive' | 'totalRoots' | 'replicateSums'
		>
	>;
	/** What that light crossed on its way. */
	readonly gatheredAir?: DaylightAir;
	readonly helpers?: () => readonly LaneHelper[];
	/** Light of surfaces that an edit left as they were. */
	readonly kept?: KeptLanes | undefined;
};

export type Ws6FieldResult =
	| {
			readonly ok: true;
			readonly field: ReconstructedReceiverField;
			readonly report: CausticReconstructionReport;
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly label: string;
	  };

/** One operator per source: every moment of that source's light is reconstructed with it. */
export type Ws6FieldOperators = {
	/** Of the sources with the fewest roots. */
	readonly base: Ws6NeumannOperator;
	readonly broad: Ws6NeumannOperator | null;
	readonly minimumCumulativeRoots: number;
	/** Of the sources with more roots than the fewest: narrower, by their own counts. */
	readonly bySource?: ReadonlyMap<string, Ws6NeumannOperator>;
};

export const ws6OperatorOf = (
	{ base, broad, bySource }: Pick<Ws6FieldOperators, 'base' | 'broad' | 'bySource'>,
	broadSources: ReadonlySet<string> | undefined,
	sourceId: string,
): Ws6NeumannOperator =>
	bySource?.get(sourceId) ?? (broad && broadSources?.has(sourceId) ? broad : base);

/** What a report says of the operators themselves. */
export function* ws6OperatorReportSteps({
	base,
	broad,
	bySource,
	minimumCumulativeRoots,
}: Ws6FieldOperators) {
	const all = [base, ...(broad ? [broad] : []), ...new Set(bySource?.values())];
	return {
		selected: 'ws6-neumann-1' as const,
		recipe: 'ws6-neumann-1' as const,
		reason: 'ws6-neumann-1' as const,
		operatorKey: all.map((o) => o.operatorKey).join('|'),
		bandwidthKey: `ws6-bandwidth:${yield* digest128Steps(all.map((o) => o.bandwidthKey).join('|'))}`,
		steps: 4 as const,
		minimumCumulativeRoots,
	};
}

/** The operators that the light fields of a mesh are reconstructed with. */
export function* ws6FieldOperatorSteps(
	input: Pick<Ws6FieldInput, 'mesh' | 'committedBySource' | 'sourceIds' | 'broadSources'> & {
		readonly topologies?: Ws6KeptTopologies;
	},
): Generator<
	void,
	| { readonly ok: true; readonly operators: Ws6FieldOperators }
	| { readonly ok: false; readonly reason: string; readonly message: string },
	void
> {
	const sourceIds = [...input.sourceIds].sort();
	const minRoots = resolveWs6MinimumCumulativeRoots(
		sourceIds.map((sourceId) => ({
			stratumId: sourceId,
			replicateRoots: input.committedBySource[sourceId] ?? [],
			required: true,
		})),
	);
	if (!minRoots.ok) return minRoots;
	const { minimumCumulativeRoots } = minRoots;
	const shared = {
		mesh: input.mesh,
		minimumCumulativeRoots,
		topologyRevision: input.mesh.partitionGeneration,
		laneOrdering: sourceIds,
		...(input.topologies ? { kept: input.topologies } : {}),
	};
	const base = yield* ws6NeumannOperatorFromMeshSteps(shared);
	if (!base.ok) return base;
	let broad: Ws6NeumannOperator | null = null;
	if (sourceIds.some((sourceId) => input.broadSources?.has(sourceId))) {
		broad = yield* widerWs6OperatorSteps(base.operator, WS6_BROAD_RADIUS_SCALE);
	}
	// A source with more roots is smoothed by its own count, over the same topology.
	const bySource = new Map<string, Ws6NeumannOperator>();
	const narrower = new Map<string, Ws6NeumannOperator>();
	for (const sourceId of sourceIds) {
		const own = resolveWs6MinimumCumulativeRoots([
			{ stratumId: sourceId, replicateRoots: input.committedBySource[sourceId]!, required: true },
		]);
		if (!own.ok) return own;
		if (own.minimumCumulativeRoots === minimumCumulativeRoots) continue;
		const wide = input.broadSources?.has(sourceId) === true;
		const key = `${own.minimumCumulativeRoots}|${wide}`;
		let operator = narrower.get(key);
		if (!operator) {
			const built = yield* ws6NeumannOperatorFromMeshSteps({
				...shared,
				minimumCumulativeRoots: own.minimumCumulativeRoots,
			});
			if (!built.ok) return built;
			operator = wide
				? yield* widerWs6OperatorSteps(built.operator, WS6_BROAD_RADIUS_SCALE)
				: built.operator;
			narrower.set(key, operator);
		}
		bySource.set(sourceId, operator);
	}
	return {
		ok: true,
		operators: {
			base: base.operator,
			broad,
			minimumCumulativeRoots,
			...(bySource.size ? { bySource } : {}),
		},
	};
}

export function buildWs6ReconstructedField(input: Ws6FieldInput): Ws6FieldResult {
	return drainSteps(ws6ReconstructedFieldSteps(input));
}

/** The same reconstruction, paused around the operator build and every lane. */
export function* ws6ReconstructedFieldSteps(
	input: Ws6FieldInput,
): Generator<void, Ws6FieldResult, void> {
	const fail = (reason: string, message: string, label = ws6LaneFailureLabel(reason)) => ({
		ok: false as const,
		reason,
		message,
		label,
	});
	const sourceIds = [...input.sourceIds].sort();
	if (sourceIds.length === 0)
		return fail('no-sources', 'WS6 reconstruction requires at least one source.');
	const created = input.operators
		? { ok: true as const, operators: input.operators }
		: yield* ws6FieldOperatorSteps(input);
	if (!created.ok) return fail(created.reason, created.message, 'failed-physical-law');
	const { operators } = created;
	const operator = operators.base;
	yield;
	const raw = input.raw;
	const dimension = raw.dimension;
	const leafById = new Map(
		input.mesh.cells.filter((cell) => cell.isLeaf).map((cell) => [cell.cellId, cell] as const),
	);
	yield;
	const cellIds = operator.cellIds;
	const cellCount = cellIds.length;
	const allResident =
		input.resident !== undefined &&
		sourceIds.length > 0 &&
		sourceIds.every((id) => input.resident!.has(id));
	for (let i = 0; i < cellCount; i++) {
		if (i % 8192 === 8191) yield;
		const cellId = cellIds[i]!;
		if (!leafById.has(cellId) || (!allResident && !raw.cells[cellId]))
			return fail(
				'raw-field-missing-cell',
				`WS6 reconstruction is missing receiver cell ${cellId}.`,
				'failed-physical-law',
			);
	}
	let laneCount = 0;
	let iterations = 0;
	let maxRelativeResidualInf = 0;
	let massDrift = 0;
	const sourceReports: Record<string, ReconstructedReceiverField['sources'][string]> = {};
	const packedSources: PackedSource[] = [];
	const daylight: FieldDaylight['sources'][number][] = [];
	let maxCollapsedFraction = 0;
	let maxInheritedCountFraction = 0;
	/** One channel of a source: all its light, or the share that eye paths sample. */
	type FieldLane = {
		readonly sourceId: string;
		readonly channel: number;
		readonly into: Float64Array;
		readonly fluxAt: (cellId: string, row: number) => number;
		readonly shown: boolean;
	};
	const lanes: FieldLane[] = [];
	const valuesBySource = new Map<string, Float64Array>();
	for (const sourceId of sourceIds) {
		const resEntry = input.resident?.get(sourceId);
		const rawSource = raw.sources[sourceId];
		if (!resEntry && !rawSource)
			return fail(
				'raw-field-missing-source',
				`WS6 reconstruction is missing source ${sourceId}.`,
				'failed-physical-law',
			);
		const roots = resEntry ? resEntry.totalRoots : rawSource!.roots;
		const received = input.gathered?.get(sourceId);
		const gathered = received?.density;
		if (gathered && gathered.length !== cellCount * dimension)
			return fail('dimension-mismatch', `Gathered light of ${sourceId} is on another mesh.`);
		const planarFlux = input.planar?.get(sourceId);
		if (planarFlux && planarFlux.length !== cellCount * dimension)
			return fail('dimension-mismatch', `Planar light of ${sourceId} is on another mesh.`);
		if (resEntry && resEntry.meanExtensive.length !== cellCount * dimension)
			return fail('dimension-mismatch', `Resident photon light of ${sourceId} is on another mesh.`);
		if (!resEntry) {
			for (let i = 0; i < cellCount; i++) {
				if (i % 8192 === 8191) yield;
				if (raw.cells[cellIds[i]!]?.perSource[sourceId]?.fluxBase.length !== dimension)
					return fail(
						'raw-field-missing-source-cell',
						`WS6 reconstruction is missing ${sourceId} flux for cell ${cellIds[i]}.`,
						'failed-physical-law',
					);
			}
		}
		const fluxOf = (light: Float64Array, cellId: string, k: number) =>
			light[k]! * leafById.get(cellId)!.coveredAreaM2 * roots;
		const add = (shown: boolean, fluxAt: (channel: number) => FieldLane['fluxAt']) => {
			const into = new Float64Array(cellCount * dimension);
			for (let channel = 0; channel < dimension; channel++)
				lanes.push({ sourceId, channel, into, shown, fluxAt: fluxAt(channel) });
			return into;
		};
		valuesBySource.set(
			sourceId,
			add(
				false,
				(channel) => (cellId, row) =>
					(resEntry
						? resEntry.meanExtensive[row * dimension + channel]! * roots
						: raw.cells[cellId]!.perSource[sourceId]!.fluxBase[channel]!) +
					(gathered ? fluxOf(gathered, cellId, row * dimension + channel) : 0) +
					(planarFlux ? planarFlux[row * dimension + channel]! * roots : 0),
			),
		);
		if (received?.shown && received.direct && isSampledWhereSeen(received.source)) {
			// The operator is linear, so this is the share of the light that eye paths sample.
			const { direct, source, shown } = received;
			const irradiance = add(
				true,
				(channel) => (cellId, row) => fluxOf(direct, cellId, row * dimension + channel),
			);
			daylight.push({ source, irradiance, shown });
		}
	}
	const solved: Ws6LaneReconstructionResult[] = [];
	yield* reconstructLanesSteps({
		count: lanes.length,
		operatorOf: (k) => ws6OperatorOf(operators, input.broadSources, lanes[k]!.sourceId),
		laneOf(k) {
			const { sourceId, channel, fluxAt, shown } = lanes[k]!;
			const extensiveSums = new Float64Array(cellIds.length);
			for (let i = 0; i < cellIds.length; i++) extensiveSums[i] = fluxAt(cellIds[i]!, i);
			return {
				laneId: `${sourceId}:${shown ? 'gathered:' : ''}c${channel}`,
				extensiveSums,
				committedRoots: input.resident?.get(sourceId)?.totalRoots ?? raw.sources[sourceId]!.roots,
				nonnegative: raw.channelSignedness[channel] !== true,
			};
		},
		helpers: input.helpers,
		keep: input.kept && {
			kept: input.kept,
			group: 'field',
			slotOf: (k) => `field:${lanes[k]!.sourceId}:${lanes[k]!.shown}:${lanes[k]!.channel}`,
		},
		finish(k, lane) {
			const { into, channel } = lanes[k]!;
			solved[k] = lane;
			if (lane.ok)
				for (let i = 0; i < cellCount; i++) into[i * dimension + channel] = lane.values[i]!;
		},
	});
	for (const [k, lane] of solved.entries()) {
		const { sourceId, channel, shown } = lanes[k]!;
		if (!lane.ok)
			return fail(
				lane.reason ?? 'lane-solve-failed',
				`WS6 reconstruction failed for ${sourceId} channel ${channel}: ${lane.reason ?? 'unknown'}.`,
			);
		if (shown) continue;
		laneCount += 1;
		iterations += lane.iterations;
		maxRelativeResidualInf = Math.max(maxRelativeResidualInf, lane.maxRelativeResidualInf);
		const relativeDrift =
			Math.abs(lane.massAfter - lane.massBefore) / Math.max(1e-30, Math.abs(lane.massBefore));
		if (!Number.isFinite(relativeDrift))
			return fail('nonfinite-mass-drift', `WS6 mass drift is non-finite for ${sourceId}.`);
		massDrift = Math.max(massDrift, relativeDrift);
	}
	for (const sourceId of sourceIds) {
		const resEntry = input.resident?.get(sourceId);
		const rawSource = raw.sources[sourceId];
		const sourceBaseGain = resEntry ? 1 : rawSource!.baseGain;
		const sourceRoots = resEntry ? resEntry.totalRoots : rawSource!.roots;
		const values = valuesBySource.get(sourceId)!;
		const own = ws6OperatorOf(operators, input.broadSources, sourceId);
		const radii = Float64Array.from(own.radiiM);
		const radiusByCell = packedRadii(cellIds, radii);
		const gainRes = resolveGain(1, sourceBaseGain);
		if (!gainRes.ok)
			return fail(
				'invalid-gain',
				`WS6 reconstruction has no valid gain for ${sourceId}.`,
				'failed-physical-law',
			);
		const gainFactor = gainRes.value.factor;
		const gathered = input.gathered?.get(sourceId)?.density;
		const planarFlux = input.planar?.get(sourceId);
		/** Raw density of a cell: what photons, planar cohorts, and receivers brought. */
		const densityOf = (row: number, channel: number): number => {
			const area = Math.max(1e-30, leafById.get(cellIds[row]!)!.coveredAreaM2);
			return (
				(resEntry
					? resEntry.meanExtensive[row * dimension + channel]! / area
					: raw.cells[cellIds[row]!]!.perSource[sourceId]!.densityBase[channel]!) +
				(gathered ? gathered[row * dimension + channel]! : 0) +
				(planarFlux ? planarFlux[row * dimension + channel]! / area : 0)
			);
		};
		const totalFluxBase = new Array<number>(dimension).fill(0);
		const totalFluxReconstructed = new Array<number>(dimension).fill(0);
		const totalFluxAbsBase = new Array<number>(dimension).fill(0);
		for (let i = 0; i < cellCount; i++) {
			if (i % 256 === 0) yield;
			const cellId = cellIds[i]!;
			const leaf = leafById.get(cellId)!;
			const rawEntry = resEntry ? null : raw.cells[cellId]!.perSource[sourceId]!;
			const light = values.subarray(i * dimension, (i + 1) * dimension);
			if (!light.every(Number.isFinite))
				return fail(
					'nonfinite-iterate',
					`WS6 reconstruction produced a non-finite value for ${cellId}.`,
					'invalid-solver',
				);
			const collapsedFraction = rawEntry?.collapsedFraction ?? 0;
			const inheritedCountFraction =
				rawEntry && rawEntry.roots > 0 ? (rawEntry.inheritedCount ?? 0) / rawEntry.roots : 0;
			maxCollapsedFraction = Math.max(maxCollapsedFraction, collapsedFraction);
			maxInheritedCountFraction = Math.max(maxInheritedCountFraction, inheritedCountFraction);
			for (let channel = 0; channel < dimension; channel++) {
				totalFluxBase[channel] =
					totalFluxBase[channel]! + leaf.coveredAreaM2 * densityOf(i, channel);
				totalFluxReconstructed[channel] =
					totalFluxReconstructed[channel]! + leaf.coveredAreaM2 * light[channel]!;
				totalFluxAbsBase[channel] =
					totalFluxAbsBase[channel]! + leaf.coveredAreaM2 * Math.abs(densityOf(i, channel));
			}
		}
		yield;
		const rawAt = (row: number) =>
			resEntry ? null : raw.cells[cellIds[row]!]!.perSource[sourceId]!;
		packedSources.push({
			sourceId,
			roots: sourceRoots,
			gainFactor,
			values,
			densities: sparseRows(cellCount, dimension, densityOf),
			radii,
			collapsed: sparseRows(cellCount, 1, (row) => rawAt(row)?.collapsedFraction ?? 0),
			inherited: sparseRows(cellCount, 1, (row) => {
				const entry = rawAt(row);
				return entry && entry.roots > 0 ? (entry.inheritedCount ?? 0) / entry.roots : 0;
			}),
		});
		const conservationRelativeError = totalFluxBase.map((baseValue, channel) => {
			const scale = Math.max(1e-30, Math.abs(baseValue), totalFluxAbsBase[channel]!);
			return Math.abs(totalFluxReconstructed[channel]! - baseValue) / scale;
		});
		if (!conservationRelativeError.every(Number.isFinite))
			return fail('numerical-overflow', `WS6 conservation accounting overflowed for ${sourceId}.`);
		sourceReports[sourceId] = {
			baseGain: sourceBaseGain,
			roots: sourceRoots,
			gainFactor,
			totalFluxBase: Object.freeze(totalFluxBase),
			totalFluxReconstructed: Object.freeze(totalFluxReconstructed),
			conservationRelativeError: Object.freeze(conservationRelativeError),
			bandwidthRadiusMByCell: radiusByCell,
		};
	}
	const combined = new Float64Array(cellCount * dimension);
	const effectiveMethodBySource: Record<string, string> = {};
	const negativeThresholdScale = { max: 0 };
	for (const sourceId of sourceIds) effectiveMethodBySource[sourceId] = 'ws6-neumann-1';
	for (const source of packedSources) {
		yield;
		for (let k = 0; k < combined.length; k++) {
			combined[k]! += source.gainFactor * source.values[k]!;
			negativeThresholdScale.max = Math.max(negativeThresholdScale.max, Math.abs(combined[k]!));
		}
	}
	const cells = packedCells({
		cellIds,
		dimension,
		areas: Float64Array.from(cellIds, (cellId) => leafById.get(cellId)!.coveredAreaM2),
		combined,
		sources: packedSources,
	});
	yield;
	const negativeThreshold = 1e-9 * Math.max(1, negativeThresholdScale.max);
	let minPhysicalValue = Number.POSITIVE_INFINITY;
	let hasNegativePublishedTotal = false;
	for (let k = 0; k < combined.length; k++) {
		if (raw.channelSignedness[k % dimension] === true) continue;
		minPhysicalValue = Math.min(minPhysicalValue, combined[k]!);
		if (combined[k]! < -negativeThreshold) hasNegativePublishedTotal = true;
	}
	if (hasNegativePublishedTotal)
		return fail(
			'negative-physical-value',
			'WS6 reconstructed field has a negative nonnegative physical channel.',
			'failed-physical-law',
		);
	yield;
	const field: ReconstructedReceiverField = Object.freeze({
		contract: 'g4-reconstructed-receiver-field/v1' as const,
		status: raw.status,
		method: 'neumann-diffusion' as const,
		effectiveMethodBySource: Object.freeze(effectiveMethodBySource),
		basisKey: raw.basisKey,
		dimension,
		channelSignedness: Object.freeze([...raw.channelSignedness]),
		channelUnits: Object.freeze([...raw.channelUnits]),
		cellIds,
		cells,
		sources: Object.freeze(sourceReports),
		collapsedHistoryFraction: maxCollapsedFraction,
		omittedMassBound: raw.omittedMassBound,
		diagnostics: Object.freeze({
			operatorFallbackSources: Object.freeze([]),
			maxResidual: maxRelativeResidualInf,
			minPhysicalValue: Number.isFinite(minPhysicalValue) ? minPhysicalValue : 0,
			negativePhysicalThreshold: negativeThreshold,
			hasNegativePublishedTotal,
			maxInheritedCountFraction,
		}),
		...(daylight.length > 0 ? { daylight: { sources: daylight, ...input.gatheredAir } } : {}),
	});
	yield;
	const leafAreasM2 = new Map<string, number>();
	for (const [id, leaf] of leafById) leafAreasM2.set(id, leaf.coveredAreaM2);
	const scaling = yield* verifyReconstructedFieldScalingSteps(raw, field, {
		gatheredDensity: (sourceId, row, channel) => {
			const area = Math.max(1e-30, leafById.get(cellIds[row]!)!.coveredAreaM2);
			return (
				(input.gathered?.get(sourceId)?.density[row * dimension + channel] ?? 0) +
				(input.planar?.get(sourceId)?.[row * dimension + channel] ?? 0) / area
			);
		},
		...(input.resident && input.resident.size > 0 ? { resident: input.resident, leafAreasM2 } : {}),
	});
	if (!scaling.ok)
		return fail(
			'raw-field-scaling-mismatch',
			`WS6 reconstructed field violates scaling: ${scaling.issues[0] ?? 'unknown'}.`,
			'failed-physical-law',
		);
	const made = yield* ws6OperatorReportSteps(operators);
	return {
		ok: true,
		field,
		report: {
			...made,
			laneCount,
			iterations,
			maxRelativeResidualInf,
			massDrift,
		},
	};
}

/**
 * Run one production caustic update through the shared production kernel
 * (`ws6-caustic-continuation.ts`). `stopped()` is the token: it is polled
 * between every bounded unit of work, and every reservation, store and
 * resident is released on every exit.
 */
export async function produceCaustic(
	scene: OpticalScene,
	d1: CausticD1Host,
	id: number,
	epoch: Epoch,
	job: CausticJob,
	stopped: () => boolean,
	observers: CausticProducerObservers = {},
): Promise<CausticOutcome> {
	return runDirectCausticProduction({ scene, d1, id, epoch, job, stopped, observers });
}
export function hashKey(value: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193);
	return (h >>> 0).toString(36);
}

/**
 * WS5/C27 progressive root doubling schedule (default starting share 12.5%):
 * returns ascending `rootsPerReplicate` stages ending at `targetRoots`.
 */
export function progressiveRootStages(
	targetRoots: number,
	firstShare = OPTICAL_FLOOR_POLICY.firstGenerationRootShare,
): number[] {
	const safeTarget = Math.max(1, Math.round(targetRoots));
	const minRoots = Math.min(safeTarget, Math.max(32, Math.round(safeTarget * firstShare)));
	const stages: number[] = [];
	let current = minRoots;
	while (current < safeTarget) {
		stages.push(current);
		current = Math.min(safeTarget, current * 2);
	}
	stages.push(safeTarget);
	return stages;
}

export type ProgressiveCausticStage = {
	readonly stageIndex: number;
	readonly stageCount: number;
	readonly rootsPerReplicate: number;
	readonly purpose: 'first-valid' | 'refinement';
	readonly isRefining: boolean;
	readonly outcome: CausticOutcome;
};

/**
 * WS5/C27 progressive first-valid caustic delivery. Runs the first pass at
 * `firstGenerationRootShare` (12.5% default, labeled `refining`) and then
 * doubles roots up to 100% on idle, calling `onStage` after each pass.
 * Stops cleanly if cancelled or if an earlier pass refuses/fails.
 */
export async function produceCausticProgressive(
	scene: OpticalScene,
	d1: CausticD1Host,
	serial: number,
	epoch: Epoch,
	job: CausticJob,
	stopped: () => boolean,
	options: {
		readonly firstShare?: number;
		readonly yieldQuantum?: () => Promise<void>;
		readonly onStage?: (stage: ProgressiveCausticStage) => void | Promise<void>;
		readonly observers?: Parameters<typeof produceCaustic>[6];
	} = {},
): Promise<CausticOutcome> {
	const baseBudget = { ...DEFAULT_CAUSTIC_BUDGET, ...job.budget };
	const stages = progressiveRootStages(baseBudget.rootsPerReplicate, options.firstShare);
	let lastOutcome: CausticOutcome = { status: 'cancelled', epoch, reason: 'cancelled' };
	for (let i = 0; i < stages.length; i++) {
		if (stopped()) return { status: 'cancelled', epoch, reason: 'cancelled' };
		const rootsPerReplicate = stages[i]!;
		const isRefining = i < stages.length - 1;
		const purpose: 'first-valid' | 'refinement' = i === 0 ? 'first-valid' : 'refinement';
		const stageOutcome = await produceCaustic(
			scene,
			d1,
			serial,
			epoch,
			{ ...job, budget: { ...baseBudget, rootsPerReplicate } },
			stopped,
			options.observers,
		);
		lastOutcome = stageOutcome;
		if (stageOutcome.status === 'published' && isRefining) {
			const labeled: CausticOutcome = {
				...stageOutcome,
				report: {
					...stageOutcome.report,
					labels: Object.freeze([...stageOutcome.report.labels, 'refining']),
				},
			};
			lastOutcome = labeled;
			await options.onStage?.({
				stageIndex: i,
				stageCount: stages.length,
				rootsPerReplicate,
				purpose,
				isRefining,
				outcome: labeled,
			});
		} else {
			await options.onStage?.({
				stageIndex: i,
				stageCount: stages.length,
				rootsPerReplicate,
				purpose,
				isRefining: false,
				outcome: stageOutcome,
			});
			if (stageOutcome.status !== 'published') return stageOutcome;
		}
		if (isRefining && options.yieldQuantum) {
			await options.yieldQuantum();
		}
	}
	return lastOutcome;
}

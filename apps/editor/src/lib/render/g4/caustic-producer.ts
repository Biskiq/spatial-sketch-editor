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
import type { DiffuseJob } from '../diffuse/host';
import { ordinaryBaselineResult } from '../diffuse/host';
import type { DiffuseCausticIdentity } from '../diffuse/engine-types';
import type { DiffuseResult } from '../diffuse/engine';
import type { DiffuseOptions, DiffuseSources, ReflectanceTable, Rgb } from '../diffuse/types';
import { DISTANT_ANGULAR_RADIUS } from '../transport/lights';
import type { OpticalScene } from '../optics/scene';
import type { Epoch, SurfaceShading } from '../optics/types';
import {
	createOpticalCapacity,
	type CapacityLease,
	type CapacityRefusal,
	type CapacityTimelineLease,
	type CapacityTimelinePhase,
	type OpticalCapacity,
} from '../optics/capacity';
import { OPTICAL_FLOOR_POLICY } from '../optics/resource-policy';
import { createSliceClock, type SliceClockStats } from '../optics/cooperative';
import { yieldCooperative } from '../optics/yield';
import { buildCausticQOnlyRhsCooperative, causticRhsToDiffuseRequest } from './caustic-rhs';
import { createCausticRhsResident } from './caustic-resident';
import { buildCausticWorldReadback, type CausticWorldLabReadback } from './caustic-readback';
import { buildStudioWorldReadback } from './studio-readback';
import {
	receiverGeometryCache,
	receiverGeometrySceneDigest,
	type ReceiverGeometryCacheStats,
} from './receiver-geometry-cache';
import { receiverGeometryKey, type CausticRoute } from './lifecycle-dependencies';
import {
	DEFAULT_RELIGHT_TOP_K,
	buildRelightTransportContext,
	recombineRetainedField,
	variabilityFromRetainedStatistics,
	type CausticRelightableStore,
	type RelightTransportContext,
	type RetainedRelightEntry,
	type RetainedSourceMoment,
} from './relightable-store';
import { selectCausticModes, type CausticModeSelection } from './caustic-modes';
import { createAcceptedDomain } from './domain';
import { computeOpticalSceneAperture } from './forward-aperture';
import { computeForwardRangeMemoryBoundsForStore, executeForwardRange } from './forward-executor';
import {
	admitForwardSurfaceResolver,
	type ForwardPlanarChart,
	type ForwardSurfaceResolverRule,
} from './forward-receiver-resolver';
import { admitForwardSources, type ForwardSourceCandidate } from './forward-source-admission';
import {
	deriveForwardProducerRecipe,
	type ForwardTransportContext,
} from './forward-surface-address';
import { createRawMeasureStore } from './measure-store';
import type { RawMeasureReader, RawMeasureStore } from './measure-types';
import { createOwnershipLedger } from './ownership';
import {
	resolveRawReceiverFieldFromReaderCooperative,
	verifyReconstructedFieldScaling,
} from './receiver-bridge';
import {
	getRegisteredReceiverMeshSupport,
	plainDataAccountedBytes,
	type ReceiverMesh,
} from './receiver-coverage';
import type {
	ReconstructedCellSource,
	ReconstructedReceiverCell,
	ReconstructedReceiverField,
} from './receiver-reconstruction';
import {
	buildV1ReceiverGeometryCooperative,
	type V1PatchChartBinding,
	type V1ReceiverGeometryResult,
} from './receiver-v1-geometry';
import { createSamplingPlan, type SamplingPlan } from './sampling-plan';
import { acceptedSnapshotKey, createAcceptedSnapshot, type AcceptedSnapshot } from './snapshot';
import { G4_SPECTRAL_VERSION, G4_UNITS_VERSION } from './contract';
import {
	basisLayoutKey,
	createBasisLayout,
	resolveGain,
	type FieldUnits,
	type SourceUnits,
} from './units';
import {
	createGeometryLaunchGuide,
	validateLaunchGuideForAperture,
	type LaunchBoxGeometry,
	type LaunchGuide,
} from './launch-guide';
import {
	allocateWs6Targets,
	createWs6Objective,
	type Ws6AllocationObjective,
} from './ws6-allocation';
import {
	createWs6NeumannOperatorFromMesh,
	resolveWs6MinimumCumulativeRoots,
	type Ws6NeumannOperator,
} from './ws6-reconstruction';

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
	/** G4's worker CPU residency ceiling (ADR §7: 128 MiB). */
	readonly cpuBytes: number;
	readonly maxBounces: number;
	/** WS4b: retained per-source channels kept for gain-only relighting (provisional default 4). */
	readonly relightTopK: number;
};

export const DEFAULT_CAUSTIC_BUDGET: CausticBudget = Object.freeze({
	replicates: 8,
	rootsPerReplicate: 4096,
	sliceRoots: 256,
	cellSizeM: 0.125,
	maxLeaves: 8192,
	cpuBytes: OPTICAL_FLOOR_POLICY.limits.cpu,
	maxBounces: 16,
	relightTopK: DEFAULT_RELIGHT_TOP_K,
});

export type CausticJob = {
	/** Accepted revision of the epoch (snapshot identity). */
	readonly revision: string;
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
	 * WS6: optional independent design-epoch tag. First-light and later
	 * estimator runs use different tags so their roots and randomization ids
	 * never overlap in one denominator.
	 */
	readonly designEpochTag?: string;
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
	readonly ledgerPeakReservedCpuBytes: number;
	/**
	 * Store per-leaf moments from its layout: leaves × replicates × sources × 2 ×
	 * dim × 8 (derived from counts; the ledger peak above is the charged figure).
	 */
	readonly storeMomentBytes: number;
	/** Receiver leaves and face links (accounted from array lengths). */
	readonly receiverLeaves: number;
	readonly receiverFaceLinks: number;
	/** Accounted receiver mesh structural bytes (`mesh.estimatedBytes`; excludes WeakMap/GC headroom). */
	readonly receiverMeshBytes: number;
	/** Accounted receiver wrapper bytes (patch bindings, leaf patch keys, summaries, solids; incremental to mesh). */
	readonly receiverWrapperBytes: number;
	/** Accounted total receiver footprint (mesh + wrapper, shared strings counted once). */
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
	readonly crossDomainCovariance: 'omitted';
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

export type CausticAllocationReport = {
	readonly status: 'allocated' | 'refused';
	readonly reason: string | null;
	readonly planKey: string | null;
	readonly pilotReplicates: number;
	readonly pilotRootsPerReplicate: number;
	readonly sources: readonly CausticAllocationSourceReport[];
	readonly unresolvedFlags: readonly string[];
	readonly budgetCapped: boolean;
};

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

export type CausticReport = {
	readonly version: typeof CAUSTIC_PRODUCER_VERSION;
	readonly route: CausticRoute;
	readonly lifecycle: CausticLifecycleReport;
	readonly modes: CausticModeSelection;
	readonly casters: readonly string[];
	readonly sources: readonly string[];
	readonly untransported: readonly string[];
	readonly cellSizeM: number | null;
	readonly roots: number;
	readonly slices: number;
	readonly timingsMs: Readonly<Record<string, number>>;
	readonly memory: CausticMemoryReport | null;
	readonly variability: CausticVariabilityReport | null;
	readonly reconstruction: CausticReconstructionReport | null;
	/** WS6 validation-pilot allocation result for this update (null when not run). */
	readonly allocation?: CausticAllocationReport | null;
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

const yieldTask = yieldCooperative;

function epochKey(epoch: Epoch): string {
	return `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;
}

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
const BASIS = CAUSTIC_BASIS;

type Scan =
	| { readonly kind: 'casters'; readonly casters: string[]; readonly maxRoughness: number }
	| { readonly kind: 'none' }
	| { readonly kind: 'dielectric'; readonly paths: string[] };

/** Find casters and refractive solids among the participating occurrences. */
export function scanCausticCasters(
	scene: OpticalScene,
	shading: ReadonlyMap<string, SurfaceShading>,
): Scan {
	const casters = new Set<string>();
	const dielectric = new Set<string>();
	let maxRoughness = 0;
	for (const [path, occurrence] of scene.occurrences) {
		for (const material of occurrence.materials) {
			if (!material) continue;
			if (material.surface.kind === 'dielectric') {
				dielectric.add(path);
				continue;
			}
			if (material.surface.kind !== 'opaque' || !material.drawableId) continue;
			const s = shading.get(material.drawableId);
			if (!s || !(s.roughness <= CASTER_MAX_ROUGHNESS)) continue;
			if (s.metalness >= 0.5 || luminance(s.f0) >= CASTER_MIN_F0) {
				casters.add(material.drawableId);
				maxRoughness = Math.max(maxRoughness, s.roughness);
			}
		}
	}
	if (dielectric.size > 0) return { kind: 'dielectric', paths: [...dielectric].sort() };
	if (casters.size === 0) return { kind: 'none' };
	return { kind: 'casters', casters: [...casters].sort(), maxRoughness };
}

/** Forward candidates for the sources G4 transports; the sky field is not (labelled). */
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
	if (sources.sky) untransported.push('sky');
	return { candidates, untransported };
}

/** Group leaves by chart and declare one planar-chart rule per occurrence. */
function planarResolverRules(
	mesh: ReceiverMesh,
	bindings: readonly V1PatchChartBinding[],
): ForwardSurfaceResolverRule[] {
	const frameByChart = new Map<string, V1PatchChartBinding>();
	for (const binding of bindings)
		if (!frameByChart.has(binding.chartKey)) frameByChart.set(binding.chartKey, binding);
	const byPath = new Map<string, { domainKey: string; charts: Map<string, ForwardPlanarChart> }>();
	for (const cell of mesh.cells) {
		if (!cell.isLeaf || cell.chart.kind !== 's1-chart') continue;
		const binding = frameByChart.get(cell.chartKey);
		if (!binding) continue;
		let entry = byPath.get(cell.occurrencePath);
		if (!entry) {
			entry = { domainKey: cell.domainKey, charts: new Map() };
			byPath.set(cell.occurrencePath, entry);
		}
		const key = `${cell.chart.chartId}|${cell.side}`;
		let chart = entry.charts.get(key) as
			| (ForwardPlanarChart & { rects: [number, number, number, number][] })
			| undefined;
		if (!chart) {
			const f = binding.frame;
			chart = {
				chartId: cell.chart.chartId,
				side: cell.side,
				component: cell.component,
				origin: [f.origin[0]!, f.origin[1]!, f.origin[2]!],
				uAxis: [f.uAxis[0]!, f.uAxis[1]!, f.uAxis[2]!],
				vAxis: [f.vAxis[0]!, f.vAxis[1]!, f.vAxis[2]!],
				normal: [f.normal[0]!, f.normal[1]!, f.normal[2]!],
				planeToleranceM: 1e-4,
				rects: [],
			};
			entry.charts.set(key, chart);
		}
		chart.rects.push([cell.bounds.uMin, cell.bounds.uMax, cell.bounds.vMin, cell.bounds.vMax]);
	}
	return [...byPath]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([occurrencePath, entry]) => ({
			match: { occurrencePath },
			result: {
				kind: 's1-planar-charts' as const,
				domainKey: entry.domainKey,
				charts: [...entry.charts.values()].map((chart) => ({
					...chart,
					rects: mergeRects(chart.rects as Rect[]),
				})),
			},
		}));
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

export function buildProducerSnapshot(scene: OpticalScene, epoch: Epoch, revision: string): AcceptedSnapshot {
	return buildSnapshot(scene, epoch, revision);
}

function buildSnapshot(scene: OpticalScene, epoch: Epoch, revision: string): AcceptedSnapshot {
	const key = epochKey(epoch);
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
		units: fieldUnits(rgbUnits()),
		participants,
		coverage: {
			revision: `v1-cov:${key}`,
			contactRevision: `v1-contact:${key}`,
			complete: true,
			errors: [],
		},
	} as unknown as AcceptedSnapshot);
}

export function planForSource(
	snapshotKey: string,
	source: ForwardTransportContext['source'],
	recipe: ReturnType<typeof deriveForwardProducerRecipe>,
	design: { readonly replicates: number; readonly rootsPerReplicate: number },
	designEpoch: string,
): SamplingPlan {
	return planFor(snapshotKey, source, recipe, design, designEpoch);
}

function planFor(
	snapshotKey: string,
	source: ForwardTransportContext['source'],
	recipe: ReturnType<typeof deriveForwardProducerRecipe>,
	design: { readonly replicates: number; readonly rootsPerReplicate: number },
	designEpoch: string,
): SamplingPlan {
	const replicates = Array.from({ length: design.replicates }, (_, i) => ({
		replicateId: `r${i}`,
		randomizationId: `${designEpoch}:${source.sourceId}:r${i}`,
	}));
	return createSamplingPlan({
		identityVersion: 1,
		recipeVersion: 1,
		dimensionMapVersion: 1,
		branchMapVersion: 1,
		snapshotKey,
		measurementEpoch: `measure:${designEpoch}`,
		sourceId: source.sourceId,
		units: rgbUnits(),
		baseGain: source.storedGain,
		shapeKey: `${source.kind}:${source.sourceId}`,
		spectrumKey: 'rgb-linear-rec709',
		mediumKey: 'air',
		physicalRecipeKey: recipe.physicalRecipeKey,
		samplingRecipeKey: recipe.samplingRecipeKey,
		pdfFamily: recipe.pdfFamily,
		proposalEpoch: `proposal:${designEpoch}`,
		proposalKeys: [recipe.proposalKey],
		proposalOrigin: { kind: 'analytic-fixed' },
		designKind: 'per-source-complete',
		purpose: 'estimation',
		designEpoch,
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
};

/** Build an analytic geometry launch guide from the actual caster world bounds. */
export function createProducerLaunchGuide(input: {
	readonly scene: OpticalScene;
	readonly casters: readonly string[];
	readonly supportKey: string;
}): LaunchGuide | null {
	const casterSet = new Set(input.casters);
	if (casterSet.size === 0) return null;
	const boxes: LaunchBoxGeometry[] = [];
	const entries = [...input.scene.occurrences.entries()].sort(([a], [b]) =>
		a < b ? -1 : a > b ? 1 : 0,
	);
	for (const [path, occurrence] of entries) {
		const casterMaterial = occurrence.materials.find(
			(material) =>
				material !== null &&
				material.surface.kind === 'opaque' &&
				material.drawableId !== undefined &&
				casterSet.has(material.drawableId),
		);
		if (!casterMaterial) continue;
		const min: [number, number, number] = [
			occurrence.bounds.min.x,
			occurrence.bounds.min.y,
			occurrence.bounds.min.z,
		];
		const max: [number, number, number] = [
			occurrence.bounds.max.x,
			occurrence.bounds.max.y,
			occurrence.bounds.max.z,
		];
		if (![...min, ...max].every(Number.isFinite)) continue;
		let positiveAxes = 0;
		for (let axis = 0; axis < 3; axis++) if (max[axis]! - min[axis]! > 0) positiveAxes += 1;
		if (positiveAxes < 2) continue;
		boxes.push({
			targetId: `${casterMaterial.drawableId ?? casterMaterial.id}:${path}`,
			occurrencePath: path,
			min,
			max,
		});
	}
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
export function buildWs6ReconstructedField(input: {
	readonly mesh: ReceiverMesh;
	readonly raw: import('./receiver-reconstruction').RawReceiverField;
	readonly committedBySource: Readonly<Record<string, readonly number[]>>;
	readonly sourceIds: readonly string[];
}):
	| { readonly ok: true; readonly field: ReconstructedReceiverField; readonly report: CausticReconstructionReport }
	| { readonly ok: false; readonly reason: string; readonly message: string; readonly label: string } {
	const fail = (reason: string, message: string, label = ws6LaneFailureLabel(reason)) => ({
		ok: false as const,
		reason,
		message,
		label,
	});
	const sourceIds = [...input.sourceIds].sort();
	if (sourceIds.length === 0) return fail('no-sources', 'WS6 reconstruction requires at least one source.');
	const strata = sourceIds.map((sourceId) => ({
		stratumId: sourceId,
		replicateRoots: input.committedBySource[sourceId] ?? [],
		required: true,
	}));
	const minRoots = resolveWs6MinimumCumulativeRoots(strata);
	if (!minRoots.ok) return fail(minRoots.reason, minRoots.message, 'failed-physical-law');
	const created = createWs6NeumannOperatorFromMesh({
		mesh: input.mesh,
		minimumCumulativeRoots: minRoots.minimumCumulativeRoots,
		topologyRevision: input.mesh.partitionGeneration,
		laneOrdering: sourceIds,
	});
	if (!created.ok) return fail(created.reason, created.message, 'failed-physical-law');
	const operator: Ws6NeumannOperator = created.operator;
	const raw = input.raw;
	const dimension = raw.dimension;
	const leafById = new Map(
		input.mesh.cells.filter((cell) => cell.isLeaf).map((cell) => [cell.cellId, cell] as const),
	);
	const cellIds = operator.cellIds;
	const cellCount = cellIds.length;
	for (let i = 0; i < cellCount; i++) {
		const cellId = cellIds[i]!;
		if (!leafById.has(cellId) || !raw.cells[cellId])
			return fail('raw-field-missing-cell', `WS6 reconstruction is missing receiver cell ${cellId}.`, 'failed-physical-law');
	}
	let laneCount = 0;
	let iterations = 0;
	let maxRelativeResidualInf = 0;
	let massDrift = 0;
	const sourceReports: Record<string, ReconstructedReceiverField['sources'][string]> = {};
	const perCellBySource = new Map<string, Map<string, ReconstructedCellSource>>();
	for (const cellId of cellIds) perCellBySource.set(cellId, new Map());
	let maxCollapsedFraction = 0;
	let maxInheritedCountFraction = 0;
	for (const sourceId of sourceIds) {
		const rawSource = raw.sources[sourceId];
		if (!rawSource)
			return fail('raw-field-missing-source', `WS6 reconstruction is missing source ${sourceId}.`, 'failed-physical-law');
		const committedRoots = rawSource.roots;
		const gainRes = resolveGain(1, rawSource.baseGain);
		if (!gainRes.ok)
			return fail('invalid-gain', `WS6 reconstruction has no valid gain for ${sourceId}.`, 'failed-physical-law');
		const gainFactor = gainRes.value.factor;
		const values: number[][] = Array.from({ length: cellCount }, () => new Array<number>(dimension).fill(0));
		for (let channel = 0; channel < dimension; channel++) {
			const extensiveSums = new Array<number>(cellCount);
			for (let i = 0; i < cellCount; i++) {
				const entry = raw.cells[cellIds[i]!]?.perSource[sourceId];
				if (!entry || entry.fluxBase.length !== dimension)
					return fail(
						'raw-field-missing-source-cell',
						`WS6 reconstruction is missing ${sourceId} flux for cell ${cellIds[i]}.`,
						'failed-physical-law',
					);
				extensiveSums[i] = entry.fluxBase[channel]!;
			}
			const lane = operator.reconstructLane({
				laneId: `${sourceId}:c${channel}`,
				extensiveSums,
				committedRoots,
				nonnegative: raw.channelSignedness[channel] !== true,
			});
			laneCount += 1;
			if (!lane.ok)
				return fail(
					lane.reason ?? 'lane-solve-failed',
					`WS6 reconstruction failed for ${sourceId} channel ${channel}: ${lane.reason ?? 'unknown'}.`,
				);
			iterations += lane.iterations;
			maxRelativeResidualInf = Math.max(maxRelativeResidualInf, lane.maxRelativeResidualInf);
			const relativeDrift = Math.abs(lane.massAfter - lane.massBefore) / Math.max(1e-30, Math.abs(lane.massBefore));
			if (!Number.isFinite(relativeDrift))
				return fail('nonfinite-mass-drift', `WS6 mass drift is non-finite for ${sourceId}.`);
			massDrift = Math.max(massDrift, relativeDrift);
			for (let i = 0; i < cellCount; i++) values[i]![channel] = lane.values[i]!;
		}
		const totalFluxBase = new Array<number>(dimension).fill(0);
		const totalFluxReconstructed = new Array<number>(dimension).fill(0);
		const totalFluxAbsBase = new Array<number>(dimension).fill(0);
		const bandwidthRadiusMByCell: Record<string, number> = {};
		for (let i = 0; i < cellCount; i++) {
			const cellId = cellIds[i]!;
			const leaf = leafById.get(cellId)!;
			const rawEntry = raw.cells[cellId]!.perSource[sourceId]!;
			const solved = values[i]!;
			if (!solved.every(Number.isFinite))
				return fail('nonfinite-iterate', `WS6 reconstruction produced a non-finite value for ${cellId}.`, 'invalid-solver');
			const radius = operator.radiiM[i]!;
			bandwidthRadiusMByCell[cellId] = radius;
			const collapsedFraction = rawEntry.collapsedFraction ?? 0;
			const inheritedCountFraction =
				rawEntry.roots > 0 ? (rawEntry.inheritedCount ?? 0) / rawEntry.roots : 0;
			maxCollapsedFraction = Math.max(maxCollapsedFraction, collapsedFraction);
			maxInheritedCountFraction = Math.max(maxInheritedCountFraction, inheritedCountFraction);
			for (let channel = 0; channel < dimension; channel++) {
				totalFluxBase[channel] = totalFluxBase[channel]! + leaf.coveredAreaM2 * rawEntry.densityBase[channel]!;
				totalFluxReconstructed[channel] =
					totalFluxReconstructed[channel]! + leaf.coveredAreaM2 * solved[channel]!;
				totalFluxAbsBase[channel] =
					totalFluxAbsBase[channel]! + leaf.coveredAreaM2 * Math.abs(rawEntry.densityBase[channel]!);
			}
			perCellBySource.get(cellId)!.set(sourceId, {
				sourceId,
				valuesBase: Object.freeze([...solved]),
				densityBase: Object.freeze([...rawEntry.densityBase]),
				roots: rawSource.roots,
				gainFactor,
				bandwidthRadiusM: radius,
				supportAreaM2: Math.PI * radius * radius,
				collapsedFraction,
				inheritedCountFraction,
			});
		}
		const conservationRelativeError = totalFluxBase.map((baseValue, channel) => {
			const scale = Math.max(1e-30, Math.abs(baseValue), totalFluxAbsBase[channel]!);
			return Math.abs(totalFluxReconstructed[channel]! - baseValue) / scale;
		});
		if (!conservationRelativeError.every(Number.isFinite))
			return fail('numerical-overflow', `WS6 conservation accounting overflowed for ${sourceId}.`);
		sourceReports[sourceId] = {
			baseGain: rawSource.baseGain,
			roots: rawSource.roots,
			gainFactor,
			totalFluxBase: Object.freeze(totalFluxBase),
			totalFluxReconstructed: Object.freeze(totalFluxReconstructed),
			conservationRelativeError: Object.freeze(conservationRelativeError),
			bandwidthRadiusMByCell: Object.freeze(bandwidthRadiusMByCell),
		};
	}
	const cells: Record<string, ReconstructedReceiverCell> = {};
	const effectiveMethodBySource: Record<string, string> = {};
	const negativeThresholdScale = { max: 0 };
	for (const sourceId of sourceIds) effectiveMethodBySource[sourceId] = 'ws6-neumann-1';
	for (let i = 0; i < cellCount; i++) {
		const cellId = cellIds[i]!;
		const leaf = leafById.get(cellId)!;
		const perSource: Record<string, ReconstructedCellSource> = {};
		const combined = new Array<number>(dimension).fill(0);
		for (const sourceId of sourceIds) {
			const entry = perCellBySource.get(cellId)!.get(sourceId)!;
			perSource[sourceId] = entry;
			for (let channel = 0; channel < dimension; channel++) {
				combined[channel] = combined[channel]! + entry.gainFactor * entry.valuesBase[channel]!;
				negativeThresholdScale.max = Math.max(negativeThresholdScale.max, Math.abs(combined[channel]!));
			}
		}
		cells[cellId] = {
			cellId,
			coveredAreaM2: leaf.coveredAreaM2,
			combinedValues: Object.freeze(combined),
			perSource: Object.freeze(perSource),
		};
	}
	const negativeThreshold = 1e-9 * Math.max(1, negativeThresholdScale.max);
	let minPhysicalValue = Number.POSITIVE_INFINITY;
	let hasNegativePublishedTotal = false;
	for (const cellId of cellIds) {
		const cell = cells[cellId]!;
		for (let channel = 0; channel < dimension; channel++) {
			if (raw.channelSignedness[channel] === true) continue;
			const value = cell.combinedValues[channel]!;
			minPhysicalValue = Math.min(minPhysicalValue, value);
			if (value < -negativeThreshold) hasNegativePublishedTotal = true;
		}
	}
	if (hasNegativePublishedTotal)
		return fail(
			'negative-physical-value',
			'WS6 reconstructed field has a negative nonnegative physical channel.',
			'failed-physical-law',
		);
	const field: ReconstructedReceiverField = Object.freeze({
		contract: 'g4-reconstructed-receiver-field/v1' as const,
		status: raw.status,
		method: 'neumann-diffusion' as const,
		effectiveMethodBySource: Object.freeze(effectiveMethodBySource),
		basisKey: raw.basisKey,
		dimension,
		channelSignedness: Object.freeze([...raw.channelSignedness]),
		channelUnits: Object.freeze([...raw.channelUnits]),
		cellIds: Object.freeze([...cellIds]),
		cells: Object.freeze(cells),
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
	});
	const scaling = verifyReconstructedFieldScaling(raw, field);
	if (!scaling.ok)
		return fail(
			'raw-field-scaling-mismatch',
			`WS6 reconstructed field violates scaling: ${scaling.issues[0] ?? 'unknown'}.`,
			'failed-physical-law',
		);
	return {
		ok: true,
		field,
		report: {
			selected: 'ws6-neumann-1',
			recipe: 'ws6-neumann-1',
			reason: 'ws6-neumann-1',
			operatorKey: operator.operatorKey,
			bandwidthKey: operator.bandwidthKey,
			steps: 4,
			minimumCumulativeRoots: minRoots.minimumCumulativeRoots,
			laneCount,
			iterations,
			maxRelativeResidualInf,
			massDrift,
		},
	};
}

function fieldBytes(field: ReconstructedReceiverField): number {
	let values = 0;
	for (const id of field.cellIds) {
		const cell = field.cells[id]!;
		values += cell.combinedValues.length;
		for (const source of Object.values(cell.perSource))
			values += source.valuesBase.length + source.densityBase.length;
	}
	return values * 8;
}

function modeledTransferBytes(payload: CausticCandidatePayload): number {
	// Accounted sizing replaces full JSON.stringify(candidate) on the publish path (C7/finding 10).
	const causticPatches = payload.readback.caustic.patches;
	const patchArrayBytes = causticPatches
		? causticPatches.incident.byteLength +
			causticPatches.firstResponse.byteLength +
			causticPatches.total.byteLength +
			causticPatches.bounce.byteLength
		: 0;
	return (
		payload.mesh.estimatedBytes +
		fieldBytes(payload.field) * 2 +
		payload.bindings.length * 512 +
		patchArrayBytes +
		payload.readback.combined.patches.exitance.byteLength +
		payload.readback.combined.patches.bounce.byteLength
	);
}

/**
 * Run one production caustic update. `stopped()` is the token: it is polled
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
	const budget: CausticBudget = { ...DEFAULT_CAUSTIC_BUDGET, ...(job.budget ?? {}) };
	const route: CausticRoute = job.route ?? 'd1-coupled';
	const modes = selectCausticModes();
	const timings: Record<string, number> = {};
	const labels = new Set<string>();
	if (route === 'studio-no-d1') {
		labels.add('studio-no-d1');
		labels.add('explicit-diffuse-route');
	}
	const sliceClock = createSliceClock({
		softBudgetMs: Math.min(3, OPTICAL_FLOOR_POLICY.sliceSoftBudgetMs),
		watchdogMs: OPTICAL_FLOOR_POLICY.sliceWatchdogMs,
		yieldTask,
	});
	// Start inactive so only bracketed work units (never idle await gaps) are charged.
	sliceClock.endUnit();
	const sharedCapacity = observers.capacity ?? null;
	const relightStore = observers.relightable ?? null;
	const relightTopK =
		Number.isFinite(budget.relightTopK) && budget.relightTopK >= 1
			? Math.floor(budget.relightTopK)
			: DEFAULT_RELIGHT_TOP_K;
	const geometryCache = receiverGeometryCache(scene, sharedCapacity ?? undefined);
	const key = epochKey(epoch);
	let geometryKey: string | null = null;
	let geometryReused = false;
	let relightContext: RelightTransportContext | null = null;
	let relightEntry: RetainedRelightEntry | null = null;
	let relightGains: Record<string, number> | null = null;
	let relightPinned = false;
	let relightMissReason: string | null = null;
	let relightReport: CausticLifecycleRelightReport | null = null;
	const started = performance.now();
	let phaseStart = started;
	const phase = (name: string) => {
		const now = performance.now();
		timings[name] = now - phaseStart;
		phaseStart = now;
		observers.onPhase?.(name);
	};
	const sourcesKey = job.sources.key;
	const cancelled = (): CausticOutcome => ({
		status: scene.current(epoch) ? 'cancelled' : 'superseded',
		epoch,
		reason: scene.current(epoch) ? 'cancelled' : 'obsolete-acceptance',
	});
	const halted = () => stopped() || !scene.current(epoch);
	let casters: readonly string[] = [];
	let sourceIds: string[] = [];
	let untransported: string[] = [];
	let cellSizeM: number | null = null;
	let roots = 0;
	let slices = 0;
	let detail: string | null = null;
	let stagedReconstruction: CausticReconstructionReport | null = null;
	let stagedVariability: CausticVariabilityReport | null = null;
	let allocationReport: CausticAllocationReport | null = null;
	let guideKey: string | null = null;
	let retainedStatistics: readonly RetainedSourceMoment[] = [];
	const lifecycleRelight = (): CausticLifecycleRelightReport =>
		relightReport ?? {
			mode: 'traced',
			outcome: 'retention-unavailable',
			transportFingerprint: relightContext?.fingerprint ?? null,
			topK: relightTopK,
			retainedChannels: [],
			residualSources: [],
			retainedBytes: 0,
			retainedFieldBytes: 0,
			retainedEntryId: null,
			retainedRootsPerReplicate: null,
			gains: {},
			statisticsRecomputed: false,
			forwardSkipped: false,
			missReason: relightStore ? relightMissReason : 'no-relight-store',
			retainedMomentBytes: 0,
			recomputeCostMs: 0,
		};
	const report = (
		extra: Partial<Pick<CausticReport, 'memory' | 'variability' | 'reconstruction'>> = {},
	): CausticReport => ({
		version: CAUSTIC_PRODUCER_VERSION,
		route,
		lifecycle: {
			route,
			receiverGeometryKey: geometryKey,
			receiverGeometryReused: geometryReused,
			receiverGeometryCache: geometryCache.stats(),
			relight: lifecycleRelight(),
		},
		modes,
		casters,
		sources: sourceIds,
		untransported,
		cellSizeM,
		roots,
		slices,
		timingsMs: { ...timings, total: performance.now() - started },
		memory: extra.memory ?? null,
		variability: extra.variability ?? stagedVariability,
		reconstruction: extra.reconstruction ?? stagedReconstruction,
		allocation: allocationReport,
		guideKey,
		sliceTelemetry: sliceClock.finish(),
		labels: [...labels].sort(),
		detail,
	});
	const refuse = (
		status: 'absent' | 'withheld',
		reason: string,
		message?: string,
	): CausticOutcome => {
		labels.add(reason);
		if (message) detail = message;
		return { status, epoch, sourcesKey, reason, report: report() };
	};

	if (!scene.current(epoch)) return { status: 'superseded', epoch, reason: 'obsolete-acceptance' };
	if (stopped()) return cancelled();
	// Snapshot commits mutate an OpticalScene in place; release any retained
	// geometry from another epoch before an early admission exit can return.
	geometryCache.invalidateStaleEpoch(key);
	const shading = new Map(job.shading);
	const patchSizeM = job.options.patch ?? 0.5;
	const snapshot = buildSnapshot(scene, epoch, job.revision);
	const snapshotKey = acceptedSnapshotKey(snapshot);
	const sceneDigest = receiverGeometrySceneDigest(scene);
	// The dependency key is the requested build budget (minimum cell size), not
	// the coarsened size resolved inside the budget. The resolved size and the
	// `receiver-coarsened` state stay on the cached entry, so a coarsened build
	// reuses across shading/source edits instead of evicting itself at lookup.
	const geometryDependencies = {
		epoch: key,
		sceneDigest,
		patchSizeM,
		cellSizeM: budget.cellSizeM,
		maxLeaves: budget.maxLeaves,
	};
	const requestedGeometryKey = receiverGeometryKey(geometryDependencies);

	// 1 · Admission.
	const scan = scanCausticCasters(scene, shading);
	if (scan.kind === 'none') {
		relightStore?.invalidateStale(`no-caster:${key}:${requestedGeometryKey}:none`);
		return refuse('absent', 'no-caustic-caster');
	}
	if (scan.kind === 'dielectric') {
		relightStore?.invalidateStale(`no-caster:${key}:${requestedGeometryKey}:dielectric`);
		labels.add('dielectric-caster-conditional');
		return refuse('withheld', 'ordinary-partition-unqualified');
	}
	casters = scan.casters;
	const { candidates, untransported: skipped } = causticSourceCandidates(job.sources);
	untransported = skipped;
	for (const id of skipped) labels.add(`untransported-${id}`);
	const admission = admitForwardSources(candidates);
	for (const withheld of admission.withheldSources)
		labels.add(`source-withheld:${withheld.reason}`);
	const admitted = admission.admitted.filter((s) => s.storedGain > 0);
	sourceIds = admitted.map((s) => s.sourceId);
	if (relightStore) {
		relightContext = buildRelightTransportContext({
			epochKey: key,
			geometryKey: requestedGeometryKey,
			route,
			shading,
			fog: job.sources.fog,
			sky: job.sources.sky,
			replicates: budget.replicates,
			rootsPerReplicate: budget.rootsPerReplicate,
			maxBounces: budget.maxBounces,
			topK: relightTopK,
			sources: job.sources,
			admittedSources: admitted,
		});
		// Release any unpinned entry from another admitted transport before early exits.
		relightStore.invalidateStale(relightContext.transportKey);
	}
	if (admitted.length === 0) return refuse('absent', 'no-transported-source');
	phase('admission');
	if (halted()) return cancelled();
	await yieldTask();
	if (halted()) return cancelled();

	// 2 · Receivers on real V1 charts, coarsened under the leaf budget.
	let built: Extract<V1ReceiverGeometryResult, { ok: true }> | null = null;
	let store: RawMeasureStore | null = null;
	let storeOwned: RawMeasureStore | null = null;
	let ownership: ReturnType<typeof createOwnershipLedger> | null = null;
	let capacity: OpticalCapacity | null = sharedCapacity;
	let timelineLease: CapacityTimelineLease | null = null;
	const releaseStore = () => {
		if (store && !store.isReleased()) store.release();
		store = null;
	};
	const releaseRelightPin = () => {
		if (relightEntry && relightPinned) {
			relightStore?.releaseHandle(relightEntry.id);
			relightPinned = false;
		}
	};
	const release = () => {
		// Exits before anything was reserved (no timeline lease, ledger or store)
		// have nothing to release and report nothing.
		const acquired = timelineLease !== null || ownership !== null || storeOwned !== null;
		releaseStore();
		releaseRelightPin();
		geometryCache.pin(false);
		if (timelineLease && !timelineLease.released()) timelineLease.release();
		timelineLease = null;
		if (!acquired || !observers.onReleased) return;
		const ledger = ownership?.getStatus();
		const held = capacity?.stats();
		observers.onReleased({
			storeReleased: storeOwned === null || storeOwned.isReleased(),
			ledgerReservations: ledger?.activeReservationCount ?? 0,
			ledgerResidentHoldings: ledger?.residentHoldingCount ?? 0,
			ledgerRetainedHoldings: ledger?.retainedHoldingCount ?? 0,
			capacityUsedCpuBytes: held?.used.cpu ?? 0,
			capacityLeases: held?.leases ?? 0,
		});
	};
	try {
		if (relightStore && relightContext) {
			const lookup = relightStore.acquire(relightContext);
			if (lookup.hit) {
				relightEntry = lookup.entry;
				relightGains = { ...lookup.gains };
				relightPinned = true;
				sourceIds = [...relightEntry.orderedSourceIds];
				labels.add('relight-reused');
				if (relightEntry.residualSources.length > 0) labels.add('relight-residual-bucket');
				if (Object.values(relightGains).some((gain) => gain === 0))
					labels.add('relight-hidden-source');
			} else {
				relightMissReason = lookup.reason;
				labels.add('relight-replay');
				if (lookup.reason !== 'transport-key-miss') labels.add(`relight-replay-${lookup.reason}`);
			}
		}
		const relightMode = relightEntry !== null;
		const cached = geometryCache.lookup(geometryDependencies);
		// WS5/C10/C12: reserve a whole-job phase timeline through the shared ledger
		// BEFORE receiver geometry construction and RawMeasureStore allocation, using
		// preflight estimates and truing up once actual receiver leaf counts are known.
		if (sharedCapacity) {
			const preflightLeaves = cached
				? cached.built.mesh.leafCount
				: Math.min(budget.maxLeaves, Math.max(64, scene.occurrences.size * 128));
			const preflightReceiverBytes = cached
				? Math.max(0, cached.built.accountedBytes - geometryCache.chargedBytes())
				: preflightLeaves * 768;
			const preflightStoreBytes = relightMode
				? 0
				: preflightLeaves * budget.replicates * admitted.length * 2 * 3 * 8;
			const preflightCgScratch = 11 * preflightLeaves * 8;
			const preflightFieldBytes = preflightLeaves * 3 * 8 * 2;
			const preflightAuxiliary = preflightReceiverBytes + preflightFieldBytes;
			const timelinePhases: CapacityTimelinePhase[] = relightMode
				? [
						{
							name: 'receivers',
							bytes: { gpu: 0, cpu: preflightReceiverBytes },
							residencyClass: 'job-scratch',
						},
						{
							name: 'relight',
							bytes: { gpu: 0, cpu: preflightAuxiliary },
							residencyClass: 'job-scratch',
						},
						{
							name: 'rhs',
							bytes: { gpu: 0, cpu: preflightAuxiliary },
							residencyClass: 'job-scratch',
						},
						{
							name: 'coupled-d1',
							bytes: { gpu: 0, cpu: preflightAuxiliary },
							residencyClass: 'job-scratch',
						},
						{
							name: 'atomic-swap',
							bytes: { gpu: 0, cpu: preflightAuxiliary * 2 },
							residencyClass: 'committed-optical',
						},
					]
				: [
						{
							name: 'receivers',
							bytes: { gpu: 0, cpu: preflightReceiverBytes },
							residencyClass: 'job-scratch',
						},
						{
							name: 'forward',
							bytes: { gpu: 0, cpu: preflightReceiverBytes + preflightStoreBytes },
							residencyClass: 'job-scratch',
						},
						{
							name: 'reconstruction',
							bytes: {
								gpu: 0,
								cpu:
									preflightReceiverBytes +
									preflightStoreBytes +
									preflightCgScratch +
									preflightFieldBytes,
							},
							residencyClass: 'job-scratch',
						},
						{
							name: 'rhs',
							bytes: { gpu: 0, cpu: preflightReceiverBytes + preflightFieldBytes },
							residencyClass: 'job-scratch',
						},
						{
							name: 'coupled-d1',
							bytes: { gpu: 0, cpu: preflightReceiverBytes + preflightFieldBytes },
							residencyClass: 'job-scratch',
						},
						{
							name: 'atomic-swap',
							bytes: { gpu: 0, cpu: (preflightReceiverBytes + preflightFieldBytes) * 2 },
							residencyClass: 'committed-optical',
						},
					];
			const timelineAdmission = sharedCapacity.admitTimeline('g4-caustic-producer', timelinePhases);
			if (!timelineAdmission.ok) {
				labels.add('capacity-admission-refused');
				return refuse(
					'withheld',
					'capacity-admission-refused',
					`phase=${timelineAdmission.refusal.phase} domain=${timelineAdmission.refusal.domain} deficit=${timelineAdmission.refusal.deficitBytes}B`,
				);
			}
			timelineLease = timelineAdmission.lease;
		}
		if (cached) {
			built = cached.built;
			geometryKey = cached.key;
			geometryReused = true;
			cellSizeM = cached.resolvedCellSizeM;
			if (cached.coarsened) labels.add('receiver-coarsened');
		} else {
			for (let size = budget.cellSizeM; size <= patchSizeM * (1 + 1e-9); size *= 2) {
				sliceClock.beginUnit('receiver-geometry');
				const attempt = await buildV1ReceiverGeometryCooperative(
					{
						scene,
						partitionGeneration: `g4-6a:${key}:${size}`,
						coverageRevision: snapshot.coverage.revision,
						contactRevision: snapshot.coverage.contactRevision,
						patchSizeM,
						cellSizeM: size,
						maxLeaves: budget.maxLeaves,
					},
					sliceClock,
					halted,
				);
				sliceClock.endUnit();
				if (!attempt.ok && attempt.reason === 'cancelled') return cancelled();
				if (attempt.ok) {
					const stored = geometryCache.store(geometryDependencies, attempt, size);
					built = stored.built;
					geometryKey = stored.key;
					geometryReused = false;
					cellSizeM = size;
					if (stored.coarsened) labels.add('receiver-coarsened');
					break;
				}
				if (attempt.reason !== 'receiver-leaf-budget-exceeded')
					return refuse('withheld', `receiver-${attempt.reason}`);
				labels.add('receiver-coarsened');
				await yieldTask();
				if (halted()) return cancelled();
			}
		}
		if (!built) return refuse('withheld', 'receiver-leaf-budget-exceeded');
		await yieldTask();
		if (halted()) return cancelled();
		const { mesh, patchBindings, leafPatchKeys } = built;
		geometryCache.pin(true);
		const receiverMeshBytes = mesh.estimatedBytes;
		const receiverWrapperBytes = built.wrapperAccountedBytes;
		const receiverAccountedBytes = built.accountedBytes;
		const leaves = mesh.cells.filter((cell) => cell.isLeaf);
		// True-up the preflight timeline lease with actual built receiver geometry
		// and exact RawMeasureStore / reconstruction estimates BEFORE store allocation.
		if (timelineLease && sharedCapacity) {
			const incrementalReceiverBytes = Math.max(
				0,
				receiverAccountedBytes - geometryCache.chargedBytes(),
			);
			const exactStoreBytes = relightMode
				? 0
				: leaves.length * budget.replicates * admitted.length * 2 * 3 * 8;
			const exactCgScratch = relightMode ? 0 : 11 * leaves.length * 8;
			const exactFieldBytes = leaves.length * 3 * 8 * 2;
			const exactAuxiliary = incrementalReceiverBytes + exactFieldBytes;
			const exactPeak = relightMode
				? exactAuxiliary
				: incrementalReceiverBytes + exactStoreBytes + exactCgScratch + exactFieldBytes;
			// Carry the measured receiver/store/scratch sizes into every later phase so
			// `advancePhase` charges exact budgets, never the stale preflight estimate.
			const exactForward = incrementalReceiverBytes + exactStoreBytes;
			const exactPhaseTable = relightMode
				? [
						{ name: 'relight', bytes: { gpu: 0, cpu: exactAuxiliary } },
						{ name: 'rhs', bytes: { gpu: 0, cpu: exactAuxiliary } },
						{ name: 'coupled-d1', bytes: { gpu: 0, cpu: exactAuxiliary } },
						{ name: 'atomic-swap', bytes: { gpu: 0, cpu: exactAuxiliary * 2 } },
					]
				: [
						{ name: 'forward', bytes: { gpu: 0, cpu: exactForward } },
						{ name: 'reconstruction', bytes: { gpu: 0, cpu: exactPeak } },
						{ name: 'rhs', bytes: { gpu: 0, cpu: exactAuxiliary } },
						{ name: 'coupled-d1', bytes: { gpu: 0, cpu: exactAuxiliary } },
						{ name: 'atomic-swap', bytes: { gpu: 0, cpu: exactAuxiliary * 2 } },
					];
			if (!timelineLease.trueUp({ gpu: 0, cpu: exactPeak }, { phaseTable: exactPhaseTable })) {
				labels.add('capacity-admission-refused');
				const refusal = sharedCapacity.stats().lastRefusal;
				return refuse(
					'withheld',
					'capacity-admission-refused',
					refusal
						? `phase=true-up domain=${refusal.domain} deficit=${refusal.deficitBytes}B`
						: `phase=true-up domain=cpu required=${exactPeak}B`,
				);
			}
			timelineLease.advancePhase(relightMode ? 'relight' : 'forward');
		}
		// WS6 adaptive support: mesh creation registers the support forest and
		// index; attach the matching indexes to the accepted domain for support
		// resolution. Diagnostics stay explicit and never change the mesh.
		const supportRegistration = getRegisteredReceiverMeshSupport(mesh);
		if (supportRegistration && supportRegistration.indexes.length > 0)
			labels.add('ws6-support-index');
		for (const diagnostic of supportRegistration?.diagnostics ?? [])
			labels.add(`ws6-support-${diagnostic.reason}`);
		const domain = createAcceptedDomain(
			snapshot,
			{
				identityVersion: 1,
				partitionGeneration: mesh.partitionGeneration,
				snapshotKey,
				coverageRevision: snapshot.coverage.revision,
				contactRevision: snapshot.coverage.contactRevision,
				leaves: leaves.map((cell) => ({
					leafId: cell.cellId,
					domainKey: cell.domainKey,
					occurrencePath: cell.occurrencePath,
					meshRevision: cell.meshRevision,
					side: cell.side,
					component: cell.component,
					chart: cell.chart,
					bounds: cell.bounds,
					geometricAreaM2: cell.geometricAreaM2,
					coveredAreaM2: cell.coveredAreaM2,
					supportErrorM2: cell.supportErrorM2,
					coverageStatus: cell.coverageStatus,
				})),
			},
			supportRegistration && supportRegistration.indexes.length > 0
				? { supportIndexes: supportRegistration.indexes }
				: undefined,
		);
		const resolveSurfaceAddress = admitForwardSurfaceResolver({
			coverageRevision: snapshot.coverage.revision,
			default: { kind: 'excluded', reason: 'non-receiver-surface' },
			rules: planarResolverRules(mesh, patchBindings),
		});
		phase('receivers');
		if (halted()) return cancelled();
		await yieldTask();
		if (halted()) return cancelled();

		// 3 · Forward transport, sliced and ledger-reserved.
		const ceilings = {
			cpu: sharedCapacity
				? Math.min(sharedCapacity.limits().cpu, budget.cpuBytes)
				: budget.cpuBytes,
			gpu: 0,
		};
		ownership = createOwnershipLedger(snapshot, ceilings);
		let field: ReconstructedReceiverField;
		let reconstruction: CausticReconstructionReport;
		let variability: CausticVariabilityReport;
		let ledger: ReturnType<ReturnType<typeof createOwnershipLedger>['getStatus']>;
		let storeMomentBytes = 0;
		if (relightMode) {
			// WS4b gain-only recombination: retained transport replaces forward
			// transport and reconstruction; geometry, RHS, coupling and atomic
			// publication still run in full.
			const retained = relightEntry!;
			const gainsForRelight = relightGains!;
			sliceClock.beginUnit('relight-recombination');
			const recombined = await recombineRetainedField(retained, gainsForRelight, {
				shouldStop: halted,
				yieldQuantum: yieldTask,
				yieldEvery: 512,
			});
			sliceClock.endUnit();
			if (!recombined.ok && recombined.reason === 'cancelled') return cancelled();
			if (!recombined.ok) return refuse('withheld', `relight-${recombined.reason}`);
			field = recombined.field;
			reconstruction = retained.reconstruction;
			stagedReconstruction = reconstruction;
			// A retained entry may have been sampled at more roots than this
			// progressive stage requested; report the retained design truthfully.
			const recomputed = variabilityFromRetainedStatistics(
				retained.statistics,
				{
					replicates: retained.replicates,
					rootsPerReplicate: retained.rootsPerReplicate,
				},
				gainsForRelight,
			);
			if (!recomputed) return refuse('withheld', 'relight-invalid-gains');
			variability = recomputed;
			stagedVariability = variability;
			retainedStatistics = retained.statistics;
			storeMomentBytes = 0;
			ledger = ownership.getStatus();
			timelineLease?.advancePhase('rhs');
			phase('relight');
			if (halted()) return cancelled();
			await yieldTask();
			if (halted()) return cancelled();
		} else {
			const aperture = computeOpticalSceneAperture(scene);
			const limits = { maxBounces: budget.maxBounces, rouletteStartBounce: 4 };
			const rectEmitters = job.sources.lights.flatMap((l) =>
				l.kind === 'rect' ? [l.emitter] : [],
			);
			const designEpoch = `g4-6a:${key}:${sourcesKey.length}:${hashKey(sourcesKey)}${job.designEpochTag ? `:${job.designEpochTag}` : ''}`;
			const guide = createProducerLaunchGuide({
				scene,
				casters,
				supportKey: mesh.partitionGeneration,
			});
			let guideApplied = false;
			const guideForSource = (source: ForwardTransportContext['source']): LaunchGuide | undefined => {
				if (!guide) return undefined;
				if (source.kind === 'point') {
					guideApplied = true;
					return guide;
				}
				if (source.kind === 'distant' || source.kind === 'sky') {
					const issues = validateLaunchGuideForAperture(guide, {
						center: aperture.center,
						radius: aperture.radius,
						launchDistance: aperture.launchDistance,
					});
					if (issues.length === 0) {
						guideApplied = true;
						return guide;
					}
				}
				return undefined;
			};
			const recipes: ProducerGuideRecipe[] = admitted.map((source) => {
				const launchGuide = guideForSource(source);
				const recipe = deriveForwardProducerRecipe({
					source,
					aperture,
					scene,
					shading,
					resolveSurfaceAddress,
					...(launchGuide ? { launchGuide } : {}),
					...(job.sources.fog?.length ? { fog: job.sources.fog } : {}),
					...(rectEmitters.length ? { rectEmitters } : {}),
					spectral: { mode: 'rgb-control' },
					limits,
				});
				return { source, recipe, launchGuide };
			});
			if (guide && guideApplied) {
				guideKey = guide.key;
				labels.add('ws6-launch-guide');
			} else {
				labels.add('ws6-launch-guide-unavailable');
			}
			const makeTransport = (
				source: ForwardTransportContext['source'],
				plan: SamplingPlan,
				launchGuide: LaunchGuide | undefined,
			): ForwardTransportContext => ({
				scene,
				domain,
				plan,
				source,
				aperture,
				shading,
				...(launchGuide ? { launchGuide } : {}),
				...(rectEmitters.length ? { rectEmitters } : {}),
				...(job.sources.fog?.length ? { fog: job.sources.fog } : {}),
				coverageRevision: snapshot.coverage.revision,
				expectedPartitionGeneration: mesh.partitionGeneration,
				resolveSurfaceAddress,
				spectral: { mode: 'rgb-control' },
				limits,
			});

			// WS6 validation pilot and allocation. The configured budget is the hard
			// resource cap; the pilot is independent (own epochs, randomization ids,
			// store and releases everything before production transport starts).
			const budgetRootsPerSource = budget.replicates * budget.rootsPerReplicate;
			const plannedPerReplicate: Record<string, number> = Object.fromEntries(
				admitted.map((source) => [source.sourceId, budget.rootsPerReplicate]),
			);
			const pilotRoots = Math.min(budget.rootsPerReplicate, 32);
			const pilotReplicates = 1;
			let allocationFailureReason: string | null = null;
			{
				let pilotStore: RawMeasureStore | null = null;
				try {
					const pilotBudget = {
						replicates: pilotReplicates,
						rootsPerReplicate: pilotRoots,
					};
					const pilotEpoch = `${designEpoch}:pilot`;
					const pilotPlans = recipes.map(({ source, recipe }) =>
						planFor(snapshotKey, source, recipe, pilotBudget, pilotEpoch),
					);
					if (pilotRoots >= 2) {
						pilotStore = createRawMeasureStore({
							domain,
							ownership,
							basisLayout: BASIS,
							plans: pilotPlans,
						});
						for (let ci = 0; ci < recipes.length && !allocationFailureReason; ci++) {
							const { source, launchGuide } = recipes[ci]!;
							const transport = makeTransport(source, pilotPlans[ci]!, launchGuide);
							let adaptiveSlice = Math.min(16, Math.max(1, budget.sliceRoots));
							for (let first = 0; first < pilotRoots; ) {
								if (halted()) return cancelled();
								const count = Math.min(adaptiveSlice, pilotRoots - first);
								const startedAt = performance.now();
								sliceClock.beginUnit('forward-pilot');
								const bounds = computeForwardRangeMemoryBoundsForStore({
									store: pilotStore,
									transport,
									replicateId: 'r0',
									count,
								});
								const exec = executeForwardRange({
									transport,
									ownership,
									store: pilotStore,
									snapshot,
									replicateId: 'r0',
									firstOrdinal: first,
									count,
									attemptId: `${id}:pilot:${source.sourceId}:${first}`,
									memory: {
										stagingCpuBytes: bounds.minStagingCpuBytes,
										retainedCpuBytes: bounds.minRetainedCpuBytes,
										ceilings,
										headroomBytes: 0,
										sharedHeadroomOwner: 'g4-ledger',
									},
									shouldCancel: () => halted(),
								});
								const elapsed = performance.now() - startedAt;
								sliceClock.endUnit();
								if (exec.status === 'cancelled') return cancelled();
								if (exec.status !== 'committed') {
									allocationFailureReason = `pilot-${exec.status}`;
									break;
								}
								if (elapsed > 4 && adaptiveSlice > 4)
									adaptiveSlice = Math.max(4, Math.floor(adaptiveSlice / 2));
								first += count;
								await yieldTask();
							}
						}
						if (!allocationFailureReason) {
							const means: Record<string, number[]> = {};
							const covariances: Record<string, number[][]> = {};
							for (const source of admitted) {
								means[source.sourceId] = [0, 0, 0];
								covariances[source.sourceId] = [
									[0, 0, 0],
									[0, 0, 0],
									[0, 0, 0],
								];
							}
							const gains = Object.fromEntries(admitted.map((s) => [s.sourceId, 1]));
							let covarianceOk = true;
							for (const domainKey of domain.listDomainKeys()) {
								const integral = pilotStore.readDomainIntegral({
									domainKey,
									expectedPartitionGeneration: mesh.partitionGeneration,
									functional: { kind: 'basis-channels' },
									sourceFilter: null,
									gains,
								});
								if (integral.status !== 'measured' && integral.status !== 'provisional') {
									allocationFailureReason = `pilot-integral-${integral.status}`;
									break;
								}
								for (const contribution of integral.sourceContributions) {
									const mean = means[contribution.sourceId];
									if (!mean) continue;
									for (let c = 0; c < 3; c++)
										mean[c] = mean[c]! + (contribution.integratedFluxBase[c] ?? 0);
									if (contribution.integratedCovarianceBase.ok) {
										const matrix = contribution.integratedCovarianceBase.fullMatrix;
										const sum = covariances[contribution.sourceId]!;
										for (let i = 0; i < 3; i++)
											for (let j = 0; j < 3; j++)
												sum[i]![j] = sum[i]![j]! + (matrix[i]?.[j] ?? 0);
									} else covarianceOk = false;
								}
							}
							if (!allocationFailureReason && covarianceOk) {
								const vBySource: Record<string, number> = {};
								let pilotAbsolute = 0;
								for (const source of admitted) {
									const mean = means[source.sourceId]!;
									const meanLuma = LUMA[0] * mean[0]! + LUMA[1] * mean[1]! + LUMA[2] * mean[2]!;
									pilotAbsolute += Math.abs(meanLuma);
									const matrix = covariances[source.sourceId]!;
									let variance = 0;
									for (let i = 0; i < 3; i++)
										for (let j = 0; j < 3; j++)
											variance += LUMA[i]! * LUMA[j]! * (matrix[i]?.[j] ?? 0);
									variance *= pilotRoots;
									if (!(Number.isFinite(variance) && variance >= 0)) {
										allocationFailureReason = 'pilot-variance-invalid';
										break;
									}
									vBySource[source.sourceId] = variance;
								}
								if (!allocationFailureReason) {
									const objective = createWs6Objective({
										objectiveId: 'ws6-chart-flux',
										kind: 'flux',
										regionId: mesh.partitionGeneration,
										regionKind: 'chart-component',
										target: 0.03 * pilotAbsolute,
										targetFraction: 0.03,
										pilotScale: pilotAbsolute,
										vBySource,
										sparseSources: [],
										deterministicZeroSources: [],
									});
									if (!objective.ok)
										allocationFailureReason = `objective-${objective.reason}`;
									else {
										const allocated = allocateWs6Targets({
											sources: admitted.map((source) => ({
												sourceId: source.sourceId,
												validationWork: 1,
											})),
											objectives: [objective.objective],
											replicateCount: budget.replicates,
										});
										if (!allocated.ok)
											allocationFailureReason = `allocation-${allocated.reason}`;
										else {
											const nextPlanned: Record<string, number> = {};
											const perSource: CausticAllocationSourceReport[] = [];
											const flags = new Set<string>();
											let cappedAny = false;
											let budgetMisaligned = false;
											for (const allocationSource of allocated.sources) {
												const allocatedRoots = allocationSource.targetRoots;
												let plannedTotal = allocatedRoots;
												let budgetCapped = false;
												if (plannedTotal > budgetRootsPerSource) {
													plannedTotal = budgetRootsPerSource;
													budgetCapped = true;
												}
												const perReplicate = plannedTotal / budget.replicates;
												if (
													!Number.isSafeInteger(perReplicate) ||
													perReplicate <= 0 ||
													perReplicate > budget.rootsPerReplicate
												) {
													budgetMisaligned = true;
													break;
												}
												if (budgetCapped) cappedAny = true;
												nextPlanned[allocationSource.sourceId] = perReplicate;
												for (const flag of allocationSource.unresolvedFlags) flags.add(flag);
												perSource.push({
													sourceId: allocationSource.sourceId,
													allocatedRoots,
													actualRootsPerReplicate: perReplicate,
													budgetCapped,
													sparse:
														allocationSource.sparseFloorApplied ||
														allocationSource.stopLimitedAtSparseFloor ||
														allocationSource.unresolvedFlags.includes('sparse-caster-support') ||
														allocationSource.unresolvedFlags.includes(
															'wholly-unobserved-active-support',
														),
													unresolvedFlags: allocationSource.unresolvedFlags,
												});
											}
											if (budgetMisaligned)
												allocationFailureReason = 'allocation-budget-misaligned';
											else {
												for (const sourceId of Object.keys(nextPlanned))
													plannedPerReplicate[sourceId] = nextPlanned[sourceId]!;
												allocationReport = {
													status: 'allocated',
													reason: null,
													planKey: allocated.productionPlan.planKey,
													pilotReplicates,
													pilotRootsPerReplicate: pilotRoots,
													sources: perSource.sort((a, b) =>
														a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0,
													),
													unresolvedFlags: [...flags].sort(),
													budgetCapped: cappedAny,
												};
												labels.add('ws6-allocation');
												if (cappedAny) labels.add('ws6-allocation-capped');
											}
										}
									}
								}
							}
						}
					} else allocationFailureReason = 'pilot-too-few-roots';
				} finally {
					if (pilotStore && !pilotStore.isReleased()) pilotStore.release();
				}
			}
			if (!allocationReport) {
				allocationReport = {
					status: 'refused',
					reason: allocationFailureReason ?? 'allocation-unavailable',
					planKey: null,
					pilotReplicates,
					pilotRootsPerReplicate: pilotRoots,
					sources: admitted
						.map((source) => ({
							sourceId: source.sourceId,
							allocatedRoots: budgetRootsPerSource,
							actualRootsPerReplicate: budget.rootsPerReplicate,
							budgetCapped: false,
							sparse: false,
							unresolvedFlags: [],
						}))
						.sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0)),
					unresolvedFlags: [],
					budgetCapped: false,
				};
				labels.add('ws6-allocation-refused');
			}
			const contexts = recipes.map(({ source, recipe, launchGuide }) => {
				const plan = planFor(
					snapshotKey,
					source,
					recipe,
					{ replicates: budget.replicates, rootsPerReplicate: plannedPerReplicate[source.sourceId]! },
					designEpoch,
				);
				return { source, plan, launchGuide };
			});
			store = createRawMeasureStore({
				domain,
				ownership,
				basisLayout: BASIS,
				plans: contexts.map((c) => c.plan),
			});
			storeOwned = store;
			for (const { source, plan, launchGuide } of contexts) {
				const transport = makeTransport(source, plan, launchGuide);
				const rootsPerReplicate = plannedPerReplicate[source.sourceId]!;
				for (let r = 0; r < budget.replicates; r++) {
					const replicateId = `r${r}`;
					// C18: start at 16 roots and adapt smoothly between 8 and 64 roots targeting <= 5 ms.
					let adaptiveSlice = Math.min(16, Math.max(1, budget.sliceRoots));
					for (let first = 0; first < rootsPerReplicate; ) {
						if (halted()) return cancelled();
						const count = Math.min(adaptiveSlice, rootsPerReplicate - first);
						const sliceStarted = performance.now();
						sliceClock.beginUnit('forward-transport');
						const bounds = computeForwardRangeMemoryBoundsForStore({
							store: store!,
							transport,
							replicateId,
							count,
						});
						const exec = executeForwardRange({
							transport,
							ownership,
							store: store!,
							snapshot,
							replicateId,
							firstOrdinal: first,
							count,
							attemptId: `${id}:${source.sourceId}:${replicateId}:${first}`,
							memory: {
								stagingCpuBytes: bounds.minStagingCpuBytes,
								retainedCpuBytes: bounds.minRetainedCpuBytes,
								ceilings,
								headroomBytes: 0,
								sharedHeadroomOwner: 'g4-ledger',
							},
							shouldCancel: () => halted(),
						});
						const sliceElapsed = performance.now() - sliceStarted;
						sliceClock.endUnit();
						// C18: keep forward slices comfortably under 4 ms soft / 16 ms watchdog.
						const maxAdaptiveSlice = Math.min(16, Math.max(4, budget.sliceRoots));
						if (sliceElapsed > 4 && adaptiveSlice > 4) {
							adaptiveSlice = Math.max(4, Math.floor(adaptiveSlice / 2));
						} else if (sliceElapsed < 2 && adaptiveSlice < maxAdaptiveSlice) {
							adaptiveSlice = Math.min(maxAdaptiveSlice, adaptiveSlice * 2);
						}
						if (exec.status === 'cancelled') return cancelled();
						if (exec.status !== 'committed') {
							labels.add(`forward-${exec.status}`);
							for (const label of exec.labels) labels.add(label);
							return refuse('withheld', `forward-${exec.status}`, exec.reason);
						}
						for (const label of exec.labels) labels.add(label);
						first += count;
						roots += count;
						slices += 1;
						observers.onSlice?.(source.sourceId, r, count);
						await yieldTask();
					}
				}
			}
			timelineLease?.advancePhase('reconstruction');
			phase('forward');
			if (halted()) return cancelled();
			await yieldTask();
			if (halted()) return cancelled();

			// 4 · Reconstruction: WS6 `ws6-neumann-1` operator over the committed raw field.
			const gains = Object.fromEntries(admitted.map((s) => [s.sourceId, 1]));
			// Note 1: read the live store in place. The worker serialises every commit
			// and read of this store, so a retained snapshot (a full second copy of its
			// moments under the same ledger) buys no isolation here.
			const live = store!;
			const reader: RawMeasureReader = {
				generation: live.getGeneration(),
				residentHoldingId: null,
				isReleased: () => live.isReleased(),
				release: () => live.release(),
				getCommittedCounts: () => live.getCommittedCounts(),
				deriveReplayMetadata: (sourceId) => live.deriveReplayMetadata(sourceId),
				readRawMeasure: (request) => live.readRawMeasure(request),
				readDomainIntegral: (request) => live.readDomainIntegral(request),
			};
			sliceClock.beginUnit('raw-field');
			const raw = await resolveRawReceiverFieldFromReaderCooperative(
				{
					reader,
					mesh,
					functional: { kind: 'basis-channels' },
					sourceFilter: null,
					gains,
					expectedPartitionGeneration: mesh.partitionGeneration,
				},
				sliceClock,
				halted,
			);
			sliceClock.endUnit();
			if (!raw.ok && raw.reason === 'cancelled') return cancelled();
			if (!raw.ok) return refuse('withheld', `raw-${raw.reason}`);
			const committed = live.getCommittedCounts();
			const committedBySource: Record<string, number[]> = {};
			for (const source of admitted) {
				committedBySource[source.sourceId] = committed.bySourceReplicate
					.filter((entry) => entry.sourceId === source.sourceId)
					.sort((a, b) => (a.replicateId < b.replicateId ? -1 : a.replicateId > b.replicateId ? 1 : 0))
					.map((entry) => entry.roots);
			}
			sliceClock.beginUnit('ws6-reconstruction');
			const reconstructed = buildWs6ReconstructedField({
				mesh,
				raw: raw.field,
				committedBySource,
				sourceIds: admitted.map((source) => source.sourceId),
			});
			sliceClock.endUnit();
			if (!reconstructed.ok) {
				labels.add(reconstructed.label);
				labels.add('ws6-reconstruction-failed');
				return refuse(
					'withheld',
					`ws6-reconstruction-${reconstructed.reason}`,
					reconstructed.message,
				);
			}
			field = reconstructed.field;
			reconstruction = reconstructed.report;
			stagedReconstruction = reconstruction;
			await yieldTask();
			if (halted()) return cancelled();
			// Retain per-source domain-integral moments (flux vector + covariance full
			// matrix) so gain-scaled statistics recompute exactly without retracing.
			const retainedMoments: RetainedSourceMoment[] = [];
			for (const source of admitted) {
				const fluxVec: [number, number, number] = [0, 0, 0];
				const covarianceSum = [
					[0, 0, 0],
					[0, 0, 0],
					[0, 0, 0],
				];
				let covarianceOkAny = false;
				let estimator: string | null = null;
				let samplingLaw: string | null = null;
				let rootsStat = 0;
				let baseGain = 1;
				for (const domainKey of domain.listDomainKeys()) {
					const integral = live.readDomainIntegral({
						domainKey,
						expectedPartitionGeneration: mesh.partitionGeneration,
						functional: { kind: 'basis-channels' },
						sourceFilter: [source.sourceId],
						gains: { [source.sourceId]: 1 },
					});
					if (integral.status !== 'measured' && integral.status !== 'provisional') continue;
					const contribution = integral.sourceContributions[0];
					if (!contribution) continue;
					rootsStat = Math.max(rootsStat, contribution.roots);
					baseGain = contribution.baseGain;
					for (let c = 0; c < 3; c++)
						fluxVec[c] = fluxVec[c]! + (contribution.integratedFluxBase[c] ?? 0);
					const covariance = contribution.integratedCovarianceBase;
					if (covariance.ok) {
						covarianceOkAny = true;
						estimator = covariance.estimator;
						samplingLaw = covariance.samplingLawKind;
						for (let i = 0; i < 3; i++)
							for (let j = 0; j < 3; j++)
								covarianceSum[i]![j] = covarianceSum[i]![j]! + covariance.fullMatrix[i]![j]!;
					}
				}
				retainedMoments.push({
					sourceId: source.sourceId,
					roots: rootsStat,
					baseGain,
					integratedFluxBase: fluxVec,
					integratedCovarianceBase: covarianceOkAny ? covarianceSum : null,
					covarianceEstimator: estimator,
					covarianceSamplingLaw: samplingLaw,
				});
			}
			const tracedRootsPerReplicate = [
				...new Set(admitted.map((source) => plannedPerReplicate[source.sourceId]!)),
			];
			const recomputedVariability = variabilityFromRetainedStatistics(retainedMoments, {
				replicates: budget.replicates,
				rootsPerReplicate:
					tracedRootsPerReplicate.length === 1
						? tracedRootsPerReplicate[0]!
						: budget.rootsPerReplicate,
			});
			if (!recomputedVariability) return refuse('withheld', 'variability-invalid-gains');
			variability = recomputedVariability;
			stagedVariability = variability;
			retainedStatistics = retainedMoments;
			ledger = ownership.getStatus();
			storeMomentBytes = leaves.length * budget.replicates * admitted.length * 2 * 3 * 8;
			releaseStore();
			timelineLease?.advancePhase('rhs');
			phase('reconstruction');
			if (halted()) return cancelled();
			await yieldTask();
			if (halted()) return cancelled();
		}

		// 5 · Coupling (D1-coupled) or explicit studio/no-D1 readback.
		const reflectanceByDrawable = new Map(job.reflectance);
		const reflectance = new Map<string, { rho: Rgb }>();
		for (const occurrence of scene.occurrences.values())
			for (const material of occurrence.materials) {
				const entry = material?.drawableId ? reflectanceByDrawable.get(material.drawableId) : null;
				if (material && entry) reflectance.set(material.id, { rho: [...entry.rho] as Rgb });
			}
		const identity: DiffuseCausticIdentity = {
			snapshotKey,
			partitionGeneration: mesh.partitionGeneration,
			coverageRevision: mesh.coverageRevision,
			contactRevision: mesh.contactRevision,
			basisKey: basisLayoutKey(BASIS),
		};
		let readback: CausticWorldLabReadback;
		let combined: DiffuseResult | null = null;
		let rhsResidentBytes = 0;
		let capacityPeakCpuBytes = 0;
		if (route === 'studio-no-d1') {
			// Explicit route: no D1 solve or coupled bounce. G3's explicit integrator
			// owns subsequent diffuse bounces; this readback carries local Q only.
			const studioReadback = buildStudioWorldReadback({
				field,
				mesh,
				bindings: patchBindings,
				leafPatchKeys,
				reflectance,
				identity,
				labels: [...labels],
			});
			if (!studioReadback.ok)
				return refuse('withheld', `readback-${studioReadback.reason}`, studioReadback.message);
			readback = studioReadback.readback;
			phase('studio-readback');
			if (halted()) return cancelled();
		} else {
			// Coupling with the settled D1 solve on its own patch set.
			// WS5/C4: awaitable D1 settle (zero polling when `waitUntilIdle` is provided).
			if (d1.waitUntilIdle) {
				const ready = await d1.waitUntilIdle(halted);
				if (!ready || halted()) return cancelled();
			} else {
				while (d1.busy()) {
					if (halted()) return cancelled();
					await yieldTask();
				}
			}
			if (!d1.closure(epoch, sourcesKey)) {
				if (halted()) return cancelled();
				return { status: 'superseded', epoch, reason: 'd1-unsettled' };
			}
			const set = d1.patches(epoch, sourcesKey);
			if (!set) return { status: 'superseded', epoch, reason: 'd1-superseded' };
			sliceClock.beginUnit('rhs');
			const rhs = await buildCausticQOnlyRhsCooperative(
				{
					mesh,
					field,
					set,
					bindings: patchBindings,
					reflectance: reflectance as ReflectanceTable,
					identity,
					expected: identity,
					expectedChannelUnits: ['rgb', 'rgb', 'rgb'],
					sourceUnits: snapshot.units.source,
					expectedSourceUnits: snapshot.units.source,
					isLive: () => ({ live: !halted(), reason: 'superseded' }),
				},
				sliceClock,
				halted,
			);
			sliceClock.endUnit();
			if (!rhs.ok && rhs.reason === 'cancelled') return cancelled();
			if (!rhs.ok) return refuse('withheld', `rhs-${rhs.reason}`, rhs.message);
			await yieldTask();
			if (halted()) return cancelled();
			if (!capacity) capacity = createOpticalCapacity({ cpu: budget.cpuBytes, gpu: 0 });
			const resident = createCausticRhsResident({
				capacity,
				ownership,
				snapshot,
				result: rhs,
				capacityOwner: 'g4-caustic-rhs',
			});
			if (!resident.ok) return refuse('withheld', `rhs-${resident.reason}`, resident.message);
			rhsResidentBytes = resident.resident.reservedBytes;
			timelineLease?.advancePhase('coupled-d1');
			phase('rhs');
			let combinedOutcome: Awaited<ReturnType<CausticD1Host['run']>>;
			try {
				const request = causticRhsToDiffuseRequest(rhs, {
					bytes: resident.resident.reservedBytes,
					isLive: () => resident.resident.isLive(),
				});
				combinedOutcome = await d1.run(id, epoch, {
					options: job.options,
					reflectance: job.reflectance,
					sources: job.sources,
					receivers: [],
					gatherRays: 0,
					patches: true,
					caustic: request,
				});
			} finally {
				resident.resident.release();
			}
			if (combinedOutcome.status !== 'published') {
				if (halted()) return cancelled();
				return { status: 'superseded', epoch, reason: 'd1-superseded' };
			}
			const combinedResult = combinedOutcome.result as unknown as DiffuseResult;
			const ordinary = ordinaryBaselineResult(combinedOutcome.result);
			if (!ordinary) {
				// Deterministic D1 non-injection is a retained refusal, not transient
				// scheduling supersession: D1 omits the ordinary baseline whenever the
				// caustic RHS is not injected (`off`/`withheld`). Classifying it as
				// superseded would set retryAfter and stall edits that keep D1's serial.
				if (combinedResult.caustic?.status === 'off')
					return refuse('absent', combinedResult.caustic.reason ?? 'zero-caustic-rhs');
				if (combinedResult.caustic?.status === 'withheld')
					return refuse('withheld', combinedResult.caustic.reason ?? 'caustic-withheld');
				return { status: 'superseded', epoch, reason: 'ordinary-baseline-unavailable' };
			}
			const coupled = buildCausticWorldReadback({
				ordinary,
				combined: combinedResult,
				identity,
			});
			if (!coupled.ok) return refuse('withheld', `readback-${coupled.reason}`);
			readback = coupled.readback;
			combined = combinedResult;
			capacityPeakCpuBytes = capacity.stats().peak.cpu;
			phase('coupled-d1');
			if (halted()) return cancelled();
		}
		if (timelineLease) {
			timelineLease.commit(
				{ gpu: 0, cpu: receiverAccountedBytes + fieldBytes(field) * 2 },
				'committed-optical',
			);
			// Release the producer phase lease before retaining the reproducible
			// cache entry, so retention admission is not charged for double-holding
			// the same field bytes while still accounting for live old generations.
			timelineLease.release();
			timelineLease = null;
		}

		// 6 · WS4b retention (gain-only reuse). The full path retains the traced
		// field after releasing job scratch; the relight path already holds the
		// active entry and reports the gains/statistics it recombined.
		let retainedEntry: RetainedRelightEntry | null = relightEntry;
		let retainedFieldSharedBytes = 0;
		if (relightEntry && relightGains) {
			const fingerprint = relightContext?.fingerprint ?? relightEntry.fingerprint;
			retainedFieldSharedBytes = relightStore
				? relightStore.sharedFieldBytes(relightEntry.id, field)
				: 0;
			relightReport = {
				mode: 'recombined',
				outcome: 'recombined',
				transportFingerprint: fingerprint,
				topK: relightEntry.topK,
				retainedChannels: relightEntry.retainedChannels,
				residualSources: relightEntry.residualSources,
				retainedBytes: relightEntry.retainedBytes,
				retainedFieldBytes: retainedFieldSharedBytes,
				retainedEntryId: relightEntry.id,
				retainedRootsPerReplicate: relightEntry.rootsPerReplicate,
				gains: { ...relightGains },
				statisticsRecomputed: true,
				forwardSkipped: true,
				missReason: null,
				retainedMomentBytes: plainDataAccountedBytes(relightEntry.statistics),
				recomputeCostMs: relightEntry.recomputeCostMs,
			};
		} else if (relightStore && relightContext) {
			const measuredRecomputeCostMs = (timings.forward ?? 0) + (timings.reconstruction ?? 0);
			const retention = relightStore.retain({
				context: relightContext,
				field,
				sourcesInOrder: sourceIds,
				statistics: retainedStatistics,
				reconstruction,
				recomputeCostMs: measuredRecomputeCostMs,
			});
			if (retention.ok) {
				retainedEntry = retention.entry;
				retainedFieldSharedBytes = retention.entry.retainedFieldBytes;
				labels.add('relight-retained');
				if (retainedEntry.residualSources.length > 0) labels.add('relight-residual-bucket');
			} else {
				labels.add(`relight-retention-${retention.reason}`);
			}
			relightReport = {
				mode: 'traced',
				outcome: retention.ok ? 'retained' : 'retention-refused',
				transportFingerprint: relightContext.fingerprint,
				topK: retention.ok ? retainedEntry!.topK : relightTopK,
				retainedChannels: retainedEntry?.retainedChannels ?? [],
				residualSources: retainedEntry?.residualSources ?? [],
				retainedBytes: retainedEntry?.retainedBytes ?? 0,
				retainedFieldBytes: retainedFieldSharedBytes,
				retainedEntryId: retainedEntry?.id ?? null,
				retainedRootsPerReplicate: retainedEntry?.rootsPerReplicate ?? null,
				gains: Object.fromEntries(sourceIds.map((sourceId) => [sourceId, 1])),
				statisticsRecomputed: false,
				forwardSkipped: false,
				missReason: relightMissReason,
				retainedMomentBytes: plainDataAccountedBytes(retainedStatistics),
				recomputeCostMs: retainedEntry?.recomputeCostMs ?? 0,
			};
		} else {
			relightReport = {
				mode: 'traced',
				outcome: 'retention-unavailable',
				transportFingerprint: null,
				topK: relightTopK,
				retainedChannels: [],
				residualSources: [],
				retainedBytes: 0,
				retainedFieldBytes: 0,
				retainedEntryId: null,
				retainedRootsPerReplicate: null,
				gains: Object.fromEntries(sourceIds.map((sourceId) => [sourceId, 1])),
				statisticsRecomputed: false,
				forwardSkipped: false,
				missReason: 'no-relight-store',
				retainedMomentBytes: plainDataAccountedBytes(retainedStatistics),
				recomputeCostMs: 0,
			};
		}
		if (sharedCapacity)
			capacityPeakCpuBytes = Math.max(capacityPeakCpuBytes, sharedCapacity.stats().peak.cpu);

		const candidate: CausticCandidatePayload = {
			readback,
			field,
			mesh,
			bindings: patchBindings,
			...(retainedEntry
				? {
						retentionId: retainedEntry.id,
						retainedFieldBytes: retainedFieldSharedBytes,
					}
				: {}),
		};
		const memory: CausticMemoryReport = {
			ledgerPeakLiveCpuBytes: ledger.peakLiveBytes.cpu,
			ledgerPeakReservedCpuBytes: ledger.peakReservedBytes.cpu,
			storeMomentBytes,
			receiverLeaves: leaves.length,
			receiverFaceLinks: mesh.faceLinks.length,
			receiverMeshBytes,
			receiverWrapperBytes,
			receiverAccountedBytes,
			graphAdjacencyBytes: 48 * mesh.faceLinks.length,
			cgTemporaryBytes: 11 * leaves.length * 8,
			fieldBytes: fieldBytes(field) * 2,
			rhsResidentBytes,
			d1RetainedBytes: combined?.work.memory?.retained ?? 0,
			d1PeakBytes: combined?.work.memory?.peak ?? 0,
			transferBytesModeled: modeledTransferBytes(candidate),
			retainedChannels: retainedEntry?.retainedChannels.length ?? 0,
			retainedEntryBytes: retainedEntry?.retainedBytes ?? 0,
			retainedFieldSharedBytes,
			retainedResidualSources: retainedEntry?.residualSources.length ?? 0,
			relightForwardSkipped: relightEntry !== null,
			relightRecombinedCells: relightEntry ? field.cellIds.length : 0,
			capacityPeakCpuBytes,
			capacityCeilingCpuBytes: budget.cpuBytes,
			denseQualificationMatrixBytes: 0,
		};
		if (combined && combined.quality !== 'qualified') labels.add(`d1-${combined.quality}`);
		return {
			status: 'published',
			epoch,
			sourcesKey,
			candidate,
			identity,
			reflectance: [...reflectance],
			casterKey: casters.join('|'),
			maxCasterRoughness: scan.maxRoughness,
			report: report({ memory, variability, reconstruction }),
		};
	} finally {
		release();
	}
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

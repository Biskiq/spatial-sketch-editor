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
 *     replicates); root ranges of at most `sliceRoots` are reserved through
 *     the ownership ledger, traced, committed whole, and yielded between.
 *  4. **Reconstruction.** Neumann diffusion (Stage 2b/5c), or the identity
 *     estimator where diffusion moves more patch-level flux than U2 admits.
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
import type { MemoryLedger } from '../diffuse/memory';
import type { DiffuseOptions, DiffuseSources, ReflectanceTable, Rgb } from '../diffuse/types';
import { DISTANT_ANGULAR_RADIUS } from '../transport/lights';
import type { OpticalScene } from '../optics/scene';
import { dielectricSceneSignature } from '../optics/query';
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
import { computeOpticalSceneAperture, createSkyCasterGuide } from './forward-aperture';
import { computeForwardRangeMemoryBoundsForStore, executeForwardRange } from './forward-executor';
import {
	admitForwardSurfaceResolver,
	type ForwardPlanarChart,
	type ForwardSurfaceResolverRule,
} from './forward-receiver-resolver';
import {
	admitForwardSources,
	type ForwardSkyField,
	type ForwardSourceCandidate,
} from './forward-source-admission';
import { rehydrateSkyRadianceMap } from '../atmosphere/spectral/field';
import type { SkyInput } from '../skylight/atlas';
import type { Vec3 } from '../atmosphere/types';
import {
	deriveForwardProducerRecipe,
	type ForwardTransportContext,
} from './forward-surface-address';
import { createRawMeasureStore } from './measure-store';
import type { RawMeasureReader, RawMeasureStore } from './measure-types';
import { createOwnershipLedger } from './ownership';
import { createDefaultBandwidthPlanCooperative } from './receiver-bandwidth';
import {
	resolveRawReceiverFieldFromReaderCooperative,
	reconstructReceiverFieldFromRawCooperative,
} from './receiver-bridge';
import { plainDataAccountedBytes, type ReceiverMesh } from './receiver-coverage';
import type { ReconstructedReceiverField } from './receiver-reconstruction';
import {
	buildV1ReceiverGeometryCooperative,
	type V1PatchChartBinding,
	type V1ReceiverGeometryResult,
} from './receiver-v1-geometry';
import { createSamplingPlan, type SamplingPlan } from './sampling-plan';
import { acceptedSnapshotKey, createAcceptedSnapshot, type AcceptedSnapshot } from './snapshot';
import { G4_SPECTRAL_VERSION, G4_UNITS_VERSION } from './contract';
import { basisLayoutKey, createBasisLayout, type FieldUnits, type SourceUnits } from './units';
import { projection } from '../transport/spectrum';
import {
	DEFAULT_SPECTRAL_BASIS,
	DEFAULT_SPECTRAL_PRODUCTION_CONTRACT,
	DEFAULT_SPECTRAL_SAMPLING,
	SPECTRAL_MEASURE_TAG,
	createSpectralReplayIdentity,
	spectralStorageSizing,
	type SpectralReplayIdentity,
} from './spectral-contract';
import type { EyeDispersiveReplayInput } from './eye-transport';
import { validateDispersiveEyeReplayInput } from './spectral-eye-suffix';
import {
	reportProductionReceiverFamilies,
	type ProductionReceiverFamilyReport,
} from './receiver-families';
import {
	createProductionUCollector,
	productionUStoreAccountedBytes,
	type ProductionUCollector,
	type ProductionUStoreOutcome,
} from './production-u-store';
import type { UReceiverStore, UReceiverStoreIdentity } from './u-receiver';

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
	 * Store moment bytes for the active layout: spectral-first uses the packed
	 * raw moment/covariance sizing for dimension D (spectralStorageSizing);
	 * RGB control uses leaves × replicates × sources × 2 × 3 × 8. Derived from
	 * counts; the ledger peak above is the charged figure.
	 */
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
	readonly crossDomainCovariance: 'omitted';
};

export type CausticReconstructionReport = {
	readonly selected: 'neumann-diffusion' | 'identity';
	readonly reason: string;
	/** Patch-level relative L1 between Neumann and identity (null if Neumann failed). */
	readonly patchRelativeL1: number | null;
	/** The U2 L1 bound this selection reuses (unchanged; not a new criterion). */
	readonly bound: number;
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
	readonly cellSizeM: number | null;
	readonly roots: number;
	readonly slices: number;
	readonly timingsMs: Readonly<Record<string, number>>;
	readonly memory: CausticMemoryReport | null;
	readonly variability: CausticVariabilityReport | null;
	readonly reconstruction: CausticReconstructionReport | null;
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

export const CAUSTIC_RGB_BASIS = createBasisLayout({
	layoutVersion: 1,
	dimension: 3,
	channels: [
		{ id: 'r', kind: 'linear-rgb', signed: false, unit: 'rgb' },
		{ id: 'g', kind: 'linear-rgb', signed: false, unit: 'rgb' },
		{ id: 'b', kind: 'linear-rgb', signed: false, unit: 'rgb' },
	],
});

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

/** Lat-long threshold of the G4 sky-field encoding (24 azimuth × 12 elevation cells). */
export const SKY_FIELD_COLUMNS = 24;
export const SKY_FIELD_ROWS = 12;

/**
 * Encode the frozen D1 sky radiance map into the complete G4 `ForwardSkyField`
 * contract. Cell centres follow `evaluateForwardSkyField` / `skySamplerFor`:
 * theta = acos(d.y) from +Y, phi = atan2(d.z, d.x). Returns null if any sample
 * is non-finite or negative, so an unencodable sky is never fabricated.
 */
export function forwardSkyFieldFromInput(sky: SkyInput): ForwardSkyField | null {
	const field = rehydrateSkyRadianceMap(sky.field);
	const rgb = new Array<number>(SKY_FIELD_COLUMNS * SKY_FIELD_ROWS * 3);
	for (let j = 0; j < SKY_FIELD_ROWS; j++) {
		const theta = ((j + 0.5) / SKY_FIELD_ROWS) * Math.PI;
		const sinT = Math.sin(theta);
		const cosT = Math.cos(theta);
		for (let i = 0; i < SKY_FIELD_COLUMNS; i++) {
			const phi = ((i + 0.5) / SKY_FIELD_COLUMNS) * 2 * Math.PI;
			const direction: Vec3 = [sinT * Math.cos(phi), cosT, sinT * Math.sin(phi)];
			const sample = field.sample(direction) as readonly number[];
			for (let c = 0; c < 3; c++) {
				const value = sample[c] ?? 0;
				if (!Number.isFinite(value) || value < 0) return null;
				rgb[(j * SKY_FIELD_COLUMNS + i) * 3 + c] = value;
			}
		}
	}
	return { kind: 'lat-long-grid', columns: SKY_FIELD_COLUMNS, rows: SKY_FIELD_ROWS, rgb };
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
		if (field) candidates.push({ kind: 'sky', sourceId: 'sky', field });
		else untransported.push('sky');
	}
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

function buildSnapshot(
	scene: OpticalScene,
	epoch: Epoch,
	revision: string,
	sourceUnits: SourceUnits,
): AcceptedSnapshot {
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
		units: fieldUnits(sourceUnits),
		participants,
		coverage: {
			revision: `v1-cov:${key}`,
			contactRevision: `v1-contact:${key}`,
			complete: true,
			errors: [],
		},
	} as unknown as AcceptedSnapshot);
}

function planFor(
	snapshotKey: string,
	source: ForwardTransportContext['source'],
	recipe: ReturnType<typeof deriveForwardProducerRecipe>,
	budget: CausticBudget,
	designEpoch: string,
	spectral: CausticSpectralMode,
): SamplingPlan {
	const replicates = Array.from({ length: budget.replicates }, (_, i) => ({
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
		units: spectral === 'spectral-first' ? DEFAULT_SPECTRAL_BASIS.units : rgbUnits(),
		...(spectral === 'spectral-first'
			? {
					spectralSampling: {
						kind: 'full-domain-sampling' as const,
						minNm: 380,
						maxNm: 780,
						expectedLane: 0,
					},
				}
			: {}),
		baseGain: source.storedGain,
		shapeKey: `${source.kind}:${source.sourceId}`,
		spectrumKey: spectral === 'spectral-first' ? 'spectral-dual-rec709' : 'rgb-linear-rec709',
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
			count: budget.rootsPerReplicate,
			samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
		})),
	});
}

/**
 * Patch-level relative L1 disagreement between the Neumann and identity
 * estimators on D1 patches: where Neumann moves flux across D1 patches by more
 * than `U2_L1_BOUND` relative to identity, the guard falls back to the
 * conservative identity estimator. This is an estimator-disagreement guard
 * (`neumann` vs `identity`), not a proof of U2 ground-truth error.
 */
function patchRelativeL1(
	a: ReconstructedReceiverField,
	b: ReconstructedReceiverField,
	leafPatchKeys: Readonly<Record<string, string>>,
): number {
	const fluxA = new Map<string, number>();
	const fluxB = new Map<string, number>();
	for (const id of a.cellIds) {
		const patch = leafPatchKeys[id] ?? id;
		const ca = a.cells[id]!;
		const cb = b.cells[id];
		const la = ca.coveredAreaM2 * luminance(ca.combinedValues);
		const lb = cb ? cb.coveredAreaM2 * luminance(cb.combinedValues) : 0;
		fluxA.set(patch, (fluxA.get(patch) ?? 0) + la);
		fluxB.set(patch, (fluxB.get(patch) ?? 0) + lb);
	}
	let diff = 0;
	let total = 0;
	for (const [patch, value] of fluxB) {
		diff += Math.abs((fluxA.get(patch) ?? 0) - value);
		total += Math.abs(value);
	}
	return total > 0 ? diff / total : 0;
}

/** Patch-level relative L1 estimator-disagreement threshold (reuses U2's 0.08 bound). */
export const U2_L1_BOUND = 0.08;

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
		productionUStoreAccountedBytes(payload.uStore ?? null) +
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
	const spectralMode: CausticSpectralMode =
		job.spectral === 'rgb-control' ? 'rgb-control' : 'spectral-first';
	const spectralFirst = spectralMode === 'spectral-first';
	// Production spectral-first uses the canonical basis/sampling; RGB control
	// keeps the legacy linear comparison basis.
	const basis = spectralFirst ? DEFAULT_SPECTRAL_BASIS.layout : CAUSTIC_RGB_BASIS;
	const spectralSampling = spectralFirst ? DEFAULT_SPECTRAL_SAMPLING : null;
	const sourceUnits = spectralFirst ? DEFAULT_SPECTRAL_BASIS.units : rgbUnits();
	const spectralConfig = spectralFirst
		? ({
				mode: 'full-domain-sampling',
				spectralBasisId: DEFAULT_SPECTRAL_BASIS.basisId,
				measureTag: SPECTRAL_MEASURE_TAG,
			} as const)
		: ({ mode: 'rgb-control' } as const);
	const receiverFamilies = reportProductionReceiverFamilies(job.shading, spectralMode);
	const modes = selectCausticModes();
	const timings: Record<string, number> = {};
	const labels = new Set<string>();
	for (const family of receiverFamilies) {
		for (const label of family.labels) labels.add(label);
		if (!family.qualified) labels.add(`receiver-family-withheld:${family.materialId}`);
	}
	if (spectralFirst) {
		labels.add('spectral-first');
		labels.add('linear-spectral-first');
		labels.add('display-projection-e2');
	} else {
		labels.add('rgb-control');
		labels.add('linear-rgb-comparison-control');
	}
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
	let timelineExactPhases: CapacityTimelinePhase[] | null = null;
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
	let casterAdmission: CausticCasterAdmission[] = [];
	let sourceIds: string[] = [];
	let untransported: string[] = [];
	let cellSizeM: number | null = null;
	let roots = 0;
	let slices = 0;
	let detail: string | null = null;
	let stagedReconstruction: CausticReconstructionReport | null = null;
	let stagedVariability: CausticVariabilityReport | null = null;
	let retainedStatistics: readonly RetainedSourceMoment[] = [];
	let uCollector: ProductionUCollector | null = null;
	let uStoreOutcome: ProductionUStoreOutcome | null = null;
	let admittedDispersiveReplay: EyeDispersiveReplayInput | null = null;
	let replayIdentity: SpectralReplayIdentity | null = null;
	let dielectricKey = '';
	let casterRevisionKey = '';
	let dispersiveReplayReport: CausticDispersiveReplayReport = {
		required: false,
		admitted: false,
		reason: null,
		quadratureId: null,
		replayManifestKey: null,
		nodeCount: null,
		identityKey: null,
		dielectricKey: '',
		casterKey: '',
	};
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
		receiverFamilies,
		dispersiveReplay: dispersiveReplayReport,
		spectral: {
			mode: spectralMode,
			basisId: spectralFirst ? DEFAULT_SPECTRAL_PRODUCTION_CONTRACT.basisId : 'linear-rgb-control',
			basisKey: spectralFirst
				? DEFAULT_SPECTRAL_PRODUCTION_CONTRACT.layoutKey
				: basisLayoutKey(basis),
			dimension: basis.dimension,
			measureTag: spectralFirst ? DEFAULT_SPECTRAL_PRODUCTION_CONTRACT.measureTag : null,
			samplingKey: spectralSampling?.key ?? null,
			responsePolicy: spectralFirst
				? 'spectral-first-display-projection'
				: 'rgb-comparison-control',
		},
		lifecycle: {
			route,
			receiverGeometryKey: geometryKey,
			receiverGeometryReused: geometryReused,
			receiverGeometryCache: geometryCache.stats(),
			relight: lifecycleRelight(),
		},
		modes,
		casters,
		casterAdmission,
		transmissionFallback: labels.has('preview-approx-transmission')
			? 'preview-approx-transmission'
			: null,
		sources: sourceIds,
		untransported,
		cellSizeM,
		roots,
		slices,
		timingsMs: { ...timings, total: performance.now() - started },
		memory: extra.memory ?? null,
		variability: extra.variability ?? stagedVariability,
		reconstruction: extra.reconstruction ?? stagedReconstruction,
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
		// A1/A11: while G4 holds no current result for a dielectric caster, the
		// labelled raster transmission stands in. Presentation only; never D1 input.
		if (casterAdmission.some((entry) => entry.kind === 'dielectric'))
			labels.add('preview-approx-transmission');
		if (message) detail = message;
		return { status, epoch, sourcesKey, reason, report: report() };
	};

	if (!scene.current(epoch)) return { status: 'superseded', epoch, reason: 'obsolete-acceptance' };
	if (stopped()) return cancelled();
	// Snapshot commits mutate an OpticalScene in place; release any retained
	// geometry from another epoch before an early admission exit can return.
	geometryCache.invalidateStaleEpoch(key);
	const shading = new Map(job.shading);
	// 1 · Admission (WS1c per-caster) with the WS4b relight transport key.
	const shadingByMaterialId = new Map<string, SurfaceShading>();
	for (const occurrence of scene.occurrences.values())
		for (const material of occurrence.materials) {
			if (!material?.drawableId) continue;
			const surface = shading.get(material.drawableId);
			if (surface) shadingByMaterialId.set(material.id, surface);
		}
	const patchSizeM = job.options.patch ?? 0.5;
	const snapshot = buildSnapshot(scene, epoch, job.revision, sourceUnits);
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

	const scan = scanCausticCasters(scene, shading);
	casterAdmission = scan.admission;
	dielectricKey = dielectricSceneSignature(scene);
	casterRevisionKey = scan.admission
		.map((entry) =>
			[
				entry.kind,
				entry.caster,
				entry.occurrencePath ?? '',
				entry.revision,
				entry.materials.join(','),
				entry.admitted ? 'admitted' : `refused:${entry.reason ?? ''}`,
			].join('|'),
		)
		.sort()
		.join('\n');
	const admittedDispersive =
		scan.admission.some((entry) => {
			if (entry.kind !== 'dielectric' || !entry.admitted || !entry.occurrencePath) return false;
			const solid = scene.occurrences.get(entry.occurrencePath)?.solid;
			return (
				solid?.status === 'qualified' &&
				solid.medium.refraction.kind === 'cauchy' &&
				solid.medium.refraction.b > 0
			);
		});
	for (const entry of casterAdmission) {
		if (entry.admitted) continue;
		labels.add(`caster-refused:${entry.reason}`);
		if (entry.kind === 'dielectric') labels.add('preview-approx-transmission');
	}
	if (scan.admission.some((entry) => entry.kind === 'dielectric' && entry.admitted)) {
		labels.add('dielectric-caster-active');
	}
	if (job.dispersiveReplay) {
		const issues = validateDispersiveEyeReplayInput(job.dispersiveReplay);
		if (issues.length) {
			labels.add('dispersive-replay-invalid');
			dispersiveReplayReport = {
				required: admittedDispersive,
				admitted: false,
				reason: 'dispersive-replay-invalid',
				quadratureId: null,
				replayManifestKey: null,
				nodeCount: null,
				identityKey: null,
				dielectricKey,
				casterKey: casterRevisionKey,
			};
			return refuse(
				'withheld',
				'dispersive-replay-invalid',
				issues.map((entry) => `${entry.path}:${entry.code}`).join('; '),
			);
		}
		if (!admittedDispersive) {
			labels.add('dispersive-replay-without-dispersive-caster');
			dispersiveReplayReport = {
				required: false,
				admitted: false,
				reason: 'dispersive-replay-without-dispersive-caster',
				quadratureId: null,
				replayManifestKey: null,
				nodeCount: null,
				identityKey: null,
				dielectricKey,
				casterKey: casterRevisionKey,
			};
			return refuse('withheld', 'dispersive-replay-without-dispersive-caster');
		}
		admittedDispersiveReplay = job.dispersiveReplay;
		replayIdentity = createSpectralReplayIdentity({
			basis: DEFAULT_SPECTRAL_BASIS,
			sampling: DEFAULT_SPECTRAL_SAMPLING,
			quadratureId: admittedDispersiveReplay.quadrature.quadratureId,
			replayManifestKey: admittedDispersiveReplay.quadrature.replayManifestKey,
			nodeCount: admittedDispersiveReplay.quadrature.nodes.length,
			materialGeneration: `${dielectricKey}|${casterRevisionKey}`,
			geometryKey: requestedGeometryKey,
		});
		labels.add('dispersive-replay-admitted');
		dispersiveReplayReport = {
			required: true,
			admitted: true,
			reason: null,
			quadratureId: admittedDispersiveReplay.quadrature.quadratureId,
			replayManifestKey: admittedDispersiveReplay.quadrature.replayManifestKey,
			nodeCount: admittedDispersiveReplay.quadrature.nodes.length,
			identityKey: replayIdentity.key,
			dielectricKey,
			casterKey: casterRevisionKey,
		};
	} else if (admittedDispersive) {
		labels.add('dispersive-eye-suffix-replay-required');
		dispersiveReplayReport = {
			required: true,
			admitted: false,
			reason: 'dispersive-eye-suffix-replay-required',
			quadratureId: null,
			replayManifestKey: null,
			nodeCount: null,
			identityKey: null,
			dielectricKey,
			casterKey: casterRevisionKey,
		};
	} else {
		dispersiveReplayReport = {
			required: false,
			admitted: false,
			reason: null,
			quadratureId: null,
			replayManifestKey: null,
			nodeCount: null,
			identityKey: null,
			dielectricKey,
			casterKey: casterRevisionKey,
		};
	}
	if (scan.kind === 'none') {
		relightStore?.invalidateStale(`no-caster:${key}:${requestedGeometryKey}:none`);
		if (casterAdmission.length > 0) return refuse('withheld', 'caustic-caster-refused');
		return refuse('absent', 'no-caustic-caster');
	}
	casters = scan.casters;
	const { candidates, untransported: skipped } = causticSourceCandidates(job.sources);
	untransported = skipped;
	for (const id of skipped) labels.add(`untransported-${id}`);
	// Weather and fog are spatially varying; the lat-long field encodes the
	// frozen sky map at cell centres and does not evaluate cloud/fog at origin.
	if (job.sources.sky && (job.sources.sky.field.weather || job.sources.fog?.length))
		labels.add('sky-field-origin-independent');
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
			spectralKey: spectralFirst ? 'spectral-dual-rec709' : 'rgb-linear-rec709',
			dielectricKey,
			casterKey: `${casters.join('|')}\n${casterRevisionKey}`,
			replayKey: replayIdentity?.key ?? '',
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
			if (receiverFamilies.some((entry) => entry.transport === 'exact-u-events')) {
				// A retained spectral field carries no exact incident U events. Replay
				// forward transport so gain edits rebuild and scale the U store instead
				// of dropping the accepted explicit-U response.
				relightMissReason = 'u-receiver-store-required';
				labels.add('relight-replay');
				labels.add('relight-replay-u-receiver-store-required');
			} else {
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
				: spectralFirst
					? spectralStorageSizing({
							dimension: basis.dimension,
							leaves: preflightLeaves,
							domains: scene.occurrences.size,
							sources: admitted.length,
							replicates: budget.replicates,
						}).rawMomentBytes
					: preflightLeaves * budget.replicates * admitted.length * 2 * 3 * 8;
			const preflightCgScratch = 11 * preflightLeaves * 8;
			const preflightFieldBytes = preflightLeaves * basis.dimension * 8 * 2;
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
				: spectralFirst
					? spectralStorageSizing({
							dimension: basis.dimension,
							leaves: leaves.length,
							domains: scene.occurrences.size,
							sources: admitted.length,
							replicates: budget.replicates,
						}).rawMomentBytes
					: leaves.length * budget.replicates * admitted.length * 2 * 3 * 8;
			const exactCgScratch = relightMode ? 0 : 11 * leaves.length * 8;
			const exactFieldBytes = leaves.length * basis.dimension * 8 * 2;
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
			timelineExactPhases = exactPhaseTable;
			timelineLease.advancePhase(relightMode ? 'relight' : 'forward');
		}
		const domain = createAcceptedDomain(snapshot, {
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
		});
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
		// WS8: an active explicit-U collector has zero overhead for Lambert-only scenes.
		uCollector = createProductionUCollector({
			mesh,
			bindings: patchBindings,
			leafPatchKeys,
			shadingByMaterialId,
			spectralMode,
			basisKey: basisLayoutKey(basis),
			snapshotKey,
			partitionGeneration: mesh.partitionGeneration,
			sourcesKey,
			maxEvents: Math.min(8192, Math.max(1024, Math.floor(budget.cpuBytes / 4096))),
		});
		if (uCollector.active) labels.add('u-receiver-transport:exact-u-events');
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
			if (uCollector?.active) return refuse('withheld', 'relight-u-receiver-store-required');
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
			// Caster-guided sky emission (WS1d/A7): target admitted caster bounds with a
			// defensive mixture whose base share keeps full sky-aperture support.
			const admittedDielectricPaths = new Set(
				scan.admission
					.filter((entry) => entry.kind === 'dielectric' && entry.admitted && entry.occurrencePath)
					.map((entry) => entry.occurrencePath!),
			);
			const admittedSpecularIds = new Set(
				scan.admission
					.filter((entry) => entry.kind === 'specular' && entry.admitted)
					.map((entry) => entry.caster),
			);
			const casterBounds: { min: Vec3; max: Vec3 }[] = [];
			for (const [path, occurrence] of scene.occurrences) {
				const bounds = occurrence.bounds;
				if (!bounds || bounds.isEmpty()) continue;
				const isCaster =
					admittedDielectricPaths.has(path) ||
					occurrence.materials.some(
						(material) => material?.drawableId && admittedSpecularIds.has(material.drawableId),
					);
				if (!isCaster) continue;
				casterBounds.push({
					min: [bounds.min.x, bounds.min.y, bounds.min.z],
					max: [bounds.max.x, bounds.max.y, bounds.max.z],
				});
			}
			const skyCasterGuide = createSkyCasterGuide(casterBounds);
			if (skyCasterGuide && sourceIds.includes('sky')) labels.add('sky-caster-guided');
			const designEpoch = `g4-6a:${key}:${sourcesKey.length}:${hashKey(sourcesKey)}`;
			const contexts = admitted.map((source) => {
				const recipe = deriveForwardProducerRecipe({
					source,
					aperture,
					...(source.kind === 'sky' && skyCasterGuide ? { skyCasterGuide } : {}),
					scene,
					shading,
					resolveSurfaceAddress,
					...(job.sources.fog?.length ? { fog: job.sources.fog } : {}),
					...(rectEmitters.length ? { rectEmitters } : {}),
					spectral: spectralConfig,
					limits,
				});
				const plan = planFor(snapshotKey, source, recipe, budget, designEpoch, spectralMode);
				return { source, plan };
			});
			store = createRawMeasureStore({
				domain,
				ownership,
				basisLayout: basis,
				plans: contexts.map((c) => c.plan),
				...(spectralFirst ? { spectralDualMap: projection } : {}),
			});
			storeOwned = store;
			for (const { source, plan } of contexts) {
				const transport: ForwardTransportContext = {
					scene,
					domain,
					plan,
					source,
					aperture,
					...(source.kind === 'sky' && skyCasterGuide ? { skyCasterGuide } : {}),
					shading,
					...(rectEmitters.length ? { rectEmitters } : {}),
					...(job.sources.fog?.length ? { fog: job.sources.fog } : {}),
					coverageRevision: snapshot.coverage.revision,
					expectedPartitionGeneration: mesh.partitionGeneration,
					resolveSurfaceAddress,
					spectral: spectralConfig,
					limits,
				};
				for (let r = 0; r < budget.replicates; r++) {
					const replicateId = `r${r}`;
					// C18: start at 16 roots and adapt smoothly between 8 and 64 roots targeting <= 5 ms.
					let adaptiveSlice = Math.min(16, Math.max(1, budget.sliceRoots));
					for (let first = 0; first < budget.rootsPerReplicate; ) {
						if (halted()) return cancelled();
						const count = Math.min(adaptiveSlice, budget.rootsPerReplicate - first);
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
							...(uCollector?.active ? { onClosedRoot: (root) => uCollector!.collect(root) } : {}),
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
			if (uCollector?.active) {
				const totalRootsBySource: Record<string, number> = {};
				for (const source of admitted)
					totalRootsBySource[source.sourceId] = budget.replicates * budget.rootsPerReplicate;
				uStoreOutcome = uCollector.build({ totalRootsBySource });
				if (uStoreOutcome.store) labels.add('u-store-built');
				else if (uStoreOutcome.withheldReason) {
					labels.add('u-store-withheld');
					labels.add(`u-store-withheld:${uStoreOutcome.withheldReason}`);
				}
				if (uStoreOutcome.bytes > 0 && timelineLease && sharedCapacity && timelineExactPhases) {
					const withUStore = timelineExactPhases.map((row) => ({
						...row,
						bytes: { gpu: 0, cpu: row.bytes.cpu + uStoreOutcome!.bytes },
					}));
					const measuredCpu = timelineLease.bytes().cpu + uStoreOutcome.bytes;
					if (!timelineLease.trueUp({ gpu: 0, cpu: measuredCpu }, { phaseTable: withUStore })) {
						labels.add('capacity-admission-refused');
						return refuse(
							'withheld',
							'capacity-admission-refused',
							`phase=u-store domain=cpu required=${measuredCpu}B`,
						);
					}
					timelineExactPhases = withUStore;
				}
			}
			timelineLease?.advancePhase('reconstruction');
			phase('forward');
			if (halted()) return cancelled();
			await yieldTask();
			if (halted()) return cancelled();

			// 4 · Reconstruction: Neumann, or identity when patch-level Neumann-vs-identity disagreement exceeds bound.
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
			let reconMark = performance.now();
			sliceClock.beginUnit('raw-field');
			const raw = await resolveRawReceiverFieldFromReaderCooperative(
				{
					reader,
					mesh,
					functional: { kind: 'basis-channels' },
					sourceFilter: null,
					gains,
					channelSignedness: basis.channels.map((channel) => channel.signed === true),
					expectedPartitionGeneration: mesh.partitionGeneration,
				},
				sliceClock,
				halted,
			);
			sliceClock.endUnit();
			timings.reconstructionRawField = performance.now() - reconMark;
			reconMark = performance.now();
			if (!raw.ok && raw.reason === 'cancelled') return cancelled();
			if (!raw.ok) return refuse('withheld', `raw-${raw.reason}`);
			sliceClock.beginUnit('bandwidth-plan');
			const sharedBandwidthPlan = await createDefaultBandwidthPlanCooperative(
				mesh,
				{},
				sliceClock,
				halted,
			);
			sliceClock.endUnit();
			timings.reconstructionBandwidthPlan = performance.now() - reconMark;
			reconMark = performance.now();
			if (!sharedBandwidthPlan) return cancelled();
			sliceClock.beginUnit('identity-reconstruction');
			const identityField = await reconstructReceiverFieldFromRawCooperative(
				{
					mesh,
					rawField: raw.field,
					gains,
					method: 'identity',
					bandwidthPlan: sharedBandwidthPlan,
				},
				sliceClock,
				halted,
			);
			sliceClock.endUnit();
			timings.reconstructionIdentity = performance.now() - reconMark;
			reconMark = performance.now();
			if (!identityField.ok && identityField.reason === 'cancelled') return cancelled();
			if (!identityField.ok) return refuse('withheld', `identity-${identityField.reason}`);
			await yieldTask();
			if (halted()) return cancelled();
			sliceClock.beginUnit('neumann-reconstruction');
			const neumann = await reconstructReceiverFieldFromRawCooperative(
				{
					mesh,
					rawField: raw.field,
					gains,
					method: 'neumann-diffusion',
					bandwidthPlan: sharedBandwidthPlan,
				},
				sliceClock,
				halted,
			);
			sliceClock.endUnit();
			timings.reconstructionNeumann = performance.now() - reconMark;
			reconMark = performance.now();
			if (!neumann.ok && neumann.reason === 'cancelled') return cancelled();
			if (!neumann.ok) {
				field = identityField.field;
				reconstruction = {
					selected: 'identity',
					reason: `neumann-${neumann.reason}`,
					patchRelativeL1: null,
					bound: U2_L1_BOUND,
				};
			} else {
				const l1 = patchRelativeL1(neumann.field, identityField.field, leafPatchKeys);
				const excessive = !(l1 <= U2_L1_BOUND);
				field = excessive ? identityField.field : neumann.field;
				reconstruction = {
					selected: excessive ? 'identity' : 'neumann-diffusion',
					reason: excessive
						? 'neumann-identity-disagreement-exceeds-bound'
						: 'neumann-identity-disagreement-within-bound',
					patchRelativeL1: l1,
					bound: U2_L1_BOUND,
				};
			}
			stagedReconstruction = reconstruction;
			if (reconstruction.selected === 'identity') labels.add('reconstruction-identity-fallback');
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
			const recomputedVariability = variabilityFromRetainedStatistics(retainedMoments, {
				replicates: budget.replicates,
				rootsPerReplicate: budget.rootsPerReplicate,
			});
			if (!recomputedVariability) return refuse('withheld', 'variability-invalid-gains');
			variability = recomputedVariability;
			stagedVariability = variability;
			retainedStatistics = retainedMoments;
			ledger = ownership.getStatus();
			storeMomentBytes = spectralFirst
				? spectralStorageSizing({
						dimension: basis.dimension,
						leaves: leaves.length,
						domains: domain.listDomainKeys().length,
						sources: admitted.length,
						replicates: budget.replicates,
					}).rawMomentBytes
				: leaves.length * budget.replicates * admitted.length * 2 * 3 * 8;
			releaseStore();
			timelineLease?.advancePhase('rhs');
			timings.reconstructionVariability = performance.now() - reconMark;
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
			basisKey: basisLayoutKey(basis),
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
					expectedChannelUnits: basis.channels.map((channel) => channel.unit),
					sourceUnits: snapshot.units.source,
					expectedSourceUnits: snapshot.units.source,
					isLive: () => ({ live: !halted(), reason: 'superseded' }),
					...((spectralFirst ? { spectralFirst: true } : {}) as { spectralFirst?: boolean }),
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
					...(spectralFirst ? { signedSpectral: true } : {}),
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

		const uStore = uStoreOutcome?.store ?? null;
		const uStoreBytes = uStore ? productionUStoreAccountedBytes(uStore) : 0;
		const uStoreEvents = uStore ? (uStoreOutcome?.events ?? 0) : 0;
		const uStoreEntries = uStore ? (uStoreOutcome?.entries ?? 0) : 0;
		const uStoreWithheldReason = uStoreOutcome?.withheldReason ?? null;
		const uStoreWithheldLeaves = uCollector?.withheldLeafCount ?? 0;
		const candidate: CausticCandidatePayload = {
			readback,
			field,
			mesh,
			bindings: patchBindings,
			...(uStore ? { uStore, uExpectedIdentity: uStore.identity } : {}),
			...(admittedDispersiveReplay ? { dispersiveReplay: admittedDispersiveReplay } : {}),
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
			uStoreEntries,
			uStoreEvents,
			uStoreBytes,
			uStoreWithheldReason,
			uStoreWithheldLeaves,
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
			d1Memory: combined?.work.memory ?? null,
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
			...(spectralFirst ? { spectralFirst: true } : { spectralFirst: false }),
			reflectance: [...reflectance],
			casterKey: casters.join('|'),
			maxCasterRoughness: scan.maxRoughness,
			report: report({ memory, variability, reconstruction }),
		};
	} finally {
		release();
	}
}

function hashKey(value: string): string {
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

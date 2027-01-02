/**
 * G4 Stage 6b WS6-correct · one production kernel for direct, allocation
 * preflight and single-continuation milestone execution.
 *
 * All three entry points share one admission, receiver geometry/domain,
 * transport, validation-pilot allocation, WS6 reconstruction, coupling and
 * WS4b relight implementation (`runProductionSession`). A direct update runs
 * the allocation pilot and traces its whole plan once; a controller allocation
 * preflight runs the same pilot to derive the canonical production plan; a
 * continuation owns the accepted snapshot, receiver geometry/domain,
 * persistent `RawMeasureStore`, ownership ledger and capacity timeline across
 * milestone requests and traces only newly declared contiguous prefixes.
 */
import { commitWs6BaseOfLook, type Ws6BaseTerms, type Ws6CommittedBase } from './ws6-base-first';
import { holdDeferredScoring } from './ws6-deferred-scoring';
import { ws6ExtendedPlan } from './ws6-delivery';
import type { GatheredPlanes, ResidentPhotonLight } from './solve-help';
import type { ResidentIrradiance } from './caustic-rhs';
import type { GatheredSource } from './receiver-gather';
import type { Ws6NeumannOperator } from './ws6-reconstruction';
import { ws6OperatorOf, ws6OperatorReportSteps } from './caustic-producer';
import { jointMomentOf } from './joint-moments';
import type { LightSlot, ResidentSourceLight } from '../gpu-photons/resident-light';
import {
	packWs6OperatorForGpu,
	type PackedGpuNeumannOperator,
} from '../gpu-photons/resident-reconstruct-gpu';
import { rowLookup } from './packed-views';
import {
	gatheredPartsOf,
	lateFieldOf,
	lateSolveOf,
	terminalMomentsOf,
	terminalSlotsSteps,
	totalsOf,
	type LateSolve,
} from './resident-solve';
import { bulgeOf, FLAT_WITHIN_M } from './curved-charts';
import { fieldBoundBytes, fieldValueBytes } from './packed-field';
import { receiverFaces } from './receiver-links';
import { ordinaryBaselineResult } from '../diffuse/host';
import type { DiffuseResult } from '../diffuse/engine';
import type { DiffuseCausticIdentity } from '../diffuse/engine-types';
import type { ReflectanceTable, Rgb } from '../diffuse/types';
import type { OpticalScene } from '../optics/scene';
import { dielectricSceneSignature } from '../optics/query';
import type { Epoch, SurfaceShading } from '../optics/types';
import {
	createOpticalCapacity,
	type CapacityLease,
	type CapacityTimelineLease,
	type CapacityTimelinePhase,
	type OpticalCapacity,
} from '../optics/capacity';
import { holdAllShared, type SharedCharge } from '../optics/shared-charge';
import { OPTICAL_FLOOR_POLICY } from '../optics/resource-policy';
import { chartTriangles, prepareReceiverLookupSteps } from './q-receiver';
import {
	createSliceClock,
	runCooperativeSteps,
	sortedSteps,
	type SliceClockStats,
	type SliceClock,
} from '../optics/cooperative';
import { hurry, URGENCY, yieldBehind, yieldToAll, yieldCooperative } from '../optics/yield';
import { buildCausticQOnlyRhsCooperative, causticRhsToDiffuseRequest } from './caustic-rhs';
import { createCausticRhsResident } from './caustic-resident';
import { buildCausticWorldReadback, type CausticWorldLabReadback } from './caustic-readback';
import { buildStudioWorldReadback } from './studio-readback';
import {
	receiverGeometryCache,
	setReceiverChargeParts,
	RECEIVER_LEAF_BYTES,
	type ReceiverGeometryCacheStats,
} from './receiver-geometry-cache';
import { receiverDependenciesOf } from './receiver-preparation';
import { coarsestCellM, type BaseCells } from './receiver-areas';
import { chargeCuts } from './kept-cuts';
import { buildBaseReceivers } from './receiver-base';
import {
	causticDesignKey,
	fitTargetsSteps,
	keptDesignFor,
	type AimsBySource,
	type KeptDesign,
} from './kept-design';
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
import { physicalKeyOf, worldKeyOf } from './world-objects';
import { selectCausticModes, type CausticModeSelection } from './caustic-modes';
import { prepareSurfaceAlbedoSteps } from '../transport/surface';
import { acceptedDomainSteps, type AcceptedDomain } from './domain';
import { computeOpticalSceneAperture } from './forward-aperture';
import {
	computeForwardRangeMemoryBoundsForStore,
	executeForwardRangeCooperative,
	momentEntryBytes,
	touchedMomentEntries,
} from './forward-executor';
import {
	admitForwardSurfaceResolver,
	type ForwardPlanarChart,
	type ForwardSurfaceResolverRule,
} from './forward-receiver-resolver';
import { admitForwardSources } from './forward-source-admission';
import {
	deriveForwardProducerRecipe,
	type ForwardTransportContext,
} from './forward-surface-address';
import { traceForwardRoot, validateForwardProducerBinding } from './forward-transport';
import { createRawMeasureStore, getRegisteredStoreMemoryCounts } from './measure-store';
import type { OrderedReplayBlockInput, RawMeasureReader, RawMeasureStore } from './measure-types';
import { ORDERED_PREFIX_BLOCK_SIZE } from './ordered-prefix';
import { freezeContract } from './contract';
import {
	admitResidentHoldingInternal,
	createOwnershipLedger,
	type ResidentHoldingHandle,
} from './ownership';
import { resolveRawReceiverFieldFromReaderCooperative } from './receiver-bridge';
import {
	domainLeavesOfSteps,
	getRegisteredReceiverMeshSupport,
	prepareReceiverMeshSupportCooperative,
	accountFinishedGraphsSteps,
	plainDataAccountedBytes,
	type ReceiverMesh,
} from './receiver-coverage';
import { WS6_SOLVE_CELL_BYTES } from './ws6-reconstruction';
import type { RawReceiverField, ReconstructedReceiverField } from './receiver-reconstruction';
import { type V1PatchChartBinding, type V1ReceiverGeometryResult } from './receiver-v1-geometry';
import type { SamplingPlan } from './sampling-plan';
import {
	budgetOfAims,
	choosePathBudget,
	evenPathBudget,
	validPathBudget,
	pathAim,
	plannedAims,
	type PathBudget,
} from './path-budgets';
import { createEarlyPilots } from './early-pilots';
import { runResidentPilots, type PilotVerdict } from './resident-pilots';
import type { PilotSession } from './solve-help';
import { relocateWs6PilotStreamSteps, runWs6DesignPilot, WS6_PILOT_WAVE_ROOTS } from './ws6-pilots';
import {
	evaluateWs6TerminalChecksSteps,
	screenGatheredSheets,
	ws6TerminalMomentsSteps,
	ws6TerminalVarianceSteps,
	intactWs6SealedTerminalTargetsSteps,
	openWs6TerminalTargetsSteps,
	ownWs6SealedTerminalTargets,
	validWs6SealedTerminalTargets,
	ws6SealedTargetSources,
	scaleWs6TerminalTargets,
	type Ws6SealedTerminalTargets,
	type Ws6TerminalTargets,
	Ws6CasterScreenTally,
	type Ws6CasterScreen,
	type Ws6TerminalEvidence,
	type Ws6TerminalReport,
	type Ws6ReplicateLeafSums,
	WS6_FIELD_NOISE_TARGET,
} from './ws6-terminal-checks';
import {
	buildWs6BaselineInventory,
	type Ws6BaselineInventory,
	type Ws6SourceTechniques,
	type Ws6TechniqueEvidence,
} from './ws6-baseline-inventory';
import { summarizeWs6AccuracySteps, type Ws6AccuracySummary } from './ws6-accuracy-summary';
import { Ws6ScoredRoots } from './ws6-scored-roots';
import {
	ws6GoalNamesSteps,
	ws6UnprovenObjectivesSteps,
	type Ws6SlotRoots,
} from './ws6-scored-support';
import {
	addScoredRootsSteps,
	noScoredRoots,
	scoredRootsBytes,
	scoredTableBytes,
	type ScoredOfLight,
	type ScoredTable,
	scoredTableSteps,
	type ScoredRoots,
} from '../gpu-photons/scored-counts';
import {
	reconcileWs6TerminalChecks,
	type Ws6TerminalReconciliation,
} from './ws6-terminal-reconciliation';
import { ROUGH_SHEET_MAX_TAIL, isCappedRoughSheet } from './rough-sheet-tail';
import {
	buildWs6CoverageReport,
	buildWs6ProductionStrata,
	type Ws6CoverageReport,
	type Ws6ProductionStrataReport,
} from './ws6-coverage-accounting';
import {
	replicateSlotValues,
	tallySlotValues,
	type Ws6ObjectiveSlotValues,
	type Ws6TechniqueReplicates,
} from './ws6-attribution';
import {
	ws6ValidationAllocationSteps,
	type Ws6ValidationAllocation,
	type Ws6ValidationAllocationSource,
} from './ws6-validation-allocation';
import { compareCodeUnits, encodeCanonicalTuple, type ValidationIssue } from './contract';
import { validateProposalOrigin } from './random-coordinates';
import { validatePilotIndependence, type PilotIdentity } from './receiver-pilots';
import { createPilotEpochRegistry } from './receiver-epochs';
import {
	runWs6MeshSteps,
	ws6AdaptivePartitionSteps,
	type Ws6PilotStream,
	ws6PartitionReplaySteps,
	WS6_ADAPTIVE_FLOOR_M,
	ws6PilotSpreadSteps,
	ws6RegionSummariesSteps,
	ws6RegionSummarySignature,
	ws6ValidationRegionsSteps,
} from './ws6-adaptive-mesh';
import { acceptedSnapshotKey, type AcceptedSnapshot } from './snapshot';
import { basisLayoutKey } from './units';
import {
	estimateLaunchGuideReservationBytes,
	validateLaunchGuideForAperture,
	type LaunchGuide,
} from './launch-guide';
import {
	createWs6ProductionPlan,
	sameWs6Sources,
	ws6ProductionPlanSteps,
	verifyWs6ProductionPlanSteps,
	WS6_BASE_ROOTS,
	WS6_CANONICAL_COMMIT_ROOTS,
	WS6_REPLICATE_COUNT,
	WS6_TARGET_CAP_ROOTS,
	type Ws6MilestoneRange,
	type Ws6PartitionRefinement,
	type Ws6ProductionPlan,
} from './ws6-allocation';
import {
	buildProducerSnapshot,
	ws6FieldOperatorSteps,
	ws6ReconstructedFieldSteps,
	type Ws6FieldOperators,
	causticSourceCandidates,
	causticLanesFor,
	CAUSTIC_PRODUCER_VERSION,
	createProducerLaunchGuide,
	producerCasterBoxes,
	DEFAULT_CAUSTIC_BUDGET,
	validReceiverSize,
	hashKey,
	mergeRects,
	planForSource,
	planPilotForSource,
	scanCausticCasters,
	type CausticAllocationReport,
	type CausticAllocationSourceReport,
	type CausticGatheredReport,
	type CausticPlanarReport,
	type CausticBudget,
	type CausticCandidatePayload,
	type CausticDispersiveReplayReport,
	type CausticD1Host,
	type CausticJob,
	type CausticLifecycleRelightReport,
	type CausticMemoryReport,
	type CausticOutcome,
	type CausticProducerObservers,
	type CausticReconstructionReport,
	type CausticReport,
	type CausticCasterAdmission,
	type CausticVariabilityReport,
	type PilotPlanIdentity,
	type ProducerGuideRecipe,
	type Ws6PilotRole,
} from './caustic-producer';
import {
	DEFAULT_SPECTRAL_BASIS,
	DEFAULT_SPECTRAL_PRODUCTION_CONTRACT,
	DEFAULT_SPECTRAL_SAMPLING,
	createSpectralReplayIdentity,
} from './spectral-contract';
import { validateDispersiveEyeReplayInput } from './spectral-eye-suffix';
import { reportProductionReceiverFamilies } from './receiver-families';
import {
	createProductionUCollectorSteps,
	productionUStoreAccountedBytes,
	type ProductionUCollector,
	type ProductionUStoreOutcome,
} from './production-u-store';
import { createUFieldSmootherSteps } from './u-field-smoother';
import { keptTopologyBytes, type Ws6KeptTopologies } from './ws6-reconstruction';
import {
	scaleWs6FieldPilot,
	validWs6FieldPilot,
	ws6GainShortfall,
	ws6MostRoots,
	ws6PlanAllocation,
	ws6ShortfallReason,
} from './ws6-field-targets';
import { measureWs6FieldNoiseSteps, type Ws6FieldNoise } from './ws6-field-noise';
import {
	GATHER_BATCHES,
	createGatheredLightSteps,
	gatheredLightBytes,
	isSampledWhereSeen,
	type GatheredField,
	type GatheredLight,
} from './gathered-light';
import type { DaylightAir } from './received-daylight';
import {
	createForwardBlocks,
	createForwardBlockTracer,
	depositsOf,
	type ForwardBlocks,
	type ForwardBlockTracer,
} from './forward-blocks';
import type { OrderedRootRange } from './measure-types';
import type {
	PathRecorder,
	ResidentPhotonSession,
	ResidentPhotonSourceResult,
	SolveHelp,
} from './solve-help';
import {
	gatherSheetsSteps,
	gatheredSheetPathsForSource,
	isGatheredSource,
	type GatherSheets,
} from './receiver-gather';
import { reflectedSourcesOf } from './reflected-gather';
import { buildOpaqueBlockerCacheSteps, certifiedDistantOcclusionSteps } from './caster-visibility';
import { discoverPlanarWords, type PlanarWordDispatchTable } from './planar-words';
import type { PlanarApertureDiscovery } from './planar-support';
import {
	buildResidentPageDirectory,
	evaluateAdaptivePageSplits,
	residentPageDirectorySteps,
} from './resident-pages';
import {
	buildObjectiveIncidence,
	incrementalDisplayFootprintsSteps,
	incrementalObjectiveIncidenceSteps,
} from './kept-planning';
import {
	mergeResidentFields,
	residentFieldBytes,
	residentFieldOf,
	type ResidentSourceField,
	withResidentSources,
} from './resident-results';
import { jointMomentOfLeaves } from './joint-moments';

import { resolveG4ExecutionMode } from './execution-mode';
import { planarRunKey, startPlanarBlocks, type PlanarRun } from './planar-ahead';
import {
	foldPlanarBlocksSteps,
	packPlanarReceiversSteps,
	planarFieldBytes,
	planarLeavesOf,
	type PlanarSetup,
	type PlanarSourceResult,
} from './planar-integrator';
import { hashWords128 } from './measure-stage';
import { relightUReceiverStore } from './u-receiver';

/** Modeled heap bytes of one retained pilot observation with its root id and scores. */
const PILOT_OBSERVATION_BYTES = 192;
/** Pilot observations are charged in chunks of this many, before they grow. */
const PILOT_OBSERVATION_CHUNK = 8192;
/** Store statistics are charged in steps of this many lit entries, before a block can add them. */
const STATISTICS_CHUNK = 4096;

/** Edge of the fixed world-aligned display footprints used by allocation. */
export const WS6_DISPLAY_FOOTPRINT_M = 0.25;

export type CausticContinuationStepInput = {
	readonly step: number;
	readonly ranges: readonly Ws6MilestoneRange[];
	readonly finalSeal: boolean;
	/** Worker request token id used for the coupled D1 solve on this step. */
	readonly d1Id?: number;
	/** Per-request cancellation predicate (worker token / signal). */
	readonly stopped?: () => boolean;
};

export type CausticContinuation = {
	readonly continuationId: string;
	readonly planKey: string;
	readonly physicalKey: string;
	readonly realizationKey: string;
	readonly epochKey: string;
	readonly captureKey: string;
	readonly sealedRanges: readonly Ws6MilestoneRange[];
	readonly sealedBySource: Readonly<Record<string, readonly number[]>>;
	readonly released: boolean;
	runStep(input: CausticContinuationStepInput): Promise<CausticOutcome>;
	release(reason: string): void;
	/** Resolves once any background `traceAhead` work started by this continuation has exited. */
	drain?(): Promise<void>;
	/**
	 * Takes the whole plan as what follows the base that was opened. A refusal says why it cannot, and
	 * leaves nothing of the extension begun.
	 */
	extend(input: OpenCausticContinuationInput): Promise<CausticContinuationRefusal | null>;
};

export type OpenCausticContinuationInput = {
	readonly scene: OpticalScene;
	readonly d1: CausticD1Host;
	readonly id: number;
	readonly epoch: Epoch;
	readonly job: CausticJob;
	readonly stopped: () => boolean;
	readonly observers?: CausticProducerObservers;
	readonly continuationId: string;
	readonly plan: Ws6ProductionPlan;
	readonly physicalKey: string;
	readonly realizationKey: string;
	readonly epochKey: string;
	readonly captureKey: string;
	/** The plan is a base: its one step ends nothing, and `extend` brings the whole plan. */
	readonly provisional?: boolean;
};

export type CausticContinuationRefusal = Exclude<CausticOutcome, { readonly status: 'published' }>;

export type OpenCausticContinuationResult =
	| { readonly ok: true; readonly continuation: CausticContinuation }
	| { readonly ok: false; readonly outcome: CausticContinuationRefusal };

export type DirectCausticProductionInput = {
	readonly scene: OpticalScene;
	readonly d1: CausticD1Host;
	readonly id: number;
	readonly epoch: Epoch;
	readonly job: CausticJob;
	readonly stopped: () => boolean;
	readonly observers?: CausticProducerObservers;
};

export type AllocateCausticProductionPlanInput = DirectCausticProductionInput;

export type AllocateCausticProductionPlanResult =
	| {
			readonly ok: true;
			readonly plan: Ws6ProductionPlan;
			readonly allocation: CausticAllocationReport;
			readonly guideKey: string | null;
			readonly labels: readonly string[];
	  }
	| { readonly ok: false; readonly outcome: CausticContinuationRefusal };

/** The plan and identity of a continuation, and the job it answers: all a helper needs. */
export type ForwardTracerSetup = Pick<
	OpenCausticContinuationInput,
	| 'epoch'
	| 'job'
	| 'plan'
	| 'continuationId'
	| 'physicalKey'
	| 'realizationKey'
	| 'epochKey'
	| 'captureKey'
>;

type ProductionSessionInput =
	| (DirectCausticProductionInput & { readonly kind: 'direct' })
	| (AllocateCausticProductionPlanInput & {
			readonly kind: 'allocate';
			readonly receiversOnly?: true;
			/** Receivers of these cells, not only the ones that every plan starts from. */
			readonly partition?: Ws6PartitionRefinement;
	  })
	| (OpenCausticContinuationInput & {
			readonly kind: 'continuation';
			readonly tracesOnly?: true;
			readonly plannedMesh?: ReceiverMesh | null;
			/** The plan holds the first look alone. This brings the whole one, or `null` if there is none. */
			readonly settled?: Promise<OpenCausticContinuationInput | null>;
	  });

type ProductionSessionResult =
	| { readonly ok: true; readonly continuation: CausticContinuation }
	| { readonly ok: true; readonly tracer: ForwardBlockTracer }
	| { readonly ok: true; readonly receivers: true }
	| {
			readonly ok: true;
			readonly plan: Ws6ProductionPlan;
			/** `null` when an earlier solve is relit instead. */
			readonly mesh: ReceiverMesh | null;
			readonly allocation: CausticAllocationReport;
			readonly guideKey: string | null;
			readonly labels: readonly string[];
	  }
	| { readonly ok: true; readonly outcome: CausticOutcome }
	| { readonly ok: false; readonly outcome: CausticContinuationRefusal };

/** Samples each of the eight gather batches has taken on every cell when a run settles. */
const GATHER_SAMPLES_PER_BATCH = 32;
/** Direct distant (sun) gather samples per batch (2D stratified over each cell; zero rays on non-sunlit cells). */
const GATHER_DISTANT_SAMPLES_PER_BATCH = 128;
/** Reflected gather samples per batch (smooth indirect reflection). */
const GATHER_REFLECTED_SAMPLES_PER_BATCH = 16;
/** First light gathers one sample in each of these batches. */
const GATHER_FIRST_LIGHT_BATCHES = 2;
/** Slice label for session work outside a named phase. */
const SESSION_PHASE = 'session';
/** How often a session that waits for others looks whether it goes on (ms). */
const HALT_CHECK_MS = 8;

function epochKeyOf(epoch: Epoch): string {
	return `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;
}

const tracerSetupOf = (input: OpenCausticContinuationInput): ForwardTracerSetup => ({
	epoch: input.epoch,
	job: input.job,
	plan: input.plan,
	continuationId: input.continuationId,
	physicalKey: input.physicalKey,
	realizationKey: input.realizationKey,
	epochKey: input.epochKey,
	captureKey: input.captureKey,
});

/** A planned range as the blocks an ordered store commits. */
/** The ranges of each source, in the order the sources first appear: the order they are traced in. */
function bySource(ranges: readonly Ws6MilestoneRange[]): [string, Ws6MilestoneRange[]][] {
	const sources = new Map<string, Ws6MilestoneRange[]>();
	for (const range of ranges) {
		const own = sources.get(range.sourceId);
		if (own) own.push(range);
		else sources.set(range.sourceId, [range]);
	}
	return [...sources];
}

function orderedBlocksOf(range: Ws6MilestoneRange): OrderedRootRange[] {
	const blocks: OrderedRootRange[] = [];
	for (let offset = 0; offset < range.count; offset += ORDERED_PREFIX_BLOCK_SIZE)
		blocks.push({
			sourceId: range.sourceId,
			replicateId: `r${range.replicateIndex}`,
			firstOrdinal: range.firstOrdinal + offset,
			count: Math.min(ORDERED_PREFIX_BLOCK_SIZE, range.count - offset),
		});
	return blocks;
}

function rangesKey(ranges: readonly Ws6MilestoneRange[]): string {
	return JSON.stringify(
		[...ranges]
			.map((r) => [r.sourceId, r.replicateIndex, r.firstOrdinal, r.count] as const)
			.sort((a, b) =>
				a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1] || a[2] - b[2] || a[3] - b[3],
			),
	);
}

function modeledTransferBytes(payload: CausticCandidatePayload): number {
	const causticPatches = payload.readback.caustic.patches;
	const patchArrayBytes = causticPatches
		? causticPatches.incident.byteLength +
			causticPatches.firstResponse.byteLength +
			causticPatches.total.byteLength +
			causticPatches.bounce.byteLength
		: 0;
	return (
		payload.mesh.estimatedBytes +
		fieldValueBytes(payload.field) * 2 +
		payload.bindings.length * 512 +
		patchArrayBytes +
		payload.readback.combined.patches.exitance.byteLength +
		payload.readback.combined.patches.bounce.byteLength +
		productionUStoreAccountedBytes(payload.uStore ?? null)
	);
}

/** Open one production continuation over the shared production kernel. */
export async function openCausticContinuation(
	input: OpenCausticContinuationInput,
): Promise<OpenCausticContinuationResult> {
	const result = await runProductionSession({ ...input, kind: 'continuation' });
	if (result.ok && 'continuation' in result) return { ok: true, continuation: result.continuation };
	if (!result.ok) return { ok: false, outcome: result.outcome };
	throw new Error('unexpected-continuation-result');
}

/** The first look of a solve, under way while its plan is still counted out. */
export type CausticLook = {
	readonly epoch: Epoch;
	/** Goes on with the whole plan; `null` where the look does not fit it or could not be begun. */
	adopt(input: OpenCausticContinuationInput): Promise<OpenCausticContinuationResult | null>;
	/** Lets everything go. */
	end(): Promise<void>;
};

/**
 * Begins the solve that a plan is being made for. Its cells and aims are settled, and with them the
 * first roots of every light: they are the same numbers as after the plan, only sooner.
 */
export function beginCausticLook(
	input: AllocateCausticProductionPlanInput & { readonly plan: Ws6ProductionPlan },
): CausticLook {
	let settle!: (whole: OpenCausticContinuationInput | null) => void;
	const settled = new Promise<OpenCausticContinuationInput | null>((resolve) => (settle = resolve));
	let whole: OpenCausticContinuationInput | null = null;
	let ended = false;
	// Until the whole plan names it, it goes by a name of its own.
	const own = 'ws6-look';
	const running = runProductionSession({
		...input,
		stopped: () => ended || (whole ?? input).stopped(),
		kind: 'continuation',
		continuationId: own,
		physicalKey: own,
		realizationKey: own,
		epochKey: epochKeyOf(input.epoch),
		captureKey: own,
		settled,
		// A fault shows again, and is told of, when the solve is opened in its turn.
	}).catch(() => null);
	return {
		epoch: input.epoch,
		async adopt(next) {
			whole = next;
			settle(next);
			const result = await running;
			return result?.ok && 'continuation' in result ? result : null;
		},
		async end() {
			ended = true;
			settle(null);
			const result = await running;
			if (result?.ok && 'continuation' in result) {
				result.continuation.release('ended');
				await result.continuation.drain?.();
			}
		},
	};
}

/** Whether a plan starts with exactly the roots, aims and cells of a look. */
function startsWithLook(plan: Ws6ProductionPlan, look: Ws6ProductionPlan): boolean {
	const said = (of: Ws6ProductionPlan) =>
		JSON.stringify([
			of.replicateCount,
			of.sources.map(({ sourceId, aims }) => [sourceId, aims ?? null]),
			of.partitionRefinement ?? null,
			rangesKey(of.milestones[0]!.ranges),
		]);
	return said(plan) === said(look);
}

/** What a helper needs to plan a solve on its own copy of the scene. */
export type CausticDesignSetup = {
	readonly epoch: Epoch;
	readonly job: CausticJob;
	/** Memory that the plan may count on. */
	readonly cpuBytes: number;
	/** Memory on the GPU that it may use while it plans; none keeps it off the GPU. */
	readonly gpuBytes?: number;
	/** How the solve before aimed its paths. */
	readonly aims?: AimsBySource | null;
};

/** Plan a solve; the same scene and job give the same plan wherever it is made. */
export const designCausticProduction = (
	scene: OpticalScene,
	{ epoch, job, cpuBytes, aims }: CausticDesignSetup,
	stopped: () => boolean,
	/** Traces the pilots, if it can. */
	paths?: PathRecorder,
	/** Hears of the cells before the plan is done. */
	onPartition?: (partition: Ws6PartitionRefinement) => void,
	/** Optional persistent spatial pilot repair cache. */
	pilotRepair?: import('./pilot-repair').PilotRepairCache,
): Promise<PlannedProduction> =>
	planProduction({
		scene,
		d1: NO_D1,
		id: 0,
		epoch,
		job,
		stopped,
		observers: {
			capacity: createOpticalCapacity({ cpu: cpuBytes, gpu: 0 }),
			...(aims ? { aims } : {}),
			...(paths ? { paths } : {}),
			...(onPartition ? { onPartition } : {}),
			...(pilotRepair ? { pilotRepair } : {}),
		},
	});

/** How the cells of a plan come about from those that every plan starts from. */
const partitionOf = (
	base: BaseCells | null,
	splitRounds: Ws6PartitionRefinement['splitRounds'],
	partitionGeneration: string,
	cellSizeM: number,
): Ws6PartitionRefinement => ({
	baseCellSizeM: base?.sizeM ?? cellSizeM,
	...(base?.coarser.length ? { coarserAreas: base.coarser } : {}),
	splitRounds,
	partitionGeneration,
});

const NO_D1: CausticD1Host = {
	busy: () => false,
	closure: () => null,
	patches: () => null,
	run: () => Promise.reject(new Error('no-d1')),
};

/**
 * Everything a continuation sets up before it traces its first photon, for a worker that only
 * traces for it. The same scene, job and plan give the same receivers, sources and roots.
 */
export async function openForwardTracer(
	scene: OpticalScene,
	setup: ForwardTracerSetup,
	stopped: () => boolean = () => false,
	/** The receivers of the plan, when they are still at hand. */
	mesh: ReceiverMesh | null = null,
): Promise<ForwardBlockTracer> {
	const result = await runProductionSession({
		...setup,
		scene,
		d1: NO_D1,
		id: 0,
		stopped,
		kind: 'continuation',
		tracesOnly: true,
		plannedMesh: mesh,
	});
	if (result.ok && 'tracer' in result) return result.tracer;
	throw new Error(result.ok || !('reason' in result.outcome) ? 'no-tracer' : result.outcome.reason);
}

/** Run one direct production caustic update through the shared kernel. */
export async function runDirectCausticProduction(
	input: DirectCausticProductionInput,
): Promise<CausticOutcome> {
	const unhurry = hurry(URGENCY.firstLight);
	const result = await runProductionSession({
		...input,
		kind: 'direct',
	}).finally(unhurry);
	if (!result.ok) return result.outcome;
	if ('outcome' in result) return result.outcome;
	throw new Error('unexpected-direct-result');
}

/** Run only the validation-pilot allocation preflight and derive a canonical plan. */
export async function allocateCausticProductionPlan(
	input: AllocateCausticProductionPlanInput,
): Promise<AllocateCausticProductionPlanResult> {
	return (await planProduction(input)).result;
}

/** Build the receivers of a solve ahead of its plan. The solve finds them in the scene's cache. */
export async function prepareCausticReceivers(
	input: AllocateCausticProductionPlanInput,
	/** The cells that its plan has settled on, once they are known. */
	partition?: Ws6PartitionRefinement,
): Promise<void> {
	await runProductionSession({
		...input,
		kind: 'allocate',
		receiversOnly: true,
		...(partition ? { partition } : {}),
	});
}

/** A plan and, for whoever goes on to trace it, the receivers it is made for. */
type PlannedProduction = {
	readonly result: AllocateCausticProductionPlanResult;
	readonly mesh: ReceiverMesh | null;
};

async function planProduction(
	input: AllocateCausticProductionPlanInput,
): Promise<PlannedProduction> {
	const planned = await runProductionSession({ ...input, kind: 'allocate' });
	if (planned.ok && 'plan' in planned) {
		const { mesh, ...result } = planned;
		return { result, mesh };
	}
	if ('outcome' in planned)
		return {
			result: {
				ok: false,
				outcome: planned.outcome as CausticContinuationRefusal,
			},
			mesh: null,
		};
	throw new Error('unexpected-allocation-result');
}

/**
 * Validate a controller-supplied allocation report against the frozen plan.
 * Only a report whose source targets and pilot metadata agree with the plan
 * is trusted; malformed or forged metadata falls back to the frozen report.
 */
/** Design-session deficits a frozen plan carries, by the label that recorded each. */
const DESIGN_DEFICITS = [
	['ws6-discovery-low-evidence', 'unresolved-discovery'],
	['ws6-adaptive-limited', 'partition-cell-limit'],
] as const;

function trustedWs6AllocationReport(
	supplied: CausticAllocationReport | undefined,
	plan: Ws6ProductionPlan,
): CausticAllocationReport | null {
	if (!supplied || typeof supplied !== 'object') return null;
	if (supplied.status !== 'allocated' || supplied.planKey !== plan.planKey) return null;
	if (
		!Number.isSafeInteger(supplied.pilotReplicates) ||
		supplied.pilotReplicates < 1 ||
		!Number.isSafeInteger(supplied.pilotRootsPerReplicate) ||
		supplied.pilotRootsPerReplicate < 2 ||
		typeof supplied.budgetCapped !== 'boolean' ||
		!validReceiverSize(supplied.receiver) ||
		!Array.isArray(supplied.unresolvedFlags) ||
		!Array.isArray(supplied.sources)
	)
		return null;
	if (supplied.sources.length !== plan.sources.length) return null;
	const bySource = new Map<string, CausticAllocationSourceReport>();
	for (const source of supplied.sources) {
		if (
			!source ||
			typeof source !== 'object' ||
			typeof source.sourceId !== 'string' ||
			bySource.has(source.sourceId) ||
			!Number.isSafeInteger(source.allocatedRoots) ||
			!Number.isSafeInteger(source.actualRootsPerReplicate) ||
			typeof source.budgetCapped !== 'boolean' ||
			typeof source.sparse !== 'boolean' ||
			!Array.isArray(source.unresolvedFlags)
		)
			return null;
		bySource.set(source.sourceId, source);
	}
	for (const planSource of plan.sources) {
		const source = bySource.get(planSource.sourceId);
		if (!source) return null;
		if (source.actualRootsPerReplicate !== planSource.targetPerReplicate) return null;
		if (source.allocatedRoots < planSource.targetRoots) return null;
	}
	return {
		status: 'allocated',
		reason: supplied.reason,
		planKey: plan.planKey,
		pilotReplicates: supplied.pilotReplicates,
		pilotRootsPerReplicate: supplied.pilotRootsPerReplicate,
		sources: [...supplied.sources]
			.map((source) => ({
				...source,
				unresolvedFlags: [...source.unresolvedFlags],
			}))
			.sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0)),
		unresolvedFlags: [...supplied.unresolvedFlags],
		budgetCapped: supplied.budgetCapped,
		receiver: { ...supplied.receiver },
		...(validWs6FieldPilot(
			supplied.fieldPilot,
			plan.sources.map(({ sourceId }) => sourceId),
		)
			? { fieldPilot: supplied.fieldPilot }
			: {}),
	};
}

/** How often a solve that waits for the GPU looks whether it was stopped. */
const STOP_WATCH_MS = 4;

/** The plan with targets of its own, where they have the form of any. */
const withOwnTargets = (plan: Ws6ProductionPlan): Ws6ProductionPlan =>
	plan.terminalTargets && validWs6SealedTerminalTargets(plan.terminalTargets)
		? Object.freeze({
				...plan,
				terminalTargets: ownWs6SealedTerminalTargets(plan.terminalTargets),
			})
		: plan;

async function runProductionSession(
	input: ProductionSessionInput,
): Promise<ProductionSessionResult> {
	const { scene, d1, epoch, observers = {} } = input;
	let job = input.job;
	const kind = input.kind;
	const settled = input.kind === 'continuation' ? input.settled : undefined;
	const budget: CausticBudget = {
		...DEFAULT_CAUSTIC_BUDGET,
		...(job.budget ?? {}),
	};
	const route: CausticRoute = job.route ?? 'd1-coupled';
	const modes: CausticModeSelection = selectCausticModes();
	const timings: Record<string, number> = {};
	const labels = new Set<string>();
	const spectralFirst = job.spectral !== 'rgb-control';
	const spectralMode = spectralFirst ? 'spectral-first' : 'rgb-control';
	const lanes = causticLanesFor(job.spectral);
	const laneCount = lanes.basis.dimension;
	const receiverFamilies = reportProductionReceiverFamilies(job.shading, spectralMode);
	for (const family of receiverFamilies) {
		for (const label of family.labels) labels.add(label);
		if (!family.qualified && family.transport !== 'no-diffuse')
			labels.add(`receiver-family-withheld:${family.materialId}`);
	}
	for (const label of spectralFirst
		? ['spectral-first', 'linear-spectral-first', 'display-projection-e2']
		: ['rgb-control', 'linear-rgb-comparison-control'])
		labels.add(label);
	const uTransport = receiverFamilies.some(
		(entry) => entry.transport === 'exact-u-moments' || entry.transport === 'exact-u-events',
	);
	const pilotIdentities: PilotIdentity[] = [];
	let endEarlyPilots: (() => void) | undefined;
	let endPilotSums: (() => Promise<void>) | undefined;
	const seenPilotRandomizations = new Set<string>();
	const seenPilotMeasurementEpochs = new Set<string>();
	const pilotRegistry = createPilotEpochRegistry();
	const pilotBoundaryIssues: string[] = [];
	const recordPilotPlan = (plan: SamplingPlan, role: Ws6PilotRole): void => {
		const spec = plan.getSpec();
		if (seenPilotMeasurementEpochs.has(plan.measurementEpoch))
			pilotBoundaryIssues.push(`duplicate-pilot-measurement-epoch:${plan.measurementEpoch}`);
		seenPilotMeasurementEpochs.add(plan.measurementEpoch);
		const randomizationIds = new Set<string>();
		for (const replicate of spec.replicates) {
			if (seenPilotRandomizations.has(replicate.randomizationId))
				pilotBoundaryIssues.push(`duplicate-pilot-randomization:${replicate.randomizationId}`);
			seenPilotRandomizations.add(replicate.randomizationId);
			randomizationIds.add(replicate.randomizationId);
			pilotIdentities.push({
				purpose: role,
				sourceId: plan.sourceId,
				measurementEpoch: plan.measurementEpoch,
				designEpoch: spec.designEpoch,
				randomizationId: replicate.randomizationId,
			});
		}
		const originIssues: ValidationIssue[] = [];
		validateProposalOrigin(
			spec.proposalOrigin,
			{
				purpose: spec.purpose,
				measurementEpoch: spec.measurementEpoch,
				proposalEpoch: spec.proposalEpoch,
				designEpoch: spec.designEpoch,
				randomizationIds,
			},
			'$.proposalOrigin',
			originIssues,
		);
		for (const issue of originIssues)
			pilotBoundaryIssues.push(`pilot-proposal:${issue.code}:${issue.path}`);
	};
	const validatePilotBoundary = (
		estimations: ReadonlyMap<
			string,
			{
				readonly measurementEpoch: string;
				readonly designEpoch: string;
				readonly randomizationIds: readonly string[];
			}
		>,
	): string | null => {
		if (pilotBoundaryIssues.length > 0) return pilotBoundaryIssues[0]!;
		for (const [sourceId, estimation] of estimations) {
			const sourcePilots = pilotIdentities.filter((pilot) => pilot.sourceId === sourceId);
			const independence = validatePilotIndependence(sourcePilots, estimation);
			if (!independence.ok)
				return `${sourceId}:${independence.issues[0]?.code ?? 'pilot-independence'}`;
			const estimationIds = new Set(estimation.randomizationIds);
			for (const pilot of sourcePilots)
				if (estimationIds.has(pilot.randomizationId))
					return `${sourceId}:shared-estimation-randomization`;
		}
		if (pilotIdentities.length > 0) labels.add('ws6-pilot-independent');
		return null;
	};
	const productionEstimationIdentity = (
		baseDesignEpoch: string,
		sourceId: string,
		replicates: number,
	) => ({
		measurementEpoch: `measure:${baseDesignEpoch}`,
		designEpoch: baseDesignEpoch,
		randomizationIds: Array.from(
			{ length: replicates },
			(_, index) => `${baseDesignEpoch}:${sourceId}:r${index}`,
		),
	});
	if (route === 'studio-no-d1') {
		labels.add('studio-no-d1');
		labels.add('explicit-diffuse-route');
	}
	// First light is on its way to the screen itself.
	const yieldTask = kind === 'direct' ? yieldCooperative : yieldBehind;
	const sliceClock = createSliceClock({
		softBudgetMs: Math.min(3, OPTICAL_FLOOR_POLICY.sliceSoftBudgetMs),
		watchdogMs: OPTICAL_FLOOR_POLICY.sliceWatchdogMs,
		yieldTask,
		...(job.ws6Allocation?.sliceTelemetry ? { resume: job.ws6Allocation.sliceTelemetry } : {}),
	});
	// The clock runs from here to the end of the session, so no work goes unmeasured. It
	// stops only while the task is yielded or another host (D1) owns it.
	sliceClock.beginUnit(SESSION_PHASE);
	const pause = async (): Promise<void> => {
		sliceClock.endUnit();
		await yieldTask();
		sliceClock.beginUnit();
	};
	/**
	 * Copies of sealed targets that this session made and then held against their seals. Nothing else is
	 * opened. Whoever handed the targets in may change its own bytes at any time, also while they are
	 * looked over, so the copy comes first and never leaves before the last step has read it.
	 */
	const vouched = new WeakSet<Ws6SealedTerminalTargets>();
	/**
	 * Holds a plan with its targets against their seals, and gives the plan with targets of this
	 * session's own; `null` means the session was cancelled.
	 */
	const verifyPlan = async (
		given: Ws6ProductionPlan,
	): Promise<
		| { readonly ok: true; readonly plan: Ws6ProductionPlan }
		| { readonly ok: false; readonly issues: readonly string[] }
		| null
	> => {
		const own = withOwnTargets(given);
		const found = await runCooperativeSteps(verifyWs6ProductionPlanSteps(own), sliceClock, halted);
		if (!found) return null;
		if (!found.value.ok) return { ok: false, issues: found.value.issues };
		if (own.terminalTargets) vouched.add(own.terminalTargets);
		return { ok: true, plan: own };
	};
	/**
	 * Targets that were kept beside finished light, as this session's own; `broken` unless they are
	 * those that were sealed, of these sources. `null` means the session was cancelled.
	 */
	const verifyKeptTargets = async (
		kept: Ws6SealedTerminalTargets,
		sources: readonly string[],
	): Promise<Ws6SealedTerminalTargets | 'broken' | null> => {
		if (!validWs6SealedTerminalTargets(kept)) return 'broken';
		const sealed = ownWs6SealedTerminalTargets(kept);
		const intact = await runCooperativeSteps(
			intactWs6SealedTerminalTargetsSteps(sealed),
			sliceClock,
			halted,
		);
		if (!intact) return null;
		const named = intact.value && ws6SealedTargetSources(sealed);
		if (!named || !sameWs6Sources(named, sources)) return 'broken';
		vouched.add(sealed);
		return sealed;
	};
	/**
	 * Terminal targets travel sealed; `null` means the session was cancelled. Opened targets may be
	 * sealed again under another digest, so bytes that nobody held against theirs never get that far.
	 */
	const openTargets = async (
		sealed: Ws6SealedTerminalTargets,
	): Promise<Ws6TerminalTargets | null> => {
		if (!vouched.has(sealed)) throw new Error('ws6-terminal-targets-unverified');
		return (
			(await runCooperativeSteps(openWs6TerminalTargetsSteps(sealed), sliceClock, halted))?.value ??
			null
		);
	};
	/** The same design for the receivers of this scene. */
	const fitDesign = async (design: KeptDesign, base: ReceiverMesh) => {
		sliceClock.beginUnit('ws6-fit-design');
		const { partitionRefinement: refinement, terminalTargets: sealed } = design.plan;
		const replay = await runWs6MeshSteps(
			ws6PartitionReplaySteps(base, refinement?.splitRounds ?? [], {
				maxLiveCells: budget.maxLeaves,
				carry: true,
			}),
			sliceClock,
			halted,
		);
		if (!replay) return null;
		if (!replay.value.ok) return { ok: false as const };
		const { mesh, splitRounds } = replay.value;
		const cells = new Map(mesh.cells.filter((cell) => cell.isLeaf).map((c) => [c.cellId, c]));
		const cellIds = await runCooperativeSteps(
			sortedSteps([...cells.keys()], (a, b) => (a < b ? -1 : a > b ? 1 : 0)),
			sliceClock,
			halted,
		);
		const opened = sealed && (await openTargets(sealed));
		if (!cellIds || (sealed && !opened)) return null;
		const targets = opened && design.gains ? scaleWs6TerminalTargets(opened, design.gains) : opened;
		const fitted =
			targets &&
			(await runCooperativeSteps(
				fitTargetsSteps(
					targets,
					design.cellIds,
					cellIds.value,
					(id) => cells.get(id)!.coveredAreaM2,
				),
				sliceClock,
				halted,
			));
		if (targets && !fitted) return null;
		if (fitted && !fitted.value) return { ok: false as const };
		const created = await runCooperativeSteps(
			ws6ProductionPlanSteps({
				sources: design.plan.sources,
				replicateCount: design.plan.replicateCount,
				...(design.plan.milestones.length === 1
					? { oneLook: true }
					: design.plan.milestones.length === 2
						? { twoLooks: true }
						: {}),
				unresolvedFlags: design.plan.unresolvedFlags,
				planReasons: design.plan.planReasons,
				...(fitted?.value ? { terminalTargets: fitted.value } : {}),
				...(splitRounds.length > 0
					? {
							partitionRefinement: {
								baseCellSizeM: baseCells?.sizeM ?? budget.cellSizeM,
								...(baseCells?.coarser.length ? { coarserAreas: baseCells.coarser } : {}),
								splitRounds,
								partitionGeneration: mesh.partitionGeneration,
							},
						}
					: {}),
			}),
			sliceClock,
			halted,
		);
		sliceClock.beginUnit(SESSION_PHASE);
		if (!created) return null;
		if (!created.value.ok) return { ok: false as const };
		const { plan } = created.value;
		return {
			ok: true as const,
			plan,
			mesh,
			allocation: {
				...design.allocation,
				// The light that this plan makes is as strong as the lights are now, and so are its pilots.
				...(design.allocation.fieldPilot && design.gains
					? { fieldPilot: scaleWs6FieldPilot(design.allocation.fieldPilot, design.gains) }
					: {}),
				planKey: plan.planKey,
				receiver: {
					leaves: mesh.leafCount,
					bytes: mesh.leafCount * RECEIVER_LEAF_BYTES,
				},
			},
		};
	};
	const sliceTelemetry = (): SliceClockStats => {
		const stats = sliceClock.finish();
		sliceClock.beginUnit();
		return stats;
	};
	const sharedCapacity = observers.capacity ?? null;
	const relightStore: CausticRelightableStore | null = observers.relightable ?? null;
	const relightTopK =
		Number.isFinite(budget.relightTopK) && budget.relightTopK >= 1
			? Math.floor(budget.relightTopK)
			: DEFAULT_RELIGHT_TOP_K;
	const geometryCache = receiverGeometryCache(scene, sharedCapacity ?? undefined);
	const key = epochKeyOf(epoch);
	const worldKey = worldKeyOf(scene);
	const sourcesKey = job.sources.key;
	const productionDesignEpoch = `g4-6a:${key}:${sourcesKey.length}:${hashKey(sourcesKey)}${job.designEpochTag ? `:${job.designEpochTag}` : ''}`;
	let geometryKey: string | null = null;
	let relightContext: RelightTransportContext | null = null;
	let relightEntry: RetainedRelightEntry | null = null;
	let relightGains: Record<string, number> | null = null;
	let relightPinned = false;
	let relightMissReason: string | null = null;
	let relightReport: CausticLifecycleRelightReport | null = null;
	let relightMode = false;
	const started = performance.now();
	let phaseStart = started;
	const phase = (name: string) => {
		const now = performance.now();
		timings[name] = now - phaseStart;
		phaseStart = now;
		observers.onPhase?.(name);
	};
	const halted = () => stopped() || !scene.current(epoch);
	let stopped = input.stopped;
	/** Waits for work of another task, but no longer than this session goes on; null when it ended first. */
	const untilHalted = async <T>(work: Promise<T>): Promise<{ readonly value: T } | null> => {
		const done = work.then((value) => ({ value }));
		for (;;) {
			let timer!: ReturnType<typeof setTimeout>;
			const turn = new Promise<null>(
				(resolve) => (timer = setTimeout(resolve, HALT_CHECK_MS, null)),
			);
			const settled = await Promise.race([done, turn]).finally(() => clearTimeout(timer));
			if (settled) return settled;
			if (halted()) return null;
		}
	};
	let pinsGeometry = false;
	let released = false;
	let continuationStopped = false;
	let stepInFlight = false;
	let releasePending = false;
	let geometryReused = false;
	let casters: readonly string[] = [];
	let casterAdmission: readonly CausticCasterAdmission[] = [];
	let rootRanges: readonly Ws6MilestoneRange[] = [];
	let gatheredReport: readonly CausticGatheredReport[] = [];
	let planarReport: readonly CausticPlanarReport[] = [];
	let sourceIds: string[] = [];
	let untransported: string[] = [];
	let baseCells: BaseCells | null = null;
	let roots = 0;
	let slices = 0;
	let detail: string | null = null;
	let stagedReconstruction: CausticReconstructionReport | null = null;
	let stagedVariability: CausticVariabilityReport | null = null;
	let allocationReport: CausticAllocationReport | null = null;
	let guideKey: string | null = null;
	let retainedStatistics: readonly RetainedSourceMoment[] = [];
	let uCollector: ProductionUCollector | null = null;
	let uStoreOutcome: ProductionUStoreOutcome | null = null;
	/** Flat rough sheets whose daylight the receivers gather, and that light. */
	let gatherSheets: GatherSheets | null = null;
	/** The flat sheets of the scene, found once: the photons' words and the receivers read the same. */
	let apertures: PlanarApertureDiscovery | undefined;
	let gatheredLight: GatheredLight | null = null;
	let help: ReturnType<SolveHelp['beginSolve']> | null = null;
	let forwardBlocks: ForwardBlocks | null = null;
	let forwardTracer: ForwardBlockTracer | null = null;
	/** What light crosses in the air. */
	let air: DaylightAir = {};
	/** Charges the U rows to this session's lease as they grow. */
	let reserveU: ((bytes: number) => boolean) | null = null;
	/** Charge the store for this many lit entries; false when they do not fit. */
	let reserveStatistics: ((entries: number) => boolean) | null = null;
	/** Charge the U table while it is built, then what is left of it: collected rows and table. */
	let chargeURows: (() => boolean) | null = null;
	let chargeUBuild: ((peak: number) => boolean) | null = null;
	let chargeUTable: ((rows: number, table: number, storeHeld: boolean) => boolean) | null = null;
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
			retainedMomentBytes: plainDataAccountedBytes(retainedStatistics),
			recomputeCostMs: 0,
		};
	let terminalReport: Ws6TerminalReport | null = null;
	let terminalInventory: Ws6BaselineInventory | null = null;
	let terminalReconciliation: Ws6TerminalReconciliation | null = null;
	let terminalStrata: Ws6ProductionStrataReport | null = null;
	let accuracySummary: Ws6AccuracySummary | null = null;
	/** Tables with a row per objective are made for whoever asked, and nobody else pays for them. */
	const wantsTables = Boolean(
		observers.onTerminalBreakdown ||
			observers.onTerminalInventory ||
			observers.onTerminalReplicates,
	);
	const coverageState: {
		published: boolean;
		readbackQualified: boolean;
		d1Labels: readonly string[];
	} = { published: false, readbackQualified: true, d1Labels: [] };
	let measuredTechniques: readonly (Ws6SourceTechniques | null)[] = [];
	const report = (
		extra: Partial<Pick<CausticReport, 'memory' | 'variability' | 'reconstruction'>> & {
			readonly outcome?: 'published' | 'withheld' | 'absent';
			readonly outcomeReason?: string | null;
		} = {},
	): CausticReport => {
		const outcome = extra.outcome ?? 'withheld';
		const boundedCoverage = [
			...(gatherSheets?.supports?.values() ?? gatherSheets?.apertures?.supports ?? []),
		]
			.filter((support) => isCappedRoughSheet(support.roughness))
			.map((support) => ({
				id: `rough-sheet-tail:${support.path}`,
				input: `sheet:${support.path}`,
				disposition: 'dispatched' as const,
				rule: 'smoothSheetTransfer 128-event rough-sheet residual bound',
				reason: `residualBound<=${ROUGH_SHEET_MAX_TAIL}`,
			}));
		const coverage: Ws6CoverageReport = buildWs6CoverageReport({
			outcome,
			outcomeReason: extra.outcomeReason ?? null,
			published: coverageState.published,
			readbackQualified: coverageState.readbackQualified,
			d1Labels: [...coverageState.d1Labels],
			labels: [...labels],
			untransported: [...untransported],
			casterAdmission: casterAdmission.map((entry) => ({
				caster: entry.caster,
				kind: entry.kind,
				admitted: entry.admitted,
				reason: entry.reason,
			})),
			transmissionFallback: labels.has('preview-approx-transmission')
				? 'preview-approx-transmission'
				: null,
			fogCount: job.sources.fog?.length ?? 0,
			weatherBodies: job.sources.sky?.field.weather?.bodies?.length ?? 0,
			gathered: gatheredReport.map((entry) => ({
				sourceId: entry.sourceId,
				unresolved: gatheredLight?.unresolvedOf(entry.sourceId) ?? 0,
			})),
			planar: planarReport.map((entry) => ({
				sourceId: entry.sourceId,
				fallbackOverlaps: entry.fallbackOverlaps,
			})),
			...(boundedCoverage.length > 0 ? { bounded: boundedCoverage } : {}),
			allocationSources: (allocationReport?.sources ?? []).map((entry) => ({
				sourceId: entry.sourceId,
				sparse: entry.sparse,
				unresolvedFlags: entry.unresolvedFlags,
			})),
			dispersiveReplay: {
				required: dispersiveReplayReport.required,
				admitted: dispersiveReplayReport.admitted,
				reason: dispersiveReplayReport.reason,
			},
		});
		return {
			version: CAUSTIC_PRODUCER_VERSION,
			route,
			receiverFamilies,
			dispersiveReplay: dispersiveReplayReport,
			spectral: {
				mode: spectralMode,
				basisId: spectralFirst
					? DEFAULT_SPECTRAL_PRODUCTION_CONTRACT.basisId
					: 'linear-rgb-control',
				basisKey: basisLayoutKey(lanes.basis),
				dimension: laneCount,
				measureTag: spectralFirst ? DEFAULT_SPECTRAL_PRODUCTION_CONTRACT.measureTag : null,
				samplingKey: spectralFirst ? DEFAULT_SPECTRAL_SAMPLING.key : null,
				responsePolicy: spectralFirst
					? 'spectral-first-display-projection'
					: 'rgb-comparison-control',
			},
			lifecycle: {
				route,
				receiverGeometryKey: geometryKey,
				receiverGeometryReused: geometryReused,
				receiverGeometryCache: geometryCache.stats() as ReceiverGeometryCacheStats,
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
			cellSizeM: baseCells && coarsestCellM(baseCells),
			coarserAreas: baseCells?.coarser ?? [],
			roots,
			rootRanges,
			gathered: gatheredReport,
			...(planarReport.length > 0 ? { planar: planarReport } : {}),
			slices,
			timingsMs: { ...timings, total: performance.now() - started },
			memory: extra.memory ?? null,
			variability: extra.variability ?? stagedVariability,
			reconstruction: extra.reconstruction ?? stagedReconstruction,
			allocation: allocationReport,
			terminal: terminalReport,
			accuracy: accuracySummary,
			baselineInventory: terminalInventory,
			reconciliation: terminalReconciliation,
			strata: terminalStrata,
			coverage,
			guideKey,
			sliceTelemetry: sliceTelemetry(),
			labels: [...labels].sort(),
			detail,
		};
	};
	const refuse = (
		status: 'absent' | 'withheld',
		reason: string,
		message?: string,
	): CausticContinuationRefusal => {
		labels.add(reason);
		// WS1 A1/A11: without a current G4 result the labelled raster transmission
		// stands in for dielectric casters. Presentation only, never D1 input.
		if (casterAdmission.some((entry) => entry.kind === 'dielectric'))
			labels.add('preview-approx-transmission');
		if (message) detail = message;
		return {
			status,
			epoch,
			sourcesKey,
			reason,
			report: report({ outcome: status, outcomeReason: reason }),
		};
	};
	const cancelled = (): CausticContinuationRefusal => ({
		status: scene.current(epoch) ? 'cancelled' : 'superseded',
		epoch,
		reason: scene.current(epoch) ? 'cancelled' : 'obsolete-acceptance',
	});

	let plan = null as Ws6ProductionPlan | null;
	/** The targets beside the kept light that this session uses, where its plan brings none. */
	let keptTargets = null as Ws6SealedTerminalTargets | null;
	/** Takes a plan as the one of this session; what it says is wrong with it otherwise. */
	const admitPlan = async (
		cont: OpenCausticContinuationInput,
	): Promise<CausticContinuationRefusal | null> => {
		const planCheck = await verifyPlan(cont.plan);
		if (!planCheck) return cancelled();
		if (!planCheck.ok)
			return refuse('withheld', 'ws6-continuation-invalid-plan', planCheck.issues.join(','));
		const own = planCheck.plan;
		plan = own;
		if (
			!cont.continuationId ||
			!cont.physicalKey ||
			!cont.realizationKey ||
			!cont.epochKey ||
			!cont.captureKey
		)
			return refuse('withheld', 'ws6-continuation-invalid-identity');
		if (cont.epochKey !== epochKeyOf(epoch))
			return refuse('withheld', 'ws6-continuation-epoch-mismatch');
		if (own.replicateCount !== budget.replicates)
			return refuse(
				'withheld',
				'ws6-continuation-replicate-mismatch',
				`plan replicates ${own.replicateCount} != budget replicates ${budget.replicates}`,
			);
		const maxBudgetRootsPerSource = ws6MostRoots(budget);
		if (
			!Number.isSafeInteger(maxBudgetRootsPerSource) ||
			maxBudgetRootsPerSource <= 0 ||
			// Its ranges were held against these caps with the form of the plan.
			own.sources.some((source) => source.capRoots > maxBudgetRootsPerSource)
		)
			return refuse(
				'withheld',
				'ws6-continuation-plan-exceeds-budget',
				`plan target exceeds budget cap ${maxBudgetRootsPerSource} roots per source`,
			);
		return null;
	};
	if (input.kind === 'continuation') {
		const refused = await admitPlan(input);
		if (refused) return { ok: false, outcome: refused };
	}
	if (kind === 'allocate') {
		const budgetCap = budget.replicates * budget.rootsPerReplicate;
		if (
			budget.replicates !== WS6_REPLICATE_COUNT ||
			!Number.isSafeInteger(budgetCap) ||
			budgetCap < WS6_BASE_ROOTS ||
			budget.rootsPerReplicate % WS6_CANONICAL_COMMIT_ROOTS !== 0
		)
			return {
				ok: false,
				outcome: refuse(
					'withheld',
					'ws6-allocation-noncanonical-budget',
					`canonical allocation requires ${WS6_REPLICATE_COUNT} replicates, a ${WS6_CANONICAL_COMMIT_ROOTS}-aligned rootsPerReplicate and a cap >= ${WS6_BASE_ROOTS}`,
				),
			};
	}
	if (!scene.current(epoch)) return { ok: false, outcome: cancelled() };
	if (halted()) return { ok: false, outcome: cancelled() };
	geometryCache.invalidateStaleEpoch(key);
	let plannedPartition =
		kind === 'continuation'
			? plan?.partitionRefinement
			: 'partition' in input
				? input.partition
				: undefined;
	const shading = new Map(job.shading);
	const patchSizeM = job.options.patch ?? 0.5;
	const snapshot: AcceptedSnapshot = buildProducerSnapshot(scene, epoch, job.revision, lanes);
	const snapshotKey = acceptedSnapshotKey(snapshot);
	const scan = scanCausticCasters(scene, shading);
	const casterBoxes = producerCasterBoxes(scene, scan.admission);
	const castersKey = casterBoxes
		.map(({ occurrencePath, min, max }) => [occurrencePath, min, max].join())
		.join('\n');
	const geometryDependencies = receiverDependenciesOf(scene, key, patchSizeM, budget);
	const baseGeometryKey = receiverGeometryKey(geometryDependencies);
	const requestedGeometryKey = baseGeometryKey;

	// 1 · Admission.
	casterAdmission = scan.admission;
	for (const entry of casterAdmission) {
		if (entry.admitted) continue;
		labels.add(`caster-refused:${entry.reason}`);
		if (entry.kind === 'dielectric') labels.add('preview-approx-transmission');
	}
	if (casterAdmission.some((entry) => entry.kind === 'dielectric' && entry.admitted))
		labels.add('dielectric-caster-active');
	const dielectricKey = dielectricSceneSignature(scene);
	const casterRevisionKey = casterAdmission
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
	const dispersiveCaster = casterAdmission.some((entry) => {
		if (entry.kind !== 'dielectric' || !entry.admitted || !entry.occurrencePath) return false;
		const solid = scene.occurrences.get(entry.occurrencePath)?.solid;
		return (
			solid?.status === 'qualified' &&
			solid.medium.refraction.kind === 'cauchy' &&
			solid.medium.refraction.b > 0
		);
	});
	const replay = job.dispersiveReplay;
	dispersiveReplayReport = {
		...dispersiveReplayReport,
		required: dispersiveCaster,
		dielectricKey,
		casterKey: casterRevisionKey,
	};
	if (replay) {
		const issues = validateDispersiveEyeReplayInput(replay);
		const reason = issues.length
			? 'dispersive-replay-invalid'
			: dispersiveCaster
				? null
				: 'dispersive-replay-without-dispersive-caster';
		if (reason) {
			dispersiveReplayReport = { ...dispersiveReplayReport, reason };
			return {
				ok: false,
				outcome: refuse(
					'withheld',
					reason,
					issues.map((entry) => `${entry.path}:${entry.code}`).join('; ') || undefined,
				),
			};
		}
		const { quadratureId, replayManifestKey, nodes } = replay.quadrature;
		dispersiveReplayReport = {
			...dispersiveReplayReport,
			admitted: true,
			quadratureId,
			replayManifestKey,
			nodeCount: nodes.length,
			identityKey: createSpectralReplayIdentity({
				basis: DEFAULT_SPECTRAL_BASIS,
				sampling: DEFAULT_SPECTRAL_SAMPLING,
				quadratureId,
				replayManifestKey,
				nodeCount: nodes.length,
				materialGeneration: `${dielectricKey}|${casterRevisionKey}`,
				geometryKey: requestedGeometryKey,
			}).key,
		};
		labels.add('dispersive-replay-admitted');
	} else if (dispersiveCaster) {
		labels.add('dispersive-eye-suffix-replay-required');
		dispersiveReplayReport = {
			...dispersiveReplayReport,
			reason: 'dispersive-eye-suffix-replay-required',
		};
	}
	if (scan.kind === 'none') {
		relightStore?.observe(`no-caster:${worldKey}:${requestedGeometryKey}:none`);
		return {
			ok: false,
			outcome:
				casterAdmission.length > 0
					? refuse('withheld', 'caustic-caster-refused')
					: refuse('absent', 'no-caustic-caster'),
		};
	}
	casters = scan.casters;
	const { candidates, untransported: skipped } = causticSourceCandidates(job.sources);
	untransported = skipped;
	for (const id of skipped) labels.add(`untransported-${id}`);
	// The lat-long field encodes the frozen sky map at cell centres; spatially
	// varying cloud and fog are not evaluated at the launch origin.
	if ((job.sources.sky && job.sources.sky.field.weather) || job.sources.fog?.length)
		labels.add('sky-field-origin-independent');
	const admission = admitForwardSources(candidates);
	for (const withheld of admission.withheldSources)
		labels.add(`source-withheld:${withheld.reason}`);
	const admitted = admission.admitted.filter((s) => s.storedGain > 0);
	sourceIds = admitted.map((s) => s.sourceId);
	if (relightStore) {
		relightContext = buildRelightTransportContext({
			worldKey,
			geometryKey: receiverGeometryKey({
				...geometryDependencies,
				epoch: worldKey,
			}),
			...(plannedPartition ? { partitionRefinement: plannedPartition } : {}),
			route,
			spectralKey: lanes.spectrumKey,
			dielectricKey,
			casterKey: `${casters.join('|')}\n${casterRevisionKey}`,
			replayKey: dispersiveReplayReport.identityKey ?? '',
			shading,
			fog: job.sources.fog,
			sky: job.sources.sky,
			replicates: budget.replicates,
			// Allocation asks which retained design exists, not for the budget cap.
			rootsPerReplicate:
				kind === 'allocate' ? WS6_BASE_ROOTS / WS6_REPLICATE_COUNT : budget.rootsPerReplicate,
			maxBounces: budget.maxBounces,
			topK: relightTopK,
			sources: job.sources,
			admittedSources: admitted,
			randomization: job.designEpochTag,
		});
		relightStore.observe(relightContext.transportKey);
	}
	if (admitted.length === 0) {
		return { ok: false, outcome: refuse('absent', 'no-transported-source') };
	}
	const designs = kind === 'direct' ? null : (observers.designs ?? null);
	/** Only finished light is worth keeping. */
	const keptLanes = kind === 'continuation' ? observers.lanes : undefined;
	let keptDesign = kind === 'allocate' && designs ? keptDesignFor(designs, scene, job) : null;
	if (keptDesign) {
		const intact = await verifyPlan(keptDesign.plan);
		if (!intact) return { ok: false, outcome: cancelled() };
		if (!intact.ok) {
			// What it says is not what was designed: it goes, and the pilots are asked again.
			designs!.drop(keptDesign.key);
			keptDesign = null;
			labels.add('ws6-design-broken');
		} else keptDesign = { ...keptDesign, plan: intact.plan };
	}
	if (kind === 'continuation') {
		const frozenPlan = plan!;
		const admittedSet = new Set(sourceIds);
		if (
			frozenPlan.sources.length !== sourceIds.length ||
			frozenPlan.sources.some((source) => !admittedSet.has(source.sourceId))
		)
			return {
				ok: false,
				outcome: refuse(
					'withheld',
					'ws6-continuation-plan-source-mismatch',
					`plan sources ${frozenPlan.sources.map((s) => s.sourceId).join(',')} != admitted ${sourceIds.join(',')}`,
				),
			};
		if (
			admitted.some(
				(source) =>
					!(frozenPlan.sources.find((s) => s.sourceId === source.sourceId)!.targetPerReplicate > 0),
			)
		)
			return {
				ok: false,
				outcome: refuse('withheld', 'ws6-continuation-invalid-plan'),
			};
	}
	phase('admission');
	if (halted()) return { ok: false, outcome: cancelled() };
	await pause();
	if (halted()) return { ok: false, outcome: cancelled() };

	// 2 · Receivers on real V1 charts, coarsened under the leaf budget.
	let built: Extract<V1ReceiverGeometryResult, { ok: true }> | null = null;
	let store: RawMeasureStore | null = null;
	let planarDispatch: PlanarWordDispatchTable | null = null;
	let planarFields: Map<string, PlanarSourceResult> | null = null;
	let planarPromise: Promise<'done' | 'stopped' | 'refused'> | null = null;
	let planarWaiting = false;
	/** The draws of planar light under way. */
	let planarDrawing: PlanarRun | null = null;
	const endPlanarDrawing = () => {
		planarDrawing?.end();
		planarDrawing = null;
	};
	/**
	 * What the operators of the first look are made of. Those of the last look have other radii over
	 * the same cells and edges, so it is charged and kept until then.
	 */
	const operatorTopologies: Ws6KeptTopologies = { open: null, closed: null };
	let topologyRoom: CapacityLease | null = null;
	const keepTopologies = (keep: boolean) => {
		topologyRoom?.release();
		topologyRoom = null;
		const cpu = keep ? keptTopologyBytes(operatorTopologies) : 0;
		if (cpu > 0)
			topologyRoom =
				sharedCapacity?.reserve('g4-operator-topology', { gpu: 0, cpu }, 'job-scratch') ?? null;
		if (topologyRoom || (keep && !sharedCapacity)) return;
		operatorTopologies.open = null;
		operatorTopologies.closed = null;
	};
	let planarRoom: CapacityLease | null = null;
	const releasePlanarRoom = () => {
		planarRoom?.release();
		planarRoom = null;
		endPlanarDrawing();
	};
	let residentSession: ResidentPhotonSession | null = null;
	const endResidentSession = () => {
		const session = residentSession;
		residentSession = null;
		session?.end();
	};
	const residentFields = new Map<string, ResidentSourceField>();
	const residentCommitted: Record<string, number[]> = {};
	/** What each light says of its physics and of how it was estimated, which its kept light goes on saying. */
	const pathLabels = new Map<string, Set<string>>();
	const labelPaths = (sourceId: string, named: Iterable<string>) => {
		const own = pathLabels.get(sourceId) ?? new Set<string>();
		pathLabels.set(sourceId, own);
		for (const label of named) {
			own.add(label);
			labels.add(label);
		}
	};
	/** Sources whose photons the GPU keeps; one that it loses is traced into the store from its first root. */
	const residentSources = new Set<string>();
	const residentSlices = new Map<string, number>();
	/**
	 * Whether the light stays on the GPU from the first root to the picture. `keptLights` has what each
	 * prefix of a source left there. Nothing reads a cell here unless the GPU has to give up.
	 */
	let staying = false;
	const keptLights = new Map<string, ResidentPhotonLight[]>();
	/** Light that was traced ahead and that nobody has taken yet. */
	const aheadLights = new Set<ResidentPhotonLight>();
	let gatheredPlanes: GatheredPlanes | null = null;
	const dropLights = () => {
		for (const light of [...[...keptLights.values()].flat(), ...aheadLights]) light.kept.letGo();
		keptLights.clear();
		aheadLights.clear();
		gatheredPlanes?.letGo();
		gatheredPlanes = null;
	};
	/** Says in the report what the plan of this session allocates. */
	let reportPlan: (() => void) | null = null;
	let storeOwned: RawMeasureStore | null = null;
	let ownership: ReturnType<typeof createOwnershipLedger> | null = null;
	let capacity: OpticalCapacity | null = sharedCapacity;
	let timelineLease: CapacityTimelineLease | null = null;
	/** The receiver geometry, charged once for this session and the pictures it publishes. */
	let receiverHolds: readonly SharedCharge[] = [];
	/** Live I1/I2 capacity + ownership holdings for resident photon & planar CPU buffers. */
	const numericHoldings = new Map<
		string,
		{
			readonly lease: CapacityLease | null;
			readonly handle: ResidentHoldingHandle | null;
		}
	>();
	let numericHoldingCount = 0;
	const releaseNumericHolding = (key: string) => {
		const held = numericHoldings.get(key);
		if (!held) return;
		numericHoldings.delete(key);
		if (held.handle && ownership?.isResidentLive(held.handle)) {
			ownership.releaseResident(held.handle);
		}
		if (held.lease && !held.lease.released()) held.lease.release();
	};
	const releaseAllNumericHoldings = () => {
		for (const key of [...numericHoldings.keys()]) releaseNumericHolding(key);
	};
	const openBlocks = (ranges: readonly Ws6MilestoneRange[]) =>
		createForwardBlocks({
			tracer: () => forwardTracer,
			ranges: ranges.flatMap(orderedBlocksOf),
			helpers: () => help?.tracers() ?? [],
			...(sharedCapacity
				? {
						reserve: (bytes: number) =>
							sharedCapacity.reserve(
								'g4-photons-ahead',
								{ gpu: 0, cpu: bytes },
								'reproducible-cache',
							),
					}
				: {}),
		});
	/** From here on the store is given the roots of `ranges`, in this order. */
	const openStoreBlocks = (ranges: readonly Ws6MilestoneRange[]) => {
		forwardBlocks?.release();
		forwardBlocks = openBlocks(ranges);
		const tracer = forwardTracer;
		const asked = new Set(ranges.map(({ sourceId }) => sourceId));
		if (tracer && asked.size > 0) help?.trace(tracer, [...asked].map(tracer.transportOf));
	};
	const beginHelp = (trace: ForwardTracerSetup | null) =>
		observers.helpers?.beginSolve(scene, trace, () => {
			gatheredLight?.share();
			forwardBlocks?.share();
		}) ?? null;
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
	/**
	 * Lets go of the tables that only the steps of this session read. What it published calls back into
	 * it for as long as it is shown, and would hold them all until then.
	 */
	let dropTables: (() => void) | null = null;
	const performRelease = () => {
		if (released) return;
		released = true;
		continuationStopped = true;
		dropTables?.();
		gatheredLight?.release();
		forwardBlocks?.release();
		dropLights();
		endResidentSession();
		releaseAllNumericHoldings();
		keepTopologies(false);
		releasePlanarRoom();
		help?.end();
		help = null;
		const acquired = timelineLease !== null || ownership !== null || storeOwned !== null;
		releaseStore();
		releaseRelightPin();
		if (pinsGeometry) geometryCache.pin(false);
		pinsGeometry = false;
		if (timelineLease && !timelineLease.released()) timelineLease.release();
		timelineLease = null;
		for (const hold of receiverHolds) hold.release();
		receiverHolds = [];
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
	const release = () => {
		if (released) return;
		continuationStopped = true;
		if (stepInFlight) {
			releasePending = true;
			return;
		}
		performRelease();
	};
	const failOpen = (outcome: CausticContinuationRefusal): ProductionSessionResult => {
		release();
		return { ok: false, outcome };
	};
	try {
		// A freshly designed plan must be traced: only a plan that was itself derived
		// from the retained field may be answered by that field.
		const tracesFreshPlan =
			kind === 'continuation' &&
			(settled !== undefined ||
				(job.ws6Allocation !== undefined && job.ws6Allocation.reason !== 'relight-reused'));
		if (tracesFreshPlan) relightMissReason = 'fresh-design';
		if (relightStore && relightContext && !tracesFreshPlan) {
			await relightStore.dropLost();
			const found = relightStore.acquire(relightContext);
			let broken = false;
			keptTargets = null;
			if (found.hit) {
				relightEntry = found.entry;
				relightPinned = true;
				const design = found.entry.ws6Design;
				// A plan brings targets of its own; without one, those beside the light are what it is held to.
				if (design?.terminalTargets && !plan?.terminalTargets) {
					const own = await verifyKeptTargets(
						design.terminalTargets,
						design.sources.map(({ sourceId }) => sourceId),
					);
					if (!own) return failOpen(cancelled());
					if (own === 'broken') broken = true;
					else keptTargets = own;
				}
				if (broken) {
					releaseRelightPin();
					relightEntry = null;
				}
			}
			const lookup = broken ? { hit: false as const, reason: 'retained-targets-broken' } : found;
			if (lookup.hit) {
				relightEntry = lookup.entry;
				relightGains = { ...lookup.gains };
				if (Object.values(relightGains).some((gain) => gain !== 1))
					labels.add('relight-gains-changed');
				if (!plannedPartition && relightEntry.partitionRefinement)
					plannedPartition = relightEntry.partitionRefinement;
				sourceIds = [...relightEntry.orderedSourceIds];
				labels.add('relight-reused');
				for (const [sourceId, named] of Object.entries(relightEntry.pathLabels))
					if (relightGains[sourceId] !== 0) for (const label of named) labels.add(label);
				if (relightEntry.residualSources.length > 0) labels.add('relight-residual-bucket');
				if (Object.values(relightGains).some((gain) => gain === 0))
					labels.add('relight-hidden-source');
			} else {
				relightMissReason = lookup.reason;
				labels.add('relight-replay');
				if (lookup.reason !== 'transport-key-miss') labels.add(`relight-replay-${lookup.reason}`);
			}
		}
		relightMode = relightEntry !== null;
		if (kind === 'allocate' && relightEntry) {
			const entry = relightEntry;
			const budgetCap = budget.replicates * budget.rootsPerReplicate;
			const admittedIds = admitted.map((source) => source.sourceId).sort();
			const design = entry.ws6Design;
			const designBySource = new Map(
				(design?.sources ?? []).map((source) => [source.sourceId, source]),
			);
			const retainedRoots = admittedIds.map(
				(sourceId) => WS6_REPLICATE_COUNT * (designBySource.get(sourceId)?.rootsPerReplicate ?? 0),
			);
			/** By its pilots, whose draws are not in the light that they judge. */
			const shortfall = design?.fieldPilot
				? ws6GainShortfall(
						design.fieldPilot,
						Object.fromEntries(admittedIds.map((id, i) => [id, retainedRoots[i]!])),
						Math.min(budgetCap, WS6_TARGET_CAP_ROOTS),
						relightGains!,
					)
				: [];
			const retainedTargets = keptTargets && (await openTargets(keptTargets));
			if (keptTargets && !retainedTargets) return failOpen(cancelled());
			// Gains never trace: what they ask for beyond the kept roots is said, and no more.
			const reusable =
				entry.replicates === WS6_REPLICATE_COUNT &&
				design !== undefined &&
				design.sources.length === admittedIds.length &&
				retainedRoots.every(
					(count) =>
						count <= ws6MostRoots(budget) &&
						count <= WS6_TARGET_CAP_ROOTS &&
						count >= WS6_BASE_ROOTS &&
						Number.isInteger(Math.log2(count / WS6_BASE_ROOTS)),
				);
			if (reusable) {
				// Gains rescale transport but never add evidence: the retained
				// design's limitations and frozen targets carry over.
				// Its paths too: the light may be evicted before the solve, which then traces the same ones.
				const sealing = ws6ProductionPlanSteps({
					sources: admittedIds.map((sourceId, index) => ({
						...(designBySource.get(sourceId)?.aims
							? { aims: designBySource.get(sourceId)!.aims }
							: {}),
						sourceId,
						targetRoots: retainedRoots[index]!,
						exponent: Math.log2(retainedRoots[index]! / WS6_BASE_ROOTS),
						sparse: designBySource.get(sourceId)?.sparse ?? false,
						unresolvedFlags: designBySource.get(sourceId)?.unresolvedFlags ?? [],
					})),
					replicateCount: WS6_REPLICATE_COUNT,
					// The light is finished already: an earlier milestone would show the same.
					oneLook: true,
					// A budget that fell short still does; the new gains can only add to that.
					planReasons: [
						...new Set([...(design?.planReasons ?? []), ...shortfall.map(ws6ShortfallReason)]),
					],
					...(retainedTargets
						? {
								terminalTargets: scaleWs6TerminalTargets(retainedTargets, relightGains!),
							}
						: {}),
					...(entry.partitionRefinement ? { partitionRefinement: entry.partitionRefinement } : {}),
				});
				const sealed = await runCooperativeSteps(sealing, sliceClock, halted);
				if (!sealed) return failOpen(cancelled());
				const created = sealed.value;
				if (created.ok) {
					const allocation = {
						...ws6PlanAllocation(created.plan, 'relight-reused', {
							leaves: entry.cellIds.length,
							bytes: entry.cellIds.length * RECEIVER_LEAF_BYTES,
						}),
						// For the light that is traced by this plan if the kept one is gone by then.
						...(design.fieldPilot
							? { fieldPilot: scaleWs6FieldPilot(design.fieldPilot, relightGains!) }
							: {}),
					};
					allocationReport = allocation;
					labels.add('ws6-allocation');
					if (allocation.budgetCapped) labels.add('ws6-allocation-capped');
					if (design.key) designs?.scaled(design.key, causticDesignKey(scene, job), relightGains!);
					release();
					return {
						ok: true,
						plan: created.plan,
						mesh: null,
						allocation,
						guideKey,
						labels: Object.freeze([...labels].sort()),
					};
				}
			}
			// The retained entry cannot supply a canonical plan under this budget:
			// drop the hit and run the normal validation-pilot preflight.
			releaseRelightPin();
			relightEntry = null;
			relightGains = null;
			relightMode = false;
			for (const label of ['relight-reused', 'relight-residual-bucket', 'relight-hidden-source'])
				labels.delete(label);
			plannedPartition = undefined;
			relightMissReason = 'retained-entry-incompatible';
			labels.add('relight-replay');
			labels.add('relight-replay-retained-entry-incompatible');
		}
		// Kept light has kept its receivers.
		const keptReceivers = relightEntry?.receivers;
		if (!keptReceivers) {
			sliceClock.endUnit();
			const there = await untilHalted(geometryCache.awaited(geometryDependencies));
			sliceClock.beginUnit();
			if (!there || halted()) return failOpen(cancelled());
		}
		const cached = keptReceivers ? null : geometryCache.lookup(geometryDependencies, castersKey);
		if (cached?.slices) sliceClock.absorb(cached.slices);
		if (sharedCapacity) {
			const preflightLeaves =
				(keptReceivers ?? cached)
					? (keptReceivers ?? cached)!.built.mesh.leafCount
					: Math.min(budget.maxLeaves, Math.max(64, scene.occurrences.size * 128));
			const preflightReceiverBytes = keptReceivers
				? 0
				: cached
					? Math.max(0, cached.built.accountedBytes - geometryCache.chargedBytes())
					: preflightLeaves * RECEIVER_LEAF_BYTES;
			// Statistics grow with the cells that receive light, so only the first step is known.
			// Allocation keeps no measure store; its first step is a pilot chunk.
			const preflightStoreBytes = relightMode
				? 0
				: kind === 'allocate'
					? PILOT_OBSERVATION_CHUNK * PILOT_OBSERVATION_BYTES
					: STATISTICS_CHUNK * momentEntryBytes(laneCount);
			const preflightCgScratch =
				relightMode || kind === 'allocate' ? 0 : WS6_SOLVE_CELL_BYTES * preflightLeaves;
			const preflightFieldBytes =
				relightMode || kind === 'allocate'
					? 0
					: fieldBoundBytes(preflightLeaves, laneCount, admitted.length);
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
				: kind === 'allocate'
					? [
							{
								name: 'receivers',
								bytes: { gpu: 0, cpu: preflightReceiverBytes },
								residencyClass: 'job-scratch',
							},
							{
								name: 'forward',
								bytes: {
									gpu: 0,
									cpu: preflightReceiverBytes + preflightStoreBytes,
								},
								residencyClass: 'job-scratch',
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
								bytes: {
									gpu: 0,
									cpu: preflightReceiverBytes + preflightStoreBytes,
								},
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
								bytes: {
									gpu: 0,
									cpu: preflightReceiverBytes + preflightFieldBytes,
								},
								residencyClass: 'job-scratch',
							},
							{
								name: 'coupled-d1',
								bytes: {
									gpu: 0,
									cpu: preflightReceiverBytes + preflightFieldBytes,
								},
								residencyClass: 'job-scratch',
							},
							{
								name: 'atomic-swap',
								bytes: {
									gpu: 0,
									cpu: (preflightReceiverBytes + preflightFieldBytes) * 2,
								},
								residencyClass: 'committed-optical',
							},
						];
			const timelineAdmission = sharedCapacity.admitTimeline('g4-caustic-producer', timelinePhases);
			if (!timelineAdmission.ok) {
				labels.add('capacity-admission-refused');
				return failOpen(
					refuse(
						'withheld',
						'capacity-admission-refused',
						`phase=${timelineAdmission.refusal.phase} domain=${timelineAdmission.refusal.domain} deficit=${timelineAdmission.refusal.deficitBytes}B`,
					),
				);
			}
			timelineLease = timelineAdmission.lease;
		}
		if (input.kind === 'continuation' && !input.tracesOnly && !relightMode) {
			// The plan says all that a photon needs, so helpers start before the receivers stand here.
			forwardBlocks = openBlocks(
				plan!.milestones.flatMap(({ ranges }) => bySource(ranges).flatMap(([, own]) => own)),
			);
			help = beginHelp(tracerSetupOf(input));
		}
		if (keptReceivers) {
			built = keptReceivers.built;
			geometryKey = requestedGeometryKey;
			geometryReused = true;
			baseCells = keptReceivers.cells;
			if (keptReceivers.coarsened) labels.add('receiver-coarsened');
		} else if (cached) {
			built = cached.built;
			geometryKey = cached.key;
			geometryReused = true;
			baseCells = cached.cells;
			if (cached.coarsened) labels.add('receiver-coarsened');
		} else {
			sliceClock.beginUnit('receiver-geometry');
			const basePartition = plannedPartition ?? keptDesign?.plan.partitionRefinement;
			const base = await buildBaseReceivers(
				{
					scene,
					generation: `g4-6a:${worldKey}`,
					coverageRevision: snapshot.coverage.revision,
					contactRevision: snapshot.coverage.contactRevision,
					patchSizeM,
					budget,
					...(basePartition
						? {
								planned: {
									sizeM: basePartition.baseCellSizeM,
									coarser: basePartition.coarserAreas ?? [],
								},
							}
						: {}),
					casters: casterBoxes,
					pause,
					stopped: halted,
				},
				sliceClock,
			);
			chargeCuts(scene, capacity);
			sliceClock.beginUnit(SESSION_PHASE);
			if (!base.ok)
				return failOpen(
					base.reason === 'cancelled'
						? cancelled()
						: refuse(
								'withheld',
								base.reason === 'receiver-leaf-budget-exceeded'
									? base.reason
									: `receiver-${base.reason}`,
							),
				);
			const stored = geometryCache.store(geometryDependencies, base.built, base.cells, {
				castersKey,
			});
			built = stored.built;
			geometryKey = stored.key;
			geometryReused = false;
			baseCells = base.cells;
			if (stored.coarsened) labels.add('receiver-coarsened');
		}
		await pause();
		if (halted()) return failOpen(cancelled());
		let activeMesh: ReceiverMesh = built.mesh;
		let activePatchBindings: readonly V1PatchChartBinding[] = built.patchBindings;
		let activeLeafPatchKeys: Readonly<Record<string, string>> = built.leafPatchKeys;
		let adaptiveRefinement: Ws6PartitionRefinement | undefined;
		const known =
			('plannedMesh' in input ? input.plannedMesh : null) ??
			keptReceivers?.mesh ??
			(plannedPartition && designs?.receivers(plannedPartition.partitionGeneration));
		if (plannedPartition && known?.partitionGeneration === plannedPartition.partitionGeneration) {
			activeMesh = known;
			// The same cells, split in the same rounds, whoever did it.
			if (plannedPartition.splitRounds.length > 0) labels.add('ws6-adaptive-replayed');
		} else if (plannedPartition) {
			sliceClock.beginUnit('ws6-partition-replay');
			const replay = await runWs6MeshSteps(
				ws6PartitionReplaySteps(activeMesh, plannedPartition.splitRounds, {
					maxLiveCells: budget.maxLeaves,
				}),
				sliceClock,
				halted,
			);
			sliceClock.beginUnit(SESSION_PHASE);
			if (!replay) return failOpen(cancelled());
			const replayed = replay.value;
			if (!replayed.ok || !replayed.refined)
				return failOpen(
					refuse(
						'withheld',
						'ws6-continuation-partition-mismatch',
						!replayed.ok ? replayed.message : 'replay produced no refinement',
					),
				);
			if (replayed.mesh.partitionGeneration !== plannedPartition.partitionGeneration)
				return failOpen(
					refuse(
						'withheld',
						'ws6-continuation-partition-mismatch',
						`partition generation ${replayed.mesh.partitionGeneration} != planned ${plannedPartition.partitionGeneration}`,
					),
				);
			activeMesh = replayed.mesh;
			for (const label of replayed.labels) labels.add(label);
		}
		if (plannedPartition) {
			adaptiveRefinement = plannedPartition;
			geometryKey = encodeCanonicalTuple([
				'g4-ws6-adaptive-geometry/v1',
				baseGeometryKey,
				plannedPartition.splitRounds,
				plannedPartition.partitionGeneration,
			]);
			labels.add('ws6-adaptive-replay');
		}
		if (keptDesign && !('receiversOnly' in input)) {
			const fitted = await fitDesign(keptDesign, activeMesh);
			if (!fitted) return failOpen(cancelled());
			if (fitted.ok) {
				designs!.fitted(fitted.mesh);
				labels.add('ws6-allocation');
				labels.add('ws6-design-kept');
				release();
				return {
					ok: true,
					plan: fitted.plan,
					mesh: fitted.mesh,
					allocation: fitted.allocation,
					guideKey,
					labels: Object.freeze([...labels].sort()),
				};
			}
		}
		if (kind === 'continuation') designs?.used(activeMesh);
		geometryCache.pin(true);
		pinsGeometry = true;
		const prepareSupport = async (
			targetMesh: ReceiverMesh,
			stop: () => boolean,
		): Promise<boolean> => {
			sliceClock.beginUnit('receiver-support');
			const ready = await prepareReceiverMeshSupportCooperative(targetMesh, sliceClock, stop);
			sliceClock.beginUnit(SESSION_PHASE);
			return ready;
		};
		/** Receiver geometry with the support index kept beside its mesh. */
		const supportBytes = (mesh: ReceiverMesh) => getRegisteredReceiverMeshSupport(mesh)?.bytes ?? 0;
		if (input.kind === 'allocate' && input.receiversOnly) {
			// A plan that refines them needs the support of the finer ones only.
			if (plannedPartition && designs) {
				if (!(await prepareSupport(activeMesh, halted))) return failOpen(cancelled());
				designs.fitted(activeMesh);
			}
			release();
			return { ok: true, receivers: true };
		}
		if (!(await prepareSupport(activeMesh, halted))) return failOpen(cancelled());
		const receiverMeshBytes = activeMesh.estimatedBytes;
		const receiverWrapperBytes = built.wrapperAccountedBytes;
		let receiverAccountedBytes = built.accountedBytes;
		if (adaptiveRefinement)
			receiverAccountedBytes += Math.max(0, activeMesh.estimatedBytes - built.mesh.estimatedBytes);
		receiverAccountedBytes += supportBytes(activeMesh);
		/** Geometry that grew after it was held; the session's own lease carries it. */
		const unheldReceiverBytes = () =>
			Math.max(
				0,
				receiverAccountedBytes - receiverHolds.reduce((sum, hold) => sum + hold.bytes(), 0),
			);
		const leaves = activeMesh.cells.filter((cell) => cell.isLeaf);
		if (!relightMode && spectralFirst && admitted.some(isGatheredSource)) {
			const gatheredAdmitted = admitted.filter(isGatheredSource);
			const found = await runCooperativeSteps(
				gatherSheetsSteps(scene, gatheredAdmitted),
				sliceClock,
				halted,
			);
			if (!found) return failOpen(cancelled());
			apertures = found.value.apertures;
			if (found.value.byPath.size > 0) gatherSheets = found.value;
		}
		const broadSources: ReadonlySet<string> = new Set(
			admitted.filter((source) => source.kind === 'sky').map((source) => source.sourceId),
		);
		const gatheredSources = gatherSheets ? admitted.filter(isGatheredSource) : [];
		const gatheredSheetPaths = gatherSheets ? [...gatherSheets.byPath.keys()].sort() : [];
		const reflectedSources = reflectedSourcesOf(gatheredSources, shading.values());
		/** What the photons of a source leave to the receivers. */
		const gatheredSheetsOf = (source: ForwardTransportContext['source']) =>
			gatherSheets && isGatheredSource(source)
				? {
						gatheredSheets: gatheredSheetPathsForSource(gatherSheets, source.sourceId),
						...(reflectedSources.has(source.sourceId) ? { gathersReflected: true } : {}),
					}
				: {};
		if (timelineLease && sharedCapacity) {
			const exactStoreBytes = relightMode
				? 0
				: kind === 'allocate'
					? PILOT_OBSERVATION_CHUNK * PILOT_OBSERVATION_BYTES
					: STATISTICS_CHUNK * momentEntryBytes(laneCount) +
						gatheredLightBytes(leaves.length, gatheredSources.length);
			const exactCgScratch =
				relightMode || kind === 'allocate' ? 0 : WS6_SOLVE_CELL_BYTES * leaves.length;
			const exactFieldBytes =
				relightMode || kind === 'allocate'
					? 0
					: fieldBoundBytes(
							leaves.length,
							laneCount,
							admitted.length,
							gatheredSources.filter(isSampledWhereSeen).length,
						);
			const exactAuxiliary = exactFieldBytes;
			const exactPeak = relightMode
				? exactAuxiliary
				: kind === 'allocate'
					? exactStoreBytes
					: exactStoreBytes + exactCgScratch + exactFieldBytes;
			const exactForward = exactStoreBytes;
			/**
			 * `u`: collected U rows, and the table made of them. `grown`: statistics beyond the
			 * first step. `built`: the same once the table exists. `held`: statistics
			 * that a later milestone still needs.
			 */
			const phaseTable = (u: number, grown: number, built = 2 * u, held = 0) =>
				relightMode
					? [
							{ name: 'relight', bytes: { gpu: 0, cpu: exactAuxiliary } },
							{ name: 'rhs', bytes: { gpu: 0, cpu: exactAuxiliary } },
							{ name: 'coupled-d1', bytes: { gpu: 0, cpu: exactAuxiliary } },
							{
								name: 'atomic-swap',
								bytes: { gpu: 0, cpu: exactAuxiliary * 2 },
							},
						]
					: kind === 'allocate'
						? [{ name: 'forward', bytes: { gpu: 0, cpu: exactForward } }]
						: [
								{
									name: 'forward',
									bytes: { gpu: 0, cpu: exactForward + grown + u },
								},
								{
									name: 'reconstruction',
									bytes: { gpu: 0, cpu: exactPeak + grown + built },
								},
								{
									name: 'rhs',
									bytes: { gpu: 0, cpu: exactAuxiliary + built + held },
								},
								{
									name: 'coupled-d1',
									bytes: { gpu: 0, cpu: exactAuxiliary + built + held },
								},
								{
									name: 'atomic-swap',
									bytes: { gpu: 0, cpu: exactAuxiliary * 2 + built + held },
								},
							];
			const baseBytes = built.accountedBytes;
			const parts = [
				{ object: built, bytes: baseBytes },
				{
					object: getRegisteredReceiverMeshSupport(activeMesh) ?? activeMesh,
					bytes: receiverAccountedBytes - baseBytes,
				},
			].filter((part) => part.bytes > 0);
			setReceiverChargeParts(activeMesh, parts);
			// The estimate covered the geometry, which now gets a charge of its own.
			timelineLease.trueUp({ gpu: 0, cpu: 0 }, { phaseTable: phaseTable(0, 0) });
			const holds = holdAllShared(
				sharedCapacity,
				parts,
				'g4-receiver-geometry',
				'committed-optical',
			);
			receiverHolds = holds ?? [];
			if (
				!holds ||
				!timelineLease.trueUp({ gpu: 0, cpu: exactPeak }, { phaseTable: phaseTable(0, 0) })
			) {
				labels.add('capacity-admission-refused');
				const refusal = sharedCapacity.stats().lastRefusal;
				return failOpen(
					refuse(
						'withheld',
						'capacity-admission-refused',
						refusal
							? `phase=true-up domain=${refusal.domain} deficit=${refusal.deficitBytes}B`
							: `phase=true-up domain=cpu required=${exactPeak}B`,
					),
				);
			}
			timelineLease.advancePhase(relightMode ? 'relight' : 'forward');
			let chargedU = 0;
			let grownStatistics = 0;
			const chargeForward = (u: number, grown: number): boolean => {
				const fits =
					!timelineLease ||
					timelineLease.trueUp(
						{ gpu: 0, cpu: exactForward + grown + u },
						{ phaseTable: phaseTable(u, grown), bid: true },
					);
				if (fits) [chargedU, grownStatistics] = [u, grown];
				return fits;
			};
			reserveU = (bytes) => {
				if (chargeForward(bytes, grownStatistics)) return true;
				chargeForward(0, grownStatistics);
				return false;
			};
			// The rows stay while the field is solved, and the table is made beside it.
			chargeURows = () =>
				!timelineLease ||
				timelineLease.trueUp(
					{ gpu: 0, cpu: exactPeak + grownStatistics + chargedU },
					{
						phaseTable: phaseTable(chargedU, grownStatistics, chargedU),
						bid: true,
					},
				);
			chargeUBuild = (peak) =>
				!timelineLease ||
				timelineLease.trueUp(
					{ gpu: 0, cpu: exactPeak + grownStatistics + peak },
					{
						phaseTable: phaseTable(chargedU, grownStatistics, peak),
						bid: true,
					},
				);
			chargeUTable = (rows, table, storeHeld) => {
				const beside = {
					gpu: 0,
					cpu: exactPeak + grownStatistics + rows + table,
				};
				const fits = !timelineLease || timelineLease.trueUp(beside, { bid: true });
				const kept = fits ? rows + table : 0;
				timelineLease?.trueUp(
					{ gpu: 0, cpu: exactPeak + grownStatistics + kept },
					{
						phaseTable: phaseTable(
							fits ? rows : 0,
							grownStatistics,
							kept,
							storeHeld ? exactForward + grownStatistics : 0,
						),
					},
				);
				chargedU = fits ? rows : 0;
				return fits;
			};
			reserveStatistics = (entries) => {
				const steps = Math.ceil(entries / STATISTICS_CHUNK);
				const grown = Math.max(0, steps - 1) * STATISTICS_CHUNK * momentEntryBytes(laneCount);
				return grown <= grownStatistics || chargeForward(chargedU, grown);
			};
		}
		const buildDomainResolverFor = async (targetMesh: ReceiverMesh, stop: () => boolean) => {
			sliceClock.beginUnit('receiver-domain');
			const targetLeaves = targetMesh.cells.filter((cell) => cell.isLeaf);
			const supportRegistration = getRegisteredReceiverMeshSupport(targetMesh);
			if (supportRegistration && supportRegistration.indexes.length > 0)
				labels.add('ws6-support-index');
			for (const diagnostic of supportRegistration?.diagnostics ?? [])
				labels.add(`ws6-support-${diagnostic.reason}`);
			const leaves = await runCooperativeSteps(domainLeavesOfSteps(targetLeaves), sliceClock, stop);
			if (!leaves) return null;
			const steps = acceptedDomainSteps(
				snapshot,
				{
					identityVersion: 1,
					partitionGeneration: targetMesh.partitionGeneration,
					snapshotKey,
					coverageRevision: snapshot.coverage.revision,
					contactRevision: snapshot.coverage.contactRevision,
					leaves: leaves.value,
				},
				supportRegistration && supportRegistration.indexes.length > 0
					? { supportIndexes: supportRegistration.indexes }
					: undefined,
			);
			const builtDomain = await runCooperativeSteps(steps, sliceClock, stop);
			if (!builtDomain) return null;
			const rules = await runCooperativeSteps(
				planarResolverRulesSteps(targetMesh, activePatchBindings),
				sliceClock,
				stop,
			);
			if (!rules) return null;
			const resolver = admitForwardSurfaceResolver({
				coverageRevision: snapshot.coverage.revision,
				default: { kind: 'excluded', reason: 'non-receiver-surface' },
				rules: rules.value,
			});
			sliceClock.beginUnit(SESSION_PHASE);
			return { domain: builtDomain.value, resolveSurfaceAddress: resolver };
		};
		const receiverDomain = await buildDomainResolverFor(activeMesh, halted);
		if (!receiverDomain) return failOpen(cancelled());
		let { domain, resolveSurfaceAddress } = receiverDomain;
		phase('receivers');
		if (halted()) return failOpen(cancelled());
		await pause();
		if (halted()) return failOpen(cancelled());

		if (!relightMode) {
			sliceClock.beginUnit('surface-tables');
			for (const surface of shading.values())
				if (!(await runCooperativeSteps(prepareSurfaceAlbedoSteps(surface), sliceClock, halted)))
					return failOpen(cancelled());
			sliceClock.beginUnit(SESSION_PHASE);
		}

		// 3 · Plans: validation-pilot allocation (direct/preflight) or the frozen
		// continuation plan; then shared transport contexts and store.
		const ceilings = {
			cpu: sharedCapacity
				? Math.min(sharedCapacity.limits().cpu, budget.cpuBytes)
				: budget.cpuBytes,
			gpu: 0,
		};
		ownership = createOwnershipLedger(snapshot, ceilings);
		let contexts: {
			readonly source: ForwardTransportContext['source'];
			readonly plan: SamplingPlan;
			readonly launchGuide: LaunchGuide | undefined;
			readonly pathBudget: PathBudget | undefined;
		}[] = [];
		let makeTransport:
			| ((
					source: ForwardTransportContext['source'],
					planInput: SamplingPlan,
					launchGuide: LaunchGuide | undefined,
					pathBudget?: PathBudget,
					support?: {
						readonly mesh: ReceiverMesh;
						readonly domain: AcceptedDomain;
						readonly resolveSurfaceAddress: ReturnType<typeof admitForwardSurfaceResolver>;
					},
			  ) => ForwardTransportContext)
			| null = null;
		const plannedPerReplicate: Record<string, number> = Object.fromEntries(
			admitted.map((source) => [source.sourceId, budget.rootsPerReplicate]),
		);
		/** Every root of a source that is traced in one go. */
		const whole = (sourceId: string) =>
			Array.from({ length: budget.replicates }, (_, replicateIndex) => ({
				sourceId,
				replicateIndex,
				firstOrdinal: 0,
				count: plannedPerReplicate[sourceId]!,
			}));
		if (!relightMode) {
			const aperture = computeOpticalSceneAperture(scene);
			const limits = { maxBounces: budget.maxBounces, rouletteStartBounce: 4 };
			const rectEmitters = job.sources.lights.flatMap((l) =>
				l.kind === 'rect' ? [l.emitter] : [],
			);
			const designEpoch = productionDesignEpoch;
			const pilotNamespaceBase = encodeCanonicalTuple([
				'g4-ws6-pilot-run/v1',
				snapshotKey,
				key,
				sourcesKey,
			]);
			const allocatePilotPlanIdentity = (input: {
				readonly source: ForwardTransportContext['source'];
				readonly role: Ws6PilotRole;
				readonly designAttempt: number;
				readonly wave: number;
				readonly replicates: number;
				readonly recipe: {
					readonly physicalRecipeKey: string;
					readonly samplingRecipeKey: string;
				};
				readonly phase: string;
			}): PilotPlanIdentity => {
				const replicateIds = Array.from({ length: input.replicates }, (_, index) => `r${index}`);
				const allocated = pilotRegistry.allocate({
					sourceId: input.source.sourceId,
					estimation: productionEstimationIdentity(
						designEpoch,
						input.source.sourceId,
						WS6_REPLICATE_COUNT,
					),
					runNamespace: encodeCanonicalTuple([
						pilotNamespaceBase,
						`a${input.designAttempt}`,
						input.phase,
					]),
					recipeKey: input.recipe.samplingRecipeKey,
					physicalRevision: input.recipe.physicalRecipeKey,
					designAttempt: input.designAttempt,
					role: input.role,
					wave: input.wave,
					replicateIds,
				});
				if (!allocated.ok)
					throw new Error(
						`Producer pilot epoch refused (${allocated.reason}): ${allocated.message}`,
					);
				const epoch = allocated.epoch;
				const seedTuples = epoch.seedTuples ?? [];
				return {
					measurementEpoch: epoch.measurementEpoch,
					designEpoch: epoch.designEpoch,
					proposalEpoch: epoch.proposalEpoch,
					randomizationIds: seedTuples.map((tuple) => tuple.randomizationId),
				};
			};
			type Support = {
				readonly mesh: ReceiverMesh;
				readonly domain: typeof domain;
				readonly resolveSurfaceAddress: typeof resolveSurfaceAddress;
			};
			const activeSupport = (): Support => ({
				mesh: activeMesh,
				domain,
				resolveSurfaceAddress,
			});
			// Launch proposals bind to the base partition: later splits move receiver
			// leaves, never caster boxes, so one guide serves the whole design attempt.
			const baseMesh = built.mesh;
			const guideInput = {
				scene,
				admission: casterAdmission,
				supportKey: baseMesh.partitionGeneration,
			};
			const analyticGuide = createProducerLaunchGuide(guideInput);
			const daylightGuide = createProducerLaunchGuide({
				...guideInput,
				openingsWithin: aperture.bounds,
			});
			const requiredCasters = [
				...new Set((analyticGuide?.boxes ?? []).map((box) => box.occurrencePath)),
			].sort();
			const guideReservationBytes =
				estimateLaunchGuideReservationBytes({
					targets: analyticGuide?.boxes.length ?? 0,
					baseQuadrants: 4 * baseMesh.leafCount,
					activeTrainingSources: 1,
				}).totalPeakBytes * admitted.length;
			/** The guide as this source may use it, or undefined for base-only launches. */
			const guideForSource = (
				source: ForwardTransportContext['source'],
				candidate: LaunchGuide | null | undefined,
			): LaunchGuide | undefined => {
				if (!candidate || candidate.boxes.length === 0) return undefined;
				if (source.kind === 'point' || source.kind === 'rect' || source.kind === 'disc')
					return candidate;
				if (source.kind !== 'distant' && source.kind !== 'sky') return undefined;
				const issues = validateLaunchGuideForAperture(candidate, {
					center: aperture.center,
					radius: aperture.radius,
					launchDistance: aperture.launchDistance,
				});
				return issues.length === 0 ? candidate : undefined;
			};
			const clouds = job.sources.sky?.field.weather;
			// Without the baked sky, which light does not cross and helpers need no copy of.
			const weather = clouds && {
				layer: clouds.layer,
				bodies: clouds.bodies,
				sky: clouds.sky,
				ground: clouds.ground,
			};
			air = {
				...(rectEmitters.length ? { rectEmitters } : {}),
				...(job.sources.fog?.length ? { fog: job.sources.fog } : {}),
				...(weather ? { weather } : {}),
			};
			// Frozen planar-word discovery for production continuation/direct solves (leaving
			// `allocate` blind pilot targets untouched for matched-objective accuracy).
			const g4Mode = resolveG4ExecutionMode();
			const discoverOwnWords = () =>
				g4Mode === 'resident-integrated' && spectralFirst && !air.fog?.length && !air.weather
					? discoverPlanarWords(scene, admitted, apertures ? { apertures } : {})
					: null;
			planarDispatch = kind === 'allocate' ? null : discoverOwnWords();
			const ownedPlanarWordsOf = (source: ForwardTransportContext['source']) => {
				const list = planarDispatch?.bySource.get(source.sourceId);
				if (!list || list.length === 0) return {};
				return {
					ownedPlanarWords: list.map((w) => ({
						sheetPath: w.sheet ? w.sheet.path : null,
						solidPath: w.solid.occurrencePath,
					})),
				};
			};
			const trackedCastersOf = (source: ForwardTransportContext['source']) =>
				gatherSheets && isGatheredSource(source)
					? requiredCasters.filter((path) => !gatheredSheetPaths.includes(path))
					: requiredCasters;
			makeTransport = (
				source: ForwardTransportContext['source'],
				planInput: SamplingPlan,
				launchGuide: LaunchGuide | undefined,
				pathBudget?: PathBudget,
				support: Support = activeSupport(),
			): ForwardTransportContext => {
				const trackedCasters = trackedCastersOf(source);
				return {
					scene,
					domain: support.domain,
					plan: planInput,
					source,
					aperture,
					shading,
					...(trackedCasters.length > 0 ? { casterOccurrencePaths: trackedCasters } : {}),
					...(launchGuide ? { launchGuide } : {}),
					...(pathBudget ? { pathBudget } : {}),
					...air,
					...gatheredSheetsOf(source),
					...ownedPlanarWordsOf(source),
					coverageRevision: snapshot.coverage.revision,
					expectedPartitionGeneration: support.mesh.partitionGeneration,
					resolveSurfaceAddress: support.resolveSurfaceAddress,
					spectral: lanes.forward,
					limits,
				};
			};
			const shadingOfMaterials = () => {
				const byId = new Map<string, SurfaceShading>();
				for (const occurrence of scene.occurrences.values())
					for (const material of occurrence.materials) {
						const surface = material?.drawableId ? shading.get(material.drawableId) : undefined;
						if (surface) byId.set(material!.id, surface);
					}
				return byId;
			};
			const recipeFor = (
				source: ForwardTransportContext['source'],
				launchGuide: LaunchGuide | undefined,
				pathBudget?: PathBudget,
				support: Support = activeSupport(),
			) =>
				deriveForwardProducerRecipe({
					source,
					aperture,
					scene,
					shading,
					resolveSurfaceAddress: support.resolveSurfaceAddress,
					...(launchGuide ? { launchGuide } : {}),
					...(pathBudget ? { pathBudget } : {}),
					...air,
					...gatheredSheetsOf(source),
					...ownedPlanarWordsOf(source),
					spectral: lanes.forward,
					limits,
				});
			/** Names the numbers of budgeted paths; an edit of the scene leaves it as it is. */
			const pathStream = (stage: string) => `${job.designEpochTag ?? ''}:${stage}`;
			const openPilot = (pilot: {
				readonly source: ForwardTransportContext['source'];
				readonly launchGuide: LaunchGuide | undefined;
				readonly role: Ws6PilotRole;
				readonly attempt: number;
				readonly wave: number;
				readonly replicates: number;
				readonly rootsPerReplicate: number;
				readonly phase: string;
				readonly support?: Support;
			}): {
				readonly transport: ForwardTransportContext;
				readonly plan: SamplingPlan;
			} => {
				const support = pilot.support ?? activeSupport();
				const pathBudget =
					budget.pathBudgets && pilot.launchGuide
						? (evenPathBudget(
								pathStream(`pilot-${pilot.wave}`),
								pilot.rootsPerReplicate,
								pilot.launchGuide.boxes.length,
							) ?? undefined)
						: undefined;
				const recipe = recipeFor(pilot.source, pilot.launchGuide, pathBudget, support);
				const pilotPlan = planPilotForSource(
					lanes,
					snapshotKey,
					pilot.source,
					recipe,
					{
						replicates: pilot.replicates,
						rootsPerReplicate: pilot.rootsPerReplicate,
					},
					`${designEpoch}:a${pilot.attempt}:${pilot.phase}`,
					pilot.role,
					pilot.launchGuide,
					allocatePilotPlanIdentity({
						source: pilot.source,
						role: pilot.role,
						designAttempt: pilot.attempt,
						wave: pilot.wave,
						replicates: pilot.replicates,
						recipe,
						phase: pilot.phase,
					}),
				);
				recordPilotPlan(pilotPlan, pilot.role);
				return {
					transport: makeTransport!(
						pilot.source,
						pilotPlan,
						pilot.launchGuide,
						pathBudget,
						support,
					),
					plan: pilotPlan,
				};
			};
			const productionGuide = (source: ForwardTransportContext['source']) =>
				guideForSource(
					source,
					source.kind === 'distant' || source.kind === 'sky' ? daylightGuide : analyticGuide,
				);

			// Blind design: one pilot block per source chooses the partition and the
			// root targets, then is dropped. Only this preflight changes topology before
			// a plan is frozen; a continuation replays the exact ordered splits.
			let design: {
				readonly allocation: Ws6ValidationAllocation;
				readonly pilotPerReplicate: number;
			} | null = null;
			const pathBudgets = new Map<string, PathBudget>();
			/** Pilots were traced by whoever traces paths in seconds. */
			let recorded = false;
			const planarSetup = (dispatch: PlanarWordDispatchTable): PlanarSetup => ({
				dispatch,
				sources: admitted,
				replicates: budget.replicates,
				seed: hashWords128(`g4-planar/v1:${pathStream('planar')}`)[0],
				unitScaleBySource: new Map(
					admitted.map(({ sourceId }) => [
						sourceId,
						lanes.units.kind === 'relative'
							? 1
							: lanes.units.spectrumScale * lanes.units.powerConversion,
					]),
				),
				draws:
					kind === 'direct'
						? { distantSmooth: 1, distantRough: 4, sky: 4 }
						: { distantSmooth: 4, distantRough: 16, sky: 16 },
				directions: uTransport,
			});
			const beginPlanar = async (setup: PlanarSetup, clock: SliceClock, stop: () => boolean) => {
				const receivers = await runCooperativeSteps(
					packPlanarReceiversSteps(activeMesh, activePatchBindings, activeLeafPatchKeys),
					clock,
					stop,
				);
				return (
					receivers &&
					startPlanarBlocks({
						scene,
						setup,
						receivers: receivers.value,
						help: observers.planarHelp,
						capacity: sharedCapacity ?? undefined,
						clock,
					})
				);
			};
			if (kind === 'allocate') {
				const baseSupport = activeSupport();
				const baseReceiverAccountedBytes = built.accountedBytes;
				const adaptiveFreeBytes = sharedCapacity
					? (() => {
							const stats = sharedCapacity.stats();
							const cpuFree = stats.limits.cpu - stats.used.cpu;
							const unifiedFree =
								stats.limits.unified !== undefined
									? stats.limits.unified - (stats.used.gpu + stats.used.cpu)
									: Number.POSITIVE_INFINITY;
							return Math.max(0, Math.min(cpuFree, unifiedFree));
						})()
					: null;
				let observationCount = 0;
				let chargedObservations = 0;
				/** Charge receiver, guide and pilot-observation bytes before they grow. */
				const chargeDesign = (): boolean => {
					if (!timelineLease) return true;
					const bytes = {
						gpu: 0,
						cpu:
							unheldReceiverBytes() +
							guideReservationBytes +
							chargedObservations * PILOT_OBSERVATION_BYTES,
					};
					return timelineLease.trueUp(bytes, {
						phaseTable: [{ name: 'forward', bytes }],
					});
				};
				let designRefused = false;
				const observe = (added: number): void => {
					observationCount += added;
					while (!designRefused && observationCount > chargedObservations) {
						chargedObservations += PILOT_OBSERVATION_CHUNK;
						if (!chargeDesign()) designRefused = true;
					}
				};
				const designStopped = () => halted() || designRefused;
				const stoppedOutcome = () => {
					if (!designRefused) return cancelled();
					labels.add('capacity-admission-refused');
					return refuse('withheld', 'capacity-admission-refused', 'phase=ws6-pilot-design');
				};
				if (!chargeDesign()) {
					designRefused = true;
					return failOpen(stoppedOutcome());
				}
				const litChartKeys = new Set<string>();
				const chartByLeaf = new Map(
					activeMesh.cells.map((cell) => [cell.cellId, cell.chartKey] as const),
				);
				const areaByLeaf = new Map(
					activeMesh.cells.map(
						(cell) => [cell.cellId, Math.max(1e-12, cell.coveredAreaM2)] as const,
					),
				);
				const allocationSources: Ws6ValidationAllocationSource[] = [];
				let pilotPerReplicate = 0;
				const previousAims = observers.aims ?? designs?.aims();
				let opaqueBlockerCache:
					| readonly import('./caster-visibility').OpaqueBlockerTri[]
					| undefined;
				if (admitted.some((s) => s.kind === 'distant')) {
					const builtCache = await runCooperativeSteps(
						buildOpaqueBlockerCacheSteps(scene),
						sliceClock,
						designStopped,
					);
					if (!builtCache) return failOpen(stoppedOutcome());
					opaqueBlockerCache = builtCache.value;
				}
				/** Opening a wave twice would count its pilots twice. */
				const waves = new Map<string, ForwardTransportContext>();
				const openWave = (
					source: ForwardTransportContext['source'],
					wave: number,
					rootsPerReplicate: number,
				) => {
					const name = `${wave}:${source.sourceId}`;
					const transport =
						waves.get(name) ??
						openPilot({
							source,
							launchGuide: productionGuide(source),
							role: 'validation',
							attempt: 0,
							wave,
							replicates: WS6_REPLICATE_COUNT,
							rootsPerReplicate,
							phase: `design-${wave}`,
						}).transport;
					waves.set(name, transport);
					return transport;
				};
				const { paths } = observers;
				const early = paths && createEarlyPilots({ scene, paths, openWave });
				endEarlyPilots = early?.end;
				/** The casters that the pilots of a light must show, and those that it does not reach straight. */
				const occlusions = new Map<
					string,
					{
						readonly directOccluded: ReadonlySet<string>;
						readonly requiredCasters: readonly string[];
					}
				>();
				const occlusionOf = async (source: ForwardTransportContext['source']) => {
					const known = occlusions.get(source.sourceId);
					if (known) return known;
					const ungatheredCasters = trackedCastersOf(source);
					const occlusionStep = await runCooperativeSteps(
						certifiedDistantOcclusionSteps(scene, source, ungatheredCasters, {
							...(opaqueBlockerCache ? { cachedOpaqueTris: opaqueBlockerCache } : {}),
							shading,
						}),
						sliceClock,
						designStopped,
					);
					if (!occlusionStep) return null;
					const { directOccluded, unreachable } = occlusionStep.value;
					// Only exclude casters proven unreachable across ALL transport histories (no lit
					// reflective/transmissive/specular redirectors); direct occlusion alone only
					// deprioritizes direct-aimed proposals while preserving >0 MIS and full screening.
					const requiredCasters =
						unreachable.size > 0
							? ungatheredCasters.filter((path) => !unreachable.has(path))
							: ungatheredCasters;
					const found = { directOccluded, requiredCasters };
					occlusions.set(source.sourceId, found);
					return found;
				};
				const pilotOnCpu = async (place: number) => {
					const source = admitted[place]!;
					const occlusion = await occlusionOf(source);
					if (!occlusion) return null;
					const { requiredCasters } = occlusion;
					return runWs6DesignPilot({
						sourceId: source.sourceId,
						// Photons leave gathered sheets to the receivers and omit certified-occluded distant casters.
						requiredCasters,
						guideBoxes: productionGuide(source)?.boxes.length ?? 0,
						pilotRepair:
							resolveG4ExecutionMode() === 'incumbent' ? null : (observers.pilotRepair ?? null),
						validLeafIds: new Set(areaByLeaf.keys()),
						recorder: early
							? (transport, most) => {
									const tracing = early.record(source, transport, most);
									const next = admitted[place + 1];
									return {
										...tracing,
										async records(range) {
											const records = await tracing.records(range);
											if (records) recorded = true;
											// The GPU traces the next light while this one is read.
											if (records && next) early.start(next);
											return records;
										},
									};
								}
							: null,
						openWave: (wave, rootsPerReplicate) =>
							early?.opened(source, wave) ?? openWave(source, wave, rootsPerReplicate),
						onObservations: observe,
						cellAreaM2: (cellId) => areaByLeaf.get(cellId)!,
						clock: sliceClock,
						shouldStop: designStopped,
					});
				};
				// The GPU traces the pilots and adds them up. What it cannot do here is done from scratch by
				// the CPU, from the same roots: what was decided until then stays.
				let sums: PilotSession | null = null;
				if (
					paths?.pilots &&
					resolveG4ExecutionMode() !== 'incumbent' &&
					spectralFirst &&
					admitted.length > 0
				) {
					const contexts = admitted.map((source) =>
						openWave(source, 0, WS6_PILOT_WAVE_ROOTS / WS6_REPLICATE_COUNT),
					);
					if (contexts.every((context) => context.pathBudget && context.launchGuide)) {
						sums = paths.pilots(
							{
								scene,
								contexts,
								mesh: activeMesh,
								bindings: activePatchBindings,
								leafPatchKeys: activeLeafPatchKeys,
								shadingByMaterialId: shadingOfMaterials(),
							},
							WS6_REPLICATE_COUNT,
						);
						endPilotSums = sums.end;
					}
				}
				/** What `answer` brings. A stopped solve ends its pilots and so waits for no GPU. */
				const endedOnStop = async <T>(session: PilotSession, answer: Promise<T>): Promise<T> => {
					const watch = setInterval(() => {
						if (!designStopped()) return;
						clearInterval(watch);
						void session.end();
					}, STOP_WATCH_MS);
					try {
						return await answer;
					} finally {
						clearInterval(watch);
					}
				};
				const giveUpSums = () => {
					void sums?.end();
					sums = null;
					labels.add('ws6-pilots-on-cpu');
				};
				let verdicts: ReadonlyMap<string, PilotVerdict> | null = null;
				if (sums) {
					const asked = [];
					for (const source of admitted) {
						const occlusion = await occlusionOf(source);
						if (!occlusion) return failOpen(stoppedOutcome());
						asked.push({
							requiredCasters: occlusion.requiredCasters,
							openWave: (wave: number) =>
								openWave(source, wave, WS6_PILOT_WAVE_ROOTS / WS6_REPLICATE_COUNT),
						});
					}
					sliceClock.endUnit();
					verdicts = await endedOnStop(
						sums,
						runResidentPilots({
							session: sums,
							sources: asked,
							clock: sliceClock,
							shouldStop: designStopped,
						}),
					);
					sliceClock.beginUnit(SESSION_PHASE);
					if (designStopped()) return failOpen(stoppedOutcome());
					if (verdicts) recorded = true;
					else giveUpSums();
				}
				/** What the CPU's pilots left, where the GPU did not add them up. */
				let streams: Ws6PilotStream[] | null = null;
				const streamsOnCpu = async (): Promise<Ws6PilotStream[] | null> => {
					if (streams) return streams;
					const own: Ws6PilotStream[] = [];
					for (const place of admitted.keys()) {
						const pilot = await pilotOnCpu(place);
						if (!pilot) return null;
						own.push(pilot.stream);
					}
					streams = own;
					return own;
				};
				const ownStreams: Ws6PilotStream[] = [];
				for (const [place, source] of admitted.entries()) {
					let pilot: PilotVerdict | null = verdicts?.get(source.sourceId) ?? null;
					if (!pilot) {
						const traced = await pilotOnCpu(place);
						if (traced) ownStreams.push(traced.stream);
						pilot = traced;
					}
					if (!pilot) return failOpen(stoppedOutcome());
					if (!pilot.evidenceSatisfied) labels.add('ws6-discovery-low-evidence');
					pilotPerReplicate = Math.max(pilotPerReplicate, pilot.rootsPerReplicate);
					const { directOccluded } = occlusions.get(source.sourceId)!;
					const before = previousAims?.[source.sourceId];
					const guidePaths = productionGuide(source)?.boxes.map((box) => box.occurrencePath) ?? [];
					const sparseSet = new Set(pilot.sparseCasters);
					const chosen =
						pilot.aims &&
						choosePathBudget({
							stream: pathStream('production'),
							...pilot.aims,
							...(directOccluded.size > 0
								? {
										deprioritized: guidePaths.map((path) => directOccluded.has(path)),
									}
								: {}),
							...(sparseSet.size > 0
								? { sparse: guidePaths.map((path) => sparseSet.has(path)) }
								: {}),
							before: before && budgetOfAims(before, guidePaths),
						});
					if (chosen) pathBudgets.set(source.sourceId, chosen.budget);
					allocationSources.push({
						...pilot.allocation,
						broad: source.kind === 'sky',
						...(chosen ? { noiseRatio: chosen.noiseRatio } : {}),
					});
				}
				if (!verdicts) streams = ownStreams;
				let pilotCells: Awaited<ReturnType<PilotSession['cells']>> = null;
				if (sums) {
					sliceClock.endUnit();
					pilotCells = await endedOnStop(sums, sums.cells(WS6_ADAPTIVE_FLOOR_M));
					sliceClock.beginUnit(SESSION_PHASE);
					if (designStopped()) return failOpen(stoppedOutcome());
					if (!pilotCells) giveUpSums();
				}
				if (!pilotCells && !(await streamsOnCpu())) return failOpen(stoppedOutcome());
				if (pilotCells) {
					const { leafIds, light } = pilotCells;
					for (let leaf = 0; leaf < leafIds.length; leaf++)
						for (let at = leaf; at < light.length; at += leafIds.length)
							if (light[at]! > 0) {
								litChartKeys.add(chartByLeaf.get(leafIds[leaf]!)!);
								break;
							}
					// What the pilots brought was unpacked in this very task.
					if (!(await sliceClock.checkpoint(designStopped))) return failOpen(stoppedOutcome());
				} else
					for (const { a, b } of streams!)
						for (const { cellId } of [...a, ...b]) {
							const chartKey = chartByLeaf.get(cellId);
							if (chartKey !== undefined) litChartKeys.add(chartKey);
						}
				sliceClock.beginUnit('ws6-partition-select');
				let pageSplitCellIds: string[] | undefined;
				if (resolveG4ExecutionMode() !== 'incumbent') {
					const based = await runCooperativeSteps(
						residentPageDirectorySteps(activeMesh),
						sliceClock,
						designStopped,
					);
					if (!based) return failOpen(stoppedOutcome());
					const basePageDir = based.value;
					const pilotRepLeafSums = new Float64Array(WS6_REPLICATE_COUNT * basePageDir.leafCount);
					if (pilotCells) {
						const { leafIds, light } = pilotCells;
						for (const [leaf, id] of leafIds.entries()) {
							const li = basePageDir.leafIndexById.get(id);
							if (li === undefined) continue;
							for (let r = 0; r < WS6_REPLICATE_COUNT; r++)
								pilotRepLeafSums[r * basePageDir.leafCount + li] =
									light[r * leafIds.length + leaf]!;
						}
						if (!(await sliceClock.checkpoint(designStopped))) return failOpen(stoppedOutcome());
					}
					for (const stream of pilotCells ? [] : streams!) {
						for (const obs of [...stream.a, ...stream.b]) {
							const li = basePageDir.leafIndexById.get(obs.cellId);
							if (li === undefined) continue;
							const firstColon = obs.rootId.indexOf(':');
							const secondColon = obs.rootId.indexOf(':', firstColon + 1);
							const rep =
								firstColon >= 0 && secondColon > firstColon
									? Number(obs.rootId.slice(firstColon + 1, secondColon))
									: 0;
							if (rep >= 0 && rep < WS6_REPLICATE_COUNT) {
								pilotRepLeafSums[rep * basePageDir.leafCount + li]! += obs.weight;
							}
						}
					}
					const pageDecisions = evaluateAdaptivePageSplits({
						directory: basePageDir,
						pilotReplicateLeafSums: pilotRepLeafSums,
						replicates: WS6_REPLICATE_COUNT,
						minDepth: 3,
						maxDepth: 5,
						contrastFloor: 1e-3,
					});
					// Rank pages with statistically significant positive pilot contrast above noise
					// and cap targeted boundary splits so total leaves stay compact and well-conditioned.
					const rankedPages = pageDecisions
						.filter((d) => {
							const page = basePageDir.pages[d.pageId]!;
							const noiseFloor = (4 * d.pooledSe * d.pooledSe) / Math.max(1e-6, page.coveredAreaM2);
							return d.contrast > Math.max(1e-3, noiseFloor);
						})
						.sort((a, b) => b.contrast - a.contrast);
					const seeds: string[] = [];
					const maxExtraSplits = Math.max(
						0,
						Math.min(128, Math.floor((budget.maxLeaves - activeMesh.leafCount) / 8)),
					);
					for (const d of rankedPages) {
						if (seeds.length >= maxExtraSplits) break;
						const page = basePageDir.pages[d.pageId]!;
						// Pick the highest-energy pilot leaves in this high-contrast page.
						const pageCandidates: { readonly leafId: string; readonly sum: number }[] = [];
						for (let k = page.leafStart; k < page.leafEnd; k++) {
							const li = basePageDir.pageLeaves[k]!;
							if (basePageDir.leafDepth[li]! >= d.targetDepth) continue;
							let leafSum = 0;
							for (let r = 0; r < WS6_REPLICATE_COUNT; r++) {
								leafSum += pilotRepLeafSums[r * basePageDir.leafCount + li]!;
							}
							if (leafSum > 0)
								pageCandidates.push({ leafId: basePageDir.leafIds[li]!, sum: leafSum });
						}
						pageCandidates.sort((a, b) => b.sum - a.sum);
						for (const cand of pageCandidates.slice(0, 8)) {
							if (seeds.length >= maxExtraSplits) break;
							seeds.push(cand.leafId);
						}
					}
					if (seeds.length > 0) {
						pageSplitCellIds = seeds;
						labels.add(`resident-page-splits:${seeds.length}`);
					}
				}
				const selectionRun = await runWs6MeshSteps(
					ws6AdaptivePartitionSteps({
						mesh: activeMesh,
						...(pilotCells ? { moments: pilotCells.moments } : { streams: streams! }),
						productionRoots: budget.replicates * budget.rootsPerReplicate,
						maxLiveCells: budget.maxLeaves,
						...(adaptiveFreeBytes !== null ? { maxBytes: adaptiveFreeBytes } : {}),
						...(pageSplitCellIds ? { extraSplitCellIds: pageSplitCellIds } : {}),
					}),
					sliceClock,
					designStopped,
				);
				sliceClock.beginUnit(SESSION_PHASE);
				if (!selectionRun) return failOpen(stoppedOutcome());
				const selection = selectionRun.value;
				if (!selection.ok)
					return failOpen(refuse('withheld', 'ws6-adaptive-selection-failed', selection.message));
				await pause();
				if (selection.refined) {
					activeMesh = selection.mesh;
					observers.onPartition?.(
						partitionOf(
							baseCells,
							selection.splitRounds,
							activeMesh.partitionGeneration,
							budget.cellSizeM,
						),
					);
					if (!(await prepareSupport(activeMesh, designStopped))) return failOpen(stoppedOutcome());
					const refinedDomain = await buildDomainResolverFor(activeMesh, designStopped);
					if (!refinedDomain) return failOpen(stoppedOutcome());
					({ domain, resolveSurfaceAddress } = refinedDomain);
					receiverAccountedBytes =
						baseReceiverAccountedBytes +
						Math.max(0, activeMesh.estimatedBytes - baseSupport.mesh.estimatedBytes) +
						supportBytes(activeMesh);
					if (!chargeDesign()) {
						designRefused = true;
						return failOpen(stoppedOutcome());
					}
				}
				// The cells are settled, and with them the beams that fall on them.
				const words = observers.planarAhead && observers.planarHelp ? discoverOwnWords() : null;
				if (words?.entries.length) {
					const setup = planarSetup(words);
					const drawing = await beginPlanar(setup, sliceClock, designStopped);
					if (!drawing) return failOpen(stoppedOutcome());
					observers.planarAhead!.begin(
						planarRunKey(epoch, activeMesh.partitionGeneration, setup),
						drawing,
					);
				}
				// So is the first look: every plan begins with the same roots of each light, whatever it
				// allocates after them. The GPU has nothing else to do while the plan is counted out.
				if (
					observers.beginLook &&
					observers.paths &&
					resolveG4ExecutionMode() !== 'incumbent' &&
					admitted.length > 0
				) {
					const look = createWs6ProductionPlan({
						sources: admitted.map((source) => {
							const chosen = pathBudgets.get(source.sourceId);
							const boxes = productionGuide(source)?.boxes;
							return {
								sourceId: source.sourceId,
								targetRoots: WS6_BASE_ROOTS,
								exponent: 0,
								...(chosen && boxes
									? {
											aims: plannedAims(
												chosen,
												boxes.map((box) => box.occurrencePath),
											),
										}
									: {}),
							};
						}),
						replicateCount: WS6_REPLICATE_COUNT,
						oneLook: true,
						...(selection.refined
							? {
									partitionRefinement: partitionOf(
										baseCells,
										selection.splitRounds,
										activeMesh.partitionGeneration,
										budget.cellSizeM,
									),
								}
							: {}),
					});
					if (look.ok) {
						if (selection.refined) designs?.fitted(activeMesh);
						observers.beginLook(look.plan);
					}
				}
				// The same pilot supplies every allocation mean, variance and cost, read on
				// the selected mesh. It never enters the estimate, so choosing cells and
				// root counts from one block biases neither.
				const paged = await runCooperativeSteps(
					residentPageDirectorySteps(activeMesh),
					sliceClock,
					designStopped,
				);
				if (!paged) return failOpen(stoppedOutcome());
				const activePlanningDir = paged.value;
				const prevPlanning = designs?.planning() ?? null;
				const footprinted = await runCooperativeSteps(
					incrementalDisplayFootprintsSteps(
						activePlanningDir,
						WS6_DISPLAY_FOOTPRINT_M,
						prevPlanning,
					),
					sliceClock,
					designStopped,
				);
				if (!footprinted) return failOpen(stoppedOutcome());
				const fpInc = footprinted.value;
				const displayFootprints = fpInc.footprints;
				await pause();
				sliceClock.beginUnit('ws6-validation-variance');
				const votesKeyNow = JSON.stringify(selection.splitRegions ?? []);
				const regionRun = await runWs6MeshSteps(
					ws6ValidationRegionsSteps({
						mesh: activeMesh,
						votes: selection.splitRegions,
						leafPatchKeys: activeLeafPatchKeys,
						displayFootprints,
						directory: activePlanningDir,
						previous:
							prevPlanning?.validationRegions && prevPlanning.votesKey !== undefined
								? {
										directory: prevPlanning.directory,
										votesKey: prevPlanning.votesKey,
										leafPatchKeys: prevPlanning.leafPatchKeys,
										regions: prevPlanning.validationRegions,
									}
								: null,
					}),
					sliceClock,
					designStopped,
				);
				if (!regionRun) return failOpen(stoppedOutcome());
				const regions = regionRun.value;
				let dirtyObjectives: ReadonlySet<string> | null = null;
				if (designs) {
					const told = await runCooperativeSteps(
						incrementalObjectiveIncidenceSteps(regions, activePlanningDir, prevPlanning),
						sliceClock,
						designStopped,
					);
					if (!told) return failOpen(stoppedOutcome());
					const incidence = told.value;
					dirtyObjectives = incidence.dirtyObjectives;
					designs.keepPlanning({
						directory: activePlanningDir,
						edgeM: WS6_DISPLAY_FOOTPRINT_M,
						footprintsByChart: fpInc.footprintsByChart,
						chartRevision: fpInc.chartRevision,
						leafToRegions: incidence.leafToRegions,
						regionToLeaves: incidence.regionToLeaves,
						validationRegions: regions,
						votesKey: votesKeyNow,
						leafPatchKeys: activeLeafPatchKeys,
						regionSummariesById: null,
						regionSummarySignature: null,
						topologies: prevPlanning?.topologies ?? null,
						bytes: 0,
					});
				}
				let spread: Awaited<ReturnType<PilotSession['spread']>> = null;
				if (sums) {
					sliceClock.endUnit();
					spread = await endedOnStop(sums, sums.spread(regions, activeMesh));
					sliceClock.beginUnit('ws6-validation-variance');
					if (designStopped()) return failOpen(stoppedOutcome());
					if (!spread) giveUpSums();
				}
				if (!spread) {
					if (!(await streamsOnCpu())) return failOpen(stoppedOutcome());
					const moved: Ws6PilotStream[] = [];
					for (const stream of streams!) {
						const own = selection.refined
							? await runCooperativeSteps(
									relocateWs6PilotStreamSteps(stream, activeMesh),
									sliceClock,
									designStopped,
								)
							: { value: stream };
						if (!own) return failOpen(stoppedOutcome());
						moved.push(own.value);
					}
					const spreadRun = await runWs6MeshSteps(
						ws6PilotSpreadSteps(regions, moved),
						sliceClock,
						designStopped,
					);
					if (!spreadRun) return failOpen(stoppedOutcome());
					spread = spreadRun.value;
				}
				const varianceRun = await runWs6MeshSteps(
					ws6RegionSummariesSteps(
						regions,
						spread,
						dirtyObjectives &&
							prevPlanning?.regionSummariesById &&
							prevPlanning.regionSummarySignature
							? {
									summariesByRegionId: prevPlanning.regionSummariesById,
									dirtyObjectives,
									signature: prevPlanning.regionSummarySignature,
								}
							: null,
					),
					sliceClock,
					designStopped,
				);
				sliceClock.beginUnit(SESSION_PHASE);
				if (!varianceRun) return failOpen(stoppedOutcome());
				const variance = varianceRun.value;
				if (!variance.ok)
					return failOpen(refuse('withheld', 'ws6-allocation-refused', variance.message));
				if (designs) {
					const curPlanning = designs.planning();
					if (curPlanning && curPlanning.directory === activePlanningDir) {
						designs.keepPlanning({
							...curPlanning,
							regionSummariesById: new Map(variance.regions.map((r) => [r.regionId, r] as const)),
							regionSummarySignature: ws6RegionSummarySignature(spread.channelCount, spread.spread),
						});
					}
				}
				await pause();
				sliceClock.beginUnit('ws6-allocation');
				const allocationRun = await runCooperativeSteps(
					ws6ValidationAllocationSteps({
						mesh: activeMesh,
						regions: variance.regions,
						leafChannelsBySource: variance.leafChannelsBySource,
						channelCount: variance.channelCount,
						maxRootsPerSource: budget.replicates * budget.rootsPerReplicate,
						sources: allocationSources,
						litChartKeys,
						replicateCount: WS6_REPLICATE_COUNT,
					}),
					sliceClock,
					designStopped,
				);
				sliceClock.beginUnit(SESSION_PHASE);
				if (!allocationRun) return failOpen(stoppedOutcome());
				const allocation = allocationRun.value;
				void sums?.end();
				for (const label of [...selection.labels, ...allocation.labels]) labels.add(label);
				if (selection.refined) {
					adaptiveRefinement = partitionOf(
						baseCells,
						selection.splitRounds,
						activeMesh.partitionGeneration,
						budget.cellSizeM,
					);
					geometryKey = encodeCanonicalTuple([
						'g4-ws6-adaptive-geometry/v1',
						baseGeometryKey,
						adaptiveRefinement.splitRounds,
						adaptiveRefinement.partitionGeneration,
					]);
				}
				design = { allocation, pilotPerReplicate };
			}
			// A recipe describes the whole scene, so one source is a slice of its own.
			const recipes: ProducerGuideRecipe[] = [];
			for (const source of admitted) {
				if (!(await sliceClock.checkpoint(halted))) return failOpen(cancelled());
				const launchGuide = productionGuide(source);
				if (kind === 'direct' && budget.pathBudgets && launchGuide) {
					const cycle = budget.rootsPerReplicate;
					const even = evenPathBudget(pathStream('direct'), cycle, launchGuide.boxes.length);
					if (even && validPathBudget(even)) pathBudgets.set(source.sourceId, even);
				}
				const aims = plan?.sources.find((entry) => entry.sourceId === source.sourceId)?.aims;
				if (aims) {
					const planned = budgetOfAims(
						aims,
						launchGuide?.boxes.map((box) => box.occurrencePath) ?? [],
					);
					if (!planned) return failOpen(refuse('withheld', 'ws6-plan-aims-elsewhere'));
					pathBudgets.set(source.sourceId, planned);
				}
				const pathBudget = pathBudgets.get(source.sourceId);
				recipes.push({
					source,
					recipe: recipeFor(source, launchGuide, pathBudget),
					launchGuide,
					pathBudget,
				});
			}
			if (!(await sliceClock.checkpoint(halted))) return failOpen(cancelled());
			const appliedGuides = recipes.flatMap(({ source, launchGuide }) =>
				launchGuide ? [[source.sourceId, launchGuide.key] as const] : [],
			);
			if (appliedGuides.length > 0) {
				const distinct = new Set(appliedGuides.map(([, guideId]) => guideId));
				guideKey =
					distinct.size === 1
						? appliedGuides[0]![1]
						: encodeCanonicalTuple(['g4-ws6-source-guides/v1', appliedGuides]);
				labels.add('ws6-launch-guide');
			}
			if (appliedGuides.length < recipes.length) labels.add('ws6-launch-guide-unavailable');
			const replayOrderedBlock = (replayInput: OrderedReplayBlockInput): readonly unknown[] => {
				const context = contexts.find((c) => c.source.sourceId === replayInput.sourceId);
				if (!context || context.plan.planKey !== replayInput.planKey)
					throw new Error('ws6-ordered-replay-plan-mismatch');
				const transport = makeTransport!(
					context.source,
					replayInput.plan,
					context.launchGuide,
					context.pathBudget,
				);
				const replayBinding = validateForwardProducerBinding(
					transport,
					replayInput.replicateId,
					replayInput.firstOrdinal,
					replayInput.count,
				);
				if (!replayBinding.ok)
					throw new Error(
						`Producer binding refused (${replayBinding.reason}): ${replayBinding.message}`,
					);
				const roots: unknown[] = new Array(replayInput.count);
				for (let i = 0; i < replayInput.count; i += 1)
					roots[i] = traceForwardRoot(
						transport,
						replayInput.replicateId,
						replayInput.firstOrdinal + i,
						replayBinding,
					).rawHistory;
				return roots;
			};
			if (kind === 'direct') {
				// A direct run spends its configured fixed budget from geometry alone.
				labels.add(
					budget.replicates === WS6_REPLICATE_COUNT && budget.rootsPerReplicate === 512
						? 'ws6-first-light'
						: 'ws6-fixed-budget',
				);
			} else if (kind === 'allocate') {
				const allocated = design!.allocation.result;
				if (!allocated.ok)
					return failOpen(
						refuse(
							'withheld',
							'ws6-allocation-refused',
							`${allocated.reason}: ${allocated.message}`,
						),
					);
				const budgetCap = Math.min(
					budget.replicates * budget.rootsPerReplicate,
					WS6_TARGET_CAP_ROOTS,
				);
				if (budgetCap < WS6_BASE_ROOTS)
					return failOpen(
						refuse(
							'withheld',
							'ws6-allocation-below-canonical-base',
							`budget admits ${budgetCap} roots per source; canonical base requires ${WS6_BASE_ROOTS}`,
						),
					);
				const baseExponent = Math.floor(Math.log2(budgetCap / WS6_BASE_ROOTS));
				const planned = allocated.sources.map((source) => {
					const desiredRoots = Math.max(
						source.targetRoots,
						design!.allocation.fieldTargets[source.sourceId] ?? WS6_BASE_ROOTS,
					);
					const exponent = Math.min(
						Math.round(Math.log2(desiredRoots / WS6_BASE_ROOTS)),
						baseExponent,
					);
					return {
						source,
						desiredRoots,
						exponent,
						targetRoots: WS6_BASE_ROOTS * 2 ** exponent,
						sparse:
							source.sparseFloorApplied ||
							source.stopLimitedAtSparseFloor ||
							source.unresolvedFlags.includes('sparse-caster-support'),
					};
				});
				const aimsOf = (sourceId: string) => {
					const chosen = pathBudgets.get(sourceId);
					const boxes = recipes.find((entry) => entry.source.sourceId === sourceId)?.launchGuide
						?.boxes;
					return chosen && boxes
						? {
								aims: plannedAims(
									chosen,
									boxes.map((box) => box.occurrencePath),
								),
							}
						: {};
				};
				const unresolvedFlags = [
					...new Set(allocated.sources.flatMap((source) => source.unresolvedFlags)),
				].sort();
				await pause();
				if (halted()) return failOpen(cancelled());
				const planSources = planned.map((entry) => ({
					...aimsOf(entry.source.sourceId),
					sourceId: entry.source.sourceId,
					targetRoots: entry.targetRoots,
					capRoots: budgetCap,
					exponent: entry.exponent,
					sparse: entry.sparse,
					unresolvedFlags: entry.source.unresolvedFlags,
					planReasons: [
						...entry.source.planReasons,
						...(entry.targetRoots < entry.desiredRoots
							? [ws6ShortfallReason(entry.source.sourceId)]
							: []),
					],
				}));
				const planFlags = {
					...(resolveG4ExecutionMode() === 'incumbent'
						? recorded
							? { oneLook: true }
							: {}
						: recorded || observers.paths
							? { twoLooks: true }
							: {}),
					unresolvedFlags,
					planReasons: DESIGN_DEFICITS.flatMap(([label, reason]) =>
						labels.has(label) ? [reason] : [],
					),
					...(design!.allocation.terminalTargets
						? { terminalTargets: design!.allocation.terminalTargets }
						: {}),
					...(adaptiveRefinement ? { partitionRefinement: adaptiveRefinement } : {}),
				};
				const sealing = ws6ProductionPlanSteps({
					sources: planSources,
					replicateCount: WS6_REPLICATE_COUNT,
					...planFlags,
				});
				const sealed = await runCooperativeSteps(sealing, sliceClock, halted);
				if (!sealed) return failOpen(cancelled());
				const created = sealed.value;
				if (!created.ok)
					return failOpen(refuse('withheld', 'ws6-allocation-invalid-plan', created.message));
				const allocatedPlan = created.plan;
				if (designs) {
					const dirNow = buildResidentPageDirectory(activeMesh);
					const kept = designs.planning();
					if (kept?.directory !== dirNow) {
						const footprinted = await runCooperativeSteps(
							incrementalDisplayFootprintsSteps(dirNow, WS6_DISPLAY_FOOTPRINT_M, kept),
							sliceClock,
							halted,
						);
						if (!footprinted) return failOpen(cancelled());
						const fpNow = footprinted.value;
						const emptyIncidence = buildObjectiveIncidence([]);
						designs.keepPlanning({
							directory: dirNow,
							edgeM: WS6_DISPLAY_FOOTPRINT_M,
							footprintsByChart: fpNow.footprintsByChart,
							chartRevision: fpNow.chartRevision,
							leafToRegions: emptyIncidence.leafToRegions,
							regionToLeaves: emptyIncidence.regionToLeaves,
							validationRegions: null,
							topologies: kept?.topologies ?? null,
							bytes: 0,
						});
					}
				}
				// Sending the plan to the page is work of its own.
				await pause();
				if (halted()) return failOpen(cancelled());
				const sourceReports: CausticAllocationSourceReport[] = planned
					.map((entry) => ({
						sourceId: entry.source.sourceId,
						allocatedRoots: entry.desiredRoots,
						actualRootsPerReplicate: entry.targetRoots / WS6_REPLICATE_COUNT,
						budgetCapped: entry.targetRoots < entry.desiredRoots,
						sparse: entry.sparse,
						unresolvedFlags: entry.source.unresolvedFlags,
					}))
					.sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));
				const cappedAny = sourceReports.some((source) => source.budgetCapped);
				allocationReport = {
					status: 'allocated',
					reason: null,
					planKey: allocatedPlan.planKey,
					pilotReplicates: WS6_REPLICATE_COUNT,
					pilotRootsPerReplicate: design!.pilotPerReplicate,
					sources: sourceReports,
					unresolvedFlags,
					budgetCapped: cappedAny,
					receiver: {
						leaves: activeMesh.leafCount,
						bytes: receiverAccountedBytes,
					},
					...(design!.allocation.fieldPilot ? { fieldPilot: design!.allocation.fieldPilot } : {}),
				};
				const estimationBySource = new Map(
					admitted.map((source) => [
						source.sourceId,
						productionEstimationIdentity(designEpoch, source.sourceId, WS6_REPLICATE_COUNT),
					]),
				);
				const pilotBoundaryFailure = validatePilotBoundary(estimationBySource);
				if (pilotBoundaryFailure)
					return failOpen(refuse('withheld', 'ws6-pilot-independence', pilotBoundaryFailure));
				labels.add('ws6-allocation');
				if (cappedAny) labels.add('ws6-allocation-capped');
				allocationReport = {
					...allocationReport,
					sliceTelemetry: sliceTelemetry(),
				};
				// The solve that follows here goes on with these cells and their support.
				if (adaptiveRefinement) designs?.fitted(activeMesh);
				release();
				return {
					ok: true,
					plan: allocatedPlan,
					mesh: activeMesh,
					allocation: allocationReport,
					guideKey,
					labels: Object.freeze([...labels].sort()),
				};
			} else {
				reportPlan = () => {
					const frozenPlan = plan!;
					const supplied = job.ws6Allocation;
					const trusted = trustedWs6AllocationReport(supplied, frozenPlan);
					if (trusted) {
						allocationReport = trusted;
						labels.add('ws6-allocation');
						if (trusted.budgetCapped) labels.add('ws6-allocation-capped');
					} else {
						if (supplied) labels.add('ws6-allocation-untrusted');
						// Kept light that is gone is traced again: the pilots of its design still speak for it.
						const pilot =
							supplied?.reason === 'relight-reused' && supplied.planKey === frozenPlan.planKey
								? supplied.fieldPilot
								: undefined;
						allocationReport = {
							...ws6PlanAllocation(frozenPlan, 'frozen-production-plan', {
								leaves: activeMesh.leafCount,
								bytes: receiverAccountedBytes,
							}),
							...(validWs6FieldPilot(
								pilot,
								frozenPlan.sources.map(({ sourceId }) => sourceId),
							)
								? { fieldPilot: pilot }
								: {}),
						};
						labels.add('ws6-allocation-frozen');
						if (allocationReport.budgetCapped) labels.add('ws6-allocation-capped');
					}
					if (trusted && designs) {
						const designed = causticDesignKey(scene, job);
						if (!designs.find(designed))
							designs.keep({
								key: designed,
								// What is kept for others is not what the steps of this session read.
								plan: withOwnTargets(frozenPlan),
								allocation: trusted,
								cellIds: leaves.map((cell) => cell.cellId).sort(compareCodeUnits),
							});
					}
					labels.add('ws6-milestone-continuation');
					for (const planSource of frozenPlan.sources)
						plannedPerReplicate[planSource.sourceId] = planSource.targetPerReplicate;
				};
				if (!settled) reportPlan();
			}
			const replicateCount = kind === 'continuation' ? plan!.replicateCount : budget.replicates;
			contexts = [];
			for (const { source, recipe, launchGuide, pathBudget } of recipes) {
				if (!(await sliceClock.checkpoint(halted))) return failOpen(cancelled());
				const samplingPlan = planForSource(
					lanes,
					snapshotKey,
					source,
					recipe,
					{
						replicates: replicateCount,
						rootsPerReplicate: plannedPerReplicate[source.sourceId]!,
					},
					designEpoch,
					launchGuide,
				);
				contexts.push({ source, plan: samplingPlan, launchGuide, pathBudget });
			}
			const estimationBySource = new Map(
				contexts.map((context) => {
					const spec = context.plan.getSpec();
					return [
						context.source.sourceId,
						{
							measurementEpoch: context.plan.measurementEpoch,
							designEpoch: spec.designEpoch,
							randomizationIds: spec.replicates.map((rep) => rep.randomizationId),
						},
					] as const;
				}),
			);
			const pilotBoundaryFailure = validatePilotBoundary(estimationBySource);
			if (pilotBoundaryFailure)
				return failOpen(refuse('withheld', 'ws6-pilot-independence', pilotBoundaryFailure));
			store = createRawMeasureStore({
				domain,
				ownership,
				basisLayout: lanes.basis,
				plans: contexts.map((c) => c.plan),
				...(lanes.spectralDualMap ? { spectralDualMap: lanes.spectralDualMap } : {}),
				orderedPrefix: true,
				replayOrderedBlock,
			});
			const transports = new Map(
				contexts.map((context) => [
					context.source.sourceId,
					makeTransport!(context.source, context.plan, context.launchGuide, context.pathBudget),
				]),
			);
			const tracer = createForwardBlockTracer({
				store,
				transportOf: (sourceId) => transports.get(sourceId)!,
				plannedOf: (sourceId) => plannedPerReplicate[sourceId]!,
			});
			if ('tracesOnly' in input && input.tracesOnly) return { ok: true, tracer };
			const shadingByMaterialId = shadingOfMaterials();
			const g4ModeForResident = resolveG4ExecutionMode();
			if (g4ModeForResident !== 'incumbent' && !relightMode && spectralFirst) {
				help ??= beginHelp(null);
				const candidateSession =
					help?.residentPhotons?.({
						contexts: [...transports.values()],
						mesh: activeMesh,
						bindings: activePatchBindings,
						leafPatchKeys: activeLeafPatchKeys,
						shadingByMaterialId,
						replicates: budget.replicates,
					}) ?? null;
				if (candidateSession) {
					const tResReady0 = performance.now();
					sliceClock.endUnit();
					const ready = (await untilHalted(candidateSession.ready))?.value ?? false;
					sliceClock.beginUnit(SESSION_PHASE);
					timings['resident-ready'] =
						(timings['resident-ready'] ?? 0) + (performance.now() - tResReady0);
					if (halted()) {
						candidateSession.end();
						return failOpen(cancelled());
					}
					if (ready) {
						residentSession = candidateSession;
						for (const sourceId of transports.keys())
							if (candidateSession.accepts(sourceId)) residentSources.add(sourceId);
						staying =
							kind === 'continuation' &&
							residentSources.size === contexts.length &&
							!!candidateSession.traceLight &&
							!!help?.lightSolver;
					} else candidateSession.end();
				}
			}
			forwardTracer = tracer;
			if (residentSources.size < contexts.length && pathBudgets.size > 0) help ??= beginHelp(null);
			// Blocks opened before the receivers stood hold every source; the store is given only its own.
			if (!forwardBlocks || residentSources.size > 0)
				openStoreBlocks(
					(plan && kind === 'continuation'
						? plan.milestones.flatMap(({ ranges }) => bySource(ranges).flatMap(([, own]) => own))
						: contexts.flatMap((context) => whole(context.source.sourceId))
					).filter(({ sourceId }) => !residentSources.has(sourceId)),
				);
			else help?.trace(tracer, [...transports.values()]);
			if (uTransport) {
				const collecting = createProductionUCollectorSteps({
					mesh: activeMesh,
					bindings: activePatchBindings,
					leafPatchKeys: activeLeafPatchKeys,
					shadingByMaterialId,
					spectralMode,
					basisKey: basisLayoutKey(lanes.basis),
					snapshotKey,
					partitionGeneration: activeMesh.partitionGeneration,
					sourcesKey,
					sourceIds,
					keepSpectrum: dispersiveReplayReport.required,
					...(reserveU ? { reserve: reserveU } : {}),
				});
				const collected = await runCooperativeSteps(collecting, sliceClock, halted);
				if (!collected) return failOpen(cancelled());
				uCollector = collected.value;
				if (uCollector.active)
					for (const entry of receiverFamilies)
						if (entry.class === 'U' && entry.qualified)
							for (const sourceId of sourceIds)
								labelPaths(sourceId, [`u-receiver-transport:${entry.transport}`]);
			}
			if (gatherSheets) {
				const collector = uCollector?.active ? uCollector : null;
				help ??= beginHelp(null);
				const gathering = createGatheredLightSteps({
					ctx: { scene, ...air },
					mesh: activeMesh,
					bindings: activePatchBindings,
					leafPatchKeys: activeLeafPatchKeys,
					sheets: gatherSheets,
					sources: gatheredSources,
					seed: hashWords128(`g4-gather/v3:${pathStream('gather')}`)[0],
					shadingByMaterialId,
					reflected: { sourceIds: reflectedSources, shading },
					deviceGather: residentSession !== null || help?.gathersOnDevice?.() === true,
					...(collector
						? {
								onSample: (deposit) => collector.collectGathered(deposit),
								onMoments: (deposit) => collector.collectGatheredMoments(deposit),
							}
						: {}),
					onBlock: (ev) => {
						if (ev.again) {
							timings['gather-again-sum'] = (timings['gather-again-sum'] ?? 0) + ev.elapsedMs;
							timings['gather-again-cnt'] = (timings['gather-again-cnt'] ?? 0) + 1;
							return;
						}
						const k = ev.reflected ? 'gather-reflected-sum' : 'gather-direct-sum';
						timings[k] = (timings[k] ?? 0) + ev.elapsedMs;
						const c = ev.reflected ? 'gather-reflected-cnt' : 'gather-direct-cnt';
						timings[c] = (timings[c] ?? 0) + 1;
					},
					helpers: () => help?.gatherers() ?? [],
				});
				const gathered = await runCooperativeSteps(gathering, sliceClock, halted);
				if (!gathered) return failOpen(cancelled());
				gatheredLight = gathered.value;
				// Every sample is asked for at once: helpers gather while this worker traces photons.
				if (kind === 'direct') gatheredLight.ask(GATHER_FIRST_LIGHT_BATCHES, 1);
				else {
					const scale = Math.max(1, Math.floor(budget.gatherScale ?? 1));
					gatheredLight.ask(GATHER_BATCHES, scale * GATHER_SAMPLES_PER_BATCH, {
						distantSamples: scale * GATHER_DISTANT_SAMPLES_PER_BATCH,
						reflectedSamples: scale * GATHER_REFLECTED_SAMPLES_PER_BATCH,
					});
				}
				for (const { sourceId } of gatheredSources)
					labelPaths(sourceId, ['receiver-gathered-daylight']);
				const light = gatheredLight;
				help?.gather(light.setup, {
					keep: staying,
					samples: light.setup.sources.map(({ sourceId }) => light.samplesOf(sourceId)!.direct),
				});
			}
			if (planarDispatch && planarDispatch.entries.length > 0) {
				const dispatchForPlanar = planarDispatch;
				const collector = uCollector?.active ? uCollector : null;
				const setup = planarSetup(dispatchForPlanar);
				const over = () => halted() || released;
				planarWaiting = false;
				const runPlanar = async (): Promise<'done' | 'stopped' | 'refused'> => {
					const tPlanar0 = performance.now();
					// This thread also feeds the GPU, and every trip there takes several turns of it. Until
					// somebody waits for these beams they get only the time that is left over, in short turns.
					const planarClock = createSliceClock({
						softBudgetMs: 2,
						yieldTask: () => (planarWaiting ? yieldCooperative() : yieldToAll()),
					});
					planarClock.beginUnit('planar-cohort');
					const lit = admitted.filter(({ sourceId }) => dispatchForPlanar.bySource.has(sourceId));
					const leafIds = planarLeavesOf(activeMesh).map((cell) => cell.cellId);
					const cpu = lit.length * planarFieldBytes(leafIds.length, budget.replicates);
					planarRoom =
						sharedCapacity?.reserve('g4-planar-field', { cpu, gpu: 0 }, 'job-scratch') ?? null;
					if (sharedCapacity && !planarRoom) return 'refused';
					const drawing =
						observers.planarAhead?.take(
							planarRunKey(epoch, activeMesh.partitionGeneration, setup),
						) ?? (await beginPlanar(setup, planarClock, over));
					if (!drawing) return 'stopped';
					planarDrawing = drawing;
					observers.planarAhead?.watch(drawing);
					if (planarWaiting) drawing.hurry();
					if (drawing.receivers.unbound > 0) labels.add('planar-receivers-unbound');
					planarClock.endUnit();
					const blocks = await drawing.blocks;
					planarClock.beginUnit('planar-cohort');
					if (blocks === 'refused') return 'refused';
					if (!blocks || over()) return 'stopped';
					const integrated = await runCooperativeSteps(
						foldPlanarBlocksSteps(
							setup,
							leafIds,
							blocks,
							collector ? (deposit) => collector.collectPlanar(deposit) : undefined,
						),
						planarClock,
						over,
					);
					endPlanarDrawing();
					const planarSpent = planarClock.finish();
					sliceClock.absorb(planarSpent);
					if (!integrated) return 'stopped';
					planarFields = integrated.value;
					timings['planar-cohort'] = performance.now() - tPlanar0;
					timings['planar-work'] = planarSpent.totalWorkMs;
					for (const sourceId of planarFields.keys())
						labelPaths(sourceId, ['planar-cohort-active']);
					planarReport = [...planarFields.values()].map((res) => ({
						sourceId: res.sourceId,
						words: dispatchForPlanar.bySource.get(res.sourceId)?.length ?? 0,
						drawsPerReplicate: res.drawsPerReplicate,
						beamsEvaluated: res.beamsEvaluated,
						cellOverlaps: res.cellOverlaps,
						fallbackOverlaps: res.fallbackOverlaps,
						elapsedMs: res.elapsedMs,
						flux: res.flux,
					}));
					observers.onPlanarSummary?.({
						words: dispatchForPlanar.entries.length,
						sources: [...planarFields.values()].map((res) => ({
							sourceId: res.sourceId,
							drawsPerReplicate: res.drawsPerReplicate,
							beamsEvaluated: res.beamsEvaluated,
							cellOverlaps: res.cellOverlaps,
							fallbackOverlaps: res.fallbackOverlaps,
							elapsedMs: res.elapsedMs,
							flux: res.flux,
						})),
					});
					return 'done';
				};
				// Launch CPU planar cohort concurrently with GPU gather + GPU resident photons!
				planarPromise = runPlanar();
				// Whoever still waits is told of a fault; a session that has ended is not.
				planarPromise.catch(() => {});
			}
			storeOwned = store;
			await pause();
			if (halted()) return failOpen(cancelled());
		}
		if (kind === 'continuation') {
			phase('forward');
			if (halted()) return failOpen(cancelled());
		}

		// Mutable continuation state.
		const sealedBySourceMutable: Record<string, number[]> =
			kind === 'continuation'
				? Object.fromEntries(
						plan!.sources.map((source) => [
							source.sourceId,
							new Array<number>(plan!.replicateCount).fill(0),
						]),
					)
				: {};
		const sealedRangesMutable: Ws6MilestoneRange[] = [];
		let stepDone = 0;
		let terminal = false;
		let currentD1Id = input.id;
		const casterScreens = new Map(
			admitted.map((source) => [
				source.sourceId,
				new Ws6CasterScreenTally(plan?.replicateCount ?? budget.replicates),
			]),
		);
		let terminalEvidence: Ws6TerminalEvidence | null = null;
		/** What the report says of its goals; the tables by objective only when somebody asked. */
		const accountForAccuracySteps = function* (
			targets: Ws6TerminalTargets,
			evidence: Ws6TerminalEvidence,
			gate: Ws6TerminalReport,
			measured: {
				readonly gains: Readonly<Record<string, number>>;
				readonly designEpoch: string | null;
				readonly replicates: number;
				readonly techniques: readonly (Ws6SourceTechniques | null)[];
			},
		): Generator<void, void, void> {
			const from = performance.now();
			const { gains, designEpoch, replicates } = measured;
			const strata = buildWs6ProductionStrata({
				targets,
				evidence,
				allocation: allocationReport,
			});
			yield;
			accuracySummary = yield* summarizeWs6AccuracySteps(
				targets,
				evidence,
				gate,
				strata,
				wantsTables ? 'complete' : 'not-requested',
				gains,
			);
			if (wantsTables) {
				terminalStrata = strata;
				terminalReconciliation = reconcileWs6TerminalChecks({ targets, evidence, gains });
				yield;
				terminalInventory = buildWs6BaselineInventory({
					targets,
					evidence,
					gains,
					techniques: measured.techniques,
					replicates,
					...(designEpoch
						? {
								randomizationIdsBySource: Object.fromEntries(
									targets.sourceIds.map((sourceId) => [
										sourceId,
										productionEstimationIdentity(designEpoch, sourceId, replicates)
											.randomizationIds,
									]),
								),
							}
						: {}),
					designEpoch,
					planKey: plan?.planKey ?? null,
				});
				observers.onTerminalInventory?.(terminalInventory);
			}
			timings['accuracy-tables'] = performance.now() - from;
		};

		/** Project the sealed production replicates onto the frozen pilot objectives. */
		const measureTerminalSteps = function* (
			targets: Ws6TerminalTargets,
			stayed: StayedLight | null,
		): Generator<undefined, Ws6TerminalEvidence | null, undefined> {
			if (!store) return null;
			const replicates = plan!.replicateCount;
			const gatheredOf = (sourceId: string) =>
				stayed ? stayed.evidence.get(sourceId) : gatheredLight?.read(sourceId);
			const leafIds = sortedLeafIds;
			if (leafIds.length !== targets.leafCount) return null;
			const varianceBySource: (readonly number[])[] = [];
			const rootsBySource: (readonly number[])[] = [];
			const gatheredBySource: (readonly number[])[] = [];
			const sheets = targets.sourceIds.flatMap((sourceId) =>
				gatheredLight?.sourceIds.includes(sourceId)
					? screenGatheredSheets(
							sourceId,
							gatheredSheetPaths,
							gatheredOf(sourceId)?.sheetEvidence,
							gatheredOf(sourceId)?.unwatchedSheets,
						)
					: [],
			);
			const gatherScaleBySource: (readonly number[] | null)[] = [];
			const planarScaleBySource: (readonly number[] | null)[] = [];
			const techniques: (Ws6SourceTechniques | null)[] = [];
			const replicateTechniques: Ws6TechniqueReplicates[] = [];
			const unprovenBySource = new Map<string, ReadonlySet<string>>();
			/** Roots by slot and replicate, however a source was traced. */
			const slotRootsOf = (
				sourceId: string,
				drawn: readonly number[] | undefined,
			): Ws6SlotRoots | null => {
				if (!scoring) return null;
				const { roots } = scoring;
				const own = residentScored.get(sourceId);
				if (own !== undefined) return own && ((slot, r) => own[slot * replicates + r]!);
				const counted = drawn && roots?.read(sourceId, drawn);
				return counted ? (slot, r) => counted[slot]![r]! : null;
			};
			const judgeSupport = function* (sourceId: string, drawn: readonly number[] | undefined) {
				unprovenBySource.set(
					sourceId,
					yield* ws6UnprovenObjectivesSteps(
						targets,
						targets.sourceIds.indexOf(sourceId),
						slotRootsOf(sourceId, drawn),
						replicates,
						planarFields?.has(sourceId),
					),
				);
			};
			for (const sourceId of targets.sourceIds) {
				yield undefined;
				const tallies = stayed?.late.light.tallies.get(sourceId);
				if (tallies && !wantsTables) {
					// The GPU has found the spread of every slot, of all kinds of light together.
					techniques.push(null);
					const variance = Array.from(tallies.variance.subarray(3));
					if (!variance.every(Number.isFinite)) return null;
					yield* judgeSupport(sourceId, residentCommitted[sourceId]);
					rootsBySource.push(residentCommitted[sourceId]!);
					varianceBySource.push(variance);
					gatheredBySource.push(tallies.gathered ? Array.from(tallies.gatheredScale) : []);
					continue;
				}
				const ofTally = (tally: Float64Array | null) =>
					tally && terminalMomentsOf(stayed!.slots, tally, replicates);
				const residentRes = residentFields.get(sourceId);
				const sums = tallies
					? null
					: residentRes
						? residentRes.replicateSums
						: store.readReplicateLeafSums(sourceId, leafIds);
				yield undefined;
				const variance = tallies
					? ofTally(tallies.photons)?.variance
					: sums
						? yield* ws6TerminalVarianceSteps(targets, sums)
						: null;
				if (!variance) return null;
				rootsBySource.push(sums ? sums.roots : residentCommitted[sourceId]!);
				yield* judgeSupport(sourceId, sums ? sums.roots : residentCommitted[sourceId]);
				yield undefined;
				const light = stayed ? null : gatheredLight?.read(sourceId);
				const gathered = tallies
					? ofTally(tallies.gathered)
					: light && (yield* ws6TerminalMomentsSteps(targets, light.batches));
				if ((light || tallies?.gathered) && !gathered) return null;
				yield undefined;
				const planarRes = planarFields?.get(sourceId);
				const planarMoments = tallies
					? ofTally(tallies.planar)
					: planarRes && (yield* ws6TerminalMomentsSteps(targets, planarRes.replicateSums));
				if (planarRes && !planarMoments) return null;
				gatherScaleBySource.push(gathered ? gathered.scale : null);
				planarScaleBySource.push(planarMoments ? planarMoments.scale : null);
				if (wantsTables) {
					const drawn = residentCommitted[sourceId] ?? null;
					const planned = planarReport.find((own) => own.sourceId === sourceId);
					const slotsOf = (
						tally: Float64Array | null | undefined,
						leaves: Ws6ReplicateLeafSums | null | undefined,
					) =>
						tally
							? tallySlotValues(targets, stayed!.slots, tally, replicates)
							: leaves
								? replicateSlotValues(targets, leaves)
								: null;
					const own: { -readonly [K in keyof Ws6SourceTechniques]: Ws6TechniqueEvidence } = {};
					const keep = (
						technique: keyof Ws6SourceTechniques,
						spread: readonly number[],
						values: Ws6ObjectiveSlotValues[] | null,
						drawnPerReplicate: readonly number[] | null,
					) => {
						const roots =
							technique === 'forward' && slotRootsOf(sourceId, drawnPerReplicate ?? undefined);
						const counted = roots
							? Array.from({ length: scoring!.table.goals }, (_, slot) =>
									Array.from({ length: replicates }, (_, r) => roots(slot, r)),
								)
							: null;
						own[technique] = {
							variance: spread,
							drawnPerReplicate,
							scoringReplicates:
								values?.map((slot) => slot.values.filter((value) => value !== 0).length) ?? null,
							scoredRoots:
								counted?.map((own) => own.reduce((sum, count) => sum + count, 0)) ?? null,
						};
						if (values)
							replicateTechniques.push({
								sourceId,
								technique,
								roots: drawnPerReplicate,
								slots: counted
									? values.map((slot, at) => ({ ...slot, scoredRootsPerReplicate: counted[at]! }))
									: values,
							});
					};
					keep('forward', variance, slotsOf(tallies?.photons, sums), sums?.roots ?? drawn);
					if (gathered) {
						yield undefined;
						const samples = gatheredLight?.samplesOf(sourceId)?.direct;
						keep(
							'gather',
							gathered.variance,
							slotsOf(tallies?.gathered, light?.batches),
							light?.batches.roots ??
								(samples ? new Array<number>(replicates).fill(samples) : null),
						);
					}
					if (planarMoments) {
						yield undefined;
						keep(
							'planar',
							planarMoments.variance,
							slotsOf(tallies?.planar, planarRes?.replicateSums),
							planned ? new Array<number>(replicates).fill(planned.drawsPerReplicate) : null,
						);
					}
					techniques.push(own);
				}
				// Photons, gathered samples, and planar-word draws are independent, so variances add.
				// Note: the blind `allocate` pilot already includes planar words in `scaleBySource`
				// (whereas `gathered` sheets are excluded from the pilot), so ONLY `gathered.scale`
				// adds to `gatheredBySource` — keeping terminal targets 100% unchanged!
				varianceBySource.push(
					variance.map(
						(value, slot) =>
							value +
							(gathered ? gathered.variance[slot]! : 0) +
							(planarMoments ? planarMoments.variance[slot]! : 0),
					),
				);
				gatheredBySource.push(gathered ? gathered.scale : []);
			}
			if (observers.onTerminalBreakdown) {
				const missedEntries: {
					objectiveId: string;
					group: string;
					se: number;
					target: number;
					bySource: {
						sourceId: string;
						forwardSe: number;
						gatherSe: number;
						planarSe: number;
						pilotScale: number;
						gatherScale: number;
						planarScale: number;
					}[];
				}[] = [];
				let slotBase = 0;
				for (const [objIdx, objective] of targets.objectives.entries()) {
					const slots = objective.kind === 'peak' ? objective.leaves.length : 1;
					let worstSlot = 0;
					let maxVar = -1;
					for (let s = 0; s < slots; s++) {
						let comb = 0;
						for (let si = 0; si < targets.sourceIds.length; si++) {
							comb += varianceBySource[si]![slotBase + s]!;
						}
						if (comb > maxVar) {
							maxVar = comb;
							worstSlot = s;
						}
					}
					const se = Math.sqrt(Math.max(0, maxVar));
					const pilotTotal = objective.scaleBySource.reduce((a, b) => a + b, 0);
					const floorTotal = objective.floorBySource.reduce((a, b) => a + b, 0);
					const extraTotal = gatheredBySource.reduce((a, arr) => a + (arr[objIdx] ?? 0), 0);
					const target = Math.max(
						objective.fraction * (pilotTotal + extraTotal),
						objective.floorFraction * floorTotal,
					);
					if (objective.kind === 'peak' && se > target) {
						const slot = slotBase + worstSlot;
						missedEntries.push({
							objectiveId: objective.objectiveId,
							group: `${objective.kind}:${objective.regionKind}`,
							se,
							target,
							bySource: targets.sourceIds.map((sid, si) => ({
								sourceId: sid,
								forwardSe: Math.sqrt(Math.max(0, techniques[si]?.forward?.variance[slot] ?? 0)),
								gatherSe: Math.sqrt(Math.max(0, techniques[si]?.gather?.variance[slot] ?? 0)),
								planarSe: Math.sqrt(Math.max(0, techniques[si]?.planar?.variance[slot] ?? 0)),
								pilotScale: objective.scaleBySource[si] ?? 0,
								gatherScale: gatherScaleBySource[si]?.[objIdx] ?? 0,
								planarScale: planarScaleBySource[si]?.[objIdx] ?? 0,
							})),
						});
					}
					slotBase += slots;
				}
				observers.onTerminalBreakdown(missedEntries);
			}
			yield undefined;
			measuredTechniques = techniques;
			if (observers.onTerminalReplicates)
				observers.onTerminalReplicates({
					targets,
					physicalKey: physicalKeyOf(scene, shading, [
						sourcesKey,
						route,
						lanes.spectrumKey,
						budget.maxBounces,
					]),
					leafIds,
					designEpoch: productionDesignEpoch,
					planKey: plan?.planKey ?? null,
					techniques: replicateTechniques,
					// Every technique that ran has values here, or its source speaks for nothing.
					missingSources: targets.sourceIds.filter(
						(sourceId, s) =>
							Object.keys(techniques[s] ?? {}).length !==
								replicateTechniques.filter((own) => own.sourceId === sourceId).length ||
							techniques[s] === null,
					),
					...(gatheredBySource.some((scales) => scales.length) ? { gatheredBySource } : {}),
				});
			const casters = yield* proveBlockedSteps([
				...targets.sourceIds.flatMap(
					(sourceId, index) =>
						casterScreens
							.get(sourceId)
							?.screen(
								sourceId,
								targets.requiredCasters[index]!,
								planarFields?.get(sourceId)?.casters,
								rootsBySource[index],
							) ?? [],
				),
				...sheets,
			]);
			const evidence: Ws6TerminalEvidence = {
				varianceBySource,
				...(gatheredBySource.some((scales) => scales.length) ? { gatheredBySource } : {}),
				unprovenBySource,
				casters,
			};
			return evidence;
		};

		/**
		 * Through which unseen sheets receivers are proven to gather nothing: they gather only light that
		 * reaches a sheet in a straight line, and opaque surfaces cover it from the whole source. Photons
		 * carry what mirrors send there. The verdicts stay as they are.
		 */
		const proveBlockedSteps = function* (
			screens: readonly Ws6CasterScreen[],
		): Generator<undefined, readonly Ws6CasterScreen[], undefined> {
			const unseen = screens.filter(
				({ gathered, reasons }) => gathered && reasons.includes('unobserved-caster'),
			);
			const from = performance.now();
			const blocked = new Map<Ws6CasterScreen, Pick<Ws6CasterScreen, 'blocked' | 'unreachable'>>();
			for (const source of admitted) {
				if (source.kind !== 'distant') continue;
				const own = unseen.filter(({ sourceId }) => sourceId === source.sourceId);
				if (!own.length) continue;
				const sheets = own.map(({ casterId }) => casterId);
				const proving = certifiedDistantOcclusionSteps(scene, source, sheets, { shading });
				let proof = proving.next();
				for (; !proof.done; proof = proving.next()) yield undefined;
				for (const screen of own)
					if (proof.value.directOccluded.has(screen.casterId))
						blocked.set(screen, {
							blocked: true,
							...(proof.value.unreachable.has(screen.casterId) ? { unreachable: true } : {}),
						});
			}
			if (unseen.length) timings['unseen-sheets'] = performance.now() - from;
			return screens.map((screen) => ({ ...screen, ...blocked.get(screen) }));
		};

		const sortedLeafIds = activeMesh.cells
			.filter((cell) => cell.isLeaf)
			.map((cell) => cell.cellId)
			.sort();
		/** Forward roots by the objectives they lit: whether each has enough to be believed. */
		const openScoringOfPlan = async () => {
			// Kept light brings the verdict on its goals along, and nothing is traced to count anew.
			if (kind !== 'continuation' || relightMode || !plan?.terminalTargets) return null;
			const from = performance.now();
			const sealed = plan.terminalTargets;
			const targets = await openTargets(sealed);
			const table =
				targets &&
				(await runCooperativeSteps(
					(function* () {
						const slots = yield* terminalSlotsSteps(sortedLeafIds.length, targets);
						const names = yield* ws6GoalNamesSteps(targets, sortedLeafIds);
						return yield* scoredTableSteps(slots, sortedLeafIds, names);
					})(),
					sliceClock,
					halted,
				));
			const opened = table && {
				sealed,
				targets,
				/** Of the sources that the CPU traces; made with the first of their roots. */
				roots: null as Ws6ScoredRoots | null,
				table: table.value,
			};
			// A time of its own: the phase that is under way traces, and this does not.
			const spent = performance.now() - from;
			timings['scoring-tables'] = (timings['scoring-tables'] ?? 0) + spent;
			phaseStart += spent;
			return opened;
		};
		let scoring = await openScoringOfPlan();
		/** The base that was committed, until the whole plan has followed it. */
		let committed: Extract<Ws6CommittedBase, { ok: true }> | null = null;
		/** What was traced of the base, until the goals are named that it has to be counted by. */
		let deferred: ReturnType<typeof holdDeferredScoring> | null = null;
		const baseTerms = (): Ws6BaseTerms => ({
			support: activeMesh.partitionGeneration,
			pilots: `${productionDesignEpoch}:pilot`,
			stream: productionDesignEpoch,
			mostRoots: ws6MostRoots(budget),
		});
		/** Of each source that the GPU traces, the roots by goal; `null` where a range did not say. */
		const residentScored = new Map<string, ScoredRoots | null>();
		/** Sources whose roots had no room to be counted: their goals are unproven, never met. */
		const uncounted = new Set<string>();
		dropTables = () => {
			deferred?.release();
			scoring = null;
			residentScored.clear();
			uncounted.clear();
			for (const key of [...numericHoldings.keys()])
				if (key.startsWith('scored')) releaseNumericHolding(key);
			terminalEvidence = null;
			planarFields = null;
		};
		const sortedLeafDomains = (() => {
			const byId = new Map(
				activeMesh.cells
					.filter((cell) => cell.isLeaf)
					.map((cell) => [cell.cellId, cell.domainKey] as const),
			);
			return sortedLeafIds.map((id) => byId.get(id)!);
		})();
		/** Charge the arrays of `key` before they are made; what it held is let go once they are admitted. */
		const admitNumericBuffer = (key: string, bytes: number, provenance: string): boolean => {
			if (bytes <= 0) {
				releaseNumericHolding(key);
				return true;
			}
			const holding = `${key}#${numericHoldingCount++}`;
			const lease = capacity?.reserve(provenance, { cpu: bytes, gpu: 0 }, 'job-scratch') ?? null;
			if (capacity && !lease) return false;
			let handle: ResidentHoldingHandle | null = null;
			if (ownership && snapshot) {
				const entryId = `${holding}-cpu`;
				const allocPlan = freezeContract({
					planVersion: 2 as const,
					planId: `plan-${holding}`,
					phases: [{ name: 'resident', active: true, entryIds: [entryId] }],
					entries: [
						freezeContract({
							id: entryId,
							domain: 'cpu' as const,
							category: 'committed-measure' as const,
							kind: 'independent' as const,
							bytes,
							generationKey: `${snapshotKey}:${holding}`,
							generationState: 'incoming' as const,
							provenance,
							live: true,
						}),
					],
					ceilings,
					headroomBytes: 0,
					sharedHeadroomOwner: 'g4-ledger',
					streaming: true,
				});
				const admittedHold = admitResidentHoldingInternal(
					ownership,
					snapshot,
					'committed-measure',
					allocPlan,
					{
						token: { owner: provenance, tokenId: holding },
						releaseOnSnapshotAdvance: true,
						onRelease: () => {
							if (lease && !lease.released()) lease.release();
						},
					},
				);
				if (!admittedHold.ok) {
					if (lease && !lease.released()) lease.release();
					return false;
				}
				handle = admittedHold.handle;
			}
			releaseNumericHolding(key);
			numericHoldings.set(key, { lease, handle });
			return true;
		};
		/** Without room for the table no root is counted, and every goal says so. */
		const chargeScoring = (): void => {
			const bytes = scoring ? scoredTableBytes(scoring.table) : 0;
			if (admitNumericBuffer('scored-table', bytes, 'g4-scored-table')) return;
			scoring = null;
			labels.add('scored-roots-capacity-refused');
		};
		chargeScoring();
		/** Whether the counts of a source are charged; they stay so until the tables are dropped. */
		const admitCounts = (sourceId: string, bytes: number): boolean => {
			if (uncounted.has(sourceId)) return false;
			if (numericHoldings.has(`scored:${sourceId}`)) return true;
			if (admitNumericBuffer(`scored:${sourceId}`, bytes, 'g4-scored-roots')) return true;
			uncounted.add(sourceId);
			labels.add('scored-roots-capacity-refused');
			return false;
		};
		/** Adds what one trace of the GPU counted; `null` where that cannot be known. */
		const countTraced = async (
			table: ScoredTable,
			sourceId: string,
			own: ScoredOfLight | undefined,
			replicates: number,
		): Promise<ScoredRoots | null> => {
			const { counts, scratch } = scoredRootsBytes(table, replicates);
			if (!own || !admitCounts(sourceId, counts)) return null;
			const tallies = own.notes || own.loose.length ? scratch : 0;
			const scratchOf = `scored-scratch:${sourceId}`;
			if (!admitNumericBuffer(scratchOf, tallies, 'g4-scored-roots')) {
				labels.add('scored-roots-capacity-refused');
				return null;
			}
			try {
				const counted = residentScored.get(sourceId) ?? noScoredRoots(table, replicates);
				const added = await runCooperativeSteps(
					addScoredRootsSteps(counted, own, table, replicates),
					sliceClock,
					halted,
				);
				return added?.value ? counted : null;
			} finally {
				releaseNumericHolding(scratchOf);
			}
		};
		/** Roots of the next milestone, traced while this one is reconstructed. Nothing reads them before. */
		type Traced = ResidentPhotonSourceResult | ResidentPhotonLight;
		const traceOf = (
			session: ResidentPhotonSession,
		): ResidentPhotonSession['traceSource'] | NonNullable<ResidentPhotonSession['traceLight']> =>
			staying ? session.traceLight! : session.traceSource;
		const tracedAhead = new Map<string, Promise<Traced | null>>();
		let aheadDone: Promise<unknown> = Promise.resolve();
		const aheadKey = (sourceId: string, firstOrdinal: number, count: number) =>
			`${sourceId}:${firstOrdinal}:${count}`;
		const aheadHolding = (sourceId: string) => `resident-ahead:${sourceId}`;
		const traceAhead = (ranges: readonly Ws6MilestoneRange[], replicates: number): void => {
			const session = residentSession;
			if (!session) return;
			const over = () => released || continuationStopped || halted();
			for (const [sourceId, own] of bySource(ranges)) {
				if (!residentSources.has(sourceId) || !isUniformPrefix(own, replicates)) continue;
				const { firstOrdinal, count } = own[0]!;
				const traced = aheadDone.then(async () => {
					if (over() || !residentSources.has(sourceId)) return null;
					const clock = createSliceClock({ yieldTask: yieldBehind });
					// It runs only while this thread works: the photons are the GPU's, and waiting is no slice.
					clock.endUnit();
					const from = performance.now();
					const res: Traced | null = await traceOf(session)({
						sourceId,
						replicates,
						rootsPerReplicate: count,
						firstOrdinal,
						...(scoring ? { scored: scoring.table } : {}),
						stopped: over,
						clock,
					});
					if (over()) {
						if (res && 'kept' in res) res.kept.letGo();
						return null;
					}
					sliceClock.absorb(clock.finish());
					timings['resident-ahead'] = (timings['resident-ahead'] ?? 0) + (performance.now() - from);
					if (res && 'kept' in res) {
						aheadLights.add(res);
						return res;
					}
					// Without room for them these are traced when their turn comes.
					return res &&
						admitNumericBuffer(
							aheadHolding(sourceId),
							residentFieldBytes(residentFieldOf(res)),
							'g4-resident-ahead',
						)
						? res
						: null;
				});
				// Whoever waits is told of a fault; a session that has ended is not.
				aheadDone = traced.catch(() => {});
				tracedAhead.set(aheadKey(sourceId, firstOrdinal, count), traced);
				traced.catch(() => {});
			}
		};
		/** Adds light of a source that the GPU traced to what is here of it. */
		const takeHere = (sourceId: string, res: ResidentPhotonSourceResult): boolean => {
			const prev = residentFields.get(sourceId);
			const field = residentFieldOf(res);
			if (
				!admitNumericBuffer(`resident:${sourceId}`, residentFieldBytes(field), 'g4-resident-field')
			) {
				labels.add('resident-field-capacity-refused');
				return false;
			}
			residentFields.set(
				sourceId,
				prev ? mergeResidentFields(prev, field, sortedLeafDomains) : field,
			);
			if (!uCollector?.active || !res.uMoments) return true;
			const { cells, moments, bands } = res.uMoments;
			const bandStride = cells.length > 0 ? Math.floor(bands.length / cells.length) : 0;
			for (let i = 0; i < cells.length; i++) {
				const at = i * 4;
				uCollector.collectTracedMoments({
					leafId: sortedLeafIds[cells[i]!]!,
					sourceId,
					moments: [moments[at]!, moments[at + 1]!, moments[at + 2]!, moments[at + 3]!],
					...(bandStride > 0
						? { bands: bands.subarray(i * bandStride, (i + 1) * bandStride) }
						: {}),
				});
			}
			return true;
		};
		const traceResidentSource = async (
			sourceId: string,
			replicates: number,
			rootsPerReplicate: number,
			firstOrdinal: number,
		): Promise<boolean> => {
			if (!residentSession || !residentSources.has(sourceId)) return false;
			sliceClock.endUnit();
			const tRes0 = performance.now();
			const found = tracedAhead.get(aheadKey(sourceId, firstOrdinal, rootsPerReplicate));
			let traced: Traced | null = found ? ((await untilHalted(found))?.value ?? null) : null;
			if (!traced && !halted()) {
				// The session has one set of buffers, so what is traced ahead ends first.
				await untilHalted(aheadDone);
				if (!halted()) {
					const tracing: Promise<Traced | null> = traceOf(residentSession)({
						sourceId,
						replicates,
						rootsPerReplicate,
						firstOrdinal,
						...(scoring ? { scored: scoring.table } : {}),
						stopped: halted,
						clock: sliceClock,
					});
					const came = await untilHalted(tracing);
					traced = came?.value ?? null;
					// End the session immediately on halt and drain `tracing` so its `finally`
					// releases `gpu-scored-roots` and `gpu-resident-photons` CPU scratch before exit.
					if (!came) {
						endResidentSession();
						const late = await tracing.catch(() => null);
						if (late && 'kept' in late) late.kept.letGo();
					}
				}
			}
			if (halted()) {
				endResidentSession();
				await aheadDone.catch(() => {});
			}
			tracedAhead.delete(aheadKey(sourceId, firstOrdinal, rootsPerReplicate));
			timings['resident-trace'] = (timings['resident-trace'] ?? 0) + (performance.now() - tRes0);
			sliceClock.beginUnit(SESSION_PHASE);
			if (traced && 'kept' in traced) {
				aheadLights.delete(traced);
				if (staying) {
					const own = keptLights.get(sourceId) ?? [];
					keptLights.set(sourceId, own);
					// Its roots are counted below, once; what they are counted by need not stay with the light.
					own.push({ ...traced, scored: undefined });
				} else {
					// It was traced before the light had to come here.
					const { kept } = traced;
					traced = await traced.mirror(halted);
					kept.letGo();
				}
			}
			const taken = traced && ('kept' in traced || takeHere(sourceId, traced));
			releaseNumericHolding(aheadHolding(sourceId));
			if (!traced || !taken) return false;
			const res = traced;
			const prevCounts = residentCommitted[sourceId] ?? new Array<number>(replicates).fill(0);
			residentCommitted[sourceId] = prevCounts.map((c) => c + rootsPerReplicate);
			// Records that are not kept show when they are asked for: the extension is then refused.
			deferred?.keep(sourceId, { firstOrdinal, count: rootsPerReplicate }, res.scored);
			if (scoring && residentScored.get(sourceId) !== null) {
				const counted = await countTraced(scoring.table, sourceId, res.scored, replicates);
				if (halted()) return false;
				residentScored.set(sourceId, counted);
				if (!counted) releaseNumericHolding(`scored:${sourceId}`);
			}
			if (uCollector?.active && res.undecidedDeposits.length > 0) {
				uCollector.collect({ closedRoot: { deposits: res.undecidedDeposits } });
			}
			if (kind === 'continuation') {
				const tally = casterScreens.get(sourceId)!;
				for (const [cPath, stats] of res.casterStats) {
					for (let r = 0; r < replicates; r++) {
						const entry = stats[r];
						if (entry && entry.positiveRoots > 0) tally.mergeCaster(cPath, r, entry);
					}
				}
				for (const [aPath, stats] of res.aimedStats) {
					for (let r = 0; r < replicates; r++) {
						const entry = stats[r];
						if (entry && entry.positiveRoots > 0) tally.mergeAim(aPath, r, entry);
					}
				}
			}
			labelPaths(sourceId, res.ledger.labels);
			labels.add('gpu-resident-photons');
			roots += res.totalRoots;
			slices += replicates;
			residentSlices.set(sourceId, (residentSlices.get(sourceId) ?? 0) + replicates);
			for (let r = 0; r < replicates; r++) observers.onSlice?.(sourceId, r, rootsPerReplicate);
			return true;
		};

		/**
		 * The GPU could not go on with a source. One source has one ledger, so what it left is taken
		 * back, and the store is given the roots so far again, then those of `later`.
		 */
		const giveToStore = (
			sourceId: string,
			later: readonly Ws6MilestoneRange[],
		): readonly Ws6MilestoneRange[] => {
			const again = (residentCommitted[sourceId] ?? []).flatMap((count, replicateIndex) =>
				count > 0 ? [{ sourceId, replicateIndex, firstOrdinal: 0, count }] : [],
			);
			if (again.length > 0) {
				roots -= again.reduce((sum, { count }) => sum + count, 0);
				slices -= residentSlices.get(sourceId) ?? 0;
				uCollector?.forgetTraced(sourceId);
				casterScreens.set(
					sourceId,
					new Ws6CasterScreenTally(plan?.replicateCount ?? budget.replicates),
				);
				scoring?.roots?.forget(sourceId);
				deferred?.forget(sourceId);
				labels.add('resident-source-replayed');
			}
			residentFields.delete(sourceId);
			residentScored.delete(sourceId);
			uncounted.delete(sourceId);
			releaseNumericHolding(`scored:${sourceId}`);
			for (const { kept } of keptLights.get(sourceId) ?? []) kept.letGo();
			keptLights.delete(sourceId);
			delete residentCommitted[sourceId];
			residentSlices.delete(sourceId);
			releaseNumericHolding(`resident:${sourceId}`);
			residentSources.delete(sourceId);
			openStoreBlocks([...again, ...later.filter((range) => !residentSources.has(range.sourceId))]);
			return again;
		};

		const traceRange = async (
			contextIndex: number,
			replicateId: string,
			firstOrdinal: number,
			count: number,
		): Promise<{ status: 'ok' } | { status: 'outcome'; outcome: CausticOutcome }> => {
			const context = contexts[contextIndex]!;
			const tracer = forwardTracer!;
			const transport = tracer.transportOf(context.source.sourceId);
			for (let offset = 0; offset < count; ) {
				if (halted()) return { status: 'outcome', outcome: cancelled() };
				const sliceCount = Math.min(ORDERED_PREFIX_BLOCK_SIZE, count - offset);
				const first = firstOrdinal + offset;
				const held = getRegisteredStoreMemoryCounts(store!, context.source.sourceId, replicateId)!;
				const reachable = touchedMomentEntries({
					count: sliceCount,
					maxBounces: transport.limits?.maxBounces ?? budget.maxBounces,
					leafCount: activeMesh.leafCount,
					domainCount: transport.domain.listDomainKeys().length,
				});
				if (reserveStatistics && !reserveStatistics(held.momentEntries + reachable)) {
					labels.add('capacity-admission-refused');
					return {
						status: 'outcome',
						outcome: refuse('withheld', 'capacity-admission-refused', 'phase=forward-statistics'),
					};
				}
				sliceClock.beginUnit('forward-transport');
				const bounds = computeForwardRangeMemoryBoundsForStore({
					store: store!,
					transport,
					replicateId,
					count: sliceCount,
				});
				const traced = await runCooperativeSteps(forwardBlocks!.nextSteps(), sliceClock, halted);
				if (!traced) return { status: 'outcome', outcome: cancelled() };
				const block = traced.value;
				const exec = await executeForwardRangeCooperative(
					{
						transport,
						block,
						binding: tracer.bindingOf(block.range),
						ownership: ownership!,
						store: store!,
						snapshot,
						replicateId,
						firstOrdinal: first,
						count: sliceCount,
						attemptId: `${input.id}:${context.source.sourceId}:${replicateId}:${first}`,
						memory: {
							stagingCpuBytes: bounds.minStagingCpuBytes,
							retainedCpuBytes: bounds.minRetainedCpuBytes,
							ceilings,
							headroomBytes: 0,
							sharedHeadroomOwner: 'g4-ledger',
						},
						shouldCancel: () => halted(),
					},
					() => sliceClock.checkpoint(halted),
				);
				sliceClock.beginUnit(SESSION_PHASE);
				if (exec.status === 'cancelled') return { status: 'outcome', outcome: cancelled() };
				if (exec.status !== 'committed') {
					labels.add(`forward-${exec.status}`);
					for (const label of exec.labels) labels.add(label);
					return {
						status: 'outcome',
						outcome: refuse('withheld', `forward-${exec.status}`, exec.reason),
					};
				}
				if (uCollector?.active) uCollector.collect({ closedRoot: { deposits: depositsOf(block) } });
				if (block.prepared.ok && scoring) {
					const { sourceId } = context.source;
					const onCpu = (scoring.roots ??= new Ws6ScoredRoots(scoring.targets, sortedLeafIds));
					const replicates = plan?.replicateCount ?? budget.replicates;
					// One block left out is enough for `read` to say that not every root was counted.
					if (admitCounts(sourceId, onCpu.bytesOfSource(replicates)))
						onCpu.add(sourceId, Number(replicateId.slice(1)), block.prepared.value);
				}
				if (kind === 'continuation') {
					const tally = casterScreens.get(context.source.sourceId)!;
					const replicate = Number(replicateId.slice(1));
					const { paths, path, root, score } = block.casters;
					const { pathBudget, launchGuide } = transport;
					for (let i = 0; i < path.length; i++) {
						const aim = pathBudget && pathAim(pathBudget, first + root[i]!);
						const aimedAt = aim && launchGuide?.boxes[aim.box]?.occurrencePath;
						tally.add(paths[path[i]!]!, replicate, score[i]!, aimedAt || undefined);
					}
				}
				labelPaths(context.source.sourceId, exec.labels);
				offset += sliceCount;
				roots += sliceCount;
				slices += 1;
				observers.onSlice?.(context.source.sourceId, Number(replicateId.slice(1)), sliceCount);
				await pause();
			}
			const refused = help?.refused();
			if (refused) labels.add(`gpu-paths-refused:${refused}`);
			return { status: 'ok' };
		};

		/**
		 * The GPU gives up: all light comes here, where the CPU goes on with it. A source that cannot come
		 * is traced again from its first root; the store then takes `later` too.
		 */
		const bringLight = async (
			reason: string,
			later: readonly Ws6MilestoneRange[],
		): Promise<CausticOutcome | null> => {
			if (!staying) return null;
			staying = false;
			labels.add(`resident-light-brought:${reason}`);
			const from = performance.now();
			const lost: string[] = [];
			for (const [sourceId, lights] of [...keptLights]) {
				for (const light of lights) {
					const res = await light.mirror(halted);
					if (halted()) return cancelled();
					if (res && takeHere(sourceId, res)) continue;
					lost.push(sourceId);
					break;
				}
			}
			gatheredPlanes ??= help?.gathered?.() ?? null;
			// Whoever held it may be gone, with cells that nobody gathered here.
			const brought = await gatheredLight?.bringHere(gatheredPlanes, halted);
			timings['light-brought'] = performance.now() - from;
			if (halted()) return cancelled();
			if (gatheredLight && !brought) return refuse('withheld', 'gathered-light-lost');
			for (const sourceId of lost) {
				const contextIndex = contexts.findIndex((c) => c.source.sourceId === sourceId);
				for (const range of giveToStore(sourceId, later)) {
					const { replicateIndex, firstOrdinal, count } = range;
					const traced = await traceRange(contextIndex, `r${replicateIndex}`, firstOrdinal, count);
					if (traced.status === 'outcome') return traced.outcome;
				}
			}
			dropLights();
			return null;
		};

		/** Solves the light where it is; says why when that cannot be. */
		const solveStaying = async (
			operators: Ws6FieldOperators,
			targets: Ws6TerminalTargets | null,
			last: boolean,
		): Promise<StayedLight | string> => {
			const replicates = plan!.replicateCount;
			const { base } = operators;
			const cells = sortedLeafIds.length;
			if (base.cellIds.length !== cells || base.cellIds.some((id, i) => id !== sortedLeafIds[i]))
				return 'cell-order';
			gatheredPlanes ??= help?.gathered?.() ?? null;
			if (gatheredLight && !(gatheredLight.kept && gatheredPlanes)) return 'gathered-elsewhere';
			const solver = await help?.lightSolver?.();
			if (!solver) return 'no-solver';
			const notes = gatheredPlanes && (await gatheredPlanes.notes());
			if (gatheredPlanes && !notes) return 'gathered-notes';
			let momentOperatorOf = (sourceId: string) => ws6OperatorOf(operators, broadSources, sourceId);
			if (uCollector?.active) {
				const smoothing = await runCooperativeSteps(
					createUFieldSmootherSteps({
						mesh: activeMesh,
						operators,
						broadSources,
						responseOf: uCollector.responseOf,
						topologies: operatorTopologies,
					}),
					sliceClock,
					halted,
				);
				if (!smoothing) return 'stopped';
				if (!smoothing.value.ok) return `moments-${smoothing.value.reason}`;
				momentOperatorOf = smoothing.value.operatorOf;
			}
			const packed = new Map<Ws6NeumannOperator, PackedGpuNeumannOperator>();
			const packedOf = (operator: Ws6NeumannOperator) => {
				const own = packed.get(operator) ?? packWs6OperatorForGpu(operator);
				packed.set(operator, own);
				return own;
			};
			const cellOf = rowLookup(sortedLeafIds);
			const sources: ResidentSourceLight[] = [];
			for (const { sourceId } of admitted) {
				const photons = keptLights.get(sourceId);
				if (!photons?.length) return 'no-photons';
				const planar = planarFields?.get(sourceId);
				const roots = residentCommitted[sourceId]!.reduce((sum, count) => sum + count, 0);
				const extraMoments = uCollector?.active
					? uCollector.collectedOf({
							sourceId,
							roots,
							planarDraws: planar?.totalDraws ?? 0,
							cellOf,
						})
					: null;
				if (uCollector?.active && !extraMoments) return 'sheen-deposits';
				const index = gatheredLight?.sourceIds.indexOf(sourceId) ?? -1;
				sources.push({
					sourceId,
					photons,
					gathered:
						index >= 0
							? gatheredPartsOf(
									gatheredPlanes!,
									index,
									gatheredLight!.samplesOf(sourceId)!,
									isSampledWhereSeen(gatheredSources[index]!),
								)
							: null,
					planar: planar
						? {
								words: planar.accumulator.words,
								quanta: planar.accumulator.quantums,
								draws: planar.drawsPerReplicate,
							}
						: null,
					extraMoments,
					fieldOperator: packedOf(ws6OperatorOf(operators, broadSources, sourceId)),
					momentOperator: packedOf(momentOperatorOf(sourceId)),
				});
			}
			const listed = await runCooperativeSteps(
				terminalSlotsSteps(cells, targets),
				sliceClock,
				halted,
			);
			if (!listed) return 'stopped';
			const slots = listed.value;
			const areasM2 = Float64Array.from(base.areasM2);
			const signed = lanes.basis.channels.map((channel) => channel.signed);
			sliceClock.endUnit();
			const light = await solver.solve({
				names: sortedLeafIds,
				areasM2,
				directory: buildResidentPageDirectory(activeMesh),
				replicates,
				signed,
				sources,
				slots,
				whole: Boolean(targets && wantsTables),
				noise: last,
				stopped: halted,
				...(gatheredPlanes ? { failed: gatheredPlanes.failed } : {}),
			});
			sliceClock.beginUnit(SESSION_PHASE);
			if (!light) return 'stopped';
			if ('refused' in light) return light.refused;
			// Not wrapped here: the light outlives this session, which a function made here would hold.
			const late = lateSolveOf(light, sharedCapacity, observers.onLightBrought);
			// It may be told only now. The solver keeps lights to go on from, and must not keep this one.
			if (gatheredPlanes?.failed()) {
				late.letGo();
				solver.dropFailed();
				return 'gathered-failed';
			}
			const evidence = new Map<string, ReturnType<GatheredLight['evidenceOf']>>();
			for (const sourceId of gatheredLight?.sourceIds ?? [])
				evidence.set(
					sourceId,
					gatheredLight!.evidenceOf(
						sourceId,
						gatheredPlanes!,
						notes!,
						totalsOf(
							light.tallies.get(sourceId)!.gathered ?? new Float64Array(3 * replicates),
							replicates,
						),
					),
				);
			const terms = new Map(sources.map((own) => [own.sourceId, own.fieldOperator.maxTerms]));
			const omitted = new Map(
				[...keptLights].map(([sourceId, lights]) => [
					sourceId,
					lights.reduce((sum, { ledger }) => sum + ledger.omittedMassBound, 0),
				]),
			);
			return { late, slots, evidence, areasM2, operators, terms, omitted };
		};

		/** Finish the light that receivers gather and the planar cohort; says why there is none. */
		const finishGathering = async (): Promise<CausticContinuationRefusal | null> => {
			if (planarPromise) {
				const tPw0 = performance.now();
				planarWaiting = true;
				planarDrawing?.hurry();
				sliceClock.endUnit();
				const planar = (await untilHalted(planarPromise))?.value ?? 'stopped';
				planarPromise = null;
				sliceClock.beginUnit(SESSION_PHASE);
				timings['planar-wait'] = (timings['planar-wait'] ?? 0) + (performance.now() - tPw0);
				const refused = () =>
					refuse('withheld', 'planar-field-capacity-refused', 'phase=planar-field');
				if (planar !== 'done') return planar === 'refused' ? refused() : cancelled();
				// The fields hold their bytes one by one from here.
				releasePlanarRoom();
				if (planarFields) {
					for (const [sourceId, pRes] of planarFields) {
						const pBytes =
							pRes.accumulator.words.byteLength +
							pRes.replicateExtensive.byteLength +
							pRes.meanExtensive.byteLength +
							pRes.replicateSums.sums.byteLength;
						if (!admitNumericBuffer(`planar:${sourceId}`, pBytes, 'g4-planar-field'))
							return refused();
					}
				}
			}
			if (!gatheredLight) return null;
			const tGf0 = performance.now();
			sliceClock.beginUnit('receiver-gather');
			if (!(await runCooperativeSteps(gatheredLight.finishSteps(), sliceClock, halted)))
				return cancelled();
			sliceClock.beginUnit(SESSION_PHASE);
			timings['gather-finish'] = (timings['gather-finish'] ?? 0) + (performance.now() - tGf0);
			return null;
		};

		/** The noise of the whole field, from the replicates that made it; null when it cannot be told. */
		const measureNoise = async (
			operators: Ws6FieldOperators,
			field: ReconstructedReceiverField,
		): Promise<Ws6FieldNoise | 'cancelled' | null> => {
			const from = performance.now();
			const { cellIds } = operators.base;
			const areas = new Map(activeMesh.cells.map((cell) => [cell.cellId, cell.coveredAreaM2]));
			const replicates = plan?.replicateCount ?? budget.replicates;
			const bytes = 2 * replicates * cellIds.length * 3 * 8;
			if (!admitNumericBuffer('field-noise', bytes, 'g4-field-noise')) return null;
			const sources: { sourceId: string; parts: Ws6ReplicateLeafSums[] }[] = [];
			for (const { sourceId } of admitted) {
				const photons =
					residentFields.get(sourceId)?.replicateSums ??
					store?.readReplicateLeafSums(sourceId, sortedLeafIds);
				// The noise of the others is not that of the field.
				if (!photons) {
					releaseNumericHolding('field-noise');
					return null;
				}
				const gathered = gatheredLight?.read(sourceId)?.batches;
				const planar = planarFields?.get(sourceId)?.replicateSums;
				sources.push({ sourceId, parts: [photons, gathered, planar].filter((part) => !!part) });
			}
			const measured = await runCooperativeSteps(
				measureWs6FieldNoiseSteps({
					operators,
					broadSources,
					areasM2: Float64Array.from(cellIds, (id) => areas.get(id)!),
					sources,
					combined: (cell, channel) => field.cells[cellIds[cell]!]!.combinedValues[channel]!,
					helpers: () => help?.smoothers() ?? [],
				}),
				sliceClock,
				halted,
			);
			releaseNumericHolding('field-noise');
			timings['field-noise'] = performance.now() - from;
			return measured ? measured.value : 'cancelled';
		};

		const executeStep = async (holdScratch: boolean): Promise<CausticOutcome> => {
			const own: { late: LateSolve | null } = { late: null };
			let handed = false;
			try {
				const outcome = await solveStep(holdScratch, own);
				// Whoever is given the field lets go of its light.
				handed = outcome.status === 'published';
				return outcome;
			} finally {
				if (!handed) own.late?.letGo();
			}
		};
		const solveStep = async (
			holdScratch: boolean,
			own: { late: LateSolve | null },
		): Promise<CausticOutcome> => {
			let stayed: StayedLight | null = null;
			let field!: ReconstructedReceiverField;
			let reconstruction!: CausticReconstructionReport;
			let variability: CausticVariabilityReport;
			let ledger: ReturnType<ReturnType<typeof createOwnershipLedger>['getStatus']>;
			let storeMomentBytes = 0;
			if (relightEntry && relightGains) {
				const retained = relightEntry;
				const gainsForRelight = relightGains;
				sliceClock.beginUnit('relight-recombination');
				const recombined = await recombineRetainedField(retained, gainsForRelight, {
					shouldStop: halted,
					yieldQuantum: pause,
					yieldEvery: 512,
				});
				sliceClock.beginUnit(SESSION_PHASE);
				if (!recombined.ok && recombined.reason === 'cancelled') return cancelled();
				if (!recombined.ok) return refuse('withheld', `relight-${recombined.reason}`);
				field = recombined.field;
				if (recombined.late) {
					own.late = recombined.late;
					labels.add('gpu-resident-light');
				}
				reconstruction = retained.reconstruction;
				stagedReconstruction = reconstruction;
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
				if (plan) {
					// Kept light has the limits of the budget that it was traced under.
					const pilot = retained.ws6Design?.fieldPilot;
					allocationReport = {
						...ws6PlanAllocation(plan, 'relight-reused', {
							leaves: retained.cellIds.length,
							bytes: retained.cellIds.length * RECEIVER_LEAF_BYTES,
						}),
						...(pilot ? { fieldPilot: scaleWs6FieldPilot(pilot, gainsForRelight) } : {}),
					};
					if (allocationReport.budgetCapped) labels.add('ws6-allocation-capped');
				}
				const retainedEvidence = retained.ws6Design?.terminalEvidence;
				const sealedTargets = plan?.terminalTargets ?? keptTargets;
				if (!holdScratch && sealedTargets && retainedEvidence) {
					const openedTargets = await openTargets(sealedTargets);
					if (!openedTargets) return cancelled();
					// A continuation relight plan already carries targets scaled by its
					// gains; a direct relight reuses the retained sealed targets and
					// scales them here.
					const targets = plan?.terminalTargets
						? openedTargets
						: scaleWs6TerminalTargets(openedTargets, gainsForRelight);
					const checked = await runCooperativeSteps(
						evaluateWs6TerminalChecksSteps(targets, retainedEvidence, gainsForRelight),
						sliceClock,
						halted,
					);
					if (!checked) return cancelled();
					terminalReport = checked.value;
					await pause();
					if (halted()) return cancelled();
					const accounted = await runCooperativeSteps(
						accountForAccuracySteps(targets, retainedEvidence, terminalReport, {
							gains: gainsForRelight,
							// Its streams keep the names they were drawn under, whatever lights it now.
							designEpoch: retained.ws6Design?.designEpoch ?? null,
							replicates: retained.replicates,
							techniques: [],
						}),
						sliceClock,
						halted,
					);
					if (!accounted) return cancelled();
				}
				retainedStatistics = retained.statistics;
				uStoreOutcome = retained.uStoreOutcome;
				if (uStoreOutcome?.store) {
					uStoreOutcome = {
						...uStoreOutcome,
						store: relightUReceiverStore(uStoreOutcome.store, gainsForRelight),
					};
					labels.add('u-store-relit');
				} else if (uStoreOutcome?.withheldReason) {
					labels.add('u-store-withheld');
					labels.add(`u-store-withheld:${uStoreOutcome.withheldReason}`);
				}
				storeMomentBytes = 0;
				ledger = ownership!.getStatus();
				timelineLease?.advancePhase('rhs');
				phase('relight');
				if (halted()) return cancelled();
				await pause();
				if (halted()) return cancelled();
			} else {
				const committed = store!.getCommittedCounts();
				const committedBySource: Record<string, number[]> = {};
				for (const source of admitted) {
					committedBySource[source.sourceId] =
						residentCommitted[source.sourceId] ??
						committed.bySourceReplicate
							.filter((entry) => entry.sourceId === source.sourceId)
							.sort((a, b) =>
								a.replicateId < b.replicateId ? -1 : a.replicateId > b.replicateId ? 1 : 0,
							)
							.map((entry) => entry.roots);
				}
				rootRanges = sealedRangesMutable.map((range) => ({ ...range }));
				sliceClock.beginUnit('ws6-reconstruction');
				const reconDir = buildResidentPageDirectory(activeMesh);
				const prevForTop = designs?.planning() ?? null;
				if (prevForTop?.topologies) {
					if (!operatorTopologies.open && prevForTop.topologies.open)
						operatorTopologies.open = prevForTop.topologies.open;
					if (!operatorTopologies.closed && prevForTop.topologies.closed)
						operatorTopologies.closed = prevForTop.topologies.closed;
				}
				const operatorRun = await runCooperativeSteps(
					ws6FieldOperatorSteps({
						mesh: activeMesh,
						committedBySource,
						sourceIds,
						broadSources,
						topologies: operatorTopologies,
					}),
					sliceClock,
					halted,
				);
				if (!operatorRun) return cancelled();
				const pooled = operatorRun.value;
				if (!pooled.ok) {
					labels.add('failed-physical-law');
					labels.add('ws6-reconstruction-failed');
					return refuse('withheld', `ws6-reconstruction-${pooled.reason}`, pooled.message);
				}
				if (designs && (operatorTopologies.open || operatorTopologies.closed)) {
					const cur = designs.planning();
					if (cur && cur.directory === reconDir) {
						designs.keepPlanning({
							...cur,
							topologies: {
								open: operatorTopologies.open,
								closed: operatorTopologies.closed,
							},
						});
					}
				}
				const terminalTargets =
					kind === 'continuation' && !holdScratch && plan?.terminalTargets
						? // What the roots were scored by is open already.
							scoring?.sealed === plan.terminalTargets
							? scoring.targets
							: await openTargets(plan.terminalTargets)
						: null;
				if (halted()) return cancelled();
				if (staying) {
					// Everything is traced: what it was traced with makes room.
					if (!holdScratch) endResidentSession();
					const found = await solveStaying(pooled.operators, terminalTargets, !holdScratch);
					if (halted()) {
						if (typeof found !== 'string') found.late.letGo();
						return cancelled();
					}
					if (typeof found === 'string') {
						const later = plan!.milestones
							.slice(stepDone)
							.flatMap(({ ranges }) => bySource(ranges).flatMap(([, own]) => own));
						const over = await bringLight(found, later);
						if (over) return over;
					} else {
						stayed = found;
						own.late = found.late;
						labels.add('gpu-resident-light');
						// Nothing traces more of it, and the pages are all that is read from here on.
						if (!holdScratch) dropLights();
					}
				}
				/** A source that cannot be read is not one without light: nothing may be made of the others alone. */
				const gatheredLost = () => !stayed && gatheredLight !== null && !gatheredLight.sound;
				if (gatheredLost()) return refuse('withheld', 'gathered-light-lost');
				const gathered = new Map<string, GatheredField>();
				for (const sourceId of stayed ? [] : (gatheredLight?.sourceIds ?? [])) {
					const light = gatheredLight!.read(sourceId);
					if (light) gathered.set(sourceId, light);
				}
				gatheredReport = stayed
					? (gatheredLight?.sourceIds ?? []).map((sourceId) => ({
							sourceId,
							samplesPerCell: GATHER_BATCHES * gatheredLight!.samplesOf(sourceId)!.direct,
							flux: fluxOf(
								stayed!.late.light.tallies.get(sourceId)!.gathered ??
									new Float64Array(3 * plan!.replicateCount),
							).flux,
						}))
					: [...gathered].map(([sourceId, { samplesPerCell, flux }]) => ({
							sourceId,
							samplesPerCell,
							flux,
						}));
				/** How the session ends when one of the two below cannot finish; the other then stops. */
				let ended: (() => CausticOutcome) | null = null;
				const end = (how: () => CausticOutcome) => {
					ended ??= how;
				};
				const stopped = () => halted() || ended !== null;
				const refusedU = (): ProductionUStoreOutcome => ({
					store: null,
					withheldReason: 'u-store-capacity',
					entries: uCollector!.entryCount,
					events: 0,
					bytes: 0,
				});
				const withheldU = (reason: string) => {
					labels.add('u-store-withheld');
					labels.add(`u-store-withheld:${reason}`);
				};
				/** Fits the table that was built into the budget, or withholds it. */
				const keepTable = (last: boolean) => {
					if (last && !uStoreOutcome!.store) uCollector!.abandon();
					const keepU = () =>
						chargeUTable?.(uCollector!.bytes, uStoreOutcome!.bytes, holdScratch) !== false;
					if (!keepU()) {
						// First the table: the rows alone can still make the next one.
						uStoreOutcome = refusedU();
						if (last || !keepU()) uCollector!.abandon();
						keepU();
					}
					if (uStoreOutcome!.store) labels.add('u-store-built');
					else if (uStoreOutcome!.withheldReason) withheldU(uStoreOutcome!.withheldReason);
				};
				const buildMoments = async (): Promise<void> => {
					if (!uCollector?.active) return;
					const last = !holdScratch;
					if (stayed) {
						uStoreOutcome = uCollector.lateStore({
							late: stayed.late,
							cellOf: rowLookup(sortedLeafIds),
							last,
						});
						return keepTable(last);
					}
					const totalRootsBySource = Object.fromEntries(
						Object.entries(committedBySource).map(([id, counts]) => [
							id,
							counts.reduce((sum, count) => sum + count, 0),
						]),
					);
					const smoothing = await runCooperativeSteps(
						createUFieldSmootherSteps({
							mesh: activeMesh,
							operators: pooled.operators,
							broadSources,
							responseOf: uCollector.responseOf,
							topologies: operatorTopologies,
							helpers: () => help?.smoothers() ?? [],
							kept: holdScratch ? undefined : keptLanes,
						}),
						sliceClock,
						stopped,
					);
					if (!smoothing) return end(cancelled);
					if (!smoothing.value.ok) {
						const { reason } = smoothing.value;
						return end(() => refuse('withheld', `u-reconstruction-${reason}`));
					}
					const builtU = await runCooperativeSteps(
						uCollector.buildSteps({
							totalRootsBySource,
							last,
							gatheredSamples: Object.fromEntries(
								[...gathered].map(([id, light]) => [id, light.samplesPerCell]),
							),
							...(planarFields
								? {
										planarDraws: Object.fromEntries(
											[...planarFields].map(([id, res]) => [id, res.totalDraws]),
										),
									}
								: {}),
							smoother: smoothing.value.smoother,
							smoothBands: last && kind === 'continuation',
							...(chargeUBuild ? { charge: chargeUBuild } : {}),
						}),
						sliceClock,
						stopped,
					);
					if (!builtU) return end(cancelled);
					uStoreOutcome = builtU.value;
					keepTable(last);
				};
				if (uCollector?.active && chargeURows?.() === false) {
					uStoreOutcome = refusedU();
					uCollector.abandon();
					chargeUTable?.(0, 0, holdScratch);
					withheldU('u-store-capacity');
				}
				timelineLease?.advancePhase('reconstruction');
				const gains = Object.fromEntries(admitted.map((s) => [s.sourceId, 1]));
				const live = store!;
				const reader: RawMeasureReader = {
					generation: live.getGeneration(),
					residentHoldingId: null,
					isReleased: () => live.isReleased(),
					release: () => live.release(),
					getCommittedCounts: () => live.getCommittedCounts(),
					deriveReplayMetadata: (sourceId) => live.deriveReplayMetadata(sourceId),
					readRawMeasure: (request) => live.readRawMeasure(request),
					readUnlitSupport: (leafId, generation) =>
						live.readUnlitSupport?.(leafId, generation) ?? null,
					readDomainIntegral: (request) => live.readDomainIntegral(request),
				};
				/** The light that the photons and the gathering left on every cell. */
				const buildField = async (): Promise<void> => {
					const channelSignedness = lanes.basis.channels.map((channel) => channel.signed);
					if (stayed) {
						// The table of the moments was made in this very task.
						await pause();
						const { late, areasM2, operators } = stayed;
						const made = lateFieldOf({
							late,
							cellIds: Object.freeze([...sortedLeafIds]),
							areasM2,
							replicates: plan!.replicateCount,
							basisKey: basisLayoutKey(lanes.basis),
							channelSignedness,
							channelUnits: lanes.basis.channels.map((channel) => channel.unit),
							air,
							sources: admitted.map(({ sourceId }) => {
								const seen = gatheredSources.find(
									(source) => source.sourceId === sourceId && isSampledWhereSeen(source),
								);
								return {
									sourceId,
									roots: residentCommitted[sourceId]!.reduce((sum, count) => sum + count, 0),
									operator: ws6OperatorOf(operators, broadSources, sourceId),
									seen: (seen as Extract<GatheredSource, { kind: 'distant' }>) ?? null,
									omittedMassBound: stayed!.omitted.get(sourceId)!,
									terms: stayed!.terms.get(sourceId)!,
								};
							}),
						});
						const report = await runCooperativeSteps(
							ws6OperatorReportSteps(operators),
							sliceClock,
							stopped,
						);
						if (!report) return end(cancelled);
						field = made.field;
						reconstruction = {
							...report.value,
							laneCount: 3 * admitted.length,
							iterations: made.iterations,
							maxRelativeResidualInf: made.maxResidual,
							massDrift: made.massDrift,
						};
						stagedReconstruction = reconstruction;
						return;
					}
					const stored = admitted.filter(({ sourceId }) => !residentFields.has(sourceId));
					let storedField: RawReceiverField;
					if (stored.length > 0) {
						const rawReadMesh = adaptiveRefinement
							? ({
									...activeMesh,
									cells: activeMesh.cells.map((cell) =>
										cell.isLeaf &&
										(cell.measureLeafId !== cell.cellId || cell.baseCellId !== cell.cellId)
											? {
													...cell,
													measureLeafId: cell.cellId,
													baseCellId: cell.cellId,
												}
											: cell,
									),
								} as ReceiverMesh)
							: activeMesh;
						const read = await resolveRawReceiverFieldFromReaderCooperative(
							{
								reader,
								mesh: rawReadMesh,
								functional: { kind: 'basis-channels' },
								channelSignedness,
								...(lanes.spectralDualMap ? { spectralDualMap: lanes.spectralDualMap } : {}),
								// The GPU keeps the others, and the store would wait for them.
								sourceFilter: residentFields.size > 0 ? stored.map((s) => s.sourceId) : null,
								gains,
								expectedPartitionGeneration: activeMesh.partitionGeneration,
							},
							sliceClock,
							stopped,
						);
						if (!read.ok && read.reason === 'cancelled') return end(cancelled);
						if (!read.ok) return end(() => refuse('withheld', `raw-${read.reason}`));
						storedField = read.field;
					} else
						storedField = {
							contract: 'g4-raw-receiver-field/v1',
							generation: reader.generation,
							status: 'measured',
							basisKey: basisLayoutKey(lanes.basis),
							dimension: laneCount,
							channelSignedness,
							channelUnits: lanes.basis.channels.map((channel) => channel.unit),
							sources: {},
							cells: {},
							omittedMassBound: 0,
						};
					const rawField = withResidentSources(storedField, residentFields, gains);
					const planarMeanBySource = planarFields
						? new Map([...planarFields].map(([id, res]) => [id, res.meanExtensive]))
						: undefined;
					const solved = await runCooperativeSteps(
						ws6ReconstructedFieldSteps({
							mesh: activeMesh,
							raw: rawField,
							committedBySource,
							sourceIds,
							operators: pooled.operators,
							broadSources,
							gathered,
							...(planarMeanBySource ? { planar: planarMeanBySource } : {}),
							...(residentFields.size > 0 ? { resident: residentFields } : {}),
							gatheredAir: air,
							helpers: () => help?.smoothers() ?? [],
							kept: holdScratch ? undefined : keptLanes,
						}),
						sliceClock,
						stopped,
					);
					if (!solved) return end(cancelled);
					const reconstructed = solved.value;
					if (!reconstructed.ok) {
						return end(() => {
							labels.add(reconstructed.label);
							labels.add('ws6-reconstruction-failed');
							return refuse(
								'withheld',
								`ws6-reconstruction-${reconstructed.reason}`,
								reconstructed.message,
							);
						});
					}
					field = reconstructed.field;
					reconstruction = reconstructed.report;
					stagedReconstruction = reconstruction;
				};
				// Helpers solve the lanes of the moments while the light of the cells is read here.
				await Promise.all(
					[buildMoments, buildField].map((build) =>
						build().catch((error) =>
							end(() => {
								throw error;
							}),
						),
					),
				);
				sliceClock.beginUnit(SESSION_PHASE);
				if (ended) return (ended as () => CausticOutcome)();
				await pause();
				if (halted()) return cancelled();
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
					const tallies = stayed?.late.light.tallies.get(source.sourceId);
					const residentRes = residentFields.get(source.sourceId);
					if (tallies) {
						rootsStat = residentCommitted[source.sourceId]!.reduce((sum, n) => sum + n, 0);
						covarianceOkAny = true;
						estimator = 'replicate-sample-covariance';
						samplingLaw = 'iid';
						// The three draw apart from one another, so their whole covariances add.
						for (const tally of [tallies.photons, tallies.gathered, tallies.planar]) {
							if (!tally) continue;
							const { flux, covariance } = fluxOf(tally);
							for (let i = 0; i < 3; i++) {
								fluxVec[i]! += flux[i]!;
								for (let j = 0; j < 3; j++) covarianceSum[i]![j]! += covariance![i]![j]!;
							}
						}
					} else if (residentRes) {
						rootsStat = residentRes.totalRoots;
						const { flux, covariance } = residentRes.jointMoment;
						for (let c = 0; c < 3; c++) fluxVec[c]! += flux[c]!;
						if (covariance) {
							covarianceOkAny = true;
							estimator = 'replicate-sample-covariance';
							samplingLaw = 'iid';
							for (let i = 0; i < 3; i++)
								for (let j = 0; j < 3; j++) covarianceSum[i]![j]! += covariance[i]![j]!;
						}
					} else {
						for (const domainKey of domain.listDomainKeys()) {
							if (!(await sliceClock.checkpoint(halted))) return cancelled();
							const integral = live.readDomainIntegral({
								domainKey,
								expectedPartitionGeneration: activeMesh.partitionGeneration,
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
						if (covarianceOkAny && estimator !== 'within-replicate-iid') {
							// Domains of one replicate share its roots: they are added before they are compared.
							const sums = live.readReplicateLeafSums(source.sourceId, sortedLeafIds);
							const joint = sums && jointMomentOfLeaves(sums)?.covariance;
							covarianceOkAny = !!joint;
							for (let i = 0; joint && i < 3; i++)
								for (let j = 0; j < 3; j++) covarianceSum[i]![j] = joint[i]![j]!;
						}
					}
					const light = gathered.get(source.sourceId);
					if (light) {
						for (let c = 0; c < 3; c++) fluxVec[c]! += light.flux[c]!;
						for (let i = 0; light.covariance && i < 3; i++)
							for (let j = 0; j < 3; j++) covarianceSum[i]![j]! += light.covariance[i]![j]!;
					}
					const planarRes = tallies ? null : planarFields?.get(source.sourceId);
					if (planarRes) {
						for (let c = 0; c < 3; c++) fluxVec[c]! += planarRes.flux[c]!;
						for (let i = 0; planarRes.covariance && i < 3; i++)
							for (let j = 0; j < 3; j++) covarianceSum[i]![j]! += planarRes.covariance[i]![j]!;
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
				const tracedRootsPerReplicate =
					kind === 'continuation'
						? [
								...new Set(
									admitted.flatMap((source) => [...(sealedBySourceMutable[source.sourceId] ?? [])]),
								),
							]
						: [...new Set(admitted.map((source) => plannedPerReplicate[source.sourceId]!))];
				const recomputedVariability = variabilityFromRetainedStatistics(retainedMoments, {
					replicates: budget.replicates,
					rootsPerReplicate:
						tracedRootsPerReplicate.length === 1
							? tracedRootsPerReplicate[0]!
							: tracedRootsPerReplicate.length > 0
								? Math.min(...tracedRootsPerReplicate)
								: budget.rootsPerReplicate,
				});
				if (!recomputedVariability) return refuse('withheld', 'variability-invalid-gains');
				variability = recomputedVariability;
				stagedVariability = variability;
				retainedStatistics = retainedMoments;
				ledger = ownership!.getStatus();
				storeMomentBytes =
					getRegisteredStoreMemoryCounts(live, admitted[0]!.sourceId, 'r0')!.momentEntries *
					momentEntryBytes(laneCount);
				if (kind === 'continuation' && !holdScratch && plan?.terminalTargets) {
					sliceClock.beginUnit('ws6-terminal-checks');
					const targets = terminalTargets;
					if (!targets) return cancelled();
					const measured = await runWs6MeshSteps(
						measureTerminalSteps(targets, stayed),
						sliceClock,
						halted,
					);
					if (!measured) return cancelled();
					terminalEvidence = measured.value;
					const noise = stayed
						? noiseOf(stayed.late.light.noise, plan.replicateCount)
						: await measureNoise(pooled.operators, field);
					if (noise === 'cancelled') return cancelled();
					if (terminalEvidence && noise)
						terminalEvidence = { ...terminalEvidence, fieldNoise: noise };
					if (terminalEvidence) {
						const checked = await runCooperativeSteps(
							evaluateWs6TerminalChecksSteps(targets, terminalEvidence),
							sliceClock,
							halted,
						);
						if (!checked) return cancelled();
						terminalReport = checked.value;
						await pause();
						if (halted()) return cancelled();
						const accounted = await runCooperativeSteps(
							accountForAccuracySteps(targets, terminalEvidence, terminalReport, {
								gains: {},
								designEpoch: productionDesignEpoch,
								replicates: plan.replicateCount,
								techniques: measuredTechniques,
							}),
							sliceClock,
							halted,
						);
						if (!accounted) return cancelled();
					}
					sliceClock.beginUnit(SESSION_PHASE);
				}
				// The checks read it again, and a fault may have been told since the field was made.
				if (gatheredLost()) return refuse('withheld', 'gathered-light-lost');
				// Nothing reads the statistics after the last milestone.
				if (!holdScratch) releaseStore();
				timelineLease?.advancePhase('rhs');
				phase('reconstruction');
				if (halted()) return cancelled();
				await pause();
				if (halted()) return cancelled();
			}

			// 5 · Coupling (D1-coupled) or explicit studio/no-D1 readback.
			const reflectanceByDrawable = new Map(job.reflectance);
			const reflectance = new Map<string, { rho: Rgb }>();
			for (const occurrence of scene.occurrences.values())
				for (const material of occurrence.materials) {
					const entry = material?.drawableId
						? reflectanceByDrawable.get(material.drawableId)
						: null;
					if (material && entry) reflectance.set(material.id, { rho: [...entry.rho] as Rgb });
				}
			const identity: DiffuseCausticIdentity = {
				snapshotKey,
				partitionGeneration: activeMesh.partitionGeneration,
				coverageRevision: activeMesh.coverageRevision,
				contactRevision: activeMesh.contactRevision,
				basisKey: basisLayoutKey(lanes.basis),
			};
			let readback: CausticWorldLabReadback;
			let combined: DiffuseResult | null = null;
			let rhsResidentBytes = 0;
			let capacityPeakCpuBytes = 0;
			if (route === 'studio-no-d1') {
				// Every cell is read here, so the light is brought from the GPU first.
				if (own.late && !own.late.filled) {
					sliceClock.endUnit();
					const brought = await own.late.fill();
					sliceClock.beginUnit(SESSION_PHASE);
					if (halted()) return cancelled();
					if (!brought) return refuse('withheld', 'studio-light-lost');
				}
				const studioReadback = buildStudioWorldReadback({
					field,
					mesh: activeMesh,
					bindings: activePatchBindings,
					leafPatchKeys: activeLeafPatchKeys,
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
				if (d1.waitUntilIdle) {
					sliceClock.endUnit();
					const ready = await d1.waitUntilIdle(halted);
					sliceClock.beginUnit(SESSION_PHASE);
					if (!ready || halted()) return cancelled();
				} else {
					while (d1.busy()) {
						if (halted()) return cancelled();
						await pause();
					}
				}
				if (!d1.closure(epoch, sourcesKey)) {
					if (halted()) return cancelled();
					return { status: 'superseded', epoch, reason: 'd1-unsettled' };
				}
				const set = d1.patches(epoch, sourcesKey);
				if (!set) return { status: 'superseded', epoch, reason: 'd1-superseded' };
				sliceClock.beginUnit('rhs');
				const rhsOf = (resident: ResidentIrradiance | null) =>
					buildCausticQOnlyRhsCooperative(
						{
							...(resident ? { resident } : {}),
							mesh: activeMesh,
							field,
							set,
							bindings: activePatchBindings,
							reflectance: reflectance as ReflectanceTable,
							identity,
							expected: identity,
							expectedChannelUnits: lanes.basis.channels.map((channel) => channel.unit),
							...(spectralFirst ? { spectralFirst: true } : {}),
							kept: observers.overlaps,
							...(observers.projectQToPatches
								? { gpuProjectQToPatches: observers.projectQToPatches }
								: {}),
							sourceUnits: snapshot.units.source,
							expectedSourceUnits: snapshot.units.source,
							isLive: () => ({ live: !halted(), reason: 'superseded' }),
						},
						sliceClock,
						halted,
					);
				let rhs = await rhsOf(
					own.late && {
						irradiance: own.late.light.irradiance,
						read: () => own.late!.light.readIrradiance(),
						flux: [0, 1, 2].map((c) =>
							retainedStatistics.reduce(
								(sum, of) => sum + (relightGains?.[of.sourceId] ?? 1) * of.integratedFluxBase[c]!,
								0,
							),
						),
					},
				);
				if (!rhs.ok && rhs.reason === 'light-on-gpu' && (await own.late!.fill())) {
					labels.add('rhs-light-brought');
					rhs = await rhsOf(null);
				}
				sliceClock.beginUnit(SESSION_PHASE);
				if (!rhs.ok && rhs.reason === 'cancelled') return cancelled();
				if (!rhs.ok) return refuse('withheld', `rhs-${rhs.reason}`, rhs.message);
				for (const rhsLabel of rhs.provenance.labels) labels.add(rhsLabel);
				await pause();
				if (halted()) return cancelled();
				sliceClock.beginUnit('rhs-resident');
				if (!capacity) capacity = createOpticalCapacity({ cpu: budget.cpuBytes, gpu: 0 });
				const resident = createCausticRhsResident({
					capacity,
					ownership: ownership!,
					snapshot,
					result: rhs,
					capacityOwner: 'g4-caustic-rhs',
					ceilings,
				});
				if (!resident.ok) return refuse('withheld', `rhs-${resident.reason}`, resident.message);
				rhsResidentBytes = resident.resident.reservedBytes;
				timelineLease?.advancePhase('coupled-d1');
				phase('rhs');
				let combinedOutcome: Awaited<ReturnType<CausticD1Host['run']>>;
				try {
					const request = causticRhsToDiffuseRequest(rhs, {
						...(spectralFirst ? { signedSpectral: true } : {}),
						bytes: resident.resident.reservedBytes,
						isLive: () => resident.resident.isLive(),
					});
					sliceClock.endUnit();
					combinedOutcome = await d1.run(currentD1Id, epoch, {
						options: job.options,
						reflectance: job.reflectance,
						sources: job.sources,
						receivers: [],
						gatherRays: 0,
						patches: true,
						caustic: request,
					});
				} finally {
					sliceClock.beginUnit(SESSION_PHASE);
					resident.resident.release();
				}
				if (combinedOutcome.status !== 'published') {
					if (halted()) return cancelled();
					return { status: 'superseded', epoch, reason: 'd1-superseded' };
				}
				sliceClock.beginUnit('coupled-readback');
				const combinedResult = combinedOutcome.result as unknown as DiffuseResult;
				const ordinary = ordinaryBaselineResult(combinedOutcome.result);
				if (!ordinary) {
					if (combinedResult.caustic?.status === 'off')
						return refuse('absent', combinedResult.caustic.reason ?? 'zero-caustic-rhs');
					if (combinedResult.caustic?.status === 'withheld')
						return refuse('withheld', combinedResult.caustic.reason ?? 'caustic-withheld');
					return {
						status: 'superseded',
						epoch,
						reason: 'ordinary-baseline-unavailable',
					};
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
				sliceClock.beginUnit(SESSION_PHASE);
				phase('coupled-d1');
				if (halted()) return cancelled();
			}
			keepTopologies(holdScratch);
			if (timelineLease) {
				if (holdScratch) {
					timelineLease.advancePhase('forward');
				} else {
					timelineLease.commit(
						{
							gpu: 0,
							cpu: unheldReceiverBytes() + fieldValueBytes(field) * 2 + (uStoreOutcome?.bytes ?? 0),
						},
						'committed-optical',
					);
					timelineLease.release();
					timelineLease = null;
				}
			}
			// 6 · WS4b retention (gain-only reuse). Direct runs retain their settled
			// field; canonical continuations retain only on the final-seal commit and
			// keep intermediate milestones non-retaining. Allocation preflight never
			// executes here and never retains.
			let retainedEntry: RetainedRelightEntry | null = relightEntry;
			let retainedFieldSharedBytes = 0;
			const continuationNonFinal = kind === 'continuation' && holdScratch;
			// The install that follows is one synchronous swap, so its counting and lookups
			// are done here, where they can pause.
			sliceClock.beginUnit('publication-prepare');
			const accounted = await runCooperativeSteps(
				accountFinishedGraphsSteps(field, readback, activePatchBindings),
				sliceClock,
				halted,
			);
			if (!accounted) return cancelled();
			const lookups = await runCooperativeSteps(
				prepareReceiverLookupSteps(activeMesh, activePatchBindings),
				sliceClock,
				halted,
			);
			if (!lookups) return cancelled();
			if (kind !== 'allocate') {
				if (relightEntry && relightGains) {
					const fingerprint = relightContext?.fingerprint ?? relightEntry.fingerprint;
					if (relightStore) {
						const shared = await runCooperativeSteps(
							relightStore.sharedFieldBytesSteps(relightEntry.id, field),
							sliceClock,
							halted,
						);
						if (!shared) return cancelled();
						retainedFieldSharedBytes = shared.value;
					}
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
				} else if (!continuationNonFinal && relightStore && relightContext) {
					const measuredRecomputeCostMs = (timings.forward ?? 0) + (timings.reconstruction ?? 0);
					const retaining = relightStore.retainSteps({
						context: relightContext,
						field,
						sourcesInOrder: sourceIds,
						statistics: retainedStatistics,
						pathLabels: Object.fromEntries(
							[...pathLabels].map(([sourceId, named]) => [sourceId, [...named].sort()]),
						),
						reconstruction,
						uStoreOutcome,
						recomputeCostMs: measuredRecomputeCostMs,
						...(plan
							? {
									ws6Design: {
										...(observers.designs ? { key: causticDesignKey(scene, job) } : {}),
										planReasons: plan.planReasons,
										sources: plan.sources.map((source) => ({
											sourceId: source.sourceId,
											rootsPerReplicate: source.targetPerReplicate,
											sparse: source.sparse,
											unresolvedFlags: source.unresolvedFlags,
											...(source.aims ? { aims: source.aims } : {}),
										})),
										terminalTargets: plan.terminalTargets ?? null,
										terminalEvidence,
										...(allocationReport?.fieldPilot
											? { fieldPilot: allocationReport.fieldPilot }
											: {}),
										designEpoch: productionDesignEpoch,
									},
								}
							: {}),
						preserveHigherRetained: job.designEpochTag === 'first-light',
						...(built && baseCells
							? {
									receivers: {
										built,
										cells: baseCells,
										coarsened: labels.has('receiver-coarsened'),
										mesh: activeMesh,
										drop: geometryCache.dropper(built),
									},
								}
							: {}),
					});
					const retained = await runCooperativeSteps(retaining, sliceClock, halted);
					if (!retained) return cancelled();
					const retention = retained.value;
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
				} else if (continuationNonFinal) {
					labels.add('relight-retention-deferred');
					relightReport = {
						mode: 'traced',
						outcome: 'traced',
						transportFingerprint: relightContext?.fingerprint ?? null,
						topK: relightTopK,
						retainedChannels: [],
						residualSources: [],
						retainedBytes: 0,
						retainedFieldBytes: 0,
						retainedEntryId: null,
						retainedRootsPerReplicate: null,
						gains: Object.fromEntries(admitted.map((source) => [source.sourceId, 1])),
						statisticsRecomputed: false,
						forwardSkipped: false,
						missReason: 'milestone-not-final',
						retainedMomentBytes: plainDataAccountedBytes(retainedStatistics),
						recomputeCostMs: 0,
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
						gains: Object.fromEntries(admitted.map((source) => [source.sourceId, 1])),
						statisticsRecomputed: false,
						forwardSkipped: false,
						missReason: 'no-relight-store',
						retainedMomentBytes: plainDataAccountedBytes(retainedStatistics),
						recomputeCostMs: 0,
					};
				}
			}
			if (sharedCapacity)
				capacityPeakCpuBytes = Math.max(capacityPeakCpuBytes, sharedCapacity.stats().peak.cpu);
			const uStore = uStoreOutcome?.store ?? null;
			if (uStore?.table?.spectrum && !replay) {
				// Every receiver kept its spectrum, so eye paths need no replayed one.
				labels.delete('dispersive-eye-suffix-replay-required');
				labels.add('dispersive-eye-suffix-banded');
				dispersiveReplayReport = { ...dispersiveReplayReport, reason: null };
			}
			const candidate: CausticCandidatePayload = {
				readback,
				field,
				mesh: activeMesh,
				bindings: activePatchBindings,
				...(uStore ? { uStore, uExpectedIdentity: uStore.identity } : {}),
				...(replay ? { dispersiveReplay: replay } : {}),
				...(retainedEntry
					? {
							retentionId: retainedEntry.id,
							retainedFieldBytes: retainedFieldSharedBytes,
							retainedUStoreBytes: retainedEntry.uStoreOutcome?.bytes ?? 0,
						}
					: {}),
			};
			const memory: CausticMemoryReport = {
				ledgerPeakLiveCpuBytes: ledger.peakLiveBytes.cpu,
				ledgerCeilingCpuBytes: ceilings.cpu,
				ledgerPeakReservedCpuBytes: ledger.peakReservedBytes.cpu,
				storeMomentBytes,
				uStoreEntries: uStore ? uStoreOutcome!.entries : 0,
				uStoreEvents: uStore ? uStoreOutcome!.events : 0,
				uStoreBytes: uStore ? uStoreOutcome!.bytes : 0,
				uStoreWithheldReason: uStoreOutcome?.withheldReason ?? null,
				uStoreWithheldLeaves: uCollector?.withheldLeafCount ?? 0,
				receiverLeaves: leaves.length,
				receiverFaceLinks: receiverFaces(activeMesh).count,
				receiverMeshBytes,
				receiverWrapperBytes,
				receiverSupportBytes: supportBytes(activeMesh),
				receiverAccountedBytes,
				graphAdjacencyBytes: 48 * receiverFaces(activeMesh).count,
				cgTemporaryBytes: WS6_SOLVE_CELL_BYTES * leaves.length,
				fieldBytes: fieldValueBytes(field) * 2,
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
				// The peak is of everything that shares the capacity, so its limit is the ceiling.
				capacityCeilingCpuBytes: sharedCapacity?.limits().cpu ?? budget.cpuBytes,
				denseQualificationMatrixBytes: 0,
			};
			if (combined && combined.quality !== 'qualified') {
				labels.add(`d1-${combined.quality}`);
				for (const label of combined.labels) labels.add(`d1-${label}`);
			}
			coverageState.published = true;
			coverageState.readbackQualified = readback.qualified;
			coverageState.d1Labels = combined ? [...combined.labels] : [];
			return {
				status: 'published',
				epoch,
				sourcesKey,
				candidate,
				identity,
				spectralFirst,
				reflectance: [...reflectance],
				casterKey: casters.join('|'),
				maxCasterRoughness: scan.maxRoughness,
				report: report({ memory, variability, reconstruction, outcome: 'published' }),
			};
		};

		let identity = input as OpenCausticContinuationInput;
		if (settled) {
			const look = plan!;
			// Only light that stays on the GPU is worth starting here: the CPU has the plan to make.
			if (!staying) return failOpen(refuse('withheld', 'ws6-look-not-resident'));
			// What a base commits to is said before its first root is drawn.
			const atLaunch = commitWs6BaseOfLook(look, baseTerms());
			traceAhead(look.milestones[0]!.ranges, look.replicateCount);
			sliceClock.endUnit();
			const whole = await untilHalted(settled);
			sliceClock.beginUnit(SESSION_PHASE);
			if (!whole?.value) {
				const out = failOpen(cancelled());
				await aheadDone.catch(() => {});
				return out;
			}
			identity = whole.value;
			const refused = await admitPlan(identity);
			if (refused) return failOpen(refused);
			// A look has no goals; what it traced is counted from the notes of its roots.
			scoring = await openScoringOfPlan();
			chargeScoring();
			if (
				!startsWithLook(plan!, look) ||
				causticDesignKey(scene, identity.job) !== causticDesignKey(scene, job)
			)
				return failOpen(refuse('withheld', 'ws6-look-of-another-plan'));
			if (identity.provisional) {
				const own = atLaunch;
				if (!own.ok)
					return failOpen(refuse('withheld', 'ws6-base-uncommitted', own.issues.sort().join(',')));
				committed = own;
				deferred = holdDeferredScoring({
					replicates: plan!.replicateCount,
					capacity: sharedCapacity,
				});
				labels.add('ws6-base');
			}
			job = identity.job;
			if (job.ws6Allocation?.sliceTelemetry) sliceClock.absorb(job.ws6Allocation.sliceTelemetry);
			// The mesh was handed over with the plan, and this session holds it already.
			if (plannedPartition) designs?.receivers(plannedPartition.partitionGeneration);
			reportPlan?.();
			labels.add('ws6-look-begun-early');
		}
		const sessionPlan = plan;
		if (kind === 'continuation') {
			/** The plan that the steps walk; a base becomes the whole one once. */
			let walked = sessionPlan!;
			const continuation: CausticContinuation = {
				continuationId: identity.continuationId,
				get planKey() {
					return walked.planKey;
				},
				physicalKey: identity.physicalKey,
				realizationKey: identity.realizationKey,
				epochKey: identity.epochKey,
				captureKey: identity.captureKey,
				get sealedRanges() {
					return Object.freeze(sealedRangesMutable.map((r) => ({ ...r })));
				},
				get sealedBySource() {
					return Object.freeze(
						Object.fromEntries(
							Object.entries(sealedBySourceMutable).map(([id, counts]) => [
								id,
								Object.freeze([...counts]),
							]),
						),
					);
				},
				get released() {
					return released;
				},
				async extend(next: OpenCausticContinuationInput) {
					if (!committed || !deferred || released || terminal || stepInFlight || stepDone !== 1)
						return refuse('withheld', 'ws6-extension-out-of-turn');
					stepInFlight = true;
					// This is the next job's work: the one that traced the base may end without it.
					stopped = () => continuationStopped || input.stopped() || next.stopped();
					try {
						// Roots that came to the CPU would need the whole of the base traced again.
						if (!staying) return refuse('withheld', 'ws6-extension-not-resident');
						const base = plan!;
						const refused = await admitPlan(next);
						if (refused) return refused;
						const issues = committed.extensionIssues(plan!);
						if (causticDesignKey(scene, next.job) !== causticDesignKey(scene, job))
							issues.push('extension-of-another-design');
						if (issues.length > 0)
							return refuse('withheld', 'ws6-extension-refused', issues.sort().join(','));
						const count = base.sources[0]!.targetPerReplicate;
						const lost = plan!.sources.flatMap(({ sourceId }) =>
							deferred!.countable(sourceId, count)
								? []
								: [`${sourceId}:${deferred!.lossOf(sourceId) ?? 'missing'}`],
						);
						if (plan!.terminalTargets && lost.length > 0)
							return refuse('withheld', 'ws6-extension-evidence-lost', lost.join(','));
						job = next.job;
						if (job.ws6Allocation?.sliceTelemetry)
							sliceClock.absorb(job.ws6Allocation.sliceTelemetry);
						labels.delete('ws6-allocation-frozen');
						reportPlan?.();
						sliceClock.beginUnit(SESSION_PHASE);
						scoring = await openScoringOfPlan();
						chargeScoring();
						// The base is on the screen by now, and the records of its roots are counted on
						// this thread, so the GPU traces what is appended meanwhile.
						const whole = ws6ExtendedPlan(plan!);
						traceAhead(whole.milestones[1]!.ranges, whole.replicateCount);
						if (scoring) {
							const { counts, scratch } = scoredRootsBytes(scoring.table, plan!.replicateCount);
							for (const { sourceId } of plan!.sources) {
								if (!admitCounts(sourceId, counts)) continue;
								const scratchOf = `scored-scratch:${sourceId}`;
								if (!admitNumericBuffer(scratchOf, scratch, 'g4-scored-roots'))
									return refuse('withheld', 'capacity-admission-refused', 'ws6-extension-scoring');
								const counted = await runCooperativeSteps(
									deferred.countSteps(sourceId, scoring.table, count),
									sliceClock,
									halted,
								);
								releaseNumericHolding(scratchOf);
								if (!counted) return cancelled();
								if (!counted.value)
									return refuse('withheld', 'ws6-extension-evidence-lost', sourceId);
								residentScored.set(sourceId, counted.value);
							}
						}
						if (halted()) return cancelled();
						deferred.release();
						deferred = null;
						committed = null;
						walked = whole;
						labels.add('ws6-base-extended');
						return null;
					} finally {
						sliceClock.endUnit();
						stepInFlight = false;
						if (releasePending) {
							releasePending = false;
							performRelease();
						}
					}
				},
				async runStep(stepInput: CausticContinuationStepInput): Promise<CausticOutcome> {
					if (stepInFlight)
						return refuse(
							'withheld',
							'ws6-continuation-busy',
							'A milestone step is already in progress.',
						);
					stepInFlight = true;
					// Kept light traces nothing: what went before this step is no forward work of it.
					if (relightMode) phaseStart = performance.now();
					try {
						const protocolFail = (reason: string, message: string): CausticOutcome => {
							const outcome = refuse('withheld', `ws6-continuation-${reason}`, message);
							release();
							return outcome;
						};
						if (released)
							return refuse(
								'withheld',
								'ws6-continuation-released',
								'Continuation was released before this step.',
							);
						if (terminal)
							return protocolFail('protocol-terminal-step', 'Continuation is already sealed.');
						const milestone = walked.milestones[stepInput.step];
						if (!milestone)
							return protocolFail('protocol-step', `Unknown milestone step ${stepInput.step}.`);
						if (stepInput.step !== stepDone)
							return protocolFail(
								'protocol-step',
								`Expected step ${stepDone}, received ${stepInput.step}.`,
							);
						// A base ends nothing, whatever it has traced.
						const lastStep = committed ? -1 : walked.milestones.length - 1;
						if (stepInput.finalSeal !== (stepInput.step === lastStep))
							return protocolFail(
								'protocol-final-seal',
								'finalSeal disagrees with the frozen plan.',
							);
						if (rangesKey(stepInput.ranges) !== rangesKey(milestone.ranges))
							return protocolFail('protocol-ranges', 'Ranges do not match the declared milestone.');
						// Validate exact contiguous prefixes and resulting cumulative totals.
						const pendingBySource: Record<string, number[]> = {};
						const seen = new Set<string>();
						for (const range of stepInput.ranges) {
							const context = contexts.find((c) => c.source.sourceId === range.sourceId);
							if (!context && !relightMode)
								return protocolFail('protocol-source', `Unknown plan source ${range.sourceId}.`);
							const planSource = walked.sources.find((s) => s.sourceId === range.sourceId)!;
							if (
								!Number.isInteger(range.replicateIndex) ||
								range.replicateIndex < 0 ||
								range.replicateIndex >= walked.replicateCount
							)
								return protocolFail('protocol-replicate', 'Invalid replicate index.');
							if (!Number.isSafeInteger(range.firstOrdinal) || range.firstOrdinal < 0)
								return protocolFail('protocol-range', 'Invalid range first ordinal.');
							if (!Number.isSafeInteger(range.count) || range.count <= 0)
								return protocolFail('protocol-range', 'Range count must be a positive integer.');
							const key = `${range.sourceId}:${range.replicateIndex}`;
							if (seen.has(key)) return protocolFail('protocol-range', `Duplicate range ${key}.`);
							seen.add(key);
							const currentSealed = sealedBySourceMutable[range.sourceId]![range.replicateIndex]!;
							if (range.firstOrdinal !== currentSealed)
								return protocolFail(
									'protocol-prefix',
									`Range ${key} starts at ${range.firstOrdinal}, expected ${currentSealed}.`,
								);
							const nextTotal = currentSealed + range.count;
							if (nextTotal > planSource.targetPerReplicate)
								return protocolFail('protocol-target', `Range ${key} exceeds the frozen target.`);
							if (!pendingBySource[range.sourceId])
								pendingBySource[range.sourceId] = [...sealedBySourceMutable[range.sourceId]!];
							pendingBySource[range.sourceId]![range.replicateIndex] = nextTotal;
						}
						for (const planSource of walked.sources) {
							const expected =
								stepInput.step >= planSource.milestones.length
									? planSource.targetPerReplicate
									: planSource.milestones[stepInput.step]!.cumulativePerReplicate;
							const pending = pendingBySource[planSource.sourceId] ?? [
								...sealedBySourceMutable[planSource.sourceId]!,
							];
							if (pending.some((count) => count !== expected))
								return protocolFail(
									'protocol-cumulative',
									`Milestone ${stepInput.step} cumulative roots for ${planSource.sourceId} disagree with the plan.`,
								);
						}
						sliceClock.beginUnit(SESSION_PHASE);
						stopped = () =>
							continuationStopped || input.stopped() || stepInput.stopped?.() === true;
						currentD1Id = stepInput.d1Id ?? input.id;
						if (!relightMode) {
							const sources = bySource(milestone.ranges);
							for (const [at, [sourceId, ranges]] of sources.entries()) {
								let again: readonly Ws6MilestoneRange[] = [];
								if (residentSources.has(sourceId)) {
									const first = ranges[0]!;
									if (
										isUniformPrefix(ranges, walked.replicateCount) &&
										(await traceResidentSource(
											sourceId,
											walked.replicateCount,
											first.count,
											first.firstOrdinal,
										))
									)
										continue;
									if (halted()) {
										release();
										return cancelled();
									}
									again = giveToStore(sourceId, [
										...sources.slice(at).flatMap(([, own]) => own),
										...walked.milestones
											.slice(stepInput.step + 1)
											.flatMap((later) => bySource(later.ranges).flatMap(([, own]) => own)),
									]);
								}
								const contextIndex = contexts.findIndex((c) => c.source.sourceId === sourceId);
								for (const range of [...again, ...ranges]) {
									const traced = await traceRange(
										contextIndex,
										`r${range.replicateIndex}`,
										range.firstOrdinal,
										range.count,
									);
									if (traced.status === 'outcome') {
										release();
										return traced.outcome;
									}
								}
							}
						}
						// The whole step traced (or was recombined from the retained field):
						// commit the sealed prefix bookkeeping.
						for (const range of stepInput.ranges) {
							sealedRangesMutable.push({ ...range });
							sealedBySourceMutable[range.sourceId]![range.replicateIndex] =
								range.firstOrdinal + range.count;
						}
						stepDone += 1;
						const ungathered = await finishGathering();
						if (ungathered) {
							release();
							return ungathered;
						}
						// The GPU is free from here to the next milestone.
						const next = walked.milestones[stepInput.step + 1];
						if (next && !relightMode) traceAhead(next.ranges, walked.replicateCount);
						phase('forward');
						const outcome = await executeStep(!stepInput.finalSeal);
						if (outcome.status !== 'published' || stepInput.finalSeal) {
							if (stepInput.finalSeal && outcome.status === 'published') terminal = true;
							release();
							if (outcome.status === 'cancelled') await aheadDone.catch(() => {});
						}
						return outcome;
					} finally {
						sliceClock.endUnit();
						stepInFlight = false;
						if (releasePending) {
							releasePending = false;
							performRelease();
						}
					}
				},
				release(reason: string) {
					void reason;
					release();
				},
				drain() {
					return aheadDone.then(
						() => undefined,
						() => undefined,
					);
				},
			};
			return { ok: true, continuation };
		}

		// Direct production run: trace the whole allocated plan once, then
		// reconstruct, couple and (on the direct path) retain in one step.
		if (!relightMode) {
			for (let contextIndex = 0; contextIndex < contexts.length; contextIndex++) {
				const context = contexts[contextIndex]!;
				const sourceId = context.source.sourceId;
				const rootsPerReplicate = plannedPerReplicate[sourceId]!;
				if (residentSources.has(sourceId)) {
					if (await traceResidentSource(sourceId, budget.replicates, rootsPerReplicate, 0))
						continue;
					if (halted()) return failOpen(cancelled());
					giveToStore(
						sourceId,
						contexts.slice(contextIndex).flatMap((later) => whole(later.source.sourceId)),
					);
				}
				for (let r = 0; r < budget.replicates; r++) {
					const traced = await traceRange(contextIndex, `r${r}`, 0, rootsPerReplicate);
					if (traced.status === 'outcome')
						return failOpen(traced.outcome as CausticContinuationRefusal);
				}
			}
			const ungathered = await finishGathering();
			if (ungathered) return failOpen(ungathered);
			phase('forward');
			if (halted()) return failOpen(cancelled());
			await pause();
			if (halted()) return failOpen(cancelled());
		}
		const outcome = await executeStep(false);
		release();
		return { ok: true, outcome };
	} catch (error) {
		release();
		throw error;
	} finally {
		endEarlyPilots?.();
		// A solve that was stopped has not left before its pilots gave back what this side held for them.
		await endPilotSums?.();
		sliceClock.endUnit();
	}
}

/** A solve whose light is on the GPU, and what came back of it. */
type StayedLight = {
	readonly late: LateSolve;
	readonly slots: readonly LightSlot[];
	readonly evidence: ReadonlyMap<string, ReturnType<GatheredLight['evidenceOf']>>;
	readonly areasM2: Float64Array;
	readonly operators: Ws6FieldOperators;
	/** Of each source: terms of the series that solved it, and power that photons may have left out. */
	readonly terms: ReadonlyMap<string, number>;
	readonly omitted: ReadonlyMap<string, number>;
};
const fluxOf = (tally: Float64Array) =>
	jointMomentOf(totalsOf(tally, WS6_REPLICATE_COUNT), WS6_REPLICATE_COUNT);
const noiseOf = (relativeRms: number | null, replicates: number): Ws6FieldNoise | null =>
	relativeRms !== null && Number.isFinite(relativeRms)
		? {
				relativeRms,
				target: WS6_FIELD_NOISE_TARGET,
				met: relativeRms <= WS6_FIELD_NOISE_TARGET,
				contrasts: replicates - 1,
			}
		: null;

/** Whether the ranges give every replicate of a source the same roots. */
const isUniformPrefix = (ranges: readonly Ws6MilestoneRange[], replicates: number): boolean =>
	ranges.length === replicates &&
	ranges.every(
		(range) => range.firstOrdinal === ranges[0]!.firstOrdinal && range.count === ranges[0]!.count,
	);

type ChartRects = ForwardPlanarChart & {
	rects: [number, number, number, number][];
};

/** Group leaves by chart and declare one planar-chart rule per occurrence. */
function* planarResolverRulesSteps(
	mesh: ReceiverMesh,
	bindings: readonly V1PatchChartBinding[],
): Generator<void, ForwardSurfaceResolverRule[], void> {
	const frameByChart = new Map<string, V1PatchChartBinding>();
	const outlines = new Map<string, number[]>();
	const surfaces = new Map<string, { triangles: number[]; bulgeM: number }>();
	for (const binding of bindings) {
		if (!frameByChart.has(binding.chartKey)) frameByChart.set(binding.chartKey, binding);
		const surface = surfaces.get(binding.chartKey) ?? {
			triangles: [],
			bulgeM: 0,
		};
		surfaces.set(binding.chartKey, surface);
		for (const value of binding.triangles) surface.triangles.push(value);
		surface.bulgeM = Math.max(surface.bulgeM, bulgeOf(binding.frame, binding.triangles));
		if (!binding.underDielectric) continue;
		const outline = outlines.get(binding.chartKey) ?? [];
		outlines.set(binding.chartKey, outline);
		for (const value of chartTriangles(binding)) outline.push(value);
	}
	const byPath = new Map<string, { domainKey: string; charts: Map<string, ChartRects> }>();
	let looked = 0;
	for (const cell of mesh.cells) {
		if (++looked % 1024 === 0) yield;
		if (!cell.isLeaf || cell.chart.kind !== 's1-chart') continue;
		const binding = frameByChart.get(cell.chartKey);
		if (!binding) continue;
		let entry = byPath.get(cell.occurrencePath);
		if (!entry) {
			entry = { domainKey: cell.domainKey, charts: new Map() };
			byPath.set(cell.occurrencePath, entry);
		}
		const key = cell.chartKey;
		let chart = entry.charts.get(key);
		if (!chart) {
			const f = binding.frame;
			const surface = surfaces.get(key)!;
			chart = {
				chartId: cell.chart.chartId,
				side: cell.side,
				component: cell.component,
				origin: [f.origin[0]!, f.origin[1]!, f.origin[2]!],
				uAxis: [f.uAxis[0]!, f.uAxis[1]!, f.uAxis[2]!],
				vAxis: [f.vAxis[0]!, f.vAxis[1]!, f.vAxis[2]!],
				normal: [f.normal[0]!, f.normal[1]!, f.normal[2]!],
				planeToleranceM: FLAT_WITHIN_M,
				rects: [],
				...(outlines.has(key) ? { outline: outlines.get(key)! } : {}),
				...(surface.bulgeM > FLAT_WITHIN_M ? { curved: surface } : {}),
			};
			entry.charts.set(key, chart);
		}
		chart.rects.push([cell.bounds.uMin, cell.bounds.uMax, cell.bounds.vMin, cell.bounds.vMax]);
	}
	const rules: ForwardSurfaceResolverRule[] = [];
	for (const [occurrencePath, entry] of [...byPath].sort(([a], [b]) => compareCodeUnits(a, b))) {
		const charts: ForwardPlanarChart[] = [];
		for (const chart of entry.charts.values()) {
			yield;
			charts.push({ ...chart, rects: mergeRects(chart.rects) });
		}
		rules.push({
			match: { occurrencePath },
			result: { kind: 's1-planar-charts', domainKey: entry.domainKey, charts },
		});
	}
	return rules;
}

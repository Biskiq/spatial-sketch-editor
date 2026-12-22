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
import { ordinaryBaselineResult } from '../diffuse/host';
import type { DiffuseResult } from '../diffuse/engine';
import type { DiffuseCausticIdentity } from '../diffuse/engine-types';
import type { ReflectanceTable, Rgb } from '../diffuse/types';
import type { OpticalScene } from '../optics/scene';
import type { Epoch } from '../optics/types';
import {
	createOpticalCapacity,
	type CapacityTimelineLease,
	type CapacityTimelinePhase,
	type OpticalCapacity,
} from '../optics/capacity';
import { OPTICAL_FLOOR_POLICY } from '../optics/resource-policy';
import { createSliceClock, runCooperativeSteps } from '../optics/cooperative';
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
import {
	computeForwardRangeMemoryBoundsForStore,
	executeForwardRangeCooperative,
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
	type ForwardRootTraceResult,
} from './forward-surface-address';
import { traceForwardRoot, validateForwardProducerBinding } from './forward-transport';
import { createRawMeasureStore } from './measure-store';
import type { OrderedReplayBlockInput, RawMeasureReader, RawMeasureStore } from './measure-types';
import { ORDERED_PREFIX_BLOCK_SIZE } from './ordered-prefix';
import { createOwnershipLedger } from './ownership';
import { resolveRawReceiverFieldFromReaderCooperative } from './receiver-bridge';
import {
	getRegisteredReceiverMeshSupport,
	prepareReceiverMeshSupportCooperative,
	plainDataAccountedBytes,
	type ReceiverMesh,
} from './receiver-coverage';
import type { ReconstructedReceiverField } from './receiver-reconstruction';
import {
	buildV1ReceiverGeometryCooperative,
	type V1PatchChartBinding,
	type V1ReceiverGeometryResult,
} from './receiver-v1-geometry';
import type { SamplingPlan } from './sampling-plan';
import { type Ws6SourceDiscovery, runWs6SourceDiscovery } from './ws6-discovery';
import {
	collectWs6PilotObservations,
	traceWs6PilotRange,
	Ws6CasterTally,
	Ws6PilotWork,
	ws6RootScore,
} from './ws6-pilots';
import {
	evaluateWs6TerminalChecks,
	ws6TerminalVarianceSteps,
	scaleWs6TerminalTargets,
	ws6GainsBreakTargets,
	Ws6CasterScreenTally,
	type Ws6TerminalEvidence,
	type Ws6TerminalReport,
} from './ws6-terminal-checks';
import {
	ws6ValidationAllocationSteps,
	type Ws6ValidationAllocation,
	type Ws6ValidationAllocationSource,
} from './ws6-validation-allocation';
import { encodeCanonicalTuple, type ValidationIssue } from './contract';
import { validateProposalOrigin } from './random-coordinates';
import { validatePilotIndependence, type PilotIdentity } from './receiver-pilots';
import { createPilotEpochRegistry } from './receiver-epochs';
import {
	runWs6MeshSteps,
	ws6AdaptivePartitionSteps,
	ws6PartitionReplaySteps,
	ws6ValidationBlockSteps,
	ws6ValidationRegionVarianceSteps,
	type Ws6CasterEvidence,
	type Ws6ReceiverObservation,
	createWs6BaseQuadrantLocator,
	fixedWs6DisplayFootprints,
	type Ws6DiscoveryStream,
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
	verifyWs6ProductionPlan,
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
	ws6ReconstructedFieldSteps,
	causticSourceCandidates,
	RGB_CONTROL_LANES,
	CAUSTIC_PRODUCER_VERSION,
	createProducerLaunchGuide,
	DEFAULT_CAUSTIC_BUDGET,
	hashKey,
	mergeRects,
	planForSource,
	planPilotForSource,
	scanCausticCasters,
	type CausticAllocationReport,
	type CausticAllocationSourceReport,
	type CausticBudget,
	type CausticCandidatePayload,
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

/** Modeled heap bytes of one retained pilot observation with its root id and scores. */
const PILOT_OBSERVATION_BYTES = 192;
/** Pilot observations are charged in chunks of this many, before they grow. */
const PILOT_OBSERVATION_CHUNK = 8192;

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

type ProductionSessionInput =
	| (DirectCausticProductionInput & { readonly kind: 'direct' })
	| (AllocateCausticProductionPlanInput & { readonly kind: 'allocate' })
	| (OpenCausticContinuationInput & { readonly kind: 'continuation' });

type ProductionSessionResult =
	| { readonly ok: true; readonly continuation: CausticContinuation }
	| {
			readonly ok: true;
			readonly plan: Ws6ProductionPlan;
			readonly allocation: CausticAllocationReport;
			readonly guideKey: string | null;
			readonly labels: readonly string[];
	  }
	| { readonly ok: true; readonly outcome: CausticOutcome }
	| { readonly ok: false; readonly outcome: CausticContinuationRefusal };

const yieldTask = yieldCooperative;

function epochKeyOf(epoch: Epoch): string {
	return `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;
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

/**
 * Per-source/replicate raw moment bytes from the WS6 execution layout:
 * 8(L + domains)(D + D(D+1)/2). D is the registered basis dimension.
 */
function rawStoreMomentBytes(
	leaves: number,
	domains: number,
	replicates: number,
	sources: number,
	dimension: number,
): number {
	const d = Math.max(1, Math.floor(dimension));
	const perSourceReplicate =
		8 * (Math.max(1, leaves) + Math.max(1, domains)) * (d + (d * (d + 1)) / 2);
	return (
		perSourceReplicate * Math.max(0, Math.floor(replicates)) * Math.max(0, Math.floor(sources))
	);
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

/** Open one production continuation over the shared production kernel. */
export async function openCausticContinuation(
	input: OpenCausticContinuationInput,
): Promise<OpenCausticContinuationResult> {
	const result = await runProductionSession({ ...input, kind: 'continuation' });
	if (result.ok && 'continuation' in result) return { ok: true, continuation: result.continuation };
	if (!result.ok) return { ok: false, outcome: result.outcome };
	throw new Error('unexpected-continuation-result');
}

/** Run one direct production caustic update through the shared kernel. */
export async function runDirectCausticProduction(
	input: DirectCausticProductionInput,
): Promise<CausticOutcome> {
	const result = await runProductionSession({ ...input, kind: 'direct' });
	if (!result.ok) return result.outcome;
	if ('outcome' in result) return result.outcome;
	throw new Error('unexpected-direct-result');
}

/** Run only the validation-pilot allocation preflight and derive a canonical plan. */
export async function allocateCausticProductionPlan(
	input: AllocateCausticProductionPlanInput,
): Promise<AllocateCausticProductionPlanResult> {
	const result = await runProductionSession({ ...input, kind: 'allocate' });
	if (result.ok && 'plan' in result)
		return {
			ok: true,
			plan: result.plan,
			allocation: result.allocation,
			guideKey: result.guideKey,
			labels: result.labels,
		};
	if (!result.ok) return { ok: false, outcome: result.outcome };
	if ('outcome' in result)
		return { ok: false, outcome: result.outcome as CausticContinuationRefusal };
	throw new Error('unexpected-allocation-result');
}

/**
 * Validate a controller-supplied allocation report against the frozen plan.
 * Only a report whose source targets and pilot metadata agree with the plan
 * is trusted; malformed or forged metadata falls back to the frozen report.
 */
/** Design-session labels that leave a frozen plan's discovery unresolved. */
const UNRESOLVED_DESIGN_LABELS = [
	'ws6-discovery-low-evidence',
	'ws6-adaptive-limited',
	'ws6-adaptive-validation-limited',
	'ws6-adaptive-retry-exhausted',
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
			.map((source) => ({ ...source, unresolvedFlags: [...source.unresolvedFlags] }))
			.sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0)),
		unresolvedFlags: [...supplied.unresolvedFlags],
		budgetCapped: supplied.budgetCapped,
	};
}

async function runProductionSession(
	input: ProductionSessionInput,
): Promise<ProductionSessionResult> {
	const { scene, d1, epoch, job, observers = {} } = input;
	const kind = input.kind;
	const budget: CausticBudget = { ...DEFAULT_CAUSTIC_BUDGET, ...(job.budget ?? {}) };
	const route: CausticRoute = job.route ?? 'd1-coupled';
	const modes: CausticModeSelection = selectCausticModes();
	const timings: Record<string, number> = {};
	const labels = new Set<string>();
	const pilotIdentities: PilotIdentity[] = [];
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
	const sliceClock = createSliceClock({
		softBudgetMs: Math.min(3, OPTICAL_FLOOR_POLICY.sliceSoftBudgetMs),
		watchdogMs: OPTICAL_FLOOR_POLICY.sliceWatchdogMs,
		yieldTask,
	});
	sliceClock.endUnit();
	const sharedCapacity = observers.capacity ?? null;
	const relightStore: CausticRelightableStore | null = observers.relightable ?? null;
	const relightTopK =
		Number.isFinite(budget.relightTopK) && budget.relightTopK >= 1
			? Math.floor(budget.relightTopK)
			: DEFAULT_RELIGHT_TOP_K;
	const geometryCache = receiverGeometryCache(scene, sharedCapacity ?? undefined);
	const key = epochKeyOf(epoch);
	const sourcesKey = job.sources.key;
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
	let released = false;
	let continuationStopped = false;
	let stepInFlight = false;
	let releasePending = false;
	let geometryReused = false;
	let casters: readonly string[] = [];
	let casterAdmission: readonly CausticCasterAdmission[] = [];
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
			retainedMomentBytes: plainDataAccountedBytes(retainedStatistics),
			recomputeCostMs: 0,
		};
	let terminalReport: Ws6TerminalReport | null = null;
	const report = (
		extra: Partial<Pick<CausticReport, 'memory' | 'variability' | 'reconstruction'>> = {},
	): CausticReport => ({
		version: CAUSTIC_PRODUCER_VERSION,
		route,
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
		cellSizeM,
		roots,
		slices,
		timingsMs: { ...timings, total: performance.now() - started },
		memory: extra.memory ?? null,
		variability: extra.variability ?? stagedVariability,
		reconstruction: extra.reconstruction ?? stagedReconstruction,
		allocation: allocationReport,
		terminal: terminalReport,
		guideKey,
		sliceTelemetry: sliceClock.finish(),
		labels: [...labels].sort(),
		detail,
	});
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
		return { status, epoch, sourcesKey, reason, report: report() };
	};
	const cancelled = (): CausticContinuationRefusal => ({
		status: scene.current(epoch) ? 'cancelled' : 'superseded',
		epoch,
		reason: scene.current(epoch) ? 'cancelled' : 'obsolete-acceptance',
	});

	let plan: Ws6ProductionPlan | null = null;
	if (kind === 'continuation') {
		const cont = input as OpenCausticContinuationInput & { readonly kind: 'continuation' };
		const planCheck = verifyWs6ProductionPlan(cont.plan);
		if (!planCheck.ok)
			return {
				ok: false,
				outcome: refuse('withheld', 'ws6-continuation-invalid-plan', planCheck.issues.join(',')),
			};
		plan = cont.plan;
		if (
			!cont.continuationId ||
			!cont.physicalKey ||
			!cont.realizationKey ||
			!cont.epochKey ||
			!cont.captureKey
		)
			return { ok: false, outcome: refuse('withheld', 'ws6-continuation-invalid-identity') };
		if (cont.epochKey !== epochKeyOf(epoch))
			return { ok: false, outcome: refuse('withheld', 'ws6-continuation-epoch-mismatch') };
		if (plan.replicateCount !== budget.replicates)
			return {
				ok: false,
				outcome: refuse(
					'withheld',
					'ws6-continuation-replicate-mismatch',
					`plan replicates ${plan.replicateCount} != budget replicates ${budget.replicates}`,
				),
			};
		const maxBudgetRootsPerSource = budget.replicates * budget.rootsPerReplicate;
		if (
			!Number.isSafeInteger(maxBudgetRootsPerSource) ||
			maxBudgetRootsPerSource <= 0 ||
			plan.sources.some((source) => source.targetRoots > maxBudgetRootsPerSource)
		)
			return {
				ok: false,
				outcome: refuse(
					'withheld',
					'ws6-continuation-plan-exceeds-budget',
					`plan target exceeds budget cap ${maxBudgetRootsPerSource} roots per source`,
				),
			};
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
	let plannedPartition = kind === 'continuation' ? plan?.partitionRefinement : undefined;
	const shading = new Map(job.shading);
	const patchSizeM = job.options.patch ?? 0.5;
	const lanes = RGB_CONTROL_LANES;
	const laneCount = lanes.basis.dimension;
	const snapshot: AcceptedSnapshot = buildProducerSnapshot(scene, epoch, job.revision, lanes);
	const snapshotKey = acceptedSnapshotKey(snapshot);
	const sceneDigest = receiverGeometrySceneDigest(scene);
	const geometryDependencies = {
		epoch: key,
		sceneDigest,
		patchSizeM,
		cellSizeM: plannedPartition?.baseCellSizeM ?? budget.cellSizeM,
		maxLeaves: budget.maxLeaves,
	};
	const baseGeometryKey = receiverGeometryKey(geometryDependencies);
	const requestedGeometryKey = baseGeometryKey;

	// 1 · Admission.
	const scan = scanCausticCasters(scene, shading);
	casterAdmission = scan.admission;
	for (const entry of casterAdmission) {
		if (entry.admitted) continue;
		labels.add(`caster-refused:${entry.reason}`);
		if (entry.kind === 'dielectric') labels.add('preview-approx-transmission');
	}
	if (casterAdmission.some((entry) => entry.kind === 'dielectric' && entry.admitted))
		labels.add('dielectric-caster-active');
	if (scan.kind === 'none') {
		relightStore?.invalidateStale(`no-caster:${key}:${requestedGeometryKey}:none`);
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
			...(plannedPartition ? { partitionRefinement: plannedPartition } : {}),
			route,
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
		});
		relightStore.invalidateStale(relightContext.transportKey);
	}
	if (admitted.length === 0) {
		return { ok: false, outcome: refuse('absent', 'no-transported-source') };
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
			return { ok: false, outcome: refuse('withheld', 'ws6-continuation-invalid-plan') };
	}
	phase('admission');
	if (halted()) return { ok: false, outcome: cancelled() };
	await yieldTask();
	if (halted()) return { ok: false, outcome: cancelled() };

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
	const performRelease = () => {
		if (released) return;
		released = true;
		continuationStopped = true;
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
			job.ws6Allocation !== undefined &&
			job.ws6Allocation.reason !== 'relight-reused';
		if (tracesFreshPlan) relightMissReason = 'fresh-design';
		if (relightStore && relightContext && !tracesFreshPlan) {
			const lookup = relightStore.acquire(relightContext);
			if (lookup.hit) {
				relightEntry = lookup.entry;
				relightGains = { ...lookup.gains };
				relightPinned = true;
				if (!plannedPartition && relightEntry.partitionRefinement)
					plannedPartition = relightEntry.partitionRefinement;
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
			// Missing diagnostics cannot show that the new gains still meet their
			// targets. Without room for more roots a new design could not help.
			const redesign =
				!design?.terminalTargets ||
				!design.terminalEvidence ||
				(retainedRoots.some((count) => count < budgetCap) &&
					ws6GainsBreakTargets(design.terminalTargets, design.terminalEvidence, relightGains!));
			const reusable =
				!redesign &&
				entry.replicates === WS6_REPLICATE_COUNT &&
				design.sources.length === admittedIds.length &&
				retainedRoots.every(
					(count) =>
						count <= budgetCap &&
						count <= WS6_TARGET_CAP_ROOTS &&
						count >= WS6_BASE_ROOTS &&
						Number.isInteger(Math.log2(count / WS6_BASE_ROOTS)),
				);
			if (redesign) labels.add('relight-redesign');
			if (reusable) {
				// Gains rescale transport but never add evidence: the retained
				// design's limitations and frozen targets carry over.
				const created = createWs6ProductionPlan({
					sources: admittedIds.map((sourceId, index) => ({
						sourceId,
						targetRoots: retainedRoots[index]!,
						exponent: Math.log2(retainedRoots[index]! / WS6_BASE_ROOTS),
						sparse: designBySource.get(sourceId)?.sparse ?? false,
						unresolvedFlags: designBySource.get(sourceId)?.unresolvedFlags ?? [],
					})),
					replicateCount: WS6_REPLICATE_COUNT,
					planReasons: design?.planReasons ?? [],
					...(design?.launchProposal ? { launchProposal: design.launchProposal } : {}),
					...(design?.terminalTargets
						? { terminalTargets: scaleWs6TerminalTargets(design.terminalTargets, relightGains!) }
						: {}),
					...(entry.partitionRefinement ? { partitionRefinement: entry.partitionRefinement } : {}),
				});
				if (created.ok) {
					const allocation: CausticAllocationReport = {
						status: 'allocated',
						reason: 'relight-reused',
						planKey: created.plan.planKey,
						pilotReplicates: 0,
						pilotRootsPerReplicate: 0,
						sources: created.plan.sources.map((source) => ({
							sourceId: source.sourceId,
							allocatedRoots: source.targetRoots,
							actualRootsPerReplicate: source.targetPerReplicate,
							budgetCapped: false,
							sparse: source.sparse,
							unresolvedFlags: source.unresolvedFlags,
						})),
						unresolvedFlags: created.plan.unresolvedFlags,
						budgetCapped: false,
					};
					allocationReport = allocation;
					labels.add('ws6-allocation');
					release();
					return {
						ok: true,
						plan: created.plan,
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
		const cached = geometryCache.lookup(geometryDependencies);
		if (sharedCapacity) {
			const preflightLeaves = cached
				? cached.built.mesh.leafCount
				: Math.min(budget.maxLeaves, Math.max(64, scene.occurrences.size * 128));
			const preflightReceiverBytes = cached
				? Math.max(0, cached.built.accountedBytes - geometryCache.chargedBytes())
				: preflightLeaves * 768;
			// Allocation keeps no measure store; its first growth step is a pilot chunk.
			const preflightStoreBytes = relightMode
				? 0
				: kind === 'allocate'
					? PILOT_OBSERVATION_CHUNK * PILOT_OBSERVATION_BYTES
					: rawStoreMomentBytes(
							preflightLeaves,
							preflightLeaves,
							budget.replicates,
							admitted.length,
							laneCount,
						);
			const preflightCgScratch = relightMode || kind === 'allocate' ? 0 : 11 * preflightLeaves * 8;
			const preflightFieldBytes =
				relightMode || kind === 'allocate' ? 0 : preflightLeaves * laneCount * 8 * 2;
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
								bytes: { gpu: 0, cpu: preflightReceiverBytes + preflightStoreBytes },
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
		if (cached) {
			built = cached.built;
			geometryKey = cached.key;
			geometryReused = true;
			cellSizeM = cached.resolvedCellSizeM;
			if (cached.coarsened) labels.add('receiver-coarsened');
		} else {
			const startCellSize = plannedPartition?.baseCellSizeM ?? budget.cellSizeM;
			for (let size = startCellSize; size <= patchSizeM * (1 + 1e-9); size *= 2) {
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
				if (!attempt.ok && attempt.reason === 'cancelled') return failOpen(cancelled());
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
					return failOpen(refuse('withheld', `receiver-${attempt.reason}`));
				labels.add('receiver-coarsened');
				await yieldTask();
				if (halted()) return failOpen(cancelled());
			}
		}
		if (!built) return failOpen(refuse('withheld', 'receiver-leaf-budget-exceeded'));
		await yieldTask();
		if (halted()) return failOpen(cancelled());
		let activeMesh: ReceiverMesh = built.mesh;
		let activePatchBindings: readonly V1PatchChartBinding[] = built.patchBindings;
		let activeLeafPatchKeys: Readonly<Record<string, string>> = built.leafPatchKeys;
		let adaptiveRefinement: Ws6PartitionRefinement | undefined;
		if (plannedPartition) {
			sliceClock.beginUnit('ws6-partition-replay');
			const replay = await runWs6MeshSteps(
				ws6PartitionReplaySteps(activeMesh, plannedPartition.splitRounds, {
					maxLiveCells: budget.maxLeaves,
				}),
				sliceClock,
				halted,
			);
			sliceClock.endUnit();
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
			adaptiveRefinement = plannedPartition;
			geometryKey = encodeCanonicalTuple([
				'g4-ws6-adaptive-geometry/v1',
				baseGeometryKey,
				plannedPartition.splitRounds,
				plannedPartition.partitionGeneration,
			]);
			labels.add('ws6-adaptive-replay');
		}
		geometryCache.pin(true);
		const receiverMeshBytes = activeMesh.estimatedBytes;
		const receiverWrapperBytes = built.wrapperAccountedBytes;
		let receiverAccountedBytes = built.accountedBytes;
		if (adaptiveRefinement)
			receiverAccountedBytes += Math.max(0, activeMesh.estimatedBytes - built.mesh.estimatedBytes);
		const leaves = activeMesh.cells.filter((cell) => cell.isLeaf);
		if (timelineLease && sharedCapacity) {
			const incrementalReceiverBytes = Math.max(
				0,
				receiverAccountedBytes - geometryCache.chargedBytes(),
			);
			const exactDomainCount = new Set(leaves.map((cell) => cell.domainKey)).size;
			const exactStoreBytes = relightMode
				? 0
				: kind === 'allocate'
					? PILOT_OBSERVATION_CHUNK * PILOT_OBSERVATION_BYTES
					: rawStoreMomentBytes(
							leaves.length,
							exactDomainCount,
							budget.replicates,
							admitted.length,
							laneCount,
						);
			const exactCgScratch = relightMode || kind === 'allocate' ? 0 : 11 * leaves.length * 8;
			const exactFieldBytes =
				relightMode || kind === 'allocate' ? 0 : leaves.length * laneCount * 8 * 2;
			const exactAuxiliary = incrementalReceiverBytes + exactFieldBytes;
			const exactPeak = relightMode
				? exactAuxiliary
				: kind === 'allocate'
					? incrementalReceiverBytes + exactStoreBytes
					: incrementalReceiverBytes + exactStoreBytes + exactCgScratch + exactFieldBytes;
			const exactForward = incrementalReceiverBytes + exactStoreBytes;
			const exactPhaseTable = relightMode
				? [
						{ name: 'relight', bytes: { gpu: 0, cpu: exactAuxiliary } },
						{ name: 'rhs', bytes: { gpu: 0, cpu: exactAuxiliary } },
						{ name: 'coupled-d1', bytes: { gpu: 0, cpu: exactAuxiliary } },
						{ name: 'atomic-swap', bytes: { gpu: 0, cpu: exactAuxiliary * 2 } },
					]
				: kind === 'allocate'
					? [{ name: 'forward', bytes: { gpu: 0, cpu: exactForward } }]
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
		}
		const prepareSupport = async (
			targetMesh: ReceiverMesh,
			stop: () => boolean,
		): Promise<boolean> => {
			sliceClock.beginUnit('receiver-support');
			const ready = await prepareReceiverMeshSupportCooperative(targetMesh, sliceClock, stop);
			sliceClock.endUnit();
			return ready;
		};
		const buildDomainResolverFor = (targetMesh: ReceiverMesh) => {
			const targetLeaves = targetMesh.cells.filter((cell) => cell.isLeaf);
			const supportRegistration = getRegisteredReceiverMeshSupport(targetMesh);
			if (supportRegistration && supportRegistration.indexes.length > 0)
				labels.add('ws6-support-index');
			for (const diagnostic of supportRegistration?.diagnostics ?? [])
				labels.add(`ws6-support-${diagnostic.reason}`);
			const builtDomain = createAcceptedDomain(
				snapshot,
				{
					identityVersion: 1,
					partitionGeneration: targetMesh.partitionGeneration,
					snapshotKey,
					coverageRevision: snapshot.coverage.revision,
					contactRevision: snapshot.coverage.contactRevision,
					leaves: targetLeaves.map((cell) => ({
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
			const resolver = admitForwardSurfaceResolver({
				coverageRevision: snapshot.coverage.revision,
				default: { kind: 'excluded', reason: 'non-receiver-surface' },
				rules: planarResolverRulesLocal(targetMesh, activePatchBindings),
			});
			return { domain: builtDomain, resolveSurfaceAddress: resolver };
		};
		if (!(await prepareSupport(activeMesh, halted))) return failOpen(cancelled());
		let { domain, resolveSurfaceAddress } = buildDomainResolverFor(activeMesh);
		phase('receivers');
		if (halted()) return failOpen(cancelled());
		await yieldTask();
		if (halted()) return failOpen(cancelled());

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
		}[] = [];
		let makeTransport:
			| ((
					source: ForwardTransportContext['source'],
					planInput: SamplingPlan,
					launchGuide: LaunchGuide | undefined,
					support?: {
						readonly mesh: ReceiverMesh;
						readonly domain: ReturnType<typeof createAcceptedDomain>;
						readonly resolveSurfaceAddress: ReturnType<typeof admitForwardSurfaceResolver>;
					},
			  ) => ForwardTransportContext)
			| null = null;
		const plannedPerReplicate: Record<string, number> = Object.fromEntries(
			admitted.map((source) => [source.sourceId, budget.rootsPerReplicate]),
		);
		if (!relightMode) {
			const aperture = computeOpticalSceneAperture(scene);
			const limits = { maxBounces: budget.maxBounces, rouletteStartBounce: 4 };
			const rectEmitters = job.sources.lights.flatMap((l) =>
				l.kind === 'rect' ? [l.emitter] : [],
			);
			const designEpoch = `g4-6a:${key}:${sourcesKey.length}:${hashKey(sourcesKey)}${job.designEpochTag ? `:${job.designEpochTag}` : ''}`;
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
			const activeSupport = (): Support => ({ mesh: activeMesh, domain, resolveSurfaceAddress });
			// Launch proposals bind to the base partition: later splits move receiver
			// leaves, never caster boxes, so one guide serves the whole design attempt.
			const baseMesh = built.mesh;
			const analyticGuide = createProducerLaunchGuide({
				scene,
				admission: casterAdmission,
				supportKey: baseMesh.partitionGeneration,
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
			makeTransport = (
				source: ForwardTransportContext['source'],
				planInput: SamplingPlan,
				launchGuide: LaunchGuide | undefined,
				support: Support = activeSupport(),
			): ForwardTransportContext => ({
				scene,
				domain: support.domain,
				plan: planInput,
				source,
				aperture,
				shading,
				...(requiredCasters.length > 0 ? { casterOccurrencePaths: requiredCasters } : {}),
				...(launchGuide ? { launchGuide } : {}),
				...(rectEmitters.length ? { rectEmitters } : {}),
				...(job.sources.fog?.length ? { fog: job.sources.fog } : {}),
				coverageRevision: snapshot.coverage.revision,
				expectedPartitionGeneration: support.mesh.partitionGeneration,
				resolveSurfaceAddress: support.resolveSurfaceAddress,
				spectral: lanes.forward,
				limits,
			});
			const recipeFor = (
				source: ForwardTransportContext['source'],
				launchGuide: LaunchGuide | undefined,
				support: Support = activeSupport(),
			) =>
				deriveForwardProducerRecipe({
					source,
					aperture,
					scene,
					shading,
					resolveSurfaceAddress: support.resolveSurfaceAddress,
					...(launchGuide ? { launchGuide } : {}),
					...(job.sources.fog?.length ? { fog: job.sources.fog } : {}),
					...(rectEmitters.length ? { rectEmitters } : {}),
					spectral: lanes.forward,
					limits,
				});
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
			}): { readonly transport: ForwardTransportContext; readonly plan: SamplingPlan } => {
				const support = pilot.support ?? activeSupport();
				const recipe = recipeFor(pilot.source, pilot.launchGuide, support);
				const pilotPlan = planPilotForSource(
					lanes,
					snapshotKey,
					pilot.source,
					recipe,
					{ replicates: pilot.replicates, rootsPerReplicate: pilot.rootsPerReplicate },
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
					transport: makeTransport!(pilot.source, pilotPlan, pilot.launchGuide, support),
					plan: pilotPlan,
				};
			};
			const fittedGuidesKey = (attempt: number) =>
				encodeCanonicalTuple([
					'g4-ws6-fitted-guides/v1',
					designEpoch,
					snapshotKey,
					sourcesKey,
					baseMesh.partitionGeneration,
					attempt,
				]);
			type AttemptDiscovery = {
				/** Null means the whole attempt launches from geometry. */
				readonly fitted: ReadonlyMap<string, LaunchGuide> | null;
				readonly bySource: ReadonlyMap<string, Ws6SourceDiscovery>;
			};
			/** One discovery per design attempt, traced on the base partition. */
			const discoverAttempt = async (
				attempt: number,
				support: Support,
				availableBytes: number | null,
			): Promise<AttemptDiscovery | null> => {
				const locator = createWs6BaseQuadrantLocator(baseMesh);
				const bySource = new Map<string, Ws6SourceDiscovery>();
				const pilotPlans: SamplingPlan[] = [];
				for (const source of admitted) {
					const geometryGuide = guideForSource(source, analyticGuide);
					const discovery = await runWs6SourceDiscovery({
						sourceId: source.sourceId,
						geometryGuide,
						requiredCasters,
						mesh: support.mesh,
						locator,
						openWave: (wave, waveRoots) => {
							const opened = openPilot({
								source,
								launchGuide: geometryGuide,
								role: 'discovery',
								attempt,
								wave,
								replicates: 1,
								rootsPerReplicate: waveRoots,
								phase: 'discovery',
								support,
							});
							pilotPlans.push(opened.plan);
							return {
								transport: opened.transport,
								randomizationIds: opened.plan
									.getSpec()
									.replicates.map((replicate) => replicate.randomizationId),
							};
						},
						pilotEpoch: `${designEpoch}:a${attempt}:discovery:${source.sourceId}`,
						availableBytes,
						clock: sliceClock,
						shouldStop: halted,
					});
					if (!discovery) return null;
					bySource.set(source.sourceId, discovery);
				}
				const results = [...bySource.values()];
				if (results.some((entry) => !entry.evidenceSatisfied))
					labels.add('ws6-discovery-low-evidence');
				const refused = results.some((entry) => entry.fittingRefused);
				if (refused) labels.add('ws6-launch-guide-fit-refused');
				const fitted = new Map<string, LaunchGuide>();
				if (!refused)
					for (const [sourceId, entry] of bySource)
						if (entry.fittedGuide) fitted.set(sourceId, entry.fittedGuide);
				if (fitted.size === 0) return { fitted: null, bySource };
				geometryCache.setFittedGuides({
					key: fittedGuidesKey(attempt),
					guides: fitted,
					pilotPlans,
					bytes: [...fitted.values()].reduce(
						(sum, entry) =>
							sum +
							estimateLaunchGuideReservationBytes({ targets: entry.boxes.length }).persistentBytes,
						0,
					),
				});
				return { fitted, bySource };
			};
			let fittedGuides: ReadonlyMap<string, LaunchGuide> | null = null;
			const productionGuide = (source: ForwardTransportContext['source']) =>
				guideForSource(source, fittedGuides?.get(source.sourceId) ?? analyticGuide);

			if (kind === 'continuation' && plan!.launchProposal?.mode === 'fitted') {
				const attempt = plan!.launchProposal.discoveryAttempt;
				const cachedGuides = geometryCache.getFittedGuides(fittedGuidesKey(attempt));
				if (cachedGuides) {
					for (const pilotPlan of cachedGuides.pilotPlans) recordPilotPlan(pilotPlan, 'discovery');
					fittedGuides = cachedGuides.guides;
				} else {
					// Discovery is deterministic, so replaying the attempt restores its guides.
					labels.add('ws6-launch-guide-replayed');
					if (!(await prepareSupport(baseMesh, halted))) return failOpen(cancelled());
					const replayed = await discoverAttempt(
						attempt,
						{ mesh: baseMesh, ...buildDomainResolverFor(baseMesh) },
						null,
					);
					if (!replayed) return failOpen(cancelled());
					if (!replayed.fitted)
						return failOpen(refuse('withheld', 'ws6-continuation-guide-mismatch'));
					fittedGuides = replayed.fitted;
				}
			}

			// Blind design: discovery → A/B → balanced mesh → fresh validation block.
			// Only this preflight changes topology before a plan is frozen; a
			// continuation replays the exact ordered splits and launch proposal.
			let design: {
				readonly attempt: 0 | 1;
				readonly allocation: Ws6ValidationAllocation;
				readonly validationPerReplicate: number;
			} | null = null;
			if (kind === 'allocate') {
				const baseSupport = activeSupport();
				const baseReceiverAccountedBytes = built.accountedBytes;
				const priorAdaptiveHistory = geometryCache.getAdaptiveHistory();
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
							Math.max(0, receiverAccountedBytes - geometryCache.chargedBytes()) +
							guideReservationBytes +
							chargedObservations * PILOT_OBSERVATION_BYTES,
					};
					return timelineLease.trueUp(bytes, { phaseTable: [{ name: 'forward', bytes }] });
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
				for (const attempt of [0, 1] as const) {
					observationCount = 0;
					chargedObservations = 0;
					activeMesh = baseSupport.mesh;
					({ domain, resolveSurfaceAddress } = baseSupport);
					receiverAccountedBytes = baseReceiverAccountedBytes;
					const discovery = await discoverAttempt(
						attempt,
						baseSupport,
						timelineLease ? guideReservationBytes : null,
					);
					if (!discovery) return failOpen(cancelled());
					fittedGuides = discovery.fitted;
					const observedCasters = new Map(
						admitted.map((source) => [
							source.sourceId,
							new Set(discovery.bySource.get(source.sourceId)!.observedCasters),
						]),
					);
					const litChartKeys = new Set(
						[...discovery.bySource.values()].flatMap((entry) => entry.litChartKeys),
					);
					const pilotRoots = WS6_BASE_ROOTS * (attempt + 1);
					const splitEvidence = new Map<
						string,
						{ a: Record<string, Ws6CasterEvidence>; b: Record<string, Ws6CasterEvidence> }
					>();
					const streams: {
						sourceId: string;
						roots: number;
						a: Ws6ReceiverObservation[];
						b: Ws6ReceiverObservation[];
					}[] = [];
					for (const source of admitted) {
						const stream = {
							sourceId: source.sourceId,
							roots: pilotRoots,
							a: [] as Ws6ReceiverObservation[],
							b: [] as Ws6ReceiverObservation[],
						};
						const evidence = {
							a: {} as Record<string, Ws6CasterEvidence>,
							b: {} as Record<string, Ws6CasterEvidence>,
						};
						for (const side of ['a', 'b'] as const) {
							const tally = new Ws6CasterTally();
							const { transport } = openPilot({
								source,
								launchGuide: productionGuide(source),
								role: side === 'a' ? 'split-a' : 'split-b',
								attempt,
								wave: side === 'a' ? 0 : 1,
								replicates: 1,
								rootsPerReplicate: pilotRoots,
								phase: 'discovery-ab',
							});
							const completed = await traceWs6PilotRange({
								transport,
								replicateId: 'r0',
								count: pilotRoots,
								clock: sliceClock,
								phase: 'ws6-split-pilot',
								shouldStop: designStopped,
								onRoot(trace, ordinal) {
									const before = stream[side].length;
									const score = collectWs6PilotObservations(
										trace,
										`${side}:${ordinal}`,
										stream[side],
										{ channels: false },
									);
									tally.add(trace.firstCasterOccurrencePath ?? 'unknown', score);
									observe(stream[side].length - before);
								},
							});
							if (!completed) return failOpen(stoppedOutcome());
							evidence[side] = tally.evidence();
							for (const caster of tally.casters())
								observedCasters.get(source.sourceId)!.add(caster);
						}
						splitEvidence.set(source.sourceId, evidence);
						streams.push(stream);
					}
					const chartByLeaf = new Map(
						activeMesh.cells.map((cell) => [cell.cellId, cell.chartKey] as const),
					);
					const markLit = (observations: readonly Ws6ReceiverObservation[]) => {
						for (const observation of observations) {
							const chartKey = chartByLeaf.get(observation.cellId);
							if (chartKey !== undefined) litChartKeys.add(chartKey);
						}
					};
					for (const stream of streams) {
						markLit(stream.a);
						markLit(stream.b);
					}
					sliceClock.beginUnit('ws6-partition-select');
					const selectionRun = await runWs6MeshSteps(
						ws6AdaptivePartitionSteps({
							mesh: activeMesh,
							streams,
							maxLiveCells: budget.maxLeaves,
							...(adaptiveFreeBytes !== null ? { maxBytes: adaptiveFreeBytes } : {}),
							...(priorAdaptiveHistory ? { priorRefinement: priorAdaptiveHistory } : {}),
						}),
						sliceClock,
						designStopped,
					);
					sliceClock.endUnit();
					if (!selectionRun) return failOpen(stoppedOutcome());
					const selection = selectionRun.value;
					if (!selection.ok)
						return failOpen(refuse('withheld', 'ws6-adaptive-selection-failed', selection.message));
					await yieldTask();
					if (selection.refined) {
						activeMesh = selection.mesh;
						if (!(await prepareSupport(activeMesh, designStopped)))
							return failOpen(stoppedOutcome());
						({ domain, resolveSurfaceAddress } = buildDomainResolverFor(activeMesh));
						receiverAccountedBytes =
							baseReceiverAccountedBytes +
							Math.max(0, activeMesh.estimatedBytes - baseSupport.mesh.estimatedBytes);
						if (!chargeDesign()) {
							designRefused = true;
							return failOpen(stoppedOutcome());
						}
					}
					// Fresh independent R8 block on the selected mesh: it checks unresolved
					// strong votes and supplies every allocation mean, variance and cost.
					const validationPerReplicate = pilotRoots / WS6_REPLICATE_COUNT;
					const validationStreams: Ws6DiscoveryStream[] = [];
					const allocationSources: Ws6ValidationAllocationSource[] = [];
					for (const source of admitted) {
						const launchGuide = productionGuide(source);
						const halves = [[], []] as [Ws6ReceiverObservation[], Ws6ReceiverObservation[]];
						const work = new Ws6PilotWork(launchGuide?.boxes.length ?? 0);
						const casterRootSums = new Map<string, number[][]>();
						const { transport } = openPilot({
							source,
							launchGuide,
							role: 'validation',
							attempt,
							wave: 0,
							replicates: WS6_REPLICATE_COUNT,
							rootsPerReplicate: validationPerReplicate,
							phase: 'validation',
						});
						for (let replicate = 0; replicate < WS6_REPLICATE_COUNT; replicate++) {
							const target = halves[replicate % 2]!;
							const completed = await traceWs6PilotRange({
								transport,
								replicateId: `r${replicate}`,
								count: validationPerReplicate,
								clock: sliceClock,
								phase: 'ws6-validation-pilot',
								shouldStop: designStopped,
								onRoot(trace, ordinal) {
									work.add(trace);
									const before = target.length;
									const score = collectWs6PilotObservations(
										trace,
										`${replicate}:${ordinal}`,
										target,
										{ channels: true },
									);
									observe(target.length - before);
									const caster = trace.firstCasterOccurrencePath;
									if (caster === undefined || !(score > 0)) return;
									let sums = casterRootSums.get(caster);
									if (!sums) {
										sums = Array.from({ length: WS6_REPLICATE_COUNT }, () => []);
										casterRootSums.set(caster, sums);
									}
									sums[replicate]!.push(score);
								},
							});
							if (!completed) return failOpen(stoppedOutcome());
						}
						const observed = observedCasters.get(source.sourceId)!;
						validationStreams.push({
							sourceId: source.sourceId,
							roots: pilotRoots / 2,
							a: halves[0],
							b: halves[1],
							knownCasters: discovery.bySource.get(source.sourceId)!.observedCasters,
							splitCasterEvidence: splitEvidence.get(source.sourceId)!,
						});
						for (const caster of casterRootSums.keys()) observed.add(caster);
						allocationSources.push({
							sourceId: source.sourceId,
							meanWork: work.mean,
							requiredCasters,
							casterRootSums,
							observedCasters: [...observed].sort(),
						});
					}
					sliceClock.beginUnit('ws6-validation-check');
					const validationRun = await runWs6MeshSteps(
						ws6ValidationBlockSteps({
							mesh: activeMesh,
							streams: validationStreams,
							maxLiveCells: budget.maxLeaves,
						}),
						sliceClock,
						designStopped,
					);
					sliceClock.endUnit();
					if (!validationRun) return failOpen(stoppedOutcome());
					const validation = validationRun.value;
					if (!validation.ok)
						return failOpen(
							refuse('withheld', 'ws6-adaptive-validation-failed', validation.message),
						);
					if (validation.requiresRetry && attempt === 0) {
						labels.add('ws6-adaptive-retry');
						continue;
					}
					await yieldTask();
					sliceClock.beginUnit('ws6-validation-variance');
					const varianceRun = await runWs6MeshSteps(
						ws6ValidationRegionVarianceSteps({
							mesh: activeMesh,
							streams: validationStreams,
							votes: selection.votes,
							leafPatchKeys: activeLeafPatchKeys,
							displayFootprints: fixedWs6DisplayFootprints(activeMesh, WS6_DISPLAY_FOOTPRINT_M),
						}),
						sliceClock,
						designStopped,
					);
					sliceClock.endUnit();
					if (!varianceRun) return failOpen(stoppedOutcome());
					const variance = varianceRun.value;
					if (!variance.ok)
						return failOpen(refuse('withheld', 'ws6-allocation-refused', variance.message));
					await yieldTask();
					sliceClock.beginUnit('ws6-allocation');
					const allocationRun = await runCooperativeSteps(
						ws6ValidationAllocationSteps({
							mesh: activeMesh,
							regions: variance.regions,
							leafChannelsBySource: variance.leafChannelsBySource,
							channelCount: variance.channelCount,
							sources: allocationSources,
							litChartKeys,
							replicateCount: WS6_REPLICATE_COUNT,
						}),
						sliceClock,
						designStopped,
					);
					sliceClock.endUnit();
					if (!allocationRun) return failOpen(stoppedOutcome());
					const allocation = allocationRun.value;
					for (const label of [...validation.labels, ...selection.labels, ...allocation.labels])
						labels.add(label);
					if (!validation.requiresRetry) labels.add('ws6-adaptive-validated');
					else {
						labels.add('ws6-adaptive-limited');
						labels.add('ws6-adaptive-retry-exhausted');
					}
					if (attempt > 0) labels.add('ws6-adaptive-retried');
					geometryCache.setAdaptiveHistory({
						splitRounds: selection.splitRounds,
						weakBits: selection.weakBits,
					});
					if (selection.refined) {
						adaptiveRefinement = {
							baseCellSizeM: cellSizeM ?? budget.cellSizeM,
							splitRounds: selection.splitRounds,
							partitionGeneration: activeMesh.partitionGeneration,
						};
						geometryKey = encodeCanonicalTuple([
							'g4-ws6-adaptive-geometry/v1',
							baseGeometryKey,
							adaptiveRefinement.splitRounds,
							adaptiveRefinement.partitionGeneration,
						]);
					}
					design = { attempt, allocation, validationPerReplicate };
					break;
				}
			}
			const recipes: ProducerGuideRecipe[] = admitted.map((source) => {
				const launchGuide = productionGuide(source);
				return { source, recipe: recipeFor(source, launchGuide), launchGuide };
			});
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
				if (fittedGuides) labels.add('ws6-launch-guide-receiver');
			}
			if (appliedGuides.length < recipes.length) labels.add('ws6-launch-guide-unavailable');
			const replayOrderedBlock = (replayInput: OrderedReplayBlockInput): readonly unknown[] => {
				const context = contexts.find((c) => c.source.sourceId === replayInput.sourceId);
				if (!context || context.plan.planKey !== replayInput.planKey)
					throw new Error('ws6-ordered-replay-plan-mismatch');
				const transport = makeTransport!(context.source, replayInput.plan, context.launchGuide);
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
				const budgetExponent = Math.floor(Math.log2(budgetCap / WS6_BASE_ROOTS));
				const planned = allocated.sources.map((source) => {
					const exponent = Math.min(source.exponent, budgetExponent);
					return {
						source,
						exponent,
						targetRoots: WS6_BASE_ROOTS * 2 ** exponent,
						sparse:
							source.sparseFloorApplied ||
							source.stopLimitedAtSparseFloor ||
							source.unresolvedFlags.includes('sparse-caster-support'),
					};
				});
				const unresolvedFlags = [
					...new Set(allocated.sources.flatMap((source) => source.unresolvedFlags)),
				].sort();
				const created = createWs6ProductionPlan({
					sources: planned.map((entry) => ({
						sourceId: entry.source.sourceId,
						targetRoots: entry.targetRoots,
						exponent: entry.exponent,
						sparse: entry.sparse,
						unresolvedFlags: entry.source.unresolvedFlags,
						planReasons: [
							...entry.source.planReasons,
							...(entry.targetRoots < entry.source.targetRoots
								? [`predicted-target-shortfall:${entry.source.sourceId}`]
								: []),
						],
					})),
					replicateCount: WS6_REPLICATE_COUNT,
					unresolvedFlags,
					// The continuation runs in its own session, so design deficits travel
					// with the plan rather than with this session's labels.
					planReasons: UNRESOLVED_DESIGN_LABELS.some((label) => labels.has(label))
						? ['unresolved-discovery']
						: [],
					...(design!.allocation.terminalTargets
						? { terminalTargets: design!.allocation.terminalTargets }
						: {}),
					...(adaptiveRefinement ? { partitionRefinement: adaptiveRefinement } : {}),
					launchProposal: fittedGuides
						? { mode: 'fitted', discoveryAttempt: design!.attempt }
						: { mode: 'geometry' },
				});
				if (!created.ok)
					return failOpen(refuse('withheld', 'ws6-allocation-invalid-plan', created.message));
				const allocatedPlan = created.plan;
				const sourceReports: CausticAllocationSourceReport[] = planned
					.map((entry) => ({
						sourceId: entry.source.sourceId,
						allocatedRoots: entry.source.targetRoots,
						actualRootsPerReplicate: entry.targetRoots / WS6_REPLICATE_COUNT,
						budgetCapped: entry.targetRoots < entry.source.targetRoots,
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
					pilotRootsPerReplicate: design!.validationPerReplicate,
					sources: sourceReports,
					unresolvedFlags,
					budgetCapped: cappedAny,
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
				release();
				return {
					ok: true,
					plan: allocatedPlan,
					allocation: allocationReport,
					guideKey,
					labels: Object.freeze([...labels].sort()),
				};
			} else {
				const frozenPlan = plan!;
				const supplied = job.ws6Allocation;
				const trusted = trustedWs6AllocationReport(supplied, frozenPlan);
				if (trusted) {
					allocationReport = trusted;
					labels.add('ws6-allocation');
					if (trusted.budgetCapped) labels.add('ws6-allocation-capped');
				} else {
					if (supplied) labels.add('ws6-allocation-untrusted');
					const allocationSources: CausticAllocationSourceReport[] = frozenPlan.sources.map(
						(ps) => ({
							sourceId: ps.sourceId,
							allocatedRoots: ps.targetRoots,
							actualRootsPerReplicate: ps.targetPerReplicate,
							budgetCapped: false,
							sparse: ps.sparse,
							unresolvedFlags: ps.unresolvedFlags,
						}),
					);
					allocationReport = {
						status: 'allocated',
						reason: 'frozen-production-plan',
						planKey: frozenPlan.planKey,
						pilotReplicates: 0,
						pilotRootsPerReplicate: 0,
						sources: allocationSources.sort((a, b) =>
							a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0,
						),
						unresolvedFlags: [...frozenPlan.unresolvedFlags],
						budgetCapped: false,
					};
					labels.add('ws6-allocation-frozen');
				}
				labels.add('ws6-milestone-continuation');
				for (const planSource of frozenPlan.sources)
					plannedPerReplicate[planSource.sourceId] = planSource.targetPerReplicate;
			}
			const replicateCount = kind === 'continuation' ? plan!.replicateCount : budget.replicates;
			contexts = recipes.map(({ source, recipe, launchGuide }) => {
				const samplingPlan = planForSource(
					lanes,
					snapshotKey,
					source,
					recipe,
					{ replicates: replicateCount, rootsPerReplicate: plannedPerReplicate[source.sourceId]! },
					designEpoch,
					launchGuide,
				);
				return { source, plan: samplingPlan, launchGuide };
			});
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
				orderedPrefix: true,
				replayOrderedBlock,
			});
			storeOwned = store;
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
		/** Project the sealed production replicates onto the frozen pilot objectives. */
		const measureTerminalSteps = function* (): Generator<
			undefined,
			Ws6TerminalEvidence | null,
			undefined
		> {
			const targets = plan?.terminalTargets;
			if (!targets || !store) return null;
			const leafIds = activeMesh.cells
				.filter((cell) => cell.isLeaf)
				.map((cell) => cell.cellId)
				.sort();
			if (leafIds.length !== targets.leafCount) return null;
			const varianceBySource: (readonly number[])[] = [];
			for (const sourceId of targets.sourceIds) {
				yield undefined;
				const sums = store.readReplicateLeafSums(sourceId, leafIds);
				yield undefined;
				const variance = sums ? yield* ws6TerminalVarianceSteps(targets, sums) : null;
				if (!variance) return null;
				varianceBySource.push(variance);
			}
			yield undefined;
			return {
				varianceBySource,
				casters: targets.sourceIds.flatMap(
					(sourceId, index) =>
						casterScreens.get(sourceId)?.screen(sourceId, targets.requiredCasters[index]!) ?? [],
				),
			};
		};

		const traceRange = async (
			contextIndex: number,
			replicateId: string,
			firstOrdinal: number,
			count: number,
		): Promise<{ status: 'ok' } | { status: 'outcome'; outcome: CausticOutcome }> => {
			const context = contexts[contextIndex]!;
			const transport = makeTransport!(context.source, context.plan, context.launchGuide);
			for (let offset = 0; offset < count; ) {
				if (halted()) return { status: 'outcome', outcome: cancelled() };
				const sliceCount = Math.min(ORDERED_PREFIX_BLOCK_SIZE, count - offset);
				const first = firstOrdinal + offset;
				sliceClock.beginUnit('forward-transport');
				const bounds = computeForwardRangeMemoryBoundsForStore({
					store: store!,
					transport,
					replicateId,
					count: sliceCount,
				});
				const exec = await executeForwardRangeCooperative(
					{
						transport,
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
						...(kind === 'continuation'
							? {
									onCommitted: (traced: readonly ForwardRootTraceResult[]) => {
										const tally = casterScreens.get(context.source.sourceId)!;
										const replicate = Number(replicateId.slice(1));
										for (const trace of traced)
											if (trace.firstCasterOccurrencePath !== undefined)
												tally.add(trace.firstCasterOccurrencePath, replicate, ws6RootScore(trace));
									},
								}
							: {}),
					},
					() => sliceClock.checkpoint(halted),
				);
				sliceClock.endUnit();
				if (exec.status === 'cancelled') return { status: 'outcome', outcome: cancelled() };
				if (exec.status !== 'committed') {
					labels.add(`forward-${exec.status}`);
					for (const label of exec.labels) labels.add(label);
					return {
						status: 'outcome',
						outcome: refuse('withheld', `forward-${exec.status}`, exec.reason),
					};
				}
				for (const label of exec.labels) labels.add(label);
				offset += sliceCount;
				roots += sliceCount;
				slices += 1;
				observers.onSlice?.(context.source.sourceId, Number(replicateId.slice(1)), sliceCount);
				await yieldTask();
			}
			return { status: 'ok' };
		};

		const executeStep = async (holdScratch: boolean): Promise<CausticOutcome> => {
			let field: ReconstructedReceiverField;
			let reconstruction: CausticReconstructionReport;
			let variability: CausticVariabilityReport;
			let ledger: ReturnType<ReturnType<typeof createOwnershipLedger>['getStatus']>;
			let storeMomentBytes = 0;
			if (relightEntry && relightGains) {
				const retained = relightEntry;
				const gainsForRelight = relightGains;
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
				const recomputed = variabilityFromRetainedStatistics(
					retained.statistics,
					{ replicates: retained.replicates, rootsPerReplicate: retained.rootsPerReplicate },
					gainsForRelight,
				);
				if (!recomputed) return refuse('withheld', 'relight-invalid-gains');
				variability = recomputed;
				stagedVariability = variability;
				const retainedEvidence = retained.ws6Design?.terminalEvidence;
				if (!holdScratch && plan?.terminalTargets && retainedEvidence)
					terminalReport = evaluateWs6TerminalChecks(
						plan.terminalTargets,
						retainedEvidence,
						gainsForRelight,
					);
				retainedStatistics = retained.statistics;
				storeMomentBytes = 0;
				ledger = ownership!.getStatus();
				timelineLease?.advancePhase('rhs');
				phase('relight');
				if (halted()) return cancelled();
				await yieldTask();
				if (halted()) return cancelled();
			} else {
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
					readDomainIntegral: (request) => live.readDomainIntegral(request),
				};
				sliceClock.beginUnit('raw-field');
				const rawReadMesh = adaptiveRefinement
					? ({
							...activeMesh,
							cells: activeMesh.cells.map((cell) =>
								cell.isLeaf &&
								(cell.measureLeafId !== cell.cellId || cell.baseCellId !== cell.cellId)
									? { ...cell, measureLeafId: cell.cellId, baseCellId: cell.cellId }
									: cell,
							),
						} as ReceiverMesh)
					: activeMesh;
				const raw = await resolveRawReceiverFieldFromReaderCooperative(
					{
						reader,
						mesh: rawReadMesh,
						functional: { kind: 'basis-channels' },
						channelSignedness: lanes.basis.channels.map((channel) => channel.signed),
						...(lanes.spectralDualMap ? { spectralDualMap: lanes.spectralDualMap } : {}),
						sourceFilter: null,
						gains,
						expectedPartitionGeneration: activeMesh.partitionGeneration,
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
						.sort((a, b) =>
							a.replicateId < b.replicateId ? -1 : a.replicateId > b.replicateId ? 1 : 0,
						)
						.map((entry) => entry.roots);
				}
				sliceClock.beginUnit('ws6-reconstruction');
				const solved = await runCooperativeSteps(
					ws6ReconstructedFieldSteps({
						mesh: activeMesh,
						raw: raw.field,
						committedBySource,
						sourceIds: admitted.map((source) => source.sourceId),
					}),
					sliceClock,
					halted,
				);
				sliceClock.endUnit();
				if (!solved) return cancelled();
				const reconstructed = solved.value;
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
				storeMomentBytes = rawStoreMomentBytes(
					leaves.length,
					domain.listDomainKeys().length,
					budget.replicates,
					admitted.length,
					laneCount,
				);
				if (kind === 'continuation' && !holdScratch && plan?.terminalTargets) {
					sliceClock.beginUnit('ws6-terminal-checks');
					const measured = await runWs6MeshSteps(measureTerminalSteps(), sliceClock, halted);
					if (!measured) return cancelled();
					terminalEvidence = measured.value;
					if (terminalEvidence)
						terminalReport = evaluateWs6TerminalChecks(plan.terminalTargets, terminalEvidence);
					sliceClock.endUnit();
				}
				if (kind === 'direct') releaseStore();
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
						mesh: activeMesh,
						field,
						set,
						bindings: activePatchBindings,
						reflectance: reflectance as ReflectanceTable,
						identity,
						expected: identity,
						expectedChannelUnits: lanes.basis.channels.map((channel) => channel.unit),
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
					ownership: ownership!,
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
					resident.resident.release();
				}
				if (combinedOutcome.status !== 'published') {
					if (halted()) return cancelled();
					return { status: 'superseded', epoch, reason: 'd1-superseded' };
				}
				const combinedResult = combinedOutcome.result as unknown as DiffuseResult;
				const ordinary = ordinaryBaselineResult(combinedOutcome.result);
				if (!ordinary) {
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
				if (holdScratch) {
					timelineLease.advancePhase('forward');
				} else {
					timelineLease.commit(
						{ gpu: 0, cpu: receiverAccountedBytes + fieldBytes(field) * 2 },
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
			if (kind !== 'allocate') {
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
				} else if (!continuationNonFinal && relightStore && relightContext) {
					const measuredRecomputeCostMs = (timings.forward ?? 0) + (timings.reconstruction ?? 0);
					const retention = relightStore.retain({
						context: relightContext,
						field,
						sourcesInOrder: sourceIds,
						statistics: retainedStatistics,
						reconstruction,
						recomputeCostMs: measuredRecomputeCostMs,
						...(plan
							? {
									ws6Design: {
										planReasons: plan.planReasons,
										sources: plan.sources.map((source) => ({
											sourceId: source.sourceId,
											rootsPerReplicate: source.targetPerReplicate,
											sparse: source.sparse,
											unresolvedFlags: source.unresolvedFlags,
										})),
										launchProposal: plan.launchProposal ?? null,
										terminalTargets: plan.terminalTargets ?? null,
										terminalEvidence,
									},
								}
							: {}),
						preserveHigherRetained: job.designEpochTag === 'first-light',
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
			const candidate: CausticCandidatePayload = {
				readback,
				field,
				mesh: activeMesh,
				bindings: activePatchBindings,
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
				receiverFaceLinks: activeMesh.faceLinks.length,
				receiverMeshBytes,
				receiverWrapperBytes,
				receiverAccountedBytes,
				graphAdjacencyBytes: 48 * activeMesh.faceLinks.length,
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
				reflectance: [...reflectance],
				casterKey: casters.join('|'),
				maxCasterRoughness: scan.maxRoughness,
				report: report({ memory, variability, reconstruction }),
			};
		};

		const sessionPlan = plan;
		if (kind === 'continuation') {
			const plan = sessionPlan!;
			const continuation: CausticContinuation = {
				continuationId: input.continuationId,
				planKey: plan.planKey,
				physicalKey: input.physicalKey,
				realizationKey: input.realizationKey,
				epochKey: input.epochKey,
				captureKey: input.captureKey,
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
				async runStep(stepInput: CausticContinuationStepInput): Promise<CausticOutcome> {
					if (stepInFlight)
						return refuse(
							'withheld',
							'ws6-continuation-busy',
							'A milestone step is already in progress.',
						);
					stepInFlight = true;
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
						const milestone = plan.milestones[stepInput.step];
						if (!milestone)
							return protocolFail('protocol-step', `Unknown milestone step ${stepInput.step}.`);
						if (stepInput.step !== stepDone)
							return protocolFail(
								'protocol-step',
								`Expected step ${stepDone}, received ${stepInput.step}.`,
							);
						const lastStep = plan.milestones.length - 1;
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
							const planSource = plan.sources.find((s) => s.sourceId === range.sourceId)!;
							if (
								!Number.isInteger(range.replicateIndex) ||
								range.replicateIndex < 0 ||
								range.replicateIndex >= plan.replicateCount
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
						for (const planSource of plan.sources) {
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
						stopped = () =>
							continuationStopped || input.stopped() || stepInput.stopped?.() === true;
						currentD1Id = stepInput.d1Id ?? input.id;
						if (!relightMode) {
							for (const range of stepInput.ranges) {
								const contextIndex = contexts.findIndex(
									(c) => c.source.sourceId === range.sourceId,
								);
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
						// The whole step traced (or was recombined from the retained field):
						// commit the sealed prefix bookkeeping.
						for (const range of stepInput.ranges) {
							sealedRangesMutable.push({ ...range });
							sealedBySourceMutable[range.sourceId]![range.replicateIndex] =
								range.firstOrdinal + range.count;
						}
						stepDone += 1;
						phase('forward');
						const outcome = await executeStep(!stepInput.finalSeal);
						if (outcome.status !== 'published' || stepInput.finalSeal) {
							if (stepInput.finalSeal && outcome.status === 'published') terminal = true;
							release();
						}
						return outcome;
					} finally {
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
			};
			return { ok: true, continuation };
		}

		// Direct production run: trace the whole allocated plan once, then
		// reconstruct, couple and (on the direct path) retain in one step.
		if (!relightMode) {
			for (let contextIndex = 0; contextIndex < contexts.length; contextIndex++) {
				const context = contexts[contextIndex]!;
				const rootsPerReplicate = plannedPerReplicate[context.source.sourceId]!;
				for (let r = 0; r < budget.replicates; r++) {
					const traced = await traceRange(contextIndex, `r${r}`, 0, rootsPerReplicate);
					if (traced.status === 'outcome')
						return failOpen(traced.outcome as CausticContinuationRefusal);
				}
			}
			phase('forward');
			if (halted()) return failOpen(cancelled());
			await yieldTask();
			if (halted()) return failOpen(cancelled());
		}
		const outcome = await executeStep(false);
		release();
		return { ok: true, outcome };
	} catch (error) {
		release();
		throw error;
	}
}

type ChartRects = ForwardPlanarChart & { rects: [number, number, number, number][] };

/** Group leaves by chart and declare one planar-chart rule per occurrence. */
function planarResolverRulesLocal(
	mesh: ReceiverMesh,
	bindings: readonly V1PatchChartBinding[],
): ForwardSurfaceResolverRule[] {
	const frameByChart = new Map<string, V1PatchChartBinding>();
	for (const binding of bindings)
		if (!frameByChart.has(binding.chartKey)) frameByChart.set(binding.chartKey, binding);
	const byPath = new Map<string, { domainKey: string; charts: Map<string, ChartRects> }>();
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
		let chart = entry.charts.get(key);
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
					rects: mergeRects(chart.rects),
				})),
			},
		}));
}

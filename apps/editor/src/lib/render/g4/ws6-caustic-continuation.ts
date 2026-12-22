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
import { createSliceClock } from '../optics/cooperative';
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
import { admitForwardSources } from './forward-source-admission';
import {
	deriveForwardProducerRecipe,
	type ForwardTransportContext,
} from './forward-surface-address';
import { traceForwardRoot, validateForwardProducerBinding } from './forward-transport';
import { createRawMeasureStore } from './measure-store';
import type { OrderedReplayBlockInput, RawMeasureReader, RawMeasureStore } from './measure-types';
import { ORDERED_PREFIX_BLOCK_SIZE } from './ordered-prefix';
import { createOwnershipLedger } from './ownership';
import { resolveRawReceiverFieldFromReaderCooperative } from './receiver-bridge';
import {
	getRegisteredReceiverMeshSupport,
	plainDataAccountedBytes,
	type ReceiverCell,
	type ReceiverMesh,
} from './receiver-coverage';
import type { ReconstructedReceiverField } from './receiver-reconstruction';
import {
	buildV1ReceiverGeometryCooperative,
	type V1PatchChartBinding,
	type V1ReceiverGeometryResult,
} from './receiver-v1-geometry';
import type { SamplingPlan } from './sampling-plan';
import { encodeCanonicalTuple, type ValidationIssue } from './contract';
import { validateProposalOrigin } from './random-coordinates';
import { validatePilotIndependence, type PilotIdentity } from './receiver-pilots';
import { createPilotEpochRegistry } from './receiver-epochs';
import {
	evaluateWs6ValidationBlock,
	replayWs6PartitionRefinement,
	summarizeWs6ValidationBlockVariance,
	summarizeWs6ValidationRegionVariance,
	selectWs6AdaptivePartition,
	type Ws6CasterEvidence,
	type Ws6ReceiverObservation,
	type Ws6ValidationRegionSummary,
} from './ws6-adaptive-mesh';
import { acceptedSnapshotKey, type AcceptedSnapshot } from './snapshot';
import { basisLayoutKey } from './units';
import {
	createDiscoveryEvidenceCollector,
	createReceiverLaunchGuide,
	discoveryWaveIntervalsFromDiagnostics,
	frozenPilotProvenance,
	validateLaunchGuideForAperture,
	type DiscoveryRootRecord,
	type LaunchBoxGeometry,
	type LaunchGuide,
} from './launch-guide';
import {
	allocateWs6Targets,
	applyWs6SparseScreen,
	createWs6FluxObjective,
	createWs6IntegratedShapeObjective,
	createWs6PeakObjective,
	createWs6ProductionPlan,
	type Ws6AllocationObjective,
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
	buildWs6ReconstructedField,
	causticSourceCandidates,
	CAUSTIC_BASIS,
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

type Ws6CasterGroupAccumulator = {
	scoredRoots: number;
	weightSum: number;
	weightSquares: number;
};

function finalizeWs6CasterEvidence(
	groups: ReadonlyMap<string, Ws6CasterGroupAccumulator>,
): Record<string, Ws6CasterEvidence> {
	const out: Record<string, Ws6CasterEvidence> = {};
	for (const [casterId, group] of [...groups.entries()].sort(([a], [b]) =>
		a < b ? -1 : a > b ? 1 : 0,
	))
		out[casterId] = {
			scoredRoots: group.scoredRoots,
			ess: group.weightSquares > 0 ? (group.weightSum * group.weightSum) / group.weightSquares : 0,
		};
	return out;
}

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

const LUMA = [0.2126, 0.7152, 0.0722] as const;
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
): number {
	const d = Math.max(1, Math.floor(CAUSTIC_BASIS.dimension));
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
	const snapshot: AcceptedSnapshot = buildProducerSnapshot(scene, epoch, job.revision);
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
			rootsPerReplicate: budget.rootsPerReplicate,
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
		if (relightStore && relightContext) {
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
			const retainedTotalRoots = entry.replicates * entry.rootsPerReplicate;
			const budgetCap = budget.replicates * budget.rootsPerReplicate;
			const admittedIds = admitted.map((source) => source.sourceId).sort();
			const entryIds = [...entry.orderedSourceIds].sort();
			const sameSourceSet =
				entry.replicates === WS6_REPLICATE_COUNT &&
				entryIds.length === admittedIds.length &&
				entryIds.every((id, index) => id === admittedIds[index]);
			let targetRoots = 0;
			let exponent = -1;
			if (sameSourceSet) {
				for (let e = 0; e <= 9; e++) {
					const candidate = WS6_BASE_ROOTS * 2 ** e;
					if (
						candidate <= budgetCap &&
						candidate <= WS6_TARGET_CAP_ROOTS &&
						candidate <= retainedTotalRoots
					) {
						targetRoots = candidate;
						exponent = e;
					}
				}
			}
			if (sameSourceSet && exponent >= 0) {
				const created = createWs6ProductionPlan({
					sources: admittedIds.map((sourceId) => ({
						sourceId,
						targetRoots,
						exponent,
						sparse: false,
						unresolvedFlags: [],
					})),
					replicateCount: WS6_REPLICATE_COUNT,
					unresolvedFlags: [],
					...(entry.partitionRefinement ? { partitionRefinement: entry.partitionRefinement } : {}),
				});
				if (created.ok) {
					const capped = targetRoots < retainedTotalRoots;
					const allocation: CausticAllocationReport = {
						status: 'allocated',
						reason: 'relight-reused',
						planKey: created.plan.planKey,
						pilotReplicates: 0,
						pilotRootsPerReplicate: 0,
						sources: created.plan.sources.map((source) => ({
							sourceId: source.sourceId,
							allocatedRoots: targetRoots,
							actualRootsPerReplicate: source.targetPerReplicate,
							budgetCapped: capped,
							sparse: false,
							unresolvedFlags: [],
						})),
						unresolvedFlags: [],
						budgetCapped: capped,
					};
					allocationReport = allocation;
					labels.add('ws6-allocation');
					if (capped) labels.add('ws6-allocation-capped');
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
			const storeReplicates = kind === 'allocate' ? 1 : budget.replicates;
			const preflightStoreBytes = relightMode
				? 0
				: rawStoreMomentBytes(preflightLeaves, preflightLeaves, storeReplicates, admitted.length);
			const preflightCgScratch = relightMode || kind === 'allocate' ? 0 : 11 * preflightLeaves * 8;
			const preflightFieldBytes =
				relightMode || kind === 'allocate' ? 0 : preflightLeaves * 3 * 8 * 2;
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
		let validationChartVarianceBySource: Readonly<Record<string, number>> = {};
		let validationRegionSummaries: readonly Ws6ValidationRegionSummary[] = [];
		let validationLeafVariancesBySource: Readonly<
			Record<string, Readonly<Record<string, number>>>
		> = {};
		if (plannedPartition) {
			const replayed = replayWs6PartitionRefinement(activeMesh, plannedPartition.splitRounds, {
				maxLiveCells: budget.maxLeaves,
			});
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
			const exactStoreReplicates = kind === 'allocate' ? 1 : budget.replicates;
			const exactStoreBytes = relightMode
				? 0
				: rawStoreMomentBytes(
						leaves.length,
						exactDomainCount,
						exactStoreReplicates,
						admitted.length,
					);
			const exactCgScratch = relightMode || kind === 'allocate' ? 0 : 11 * leaves.length * 8;
			const exactFieldBytes = relightMode || kind === 'allocate' ? 0 : leaves.length * 3 * 8 * 2;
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
			const makeAnalyticGuide = (targetMesh: ReceiverMesh): LaunchGuide | null =>
				createProducerLaunchGuide({
					scene,
					admission: casterAdmission,
					supportKey: targetMesh.partitionGeneration,
				});
			let activeAnalyticGuide = makeAnalyticGuide(activeMesh);
			makeTransport = (
				source: ForwardTransportContext['source'],
				planInput: SamplingPlan,
				launchGuide: LaunchGuide | undefined,
			): ForwardTransportContext => ({
				scene,
				domain,
				plan: planInput,
				source,
				aperture,
				shading,
				...((activeAnalyticGuide?.boxes.length ?? 0) > 0
					? {
							casterOccurrencePaths: [
								...new Set(activeAnalyticGuide!.boxes.map((box) => box.occurrencePath)),
							].sort(),
						}
					: {}),
				...(launchGuide ? { launchGuide } : {}),
				...(rectEmitters.length ? { rectEmitters } : {}),
				...(job.sources.fog?.length ? { fog: job.sources.fog } : {}),
				coverageRevision: snapshot.coverage.revision,
				expectedPartitionGeneration: activeMesh.partitionGeneration,
				resolveSurfaceAddress,
				spectral: { mode: 'rgb-control' },
				limits,
			});
			// Guided discovery: probe the actual caster boxes with a deterministic
			// blind wave, collect receiver feedback, then freeze a receiver-fitted
			// launch guide. Geometry remains the defensive base component; tables
			// fall back to uniform wherever the pilot evidence is weak.
			const freezeDiscoveryGuide = async (
				targetMesh: ReceiverMesh,
				analyticGuide: LaunchGuide | null,
				attemptEpoch: string,
				phase: 'discovery-base' | 'discovery-refined',
				designAttempt: number,
			): Promise<{
				readonly guide: LaunchGuide | null;
				readonly receiverGuideFrozen: boolean;
				readonly discoveryGuideFrozen: boolean;
				readonly knownCastersBySource: Readonly<Record<string, readonly string[]>>;
				readonly cancelled: boolean;
			}> => {
				let frozenGuide: LaunchGuide | null = analyticGuide;
				let receiverGuideFrozen = false;
				let discoveryGuideFrozen = false;
				const knownCastersBySource: Record<string, readonly string[]> = {};
				if (analyticGuide && analyticGuide.boxes.length > 0) {
					const discoveryBoxes: LaunchBoxGeometry[] = analyticGuide.boxes.map((box) => ({
						targetId: box.targetId,
						occurrencePath: box.occurrencePath,
						min: box.min,
						max: box.max,
					}));
					const collectorResult = createDiscoveryEvidenceCollector({ boxes: discoveryBoxes });
					if (collectorResult.ok) {
						const collector = collectorResult.value;
						const randomizationIds: string[] = [];
						const productionScale = kind === 'allocate' || kind === 'continuation';
						const budgetTotal = budget.replicates * budget.rootsPerReplicate;
						const baseDiscoveryRoots = productionScale
							? Math.min(8192, Math.max(1, budgetTotal))
							: 16;
						const maxDiscoveryRoots = productionScale
							? Math.min(65536, Math.max(baseDiscoveryRoots, budgetTotal))
							: baseDiscoveryRoots;
						let waveSerial = 0;
						let discoveryFailed = false;
						for (let sourceIndex = 0; sourceIndex < admitted.length; sourceIndex++) {
							const source = admitted[sourceIndex]!;
							const baseRecipe = deriveForwardProducerRecipe({
								source,
								aperture,
								scene,
								shading,
								resolveSurfaceAddress,
								...(analyticGuide ? { launchGuide: analyticGuide } : {}),
								...(job.sources.fog?.length ? { fog: job.sources.fog } : {}),
								...(rectEmitters.length ? { rectEmitters } : {}),
								spectral: { mode: 'rgb-control' },
								limits,
							});
							let cumulative = 0;
							let waveRoots = baseDiscoveryRoots;
							let scoredRoots = 0;
							let weightSum = 0;
							let weightSquares = 0;
							const casterEvidence = new Map<string, Ws6CasterGroupAccumulator>();
							for (const box of analyticGuide?.boxes ?? []) {
								if (!casterEvidence.has(box.occurrencePath))
									casterEvidence.set(box.occurrencePath, {
										scoredRoots: 0,
										weightSum: 0,
										weightSquares: 0,
									});
							}
							const observedCasters = new Set<string>();
							while (waveRoots > 0) {
								const wave = waveSerial++;
								const discoveryIdentity = allocatePilotPlanIdentity({
									source,
									role: 'discovery',
									designAttempt,
									wave,
									replicates: 1,
									recipe: baseRecipe,
									phase,
								});
								const discoveryPlan = planPilotForSource(
									snapshotKey,
									source,
									baseRecipe,
									{ replicates: 1, rootsPerReplicate: waveRoots },
									`${attemptEpoch}:${phase}:${wave}`,
									'discovery',
									analyticGuide ?? undefined,
									discoveryIdentity,
								);
								recordPilotPlan(discoveryPlan, 'discovery');
								randomizationIds.push(discoveryPlan.planKey);
								const transport = makeTransport!(source, discoveryPlan, analyticGuide ?? undefined);
								const discoveryBinding = validateForwardProducerBinding(
									transport,
									'r0',
									0,
									waveRoots,
								);
								if (!discoveryBinding.ok)
									throw new Error(
										`Producer binding refused (${discoveryBinding.reason}): ${discoveryBinding.message}`,
									);
								const records: DiscoveryRootRecord[] = [];
								for (let ordinal = 0; ordinal < waveRoots; ordinal++) {
									if (halted())
										return {
											guide: null,
											receiverGuideFrozen: false,
											discoveryGuideFrozen: false,
											knownCastersBySource: {},
											cancelled: true,
										};
									const traced = traceForwardRoot(transport, 'r0', ordinal, discoveryBinding);
									const launch = traced.launchTrace;
									const hit = launch !== undefined && launch.target >= 0;
									const closed = traced.closedRoot;
									let rootWeight = 0;
									if (hit && closed) {
										for (const deposit of closed.deposits) {
											if (deposit.payload.kind === 'rgb-control') {
												rootWeight +=
													Math.abs(deposit.payload.linearRgb[0]) +
													Math.abs(deposit.payload.linearRgb[1]) +
													Math.abs(deposit.payload.linearRgb[2]);
											} else {
												for (const lane of deposit.payload.lanes)
													rootWeight += Math.abs(lane.extensiveWeight);
											}
										}
										if (Number.isFinite(rootWeight) && rootWeight > 0) {
											scoredRoots += 1;
											weightSum += rootWeight;
											weightSquares += rootWeight * rootWeight;
											const casterId = traced.firstCasterOccurrencePath;
											if (casterId !== undefined) {
												observedCasters.add(casterId);
												const group = casterEvidence.get(casterId) ?? {
													scoredRoots: 0,
													weightSum: 0,
													weightSquares: 0,
												};
												group.scoredRoots += 1;
												group.weightSum += rootWeight;
												group.weightSquares += rootWeight * rootWeight;
												casterEvidence.set(casterId, group);
											}
										} else rootWeight = 0;
									}
									records.push({
										wave,
										ordinal,
										rootId: `ws6-discovery:${attemptEpoch}:${phase}:${source.sourceId}:${wave}:${ordinal}`,
										observations: hit
											? [
													{
														quadrantId: `${launch.target}:${launch.face}:${launch.bin}`,
														rankingScalar: 1,
													},
												]
											: [],
										targetBranch: hit,
										target: hit ? launch.target : 0,
										face: hit ? launch.face : 0,
										bin: hit ? launch.bin : 0,
										mixtureWeight: hit ? 1 : 0,
									});
									if ((ordinal + 1) % 512 === 0) await yieldTask();
								}
								const added = collector.addWave(records);
								if (!added.ok) {
									discoveryFailed = true;
									break;
								}
								cumulative += waveRoots;
								const rootEss = weightSquares > 0 ? (weightSum * weightSum) / weightSquares : 0;
								const casterGroupsSatisfied =
									casterEvidence.size > 0 &&
									[...casterEvidence.values()].every((group) => {
										const ess =
											group.weightSquares > 0
												? (group.weightSum * group.weightSum) / group.weightSquares
												: 0;
										return group.scoredRoots >= 64 && ess >= 64 - 1e-9;
									});
								const evidenceSatisfied =
									scoredRoots >= 64 && rootEss >= 64 - 1e-9 && casterGroupsSatisfied;
								if (!productionScale || evidenceSatisfied || cumulative >= maxDiscoveryRoots) {
									if (productionScale && !evidenceSatisfied) {
										labels.add('ws6-discovery-low-evidence');
									}
									break;
								}
								const remaining = maxDiscoveryRoots - cumulative;
								waveRoots = Math.min(cumulative, remaining);
							}
							knownCastersBySource[source.sourceId] = [...observedCasters].sort();
							if (discoveryFailed) break;
						}
						const sealed = discoveryFailed ? null : collector.seal();
						if (sealed?.ok) {
							const provenance = frozenPilotProvenance({
								pilotKind: 'ws6-receiver-discovery',
								pilotMeasurementEpoch: `${snapshotKey}:${attemptEpoch}:${phase}`,
								pilotDesignEpoch: `${attemptEpoch}:${phase}`,
								pilotRandomizationIds: randomizationIds,
								discoveryWaveIntervals: discoveryWaveIntervalsFromDiagnostics(
									sealed.value.diagnostics,
								),
							});
							const frozen = createReceiverLaunchGuide({
								supportKey: targetMesh.partitionGeneration,
								pilotKey: `${targetMesh.partitionGeneration}:${hashKey(randomizationIds.join('|'))}`,
								boxes: discoveryBoxes,
								evidence: sealed.value.evidence,
								provenance,
							});
							if (frozen.ok) {
								discoveryGuideFrozen = true;
								if (
									frozen.value.mode === 'receiver' &&
									frozen.value.boxes.every((box) =>
										box.tables.every((table) => table.mode === 'fitted'),
									)
								) {
									frozenGuide = frozen.value;
									receiverGuideFrozen = true;
								}
							}
						}
					}
				}
				return {
					guide: frozenGuide,
					receiverGuideFrozen,
					discoveryGuideFrozen,
					knownCastersBySource,
					cancelled: false,
				};
			};
			const plannedAttempt = plannedPartition?.discoveryAttempt ?? 0;
			let discoveryState = await freezeDiscoveryGuide(
				activeMesh,
				activeAnalyticGuide,
				`${designEpoch}:a${plannedAttempt}`,
				plannedPartition ? 'discovery-refined' : 'discovery-base',
				plannedAttempt,
			);
			if (discoveryState.cancelled) return failOpen(cancelled());
			let guide: LaunchGuide | null = discoveryState.guide;
			let receiverGuideFrozen = discoveryState.receiverGuideFrozen;
			let discoveryGuideFrozen = discoveryState.discoveryGuideFrozen;

			// Production blind A/B discovery and adaptive receiver partition.
			// Only the allocation preflight changes mesh topology before a plan is
			// frozen; continuation replays that exact ordered split descriptor.
			// A fresh independent validation block can trigger one fresh-design
			// retry with doubled discovery/A/B/validation budgets.
			if (kind === 'allocate' && !plannedPartition) {
				const baseMeshForAdaptive = activeMesh;
				const baseGeometryKeyForAdaptive = geometryKey;
				const baseAnalyticGuide = activeAnalyticGuide;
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
				let finalSelection: ReturnType<typeof selectWs6AdaptivePartition> | null = null;
				let finalAttempt = 0;
				for (let attempt = 0; attempt <= 1; attempt++) {
					const attemptEpoch = `${designEpoch}:a${attempt}`;
					if (attempt > 0) {
						activeMesh = baseMeshForAdaptive;
						geometryKey = baseGeometryKeyForAdaptive;
						receiverAccountedBytes = baseReceiverAccountedBytes;
						({ domain, resolveSurfaceAddress } = buildDomainResolverFor(activeMesh));
						activeAnalyticGuide = makeAnalyticGuide(activeMesh);
						discoveryState = await freezeDiscoveryGuide(
							activeMesh,
							activeAnalyticGuide,
							attemptEpoch,
							'discovery-base',
							attempt,
						);
						if (discoveryState.cancelled) return failOpen(cancelled());
					}
					const attemptDiscovery = discoveryState;
					const activeGuide = attemptDiscovery.guide ?? activeAnalyticGuide;
					const abRoots = WS6_BASE_ROOTS * (attempt === 0 ? 1 : 2);
					const splitEvidenceBySource = new Map<
						string,
						{
							readonly a: Record<string, Ws6CasterEvidence>;
							readonly b: Record<string, Ws6CasterEvidence>;
						}
					>();
					const streams: {
						sourceId: string;
						roots: number;
						a: Ws6ReceiverObservation[];
						b: Ws6ReceiverObservation[];
					}[] = [];
					for (const source of admitted) {
						const streamA: Ws6ReceiverObservation[] = [];
						const streamB: Ws6ReceiverObservation[] = [];
						const sourceSplit: {
							a: Record<string, Ws6CasterEvidence>;
							b: Record<string, Ws6CasterEvidence>;
						} = { a: {}, b: {} };
						for (const side of ['a', 'b'] as const) {
							const abRecipe = deriveForwardProducerRecipe({
								source,
								aperture,
								scene,
								shading,
								resolveSurfaceAddress,
								...(activeGuide ? { launchGuide: activeGuide } : {}),
								...(job.sources.fog?.length ? { fog: job.sources.fog } : {}),
								...(rectEmitters.length ? { rectEmitters } : {}),
								spectral: { mode: 'rgb-control' },
								limits,
							});
							const abRole = side === 'a' ? 'split-a' : 'split-b';
							const abIdentity = allocatePilotPlanIdentity({
								source,
								role: abRole,
								designAttempt: attempt,
								wave: side === 'a' ? 0 : 1,
								replicates: 1,
								recipe: abRecipe,
								phase: 'discovery-ab',
							});
							const abPlan = planPilotForSource(
								snapshotKey,
								source,
								abRecipe,
								{ replicates: 1, rootsPerReplicate: abRoots },
								`${attemptEpoch}:discovery-ab:${side.toUpperCase()}`,
								abRole,
								activeGuide ?? undefined,
								abIdentity,
							);
							recordPilotPlan(abPlan, abRole);
							const transport = makeTransport(source, abPlan, activeGuide ?? undefined);
							const abBinding = validateForwardProducerBinding(transport, 'r0', 0, abRoots);
							if (!abBinding.ok)
								throw new Error(
									`Producer binding refused (${abBinding.reason}): ${abBinding.message}`,
								);
							const target = side === 'a' ? streamA : streamB;
							const splitGroups = new Map<string, Ws6CasterGroupAccumulator>();
							for (let ordinal = 0; ordinal < abRoots; ordinal++) {
								if (halted()) return failOpen(cancelled());
								const traced = traceForwardRoot(transport, 'r0', ordinal, abBinding);
								const closed = traced.closedRoot;
								const casterId = traced.firstCasterOccurrencePath ?? 'unknown';
								let rootTotal = 0;
								if (closed) {
									const rootId = `${source.sourceId}:a${attempt}:${side}:${ordinal}`;
									for (const deposit of closed.deposits) {
										if (deposit.address.chart.kind !== 's1-chart') continue;
										let scalar = 0;
										if (deposit.payload.kind === 'rgb-control') {
											scalar =
												Math.abs(deposit.payload.linearRgb[0]) +
												Math.abs(deposit.payload.linearRgb[1]) +
												Math.abs(deposit.payload.linearRgb[2]);
										} else {
											for (const lane of deposit.payload.lanes)
												scalar += Math.abs(lane.extensiveWeight);
										}
										if (!(Number.isFinite(scalar) && scalar > 0)) continue;
										rootTotal += scalar;
										target.push({
											cellId: deposit.leafId,
											pointChart: [deposit.address.chart.u, deposit.address.chart.v],
											weight: scalar,
											rootId,
											casterId,
										});
									}
								}
								if (Number.isFinite(rootTotal) && rootTotal > 0) {
									const group = splitGroups.get(casterId) ?? {
										scoredRoots: 0,
										weightSum: 0,
										weightSquares: 0,
									};
									group.scoredRoots += 1;
									group.weightSum += rootTotal;
									group.weightSquares += rootTotal * rootTotal;
									splitGroups.set(casterId, group);
								}
								if ((ordinal + 1) % 512 === 0) await yieldTask();
							}
							sourceSplit[side] = finalizeWs6CasterEvidence(splitGroups);
						}
						splitEvidenceBySource.set(source.sourceId, sourceSplit);
						streams.push({ sourceId: source.sourceId, roots: abRoots, a: streamA, b: streamB });
					}
					const selection = selectWs6AdaptivePartition({
						mesh: activeMesh,
						streams,
						maxLiveCells: budget.maxLeaves,
						...(adaptiveFreeBytes !== null ? { maxBytes: adaptiveFreeBytes } : {}),
						...(priorAdaptiveHistory ? { priorRefinement: priorAdaptiveHistory } : {}),
					});
					if (!selection.ok)
						return failOpen(refuse('withheld', 'ws6-adaptive-selection-failed', selection.message));
					if (selection.refined) {
						activeMesh = selection.mesh;
						({ domain, resolveSurfaceAddress } = buildDomainResolverFor(activeMesh));
						activeAnalyticGuide = makeAnalyticGuide(activeMesh);
						discoveryState = await freezeDiscoveryGuide(
							activeMesh,
							activeAnalyticGuide,
							attemptEpoch,
							'discovery-refined',
							attempt,
						);
						if (discoveryState.cancelled) return failOpen(cancelled());
					} else {
						activeMesh = baseMeshForAdaptive;
						({ domain, resolveSurfaceAddress } = buildDomainResolverFor(activeMesh));
						activeAnalyticGuide = baseAnalyticGuide;
						discoveryState = attemptDiscovery;
					}
					// Fresh independent validation block (R8). Its two independent
					// replicate halves probe the selected mesh for unresolved strong
					// votes without ever entering the production estimate.
					const validationRoots = WS6_BASE_ROOTS * (attempt === 0 ? 1 : 2);
					const validationReplicates = WS6_REPLICATE_COUNT;
					const validationPerReplicate = validationRoots / validationReplicates;
					const candidateGuide = discoveryState.guide ?? activeAnalyticGuide;
					const validationStreams: {
						sourceId: string;
						roots: number;
						a: Ws6ReceiverObservation[];
						b: Ws6ReceiverObservation[];
						knownCasters: readonly string[];
						splitCasterEvidence: {
							readonly a: Record<string, Ws6CasterEvidence>;
							readonly b: Record<string, Ws6CasterEvidence>;
						};
					}[] = [];
					for (const source of admitted) {
						const halfA: Ws6ReceiverObservation[] = [];
						const halfB: Ws6ReceiverObservation[] = [];
						const validationRecipe = deriveForwardProducerRecipe({
							source,
							aperture,
							scene,
							shading,
							resolveSurfaceAddress,
							...(candidateGuide ? { launchGuide: candidateGuide } : {}),
							...(job.sources.fog?.length ? { fog: job.sources.fog } : {}),
							...(rectEmitters.length ? { rectEmitters } : {}),
							spectral: { mode: 'rgb-control' },
							limits,
						});
						const validationIdentity = allocatePilotPlanIdentity({
							source,
							role: 'validation',
							designAttempt: attempt,
							wave: 0,
							replicates: validationReplicates,
							recipe: validationRecipe,
							phase: 'validation',
						});
						const validationPlan = planPilotForSource(
							snapshotKey,
							source,
							validationRecipe,
							{ replicates: validationReplicates, rootsPerReplicate: validationPerReplicate },
							`${attemptEpoch}:validation`,
							'validation',
							candidateGuide ?? undefined,
							validationIdentity,
						);
						recordPilotPlan(validationPlan, 'validation');
						const transport = makeTransport(source, validationPlan, candidateGuide ?? undefined);
						for (let replicate = 0; replicate < validationReplicates; replicate++) {
							const replicateId = `r${replicate}`;
							const binding = validateForwardProducerBinding(
								transport,
								replicateId,
								0,
								validationPerReplicate,
							);
							if (!binding.ok)
								throw new Error(`Producer binding refused (${binding.reason}): ${binding.message}`);
							const target = replicate % 2 === 0 ? halfA : halfB;
							for (let ordinal = 0; ordinal < validationPerReplicate; ordinal++) {
								if (halted()) return failOpen(cancelled());
								const traced = traceForwardRoot(transport, replicateId, ordinal, binding);
								const closed = traced.closedRoot;
								const casterId = traced.firstCasterOccurrencePath ?? 'unknown';
								if (closed) {
									const rootId = `${source.sourceId}:a${attempt}:v:${replicate}:${ordinal}`;
									for (const deposit of closed.deposits) {
										if (deposit.address.chart.kind !== 's1-chart') continue;
										let scalar = 0;
										let lumaWeight = 0;
										if (deposit.payload.kind === 'rgb-control') {
											const a0 = Math.abs(deposit.payload.linearRgb[0]);
											const a1 = Math.abs(deposit.payload.linearRgb[1]);
											const a2 = Math.abs(deposit.payload.linearRgb[2]);
											scalar = a0 + a1 + a2;
											lumaWeight = LUMA[0] * a0 + LUMA[1] * a1 + LUMA[2] * a2;
										} else {
											for (const lane of deposit.payload.lanes) {
												const weight = Math.abs(lane.extensiveWeight);
												scalar += weight;
												lumaWeight += weight;
											}
										}
										if (!(Number.isFinite(scalar) && scalar > 0)) continue;
										target.push({
											cellId: deposit.leafId,
											pointChart: [deposit.address.chart.u, deposit.address.chart.v],
											weight: scalar,
											...(Number.isFinite(lumaWeight) && lumaWeight > 0 ? { lumaWeight } : {}),
											rootId,
											casterId,
										});
									}
								}
								if ((ordinal + 1) % 512 === 0) await yieldTask();
							}
						}
						validationStreams.push({
							sourceId: source.sourceId,
							roots: validationRoots / 2,
							a: halfA,
							b: halfB,
							knownCasters: discoveryState.knownCastersBySource[source.sourceId] ?? [],
							splitCasterEvidence: splitEvidenceBySource.get(source.sourceId) ?? { a: {}, b: {} },
						});
					}
					const validation = evaluateWs6ValidationBlock({
						mesh: activeMesh,
						streams: validationStreams,
						maxLiveCells: budget.maxLeaves,
					});
					if (!validation.ok)
						return failOpen(
							refuse('withheld', 'ws6-adaptive-validation-failed', validation.message),
						);
					if (validation.requiresRetry && attempt === 0) {
						labels.add('ws6-adaptive-retry');
						continue;
					}
					const validationVariance = summarizeWs6ValidationBlockVariance(validationStreams);
					if (validationVariance.ok) {
						const bySource: Record<string, number> = {};
						for (const [sourceId, summary] of Object.entries(validationVariance.bySource)) {
							if (summary.observedRoots > 0) bySource[sourceId] = summary.variance;
						}
						validationChartVarianceBySource = bySource;
					}
					const regionVariance = summarizeWs6ValidationRegionVariance({
						mesh: activeMesh,
						streams: validationStreams,
						votes: selection.votes,
						leafPatchKeys: activeLeafPatchKeys,
					});
					if (regionVariance.ok) {
						validationRegionSummaries = regionVariance.regions;
						validationLeafVariancesBySource = regionVariance.leafVariancesBySource;
					}
					for (const label of validation.labels) labels.add(label);
					if (!validation.requiresRetry) labels.add('ws6-adaptive-validated');
					if (validation.requiresRetry) {
						labels.add('ws6-adaptive-limited');
						labels.add('ws6-adaptive-retry-exhausted');
					}
					if (attempt > 0) labels.add('ws6-adaptive-retried');
					finalSelection = selection;
					finalAttempt = attempt;
					guide = discoveryState.guide;
					receiverGuideFrozen = discoveryState.receiverGuideFrozen;
					discoveryGuideFrozen = discoveryState.discoveryGuideFrozen;
					break;
				}
				if (!finalSelection)
					return failOpen(refuse('withheld', 'ws6-adaptive-validation-failed', 'no selection'));
				geometryCache.setAdaptiveHistory({
					splitRounds: finalSelection.splitRounds,
					weakBits: finalSelection.weakBits,
				});
				for (const label of finalSelection.labels) labels.add(label);
				if (finalSelection.refined) {
					const previousMesh = baseMeshForAdaptive;
					activeMesh = finalSelection.mesh;
					adaptiveRefinement = {
						baseCellSizeM: cellSizeM ?? budget.cellSizeM,
						splitRounds: finalSelection.splitRounds,
						partitionGeneration: activeMesh.partitionGeneration,
						...(finalAttempt > 0 ? { discoveryAttempt: finalAttempt } : {}),
					};
					geometryKey = encodeCanonicalTuple([
						'g4-ws6-adaptive-geometry/v1',
						baseGeometryKey,
						adaptiveRefinement.splitRounds,
						adaptiveRefinement.partitionGeneration,
					]);
					receiverAccountedBytes =
						baseReceiverAccountedBytes +
						Math.max(0, activeMesh.estimatedBytes - previousMesh.estimatedBytes);
					({ domain, resolveSurfaceAddress } = buildDomainResolverFor(activeMesh));
					activeAnalyticGuide = makeAnalyticGuide(activeMesh);
					if (relightStore) {
						relightContext = buildRelightTransportContext({
							epochKey: key,
							geometryKey: requestedGeometryKey,
							partitionRefinement: adaptiveRefinement,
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
					}
					if (timelineLease && sharedCapacity) {
						const refinedLeaves = activeMesh.cells.filter((cell) => cell.isLeaf);
						const incremental = Math.max(0, receiverAccountedBytes - geometryCache.chargedBytes());
						const refinedDomainCount = new Set(refinedLeaves.map((cell) => cell.domainKey)).size;
						const refinedStore = relightMode
							? 0
							: rawStoreMomentBytes(
									refinedLeaves.length,
									refinedDomainCount,
									kind === 'allocate' ? 1 : budget.replicates,
									admitted.length,
								);
						const refinedCg =
							relightMode || kind === 'allocate' ? 0 : 11 * refinedLeaves.length * 8;
						const refinedField =
							relightMode || kind === 'allocate' ? 0 : refinedLeaves.length * 3 * 8 * 2;
						const refinedPeak = relightMode
							? incremental + refinedField
							: kind === 'allocate'
								? incremental + refinedStore
								: incremental + refinedStore + refinedCg + refinedField;
						const refinedPhases: CapacityTimelinePhase[] = relightMode
							? [
									{ name: 'relight', bytes: { gpu: 0, cpu: incremental + refinedField } },
									{ name: 'rhs', bytes: { gpu: 0, cpu: incremental + refinedField } },
									{ name: 'coupled-d1', bytes: { gpu: 0, cpu: incremental + refinedField } },
									{ name: 'atomic-swap', bytes: { gpu: 0, cpu: (incremental + refinedField) * 2 } },
								]
							: kind === 'allocate'
								? [{ name: 'forward', bytes: { gpu: 0, cpu: incremental + refinedStore } }]
								: [
										{ name: 'forward', bytes: { gpu: 0, cpu: incremental + refinedStore } },
										{ name: 'reconstruction', bytes: { gpu: 0, cpu: refinedPeak } },
										{ name: 'rhs', bytes: { gpu: 0, cpu: incremental + refinedField } },
										{ name: 'coupled-d1', bytes: { gpu: 0, cpu: incremental + refinedField } },
										{
											name: 'atomic-swap',
											bytes: { gpu: 0, cpu: (incremental + refinedField) * 2 },
										},
									];
						if (
							!timelineLease.trueUp({ gpu: 0, cpu: refinedPeak }, { phaseTable: refinedPhases })
						) {
							labels.add('capacity-admission-refused');
							return failOpen(refuse('withheld', 'capacity-admission-refused'));
						}
					}
				}
			}
			let guideApplied = false;
			const guideForSource = (
				source: ForwardTransportContext['source'],
			): LaunchGuide | undefined => {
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
				if (discoveryGuideFrozen) labels.add('ws6-launch-guide-discovery');
				if (receiverGuideFrozen) labels.add('ws6-launch-guide-receiver');
			} else labels.add('ws6-launch-guide-unavailable');
			const budgetRootsPerSource = budget.replicates * budget.rootsPerReplicate;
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
			const runValidationPilot = async (): Promise<
				| { readonly report: CausticAllocationReport }
				| { readonly outcome: CausticContinuationRefusal }
			> => {
				const pilotRoots = Math.min(budget.rootsPerReplicate, 32);
				const pilotReplicates = 1;
				const validationWork: Record<string, number> = Object.fromEntries(
					admitted.map((source) => [source.sourceId, 1]),
				);
				let allocationFailureReason: string | null = null;
				let pilotReport: CausticAllocationReport | null = null;
				let pilotStore: RawMeasureStore | null = null;
				try {
					if (pilotRoots < 2) allocationFailureReason = 'pilot-too-few-roots';
					else {
						const pilotBudget = { replicates: pilotReplicates, rootsPerReplicate: pilotRoots };
						const pilotEpoch = `${designEpoch}:pilot`;
						const allocationAttempt =
							adaptiveRefinement?.discoveryAttempt ?? plannedPartition?.discoveryAttempt ?? 0;
						const pilotPlans = recipes.map(({ source, recipe, launchGuide }) => {
							const pilotIdentity = allocatePilotPlanIdentity({
								source,
								role: 'validation',
								designAttempt: allocationAttempt,
								wave: 0,
								replicates: pilotReplicates,
								recipe,
								phase: 'allocation-pilot',
							});
							const pilotPlan = planForSource(
								snapshotKey,
								source,
								recipe,
								pilotBudget,
								pilotEpoch,
								launchGuide,
								pilotIdentity,
							);
							recordPilotPlan(pilotPlan, 'validation');
							return pilotPlan;
						});
						pilotStore = createRawMeasureStore({
							domain,
							ownership: ownership!,
							basisLayout: CAUSTIC_BASIS,
							plans: pilotPlans,
							orderedPrefix: true,
							replayOrderedBlock,
						});
						for (let ci = 0; ci < recipes.length && !allocationFailureReason; ci++) {
							const { source, launchGuide } = recipes[ci]!;
							const transport = makeTransport!(source, pilotPlans[ci]!, launchGuide);
							for (let first = 0; first < pilotRoots; ) {
								if (halted()) return { outcome: cancelled() };
								const count = Math.min(ORDERED_PREFIX_BLOCK_SIZE, pilotRoots - first);
								sliceClock.beginUnit('forward-pilot');
								const bounds = computeForwardRangeMemoryBoundsForStore({
									store: pilotStore,
									transport,
									replicateId: 'r0',
									count,
								});
								const exec = executeForwardRange({
									transport,
									ownership: ownership!,
									store: pilotStore,
									snapshot,
									replicateId: 'r0',
									firstOrdinal: first,
									count,
									attemptId: `${input.id}:pilot:${source.sourceId}:${first}`,
									memory: {
										stagingCpuBytes: bounds.minStagingCpuBytes,
										retainedCpuBytes: bounds.minRetainedCpuBytes,
										ceilings,
										headroomBytes: 0,
										sharedHeadroomOwner: 'g4-ledger',
									},
									shouldCancel: () => halted(),
								});
								sliceClock.endUnit();
								if (exec.status === 'cancelled') return { outcome: cancelled() };
								if (exec.status !== 'committed') {
									allocationFailureReason = `pilot-${exec.status}`;
									break;
								}
								validationWork[source.sourceId] =
									validationWork[source.sourceId]! +
									exec.stats.queries +
									exec.stats.triangles +
									(launchGuide?.boxes.length ?? 0) * count;
								first += count;
								await yieldTask();
							}
						}
						if (!allocationFailureReason && pilotStore) {
							const means: Record<string, number[]> = {};
							const covariances: Record<string, number[][]> = {};
							const leafFluxVariancesBySource: Record<string, Record<string, number>> = {};
							const peakLeafBySource: Record<
								string,
								{ leafId: string; meanDensity: number; varianceDensity: number }
							> = {};
							for (const source of admitted) {
								means[source.sourceId] = [0, 0, 0];
								covariances[source.sourceId] = [
									[0, 0, 0],
									[0, 0, 0],
									[0, 0, 0],
								];
								leafFluxVariancesBySource[source.sourceId] = {};
								peakLeafBySource[source.sourceId] = {
									leafId: 'unobserved',
									meanDensity: 0,
									varianceDensity: 0,
								};
							}
							const gains = Object.fromEntries(admitted.map((s) => [s.sourceId, 1]));
							let covarianceOk = true;
							let validationVarianceUsed = false;
							const regionPilotMeans = new Map<string, Map<string, [number, number, number]>>();
							const regionPilotCovariances = new Map<string, Map<string, number[][]>>();
							const regionPilotPeaks = new Map<
								string,
								Map<string, { meanDensity: number; varianceDensity: number }>
							>();
							const domainRegionWeights = new Map<
								string,
								readonly { readonly regionId: string; readonly fraction: number }[]
							>();
							if (validationRegionSummaries.length > 0) {
								const leafRegionIds = new Map<string, string[]>();
								for (const region of validationRegionSummaries)
									for (const leafId of region.leafIds) {
										const list = leafRegionIds.get(leafId) ?? [];
										list.push(region.regionId);
										leafRegionIds.set(leafId, list);
									}
								const cellsByDomain = new Map<string, ReceiverCell[]>();
								for (const cell of activeMesh.cells.filter((entry) => entry.isLeaf)) {
									const list = cellsByDomain.get(cell.domainKey) ?? [];
									list.push(cell);
									cellsByDomain.set(cell.domainKey, list);
								}
								for (const [domainKey, cells] of cellsByDomain) {
									const totalArea = cells.reduce(
										(sum, cell) => sum + Math.max(0, cell.coveredAreaM2),
										0,
									);
									if (!(totalArea > 0)) continue;
									const areaByRegion = new Map<string, number>();
									for (const cell of cells) {
										for (const regionId of leafRegionIds.get(cell.cellId) ?? [])
											areaByRegion.set(
												regionId,
												(areaByRegion.get(regionId) ?? 0) + Math.max(0, cell.coveredAreaM2),
											);
									}
									const entries = [...areaByRegion.entries()]
										.map(([regionId, area]) => ({ regionId, fraction: area / totalArea }))
										.filter((entry) => entry.fraction > 0)
										.sort((a, b) =>
											a.regionId < b.regionId ? -1 : a.regionId > b.regionId ? 1 : 0,
										);
									if (entries.length > 0) domainRegionWeights.set(domainKey, entries);
								}
							}
							for (const domainKey of domain.listDomainKeys()) {
								const integral = pilotStore.readDomainIntegral({
									domainKey,
									expectedPartitionGeneration: activeMesh.partitionGeneration,
									functional: { kind: 'basis-channels' },
									sourceFilter: null,
									gains,
								});
								if (integral.status !== 'measured' && integral.status !== 'provisional') {
									allocationFailureReason = `pilot-integral-${integral.status}`;
									break;
								}
								const domainRegions = domainRegionWeights.get(domainKey) ?? [];
								for (const contribution of integral.sourceContributions) {
									const mean = means[contribution.sourceId];
									if (!mean) continue;
									for (let c = 0; c < 3; c++)
										mean[c] = mean[c]! + (contribution.integratedFluxBase[c] ?? 0);
									for (const sample of domainRegions) {
										let bySource = regionPilotMeans.get(sample.regionId);
										if (!bySource) {
											bySource = new Map();
											regionPilotMeans.set(sample.regionId, bySource);
										}
										let regionMean = bySource.get(contribution.sourceId);
										if (!regionMean) {
											regionMean = [0, 0, 0];
											bySource.set(contribution.sourceId, regionMean);
										}
										for (let c = 0; c < 3; c++)
											regionMean[c] =
												regionMean[c]! +
												sample.fraction * (contribution.integratedFluxBase[c] ?? 0);
									}
									const domainMeanLuma =
										LUMA[0] * (contribution.integratedFluxBase[0] ?? 0) +
										LUMA[1] * (contribution.integratedFluxBase[1] ?? 0) +
										LUMA[2] * (contribution.integratedFluxBase[2] ?? 0);
									if (contribution.integratedCovarianceBase.ok) {
										const matrix = contribution.integratedCovarianceBase.fullMatrix;
										const sum = covariances[contribution.sourceId]!;
										for (let i = 0; i < 3; i++)
											for (let j = 0; j < 3; j++) sum[i]![j] = sum[i]![j]! + (matrix[i]?.[j] ?? 0);
										for (const sample of domainRegions) {
											let bySource = regionPilotCovariances.get(sample.regionId);
											if (!bySource) {
												bySource = new Map();
												regionPilotCovariances.set(sample.regionId, bySource);
											}
											let regionCov = bySource.get(contribution.sourceId);
											if (!regionCov) {
												regionCov = [
													[0, 0, 0],
													[0, 0, 0],
													[0, 0, 0],
												];
												bySource.set(contribution.sourceId, regionCov);
											}
											const weight = sample.fraction * sample.fraction;
											for (let i = 0; i < 3; i++)
												for (let j = 0; j < 3; j++)
													regionCov[i]![j] = regionCov[i]![j]! + weight * (matrix[i]?.[j] ?? 0);
										}
										let domainVariance = 0;
										for (let i = 0; i < 3; i++)
											for (let j = 0; j < 3; j++)
												domainVariance += LUMA[i]! * LUMA[j]! * (matrix[i]?.[j] ?? 0);
										domainVariance = Math.max(0, domainVariance * pilotRoots);
										leafFluxVariancesBySource[contribution.sourceId]![domainKey] = domainVariance;
										const area = Math.max(1e-12, integral.totalCoveredAreaM2);
										const densityMean = Math.abs(domainMeanLuma) / area;
										const densityVar = domainVariance / (area * area);
										const previousPeak = peakLeafBySource[contribution.sourceId]!;
										if (densityMean > previousPeak.meanDensity)
											peakLeafBySource[contribution.sourceId] = {
												leafId: domainKey,
												meanDensity: densityMean,
												varianceDensity: densityVar,
											};
										for (const sample of domainRegions) {
											if (sample.fraction < 0.5) continue;
											let bySource = regionPilotPeaks.get(sample.regionId);
											if (!bySource) {
												bySource = new Map();
												regionPilotPeaks.set(sample.regionId, bySource);
											}
											const previous = bySource.get(contribution.sourceId);
											if (!previous || densityMean > previous.meanDensity)
												bySource.set(contribution.sourceId, {
													meanDensity: densityMean,
													varianceDensity: densityVar,
												});
										}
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
									const validationVariance = validationChartVarianceBySource[source.sourceId];
									if (validationVariance !== undefined) {
										variance = validationVariance;
										validationVarianceUsed = true;
									}
									vBySource[source.sourceId] = variance;
								}
								if (validationVarianceUsed) labels.add('ws6-validation-variance');
								if (!allocationFailureReason) {
									const proxyFor = (mean: number, variance: number): readonly number[] => {
										const values = new Array<number>(pilotRoots).fill(mean);
										if (pilotRoots >= 2) {
											const delta = Math.sqrt((Math.max(0, variance) * (pilotRoots - 1)) / 2);
											values[0] = mean + delta;
											values[1] = mean - delta;
										}
										return values;
									};
									const pilotRootValuesBySource: Record<string, readonly number[]> = {};
									const pilotFluxBySource: Record<string, number> = {};
									const peakLeafRootDensitiesBySource: Record<string, readonly number[]> = {};
									let pilotPeakDensity = 0;
									for (const source of admitted) {
										const mean = means[source.sourceId]!;
										const lumaMean = LUMA[0] * mean[0]! + LUMA[1] * mean[1]! + LUMA[2] * mean[2]!;
										const variance = vBySource[source.sourceId]!;
										pilotRootValuesBySource[source.sourceId] = proxyFor(
											Math.abs(lumaMean),
											variance,
										);
										pilotFluxBySource[source.sourceId] = Math.abs(lumaMean);
										const peak = peakLeafBySource[source.sourceId]!;
										pilotPeakDensity += peak.meanDensity;
										peakLeafRootDensitiesBySource[source.sourceId] = proxyFor(
											peak.meanDensity,
											peak.varianceDensity,
										);
									}
									const sparseScreen = applyWs6SparseScreen(
										admitted.map((source) => [...pilotRootValuesBySource[source.sourceId]!]),
									);
									if (sparseScreen.ok && sparseScreen.sparse) labels.add('ws6-sparse-pilot-view');
									const gains = Object.fromEntries(admitted.map((s) => [s.sourceId, 1]));
									const fluxObjective = createWs6FluxObjective({
										objectiveId: 'ws6-chart-flux',
										regionId: activeMesh.partitionGeneration,
										regionKind: 'chart-component',
										pilotRootValuesBySource,
										gainsBySource: gains,
										chartAbsoluteFlux: pilotAbsolute,
										potentiallyLit: true,
									});
									const shapeObjective = createWs6IntegratedShapeObjective({
										objectiveId: 'ws6-chart-integrated-shape',
										regionId: activeMesh.partitionGeneration,
										regionKind: 'chart-component',
										leafFluxVariancesBySource,
										pilotFluxBySource,
										pilotAbsoluteFluxBySource: pilotFluxBySource,
										gainsBySource: gains,
										chartAbsoluteFlux: pilotAbsolute,
										potentiallyLit: true,
									});
									const peakObjective = createWs6PeakObjective({
										objectiveId: 'ws6-chart-peak',
										regionId: activeMesh.partitionGeneration,
										regionKind: 'chart-component',
										peakLeafRootDensitiesBySource,
										gainsBySource: gains,
										pilotPeakDensity,
										chartPeakDensity: pilotPeakDensity,
									});
									const extraObjectives: Ws6AllocationObjective[] = [];
									let regionValidationVarianceUsed = false;
									for (const region of validationRegionSummaries) {
										const regionRootValuesBySource: Record<string, readonly number[]> = {};
										const regionFluxBySource: Record<string, number> = {};
										const regionLeafVariances: Record<string, Record<string, number>> = {};
										for (const source of admitted) {
											const sourceId = source.sourceId;
											const meanVec = regionPilotMeans.get(region.regionId)?.get(sourceId) ?? [
												0, 0, 0,
											];
											const lumaMean =
												LUMA[0] * meanVec[0]! + LUMA[1] * meanVec[1]! + LUMA[2] * meanVec[2]!;
											const meanAbs = Math.abs(lumaMean);
											let variance = 0;
											const validationSummary = region.bySource[sourceId];
											if (validationSummary && validationSummary.observedRoots > 0) {
												variance = validationSummary.variance;
												regionValidationVarianceUsed = true;
											} else {
												const cov = regionPilotCovariances.get(region.regionId)?.get(sourceId);
												if (cov) {
													let pilotVariance = 0;
													for (let i = 0; i < 3; i++)
														for (let j = 0; j < 3; j++)
															pilotVariance += LUMA[i]! * LUMA[j]! * (cov[i]?.[j] ?? 0);
													variance = Math.max(0, pilotVariance * pilotRoots);
												}
											}
											regionFluxBySource[sourceId] = meanAbs;
											regionRootValuesBySource[sourceId] = proxyFor(meanAbs, variance);
											const leafMap: Record<string, number> = {};
											const sourceLeafVariances = validationLeafVariancesBySource[sourceId] ?? {};
											for (const leafId of region.leafIds)
												leafMap[leafId] = Math.max(0, sourceLeafVariances[leafId] ?? 0);
											regionLeafVariances[sourceId] = leafMap;
										}
										const regionFlux = createWs6FluxObjective({
											objectiveId: `ws6-region-flux:${region.regionId}`,
											regionId: region.regionId,
											regionKind: region.regionKind,
											pilotRootValuesBySource: regionRootValuesBySource,
											gainsBySource: gains,
											chartAbsoluteFlux: pilotAbsolute,
											potentiallyLit: true,
											local: true,
										});
										if (!regionFlux.ok) {
											allocationFailureReason = `objective-region-${regionFlux.reason}`;
											break;
										}
										extraObjectives.push(regionFlux.objective);
										if (region.regionKind === 'voted-interior') {
											const regionShape = createWs6IntegratedShapeObjective({
												objectiveId: `ws6-voted-interior-shape:${region.regionId}`,
												regionId: region.regionId,
												regionKind: 'voted-interior',
												leafFluxVariancesBySource: regionLeafVariances,
												pilotFluxBySource: regionFluxBySource,
												pilotAbsoluteFluxBySource: regionFluxBySource,
												gainsBySource: gains,
												chartAbsoluteFlux: pilotAbsolute,
												potentiallyLit: true,
												local: true,
											});
											if (!regionShape.ok) {
												allocationFailureReason = `objective-region-${regionShape.reason}`;
												break;
											}
											extraObjectives.push(regionShape.objective);
											const regionPeakBySource: Record<string, readonly number[]> = {};
											let regionPilotPeakDensity = 0;
											for (const source of admitted) {
												const peak = regionPilotPeaks
													.get(region.regionId)
													?.get(source.sourceId) ?? {
													meanDensity: 0,
													varianceDensity: 0,
												};
												regionPilotPeakDensity += peak.meanDensity;
												regionPeakBySource[source.sourceId] = proxyFor(
													peak.meanDensity,
													peak.varianceDensity,
												);
											}
											const regionPeak = createWs6PeakObjective({
												objectiveId: `ws6-voted-interior-peak:${region.regionId}`,
												regionId: region.regionId,
												regionKind: 'voted-interior',
												peakLeafRootDensitiesBySource: regionPeakBySource,
												gainsBySource: gains,
												pilotPeakDensity: regionPilotPeakDensity,
												chartPeakDensity: pilotPeakDensity,
												potentiallyLit: true,
												local: true,
											});
											if (!regionPeak.ok) {
												allocationFailureReason = `objective-region-${regionPeak.reason}`;
												break;
											}
											extraObjectives.push(regionPeak.objective);
										}
									}
									if (regionValidationVarianceUsed) labels.add('ws6-validation-region-variance');
									const objectiveFailure = allocationFailureReason
										? null
										: !fluxObjective.ok
											? fluxObjective.reason
											: !shapeObjective.ok
												? shapeObjective.reason
												: !peakObjective.ok
													? peakObjective.reason
													: null;
									if (objectiveFailure) allocationFailureReason = `objective-${objectiveFailure}`;
									else if (
										!allocationFailureReason &&
										fluxObjective.ok &&
										shapeObjective.ok &&
										peakObjective.ok
									) {
										const allocated = allocateWs6Targets({
											sources: admitted.map((source) => ({
												sourceId: source.sourceId,
												validationWork: validationWork[source.sourceId]!,
											})),
											objectives: [
												fluxObjective.objective,
												shapeObjective.objective,
												peakObjective.objective,
												...extraObjectives,
											],
											replicateCount: budget.replicates,
										});
										if (!allocated.ok) allocationFailureReason = `allocation-${allocated.reason}`;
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
												pilotReport = {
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
											}
										}
									}
								}
							}
						}
					}
				} finally {
					if (pilotStore && !pilotStore.isReleased()) pilotStore.release();
				}
				if (!pilotReport) {
					pilotReport = {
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
				}
				return { report: pilotReport };
			};
			if (kind === 'direct') {
				const firstLight512 =
					budget.replicates === WS6_REPLICATE_COUNT && budget.rootsPerReplicate === 512;
				if (firstLight512) {
					labels.add('ws6-first-light');
				} else {
					const pilot = await runValidationPilot();
					if ('outcome' in pilot) return failOpen(pilot.outcome);
					if (pilot.report.status !== 'allocated')
						return failOpen(
							refuse(
								'withheld',
								'ws6-allocation-refused',
								pilot.report.reason ?? 'allocation-unavailable',
							),
						);
					allocationReport = pilot.report;
					labels.add('ws6-allocation');
					if (pilot.report.budgetCapped) labels.add('ws6-allocation-capped');
				}
			} else if (kind === 'allocate') {
				const pilot = await runValidationPilot();
				if ('outcome' in pilot) return failOpen(pilot.outcome);
				const pilotReport = pilot.report;
				if (pilotReport.status !== 'allocated')
					return failOpen(
						refuse(
							'withheld',
							'ws6-allocation-refused',
							pilotReport.reason ?? 'allocation-unavailable',
						),
					);
				const budgetCap = budget.replicates * budget.rootsPerReplicate;
				const planSources: {
					readonly sourceId: string;
					readonly targetRoots: number;
					readonly exponent: number;
					readonly sparse: boolean;
					readonly unresolvedFlags: readonly string[];
				}[] = [];
				let cappedAny = pilotReport.budgetCapped;
				for (const source of pilotReport.sources) {
					let target = 0;
					let exponent = -1;
					for (let e = 0; e <= 9; e++) {
						const candidate = WS6_BASE_ROOTS * 2 ** e;
						if (
							candidate <= source.allocatedRoots &&
							candidate <= budgetCap &&
							candidate <= WS6_TARGET_CAP_ROOTS
						) {
							target = candidate;
							exponent = e;
						}
					}
					if (exponent < 0)
						return failOpen(
							refuse(
								'withheld',
								'ws6-allocation-below-canonical-base',
								`source ${source.sourceId} allocated ${source.allocatedRoots} roots; canonical base requires ${WS6_BASE_ROOTS}`,
							),
						);
					if (target < source.allocatedRoots) cappedAny = true;
					planSources.push({
						sourceId: source.sourceId,
						targetRoots: target,
						exponent,
						sparse: source.sparse,
						unresolvedFlags: source.unresolvedFlags,
					});
				}
				const created = createWs6ProductionPlan({
					sources: planSources,
					replicateCount: WS6_REPLICATE_COUNT,
					unresolvedFlags: pilotReport.unresolvedFlags,
					...(adaptiveRefinement ? { partitionRefinement: adaptiveRefinement } : {}),
				});
				if (!created.ok)
					return failOpen(refuse('withheld', 'ws6-allocation-invalid-plan', created.message));
				const allocatedPlan = created.plan;
				const planSourceById = new Map(
					allocatedPlan.sources.map((source) => [source.sourceId, source] as const),
				);
				const sourceReports: CausticAllocationSourceReport[] = pilotReport.sources
					.map((source) => {
						const planned = planSourceById.get(source.sourceId)!;
						const budgetCapped = planned.targetRoots < source.allocatedRoots || source.budgetCapped;
						if (budgetCapped) cappedAny = true;
						return {
							...source,
							actualRootsPerReplicate: planned.targetPerReplicate,
							budgetCapped,
						};
					})
					.sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));
				allocationReport = {
					...pilotReport,
					planKey: allocatedPlan.planKey,
					sources: sourceReports,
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
				basisLayout: CAUSTIC_BASIS,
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
				const exec = executeForwardRange({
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
				});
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
				const reconstructed = buildWs6ReconstructedField({
					mesh: activeMesh,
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
				);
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
				basisKey: basisLayoutKey(CAUSTIC_BASIS),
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

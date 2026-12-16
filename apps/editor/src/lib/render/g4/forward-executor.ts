/**
 * G4 Stage 2a · Deterministic root-range executor, conservative allocation
 * bounds, exception-safe ownership retirement, exclusive-flow attribution
 * and fail-closed global source-mixture control (A3, C11, I1).
 */
import type { AllocationCeilings, AllocationPlan } from './allocation';
import { freezeContract } from './contract';
import {
	DEFAULT_FORWARD_LIMITS,
	traceForwardRoot,
	validateForwardProducerBinding,
	type ExclusiveEnergyBreakdown,
	type ForwardRootTraceResult,
	type ForwardTransportContext,
} from './forward-transport';
import { evaluateExclusiveLedger, type ExclusiveLedgerReport } from './incident-ledgers';
import type { RangeCommitResult, RawMeasureStore } from './measure-store';
import type { OwnershipLedger, OwnershipLedgerStatus } from './ownership';
import type { AcceptedSnapshot } from './snapshot';

export type ForwardRangeMemoryBudget = {
	readonly stagingCpuBytes: number;
	readonly retainedCpuBytes: number;
	readonly ceilings: AllocationCeilings;
	readonly headroomBytes: number;
	readonly sharedHeadroomOwner: string;
	/** Basis dimension of the target RawMeasureStore (default 4). */
	readonly basisDimension?: number;
};

export type ConservativeRangeMemoryBounds = {
	readonly minStagingCpuBytes: number;
	readonly minRetainedCpuBytes: number;
};

/**
 * Conservative worst-case CPU memory bounds for staging and retaining a
 * deterministic root range of `count` roots with up to `maxBounces` bounces.
 */
export function computeConservativeForwardRangeBytes(input: {
	readonly count: number;
	readonly maxBounces: number;
	readonly basisDimension: number;
	readonly leafCount: number;
}): ConservativeRangeMemoryBounds {
	const count = Math.max(0, Math.floor(input.count));
	const maxBounces = Math.max(0, Math.floor(input.maxBounces));
	const d = Math.max(1, Math.floor(input.basisDimension));
	const leaves = Math.max(1, Math.floor(input.leafCount));
	// Worst-case per-root staging: root envelope + (maxBounces + 1) HistoryNode/Sink records
	const bytesPerNodeAndSink = 256;
	const baseRootBytes = 384;
	const minStagingCpuBytes = count * (baseRootBytes + (maxBounces + 1) * bytesPerNodeAndSink);
	// Retained per-leaf mean vector + upper-triangle second-moment matrix in FP64 + interval metadata
	const upperTri = (d * (d + 1)) / 2;
	const bytesPerLeaf = (d + upperTri) * 8 + 128;
	const minRetainedCpuBytes = leaves * bytesPerLeaf + count * 32 + 1024;
	return freezeContract({ minStagingCpuBytes, minRetainedCpuBytes });
}

export type ExecuteForwardRangeRequest = {
	readonly transport: ForwardTransportContext;
	readonly ownership: OwnershipLedger;
	readonly store: RawMeasureStore;
	readonly snapshot: AcceptedSnapshot;
	readonly replicateId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly attemptId: string;
	readonly memory: ForwardRangeMemoryBudget;
	/** Optional cancellation probe checked before each root; returns true to abort cleanly. */
	readonly shouldCancel?: (completedInBatch: number) => boolean;
};

export type ForwardRangeAggregateStats = {
	readonly rootsTraced: number;
	readonly rootsAdmitted: number;
	readonly rootsRejected: number;
	readonly queries: number;
	readonly triangles: number;
	readonly deposits: number;
	readonly coincident: number;
	readonly rouletteKills: number;
	readonly truncatedRoots: number;
	readonly unresolvedRoots: number;
	readonly nonPassiveEvents: number;
	readonly sensorTotalPower: number;
	readonly exclusiveLedger: ExclusiveLedgerReport;
	readonly exclusiveBreakdown: ExclusiveEnergyBreakdown;
};

export type ExecuteForwardRangeResult =
	| {
			readonly status: 'committed';
			readonly commit: RangeCommitResult;
			readonly stats: ForwardRangeAggregateStats;
			readonly ownershipStatus: OwnershipLedgerStatus;
			readonly labels: readonly string[];
	  }
	| {
			readonly status: 'cancelled' | 'producer-refused' | 'reservation-refused' | 'commit-refused';
			readonly reason: string;
			readonly stats: ForwardRangeAggregateStats;
			readonly ownershipStatus: OwnershipLedgerStatus;
			readonly labels: readonly string[];
	  };

function buildRangeAllocationPlan(
	planId: string,
	bytes: number,
	category: 'staged-roots' | 'committed-measure',
	generationKey: string,
	memory: ForwardRangeMemoryBudget,
): AllocationPlan {
	return {
		planVersion: 2,
		planId,
		phases: [{ name: 'active', active: true, entryIds: [`${planId}-cpu`] }],
		entries: [
			{
				id: `${planId}-cpu`,
				domain: 'cpu',
				category,
				kind: 'independent',
				bytes,
				generationKey,
				generationState: category === 'committed-measure' ? 'current' : 'incoming',
				provenance: 'g4-stage-2a-forward-range',
				live: true,
			},
		],
		ceilings: memory.ceilings,
		headroomBytes: memory.headroomBytes,
		sharedHeadroomOwner: memory.sharedHeadroomOwner,
		streaming: true,
	};
}

function aggregateRoots(roots: readonly ForwardRootTraceResult[]): {
	readonly stats: ForwardRangeAggregateStats;
	readonly labels: readonly string[];
} {
	let rootsAdmitted = 0;
	let rootsRejected = 0;
	let queries = 0;
	let triangles = 0;
	let deposits = 0;
	let coincident = 0;
	let rouletteKills = 0;
	let truncatedRoots = 0;
	let unresolvedRoots = 0;
	let nonPassiveEvents = 0;
	let sensorTotalPower = 0;
	let launchPower = 0;
	let diffuseTerminatedPower = 0;
	let absorbedPower = 0;
	let escapedPower = 0;
	let interceptedPower = 0;
	let omittedMassBound = 0;
	let rouletteResidual = 0;
	let passivityExcess = 0;
	const labels = new Set<string>();

	for (const r of roots) {
		if (r.closedRoot) rootsAdmitted += 1;
		else rootsRejected += 1;
		queries += r.stats.queries;
		triangles += r.stats.triangles;
		deposits += r.stats.deposits;
		coincident += r.stats.coincident;
		rouletteKills += r.stats.rouletteKills;
		if (r.stats.truncated) truncatedRoots += 1;
		if (r.stats.unresolved) unresolvedRoots += 1;
		nonPassiveEvents += r.stats.nonPassiveEvents;
		sensorTotalPower += r.sensorPower;
		const b = r.exclusiveBreakdown;
		launchPower += b.launchPower;
		diffuseTerminatedPower += b.diffuseTerminatedPower;
		absorbedPower += b.absorbedPower;
		escapedPower += b.escapedPower;
		interceptedPower += b.interceptedPower;
		omittedMassBound += b.omittedMassBound;
		rouletteResidual += b.rouletteResidual;
		passivityExcess += b.passivityExcess;
		for (const l of r.labels) labels.add(l);
	}

	const ledgerRes = evaluateExclusiveLedger({
		launchPower,
		diffuseTerminatedPower,
		absorbedPower,
		escapedPower,
		interceptedPower,
		omittedMassBound,
		rouletteResidual,
	});
	if (!ledgerRes.ok) {
		throw new Error(
			`Aggregate exclusive ledger failed: ${ledgerRes.issues.map((i) => i.code).join(',')}`,
		);
	}
	return {
		stats: {
			rootsTraced: roots.length,
			rootsAdmitted,
			rootsRejected,
			queries,
			triangles,
			deposits,
			coincident,
			rouletteKills,
			truncatedRoots,
			unresolvedRoots,
			nonPassiveEvents,
			sensorTotalPower,
			exclusiveLedger: ledgerRes.value,
			exclusiveBreakdown: {
				launchPower,
				diffuseTerminatedPower,
				absorbedPower,
				escapedPower,
				interceptedPower,
				omittedMassBound,
				rouletteResidual,
				passivityExcess,
				nonPassiveEvents,
			},
		},
		labels: [...labels].sort(),
	};
}

/**
 * Execute one deterministic root range `[firstOrdinal, firstOrdinal + count)`:
 *  1. Validate producer identity, sampling law and spectral binding BEFORE tracing.
 *  2. Verify declared CPU memory budget meets conservative actual allocation bounds.
 *  3. Reserve the range through `OwnershipLedger.reserveRange`.
 *  4. Trace each root with guaranteed reservation retirement on cancel, refusal or throw.
 *  5. Commit all closed roots atomically into `RawMeasureStore.commitRange`.
 */
export function executeForwardRange(
	request: ExecuteForwardRangeRequest,
): ExecuteForwardRangeResult {
	const {
		transport,
		ownership,
		store,
		snapshot,
		replicateId,
		firstOrdinal,
		count,
		attemptId,
		memory,
	} = request;

	const binding = validateForwardProducerBinding(transport, replicateId, firstOrdinal, count);
	if (!binding.ok) {
		const empty = aggregateRoots([]);
		return freezeContract({
			status: 'producer-refused',
			reason: `${binding.reason}: ${binding.message}`,
			stats: empty.stats,
			ownershipStatus: ownership.getStatus(),
			labels: empty.labels,
		});
	}

	const maxBounces = transport.limits?.maxBounces ?? DEFAULT_FORWARD_LIMITS.maxBounces;
	const bounds = computeConservativeForwardRangeBytes({
		count,
		maxBounces,
		basisDimension: memory.basisDimension ?? 4,
		leafCount: transport.domain.listLeafIds().length,
	});
	if (
		memory.stagingCpuBytes < bounds.minStagingCpuBytes ||
		memory.retainedCpuBytes < bounds.minRetainedCpuBytes
	) {
		const empty = aggregateRoots([]);
		return freezeContract({
			status: 'reservation-refused',
			reason: `underdeclared-memory-budget: need staging>=${bounds.minStagingCpuBytes} (got ${memory.stagingCpuBytes}) and retained>=${bounds.minRetainedCpuBytes} (got ${memory.retainedCpuBytes})`,
			stats: empty.stats,
			ownershipStatus: ownership.getStatus(),
			labels: empty.labels,
		});
	}

	const stagingPlan = buildRangeAllocationPlan(
		`stage2a-staging-${attemptId}`,
		memory.stagingCpuBytes,
		'staged-roots',
		`stage-${attemptId}`,
		memory,
	);
	const retainedPlan = buildRangeAllocationPlan(
		`stage2a-retained-${attemptId}`,
		memory.retainedCpuBytes,
		'committed-measure',
		`ret-${attemptId}`,
		memory,
	);

	const reservation = ownership.reserveRange({
		snapshot,
		plan: transport.plan,
		replicateId,
		firstOrdinal,
		count,
		attemptId,
		allocationPlan: stagingPlan,
		retainedAllocationPlan: retainedPlan,
	});

	if (!reservation.ok) {
		const empty = aggregateRoots([]);
		return freezeContract({
			status: 'reservation-refused',
			reason: `${reservation.reason}: ${reservation.message}`,
			stats: empty.stats,
			ownershipStatus: ownership.getStatus(),
			labels: empty.labels,
		});
	}

	let settled = false;
	try {
		const traced: ForwardRootTraceResult[] = [];
		for (let i = 0; i < count; i += 1) {
			if (request.shouldCancel?.(i)) {
				ownership.cancelReservation(reservation.handle);
				settled = true;
				const agg = aggregateRoots(traced);
				return freezeContract({
					status: 'cancelled',
					reason: 'cancelled-by-caller',
					stats: agg.stats,
					ownershipStatus: ownership.getStatus(),
					labels: agg.labels,
				});
			}
			traced.push(traceForwardRoot(transport, replicateId, firstOrdinal + i));
		}

		const agg = aggregateRoots(traced);
		const rawHistories = traced.map((r) => r.rawHistory);
		const commit = store.commitRange(reservation.handle, rawHistories);
		if (!commit.ok) {
			ownership.releaseReservation(reservation.handle);
			settled = true;
			return freezeContract({
				status: 'commit-refused',
				reason: `${commit.reason}: ${commit.message}`,
				stats: agg.stats,
				ownershipStatus: ownership.getStatus(),
				labels: agg.labels,
			});
		}

		settled = true;
		return freezeContract({
			status: 'committed',
			commit,
			stats: agg.stats,
			ownershipStatus: ownership.getStatus(),
			labels: agg.labels,
		});
	} finally {
		if (!settled) {
			ownership.cancelReservation(reservation.handle);
		}
	}
}

export type GlobalMixtureSourceArm = {
	readonly sourceId: string;
	readonly selectionProbability: number;
	readonly transport: ForwardTransportContext;
	readonly replicateId: string;
	readonly firstOrdinal: number;
};

export type GlobalMixtureControlResult =
	| {
			readonly ok: true;
			readonly totalDraws: number;
			readonly drawsBySource: Readonly<Record<string, number>>;
			readonly meanIncidentPowerByLeaf: Readonly<Record<string, number>>;
			readonly totalMeanIncidentPower: number;
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly refusedRoots: number;
			readonly drawsAttempted: number;
	  };

/**
 * Explicit W1/A3 **global source-mixture control**:
 * Draws `totalDraws` global roots selecting source `i` with probability `P_i`,
 * dividing each score by `P_i` and dividing by **global** cumulative `N`
 * (never mixed with per-source `N_i` allocation). Fails closed if any arm
 * fails producer binding or any root is refused/unresolved.
 */
export function runGlobalMixtureControl(
	arms: readonly GlobalMixtureSourceArm[],
	totalDraws: number,
	seed = 0x51a7e2a,
): GlobalMixtureControlResult {
	if (!Number.isInteger(totalDraws) || totalDraws <= 0) {
		throw new Error('Global mixture control requires a positive integer totalDraws.');
	}
	let probSum = 0;
	for (const arm of arms) {
		if (!(arm.selectionProbability > 0) || !Number.isFinite(arm.selectionProbability)) {
			throw new Error(`Invalid selectionProbability for source ${arm.sourceId}.`);
		}
		if (arm.sourceId !== arm.transport.source.sourceId) {
			return freezeContract({
				ok: false,
				reason: `arm-source-mismatch:${arm.sourceId}`,
				refusedRoots: 0,
				drawsAttempted: 0,
			});
		}
		const bind = validateForwardProducerBinding(
			arm.transport,
			arm.replicateId,
			arm.firstOrdinal,
			1,
		);
		if (!bind.ok) {
			return freezeContract({
				ok: false,
				reason: `producer-refused:${bind.reason}`,
				refusedRoots: 0,
				drawsAttempted: 0,
			});
		}
		probSum += arm.selectionProbability;
	}
	if (Math.abs(probSum - 1) > 1e-9) {
		throw new Error(`Global mixture probabilities must sum to 1 (got ${probSum}).`);
	}

	const drawsBySource: Record<string, number> = {};
	const nextOrdinal: Record<string, number> = {};
	for (const arm of arms) {
		drawsBySource[arm.sourceId] = 0;
		nextOrdinal[arm.sourceId] = arm.firstOrdinal;
	}
	const sumPowerByLeaf = new Map<string, number>();
	let totalPowerSum = 0;

	let state = seed >>> 0;
	const nextU = (): number => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 4294967296;
	};

	for (let k = 0; k < totalDraws; k += 1) {
		const u = nextU();
		let acc = 0;
		let chosen = arms[arms.length - 1]!;
		for (const arm of arms) {
			acc += arm.selectionProbability;
			if (u < acc) {
				chosen = arm;
				break;
			}
		}
		const ord = nextOrdinal[chosen.sourceId]!;
		nextOrdinal[chosen.sourceId] = ord + 1;
		drawsBySource[chosen.sourceId] = (drawsBySource[chosen.sourceId] ?? 0) + 1;

		const res = traceForwardRoot(chosen.transport, chosen.replicateId, ord);
		if (!res.closedRoot) {
			return freezeContract({
				ok: false,
				reason: `refused-root-in-mixture:${res.admissionIssues[0]?.code ?? res.stats.unresolvedReason ?? 'unknown'}`,
				refusedRoots: 1,
				drawsAttempted: k + 1,
			});
		}
		const invP = 1 / chosen.selectionProbability;
		for (const dep of res.closedRoot.deposits) {
			if (dep.payload.kind === 'rgb-control' && !dep.payload.power) {
				return freezeContract({
					ok: false,
					reason: 'missing-independent-power-channel',
					refusedRoots: 1,
					drawsAttempted: k + 1,
				});
			}
			const p =
				dep.payload.kind === 'rgb-control'
					? dep.payload.power!.value
					: dep.payload.lanes.reduce((s, l) => s + l.extensiveWeight, 0);
			const weighted = p * invP;
			sumPowerByLeaf.set(dep.leafId, (sumPowerByLeaf.get(dep.leafId) ?? 0) + weighted);
			totalPowerSum += weighted;
		}
	}

	const meanIncidentPowerByLeaf: Record<string, number> = {};
	for (const [leafId, sum] of sumPowerByLeaf) {
		meanIncidentPowerByLeaf[leafId] = sum / totalDraws;
	}
	return freezeContract({
		ok: true,
		totalDraws,
		drawsBySource,
		meanIncidentPowerByLeaf,
		totalMeanIncidentPower: totalPowerSum / totalDraws,
	});
}

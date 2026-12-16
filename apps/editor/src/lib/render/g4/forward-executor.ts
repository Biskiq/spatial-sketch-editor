/**
 * G4 Stage 2a · Deterministic root-range executor, ownership reservation,
 * atomic RawMeasureStore commit, bounded resource accounting and global
 * source-mixture control (A3, C11, I1).
 */
import type { AllocationCeilings, AllocationPlan } from './allocation';
import { freezeContract } from './contract';
import {
	traceForwardRoot,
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
};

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
	readonly sensorTotalPower: number;
	readonly exclusiveLedger: ExclusiveLedgerReport;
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
			readonly status: 'cancelled' | 'reservation-refused' | 'commit-refused';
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
	let sensorTotalPower = 0;
	let launchPower = 0;
	let diffuseTerminatedPower = 0;
	let absorbedPower = 0;
	let escapedPower = 0;
	let interceptedPower = 0;
	let omittedMassBound = 0;
	let rouletteResidual = 0;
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
		sensorTotalPower += r.sensorPower;
		launchPower += r.exclusiveLedger.launchPower;
		omittedMassBound += r.exclusiveLedger.omittedMassBound;
		rouletteResidual += r.exclusiveLedger.rouletteResidual;
		// Accounted terminal power is sum of the four exclusive sinks; preserve exact sum
		diffuseTerminatedPower += r.exclusiveLedger.accountedTerminalPower;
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
			sensorTotalPower,
			exclusiveLedger: ledgerRes.value,
		},
		labels: [...labels].sort(),
	};
}

/**
 * Execute one deterministic root range `[firstOrdinal, firstOrdinal + count)`:
 *  1. Reserve the range and CPU memory budget through `OwnershipLedger.reserveRange`.
 *  2. Trace each root via `traceForwardRoot`, honouring `shouldCancel`.
 *  3. On cancellation, release the reservation cleanly with zero partial commit.
 *  4. Commit all closed roots atomically into `RawMeasureStore.commitRange`.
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

	const traced: ForwardRootTraceResult[] = [];
	for (let i = 0; i < count; i += 1) {
		if (request.shouldCancel?.(i)) {
			ownership.cancelReservation(reservation.handle);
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
		return freezeContract({
			status: 'commit-refused',
			reason: `${commit.reason}: ${commit.message}`,
			stats: agg.stats,
			ownershipStatus: ownership.getStatus(),
			labels: agg.labels,
		});
	}

	return freezeContract({
		status: 'committed',
		commit,
		stats: agg.stats,
		ownershipStatus: ownership.getStatus(),
		labels: agg.labels,
	});
}

export type GlobalMixtureSourceArm = {
	readonly sourceId: string;
	readonly selectionProbability: number;
	readonly transport: ForwardTransportContext;
	readonly replicateId: string;
	readonly firstOrdinal: number;
};

export type GlobalMixtureControlResult = {
	readonly totalDraws: number;
	readonly drawsBySource: Readonly<Record<string, number>>;
	readonly meanIncidentPowerByLeaf: Readonly<Record<string, number>>;
	readonly totalMeanIncidentPower: number;
};

/**
 * Explicit W1/A3 **global source-mixture control**:
 * Draws `totalDraws` global roots selecting source `i` with probability `P_i`,
 * dividing each score by `P_i` and dividing by **global** cumulative `N`
 * (never mixed with per-source `N_i` allocation).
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
		if (!res.closedRoot) continue;
		const invP = 1 / chosen.selectionProbability;
		for (const dep of res.closedRoot.deposits) {
			const p =
				dep.payload.kind === 'rgb-control'
					? (dep.payload.power?.value ??
						0.2126 * dep.payload.linearRgb[0] +
							0.7152 * dep.payload.linearRgb[1] +
							0.0722 * dep.payload.linearRgb[2])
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
		totalDraws,
		drawsBySource,
		meanIncidentPowerByLeaf,
		totalMeanIncidentPower: totalPowerSum / totalDraws,
	});
}

/**
 * G4 · Authority 4: Atomic range commitment over one private committed draw set.
 *
 * Every committed count (`N_ir`, `N_i`), sequence provenance subtotal, replay
 * interval list and scoped raw read is derived from this single committed set.
 * Failed, cancelled, incomplete, malformed or stale range commits produce zero
 * visible state change.
 */
import { assertValid, compareCodeUnits, encodeCanonicalTuple, freezeContract } from './contract';
import { getRegisteredDomainSnapshot, isRegisteredAcceptedDomain } from './domain';
import { admitClosedRootHistory, type ClosedRootRecord } from './incident-history';
import { createMeasureReader } from './measure-read';
import {
	addLaunchToAccum,
	cloneStoreState,
	makeAccum,
	projectDepositToBasis,
	type CertifiedClaim,
	type CommittedCountsSnapshot,
	type DomainIntegralRequest,
	type RangeCommitResult,
	type RawMeasureReader,
	type RawMeasureStore,
	type RawMeasureStoreConfig,
	type RawReadRequest,
	type ReplicateState,
	type ScopedDomainIntegralResult,
	type ScopedFunctional,
	type ScopedRawReadResult,
	type SequenceProvenanceCount,
	type SourceContributionSummary,
	type SourceReplicateCount,
	type SourceTotalCount,
	type SpectralDualMapper,
	type SupportSelector,
} from './measure-types';
import {
	consumeCommitRightInternal,
	isRegisteredOwnershipLedger,
	type RangeReservationHandle,
} from './ownership';
import {
	getRegisteredPlanSpec,
	isEstimationPurpose,
	isRegisteredSamplingPlan,
	type SamplingPlan,
	type SamplingPlanSpec,
} from './sampling-plan';
import { readBasisLayout, samePowerBasis, type BasisLayout } from './units';

export type {
	CertifiedClaim,
	CommittedCountsSnapshot,
	DomainIntegralRequest,
	RangeCommitResult,
	RawMeasureReader,
	RawMeasureStore,
	RawMeasureStoreConfig,
	RawReadRequest,
	ScopedDomainIntegralResult,
	ScopedFunctional,
	ScopedRawReadResult,
	SequenceProvenanceCount,
	SourceContributionSummary,
	SourceReplicateCount,
	SourceTotalCount,
	SpectralDualMapper,
	SupportSelector,
};

type PreparedBatch = {
	readonly ordered: readonly {
		readonly root: ClosedRootRecord;
		readonly leafSums: ReadonlyMap<string, readonly number[]>;
		readonly domainSums: ReadonlyMap<string, readonly number[]>;
	}[];
	readonly digests: readonly string[];
};

function prepareAndValidateBatch(
	reservation: RangeReservationHandle,
	rawRoots: readonly unknown[],
	plan: SamplingPlan,
	layout: BasisLayout,
	config: RawMeasureStoreConfig,
):
	| { readonly ok: true; readonly batch: PreparedBatch }
	| { readonly ok: false; readonly failure: RangeCommitResult } {
	if (!Array.isArray(rawRoots) || rawRoots.length !== reservation.count)
		return {
			ok: false,
			failure: freezeContract({
				ok: false,
				reason: 'range-count-mismatch',
				message: `Expected ${reservation.count} closed roots for reserved range, got ${Array.isArray(rawRoots) ? rawRoots.length : 0}.`,
			}),
		};
	const d = layout.dimension;
	const rangeStart = reservation.firstOrdinal;
	const rangeEnd = reservation.firstOrdinal + reservation.count;
	const seenOrdinals = new Set<number>();
	const seenLaunchKeys = new Set<string>();
	const items: {
		root: ClosedRootRecord;
		leafSums: Map<string, number[]>;
		domainSums: Map<string, number[]>;
	}[] = [];

	for (let i = 0; i < rawRoots.length; i++) {
		const res = admitClosedRootHistory(rawRoots[i], plan, config.domain, {
			allowBoundedTruncation: config.allowBoundedTruncation,
		});
		if (!res.ok)
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'invalid-root-history',
					message: `Root at index ${i} failed closure validation.`,
					issues: res.issues,
				}),
			};
		const root = res.value;
		if (
			root.draw.sourceId !== reservation.sourceId ||
			root.draw.replicateId !== reservation.replicateId ||
			root.draw.sequenceId !== reservation.sequenceId
		)
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'root-reservation-mismatch',
					message: 'Root draw disagrees with reserved source/replicate/sequence.',
				}),
			};
		if (root.draw.ordinal < rangeStart || root.draw.ordinal >= rangeEnd)
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'root-outside-reserved-range',
					message: `Root ordinal ${root.draw.ordinal} lies outside [${rangeStart}, ${rangeEnd}).`,
				}),
			};
		if (seenLaunchKeys.has(root.launchKey) || seenOrdinals.has(root.draw.ordinal))
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'duplicate-root-in-range',
					message: `Duplicate launch ordinal ${root.draw.ordinal} in reserved range.`,
				}),
			};
		seenLaunchKeys.add(root.launchKey);
		seenOrdinals.add(root.draw.ordinal);
		const leafSums = new Map<string, number[]>();
		const domainSums = new Map<string, number[]>();
		for (const dep of root.deposits) {
			const proj = projectDepositToBasis(dep, layout, config.spectralDualMap);
			if (!proj.ok)
				return {
					ok: false,
					failure: freezeContract({
						ok: false,
						reason: proj.issues[0]!.code,
						message: proj.issues[0]!.message,
						issues: proj.issues,
					}),
				};
			const vec = leafSums.get(dep.leafId) ?? new Array<number>(d).fill(0);
			const domVec = domainSums.get(dep.domainKey) ?? new Array<number>(d).fill(0);
			for (let c = 0; c < d; c++) {
				vec[c] = vec[c]! + proj.value[c]!;
				domVec[c] = domVec[c]! + proj.value[c]!;
			}
			leafSums.set(dep.leafId, vec);
			domainSums.set(dep.domainKey, domVec);
		}
		items.push({ root, leafSums, domainSums });
	}
	if (seenOrdinals.size !== reservation.count)
		return {
			ok: false,
			failure: freezeContract({
				ok: false,
				reason: 'incomplete-range-coverage',
				message: 'Reserved range did not cover every planned ordinal exactly once.',
			}),
		};
	items.sort((a, b) => a.root.draw.ordinal - b.root.draw.ordinal);
	return {
		ok: true,
		batch: { ordered: items, digests: items.map((entry) => entry.root.canonicalDigest) },
	};
}

function checkIntervalConflict(
	existingRep: ReplicateState | undefined,
	reservation: RangeReservationHandle,
	digests: readonly string[],
): 'none' | 'idempotent-duplicate' | 'conflicting-duplicate-range' | 'overlapping-committed-range' {
	if (!existingRep) return 'none';
	const rangeStart = reservation.firstOrdinal;
	const rangeEnd = reservation.firstOrdinal + reservation.count;
	for (const iv of existingRep.intervals) {
		const ivEnd = iv.firstOrdinal + iv.count;
		if (iv.firstOrdinal === rangeStart && iv.count === reservation.count) {
			const sameContent =
				iv.sequenceId === reservation.sequenceId &&
				iv.rootDigests.length === digests.length &&
				iv.rootDigests.every((val, idx) => val === digests[idx]);
			return sameContent ? 'idempotent-duplicate' : 'conflicting-duplicate-range';
		}
		if (rangeStart < ivEnd && iv.firstOrdinal < rangeEnd) return 'overlapping-committed-range';
	}
	return 'none';
}

export function createRawMeasureStore(config: RawMeasureStoreConfig): RawMeasureStore {
	if (!isRegisteredAcceptedDomain(config.domain))
		throw new Error('RawMeasureStore requires a registered AcceptedDomain.');
	if (!isRegisteredOwnershipLedger(config.ownership))
		throw new Error('RawMeasureStore requires a registered OwnershipLedger.');
	const layout = freezeContract(assertValid('BasisLayout', readBasisLayout(config.basisLayout)));
	const domainSnapshot = getRegisteredDomainSnapshot(config.domain)!;
	if (!Array.isArray(config.plans) || config.plans.length === 0)
		throw new Error('RawMeasureStore requires at least one registered SamplingPlan.');

	const plansBySource = new Map<string, SamplingPlan>();
	const planSpecsBySource = new Map<string, SamplingPlanSpec>();
	for (const plan of config.plans) {
		if (!isRegisteredSamplingPlan(plan))
			throw new Error('Every plan passed to RawMeasureStore must be registered.');
		const spec = getRegisteredPlanSpec(plan)!;
		if (spec.snapshotKey !== config.domain.snapshotKey)
			throw new Error(`Plan for source ${spec.sourceId} disagrees with domain snapshot.`);
		if (spec.designKind !== 'per-source-complete')
			throw new Error(
				`Unsupported sampling design "${spec.designKind}"; only per-source-complete is supported.`,
			);
		if (!isEstimationPurpose(spec.purpose))
			throw new Error(`Non-estimation purpose "${spec.purpose}" cannot enter RawMeasureStore.`);
		if (!samePowerBasis(spec.units, domainSnapshot.units.source))
			throw new Error(
				`Source "${spec.sourceId}" units disagree with accepted snapshot power basis.`,
			);
		if (plansBySource.has(spec.sourceId))
			throw new Error(`Duplicate sampling plan for source "${spec.sourceId}".`);
		plansBySource.set(spec.sourceId, plan);
		planSpecsBySource.set(spec.sourceId, spec);
	}

	const allSourceIds = Object.freeze([...plansBySource.keys()].sort(compareCodeUnits));
	const d = layout.dimension;
	const replicates = new Map<string, ReplicateState>();
	const committedLaunchKeys = new Set<string>();
	let generation = 0;
	let isProvisional = false;
	let omittedMassBound = 0;

	const getOrCreateRep = (sourceId: string, replicateId: string): ReplicateState => {
		const key = encodeCanonicalTuple([sourceId, replicateId]);
		let rep = replicates.get(key);
		if (!rep) {
			rep = {
				sourceId,
				replicateId,
				roots: 0,
				misses: 0,
				byDomain: new Map(),
				byLeaf: new Map(),
				bySequence: new Map(),
				intervals: [],
			};
			replicates.set(key, rep);
		}
		return rep;
	};

	const commitRange = (
		reservation: RangeReservationHandle,
		rawRoots: readonly unknown[],
	): RangeCommitResult => {
		const rightCheck = config.ownership.inspectCommitRight(reservation, domainSnapshot);
		if (!rightCheck.ok)
			return freezeContract({ ok: false, reason: rightCheck.reason, message: rightCheck.message });
		const plan = plansBySource.get(reservation.sourceId);
		if (!plan || plan.planKey !== reservation.planKey)
			return freezeContract({
				ok: false,
				reason: 'unknown-plan',
				message: 'Reservation plan is not registered in this RawMeasureStore.',
			});
		const prepared = prepareAndValidateBatch(reservation, rawRoots, plan, layout, config);
		if (!prepared.ok) return prepared.failure;
		const { ordered, digests } = prepared.batch;

		const repKey = encodeCanonicalTuple([reservation.sourceId, reservation.replicateId]);
		const conflict = checkIntervalConflict(replicates.get(repKey), reservation, digests);
		if (conflict === 'conflicting-duplicate-range' || conflict === 'overlapping-committed-range')
			return freezeContract({
				ok: false,
				reason: conflict,
				message:
					conflict === 'conflicting-duplicate-range'
						? 'Duplicate interval delivery disagrees with previously committed roots.'
						: 'Unequal overlapping ranges cannot replace committed roots.',
			});
		if (conflict === 'idempotent-duplicate') {
			const consumed = consumeCommitRightInternal(config.ownership, reservation, domainSnapshot);
			if (!consumed.ok)
				return freezeContract({ ok: false, reason: consumed.reason, message: consumed.message });
			return freezeContract({
				ok: true,
				generation,
				committedCount: 0,
				missCount: 0,
				idempotentDuplicate: true,
				quality: isProvisional ? 'provisional' : 'exact',
			});
		}
		if (ordered.some((entry) => committedLaunchKeys.has(entry.root.launchKey)))
			return freezeContract({
				ok: false,
				reason: 'duplicate-launch-identity',
				message: 'Launch identity was already committed.',
			});

		const consumed = consumeCommitRightInternal(config.ownership, reservation, domainSnapshot);
		if (!consumed.ok)
			return freezeContract({ ok: false, reason: consumed.reason, message: consumed.message });

		const rep = getOrCreateRep(reservation.sourceId, reservation.replicateId);
		let missCount = 0;
		for (const { root, leafSums, domainSums } of ordered) {
			committedLaunchKeys.add(root.launchKey);
			rep.roots += 1;
			if (root.isAllMiss) {
				rep.misses += 1;
				missCount += 1;
			}
			const seq = rep.bySequence.get(root.draw.sequenceId) ?? { roots: 0, misses: 0 };
			seq.roots += 1;
			if (root.isAllMiss) seq.misses += 1;
			rep.bySequence.set(root.draw.sequenceId, seq);

			for (const [leafId, vec] of leafSums.entries()) {
				let leafAcc = rep.byLeaf.get(leafId);
				if (!leafAcc) {
					leafAcc = makeAccum(d);
					rep.byLeaf.set(leafId, leafAcc);
				}
				addLaunchToAccum(leafAcc, vec);
			}
			for (const [domKey, domVec] of domainSums.entries()) {
				let domAcc = rep.byDomain.get(domKey);
				if (!domAcc) {
					domAcc = makeAccum(d);
					rep.byDomain.set(domKey, domAcc);
				}
				addLaunchToAccum(domAcc, domVec);
			}
			if (root.quality === 'provisional-truncated') {
				isProvisional = true;
				omittedMassBound += root.omittedMassBound;
			}
		}
		rep.intervals.push({
			sequenceId: reservation.sequenceId,
			firstOrdinal: reservation.firstOrdinal,
			count: reservation.count,
			rootDigests: digests,
		});
		generation += 1;
		return freezeContract({
			ok: true,
			generation,
			committedCount: ordered.length,
			missCount,
			idempotentDuplicate: false,
			quality: isProvisional ? 'provisional' : 'exact',
		});
	};

	const liveReader = () =>
		createMeasureReader(
			{ generation, isProvisional, omittedMassBound, replicates },
			config.domain,
			config.ownership,
			layout,
			planSpecsBySource,
			allSourceIds,
			true,
		);

	return Object.freeze({
		contract: 'g4-raw-measure-store/v1',
		getGeneration: () => generation,
		commitRange,
		getCommittedCounts: () => liveReader().getCommittedCounts(),
		deriveReplayMetadata: (sourceId: string) => liveReader().deriveReplayMetadata(sourceId),
		readRawMeasure: (request: RawReadRequest) => liveReader().readRawMeasure(request),
		readDomainIntegral: (request: DomainIntegralRequest) =>
			liveReader().readDomainIntegral(request),
		createReadSnapshot(): RawMeasureReader {
			const snap = cloneStoreState(generation, isProvisional, omittedMassBound, replicates);
			return createMeasureReader(
				snap,
				config.domain,
				config.ownership,
				layout,
				planSpecsBySource,
				allSourceIds,
				false,
			);
		},
	});
}

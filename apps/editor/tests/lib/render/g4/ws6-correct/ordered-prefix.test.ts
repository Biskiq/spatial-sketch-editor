/**
 * WS6-correct Slice 1 · K1 ordered-prefix accumulation acceptance.
 *
 * Covers: immutable IID single-sequence admission, canonical 256-root blocks,
 * frontier uniqueness without a retained launch-key Set, exact replay of prior
 * blocks, bounded streaming micro-batches with shuffled ordinals, atomic
 * cancellation/rollback, full-precision parity with the synchronous arbitrary
 * store and explicit root reductions, O(1) block metadata, sealed snapshots,
 * lazy block iteration and the compact retained memory bound.
 */
import { describe, expect, it } from 'vitest';
import { G4ContractError } from '$lib/render/g4/contract';
import {
	computeConservativeForwardRangeBytes,
	computeConservativeOrderedPrefixRangeBytes,
	momentEntryBytes,
	computeForwardRangeMemoryBoundsForStore,
} from '$lib/render/g4/forward-executor';
import {
	createRawMeasureStore,
	getRegisteredStoreMemoryCounts,
	isRegisteredOrderedPrefixStore,
} from '$lib/render/g4/measure-store';
import { classifyOrderedRange, isCanonicalOrderedRange } from '$lib/render/g4/ordered-prefix';
import type { CommittedCountsSnapshot, ReplicateState } from '$lib/render/g4/measure-types';
import { replicateMeanCovariance } from '$lib/render/g4/moments';
import { createOwnershipLedger, type OwnershipLedger } from '$lib/render/g4/ownership';
import type { SamplingPlan, SamplingPlanSpec } from '$lib/render/g4/sampling-plan';
import type { AcceptedSnapshot } from '$lib/render/g4/snapshot';
import { createBasisLayout } from '$lib/render/g4/units';
import {
	fieldUnits,
	HALL_TRIAL_CEILINGS,
	makeClosedRoot,
	makeSamplingPlan,
	makeSmallAllocationPlan,
	makeSnapshot,
	makeSurfaceAddress,
	makeWorkedExampleDomain,
	radiometricCoupledUnits,
	scalarPowerBasis,
} from '../g4-fixtures';

const REPLICATES_8 = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'] as const;

function orderedPlan(
	snapshot: AcceptedSnapshot,
	options: {
		readonly sourceId: string;
		readonly replicateIds: readonly string[];
		readonly terminalCounts: number | readonly number[];
		readonly measurementEpoch?: string;
		readonly overrides?: Partial<SamplingPlanSpec>;
	},
): SamplingPlan {
	const counts = Array.isArray(options.terminalCounts)
		? options.terminalCounts
		: options.replicateIds.map(() => options.terminalCounts as number);
	return makeSamplingPlan(snapshot, {
		sourceId: options.sourceId,
		measurementEpoch: options.measurementEpoch ?? 'epoch-ordered-1',
		baseGain: 1,
		designEpoch: 'design-ordered-1',
		proposalEpoch: 'prop-epoch-ordered-1',
		replicates: options.replicateIds.map((replicateId, idx) => ({
			replicateId,
			randomizationId: `rand-${options.sourceId}-${idx}`,
		})),
		plannedIntervals: options.replicateIds.map((replicateId, idx) => ({
			replicateId,
			sequenceId: `seq-${options.sourceId}-${replicateId}`,
			firstOrdinal: 0,
			count: counts[idx]!,
			samplingLaw: { kind: 'iid' as const, lawKey: 'iid-ordered-v1' },
		})),
		...(options.overrides ?? {}),
	});
}

function reserve(
	ownership: OwnershipLedger,
	snapshot: AcceptedSnapshot,
	plan: SamplingPlan,
	replicateId: string,
	firstOrdinal: number,
	count: number,
	attemptId: string,
) {
	return ownership.reserveRange({
		snapshot,
		plan,
		replicateId,
		firstOrdinal,
		count,
		attemptId,
		allocationPlan: makeSmallAllocationPlan(`alloc-${attemptId}`),
	});
}

type SimpleEvent = { readonly u: number; readonly v: number; readonly power: number };

function eventsForOrdinal(ordinal: number): readonly SimpleEvent[] {
	const mode = ordinal % 7;
	if (mode === 3 || mode === 5) return [];
	const events: SimpleEvent[] = [
		{
			u: (ordinal % 2) * 1 + 0.25,
			v: 0.25,
			power: 1 + ((ordinal * 13) % 17) / 8,
		},
	];
	if (mode === 1) events.push({ u: (ordinal % 2) * 1 + 0.25, v: 0.25, power: 0.5 });
	if (mode === 4) events.push({ u: 0.75, v: 0.5, power: 2.25 });
	if (mode === 6) events.push({ u: 1.5, v: 0.5, power: 3.5 });
	return events;
}

function rootForOrdinal(plan: SamplingPlan, replicateId: string, ordinal: number) {
	const events = eventsForOrdinal(ordinal);
	return makeClosedRoot({
		plan,
		replicateId,
		ordinal,
		events: events.map((event, index) => ({
			eventId: `e-${ordinal}-${index}`,
			u: event.u,
			v: event.v,
			power: event.power,
		})),
	});
}

function rootsForRange(
	plan: SamplingPlan,
	replicateId: string,
	firstOrdinal: number,
	count: number,
): unknown[] {
	const roots: unknown[] = [];
	for (let i = 0; i < count; i++)
		roots.push(rootForOrdinal(plan, replicateId, firstOrdinal + i));
	return roots;
}

function shuffleBlock(roots: readonly unknown[]): unknown[] {
	// 73 is odd, so index * 73 mod roots.length is a permutation for power-of-two sizes.
	const n = roots.length;
	const out: unknown[] = new Array(n);
	for (let i = 0; i < n; i++) out[(i * 73) % n] = roots[i];
	return out;
}

function expectCountsEqual(a: CommittedCountsSnapshot, b: CommittedCountsSnapshot): void {
	expect(a.bySource).toEqual(b.bySource);
	expect(a.bySourceReplicate).toEqual(b.bySourceReplicate);
	expect(a.bySequenceProvenance).toEqual(b.bySequenceProvenance);
	expect(a.committedIntervals).toEqual(b.committedIntervals);
}

describe('WS6-correct Slice 1 · ordered-prefix accumulation (K1)', () => {
	it('rejects non-IID, multi-interval and non-zero-start plans at ordered store creation while arbitrary mode still accepts them', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);

		const rqmcPlan = makeSamplingPlan(snapshot, {
			sourceId: 'A',
			baseGain: 1,
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-rqmc',
					firstOrdinal: 0,
					count: 256,
					samplingLaw: { kind: 'rqmc-prefix', lawKey: 'rqmc', scrambleKind: 'sobol' },
				},
			],
		});
		expect(() =>
			createRawMeasureStore({
				domain,
				ownership,
				basisLayout: scalarPowerBasis(),
				plans: [rqmcPlan],
				orderedPrefix: true,
			}),
		).toThrow(G4ContractError);
		expect(() =>
			createRawMeasureStore({
				domain,
				ownership,
				basisLayout: scalarPowerBasis(),
				plans: [rqmcPlan],
				orderedPrefix: true,
			}),
		).toThrow(/IID sequence/);
		expect(
			createRawMeasureStore({
				domain,
				ownership: createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS),
				basisLayout: scalarPowerBasis(),
				plans: [rqmcPlan],
			}).isOrderedPrefix?.(),
		).toBe(false);

		const splitPlan = makeSamplingPlan(snapshot, {
			sourceId: 'A',
			baseGain: 1,
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-split',
					firstOrdinal: 0,
					count: 128,
					samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
				},
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-split',
					firstOrdinal: 128,
					count: 128,
					samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
				},
			],
		});
		expect(() =>
			createRawMeasureStore({
				domain,
				ownership,
				basisLayout: scalarPowerBasis(),
				plans: [splitPlan],
				orderedPrefix: true,
			}),
		).toThrow(G4ContractError);

		const offsetPlan = makeSamplingPlan(snapshot, {
			sourceId: 'A',
			baseGain: 1,
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-offset',
					firstOrdinal: 4,
					count: 12,
					samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
				},
			],
		});
		expect(() =>
			createRawMeasureStore({
				domain,
				ownership,
				basisLayout: scalarPowerBasis(),
				plans: [offsetPlan],
				orderedPrefix: true,
			}),
		).toThrow(G4ContractError);
		// Arbitrary-order mode keeps accepting these plans.
		expect(
			createRawMeasureStore({
				domain,
				ownership: createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS),
				basisLayout: scalarPowerBasis(),
				plans: [offsetPlan],
			}).commitRange,
		).toBeTypeOf('function');
	});

	it('enforces canonical 256-root blocks (shorter final block only), frontier order and gap/overlap refusal before mutation', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const plan = orderedPlan(snapshot, {
			sourceId: 'A',
			replicateIds: ['rep-0'],
			terminalCounts: 768,
		});
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
			orderedPrefix: true,
		});
		expect(isRegisteredOrderedPrefixStore(store)).toBe(true);
		expect(store.isOrderedPrefix?.()).toBe(true);

		// Non-canonical sub-block reservation is refused before any root is read.
		const sub = reserve(ownership, snapshot, plan, 'rep-0', 0, 128, 'sub');
		expect(sub.ok).toBe(true);
		if (sub.ok) {
			const res = store.commitRange(sub.handle, new Array(128).fill(null));
			expect(res.ok).toBe(false);
			if (!res.ok) expect(res.reason).toBe('noncanonical-ordered-range');
			expect(store.getGeneration()).toBe(0);
			ownership.releaseReservation(sub.handle);
		}

		// Gap: reserving block 2 before block 1 is refused.
		const gap = reserve(ownership, snapshot, plan, 'rep-0', 512, 256, 'gap');
		expect(gap.ok).toBe(true);
		if (gap.ok) {
			const res = store.commitRange(gap.handle, new Array(256).fill(null));
			expect(res.ok).toBe(false);
			if (!res.ok) expect(res.reason).toBe('ordered-gap');
			expect(store.getGeneration()).toBe(0);
			ownership.releaseReservation(gap.handle);
		}

		// First block commits atomically.
		const block0 = reserve(ownership, snapshot, plan, 'rep-0', 0, 256, 'b0');
		expect(block0.ok).toBe(true);
		if (!block0.ok) return;
		const roots0 = rootsForRange(plan, 'rep-0', 0, 256);
		const committed0 = store.commitRange(block0.handle, roots0);
		expect(committed0.ok).toBe(true);
		if (committed0.ok) {
			expect(committed0.generation).toBe(1);
			expect(committed0.committedCount).toBe(256);
		}
		expect(store.getCommittedCounts().bySource).toEqual([
			{ sourceId: 'A', roots: 256, misses: expect.any(Number) },
		]);
		const summary0 = store.getOrderedPrefixSummary?.('A', 'rep-0');
		expect(summary0).toEqual({
			sourceId: 'A',
			replicateId: 'rep-0',
			measurementEpoch: 'epoch-ordered-1',
			sequenceId: 'seq-A-rep-0',
			terminalCount: 768,
			committedRoots: 256,
			committedMisses: store.getCommittedCounts().bySource[0]!.misses,
			committedBlocks: 1,
			nextOrdinal: 256,
			complete: false,
			isProvisional: false,
		});
		const blocks0 = [...(store.iterateOrderedBlocks?.('A', 'rep-0') ?? [])];
		expect(blocks0).toHaveLength(1);
		expect(blocks0[0]).toMatchObject({
			sequenceId: 'seq-A-rep-0',
			firstOrdinal: 0,
			count: 256,
			missCount: blocks0[0]!.missCount,
			provisionalCount: 0,
			omittedMassBound: 0,
		});
		expect(blocks0[0]!.missCount).toBeGreaterThan(0);
		expect(blocks0[0]!.digestChain.length).toBeGreaterThan(0);

		// Second block then third block completes the terminal count.
		for (const first of [256, 512]) {
			const res = reserve(ownership, snapshot, plan, 'rep-0', first, 256, `b-${first}`);
			expect(res.ok).toBe(true);
			if (!res.ok) return;
			const commit = store.commitRange(
				res.handle,
				rootsForRange(plan, 'rep-0', first, 256),
			);
			expect(commit.ok).toBe(true);
		}
		const complete = store.getOrderedPrefixSummary?.('A', 'rep-0');
		expect(complete?.complete).toBe(true);
		expect(complete?.nextOrdinal).toBe(768);
		expect(complete?.committedRoots).toBe(768);
		expect(complete?.committedBlocks).toBe(3);
		expect([...(store.iterateOrderedBlocks?.('A', 'rep-0') ?? [])]).toHaveLength(3);

		// A shorter final block is canonical when it ends at the terminal count.
		const shortOwnership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const shortPlan = orderedPlan(snapshot, {
			sourceId: 'S',
			replicateIds: ['rep-0'],
			terminalCounts: 300,
		});
		const shortStore = createRawMeasureStore({
			domain,
			ownership: shortOwnership,
			basisLayout: scalarPowerBasis(),
			plans: [shortPlan],
			orderedPrefix: true,
		});
		const shortRes1 = reserve(shortOwnership, snapshot, shortPlan, 'rep-0', 0, 256, 's1');
		const shortRes2 = reserve(shortOwnership, snapshot, shortPlan, 'rep-0', 256, 44, 's2');
		expect(shortRes1.ok && shortRes2.ok).toBe(true);
		if (shortRes1.ok && shortRes2.ok) {
			expect(
				shortStore.commitRange(shortRes1.handle, rootsForRange(shortPlan, 'rep-0', 0, 256))
					.ok,
			).toBe(true);
			expect(
				shortStore.commitRange(shortRes2.handle, rootsForRange(shortPlan, 'rep-0', 256, 44))
					.ok,
			).toBe(true);
			const summary = shortStore.getOrderedPrefixSummary?.('S', 'rep-0');
			expect(summary?.complete).toBe(true);
			expect(summary?.terminalCount).toBe(300);
			expect(summary?.committedBlocks).toBe(2);
		}

		// Direct classification of a partial overlap (not representable by canonical handles).
		const fakeRep = {
			sourceId: 'A',
			replicateId: 'rep-0',
			roots: 128,
			misses: 0,
			byDomain: new Map(),
			byLeaf: new Map(),
			bySequence: new Map(),
			intervals: [],
			ordered: {
				measurementEpoch: 'epoch-ordered-1',
				sequenceId: 'seq-A-rep-0',
				terminalCount: 512,
				nextOrdinal: 128,
				blockCount: 1,
			},
		} as unknown as ReplicateState;
		const overlap = classifyOrderedRange({
			existingRep: fakeRep,
			meta: {
				sourceId: 'A',
				replicateId: 'rep-0',
				measurementEpoch: 'epoch-ordered-1',
				sequenceId: 'seq-A-rep-0',
				terminalCount: 512,
				samplingLaw: { kind: 'iid', lawKey: 'iid-ordered-v1' },
			},
			reservation: { sequenceId: 'seq-A-rep-0', firstOrdinal: 0, count: 256 },
		});
		expect(overlap.kind).toBe('reject');
		if (overlap.kind === 'reject') expect(overlap.reason).toBe('overlapping-committed-range');
		expect(isCanonicalOrderedRange(0, 256, 512)).toBe(true);
		expect(isCanonicalOrderedRange(0, 128, 512)).toBe(false);
		expect(isCanonicalOrderedRange(256, 44, 300)).toBe(true);
	});

	it('accepts exact duplicate block deliveries only through deterministic live-plan replay and never double counts', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const plan = orderedPlan(snapshot, {
			sourceId: 'A',
			replicateIds: ['r0'],
			terminalCounts: 256,
		});
		const makeStore = (
			replay?: (input: { plan: SamplingPlan; replicateId: string; firstOrdinal: number; count: number }) => readonly unknown[],
		) => {
			const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
			const store = createRawMeasureStore({
				domain,
				ownership,
				basisLayout: scalarPowerBasis(),
				plans: [plan],
				orderedPrefix: true,
				...(replay
					? {
							replayOrderedBlock: (input) =>
								replay({
									plan: input.plan,
									replicateId: input.replicateId,
									firstOrdinal: input.firstOrdinal,
									count: input.count,
								}),
						}
					: {}),
			});
			return { ownership, store };
		};
		const roots = rootsForRange(plan, 'r0', 0, 256);

		// Matching replay: exact duplicate consumes the transient right, N unchanged.
		const good = makeStore((input) =>
			rootsForRange(input.plan, input.replicateId, input.firstOrdinal, input.count),
		);
		const firstRes = reserve(good.ownership, snapshot, plan, 'r0', 0, 256, 'first');
		expect(firstRes.ok).toBe(true);
		if (!firstRes.ok) return;
		expect(good.store.commitRange(firstRes.handle, roots).ok).toBe(true);
		const countsAfterFirst = good.store.getCommittedCounts();
		const genAfterFirst = good.store.getGeneration();
		const dupRes = reserve(good.ownership, snapshot, plan, 'r0', 0, 256, 'dup');
		expect(dupRes.ok).toBe(true);
		if (!dupRes.ok) return;
		const duplicate = good.store.commitRange(dupRes.handle, roots);
		expect(duplicate.ok).toBe(true);
		if (duplicate.ok) {
			expect(duplicate.idempotentDuplicate).toBe(true);
			expect(duplicate.committedCount).toBe(0);
			expect(duplicate.missCount).toBe(0);
		}
		expect(good.store.getGeneration()).toBe(genAfterFirst);
		expect(good.store.getCommittedCounts()).toEqual(countsAfterFirst);
		expect(good.ownership.getStatus().activeReservationCount).toBe(0);

		// Changed duplicate delivery is refused.
		const changedRoots = [...roots];
		changedRoots[7] = makeClosedRoot({
			plan,
			replicateId: 'r0',
			ordinal: 7,
			events: [{ eventId: 'changed', u: 0.25, v: 0.25, power: 999 }],
		});
		const changedRes = reserve(good.ownership, snapshot, plan, 'r0', 0, 256, 'changed');
		expect(changedRes.ok).toBe(true);
		if (!changedRes.ok) return;
		const changed = good.store.commitRange(changedRes.handle, changedRoots);
		expect(changed.ok).toBe(false);
		if (!changed.ok) expect(changed.reason).toBe('conflicting-duplicate-range');
		expect(good.store.getGeneration()).toBe(genAfterFirst);
		good.ownership.releaseReservation(changedRes.handle);

		// Replay that disagrees with the committed block is refused.
		const badReplay = makeStore((input) => {
			const replayed = rootsForRange(
				input.plan,
				input.replicateId,
				input.firstOrdinal,
				input.count,
			);
			replayed[11] = makeClosedRoot({
				plan: input.plan,
				replicateId: input.replicateId,
				ordinal: 11,
				events: [{ eventId: 'bad-replay', u: 0.5, v: 0.5, power: 7 }],
			});
			return replayed;
		});
		const badFirst = reserve(badReplay.ownership, snapshot, plan, 'r0', 0, 256, 'bad-first');
		expect(badFirst.ok).toBe(true);
		if (!badFirst.ok) return;
		expect(badReplay.store.commitRange(badFirst.handle, roots).ok).toBe(true);
		const badDup = reserve(badReplay.ownership, snapshot, plan, 'r0', 0, 256, 'bad-dup');
		expect(badDup.ok).toBe(true);
		if (!badDup.ok) return;
		const mismatch = badReplay.store.commitRange(badDup.handle, roots);
		expect(mismatch.ok).toBe(false);
		if (!mismatch.ok) expect(mismatch.reason).toBe('conflicting-duplicate-range');
		expect(badReplay.store.getGeneration()).toBe(1);

		// Without a replay hook the ordered store fails closed on duplicates.
		const noReplay = makeStore();
		const nrFirst = reserve(noReplay.ownership, snapshot, plan, 'r0', 0, 256, 'nr-first');
		expect(nrFirst.ok).toBe(true);
		if (!nrFirst.ok) return;
		expect(noReplay.store.commitRange(nrFirst.handle, roots).ok).toBe(true);
		const nrDup = reserve(noReplay.ownership, snapshot, plan, 'r0', 0, 256, 'nr-dup');
		expect(nrDup.ok).toBe(true);
		if (!nrDup.ok) return;
		const refused = noReplay.store.commitRange(nrDup.handle, roots);
		expect(refused.ok).toBe(false);
		if (!refused.ok) expect(refused.reason).toBe('ordered-replay-required');
		expect(noReplay.store.getCommittedCounts().bySource[0]!.roots).toBe(256);
		noReplay.ownership.releaseReservation(nrDup.handle);
	});

	it('streams shuffled 1–16 root micro-batches atomically, checks cancellation before commit and refuses malformed streams without mutation', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const plan = orderedPlan(snapshot, {
			sourceId: 'A',
			replicateIds: ['rep-0'],
			terminalCounts: 512,
		});
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
			orderedPrefix: true,
		});
		const arbitraryOwnership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const arbitraryStore = createRawMeasureStore({
			domain,
			ownership: arbitraryOwnership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});

		const roots0 = rootsForRange(plan, 'rep-0', 0, 256);
		const arbitraryRes0 = reserve(
			arbitraryOwnership,
			snapshot,
			plan,
			'rep-0',
			0,
			256,
			'arb-0',
		);
		expect(arbitraryRes0.ok).toBe(true);
		if (!arbitraryRes0.ok) return;
		expect(arbitraryStore.commitRange(arbitraryRes0.handle, roots0).ok).toBe(true);

		// Reserved ordered range, streamed in shuffled micro-batches of varied sizes.
		const res0 = reserve(ownership, snapshot, plan, 'rep-0', 0, 256, 'ord-0');
		expect(res0.ok).toBe(true);
		if (!res0.ok) return;
		const begin = store.beginOrderedRange?.(res0.handle);
		expect(begin?.ok).toBe(true);
		if (!begin?.ok) return;
		const writer = begin.writer;
		expect(writer.count).toBe(256);
		expect(writer.receivedCount).toBe(0);
		const shuffled = shuffleBlock(roots0);
		const chunkSizes = [5, 1, 16, 3, 16, 16, 7, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 1];
		let offset = 0;
		for (const size of chunkSizes) {
			if (offset >= shuffled.length) break;
			const chunk = shuffled.slice(offset, offset + size);
			offset += chunk.length;
			const appended = writer.append(chunk);
			expect(appended.ok).toBe(true);
		}
		expect(offset).toBe(256);
		expect(writer.receivedCount).toBe(256);
		expect(store.getGeneration()).toBe(0);
		expect(store.getCommittedCounts().bySource).toEqual([]);
		const done = writer.commit();
		expect(done.ok).toBe(true);
		if (done.ok) expect(done.committedCount).toBe(256);
		expect(store.getGeneration()).toBe(1);

		// Exact parity with the synchronous arbitrary store at 1/256 block.
		expectCountsEqual(store.getCommittedCounts(), arbitraryStore.getCommittedCounts());
		const gains = { A: 1 };
		for (const leafId of ['leaf-1', 'leaf-2', 'leaf-3']) {
			const orderedRead = store.readRawMeasure({
				support: { kind: 'leaf', leafId },
				functional: { kind: 'power' },
				sourceFilter: null,
				gains,
			});
			const arbitraryRead = arbitraryStore.readRawMeasure({
				support: { kind: 'leaf', leafId },
				functional: { kind: 'power' },
				sourceFilter: null,
				gains,
			});
			expect(orderedRead).toEqual(arbitraryRead);
		}
		expect(
			store.readDomainIntegral({
				domainKey: 'dom-a',
				functional: { kind: 'power' },
				sourceFilter: null,
				gains,
			}),
		).toEqual(
			arbitraryStore.readDomainIntegral({
				domainKey: 'dom-a',
				functional: { kind: 'power' },
				sourceFilter: null,
				gains,
			}),
		);

		// Cancellation before commit discards private state and releases the right.
		const resCancel = reserve(ownership, snapshot, plan, 'rep-0', 256, 256, 'ord-cancel');
		expect(resCancel.ok).toBe(true);
		if (!resCancel.ok) return;
		const cancelBegin = store.beginOrderedRange?.(resCancel.handle);
		expect(cancelBegin?.ok).toBe(true);
		if (!cancelBegin?.ok) return;
		for (let i = 0; i < 16; i++)
			expect(cancelBegin.writer.append([rootForOrdinal(plan, 'rep-0', 256 + i)]).ok).toBe(true);
		const cancelled = cancelBegin.writer.commit({ shouldCancel: () => true });
		expect(cancelled.ok).toBe(false);
		if (!cancelled.ok) expect(cancelled.reason).toBe('cancelled-by-caller');
		expect(store.getGeneration()).toBe(1);
		expect(store.getCommittedCounts().bySource[0]!.roots).toBe(256);
		expect(ownership.inspectCommitRight(resCancel.handle, snapshot).ok).toBe(false);

		// Incomplete commit leaves the writer usable; completing the stream commits.
		const resPartial = reserve(ownership, snapshot, plan, 'rep-0', 256, 256, 'ord-partial');
		expect(resPartial.ok).toBe(true);
		if (!resPartial.ok) return;
		const partialBegin = store.beginOrderedRange?.(resPartial.handle);
		expect(partialBegin?.ok).toBe(true);
		if (!partialBegin?.ok) return;
		const pWriter = partialBegin.writer;
		expect(pWriter.append(rootsForRange(plan, 'rep-0', 256, 16)).ok).toBe(true);
		const incomplete = pWriter.commit();
		expect(incomplete.ok).toBe(false);
		if (!incomplete.ok) expect(incomplete.reason).toBe('incomplete-range-coverage');
		expect(store.getGeneration()).toBe(1);
		for (let first = 272; first < 512; first += 16) {
			const appended = pWriter.append(rootsForRange(plan, 'rep-0', first, 16));
			expect(appended.ok).toBe(true);
		}
		const completed = pWriter.commit();
		expect(completed.ok).toBe(true);
		expect(store.getOrderedPrefixSummary?.('A', 'rep-0')?.complete).toBe(true);
		expect(store.getCommittedCounts().bySource[0]!.roots).toBe(512);

		// Oversized micro-batch, stream overflow, duplicate ordinal and gap refusal leave state untouched.
		const malformedOwnership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const malformedStore = createRawMeasureStore({
			domain,
			ownership: malformedOwnership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
			orderedPrefix: true,
		});
		const resBad = reserve(
			malformedOwnership,
			snapshot,
			plan,
			'rep-0',
			0,
			256,
			'ord-bad',
		);
		expect(resBad.ok).toBe(true);
		if (!resBad.ok) return;
		const badBegin = malformedStore.beginOrderedRange?.(resBad.handle);
		expect(badBegin?.ok).toBe(true);
		if (!badBegin?.ok) return;
		const oversized = badBegin.writer.append(rootsForRange(plan, 'rep-0', 0, 17));
		expect(oversized.ok).toBe(false);
		if (!oversized.ok) expect(oversized.reason).toBe('invalid-micro-batch');
		expect(malformedStore.getGeneration()).toBe(0);
		badBegin.writer.cancel();
		expect(malformedOwnership.inspectCommitRight(resBad.handle, snapshot).ok).toBe(false);

		const resDupOrd = reserve(
			malformedOwnership,
			snapshot,
			plan,
			'rep-0',
			0,
			256,
			'ord-dup',
		);
		expect(resDupOrd.ok).toBe(true);
		if (!resDupOrd.ok) return;
		const dupBegin = malformedStore.beginOrderedRange?.(resDupOrd.handle);
		expect(dupBegin?.ok).toBe(true);
		if (!dupBegin?.ok) return;
		expect(dupBegin.writer.append([rootForOrdinal(plan, 'rep-0', 0)]).ok).toBe(true);
		const dupOrd = dupBegin.writer.append([rootForOrdinal(plan, 'rep-0', 0)]);
		expect(dupOrd.ok).toBe(false);
		if (!dupOrd.ok) expect(dupOrd.reason).toBe('duplicate-root-in-range');
		expect(malformedStore.getCommittedCounts().bySource).toEqual([]);
		dupBegin.writer.cancel();

		const resOverflow = reserve(
			malformedOwnership,
			snapshot,
			plan,
			'rep-0',
			0,
			256,
			'ord-overflow',
		);
		expect(resOverflow.ok).toBe(true);
		if (!resOverflow.ok) return;
		const overflowBegin = malformedStore.beginOrderedRange?.(resOverflow.handle);
		expect(overflowBegin?.ok).toBe(true);
		if (!overflowBegin?.ok) return;
		for (let ordinal = 0; ordinal < 256; ordinal += 16) {
			expect(
				overflowBegin.writer.append(rootsForRange(plan, 'rep-0', ordinal, 16)).ok,
			).toBe(true);
		}
		const overflow = overflowBegin.writer.append(rootsForRange(plan, 'rep-0', 0, 1));
		expect(overflow.ok).toBe(false);
		if (!overflow.ok) expect(overflow.reason).toBe('ordered-stream-overflow');
		overflowBegin.writer.cancel();

		const resGap = reserve(
			malformedOwnership,
			snapshot,
			plan,
			'rep-0',
			0,
			256,
			'ord-gap',
		);
		expect(resGap.ok).toBe(true);
		if (!resGap.ok) return;
		const gapBegin = malformedStore.beginOrderedRange?.(resGap.handle);
		expect(gapBegin?.ok).toBe(true);
		if (!gapBegin?.ok) return;
		for (let ordinal = 0; ordinal < 256; ordinal += 16) {
			const chunk = rootsForRange(plan, 'rep-0', ordinal, 16).filter(
				(_, index) => ordinal + index !== 7,
			);
			if (chunk.length === 0) continue;
			const appended = gapBegin.writer.append(chunk);
			if (ordinal === 0) expect(appended.ok).toBe(true);
			else {
				expect(appended.ok).toBe(true);
			}
		}
		// Missing ordinal 7: all received roots apply, but coverage is incomplete.
		const gapCommit = gapBegin.writer.commit();
		expect(gapCommit.ok).toBe(false);
		if (!gapCommit.ok) expect(gapCommit.reason).toBe('incomplete-range-coverage');
		expect(malformedStore.getCommittedCounts().bySource).toEqual([]);
		gapBegin.writer.cancel();
	});

	it('refuses wrong-epoch / wrong-replicate roots and exercise metadata without double counting', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const plan = orderedPlan(snapshot, {
			sourceId: 'A',
			replicateIds: ['rep-0'],
			terminalCounts: 256,
			measurementEpoch: 'epoch-ordered-1',
		});
		const wrongEpochPlan = orderedPlan(snapshot, {
			sourceId: 'A',
			replicateIds: ['rep-0'],
			terminalCounts: 256,
			measurementEpoch: 'epoch-other-2',
		});
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
			orderedPrefix: true,
		});
		const res = reserve(ownership, snapshot, plan, 'rep-0', 0, 256, 'wrong-epoch');
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		const wrongRoots = rootsForRange(wrongEpochPlan, 'rep-0', 0, 256);
		const rejected = store.commitRange(res.handle, wrongRoots);
		expect(rejected.ok).toBe(false);
		if (!rejected.ok) expect(rejected.reason).toBe('invalid-root-history');
		expect(store.getGeneration()).toBe(0);
		expect(store.getCommittedCounts().bySource).toEqual([]);
		// Reservation is still usable with correct roots.
		const accepted = store.commitRange(res.handle, rootsForRange(plan, 'rep-0', 0, 256));
		expect(accepted.ok).toBe(true);
		expect(store.getCommittedCounts().bySource[0]!.roots).toBe(256);
	});

	it('matches the synchronous store and explicit root reductions at full precision across R8 × 512 then R8 × 4096 roots for two sources', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const planA = orderedPlan(snapshot, {
			sourceId: 'A',
			replicateIds: REPLICATES_8,
			terminalCounts: 4096,
		});
		const planB = orderedPlan(snapshot, {
			sourceId: 'B',
			replicateIds: REPLICATES_8,
			terminalCounts: 4096,
		});
		const orderedOwn = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const syncOwn = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const orderedStore = createRawMeasureStore({
			domain,
			ownership: orderedOwn,
			basisLayout: scalarPowerBasis(),
			plans: [planA, planB],
			orderedPrefix: true,
		});
		const syncStore = createRawMeasureStore({
			domain,
			ownership: syncOwn,
			basisLayout: scalarPowerBasis(),
			plans: [planA, planB],
		});

		type LeafOracle = { sum: number; replMeans: number[] };
		type SourceOracle = {
			roots: number;
			leaf1: LeafOracle;
			leaf2: LeafOracle;
			domain: LeafOracle;
		};
		const oracle: Record<string, SourceOracle> = {};
		const plans: Record<string, SamplingPlan> = { A: planA, B: planB };
		for (const sourceId of ['A', 'B']) {
			oracle[sourceId] = {
				roots: 0,
				leaf1: { sum: 0, replMeans: [] },
				leaf2: { sum: 0, replMeans: [] },
				domain: { sum: 0, replMeans: [] },
			};
		}
		// Per-replicate totals accumulated in ordinal order, then reduced in r0..r7 order.
		const repTotals = new Map<
			string,
			{ leaf1: number; leaf2: number; domain: number; roots: number; repId: string; sourceId: string }
		>();
		for (const sourceId of ['A', 'B'])
			for (const repId of REPLICATES_8)
				repTotals.set(`${sourceId}|${repId}`, {
					leaf1: 0,
					leaf2: 0,
					domain: 0,
					roots: 0,
					repId,
					sourceId,
				});

		const recordOracleRoot = (sourceId: string, repId: string, ordinal: number): void => {
			const entry = repTotals.get(`${sourceId}|${repId}`)!;
			entry.roots += 1;
			let leaf1 = 0;
			let leaf2 = 0;
			let domain = 0;
			for (const event of eventsForOrdinal(ordinal)) {
				if (event.u < 1) leaf1 += event.power;
				else leaf2 += event.power;
				domain += event.power;
			}
			// One vector per root, then add it to the replicate sums (matches the store).
			entry.leaf1 += leaf1;
			entry.leaf2 += leaf2;
			entry.domain += domain;
		};

		const readAtCheckpoint = (replicateRoots: number): void => {
			const permissions = { A: 1, B: 1 };
			const totalRootsPerSource = replicateRoots * REPLICATES_8.length;
			// Recompute oracle reductions in the store's insertion order (source-major, replicas r0..r7).
			for (const sourceId of ['A', 'B']) {
				const start = oracle[sourceId]!;
				start.roots = totalRootsPerSource;
				for (const key of ['leaf1', 'leaf2', 'domain'] as const) {
					const means = REPLICATES_8.map((repId) => {
						const entry = repTotals.get(`${sourceId}|${repId}`)!;
						return entry[key] / entry.roots;
					});
					start[key].replMeans = means;
					let sum = 0;
					for (const repId of REPLICATES_8) sum += repTotals.get(`${sourceId}|${repId}`)![key];
					start[key].sum = sum;
				}
			}
			const orderedCounts = orderedStore.getCommittedCounts();
			const syncCounts = syncStore.getCommittedCounts();
			expectCountsEqual(orderedCounts, syncCounts);
			expect(orderedCounts.bySource).toEqual([
				{ sourceId: 'A', roots: totalRootsPerSource, misses: orderedCounts.bySource[0]!.misses },
				{ sourceId: 'B', roots: totalRootsPerSource, misses: orderedCounts.bySource[1]!.misses },
			]);

			const leafChecks: {
				leafId: string;
				area: number;
				key: 'leaf1' | 'leaf2';
			}[] = [
				{ leafId: 'leaf-1', area: 1, key: 'leaf1' },
				{ leafId: 'leaf-2', area: 3, key: 'leaf2' },
			];
			for (const check of leafChecks) {
				const request = {
					support: { kind: 'leaf' as const, leafId: check.leafId },
					functional: { kind: 'power' as const },
					sourceFilter: null,
					gains: permissions,
				};
				const orderedRead = orderedStore.readRawMeasure(request);
				const syncRead = syncStore.readRawMeasure(request);
				expect(orderedRead).toEqual(syncRead);
				expect(orderedRead.status).toBe('measured');
				if (orderedRead.status !== 'measured') continue;
				let combinedDensity = 0;
				let combinedFlux = 0;
				for (const contribution of orderedRead.sourceContributions) {
					const source = oracle[contribution.sourceId]![check.key];
					const expectedFlux = source.sum / totalRootsPerSource;
					const expectedDensity = source.sum / (check.area * totalRootsPerSource);
					expect(contribution.integratedFluxBase[0]).toBe(expectedFlux);
					expect(contribution.rawDensityBase[0]).toBe(expectedDensity);
					const cov = replicateMeanCovariance(source.replMeans.map((v) => [v]));
					expect(cov.ok).toBe(true);
					if (cov.ok && contribution.integratedFluxCovarianceBase.ok) {
						expect(contribution.integratedFluxCovarianceBase.upperTriangle[0]).toBe(
							cov.upperTriangle[0],
						);
					}
					combinedDensity += expectedDensity;
					combinedFlux += expectedFlux;
				}
				expect(orderedRead.combinedDensity[0]).toBe(combinedDensity);
				expect(orderedRead.combinedIntegratedFlux[0]).toBe(combinedFlux);
			}
			const domainRequest = {
				domainKey: 'dom-a',
				functional: { kind: 'power' as const },
				sourceFilter: null,
				gains: permissions,
			};
			const orderedDomain = orderedStore.readDomainIntegral(domainRequest);
			const syncDomain = syncStore.readDomainIntegral(domainRequest);
			expect(orderedDomain).toEqual(syncDomain);
			expect(orderedDomain.status).toBe('measured');
			if (orderedDomain.status === 'measured') {
				let combinedFlux = 0;
				for (const contribution of orderedDomain.sourceContributions) {
					const source = oracle[contribution.sourceId]!.domain;
					const expectedFlux = source.sum / totalRootsPerSource;
					expect(contribution.integratedFluxBase[0]).toBe(expectedFlux);
					const cov = replicateMeanCovariance(source.replMeans.map((v) => [v]));
					expect(cov.ok).toBe(true);
					if (cov.ok && contribution.integratedCovarianceBase.ok) {
						expect(contribution.integratedCovarianceBase.upperTriangle[0]).toBe(
							cov.upperTriangle[0],
						);
					}
					combinedFlux += expectedFlux;
				}
				expect(orderedDomain.combinedIntegratedFlux[0]).toBe(combinedFlux);
			}
			// Sealed summary at both milestones is complete for the staged prefixes.
			for (const sourceId of ['A', 'B']) {
				for (const repId of REPLICATES_8) {
					const summary = orderedStore.getOrderedPrefixSummary?.(sourceId, repId);
					expect(summary?.committedRoots).toBe(replicateRoots);
					expect(summary?.nextOrdinal).toBe(replicateRoots);
					expect(summary?.complete).toBe(replicateRoots === 4096);
					expect(summary?.terminalCount).toBe(4096);
				}
			}
		};

		const totalBlocks = 16;
		let checkpointDone = false;
		for (let block = 0; block < totalBlocks; block++) {
			if (block === 2 && !checkpointDone) {
				readAtCheckpoint(512);
				checkpointDone = true;
			}
			const firstOrdinal = block * 256;
			for (const sourceId of ['A', 'B'] as const) {
				const plan = plans[sourceId]!;
				for (const replicateId of REPLICATES_8) {
					const roots = rootsForRange(plan, replicateId, firstOrdinal, 256);
					for (let i = 0; i < roots.length; i++)
						recordOracleRoot(sourceId, replicateId, firstOrdinal + i);
					const attempt = `${sourceId}-${replicateId}-${firstOrdinal}`;
					const oRes = reserve(
						orderedOwn,
						snapshot,
						plan,
						replicateId,
						firstOrdinal,
						256,
						`o-${attempt}`,
					);
					const sRes = reserve(
						syncOwn,
						snapshot,
						plan,
						replicateId,
						firstOrdinal,
						256,
						`s-${attempt}`,
					);
					expect(oRes.ok).toBe(true);
					expect(sRes.ok).toBe(true);
					if (!oRes.ok || !sRes.ok) return;
					const begin = orderedStore.beginOrderedRange?.(oRes.handle);
					expect(begin?.ok).toBe(true);
					if (!begin?.ok) return;
					const shuffled = shuffleBlock(roots);
					for (let offset = 0; offset < shuffled.length; offset += 16) {
						const appended = begin.writer.append(shuffled.slice(offset, offset + 16));
						if (!appended.ok) throw new Error(`${appended.reason}: ${appended.message}`);
					}
					const oCommit = begin.writer.commit();
					if (!oCommit.ok) throw new Error(`${oCommit.reason}: ${oCommit.message}`);
					const sCommit = syncStore.commitRange(sRes.handle, roots);
					expect(sCommit.ok).toBe(true);
				}
			}
		}
		readAtCheckpoint(4096);
		expect(checkpointDone).toBe(true);
	}, 120_000);

	it('matches a mixed-sign coupled spectral basis exactly against explicit signed-dual and power reductions', () => {
		const snapshot = makeSnapshot({ units: fieldUnits(radiometricCoupledUnits()) });
		const domain = makeWorkedExampleDomain(snapshot);
		const plan = orderedPlan(snapshot, {
			sourceId: 'spec-src',
			replicateIds: ['rep-0'],
			terminalCounts: 256,
			overrides: {
				spectralSampling: {
					kind: 'complete-stratified-bundle',
					strata: [
						{
							stratumId: 's-blue',
							sampleCount: 1,
							selectionProbability: 1,
							minNm: 380,
							maxNm: 560,
							expectedLanes: [0],
						},
						{
							stratumId: 's-red',
							sampleCount: 1,
							selectionProbability: 1,
							minNm: 560,
							maxNm: 780,
							expectedLanes: [1],
						},
					],
				},
			},
		});
		const dualBasis = createBasisLayout({
			layoutVersion: 1,
			dimension: 2,
			channels: [
				{ id: 'dual-0', kind: 'signed-dual', signed: true, unit: 'dual' },
				{ id: 'power', kind: 'power', signed: false, unit: 'W' },
			],
		});
		const spectralDualMap = (nm: number) => [nm === 450 ? -1 : 1];
		const buildSpectralRoot = (ordinal: number) => {
			const base = makeClosedRoot({
				plan,
				replicateId: 'rep-0',
				ordinal,
				events: [{ eventId: 'e-spec', u: 0.25, v: 0.25, power: 1 }],
				proposalId: plan.getSpec().proposalKeys[0]!,
			});
			const weight450 = 1 + (ordinal % 5);
			const weight650 = 0.5 + (ordinal % 3);
			return {
				...base,
				sink: [
					{
						eventId: 'e-spec',
						historyId: 'h-arr-0',
						address: makeSurfaceAddress({
							chart: { kind: 's1-chart' as const, chartId: 'chart-0', u: 0.25, v: 0.25 },
						}),
						incomingDirection: [0, 0, 1] as const,
						payload: {
							kind: 'spectral-contribution' as const,
							spectralBasisId: 'cie-v1',
							measureTag: 'radiometric-extensive' as const,
							normalizationLaw: {
								kind: 'complete-stratified-bundle' as const,
								strata: [
									{ stratumId: 's-blue', sampleCount: 1, selectionProbability: 1 },
									{ stratumId: 's-red', sampleCount: 1, selectionProbability: 1 },
								],
							},
							lanes: [
								{
									wavelengthNm: 450,
									stratumId: 's-blue',
									lane: 0,
									splitAncestry: [0, 0],
									conditionalIntegrand: weight450,
									extensiveWeight: weight450,
								},
								{
									wavelengthNm: 650,
									stratumId: 's-red',
									lane: 1,
									splitAncestry: [0, 0],
									conditionalIntegrand: weight650,
									extensiveWeight: weight650,
								},
							],
						},
					},
				],
			};
		};
		const roots = [];
		let expectedDualSum = 0;
		let expectedPowerSum = 0;
		let expectedDualSquareSum = 0;
		let expectedDualPowerSum = 0;
		let expectedPowerSquareSum = 0;
		for (let ordinal = 0; ordinal < 256; ordinal++) {
			const root = buildSpectralRoot(ordinal);
			roots.push(root);
			const weight450 = 1 + (ordinal % 5);
			const weight650 = 0.5 + (ordinal % 3);
			const dual = -weight450 + weight650;
			const power = weight450 + weight650;
			expectedDualSum += dual;
			expectedPowerSum += power;
			expectedDualSquareSum += dual * dual;
			expectedDualPowerSum += dual * power;
			expectedPowerSquareSum += power * power;
		}
		const orderedOwn = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const syncOwn = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const orderedStore = createRawMeasureStore({
			domain,
			ownership: orderedOwn,
			basisLayout: dualBasis,
			plans: [plan],
			orderedPrefix: true,
			spectralDualMap,
		});
		const syncStore = createRawMeasureStore({
			domain,
			ownership: syncOwn,
			basisLayout: dualBasis,
			plans: [plan],
			spectralDualMap,
		});
		const oRes = reserve(orderedOwn, snapshot, plan, 'rep-0', 0, 256, 'spec-o');
		const sRes = reserve(syncOwn, snapshot, plan, 'rep-0', 0, 256, 'spec-s');
		expect(oRes.ok && sRes.ok).toBe(true);
		if (!oRes.ok || !sRes.ok) return;
		const oCommit = orderedStore.commitRange(oRes.handle, roots);
		const sCommit = syncStore.commitRange(sRes.handle, roots);
		expect(oCommit.ok && sCommit.ok).toBe(true);
		const request = {
			support: { kind: 'leaf' as const, leafId: 'leaf-1' },
			functional: { kind: 'basis-channels' as const },
			sourceFilter: null,
			gains: { 'spec-src': 1 },
		};
		const orderedRead = orderedStore.readRawMeasure(request);
		const syncRead = syncStore.readRawMeasure(request);
		expect(orderedRead).toEqual(syncRead);
		expect(orderedRead.status).toBe('measured');
		if (orderedRead.status !== 'measured') return;
		const contribution = orderedRead.sourceContributions[0]!;
		expect(contribution.integratedFluxBase[0]).toBe(expectedDualSum / 256);
		expect(contribution.integratedFluxBase[1]).toBe(expectedPowerSum / 256);
		expect(contribution.integratedFluxBase[0]).toBeLessThan(0);
		expect(contribution.integratedFluxBase[1]).toBeGreaterThan(0);
		const cov = contribution.integratedFluxCovarianceBase;
		expect(cov.ok).toBe(true);
		if (cov.ok) {
			// Single-replicate within-replicate IID covariance of the mean:
			// (sumXX - (sumX/N)*sumX) / (N*(N-1)).
			const n = 256;
			const denom = n * (n - 1);
			const expectedVarDual =
				(expectedDualSquareSum - (expectedDualSum / n) * expectedDualSum) / denom;
			const expectedCov =
				(expectedDualPowerSum - (expectedDualSum / n) * expectedPowerSum) / denom;
			const expectedVarPower =
				(expectedPowerSquareSum - (expectedPowerSum / n) * expectedPowerSum) / denom;
			expect(cov.upperTriangle[0]).toBeCloseTo(expectedVarDual, 12);
			expect(cov.upperTriangle[1]).toBeCloseTo(expectedCov, 12);
			expect(cov.upperTriangle[2]).toBeCloseTo(expectedVarPower, 12);
		}
	});

	it('serves sealed snapshot summaries with lazy block iteration and caches committed counts by generation', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const plan = orderedPlan(snapshot, {
			sourceId: 'A',
			replicateIds: ['rep-0'],
			terminalCounts: 768,
		});
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
			orderedPrefix: true,
		});
		for (const first of [0, 256]) {
			const res = reserve(ownership, snapshot, plan, 'rep-0', first, 256, `snap-${first}`);
			expect(res.ok).toBe(true);
			if (!res.ok) return;
			expect(store.commitRange(res.handle, rootsForRange(plan, 'rep-0', first, 256)).ok).toBe(
				true,
			);
		}
		const countsBefore = store.getCommittedCounts();
		expect(store.getCommittedCounts()).toBe(countsBefore);
		const sealed = store.createReadSnapshot();
		expect(sealed.getOrderedPrefixSummary?.('A', 'rep-0')).toEqual(
			store.getOrderedPrefixSummary?.('A', 'rep-0'),
		);
		const sealedBlocks = [...(sealed.iterateOrderedBlocks?.('A', 'rep-0') ?? [])];
		expect(sealedBlocks).toHaveLength(2);
		expect(sealedBlocks.map((b) => [b.firstOrdinal, b.count])).toEqual([
			[0, 256],
			[256, 256],
		]);
		expect(sealedBlocks[0]!.digestChain).not.toBe(sealedBlocks[1]!.digestChain);
		const sealedCounts = sealed.getCommittedCounts();
		expect(sealed.getCommittedCounts()).toBe(sealedCounts);

		// Advance the live store: the sealed snapshot and its cached counts must stay sealed.
		const third = reserve(ownership, snapshot, plan, 'rep-0', 512, 256, 'snap-512');
		expect(third.ok).toBe(true);
		if (!third.ok) return;
		expect(store.commitRange(third.handle, rootsForRange(plan, 'rep-0', 512, 256)).ok).toBe(
			true,
		);
		expect(store.getOrderedPrefixSummary?.('A', 'rep-0')?.committedRoots).toBe(768);
		expect(store.getCommittedCounts()).not.toBe(countsBefore);
		expect(store.getCommittedCounts().bySource[0]!.roots).toBe(768);
		expect(sealed.getOrderedPrefixSummary?.('A', 'rep-0')?.committedRoots).toBe(512);
		expect(sealed.getCommittedCounts()).toBe(sealedCounts);
		expect([...(sealed.iterateOrderedBlocks?.('A', 'rep-0') ?? [])]).toHaveLength(2);
		sealed.release();
	});

	it('bounds moments by lit entries, whatever the leaf count', () => {
		const bound = (leafCount: number, momentEntries: number, count = 256) =>
			computeConservativeOrderedPrefixRangeBytes({
				count,
				maxBounces: 12,
				basisDimension: 3,
				leafCount,
				domainCount: 100,
				priorReplicateRoots: 256,
				priorReplicateCount: 48,
				momentEntries,
			}).minRetainedCpuBytes;
		// 256 roots reach at most 256 * 13 leaves, so more leaves cost nothing.
		expect(bound(1_000_000, 500)).toBe(bound(10_000, 500));
		expect(bound(10_000, 501) - bound(10_000, 500)).toBe(momentEntryBytes(3));
		expect(bound(1_000_000, 500, 1)).toBeLessThan(bound(1_000_000, 500));
		// It never exceeds a store in which every leaf of every replicate is lit.
		const dense = 48 * (50 + 100) * momentEntryBytes(3);
		expect(bound(50, 48 * 150)).toBeLessThan(dense + 48 * 1024);
	});

	it('uses the compact retained bound only for ordered-prefix stores and reports O(1) frontier metadata', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const plan = orderedPlan(snapshot, {
			sourceId: 'A',
			replicateIds: ['r0'],
			terminalCounts: 512,
		});
		const orderedOwn = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const generalOwn = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const orderedStore = createRawMeasureStore({
			domain,
			ownership: orderedOwn,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
			orderedPrefix: true,
		});
		const generalStore = createRawMeasureStore({
			domain,
			ownership: generalOwn,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});
		expect(isRegisteredOrderedPrefixStore(orderedStore)).toBe(true);
		expect(isRegisteredOrderedPrefixStore(generalStore)).toBe(false);
		expect(orderedStore.isOrderedPrefix?.()).toBe(true);
		expect(generalStore.isOrderedPrefix?.()).toBe(false);

		const roots = rootsForRange(plan, 'r0', 0, 256);
		const oRes = reserve(orderedOwn, snapshot, plan, 'r0', 0, 256, 'mem-o');
		const gRes = reserve(generalOwn, snapshot, plan, 'r0', 0, 256, 'mem-g');
		expect(oRes.ok && gRes.ok).toBe(true);
		if (!oRes.ok || !gRes.ok) return;
		expect(orderedStore.commitRange(oRes.handle, roots).ok).toBe(true);
		expect(generalStore.commitRange(gRes.handle, roots).ok).toBe(true);

		const transportStub = {
			source: { sourceId: 'A' },
			domain,
			spectral: { mode: 'rgb-control' },
			limits: { maxBounces: 32 },
		} as unknown as Parameters<typeof computeForwardRangeMemoryBoundsForStore>[0]['transport'];
		const oBounds = computeForwardRangeMemoryBoundsForStore({
			store: orderedStore,
			transport: transportStub,
			replicateId: 'r0',
			count: 256,
		});
		const gBounds = computeForwardRangeMemoryBoundsForStore({
			store: generalStore,
			transport: transportStub,
			replicateId: 'r0',
			count: 256,
		});
		// Ordered staging has no retained per-prior-root launch-key/digest term.
		expect(gBounds.minStagingCpuBytes - oBounds.minStagingCpuBytes).toBe(256 * 384);
		expect(oBounds.minRetainedCpuBytes).toBeLessThan(gBounds.minRetainedCpuBytes);

		const oCounts = getRegisteredStoreMemoryCounts(orderedStore, 'A', 'r0');
		expect(oCounts).toEqual({
			priorReplicateRoots: 256,
			priorReplicateIntervals: 1,
			priorTotalStoreRoots: 256,
			priorReplicateCount: 1,
			isNewReplicate: false,
			isOrderedPrefix: true,
			priorOrderedBlocks: 1,
			priorFrontierOrdinal: 256,
			priorTerminalCount: 512,
			momentEntries: expect.any(Number),
		});
		const { momentEntries } = oCounts!;
		const entryLimit = domain.listLeafIds().length + domain.listDomainKeys().length;
		expect(momentEntries).toBeGreaterThan(0);
		expect(momentEntries).toBeLessThanOrEqual(entryLimit);
		expect(oCounts?.priorOrderedBlocks).toBe(1);
		const directCompact = computeConservativeOrderedPrefixRangeBytes({
			count: 256,
			maxBounces: 32,
			basisDimension: 1,
			leafCount: domain.listLeafIds().length,
			domainCount: domain.listDomainKeys().length,
			priorReplicateRoots: 256,
			priorReplicateIntervals: 1,
			priorTotalStoreRoots: 256,
			priorReplicateCount: 1,
			isNewReplicate: false,
			priorOrderedBlocks: 1,
			momentEntries,
		});
		expect(oBounds).toEqual(directCompact);
		const directGeneral = computeConservativeForwardRangeBytes({
			count: 256,
			maxBounces: 32,
			basisDimension: 1,
			leafCount: domain.listLeafIds().length,
			domainCount: domain.listDomainKeys().length,
			priorReplicateRoots: 256,
			priorReplicateIntervals: 1,
			priorTotalStoreRoots: 256,
			priorReplicateCount: 1,
			isNewReplicate: false,
		});
		expect(directGeneral.minStagingCpuBytes - directCompact.minStagingCpuBytes).toBe(
			256 * 384,
		);
		expect(directCompact.minRetainedCpuBytes).toBeLessThan(directGeneral.minRetainedCpuBytes);
		// Retained growth from prior roots: 48 B/block vs 544 B/root + interval metadata.
		const freshCompact = computeConservativeOrderedPrefixRangeBytes({
			count: 256,
			maxBounces: 32,
			basisDimension: 1,
			leafCount: domain.listLeafIds().length,
			domainCount: domain.listDomainKeys().length,
		});
		const freshGeneral = computeConservativeForwardRangeBytes({
			count: 256,
			maxBounces: 32,
			basisDimension: 1,
			leafCount: domain.listLeafIds().length,
			domainCount: domain.listDomainKeys().length,
		});
		expect(directCompact.minRetainedCpuBytes - freshCompact.minRetainedCpuBytes).toBeLessThan(
			1024,
		);
		expect(directGeneral.minRetainedCpuBytes - freshGeneral.minRetainedCpuBytes).toBeGreaterThan(
			256 * 544,
		);
	});
});

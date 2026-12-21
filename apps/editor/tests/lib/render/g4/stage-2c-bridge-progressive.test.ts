import { describe, expect, it } from 'vitest';
import { admitClosedRootHistory } from '$lib/render/g4/incident-history';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import {
	createReceiverMesh,
	createReceiverMeshFromDomain,
	refineReceiverMesh,
} from '$lib/render/g4/receiver-coverage';
import { makeReceiverLeaf } from './receiver-test-helpers';
import {
	createDefaultBandwidthPlan,
	evaluateBandwidthSchedule,
} from '$lib/render/g4/receiver-bandwidth';
import {
	reconstructReceiverFieldFromRaw,
	resolveReceiverHistoryFromClosedRoots,
	resolveReceiverRootFragment,
	verifyRawReceiverFieldScaling,
	verifyReconstructedFieldScaling,
} from '$lib/render/g4/receiver-bridge';
import {
	createProgressiveReceiverSession,
	estimateProgressiveSessionBytes,
} from '$lib/render/g4/receiver-progressive';
import { createWs6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import {
	evaluateFinalBandwidthKde,
	runProgressiveKde,
} from '$lib/render/g4/receiver-controls';
import {
	replayRefinementByEvents,
	replayRefinementMassOnly,
	rebinCellRecordsFromHistory,
	reconstructReplayedField,
} from '$lib/render/g4/receiver-replay';
import {
	HALL_TRIAL_CEILINGS,
	makeClosedRoot,
	makeSamplingPlan,
	makeSnapshot,
	makeWorkedExampleDomain,
	rgbPlusPowerBasis,
	scalarPowerBasis,
} from './g4-fixtures';

function makeFixture(rootCount = 4, planRootsPerReplicate = 16) {
	const snapshot = makeSnapshot();
	const domain = makeWorkedExampleDomain(snapshot);
	const meshResult = createReceiverMeshFromDomain(domain);
	expect(meshResult.ok).toBe(true);
	if (!meshResult.ok) throw new Error(meshResult.message);
	const mesh = meshResult.mesh;
	const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
	const capacity = createOpticalCapacity();
	const layout = scalarPowerBasis();
	const plan = makeSamplingPlan(snapshot, {
		sourceId: 'A',
		baseGain: 3,
		...(planRootsPerReplicate !== 16
			? {
					plannedIntervals: [
						{
							replicateId: 'rep-0',
							sequenceId: 'seq-0',
							firstOrdinal: 0,
							count: planRootsPerReplicate,
							samplingLaw: { kind: 'iid' as const, lawKey: 'iid-v1' },
						},
					],
				}
			: {}),
	});
	const closedRoots = [];
	for (let ordinal = 0; ordinal < rootCount; ordinal++) {
		const raw = makeClosedRoot({
			plan,
			ordinal,
			events: [
				{
					eventId: `e-${ordinal}-a`,
					u: 0.25 + 0.1 * (ordinal % 3),
					v: 0.5,
					power: 1 + ordinal,
				},
				{
					eventId: `e-${ordinal}-b`,
					u: 1.5,
					v: 0.25 + 0.1 * (ordinal % 2),
					power: 0.5 + ordinal,
				},
			],
		});
		const admitted = admitClosedRootHistory(raw, plan, domain);
		expect(admitted.ok).toBe(true);
		if (!admitted.ok) throw new Error(JSON.stringify(admitted.issues));
		closedRoots.push(admitted.value);
	}
	return { snapshot, domain, mesh, ownership, capacity, layout, plan, closedRoots };
}

function sessionOptions(
	fixture: ReturnType<typeof makeFixture>,
	overrides: Record<string, unknown> = {},
) {
	return {
		mesh: fixture.mesh,
		layout: fixture.layout,
		sourceUnits: fixture.snapshot.units.source,
		sources: [{ sourceId: 'A', baseGain: 3, roots: fixture.closedRoots.length }],
		method: 'neumann-diffusion' as const,
		ownership: fixture.ownership,
		snapshot: fixture.snapshot,
		capacity: fixture.capacity,
		maxEventCount: 16,
		maxRootScoreEntries: 64,
		...overrides,
	};
}

describe('Stage 2c bridge, C3/C9 milestones and progressive lifecycle', () => {
	it('resolves Stage 2a closed roots with exact factor-of-N scaling and rejects tampered raw fields', () => {
		const fixture = makeFixture(4);
		const resolved = resolveReceiverHistoryFromClosedRoots({
			mesh: fixture.mesh,
			closedRoots: fixture.closedRoots,
			layout: fixture.layout,
			sourceUnits: fixture.snapshot.units.source,
			sourceBaseGains: { A: 3 },
		});
		expect(resolved.ok).toBe(true);
		if (!resolved.ok) return;
		const rawScaling = verifyRawReceiverFieldScaling(resolved.history.rawField);
		expect(rawScaling.ok).toBe(true);
		expect(rawScaling.checkedCells).toBeGreaterThan(0);
		expect(resolved.history.rootsBySource.A).toBe(4);
		expect(resolved.history.events.length).toBe(8);
		const reconstructed = reconstructReceiverFieldFromRaw({
			mesh: fixture.mesh,
			rawField: resolved.history.rawField,
			gains: { A: 3 },
			method: 'neumann-diffusion',
		});
		expect(reconstructed.ok).toBe(true);
		if (!reconstructed.ok) return;
		expect(reconstructed.scaling?.ok).toBe(true);
		expect(
			verifyReconstructedFieldScaling(resolved.history.rawField, reconstructed.field).ok,
		).toBe(true);
		// Per-root mean flux: totalFluxBase = Σ area · density (not multiplied by roots).
		const source = reconstructed.field.sources.A!;
		expect(source.roots).toBe(4);
		expect(source.totalFluxBase[0]).toBeCloseTo(
			Object.values(reconstructed.field.cells).reduce(
				(sum, cell) => sum + cell.coveredAreaM2 * cell.perSource.A!.densityBase[0]!,
				0,
			),
			9,
		);
		// Tamper with raw fluxBase: the bridge must withhold before reconstruction.
		const tampered = structuredClone(resolved.history.rawField);
		const firstCell = Object.values(tampered.cells)[0]!;
		const mutableFlux = firstCell.perSource.A!.fluxBase as number[];
		mutableFlux[0] = mutableFlux[0]! * 2 + 1;
		const rejected = reconstructReceiverFieldFromRaw({
			mesh: fixture.mesh,
			rawField: tampered,
			gains: { A: 3 },
			method: 'neumann-diffusion',
		});
		expect(rejected.ok).toBe(false);
		if (!rejected.ok) expect(rejected.reason).toBe('raw-field-scaling-mismatch');
	});

	it('C3: chunk-split and monolithic progressive milestones produce identical reconstructed fields', () => {
		const fixture = makeFixture(4);
		const bandwidthPlan = createDefaultBandwidthPlan(fixture.mesh, {
			mode: 'feature-half',
			nRef: 4,
			floorRadiusM: 0.1,
			ceilingRadiusM: 4,
		});
		const split = createProgressiveReceiverSession(
			sessionOptions(fixture, { bandwidthPlan }),
		);
		expect(split.ok).toBe(true);
		if (!split.ok) return;
		const splitSession = split.session;
		expect(
			splitSession.beginChunk({
				sourceId: 'A',
				replicateId: 'rep-0',
				firstOrdinal: 0,
				count: 2,
			}).ok,
		).toBe(true);
		expect(splitSession.addRoot(fixture.closedRoots[0]!).ok).toBe(true);
		expect(splitSession.addRoot(fixture.closedRoots[1]!).ok).toBe(true);
		expect(splitSession.settleChunk()).toMatchObject({ ok: true, status: 'committed' });
		const firstMilestone = splitSession.publishMilestone({ milestoneId: 'm1' });
		expect(firstMilestone.ok).toBe(true);
		if (!firstMilestone.ok) return;
		expect(firstMilestone.rootsBySource.A).toBe(2);
		expect(
			splitSession.beginChunk({
				sourceId: 'A',
				replicateId: 'rep-0',
				firstOrdinal: 2,
				count: 2,
			}).ok,
		).toBe(true);
		expect(splitSession.addRoot(fixture.closedRoots[2]!).ok).toBe(true);
		expect(splitSession.addRoot(fixture.closedRoots[3]!).ok).toBe(true);
		expect(splitSession.settleChunk()).toMatchObject({ ok: true, status: 'committed' });
		const splitMilestone = splitSession.publishMilestone({ milestoneId: 'm2' });
		expect(splitMilestone.ok).toBe(true);
		if (!splitMilestone.ok) return;
		expect(splitMilestone.rootsBySource.A).toBe(4);

		const mono = createProgressiveReceiverSession(
			sessionOptions(fixture, { bandwidthPlan }),
		);
		expect(mono.ok).toBe(true);
		if (!mono.ok) return;
		const monoSession = mono.session;
		expect(
			monoSession.beginChunk({
				sourceId: 'A',
				replicateId: 'rep-0',
				firstOrdinal: 0,
				count: 4,
			}).ok,
		).toBe(true);
		for (const root of fixture.closedRoots) expect(monoSession.addRoot(root).ok).toBe(true);
		expect(monoSession.settleChunk()).toMatchObject({ ok: true, status: 'committed' });
		const monoMilestone = monoSession.publishMilestone({ milestoneId: 'm1' });
		expect(monoMilestone.ok).toBe(true);
		if (!monoMilestone.ok) return;
		expect(splitMilestone.field.cells).toEqual(monoMilestone.field.cells);
		expect(splitMilestone.field.sources).toEqual(monoMilestone.field.sources);
		expect(splitMilestone.rawField.cells).toEqual(monoMilestone.rawField.cells);
		expect(splitMilestone.rawField.sources).toEqual(monoMilestone.rawField.sources);
		expect(splitMilestone.field.diagnostics).toEqual(monoMilestone.field.diagnostics);
	});

	it('C9: full-history bandwidth re-evaluation matches the final schedule and avoids progressive-KDE drift', () => {
		const fixture = makeFixture(4);
		const bandwidthPlan = createDefaultBandwidthPlan(fixture.mesh, {
			mode: 'feature-half',
			nRef: 4,
			floorRadiusM: 0.1,
			ceilingRadiusM: 4,
		});
		const created = createProgressiveReceiverSession(
			sessionOptions(fixture, { bandwidthPlan }),
		);
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		const session = created.session;
		const radii: number[] = [];
		for (let chunk = 0; chunk < 2; chunk++) {
			expect(
				session.beginChunk({
					sourceId: 'A',
					replicateId: 'rep-0',
					firstOrdinal: chunk * 2,
					count: 2,
				}).ok,
			).toBe(true);
			expect(session.addRoot(fixture.closedRoots[chunk * 2]!).ok).toBe(true);
			expect(session.addRoot(fixture.closedRoots[chunk * 2 + 1]!).ok).toBe(true);
			expect(session.settleChunk().ok).toBe(true);
			const published = session.publishMilestone();
			expect(published.ok).toBe(true);
			if (!published.ok) return;
			const roots = (chunk + 1) * 2;
			for (const cellId of published.field.cellIds) {
				const expected = evaluateBandwidthSchedule(bandwidthPlan, cellId, roots);
				expect(published.field.sources.A!.bandwidthRadiusMByCell[cellId]).toBeCloseTo(
					expected.radiusM,
					12,
				);
			}
			radii.push(published.field.sources.A!.bandwidthRadiusMByCell[published.field.cellIds[0]!]!);
		}
		expect(radii[1]).toBeLessThan(radii[0]!);
		// Negative control: Stage 2b progressive KDE blends historical bandwidths and drifts.
		const schedule = { z0M2: 0.09, zMinM2: 1e-6, nRef: 1000 };
		const sigma = 0.02;
		const fluxSpot = (_radiusM: number, supportAreaM2: number) =>
			1 - Math.exp(-(supportAreaM2 / Math.PI) / (2 * sigma * sigma));
		const splitKde = runProgressiveKde(schedule, 4000, [1000, 1000, 1000, 1000], fluxSpot);
		const finalKde = evaluateFinalBandwidthKde(schedule, 4000, fluxSpot);
		const drift = Math.abs(splitKde.estimate / finalKde.estimate - 1);
		expect(drift).toBeGreaterThan(0.05);
		// Our milestone uses the full-history schedule at N=4 with zero drift.
		const finalRadius = evaluateBandwidthSchedule(bandwidthPlan, fixture.mesh.cells[0]!.cellId, 4);
		expect(radii[1]).toBeCloseTo(finalRadius.radiusM, 12);
	});

	it('meters old+new swap coexistence, refuses over-ceiling sessions before allocation, and retires synchronously on external release', () => {
		const fixture = makeFixture(4);
		const estimate = estimateProgressiveSessionBytes({
			mesh: fixture.mesh,
			dimension: 1,
			sourceCount: 1,
			plannedRootsTotal: 4,
			maxEventCount: 16,
			maxRootScoreEntries: 64,
		});
		expect(estimate.cpu).toBeGreaterThan(0);
		expect(estimate.cpu).toBe(
			estimate.breakdown.fluxArrays +
				estimate.breakdown.eventStore +
				estimate.breakdown.rootScoreTable +
				estimate.breakdown.mesh +
				estimate.breakdown.wrapper,
		);
		expect(estimate.typedArrayBytes + estimate.metadataBytes).toBe(estimate.cpu);
		expect(estimate.breakdown.wrapper).toBe(0);
		// Optional receiver wrapper bytes are charged with the mesh before allocation.
		const wrappedEstimate = estimateProgressiveSessionBytes({
			mesh: fixture.mesh,
			dimension: 1,
			sourceCount: 1,
			plannedRootsTotal: 4,
			maxEventCount: 16,
			maxRootScoreEntries: 64,
			wrapperBytes: 1234.4,
		});
		expect(wrappedEstimate.breakdown.wrapper).toBe(1235);
		expect(wrappedEstimate.cpu - estimate.cpu).toBe(1235);
		expect(wrappedEstimate.metadataBytes - estimate.metadataBytes).toBe(1235);
		// Pre-allocation refusal: tiny capacity refuses before any typed array is allocated.
		const tiny = createOpticalCapacity({ cpu: 64, gpu: 0 });
		const refused = createProgressiveReceiverSession(
			sessionOptions(fixture, { capacity: tiny }),
		);
		expect(refused.ok).toBe(false);
		if (!refused.ok) {
			expect(refused.reason).toBe('allocation-refused');
			expect(refused.stage).toBe('capacity');
			expect(refused.requiredBytes).toBe(estimate.cpu);
		}
		expect(tiny.stats().used).toEqual({ cpu: 0, gpu: 0 });
		expect(tiny.stats().peak).toEqual({ cpu: 0, gpu: 0 });

		const wrappedSession = createProgressiveReceiverSession(
			sessionOptions(fixture, { wrapperBytes: 1234 }),
		);
		expect(wrappedSession.ok).toBe(true);
		if (!wrappedSession.ok) return;
		expect(wrappedSession.session.getStatus().sessionBytes).toBe(estimate.cpu + 1234);
		expect(wrappedSession.session.getStatus().ledgerBytes).toBe(estimate.cpu + 1234);
		// Release the wrapper-charged probe so the capacity assertions below see one session.
		expect(wrappedSession.session.release().ok).toBe(true);

		const created = createProgressiveReceiverSession(sessionOptions(fixture));
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		const session = created.session;
		expect(session.getStatus().ledgerBytes).toBeGreaterThan(0);
		expect(session.getStatus().typedArrayBytes).toBeGreaterThan(0);
		expect(fixture.capacity.stats().used.cpu).toBeGreaterThanOrEqual(estimate.cpu);
		expect(session.getStatus().ledgerBytes).toBe(estimate.cpu);
		const baselineUsed = fixture.capacity.stats().used.cpu;

		expect(
			session.beginChunk({
				sourceId: 'A',
				replicateId: 'rep-0',
				firstOrdinal: 0,
				count: 2,
			}).ok,
		).toBe(true);
		expect(session.addRoot(fixture.closedRoots[0]!).ok).toBe(true);
		expect(session.addRoot(fixture.closedRoots[1]!).ok).toBe(true);
		expect(session.settleChunk().ok).toBe(true);
		const first = session.publishMilestone({ milestoneId: 'm1' });
		expect(first.ok).toBe(true);
		if (!first.ok) return;
		expect(first.swapPeakBytes).toBeGreaterThanOrEqual(first.coexistenceBytes);
		expect(first.coexistenceBytes).toBeGreaterThan(first.generationBytes);

		expect(
			session.beginChunk({
				sourceId: 'A',
				replicateId: 'rep-0',
				firstOrdinal: 2,
				count: 2,
			}).ok,
		).toBe(true);
		expect(session.addRoot(fixture.closedRoots[2]!).ok).toBe(true);
		expect(session.addRoot(fixture.closedRoots[3]!).ok).toBe(true);
		expect(session.settleChunk().ok).toBe(true);
		const second = session.publishMilestone({ milestoneId: 'm2' });
		expect(second.ok).toBe(true);
		if (!second.ok) return;
		// Old generation stays resident while the new generation is admitted.
		expect(second.coexistenceBytes).toBeGreaterThan(first.generationBytes);
		expect(second.swapPeakBytes).toBeGreaterThanOrEqual(second.coexistenceBytes);
		expect(fixture.capacity.stats().peak.cpu).toBeGreaterThanOrEqual(second.swapPeakBytes);
		expect(session.readCurrent().ok).toBe(true);

		// External releaseResident must synchronously drop buffers and fail closed.
		fixture.ownership.releaseResident(session.residentHandle);
		expect(session.getStatus().released).toBe(true);
		expect(session.getStatus().typedArrayBytes).toBe(0);
		expect(session.getStatus().ledgerBytes).toBe(0);
		const readAfter = session.readCurrent();
		expect(readAfter.ok).toBe(false);
		if (!readAfter.ok) expect(readAfter.reason).toBe('store-released');
		const publishAfter = session.publishMilestone();
		expect(publishAfter.ok).toBe(false);
		expect(fixture.capacity.stats().used.cpu).toBeLessThan(baselineUsed);
	});

	it('cancels a mid-chunk chunk without corrupting the prior generation and releases staged bytes', () => {
		const fixture = makeFixture(4);
		const created = createProgressiveReceiverSession(sessionOptions(fixture));
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		const session = created.session;
		expect(
			session.beginChunk({
				sourceId: 'A',
				replicateId: 'rep-0',
				firstOrdinal: 0,
				count: 2,
			}).ok,
		).toBe(true);
		expect(session.addRoot(fixture.closedRoots[0]!).ok).toBe(true);
		expect(session.addRoot(fixture.closedRoots[1]!).ok).toBe(true);
		expect(session.settleChunk().ok).toBe(true);
		const published = session.publishMilestone({ milestoneId: 'm1' });
		expect(published.ok).toBe(true);
		if (!published.ok) return;
		const usedAfterPublish = fixture.capacity.stats().used.cpu;

		expect(
			session.beginChunk({
				sourceId: 'A',
				replicateId: 'rep-0',
				firstOrdinal: 2,
				count: 2,
			}).ok,
		).toBe(true);
		expect(session.addRoot(fixture.closedRoots[2]!).ok).toBe(true);
		expect(session.getStatus().activeChunk?.received).toBe(1);
		expect(session.cancelChunk()).toMatchObject({ ok: true, status: 'cancelling' });
		const settled = session.settleChunk();
		expect(settled).toMatchObject({ ok: true, status: 'cancelled', committed: false });
		expect(session.getStatus().activeChunk).toBeNull();
		expect(fixture.capacity.stats().used.cpu).toBe(usedAfterPublish);
		const current = session.readCurrent();
		expect(current.ok).toBe(true);
		if (current.ok) {
			expect(current.generation).toBe(published.generation);
			expect(current.field.cells).toEqual(published.field.cells);
		}
	});

	it('rejects duplicate committed roots across chunks, meters sparse staging, and drops generation/chunk handles on external release', () => {
		const fixture = makeFixture(4);
		const created = createProgressiveReceiverSession(sessionOptions(fixture));
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		const session = created.session;
		const leafCount = fixture.mesh.cells.filter((cell) => cell.isLeaf).length;
		const baselineUsed = fixture.capacity.stats().used.cpu;
		const baselineTyped = session.getStatus().typedArrayBytes;
		expect(
			session.beginChunk({
				sourceId: 'A',
				replicateId: 'rep-0',
				firstOrdinal: 0,
				count: 1,
			}).ok,
		).toBe(true);
		const chunkStatus = session.getStatus().activeChunk!;
		const chunkHandle = session.getActiveHandles().activeChunk!;
		expect(chunkHandle).toBeDefined();
		expect(fixture.capacity.stats().used.cpu - baselineUsed).toBe(chunkStatus.bytes);
		const fragment = resolveReceiverRootFragment({
			mesh: fixture.mesh,
			root: fixture.closedRoots[0]!,
			layout: fixture.layout,
			sourceUnits: fixture.snapshot.units.source,
			sourceBaseGains: { A: 3 },
		});
		expect(fragment.ok).toBe(true);
		if (!fragment.ok) return;
		expect(fragment.history.cells.length).toBeLessThan(leafCount);
		expect(session.addRoot(fixture.closedRoots[0]!).ok).toBe(true);
		const stagedTyped = session.getStatus().typedArrayBytes;
		expect(stagedTyped - baselineTyped).toBe(fragment.history.cells.length * 8 * 3);
		// External chunk handle release retires staging synchronously.
		expect(fixture.ownership.releaseResident(chunkHandle)).toEqual({
			ok: true,
			status: 'released',
		});
		expect(session.getStatus().activeChunk).toBeNull();
		expect(fixture.capacity.stats().used.cpu).toBe(baselineUsed);
		expect(session.getStatus().typedArrayBytes).toBeLessThan(stagedTyped);

		// Commit roots 0 and 1, then reject a duplicate root from a later chunk.
		expect(
			session.beginChunk({
				sourceId: 'A',
				replicateId: 'rep-0',
				firstOrdinal: 0,
				count: 2,
			}).ok,
		).toBe(true);
		expect(session.addRoot(fixture.closedRoots[0]!).ok).toBe(true);
		expect(session.addRoot(fixture.closedRoots[1]!).ok).toBe(true);
		expect(session.settleChunk()).toMatchObject({ ok: true, status: 'committed' });
		expect(
			session.beginChunk({
				sourceId: 'A',
				replicateId: 'rep-0',
				firstOrdinal: 0,
				count: 2,
			}).ok,
		).toBe(true);
		expect(session.addRoot(fixture.closedRoots[0]!)).toMatchObject({
			ok: false,
			reason: 'duplicate-root',
		});
		session.cancelChunk();
		expect(session.settleChunk()).toMatchObject({ ok: true, status: 'cancelled', committed: false });
		expect(session.getStatus().rootsBySource.A).toBe(2);

		// External generation handle release clears readCurrent and releases its bytes.
		const published = session.publishMilestone({ milestoneId: 'm1' });
		expect(published.ok).toBe(true);
		const generationHandle = session.getActiveHandles().currentGeneration!;
		expect(generationHandle).toBeDefined();
		const usedWithGeneration = fixture.capacity.stats().used.cpu;
		expect(fixture.ownership.releaseResident(generationHandle)).toEqual({
			ok: true,
			status: 'released',
		});
		expect(session.getStatus().currentGeneration).toBeNull();
		expect(session.readCurrent()).toMatchObject({ ok: false, reason: 'no-published-generation' });
		expect(fixture.capacity.stats().used.cpu).toBeLessThan(usedWithGeneration);
	});

	it('resolves projected functionals with dimension-matched signedness and enforces chart containment for sole candidates', () => {
		const fixture = makeFixture(4);
		const projected = resolveReceiverHistoryFromClosedRoots({
			mesh: fixture.mesh,
			closedRoots: fixture.closedRoots,
			layout: rgbPlusPowerBasis(),
			sourceUnits: fixture.snapshot.units.source,
			sourceBaseGains: { A: 3 },
			functional: { kind: 'power' },
		});
		expect(projected.ok, JSON.stringify(projected)).toBe(true);
		if (!projected.ok) return;
		expect(projected.history.rawField.dimension).toBe(1);
		expect(projected.history.rawField.channelSignedness).toEqual([false]);

		const domain = makeWorkedExampleDomain(fixture.snapshot);
		const plan = makeSamplingPlan(fixture.snapshot, { sourceId: 'A', baseGain: 3 });
		const raw = makeClosedRoot({
			plan,
			ordinal: 0,
			events: [{ eventId: 'outside-cell', u: 1.5, v: 0.5, power: 1 }],
		});
		const admitted = admitClosedRootHistory(raw, plan, domain);
		expect(admitted.ok).toBe(true);
		if (!admitted.ok) return;
		const meshResult = createReceiverMesh({
			partitionGeneration: 'part-gen-1',
			coverageRevision: fixture.snapshot.coverage.revision,
			contactRevision: fixture.snapshot.coverage.contactRevision,
			cells: [
				{
					leaf: makeReceiverLeaf({
						leafId: 'leaf-2',
						bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
						chartId: 'chart-0',
						component: 'comp-main',
					}),
				},
			],
		});
		expect(meshResult.ok).toBe(true);
		if (!meshResult.ok) return;
		const outside = resolveReceiverHistoryFromClosedRoots({
			mesh: meshResult.mesh,
			closedRoots: [admitted.value],
			layout: fixture.layout,
			sourceUnits: fixture.snapshot.units.source,
			sourceBaseGains: { A: 3 },
		});
		expect(outside).toMatchObject({ ok: false, reason: 'ambiguous-or-outside-deposit-cell' });
	});

	it('W2: exact event replay matches fresh refined resolution and mass-only history is withheld as replay-required', () => {
		const fixture = makeFixture(4);
		const uniform = createReceiverMesh({
			partitionGeneration: 'part-gen-1',
			coverageRevision: fixture.snapshot.coverage.revision,
			contactRevision: fixture.snapshot.coverage.contactRevision,
			cells: [
				{
					leaf: makeReceiverLeaf({
						leafId: 'leaf-1',
						bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
						chartId: 'chart-0',
						component: 'comp-main',
					}),
				},
				{
					leaf: makeReceiverLeaf({
						leafId: 'leaf-2',
						bounds: { uMin: 1, uMax: 2, vMin: 0, vMax: 1 },
						chartId: 'chart-0',
						component: 'comp-main',
					}),
				},
				{
					leaf: makeReceiverLeaf({
						leafId: 'leaf-3',
						bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
						chartId: 'chart-0',
						component: 'comp-detached',
					}),
				},
			],
		});
		expect(uniform.ok).toBe(true);
		if (!uniform.ok) return;
		const resolved = resolveReceiverHistoryFromClosedRoots({
			mesh: uniform.mesh,
			closedRoots: fixture.closedRoots,
			layout: fixture.layout,
			sourceUnits: fixture.snapshot.units.source,
			sourceBaseGains: { A: 3 },
		});
		expect(resolved.ok).toBe(true);
		if (!resolved.ok) return;
		const history = resolved.history;
		const refined = refineReceiverMesh(uniform.mesh, [{ cellId: 'leaf-2', mode: 'quad' }]);
		expect(refined.ok).toBe(true);
		if (!refined.ok) return;
		const replay = replayRefinementByEvents({
			mesh: refined.mesh,
			sourceIds: ['A'],
			rootsBySource: history.rootsBySource,
			sourceBaseGains: history.sourceBaseGains,
			missesBySource: history.missesBySource,
			dimension: history.rawField.dimension,
			channelSignedness: history.rawField.channelSignedness,
			channelUnits: history.rawField.channelUnits,
			basisKey: history.rawField.basisKey,
			events: history.events,
			requireChartPoints: true,
		});
		if (!replay.ok) throw new Error(JSON.stringify(replay));
		expect(replay.ok).toBe(true);
		if (!replay.ok) return;
		expect(verifyRawReceiverFieldScaling(replay.rawField).ok).toBe(true);
		const fresh = resolveReceiverHistoryFromClosedRoots({
			mesh: refined.mesh,
			closedRoots: fixture.closedRoots,
			layout: fixture.layout,
			sourceUnits: fixture.snapshot.units.source,
			sourceBaseGains: { A: 3 },
		});
		expect(fresh.ok).toBe(true);
		if (!fresh.ok) return;
		expect(replay.rawField.cells).toEqual(fresh.history.rawField.cells);
		const replayedField = reconstructReplayedField({
			mesh: refined.mesh,
			rawField: replay.rawField,
			gains: { A: 3 },
			method: 'neumann-diffusion',
		});
		expect(replayedField.ok).toBe(true);
		if (!replayedField.ok) return;
		const freshField = reconstructReceiverFieldFromRaw({
			mesh: refined.mesh,
			rawField: fresh.history.rawField,
			gains: { A: 3 },
			method: 'neumann-diffusion',
		});
		expect(freshField.ok).toBe(true);
		if (!freshField.ok) return;
		expect(replayedField.field.cells).toEqual(freshField.field.cells);

		// Collapsed mass-only history: withheld unless a certified bound is supplied.
		const oldCells = rebinCellRecordsFromHistory(history, uniform.mesh).map((cell) => ({
			...cell,
			perSource: {
				...cell.perSource,
				A: { ...cell.perSource.A!, inheritedCount: 1.5 },
			},
		}));
		const massOnly = replayRefinementMassOnly({
			mesh: refined.mesh,
			sourceIds: ['A'],
			rootsBySource: history.rootsBySource,
			sourceBaseGains: history.sourceBaseGains,
			missesBySource: history.missesBySource,
			dimension: history.rawField.dimension,
			channelSignedness: history.rawField.channelSignedness,
			channelUnits: history.rawField.channelUnits,
			basisKey: history.rawField.basisKey,
			oldCells,
		});
		expect(massOnly).toMatchObject({ ok: false, status: 'withheld', reason: 'replay-required' });
		if (!massOnly.ok) {
			expect(massOnly.status).toBe('withheld');
			expect(massOnly.reason).toBe('replay-required');
		}
		const certified = replayRefinementMassOnly({
			mesh: refined.mesh,
			sourceIds: ['A'],
			rootsBySource: history.rootsBySource,
			sourceBaseGains: history.sourceBaseGains,
			missesBySource: history.missesBySource,
			dimension: history.rawField.dimension,
			channelSignedness: history.rawField.channelSignedness,
			channelUnits: history.rawField.channelUnits,
			basisKey: history.rawField.basisKey,
			oldCells,
			certifiedMaxCollapsedFraction: { A: 1 },
		});
		expect(certified.ok).toBe(true);
		if (!certified.ok) return;
		const inheritedCounts = Object.values(certified.rawField.cells).map(
			(cell) => cell.perSource.A!.inheritedCount ?? 0,
		);
		expect(inheritedCounts.some((count) => count > 0 && count < 4 && !Number.isInteger(count))).toBe(
			true,
		);
		const uncertifiedInherited = reconstructReplayedField({
			mesh: refined.mesh,
			rawField: certified.rawField,
			gains: { A: 3 },
			method: 'neumann-diffusion',
			certifiedMaxCollapsedFraction: 1,
		});
		expect(uncertifiedInherited.ok).toBe(false);
		if (!uncertifiedInherited.ok) expect(uncertifiedInherited.reason).toBe('replay-required');
		const certifiedField = reconstructReplayedField({
			mesh: refined.mesh,
			rawField: certified.rawField,
			gains: { A: 3 },
			method: 'neumann-diffusion',
			certifiedMaxCollapsedFraction: 1,
			certifiedMaxInheritedCountFraction: 1,
		});
		expect(certifiedField.ok).toBe(true);
		if (certifiedField.ok) {
			expect(certifiedField.field.diagnostics.maxInheritedCountFraction).toBeGreaterThan(0);
		}
	});

	it('binds a WS6 production plan: rejects target mismatch, requires canonical 256-root prefixes and keeps labels on milestones', () => {
		const fixture = makeFixture(4);
		const planResult = createWs6ProductionPlan({
			sources: [{ sourceId: 'A', targetRoots: 32768, exponent: 0 }],
			replicateCount: 1,
		});
		expect(planResult.ok).toBe(true);
		if (!planResult.ok) return;
		const plan = planResult.plan;
		const mismatch = createProgressiveReceiverSession(
			sessionOptions(fixture, {
				sources: [{ sourceId: 'A', baseGain: 3, roots: 4 }],
				ws6: { plan, realizationKey: 'rk-1' },
			}),
		);
		expect(mismatch.ok).toBe(false);
		if (!mismatch.ok) expect(mismatch.reason).toBe('ws6-plan-mismatch');
		const created = createProgressiveReceiverSession(
			sessionOptions(fixture, {
				sources: [{ sourceId: 'A', baseGain: 3, roots: 32768 }],
				ws6: { plan, realizationKey: 'rk-1', continuationId: 'cont-1' },
				maxEventCount: 16,
				maxRootScoreEntries: 64,
			}),
		);
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		const session = created.session;
		const unaligned = session.beginChunk({
			sourceId: 'A',
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
		});
		expect(unaligned.ok).toBe(false);
		if (!unaligned.ok) expect(unaligned.reason).toBe('ws6-block-unaligned');
		const aligned = session.beginChunk({
			sourceId: 'A',
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 256,
		});
		expect(aligned.ok).toBe(true);
		session.cancelChunk();
		expect(session.settleChunk().ok).toBe(true);
		const afterCancel = session.beginChunk({
			sourceId: 'A',
			replicateId: 'rep-0',
			firstOrdinal: 256,
			count: 256,
		});
		expect(afterCancel.ok).toBe(false);
		if (!afterCancel.ok) expect(afterCancel.reason).toBe('ws6-prefix-gap');
		session.release();
	});

	it('refuses a WS6 milestone publication before the declared plan milestone is reached', () => {
		const fixture = makeFixture(256, 256);
		const planResult = createWs6ProductionPlan({
			sources: [{ sourceId: 'A', targetRoots: 32768, exponent: 0 }],
			replicateCount: 1,
		});
		expect(planResult.ok).toBe(true);
		if (!planResult.ok) return;
		const created = createProgressiveReceiverSession(
			sessionOptions(fixture, {
				sources: [{ sourceId: 'A', baseGain: 3, roots: 32768 }],
				ws6: { plan: planResult.plan, realizationKey: 'rk-milestone' },
				maxEventCount: 16384,
				maxRootScoreEntries: 16384,
			}),
		);
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		const session = created.session;
		expect(
			session.beginChunk({ sourceId: 'A', replicateId: 'rep-0', firstOrdinal: 0, count: 256 }).ok,
		).toBe(true);
		for (const root of fixture.closedRoots) expect(session.addRoot(root).ok).toBe(true);
		expect(session.settleChunk().ok).toBe(true);
		const published = session.publishMilestone();
		expect(published.ok).toBe(false);
		if (!published.ok) {
			expect(published.status).toBe('unavailable');
			expect(published.reason).toBe('ws6-milestone-incomplete');
		}
		session.release();
	});
});

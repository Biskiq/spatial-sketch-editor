/**
 * G4 Stage 2c · reproducible measured qualification report.
 *
 * Deterministic research comparison, not production code. Retained regression
 * witnesses live in the stage-2c-*.test.ts files; this module prints the
 * compact metrics used in the PR evidence and the isolated worker probe.
 */
import {
	BoxGeometry,
	DataTexture,
	DoubleSide,
	FrontSide,
	Mesh,
	MeshBasicMaterial,
	NearestFilter,
	PlaneGeometry,
} from 'three';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import { admitClosedRootHistory, type ClosedRootRecord } from '$lib/render/g4/incident-history';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import {
	createReceiverMesh,
	createReceiverMeshFromDomain,
	refineReceiverMesh,
} from '$lib/render/g4/receiver-coverage';
import {
	createDefaultBandwidthPlan,
	evaluateBandwidthSchedule,
} from '$lib/render/g4/receiver-bandwidth';
import {
	evaluateFinalBandwidthKde,
	runProgressiveKde,
} from '$lib/render/g4/receiver-controls';
import {
	reconstructReceiverFieldFromRaw,
	resolveReceiverHistoryFromClosedRoots,
	verifyRawReceiverFieldScaling,
} from '$lib/render/g4/receiver-bridge';
import { createProgressiveReceiverSession } from '$lib/render/g4/receiver-progressive';
import {
	replayRefinementByEvents,
	replayRefinementMassOnly,
	rebinCellRecordsFromHistory,
	reconstructReplayedField,
} from '$lib/render/g4/receiver-replay';
import {
	evaluateMergedCellStatistics,
	evaluateRootStatistics,
} from '$lib/render/g4/receiver-statistics';
import {
	compareDecodedToReference,
	decodeReceiverPageBuffers,
	encodeReceiverValuesPages,
} from '$lib/render/g4/receiver-page-codec';
import {
	buildV1ReceiverGeometry,
	receiverMeshCoveredArea,
	V1_SEAM_POLICY,
} from '$lib/render/g4/receiver-v1-geometry';
import {
	HALL_TRIAL_CEILINGS,
	makeClosedRoot,
	makeSamplingPlan,
	makeSnapshot,
	makeWorkedExampleDomain,
	scalarPowerBasis,
} from './g4-fixtures';
import { makeReceiverLeaf } from './receiver-test-helpers';

function maxFieldDifference(
	a: { readonly cellIds: readonly string[]; readonly cells: Readonly<Record<string, { readonly combinedValues: readonly number[] }>> },
	b: { readonly cellIds: readonly string[]; readonly cells: Readonly<Record<string, { readonly combinedValues: readonly number[] }>> },
): number {
	let max = 0;
	for (const cellId of a.cellIds) {
		const av = a.cells[cellId]!.combinedValues;
		const bv = b.cells[cellId]!.combinedValues;
		for (let channel = 0; channel < av.length; channel++)
			max = Math.max(max, Math.abs(av[channel]! - bv[channel]!));
	}
	return max;
}

function makeFixture() {
	const snapshot = makeSnapshot();
	const domain = makeWorkedExampleDomain(snapshot);
	const meshResult = createReceiverMeshFromDomain(domain);
	if (!meshResult.ok) throw new Error(meshResult.message);
	const mesh = meshResult.mesh;
	const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
	const capacity = createOpticalCapacity();
	const layout = scalarPowerBasis();
	const plan = makeSamplingPlan(snapshot, { sourceId: 'A', baseGain: 3 });
	const closedRoots: ClosedRootRecord[] = [];
	for (let ordinal = 0; ordinal < 4; ordinal++) {
		const raw = makeClosedRoot({
			plan,
			ordinal,
			events: [
				{ eventId: `e-${ordinal}-a`, u: 0.25, v: 0.5, power: 1 + ordinal },
				{ eventId: `e-${ordinal}-b`, u: 1.5, v: 0.5, power: 0.5 + ordinal },
			],
		});
		const admitted = admitClosedRootHistory(raw, plan, domain);
		if (!admitted.ok) throw new Error(JSON.stringify(admitted.issues));
		closedRoots.push(admitted.value);
	}
	return { snapshot, domain, mesh, ownership, capacity, layout, plan, closedRoots };
}

async function captureScene(roots: readonly Mesh[]): Promise<OpticalScene> {
	for (const root of roots) root.updateMatrixWorld();
	const prepared = await createOpticalCapture()(
		roots,
		{ project: 'g4-2c', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	const installed = scene.install(prepared.update);
	if (installed.status !== 'installed') throw new Error(installed.reason);
	return scene;
}

export async function runStage2cQualification() {
	const fixture = makeFixture();
	const bandwidthPlan = createDefaultBandwidthPlan(fixture.mesh, {
		mode: 'feature-half',
		nRef: 4,
		floorRadiusM: 0.1,
		ceilingRadiusM: 4,
	});
	const sessionOptions = {
		mesh: fixture.mesh,
		layout: fixture.layout,
		sourceUnits: fixture.snapshot.units.source,
		sources: [{ sourceId: 'A', baseGain: 3, roots: 4 }],
		method: 'neumann-diffusion' as const,
		bandwidthPlan,
		ownership: fixture.ownership,
		snapshot: fixture.snapshot,
		capacity: fixture.capacity,
		maxEventCount: 16,
		maxRootScoreEntries: 64,
	};
	const split = createProgressiveReceiverSession(sessionOptions);
	const mono = createProgressiveReceiverSession(sessionOptions);
	if (!split.ok || !mono.ok) throw new Error('session creation failed');
	const splitSession = split.session;
	const monoSession = mono.session;
	splitSession.beginChunk({ sourceId: 'A', replicateId: 'rep-0', firstOrdinal: 0, count: 2 });
	splitSession.addRoot(fixture.closedRoots[0]!);
	splitSession.addRoot(fixture.closedRoots[1]!);
	splitSession.settleChunk();
	const splitFirst = splitSession.publishMilestone({ milestoneId: 'm1' });
	splitSession.beginChunk({ sourceId: 'A', replicateId: 'rep-0', firstOrdinal: 2, count: 2 });
	splitSession.addRoot(fixture.closedRoots[2]!);
	splitSession.addRoot(fixture.closedRoots[3]!);
	splitSession.settleChunk();
	const splitSecond = splitSession.publishMilestone({ milestoneId: 'm2' });
	monoSession.beginChunk({ sourceId: 'A', replicateId: 'rep-0', firstOrdinal: 0, count: 4 });
	for (const root of fixture.closedRoots) monoSession.addRoot(root);
	monoSession.settleChunk();
	const monoMilestone = monoSession.publishMilestone({ milestoneId: 'm1' });
	if (!splitFirst.ok || !splitSecond.ok || !monoMilestone.ok)
		throw new Error('milestone publication failed');
	const c3MaxDifference = maxFieldDifference(splitSecond.field, monoMilestone.field);
	const firstCellId = fixture.mesh.cells[0]!.cellId;
	const fullHistoryRadius = splitSecond.field.sources.A!.bandwidthRadiusMByCell[firstCellId]!;
	const scheduleRadius = evaluateBandwidthSchedule(bandwidthPlan, firstCellId, 4).radiusM;
	const schedule = { z0M2: 0.09, zMinM2: 1e-6, nRef: 1000 };
	const sigma = 0.02;
	const fluxSpot = (_radiusM: number, supportAreaM2: number) =>
		1 - Math.exp(-(supportAreaM2 / Math.PI) / (2 * sigma * sigma));
	const splitKde = runProgressiveKde(schedule, 4000, [1000, 1000, 1000, 1000], fluxSpot);
	const finalKde = evaluateFinalBandwidthKde(schedule, 4000, fluxSpot);
	const progressiveKdeDrift = Math.abs(splitKde.estimate / finalKde.estimate - 1);
	const swapPeakBytes = splitSecond.swapPeakBytes;
	const coexistenceBytes = splitSecond.coexistenceBytes;
	const estimateBytes = splitSession.estimate.cpu;
	splitSession.release();
	monoSession.release();

	// W2 replay on a uniform-scale mesh.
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
	if (!uniform.ok) throw new Error(uniform.message);
	const resolved = resolveReceiverHistoryFromClosedRoots({
		mesh: uniform.mesh,
		closedRoots: fixture.closedRoots,
		layout: fixture.layout,
		sourceUnits: fixture.snapshot.units.source,
		sourceBaseGains: { A: 3 },
	});
	if (!resolved.ok) throw new Error(resolved.message);
	const history = resolved.history;
	const refined = refineReceiverMesh(uniform.mesh, [{ cellId: 'leaf-2', mode: 'quad' }]);
	if (!refined.ok) throw new Error(refined.message);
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
	if (!replay.ok) throw new Error(replay.message);
	const fresh = resolveReceiverHistoryFromClosedRoots({
		mesh: refined.mesh,
		closedRoots: fixture.closedRoots,
		layout: fixture.layout,
		sourceUnits: fixture.snapshot.units.source,
		sourceBaseGains: { A: 3 },
	});
	if (!fresh.ok) throw new Error(fresh.message);
	const replayedField = reconstructReplayedField({
		mesh: refined.mesh,
		rawField: replay.rawField,
		gains: { A: 3 },
		method: 'neumann-diffusion',
	});
	const freshField = reconstructReceiverFieldFromRaw({
		mesh: refined.mesh,
		rawField: fresh.history.rawField,
		gains: { A: 3 },
		method: 'neumann-diffusion',
	});
	if (!replayedField.ok || !freshField.ok) throw new Error('replay reconstruction failed');
	const w2MaxDifference = maxFieldDifference(replayedField.field, freshField.field);
	const oldCells = rebinCellRecordsFromHistory(history, uniform.mesh);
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
	const rawScalingOk = verifyRawReceiverFieldScaling(history.rawField).ok;

	// Statistics.
	const balanced = evaluateRootStatistics({
		totalRoots: 4,
		perRootScores: [
			{ rootId: 'r1', scoreBase: [1] },
			{ rootId: 'r2', scoreBase: [2] },
			{ rootId: 'r3', scoreBase: [3] },
			{ rootId: 'r4', scoreBase: [4] },
		],
		dimension: 1,
	});
	const merged = evaluateMergedCellStatistics({
		cells: [
			{
				cellId: 'a',
				totalRoots: 2,
				perRootScores: [
					{ rootId: 'r1', scoreBase: [1] },
					{ rootId: 'r2', scoreBase: [-1] },
				],
			},
			{
				cellId: 'b',
				totalRoots: 2,
				perRootScores: [
					{ rootId: 'r1', scoreBase: [1] },
					{ rootId: 'r2', scoreBase: [-1] },
				],
			},
		],
		dimension: 1,
	});
	if (!balanced.ok || !merged.ok) throw new Error('statistics failed');

	// Codec.
	const dipole = encodeReceiverValuesPages({
		cellIds: ['neg', 'pos'],
		coveredAreasM2: [1, 2],
		valuesByCell: { neg: [-2], pos: [2] },
		dimension: 1,
		channelSignedness: [true],
		maxPageBytes: 512,
		precision: 'float32',
	});
	if (!dipole.ok) throw new Error(dipole.message);
	const decoded = decodeReceiverPageBuffers(dipole.pages.map((page) => page.bytes));
	if (!decoded.ok) throw new Error(decoded.message);
	const comparison = compareDecodedToReference({
		reference: {
			cellIds: ['neg', 'pos'],
			coveredAreasM2: [1, 2],
			valuesByCell: { neg: [-2], pos: [2] },
			dimension: 1,
		},
		decoded,
	});
	const nan = encodeReceiverValuesPages({
		cellIds: ['c1'],
		coveredAreasM2: [1],
		valuesByCell: { c1: [Number.NaN] },
		dimension: 1,
		channelSignedness: [true],
		maxPageBytes: 512,
	});

	// Capacity pre-allocation refusal and external release.
	const tiny = createOpticalCapacity({ cpu: 64, gpu: 0 });
	const refused = createProgressiveReceiverSession({ ...sessionOptions, capacity: tiny });
	const external = createProgressiveReceiverSession(sessionOptions);
	if (!external.ok) throw new Error(external.message);
	external.session.beginChunk({ sourceId: 'A', replicateId: 'rep-0', firstOrdinal: 0, count: 2 });
	external.session.addRoot(fixture.closedRoots[0]!);
	external.session.addRoot(fixture.closedRoots[1]!);
	external.session.settleChunk();
	external.session.publishMilestone();
	fixture.ownership.releaseResident(external.session.residentHandle);
	const externalStatus = external.session.getStatus();

	// V1 geometry.
	const floor = new Mesh(new PlaneGeometry(4, 4), new MeshBasicMaterial({ side: FrontSide }));
	floor.uuid = 'floor';
	floor.rotation.x = -Math.PI / 2;
	const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ side: FrontSide }));
	box.uuid = 'box';
	box.position.set(0, 0.5, 0);
	const contactScene = await captureScene([floor, box]);
	const contact = buildV1ReceiverGeometry({
		scene: contactScene,
		partitionGeneration: 'v1-part-1',
		coverageRevision: 'v1-cov-1',
		contactRevision: 'v1-contact-1',
		patchSizeM: 1,
	});
	if (!contact.ok) throw new Error(contact.message);
	const texels = new Uint8Array([
		255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0,
	]);
	const map = new DataTexture(texels, 2, 2);
	map.magFilter = NearestFilter;
	map.minFilter = NearestFilter;
	map.generateMipmaps = false;
	map.needsUpdate = true;
	const alphaPlane = new Mesh(
		new PlaneGeometry(2, 2),
		new MeshBasicMaterial({ map, alphaTest: 0.5, side: FrontSide }),
	);
	alphaPlane.uuid = 'alpha-plane';
	const alphaScene = await captureScene([alphaPlane]);
	const alpha = buildV1ReceiverGeometry({
		scene: alphaScene,
		partitionGeneration: 'v1-part-1',
		coverageRevision: 'v1-cov-1',
		contactRevision: 'v1-contact-1',
		patchSizeM: 1,
		maxQuadratureDepth: 6,
	});
	if (!alpha.ok) throw new Error(alpha.message);
	const geometry = new PlaneGeometry(2, 2);
	const material = new MeshBasicMaterial({ side: DoubleSide });
	const normal = new Mesh(geometry, material);
	normal.uuid = 'plane-normal';
	normal.position.set(-2, 0, 0);
	const mirrored = new Mesh(geometry, material);
	mirrored.uuid = 'plane-mirrored';
	mirrored.position.set(2, 0, 0);
	mirrored.scale.x = -1;
	const mirrorScene = await captureScene([normal, mirrored]);
	const mirror = buildV1ReceiverGeometry({
		scene: mirrorScene,
		partitionGeneration: 'v1-part-1',
		coverageRevision: 'v1-cov-1',
		contactRevision: 'v1-contact-1',
		patchSizeM: 1,
	});
	if (!mirror.ok) throw new Error(mirror.message);
	const mirroredSummary = mirror.occurrences.find((entry) =>
		entry.path.includes('plane-mirrored'),
	)!;

	return {
		contract: 'g4-stage-2c-qualification/v1',
		c3: {
			splitVsMonolithicMaxAbsDifference: c3MaxDifference,
			equivalent: c3MaxDifference === 0,
		},
		c9: {
			fullHistoryRadiusAtN4: fullHistoryRadius,
			scheduleRadiusAtN4: scheduleRadius,
			radiusDrift: Math.abs(fullHistoryRadius - scheduleRadius),
			progressiveKdeNegativeControlDrift: progressiveKdeDrift,
			fullHistoryExact: Math.abs(fullHistoryRadius - scheduleRadius) < 1e-12,
		},
		w2: {
			exactReplayVsFreshMaxAbsDifference: w2MaxDifference,
			exactReplayMatchesFresh: w2MaxDifference === 0,
			massOnlyWithheldReason: massOnly.ok ? null : massOnly.reason,
			rawScalingOk,
		},
		statistics: {
			balancedSe: balanced.channels[0]!.standardError,
			balancedCiLower: balanced.channels[0]!.ciLower,
			balancedCiUpper: balanced.channels[0]!.ciUpper,
			balancedEss: balanced.ess[0]!,
			mergedSe: merged.statistics.channels[0]!.standardError,
			naiveIndependentSe: Math.sqrt(2),
			rootCorrelationPreserved: merged.statistics.channels[0]!.standardError > 1.9,
		},
		codec: {
			dipoleMaxAbsError: comparison.maxAbsError,
			dipolePrecisionBound: comparison.precisionBound,
			dipoleWeightedAbsMassRelativeError: comparison.weightedAbsMassRelativeError[0]!,
			nanWithheldReason: nan.ok ? null : nan.reason,
		},
		capacity: {
			sessionEstimateBytes: estimateBytes,
			swapPeakBytes,
			coexistenceBytes,
			preAllocationRefusalReason: refused.ok ? null : refused.reason,
			preAllocationRequiredBytes: refused.ok ? null : (refused.requiredBytes ?? null),
			externalReleaseTypedArrayBytes: externalStatus.typedArrayBytes,
			externalReleaseLedgerBytes: externalStatus.ledgerBytes,
			externalReleaseReason: externalStatus.releaseReason,
		},
		v1Geometry: {
			contactFloorAreaM2: contact.occurrences.find((entry) => entry.path.includes('floor'))!
				.coveredAreaM2,
			contactCutCount: contact.occurrences.find((entry) => entry.path.includes('floor'))!
				.contactCutCount,
			contactTotalCoveredAreaM2: receiverMeshCoveredArea(contact.mesh),
			alphaCoveredAreaM2: alpha.occurrences[0]!.coveredAreaM2,
			alphaErrorBoundM2: alpha.mesh.areaErrorM2,
			alphaMaskedCells: alpha.occurrences[0]!.alphaMaskedCellCount,
			mirroredParity: mirroredSummary.parity,
			mirroredDeterminantSign: mirroredSummary.determinantSign,
			seamPolicy: V1_SEAM_POLICY,
		},
	};
}

/**
 * Shared test fixtures for the reconciled G4 Stage 1a foundation suite.
 *
 * Trial memory ceilings (128 MiB CPU / 64 MiB GPU) live here as test inputs,
 * never hardcoded as production ceilings.
 */
import type { AllocationPlan } from '$lib/render/g4/allocation';
import {
	G4_BRANCH_MAP_VERSION,
	G4_DIMENSION_MAP_VERSION,
	G4_IDENTITY_VERSION,
	G4_RECIPE_VERSION,
	G4_SPECTRAL_VERSION,
	G4_UNITS_VERSION,
} from '$lib/render/g4/contract';
import {
	createAcceptedDomain,
	IMPLICIT_MATERIAL_GROUP,
	type AcceptedDomain,
	type DomainPartition,
	type SurfaceAddress,
} from '$lib/render/g4/domain';
import type { RootHistoryInput, RootSinkEvent } from '$lib/render/g4/incident-history';
import { EMPTY_PREFIX_FLAGS } from '$lib/render/g4/path';
import {
	createSamplingPlan,
	type SamplingPlan,
	type SamplingPlanSpec,
} from '$lib/render/g4/sampling-plan';
import {
	acceptedSnapshotKey,
	createAcceptedSnapshot,
	type AcceptedSnapshot,
} from '$lib/render/g4/snapshot';
import {
	createBasisLayout,
	type BasisLayout,
	type FieldUnits,
	type SourceUnits,
} from '$lib/render/g4/units';

export const MIB = 1024 * 1024;
export const HALL_TRIAL_CEILINGS = { cpu: 128 * MIB, gpu: 64 * MIB } as const;

export const IDENTITY_MAT4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const;
export const MIRROR_X_MAT4 = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const;

export function radiometricRgbUnits(): SourceUnits {
	return {
		kind: 'radiometric',
		powerUnit: 'W',
		spectrumScale: 1,
		powerConversion: 1,
		spectral: { kind: 'rgb', space: 'linear-rec709', modelVersion: G4_SPECTRAL_VERSION },
	};
}

export function radiometricCoupledUnits(): SourceUnits {
	return {
		kind: 'radiometric',
		powerUnit: 'W',
		spectrumScale: 1,
		powerConversion: 1,
		spectral: {
			kind: 'coupled-spectral',
			observer: 'cie-1931-2deg',
			basisVersion: 1,
			minNm: 380,
			maxNm: 780,
			quadrature: 'coupled-lanes',
			modelVersion: G4_SPECTRAL_VERSION,
		},
	};
}

export function fieldUnits(source: SourceUnits = radiometricRgbUnits()): FieldUnits {
	return {
		unitsVersion: G4_UNITS_VERSION,
		measure: 'incident-density',
		unit: source.powerUnit === 'relative' ? 'relative/m2' : `${source.powerUnit}/m2`,
		source,
	};
}

export function scalarPowerBasis(): BasisLayout {
	return createBasisLayout({
		layoutVersion: 1,
		dimension: 1,
		channels: [{ id: 'power', kind: 'power', signed: false, unit: 'W' }],
	});
}

export function rgbPlusPowerBasis(): BasisLayout {
	return createBasisLayout({
		layoutVersion: 1,
		dimension: 4,
		channels: [
			{ id: 'r', kind: 'linear-rgb', signed: false, unit: 'W' },
			{ id: 'g', kind: 'linear-rgb', signed: false, unit: 'W' },
			{ id: 'b', kind: 'linear-rgb', signed: false, unit: 'W' },
			{ id: 'power', kind: 'power', signed: false, unit: 'W' },
		],
	});
}

export function rgbOnlyBasis(): BasisLayout {
	return createBasisLayout({
		layoutVersion: 1,
		dimension: 3,
		channels: [
			{ id: 'r', kind: 'linear-rgb', signed: false, unit: 'rgb' },
			{ id: 'g', kind: 'linear-rgb', signed: false, unit: 'rgb' },
			{ id: 'b', kind: 'linear-rgb', signed: false, unit: 'rgb' },
		],
	});
}

export function makeSnapshot(overrides: Partial<AcceptedSnapshot> = {}): AcceptedSnapshot {
	return createAcceptedSnapshot({
		identityVersion: G4_IDENTITY_VERSION,
		epoch: { project: 'proj-1', source: 1, assets: 1, acceptance: 1 },
		acceptedRevision: { projectId: 'proj-1', revisionId: 'rev-1' },
		session: { id: 'sess-1', epoch: 1 },
		pins: [{ key: 'scene-pin', expectedDigest: 'sha256:aaa', actualDigest: 'sha256:aaa' }],
		contentDigests: [{ key: 'world', digest: 'sha256:bbb' }],
		units: fieldUnits(),
		participants: [
			{
				path: '/floor',
				meshRevision: 'mesh-v1',
				matrix: [...IDENTITY_MAT4],
				parity: 1,
				coverageDigest: 'cov-v1',
				descriptorKey: 'desc-floor',
			},
			{
				path: '/wall-b',
				meshRevision: 'mesh-v1',
				matrix: [...IDENTITY_MAT4],
				parity: 1,
				coverageDigest: 'cov-v1',
				descriptorKey: 'desc-wall',
			},
		],
		coverage: {
			revision: 'cov-rev-1',
			contactRevision: 'contact-rev-1',
			complete: true,
			errors: [],
		},
		...overrides,
	});
}

export function makeSurfaceAddress(overrides: Partial<SurfaceAddress> = {}): SurfaceAddress {
	return {
		identityVersion: G4_IDENTITY_VERSION,
		occurrencePath: '/floor',
		meshRevision: 'mesh-v1',
		activeRange: 0,
		group: IMPLICIT_MATERIAL_GROUP,
		triangle: 0,
		side: 'front',
		component: 'comp-main',
		chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 },
		position: [0.25, 0.25, 0],
		geometricNormal: [0, 0, 1],
		shadingNormal: [0, 0, 1],
		frame: { normal: [0, 0, 1], tangent: [1, 0, 0], bitangent: [0, 1, 0] },
		parity: 1,
		coverageRevision: 'cov-rev-1',
		...overrides,
	};
}

/**
 * Three-leaf partition for the worked vertical example:
 *  - leaf-1: area 1 m², u ∈ [0, 1), v ∈ [0, 1)
 *  - leaf-2: area 3 m², u ∈ [1, 2), v ∈ [0, 1)
 *  - leaf-3: area 2 m², disconnected component 'comp-detached', u ∈ [0, 1), v ∈ [0, 1)
 */
export function makeWorkedExampleDomain(snapshot: AcceptedSnapshot = makeSnapshot()): AcceptedDomain {
	const partition: DomainPartition = {
		identityVersion: G4_IDENTITY_VERSION,
		partitionGeneration: 'part-gen-1',
		snapshotKey: acceptedSnapshotKey(snapshot),
		coverageRevision: snapshot.coverage.revision,
		contactRevision: snapshot.coverage.contactRevision,
		leaves: [
			{
				leafId: 'leaf-1',
				domainKey: 'dom-a',
				occurrencePath: '/floor',
				meshRevision: 'mesh-v1',
				side: 'front',
				component: 'comp-main',
				chart: { kind: 's1-chart', chartId: 'chart-0' },
				bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
				geometricAreaM2: 1,
				coveredAreaM2: 1,
				supportErrorM2: 0,
				coverageStatus: 'supported',
			},
			{
				leafId: 'leaf-2',
				domainKey: 'dom-a',
				occurrencePath: '/floor',
				meshRevision: 'mesh-v1',
				side: 'front',
				component: 'comp-main',
				chart: { kind: 's1-chart', chartId: 'chart-0' },
				bounds: { uMin: 1, uMax: 2, vMin: 0, vMax: 1 },
				geometricAreaM2: 3,
				coveredAreaM2: 3,
				supportErrorM2: 0,
				coverageStatus: 'supported',
			},
			{
				leafId: 'leaf-3',
				domainKey: 'dom-a',
				occurrencePath: '/floor',
				meshRevision: 'mesh-v1',
				side: 'front',
				component: 'comp-detached',
				chart: { kind: 's1-chart', chartId: 'chart-0' },
				bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
				geometricAreaM2: 2,
				coveredAreaM2: 2,
				supportErrorM2: 0,
				coverageStatus: 'supported',
			},
		],
	};
	return createAcceptedDomain(snapshot, partition);
}

export function makeSamplingPlan(
	snapshot: AcceptedSnapshot,
	overrides: Partial<SamplingPlanSpec> = {},
): SamplingPlan {
	const units = overrides.units ?? snapshot.units.source;
	const defaultSpectralSampling: SamplingPlanSpec['spectralSampling'] =
		units.spectral.kind === 'rgb'
			? undefined
			: units.spectral.kind === 'monochromatic'
				? {
						kind: 'full-domain-sampling',
						minNm: units.spectral.wavelengthNm,
						maxNm: units.spectral.wavelengthNm,
						expectedLane: 0,
					}
				: units.spectral.quadrature === 'shared-nodes'
					? {
							kind: 'discrete-shared-quadrature',
							quadratureId: 'q-default',
							nodes: [
								{
									nodeKey: 'n-550',
									wavelengthNm: 550,
									nodeWeight: 1,
									selectionProbability: 1,
									expectedLane: 0,
								},
							],
						}
					: {
							kind: 'full-domain-sampling',
							minNm: 380,
							maxNm: 780,
							expectedLane: 0,
						};
	const baseSpec: SamplingPlanSpec = {
		identityVersion: G4_IDENTITY_VERSION,
		recipeVersion: G4_RECIPE_VERSION,
		dimensionMapVersion: G4_DIMENSION_MAP_VERSION,
		branchMapVersion: G4_BRANCH_MAP_VERSION,
		snapshotKey: acceptedSnapshotKey(snapshot),
		measurementEpoch: 'epoch-1',
		sourceId: 'src-A',
		units,
		...(defaultSpectralSampling ? { spectralSampling: defaultSpectralSampling } : {}),
		baseGain: 3,
		shapeKey: 'rect-1',
		spectrumKey: 'spec-1',
		mediumKey: 'air',
		physicalRecipeKey: 'phys-v1',
		samplingRecipeKey: 'samp-v1',
		pdfFamily: 'uniform-cosine',
		proposalEpoch: 'prop-epoch-1',
		proposalKeys: ['prop-base', 'prop-alt'],
		designKind: 'per-source-complete',
		purpose: 'estimation',
		designEpoch: 'design-1',
		replicates: [{ replicateId: 'rep-0', randomizationId: 'rand-0' }],
		plannedIntervals: [
			{
				replicateId: 'rep-0',
				sequenceId: 'seq-0',
				firstOrdinal: 0,
				count: 16,
				samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
			},
		],
		...overrides,
	};
	return createSamplingPlan(baseSpec);
}

export function makeSmallAllocationPlan(
	planId: string,
	bytes = 4096,
	overrides: Partial<AllocationPlan> = {},
): AllocationPlan {
	return {
		planVersion: 2,
		planId,
		phases: [
			{ name: 'stage', active: true, entryIds: [`${planId}-e1`] },
			{ name: 'commit', active: true, entryIds: [`${planId}-e1`] },
		],
		entries: [
			{
				id: `${planId}-e1`,
				domain: 'cpu',
				category: 'staged-roots',
				kind: 'independent',
				bytes,
				generationKey: 'gen-1',
				generationState: 'incoming',
				provenance: 'test',
				live: true,
			},
		],
		ceilings: HALL_TRIAL_CEILINGS,
		headroomBytes: 0,
		sharedHeadroomOwner: 'frame-0',
		streaming: true,
		...overrides,
	};
}

/** Build a valid closed root carrying 0, 1 or multiple incident deposits after S+. */
export function makeClosedRoot(options: {
	readonly plan: SamplingPlan;
	readonly replicateId?: string;
	readonly ordinal: number;
	readonly proposalId?: string;
	readonly events: readonly {
		readonly eventId: string;
		readonly u: number;
		readonly v: number;
		readonly power: number;
		readonly rgb?: readonly [number, number, number];
		readonly component?: string;
	}[];
}): RootHistoryInput {
	const spec = options.plan.getSpec();
	const replicateId = options.replicateId ?? spec.replicates[0]!.replicateId;
	const drawRes = options.plan.resolveDraw(replicateId, options.ordinal);
	if (!drawRes.ok) throw new Error(`Unplanned ordinal ${options.ordinal}`);
	const draw = drawRes.value;

	if (options.events.length === 0) {
		return {
			identityVersion: G4_IDENTITY_VERSION,
			measurementEpoch: draw.identity.measurementEpoch,
			snapshotKey: draw.snapshotKey,
			sourceId: draw.sourceId,
			replicateId: draw.replicateId,
			ordinal: draw.ordinal,
			sequenceId: draw.sequenceId,
			designEpoch: draw.designEpoch,
			randomizationId: draw.randomizationId,
			proposalEpoch: draw.proposalEpoch,
			proposalId: options.proposalId ?? spec.proposalKeys[0]!,
			status: 'complete',
			descendants: [
				{
					historyId: 'h-launch',
					parentHistoryId: null,
					lane: 0,
					splitAncestry: [],
					expectedChildCount: 0,
					bounce: 0,
					event: 'launch',
					measure: 'density',
					mediumStack: [],
					throughput: [1, 1, 1],
					prefixFlags: EMPTY_PREFIX_FLAGS,
					status: 'terminal',
					outcome: 'miss',
				},
			],
			sink: [
				{
					eventId: `miss-${draw.sourceId}-${draw.ordinal}`,
					historyId: 'h-launch',
					payload: { kind: 'no-deposit', outcome: 'miss' },
				},
			],
		};
	}

	const descendants: RootHistoryInput['descendants'][number][] = [
		{
			historyId: 'h-launch',
			parentHistoryId: null,
			lane: 0,
			splitAncestry: [],
			expectedChildCount: 1,
			bounce: 0,
			event: 'launch',
			measure: 'density',
			mediumStack: [],
			throughput: [1, 1, 1],
			prefixFlags: EMPTY_PREFIX_FLAGS,
			status: 'continuing',
			outcome: null,
		},
		{
			historyId: 'h-s1',
			parentHistoryId: 'h-launch',
			lane: 0,
			splitAncestry: [0],
			expectedChildCount: options.events.length,
			bounce: 1,
			event: 'specular',
			measure: 'density',
			mediumStack: [],
			throughput: [1, 1, 1],
			prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
			status: 'continuing',
			outcome: null,
		},
	];
	const sink: RootSinkEvent[] = [];

	options.events.forEach((ev, idx) => {
		const hId = `h-arr-${idx}`;
		descendants.push({
			historyId: hId,
			parentHistoryId: 'h-s1',
			lane: 0,
			splitAncestry: [0, idx],
			expectedChildCount: 0,
			bounce: 2,
			event: 'specular',
			measure: 'density',
			mediumStack: [],
			throughput: [1, 1, 1],
			prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
			status: 'terminal',
			outcome: 'incident',
		});
		sink.push({
			eventId: ev.eventId,
			historyId: hId,
			address: makeSurfaceAddress({
				component: ev.component ?? 'comp-main',
				chart: { kind: 's1-chart', chartId: 'chart-0', u: ev.u, v: ev.v },
			}),
			incomingDirection: [0, 0, 1],
			payload: {
				kind: 'rgb-control',
				workingBasis: 'linear-rec709',
				linearRgb: ev.rgb ? [...ev.rgb] : [ev.power, ev.power, ev.power],
				power: { value: ev.power, basis: 'calibrated-W' },
			},
		});
	});

	return {
		identityVersion: G4_IDENTITY_VERSION,
		measurementEpoch: draw.identity.measurementEpoch,
		snapshotKey: draw.snapshotKey,
		sourceId: draw.sourceId,
		replicateId: draw.replicateId,
		ordinal: draw.ordinal,
		sequenceId: draw.sequenceId,
		designEpoch: draw.designEpoch,
		randomizationId: draw.randomizationId,
		proposalEpoch: draw.proposalEpoch,
		proposalId: options.proposalId ?? spec.proposalKeys[0]!,
		status: 'complete',
		descendants,
		sink,
	};
}

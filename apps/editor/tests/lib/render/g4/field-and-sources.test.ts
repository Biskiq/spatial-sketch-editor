import { describe, expect, it } from 'vitest';

import {
	admitRootTransaction,
	admitRootTransactions,
	createRootTransaction,
	createSourceStratum,
	readRootTransaction,
	readSourceStratum,
	sourceStratumComplete,
	sourceStratumKey,
	validateRootTransaction,
	validateSourceStratum,
	type RootDescendant,
	type RootTransaction,
	type SourceStratum,
} from '$lib/render/g4/source';
import {
	BOUNCE_DIMENSION_SLOTS,
	LAUNCH_DIMENSION_SLOTS,
	bounceDimension,
	branchCoordinateKey,
	childBranch,
	childStream,
	launchDimension,
	rejectionStream,
	seedIdentityKey,
	validateBranchCoordinate,
	validateDimensionMap,
	validateSeedIdentity,
	type BranchCoordinate,
	type SeedIdentity,
} from '$lib/render/g4/randomization';
import {
	createFieldPage,
	readFieldPage,
	validateFieldPage,
	type FieldPage,
} from '$lib/render/g4/field';
import {
	createReconstructedField,
	readReconstructedField,
	validateReconstructedField,
	type ReconstructedField,
} from '$lib/render/g4/reconstructed';
import {
	admitFieldQuery,
	queryRequiredMoments,
	type FieldQuery,
} from '$lib/render/g4/field-query';
import {
	admitOperatorSolution,
	applyCausticRhsUpdate,
	canReuseOperatorFactors,
	checkRhsReflection,
	createOperatorLease,
	createOverlapMap,
	operatorFactorGuardKey,
	readOperatorLease,
	readOverlapMap,
	validateOperatorLease,
	validateOverlapMap,
	type OrdinaryPathSums,
	type FactorReuseContext,
	type OperatorLease,
	type OperatorRhsSolution,
	type OperatorSignature,
} from '$lib/render/g4/operator';
import {
	ALLOCATION_FIXTURE_CONSTANTS,
	CPU_MEMORY_CEILING_BYTES,
	GPU_MEMORY_CEILING_BYTES,
	MIB,
	admitSimultaneousAllocation,
	evaluateAllocationPlan,
	safeMul,
	safeSum,
	validateAllocationPlan,
	validateSharedHeadroom,
	type AllocationCategory,
	type AllocationEntry,
	type AllocationPlan,
} from '$lib/render/g4/allocation';
import { resolveHalfOpenScoreTie } from '$lib/render/g4/tie';
import {
	createReplayManifest,
	readReplayManifest,
	replayManifestKey,
	replaySeedIdentity,
	replaySeedKey,
	sameReplayManifest,
	validateReplayManifest,
	type ReplayManifest,
} from '$lib/render/g4/replay';
import {
	basisLayoutFor,
	coupledSpectral,
	exitanceUnits,
	fullCoverage,
	incidentDensityUnits,
	lambertDescriptor,
	radianceUnits,
	radiometricUnits,
	rgbSpectral,
	surfaceAddress,
	surfaceMeasure,
	positiveVectorForMoment,
} from './g4-test-fixtures';
import {
	U_RECEIVER_CONTRACT_NAME,
	U_RECEIVER_CONTRACT_VERSION,
	type UReceiverQuery,
} from '$lib/render/g4/u-receiver';

function sourceStratum(overrides: Partial<SourceStratum> = {}): SourceStratum {
	return {
		identityVersion: 1,
		sourceId: 's1',
		snapshotKey: 'snap-1',
		units: radiometricUnits,
		baseGain: 1,
		shapeKey: 'shape-1',
		spectrumKey: 'spectrum-1',
		mediumKey: 'air',
		pdfFamily: 'area',
		proposalEpoch: 'prop-1',
		proposalKeys: ['pk-1', 'pk-2'],
		sequence: { kind: 'iid', sequenceId: 'seq-1', designEpoch: 'design-1' },
		replicates: [
			{ replicateId: 'r1', randomizationId: 'rand-r1' },
			{ replicateId: 'r2', randomizationId: 'rand-r2' },
		],
		ranges: [{ replicateId: 'r1', firstOrdinal: 0, count: 5, complete: true }],
		counts: { planned: 5, completed: 5, misses: 2 },
		complete: true,
		...overrides,
	};
}

function descendant(overrides: Partial<RootDescendant> = {}): RootDescendant {
	return {
		historyId: 'h-launch',
		parentHistoryId: null,
		lane: 0,
		splitAncestry: [],
		expectedChildCount: 0,
		bounce: 0,
		event: 'launch',
		measure: 'mass',
		mediumStack: [],
		throughput: [1, 1, 1],
		prefixFlags: { hasSpecular: false, hasDiffuse: false, exchangeGap: false },
		status: 'continuing',
		outcome: null,
		...overrides,
	};
}

function rootTransaction(overrides: Partial<RootTransaction> = {}): RootTransaction {
	return {
		identityVersion: 1,
		sourceId: 's1',
		replicateId: 'r1',
		designEpoch: 'design-1',
		randomizationId: 'rand-r1',
		ordinal: 0,
		proposalId: 'prop-1',
		snapshotKey: 'snap-1',
		sequenceId: 'seq-1',
		status: 'complete',
		complete: true,
		descendants: [
			descendant({ expectedChildCount: 1 }),
			descendant({
				historyId: 'h-mixed',
				parentHistoryId: 'h-launch',
				lane: 1,
				splitAncestry: [0],
				expectedChildCount: 1,
				bounce: 1,
				event: 'specular',
				prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
				mediumStack: [{ occurrencePath: 'o1', mediumKey: 'glass' }],
				status: 'continuing',
				outcome: null,
			}),
			descendant({
				historyId: 'h-terminal',
				parentHistoryId: 'h-mixed',
				lane: 2,
				splitAncestry: [0, 0],
				bounce: 2,
				event: 'specular',
				prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
				status: 'terminal',
				outcome: 'incident',
			}),
		],
		sink: [
			{
				eventId: 'ev-mixed',
				kind: 'incident',
				historyId: 'h-mixed',
				address: surfaceAddress(),
				incomingDirection: [0, 0, 1],
				spectral: { kind: 'rgb' },
				scoreWeight: 0.25,
			},
			{
				eventId: 'ev-terminal',
				kind: 'incident',
				historyId: 'h-terminal',
				address: surfaceAddress(),
				incomingDirection: [0, 0, 1],
				spectral: { kind: 'rgb' },
				scoreWeight: 0.5,
			},
		],
		...overrides,
	};
}

function seed(overrides: Partial<SeedIdentity> = {}): SeedIdentity {
	return {
		identityVersion: 1,
		recipeKey: 'recipe-1',
		role: 'source-sample',
		purpose: 'estimation',
		designEpoch: 'design-1',
		randomizationId: 'rand-r1',
		replicateId: 'r1',
		sourceId: 's1',
		sequenceId: 'seq-1',
		stream: { kind: 'root', ordinal: 0 },
		...overrides,
	};
}

function branch(overrides: Partial<BranchCoordinate> = {}): BranchCoordinate {
	return {
		version: 1,
		recipeKey: 'recipe-1',
		replicateId: 'r1',
		sourceId: 's1',
		rootOrdinal: 0,
		lane: 0,
		splitAncestry: [],
		...overrides,
	};
}

function replayManifest(overrides: Partial<ReplayManifest> = {}): ReplayManifest {
	return {
		manifestVersion: 1,
		recipeVersion: 1,
		identityVersion: 1,
		dimensionMapVersion: 1,
		branchMapVersion: 1,
		recipeKey: 'recipe-1',
		snapshotKey: 'snap-1',
		optionsKey: 'opts-1',
		sourceIds: ['s1', 's2'],
		sourceStrataKeys: ['stratum-1', 'stratum-2'],
		proposals: [
			{ sourceId: 's1', proposalEpoch: 'pe-1', proposalKeys: ['pk-1', 'pk-2'] },
			{ sourceId: 's2', proposalEpoch: 'pe-2', proposalKeys: ['pk-3'] },
		],
		random: {
			designEpoch: 'design-1',
			purpose: 'estimation',
			replicates: [
				{ replicateId: 'r1', randomizationId: 'rand-r1' },
				{ replicateId: 'r2', randomizationId: 'rand-r2' },
			],
			rejectionStreams: 'separate-named',
			childStreams: 'separate-named',
		},
		ranges: [
			{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 0, count: 5, complete: true },
			{ sourceId: 's2', replicateId: 'r2', sequenceId: 'seq-1', firstOrdinal: 0, count: 2, complete: true },
		],
		geometryDependencies: ['mesh-1'],
		materialDependencies: ['mat-1'],
		boundaries: ['bnd-1'],
		units: radianceUnits,
		spectral: rgbSpectral,
		state: { kind: 'streamed-field', pagePackingVersion: 1 },
		retention: { class: 'streamed' },
		...overrides,
	};
}

/**
 * Accumulate exact raw first-moment sum and packed upper-triangular outer
 * products `Σ X_n X_n^T` from explicit per-root vectors (each vector already
 * summing all lanes/descendants of one root; misses contribute the zero vector).
 */
function rootStatisticsFromVectors(rootVectors: readonly (readonly number[])[]): {
	readonly sum: number[];
	readonly crossProducts: number[];
	readonly scoreCount: number;
} {
	const dim = rootVectors[0]?.length ?? 0;
	const sum = Array.from({ length: dim }, () => 0);
	const crossProducts = Array.from({ length: (dim * (dim + 1)) / 2 }, () => 0);
	let scoreCount = 0;
	for (const x of rootVectors) {
		if (x.some((v) => v !== 0)) scoreCount += 1;
		for (let i = 0; i < dim; i += 1) sum[i] = sum[i]! + x[i]!;
		let k = 0;
		for (let i = 0; i < dim; i += 1) {
			for (let j = i; j < dim; j += 1) {
				crossProducts[k] = crossProducts[k]! + x[i]! * x[j]!;
				k += 1;
			}
		}
	}
	return { sum, crossProducts, scoreCount };
}

// Explicit 5-root sample for s1/r1 (3 hits including a split with partial
// cancellation across descendants summed before outer product, plus 2 misses).
const EXPLICIT_BLOCK_ROOTS: readonly (readonly number[])[] = [
	[0.4 + 0.1, 0.3 - 0.1, 0.2, 0.5], // split root: descendants summed per root first
	[0.2, 0.6, 0.1, 0.4],
	[0.3, 0.2, 0.7, 0.6],
	[0, 0, 0, 0], // miss 1
	[0, 0, 0, 0], // miss 2
];
const EXPLICIT_BLOCK_STATS = rootStatisticsFromVectors(EXPLICIT_BLOCK_ROOTS);

function fieldPage(overrides: Partial<FieldPage> = {}): FieldPage {
	return {
		recipeVersion: 1,
		identityVersion: 1,
		packingVersion: 1,
		snapshotKey: 'snap-1',
		partition: {
			generation: 'part-1',
			cells: [
				{ leafId: 'leaf-a', geometricAreaM2: 1, coveredAreaM2: 0.75, supportErrorM2: 0.05, coverage: 'supported' },
				{ leafId: 'leaf-b', geometricAreaM2: 0.5, coveredAreaM2: 0.5, supportErrorM2: 0, coverage: 'sampled-zero' },
				{ leafId: 'leaf-c', geometricAreaM2: 0.25, coveredAreaM2: 0, supportErrorM2: 0, coverage: 'missing-coverage' },
			],
		},
		basis: {
			generation: 'basis-1',
			spectral: rgbSpectral,
			moments: ['incident-rgb', 'incident-power'],
			layout: basisLayoutFor(['incident-rgb', 'incident-power']),
		},
		sources: ['s1', 's2'],
		replicates: ['r1', 'r2'],
		blocks: [
			{
				sourceId: 's1',
				replicateId: 'r1',
				leafId: 'leaf-a',
				moments: ['incident-rgb', 'incident-power'],
				sum: EXPLICIT_BLOCK_STATS.sum,
				crossProducts: EXPLICIT_BLOCK_STATS.crossProducts,
				scoreCount: EXPLICIT_BLOCK_STATS.scoreCount,
			},
		],
		bandwidth: { key: 'bw-1', supportM2: 0.02, supportErrorM2: 0.001 },
		sampleRanges: [
			{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 0, count: 5, complete: true },
			{ sourceId: 's2', replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 0, count: 2, complete: true },
		],
		rootCounts: [
			{ sourceId: 's1', replicateId: 'r1', roots: 5, misses: 2 },
			{ sourceId: 's2', replicateId: 'r1', roots: 2, misses: 0 },
		],
		retention: { kind: 'streamed', replayManifestKey: 'replay-1' },
		boundary: {
			links: [{ from: 'leaf-a', to: 'leaf-b', edgeLengthM: 0.3, barrier: false }],
			errorFlags: [],
		},
		coverage: fullCoverage(),
		...overrides,
	};
}

const DEFAULT_FIELD_MOMENTS: ReconstructedField['moments'] = [
	'incident-rgb',
	'incident-power',
	'spectral-incident-basis',
	'spectral-material-response',
	'coupled-dielectric-incident-factor',
	'charlie-joint-events',
];

function defaultSourceMomentsFor(
	moments: ReconstructedField['moments'],
): ReconstructedField['sourceMoments'] {
	return ['s1', 's2'].flatMap((sourceId) =>
		moments.map((moment) => ({
			sourceId,
			replicateId: null,
			moment,
			values: [{ leafId: 'leaf-a', value: positiveVectorForMoment(moment) }],
		})),
	);
}

function reconstructedField(overrides: Partial<ReconstructedField> = {}): ReconstructedField {
	const moments = overrides.moments ?? DEFAULT_FIELD_MOMENTS;
	return {
		recipeVersion: 1,
		identityVersion: 1,
		snapshotKey: 'snap-1',
		fieldGeneration: 'field-1',
		partitionGeneration: 'part-1',
		basisGeneration: 'basis-1',
		spectral: rgbSpectral,
		units: incidentDensityUnits,
		moments,
		basisLayout: basisLayoutFor(moments),
		binding: {
			materialGeneration: 'm1',
			responseGeneration: 'resp-1',
			frameGeneration: 'f1',
			side: 'front',
		},
		sources: ['s1', 's2'],
		sourceMoments: defaultSourceMomentsFor(moments),
		sampling: [
			{ sourceId: 's1', replicateId: null, roots: 5, misses: 0, state: 'sampled' },
			{ sourceId: 's2', replicateId: null, roots: 2, misses: 0, state: 'sampled' },
		],
		validDomain: {
			leafIds: ['leaf-a', 'leaf-b'],
			areas: [
				{ leafId: 'leaf-a', areaM2: 0.75, supportErrorM2: 0.05, coverage: 'supported' },
				{ leafId: 'leaf-b', areaM2: 0.5, supportErrorM2: 0, coverage: 'sampled-zero' },
			],
		},
		reconstruction: {
			settingsKey: 'recon-1',
			operatorKey: 'lease-1',
			solutionGeneration: 'sol-1',
			solution: null,
			bandwidthKey: 'bw-1',
			errorFlags: [],
		},
		error: { relativeBound: 0.05, labels: ['statistical'] },
		coverage: fullCoverage(),
		replayManifestKey: 'replay-1',
		replayOnly: false,
		...overrides,
	};
}

function ownedField(overrides: Partial<ReconstructedField> = {}): ReconstructedField {
	return createReconstructedField(reconstructedField(overrides));
}

function uQuery(overrides: Partial<UReceiverQuery> = {}): UReceiverQuery {
	return {
		contract: U_RECEIVER_CONTRACT_NAME,
		version: U_RECEIVER_CONTRACT_VERSION,
		address: surfaceAddress(),
		leafId: 'leaf-a',
		snapshotKey: 'snap-1',
		fieldGeneration: 'field-1',
		responseGeneration: 'resp-1',
		outgoingDirection: [0, 0, 1],
		materialGeneration: 'm1',
		frameGeneration: 'f1',
		spectral: rgbSpectral,
		units: radianceUnits,
		family: 'lambert-explicit',
		sourceFilter: null,
		requiredMoments: ['incident-rgb'],
		...overrides,
	};
}

function overlapMap(overrides: Partial<ReturnType<typeof createOverlapMap>> = {}) {
	return createOverlapMap({
		identityVersion: 1,
		generation: 'ov-1',
		sourcePartitionGeneration: 'part-1',
		targetPartitionGeneration: 'part-2',
		sourceLeaves: [
			{
				leafId: 'leaf-a',
				geometricAreaM2: 1,
				coveredAreaM2: 0.75,
				excludedAreaM2: 0.45,
				unresolvedAreaM2: 0,
				supportErrorM2: 0,
			},
		],
		targetLeaves: [
			{
				leafId: 'leaf-b',
				geometricAreaM2: 0.5,
				coveredAreaM2: 0.5,
				excludedAreaM2: 0.3,
				unresolvedAreaM2: 0,
				supportErrorM2: 0,
			},
			{
				leafId: 'leaf-c',
				geometricAreaM2: 0.25,
				coveredAreaM2: 0.25,
				excludedAreaM2: 0.15,
				unresolvedAreaM2: 0,
				supportErrorM2: 0,
			},
		],
		coverage: 'complete',
		conservativeUse: false,
		entries: [
			{
				fromLeafId: 'leaf-a',
				toLeafId: 'leaf-b',
				overlapAreaM2: 0.2,
				geometricBoundM2: 0.21,
				sourceMarginM2: 0.02,
				targetMarginM2: 0.02,
				matchedRemainderM2: 0.01,
				mismatch: false,
			},
			{
				fromLeafId: 'leaf-a',
				toLeafId: 'leaf-c',
				overlapAreaM2: 0.1,
				geometricBoundM2: 0.2,
				sourceMarginM2: 0.05,
				targetMarginM2: 0.02,
				matchedRemainderM2: 0.01,
				mismatch: true,
			},
		],
		totalOverlapM2: 0.3,
		mismatchCount: 1,
		...overrides,
	});
}

function operatorSignature(overrides: Partial<OperatorSignature> = {}): OperatorSignature {
	return {
		patches: ['p1', 'p2'],
		overlapKey: 'ov-1',
		operatorGeneration: 'op-1',
		reciprocalOperatorGeneration: 'rop-1',
		qMask: 2,
		qMaskRoute: 'q-exchange',
		activeSystemKey: 'active-1',
		reflectanceKey: 'refl-1',
		solverOptionsKey: 'solve-1',
		...overrides,
	};
}

function factorReuseContext(overrides: Partial<FactorReuseContext> = {}) {
	return {
		...operatorSignature(),
		expectedFactors: [
			{
				matrixKey: 'op-1/part-1',
				basisKey: 'rgb',
				reciprocalKey: 'rop-key-1',
				key: 'factor-1',
			},
		],
		...overrides,
	};
}

function rhsSolution(overrides: Partial<OperatorRhsSolution> = {}): OperatorRhsSolution {
	return {
		rhsId: 'rhs-h0',
		rhsInput: 'incident-h0',
		reflectanceApplied: true,
		solutionGeneration: 'sol-1',
		residual: 0.001,
		bound: 0.01,
		q: { kind: 'rgb', value: [0.4, 0.5, 0.6] },
		withheld: null,
		patchValidity: [
			{ patchId: 'p1', state: 'valid' },
			{ patchId: 'p2', state: 'valid' },
		],
		...overrides,
	};
}

function operatorLease(overrides: Partial<OperatorLease> = {}): OperatorLease {
	return createOperatorLease({
		identityVersion: 1,
		leaseId: 'lease-1',
		signature: operatorSignature(),
		factors: {
			complete: true,
			entries: [
				{
					matrixKey: 'op-1/part-1',
					basisKey: 'rgb',
					reciprocalKey: 'rop-key-1',
					key: 'factor-1',
				},
			],
		},
		solutions: [
			rhsSolution(),
			rhsSolution({
				rhsId: 'rhs-reflected',
				rhsInput: 'already-reflected',
				reflectanceApplied: false,
				solutionGeneration: 'sol-2',
				q: { kind: 'rgb', value: [0.1, 0.1, 0.1] },
			}),
			rhsSolution({
				rhsId: 'rhs-withheld',
				solutionGeneration: 'sol-3',
				q: null,
				withheld: { reason: 'capped' },
			}),
		],
		...overrides,
	});
}

function fixtureAllocationPlan(
	sources: number,
	lanes: number,
	branches: number,
	hits: number,
	retain: boolean,
	planId = `fixture-${sources}-${lanes}-${branches}-${hits}-${retain ? 'retain' : 'stream'}`,
): AllocationPlan {
	const cells = ALLOCATION_FIXTURE_CONSTANTS.cells;
	const roots = ALLOCATION_FIXTURE_CONSTANTS.roots;
	const replicates = ALLOCATION_FIXTURE_CONSTANTS.replicates;
	const channels = ALLOCATION_FIXTURE_CONSTANTS.moments;
	const scoreCount = roots * lanes * branches * hits;
	const footprint: Record<string, number> = {
		geometry: cells * 64,
		raw: cells * sources * replicates * channels * 4,
		scores: retain ? scoreCount * 32 : 0,
		queues: 2048 * lanes * branches * 128,
		stats: cells * (4 + 10) * 8,
		graph: cells * (4 + 6 * 12),
		reconstruct: cells * channels * 8 * 2,
		solverAndFactors: 6 * MIB,
		oldAndNewDisplay: 2 * cells * 16,
		stagingAndTransfer: 2 * MIB,
		prior: 4 * MIB,
		metadataAndSlack: 2 * MIB,
	};
	const categories: Record<string, AllocationCategory> = {
		geometry: 'field-blocks',
		raw: 'field-blocks',
		scores: 'retained-scores',
		queues: 'source-strata',
		stats: 'field-blocks',
		graph: 'field-blocks',
		reconstruct: 'reconstruction',
		solverAndFactors: 'operator-factors',
		oldAndNewDisplay: 'publication',
		stagingAndTransfer: 'replay',
		prior: 'ordinary',
		metadataAndSlack: 'ordinary',
	};
	const entries: AllocationEntry[] = [
		{
			id: 'shared-prior',
			domain: 'cpu',
			category: 'ordinary',
			kind: 'shared',
			sharedKey: 'frame-shared-prior',
			bytes: 32 * MIB,
			generationKey: 'gen-prior',
			generationState: 'current',
			provenance: 'fixture shared prior working set (illustrative)',
			live: true,
		},
		...Object.entries(footprint).map(([key, bytes]) => ({
			id: `new-${key}`,
			domain: 'cpu' as const,
			category: categories[key]!,
			kind: 'independent' as const,
			bytes,
			generationKey: `gen-${key}`,
			generationState: key === 'scores' && retain ? 'retained' as const : 'incoming' as const,
			provenance: `fixture footprint ${key} (illustrative, not a hardware measurement)`,
			live: true,
		})),
	];
	return {
		planVersion: 2,
		planId,
		phases: [
			{
				name: 'peak',
				active: true,
				entryIds: entries.map((entry) => entry.id),
			},
		],
		entries,
		ceilings: { cpu: CPU_MEMORY_CEILING_BYTES, gpu: GPU_MEMORY_CEILING_BYTES },
		headroomBytes: 0,
		sharedHeadroomOwner: 'frame',
		streaming: true,
	};
}

describe('G4 source strata and root transactions', () => {
	it('tracks complete root ranges including misses and validates source identity', () => {
		const stratum = sourceStratum();
		expect(validateSourceStratum(stratum)).toEqual([]);
		expect(readSourceStratum(stratum).ok).toBe(true);
		expect(sourceStratumComplete(stratum)).toBe(true);
		expect(Object.isFrozen(createSourceStratum(stratum))).toBe(true);
		expect(sourceStratumKey(stratum)).toContain('prop-1');
		const zero = sourceStratum({
			ranges: [],
			counts: { planned: 0, completed: 0, misses: 0 },
		});
		expect(validateSourceStratum(zero)).toEqual([]);
		expect(sourceStratumComplete(zero)).toBe(true);
		expect(
			validateSourceStratum(
				sourceStratum({
					ranges: [
						{ replicateId: 'r1', firstOrdinal: 0, count: 3, complete: true },
						{ replicateId: 'r1', firstOrdinal: 2, count: 3, complete: true },
					],
					counts: { planned: 6, completed: 6, misses: 1 },
				}),
			).map((e) => e.code),
		).toContain('overlapping-root-range');
		expect(
			validateSourceStratum(
				sourceStratum({ ranges: [{ replicateId: 'r1', firstOrdinal: 0, count: 5, complete: false as never }] }),
			).map((e) => e.code),
		).toContain('incomplete-range');
		expect(
			validateSourceStratum(sourceStratum({ counts: { planned: 6, completed: 5, misses: 2 } })).map(
				(e) => e.code,
			),
		).toContain('complete-stratum-mismatch');
		expect(
			validateSourceStratum(
				sourceStratum({
					replicates: [
						{ replicateId: 'r1', randomizationId: 'same' },
						{ replicateId: 'r2', randomizationId: 'same' },
					],
				}),
			).map((e) => e.code),
		).toContain('duplicate-randomization-id');
		expect(
			validateSourceStratum(sourceStratum({ proposalKeys: ['pk', 'pk'] })).map((e) => e.code),
		).toContain('duplicate-proposal-key');
	});

	it('proves root ancestry, completeness, cancellation and exactly-once admission', () => {
		const transaction = rootTransaction();
		expect(validateRootTransaction(transaction)).toEqual([]);
		expect(readRootTransaction(transaction).ok).toBe(true);
		expect(Object.isFrozen(createRootTransaction(transaction))).toBe(true);
		expect(
			validateRootTransaction({ ...transaction, complete: false as never }).map((e) => e.code),
		).toContain('completeness-status-mismatch');
		expect(() => createRootTransaction({ ...transaction, complete: false as never })).toThrow();
		// Declared completeness without branch closure is rejected.
		const openLeaf = rootTransaction({ descendants: [descendant()], sink: [] });
		expect(validateRootTransaction(openLeaf).map((e) => e.code)).toContain('complete-with-open-branch');
		expect(
			validateRootTransaction(
				rootTransaction({
					descendants: [
						descendant(),
						descendant({
							historyId: 'h-mixed',
							parentHistoryId: 'ghost',
							lane: 1,
							splitAncestry: [0],
							bounce: 1,
							event: 'specular',
							status: 'terminal',
							outcome: 'incident',
						}),
					],
				}),
			).map((e) => e.code),
		).toContain('unknown-parent-history');
		expect(
			validateRootTransaction(
				rootTransaction({
					descendants: [
						descendant(),
						descendant({
							historyId: 'b',
							parentHistoryId: 'h-launch',
							lane: 1,
							splitAncestry: [1, 0],
							bounce: 2,
							event: 'specular',
							status: 'terminal',
							outcome: 'miss',
						}),
					],
					sink: [{ eventId: 'ev-b', kind: 'miss', historyId: 'b', spectral: { kind: 'rgb' }, scoreWeight: 0 }],
				}),
			).map((e) => e.code),
		).toContain('ancestry-prefix-mismatch');
		expect(
			validateRootTransaction(
				rootTransaction({
					descendants: [
						descendant(),
						descendant({ historyId: 'b', parentHistoryId: 'h-launch', lane: 1, splitAncestry: [0], bounce: 1, event: 'specular', status: 'terminal', outcome: 'miss' }),
						descendant({ historyId: 'c', parentHistoryId: 'h-launch', lane: 1, splitAncestry: [0], bounce: 1, event: 'specular', status: 'terminal', outcome: 'miss' }),
					],
					sink: [
						{ eventId: 'ev-b', kind: 'miss', historyId: 'b', spectral: { kind: 'rgb' }, scoreWeight: 0 },
						{ eventId: 'ev-c', kind: 'miss', historyId: 'c', spectral: { kind: 'rgb' }, scoreWeight: 0 },
					],
				}),
			).map((e) => e.code),
		).toContain('duplicate-branch');
		const repeatedMedium = rootTransaction({
			status: 'incomplete',
			complete: false,
			descendants: [
				descendant({
					historyId: 'a',
					mediumStack: [
						{ occurrencePath: 'o1', mediumKey: 'glass' },
						{ occurrencePath: 'o1', mediumKey: 'glass' },
					],
				}),
			],
			sink: [],
		});
		expect(validateRootTransaction(repeatedMedium).map((e) => e.code)).toContain('repeated-medium-occurrence');
		// Duplicate scoring of one event and multiple incident observations are distinct.
		expect(
			validateRootTransaction({
				...transaction,
				sink: [...transaction.sink, { ...transaction.sink[1]!, eventId: 'ev-mixed' }],
			}).map((e) => e.code),
		).toContain('duplicate-event-id');
		expect(
			validateRootTransaction({
				...transaction,
				sink: [...transaction.sink, { ...transaction.sink[0]!, eventId: 'ev-mixed-2' }],
			}).map((e) => e.code),
		).toContain('multiple-incident-sinks');
		expect(
			validateRootTransaction({
				...transaction,
				sink: transaction.sink.slice(0, 1),
			}).map((e) => e.code),
		).toContain('missing-terminal-sink');
		expect(
			validateRootTransaction({
				...transaction,
				descendants: [
					descendant(),
					descendant({ historyId: 'h-terminal', parentHistoryId: 'h-launch', lane: 1, splitAncestry: [0], bounce: 1, event: 'specular', status: 'terminal', outcome: 'miss' }),
				],
				sink: [{ ...transaction.sink[1]!, historyId: 'h-terminal' }],
			}).map((e) => e.code),
		).toContain('outcome-sink-mismatch');
		const badScore = rootTransaction({
			descendants: [
				descendant(),
				descendant({ historyId: 'b', parentHistoryId: 'h-launch', lane: 1, splitAncestry: [0], bounce: 1, event: 'specular', status: 'terminal', outcome: 'miss' }),
			],
			sink: [{ eventId: 'ev-bad', kind: 'miss', historyId: 'b', spectral: { kind: 'rgb' }, scoreWeight: -1 }],
		});
		expect(validateRootTransaction(badScore).map((e) => e.code)).toContain('invalid-score-weight');
		const missingHistory = rootTransaction({
			sink: [{ eventId: 'ev-x', kind: 'miss', historyId: 'missing', spectral: { kind: 'rgb' }, scoreWeight: 0 }],
		});
		expect(validateRootTransaction(missingHistory).map((e) => e.code)).toContain('unknown-history-id');
		// Incomplete and cancelled roots validate structurally but never enter the denominator.
		const incomplete = rootTransaction({ status: 'incomplete', complete: false, descendants: [descendant()], sink: [] });
		expect(validateRootTransaction(incomplete)).toEqual([]);
		expect(admitRootTransaction(incomplete)).toMatchObject({ admitted: false, reason: 'incomplete' });
		const cancelled = rootTransaction({
			status: 'cancelled',
			complete: false,
			descendants: [
				descendant({ expectedChildCount: 1 }),
				descendant({
					historyId: 'h-cancel',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'terminated',
					status: 'cancelled',
					outcome: 'cancelled',
				}),
			],
			sink: [{ eventId: 'ev-cancel', kind: 'cancelled', historyId: 'h-cancel', spectral: { kind: 'rgb' }, scoreWeight: 0 }],
		});
		expect(validateRootTransaction(cancelled)).toEqual([]);
		expect(admitRootTransaction(cancelled)).toMatchObject({ admitted: false, reason: 'cancelled' });
		const alternate = rootTransaction({ ordinal: 1 });
		const later = rootTransaction({ ordinal: 2 });
		const batch = admitRootTransactions([transaction, transaction, alternate, incomplete, cancelled, later]);
		expect(batch.admitted.map((root) => root.ordinal)).toEqual([0, 1, 2]);
		expect(batch.excluded.map((entry) => entry.reason)).toEqual(['duplicate', 'incomplete', 'cancelled']);
		expect(batch.normalizationCounts).toEqual([
			{
				sourceId: 's1',
				replicateId: 'r1',
				snapshotKey: 'snap-1',
				designEpoch: 'design-1',
				randomizationId: 'rand-r1',
				sequenceId: 'seq-1',
				roots: 3,
				misses: 0,
			},
		]);
	});
});

describe('G4 deterministic seed, dimension and branch maps', () => {
	it('names root, rejection and child streams independently and freezes dimension slots', () => {
		expect(validateSeedIdentity(seed())).toEqual([]);
		const root0 = seedIdentityKey(seed());
		const root1 = seedIdentityKey(seed({ stream: { kind: 'root', ordinal: 1 } }));
		const rejection = seedIdentityKey(
			seed({ stream: rejectionStream(0, 0, 0) }),
		);
		const child = seedIdentityKey(
			seed({ stream: childStream(0, 1, [0]) }),
		);
		expect(new Set([root0, root1, rejection, child]).size).toBe(4);
		expect(root0).not.toBe(seedIdentityKey(seed({ role: 'proposal' })));
		expect(root0).not.toBe(seedIdentityKey(seed({ replicateId: 'r2' })));
		expect(root0).not.toBe(seedIdentityKey(seed({ sourceId: 's2' })));
		expect(root0).not.toBe(seedIdentityKey(seed({ designEpoch: 'design-2' })));
		// Length-prefix framing prevents role/recipe boundary collisions.
		const weird = seedIdentityKey(seed({ recipeKey: 'a|1:b' }));
		const plain = seedIdentityKey(seed({ recipeKey: 'a', role: 'source-sample', designEpoch: '1:b' }));
		expect(weird).not.toBe(plain);

		expect(LAUNCH_DIMENSION_SLOTS).toHaveLength(8);
		expect(BOUNCE_DIMENSION_SLOTS).toHaveLength(8);
		expect(validateDimensionMap()).toEqual([]);
		expect(launchDimension('source-position-u')).toBe(0);
		expect(launchDimension('launch-fallback')).toBe(7);
		expect(bounceDimension(0, 'proposal')).toBe(8);
		expect(bounceDimension(0, 'spare')).toBe(15);
		expect(bounceDimension(1, 'proposal')).toBe(16);
		expect(bounceDimension(2, 'split-branch')).toBe(30);
		expect(() => bounceDimension(-1, 'proposal')).toThrow();
		expect(() => bounceDimension(Number.MAX_SAFE_INTEGER, 'proposal')).toThrow();
	});

	it('tracks split ancestry without collapsing lanes or parent keys', () => {
		const parent = branch();
		const childA = childBranch(parent, 1, 2);
		const childB = childBranch(parent, 0, 2);
		expect(validateBranchCoordinate(parent)).toEqual([]);
		expect(validateBranchCoordinate(childA)).toEqual([]);
		expect(childA.splitAncestry).toEqual([1]);
		expect(childBranch(childA, 0, 3).splitAncestry).toEqual([1, 0]);
		expect(branchCoordinateKey(parent)).not.toBe(branchCoordinateKey(childA));
		expect(branchCoordinateKey(childA)).not.toBe(branchCoordinateKey(childB));
		expect(() => childBranch(parent, -1, 0)).toThrow();
	});
});

describe('G4 field pages, reconstructed fields and query admission', () => {
	it('validates sparse pages, complete ranges, replay-only retention and zero-score exclusion', () => {
		const page = fieldPage();
		expect(validateFieldPage(page)).toEqual([]);
		expect(readFieldPage(page).ok).toBe(true);
		expect(Object.isFrozen(createFieldPage(page))).toBe(true);
		const zeroBlock = {
			...page,
			blocks: [{ ...page.blocks[0]!, scoreCount: 0 }],
		};
		expect(validateFieldPage(zeroBlock).map((e) => e.code)).toContain('zero-score-block');
		const replayOnly = fieldPage({
			blocks: [],
			retention: { kind: 'replay-only', replayManifestKey: 'replay-1' },
		});
		expect(validateFieldPage(replayOnly)).toEqual([]);
		const replayWithBlock = { ...page, retention: { kind: 'replay-only' as const, replayManifestKey: 'replay-1' } };
		expect(validateFieldPage(replayWithBlock).map((e) => e.code)).toContain('replay-only-with-blocks');
		const overlapping = fieldPage({
			sampleRanges: [
				{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 0, count: 4, complete: true },
				{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 3, count: 2, complete: true },
			],
		});
		expect(validateFieldPage(overlapping).map((e) => e.code)).toContain('overlapping-sample-range');
		const countMismatch = fieldPage({
			rootCounts: [{ sourceId: 's1', replicateId: 'r1', roots: 99, misses: 2 }],
		});
		expect(validateFieldPage(countMismatch).map((e) => e.code)).toContain('range-count-mismatch');
		const badBoundary = fieldPage({
			boundary: { links: [{ from: 'leaf-a', to: 'leaf-a', edgeLengthM: 1, barrier: false }], errorFlags: [] },
		});
		expect(validateFieldPage(badBoundary).map((e) => e.code)).toContain('self-boundary-link');
		const wrongCross = fieldPage({
			blocks: [{ ...page.blocks[0]!, crossProducts: [1, 2] }],
		});
		expect(validateFieldPage(wrongCross).map((e) => e.code)).toContain('invalid-cross-products');
		// Four scalar channels (RGB + independent power) cannot be squeezed into two values.
		const squeezedSum = fieldPage({
			blocks: [{ ...page.blocks[0]!, sum: [1, 2] }],
		});
		expect(validateFieldPage(squeezedSum).map((e) => e.code)).toContain('invalid-block-sum');
	});

	it('validates reconstructed fields with valid domain, error, coverage and replay labels', () => {
		const field = reconstructedField();
		expect(validateReconstructedField(field)).toEqual([]);
		expect(readReconstructedField(field).ok).toBe(true);
		expect(Object.isFrozen(createReconstructedField(field))).toBe(true);
		expect(
			validateReconstructedField(
				reconstructedField({
					validDomain: {
						leafIds: ['leaf-a'],
						areas: [
							{ leafId: 'leaf-a', areaM2: 1, supportErrorM2: 0.05, coverage: 'supported' },
							{ leafId: 'leaf-b', areaM2: 0.5, supportErrorM2: 0, coverage: 'sampled-zero' },
						],
					},
				}),
			).map((e) => e.code),
		).toContain('unknown-domain-leaf');
		expect(
			validateReconstructedField(
				reconstructedField({
					sourceMoments: [
						{ sourceId: 's1', replicateId: null, moment: 'incident-rgb', values: [{ leafId: 'leaf-z', value: [1, 1, 1] }] },
					],
				}),
			).map((e) => e.code),
		).toContain('unknown-value-leaf');
		expect(
			validateReconstructedField(
				reconstructedField({ error: { relativeBound: -1, labels: [] } }),
			).map((e) => e.code),
		).toEqual(expect.arrayContaining(['invalid-error-bound', 'invalid-error-labels']));
	});

	it('rejects negative, unsampled and sampled-zero physical evidence', () => {
		const negativePower = reconstructedField({
			sourceMoments: defaultSourceMomentsFor(DEFAULT_FIELD_MOMENTS).map((entry) =>
				entry.sourceId === 's1' && entry.moment === 'incident-power'
					? { ...entry, values: [{ leafId: 'leaf-a', value: -1 }] }
					: entry,
			),
		});
		expect(validateReconstructedField(negativePower).map((e) => e.code)).toContain(
			'negative-nondual-moment',
		);
		const base = reconstructedField();
		const wrongKind = {
			...base,
			basisLayout: {
				...base.basisLayout,
				channels: base.basisLayout.channels.map((channel) =>
					channel.moment === 'incident-power'
						? { ...channel, kind: 'signed-dual' as const, signed: true }
						: channel,
				),
			},
		};
		expect(validateReconstructedField(wrongKind).map((e) => e.code)).toContain(
			'channel-kind-mismatch',
		);
		const allMissPositive = reconstructedField({
			sampling: [
				{ sourceId: 's1', replicateId: null, roots: 5, misses: 5, state: 'sampled' },
				{ sourceId: 's2', replicateId: null, roots: 2, misses: 0, state: 'sampled' },
			],
			sourceMoments: defaultSourceMomentsFor(DEFAULT_FIELD_MOMENTS).map((entry) =>
				entry.sourceId === 's1' && entry.moment === 'incident-power'
					? { ...entry, values: [{ leafId: 'leaf-a', value: 1 }] }
					: entry,
			),
		});
		expect(validateReconstructedField(allMissPositive).map((e) => e.code)).toContain(
			'all-miss-positive-evidence',
		);
		const sampledZeroPositive = reconstructedField({
			sourceMoments: defaultSourceMomentsFor(DEFAULT_FIELD_MOMENTS).map((entry) =>
				entry.sourceId === 's1' && entry.moment === 'incident-power'
					? { ...entry, values: [{ leafId: 'leaf-b', value: 1 }] }
					: entry,
			),
		});
		expect(validateReconstructedField(sampledZeroPositive).map((e) => e.code)).toContain(
			'sampled-zero-positive-evidence',
		);
		const blockOnZero = fieldPage({
			blocks: [
				{
					sourceId: 's1',
					replicateId: 'r1',
					leafId: 'leaf-b',
					moments: ['incident-rgb', 'incident-power'],
					sum: [1, 2, 3, 4],
					crossProducts: [1, 0, 0, 0, 4, 0, 0, 9, 0, 16],
					scoreCount: 4,
				},
			],
		});
		expect(validateFieldPage(blockOnZero).map((e) => e.code)).toContain('block-on-sampled-zero');
		const unsampledReplicate = reconstructedField({
			sampling: [
				{ sourceId: 's1', replicateId: 'r1', roots: 5, misses: 0, state: 'sampled' },
				{ sourceId: 's1', replicateId: 'r2', roots: 0, misses: 0, state: 'unobserved' },
				{ sourceId: 's2', replicateId: null, roots: 2, misses: 0, state: 'sampled' },
			],
			sourceMoments: defaultSourceMomentsFor(DEFAULT_FIELD_MOMENTS).map((entry) =>
				entry.sourceId === 's1' && entry.moment === 'incident-power'
					? { ...entry, replicateId: 'r2', values: [{ leafId: 'leaf-a', value: 1 }] }
					: entry,
			),
		});
		expect(validateReconstructedField(unsampledReplicate).map((e) => e.code)).toContain(
			'unsampled-moment-evidence',
		);
		const incident: FieldQuery = {
			kind: 'incident',
			measure: surfaceMeasure(),
			spectral: rgbSpectral,
			representation: 'rgb',
			sourceFilter: ['s1'],
		};
		expect(admitFieldQuery(unsampledReplicate, incident)).toMatchObject({
			status: 'rejected',
			code: 'missing-sampling-evidence',
		});
		const backSideQ = admitFieldQuery(ownedField({ units: exitanceUnits }), {
			kind: 'local-q-exitance',
			measure: surfaceMeasure({ address: surfaceAddress({ side: 'back' }) }),
			descriptor: lambertDescriptor(),
		});
		expect(backSideQ).toMatchObject({ status: 'rejected', code: 'identity-mismatch' });
		const mutable = reconstructedField();
		expect(admitFieldQuery(mutable, incident).status).toBe('admitted');
		Object.assign(mutable.validDomain.areas[0]!, { coverage: 'withheld' });
		expect(admitFieldQuery(mutable, incident)).toMatchObject({
			status: 'rejected',
			code: 'missing-coverage',
		});
	});

	it('admits supported incident, local-Q, propagated-Q and U queries from metadata only', () => {
		const field = ownedField();
		const qField = ownedField({ units: exitanceUnits });
		const uField = ownedField({ units: radianceUnits });
		const measure = surfaceMeasure();
		const incident: FieldQuery = {
			kind: 'incident',
			measure,
			spectral: rgbSpectral,
			representation: 'rgb',
			sourceFilter: null,
		};
		expect(admitFieldQuery(field, incident)).toMatchObject({
			status: 'admitted',
			requiredMoments: ['incident-rgb', 'incident-power'],
			source: 'field',
			quality: 'physical-measurement',
		});
		// An invalid caller surface measure (contradictory coverage vs coveredAreaM2) is rejected.
		expect(
			admitFieldQuery(field, {
				...incident,
				measure: surfaceMeasure({ coverage: 'missing-coverage' }),
			}),
		).toMatchObject({ status: 'rejected', code: 'invalid-query' });
		expect(queryRequiredMoments(incident)).toEqual(['incident-rgb', 'incident-power']);
		const descriptor = lambertDescriptor({
			requiredMoments: ['incident-rgb', 'incident-power'],
		});
		const localQ: FieldQuery = { kind: 'local-q-exitance', measure, descriptor };
		expect(admitFieldQuery(qField, localQ)).toMatchObject({
			status: 'admitted',
			requiredMoments: ['incident-rgb', 'incident-power'],
		});
		const solutionReference = {
			leaseId: 'lease-1',
			rhsId: 'rhs-h0',
			solutionGeneration: 'sol-1',
			patchId: 'p1',
		};
		const solutionField = ownedField({
			units: exitanceUnits,
			reconstruction: {
				...reconstructedField().reconstruction,
				solution: { lease: operatorLease(), reference: solutionReference },
			},
		});
		const propagatedQ: FieldQuery = {
			kind: 'propagated-q',
			measure: surfaceMeasure({ exchangeOverlaps: [{ key: 'p1', areaM2: 0.75 }] }),
			descriptor,
			solution: solutionReference,
		};
		expect(admitFieldQuery(solutionField, propagatedQ)).toMatchObject({
			status: 'admitted',
			unitConversion: 'exitance-to-radiance-div-pi',
		});
		const u: FieldQuery = { kind: 'u-radiance', measure, query: uQuery() };
		expect(admitFieldQuery(uField, u)).toMatchObject({
			status: 'admitted',
			requiredMoments: ['incident-rgb'],
		});
		// Admission reads metadata only: it requires a leaf evidence record but never reads the numeric value.
		const metadataOnly = reconstructedField({
			sourceMoments: defaultSourceMomentsFor(DEFAULT_FIELD_MOMENTS).map((entry) =>
				entry.sourceId === 's1' && (entry.moment === 'incident-rgb' || entry.moment === 'incident-power')
					? { ...entry, values: [{ leafId: 'leaf-a', value: [] }] }
					: entry,
			),
		});
		expect(admitFieldQuery(metadataOnly, { ...incident, sourceFilter: ['s1'] }).status).toBe('admitted');
	});

	it('rejects missing coverage, missing moments, spectral mismatch and unsupported/replay-only queries', () => {
		const field = reconstructedField();
		const qField = reconstructedField({ units: exitanceUnits });
		const uField = reconstructedField({ units: radianceUnits });
		const measure = surfaceMeasure();
		const incident: FieldQuery = {
			kind: 'incident',
			measure,
			spectral: rgbSpectral,
			representation: 'rgb',
			sourceFilter: null,
		};
		expect(
			admitFieldQuery(reconstructedField({ moments: ['incident-power'] }), incident),
		).toMatchObject({
			status: 'rejected',
			code: 'missing-functional',
			missingFunctional: ['incident-rgb'],
		});
		expect(
			admitFieldQuery(reconstructedField({ replayOnly: true }), incident),
		).toMatchObject({
			status: 'rejected',
			code: 'replay-only-requires-events',
			missingFunctional: ['incident-rgb', 'incident-power'],
		});
		expect(
			admitFieldQuery(reconstructedField({ spectral: coupledSpectral }), incident),
		).toMatchObject({ status: 'rejected', code: 'spectral-mismatch' });
		const missingCoverage = reconstructedField({
			units: exitanceUnits,
			coverage: (() => {
				const mask = fullCoverage();
				return { ...mask, terms: { ...mask.terms, 'local-q': { term: 'local-q' as const, status: 'withheld' as const, pathMask: 2, reason: 'test' } } };
			})(),
		});
		expect(
			admitFieldQuery(missingCoverage, { kind: 'local-q-exitance', measure, descriptor: lambertDescriptor() }),
		).toMatchObject({ status: 'rejected', code: 'missing-coverage' });
		const missingArea = reconstructedField({
			validDomain: {
				leafIds: ['leaf-a'],
				areas: [{ leafId: 'leaf-a', areaM2: 1, supportErrorM2: 0, coverage: 'missing-coverage' }],
			},
		});
		expect(admitFieldQuery(missingArea, incident)).toMatchObject({
			status: 'rejected',
			code: 'missing-coverage',
		});
		const noQDescriptor = lambertDescriptor({
			terms: [
				{
					id: 'lambert-u',
					family: 'lambert-uncoupled',
					class: 'U',
					weighting: 'nonnegative-additive',
					separable: true,
					propagation: 'explicit-caustic',
					incidentEligible: true,
				},
			],
			requiredMoments: ['incident-rgb', 'incident-power'],
		});
		expect(
			admitFieldQuery(qField, { kind: 'local-q-exitance', measure, descriptor: noQDescriptor }),
		).toMatchObject({ status: 'rejected', code: 'unsupported-query' });
		expect(
			admitFieldQuery(qField, {
				kind: 'propagated-q',
				measure,
				descriptor: lambertDescriptor(),
				solution: {
					leaseId: '',
					rhsId: 'rhs-h0',
					solutionGeneration: 'sol-1',
					patchId: 'p1',
				},
			}),
		).toMatchObject({ status: 'rejected', code: 'invalid-query' });
		expect(
			admitFieldQuery(field, {
				kind: 'incident',
				measure: surfaceMeasure({ leaf: { kind: 'eligible', leafId: 'leaf-z' } }),
				spectral: rgbSpectral,
				representation: 'power',
				sourceFilter: null,
			}),
		).toMatchObject({ status: 'rejected', code: 'outside-valid-domain' });
		expect(
			admitFieldQuery(uField, { kind: 'u-radiance', measure, query: uQuery({ spectral: coupledSpectral }) }),
		).toMatchObject({ status: 'rejected', code: 'spectral-mismatch' });
		expect(
			admitFieldQuery(uField, {
				kind: 'u-radiance',
				measure: surfaceMeasure({ leaf: { kind: 'eligible', leafId: 'leaf-b' } }),
				query: uQuery(),
			}),
		).toMatchObject({ status: 'rejected', code: 'identity-mismatch' });
		expect(
			admitFieldQuery(uField, { kind: 'u-radiance', measure, query: uQuery({ snapshotKey: 'snap-2' }) }),
		).toMatchObject({ status: 'rejected', code: 'identity-mismatch' });
		expect(
			admitFieldQuery(uField, { kind: 'u-radiance', measure, query: uQuery({ fieldGeneration: 'field-2' }) }),
		).toMatchObject({ status: 'rejected', code: 'identity-mismatch' });
		expect(
			admitFieldQuery(uField, {
				kind: 'u-radiance',
				measure,
				query: uQuery({ requiredMoments: ['incident-rgb', 'incident-signed-dual'] }),
			}),
		).toMatchObject({
			status: 'rejected',
			code: 'missing-functional',
			missingFunctional: ['incident-signed-dual'],
		});
		// Unit compatibility is enforced for incident and Q admission.
		expect(admitFieldQuery(uField, incident)).toMatchObject({
			status: 'rejected',
			code: 'unit-mismatch',
		});
		expect(
			admitFieldQuery(field, { kind: 'local-q-exitance', measure, descriptor: lambertDescriptor() }),
		).toMatchObject({ status: 'rejected', code: 'unit-mismatch' });
		// Withheld sampling cannot be promoted to a physical measurement.
		const withheldSampling = reconstructedField({
			sampling: [
				{ sourceId: 's1', replicateId: null, roots: 5, misses: 0, state: 'withheld' },
				{ sourceId: 's2', replicateId: null, roots: 2, misses: 0, state: 'sampled' },
			],
		});
		expect(admitFieldQuery(withheldSampling, incident)).toMatchObject({
			status: 'rejected',
			code: 'missing-sampling-evidence',
		});
		expect(admitFieldQuery(field, { ...incident, sourceFilter: [] })).toMatchObject({
			status: 'rejected',
			code: 'invalid-query',
		});
		// Missing stored evidence for one selected source cannot fall back to another source.
		const missingSourceMoment = reconstructedField({
			sourceMoments: defaultSourceMomentsFor(DEFAULT_FIELD_MOMENTS).filter(
				(entry) => !(entry.sourceId === 's1' && entry.moment === 'incident-rgb'),
			),
		});
		expect(
			admitFieldQuery(missingSourceMoment, { ...incident, sourceFilter: ['s1'] }),
		).toMatchObject({
			status: 'rejected',
			code: 'missing-functional',
			missingFunctional: ['incident-rgb'],
		});
		expect(
			admitFieldQuery(missingSourceMoment, { ...incident, sourceFilter: ['s2'] }).status,
		).toBe('admitted');
		// An all-miss sampled source may carry no leaf values and is admitted as sampled zero.
		const allMissSource = ownedField({
			sampling: [
				{ sourceId: 's1', replicateId: null, roots: 5, misses: 5, state: 'sampled' },
				{ sourceId: 's2', replicateId: null, roots: 2, misses: 0, state: 'sampled' },
			],
			sourceMoments: defaultSourceMomentsFor(DEFAULT_FIELD_MOMENTS).map((entry) =>
				entry.sourceId === 's1' ? { ...entry, values: [] } : entry,
			),
		});
		expect(
			admitFieldQuery(allMissSource, { ...incident, sourceFilter: ['s1'] }),
		).toMatchObject({ status: 'admitted', quality: 'sampled-zero' });
		// Unrelated operator and solution identities cannot satisfy propagated-Q admission.
		expect(
			admitFieldQuery(qField, {
				kind: 'propagated-q',
				measure,
				descriptor: lambertDescriptor(),
				solution: {
					leaseId: 'lease-other',
					rhsId: 'rhs-h0',
					solutionGeneration: 'sol-1',
					patchId: 'p1',
				},
			}),
		).toMatchObject({ status: 'rejected', code: 'identity-mismatch' });
		expect(
			admitFieldQuery(qField, {
				kind: 'propagated-q',
				measure,
				descriptor: lambertDescriptor(),
				solution: {
					leaseId: 'lease-1',
					rhsId: 'rhs-h0',
					solutionGeneration: 'sol-other',
					patchId: 'p1',
				},
			}),
		).toMatchObject({ status: 'rejected', code: 'identity-mismatch' });
		expect(
			admitFieldQuery(qField, {
				kind: 'local-q-exitance',
				measure,
				descriptor: lambertDescriptor({ materialGeneration: 'm2' }),
			}),
		).toMatchObject({ status: 'rejected', code: 'identity-mismatch' });
		const spectralField = reconstructedField({
			spectral: coupledSpectral,
			moments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
		});
		const spectralQField = reconstructedField({
			spectral: coupledSpectral,
			units: exitanceUnits,
			moments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
		});
		const spectralIncident: FieldQuery = {
			kind: 'incident',
			measure,
			spectral: coupledSpectral,
			representation: 'spectral-basis',
			sourceFilter: null,
		};
		expect(admitFieldQuery(spectralField, spectralIncident)).toMatchObject({
			status: 'admitted',
			requiredMoments: ['spectral-incident-basis', 'incident-power'],
		});
		const spectralDescriptor = lambertDescriptor({
			spectral: coupledSpectral,
			requiredMoments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
		});
		expect(
			admitFieldQuery(spectralQField, { kind: 'local-q-exitance', measure, descriptor: spectralDescriptor }),
		).toMatchObject({
			status: 'admitted',
			requiredMoments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
		});
	});
});

describe('G4 operator, overlap and ordinary isolation contracts', () => {
	it('validates overlap maps and reports discrepancy beyond margin as mismatch', () => {
		const map = overlapMap();
		expect(validateOverlapMap(map)).toEqual([]);
		expect(readOverlapMap(map).ok).toBe(true);
		expect(Object.isFrozen(map)).toBe(true);
		expect(
			validateOverlapMap({
				...map,
				entries: [
					{
						fromLeafId: 'leaf-a',
						toLeafId: 'leaf-b',
						overlapAreaM2: 0.2,
						geometricBoundM2: 0.3,
						sourceMarginM2: 0.02,
						targetMarginM2: 0.02,
						matchedRemainderM2: 0.05,
						mismatch: false,
					},
				],
				totalOverlapM2: 0.2,
				mismatchCount: 0,
			}).map((e) => e.code),
		).toContain('mismatch-flag-disagrees');
		expect(
			validateOverlapMap({ ...map, totalOverlapM2: 99 }).map((e) => e.code),
		).toContain('overlap-total-mismatch');
		expect(
			validateOverlapMap({ ...map, mismatchCount: 0 }).map((e) => e.code),
		).toContain('mismatch-count-disagrees');
		// Directed aggregate overlap cannot exceed either source or target covered area.
		const overAdmitted = createOverlapMap({
			identityVersion: 1,
			generation: 'ov-over',
			sourcePartitionGeneration: 'part-1',
			targetPartitionGeneration: 'part-2',
			sourceLeaves: [
				{
					leafId: 'leaf-a',
					geometricAreaM2: 0.1,
					coveredAreaM2: 0.1,
					excludedAreaM2: 0,
					unresolvedAreaM2: 0,
					supportErrorM2: 0,
				},
			],
			targetLeaves: [
				{
					leafId: 'leaf-b',
					geometricAreaM2: 0.1,
					coveredAreaM2: 0.1,
					excludedAreaM2: 0,
					unresolvedAreaM2: 0,
					supportErrorM2: 0,
				},
			],
			coverage: 'complete',
			conservativeUse: true,
			entries: [
				{
					fromLeafId: 'leaf-a',
					toLeafId: 'leaf-b',
					overlapAreaM2: 0.1,
					geometricBoundM2: 0.1,
					sourceMarginM2: 0,
					targetMarginM2: 0,
					matchedRemainderM2: 0,
					mismatch: false,
				},
			],
			totalOverlapM2: 0.1,
			mismatchCount: 0,
		});
		expect(
			validateOverlapMap({
				...overAdmitted,
				entries: [
					...overAdmitted.entries,
					{ ...overAdmitted.entries[0]!, overlapAreaM2: 0.05, geometricBoundM2: 0.05 },
				],
				totalOverlapM2: 0.15,
			}).map((e) => e.code),
		).toContain('overlap-source-aggregate-exceeds-area');
		// A map accounting for only a quarter of coincident unit support is not complete.
		const quarter = {
			...map,
			sourceLeaves: [
				{
					leafId: 'leaf-a',
					geometricAreaM2: 1,
					coveredAreaM2: 1,
					excludedAreaM2: 0,
					unresolvedAreaM2: 0,
					supportErrorM2: 0,
				},
			],
			targetLeaves: [
				{
					leafId: 'leaf-b',
					geometricAreaM2: 1,
					coveredAreaM2: 1,
					excludedAreaM2: 0,
					unresolvedAreaM2: 0,
					supportErrorM2: 0,
				},
			],
			entries: [
				{
					fromLeafId: 'leaf-a',
					toLeafId: 'leaf-b',
					overlapAreaM2: 0.25,
					geometricBoundM2: 0.25,
					sourceMarginM2: 0,
					targetMarginM2: 0,
					matchedRemainderM2: 0,
					mismatch: false,
				},
			],
			coverage: 'complete' as const,
			conservativeUse: true,
			totalOverlapM2: 0.25,
			mismatchCount: 0,
		};
		expect(validateOverlapMap(quarter).map((e) => e.code)).toEqual(
			expect.arrayContaining([
				'overlap-source-conservation-mismatch',
				'overlap-target-conservation-mismatch',
			]),
		);
		expect(
			validateOverlapMap({ ...map, coverage: 'partial-diagnostic', conservativeUse: true }).map(
				(e) => e.code,
			),
		).toContain('partial-overlap-conservative-use');
	});

	it('resolves ties in the named domain independent of interval order', () => {
		const intervals = [
			{ leafId: 'leaf-a', domainKey: 'u', start: 0, end: 1 },
			{ leafId: 'leaf-b', domainKey: 'v', start: 0, end: 1 },
		];
		expect(resolveHalfOpenScoreTie(intervals, 0.5).ok).toBe(false);
		const reversed = [...intervals].reverse();
		const resolved = resolveHalfOpenScoreTie(reversed, 0.5, 'v');
		expect(resolved.ok).toBe(true);
		if (resolved.ok) expect(resolved.value?.leafId).toBe('leaf-b');
	});

	it('freezes lease factors, rejects incomplete reuse and prevents double reflection', () => {
		const lease = operatorLease();
		expect(validateOperatorLease(lease)).toEqual([]);
		expect(readOperatorLease(lease).ok).toBe(true);
		expect(operatorFactorGuardKey(lease)).toContain('rop-1');
		expect(canReuseOperatorFactors(lease, factorReuseContext())).toEqual({
			reusable: true,
			reasons: [],
		});
		const reciprocal = canReuseOperatorFactors(
			lease,
			factorReuseContext({ reciprocalOperatorGeneration: 'rop-2' }),
		);
		expect(reciprocal.reusable).toBe(false);
		expect(reciprocal.reasons).toContain('reciprocal-operator-generation-changed');
		expect(
			canReuseOperatorFactors(lease, factorReuseContext({ operatorGeneration: 'op-2' })).reusable,
		).toBe(false);
		expect(
			canReuseOperatorFactors(lease, factorReuseContext({ reflectanceKey: 'refl-2' })).reasons,
		).toContain('reflectance-key-changed');
		// Changed matrix/basis/reciprocal/key identities and active system route reject stale factors.
		expect(
			canReuseOperatorFactors(lease, factorReuseContext({
				expectedFactors: [
					{ matrixKey: 'op-2/part-1', basisKey: 'rgb', reciprocalKey: 'rop-key-1', key: 'factor-1' },
				],
			})).reasons,
		).toContain('factor-entry-identity-changed');
		expect(
			canReuseOperatorFactors(lease, factorReuseContext({
				expectedFactors: [
					{ matrixKey: 'op-1/part-1', basisKey: 'rgb-v2', reciprocalKey: 'rop-key-1', key: 'factor-1' },
				],
			})).reasons,
		).toContain('factor-entry-identity-changed');
		expect(
			canReuseOperatorFactors(lease, factorReuseContext({
				expectedFactors: [
					{ matrixKey: 'op-1/part-1', basisKey: 'rgb', reciprocalKey: 'rop-key-2', key: 'factor-1' },
				],
			})).reasons,
		).toContain('factor-entry-identity-changed');
		expect(
			canReuseOperatorFactors(lease, factorReuseContext({ activeSystemKey: 'active-2' })).reasons,
		).toContain('active-system-changed');
		expect(
			canReuseOperatorFactors(lease, factorReuseContext({ qMaskRoute: 'explicit-no-q' })).reasons,
		).toContain('q-mask-route-changed');
		// Factorization is optional: a null or empty factor cache is a valid unaccelerated lease.
		const unaccelerated = createOperatorLease({ ...lease, factors: null });
		expect(validateOperatorLease(unaccelerated)).toEqual([]);
		expect(canReuseOperatorFactors(unaccelerated, factorReuseContext({ expectedFactors: [] })).reusable).toBe(true);
		expect(validateOperatorLease({ ...lease, factors: { complete: true, entries: [] } })).toEqual([]);
		const incomplete = { ...lease, factors: { ...lease.factors, complete: false as never } };
		expect(validateOperatorLease(incomplete).map((e) => e.code)).toContain('incomplete-factorization');
		expect(
			validateOperatorLease({
				...lease,
				solutions: [rhsSolution({ rhsId: 'dup' }), rhsSolution({ rhsId: 'dup' })],
			}).map((e) => e.code),
		).toContain('duplicate-rhs-id');
		expect(
			validateOperatorLease({
				...lease,
				solutions: [
					rhsSolution({ rhsInput: 'already-reflected', reflectanceApplied: true }),
				],
			}).map((e) => e.code),
		).toContain('double-reflection');
		expect(
			validateOperatorLease({
				...lease,
				solutions: [rhsSolution({ rhsInput: 'incident-h0', reflectanceApplied: false })],
			}).map((e) => e.code),
		).toContain('missing-single-reflection');
		expect(
			validateOperatorLease({
				...lease,
				solutions: [
					rhsSolution({
						q: { kind: 'rgb', value: [-0.1, 0, 0] },
					}),
				],
			}).map((e) => e.code),
		).toContain('negative-solve-output');
		expect(
			validateOperatorLease({
				...lease,
				solutions: [
					rhsSolution({
						q: null,
						withheld: null,
					}),
				],
			}).map((e) => e.code),
		).toContain('solution-q-xor-withheld');
		expect(
			admitOperatorSolution(operatorLease(), {
				leaseId: 'lease-1',
				rhsId: 'rhs-withheld',
				solutionGeneration: 'sol-3',
				patchId: 'p1',
			}),
		).toMatchObject({ status: 'withheld', reason: 'withheld-solution' });
		expect(
			admitOperatorSolution(operatorLease(), {
				leaseId: 'lease-1',
				rhsId: 'rhs-h0',
				solutionGeneration: 'sol-1',
				patchId: 'p1',
			}),
		).toMatchObject({ status: 'admitted' });
		expect(checkRhsReflection('incident-h0', true).ok).toBe(true);
		expect(checkRhsReflection('already-reflected', false).ok).toBe(true);
		expect(checkRhsReflection('incident-h0', false).ok).toBe(false);
		expect(checkRhsReflection('already-reflected', true).ok).toBe(false);
	});

	it('keeps ordinary path sums independent of caustic-only updates', () => {
		const ordinary: OrdinaryPathSums = {
			generation: 'ord-1',
			bytes: 1234,
			ordinaryPathKey: 'path-1',
			isolation: 'independent-of-caustic-rhs',
		};
		const update = {
			kind: 'caustic-rhs-only' as const,
			affectsOrdinary: false as const,
			ordinaryGeneration: 'ord-1',
			rhsId: 'rhs-h0',
			operatorLeaseId: 'lease-1',
			solutionGeneration: 'sol-1',
			updateKey: 'upd-1',
		};
		const applied = applyCausticRhsUpdate(ordinary, update);
		expect(applied.ok).toBe(true);
		if (applied.ok) {
			expect(applied.value.ordinaryIsolationPrecondition).toBe(true);
			expect(applied.value.actualOrdinaryBytesVerified).toBe(false);
			expect(applied.value.ordinary.bytes).toBe(1234);
			expect(applied.value.ordinary.generation).toBe('ord-1');
		}
		expect(
			applyCausticRhsUpdate(ordinary, { ...update, affectsOrdinary: true as never } as never).ok,
		).toBe(false);
		expect(
			applyCausticRhsUpdate(ordinary, { ...update, ordinaryGeneration: 'ord-2' }).ok,
		).toBe(false);
	});
});

describe('G4 allocation ceilings and accepted fixture memory rows', () => {
	it('reproduces the four accepted memory rows with shared incumbent bytes', () => {
		expect(ALLOCATION_FIXTURE_CONSTANTS.label).toContain('illustrative');
		const row1 = fixtureAllocationPlan(4, 1, 1, 1, false);
		expect(validateAllocationPlan(row1)).toEqual([]);
		const result1 = evaluateAllocationPlan(row1);
		expect(result1.ok).toBe(true);
		if (result1.ok) {
			expect(result1.peakBytes.cpu / MIB).toBeCloseTo(109.125, 9);
			expect(result1.ceilings.cpu).toBe(CPU_MEMORY_CEILING_BYTES);
		}
		const result2 = evaluateAllocationPlan(fixtureAllocationPlan(8, 1, 1, 1, false));
		expect(result2.ok).toBe(false);
		if (!result2.ok) {
			expect(result2.domain).toBe('cpu');
			expect(result2.phase).toBe('peak');
			expect(result2.requiredBytes / MIB).toBeCloseTo(157.125, 9);
			expect(result2.availableBytes).toBe(128 * MIB);
			expect(result2.offendingEntryId).toContain('new-');
		}
		const result3 = evaluateAllocationPlan(fixtureAllocationPlan(4, 4, 2, 2, true));
		expect(result3.ok).toBe(false);
		if (!result3.ok) {
			expect(result3.requiredBytes / MIB).toBeCloseTo(622.875, 9);
			expect(result3.availableBytes).toBe(128 * MIB);
			expect(result3.category).toBeTruthy();
		}
		const result4 = evaluateAllocationPlan(fixtureAllocationPlan(4, 4, 2, 2, false));
		expect(result4.ok).toBe(true);
		if (result4.ok) expect(result4.peakBytes.cpu / MIB).toBeCloseTo(110.875, 9);
	});

	it('checks safe-integer arithmetic, GPU ceiling, headroom and simultaneous admission', () => {
		expect(safeMul(4, 8)).toEqual({ ok: true, value: 32 });
		expect(safeMul(2 ** 26, 2 ** 30).ok).toBe(false);
		expect(safeMul(-1, 2).ok).toBe(false);
		expect(safeSum([1, 2, 3])).toEqual({ ok: true, value: 6 });
		expect(safeSum([2 ** 52, 2 ** 52, 2]).ok).toBe(false);
		expect(safeSum([1, -1]).ok).toBe(false);

		const gpuPlan: AllocationPlan = {
			planVersion: 2,
			planId: 'gpu-upload',
			phases: [{ name: 'upload', active: true, entryIds: ['gpu-entry'] }],
			entries: [
				{
					id: 'gpu-entry',
					domain: 'gpu',
					category: 'publication',
					kind: 'independent',
					bytes: 60 * MIB,
					generationKey: 'gen-1',
					generationState: 'incoming',
					provenance: 'test',
					live: true,
				},
			],
			ceilings: { cpu: CPU_MEMORY_CEILING_BYTES, gpu: GPU_MEMORY_CEILING_BYTES },
			headroomBytes: 0,
			sharedHeadroomOwner: 'frame',
			streaming: true,
		};
		expect(validateAllocationPlan(gpuPlan)).toEqual([]);
		expect(evaluateAllocationPlan(gpuPlan).ok).toBe(true);
		const gpuHeadroom = { ...gpuPlan, headroomBytes: 8 * MIB };
		expect(validateAllocationPlan(gpuHeadroom)).toEqual([]);
		const refused = evaluateAllocationPlan(gpuHeadroom);
		expect(refused.ok).toBe(false);
		if (!refused.ok) {
			expect(refused.domain).toBe('gpu');
			expect(refused.requiredBytes).toBe(60 * MIB);
			expect(refused.availableBytes).toBe(56 * MIB);
			expect(refused.category).toBe('publication');
		}
		expect(
			validateAllocationPlan({
				...gpuPlan,
				ceilings: { cpu: CPU_MEMORY_CEILING_BYTES, gpu: 65 * MIB },
			}).map((e) => e.code),
		).toContain('ceiling-above-policy');
		const cpuPlan = fixtureAllocationPlan(4, 1, 1, 1, false);
		const copyPlan = fixtureAllocationPlan(4, 1, 1, 1, false, 'fixture-copy');
		expect(validateSharedHeadroom([cpuPlan, copyPlan])).toEqual([]);
		const frameRefused = admitSimultaneousAllocation([cpuPlan, copyPlan]);
		expect(frameRefused.ok).toBe(false);
		if (!frameRefused.ok) {
			// Shared prior is charged once; independent footprints occur per plan.
			expect(frameRefused.requiredBytes / MIB).toBeCloseTo(186.25, 9);
			expect(frameRefused.availableBytes).toBe(128 * MIB);
		}
		expect(
			validateSharedHeadroom([cpuPlan, { ...copyPlan, sharedHeadroomOwner: 'other' }]).map(
				(e) => e.code,
			),
		).toContain('headroom-owner-mismatch');
		// Same shared key with different bytes is refused, never double-deduped silently.
		const inconsistentShared: AllocationPlan = {
			...gpuPlan,
			planId: 'gpu-bad-shared',
			entries: [
				{
					id: 'shared-gpu',
					domain: 'gpu',
					category: 'publication',
					kind: 'shared',
					sharedKey: 'shared-gpu',
					bytes: 4 * MIB,
					generationKey: 'gen-shared',
					generationState: 'incoming',
					provenance: 'test',
					live: true,
				},
			],
			phases: [{ name: 'upload', active: true, entryIds: ['shared-gpu'] }],
		};
		const sharedGood: AllocationPlan = {
			...inconsistentShared,
			planId: 'gpu-good-shared',
			entries: [{ ...inconsistentShared.entries[0]!, bytes: 8 * MIB }],
		};
		expect(
			validateSharedHeadroom([inconsistentShared, sharedGood]).map((e) => e.code),
		).toContain('shared-allocation-mismatch');
	});
});

describe('G4 replay manifest contract', () => {
	it('freezes exact recipe/proposal/range identity and rejects incomplete or mismatched manifests', () => {
		const manifest = replayManifest();
		expect(validateReplayManifest(manifest)).toEqual([]);
		expect(readReplayManifest(manifest).ok).toBe(true);
		expect(Object.isFrozen(createReplayManifest(manifest))).toBe(true);
		expect(sameReplayManifest(manifest, replayManifest())).toBe(true);
		const changedOptions = replayManifest({ optionsKey: 'opts-2' });
		expect(replayManifestKey(changedOptions)).not.toBe(replayManifestKey(manifest));
		const changedProposal = replayManifest({
			proposals: [
				{ sourceId: 's1', proposalEpoch: 'pe-1', proposalKeys: ['pk-1', 'pk-9'] },
				{ sourceId: 's2', proposalEpoch: 'pe-2', proposalKeys: ['pk-3'] },
			],
		});
		expect(sameReplayManifest(changedProposal, manifest)).toBe(false);
		expect(
			validateReplayManifest(
				replayManifest({
					ranges: [
						{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 0, count: 5, complete: false as never },
					],
				}),
			).map((e) => e.code),
		).toContain('incomplete-replay-range');
		expect(
			validateReplayManifest(
				replayManifest({
					ranges: [
						{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 0, count: 5, complete: true },
						{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 4, count: 2, complete: true },
					],
				}),
			).map((e) => e.code),
		).toContain('overlapping-replay-range');
		expect(
			validateReplayManifest(
				replayManifest({
					proposals: [{ sourceId: 's1', proposalEpoch: 'pe-1', proposalKeys: ['pk-1'] }],
				}),
			).map((e) => e.code),
		).toContain('missing-source-proposal');
		expect(
			validateReplayManifest(
				replayManifest({
					spectral: coupledSpectral,
				}),
			).map((e) => e.code),
		).toContain('spectral-unit-mismatch');
	});

	it('resolves a root ordinal to its unique containing range independent of range order', () => {
		const ranges = [
			{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 0, count: 5, complete: true as const },
			{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-2', firstOrdinal: 5, count: 5, complete: true as const },
		];
		const manifest = replayManifest({ ranges });
		expect(validateReplayManifest(manifest)).toEqual([]);
		const forward = replaySeedIdentity(manifest, 'source-sample', 's1', 'r1', {
			kind: 'root',
			ordinal: 6,
		});
		expect(forward.ok).toBe(true);
		if (forward.ok) expect(forward.value.sequenceId).toBe('seq-2');
		const reversed = replayManifest({ ranges: [...ranges].reverse() });
		const reverse = replaySeedIdentity(reversed, 'source-sample', 's1', 'r1', {
			kind: 'root',
			ordinal: 6,
		});
		expect(reverse.ok).toBe(true);
		if (reverse.ok) expect(reverse.value.sequenceId).toBe('seq-2');
		const outside = replaySeedIdentity(manifest, 'source-sample', 's1', 'r1', {
			kind: 'root',
			ordinal: 25,
		});
		expect(outside.ok).toBe(false);
		if (!outside.ok) expect(outside.issues.map((e) => e.code)).toContain('unknown-replay-range');
		const crossSequenceOverlap = replayManifest({
			ranges: [
				...ranges,
				{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-3', firstOrdinal: 4, count: 2, complete: true },
			],
		});
		expect(validateReplayManifest(crossSequenceOverlap).map((e) => e.code)).toContain(
			'overlapping-replay-range',
		);
	});

	it('replays the same deterministic seed names and source/replicate identities', () => {
		const manifest = replayManifest();
		const replayed = replaySeedIdentity(
			manifest,
			'source-sample',
			's1',
			'r1',
			{ kind: 'root', ordinal: 0 },
		);
		expect(replayed.ok).toBe(true);
		if (replayed.ok) {
			const manual = seedIdentityKey({
				identityVersion: 1,
				recipeKey: 'recipe-1',
				role: 'source-sample',
				purpose: 'estimation',
				designEpoch: 'design-1',
				randomizationId: 'rand-r1',
				replicateId: 'r1',
				sourceId: 's1',
				sequenceId: 'seq-1',
				stream: { kind: 'root', ordinal: 0 },
			});
			expect(seedIdentityKey(replayed.value)).toBe(manual);
			expect(replaySeedKey(manifest, 'source-sample', 's1', 'r1', { kind: 'root', ordinal: 0 })).toEqual({
				ok: true,
				value: manual,
			});
		}
		// Changing only the declared randomization id must change the replay seed.
		const reseeded = replayManifest({
			random: {
				designEpoch: 'design-1',
				purpose: 'estimation',
				replicates: [
					{ replicateId: 'r1', randomizationId: 'rand-r1-alt' },
					{ replicateId: 'r2', randomizationId: 'rand-r2' },
				],
				rejectionStreams: 'separate-named',
				childStreams: 'separate-named',
			},
		});
		const changed = replaySeedKey(reseeded, 'source-sample', 's1', 'r1', { kind: 'root', ordinal: 0 });
		expect(changed.ok).toBe(true);
		if (changed.ok) {
			const original = replaySeedKey(manifest, 'source-sample', 's1', 'r1', {
				kind: 'root',
				ordinal: 0,
			});
			expect(original.ok).toBe(true);
			if (original.ok) expect(changed.value).not.toBe(original.value);
		}
		expect(replaySeedIdentity(manifest, 'replay', 'unknown', 'r1', { kind: 'root', ordinal: 0 }).ok).toBe(false);
	});
});

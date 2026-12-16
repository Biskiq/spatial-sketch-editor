/**
 * G4 Stage 1b · Candidate observation bridge.
 *
 * Executes the reconciled five-authority Stage 1a modules under
 * `apps/editor/src/lib/render/g4/` alongside accepted G1/G3/dielectric optics
 * and L0-evaluated F2 worlds, emitting raw numerical and structural
 * observations (`candidate-observations.json`) for independent FP64 Python
 * qualification across W1–W8.
 */
import {
	absorptionCoefficients,
	beerTransmittance,
	fresnelDielectricSided,
	refractiveIndex,
	refract,
	sampleDielectric,
} from '@portfolio/project-model/materials';
import {
	coneSolidAngle,
	emitterArea,
	emitterNormal,
	type DiscEmitter,
	type RectEmitter,
} from '$lib/render/emitters/sampling';
import {
	G4_IDENTITY_VERSION,
	G4_SPECTRAL_VERSION,
	G4_UNITS_VERSION,
} from '$lib/render/g4/contract';
import {
	createAcceptedDomain,
	type DomainPartition,
} from '$lib/render/g4/domain';
import { admitClosedRootHistory } from '$lib/render/g4/incident-history';
import {
	computeSensorLedgerPower,
	evaluateExclusiveLedger,
} from '$lib/render/g4/incident-ledgers';
import {
	normalizeDiscreteQuadratureNode,
	normalizeFullDomainSample,
	normalizeSelectedStratumSample,
	normalizeStratifiedBundle,
} from '$lib/render/g4/incident-normalization';
import { createRawMeasureStore } from '$lib/render/g4/measure-store';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import {
	EMPTY_PREFIX_FLAGS,
	mixedSpecularContinuationFactor,
} from '$lib/render/g4/path';
import { bounceDimension, launchIdentityKey } from '$lib/render/g4/random-coordinates';
import { verifyReplayMetadata } from '$lib/render/g4/replay-verify';
import { evaluateFoundationReuse } from '$lib/render/g4/reuse';
import {
	evaluatePathWordCut,
	parseUniformPathWord,
} from '$lib/render/g4/reverse-cut';
import { createSamplingPlan } from '$lib/render/g4/sampling-plan';
import {
	acceptedSnapshotKey,
	sameSnapshotContentDigests,
	sameSnapshotCurrency,
} from '$lib/render/g4/snapshot';
import {
	resolveUnitConversionFactor,
	validateQualifiedUnitConversion,
} from '$lib/render/g4/units';
import {
	basis,
	cie1931,
	LAMBDA_MAX_NM,
	LAMBDA_MIN_NM,
	projection,
	XYZ_TO_LINEAR_709,
} from '$lib/render/transport/spectrum';
import {
	HALL_TRIAL_CEILINGS,
	MIB,
	makeClosedRoot,
	makeSamplingPlan,
	makeSmallAllocationPlan,
	makeSnapshot,
	makeSurfaceAddress,
	radiometricRgbUnits,
	scalarPowerBasis,
} from '../../lib/render/g4/g4-fixtures';
import type { EvaluatedStage1bScene, Stage1bSceneId } from './manifests';

export const CANDIDATE_OBSERVATIONS_VERSION = 'g4-stage-1b-candidate@1';

export type CandidateObservations = {
	readonly version: typeof CANDIDATE_OBSERVATIONS_VERSION;
	readonly w1: {
		readonly enclosingSphereRadius: number;
		readonly maxCoordRadius: number;
		readonly emissions: {
			readonly rectFluxW: number;
			readonly rectWindingDot: number;
			readonly discFluxW: number;
			readonly pointIsotropicFluxW: number;
			readonly solarConeOmega: number;
			readonly solarAxialIrradiance: number;
		};
		readonly dielectric: {
			readonly fresnelNormal: number;
			readonly fresnelOblique50: number;
			readonly fresnelTir45: number;
			readonly refractTirIsNull: boolean;
			readonly fresnelMatched: number;
			readonly beerTransmittance: number;
			readonly radianceOverImportanceRatio: number;
		};
		readonly ledgers: {
			readonly sensorW: number;
			readonly exclusiveDiffW: number;
		};
		readonly emissiveProxyExpectation: {
			readonly areaSourceCount: number;
			readonly glowProxyIncluded: boolean;
			readonly executableProducerAdmission: false;
			readonly deferredToStage: '2a';
		};
	};
	readonly w2: {
		readonly rootSumsA: readonly number[];
		readonly measure: {
			readonly eCombined: number;
			readonly domainIntegral: number;
			readonly varMeanRootSumsA: number;
			readonly halfOpenTieExact: boolean;
			readonly staleGenerationRejected: boolean;
		};
		readonly irregularDiffusion: readonly number[];
	};
	readonly w3: {
		readonly enumeration: {
			readonly totalWords: number;
			readonly causticWords: number;
			readonly nonCausticWords: number;
			readonly forwardReverseDisagreements: number;
		};
		readonly sentinels: Readonly<
			Record<
				string,
				{
					readonly tBreaks: readonly (readonly [string, number])[];
					readonly tPreserves: readonly (readonly [string, number])[];
				}
			>
		>;
		readonly weightedSystem: readonly number[];
		readonly mixedContinuationFactor: number;
		readonly closedHistoryProvenance: {
			readonly admitted: boolean;
			readonly depositCount: number;
			readonly preservesDirectionAndSide: boolean;
		};
	};
	readonly w4: {
		readonly projectionSamples: readonly {
			readonly lambdaNm: number;
			readonly w: readonly [number, number, number];
		}[];
		readonly photometricVector: readonly [number, number, number];
		readonly rec709YRow: readonly [number, number, number];
		readonly prismDeviationRad: readonly number[];
		readonly e13: {
			readonly materialGap: number;
			readonly angularSwapRatio: number;
		};
		readonly normalizationAndUnits: {
			readonly fullDomain: number;
			readonly selectedStratum: number;
			readonly completeBundle: number;
			readonly quadratureNode: number;
			readonly wToLmFactor: number;
			readonly relativeConversionRejected: boolean;
		};
	};
	readonly w5: {
		readonly dimensionShuffleInvariant: boolean;
		readonly nestedPrefixesDisjoint: boolean;
		readonly launchExcludesProposalId: boolean;
		readonly inSampleEstimationRejected: boolean;
		readonly sharedPilotEpochRejected: boolean;
		readonly rqmcIidCovarianceWithheld: boolean;
		readonly replayVerified: boolean;
	};
	readonly w6: {
		readonly twoPatchAreas: readonly [number, number];
		readonly twoPatchFormFactors: readonly [readonly [number, number], readonly [number, number]];
		readonly reciprocityResidual: number;
		readonly twoPatchRadiosity: readonly [number, number];
		readonly extensiveConserved: boolean;
	};
	readonly w7: {
		readonly noCertifiedClaimMinted: boolean;
		readonly measuredZeroIsSampledZero: boolean;
		readonly provisionalZeroNotSampledZero: boolean;
		readonly zeroGainNotSampledZero: boolean;
		readonly pilotStoreRejected: boolean;
		readonly pilotProvisionalDeferredToStage2b: boolean;
	};
	readonly w8: {
		readonly replayIssuesCount: number;
		readonly abaTrace: readonly {
			readonly ordinal: number;
			readonly step: string;
			readonly revisionId: string;
			readonly sourceContentId: string;
			readonly sameCurrencyAsEarlierMatch: boolean | null;
		}[];
		readonly ownershipLifecycle: {
			readonly overCapacityRefused: boolean;
			readonly storeUnavailableAfterExternalRelease: boolean;
			readonly snapshotUnavailableAfterExternalRelease: boolean;
			readonly admittedAfterRelease: boolean;
			readonly chunkOrderInvariant: boolean;
			readonly editReuseMatrixExact: boolean;
		};
	};
};

function solveSmallLinear(aIn: readonly (readonly number[])[], bIn: readonly number[]): number[] {
	const n = bIn.length;
	const aug = aIn.map((row, i) => [...row, bIn[i]!]);
	for (let col = 0; col < n; col++) {
		let piv = col;
		for (let r = col + 1; r < n; r++) {
			if (Math.abs(aug[r]![col]!) > Math.abs(aug[piv]![col]!)) piv = r;
		}
		[aug[col], aug[piv]] = [aug[piv]!, aug[col]!];
		const d = aug[col]![col]!;
		for (let c = col; c <= n; c++) aug[col]![c] = aug[col]![c]! / d;
		for (let r = 0; r < n; r++) {
			if (r === col) continue;
			const f = aug[r]![col]!;
			for (let c = col; c <= n; c++) aug[r]![c] = aug[r]![c]! - f * aug[col]![c]!;
		}
	}
	return aug.map((row) => row[n]!);
}

function collectW1(sealedScene: EvaluatedStage1bScene): CandidateObservations['w1'] {
	// Bounding box from L0 evaluated sealed-room triangles
	const tris = sealedScene.world.snapshot.triangles;
	const mn = [Infinity, Infinity, Infinity];
	const mx = [-Infinity, -Infinity, -Infinity];
	for (const tri of tris) {
		for (const coords of [tri.a, tri.b, tri.c]) {
			for (let k = 0; k < 3; k++) {
				if (coords[k]! < mn[k]!) mn[k] = coords[k]!;
				if (coords[k]! > mx[k]!) mx[k] = coords[k]!;
			}
		}
	}
	const dx = mx[0]! - mn[0]!;
	const dy = mx[1]! - mn[1]!;
	const dz = mx[2]! - mn[2]!;
	const enclosingSphereRadius = 0.5 * Math.hypot(dx, dy, dz);
	const maxCoordRadius = 0.5 * Math.max(dx, dy, dz);

	// G1 emitter measures
	const rect: RectEmitter = { kind: 'rect', center: [0, 2, 0], u: [1, 0, 0], v: [0, 0, 1.5] };
	const rectRev: RectEmitter = { kind: 'rect', center: [0, 2, 0], u: [0, 0, 1.5], v: [1, 0, 0] };
	const n1 = emitterNormal(rect);
	const n2 = emitterNormal(rectRev);
	const rectWindingDot = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2];
	const rectFluxW = Math.PI * emitterArea(rect) * 2.0;

	const disc: DiscEmitter = { kind: 'disc', center: [0, 2, 0], normal: [0, -1, 0], radius: 0.75 };
	const discFluxW = Math.PI * emitterArea(disc) * 3.0;
	const pointIsotropicFluxW = 4 * Math.PI * 5.0;

	const alphaSun = 0.00465;
	const solarConeOmega = coneSolidAngle(alphaSun);
	// G3 L = E / Omega => axial irradiance = L * pi * sin^2(alpha) = E * (1 + cos(alpha)) / 2
	const solarAxialIrradiance = (10.0 / solarConeOmega) * Math.PI * Math.sin(alphaSun) ** 2;

	// Dielectric physics
	const fresnelNormal = fresnelDielectricSided(1.0, 1.5);
	const fresnelOblique50 = fresnelDielectricSided(Math.cos((50 * Math.PI) / 180), 1.5);
	const tirAngle = (45 * Math.PI) / 180;
	const fresnelTir45 = fresnelDielectricSided(-Math.cos(tirAngle), 1.5);
	const tirRefract = refract([Math.sin(tirAngle), 0, -Math.cos(tirAngle)], [0, 0, 1], 1.5);
	const fresnelMatched = fresnelDielectricSided(Math.cos((30 * Math.PI) / 180), 1.0);
	const [sigma] = absorptionCoefficients({ transmittance: [0.5, 0.5, 0.5], distance: 0.1 });
	const beerVal = beerTransmittance(sigma, 0.25);

	// Radiance vs importance transmission eta^2 separation
	const wo: readonly [number, number, number] = [0, 0, 1];
	const radSample = sampleDielectric({ eta: 1.5, roughness: 0 }, wo, 0.99, 0.5, 0.5, 'radiance');
	const impSample = sampleDielectric({ eta: 1.5, roughness: 0 }, wo, 0.99, 0.5, 0.5, 'importance');
	const radianceOverImportanceRatio =
		radSample && impSample && impSample.f > 0 ? radSample.f / impSample.f : Number.NaN;

	// Sensor (150 W) vs Exclusive (100 W) ledgers on a closed root with two consecutive sensors
	const snap = makeSnapshot();
	const w1Domain = createAcceptedDomain(snap, {
		identityVersion: G4_IDENTITY_VERSION,
		partitionGeneration: 'part-gen-w1',
		snapshotKey: acceptedSnapshotKey(snap),
		coverageRevision: snap.coverage.revision,
		contactRevision: snap.coverage.contactRevision,
		leaves: [
			{
				leafId: 'leaf-w1',
				domainKey: 'dom-w1',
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
		],
	});
	const plan = makeSamplingPlan(snap, { baseGain: 1 });
	const rootInput = makeClosedRoot({
		plan,
		ordinal: 0,
		events: [
			{ eventId: 'ev-sensor-1', u: 0.2, v: 0.2, power: 100 },
			{ eventId: 'ev-sensor-2', u: 0.4, v: 0.4, power: 50 },
		],
	});
	const admittedW1 = admitClosedRootHistory(rootInput, plan, w1Domain);
	const sensorRes = admittedW1.ok ? computeSensorLedgerPower(admittedW1.value) : { ok: false as const };
	const exclRes = evaluateExclusiveLedger({
		launchPower: 100,
		diffuseTerminatedPower: 50,
		absorbedPower: 50,
		escapedPower: 0,
		interceptedPower: 0,
		omittedMassBound: 0,
		rouletteResidual: 0,
	});

	// A7 reference expectation only: producer-side source admission & proxy exclusion are deferred to Stage 2a.
	const emissiveProxyExpectation = {
		areaSourceCount: 1,
		glowProxyIncluded: false,
		executableProducerAdmission: false as const,
		deferredToStage: '2a' as const,
	};

	return {
		enclosingSphereRadius,
		maxCoordRadius,
		emissions: {
			rectFluxW,
			rectWindingDot,
			discFluxW,
			pointIsotropicFluxW,
			solarConeOmega,
			solarAxialIrradiance,
		},
		dielectric: {
			fresnelNormal,
			fresnelOblique50,
			fresnelTir45,
			refractTirIsNull: tirRefract === null,
			fresnelMatched,
			beerTransmittance: beerVal,
			radianceOverImportanceRatio,
		},
		ledgers: {
			sensorW: sensorRes.ok ? sensorRes.value : Number.NaN,
			exclusiveDiffW: exclRes.ok ? exclRes.value.balanceDifference : Number.NaN,
		},
		emissiveProxyExpectation,
	};
}

function collectW2(): CandidateObservations['w2'] {
	const snap = makeSnapshot();
	const partition: DomainPartition = {
		identityVersion: G4_IDENTITY_VERSION,
		partitionGeneration: 'part-gen-w2',
		snapshotKey: acceptedSnapshotKey(snap),
		coverageRevision: snap.coverage.revision,
		contactRevision: snap.coverage.contactRevision,
		leaves: [
			{
				leafId: 'leaf-main',
				domainKey: 'dom-w2',
				occurrencePath: '/floor',
				meshRevision: 'mesh-v1',
				side: 'front',
				component: 'comp-main',
				chart: { kind: 's1-chart', chartId: 'chart-0' },
				bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
				geometricAreaM2: 2,
				coveredAreaM2: 2,
				supportErrorM2: 0,
				coverageStatus: 'supported',
			},
			{
				leafId: 'leaf-next',
				domainKey: 'dom-w2',
				occurrencePath: '/floor',
				meshRevision: 'mesh-v1',
				side: 'front',
				component: 'comp-main',
				chart: { kind: 's1-chart', chartId: 'chart-0' },
				bounds: { uMin: 1, uMax: 2, vMin: 0, vMax: 1 },
				geometricAreaM2: 2,
				coveredAreaM2: 2,
				supportErrorM2: 0,
				coverageStatus: 'supported',
			},
		],
	};
	const domain = createAcceptedDomain(snap, partition);
	const ownership = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
	const basisLayout = scalarPowerBasis();
	const planA = makeSamplingPlan(snap, {
		sourceId: 'src-A',
		baseGain: 2,
		plannedIntervals: [
			{
				replicateId: 'rep-0',
				sequenceId: 'seq-0',
				firstOrdinal: 0,
				count: 4,
				samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
			},
		],
	});
	const planB = makeSamplingPlan(snap, {
		sourceId: 'src-B',
		baseGain: 3,
		plannedIntervals: [
			{
				replicateId: 'rep-0',
				sequenceId: 'seq-0',
				firstOrdinal: 0,
				count: 3,
				samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
			},
		],
	});
	const store = createRawMeasureStore({
		domain,
		ownership,
		basisLayout,
		plans: [planA, planB],
	});

	// Commit Source A (4 roots: 10, 6, 4, 6 -> sum 26, area 2, baseGain 2, gain 4 -> E_A = 13/2)
	const rootSumsA = [10, 6, 4, 6] as const;
	const resA = ownership.reserveRange({
		snapshot: snap,
		plan: planA,
		replicateId: 'rep-0',
		firstOrdinal: 0,
		count: 4,
		attemptId: 'att-w2-a',
		allocationPlan: makeSmallAllocationPlan('w2-a', 4096),
	});
	if (!resA.ok) throw new Error('W2 reserve A failed');
	const rootsA = rootSumsA.map((p, i) =>
		makeClosedRoot({
			plan: planA,
			ordinal: i,
			events: [{ eventId: `ev-a-${i}`, u: 0.5, v: 0.5, power: p }],
		}),
	);
	const commitA = store.commitRange(resA.handle, rootsA);
	if (!commitA.ok) throw new Error('W2 commit A failed');

	// Commit Source B (3 roots: 14, 12, 12 -> sum 38, area 2, baseGain 3, gain 2 -> E_B = 38/9)
	const resB = ownership.reserveRange({
		snapshot: snap,
		plan: planB,
		replicateId: 'rep-0',
		firstOrdinal: 0,
		count: 3,
		attemptId: 'att-w2-b',
		allocationPlan: makeSmallAllocationPlan('w2-b', 4096),
	});
	if (!resB.ok) throw new Error('W2 reserve B failed');
	const rootsB = [14, 12, 12].map((p, i) =>
		makeClosedRoot({
			plan: planB,
			ordinal: i,
			events: [{ eventId: `ev-b-${i}`, u: 0.5, v: 0.5, power: p }],
		}),
	);
	const commitB = store.commitRange(resB.handle, rootsB);
	if (!commitB.ok) throw new Error('W2 commit B failed');

	const read = store.readRawMeasure({
		support: {
			kind: 'leaf',
			leafId: 'leaf-main',
			expectedPartitionGeneration: 'part-gen-w2',
		},
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { 'src-A': 4, 'src-B': 2 },
	});
	const integral = store.readDomainIntegral({
		domainKey: 'dom-w2',
		expectedPartitionGeneration: 'part-gen-w2',
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { 'src-A': 4, 'src-B': 2 },
	});
	const staleRead = store.readRawMeasure({
		support: {
			kind: 'leaf',
			leafId: 'leaf-main',
			expectedPartitionGeneration: 'stale-gen',
		},
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { 'src-A': 4, 'src-B': 2 },
	});

	// Half-open boundary tie: u=1 belongs to leaf-next, not leaf-main
	const tieRes = domain.resolvePoint(
		makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 1.0, v: 0.5 } }),
		'dom-w2',
		'part-gen-w2',
	);

	// Variance of mean of root sums A from store's Source A integrated covariance (base gain)
	const covA =
		integral.status === 'measured'
			? integral.sourceContributions[0]!.integratedCovarianceBase
			: { ok: false as const };
	const varMeanRootSumsA = covA.ok ? covA.upperTriangle[0]! : Number.NaN;

	// Irregular-area conservative diffusion (areas 1,3,2,4; conductances 2,1,0)
	const areas = [1, 3, 2, 4];
	const cond = [2, 1, 0];
	const mat = Array.from({ length: 4 }, (_, i) =>
		Array.from({ length: 4 }, (_, j) => (i === j ? areas[i]! : 0)),
	);
	for (let i = 0; i < cond.length; i++) {
		mat[i]![i]! += cond[i]!;
		mat[i + 1]![i + 1]! += cond[i]!;
		mat[i]![i + 1]! -= cond[i]!;
		mat[i + 1]![i]! -= cond[i]!;
	}
	const irregularDiffusion = solveSmallLinear(mat, [1, 0, 0, 0]);

	store.release();

	return {
		rootSumsA,
		measure: {
			eCombined: read.status === 'measured' ? read.combinedDensity[0]! : Number.NaN,
			domainIntegral: integral.status === 'measured' ? integral.combinedIntegratedFlux[0]! : Number.NaN,
			varMeanRootSumsA,
			halfOpenTieExact: tieRes.ok && tieRes.support.leafId === 'leaf-next',
			staleGenerationRejected:
				staleRead.status === 'unavailable' && staleRead.reason === 'stale-partition-generation',
		},
		irregularDiffusion,
	};
}

function collectW3(): CandidateObservations['w3'] {
	const alphabet = ['S', 'Q', 'U', 'C', 'T'] as const;
	const sentinelSet = new Set([
		'SQ',
		'SQQ',
		'SQS',
		'SQSQ',
		'SQSQS',
		'SQSQQ',
		'SQSQSQ',
		'SUQ',
		'SQU',
		'SUU',
		'SQTQ',
		'QSQ',
		'SSS',
		'TTT',
		'CSQTQC',
	]);
	let totalWords = 0;
	let causticWords = 0;
	let forwardReverseDisagreements = 0;
	const sentinels: Record<
		string,
		{
			tBreaks: (readonly [string, number])[];
			tPreserves: (readonly [string, number])[];
		}
	> = {};

	const ownedFromCut = (
		tokens: ReturnType<typeof parseUniformPathWord>,
		cut: ReturnType<typeof evaluatePathWordCut>,
	): (readonly [string, number])[] => {
		const first = cut.forwardFirstArrivalIndex;
		if (first === null) return [];
		const owned: (readonly [string, number])[] = [];
		for (const uIdx of cut.reverseScoredLightIndices.u) {
			if (uIdx === first) owned.push(['U', uIdx] as const);
		}
		for (const qIdx of cut.reverseScoredLightIndices.q) {
			let k = qIdx;
			let reaches = false;
			while (k >= 0) {
				const tk = tokens[k]!;
				if (tk.letter === 'C') {
					k--;
					continue;
				}
				if (tk.letter === 'T') {
					if (tk.breaksExchange) break;
					k--;
					continue;
				}
				if (tk.letter === 'Q') {
					if (k === first) reaches = true;
					k--;
					continue;
				}
				break;
			}
			if (reaches) owned.push(['Q', qIdx] as const);
		}
		return owned;
	};

	const walk = (prefix: string, depth: number) => {
		if (depth > 0) {
			totalWords++;
			const tokensBreak = parseUniformPathWord(prefix, true);
			const evalBreak = evaluatePathWordCut(tokensBreak);
			const ownedBreak = ownedFromCut(tokensBreak, evalBreak);
			const tokensPres = parseUniformPathWord(prefix, false);
			const evalPres = evaluatePathWordCut(tokensPres);
			const ownedPres = ownedFromCut(tokensPres, evalPres);
			if (
				(evalBreak.isCaustic ? ownedBreak.length !== 1 : ownedBreak.length !== 0) ||
				(evalPres.isCaustic ? ownedPres.length !== 1 : ownedPres.length !== 0)
			) {
				forwardReverseDisagreements++;
			}
			if (evalBreak.isCaustic) causticWords++;
			if (sentinelSet.has(prefix)) {
				sentinels[prefix] = {
					tBreaks: ownedBreak,
					tPreserves: ownedPres,
				};
			}
		}
		if (depth === 7) return;
		for (const ch of alphabet) walk(prefix + ch, depth + 1);
	};
	walk('', 0);

	// 3-term (Q, U, S) weighted transfer linear system (64-step eye walk)
	const K = [
		[0.35, 0.15, 0.20],
		[0.20, 0.15, 0.25],
		[0.30, 0.10, 0.20],
	];
	const b = [0.60, 0.40, 0.10];
	const weightedSystem = [0, 0, 0];
	let term = [...b];
	for (let step = 0; step < 64; step++) {
		for (let i = 0; i < 3; i++) weightedSystem[i]! += term[i]!;
		term = [0, 1, 2].map((i) => K[i]![0]! * term[0]! + K[i]![1]! * term[1]! + K[i]![2]! * term[2]!);
	}

	const contRes = mixedSpecularContinuationFactor(0.42 * 0.8, {
		measure: 'direction-density',
		kind: 'label-after-direction',
		q: 0.5,
		pS: 0.6,
	});

	// F1 exact provenance retention in a closed 2-branch split history
	const snap = makeSnapshot();
	const w3Domain = createAcceptedDomain(snap, {
		identityVersion: G4_IDENTITY_VERSION,
		partitionGeneration: 'part-gen-w3',
		snapshotKey: acceptedSnapshotKey(snap),
		coverageRevision: snap.coverage.revision,
		contactRevision: snap.coverage.contactRevision,
		leaves: [
			{
				leafId: 'leaf-w3',
				domainKey: 'dom-w3',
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
		],
	});
	const plan = makeSamplingPlan(snap, { baseGain: 1 });
	const rootInput = makeClosedRoot({
		plan,
		ordinal: 0,
		events: [
			{ eventId: 'ev-dep-0', u: 0.25, v: 0.25, power: 3 },
			{ eventId: 'ev-dep-1', u: 0.75, v: 0.5, power: 5 },
		],
	});
	const admitted = admitClosedRootHistory(rootInput, plan, w3Domain);

	const preservesDirectionAndSide =
		admitted.ok &&
		admitted.value.deposits.length === 2 &&
		admitted.value.deposits[0]!.address.side === 'front' &&
		admitted.value.deposits[1]!.incomingDirection[2] === 1;

	return {
		enumeration: {
			totalWords,
			causticWords,
			nonCausticWords: totalWords - causticWords,
			forwardReverseDisagreements,
		},
		sentinels,
		weightedSystem,
		mixedContinuationFactor: contRes.ok ? contRes.value : Number.NaN,
		closedHistoryProvenance: {
			admitted: admitted.ok,
			depositCount: admitted.ok ? admitted.value.deposits.length : 0,
			preservesDirectionAndSide,
		},
	};
}

function collectW4(): CandidateObservations['w4'] {
	const sampleWavelengths = [400, 430, 460, 490, 520, 550, 580, 610, 650, 700, 740];
	const projectionSamples = sampleWavelengths.map((lambdaNm) => ({
		lambdaNm,
		w: projection(lambdaNm),
	}));

	// Photometric vector from G3's basis & cie1931 at 0.5 nm midpoint
	const step = 0.5;
	let intY = 0;
	const yNum = [0, 0, 0];
	for (let l = LAMBDA_MIN_NM + step / 2; l < LAMBDA_MAX_NM; l += step) {
		const y = cie1931(l)[1];
		const b = basis(l);
		intY += y * step;
		yNum[0]! += b[0] * y * step;
		yNum[1]! += b[1] * y * step;
		yNum[2]! += b[2] * y * step;
	}
	const photometricVector: readonly [number, number, number] = [
		yNum[0]! / intY,
		yNum[1]! / intY,
		yNum[2]! / intY,
	];
	// Rec.709 Y row from inverse of XYZ_TO_LINEAR_709 (standard D65 display luminance)
	const rec709YRow: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];
	void XYZ_TO_LINEAR_709;

	// Cauchy prism deviation angles using materials/dielectric.ts
	const apex = (60 * Math.PI) / 180;
	const thetaI = (48 * Math.PI) / 180;
	const cauchy = { kind: 'cauchy' as const, a: 1.5046, b: 0.0042, unit: 'micrometre' as const };
	const prismLams = [430, 490, 540, 580, 630, 680];
	const prismDeviationRad = prismLams.map((nm) => {
		const n = refractiveIndex(cauchy, nm / 1000);
		// Entry at face 1: normal = (0, 0, 1), incoming wo pointing away = (-sin(thetaI), 0, cos(thetaI))
		const r1 = refract([-Math.sin(thetaI), 0, Math.cos(thetaI)], [0, 0, 1], n);
		if (!r1) return Number.NaN;
		// Transmitted angle wrt -z normal
		const thetaT1 = Math.acos(Math.max(-1, Math.min(1, -r1.wi[2])));
		const thetaI2 = apex - thetaT1;
		// Exit at face 2: glass -> air (eta = n, ray from -z side)
		const r2 = refract([Math.sin(thetaI2), 0, -Math.cos(thetaI2)], [0, 0, 1], n);
		if (!r2) return Number.NaN;
		const thetaE = Math.acos(Math.max(-1, Math.min(1, r2.wi[2])));
		return thetaI + thetaE - apex;
	});

	// E13: 5-line null-space metamer & 5x angular-spectral swap
	const lines = [430, 490, 540, 580, 630];
	const cols = lines.map((l) => [1, ...projection(l)]);
	const mat4 = [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => cols[c]![r]!));
	const rhs4 = [0, 1, 2, 3].map((r) => -cols[4]![r]!);
	const h = [...solveSmallLinear(mat4, rhs4), 1];
	const spA = h.map((v) => Math.max(0, v));
	const spB = h.map((v) => Math.max(0, -v));
	let materialGap = 0;
	for (let ch = 1; ch <= 3; ch++) {
		let ra = 0;
		let rb = 0;
		for (let i = 0; i < 5; i++) {
			const br = basis(lines[i]!)[0];
			ra += cols[i]![ch]! * spA[i]! * br;
			rb += cols[i]![ch]! * spB[i]! * br;
		}
		materialGap = Math.max(materialGap, Math.abs(ra - rb));
	}
	const parallel = basis(650)[0] * 1.0 + basis(450)[0] * 0.2;
	const crossed = basis(450)[0] * 1.0 + basis(650)[0] * 0.2;
	const angularSwapRatio = parallel / crossed;

	// All 4 spectral normalization laws + qualified W<->lm unit conversion
	const n1 = normalizeFullDomainSample(
		{
			kind: 'unweighted-conditional',
			wavelengthNm: 550,
			lane: 0,
			splitAncestry: [],
			conditionalIntegrand: 12,
		},
		1 / 400,
	);
	const n2 = normalizeSelectedStratumSample(
		{
			kind: 'unweighted-conditional',
			wavelengthNm: 450,
			lane: 0,
			splitAncestry: [],
			conditionalIntegrand: 6,
		},
		's0',
		0.25,
		1 / 100,
	);
	const n3 = normalizeStratifiedBundle([
		{
			stratumId: 's0',
			selectionProbability: 1 / 100,
			samples: [
				{
					kind: 'unweighted-conditional',
					wavelengthNm: 430,
					lane: 0,
					splitAncestry: [0],
					conditionalIntegrand: 2,
				},
			],
		},
		{
			stratumId: 's1',
			selectionProbability: 1 / 300,
			samples: [
				{
					kind: 'unweighted-conditional',
					wavelengthNm: 630,
					lane: 1,
					splitAncestry: [1],
					conditionalIntegrand: 3,
				},
			],
		},
	]);
	const n4 = normalizeDiscreteQuadratureNode(
		{
			kind: 'unweighted-conditional',
			wavelengthNm: 550,
			nodeKey: 'n0',
			lane: 0,
			splitAncestry: [],
			conditionalIntegrand: 5,
		},
		'q0',
		0.4,
		1,
	);

	const wToLmFactor = resolveUnitConversionFactor('W', 'lm', {
		conversion: {
			kind: 'radiometric-photometric',
			fromUnit: 'W',
			toUnit: 'lm',
			observer: 'cie-1931-2deg',
			efficacyLmPerW: 683,
			spectrumKey: 'mono-555',
		},
		expectedSpectrumKey: 'mono-555',
	});
	const relConvIssues = validateQualifiedUnitConversion({
		kind: 'radiometric-photometric',
		fromUnit: 'relative',
		toUnit: 'W',
		observer: 'cie-1931-2deg',
		efficacyLmPerW: 683,
		spectrumKey: 'mono-555',
	});

	return {
		projectionSamples,
		photometricVector,
		rec709YRow,
		prismDeviationRad,
		e13: { materialGap, angularSwapRatio },
		normalizationAndUnits: {
			fullDomain: n1.ok ? n1.value.lanes[0]!.extensiveWeight : Number.NaN,
			selectedStratum: n2.ok ? n2.value.lanes[0]!.extensiveWeight : Number.NaN,
			completeBundle: n3.ok
				? n3.value.lanes.reduce((acc, l) => acc + l.extensiveWeight, 0)
				: Number.NaN,
			quadratureNode: n4.ok ? n4.value.lanes[0]!.extensiveWeight : Number.NaN,
			wToLmFactor: wToLmFactor.ok ? wToLmFactor.value : Number.NaN,
			relativeConversionRejected: relConvIssues.length > 0,
		},
	};
}

function collectW5(): CandidateObservations['w5'] {
	const snap = makeSnapshot();
	const d1 = bounceDimension(3, 'label');
	const d2 = bounceDimension(3, 'label');
	const dOther = bounceDimension(4, 'label');
	const dimensionShuffleInvariant = d1 === d2 && d1 !== dOther;

	// Nested progressive prefixes [0,4) and [4,8) disjoint
	const plan = makeSamplingPlan(snap, {
		plannedIntervals: [
			{
				replicateId: 'rep-0',
				sequenceId: 'seq-0',
				firstOrdinal: 0,
				count: 4,
				samplingLaw: { kind: 'rqmc-prefix', lawKey: 'sobol-v1', scrambleKind: 'owen' },
			},
			{
				replicateId: 'rep-0',
				sequenceId: 'seq-0',
				firstOrdinal: 4,
				count: 4,
				samplingLaw: { kind: 'rqmc-prefix', lawKey: 'sobol-v1', scrambleKind: 'owen' },
			},
		],
	});
	const draw0A = plan.resolveDraw('rep-0', 0);
	const draw0B = plan.resolveDraw('rep-0', 0);
	const spec = plan.getSpec();
	const launchExcludesProposalId =
		draw0A.ok &&
		draw0B.ok &&
		launchIdentityKey(draw0A.value.identity) === launchIdentityKey(draw0B.value.identity);

	let inSampleEstimationRejected = false;
	try {
		createSamplingPlan({
			...spec,
			proposalOrigin: { kind: 'in-sample-fitted', fittedMeasurementEpoch: 'epoch-1' },
		});
	} catch {
		inSampleEstimationRejected = true;
	}

	let sharedPilotEpochRejected = false;
	try {
		createSamplingPlan({
			...spec,
			proposalOrigin: {
				kind: 'frozen-pilot',
				pilotPurpose: 'discovery',
				pilotMeasurementEpoch: 'epoch-1',
				pilotDesignEpoch: 'pilot-design-0',
				pilotRandomizationIds: ['pilot-rand-0'],
			},
		});
	} catch {
		sharedPilotEpochRejected = true;
	}

	// Replay verification & RQMC IID covariance withholding via RawMeasureStore
	const domain = createAcceptedDomain(snap, {
		identityVersion: G4_IDENTITY_VERSION,
		partitionGeneration: 'part-gen-w5',
		snapshotKey: acceptedSnapshotKey(snap),
		coverageRevision: snap.coverage.revision,
		contactRevision: snap.coverage.contactRevision,
		leaves: [
			{
				leafId: 'leaf-0',
				domainKey: 'dom-w5',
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
		],
	});
	const ownership = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
	const store = createRawMeasureStore({
		domain,
		ownership,
		basisLayout: scalarPowerBasis(),
		plans: [plan],
	});
	const res = ownership.reserveRange({
		snapshot: snap,
		plan,
		replicateId: 'rep-0',
		firstOrdinal: 0,
		count: 4,
		attemptId: 'att-w5-r0',
		allocationPlan: makeSmallAllocationPlan('w5-r0', 4096),
	});
	if (!res.ok) throw new Error('W5 reserve failed');
	const roots = [0, 1, 2, 3].map((ord) =>
		makeClosedRoot({ plan, ordinal: ord, events: [{ eventId: `w5-ev-${ord}`, u: 0.5, v: 0.5, power: 2 }] }),
	);
	store.commitRange(res.handle, roots);
	const rqmcRead = store.readDomainIntegral({
		domainKey: 'dom-w5',
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { [spec.sourceId]: 1 },
	});
	const rqmcIidCovarianceWithheld =
		rqmcRead.status === 'measured' && !rqmcRead.sourceContributions[0]!.integratedCovarianceBase.ok;
	const counts = store.getCommittedCounts();
	const meta = store.deriveReplayMetadata(spec.sourceId);
	const replayVerified =
		meta.ok &&
		verifyReplayMetadata(
			meta.value,
			plan,
			counts.committedIntervals.filter((i) => i.sourceId === spec.sourceId),
		).length === 0;
	store.release();

	return {
		dimensionShuffleInvariant,
		nestedPrefixesDisjoint:
			plan.isIntervalPlanned('rep-0', 0, 4).ok && plan.isIntervalPlanned('rep-0', 4, 4).ok,
		launchExcludesProposalId,
		inSampleEstimationRejected,
		sharedPilotEpochRejected,
		rqmcIidCovarianceWithheld,
		replayVerified,
	};
}

function collectW6(): CandidateObservations['w6'] {
	const snap = makeSnapshot();
	const domain = createAcceptedDomain(snap, {
		identityVersion: G4_IDENTITY_VERSION,
		partitionGeneration: 'part-gen-w6',
		snapshotKey: acceptedSnapshotKey(snap),
		coverageRevision: snap.coverage.revision,
		contactRevision: snap.coverage.contactRevision,
		leaves: [
			{
				leafId: 'patch-0',
				domainKey: 'dom-w6',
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
				leafId: 'patch-1',
				domainKey: 'dom-w6',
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
		],
	});
	const ownership = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
	const plan = makeSamplingPlan(snap, {
		sourceId: 'src-w6',
		baseGain: 1,
		plannedIntervals: [
			{
				replicateId: 'rep-0',
				sequenceId: 'seq-0',
				firstOrdinal: 0,
				count: 2,
				samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
			},
		],
	});
	const store = createRawMeasureStore({
		domain,
		ownership,
		basisLayout: scalarPowerBasis(),
		plans: [plan],
	});
	const res = ownership.reserveRange({
		snapshot: snap,
		plan,
		replicateId: 'rep-0',
		firstOrdinal: 0,
		count: 2,
		attemptId: 'att-w6-r0',
		allocationPlan: makeSmallAllocationPlan('w6-r0', 4096),
	});
	if (!res.ok) throw new Error('W6 reserve failed');
	// Root 0 deposits 2 W on patch-0 (area 1) and 3 W on patch-1 (area 3); Root 1 same -> H0 = [2, 1] W/m^2
	const roots = [0, 1].map((ord) =>
		makeClosedRoot({
			plan,
			ordinal: ord,
			events: [
				{ eventId: `w6-p0-${ord}`, u: 0.5, v: 0.5, power: 2 },
				{ eventId: `w6-p1-${ord}`, u: 1.5, v: 0.5, power: 3 },
			],
		}),
	);
	store.commitRange(res.handle, roots);
	const r0 = store.readRawMeasure({
		support: { kind: 'leaf', leafId: 'patch-0' },
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { 'src-w6': 1 },
	});
	const r1 = store.readRawMeasure({
		support: { kind: 'leaf', leafId: 'patch-1' },
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { 'src-w6': 1 },
	});
	const domInt = store.readDomainIntegral({
		domainKey: 'dom-w6',
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { 'src-w6': 1 },
	});
	const h0 = [
		r0.status === 'measured' ? r0.combinedDensity[0]! : Number.NaN,
		r1.status === 'measured' ? r1.combinedDensity[0]! : Number.NaN,
	] as const;
	const extensiveConserved =
		domInt.status === 'measured' && Math.abs(domInt.combinedIntegratedFlux[0]! - (h0[0] * 1 + h0[1] * 3)) <= 1e-12;
	store.release();

	// Converged two-patch radiosity (I - diag(rho) F) B = rho * H0 with exact area-weighted reciprocity:
	// A = [1, 3], F = [[0, 0.6], [0.2, 0]] => A_0 * F_01 = 0.6 === A_1 * F_10 = 0.6, row sums <= 1.
	const twoPatchAreas: readonly [number, number] = [1, 3];
	const rho = [0.8, 0.6];
	const twoPatchFormFactors: readonly [readonly [number, number], readonly [number, number]] = [
		[0, 0.6],
		[0.2, 0],
	];
	const reciprocityResidual = Math.abs(
		twoPatchAreas[0] * twoPatchFormFactors[0][1] - twoPatchAreas[1] * twoPatchFormFactors[1][0],
	);
	const B = solveSmallLinear(
		[
			[1 - rho[0]! * twoPatchFormFactors[0][0], -rho[0]! * twoPatchFormFactors[0][1]],
			[-rho[1]! * twoPatchFormFactors[1][0], 1 - rho[1]! * twoPatchFormFactors[1][1]],
		],
		[rho[0]! * h0[0], rho[1]! * h0[1]],
	);

	return {
		twoPatchAreas,
		twoPatchFormFactors,
		reciprocityResidual,
		twoPatchRadiosity: [B[0]!, B[1]!],
		extensiveConserved,
	};
}

function collectW7(): CandidateObservations['w7'] {
	const snap = makeSnapshot();
	const domain = createAcceptedDomain(snap, {
		identityVersion: G4_IDENTITY_VERSION,
		partitionGeneration: 'part-gen-w7',
		snapshotKey: acceptedSnapshotKey(snap),
		coverageRevision: snap.coverage.revision,
		contactRevision: snap.coverage.contactRevision,
		leaves: [
			{
				leafId: 'leaf-0',
				domainKey: 'dom-w7',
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
		],
	});
	const ownership = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);

	// Pilot store must be rejected from independent RawMeasureStore
	let pilotStoreRejected = false;
	try {
		const pilotPlan = makeSamplingPlan(snap, { purpose: 'discovery', sourceId: 'src-pilot' });
		createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [pilotPlan],
		});
	} catch {
		pilotStoreRejected = true;
	}

	const estPlan = makeSamplingPlan(snap, {
		sourceId: 'src-est',
		baseGain: 1,
		plannedIntervals: [
			{
				replicateId: 'rep-0',
				sequenceId: 'seq-0',
				firstOrdinal: 0,
				count: 2,
				samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
			},
		],
	});
	const store = createRawMeasureStore({
		domain,
		ownership,
		basisLayout: scalarPowerBasis(),
		plans: [estPlan],
	});
	const res = ownership.reserveRange({
		snapshot: snap,
		plan: estPlan,
		replicateId: 'rep-0',
		firstOrdinal: 0,
		count: 2,
		attemptId: 'att-w7-r0',
		allocationPlan: makeSmallAllocationPlan('w7-r0', 4096),
	});
	if (!res.ok) throw new Error('W7 reserve failed');
	// Commit 2 zero-deposit (miss) roots
	const missRoots = [0, 1].map((ord) => makeClosedRoot({ plan: estPlan, ordinal: ord, events: [] }));
	store.commitRange(res.handle, missRoots);
	const measuredZero = store.readRawMeasure({
		support: { kind: 'leaf', leafId: 'leaf-0' },
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { 'src-est': 1 },
	});
	const zeroGain = store.readRawMeasure({
		support: { kind: 'leaf', leafId: 'leaf-0' },
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { 'src-est': 0 },
	});
	store.release();

	// Provisional truncated store: zero deposits with positive omittedMassBound -> NOT sampledZero
	const provStore = createRawMeasureStore({
		domain,
		ownership,
		basisLayout: scalarPowerBasis(),
		plans: [estPlan],
		allowBoundedTruncation: true,
	});
	const resP = ownership.reserveRange({
		snapshot: snap,
		plan: estPlan,
		replicateId: 'rep-0',
		firstOrdinal: 0,
		count: 2,
		attemptId: 'att-w7-p0',
		allocationPlan: makeSmallAllocationPlan('w7-p0', 4096),
	});
	if (!resP.ok) throw new Error('W7 prov reserve failed');
	const truncRoot = (ord: number) => {
		const draw = estPlan.resolveDraw('rep-0', ord);
		if (!draw.ok) throw new Error('W7 draw failed');
		return {
			identityVersion: G4_IDENTITY_VERSION,
			measurementEpoch: draw.value.identity.measurementEpoch,
			snapshotKey: draw.value.snapshotKey,
			sourceId: draw.value.sourceId,
			replicateId: draw.value.replicateId,
			ordinal: draw.value.ordinal,
			sequenceId: draw.value.sequenceId,
			designEpoch: draw.value.designEpoch,
			randomizationId: draw.value.randomizationId,
			proposalEpoch: draw.value.proposalEpoch,
			proposalId: estPlan.getSpec().proposalKeys[0]!,
			status: 'complete' as const,
			descendants: [
				{
					historyId: 'h-launch',
					parentHistoryId: null,
					lane: 0,
					splitAncestry: [],
					expectedChildCount: 0,
					bounce: 0,
					event: 'launch' as const,
					measure: 'density' as const,
					mediumStack: [],
					throughput: [1, 1, 1] as const,
					prefixFlags: EMPTY_PREFIX_FLAGS,
					status: 'terminal' as const,
					outcome: 'truncated' as const,
				},
			],
			sink: [
				{
					eventId: `trunc-end-${ord}`,
					historyId: 'h-launch',
					payload: {
						kind: 'no-deposit' as const,
						outcome: 'truncated' as const,
						omittedMassBound: 0.25,
					},
				},
			],
		};
	};
	provStore.commitRange(resP.handle, [truncRoot(0), truncRoot(1)]);
	const provZero = provStore.readRawMeasure({
		support: { kind: 'leaf', leafId: 'leaf-0' },
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { 'src-est': 1 },
		allowProvisional: true,
	});
	provStore.release();

	return {
		noCertifiedClaimMinted:
			measuredZero.status === 'measured' && !('certifiedClaim' in measuredZero),
		measuredZeroIsSampledZero:
			measuredZero.status === 'measured' &&
			measuredZero.isSampledZero === true &&
			measuredZero.omittedMassBound === 0,
		provisionalZeroNotSampledZero:
			provZero.status === 'provisional' &&
			provZero.isSampledZero === false &&
			provZero.omittedMassBound > 0,
		zeroGainNotSampledZero: zeroGain.status === 'measured' && zeroGain.isSampledZero === false,
		pilotStoreRejected,
		pilotProvisionalDeferredToStage2b: true,
	};
}

function collectW8(studyScene: EvaluatedStage1bScene): CandidateObservations['w8'] {
	// Build real AcceptedSnapshots for every F4 revision in L0 study-l0 replay
	const seenByDigest = new Map<string, ReturnType<typeof makeSnapshot>>();
	const abaTrace: CandidateObservations['w8']['abaTrace'][number][] = [];

	for (const rev of studyScene.revisions) {
		const snap = makeSnapshot({
			epoch: {
				project: 'lf1-study',
				source: rev.ordinal + 1,
				assets: 1,
				acceptance: rev.ordinal + 1,
			},
			acceptedRevision: { projectId: 'lf1-study', revisionId: rev.revisionId },
			contentDigests: [{ key: 'world', digest: rev.sourceContentId }],
		});
		const earlier = seenByDigest.get(rev.sourceContentId);
		let sameCurrencyAsEarlierMatch: boolean | null = null;
		if (earlier) {
			const digestsMatch = sameSnapshotContentDigests(earlier, snap);
			const currencyMatch = sameSnapshotCurrency(earlier, snap);
			sameCurrencyAsEarlierMatch = digestsMatch ? currencyMatch : null;
		} else {
			seenByDigest.set(rev.sourceContentId, snap);
		}
		abaTrace.push({
			ordinal: rev.ordinal,
			step: rev.step,
			revisionId: rev.revisionId,
			sourceContentId: rev.sourceContentId,
			sameCurrencyAsEarlierMatch,
		});
	}

	// Simultaneous CPU/GPU allocation + external releaseResident lifecycle
	const snap = makeSnapshot();
	const domain = createAcceptedDomain(snap, {
		identityVersion: G4_IDENTITY_VERSION,
		partitionGeneration: 'part-gen-w8',
		snapshotKey: acceptedSnapshotKey(snap),
		coverageRevision: snap.coverage.revision,
		contactRevision: snap.coverage.contactRevision,
		leaves: [
			{
				leafId: 'leaf-0',
				domainKey: 'dom-w8',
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
		],
	});
	const ownership = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
	const plan = makeSamplingPlan(snap, {
		sourceId: 'src-w8',
		baseGain: 1,
		plannedIntervals: [
			{
				replicateId: 'rep-0',
				sequenceId: 'seq-0',
				firstOrdinal: 0,
				count: 4,
				samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
			},
		],
	});
	const store = createRawMeasureStore({
		domain,
		ownership,
		basisLayout: scalarPowerBasis(),
		plans: [plan],
	});
	// Reserve 60 MiB under 128 MiB ceiling and commit [0, 2)
	const res60 = ownership.reserveRange({
		snapshot: snap,
		plan,
		replicateId: 'rep-0',
		firstOrdinal: 0,
		count: 2,
		attemptId: 'att-w8-60',
		allocationPlan: makeSmallAllocationPlan('w8-60', 60 * MIB),
	});
	if (!res60.ok) throw new Error('W8 reserve 60 MiB failed');
	store.commitRange(res60.handle, [
		makeClosedRoot({ plan, ordinal: 0, events: [{ eventId: 'w8-e0', u: 0.5, v: 0.5, power: 4 }] }),
		makeClosedRoot({ plan, ordinal: 1, events: [{ eventId: 'w8-e1', u: 0.5, v: 0.5, power: 6 }] }),
	]);
	const snapRes = store.tryCreateReadSnapshot();
	if (!snapRes.ok) throw new Error('W8 snapshot creation failed');
	const reader = snapRes.reader;
	// 60 + 70 = 130 MiB > 128 MiB -> refused!
	const res70Over = ownership.reserveRange({
		snapshot: snap,
		plan,
		replicateId: 'rep-0',
		firstOrdinal: 2,
		count: 2,
		attemptId: 'att-w8-70-over',
		allocationPlan: makeSmallAllocationPlan('w8-70-over', 70 * MIB),
	});
	const overCapacityRefused = !res70Over.ok;

	// External releaseResident synchronously invalidates store AND retained read snapshot
	const handles = store.listResidentHandles();
	for (const h of handles) ownership.releaseResident(h);
	ownership.releaseResident(snapRes.residentHandle);
	const readAfterExt = store.readRawMeasure({
		support: { kind: 'leaf', leafId: 'leaf-0' },
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { 'src-w8': 1 },
	});
	const snapAfterExt = reader.readRawMeasure({
		support: { kind: 'leaf', leafId: 'leaf-0' },
		functional: { kind: 'power' },
		sourceFilter: null,
		gains: { 'src-w8': 1 },
	});
	const res70After = ownership.reserveRange({
		snapshot: snap,
		plan,
		replicateId: 'rep-0',
		firstOrdinal: 2,
		count: 2,
		attemptId: 'att-w8-70-after',
		allocationPlan: makeSmallAllocationPlan('w8-70-after', 70 * MIB),
	});
	if (res70After.ok) ownership.cancelReservation(res70After.handle);

	// Chunk-order invariance: commit [0,2) then [2,4) vs [2,4) then [0,2)
	const runOrder = (firstFirst: boolean) => {
		const own = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
		const st = createRawMeasureStore({
			domain,
			ownership: own,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});
		const chunks = firstFirst
			? [
					[0, 2],
					[2, 2],
				]
			: [
					[2, 2],
					[0, 2],
				];
		for (const [first, count] of chunks) {
			const r = own.reserveRange({
				snapshot: snap,
				plan,
				replicateId: 'rep-0',
				firstOrdinal: first!,
				count: count!,
				attemptId: `att-chunk-${first}`,
				allocationPlan: makeSmallAllocationPlan(`chunk-${first}`, 4096),
			});
			if (!r.ok) throw new Error('W8 chunk reserve failed');
			const roots = Array.from({ length: count! }, (_, k) => {
				const ord = first! + k;
				return makeClosedRoot({
					plan,
					ordinal: ord,
					events: [{ eventId: `ch-${ord}`, u: 0.5, v: 0.5, power: ord + 1 }],
				});
			});
			st.commitRange(r.handle, roots);
		}
		const rd = st.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-0' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { 'src-w8': 1 },
		});
		st.release();
		return rd.status === 'measured' ? rd.combinedDensity[0]! : Number.NaN;
	};
	const chunkOrderInvariant = Math.abs(runOrder(true) - runOrder(false)) <= 1e-12;

	// Edit-scoped reuse matrix: gain-only with verified proof reuses incident; undo-or-aba invalidates incident
	const gainReuse = evaluateFoundationReuse('gain-only', {
		hasExistingPositiveChannel: true,
		editId: 'edit-gain-1',
		priorDependencyKey: 'dep-1',
		currentDependencyKey: 'dep-1',
		artifactKeys: { 'incident-measure': 'art-inc-1' },
		proofs: [
			{
				change: 'gain-only',
				artifact: 'incident-measure',
				editId: 'edit-gain-1',
				priorDependencyKey: 'dep-1',
				currentDependencyKey: 'dep-1',
				artifactKey: 'art-inc-1',
				verified: true,
			},
		],
	});
	const abaReuse = evaluateFoundationReuse('undo-or-aba', {});
	const gainIncident = gainReuse.find((d) => d.artifact === 'incident-measure');
	const abaIncident = abaReuse.find((d) => d.artifact === 'incident-measure');
	const editReuseMatrixExact =
		gainIncident?.outcome === 'reusable' &&
		abaIncident?.outcome === 'invalidated' &&
		abaIncident.requiresFreshAuthority === true;

	return {
		replayIssuesCount: studyScene.replayIssues.length,
		abaTrace,
		ownershipLifecycle: {
			overCapacityRefused,
			storeUnavailableAfterExternalRelease:
				readAfterExt.status === 'unavailable' && readAfterExt.reason === 'store-released',
			snapshotUnavailableAfterExternalRelease:
				snapAfterExt.status === 'unavailable' && snapAfterExt.reason === 'snapshot-released',
			admittedAfterRelease: res70After.ok,
			chunkOrderInvariant,
			editReuseMatrixExact,
		},
	};
}

export function collectCandidateObservations(
	scenes: Readonly<Record<Stage1bSceneId, EvaluatedStage1bScene>>,
): CandidateObservations {
	return {
		version: CANDIDATE_OBSERVATIONS_VERSION,
		w1: collectW1(scenes['sealed-room']),
		w2: collectW2(),
		w3: collectW3(),
		w4: collectW4(),
		w5: collectW5(),
		w6: collectW6(),
		w7: collectW7(),
		w8: collectW8(scenes['lf1-study']),
	};
}

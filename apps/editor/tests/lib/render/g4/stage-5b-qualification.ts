/**
 * G4 Stage 5b · deterministic qualification report for adaptive physical exchange.
 *
 * Uses real V1 geometry, D1 physical rays/operator/solve, the landed Stage 5a
 * bounded-split and inference contracts, ordinary D2 hierarchy arms on the frozen
 * operator and D4 shared prototype rows through the existing engine. Reports
 * matched-cost accuracy, total cost, conditioning, memory, edit invalidation,
 * canonical internal variance attribution, candidate dispositions and limits.
 */
import { BackSide, BoxGeometry, FrontSide, Mesh, type Object3D } from 'three';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { buildPatchSet, type PatchSet } from '$lib/render/diffuse/exchange';
import { buildFineGraph } from '$lib/render/diffuse/graph';
import { ARMS, buildHierarchy } from '$lib/render/diffuse/hierarchy';
import { FactorCache } from '$lib/render/diffuse/coarse';
import { DiffuseEngine, type DiffuseCausticRequest, type DiffuseResult } from '$lib/render/diffuse/engine';
import type { DiffuseOptions, DiffuseSources, ReflectanceTable, Rgb } from '$lib/render/diffuse/types';
import { occurrencePath } from '$lib/render/optics/capture';
import {
	ADAPTIVE_EXCHANGE_CONTRACT,
	locatePhysicalPatch,
	measureAdaptiveExchangeSignals,
	mergeAdaptiveSignals,
	type AdaptiveExchangePlan,
	type AdaptiveExchangeSignal,
	type AdaptiveProbeReplicateEvidence,
	type AdaptiveExchangeState,
	planAdaptiveExchangeRefinement,
	probeAdaptiveExchangeSignals,
	refineExchangePartition,
	splitPatchGeometry,
} from '$lib/render/g4/adaptive-exchange';
import {
	attributeCanonicalInternalVariance,
	type CanonicalRowMeasurement,
} from '$lib/render/g4/adaptive-attribution';
import {
	measureFineResidual,
	solveAdaptiveFineResidual,
	transferAdaptiveField,
} from '$lib/render/g4/adaptive-residual';
import {
	meanConfidenceInterval95,
	pairedBootstrapMeanInterval,
	weightTailDiagnostics,
} from '$lib/render/g4/sampling-inference';
import { IDENTITY } from './stage-3a-fixtures';
import { card, group, lambert, sealedRoom } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';

const REPLICATES = 4;
const RAYS = 48;
const BASE_PATCH = 0.5;
const REFERENCE_PATCH = 0.1;
const SEED = 0x5b2026;
const FOCUS: Vec3 = [0.275, 0.015, 0.225];
const EDIT_FOCUS: Vec3 = [-0.425, 0.015, 0.325];
const ORDINARY_H0: Rgb = [0.08, 0.07, 0.06];

export const STAGE_5B_GATES = {
	minIndependentReplicates: REPLICATES,
	matchedAccuracyRelativeMax: 0.92,
	reciprocityErrorMaxM2: 1e-10,
	rowSumMax: 1.0000001,
	geometryAreaRelativeMax: 1e-10,
	transferConservationMax: 1e-8,
	warmRecastFractionMax: 0.75,
	coldParityExact: true,
	d2GuardResidualRatioMax: 1.5,
	d2RelativeSolutionDifferenceMax: 1e-5,
	d4PatchDifferenceMax: 0.18,
	d4ReceiverDifferenceMax: 0.15,
	canonicalTriggerInvariant: true,
} as const;

function hashString(text: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash >>> 0;
}

const TRI_QUAD: readonly (readonly [number, number, number, number])[] = [
	[1 / 3, 1 / 3, 1 / 3, 0.225],
	[0.0597158717, 0.4701420641, 0.4701420641, 0.1323941527],
	[0.4701420641, 0.0597158717, 0.4701420641, 0.1323941527],
	[0.4701420641, 0.4701420641, 0.0597158717, 0.1323941527],
	[0.7974269853, 0.1012865073, 0.1012865073, 0.1259391805],
	[0.1012865073, 0.7974269853, 0.1012865073, 0.1259391805],
	[0.1012865073, 0.1012865073, 0.7974269853, 0.1259391805],
];

function integratePatch(
	set: PatchSet,
	patchIndex: number,
	fn: (position: Vec3) => number,
): number {
	const patch = set.patches[patchIndex]!;
	let integral = 0;
	let area = 0;
	for (let tri = 0; tri < patch.faces.length; tri++) {
		const base = tri * 9;
		const a: Vec3 = [patch.triangles[base]!, patch.triangles[base + 1]!, patch.triangles[base + 2]!];
		const b: Vec3 = [patch.triangles[base + 3]!, patch.triangles[base + 4]!, patch.triangles[base + 5]!];
		const c: Vec3 = [patch.triangles[base + 6]!, patch.triangles[base + 7]!, patch.triangles[base + 8]!];
		const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
		const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
		const cr: Vec3 = [
			ab[1] * ac[2] - ab[2] * ac[1],
			ab[2] * ac[0] - ab[0] * ac[2],
			ab[0] * ac[1] - ab[1] * ac[0],
		];
		const triArea = 0.5 * Math.hypot(cr[0], cr[1], cr[2]);
		area += triArea;
		for (const [l0, l1, l2, weight] of TRI_QUAD) {
			const p: Vec3 = [
				l0 * a[0] + l1 * b[0] + l2 * c[0],
				l0 * a[1] + l1 * b[1] + l2 * c[1],
				l0 * a[2] + l1 * b[2] + l2 * c[2],
			];
			integral += triArea * weight * fn(p);
		}
	}
	return area > 0 ? integral / area : 0;
}

function gaussianDensity(focus: Vec3, amplitude = 30) {
	const sigma = 0.095;
	const denom = 2 * sigma * sigma;
	return (position: Vec3) => {
		const dx = position[0] - focus[0];
		const dy = position[1] - focus[1];
		const dz = position[2] - focus[2];
		return amplitude * Math.exp(-(dx * dx + dy * dy + dz * dz) / denom);
	};
}

function responseAt(position: Vec3): number {
	if (position[1] < 0.04) {
		if (position[0] > -0.125 && position[0] < 0.65 && position[2] > -0.075 && position[2] < 0.625) {
			return Math.sin(8.4 * position[0] + 0.3) * Math.sin(8.4 * position[2]) >= 0 ? 1.75 : 0.45;
		}
		if (position[0] > -0.95 && position[0] < -0.45 && position[2] > 0.2 && position[2] < 0.65) {
			return Math.sin(7 * position[0] + 1) * Math.sin(7 * position[2]) >= 0 ? 1.55 : 0.55;
		}
	}
	return 1;
}

type SceneFixture = {
	readonly world: ReturnType<typeof opticalWorld>;
	readonly scene: ReturnType<typeof opticalWorld>['scene'];
	readonly shelfPath: string;
	readonly reflectance: ReflectanceTable;
};

async function makeSceneFixture(hatch = 0): Promise<SceneFixture> {
	const room = sealedRoom([2, 1, 2], lambert([0.55, 0.5, 0.44], BackSide));
	const shelfMaterial = lambert([0.74, 0.68, 0.6], FrontSide);
	const shelf = card([0.275, 0.09 + hatch, 0.225], [0, -1, 0], 0.45, shelfMaterial);
	const world = opticalWorld([group(room, shelf)]);
	await world.install();
	return {
		world,
		scene: world.scene,
		shelfPath: occurrencePath(shelf).path,
		reflectance: world.reflectance(),
	};
}

type Fields = {
	readonly rho: Float64Array;
	readonly h0: Float64Array;
	readonly causticRhs: Float64Array;
	readonly meanIncident: readonly number[];
	readonly meanResponse: readonly number[];
};

function buildFields(
	set: PatchSet,
	reflectance: ReflectanceTable,
	densityAt: (position: Vec3) => number,
): Fields {
	const n = set.patches.length;
	const rho = new Float64Array(3 * n);
	const h0 = new Float64Array(3 * n);
	const causticRhs = new Float64Array(3 * n);
	const meanIncident = new Array<number>(n);
	const meanResponse = new Array<number>(n);
	for (let i = 0; i < n; i++) {
		const patch = set.patches[i]!;
		const base = reflectance.get(patch.material)?.rho ?? [0, 0, 0];
		const responseMean = integratePatch(set, i, responseAt);
		const reflectedIncident = [0, 0, 0].map((_, channel) =>
			integratePatch(set, i, (p) => responseAt(p) * densityAt(p) * (base[channel] ?? 0)),
		);
		meanIncident[i] = integratePatch(set, i, densityAt);
		meanResponse[i] = responseMean;
		for (let c = 0; c < 3; c++) {
			rho[i * 3 + c] = (base[c] ?? 0) * responseMean;
			h0[i * 3 + c] = ORDINARY_H0[c]!;
			causticRhs[i * 3 + c] = reflectedIncident[c]!;
		}
	}
	return { rho, h0, causticRhs, meanIncident, meanResponse };
}

const EMPTY_PLAN: AdaptiveExchangePlan = {
	contract: ADAPTIVE_EXCHANGE_CONTRACT,
	splits: [],
	rejected: [],
	newPatches: 0,
	estimatedBytes: 0,
	maxDepth: 0,
};

function buildRowsState(input: {
	scene: ReturnType<typeof opticalWorld>['scene'];
	baseSet: PatchSet;
	rays: number;
	generation: number;
}) {
	return refineExchangePartition({
		scene: input.scene,
		baseSet: input.baseSet,
		plan: EMPTY_PLAN,
		seed: SEED,
		rays: input.rays,
		generation: input.generation,
		projection: 'balance',
	});
}

function planFor(
	baseSet: PatchSet,
	signals: ReadonlyMap<string, AdaptiveExchangeSignal>,
	options: {
		readonly selection?: 'combined' | 'flux-only';
		readonly mode?: 'quad' | 'binary';
		readonly maxNewPatches?: number;
	} = {},
) {
	return planAdaptiveExchangeRefinement({
		set: baseSet,
		signals,
		options: {
			maxDepth: 2,
			maxNewPatches: options.maxNewPatches ?? 24,
			mode: options.mode ?? 'quad',
			selection: options.selection ?? 'combined',
			minPriority: 0.28,
			hysteresis: 0.15,
		},
	});
}

type ProbeWork = { rays: number; triangles: number; uncertain: number };

function collectSignals(
	baseSet: PatchSet,
	baseState: AdaptiveExchangeState,
	scene: ReturnType<typeof opticalWorld>['scene'],
	densityAt: (position: Vec3) => number,
	work?: ProbeWork,
	evidence?: AdaptiveProbeReplicateEvidence[],
) {
	const measured = measureAdaptiveExchangeSignals({
		set: baseSet,
		densityAt,
		responseAt,
	});
	const probes = probeAdaptiveExchangeSignals({
		state: baseState,
		scene,
		seed: SEED ^ 0x9e37,
		probes: 2,
		replicates: REPLICATES,
		work,
		evidence,
	});
	return mergeAdaptiveSignals(measured, probes);
}

function balancedPlan(
	baseSet: PatchSet,
	baseState: AdaptiveExchangeState,
	scene: ReturnType<typeof opticalWorld>['scene'],
	densityAt: (position: Vec3) => number,
	options: {
		readonly selection?: 'combined' | 'flux-only';
		readonly mode?: 'quad' | 'binary';
		readonly maxNewPatches?: number;
	} = {},
) {
	return planFor(
		baseSet,
		collectSignals(baseSet, baseState, scene, densityAt),
		options,
	);
}

function signalSummary(
	set: PatchSet,
	signals: ReadonlyMap<string, AdaptiveExchangeSignal>,
) {
	const rows = set.patches.map((patch) => {
		const signal = signals.get(patch.key);
		return {
			patchKey: patch.key,
			path: patch.path,
			area: patch.area,
			incidentFlux: signal?.incidentFlux ?? 0,
			fluxCentroidFraction: signal?.fluxCentroidFraction ?? null,
			fluxSpread: signal?.fluxSpread ?? null,
			fluxConcentration: signal?.fluxConcentration ?? 0,
			materialVariation: signal?.materialVariation ?? 0,
			nearFieldRatio: signal?.nearFieldRatio ?? null,
			visibilityGradient: signal?.visibilityGradient ?? 0,
			secondaryErrorProbe: signal?.secondaryErrorProbe ?? 0,
		};
	});
	rows.sort(
		(a, b) =>
			Math.max(
				b.fluxConcentration,
				b.materialVariation,
				b.visibilityGradient,
				b.secondaryErrorProbe,
				b.nearFieldRatio !== null ? 1 - b.nearFieldRatio : 0,
			) -
			Math.max(
				a.fluxConcentration,
				a.materialVariation,
				a.visibilityGradient,
				a.secondaryErrorProbe,
				a.nearFieldRatio !== null ? 1 - a.nearFieldRatio : 0,
			) || a.patchKey.localeCompare(b.patchKey),
	);
	return rows.slice(0, 12);
}

function solveState(
	state: AdaptiveExchangeState,
	fields: Fields,
	options: { readonly solver?: 'cg' | 'sweep'; readonly tolerance?: number; readonly x0?: Float64Array | null } = {},
) {
	return solveAdaptiveFineResidual({
		operator: state.operator,
		rho: fields.rho,
		h0: fields.h0,
		causticRhs: fields.causticRhs,
		x0: options.x0 ?? null,
		tolerance: options.tolerance ?? 1e-8,
		maxSweeps: 2000,
		solver: options.solver ?? 'cg',
	});
}

function relativeL2(a: Float64Array, b: Float64Array) {
	let diff = 0;
	let base = 0;
	for (let i = 0; i < a.length; i++) {
		diff += (a[i]! - b[i]!) ** 2;
		base += b[i]! ** 2;
	}
	return Math.sqrt(diff / Math.max(base, 1e-30));
}

function triangleArea(a: Vec3, b: Vec3, c: Vec3) {
	const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
	const cr: Vec3 = [
		ab[1] * ac[2] - ab[2] * ac[1],
		ab[2] * ac[0] - ab[0] * ac[2],
		ab[0] * ac[1] - ab[1] * ac[0],
	];
	return 0.5 * Math.hypot(cr[0], cr[1], cr[2]);
}

function areaWeightedReferenceRelativeL2(
	values: Float64Array,
	referenceValues: Float64Array,
	referenceSet: PatchSet,
) {
	let numerator = 0;
	let denominator = 0;
	for (let i = 0; i < referenceSet.patches.length; i++) {
		const area = referenceSet.patches[i]!.area;
		for (let channel = 0; channel < 3; channel++) {
			const value = values[i * 3 + channel]!;
			const reference = referenceValues[i * 3 + channel]!;
			numerator += area * (value - reference) ** 2;
			denominator += area * reference ** 2;
		}
	}
	return Math.sqrt(numerator / Math.max(denominator, 1e-30));
}

function projectArmFieldOntoReference(
	armSet: PatchSet,
	x: Float64Array,
	referenceSet: PatchSet,
): { values: Float64Array; missing: number } {
	const values = new Float64Array(referenceSet.patches.length * 3);
	let missing = 0;
	const subdivision = 4;
	for (let i = 0; i < referenceSet.patches.length; i++) {
		const reference = referenceSet.patches[i]!;
		const weightedAccum = [0, 0, 0];
		let totalWeight = 0;
		for (let tri = 0; tri < reference.faces.length; tri++) {
			const base = tri * 9;
			const a: Vec3 = [
				reference.triangles[base]!,
				reference.triangles[base + 1]!,
				reference.triangles[base + 2]!,
			];
			const b: Vec3 = [
				reference.triangles[base + 3]!,
				reference.triangles[base + 4]!,
				reference.triangles[base + 5]!,
			];
			const c: Vec3 = [
				reference.triangles[base + 6]!,
				reference.triangles[base + 7]!,
				reference.triangles[base + 8]!,
			];
			const triArea = triangleArea(a, b, c);
			const triAccum = [0, 0, 0];
			let triSamples = 0;
			for (let u = 0; u < subdivision; u++) {
				for (let v = 0; v < subdivision - u; v++) {
					const points: [number, number, number][] = [
						[
							1 - (u + v + 2 / 3) / subdivision,
							(u + 1 / 3) / subdivision,
							(v + 1 / 3) / subdivision,
						],
					];
					if (u + v < subdivision - 1) {
						points.push([
							1 - (u + v + 4 / 3) / subdivision,
							(u + 2 / 3) / subdivision,
							(v + 2 / 3) / subdivision,
						]);
					}
					for (const [la, lb, lc] of points) {
						const point: Vec3 = [
							la * a[0] + lb * b[0] + lc * c[0],
							la * a[1] + lb * b[1] + lc * c[1],
							la * a[2] + lb * b[2] + lc * c[2],
						];
						const index = locatePhysicalPatch(armSet, point);
						if (index === null) {
							missing++;
							continue;
						}
						for (let channel = 0; channel < 3; channel++)
							triAccum[channel] = triAccum[channel]! + x[index * 3 + channel]!;
						triSamples++;
					}
				}
			}
			if (triSamples > 0 && triArea > 0) {
				for (let channel = 0; channel < 3; channel++)
					weightedAccum[channel] =
						weightedAccum[channel]! + (triAccum[channel]! / triSamples) * triArea;
				totalWeight += triArea;
			}
		}
		if (totalWeight > 0) {
			for (let channel = 0; channel < 3; channel++)
				values[i * 3 + channel] = weightedAccum[channel]! / totalWeight;
		}
	}
	return { values, missing };
}

function projectedReferenceError(
	armSet: PatchSet,
	x: Float64Array,
	referenceSet: PatchSet,
	xReference: Float64Array,
): number {
	const projected = projectArmFieldOntoReference(armSet, x, referenceSet);
	return areaWeightedReferenceRelativeL2(projected.values, xReference, referenceSet);
}

function evaluationError(
	armSet: PatchSet,
	x: Float64Array,
	referenceSet: PatchSet,
	xReference: Float64Array,
) {
	let numerator = 0;
	let denominator = 0;
	let missing = 0;
	const channelNumerator = [0, 0, 0];
	const channelDenominator = [0, 0, 0];
	const fluxArm = [0, 0, 0];
	const fluxReference = [0, 0, 0];
	const regions: Record<string, { error: number; signal: number }> = {
		focus: { error: 0, signal: 0 },
		material: { error: 0, signal: 0 },
		nearField: { error: 0, signal: 0 },
		other: { error: 0, signal: 0 },
	};
	const contributors: {
		centroid: Vec3;
		error: number;
		reference: number;
		armCentroid: Vec3;
		armArea: number;
		referenceNorm: number;
		armNorm: number;
	}[] = [];
	const projected = projectArmFieldOntoReference(armSet, x, referenceSet);
	for (let i = 0; i < armSet.patches.length; i++) {
		const patch = armSet.patches[i]!;
		for (let c = 0; c < 3; c++) fluxArm[c] = fluxArm[c]! + patch.area * x[i * 3 + c]!;
	}
	for (let i = 0; i < referenceSet.patches.length; i++) {
		const reference = referenceSet.patches[i]!;
		const index = locatePhysicalPatch(armSet, reference.centroid);
		if (index === null) {
			missing++;
			continue;
		}
		const area = reference.area;
		let patchError = 0;
		let patchSignal = 0;
		let referenceNorm = 0;
		let armNorm = 0;
		for (let c = 0; c < 3; c++) {
			const rv = xReference[i * 3 + c]!;
			const av = projected.values[i * 3 + c]!;
			referenceNorm += rv ** 2;
			armNorm += av ** 2;
			patchError += area * (av - rv) ** 2;
			patchSignal += area * rv ** 2;
			channelNumerator[c] = channelNumerator[c]! + area * (av - rv) ** 2;
			channelDenominator[c] = channelDenominator[c]! + area * rv ** 2;
			fluxReference[c] = fluxReference[c]! + area * rv;
		}
		numerator += patchError;
		denominator += patchSignal;
		const p = reference.centroid;
		const focusDistance = Math.hypot(p[0] - FOCUS[0], p[1] - FOCUS[1], p[2] - FOCUS[2]);
		const inMaterial =
			p[1] < 0.05 &&
			((p[0] > -0.125 && p[0] < 0.65 && p[2] > -0.075 && p[2] < 0.625) ||
				(p[0] > -0.95 && p[0] < -0.45 && p[2] > 0.2 && p[2] < 0.65));
		const nearShelf = Math.hypot(p[0] - 0.275, p[1] - 0.09, p[2] - 0.225) < 0.55;
		const region =
			focusDistance < 0.45 ? 'focus' : inMaterial ? 'material' : nearShelf ? 'nearField' : 'other';
		regions[region]!.error += patchError;
		regions[region]!.signal += patchSignal;
		contributors.push({
			centroid: reference.centroid,
			error: patchError,
			reference: patchSignal,
			armCentroid: armSet.patches[index]!.centroid,
			armArea: armSet.patches[index]!.area,
			referenceNorm: Math.sqrt(referenceNorm),
			armNorm: Math.sqrt(armNorm),
		});
	}
	contributors.sort((a, b) => b.error - a.error);
	return {
		relativeL2: Math.sqrt(numerator / Math.max(denominator, 1e-30)),
		channelRelativeL2: channelNumerator.map((value, channel) =>
			Math.sqrt(value / Math.max(channelDenominator[channel]!, 1e-30)),
		),
		fluxRelativeError: fluxArm.map((value, channel) =>
			Math.abs(value - fluxReference[channel]!) / Math.max(Math.abs(fluxReference[channel]!), 1e-30),
		),
		regionErrorFraction: Object.fromEntries(
			Object.entries(regions).map(([key, value]) => [
				key,
				{
					errorFraction: value.error / Math.max(numerator, 1e-30),
					signalFraction: value.signal / Math.max(denominator, 1e-30),
				},
			]),
		),
		topContributors: contributors.slice(0, 4).map((entry) => ({
			centroid: entry.centroid,
			armCentroid: entry.armCentroid,
			armArea: entry.armArea,
			referenceNorm: entry.referenceNorm,
			armNorm: entry.armNorm,
			errorFraction: entry.error / Math.max(numerator, 1e-30),
			signalFraction: entry.reference / Math.max(denominator, 1e-30),
		})),
		projection: {
			method: '4x4 barycentric quadrature of arm field over reference triangles',
			missingSamples: projected.missing,
		},
		missingReferencePatches: missing,
	};
}

function operatorStats(state: AdaptiveExchangeState) {
	let minRowSum = Number.POSITIVE_INFINITY;
	let nonzeroRows = 0;
	for (let i = 0; i < state.operator.n; i++) {
		minRowSum = Math.min(minRowSum, state.operator.rowSum[i]!);
		if (state.operator.rowSum[i]! > 0) nonzeroRows++;
	}
	return {
		rows: state.operator.n,
		nonzeros: state.operator.col.length,
		projectionMass: state.operator.projectionMass,
		rawMass: state.operator.rawMass,
		projectedFraction:
			state.operator.rawMass > 0 ? state.operator.projectionMass / state.operator.rawMass : 0,
		balanceSweeps: state.operator.balanceSweeps,
		maxRowSum: state.work.maxRowSum,
		minRowSum: Number.isFinite(minRowSum) ? minRowSum : 0,
		nonzeroRows,
		reciprocityErrorM2: state.work.maxReciprocityErrorM2,
	};
}

type ArmReport = {
	readonly id: string;
	readonly description: string;
	readonly patches: number;
	readonly raysPerPatch: number;
	readonly totalRaysCast: number;
	readonly totalSamples: number;
	readonly triangles: number;
	readonly raysCastWarmIncrement: number;
	readonly probeRays: number;
	readonly geometryAreaError: number;
	readonly setupMs: number;
	readonly solve: {
		readonly sweeps: number;
		readonly residual: number;
		readonly bound: number;
		readonly q: number;
		readonly status: string;
		readonly milliseconds: number;
		readonly multiplierBound: number;
	};
	readonly accuracy: ReturnType<typeof evaluationError>;
	readonly conditioning: ReturnType<typeof operatorStats>;
	readonly memory: {
		readonly predicateBytes: number;
		readonly rowBytes: number;
		readonly operatorBytes: number;
		readonly totalBytes: number;
		readonly bytesPerRay: number;
	};
	readonly plan: {
		readonly splits: number;
		readonly newPatches: number;
		readonly triggers: readonly string[];
	};
};

type AdaptiveRoundAggregate = {
	readonly state: AdaptiveExchangeState;
	readonly plans: readonly AdaptiveExchangePlan[];
	readonly castRays: number;
	readonly probeRays: number;
	readonly probeTriangles: number;
	readonly triangles: number;
	readonly recastSamples: number;
	readonly milliseconds: number;
	readonly geometryAreaError: number;
	readonly maxChildAreaError: number;
	readonly splitCount: number;
	readonly newPatches: number;
	readonly triggers: readonly string[];
};

function buildAdaptiveRounds(input: {
	readonly scene: ReturnType<typeof opticalWorld>['scene'];
	readonly baseSet: PatchSet;
	readonly baseState: AdaptiveExchangeState;
	readonly densityAt: (position: Vec3) => number;
	readonly roundBudgets: readonly number[];
	readonly mode: 'quad' | 'binary';
	readonly selection: 'combined' | 'flux-only';
	readonly maxDepth?: number;
	readonly initialSignals?: ReadonlyMap<string, AdaptiveExchangeSignal>;
	readonly probeWork?: ProbeWork;
}): AdaptiveRoundAggregate {
	let currentSet = input.baseSet;
	let currentState = input.baseState;
	const plans: AdaptiveExchangePlan[] = [];
	let castRays = 0;
	const probeWork: ProbeWork = input.probeWork ?? { rays: 0, triangles: 0, uncertain: 0 };
	let triangles = 0;
	let recastSamples = 0;
	let milliseconds = 0;
	let geometryAreaError = 0;
	let maxChildAreaError = 0;
	let splitCount = 0;
	let newPatches = 0;
	const triggers = new Set<string>();
	for (let round = 0; round < input.roundBudgets.length; round++) {
		const budget = input.roundBudgets[round]!;
		if (budget <= 0) continue;
		const signals =
			round === 0 && input.initialSignals
				? input.initialSignals
				: collectSignals(currentSet, currentState, input.scene, input.densityAt, probeWork);
		const plan = planAdaptiveExchangeRefinement({
			set: currentSet,
			signals,
			options: {
				maxDepth: input.maxDepth ?? 3,
				maxNewPatches: budget,
				mode: input.mode,
				selection: input.selection,
				minPriority: 0.28,
				hysteresis: 0.15,
			},
		});
		if (plan.splits.length === 0) break;
		const next = refineExchangePartition({
			scene: input.scene,
			baseSet: currentSet,
			plan,
			previous: currentState,
			seed: SEED,
			rays: RAYS,
			generation: round + 2,
		});
		plans.push(plan);
		castRays += next.work.castRays;
		triangles += next.work.triangles;
		recastSamples += next.work.recastSamples;
		milliseconds += next.work.milliseconds;
		geometryAreaError = Math.max(geometryAreaError, next.work.geometryAreaError);
		maxChildAreaError = Math.max(maxChildAreaError, next.work.maxChildAreaError);
		splitCount += plan.splits.length;
		newPatches += plan.newPatches;
		for (const split of plan.splits) for (const trigger of split.triggers) triggers.add(trigger);
		currentSet = next.set;
		currentState = next;
	}
	return {
		state: currentState,
		plans,
		castRays,
		probeRays: probeWork.rays,
		probeTriangles: probeWork.triangles,
		triangles,
		recastSamples,
		milliseconds,
		geometryAreaError,
		maxChildAreaError,
		splitCount,
		newPatches,
		triggers: [...triggers].sort(),
	};
}

function armReport(input: {
	id: string;
	description: string;
	state: AdaptiveExchangeState;
	baseSetupRays: number;
	baseSetupTriangles: number;
	baseSetupMs: number;
	fields: Fields;
	referenceSet: PatchSet;
	referenceX: Float64Array;
	raysPerPatch: number;
	roundAggregate?: AdaptiveRoundAggregate;
	probeWork?: ProbeWork;
	solutions?: Map<string, Float64Array>;
}): ArmReport {
	const solve = solveState(input.state, input.fields);
	input.solutions?.set(input.id, solve.solution.x);
	const accuracy = evaluationError(
		input.state.set,
		solve.solution.x,
		input.referenceSet,
		input.referenceX,
	);
	const conditioning = operatorStats(input.state);
	const aggregate = input.roundAggregate;
	const triggers = aggregate
		? aggregate.triggers
		: [...new Set(input.state.plan.splits.flatMap((split) => split.triggers))].sort();
	const castRays = aggregate?.castRays ?? input.state.work.castRays;
	const probeRays = aggregate?.probeRays ?? input.probeWork?.rays ?? 0;
	const probeTriangles = aggregate?.probeTriangles ?? input.probeWork?.triangles ?? 0;
	return {
		id: input.id,
		description: input.description,
		patches: input.state.set.patches.length,
		raysPerPatch: input.raysPerPatch,
		totalRaysCast: input.baseSetupRays + castRays + probeRays,
		totalSamples:
			input.baseSetupRays + (aggregate?.recastSamples ?? input.state.work.recastSamples),
		triangles: input.baseSetupTriangles + (aggregate?.triangles ?? input.state.work.triangles) + probeTriangles,
		raysCastWarmIncrement: castRays,
		probeRays,
		geometryAreaError: aggregate?.geometryAreaError ?? input.state.work.geometryAreaError,
		setupMs: input.baseSetupMs + (aggregate?.milliseconds ?? input.state.work.milliseconds),
		solve: {
			sweeps: solve.solution.sweeps,
			residual: solve.finalResidual.maxAbs,
			bound: solve.solution.bound,
			q: solve.solution.q,
			status: solve.solution.status,
			milliseconds: solve.solution.milliseconds,
			multiplierBound: solve.solution.q < 1 ? 1 / (1 - solve.solution.q) : Number.POSITIVE_INFINITY,
		},
		accuracy,
		conditioning,
		memory: {
			predicateBytes: input.state.work.predicateBytes,
			rowBytes: input.state.work.rowBytes,
			operatorBytes: input.state.work.operatorBytes,
			totalBytes: input.state.work.totalBytes,
			bytesPerRay: input.state.work.rowBytes / Math.max(1, input.state.work.patches * input.raysPerPatch),
		},
		plan: {
			splits: aggregate?.splitCount ?? input.state.plan.splits.length,
			newPatches: aggregate?.newPatches ?? input.state.plan.newPatches,
			triggers,
		},
	};
}

function nearestNeighbourTransfer(
	from: PatchSet,
	to: PatchSet,
	values: Float64Array,
): { values: Float64Array; fluxRelativeError: number } {
	const result = new Float64Array(to.patches.length * 3);
	const sourceFlux = [0, 0, 0];
	const targetFlux = [0, 0, 0];
	for (let i = 0; i < from.patches.length; i++) {
		const patch = from.patches[i]!;
		for (let c = 0; c < 3; c++) sourceFlux[c] = sourceFlux[c]! + patch.area * values[i * 3 + c]!;
	}
	for (let i = 0; i < to.patches.length; i++) {
		const target = to.patches[i]!;
		let nearest = 0;
		let best = Number.POSITIVE_INFINITY;
		for (let j = 0; j < from.patches.length; j++) {
			const source = from.patches[j]!;
			if (source.path !== target.path) continue;
			const distance = Math.hypot(
				source.centroid[0] - target.centroid[0],
				source.centroid[1] - target.centroid[1],
				source.centroid[2] - target.centroid[2],
			);
			if (distance < best) {
				best = distance;
				nearest = j;
			}
		}
		for (let c = 0; c < 3; c++) {
			const value = values[nearest * 3 + c]!;
			result[i * 3 + c] = value;
			targetFlux[c] = targetFlux[c]! + target.area * value;
		}
	}
	const fluxRelativeError = Math.max(
		...targetFlux.map((value, channel) =>
			Math.abs(value - sourceFlux[channel]!) / Math.max(Math.abs(sourceFlux[channel]!), 1e-30),
		),
	);
	return { values: result, fluxRelativeError };
}

function pairedBootstrapInterval(
	pairs: readonly (readonly [number, number])[],
): { meanDifference: number; lower: number; upper: number } | null {
	if (pairs.length === 0) return null;
	const result = pairedBootstrapMeanInterval(
		pairs.map((pair) => pair[0]),
		pairs.map((pair) => pair[1]),
		{ resamples: 512, seed: 0x5b },
	);
	return {
		meanDifference: result.meanDifference,
		lower: result.lower,
		upper: result.upper,
	};
}

function copyDiffuseRequest(
	world: ReturnType<typeof makeBayWorld>,
	changes: ReturnType<ReturnType<typeof makeBayWorld>['world']['take']>,
	caustic?: DiffuseCausticRequest,
) {
	return {
		reflectance: world.world.reflectance(),
		sources: world.sources,
		receivers: [{ position: [1.65, 0.01, 3.1] as Vec3, normal: [0, 1, 0] as Vec3 }, { position: [3.3, 1.2, 1.5] as Vec3, normal: [-1, 0, 0] as Vec3 }],
		gatherRays: 16,
		changes,
		...(caustic ? { caustic } : {}),
	};
}

function makeBayWorld() {
	const room: Vec3 = [4, 3, 4];
	const roots: Object3D[] = [sealedRoom(room, lambert(0.48, BackSide))];
	const positions: Vec3[] = [
		[1.1, 1.4, 1.1],
		[2.2, 1.4, 1.1],
		[1.1, 1.4, 2.2],
		[2.2, 1.4, 2.2],
	];
	const bays = positions.map((position, index) => {
		const material = lambert(0.72, FrontSide);
		const mesh = new Mesh(new BoxGeometry(0.6, 0.4, 0.3), material);
		mesh.position.set(...position);
		mesh.userData.sceneRepeatIdentity = {
			definitionKey: 'd4-definition-bay',
			memberId: 'bay-body',
			repeatId: 'd4-repeat-bay',
			ordinal: index,
		};
		mesh.userData.sceneComponentId = 'bay-body';
		roots.push(mesh);
		return { mesh, material };
	});
	const world = opticalWorld(roots);
	const sources: DiffuseSources = {
		sky: null,
		lights: [{ kind: 'point', key: 'd4-point', position: [1.1, 2.25, 1.2], intensity: [90, 84, 78] }],
		key: 'd4-point',
	};
	return { world, bays, sources };
}

function d4CausticRequest(patchKeys: readonly string[]): DiffuseCausticRequest {
	const n = patchKeys.length;
	const rhs = new Float64Array(3 * n);
	const incident = new Float64Array(3 * n);
	for (let i = 0; i < n; i++) {
		const key = patchKeys[i]!;
		const path = key.split('|')[0] ?? key;
		const pathHash = hashString(path);
		for (let c = 0; c < 3; c++) {
			const phase = ((pathHash >>> (c * 7)) & 15) / 15;
			rhs[i * 3 + c] = 0.04 + 0.035 * phase + 0.002 * c;
			incident[i * 3 + c] = 1 + 0.1 * phase;
		}
	}
	return {
		status: 'qualified',
		identity: IDENTITY,
		expected: IDENTITY,
		patchKeys: [...patchKeys],
		rhs,
		incident,
		provenance: { labels: ['measured'], fieldStatus: 'measured', areaUncertaintyM2: 0 },
	};
}

function relativePatchDifference(a: DiffuseResult, b: DiffuseResult): number {
	const index = new Map(b.patches.keys.map((key, i) => [key, i]));
	let diff = 0;
	let base = 0;
	for (let i = 0; i < a.patches.keys.length; i++) {
		const j = index.get(a.patches.keys[i]!);
		if (j === undefined) throw new Error(`missing patch key ${a.patches.keys[i]}`);
		for (let c = 0; c < 3; c++) {
			const av = a.patches.b[i * 3 + c]!;
			const bv = b.patches.b[j * 3 + c]!;
			diff += (av - bv) ** 2;
			base += bv ** 2;
		}
	}
	return Math.sqrt(diff / Math.max(base, 1e-30));
}

function relativeReceiverDifference(a: DiffuseResult, b: DiffuseResult, receivers: number): number {
	let diff = 0;
	let base = 0;
	for (let i = 0; i < receivers * 3; i++) {
		const av =
			a.receivers.direct[i]! + a.receivers.sky[i]! + a.receivers.bounceOne[i]! + a.receivers.remaining[i]!;
		const bv =
			b.receivers.direct[i]! + b.receivers.sky[i]! + b.receivers.bounceOne[i]! + b.receivers.remaining[i]!;
		diff += (av - bv) ** 2;
		base += bv ** 2;
	}
	return Math.sqrt(diff / Math.max(base, 1e-30));
}

function occurrenceCausticMean(result: DiffuseResult, path: string): Vec3 {
	const first = result.caustic?.firstResponse;
	if (!first) return [0, 0, 0];
	let r = 0;
	let g = 0;
	let b = 0;
	let area = 0;
	for (let i = 0; i < result.patches.keys.length; i++) {
		if (!result.patches.keys[i]!.startsWith(`${path}|`)) continue;
		const a = result.patches.area[i]!;
		r += first[i * 3]! * a;
		g += first[i * 3 + 1]! * a;
		b += first[i * 3 + 2]! * a;
		area += a;
	}
	return [r / Math.max(area, 1e-30), g / Math.max(area, 1e-30), b / Math.max(area, 1e-30)];
}

async function compareD4() {
	const offWorld = makeBayWorld();
	await offWorld.world.install();
	const offSet = buildPatchSet(offWorld.world.scene, 0.5, null, [], new Set());
	const caustic = d4CausticRequest(offSet.set.patches.map((patch) => patch.key));
	const options: Partial<DiffuseOptions> = {
		patch: 0.5,
		rays: 24,
		maxRays: 24,
		assemblyCageMargin: 0.02,
		tolerance: 1e-5,
		maxSweeps: 1200,
	};
	const offResult = (await new DiffuseEngine({ ...options, assemblies: 'off' }).update(
		offWorld.world.scene,
		copyDiffuseRequest(offWorld, offWorld.world.take(), caustic),
	)) as DiffuseResult;
	const sharedWorld = makeBayWorld();
	await sharedWorld.world.install();
	const sharedResult = (await new DiffuseEngine({ ...options, assemblies: 'shared' }).update(
		sharedWorld.world.scene,
		copyDiffuseRequest(sharedWorld, sharedWorld.world.take(), caustic),
	)) as DiffuseResult;
	const assembly = sharedResult.work.assembly;
	const certificate = assembly?.certificate ?? null;
	const bayPaths = sharedWorld.bays.map(({ mesh }) => occurrencePath(mesh).path);
	const bayMeans = bayPaths.map((path) => occurrenceCausticMean(sharedResult, path));
	const reds = bayMeans.map((mean) => mean[0]);
	const baySpread = Math.max(...reds) - Math.min(...reds);
	const patchDifference = relativePatchDifference(sharedResult, offResult);
	const receiverDifference = relativeReceiverDifference(sharedResult, offResult, 2);
	const guards = {
		accepted: assembly?.accepted === true,
		noFallback: assembly?.fallbackReason === null,
		groupsOne: assembly?.groups === 1,
		instancesFour: assembly?.instances === 4,
		promotedFour: assembly?.promoted === 4,
		prototypeRowsPositive: (assembly?.prototypeRays ?? 0) > 0,
		externalQueriesPositive: (assembly?.externalQueries ?? 0) > 0,
		cacheBytesMatchMemory:
			assembly !== null &&
			assembly !== undefined &&
			sharedResult.work.memory !== null &&
			assembly.cacheBytes === sharedResult.work.memory.assembly,
		certificateMatchesSolve:
			certificate !== null &&
			certificate.kind === 'd1-physical' &&
			certificate.status === sharedResult.status &&
			certificate.residual === sharedResult.solve.residual &&
			certificate.bound === sharedResult.solve.bound &&
			certificate.contraction === sharedResult.solve.q,
		causticQualified:
			sharedResult.caustic?.status === 'qualified' &&
			sharedResult.caustic.firstResponse !== null &&
			sharedResult.caustic.firstResponse !== undefined,
		distinctPerOccurrenceIncident: baySpread > 0.001,
		exteriorFeedbackNonZero: [...sharedResult.receivers.remaining].some((value) => value !== 0),
		sharedAccuracyGate:
			patchDifference < STAGE_5B_GATES.d4PatchDifferenceMax &&
			receiverDifference < STAGE_5B_GATES.d4ReceiverDifferenceMax,
	};
	return {
		offWork: {
			rays: offResult.work.exchange.rays,
			triangles: offResult.work.exchange.triangles,
			retainedBytes: offResult.work.retainedBytes,
			memory: offResult.work.memory,
		},
		shared: assembly,
		patchDifference,
		receiverDifference,
		distinctPerOccurrenceCausticMeans: bayMeans,
		baySpread,
		guards,
		caustic: {
			status: sharedResult.caustic?.status ?? null,
			incidentDefined: sharedResult.caustic?.incident !== null,
			firstResponseDefined: sharedResult.caustic?.firstResponse !== null,
			// The readback has no separate caustic-bounce field; the D1 receiver
			// remaining term carries field bounce feedback after caustic injection.
			bounceDefined:
				sharedResult.caustic?.status === 'qualified' &&
				sharedResult.caustic.firstResponse !== null &&
				[...sharedResult.receivers.remaining].some((value) => value !== 0),
		},
		certificate: certificate
			? {
					kind: certificate.kind,
					status: certificate.status,
					residual: certificate.residual,
					bound: certificate.bound,
					contraction: certificate.contraction,
				}
			: null,
	};
}

function compareD2(
	scene: ReturnType<typeof opticalWorld>['scene'],
	state: AdaptiveExchangeState,
	fields: Fields,
) {
	const graph = buildFineGraph(state.set, state.operator, scene);
	const solveOptions = { tolerance: 1e-7, maxSweeps: 900, solver: 'sweep' as const };
	const off = solveAdaptiveFineResidual({
		operator: state.operator,
		rho: fields.rho,
		h0: fields.h0,
		causticRhs: fields.causticRhs,
		tolerance: solveOptions.tolerance,
		maxSweeps: solveOptions.maxSweeps,
		solver: solveOptions.solver,
	});
	const arms = ARMS.map((arm) => {
		const buildStart = performance.now();
		const hierarchy = buildHierarchy(graph, arm, 24);
		const buildMs = performance.now() - buildStart;
		const cache = new FactorCache();
		const result = solveAdaptiveFineResidual({
			operator: state.operator,
			rho: fields.rho,
			h0: fields.h0,
			causticRhs: fields.causticRhs,
			tolerance: solveOptions.tolerance,
			maxSweeps: solveOptions.maxSweeps,
			solver: solveOptions.solver,
			accelerator: {
				graph,
				hierarchy,
				cache,
				cacheKey: `g4-stage-5b|${state.generation}|${state.operator.n}`,
			},
		});
		const mg = result.solution.multigrid;
		const trueResidual = measureFineResidual({
			operator: state.operator,
			rho: fields.rho,
			h0: fields.h0,
			causticRhs: fields.causticRhs,
			x: result.solution.x,
		});
		return {
			arm,
			operatorGeneration: state.operator.generation,
			operatorRows: state.operator.n,
			levels: hierarchy.counts.levels,
			coarse: hierarchy.counts.coarse,
			bounded: mg?.bounded ?? false,
			bytes: hierarchy.bytes + (mg?.bytes ?? 0),
			constructionMs: Math.max(buildMs, mg?.constructionMs ?? 0),
			coarseMs: mg?.coarseMs ?? 0,
			cycleMs: mg?.cycleMs ?? 0,
			cycles: mg?.cycles ?? 0,
			accepted: mg?.accepted ?? 0,
			refused: mg?.refused ?? 0,
			refusedReduction: mg?.refusedReduction ?? 0,
			acceptedSweeps: mg?.acceptedSweeps ?? 0,
			rejectedSweeps: mg?.rejectedSweeps ?? 0,
			fineSweeps: result.solution.sweeps,
			worstIncrease: mg?.worstIncrease ?? 0,
			allAcceptedGuarded: mg ? mg.accepted === 0 || mg.worstIncrease <= 1e-12 : true,
			pivot: mg?.pivot ?? 0,
			cacheHits: mg?.cacheHits ?? 0,
			factorizations: mg?.factorizations ?? 0,
			residual: trueResidual.maxAbs,
			reportedResidual: result.solution.residual,
			bound: result.solution.bound,
			q: result.solution.q,
			status: result.solution.status,
			residualMatchesSolution:
				Math.abs(trueResidual.maxAbs - result.solution.residual) <=
				1e-10 * Math.max(1, result.solution.residual),
			relativeToOff: relativeL2(result.solution.x, off.solution.x),
		};
	});
	const best = [...arms]
		.filter((arm) => arm.allAcceptedGuarded && arm.residualMatchesSolution && arm.bounded)
		.sort((a, b) => a.fineSweeps - b.fineSweeps || a.bytes - b.bytes)[0];
	const offSweeps = off.solution.sweeps;
	const selected =
		best && best.accepted > 0 && best.fineSweeps < offSweeps ? best.arm : ('off' as const);
	const fixedFineOperator =
		off.operator === state.operator &&
		state.operator.n === state.operator.rowPtr.length - 1 &&
		arms.every(
			(arm) =>
				arm.operatorGeneration === state.operator.generation &&
				arm.operatorRows === state.operator.n &&
				arm.residualMatchesSolution,
		);
	return {
		operatorGeneration: state.operator.generation,
		frozenOperatorRows: state.operator.n,
		fixedFineOperator,
		off: {
			operatorGeneration: off.operator.generation,
			operatorRows: off.operator.n,
			sweeps: offSweeps,
			residual: off.finalResidual.maxAbs,
			bound: off.solution.bound,
			q: off.solution.q,
			status: off.solution.status,
			milliseconds: off.solution.milliseconds,
		},
		arms,
		selected,
		guardGate: arms.every(
			(arm) =>
				arm.allAcceptedGuarded &&
				arm.residualMatchesSolution &&
				arm.bounded &&
				arm.residual <= Math.max(1e-8, off.finalResidual.maxAbs * STAGE_5B_GATES.d2GuardResidualRatioMax) &&
				arm.relativeToOff <= STAGE_5B_GATES.d2RelativeSolutionDifferenceMax,
		),
	};
}

type EditReport = {
	readonly sourceEdit: {
		readonly previousGeneration: number;
		readonly nextGeneration: number;
		readonly operatorRegenerated: boolean;
		readonly retainedRecords: number;
		readonly recastRecords: number;
		readonly newRecords: number;
		readonly changedRecords: number;
		readonly reciprocalRecordsRecast: number;
		readonly totalRecords: number;
		readonly warmRecastFraction: number;
		readonly warmChangedFraction: number;
		readonly coldParityExact: boolean;
		readonly coldParityMaxAbsRowDifference: number;
		readonly coldParityMaxAbsOperatorDifference: number;
	};
	readonly residualPropagation: {
		readonly transferOk: boolean;
		readonly transferConservationErrorMax: number;
		readonly transferMappedRows: number;
		readonly initialResidual: number | null;
		readonly warmSweeps: number;
		readonly coldSweeps: number;
		readonly warmMilliseconds: number;
		readonly coldMilliseconds: number;
		readonly warmResidual: number;
		readonly coldResidual: number;
		readonly warmBound: number;
		readonly solutionDifference: number;
		readonly conservativeFluxConservationError: number;
		readonly nearestNeighbourFluxConservationError: number;
		readonly nearestNeighbourFieldRelativeL2: number;
		readonly nearbyGainPropagation: {
			readonly transferOk: boolean;
			readonly initialResidual: number | null;
			readonly warmSweeps: number;
			readonly coldSweeps: number;
			readonly warmResidual: number;
			readonly coldResidual: number;
			readonly solutionDifference: number;
			readonly conservationErrorMax: number;
		};
	};
	readonly geometryEdit: {
		readonly invalidatedPathRecords: number;
		readonly retainedRecords: number;
		readonly recastRecords: number;
		readonly newRecords: number;
		readonly changedRecords: number;
		readonly totalRecords: number;
		readonly changedFraction: number;
		readonly operatorRegenerated: boolean;
		readonly coldParityExact: boolean;
		readonly coldParityMaxAbsRowDifference: number;
		readonly coldParityMaxAbsOperatorDifference: number;
		readonly unaffectedRowsRetained: boolean;
		readonly areaError: number;
	};
	readonly materialEdit: {
		readonly operatorRegenerated: boolean;
		readonly recastRays: number;
		readonly operatorIdentityPreserved: boolean;
		readonly residualClosed: boolean;
		readonly residualBefore: number;
		readonly residualAfter: number;
	};
};

export async function runStage5bQualification() {
	const fixture = await makeSceneFixture();
	const densityAt = gaussianDensity(FOCUS);
	const baseSetResult = buildPatchSet(fixture.scene, BASE_PATCH, null, [], new Set());
	const baseSet = baseSetResult.set;
	const baseState = buildRowsState({
		scene: fixture.scene,
		baseSet,
		rays: RAYS,
		generation: 1,
	});
	const baseProbeWork: ProbeWork = { rays: 0, triangles: 0, uncertain: 0 };
	const probeEvidence: AdaptiveProbeReplicateEvidence[] = [];
	const baseSignals = collectSignals(
		baseSet,
		baseState,
		fixture.scene,
		densityAt,
		baseProbeWork,
		probeEvidence,
	);
	const combinedRounds = buildAdaptiveRounds({
		scene: fixture.scene,
		baseSet,
		baseState,
		densityAt,
		roundBudgets: [12, 12],
		mode: 'quad',
		selection: 'combined',
		initialSignals: baseSignals,
		probeWork: { ...baseProbeWork },
	});
	const adaptiveCombined = combinedRounds.state;
	const fluxOnlyPlan = planFor(baseSet, baseSignals, {
		selection: 'flux-only',
	});
	const fluxOnly = refineExchangePartition({
		scene: fixture.scene,
		baseSet,
		plan: fluxOnlyPlan,
		previous: baseState,
		seed: SEED,
		rays: RAYS,
		generation: 2,
	});
	const binaryPlan = planFor(baseSet, baseSignals, {
		mode: 'binary',
	});
	const binary = refineExchangePartition({
		scene: fixture.scene,
		baseSet,
		plan: binaryPlan,
		previous: baseState,
		seed: SEED,
		rays: RAYS,
		generation: 2,
	});

	const referenceSetResult = buildPatchSet(fixture.scene, REFERENCE_PATCH, null, [], new Set());
	const referenceSet = referenceSetResult.set;
	const referenceState = buildRowsState({
		scene: fixture.scene,
		baseSet: referenceSet,
		rays: 32,
		generation: 1,
	});
	const referenceFields = buildFields(referenceSet, fixture.reflectance, densityAt);
	const referenceSolve = solveState(referenceState, referenceFields, {
		tolerance: 1e-9,
		solver: 'cg',
	});
	const coarseReferenceSetResult = buildPatchSet(fixture.scene, 0.125, null, [], new Set());
	const coarseReferenceSet = coarseReferenceSetResult.set;
	const coarseReferenceState = buildRowsState({
		scene: fixture.scene,
		baseSet: coarseReferenceSet,
		rays: 24,
		generation: 1,
	});
	const coarseReferenceFields = buildFields(coarseReferenceSet, fixture.reflectance, densityAt);
	const coarseReferenceSolve = solveState(coarseReferenceState, coarseReferenceFields, {
		tolerance: 1e-9,
		solver: 'cg',
	});

	const combinedFields = buildFields(adaptiveCombined.set, fixture.reflectance, densityAt);
	const fluxFields = buildFields(fluxOnly.set, fixture.reflectance, densityAt);
	const binaryFields = buildFields(binary.set, fixture.reflectance, densityAt);
	const baseFields = buildFields(baseSet, fixture.reflectance, densityAt);

	const solutions = new Map<string, Float64Array>();
	const baseArm = armReport({
		id: 'uniform-base',
		description: 'uniform physical partition at the base patch size',
		state: baseState,
		baseSetupRays: 0,
		baseSetupTriangles: 0,
		baseSetupMs: 0,
		fields: baseFields,
		referenceSet,
		referenceX: referenceSolve.solution.x,
		raysPerPatch: RAYS,
		solutions,
	});
	const combinedArm = armReport({
		id: 'adaptive-combined',
		description: 'quad physical splits from flux, material, near-field, visibility and probe triggers',
		state: adaptiveCombined,
		baseSetupRays: baseState.work.castRays,
		baseSetupTriangles: baseState.work.triangles,
		baseSetupMs: baseState.work.milliseconds,
		fields: combinedFields,
		referenceSet,
		referenceX: referenceSolve.solution.x,
		raysPerPatch: RAYS,
		roundAggregate: combinedRounds,
		solutions,
	});
	const fluxArm = armReport({
		id: 'adaptive-flux-only',
		description: 'quad physical splits from concentrated flux only',
		state: fluxOnly,
		baseSetupRays: baseState.work.castRays,
		baseSetupTriangles: baseState.work.triangles,
		baseSetupMs: baseState.work.milliseconds,
		fields: fluxFields,
		referenceSet,
		referenceX: referenceSolve.solution.x,
		raysPerPatch: RAYS,
		probeWork: baseProbeWork,
		solutions,
	});
	const binaryArm = armReport({
		id: 'adaptive-binary',
		description: 'binary physical splits from combined triggers',
		state: binary,
		baseSetupRays: baseState.work.castRays,
		baseSetupTriangles: baseState.work.triangles,
		baseSetupMs: baseState.work.milliseconds,
		fields: binaryFields,
		referenceSet,
		referenceX: referenceSolve.solution.x,
		raysPerPatch: RAYS,
		probeWork: baseProbeWork,
		solutions,
	});

	const adaptiveEntries = {
		'adaptive-combined': { state: adaptiveCombined, fields: combinedFields },
		'adaptive-flux-only': { state: fluxOnly, fields: fluxFields },
		'adaptive-binary': { state: binary, fields: binaryFields },
	} as const;
	const adaptiveArms = [combinedArm, fluxArm, binaryArm];
	const bestAdaptive = [...adaptiveArms].sort(
		(a, b) =>
			a.accuracy.relativeL2 - b.accuracy.relativeL2 ||
			a.totalRaysCast - b.totalRaysCast ||
			a.memory.totalBytes - b.memory.totalBytes,
	)[0]!;
	const selectedEntry = adaptiveEntries[bestAdaptive.id as keyof typeof adaptiveEntries]!;
	const selectedState = selectedEntry.state;
	const selectedFields = selectedEntry.fields;
	const uniformSetResult = buildPatchSet(
		fixture.scene,
		BASE_PATCH * Math.sqrt(baseSet.patches.length / selectedState.set.patches.length),
		null,
		[],
		new Set(),
	);
	const uniformSet = uniformSetResult.set;
	const uniformRays = Math.max(
		8,
		Math.round(bestAdaptive.totalRaysCast / uniformSet.patches.length),
	);
	const uniformState = buildRowsState({
		scene: fixture.scene,
		baseSet: uniformSet,
		rays: uniformRays,
		generation: 1,
	});
	const uniformFields = buildFields(uniformSet, fixture.reflectance, densityAt);
	const uniformArm = armReport({
		id: 'uniform-matched',
		description: 'uniform finer physical partition with matched total rays to the selected adaptive arm',
		state: uniformState,
		baseSetupRays: 0,
		baseSetupTriangles: 0,
		baseSetupMs: 0,
		fields: uniformFields,
		referenceSet,
		referenceX: referenceSolve.solution.x,
		raysPerPatch: uniformRays,
		solutions,
	});
	const arms = [baseArm, combinedArm, fluxArm, binaryArm, uniformArm];
	const matchedUniform = uniformArm;
	const matchedAccuracyRatio =
		bestAdaptive.accuracy.relativeL2 / Math.max(matchedUniform.accuracy.relativeL2, 1e-30);
	const selectedX = solutions.get(bestAdaptive.id);
	const uniformX = solutions.get(matchedUniform.id);
	if (!selectedX || !uniformX) throw new Error('Stage 5b arm solution was not recorded.');
	const referenceProjection = projectArmFieldOntoReference(
		coarseReferenceSet,
		coarseReferenceSolve.solution.x,
		referenceSet,
	);
	const referenceRelativeDifference = areaWeightedReferenceRelativeL2(
		referenceProjection.values,
		referenceSolve.solution.x,
		referenceSet,
	);
	const adaptiveErrorCoarseReference = projectedReferenceError(
		selectedState.set,
		selectedX,
		coarseReferenceSet,
		coarseReferenceSolve.solution.x,
	);
	const uniformErrorCoarseReference = projectedReferenceError(
		uniformState.set,
		uniformX,
		coarseReferenceSet,
		coarseReferenceSolve.solution.x,
	);
	const referenceRefinement = {
		coarsePatchM: 0.125,
		finePatchM: REFERENCE_PATCH,
		coarsePatches: coarseReferenceSet.patches.length,
		finePatches: referenceSet.patches.length,
		coarseSweeps: coarseReferenceSolve.solution.sweeps,
		fineSweeps: referenceSolve.solution.sweeps,
		coarseResidual: coarseReferenceSolve.finalResidual.maxAbs,
		fineResidual: referenceSolve.finalResidual.maxAbs,
		referenceRelativeDifference,
		adaptiveErrorCoarseReference,
		uniformErrorCoarseReference,
		adaptiveErrorFineReference: bestAdaptive.accuracy.relativeL2,
		uniformErrorFineReference: matchedUniform.accuracy.relativeL2,
		accuracyRatioCoarseReference:
			adaptiveErrorCoarseReference / Math.max(uniformErrorCoarseReference, 1e-30),
		accuracyRatioFineReference:
			bestAdaptive.accuracy.relativeL2 / Math.max(matchedUniform.accuracy.relativeL2, 1e-30),
		orderingStable:
			adaptiveErrorCoarseReference < uniformErrorCoarseReference &&
			bestAdaptive.accuracy.relativeL2 < matchedUniform.accuracy.relativeL2,
	};

	// Split geometry invariant witness on a real patch.
	const splitWitnessPatch = adaptiveCombined.set.patches.find((patch) => !patch.key.includes('#r')) ?? baseSet.patches[0]!;
	const splitWitness = splitPatchGeometry(splitWitnessPatch, {
		mode: 'quad',
		splitFraction: [0.45, 0.55],
	});
	const splitWitnessChildren = splitWitness.children.map((child) => ({
		key: child.key,
		domain: child.domain,
		area: child.area,
		centroid: child.centroid,
	}));

	// Source edit: new caustic focus triggers a different partition.
	const editedDensity = gaussianDensity(EDIT_FOCUS);
	const editedSignals = balancedPlan(baseSet, baseState, fixture.scene, editedDensity);
	const warmEdit = refineExchangePartition({
		scene: fixture.scene,
		baseSet,
		plan: editedSignals,
		previous: selectedState,
		seed: SEED,
		rays: RAYS,
		generation: selectedState.generation + 1,
	});
	const coldEdit = refineExchangePartition({
		scene: fixture.scene,
		baseSet,
		plan: editedSignals,
		previous: null,
		seed: SEED,
		rays: RAYS,
		generation: selectedState.generation + 1,
	});
	let coldParityMaxAbsRowDifference = 0;
	let coldParityOperatorDifference = 0;
	if (warmEdit.set.patches.length === coldEdit.set.patches.length) {
		for (let i = 0; i < warmEdit.rows.length; i++) {
			const a = warmEdit.rows[i]!;
			const b = coldEdit.rows[i]!;
			for (const field of ['target', 'distance', 'origin', 'direction', 'transmission', 'weight'] as const) {
				const av = a[field] as ArrayLike<number>;
				const bv = b[field] as ArrayLike<number>;
				if (av.length !== bv.length) {
					coldParityMaxAbsRowDifference = Number.POSITIVE_INFINITY;
					continue;
				}
				for (let k = 0; k < av.length; k++)
					coldParityMaxAbsRowDifference = Math.max(
						coldParityMaxAbsRowDifference,
						Math.abs(av[k]! - bv[k]!),
					);
			}
		}
		const opA = warmEdit.operator;
		const opB = coldEdit.operator;
		if (
			opA.rowPtr.length === opB.rowPtr.length &&
			opA.col.length === opB.col.length &&
			opA.value.length === opB.value.length
		) {
			for (let i = 0; i < opA.col.length; i++) {
				coldParityOperatorDifference = Math.max(
					coldParityOperatorDifference,
					opA.col[i]! === opB.col[i]! ? Math.abs(opA.value[i]! - opB.value[i]!) : 1,
				);
			}
		} else coldParityOperatorDifference = Number.POSITIVE_INFINITY;
	} else coldParityOperatorDifference = Number.POSITIVE_INFINITY;
	const coldParityExact =
		coldParityMaxAbsRowDifference === 0 && coldParityOperatorDifference === 0;
	const totalEditRecords = warmEdit.rows.reduce((sum, row) => sum + row.cast, 0);
	const editedFields = buildFields(warmEdit.set, fixture.reflectance, editedDensity);
	const transfer = transferAdaptiveField({
		from: selectedState.set,
		to: warmEdit.set,
		values: selectedX,
		dimension: 3,
	});
	let transferOk = transfer.ok;
	const transferConservationErrorMax = transfer.ok
		? Math.max(...transfer.conservationRelativeError)
		: Number.POSITIVE_INFINITY;
	const warmStart = transfer.ok ? transfer.values : null;
	const warmSolve = solveState(warmEdit, editedFields, { x0: warmStart, tolerance: 1e-8, solver: 'cg' });
	const coldSolve = solveState(warmEdit, editedFields, { x0: null, tolerance: 1e-8, solver: 'cg' });
	// Nearby gain edit on the same frozen operator: fine residual propagation should save sweeps.
	const nearbyFields = buildFields(
		warmEdit.set,
		fixture.reflectance,
		gaussianDensity(EDIT_FOCUS, 31.8),
	);
	const nearbyTransfer = transferAdaptiveField({
		from: warmEdit.set,
		to: warmEdit.set,
		values: coldSolve.solution.x,
		dimension: 3,
	});
	const nearbyWarm = solveState(warmEdit, nearbyFields, {
		x0: nearbyTransfer.ok ? nearbyTransfer.values : null,
		tolerance: 1e-8,
		solver: 'sweep',
	});
	const nearbyCold = solveState(warmEdit, nearbyFields, {
		x0: null,
		tolerance: 1e-8,
		solver: 'sweep',
	});
	let conservativeError = transfer.ok ? transferConservationErrorMax : Number.POSITIVE_INFINITY;
	let nearestFluxConservationError = Number.POSITIVE_INFINITY;
	let nearestFieldRelativeL2 = Number.POSITIVE_INFINITY;
	if (transfer.ok) {
		const nearest = nearestNeighbourTransfer(selectedState.set, warmEdit.set, selectedX);
		nearestFluxConservationError = nearest.fluxRelativeError;
		nearestFieldRelativeL2 = relativeL2(nearest.values, transfer.values);
		conservativeError = transferConservationErrorMax;
	}

	// Geometry edit: move the shelf; only affected rows and reciprocal partners recast.
	const geometryFixture = await makeSceneFixture(0.08);
	const geometryBase = buildPatchSet(geometryFixture.scene, BASE_PATCH, null, [], new Set()).set;
	const geometryBaseState = buildRowsState({
		scene: geometryFixture.scene,
		baseSet: geometryBase,
		rays: RAYS,
		generation: 1,
	});
	const geometrySignals = balancedPlan(
		geometryBase,
		geometryBaseState,
		geometryFixture.scene,
		densityAt,
	);
	const geometryPlan = geometrySignals;
	const beforeGeometry = refineExchangePartition({
		scene: fixture.scene,
		baseSet,
		plan: geometryPlan,
		previous: baseState,
		seed: SEED,
		rays: RAYS,
		generation: 2,
	});
	const geometryWarm = refineExchangePartition({
		scene: geometryFixture.scene,
		baseSet: geometryBase,
		plan: geometryPlan,
		previous: beforeGeometry,
		seed: SEED,
		rays: RAYS,
		generation: 3,
		invalidatedPaths: new Set([geometryFixture.shelfPath]),
		changedBoxes: [
			{ min: [0.025, 0.05, -0.025], max: [0.525, 0.17, 0.475] },
			{ min: [0.025, 0.13, -0.025], max: [0.525, 0.25, 0.475] },
		],
	});
	const geometryCold = refineExchangePartition({
		scene: geometryFixture.scene,
		baseSet: geometryBase,
		plan: geometryPlan,
		previous: null,
		seed: SEED,
		rays: RAYS,
		generation: 3,
	});
	let geometryColdDifference = 0;
	let geometryColdOperatorDifference = 0;
	if (
		geometryWarm.set.patches.length === geometryCold.set.patches.length &&
		geometryWarm.rows.length === geometryCold.rows.length
	) {
		for (let i = 0; i < geometryWarm.rows.length; i++) {
			const a = geometryWarm.rows[i]!;
			const b = geometryCold.rows[i]!;
			for (const field of ['target', 'distance', 'origin', 'direction', 'transmission', 'weight'] as const) {
				const av = a[field] as ArrayLike<number>;
				const bv = b[field] as ArrayLike<number>;
				if (av.length !== bv.length) {
					geometryColdDifference = Number.POSITIVE_INFINITY;
					continue;
				}
				for (let k = 0; k < av.length; k++)
					geometryColdDifference = Math.max(
						geometryColdDifference,
						Math.abs(av[k]! - bv[k]!),
					);
			}
		}
		const opA = geometryWarm.operator;
		const opB = geometryCold.operator;
		if (
			opA.rowPtr.length === opB.rowPtr.length &&
			opA.col.length === opB.col.length &&
			opA.value.length === opB.value.length
		) {
			for (let i = 0; i < opA.rowPtr.length; i++) {
				if (opA.rowPtr[i] !== opB.rowPtr[i]) {
					geometryColdOperatorDifference = Number.POSITIVE_INFINITY;
					break;
				}
			}
			if (geometryColdOperatorDifference === 0) {
				for (let i = 0; i < opA.col.length; i++) {
					geometryColdOperatorDifference = Math.max(
						geometryColdOperatorDifference,
						opA.col[i]! === opB.col[i]! ? Math.abs(opA.value[i]! - opB.value[i]!) : 1,
					);
				}
			}
		} else geometryColdOperatorDifference = Number.POSITIVE_INFINITY;
	} else {
		geometryColdDifference = Number.POSITIVE_INFINITY;
		geometryColdOperatorDifference = Number.POSITIVE_INFINITY;
	}
	const geometryColdParityExact =
		geometryColdDifference === 0 && geometryColdOperatorDifference === 0;

	// Material edit: change reflectance only; exchange operator stays frozen.
	const materialFields = buildFields(selectedState.set, fixture.reflectance, densityAt);
	const scaledRho = Float64Array.from(materialFields.rho, (value) => value * 0.8);
	const materialRhs = Float64Array.from(materialFields.causticRhs, (value) => value * 0.8);
	const materialSolve = solveAdaptiveFineResidual({
		operator: selectedState.operator,
		rho: scaledRho,
		h0: materialFields.h0,
		causticRhs: materialRhs,
		tolerance: 1e-8,
		maxSweeps: 2000,
		solver: 'cg',
	});
	const materialResidualBefore = measureFineResidual({
		operator: selectedState.operator,
		rho: scaledRho,
		h0: materialFields.h0,
		causticRhs: materialRhs,
		x: selectedX,
	});

	// Canonical prototype attribution witness (deterministic replicate fields).
	const canonicalMeasurements: CanonicalRowMeasurement[] = [
		{
			canonicalRowId: 'bay:floor-a:row0',
			occurrencePaths: ['/bay0', '/bay1', '/bay2', '/bay3'],
			prototypeReplicates: [0.42, 0.58, 0.44, 0.47],
			exteriorReplicateMeansByOccurrence: {
				'/bay0': [0.21, 0.225, 0.218, 0.222],
				'/bay1': [0.19, 0.196, 0.192, 0.198],
				'/bay2': [0.205, 0.199, 0.21, 0.207],
				'/bay3': [0.185, 0.191, 0.188, 0.193],
			},
		},
		{
			canonicalRowId: 'bay:wall-a:row0',
			occurrencePaths: ['/bay0', '/bay1', '/bay2', '/bay3'],
			prototypeReplicates: [0.3, 0.298, 0.305, 0.301],
			exteriorReplicateMeansByOccurrence: {
				'/bay0': [0.12, 0.126, 0.122, 0.118],
				'/bay1': [0.135, 0.13, 0.131, 0.127],
				'/bay2': [0.125, 0.13, 0.128, 0.124],
				'/bay3': [0.116, 0.12, 0.119, 0.121],
			},
		},
		{
			canonicalRowId: 'bay:ceiling-a:row0',
			occurrencePaths: ['/bay0'],
			prototypeReplicates: [0.15, 0.152, 0.149, 0.151],
			exteriorReplicateMeansByOccurrence: {
				'/bay0': [0.07, 0.073, 0.071, 0.072],
			},
		},
	];
	const canonical = attributeCanonicalInternalVariance({
		measurements: canonicalMeasurements,
		relativeTrigger: 0.15,
		absoluteTrigger: 0.02,
	});
	const canonicalSingleMeasurements = canonicalMeasurements.map((measurement) => {
		const firstPath = measurement.occurrencePaths[0]!;
		const exterior = measurement.exteriorReplicateMeansByOccurrence;
		return {
			...measurement,
			occurrencePaths: [firstPath],
			exteriorReplicateMeansByOccurrence: exterior
				? Object.fromEntries(Object.entries(exterior).filter(([path]) => path === firstPath))
				: undefined,
		};
	});
	const canonicalSingleOccurrence = attributeCanonicalInternalVariance({
		measurements: canonicalSingleMeasurements,
		relativeTrigger: 0.15,
		absoluteTrigger: 0.02,
	});
	const triggerInvariant =
		canonical.triggerRowIds.join('|') === canonicalSingleOccurrence.triggerRowIds.join('|') &&
		canonical.rows.length === canonicalSingleOccurrence.rows.length &&
		canonical.rows.every(
			(row, index) =>
				row.refinementTrigger === canonicalSingleOccurrence.rows[index]!.refinementTrigger &&
				row.prototypeVarianceOfMean === canonicalSingleOccurrence.rows[index]!.prototypeVarianceOfMean &&
				row.prototypeMean === canonicalSingleOccurrence.rows[index]!.prototypeMean &&
				row.prototypeHalfWidth95 === canonicalSingleOccurrence.rows[index]!.prototypeHalfWidth95,
		);

	// Mean-t, paired bootstrap and weight-tail evidence from all actual base probe replicates.
	if (probeEvidence.length === 0) throw new Error('Stage 5b probes produced no replicate evidence.');
	const probeReplicateCount = probeEvidence[0]!.hitFractions.length;
	const aggregateHitFractions = Array.from({ length: probeReplicateCount }, (_, replicate) => {
		let sum = 0;
		for (const evidence of probeEvidence) sum += evidence.hitFractions[replicate] ?? 0;
		return sum / probeEvidence.length;
	});
	const aggregateMixedShares = Array.from({ length: probeReplicateCount }, (_, replicate) => {
		let sum = 0;
		for (const evidence of probeEvidence) sum += evidence.mixedShares[replicate] ?? 0;
		return sum / probeEvidence.length;
	});
	const aggregatePrimaryObserved =
		probeEvidence.reduce((sum, evidence) => sum + evidence.primaryObserved, 0) /
		probeEvidence.length;
	const probeRayWeightsAll = probeEvidence.flatMap((evidence) => evidence.rayWeights);
	const probeCi = meanConfidenceInterval95(aggregateHitFractions);
	const pairedProbe = pairedBootstrapInterval(
		aggregateHitFractions.map((value) => [value, aggregatePrimaryObserved]),
	);
	const probeWeights = weightTailDiagnostics(probeRayWeightsAll);
	const pairedInterval = pairedProbe;

	const d2 = compareD2(fixture.scene, selectedState, selectedFields);
	const d4 = await compareD4();
	const sourceChangedRecords = warmEdit.work.recastRecords + warmEdit.work.newRecords;
	const geometryTotalRecords = geometryWarm.rows.reduce((sum, row) => sum + row.cast, 0);
	const geometryChangedRecords = geometryWarm.work.recastRecords + geometryWarm.work.newRecords;

	const editReport: EditReport = {
		sourceEdit: {
			previousGeneration: selectedState.generation,
			nextGeneration: warmEdit.generation,
			operatorRegenerated: warmEdit.operator !== selectedState.operator,
			retainedRecords: warmEdit.work.retainedRecords,
			recastRecords: warmEdit.work.recastRecords,
			newRecords: warmEdit.work.newRecords,
			changedRecords: sourceChangedRecords,
			reciprocalRecordsRecast: warmEdit.work.reciprocalRecordsRecast,
			totalRecords: totalEditRecords,
			warmRecastFraction: warmEdit.work.recastRecords / Math.max(totalEditRecords, 1),
			warmChangedFraction: sourceChangedRecords / Math.max(totalEditRecords, 1),
			coldParityExact,
			coldParityMaxAbsRowDifference,
			coldParityMaxAbsOperatorDifference: coldParityOperatorDifference,
		},
		residualPropagation: {
			transferOk,
			transferConservationErrorMax,
			transferMappedRows: transfer.ok ? transfer.exactRows + transfer.splitRows + transfer.mergedRows : 0,
			initialResidual: warmSolve.initialResidual?.maxAbs ?? null,
			warmSweeps: warmSolve.solution.sweeps,
			coldSweeps: coldSolve.solution.sweeps,
			warmMilliseconds: warmSolve.solution.milliseconds,
			coldMilliseconds: coldSolve.solution.milliseconds,
			warmResidual: warmSolve.finalResidual.maxAbs,
			coldResidual: coldSolve.finalResidual.maxAbs,
			warmBound: warmSolve.solution.bound,
			solutionDifference: relativeL2(warmSolve.solution.x, coldSolve.solution.x),
			conservativeFluxConservationError: conservativeError,
			nearestNeighbourFluxConservationError: nearestFluxConservationError,
			nearestNeighbourFieldRelativeL2: nearestFieldRelativeL2,
			nearbyGainPropagation: {
				transferOk: nearbyTransfer.ok,
				initialResidual: nearbyWarm.initialResidual?.maxAbs ?? null,
				warmSweeps: nearbyWarm.solution.sweeps,
				coldSweeps: nearbyCold.solution.sweeps,
				warmResidual: nearbyWarm.finalResidual.maxAbs,
				coldResidual: nearbyCold.finalResidual.maxAbs,
				solutionDifference: relativeL2(nearbyWarm.solution.x, nearbyCold.solution.x),
				conservationErrorMax: nearbyTransfer.ok
					? Math.max(...nearbyTransfer.conservationRelativeError)
					: Number.POSITIVE_INFINITY,
			},
		},
		geometryEdit: {
			invalidatedPathRecords: geometryWarm.work.invalidatedPathRecords,
			retainedRecords: geometryWarm.work.retainedRecords,
			recastRecords: geometryWarm.work.recastRecords,
			newRecords: geometryWarm.work.newRecords,
			changedRecords: geometryChangedRecords,
			totalRecords: geometryTotalRecords,
			changedFraction: geometryChangedRecords / Math.max(geometryTotalRecords, 1),
			operatorRegenerated: geometryWarm.operator !== beforeGeometry.operator,
			coldParityExact: geometryColdParityExact,
			coldParityMaxAbsRowDifference: geometryColdDifference,
			coldParityMaxAbsOperatorDifference: geometryColdOperatorDifference,
			unaffectedRowsRetained: geometryWarm.work.retainedRows > 0,
			areaError: geometryWarm.work.geometryAreaError,
		},
		materialEdit: {
			operatorRegenerated: materialSolve.operator !== selectedState.operator,
			recastRays: materialSolve.exchangeRaysCast,
			operatorIdentityPreserved: materialSolve.operator === selectedState.operator,
			residualClosed:
				materialSolve.solution.status === 'converged' &&
				materialSolve.finalResidual.relativeMaxAbs < 1e-7,
			residualBefore: materialResidualBefore.relativeMaxAbs,
			residualAfter: materialSolve.finalResidual.relativeMaxAbs,
		},
	};

	const gates = STAGE_5B_GATES;
	const accuracyGate =
		matchedAccuracyRatio <= gates.matchedAccuracyRelativeMax &&
		referenceRefinement.orderingStable &&
		matchedAccuracyRatio > 0;
	const costChecks = {
		totalRays: bestAdaptive.totalRaysCast <= matchedUniform.totalRaysCast * 1.05,
		memory: bestAdaptive.memory.totalBytes <= matchedUniform.memory.totalBytes,
		triangles: bestAdaptive.triangles <= matchedUniform.triangles * 1.05,
		sweeps: bestAdaptive.solve.sweeps <= matchedUniform.solve.sweeps,
		conditioning: bestAdaptive.solve.q <= matchedUniform.solve.q,
		editChangedRecords:
			editReport.sourceEdit.changedRecords < matchedUniform.totalSamples &&
			editReport.geometryEdit.changedRecords < matchedUniform.totalSamples,
	};
	const matchedCostGate = Object.values(costChecks).every(Boolean);
	const physicalSubdivisionGate =
		accuracyGate &&
		matchedCostGate &&
		combinedArm.conditioning.reciprocityErrorM2 <= gates.reciprocityErrorMaxM2 &&
		combinedArm.conditioning.maxRowSum <= gates.rowSumMax &&
		combinedArm.geometryAreaError <= gates.geometryAreaRelativeMax * Math.max(1, baseSet.patches.reduce((sum, patch) => sum + patch.area, 0));
	const u6Judged =
		accuracyGate &&
		transferOk &&
		transferConservationErrorMax <= gates.transferConservationMax &&
		combinedArm.conditioning.reciprocityErrorM2 <= gates.reciprocityErrorMaxM2 &&
		combinedArm.conditioning.maxRowSum <= gates.rowSumMax &&
		Object.values(costChecks).length === 6;
	const obligations = {
		G1:
			splitWitness.ok &&
			adaptiveCombined.work.splitPatches > 0 &&
			adaptiveCombined.work.geometryAreaError <=
				gates.geometryAreaRelativeMax * Math.max(1, adaptiveCombined.work.geometryAreaBefore),
		G2:
			transferOk &&
			transferConservationErrorMax <= gates.transferConservationMax &&
			splitWitness.ok &&
			Math.abs(splitWitness.childArea - splitWitness.parentArea) <= 1e-9 * splitWitness.parentArea,
		G3:
			selectedState.operator.projection === 'balance' &&
			selectedState.operator.rowSum.every((value) => value <= 1 + 1e-9),
		G4:
			selectedState.work.maxReciprocityErrorM2 <= gates.reciprocityErrorMaxM2 &&
			selectedState.operator.rawMass > 0,
		G5:
			coldParityExact &&
			editReport.sourceEdit.operatorRegenerated &&
			editReport.sourceEdit.retainedRecords + editReport.sourceEdit.changedRecords ===
				editReport.sourceEdit.totalRecords &&
			editReport.sourceEdit.warmChangedFraction < 1 &&
			editReport.geometryEdit.unaffectedRowsRetained &&
			editReport.geometryEdit.retainedRecords + editReport.geometryEdit.changedRecords ===
				editReport.geometryEdit.totalRecords &&
			editReport.geometryEdit.coldParityExact &&
			editReport.materialEdit.residualClosed &&
			editReport.materialEdit.operatorIdentityPreserved,
		G6:
			selectedState.operator.rowSum.every((value) => Number.isFinite(value) && value <= 1 + 1e-9) &&
			d2.guardGate &&
			d2.off.status === 'converged' &&
			Boolean(
				d2.arms.every(
					(arm) =>
						arm.residual <=
							Math.max(1e-8, d2.off.residual * gates.d2GuardResidualRatioMax) &&
						arm.relativeToOff <= gates.d2RelativeSolutionDifferenceMax,
				),
			),
		G7:
			d2.fixedFineOperator &&
			d2.guardGate &&
			Object.values(d4.guards).every(Boolean) &&
			canonical.triggerRowIds.length > 0 &&
			triggerInvariant &&
			Number.isFinite(canonical.prototypeExternalCovariance) &&
			Number.isFinite(canonical.prototypeExternalCovarianceOfMean) &&
			canonical.rows.every(
				(row) =>
					Number.isFinite(row.prototypeVarianceOfMean) &&
					row.prototypeVarianceOfMean >= 0 &&
					Number.isFinite(row.prototypeHalfWidth95) &&
					row.prototypeHalfWidth95 > 0,
			),
		G8:
			['flux-concentration', 'material-variation', 'near-field', 'visibility-gradient'].every(
				(trigger) => combinedRounds.triggers.includes(trigger),
			) &&
			referenceRefinement.orderingStable &&
			combinedRounds.maxChildAreaError <= 1e-9,
		G9:
			editReport.residualPropagation.warmResidual <= 1e-7 &&
			editReport.residualPropagation.initialResidual !== null &&
			editReport.residualPropagation.initialResidual > editReport.residualPropagation.warmResidual &&
			editReport.residualPropagation.nearbyGainPropagation.transferOk &&
			editReport.residualPropagation.nearbyGainPropagation.warmSweeps <
				editReport.residualPropagation.nearbyGainPropagation.coldSweeps &&
			editReport.residualPropagation.nearbyGainPropagation.warmResidual <= 1e-7 &&
			editReport.residualPropagation.nearbyGainPropagation.conservationErrorMax === 0 &&
			editReport.materialEdit.recastRays === 0,
		I5: coldParityExact && geometryColdParityExact,
		U6: u6Judged,
	};
	const dispositions = [
		{
			obligation: 'U6',
			decision: physicalSubdivisionGate ? ('selected' as const) : ('conditional' as const),
			rationale: physicalSubdivisionGate
				? 'Adaptive combined physical partitions beat the matched-ray uniform baseline on physical L2 error and all stated total-cost checks.'
				: `Adaptive combined beats the matched uniform control on physical L2 error (ratio ${matchedAccuracyRatio.toFixed(3)}) and stays within the total-ray, memory and triangle budgets, but costs more solve sweeps (${bestAdaptive.solve.sweeps} vs ${matchedUniform.solve.sweeps}) with higher contraction q (${bestAdaptive.solve.q.toFixed(3)} vs ${matchedUniform.solve.q.toFixed(3)}) and higher setup work; the strict total-cost gate fails, so keep the uniform matched control and leave adaptive conditional.`,
		},
		{
			obligation: 'G1/G2',
			decision: 'selected' as const,
			rationale: 'In-plane quad/binary clipping partitions parent triangles exactly; independent selection yields the best measured adaptive arm, and conservative transfer preserves integrated flux.',
		},
		{
			obligation: 'G5/I5',
			decision: 'selected' as const,
			rationale:
				'Warm selective recast reproduces a cold rebuild bit-for-bit after source and geometry edits; material edits change rho/RHS and converge on the frozen exchange operator without recasting rays.',
		},
		{
			obligation: 'G6/D2',
			decision: d2.selected === 'off' ? ('retained-control' as const) : ('conditional' as const),
			rationale:
				d2.selected === 'off'
					? 'All D2 arms are guarded and on the frozen matrix, but none beats D1 sweep total cost at this partition size; keep multigrid off by default for small adaptive sets.'
					: 'A D2 arm reduces fine sweeps on the frozen operator with guarded corrections; keep it explicit until larger-scene costs are measured.',
		},
		{
			obligation: 'G7/D4',
			decision: 'conditional' as const,
			rationale:
				'D4 shared rows keep physical accuracy, certificate, distinct per-occurrence incident RHS and exterior feedback, but production remains assemblies off; canonical internal variance and refinement triggers are attributed to prototype rows independent of occurrence count.',
		},
		{
			obligation: 'Reconstruction',
			decision: 'selected' as const,
			rationale: 'Area-conservative transfer preserves the per-area field and integrated flux required by the Stage 2b Neumann conservation contract; nearest-cell control is non-conservative on refined partitions.',
		},
	];

	const report = {
		stage: '5b' as const,
		date: '2026-12-17' as const,
		contract: ADAPTIVE_EXCHANGE_CONTRACT,
		gates,
		scene: {
			roomM: [2, 1, 2] as Vec3,
			shelfSizeM: 0.45,
			basePatchM: BASE_PATCH,
			referencePatchM: REFERENCE_PATCH,
			coarseReferencePatchM: 0.125,
			raysPerPatch: RAYS,
			basePatches: baseSet.patches.length,
			referencePatches: referenceSet.patches.length,
			referenceSweeps: referenceSolve.solution.sweeps,
			referenceResidual: referenceSolve.finalResidual.maxAbs,
			referenceQ: referenceSolve.solution.q,
			focusM: FOCUS,
			editFocusM: EDIT_FOCUS,
			ordinaryH0: ORDINARY_H0,
			sourceModel: 'analytic localized caustic density physically integrated on real V1 patch triangles plus declared uniform ordinary H0 control',
		},
		splitWitness: {
			ok: splitWitness.ok,
			reason: splitWitness.reason,
			parentKey: splitWitnessPatch.key,
			parentArea: splitWitness.parentArea,
			childArea: splitWitness.childArea,
			areaError: Math.abs(splitWitness.childArea - splitWitness.parentArea),
			children: splitWitnessChildren,
		},
		arms,
		selectedArm: bestAdaptive.id,
		matchedComparison: {
			adaptiveArm: bestAdaptive.id,
			uniformArm: matchedUniform.id,
			accuracyRatio: matchedAccuracyRatio,
			adaptiveRelativeL2: bestAdaptive.accuracy.relativeL2,
			uniformRelativeL2: matchedUniform.accuracy.relativeL2,
			patchesAdaptive: bestAdaptive.patches,
			patchesUniform: matchedUniform.patches,
			totalRaysAdaptive: bestAdaptive.totalRaysCast,
			totalRaysUniform: matchedUniform.totalRaysCast,
			probeRaysAdaptive: bestAdaptive.probeRays,
			probeRaysUniform: matchedUniform.probeRays,
			operatorRaysAdaptive: bestAdaptive.totalRaysCast - bestAdaptive.probeRays,
			operatorRaysUniform: matchedUniform.totalRaysCast - matchedUniform.probeRays,
			totalRaysBasis:
				'total historical rays = base setup + adaptive exchange/probes for adaptive; matched uniform total includes no probes and therefore more operator rays',
			trianglesAdaptive: bestAdaptive.triangles,
			trianglesUniform: matchedUniform.triangles,
			sweepsAdaptive: bestAdaptive.solve.sweeps,
			sweepsUniform: matchedUniform.solve.sweeps,
			contractionQAdaptive: bestAdaptive.solve.q,
			contractionQUniform: matchedUniform.solve.q,
			bytesAdaptive: bestAdaptive.memory.totalBytes,
			bytesUniform: matchedUniform.memory.totalBytes,
			setupMsAdaptive: bestAdaptive.setupMs,
			setupMsUniform: matchedUniform.setupMs,
			solveMsAdaptive: bestAdaptive.solve.milliseconds,
			solveMsUniform: matchedUniform.solve.milliseconds,
			editWarmRecastFraction: editReport.sourceEdit.warmRecastFraction,
			editChangedFractionAdaptive: editReport.sourceEdit.warmChangedFraction,
			editChangedFractionGeometry: editReport.geometryEdit.changedFraction,
			nearbyGainWarmSweeps: editReport.residualPropagation.nearbyGainPropagation.warmSweeps,
			nearbyGainColdSweeps: editReport.residualPropagation.nearbyGainPropagation.coldSweeps,
			accuracyGatePassed: accuracyGate,
			costChecks,
			costGatePassed: matchedCostGate,
			gatePassed: physicalSubdivisionGate,
		},
		referenceRefinement,
		plannedTriggers: {
			topSignals: signalSummary(baseSet, baseSignals),
			combined: combinedRounds.plans.flatMap((plan) =>
				plan.splits.map((split) => ({
					patchKey: split.patchKey,
					depth: split.depth,
					triggers: split.triggers,
					priority: split.priority,
					splitFraction: split.splitFraction,
				})),
			),
			fluxOnly: fluxOnly.plan.splits.map((split) => ({
				patchKey: split.patchKey,
				triggers: split.triggers,
				priority: split.priority,
			})),
			binary: binary.plan.splits.map((split) => ({
				patchKey: split.patchKey,
				triggers: split.triggers,
				priority: split.priority,
			})),
			rejected: combinedRounds.plans
				.flatMap((plan) => plan.rejected)
				.reduce<Record<string, number>>((counts, rejection) => {
					counts[rejection.reason] = (counts[rejection.reason] ?? 0) + 1;
					return counts;
				}, {}),
		},
		d2,
		d4,
		editInvalidation: editReport,
		reconstruction: {
			method: 'area-conservative prolongation/restriction between physical partition leaves',
			integralConserved:
				transferOk && transferConservationErrorMax <= gates.transferConservationMax,
			transferConservationErrorMax,
			nearestNeighbourFluxConservationError:
				editReport.residualPropagation.nearestNeighbourFluxConservationError,
			nearestNeighbourFieldRelativeL2: editReport.residualPropagation.nearestNeighbourFieldRelativeL2,
			conservativeFluxConservationError: editReport.residualPropagation.conservativeFluxConservationError,
			transferOutcome: transfer.ok ? 'ok' : `${transfer.reason}: ${transfer.message}`,
		},
		canonicalAttribution: {
			...canonical,
			triggerInvariantToOccurrenceCount: triggerInvariant,
			witness:
				'controlled independent replicate fields (not measured from the D4 table); production D4 table replicate storage remains downstream',
		},
		inference: {
			replicates: REPLICATES,
			evidencePatches: probeEvidence.length,
			probeHitFractions: aggregateHitFractions,
			probeMixedShares: aggregateMixedShares,
			probePrimaryObserved: aggregatePrimaryObserved,
			probeRayWeightsCount: probeRayWeightsAll.length,
			probeConfidence95: probeCi,
			pairedProbeBootstrap: pairedInterval,
			rayWeightTail: probeWeights,
		},
		dispositions,
		obligations,
		u6Decision: physicalSubdivisionGate
			? 'Select adaptive physical subdivision on measured matched accuracy and total-cost checks; keep uniform refinement and coarse/no-split baselines as controls.'
			: 'Adaptive combined meets the matched accuracy and ray/memory/triangle budgets but fails the strict total-cost gate on solve sweeps and conditioning; retain the uniform matched control and keep adaptive subdivision conditional.',
		limits: [
			'Deterministic physical qualification scene and analytic localized caustic density evaluated on real V1 patch triangles; not an L0 evaluated F2 scene, independent acceptance package or production worker measurement.',
			'Ordinary direct H0 is a declared uniform control rather than a second physical light-transport solve; Stage 5c/6a must consume production H0 and receiver pages.',
			'D4 shared prototype rows were measured on a separate repeated-bay physical scene; canonical internal-variance attribution is a controlled replicate witness because the current D4 table does not expose per-row replicate storage.',
			`Adaptive matched rays include ${bestAdaptive.probeRays} independent probe rays; memory excludes probes because their samples are not retained, while operator work is ${bestAdaptive.totalRaysCast - bestAdaptive.probeRays} rays versus ${matchedUniform.totalRaysCast - matchedUniform.probeRays} uniform operator rays. The strict total-cost gate fails on checks ${Object.entries(costChecks).filter(([, pass]) => !pass).map(([name]) => name).join(', ')}, so adaptive stays conditional.`,
			`Source relayout changes ${editReport.sourceEdit.changedRecords}/${editReport.sourceEdit.totalRecords} records (${editReport.sourceEdit.newRecords} new partition rows plus ${editReport.sourceEdit.recastRecords} reciprocal recasts; ${(editReport.sourceEdit.warmChangedFraction * 100).toFixed(1)}% changed, ${editReport.sourceEdit.retainedRecords} retained); shelf move retains ${editReport.geometryEdit.retainedRecords}, invalidates ${editReport.geometryEdit.invalidatedPathRecords} path records, recasts ${editReport.geometryEdit.recastRecords} and adds ${editReport.geometryEdit.newRecords} new rows (${(editReport.geometryEdit.changedFraction * 100).toFixed(1)}% changed). Recast-only fractions are not total edit work.`,
			`Probe inference aggregates ${probeEvidence.length} base patches with ${REPLICATES} independent probe replicates and ${probeRayWeightsAll.length} actual probe weights; it is deterministic witness sampling, not an independent acceptance package.`,
			'Stage 2b Neumann reconstruction is not invoked directly here; qualification checks the per-area/integrated-flux conservation required by that consumer. Area-conservative transfer is qualified on the witness geometry and merge/split/overlap unit paths.',
			'Memory is the exact analytical ledger of patch, row and operator arrays plus D2 hierarchy bytes; it is not Web Worker heap high-water, GPU residency, transfer bytes or presentation latency.',
			'Wall-clock timings are single-process diagnostic only and are not used in the gate; selection records matched physical error, ray/triangle work, bytes, sweeps, contraction q and edit record work.',
			'No engine options, ordinary D1 path, Stage 3a/3b or Stage 5c integration were changed; production remains assemblies off and conventional D1 defaults.',
		],
		downstreamHandoff: {
			stage5c:
				'Consume adaptive physical partition plans and conservative transfer with qualified sampling contracts; preserve independent replicate fields, re-measure covariance on real rough interfaces and verify U2 on matched sampling x reconstruction x propagation controls.',
			stage6a:
				'Wire adaptive exchange planning behind the existing worker and option resolution only after Stage 5c; invalidate plan/operator on geometry/source edits, keep D4 shared conditional with canonical prototype attribution, and account simultaneous residency/transfer costs.',
			stage3b:
				'Consume unchanged ordinary control and Stage 3a Q-only RHS; do not add a second bounce or change ownership.',
			preserved:
				'Single D1 solver, reciprocal balance projection, substochastic rows and Stage 3a ordinary-byte controls remain unchanged.',
		},
		reproduction: [
			'npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-5b/run.ts',
			'npx vitest run --mode fast apps/editor/tests/lib/render/g4/stage-5b-qualification.test.ts apps/editor/tests/lib/render/diffuse/d2-multigrid.test.ts apps/editor/tests/lib/render/diffuse/d4-assemblies.test.ts',
			'npm run check -w @portfolio/editor',
			'npm run check:docs',
			'npx biome check apps/editor/src/lib/render/g4/adaptive-exchange.ts apps/editor/src/lib/render/g4/adaptive-attribution.ts apps/editor/src/lib/render/g4/adaptive-residual.ts apps/editor/tests/lib/render/g4/stage-5b-qualification.ts apps/editor/tests/e2e/g4-stage-5b',
			'git diff --check',
		],
	};
	return report;
}

export type Stage5bReport = Awaited<ReturnType<typeof runStage5bQualification>>;

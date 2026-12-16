/**
 * G4 Stage 2a · Executable source admission, A7 emissive-proxy exclusion and
 * pinned Type C directional proposal table construction (A1, A7).
 */
import type { Vec3 } from '../atmosphere/types';
import type { DiffuseLight, Rgb } from '../diffuse/types';
import { profileFactor } from '../emitters/profile';
import {
	coneSolidAngle,
	emitterArea,
	emitterIssue,
	emitterNormal,
	tangentFrame,
	type ConeEmitter,
	type DiscEmitter,
	type RectEmitter,
} from '../emitters/sampling';
import type { SkySampler } from '../transport/sky-sampler';
import { dot3 } from './contract';

export type DistantCalibration = 'g3-cone-radiance' | 'exact-normal-irradiance';

export type EmissiveTriangle = {
	readonly a: Vec3;
	readonly b: Vec3;
	readonly c: Vec3;
	readonly normal: Vec3;
	readonly area: number;
	readonly radiance: Rgb;
};

export type ForwardSourceCandidate =
	| {
			readonly kind: 'rect';
			readonly sourceId: string;
			readonly emitter: RectEmitter;
			readonly radiance: Rgb;
			readonly shadow?: boolean;
			readonly linkedProxyPaths?: readonly string[];
			readonly linkedProxyMaterialIds?: readonly string[];
	  }
	| {
			readonly kind: 'disc';
			readonly sourceId: string;
			readonly emitter: DiscEmitter;
			readonly radiance: Rgb;
			readonly shadow?: boolean;
			readonly linkedProxyPaths?: readonly string[];
			readonly linkedProxyMaterialIds?: readonly string[];
	  }
	| {
			readonly kind: 'point';
			readonly sourceId: string;
			readonly light: Extract<DiffuseLight, { kind: 'point' }>;
	  }
	| {
			readonly kind: 'distant';
			readonly sourceId: string;
			readonly cone: ConeEmitter;
			readonly irradiance: Rgb;
			readonly calibration?: DistantCalibration;
			readonly cloud?: boolean;
	  }
	| {
			readonly kind: 'sky';
			readonly sourceId: string;
			readonly sampler: SkySampler;
			readonly radiance: (direction: Vec3) => Rgb;
	  }
	| {
			readonly kind: 'emissive-mesh';
			readonly sourceId: string;
			readonly occurrencePath: string;
			readonly materialId: string;
			readonly normalized: boolean;
			readonly triangles?: readonly EmissiveTriangle[];
	  };

export type PointProposalTable = {
	readonly cosMin: number;
	readonly omegaDomain: number;
	readonly rows: number;
	readonly cols: number;
	readonly uniformShare: number;
	readonly totalMass: number;
	readonly mass: Float64Array;
	readonly omega: Float64Array;
	readonly cdf: Float64Array;
	readonly axis: Vec3;
	readonly tangent: Vec3;
	readonly bitangent: Vec3;
};

export type AdmittedForwardSource =
	| {
			readonly kind: 'rect';
			readonly sourceId: string;
			readonly emitter: RectEmitter;
			readonly normal: Vec3;
			readonly area: number;
			readonly radiance: Rgb;
			readonly shadow: boolean;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'disc';
			readonly sourceId: string;
			readonly emitter: DiscEmitter;
			readonly normal: Vec3;
			readonly area: number;
			readonly radiance: Rgb;
			readonly shadow: boolean;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'point';
			readonly sourceId: string;
			readonly light: Extract<DiffuseLight, { kind: 'point' }>;
			readonly hasNonphysicalDistanceFalloff: boolean;
			readonly shadow: boolean;
			readonly proposal: PointProposalTable | null;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'distant';
			readonly sourceId: string;
			readonly cone: ConeEmitter;
			readonly irradiance: Rgb;
			readonly radiance: Rgb;
			readonly omega: number;
			readonly calibration: DistantCalibration;
			readonly cloud: boolean;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'sky';
			readonly sourceId: string;
			readonly sampler: SkySampler;
			readonly radiance: (direction: Vec3) => Rgb;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'emissive-mesh';
			readonly sourceId: string;
			readonly occurrencePath: string;
			readonly materialId: string;
			readonly triangles: readonly EmissiveTriangle[];
			readonly cdf: Float64Array;
			readonly probabilities: Float64Array;
			readonly totalArea: number;
			readonly labels: readonly string[];
	  };

export type ExcludedProxyRecord = {
	readonly sourceId: string;
	readonly occurrencePath: string;
	readonly materialId: string;
	readonly reason: 'linked-fixture-proxy';
};

export type WithheldSourceRecord = {
	readonly sourceId: string;
	readonly kind: ForwardSourceCandidate['kind'];
	readonly reason: 'unnormalized-emissive-mesh' | 'invalid-emitter' | 'zero-power';
	readonly detail: string;
};

export type SourceAdmissionReport = {
	readonly admitted: readonly AdmittedForwardSource[];
	readonly excludedProxies: readonly ExcludedProxyRecord[];
	readonly withheldSources: readonly WithheldSourceRecord[];
	readonly labels: readonly string[];
};

const TYPE_C_ROWS = 32;
const TYPE_C_COLS = 64;
const TYPE_C_UNIFORM_SHARE = 0.05;

const lum = (c: readonly [number, number, number]): number =>
	0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

const validRgb = (c: Rgb): boolean =>
	c.length === 3 && c.every((v) => Number.isFinite(v) && v >= 0);

function smoothstep(a: number, b: number, x: number): number {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
}

/** Directional cone × pinned Type C profile factor along outgoing unit direction `d`. */
export function pointDirectionalFactor(
	light: Extract<DiffuseLight, { kind: 'point' }>,
	outgoing: Vec3,
): number {
	let factor = 1;
	if (light.cone) {
		const { axis, cosOuter, cosInner } = light.cone;
		const cos = dot3(outgoing, axis);
		factor *= cosInner > cosOuter ? smoothstep(cosOuter, cosInner, cos) : cos >= cosOuter ? 1 : 0;
		if (!(factor > 0)) return 0;
	}
	if (light.profile) {
		const { table, peak, axes } = light.profile;
		factor *= profileFactor(table, peak, axes, outgoing);
	}
	return Math.max(0, factor);
}

/**
 * Residual `d² × distanceFalloff(d)` applied once at the first physical
 * interaction of a punctual light to match Three.js floor, Reach and decay.
 */
export function pointDistanceFalloffResidual(
	light: Extract<DiffuseLight, { kind: 'point' }>,
	distance: number,
): number {
	if (!(distance > 0) || !Number.isFinite(distance)) return 0;
	const decay = light.decay ?? 2;
	let falloff = 1 / Math.max(distance ** decay, 0.01);
	if (light.range && light.range > 0) {
		const t = Math.min(1, Math.max(0, 1 - (distance / light.range) ** 4));
		falloff *= t * t;
	}
	return distance * distance * falloff;
}

function buildPointProposalTable(
	light: Extract<DiffuseLight, { kind: 'point' }>,
): PointProposalTable {
	const axis: Vec3 = light.cone ? light.cone.axis : [0, 1, 0];
	const [tangent, bitangent] = tangentFrame(axis);
	const cosMin = light.cone ? Math.max(-1, Math.min(1, light.cone.cosOuter)) : -1;
	const omegaDomain = 2 * Math.PI * (1 - cosMin);
	const n = TYPE_C_ROWS * TYPE_C_COLS;
	const mass = new Float64Array(n);
	const omega = new Float64Array(n);
	const dPhi = (2 * Math.PI) / TYPE_C_COLS;
	const dCos = (1 - cosMin) / TYPE_C_ROWS;
	let totalMass = 0;

	for (let j = 0; j < TYPE_C_ROWS; j += 1) {
		const c0 = 1 - j * dCos;
		const c1 = 1 - (j + 1) * dCos;
		for (let i = 0; i < TYPE_C_COLS; i += 1) {
			let fSum = 0;
			for (const a of [0.25, 0.75]) {
				const cosT = c0 + a * (c1 - c0);
				const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
				for (const b of [0.25, 0.75]) {
					const phi = (i + b) * dPhi;
					const x = sinT * Math.cos(phi);
					const y = sinT * Math.sin(phi);
					const dir: Vec3 = [
						x * tangent[0] + y * bitangent[0] + cosT * axis[0],
						x * tangent[1] + y * bitangent[1] + cosT * axis[1],
						x * tangent[2] + y * bitangent[2] + cosT * axis[2],
					];
					fSum += pointDirectionalFactor(light, dir);
				}
			}
			const cell = j * TYPE_C_COLS + i;
			omega[cell] = dPhi * (c0 - c1);
			mass[cell] = (fSum / 4) * omega[cell]!;
			if (!Number.isFinite(mass[cell]!)) mass[cell] = 0;
			totalMass += mass[cell]!;
		}
	}

	const cdf = new Float64Array(n);
	let running = 0;
	for (let k = 0; k < n; k += 1) {
		cdf[k] = totalMass > 0 ? (running += mass[k]!) / totalMass : (k + 1) / n;
	}
	return {
		cosMin,
		omegaDomain,
		rows: TYPE_C_ROWS,
		cols: TYPE_C_COLS,
		uniformShare: totalMass > 0 ? TYPE_C_UNIFORM_SHARE : 1,
		totalMass,
		mass,
		omega,
		cdf,
		axis,
		tangent,
		bitangent,
	};
}

function admitAreaSource(
	candidate: Extract<ForwardSourceCandidate, { kind: 'rect' | 'disc' }>,
	admitted: AdmittedForwardSource[],
	withheld: WithheldSourceRecord[],
	labels: Set<string>,
): void {
	const err = emitterIssue(candidate.emitter);
	if (err || !validRgb(candidate.radiance)) {
		withheld.push({
			sourceId: candidate.sourceId,
			kind: candidate.kind,
			reason: 'invalid-emitter',
			detail: err ?? 'non-finite-or-negative-radiance',
		});
		return;
	}
	const area = emitterArea(candidate.emitter);
	const normal = emitterNormal(candidate.emitter);
	const shadow = candidate.shadow !== false;
	const srcLabels: string[] = [];
	if (!shadow) {
		srcLabels.push('shadow-disabled');
		labels.add('shadow-disabled');
	}
	if (candidate.kind === 'rect') {
		admitted.push({
			kind: 'rect',
			sourceId: candidate.sourceId,
			emitter: candidate.emitter,
			normal,
			area,
			radiance: [...candidate.radiance] as Rgb,
			shadow,
			labels: srcLabels,
		});
	} else {
		admitted.push({
			kind: 'disc',
			sourceId: candidate.sourceId,
			emitter: candidate.emitter,
			normal,
			area,
			radiance: [...candidate.radiance] as Rgb,
			shadow,
			labels: srcLabels,
		});
	}
}

function admitPointSource(
	candidate: Extract<ForwardSourceCandidate, { kind: 'point' }>,
	admitted: AdmittedForwardSource[],
	withheld: WithheldSourceRecord[],
	labels: Set<string>,
): void {
	const { light } = candidate;
	const err = emitterIssue({ kind: 'point', position: light.position });
	if (err || !validRgb(light.intensity)) {
		withheld.push({
			sourceId: candidate.sourceId,
			kind: 'point',
			reason: 'invalid-emitter',
			detail: err ?? 'invalid-intensity',
		});
		return;
	}
	const srcLabels: string[] = [];
	const decay = light.decay ?? 2;
	const hasReach = Boolean(light.range && light.range > 0);
	const hasNonphysicalDistanceFalloff = decay !== 2 || hasReach;
	if (decay !== 2) {
		srcLabels.push('nonphysical-distance-falloff');
		labels.add('nonphysical-distance-falloff');
	}
	if (hasReach) {
		srcLabels.push('reach-cutoff');
		labels.add('reach-cutoff');
	}
	const shadow = light.shadow !== false;
	if (!shadow) {
		srcLabels.push('shadow-disabled');
		labels.add('shadow-disabled');
	}
	const proposal = light.profile ? buildPointProposalTable(light) : null;
	admitted.push({
		kind: 'point',
		sourceId: candidate.sourceId,
		light,
		hasNonphysicalDistanceFalloff,
		shadow,
		proposal,
		labels: srcLabels,
	});
}

function admitDistantSource(
	candidate: Extract<ForwardSourceCandidate, { kind: 'distant' }>,
	admitted: AdmittedForwardSource[],
	withheld: WithheldSourceRecord[],
): void {
	const err = emitterIssue(candidate.cone);
	if (err || !validRgb(candidate.irradiance)) {
		withheld.push({
			sourceId: candidate.sourceId,
			kind: 'distant',
			reason: 'invalid-emitter',
			detail: err ?? 'invalid-irradiance',
		});
		return;
	}
	const calibration: DistantCalibration = candidate.calibration ?? 'g3-cone-radiance';
	const omega = candidate.cone.angularRadius > 0 ? coneSolidAngle(candidate.cone.angularRadius) : 0;
	let radiance: Rgb;
	if (candidate.cone.angularRadius === 0) {
		radiance = [...candidate.irradiance] as Rgb;
	} else if (calibration === 'exact-normal-irradiance') {
		const sinA = Math.sin(candidate.cone.angularRadius);
		const denom = Math.PI * sinA * sinA;
		radiance = [
			candidate.irradiance[0] / denom,
			candidate.irradiance[1] / denom,
			candidate.irradiance[2] / denom,
		];
	} else {
		radiance = [
			candidate.irradiance[0] / omega,
			candidate.irradiance[1] / omega,
			candidate.irradiance[2] / omega,
		];
	}
	admitted.push({
		kind: 'distant',
		sourceId: candidate.sourceId,
		cone: candidate.cone,
		irradiance: [...candidate.irradiance] as Rgb,
		radiance,
		omega,
		calibration,
		cloud: Boolean(candidate.cloud),
		labels: [],
	});
}

function admitEmissiveMeshSource(
	candidate: Extract<ForwardSourceCandidate, { kind: 'emissive-mesh' }>,
	linkedPaths: ReadonlySet<string>,
	linkedMaterials: ReadonlySet<string>,
	allowNormalized: boolean,
	admitted: AdmittedForwardSource[],
	excludedProxies: ExcludedProxyRecord[],
	withheld: WithheldSourceRecord[],
	labels: Set<string>,
): void {
	if (linkedPaths.has(candidate.occurrencePath) || linkedMaterials.has(candidate.materialId)) {
		excludedProxies.push({
			sourceId: candidate.sourceId,
			occurrencePath: candidate.occurrencePath,
			materialId: candidate.materialId,
			reason: 'linked-fixture-proxy',
		});
		labels.add('linked-fixture-proxy-excluded');
		return;
	}
	if (!candidate.normalized || !allowNormalized) {
		withheld.push({
			sourceId: candidate.sourceId,
			kind: 'emissive-mesh',
			reason: 'unnormalized-emissive-mesh',
			detail: 'Emissive mesh has no admitted normalized forward measure; geometry hits retained.',
		});
		labels.add('emissive-mesh-withheld');
		return;
	}
	const tris = candidate.triangles ?? [];
	if (tris.length === 0) {
		withheld.push({
			sourceId: candidate.sourceId,
			kind: 'emissive-mesh',
			reason: 'zero-power',
			detail: 'Normalized emissive mesh has no triangles.',
		});
		return;
	}
	const weights = new Float64Array(tris.length);
	let totalWeight = 0;
	let totalArea = 0;
	for (let i = 0; i < tris.length; i += 1) {
		const t = tris[i]!;
		if (!(t.area > 0) || !validRgb(t.radiance)) continue;
		const w = t.area * Math.max(1e-12, lum(t.radiance));
		weights[i] = w;
		totalWeight += w;
		totalArea += t.area;
	}
	if (!(totalWeight > 0) || !(totalArea > 0)) {
		withheld.push({
			sourceId: candidate.sourceId,
			kind: 'emissive-mesh',
			reason: 'zero-power',
			detail: 'Normalized emissive mesh has zero positive emitting area/power.',
		});
		return;
	}
	const probabilities = new Float64Array(tris.length);
	const cdf = new Float64Array(tris.length);
	let running = 0;
	for (let i = 0; i < tris.length; i += 1) {
		probabilities[i] = weights[i]! / totalWeight;
		cdf[i] = running += probabilities[i]!;
	}
	admitted.push({
		kind: 'emissive-mesh',
		sourceId: candidate.sourceId,
		occurrencePath: candidate.occurrencePath,
		materialId: candidate.materialId,
		triangles: tris,
		cdf,
		probabilities,
		totalArea,
		labels: ['normalized-emissive-mesh'],
	});
	labels.add('normalized-emissive-mesh');
}

/**
 * Executable source admission (A1, A7):
 * - Admits validated G1 Area (`rect`/`disc`), Point/Spot/Type C, Distant and Sky sources.
 * - Excludes any `emissive-mesh` linked to an admitted Area fixture proxy.
 * - Withholds unnormalized emissive meshes while retaining ordinary geometry hits.
 */
export function admitForwardSources(
	candidates: readonly ForwardSourceCandidate[],
	options: { readonly allowNormalizedEmissiveMesh?: boolean } = {},
): SourceAdmissionReport {
	const admitted: AdmittedForwardSource[] = [];
	const excludedProxies: ExcludedProxyRecord[] = [];
	const withheldSources: WithheldSourceRecord[] = [];
	const labels = new Set<string>();
	const linkedPaths = new Set<string>();
	const linkedMaterials = new Set<string>();

	for (const candidate of candidates) {
		if (candidate.kind === 'rect' || candidate.kind === 'disc') {
			for (const p of candidate.linkedProxyPaths ?? []) linkedPaths.add(p);
			for (const m of candidate.linkedProxyMaterialIds ?? []) linkedMaterials.add(m);
		}
	}

	for (const candidate of candidates) {
		if (candidate.kind === 'rect' || candidate.kind === 'disc') {
			admitAreaSource(candidate, admitted, withheldSources, labels);
		} else if (candidate.kind === 'point') {
			admitPointSource(candidate, admitted, withheldSources, labels);
		} else if (candidate.kind === 'distant') {
			admitDistantSource(candidate, admitted, withheldSources);
		} else if (candidate.kind === 'sky') {
			admitted.push({
				kind: 'sky',
				sourceId: candidate.sourceId,
				sampler: candidate.sampler,
				radiance: candidate.radiance,
				labels: [],
			});
		} else {
			admitEmissiveMeshSource(
				candidate,
				linkedPaths,
				linkedMaterials,
				Boolean(options.allowNormalizedEmissiveMesh),
				admitted,
				excludedProxies,
				withheldSources,
				labels,
			);
		}
	}

	return { admitted, excludedProxies, withheldSources, labels: [...labels].sort() };
}

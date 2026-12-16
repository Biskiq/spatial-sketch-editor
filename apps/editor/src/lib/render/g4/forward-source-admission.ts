/**
 * G4 Stage 2a · Executable source admission, unique sourceId enforcement,
 * A7 emissive-proxy exclusion and normalized emissive-mesh validation (A1, A7).
 */
import type { Vec3 } from '../atmosphere/types';
import type { DiffuseLight, Rgb } from '../diffuse/types';
import {
	coneSolidAngle,
	emitterArea,
	emitterIssue,
	emitterNormal,
	type ConeEmitter,
	type DiscEmitter,
	type RectEmitter,
} from '../emitters/sampling';
import type { SkySampler } from '../transport/sky-sampler';
import { cross3, dot3, isPositiveFinite, isVec3 } from './contract';
import {
	buildPointProposalTable,
	buildSkyFieldSource,
	pointDirectionalFactor,
	pointDistanceFalloffResidual,
	type ForwardSkyField,
	type PointProposalTable,
} from './forward-emission';

export {
	pointDirectionalFactor,
	pointDistanceFalloffResidual,
	type ForwardSkyField,
	type PointProposalTable,
};

export type DistantCalibration = 'g3-cone-radiance' | 'exact-normal-irradiance';

export type EmissiveTriangle = {
	readonly a: Vec3;
	readonly b: Vec3;
	readonly c: Vec3;
	readonly normal: Vec3;
	readonly area: number;
	readonly radiance: Rgb;
	/** Optional independent scalar radiance power (never inferred from RGB luminance). */
	readonly radiancePower?: number;
};

export type ForwardSourceCandidate =
	| {
			readonly kind: 'rect';
			readonly sourceId: string;
			readonly emitter: RectEmitter;
			readonly radiance: Rgb;
			readonly radiancePower?: number;
			readonly storedGain?: number;
			readonly shadow?: boolean;
			readonly linkedProxyPaths?: readonly string[];
			readonly linkedProxyMaterialIds?: readonly string[];
	  }
	| {
			readonly kind: 'disc';
			readonly sourceId: string;
			readonly emitter: DiscEmitter;
			readonly radiance: Rgb;
			readonly radiancePower?: number;
			readonly storedGain?: number;
			readonly shadow?: boolean;
			readonly linkedProxyPaths?: readonly string[];
			readonly linkedProxyMaterialIds?: readonly string[];
	  }
	| {
			readonly kind: 'point';
			readonly sourceId: string;
			readonly light: Extract<DiffuseLight, { kind: 'point' }>;
			readonly intensityPower?: number;
			readonly storedGain?: number;
	  }
	| {
			readonly kind: 'distant';
			readonly sourceId: string;
			readonly cone: ConeEmitter;
			readonly irradiance: Rgb;
			readonly irradiancePower?: number;
			readonly storedGain?: number;
			readonly calibration?: DistantCalibration;
			readonly cloud?: boolean;
	  }
	| {
			readonly kind: 'sky';
			readonly sourceId: string;
			/** Authoritative complete sky field data (required for bound measurement transport). */
			readonly field?: ForwardSkyField;
			readonly sampler?: SkySampler;
			readonly radiance?: (direction: Vec3) => Rgb;
			readonly radiancePower?: (direction: Vec3) => number;
			readonly storedGain?: number;
	  }
	| {
			readonly kind: 'emissive-mesh';
			readonly sourceId: string;
			readonly occurrencePath: string;
			readonly materialId: string;
			readonly normalized: boolean;
			readonly storedGain?: number;
			readonly triangles?: readonly EmissiveTriangle[];
	  };

export type AdmittedForwardSource =
	| {
			readonly kind: 'rect';
			readonly sourceId: string;
			readonly storedGain: number;
			readonly emitter: RectEmitter;
			readonly normal: Vec3;
			readonly area: number;
			readonly radiance: Rgb;
			readonly radiancePower: number | null;
			readonly shadow: boolean;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'disc';
			readonly sourceId: string;
			readonly storedGain: number;
			readonly emitter: DiscEmitter;
			readonly normal: Vec3;
			readonly area: number;
			readonly radiance: Rgb;
			readonly radiancePower: number | null;
			readonly shadow: boolean;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'point';
			readonly sourceId: string;
			readonly storedGain: number;
			readonly light: Extract<DiffuseLight, { kind: 'point' }>;
			readonly intensityPower: number | null;
			readonly hasNonphysicalDistanceFalloff: boolean;
			readonly shadow: boolean;
			readonly proposal: PointProposalTable | null;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'distant';
			readonly sourceId: string;
			readonly storedGain: number;
			readonly cone: ConeEmitter;
			readonly irradiance: Rgb;
			readonly radiance: Rgb;
			readonly irradiancePower: number | null;
			readonly radiancePower: number | null;
			readonly omega: number;
			readonly calibration: DistantCalibration;
			readonly cloud: boolean;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'sky';
			readonly sourceId: string;
			readonly storedGain: number;
			/** Complete data-backed sky field, or null for opaque closure sky (refused at binding). */
			readonly field: ForwardSkyField | null;
			readonly sampler: SkySampler;
			readonly radiance: (direction: Vec3) => Rgb;
			readonly radiancePower: ((direction: Vec3) => number) | null;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'emissive-mesh';
			readonly sourceId: string;
			readonly storedGain: number;
			readonly occurrencePath: string;
			readonly materialId: string;
			readonly triangles: readonly EmissiveTriangle[];
			readonly cdf: Float64Array;
			readonly probabilities: Float64Array;
			readonly totalArea: number;
			readonly hasIndependentPower: boolean;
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
	readonly reason:
		| 'unnormalized-emissive-mesh'
		| 'invalid-emitter'
		| 'zero-power'
		| 'duplicate-source-id';
	readonly detail: string;
};

export type SourceAdmissionReport = {
	readonly admitted: readonly AdmittedForwardSource[];
	readonly excludedProxies: readonly ExcludedProxyRecord[];
	readonly withheldSources: readonly WithheldSourceRecord[];
	readonly labels: readonly string[];
};

const lum = (c: readonly [number, number, number]): number =>
	0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

const validRgb = (c: Rgb): boolean =>
	c.length === 3 && c.every((v) => Number.isFinite(v) && v >= 0);

const validNonNegativePower = (v: number | undefined): boolean =>
	v === undefined || (Number.isFinite(v) && v >= 0);

function resolveStoredGain(candidate: { readonly storedGain?: number }): number | null {
	const g = candidate.storedGain ?? 1;
	return isPositiveFinite(g) ? g : null;
}

function admitAreaSource(
	candidate: Extract<ForwardSourceCandidate, { kind: 'rect' | 'disc' }>,
	admitted: AdmittedForwardSource[],
	withheld: WithheldSourceRecord[],
	labels: Set<string>,
): void {
	const err = emitterIssue(candidate.emitter);
	const storedGain = resolveStoredGain(candidate);
	if (
		err ||
		!validRgb(candidate.radiance) ||
		!validNonNegativePower(candidate.radiancePower) ||
		storedGain === null
	) {
		withheld.push({
			sourceId: candidate.sourceId,
			kind: candidate.kind,
			reason: 'invalid-emitter',
			detail: err ?? 'invalid-radiance-or-stored-gain',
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
	const base = {
		sourceId: candidate.sourceId,
		storedGain,
		normal,
		area,
		radiance: [...candidate.radiance] as Rgb,
		radiancePower: candidate.radiancePower ?? null,
		shadow,
		labels: srcLabels,
	};
	admitted.push(
		candidate.kind === 'rect'
			? { ...base, kind: 'rect', emitter: candidate.emitter }
			: { ...base, kind: 'disc', emitter: candidate.emitter },
	);
}

function admitPointSource(
	candidate: Extract<ForwardSourceCandidate, { kind: 'point' }>,
	admitted: AdmittedForwardSource[],
	withheld: WithheldSourceRecord[],
	labels: Set<string>,
): void {
	const { light } = candidate;
	const err = emitterIssue({ kind: 'point', position: light.position });
	const storedGain = resolveStoredGain(candidate);
	if (
		err ||
		!validRgb(light.intensity) ||
		!validNonNegativePower(candidate.intensityPower) ||
		storedGain === null
	) {
		withheld.push({
			sourceId: candidate.sourceId,
			kind: 'point',
			reason: 'invalid-emitter',
			detail: err ?? 'invalid-intensity-or-stored-gain',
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
		storedGain,
		light,
		intensityPower: candidate.intensityPower ?? null,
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
	const storedGain = resolveStoredGain(candidate);
	if (
		err ||
		!validRgb(candidate.irradiance) ||
		!validNonNegativePower(candidate.irradiancePower) ||
		storedGain === null
	) {
		withheld.push({
			sourceId: candidate.sourceId,
			kind: 'distant',
			reason: 'invalid-emitter',
			detail: err ?? 'invalid-irradiance-or-stored-gain',
		});
		return;
	}
	const calibration: DistantCalibration = candidate.calibration ?? 'g3-cone-radiance';
	const omega = candidate.cone.angularRadius > 0 ? coneSolidAngle(candidate.cone.angularRadius) : 0;
	const irradiancePower = candidate.irradiancePower ?? null;
	let radiance: Rgb;
	let radiancePower: number | null = null;
	if (candidate.cone.angularRadius === 0) {
		radiance = [...candidate.irradiance] as Rgb;
		radiancePower = irradiancePower;
	} else if (calibration === 'exact-normal-irradiance') {
		const sinA = Math.sin(candidate.cone.angularRadius);
		const denom = Math.PI * sinA * sinA;
		radiance = [
			candidate.irradiance[0] / denom,
			candidate.irradiance[1] / denom,
			candidate.irradiance[2] / denom,
		];
		radiancePower = irradiancePower !== null ? irradiancePower / denom : null;
	} else {
		radiance = [
			candidate.irradiance[0] / omega,
			candidate.irradiance[1] / omega,
			candidate.irradiance[2] / omega,
		];
		radiancePower = irradiancePower !== null ? irradiancePower / omega : null;
	}
	admitted.push({
		kind: 'distant',
		sourceId: candidate.sourceId,
		storedGain,
		cone: candidate.cone,
		irradiance: [...candidate.irradiance] as Rgb,
		radiance,
		irradiancePower,
		radiancePower,
		omega,
		calibration,
		cloud: Boolean(candidate.cloud),
		labels: [],
	});
}

function validateEmissiveTriangle(t: EmissiveTriangle): string | null {
	if (!isVec3(t.a) || !isVec3(t.b) || !isVec3(t.c) || !isVec3(t.normal)) return 'non-finite-vertex';
	if (!validRgb(t.radiance) || !validNonNegativePower(t.radiancePower)) return 'invalid-radiance';
	const e1: Vec3 = [t.b[0] - t.a[0], t.b[1] - t.a[1], t.b[2] - t.a[2]];
	const e2: Vec3 = [t.c[0] - t.a[0], t.c[1] - t.a[1], t.c[2] - t.a[2]];
	const n = cross3(e1, e2);
	const twiceArea = Math.hypot(n[0], n[1], n[2]);
	if (!(twiceArea > 1e-12)) return 'degenerate-triangle';
	const computedArea = 0.5 * twiceArea;
	if (
		!Number.isFinite(t.area) ||
		Math.abs(t.area - computedArea) > 1e-5 * Math.max(1, computedArea)
	)
		return 'area-mismatch';
	const nLen = Math.hypot(t.normal[0], t.normal[1], t.normal[2]);
	if (Math.abs(nLen - 1) > 1e-5) return 'non-unit-normal';
	const computedUnit: Vec3 = [n[0] / twiceArea, n[1] / twiceArea, n[2] / twiceArea];
	if (dot3(t.normal, computedUnit) < 1 - 1e-5) return 'normal-winding-mismatch';
	return null;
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
	const withholdMesh = (reason: WithheldSourceRecord['reason'], detail: string) =>
		withheld.push({ sourceId: candidate.sourceId, kind: 'emissive-mesh', reason, detail });
	if (!candidate.normalized || !allowNormalized) {
		withholdMesh(
			'unnormalized-emissive-mesh',
			'Emissive mesh has no admitted normalized forward measure; geometry hits retained.',
		);
		labels.add('emissive-mesh-withheld');
		return;
	}
	const storedGain = resolveStoredGain(candidate);
	const tris = candidate.triangles ?? [];
	if (storedGain === null || tris.length === 0) {
		withholdMesh(
			storedGain === null ? 'invalid-emitter' : 'zero-power',
			storedGain === null ? 'invalid-stored-gain' : 'Normalized emissive mesh has no triangles.',
		);
		return;
	}
	const weights = new Float64Array(tris.length);
	let totalWeight = 0;
	let totalArea = 0;
	let allHavePower = true;
	let anyHasPower = false;
	for (let i = 0; i < tris.length; i += 1) {
		const t = tris[i]!;
		const triErr = validateEmissiveTriangle(t);
		if (triErr !== null) {
			withholdMesh('invalid-emitter', `triangle[${i}]:${triErr}`);
			return;
		}
		if (t.radiancePower !== undefined) anyHasPower = true;
		else allHavePower = false;
		const powerWeight = t.radiancePower ?? lum(t.radiance);
		const w = t.area * Math.max(1e-12, powerWeight);
		weights[i] = w;
		totalWeight += w;
		totalArea += t.area;
	}
	if (anyHasPower && !allHavePower) {
		withholdMesh('invalid-emitter', 'inconsistent-triangle-radiancePower');
		return;
	}
	if (!(totalWeight > 0) || !(totalArea > 0)) {
		withholdMesh('zero-power', 'Normalized emissive mesh has zero positive emitting area/power.');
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
		storedGain,
		occurrencePath: candidate.occurrencePath,
		materialId: candidate.materialId,
		triangles: tris,
		cdf,
		probabilities,
		totalArea,
		hasIndependentPower: allHavePower,
		labels: ['normalized-emissive-mesh'],
	});
	labels.add('normalized-emissive-mesh');
}

/**
 * Executable source admission (A1, A7):
 * - Enforces unique physical `sourceId` admission.
 * - Admits validated G1 Area (`rect`/`disc`), Point/Spot/Type C, Distant and Sky sources.
 * - Excludes any `emissive-mesh` linked to an admitted Area fixture proxy.
 * - Withholds unnormalized or geometrically invalid emissive meshes while retaining hits.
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
	const seenSourceIds = new Set<string>();

	for (const candidate of candidates) {
		if (candidate.kind === 'rect' || candidate.kind === 'disc') {
			for (const p of candidate.linkedProxyPaths ?? []) linkedPaths.add(p);
			for (const m of candidate.linkedProxyMaterialIds ?? []) linkedMaterials.add(m);
		}
	}

	const withhold = (
		sourceId: string,
		kind: ForwardSourceCandidate['kind'],
		reason: WithheldSourceRecord['reason'],
		detail: string,
	) => withheldSources.push({ sourceId, kind, reason, detail });

	for (const candidate of candidates) {
		if (!candidate.sourceId || seenSourceIds.has(candidate.sourceId)) {
			withhold(
				candidate.sourceId,
				candidate.kind,
				'duplicate-source-id',
				'Duplicate or empty physical sourceId refused.',
			);
			labels.add('duplicate-source-refused');
			continue;
		}
		seenSourceIds.add(candidate.sourceId);

		if (candidate.kind === 'rect' || candidate.kind === 'disc') {
			admitAreaSource(candidate, admitted, withheldSources, labels);
		} else if (candidate.kind === 'point') {
			admitPointSource(candidate, admitted, withheldSources, labels);
		} else if (candidate.kind === 'distant') {
			admitDistantSource(candidate, admitted, withheldSources);
		} else if (candidate.kind === 'sky') {
			const storedGain = resolveStoredGain(candidate);
			if (storedGain === null) {
				withhold(candidate.sourceId, 'sky', 'invalid-emitter', 'invalid-stored-gain');
				continue;
			}
			if (candidate.field) {
				const built = buildSkyFieldSource(candidate.field);
				if (!built.ok) {
					withhold(candidate.sourceId, 'sky', 'invalid-emitter', built.detail);
					continue;
				}
				admitted.push({
					kind: 'sky',
					sourceId: candidate.sourceId,
					storedGain,
					field: built.field,
					sampler: built.sampler,
					radiance: built.radiance,
					radiancePower: built.radiancePower,
					labels: [],
				});
			} else if (candidate.sampler && candidate.radiance) {
				admitted.push({
					kind: 'sky',
					sourceId: candidate.sourceId,
					storedGain,
					field: null,
					sampler: candidate.sampler,
					radiance: candidate.radiance,
					radiancePower: candidate.radiancePower ?? null,
					labels: ['unverifiable-sky-closure'],
				});
			} else {
				withhold(candidate.sourceId, 'sky', 'invalid-emitter', 'missing-sky-field-or-sampler');
			}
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

/**
 * G4 Stage 2a · Executable source admission, unique sourceId enforcement,
 * A7 emissive-proxy exclusion and normalized emissive-mesh validation (A1, A7).
 */
import type { Vec3 } from '../atmosphere/types';
import type { DiffuseLight, Rgb } from '../diffuse/types';
import {
	emitterIssue,
	type ConeEmitter,
	type DiscEmitter,
	type RectEmitter,
} from '../emitters/sampling';
import { cross3, dot3, freezeContract, isPositiveFinite, isVec3 } from './contract';

export type DistantCalibration = 'g3-cone-radiance' | 'exact-normal-irradiance';

/** Complete, inspectable sky field data from which radiance and sampler are derived. */
export type ForwardSkyField =
	| { readonly kind: 'uniform'; readonly radiance: Rgb; readonly radiancePower?: number }
	| {
			readonly kind: 'lat-long-grid';
			readonly columns: number;
			readonly rows: number;
			/** Length `columns * rows * 3` (non-negative finite linear RGB). */
			readonly rgb: readonly number[];
			/** Optional length `columns * rows` (independent non-negative finite radiance power). */
			readonly power?: readonly number[];
	  };

/** Validate and own a complete `ForwardSkyField`. */
export function validateForwardSkyField(
	field: ForwardSkyField,
):
	| { readonly ok: true; readonly field: ForwardSkyField }
	| { readonly ok: false; readonly detail: string } {
	const nonNeg = (v: number) => Number.isFinite(v) && v >= 0;
	let owned: ForwardSkyField;
	try {
		owned = freezeContract(field);
	} catch {
		return { ok: false, detail: 'invalid-sky-field' };
	}
	if (!owned || typeof owned !== 'object') return { ok: false, detail: 'invalid-sky-field' };
	if (owned.kind === 'uniform') {
		if (
			!Array.isArray(owned.radiance) ||
			owned.radiance.length !== 3 ||
			!owned.radiance.every(nonNeg) ||
			(owned.radiancePower !== undefined && !nonNeg(owned.radiancePower))
		)
			return { ok: false, detail: 'invalid-uniform-sky-field' };
		return { ok: true, field: owned };
	}
	if (owned.kind === 'lat-long-grid') {
		const { columns, rows } = owned;
		if (!Number.isInteger(columns) || columns <= 0 || !Number.isInteger(rows) || rows <= 0)
			return { ok: false, detail: 'invalid-sky-grid-dimensions' };
		const cells = columns * rows;
		if (!Array.isArray(owned.rgb) || owned.rgb.length !== cells * 3 || !owned.rgb.every(nonNeg))
			return { ok: false, detail: 'invalid-sky-grid-rgb' };
		if (
			owned.power !== undefined &&
			(!Array.isArray(owned.power) || owned.power.length !== cells || !owned.power.every(nonNeg))
		)
			return { ok: false, detail: 'invalid-sky-grid-power' };
		return { ok: true, field: owned };
	}
	return { ok: false, detail: 'invalid-sky-field-kind' };
}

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
			/** Complete authoritative sky field data; omitted/null marks an unsupported opaque closure. */
			readonly field?: ForwardSkyField | null;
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
			readonly shadow: boolean;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'distant';
			readonly sourceId: string;
			readonly storedGain: number;
			readonly cone: ConeEmitter;
			readonly irradiance: Rgb;
			readonly irradiancePower: number | null;
			readonly calibration: DistantCalibration;
			readonly cloud: boolean;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'sky';
			readonly sourceId: string;
			readonly storedGain: number;
			readonly field: ForwardSkyField;
			readonly labels: readonly string[];
	  }
	| {
			readonly kind: 'emissive-mesh';
			readonly sourceId: string;
			readonly storedGain: number;
			readonly occurrencePath: string;
			readonly materialId: string;
			readonly triangles: readonly EmissiveTriangle[];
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
		| 'duplicate-source-id'
		| 'unverifiable-sky-identity';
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
	const shadow = candidate.shadow !== false;
	const srcLabels: string[] = [];
	if (!shadow) {
		srcLabels.push('shadow-disabled');
		labels.add('shadow-disabled');
	}
	const base = {
		sourceId: candidate.sourceId,
		storedGain,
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
	admitted.push({
		kind: 'point',
		sourceId: candidate.sourceId,
		storedGain,
		light,
		intensityPower: candidate.intensityPower ?? null,
		shadow,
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
	admitted.push({
		kind: 'distant',
		sourceId: candidate.sourceId,
		storedGain,
		cone: candidate.cone,
		irradiance: [...candidate.irradiance] as Rgb,
		irradiancePower: candidate.irradiancePower ?? null,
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
		totalWeight += t.area * Math.max(1e-12, powerWeight);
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
	admitted.push({
		kind: 'emissive-mesh',
		sourceId: candidate.sourceId,
		storedGain,
		occurrencePath: candidate.occurrencePath,
		materialId: candidate.materialId,
		triangles: tris,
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
			if (!candidate.field) {
				withhold(
					candidate.sourceId,
					'sky',
					'unverifiable-sky-identity',
					'Opaque sky closure has no complete field data; qualified transport requires an inspectable field.',
				);
				labels.add('unverifiable-sky-identity');
				continue;
			}
			const validated = validateForwardSkyField(candidate.field);
			if (!validated.ok) {
				withhold(candidate.sourceId, 'sky', 'invalid-emitter', validated.detail);
				continue;
			}
			admitted.push({
				kind: 'sky',
				sourceId: candidate.sourceId,
				storedGain,
				field: validated.field,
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

	const owned = admitted.map((source) => {
		const frozen = freezeContract(source);
		REGISTERED_FORWARD_SOURCES.set(frozen, true);
		return frozen;
	});
	return { admitted: owned, excludedProxies, withheldSources, labels: [...labels].sort() };
}

const REGISTERED_FORWARD_SOURCES = new WeakMap<AdmittedForwardSource, true>();

/** True only for source generations issued and owned by `admitForwardSources`. */
export function isRegisteredAdmittedForwardSource(value: unknown): value is AdmittedForwardSource {
	return (
		typeof value === 'object' &&
		value !== null &&
		REGISTERED_FORWARD_SOURCES.has(value as AdmittedForwardSource)
	);
}

export function forwardSourceHasIndependentPower(source: AdmittedForwardSource): boolean {
	if (source.kind === 'rect' || source.kind === 'disc') return source.radiancePower !== null;
	if (source.kind === 'point') return source.intensityPower !== null;
	if (source.kind === 'distant') return source.irradiancePower !== null;
	if (source.kind === 'sky') {
		return source.field.kind === 'uniform'
			? source.field.radiancePower !== undefined
			: source.field.power !== undefined;
	}
	return (
		source.triangles.length > 0 &&
		source.triangles.every((triangle) => triangle.radiancePower !== undefined)
	);
}

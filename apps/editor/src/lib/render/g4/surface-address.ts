/**
 * G4 · surface address, orthonormal frame and half-open score tie primitives.
 */
import type { Vec3 } from '../atmosphere/types';
import {
	G4_IDENTITY_VERSION,
	cross3,
	dot3,
	encodeCanonicalTuple,
	freezeContract,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeInteger,
	isPlainObject,
	isUnitVec3,
	isVec3,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type SurfaceSide = 'front' | 'back';

/** Lossless sentinel for the single implicit material group produced by V1 meshes. */
export const IMPLICIT_MATERIAL_GROUP = -1;

export type SurfaceFrame = {
	readonly normal: Vec3;
	readonly tangent: Vec3;
	readonly bitangent: Vec3;
};

export type SurfaceChart =
	| {
			readonly kind: 's1-chart';
			readonly chartId: string;
			readonly u: number;
			readonly v: number;
	  }
	| {
			readonly kind: 'triangle-barycentric';
			readonly barycentric: Vec3;
	  };

export type SurfaceAddress = {
	readonly identityVersion: 1;
	readonly occurrencePath: string;
	readonly meshRevision: string;
	readonly activeRange: number;
	/** Original material group; `-1` is distinct from explicit group `0`. */
	readonly group: number;
	readonly triangle: number;
	readonly side: SurfaceSide;
	readonly component: string;
	readonly chart: SurfaceChart;
	readonly position: Vec3;
	readonly geometricNormal: Vec3;
	readonly shadingNormal: Vec3;
	readonly frame: SurfaceFrame;
	readonly parity: 1 | -1;
	readonly coverageRevision: string;
};

/**
 * Cosine between a direction and the outward normal of the struck face.
 * `geometricNormal` follows the winding, so it points away from a `back` hit.
 */
export function sideCosine(
	address: Pick<SurfaceAddress, 'side' | 'geometricNormal'>,
	direction: Vec3,
): number {
	const n = address.geometricNormal;
	const cosine = n[0] * direction[0] + n[1] * direction[1] + n[2] * direction[2];
	return address.side === 'back' ? -cosine : cosine;
}

export type ScoreTieInterval = {
	readonly leafId: string;
	readonly domainKey: string;
	readonly start: number;
	readonly end: number;
};

export function validateSurfaceFrame(
	value: unknown,
	parity: unknown,
	path = '$',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-frame', 'A surface frame is required.'));
		return issues;
	}
	for (const key of ['normal', 'tangent', 'bitangent'] as const)
		if (!isUnitVec3(value[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-frame-axis', 'Frame axis must be a finite unit vector.'),
			);
	if (!issues.length) {
		const normal = value.normal as Vec3;
		const tangent = value.tangent as Vec3;
		const bitangent = value.bitangent as Vec3;
		if (Math.abs(dot3(normal, tangent)) > 1e-6)
			issues.push(
				issue(`${path}.tangent`, 'non-orthogonal-frame', 'Tangent must be orthogonal to normal.'),
			);
		if (Math.abs(dot3(normal, bitangent)) > 1e-6)
			issues.push(
				issue(
					`${path}.bitangent`,
					'non-orthogonal-frame',
					'Bitangent must be orthogonal to normal.',
				),
			);
		if (Math.abs(dot3(tangent, bitangent)) > 1e-6)
			issues.push(
				issue(
					`${path}.bitangent`,
					'non-orthogonal-frame',
					'Tangent and bitangent must be orthogonal.',
				),
			);
		const handed = dot3(cross3(tangent, bitangent), normal);
		const expected = parity === -1 ? -1 : 1;
		if (Math.abs(handed - expected) > 1e-6)
			issues.push(
				issue(
					`${path}.parity`,
					'frame-parity-mismatch',
					'Frame handedness must match surface parity.',
				),
			);
	}
	return issues;
}

export function validateSurfaceAddress(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-surface-address', 'A surface address is required.'));
		return issues;
	}
	if (value.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	if (!isNonEmptyString(value.occurrencePath))
		issues.push(
			issue(`${path}.occurrencePath`, 'invalid-occurrence-path', 'Occurrence path is required.'),
		);
	if (!isNonEmptyString(value.meshRevision))
		issues.push(
			issue(`${path}.meshRevision`, 'invalid-mesh-revision', 'Mesh revision is required.'),
		);
	for (const key of ['activeRange', 'triangle'] as const)
		if (!isNonNegativeInteger(value[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-index', `${key} must be a nonnegative safe integer.`),
			);
	if (!(isNonNegativeInteger(value.group) || value.group === IMPLICIT_MATERIAL_GROUP))
		issues.push(
			issue(
				`${path}.group`,
				'invalid-material-group',
				'group must be a nonnegative integer or the -1 implicit material group sentinel.',
			),
		);
	if (value.side !== 'front' && value.side !== 'back')
		issues.push(issue(`${path}.side`, 'invalid-side', 'Side must be front or back.'));
	if (!isNonEmptyString(value.component))
		issues.push(
			issue(`${path}.component`, 'invalid-component', 'Connected component is required.'),
		);
	if (!isVec3(value.position))
		issues.push(issue(`${path}.position`, 'invalid-position', 'World position must be finite.'));
	if (!isUnitVec3(value.geometricNormal))
		issues.push(
			issue(`${path}.geometricNormal`, 'invalid-normal', 'Geometric normal must be a unit vector.'),
		);
	if (!isUnitVec3(value.shadingNormal))
		issues.push(
			issue(`${path}.shadingNormal`, 'invalid-normal', 'Shading normal must be a unit vector.'),
		);
	if (value.parity !== 1 && value.parity !== -1)
		issues.push(issue(`${path}.parity`, 'invalid-parity', 'Parity must be 1 or -1.'));
	if (!isNonEmptyString(value.coverageRevision))
		issues.push(
			issue(
				`${path}.coverageRevision`,
				'invalid-coverage-revision',
				'Coverage revision is required.',
			),
		);
	const chart = value.chart;
	if (!isPlainObject(chart)) {
		issues.push(
			issue(`${path}.chart`, 'missing-chart', 'Chart or barycentric coordinates are required.'),
		);
	} else if (chart.kind === 's1-chart') {
		if (!isNonEmptyString(chart.chartId))
			issues.push(issue(`${path}.chart.chartId`, 'invalid-chart-id', 'Chart id is required.'));
		if (!isFiniteNumber(chart.u) || !isFiniteNumber(chart.v))
			issues.push(
				issue(`${path}.chart`, 'invalid-chart-coordinates', 'Chart coordinates must be finite.'),
			);
	} else if (chart.kind === 'triangle-barycentric') {
		if (!isVec3(chart.barycentric)) {
			issues.push(
				issue(`${path}.chart.barycentric`, 'invalid-barycentric', 'Barycentrics must be finite.'),
			);
		} else {
			if (chart.barycentric.some((entry) => entry < -1e-6))
				issues.push(
					issue(
						`${path}.chart.barycentric`,
						'negative-barycentric',
						'Barycentrics must be nonnegative.',
					),
				);
			if (Math.abs(chart.barycentric[0] + chart.barycentric[1] + chart.barycentric[2] - 1) > 1e-6)
				issues.push(
					issue(`${path}.chart.barycentric`, 'barycentric-sum', 'Barycentrics must sum to one.'),
				);
		}
	} else {
		issues.push(
			issue(
				`${path}.chart.kind`,
				'unknown-chart-kind',
				'Chart must be s1-chart or triangle-barycentric.',
			),
		);
	}
	for (const problem of validateSurfaceFrame(value.frame, value.parity, `${path}.frame`))
		issues.push(problem);
	return issues;
}

export function readSurfaceAddress(value: unknown, path = '$'): ValidationResult<SurfaceAddress> {
	return resultOf<SurfaceAddress>(validateSurfaceAddress(value, path), value);
}

export function surfaceAddressKey(address: SurfaceAddress): string {
	return encodeCanonicalTuple(['g4-surface-address/v1', address]);
}

export function validateScoreTieIntervals(intervals: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(intervals)) {
		issues.push(issue(path, 'missing-tie-intervals', 'Tie intervals must be a list.'));
		return issues;
	}
	const byDomain = new Map<string, { start: number; end: number; index: number }[]>();
	const keys = new Set<string>();
	intervals.forEach((raw, index) => {
		const base = `${path}[${index}]`;
		if (!isPlainObject(raw)) {
			issues.push(issue(base, 'invalid-tie-interval', 'Tie interval must be a plain object.'));
			return;
		}
		if (!isNonEmptyString(raw.leafId))
			issues.push(issue(`${base}.leafId`, 'invalid-leaf-id', 'Tie interval leaf id is required.'));
		if (!isNonEmptyString(raw.domainKey))
			issues.push(
				issue(`${base}.domainKey`, 'invalid-domain-key', 'Tie interval domain key is required.'),
			);
		if (!isFiniteNumber(raw.start))
			issues.push(issue(`${base}.start`, 'invalid-tie-bound', 'Tie start must be finite.'));
		if (!isFiniteNumber(raw.end))
			issues.push(issue(`${base}.end`, 'invalid-tie-bound', 'Tie end must be finite.'));
		if (isFiniteNumber(raw.start) && isFiniteNumber(raw.end)) {
			if (!(raw.end > raw.start))
				issues.push(issue(base, 'empty-tie-interval', 'Tie interval must have positive length.'));
			if (isNonEmptyString(raw.domainKey)) {
				const list = byDomain.get(raw.domainKey) ?? [];
				list.push({ start: raw.start, end: raw.end, index });
				byDomain.set(raw.domainKey, list);
			}
		}
		const key = encodeCanonicalTuple([raw.leafId, raw.domainKey, raw.start, raw.end]);
		if (keys.has(key))
			issues.push(issue(base, 'duplicate-tie-interval', 'Tie intervals must be unique.'));
		keys.add(key);
	});
	for (const [domainKey, list] of byDomain) {
		list.sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
		for (let i = 1; i < list.length; i += 1) {
			if (list[i]!.start < list[i - 1]!.end)
				issues.push(
					issue(
						`${path}[${list[i]!.index}]`,
						'overlapping-tie-interval',
						`Half-open intervals overlap in domain ${domainKey}.`,
					),
				);
		}
	}
	return issues;
}

/** Exact half-open `[start, end)` tie rule per domain, independent of input order. */
export function resolveHalfOpenScoreTie(
	intervals: readonly ScoreTieInterval[],
	coordinate: number,
	domainKey?: string,
): ValidationResult<ScoreTieInterval | null> {
	const issues = validateScoreTieIntervals(intervals);
	if (!isFiniteNumber(coordinate))
		issues.push(issue('$.coordinate', 'invalid-tie-coordinate', 'Tie coordinate must be finite.'));
	const domains = new Set(intervals.map((entry) => entry.domainKey));
	let resolvedDomain = domainKey;
	if (resolvedDomain === undefined) {
		if (domains.size !== 1)
			issues.push(
				issue(
					'$.domainKey',
					'missing-tie-domain',
					'A tie coordinate must name its domain when intervals span more than one domain.',
				),
			);
		else resolvedDomain = [...domains][0];
	}
	if (issues.length) return { ok: false, issues };
	const match = intervals.find(
		(entry) =>
			entry.domainKey === resolvedDomain && coordinate >= entry.start && coordinate < entry.end,
	);
	return { ok: true, value: match ? freezeContract(match) : null };
}

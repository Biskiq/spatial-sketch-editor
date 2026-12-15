/**
 * G4 · surface address and receiver measure.
 *
 * A surface address names the original evaluated triangle and its stable
 * coordinates. A measure adds world area, contact/coverage revision and support
 * error, and maps to zero or one eligible leaf plus exchange/display overlaps.
 * Accepted-snapshot contracts live in `snapshot.ts` and are re-exported here
 * for the stable address module API.
 */
import type { Vec3 } from '../atmosphere/types';
import {
	G4_IDENTITY_VERSION,
	cross3,
	dot3,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPositiveFinite,
	isUnitVec3,
	isVec3,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type {
	AcceptedRevision,
	AcceptedSnapshot,
	ContentDigest,
	ContentPin,
	ParticipantTransform,
	SessionIdentity,
} from './snapshot';
export {
	acceptedSnapshotKey,
	readAcceptedSnapshot,
	sameAcceptedSnapshot,
	validateAcceptedSnapshot,
} from './snapshot';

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
	/** Original active range/group and triangle before any derived subdivision. */
	readonly activeRange: number;
	/** Original material group; -1 is the implicit single-material group sentinel. */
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

export type CoverageState =
	| 'supported'
	| 'sampled-zero'
	| 'missing-coverage'
	| 'uncertain'
	| 'withheld';

export type SurfaceOverlap = {
	readonly key: string;
	readonly areaM2: number;
};

export type LeafBinding =
	| { readonly kind: 'eligible'; readonly leafId: string }
	| { readonly kind: 'none'; readonly reason: string };

export type SurfaceMeasure = {
	readonly identityVersion: 1;
	readonly address: SurfaceAddress;
	readonly geometricAreaM2: number;
	readonly coveredAreaM2: number;
	readonly contactRevision: string;
	readonly coverageRevision: string;
	readonly supportErrorM2: number;
	readonly coverage: CoverageState;
	readonly leaf: LeafBinding;
	readonly exchangeOverlaps: readonly SurfaceOverlap[];
	readonly displayOverlaps: readonly SurfaceOverlap[];
};

export function validateSurfaceFrame(
	value: unknown,
	parity: unknown,
	path = '$',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-frame', 'A surface frame is required.'));
		return issues;
	}
	const f = value as Record<string, unknown>;
	for (const key of ['normal', 'tangent', 'bitangent'] as const) {
		if (!isUnitVec3(f[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-frame-axis', 'Frame axis must be a finite unit vector.'),
			);
	}
	if (!issues.length) {
		const normal = f.normal as Vec3;
		const tangent = f.tangent as Vec3;
		const bitangent = f.bitangent as Vec3;
		if (Math.abs(dot3(normal, tangent)) > 1e-6)
			issues.push(
				issue(
					`${path}.tangent`,
					'non-orthogonal-frame',
					'Tangent must be orthogonal to the normal.',
				),
			);
		if (Math.abs(dot3(normal, bitangent)) > 1e-6)
			issues.push(
				issue(
					`${path}.bitangent`,
					'non-orthogonal-frame',
					'Bitangent must be orthogonal to the normal.',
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
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-surface-address', 'A surface address is required.'));
		return issues;
	}
	const a = value as Record<string, unknown>;
	if (a.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	if (!isNonEmptyString(a.occurrencePath))
		issues.push(
			issue(`${path}.occurrencePath`, 'invalid-occurrence-path', 'Occurrence path is required.'),
		);
	if (!isNonEmptyString(a.meshRevision))
		issues.push(
			issue(`${path}.meshRevision`, 'invalid-mesh-revision', 'Mesh revision is required.'),
		);
	for (const key of ['activeRange', 'triangle'] as const)
		if (!isNonNegativeInteger(a[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-index', `${key} must be a nonnegative integer.`),
			);
	if (!(isNonNegativeInteger(a.group) || a.group === IMPLICIT_MATERIAL_GROUP))
		issues.push(
			issue(
				`${path}.group`,
				'invalid-material-group',
				'group must be a nonnegative integer or the -1 implicit material group sentinel.',
			),
		);
	if (a.side !== 'front' && a.side !== 'back')
		issues.push(issue(`${path}.side`, 'invalid-side', 'Side must be front or back.'));
	if (!isNonEmptyString(a.component))
		issues.push(
			issue(`${path}.component`, 'invalid-component', 'Connected component is required.'),
		);
	if (!isVec3(a.position))
		issues.push(issue(`${path}.position`, 'invalid-position', 'World position must be finite.'));
	if (!isUnitVec3(a.geometricNormal))
		issues.push(
			issue(`${path}.geometricNormal`, 'invalid-normal', 'Geometric normal must be a unit vector.'),
		);
	if (!isUnitVec3(a.shadingNormal))
		issues.push(
			issue(`${path}.shadingNormal`, 'invalid-normal', 'Shading normal must be a unit vector.'),
		);
	if (a.parity !== 1 && a.parity !== -1)
		issues.push(issue(`${path}.parity`, 'invalid-parity', 'Parity must be 1 or -1.'));
	if (!isNonEmptyString(a.coverageRevision))
		issues.push(
			issue(
				`${path}.coverageRevision`,
				'invalid-coverage-revision',
				'Coverage revision is required.',
			),
		);
	const chart = a.chart as Record<string, unknown> | undefined;
	if (typeof chart !== 'object' || chart === null) {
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
		if (!isVec3(chart.barycentric))
			issues.push(
				issue(
					`${path}.chart.barycentric`,
					'invalid-barycentric',
					'Barycentric coordinates must be finite.',
				),
			);
		else {
			const b = chart.barycentric;
			if (b.some((entry) => entry < -1e-6))
				issues.push(
					issue(
						`${path}.chart.barycentric`,
						'negative-barycentric',
						'Triangle barycentrics must be nonnegative.',
					),
				);
			if (Math.abs(b[0] + b[1] + b[2] - 1) > 1e-6)
				issues.push(
					issue(
						`${path}.chart.barycentric`,
						'barycentric-sum',
						'Triangle barycentrics must sum to one.',
					),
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
	for (const problem of validateSurfaceFrame(a.frame, a.parity, `${path}.frame`))
		issues.push(problem);
	return issues;
}

export function readSurfaceAddress(value: unknown, path = '$'): ValidationResult<SurfaceAddress> {
	return resultOf<SurfaceAddress>(validateSurfaceAddress(value, path), value);
}

function validateOverlaps(
	value: unknown,
	measureArea: number,
	path: string,
	issues: ValidationIssue[],
) {
	if (!Array.isArray(value)) {
		issues.push(issue(path, 'missing-overlaps', 'Overlap list is required.'));
		return;
	}
	const keys = new Set<string>();
	value.forEach((entry, index) => {
		const o = entry as Record<string, unknown>;
		const base = `${path}[${index}]`;
		if (typeof o !== 'object' || o === null) {
			issues.push(issue(base, 'invalid-overlap', 'Overlap entry must be an object.'));
			return;
		}
		if (!isNonEmptyString(o.key))
			issues.push(issue(`${base}.key`, 'invalid-overlap-key', 'Overlap key is required.'));
		else if (keys.has(o.key))
			issues.push(issue(`${base}.key`, 'duplicate-overlap-key', 'Overlap keys must be unique.'));
		else keys.add(o.key);
		if (!isPositiveFinite(o.areaM2))
			issues.push(
				issue(
					`${base}.areaM2`,
					'invalid-overlap-area',
					'Overlap area must be positive and finite.',
				),
			);
		else if (o.areaM2 > measureArea + 1e-9)
			issues.push(
				issue(
					`${base}.areaM2`,
					'overlap-exceeds-measure',
					'Overlap area cannot exceed the covered area.',
				),
			);
	});
}

export function validateSurfaceMeasure(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-surface-measure', 'A surface measure is required.'));
		return issues;
	}
	const m = value as Record<string, unknown>;
	if (m.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	for (const problem of validateSurfaceAddress(m.address, `${path}.address`)) issues.push(problem);
	if (!isPositiveFinite(m.geometricAreaM2))
		issues.push(
			issue(
				`${path}.geometricAreaM2`,
				'invalid-geometric-area',
				'Geometric area must be positive and finite.',
			),
		);
	if (!isNonNegativeFinite(m.coveredAreaM2))
		issues.push(
			issue(
				`${path}.coveredAreaM2`,
				'invalid-covered-area',
				'Covered area must be finite and nonnegative.',
			),
		);
	if (
		isPositiveFinite(m.geometricAreaM2) &&
		isNonNegativeFinite(m.coveredAreaM2) &&
		m.coveredAreaM2 > m.geometricAreaM2 + 1e-9
	)
		issues.push(
			issue(
				`${path}.coveredAreaM2`,
				'covered-area-exceeds-geometric',
				'Covered area cannot exceed geometric area.',
			),
		);
	if (!isNonNegativeFinite(m.supportErrorM2))
		issues.push(
			issue(
				`${path}.supportErrorM2`,
				'invalid-support-error',
				'Support error must be finite and nonnegative.',
			),
		);
	if (
		isNonNegativeFinite(m.coveredAreaM2) &&
		isNonNegativeFinite(m.supportErrorM2) &&
		m.supportErrorM2 > m.coveredAreaM2 + 1e-9
	)
		issues.push(
			issue(
				`${path}.supportErrorM2`,
				'support-error-exceeds-covered',
				'Support error cannot exceed covered area.',
			),
		);
	if (!isNonEmptyString(m.contactRevision))
		issues.push(
			issue(`${path}.contactRevision`, 'invalid-contact-revision', 'Contact revision is required.'),
		);
	if (!isNonEmptyString(m.coverageRevision))
		issues.push(
			issue(
				`${path}.coverageRevision`,
				'invalid-coverage-revision',
				'Coverage revision is required.',
			),
		);
	else {
		const address = m.address as Record<string, unknown> | undefined;
		if (
			typeof address === 'object' &&
			address !== null &&
			address.coverageRevision !== m.coverageRevision
		)
			issues.push(
				issue(
					`${path}.coverageRevision`,
					'coverage-revision-mismatch',
					'Measure and address coverage revisions must match.',
				),
			);
	}
	const states: CoverageState[] = [
		'supported',
		'sampled-zero',
		'missing-coverage',
		'uncertain',
		'withheld',
	];
	if (!states.includes(m.coverage as CoverageState))
		issues.push(
			issue(`${path}.coverage`, 'unknown-coverage-state', 'Unknown surface coverage state.'),
		);
	const leaf = m.leaf as Record<string, unknown> | undefined;
	if (typeof leaf !== 'object' || leaf === null)
		issues.push(issue(`${path}.leaf`, 'missing-leaf-binding', 'A leaf binding is required.'));
	else if (leaf.kind === 'eligible') {
		if (!isNonEmptyString(leaf.leafId))
			issues.push(issue(`${path}.leaf.leafId`, 'invalid-leaf-id', 'Eligible leaf needs an id.'));
		if (m.coverage !== 'supported' && m.coverage !== 'sampled-zero')
			issues.push(
				issue(
					`${path}.leaf`,
					'leaf-on-uncovered-surface',
					'Only supported or sampled-zero domains map to an eligible leaf.',
				),
			);
	} else if (leaf.kind === 'none') {
		if (!isNonEmptyString(leaf.reason))
			issues.push(
				issue(`${path}.leaf.reason`, 'missing-leaf-reason', 'An ineligible leaf needs a reason.'),
			);
		if (m.coverage === 'supported' || m.coverage === 'sampled-zero')
			issues.push(
				issue(
					`${path}.leaf`,
					'positive-domain-without-leaf',
					'Supported or sampled-zero domains must map to an eligible leaf.',
				),
			);
	} else {
		issues.push(
			issue(`${path}.leaf.kind`, 'unknown-leaf-kind', 'Leaf binding must be eligible or none.'),
		);
	}
	if (m.coverage === 'missing-coverage') {
		if (isNonNegativeFinite(m.coveredAreaM2) && m.coveredAreaM2 !== 0)
			issues.push(
				issue(
					`${path}.coveredAreaM2`,
					'missing-coverage-with-area',
					'Missing coverage is not a positive measured domain.',
				),
			);
	}
	if (m.coverage === 'supported' || m.coverage === 'sampled-zero') {
		if (isNonNegativeFinite(m.coveredAreaM2) && !(m.coveredAreaM2 > 0))
			issues.push(
				issue(
					`${path}.coveredAreaM2`,
					'positive-domain-zero-area',
					'A covered leaf must have positive covered area.',
				),
			);
	}
	if (isNonNegativeFinite(m.coveredAreaM2)) {
		validateOverlaps(m.exchangeOverlaps, m.coveredAreaM2, `${path}.exchangeOverlaps`, issues);
		validateOverlaps(m.displayOverlaps, m.coveredAreaM2, `${path}.displayOverlaps`, issues);
	} else {
		validateOverlaps(
			m.exchangeOverlaps,
			Number.POSITIVE_INFINITY,
			`${path}.exchangeOverlaps`,
			issues,
		);
		validateOverlaps(
			m.displayOverlaps,
			Number.POSITIVE_INFINITY,
			`${path}.displayOverlaps`,
			issues,
		);
	}
	return issues;
}

export function readSurfaceMeasure(value: unknown, path = '$'): ValidationResult<SurfaceMeasure> {
	return resultOf<SurfaceMeasure>(validateSurfaceMeasure(value, path), value);
}

export function surfaceAddressKey(address: SurfaceAddress): string {
	return JSON.stringify([
		address.identityVersion,
		address.occurrencePath,
		address.meshRevision,
		address.activeRange,
		address.group,
		address.triangle,
		address.side,
		address.component,
		address.chart,
		address.position,
		address.geometricNormal,
		address.shadingNormal,
		address.frame,
		address.parity,
		address.coverageRevision,
	]);
}

/**
 * G4 · U receiver support and incident-event validation.
 *
 * Validates support geometry, coverage metadata and discriminated incident
 * payloads before store-level identity, provenance and evidence checks.
 */
import { IMPLICIT_MATERIAL_GROUP } from './address';
import {
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isRecord,
	isUnitVec3,
	isVec3,
	type ValidationIssue,
} from './contract';
import { validateSupportPolygon } from './u-receiver-geometry';
import {
	U_RESPONSE_FAMILIES,
	type UNormalizationStage,
	type UResponseFamily,
} from './u-receiver-types';

const SUPPORT_REGION_KINDS = ['s1-chart-polygon', 'triangle-barycentric-polygon'] as const;
const COVERAGE_STATES = ['supported', 'sampled-zero', 'missing-coverage', 'uncertain', 'withheld'];

function validateRegion(region: unknown, path: string, issues: ValidationIssue[]) {
	if (!isRecord(region)) {
		issues.push(issue(path, 'missing-u-support-region', 'Support region is required.'));
		return;
	}
	if (!SUPPORT_REGION_KINDS.includes(region.kind as (typeof SUPPORT_REGION_KINDS)[number]))
		issues.push(
			issue(`${path}.kind`, 'invalid-support-region-kind', 'Unknown support region kind.'),
		);
	if (region.kind === 's1-chart-polygon' && !isNonEmptyString(region.chartId))
		issues.push(issue(`${path}.chartId`, 'invalid-chart-id', 'S1 support needs a chart id.'));
	if (region.kind === 'triangle-barycentric-polygon') {
		if (region.chartId !== undefined)
			issues.push(
				issue(`${path}.chartId`, 'unexpected-chart-id', 'Barycentric support has no chart id.'),
			);
		for (const key of ['activeRange', 'triangle'] as const)
			if (!isNonNegativeInteger(region[key]))
				issues.push(
					issue(
						`${path}.${key}`,
						'invalid-support-triangle-identity',
						`Barycentric support needs an original ${key} index.`,
					),
				);
		if (!(isNonNegativeInteger(region.group) || region.group === IMPLICIT_MATERIAL_GROUP))
			issues.push(
				issue(
					`${path}.group`,
					'invalid-support-triangle-identity',
					'Barycentric support needs a nonnegative group or the -1 implicit group sentinel.',
				),
			);
	}
	validateSupportPolygon(
		region.vertices,
		`${path}.vertices`,
		issues,
		region.kind === 'triangle-barycentric-polygon',
	);
}

export function validateSupport(value: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-u-support', 'Store support is required.'));
		return;
	}
	const s = value as Record<string, unknown>;
	for (const key of [
		'leafId',
		'snapshotKey',
		'fieldGeneration',
		'responseGeneration',
		'materialGeneration',
		'frameGeneration',
	] as const)
		if (!isNonEmptyString(s[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-support-identity', `${key} is required on support.`),
			);
	if (!COVERAGE_STATES.includes(String(s.coverage)))
		issues.push(
			issue(`${path}.coverage`, 'unknown-coverage-state', 'Unknown support coverage state.'),
		);
	if (!isNonNegativeFinite(s.areaM2))
		issues.push(
			issue(
				`${path}.areaM2`,
				'invalid-support-area',
				'Support area must be finite and nonnegative.',
			),
		);
	if (!isNonNegativeFinite(s.supportErrorM2))
		issues.push(
			issue(
				`${path}.supportErrorM2`,
				'invalid-support-error',
				'Support error must be finite and nonnegative.',
			),
		);
	else if (isNonNegativeFinite(s.areaM2) && s.supportErrorM2 > s.areaM2 + 1e-9)
		issues.push(
			issue(
				`${path}.supportErrorM2`,
				'support-error-exceeds-area',
				'Support error cannot exceed support area.',
			),
		);
	if (
		(s.coverage === 'supported' || s.coverage === 'sampled-zero') &&
		isNonNegativeFinite(s.areaM2) &&
		!(s.areaM2 > 0)
	)
		issues.push(
			issue(`${path}.areaM2`, 'positive-support-zero-area', 'Covered support needs positive area.'),
		);
	if (s.coverage === 'missing-coverage' && isNonNegativeFinite(s.areaM2) && s.areaM2 !== 0)
		issues.push(
			issue(
				`${path}.areaM2`,
				'missing-coverage-with-area',
				'Missing coverage is not a measured support.',
			),
		);
	validateRegion(s.region, `${path}.region`, issues);
}

const NORMALIZATION_STAGES: readonly UNormalizationStage[] = [
	'per-root-mass',
	'per-root-density',
	'per-area-density',
];

function validateIncidentPayload(value: unknown, path: string, issues: ValidationIssue[]) {
	if (!isRecord(value)) {
		issues.push(issue(path, 'missing-u-incident', 'A discriminated incident payload is required.'));
		return;
	}
	if (value.kind === 'linear-rgb') {
		if (
			!isVec3(value.value) ||
			!(value.value as readonly number[]).every((entry) => isNonNegativeFinite(entry))
		)
			issues.push(
				issue(
					`${path}.value`,
					'invalid-incident-rgb',
					'Linear RGB incident value needs three finite nonnegative channels.',
				),
			);
		return;
	}
	if (value.kind === 'monochromatic') {
		if (!isFiniteNumber(value.wavelengthNm) || value.wavelengthNm < 380 || value.wavelengthNm > 780)
			issues.push(
				issue(
					`${path}.wavelengthNm`,
					'invalid-wavelength',
					'Wavelength must lie inside 380–780 nm.',
				),
			);
		if (!isNonNegativeFinite(value.value))
			issues.push(
				issue(
					`${path}.value`,
					'invalid-incident-value',
					'Monochromatic incident value must be finite and nonnegative.',
				),
			);
		return;
	}
	if (value.kind === 'coupled-spectral') {
		if (!Array.isArray(value.nodes) || value.nodes.length === 0)
			issues.push(
				issue(
					`${path}.nodes`,
					'missing-spectral-nodes',
					'Coupled spectral incident payload needs nodes.',
				),
			);
		else {
			let previous = Number.NEGATIVE_INFINITY;
			value.nodes.forEach((raw, index) => {
				const base = `${path}.nodes[${index}]`;
				const node = raw as Record<string, unknown> | undefined;
				if (!isRecord(node)) {
					issues.push(issue(base, 'invalid-spectral-node', 'Spectral node must be an object.'));
					return;
				}
				if (
					!isFiniteNumber(node.wavelengthNm) ||
					node.wavelengthNm < 380 ||
					node.wavelengthNm > 780
				)
					issues.push(
						issue(
							`${base}.wavelengthNm`,
							'invalid-wavelength',
							'Node wavelength must be inside 380–780 nm.',
						),
					);
				else if (!(node.wavelengthNm > previous))
					issues.push(
						issue(
							`${base}.wavelengthNm`,
							'spectral-node-order',
							'Spectral nodes must be strictly increasing.',
						),
					);
				if (isFiniteNumber(node.wavelengthNm)) previous = node.wavelengthNm;
				if (!isNonNegativeFinite(node.value))
					issues.push(
						issue(
							`${base}.value`,
							'invalid-incident-value',
							'Spectral node value must be finite and nonnegative.',
						),
					);
			});
		}
		return;
	}
	issues.push(
		issue(
			`${path}.kind`,
			'unknown-u-incident-kind',
			'Incident payload kind must be linear-rgb, monochromatic or coupled-spectral.',
		),
	);
}

export function validateExactEvent(event: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof event !== 'object' || event === null) {
		issues.push(issue(path, 'invalid-u-event', 'A U event must be an object.'));
		return;
	}
	const e = event as Record<string, unknown>;
	if (!isUnitVec3(e.incomingDirection))
		issues.push(
			issue(
				`${path}.incomingDirection`,
				'invalid-incoming-direction',
				'Incoming direction must be a unit vector.',
			),
		);
	if (e.measure !== 'mass' && e.measure !== 'density')
		issues.push(issue(`${path}.measure`, 'invalid-u-measure', 'measure must be mass or density.'));
	validateIncidentPayload(e.incident, `${path}.incident`, issues);
	if (!isNonNegativeFinite(e.spectralWeight))
		issues.push(
			issue(
				`${path}.spectralWeight`,
				'invalid-spectral-weight',
				'Spectral weight must be finite and nonnegative.',
			),
		);
	if (!NORMALIZATION_STAGES.includes(e.normalizationStage as UNormalizationStage))
		issues.push(
			issue(
				`${path}.normalizationStage`,
				'invalid-normalization-stage',
				'Normalization stage must be per-root-mass, per-root-density or per-area-density.',
			),
		);
	for (const key of ['sourceId', 'historyId', 'eventId', 'rootKey'] as const)
		if (!isNonEmptyString(e[key]))
			issues.push(issue(`${path}.${key}`, 'invalid-u-event-identity', `${key} is required.`));
	if (!U_RESPONSE_FAMILIES.includes(e.eventFamily as UResponseFamily))
		issues.push(issue(`${path}.eventFamily`, 'invalid-u-family', 'Unknown U response family.'));
}

export function validateEventPayloadMatchesSpectral(
	events: readonly unknown[],
	spectral: unknown,
	path: string,
	issues: ValidationIssue[],
) {
	const model = spectral as Record<string, unknown> | undefined;
	if (!model) return;
	events.forEach((raw, index) => {
		if (!isRecord(raw) || !isRecord(raw.incident)) return;
		const incident = raw.incident as Record<string, unknown>;
		const base = `${path}[${index}].incident`;
		if (model.kind === 'rgb') {
			if (incident.kind !== 'linear-rgb')
				issues.push(
					issue(
						`${base}.kind`,
						'rgb-event-payload-mismatch',
						'An RGB store carries linear-rgb events.',
					),
				);
		} else if (model.kind === 'monochromatic') {
			if (incident.kind !== 'monochromatic')
				issues.push(
					issue(
						`${base}.kind`,
						'monochromatic-event-mismatch',
						'A monochromatic store carries monochromatic events.',
					),
				);
			else if (incident.wavelengthNm !== model.wavelengthNm)
				issues.push(
					issue(
						`${base}.wavelengthNm`,
						'monochromatic-event-mismatch',
						'Event wavelength must match the monochromatic model.',
					),
				);
		} else if (model.kind === 'coupled-spectral' && incident.kind !== 'coupled-spectral')
			issues.push(
				issue(
					`${base}.kind`,
					'spectral-event-missing-wavelength',
					'A coupled spectral store needs conditioned spectral event nodes.',
				),
			);
	});
}

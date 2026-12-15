/**
 * G4 · U receiver query and store validation.
 *
 * Validates surface binding, leaf, snapshot, field/response/material/frame
 * generations, support polygon/coverage and exact events before any support
 * decision or evaluation.
 */
import { validateSurfaceAddress } from './address';
import {
	assertValid,
	freezeContract,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isRecord,
	isUnitVec3,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import { validateCoverageMask } from './coverage';
import { validateMomentRequirements } from './moment-validation';
import { validateSupportPolygon } from './u-receiver-geometry';
import {
	U_RECEIVER_CONTRACT_NAME,
	U_RECEIVER_CONTRACT_VERSION,
	U_RESPONSE_FAMILIES,
	type UReceiverQuery,
	type UReceiverStore,
	type UResponseFamily,
} from './u-receiver-types';
import { validateFieldUnits, validateSpectralModel } from './units';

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
		for (const key of ['activeRange', 'group', 'triangle'] as const)
			if (!isNonNegativeInteger(region[key]))
				issues.push(
					issue(
						`${path}.${key}`,
						'invalid-support-triangle-identity',
						`Barycentric support needs an original ${key} index.`,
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

function validateSupport(value: unknown, path: string, issues: ValidationIssue[]) {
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

function validateExactEvent(event: unknown, path: string, issues: ValidationIssue[]) {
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
	if (!isNonNegativeFinite(e.incidentScore))
		issues.push(
			issue(
				`${path}.incidentScore`,
				'invalid-incident-score',
				'Incident score must be finite and nonnegative.',
			),
		);
	if (
		e.wavelengthNm !== null &&
		(!isFiniteNumber(e.wavelengthNm) || e.wavelengthNm < 380 || e.wavelengthNm > 780)
	)
		issues.push(
			issue(
				`${path}.wavelengthNm`,
				'invalid-wavelength',
				'Wavelength must be null or inside 380–780 nm.',
			),
		);
	if (!isNonNegativeFinite(e.spectralWeight))
		issues.push(
			issue(
				`${path}.spectralWeight`,
				'invalid-spectral-weight',
				'Spectral weight must be finite and nonnegative.',
			),
		);
	if (!isNonEmptyString(e.sourceId))
		issues.push(issue(`${path}.sourceId`, 'invalid-source-id', 'Source id is required.'));
	if (!isNonEmptyString(e.historyId))
		issues.push(issue(`${path}.historyId`, 'invalid-history-id', 'History id is required.'));
	if (!U_RESPONSE_FAMILIES.includes(e.eventFamily as UResponseFamily))
		issues.push(issue(`${path}.eventFamily`, 'invalid-u-family', 'Unknown U response family.'));
}

function validateEventWavelength(
	events: readonly unknown[],
	spectral: unknown,
	path: string,
	issues: ValidationIssue[],
) {
	const model = spectral as Record<string, unknown> | undefined;
	if (!model) return;
	events.forEach((raw, index) => {
		const event = raw as Record<string, unknown> | undefined;
		const base = `${path}[${index}].wavelengthNm`;
		if (!event) return;
		if (model.kind === 'rgb' && event.wavelengthNm !== null)
			issues.push(
				issue(base, 'rgb-event-has-wavelength', 'An RGB store uses wavelength-neutral events.'),
			);
		if (model.kind === 'monochromatic' && event.wavelengthNm !== model.wavelengthNm)
			issues.push(
				issue(
					base,
					'monochromatic-event-mismatch',
					'Event wavelength must match the monochromatic model.',
				),
			);
		if (model.kind === 'coupled-spectral' && event.wavelengthNm === null)
			issues.push(
				issue(
					base,
					'spectral-event-missing-wavelength',
					'A coupled spectral store needs conditioned event wavelengths.',
				),
			);
	});
}

function validateQueryIdentity(
	q: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
) {
	for (const key of [
		'leafId',
		'snapshotKey',
		'fieldGeneration',
		'responseGeneration',
		'materialGeneration',
		'frameGeneration',
	] as const)
		if (!isNonEmptyString(q[key]))
			issues.push(issue(`${path}.${key}`, 'invalid-u-identity', `${key} is required.`));
	if (typeof q.address !== 'object' || q.address === null)
		issues.push(issue(`${path}.address`, 'missing-address', 'A surface address is required.'));
	else
		for (const problem of validateSurfaceAddress(q.address, `${path}.address`))
			issues.push(problem);
	if (!isUnitVec3(q.outgoingDirection))
		issues.push(
			issue(
				`${path}.outgoingDirection`,
				'invalid-outgoing-direction',
				'Outgoing direction must be a unit vector.',
			),
		);
	for (const problem of validateSpectralModel(q.spectral, `${path}.spectral`)) issues.push(problem);
	for (const problem of validateFieldUnits(q.units, `${path}.units`)) issues.push(problem);
}

function validateQueryFamilyAndMoments(
	q: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
) {
	if (!U_RESPONSE_FAMILIES.includes(q.family as UResponseFamily))
		issues.push(issue(`${path}.family`, 'invalid-u-family', 'Unknown U response family.'));
	if (q.sourceFilter !== null) {
		if (!Array.isArray(q.sourceFilter) || !q.sourceFilter.every(isNonEmptyString))
			issues.push(
				issue(
					`${path}.sourceFilter`,
					'invalid-source-filter',
					'Source filter must be null or a list of source ids.',
				),
			);
		else if (new Set(q.sourceFilter).size !== q.sourceFilter.length)
			issues.push(
				issue(
					`${path}.sourceFilter`,
					'duplicate-source-filter',
					'Source filter ids must be unique.',
				),
			);
		else if (q.sourceFilter.length === 0)
			issues.push(
				issue(
					`${path}.sourceFilter`,
					'empty-source-filter',
					'Source filter must name at least one source or be null for all sources.',
				),
			);
	}
	validateMomentRequirements(q.requiredMoments, `${path}.requiredMoments`, issues, {
		requireNonEmpty: true,
		missingCode: 'missing-moment-requirements',
		missingMessage: 'Query must declare at least one required moment.',
	});
	const moments = Array.isArray(q.requiredMoments) ? (q.requiredMoments as string[]) : [];
	if (
		q.family === 'lambert-explicit' &&
		!moments.some((m) => ['incident-power', 'incident-rgb', 'spectral-incident-basis'].includes(m))
	)
		issues.push(
			issue(
				`${path}.requiredMoments`,
				'missing-lambert-moment',
				'Lambert query needs an incident power, RGB or spectral basis moment.',
			),
		);
	if (
		q.family === 'coupled-dielectric-diffuse' &&
		!moments.includes('coupled-dielectric-incident-factor')
	)
		issues.push(
			issue(
				`${path}.requiredMoments`,
				'missing-coupled-moment',
				'Coupled dielectric diffuse query needs its incident factor moment.',
			),
		);
	if (q.family === 'charlie-sheen-layered' && !moments.includes('charlie-joint-events'))
		issues.push(
			issue(
				`${path}.requiredMoments`,
				'missing-sheen-moment',
				'Charlie sheen query needs joint directional events.',
			),
		);
}

export function validateUReceiverQuery(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-u-query', 'A U receiver query is required.'));
		return issues;
	}
	const q = value as Record<string, unknown>;
	if (q.contract !== U_RECEIVER_CONTRACT_NAME)
		issues.push(
			issue(`${path}.contract`, 'unsupported-u-contract', 'Unsupported U receiver contract name.'),
		);
	if (q.version !== U_RECEIVER_CONTRACT_VERSION)
		issues.push(
			issue(
				`${path}.version`,
				'unsupported-u-contract-version',
				'Unsupported U receiver contract version.',
			),
		);
	validateQueryIdentity(q, path, issues);
	validateQueryFamilyAndMoments(q, path, issues);
	return issues;
}

export function readUReceiverQuery(value: unknown, path = '$'): ValidationResult<UReceiverQuery> {
	return resultOf<UReceiverQuery>(validateUReceiverQuery(value, path), value);
}

function validateStoreFamilies(
	s: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
) {
	const families = s.families;
	if (!Array.isArray(families) || families.length === 0) {
		issues.push(
			issue(
				`${path}.families`,
				'missing-u-families',
				'A U store must declare at least one family.',
			),
		);
		return;
	}
	const seen = new Set<string>();
	families.forEach((family, index) => {
		if (!U_RESPONSE_FAMILIES.includes(family as UResponseFamily))
			issues.push(
				issue(`${path}.families[${index}]`, 'invalid-u-family', 'Unknown U response family.'),
			);
		if (seen.has(String(family)))
			issues.push(
				issue(`${path}.families[${index}]`, 'duplicate-u-family', 'Families must be unique.'),
			);
		seen.add(String(family));
	});
}

function validateStoreIdentityAndSupport(
	s: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
) {
	if (typeof s.address !== 'object' || s.address === null)
		issues.push(issue(`${path}.address`, 'missing-address', 'A surface address is required.'));
	else
		for (const problem of validateSurfaceAddress(s.address, `${path}.address`))
			issues.push(problem);
	for (const key of [
		'leafId',
		'snapshotKey',
		'fieldGeneration',
		'responseGeneration',
		'materialGeneration',
		'frameGeneration',
	] as const)
		if (!isNonEmptyString(s[key]))
			issues.push(issue(`${path}.${key}`, 'invalid-u-identity', `${key} is required.`));
	validateSupport(s.support, `${path}.support`, issues);
	const support = s.support as Record<string, unknown> | undefined;
	if (typeof support === 'object' && support !== null) {
		for (const key of [
			'leafId',
			'snapshotKey',
			'fieldGeneration',
			'responseGeneration',
			'materialGeneration',
			'frameGeneration',
		] as const)
			if (isNonEmptyString(s[key]) && isNonEmptyString(support[key]) && s[key] !== support[key])
				issues.push(
					issue(
						`${path}.support.${key}`,
						'support-store-identity-mismatch',
						`Support ${key} must match the store.`,
					),
				);
	}
	const address = s.address;
	if (isRecord(address) && isRecord(support) && isRecord(support.region)) {
		const chart = address.chart;
		const region = support.region;
		if (region.kind === 's1-chart-polygon') {
			if (!isRecord(chart) || chart.kind !== 's1-chart' || chart.chartId !== region.chartId)
				issues.push(
					issue(
						`${path}.support.region`,
						'support-region-chart-mismatch',
						'S1 support region must match the store chart.',
					),
				);
		} else if (region.kind === 'triangle-barycentric-polygon') {
			if (!isRecord(chart) || chart.kind !== 'triangle-barycentric')
				issues.push(
					issue(
						`${path}.support.region`,
						'support-region-chart-mismatch',
						'Barycentric support region requires a triangle-barycentric store address.',
					),
				);
			else if (
				address.activeRange !== region.activeRange ||
				address.group !== region.group ||
				address.triangle !== region.triangle
			)
				issues.push(
					issue(
						`${path}.support.region`,
						'support-region-triangle-mismatch',
						'Barycentric support region must match the store original triangle.',
					),
				);
		}
	}
}

function validateCoverageEvidence(
	s: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
) {
	if (!Array.isArray(s.events) || !isRecord(s.support)) return;
	const positive = s.events.some(
		(event) => isRecord(event) && isFiniteNumber(event.incidentScore) && event.incidentScore > 0,
	);
	const coverage = s.support.coverage;
	if (coverage === 'sampled-zero' && positive)
		issues.push(
			issue(
				`${path}.events`,
				'sampled-zero-incident-evidence',
				'Sampled-zero support cannot carry positive incident evidence.',
			),
		);
	else if (coverage === 'supported' && !positive)
		issues.push(
			issue(
				`${path}.events`,
				'supported-without-incident-evidence',
				'Supported coverage needs positive incident evidence or sampled-zero coverage.',
			),
		);
	else if (coverage !== 'supported' && coverage !== 'sampled-zero' && positive)
		issues.push(
			issue(
				`${path}.events`,
				'unavailable-coverage-with-incident-evidence',
				'Unavailable coverage cannot carry positive incident evidence.',
			),
		);
}

function validateStoreEvents(s: Record<string, unknown>, path: string, issues: ValidationIssue[]) {
	for (const problem of validateSpectralModel(s.spectral, `${path}.spectral`)) issues.push(problem);
	for (const problem of validateFieldUnits(s.units, `${path}.units`)) issues.push(problem);
	validateStoreFamilies(s, path, issues);
	if (!isNonEmptyString(s.replayManifestKey))
		issues.push(
			issue(
				`${path}.replayManifestKey`,
				'invalid-replay-key',
				'A replay manifest key is required.',
			),
		);
	if (typeof s.jointSheenQualified !== 'boolean')
		issues.push(
			issue(
				`${path}.jointSheenQualified`,
				'invalid-sheen-qualification',
				'Joint sheen qualification must be boolean.',
			),
		);
	validateMomentRequirements(s.availableMoments, `${path}.availableMoments`, issues, {
		requireNonEmpty: true,
		missingCode: 'missing-moment-requirements',
		missingMessage: 'A store must declare available moments.',
	});
	for (const problem of validateCoverageMask(s.coverage, `${path}.coverage`)) issues.push(problem);
	if (s.events === null) return;
	if (!Array.isArray(s.events)) {
		issues.push(
			issue(`${path}.events`, 'invalid-u-events', 'Events must be a list or null for replay-only.'),
		);
		return;
	}
	s.events.forEach((event, index) => {
		validateExactEvent(event, `${path}.events[${index}]`, issues);
	});
	validateEventWavelength(s.events, s.spectral, `${path}.events`, issues);
	const declared = new Set(Array.isArray(s.families) ? s.families.map(String) : []);
	s.events.forEach((event, index) => {
		const family = (event as Record<string, unknown> | undefined)?.eventFamily;
		if (typeof family === 'string' && !declared.has(family))
			issues.push(
				issue(
					`${path}.events[${index}].eventFamily`,
					'undeclared-u-family',
					'Event family is not declared by the store.',
				),
			);
	});
	validateCoverageEvidence(s, path, issues);
}

export function validateUReceiverStore(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-u-store', 'A U receiver store is required.'));
		return issues;
	}
	const s = value as Record<string, unknown>;
	if (s.contract !== U_RECEIVER_CONTRACT_NAME)
		issues.push(
			issue(`${path}.contract`, 'unsupported-u-contract', 'Unsupported U receiver contract name.'),
		);
	if (s.version !== U_RECEIVER_CONTRACT_VERSION)
		issues.push(
			issue(
				`${path}.version`,
				'unsupported-u-contract-version',
				'Unsupported U receiver contract version.',
			),
		);
	validateStoreIdentityAndSupport(s, path, issues);
	validateStoreEvents(s, path, issues);
	return issues;
}

export function readUReceiverStore(value: unknown, path = '$'): ValidationResult<UReceiverStore> {
	return resultOf<UReceiverStore>(validateUReceiverStore(value, path), value);
}

export function createUReceiverQuery(value: UReceiverQuery): UReceiverQuery {
	return freezeContract(assertValid('UReceiverQuery', readUReceiverQuery(value)));
}

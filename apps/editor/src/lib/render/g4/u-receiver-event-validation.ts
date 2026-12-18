/**
 * G4 Stage 3b · explicit U incident-event validation and coverage agreement.
 *
 * Every source event keeps its exact direction, side, family and event id.
 * Coverage is an explicit state that must agree with incident evidence:
 * `sampled-zero` forbids positive events, `supported` requires at least one
 * positive event, and `unavailable` forbids positive evidence.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM } from '../transport/spectrum';
import {
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isPlainObject,
	isUnitVec3,
	isVec3,
	type ValidationIssue,
} from './contract';
import type { DiffuseResponseFamily, ResponseDescriptor } from './response-types';
import type {
	UReceiverCoverageState,
	UReceiverIncidentEvent,
	UReceiverSide,
} from './u-receiver-types';

const KNOWN_FAMILIES: readonly DiffuseResponseFamily[] = [
	'lambert-uncoupled',
	'coupled-dielectric-diffuse',
	'charlie-sheen-layered',
];

export function isKnownUReceiverFamily(value: unknown): value is DiffuseResponseFamily {
	return KNOWN_FAMILIES.includes(value as DiffuseResponseFamily);
}

export function validateUReceiverSide(value: unknown, path: string): ValidationIssue[] {
	if (value !== 'front' && value !== 'back')
		return [issue(path, 'invalid-side', 'Side must be front or back.')];
	return [];
}

export function validateUReceiverEvent(
	value: unknown,
	path: string,
	descriptor?: ResponseDescriptor,
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'invalid-u-event', 'A U incident event must be an object.'));
		return issues;
	}
	if (!isNonEmptyString(value.eventId))
		issues.push(issue(`${path}.eventId`, 'invalid-event-id', 'Event id must be nonempty.'));
	if (!isNonEmptyString(value.sourceId))
		issues.push(issue(`${path}.sourceId`, 'invalid-source-id', 'Source id must be nonempty.'));
	if (!isKnownUReceiverFamily(value.family))
		issues.push(
			issue(`${path}.family`, 'unknown-response-family', 'Unknown incident event family.'),
		);
	issues.push(...validateUReceiverSide(value.side, `${path}.side`));
	if (!isUnitVec3(value.direction)) {
		issues.push(
			issue(
				`${path}.direction`,
				'invalid-event-direction',
				'Event direction must be a finite unit vector.',
			),
		);
	} else if (value.direction[2] <= 0) {
		issues.push(
			issue(
				`${path}.direction`,
				'below-horizon-direction',
				'Event direction must point into the local upper hemisphere.',
			),
		);
	}
	if (!isNonNegativeFinite(value.power))
		issues.push(
			issue(`${path}.power`, 'invalid-power', 'Event power must be finite and nonnegative.'),
		);
	if (descriptor && value.family !== descriptor.family)
		issues.push(
			issue(
				`${path}.family`,
				'family-evidence-mismatch',
				'Exact incident evidence must match the resolved response family.',
			),
		);
	if (value.kind === 'rgb') {
		if (!isVec3(value.linearRgb) || value.linearRgb.some((entry) => entry < 0))
			issues.push(
				issue(
					`${path}.linearRgb`,
					'invalid-linear-rgb',
					'Linear RGB must be three finite nonnegative values.',
				),
			);
		if (descriptor && descriptor.spectral.kind !== 'rgb')
			issues.push(
				issue(
					`${path}.kind`,
					'rgb-event-for-spectral-descriptor',
					'RGB events require an RGB spectral descriptor.',
				),
			);
		return issues;
	}
	if (value.kind === 'spectral') {
		if (
			!isFiniteNumber(value.wavelengthNm) ||
			value.wavelengthNm < LAMBDA_MIN_NM ||
			value.wavelengthNm > LAMBDA_MAX_NM
		) {
			issues.push(
				issue(
					`${path}.wavelengthNm`,
					'wavelength-out-of-range',
					'Wavelength must lie in the pinned 380–780 nm domain.',
				),
			);
		} else if (
			descriptor?.spectral.kind === 'monochromatic' &&
			Math.abs(value.wavelengthNm - descriptor.spectral.wavelengthNm) > 1e-9
		) {
			issues.push(
				issue(
					`${path}.wavelengthNm`,
					'monochromatic-wavelength-mismatch',
					'Event wavelength must match the monochromatic descriptor.',
				),
			);
		}
		if (!isNonNegativeFinite(value.measure))
			issues.push(
				issue(
					`${path}.measure`,
					'invalid-measure',
					'Event measure must be finite and nonnegative.',
				),
			);
		if (descriptor && descriptor.spectral.kind === 'rgb')
			issues.push(
				issue(
					`${path}.kind`,
					'spectral-event-for-rgb-descriptor',
					'Spectral events require a spectral descriptor.',
				),
			);
		return issues;
	}
	issues.push(issue(`${path}.kind`, 'unknown-event-kind', 'Event kind must be rgb or spectral.'));
	return issues;
}

export function uReceiverEventIsPositive(event: UReceiverIncidentEvent): boolean {
	if (event.power > 0) return true;
	if (event.kind === 'rgb') return event.linearRgb.some((value) => value > 0);
	return event.measure > 0;
}

export function validateUReceiverCoverageAgreement(
	value: unknown,
	events: readonly UReceiverIncidentEvent[],
	path: string,
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (value !== 'supported' && value !== 'sampled-zero' && value !== 'unavailable') {
		issues.push(
			issue(
				path,
				'unknown-coverage-state',
				'Coverage must be supported, sampled-zero or unavailable.',
			),
		);
		return issues;
	}
	const coverage = value as UReceiverCoverageState;
	const positiveCount = events.filter(uReceiverEventIsPositive).length;
	if (coverage === 'supported' && positiveCount === 0)
		issues.push(
			issue(
				path,
				'coverage-evidence-mismatch',
				'Supported coverage requires at least one positive incident event.',
			),
		);
	if (coverage === 'sampled-zero' && positiveCount > 0)
		issues.push(
			issue(
				path,
				'coverage-evidence-mismatch',
				'Sampled-zero coverage forbids positive incident events.',
			),
		);
	if (coverage === 'unavailable' && positiveCount > 0)
		issues.push(
			issue(
				path,
				'coverage-evidence-mismatch',
				'Unavailable coverage forbids positive incident evidence.',
			),
		);
	return issues;
}

export function validateUReceiverEventSide(
	event: UReceiverIncidentEvent,
	side: UReceiverSide,
	path: string,
): ValidationIssue[] {
	if (event.side !== side)
		return [
			issue(
				`${path}.side`,
				'event-side-mismatch',
				'Incident event side must match its support side.',
			),
		];
	return [];
}

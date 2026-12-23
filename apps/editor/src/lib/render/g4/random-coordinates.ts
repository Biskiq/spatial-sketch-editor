/**
 * G4 · typed random coordinates, dimension map and launch identity keys.
 *
 * Jobs, workers, chunks and scheduling order never enter a random coordinate.
 * All keys use the global collision-free canonical tuple codec.
 */
import {
	G4_DIMENSION_MAP_VERSION,
	encodeCanonicalElement,
	encodeCanonicalTuple,
	joinCanonicalTuple,
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	isPlainObject,
	type G4IdentityVersion,
	type ValidationIssue,
} from './contract';

export const SAMPLING_PURPOSES = [
	'discovery',
	'split-a',
	'split-b',
	'training',
	'validation',
	'estimation',
	'external-audit',
] as const;

export type SamplingPurpose = (typeof SAMPLING_PURPOSES)[number];
export type PilotSamplingPurpose = 'discovery' | 'split-a' | 'split-b' | 'training' | 'validation';

export type ProposalOrigin =
	| { readonly kind: 'analytic-fixed' }
	| {
			readonly kind: 'frozen-pilot';
			readonly pilotPurpose: PilotSamplingPurpose;
			readonly pilotMeasurementEpoch: string;
			readonly pilotDesignEpoch: string;
			readonly pilotRandomizationIds: readonly string[];
	  }
	| {
			readonly kind: 'in-sample-fitted';
			readonly fittedMeasurementEpoch: string;
	  };

export function isEstimationPurpose(purpose: SamplingPurpose): boolean {
	return purpose === 'estimation' || purpose === 'external-audit';
}

/** Validate proposal origin and enforce independent frozen estimation epoch separation. */
export function validateProposalOrigin(
	origin: unknown,
	context: {
		readonly purpose: unknown;
		readonly measurementEpoch: unknown;
		readonly proposalEpoch: unknown;
		readonly designEpoch: unknown;
		readonly randomizationIds: ReadonlySet<string>;
	},
	path: string,
	issues: ValidationIssue[],
): void {
	const isEst =
		typeof context.purpose === 'string' && isEstimationPurpose(context.purpose as SamplingPurpose);
	if (
		isEst &&
		isNonEmptyString(context.proposalEpoch) &&
		isNonEmptyString(context.measurementEpoch) &&
		context.proposalEpoch === context.measurementEpoch
	) {
		issues.push(
			issue(
				`${path.replace(/\.proposalOrigin$/, '')}.proposalEpoch`,
				'proposal-epoch-collides-with-measurement-epoch',
				'Estimation proposalEpoch must be frozen independently from measurementEpoch.',
			),
		);
	}
	if (origin === undefined) return;
	if (!isPlainObject(origin)) {
		issues.push(issue(path, 'invalid-proposal-origin', 'proposalOrigin must be a plain object.'));
		return;
	}
	if (origin.kind === 'analytic-fixed') return;
	if (origin.kind === 'in-sample-fitted') {
		if (!isNonEmptyString(origin.fittedMeasurementEpoch))
			issues.push(
				issue(
					`${path}.fittedMeasurementEpoch`,
					'invalid-fitted-epoch',
					'fittedMeasurementEpoch must be nonempty.',
				),
			);
		if (isEst)
			issues.push(
				issue(
					path,
					'self-fitted-estimation-epoch',
					'A proposal fitted on its own reported samples cannot enter independent estimation.',
				),
			);
		return;
	}
	if (origin.kind === 'frozen-pilot') {
		const validPilots: readonly string[] = [
			'discovery',
			'split-a',
			'split-b',
			'training',
			'validation',
		];
		if (!isNonEmptyString(origin.pilotPurpose) || !validPilots.includes(origin.pilotPurpose))
			issues.push(
				issue(
					`${path}.pilotPurpose`,
					'invalid-pilot-purpose',
					'pilotPurpose must be discovery, split-a, split-b, training or validation.',
				),
			);
		if (!isNonEmptyString(origin.pilotMeasurementEpoch))
			issues.push(
				issue(
					`${path}.pilotMeasurementEpoch`,
					'invalid-pilot-epoch',
					'pilotMeasurementEpoch is required.',
				),
			);
		if (!isNonEmptyString(origin.pilotDesignEpoch))
			issues.push(
				issue(
					`${path}.pilotDesignEpoch`,
					'invalid-pilot-design-epoch',
					'pilotDesignEpoch is required.',
				),
			);
		const hasValidPilotRids =
			Array.isArray(origin.pilotRandomizationIds) &&
			origin.pilotRandomizationIds.length > 0 &&
			origin.pilotRandomizationIds.every(isNonEmptyString);
		if (!hasValidPilotRids) {
			issues.push(
				issue(
					`${path}.pilotRandomizationIds`,
					'invalid-pilot-randomizations',
					'pilotRandomizationIds must be nonempty strings.',
				),
			);
		}
		if (isEst) {
			if (origin.pilotMeasurementEpoch === context.measurementEpoch)
				issues.push(
					issue(
						`${path}.pilotMeasurementEpoch`,
						'self-fitted-estimation-epoch',
						'Frozen pilot measurementEpoch cannot equal reported estimation measurementEpoch.',
					),
				);
			if (origin.pilotDesignEpoch === context.designEpoch)
				issues.push(
					issue(
						`${path}.pilotDesignEpoch`,
						'shared-pilot-design-epoch',
						'Frozen pilot designEpoch cannot equal reported estimation designEpoch.',
					),
				);
			if (hasValidPilotRids) {
				for (const rid of origin.pilotRandomizationIds as readonly string[]) {
					if (context.randomizationIds.has(rid))
						issues.push(
							issue(
								`${path}.pilotRandomizationIds`,
								'shared-pilot-randomization',
								`Pilot randomization "${rid}" cannot be reused for reported estimation.`,
							),
						);
				}
			}
		}
		return;
	}
	issues.push(issue(`${path}.kind`, 'unknown-proposal-origin', 'Unknown proposalOrigin kind.'));
}

export const RANDOM_ROLES = [
	'source-sample',
	'proposal',
	'resample',
	'bounce',
	'roulette',
	'split',
	'replay',
] as const;

export type RandomRole = (typeof RANDOM_ROLES)[number];

export type LaunchIdentity = {
	readonly measurementEpoch: string;
	readonly sourceId: string;
	readonly replicateId: string;
	readonly ordinal: number;
};

export type RandomCoordinate = {
	readonly identityVersion: G4IdentityVersion;
	readonly planKey: string;
	readonly sourceId: string;
	readonly purpose: SamplingPurpose;
	readonly role: RandomRole;
	readonly designEpoch: string;
	readonly randomizationId: string;
	readonly proposalEpoch: string;
	readonly replicateId: string;
	readonly sequenceId: string;
	readonly ordinal: number;
	readonly lane: number;
	readonly splitAncestry: readonly number[];
	readonly bounce: number;
	readonly eventDimension: number;
	readonly rejectionAttempt: number;
};

export const LAUNCH_DIMENSION_SLOTS = [
	'source-position-u',
	'source-position-v',
	'source-direction-u',
	'source-direction-v',
	'wavelength',
	'proposal-choice',
	'rejection-tag',
	'launch-fallback',
] as const;

export type LaunchDimensionSlot = (typeof LAUNCH_DIMENSION_SLOTS)[number];

export const BOUNCE_DIMENSION_SLOTS = [
	'proposal',
	'direction-u',
	'direction-v',
	'label',
	'fresnel',
	'roulette',
	'split-branch',
	'spare',
] as const;

export type BounceDimensionSlot = (typeof BOUNCE_DIMENSION_SLOTS)[number];

export const DIMENSION_MAP = Object.freeze({
	version: G4_DIMENSION_MAP_VERSION,
	launch: Object.freeze([...LAUNCH_DIMENSION_SLOTS]),
	bounceStride: 8,
	bounce: Object.freeze([...BOUNCE_DIMENSION_SLOTS]),
});

export function launchDimension(slot: LaunchDimensionSlot): number {
	const index = LAUNCH_DIMENSION_SLOTS.indexOf(slot);
	if (index < 0) throw new Error(`Unknown launch slot: ${String(slot)}`);
	return index;
}

export function bounceDimension(bounce: number, slot: BounceDimensionSlot): number {
	if (!isNonNegativeInteger(bounce))
		throw new Error('Bounce index must be a nonnegative safe integer.');
	const index = BOUNCE_DIMENSION_SLOTS.indexOf(slot);
	if (index < 0) throw new Error(`Unknown bounce slot: ${String(slot)}`);
	const dimension = 8 + 8 * bounce + index;
	if (!Number.isSafeInteger(dimension))
		throw new Error('Dimension index exceeds safe integer range.');
	return dimension;
}

/** Encoded once for a run of ordinals in one replicate; the key is unchanged. */
let launchPrefix: (Omit<LaunchIdentity, 'ordinal'> & { readonly elements: string }) | null = null;

/** Canonical launch identity: `(measurementEpoch, sourceId, replicateId, ordinal)` only. */
export function launchIdentityKey(identity: LaunchIdentity): string {
	const { measurementEpoch, sourceId, replicateId } = identity;
	if (
		!launchPrefix ||
		launchPrefix.measurementEpoch !== measurementEpoch ||
		launchPrefix.sourceId !== sourceId ||
		launchPrefix.replicateId !== replicateId
	)
		launchPrefix = {
			measurementEpoch,
			sourceId,
			replicateId,
			elements: ['g4-launch/v1', measurementEpoch, sourceId, replicateId]
				.map(encodeCanonicalElement)
				.join(','),
		};
	return joinCanonicalTuple([launchPrefix.elements, encodeCanonicalElement(identity.ordinal)]);
}

/** Canonical collision-free key for one typed random coordinate. */
export function randomCoordinateKey(coord: RandomCoordinate): string {
	return encodeCanonicalTuple([
		'g4-random-coord/v1',
		coord.identityVersion,
		coord.planKey,
		coord.sourceId,
		coord.purpose,
		coord.role,
		coord.designEpoch,
		coord.randomizationId,
		coord.proposalEpoch,
		coord.replicateId,
		coord.sequenceId,
		coord.ordinal,
		coord.lane,
		coord.splitAncestry,
		coord.bounce,
		coord.eventDimension,
		coord.rejectionAttempt,
	]);
}

/**
 * G4 · typed random coordinates, dimension map and launch identity keys.
 *
 * Jobs, workers, chunks and scheduling order never enter a random coordinate.
 * All keys use the global collision-free canonical tuple codec.
 */
import {
	G4_DIMENSION_MAP_VERSION,
	encodeCanonicalTuple,
	isNonNegativeInteger,
	type G4IdentityVersion,
} from './contract';

export const SAMPLING_PURPOSES = [
	'discovery',
	'split-a',
	'split-b',
	'training',
	'estimation',
	'external-audit',
] as const;

export type SamplingPurpose = (typeof SAMPLING_PURPOSES)[number];

export function isEstimationPurpose(purpose: SamplingPurpose): boolean {
	return purpose === 'estimation' || purpose === 'external-audit';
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

/** Canonical launch identity: `(measurementEpoch, sourceId, replicateId, ordinal)` only. */
export function launchIdentityKey(identity: LaunchIdentity): string {
	return encodeCanonicalTuple([
		'g4-launch/v1',
		identity.measurementEpoch,
		identity.sourceId,
		identity.replicateId,
		identity.ordinal,
	]);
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

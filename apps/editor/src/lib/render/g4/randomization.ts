/**
 * G4 · deterministic seed naming, dimension maps and branch map.
 *
 * Seed names bind recipe, role, design epoch, replicate, source and stream.
 * Root, rejection and child streams are explicitly distinct; seed names are
 * never reused across them. The launch slots occupy dimensions 0–7. Each
 * bounce occupies one eight-slot stride starting at 8 + 8·b. Rejection loops
 * and split descendants use separate named streams and never wrap or borrow a
 * nearby dimension.
 */
import {
	G4_BRANCH_MAP_VERSION,
	G4_DIMENSION_MAP_VERSION,
	G4_IDENTITY_VERSION,
	G4_RECIPE_VERSION,
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type RandomRole =
	| 'source-sample'
	| 'proposal'
	| 'resample'
	| 'bounce'
	| 'roulette'
	| 'split'
	| 'replay';

export const RANDOM_ROLES: readonly RandomRole[] = [
	'source-sample',
	'proposal',
	'resample',
	'bounce',
	'roulette',
	'split',
	'replay',
];

export type SeedStream =
	| { readonly kind: 'root'; readonly ordinal: number }
	| {
			readonly kind: 'rejection';
			readonly ordinal: number;
			readonly eventIndex: number;
			readonly attempt: number;
	  }
	| {
			readonly kind: 'child';
			readonly ordinal: number;
			readonly lane: number;
			readonly splitAncestry: readonly number[];
	  };

export type SeedIdentity = {
	readonly identityVersion: typeof G4_IDENTITY_VERSION;
	readonly recipeKey: string;
	readonly role: RandomRole;
	readonly designEpoch: string;
	readonly replicateId: string;
	readonly sourceId: string;
	readonly stream: SeedStream;
};

function lengthPrefix(value: string): string {
	return `${value.length}:${value}`;
}

function encodeStream(stream: SeedStream): string {
	if (stream.kind === 'root') return `root:${stream.ordinal}`;
	if (stream.kind === 'rejection')
		return `rejection:${stream.ordinal}:${stream.eventIndex}:${stream.attempt}`;
	return `child:${stream.ordinal}:${stream.lane}:${stream.splitAncestry.join('.') || '-'}`;
}

export function validateSeedStream(stream: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof stream !== 'object' || stream === null) {
		issues.push(issue(path, 'missing-seed-stream', 'A seed stream is required.'));
		return issues;
	}
	const s = stream as Record<string, unknown>;
	if (!['root', 'rejection', 'child'].includes(String(s.kind))) {
		issues.push(issue(`${path}.kind`, 'unknown-seed-stream', 'Unknown seed stream kind.'));
		return issues;
	}
	if (!isNonNegativeInteger(s.ordinal))
		issues.push(
			issue(`${path}.ordinal`, 'invalid-ordinal', 'Stream ordinal must be a nonnegative integer.'),
		);
	if (s.kind === 'rejection') {
		if (!isNonNegativeInteger(s.eventIndex))
			issues.push(
				issue(
					`${path}.eventIndex`,
					'invalid-event-index',
					'Rejection stream needs a nonnegative event index.',
				),
			);
		if (!isNonNegativeInteger(s.attempt))
			issues.push(
				issue(
					`${path}.attempt`,
					'invalid-attempt',
					'Rejection attempt must be a nonnegative integer.',
				),
			);
	}
	if (s.kind === 'child') {
		if (!isNonNegativeInteger(s.lane))
			issues.push(issue(`${path}.lane`, 'invalid-lane', 'Child stream needs a nonnegative lane.'));
		if (!Array.isArray(s.splitAncestry) || !s.splitAncestry.every(isNonNegativeInteger))
			issues.push(
				issue(
					`${path}.splitAncestry`,
					'invalid-split-ancestry',
					'Split ancestry must be nonnegative child indices.',
				),
			);
	}
	return issues;
}

export function validateSeedIdentity(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-seed-identity', 'A seed identity is required.'));
		return issues;
	}
	const s = value as Record<string, unknown>;
	if (s.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	for (const key of ['recipeKey', 'designEpoch', 'replicateId', 'sourceId'] as const)
		if (!isNonEmptyString(s[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-seed-name-part', `${key} must be a nonempty string.`),
			);
	if (!RANDOM_ROLES.includes(s.role as RandomRole))
		issues.push(issue(`${path}.role`, 'unknown-random-role', 'Unknown random role.'));
	for (const problem of validateSeedStream(s.stream, `${path}.stream`)) issues.push(problem);
	return issues;
}

export function readSeedIdentity(value: unknown, path = '$'): ValidationResult<SeedIdentity> {
	return resultOf<SeedIdentity>(validateSeedIdentity(value, path), value);
}

/**
 * Stable, collision-resistant seed name. A producer hashes this name with the
 * existing shared PRNG conventions; the name itself never depends on process
 * iteration order or mutable sampling state.
 */
export function seedIdentityKey(identity: SeedIdentity): string {
	return [
		`g4seed/v${G4_IDENTITY_VERSION}`,
		lengthPrefix(identity.recipeKey),
		lengthPrefix(identity.role),
		lengthPrefix(identity.designEpoch),
		lengthPrefix(identity.replicateId),
		lengthPrefix(identity.sourceId),
		encodeStream(identity.stream),
	].join('|');
}

export function rejectionStream(ordinal: number, eventIndex: number, attempt: number): SeedStream {
	return { kind: 'rejection', ordinal, eventIndex, attempt };
}

export function childStream(
	ordinal: number,
	lane: number,
	splitAncestry: readonly number[],
): SeedStream {
	return { kind: 'child', ordinal, lane, splitAncestry: [...splitAncestry] };
}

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

export const DIMENSION_MAP = {
	version: G4_DIMENSION_MAP_VERSION,
	launch: LAUNCH_DIMENSION_SLOTS,
	bounceStride: 8,
	bounce: BOUNCE_DIMENSION_SLOTS,
	rule: 'launch slots are 0..7; bounce b slots are 8 + 8b .. 15 + 8b; rejection loops and child branches use separate named streams and never wrap',
} as const;

export function launchDimension(slot: LaunchDimensionSlot): number {
	const index = LAUNCH_DIMENSION_SLOTS.indexOf(slot);
	if (index < 0) throw new Error(`Unknown launch slot: ${slot}`);
	return index;
}

export function bounceDimension(bounce: number, slot: BounceDimensionSlot): number {
	if (!Number.isSafeInteger(bounce) || bounce < 0)
		throw new Error('Bounce index must be a nonnegative safe integer.');
	const index = BOUNCE_DIMENSION_SLOTS.indexOf(slot);
	if (index < 0) throw new Error(`Unknown bounce slot: ${slot}`);
	const dimension = 8 + 8 * bounce + index;
	if (!Number.isSafeInteger(dimension))
		throw new Error('Dimension index exceeds safe integer range.');
	return dimension;
}

export function validateDimensionMap(): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (DIMENSION_MAP.version !== G4_DIMENSION_MAP_VERSION)
		issues.push(
			issue('$.version', 'dimension-map-version-mismatch', 'Dimension map version mismatch.'),
		);
	const launchIndices = LAUNCH_DIMENSION_SLOTS.map(launchDimension);
	for (let expected = 0; expected < 8; expected += 1)
		if (!launchIndices.includes(expected))
			issues.push(
				issue('$.launch', 'missing-launch-slot', `Launch dimension ${expected} is not assigned.`),
			);
	for (let bounce = 0; bounce < 4; bounce += 1) {
		const indices = BOUNCE_DIMENSION_SLOTS.map((slot) => bounceDimension(bounce, slot));
		for (let offset = 0; offset < 8; offset += 1)
			if (!indices.includes(8 + 8 * bounce + offset))
				issues.push(
					issue(
						'$.bounce',
						'missing-bounce-slot',
						`Bounce dimension ${8 + 8 * bounce + offset} is not assigned.`,
					),
				);
	}
	return issues;
}

export type BranchCoordinate = {
	readonly version: typeof G4_BRANCH_MAP_VERSION;
	readonly recipeKey: string;
	readonly replicateId: string;
	readonly sourceId: string;
	readonly rootOrdinal: number;
	readonly lane: number;
	readonly splitAncestry: readonly number[];
};

export function validateBranchCoordinate(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-branch-coordinate', 'A branch coordinate is required.'));
		return issues;
	}
	const c = value as Record<string, unknown>;
	if (c.version !== G4_BRANCH_MAP_VERSION)
		issues.push(
			issue(`${path}.version`, 'unsupported-branch-map-version', 'Unsupported branch map version.'),
		);
	if (!isNonEmptyString(c.recipeKey))
		issues.push(issue(`${path}.recipeKey`, 'invalid-recipe-key', 'Recipe key is required.'));
	if (!isNonEmptyString(c.replicateId))
		issues.push(issue(`${path}.replicateId`, 'invalid-replicate-id', 'Replicate id is required.'));
	if (!isNonEmptyString(c.sourceId))
		issues.push(issue(`${path}.sourceId`, 'invalid-source-id', 'Source id is required.'));
	if (!isNonNegativeInteger(c.rootOrdinal))
		issues.push(
			issue(
				`${path}.rootOrdinal`,
				'invalid-root-ordinal',
				'Root ordinal must be a nonnegative integer.',
			),
		);
	if (!isNonNegativeInteger(c.lane))
		issues.push(issue(`${path}.lane`, 'invalid-lane', 'Lane must be a nonnegative integer.'));
	if (!Array.isArray(c.splitAncestry) || !c.splitAncestry.every(isNonNegativeInteger))
		issues.push(
			issue(
				`${path}.splitAncestry`,
				'invalid-split-ancestry',
				'Split ancestry must be nonnegative child indices.',
			),
		);
	return issues;
}

export function readBranchCoordinate(
	value: unknown,
	path = '$',
): ValidationResult<BranchCoordinate> {
	return resultOf<BranchCoordinate>(validateBranchCoordinate(value, path), value);
}

export function branchCoordinateKey(coordinate: BranchCoordinate): string {
	return [
		`g4branch/v${G4_BRANCH_MAP_VERSION}`,
		`r${coordinate.rootOrdinal}`,
		`l${coordinate.lane}`,
		`s${coordinate.splitAncestry.length ? coordinate.splitAncestry.join('.') : '-'}`,
		lengthPrefix(coordinate.recipeKey),
		lengthPrefix(coordinate.replicateId),
		lengthPrefix(coordinate.sourceId),
	].join('|');
}

/** Child branch indexing: split child k of parent p appends k to p's ancestry. */
export function childBranch(
	parent: BranchCoordinate,
	childIndex: number,
	lane: number,
): BranchCoordinate {
	if (!isNonNegativeInteger(childIndex))
		throw new Error('Child index must be a nonnegative integer.');
	if (!isNonNegativeInteger(lane)) throw new Error('Lane must be a nonnegative integer.');
	return {
		version: G4_BRANCH_MAP_VERSION,
		recipeKey: parent.recipeKey,
		replicateId: parent.replicateId,
		sourceId: parent.sourceId,
		rootOrdinal: parent.rootOrdinal,
		lane,
		splitAncestry: [...parent.splitAncestry, childIndex],
	};
}

export function recipeKey(parts: {
	recipeVersion: number;
	identityVersion: number;
	content: string;
}): string {
	return `g4recipe/${G4_RECIPE_VERSION}.${G4_IDENTITY_VERSION}/${lengthPrefix(parts.content)}`;
}

export function branchMapKey(): string {
	return `g4branch-map/v${G4_BRANCH_MAP_VERSION}`;
}

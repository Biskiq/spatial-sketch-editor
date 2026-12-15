/**
 * G4 · deterministic seed naming, dimension maps and branch map.
 *
 * Seed names bind recipe, role, sampling purpose, design epoch, resolved
 * randomization, replicate, source, sequence and stream. Root, rejection and
 * child streams are collision-free tuples; rejection streams compose branch
 * lane/ancestry. Seed names establish reproducibility, never statistical
 * independence by themselves.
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

export const SAMPLING_PURPOSES = [
	'discovery',
	'split-a',
	'split-b',
	'training',
	'estimation',
	'external-audit',
] as const;

export type SamplingPurpose = (typeof SAMPLING_PURPOSES)[number];

export type SeedStream =
	| { readonly kind: 'root'; readonly ordinal: number }
	| {
			readonly kind: 'rejection';
			readonly ordinal: number;
			readonly eventIndex: number;
			readonly attempt: number;
			readonly lane: number;
			readonly splitAncestry: readonly number[];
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
	readonly purpose: SamplingPurpose;
	readonly designEpoch: string;
	readonly randomizationId: string;
	readonly replicateId: string;
	readonly sourceId: string;
	readonly sequenceId: string;
	readonly stream: SeedStream;
};

export type ExplicitSharing = {
	readonly sharedWith: string;
	readonly reason: string;
};

function encodeStream(stream: SeedStream): unknown[] {
	if (stream.kind === 'root') return ['root', stream.ordinal];
	if (stream.kind === 'rejection')
		return [
			'rejection',
			stream.ordinal,
			stream.eventIndex,
			stream.attempt,
			stream.lane,
			stream.splitAncestry,
		];
	return ['child', stream.ordinal, stream.lane, stream.splitAncestry];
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
			issue(
				`${path}.ordinal`,
				'invalid-ordinal',
				'Stream ordinal must be a nonnegative safe integer.',
			),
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
					'Rejection attempt must be a nonnegative safe integer.',
				),
			);
		if (!isNonNegativeInteger(s.lane))
			issues.push(
				issue(`${path}.lane`, 'invalid-lane', 'Rejection stream needs a nonnegative branch lane.'),
			);
		if (!Array.isArray(s.splitAncestry) || !s.splitAncestry.every(isNonNegativeInteger))
			issues.push(
				issue(
					`${path}.splitAncestry`,
					'invalid-split-ancestry',
					'Rejection stream needs nonnegative split ancestry indices.',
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
	for (const key of [
		'recipeKey',
		'designEpoch',
		'randomizationId',
		'replicateId',
		'sourceId',
		'sequenceId',
	] as const)
		if (!isNonEmptyString(s[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-seed-name-part', `${key} must be a nonempty string.`),
			);
	if (!RANDOM_ROLES.includes(s.role as RandomRole))
		issues.push(issue(`${path}.role`, 'unknown-random-role', 'Unknown random role.'));
	if (!SAMPLING_PURPOSES.includes(s.purpose as SamplingPurpose))
		issues.push(issue(`${path}.purpose`, 'unknown-sampling-purpose', 'Unknown sampling purpose.'));
	for (const problem of validateSeedStream(s.stream, `${path}.stream`)) issues.push(problem);
	return issues;
}

export function readSeedIdentity(value: unknown, path = '$'): ValidationResult<SeedIdentity> {
	return resultOf<SeedIdentity>(validateSeedIdentity(value, path), value);
}

/**
 * Stable collision-free seed name. Binds the resolved randomization as well
 * as the sampling purpose, sequence and design; the ordinal lives inside the
 * named stream so root identity stays stable across chunks.
 */
export function seedIdentityKey(identity: SeedIdentity): string {
	return JSON.stringify([
		`g4seed/v${G4_IDENTITY_VERSION}`,
		identity.recipeKey,
		identity.role,
		identity.purpose,
		identity.designEpoch,
		identity.randomizationId,
		identity.replicateId,
		identity.sourceId,
		identity.sequenceId,
		encodeStream(identity.stream),
	]);
}

/** Intentional seed sharing must be declared with its reason; otherwise states reproduce. */
export function validateExplicitSharing(
	a: SeedIdentity,
	b: SeedIdentity,
	sharing: readonly ExplicitSharing[] | undefined,
): ValidationIssue[] {
	if (seedIdentityKey(a) !== seedIdentityKey(b)) return [];
	const issues: ValidationIssue[] = [];
	const declared = Array.isArray(sharing) && sharing.some((entry) => entry.reason.length > 0);
	if (!declared)
		issues.push(
			issue(
				'$.sharing',
				'undeclared-seed-sharing',
				'Distinct sampling purposes must not share a seed unless sharing is declared explicitly.',
			),
		);
	return issues;
}

export function rejectionStream(
	ordinal: number,
	eventIndex: number,
	attempt: number,
	lane = 0,
	splitAncestry: readonly number[] = [],
): SeedStream {
	return {
		kind: 'rejection',
		ordinal,
		eventIndex,
		attempt,
		lane,
		splitAncestry: [...splitAncestry],
	};
}

export function childStream(
	ordinal: number,
	lane: number,
	splitAncestry: readonly number[],
): SeedStream {
	return { kind: 'child', ordinal, lane, splitAncestry: [...splitAncestry] };
}

/** Rejection attempt composed with branch coordinates never aliases a sibling branch. */
export function composedRejectionStream(
	ordinal: number,
	eventIndex: number,
	attempt: number,
	coordinate: { readonly lane: number; readonly splitAncestry: readonly number[] },
): SeedStream {
	return rejectionStream(ordinal, eventIndex, attempt, coordinate.lane, coordinate.splitAncestry);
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
				'Root ordinal must be a nonnegative safe integer.',
			),
		);
	if (!isNonNegativeInteger(c.lane))
		issues.push(issue(`${path}.lane`, 'invalid-lane', 'Lane must be a nonnegative safe integer.'));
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
	return JSON.stringify([
		`g4branch/v${G4_BRANCH_MAP_VERSION}`,
		coordinate.rootOrdinal,
		coordinate.lane,
		coordinate.splitAncestry,
		coordinate.recipeKey,
		coordinate.replicateId,
		coordinate.sourceId,
	]);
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
	return `g4recipe/${G4_RECIPE_VERSION}.${G4_IDENTITY_VERSION}/${JSON.stringify(parts.content)}`;
}

export function branchMapKey(): string {
	return `g4branch-map/v${G4_BRANCH_MAP_VERSION}`;
}

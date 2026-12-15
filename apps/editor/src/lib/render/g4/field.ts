/**
 * G4 · sparse field pages.
 *
 * A page is a partition/basis generation with explicit cells, covered area and
 * uncertainty, sparse occupied (source, replicate, leaf, moment) blocks, raw
 * sums and optional symmetric cross-products, bandwidth, complete sample
 * ranges, retention class and boundary links. Missing coverage is a distinct
 * state from sampled zero. A zero-score draw consumes no block.
 */
import type { CoverageState } from './address';
import { validateCoverageMask, type CoverageMask } from './coverage';
import type { MomentRequirement } from './response';
import type { SpectralModel } from './units';
import {
	G4_IDENTITY_VERSION,
	G4_PACKING_VERSION,
	G4_RECIPE_VERSION,
	assertValid,
	freezeContract,
	issue,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPositiveInteger,
	resultOf,
	type G4IdentityVersion,
	type G4PackingVersion,
	type G4RecipeVersion,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	validateBasis,
	validateBlocks,
	validateNameList,
	validatePartition,
	validatePartitionCells,
} from './field-page-validation';
import {
	validateRanges,
	validateRetentionAndBoundary,
	validateRootCounts,
} from './field-range-validation';

export type BasisChannelKind = 'linear-rgb' | 'power' | 'signed-dual' | 'spectral-coefficient';

export type BasisChannel = {
	readonly id: string;
	/** Requested functional this scalar coordinate carries. */
	readonly moment: MomentRequirement;
	readonly kind: BasisChannelKind;
	/** Signed coordinates are allowed (signed duals); power/RGB/spectral coordinates are nonnegative. */
	readonly signed: boolean;
	readonly unit: string;
};

/** Versioned scalar basis layout. Sum and covariance dimensions derive from `channels.length`. */
export type BasisLayout = {
	readonly layoutVersion: 1;
	readonly dimension: number;
	readonly channels: readonly BasisChannel[];
};

export type FieldCell = {
	readonly leafId: string;
	readonly geometricAreaM2: number;
	readonly coveredAreaM2: number;
	readonly supportErrorM2: number;
	readonly coverage: CoverageState;
};

export type FieldBlock = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly leafId: string;
	readonly moments: readonly MomentRequirement[];
	/** Raw sums in the order of `moments`. Signed values are allowed for duals. */
	readonly sum: readonly number[];
	/** Upper-triangle cross-product sums, length n(n+1)/2, when required by the recipe. */
	readonly crossProducts?: readonly number[];
	/** Number of occupied sample scores in this block; zero scores create no block. */
	readonly scoreCount: number;
};

export type BoundaryLink = {
	readonly from: string;
	readonly to: string;
	readonly edgeLengthM: number;
	readonly barrier: boolean;
};

export type CompleteSampleRange = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly sequenceId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly complete: true;
};

export type FieldRootCount = {
	readonly sourceId: string;
	readonly replicateId: string;
	/** Total roots including misses. */
	readonly roots: number;
	readonly misses: number;
};

export type FieldRetention = {
	readonly kind: 'streamed' | 'retained-scores' | 'replay-only';
	readonly replayManifestKey: string;
	readonly logBytes?: number;
};

export type FieldPage = {
	readonly recipeVersion: G4RecipeVersion;
	readonly identityVersion: G4IdentityVersion;
	readonly packingVersion: G4PackingVersion;
	readonly snapshotKey: string;
	readonly partition: {
		readonly generation: string;
		readonly cells: readonly FieldCell[];
	};
	readonly basis: {
		readonly generation: string;
		readonly spectral: SpectralModel;
		readonly moments: readonly MomentRequirement[];
		readonly layout: BasisLayout;
	};
	readonly sources: readonly string[];
	readonly replicates: readonly string[];
	readonly blocks: readonly FieldBlock[];
	readonly bandwidth: {
		readonly key: string;
		readonly supportM2: number;
		readonly supportErrorM2: number;
	};
	readonly sampleRanges: readonly CompleteSampleRange[];
	readonly rootCounts: readonly FieldRootCount[];
	readonly retention: FieldRetention;
	readonly boundary: {
		readonly links: readonly BoundaryLink[];
		readonly errorFlags: readonly string[];
	};
	readonly coverage: CoverageMask;
};

export function validateFieldPage(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-field-page', 'A field page is required.'));
		return issues;
	}
	const p = value as Record<string, unknown>;
	if (p.recipeVersion !== G4_RECIPE_VERSION)
		issues.push(
			issue(`${path}.recipeVersion`, 'unsupported-recipe-version', 'Unsupported recipe version.'),
		);
	if (p.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	if (p.packingVersion !== G4_PACKING_VERSION)
		issues.push(
			issue(
				`${path}.packingVersion`,
				'unsupported-packing-version',
				'Unsupported packing version.',
			),
		);
	if (!isNonEmptyString(p.snapshotKey))
		issues.push(
			issue(`${path}.snapshotKey`, 'invalid-snapshot-key', 'Field page snapshot key is required.'),
		);
	const cellIds = validatePartition(p.partition, `${path}.partition`, issues);
	const cells = validatePartitionCells(p.partition);
	const basis = validateBasis(p.basis, `${path}.basis`, issues);
	const basisMoments = basis.moments;
	const basisLayout = basis.layout;
	const sources = validateNameList(p.sources, `${path}.sources`, 'source', issues);
	const replicates = validateNameList(p.replicates, `${path}.replicates`, 'replicate', issues);
	const bandwidth = p.bandwidth as Record<string, unknown> | undefined;
	if (typeof bandwidth !== 'object' || bandwidth === null) {
		issues.push(issue(`${path}.bandwidth`, 'missing-bandwidth', 'Bandwidth metadata is required.'));
	} else {
		if (!isNonEmptyString(bandwidth.key))
			issues.push(
				issue(`${path}.bandwidth.key`, 'invalid-bandwidth-key', 'Bandwidth key is required.'),
			);
		if (!isNonNegativeFinite(bandwidth.supportM2))
			issues.push(
				issue(
					`${path}.bandwidth.supportM2`,
					'invalid-bandwidth-support',
					'Bandwidth support must be finite and nonnegative.',
				),
			);
		if (!isNonNegativeFinite(bandwidth.supportErrorM2))
			issues.push(
				issue(
					`${path}.bandwidth.supportErrorM2`,
					'invalid-bandwidth-error',
					'Bandwidth support error must be finite and nonnegative.',
				),
			);
	}
	const rangeTotals = validateRanges(
		p.sampleRanges,
		sources,
		replicates,
		`${path}.sampleRanges`,
		issues,
	);
	const rootCounts = validateRootCounts(
		p.rootCounts,
		rangeTotals,
		sources,
		replicates,
		`${path}.rootCounts`,
		issues,
	);
	validateBlocks(
		p.blocks,
		`${path}.blocks`,
		cellIds,
		cells,
		sources,
		replicates,
		basisMoments,
		basisLayout,
		rootCounts,
		issues,
	);
	validateRetentionAndBoundary(
		p.retention,
		Array.isArray(p.blocks) ? p.blocks.length : 0,
		p.boundary,
		cellIds,
		path,
		issues,
	);
	for (const problem of validateCoverageMask(p.coverage, `${path}.coverage`)) issues.push(problem);
	return issues;
}

export function readFieldPage(value: unknown, path = '$'): ValidationResult<FieldPage> {
	return resultOf<FieldPage>(validateFieldPage(value, path), value);
}

export function createFieldPage(value: FieldPage): FieldPage {
	return freezeContract(assertValid('FieldPage', readFieldPage(value)));
}

export function validateCompleteSampleRange(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'invalid-sample-range', 'A sample range must be an object.'));
		return issues;
	}
	const r = value as Record<string, unknown>;
	if (!isNonEmptyString(r.sourceId))
		issues.push(issue(`${path}.sourceId`, 'invalid-source-id', 'Source id is required.'));
	if (!isNonEmptyString(r.replicateId))
		issues.push(issue(`${path}.replicateId`, 'invalid-replicate-id', 'Replicate id is required.'));
	if (!isNonEmptyString(r.sequenceId))
		issues.push(issue(`${path}.sequenceId`, 'invalid-sequence-id', 'Sequence id is required.'));
	if (!isNonNegativeInteger(r.firstOrdinal))
		issues.push(
			issue(
				`${path}.firstOrdinal`,
				'invalid-first-ordinal',
				'First ordinal must be a nonnegative integer.',
			),
		);
	if (!isPositiveInteger(r.count))
		issues.push(issue(`${path}.count`, 'invalid-range-count', 'Range count must be positive.'));
	if (
		isNonNegativeInteger(r.firstOrdinal) &&
		isPositiveInteger(r.count) &&
		r.firstOrdinal > Number.MAX_SAFE_INTEGER - r.count
	)
		issues.push(
			issue(
				`${path}.count`,
				'range-endpoint-overflow',
				'Range endpoint exceeds safe integer range.',
			),
		);
	if (r.complete !== true)
		issues.push(
			issue(`${path}.complete`, 'incomplete-sample-range', 'Sample range must be complete.'),
		);
	return issues;
}

export function readCompleteSampleRange(
	value: unknown,
	path = '$',
): ValidationResult<CompleteSampleRange> {
	return resultOf<CompleteSampleRange>(validateCompleteSampleRange(value, path), value);
}

export { validateBasisLayout } from './moment-validation';

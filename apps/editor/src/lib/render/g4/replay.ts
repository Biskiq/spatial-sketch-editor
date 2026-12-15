/**
 * G4 · replay manifest.
 *
 * A replay manifest is the minimum complete answer to "which sample is this?"
 * for a G4 field or explicit path: recipe/options identity, units and spectral
 * model, exact source/proposal generations, randomization design and
 * dimension/branch map versions, complete sample ranges, geometry/material
 * dependencies and boundaries, and retention/state. Replaying a range uses the
 * same seed names through `replaySeedIdentity`.
 */
import {
	validateFieldUnits,
	validateSpectralModel,
	type FieldUnits,
	type SpectralModel,
} from './units';
import { validateReadRanges } from './replay-helpers';
import {
	G4_BRANCH_MAP_VERSION,
	G4_DIMENSION_MAP_VERSION,
	G4_IDENTITY_VERSION,
	G4_PACKING_VERSION,
	G4_RECIPE_VERSION,
	assertValid,
	freezeContract,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	SAMPLING_PURPOSES,
	seedIdentityKey,
	validateSeedIdentity,
	type RandomRole,
	type SamplingPurpose,
	type SeedIdentity,
	type SeedStream,
} from './randomization';

export type ReplayRange = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly sequenceId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly complete: true;
};

export type ReplayProposal = {
	readonly sourceId: string;
	readonly proposalEpoch: string;
	readonly proposalKeys: readonly string[];
};

export type ReplayManifest = {
	readonly manifestVersion: 1;
	readonly recipeVersion: typeof G4_RECIPE_VERSION;
	readonly identityVersion: typeof G4_IDENTITY_VERSION;
	readonly dimensionMapVersion: typeof G4_DIMENSION_MAP_VERSION;
	readonly branchMapVersion: typeof G4_BRANCH_MAP_VERSION;
	readonly recipeKey: string;
	readonly snapshotKey: string;
	readonly optionsKey: string;
	readonly sourceIds: readonly string[];
	readonly sourceStrataKeys: readonly string[];
	readonly proposals: readonly ReplayProposal[];
	readonly random: {
		readonly designEpoch: string;
		readonly purpose: SamplingPurpose;
		readonly replicates: readonly {
			readonly replicateId: string;
			readonly randomizationId: string;
		}[];
		readonly rejectionStreams: 'separate-named';
		readonly childStreams: 'separate-named';
	};
	readonly ranges: readonly ReplayRange[];
	readonly geometryDependencies: readonly string[];
	readonly materialDependencies: readonly string[];
	readonly boundaries: readonly string[];
	readonly units: FieldUnits;
	readonly spectral: SpectralModel;
	readonly state: {
		readonly kind: 'stateless-root-transactions' | 'streamed-field';
		readonly pagePackingVersion?: typeof G4_PACKING_VERSION;
	};
	readonly retention: {
		readonly class: 'streamed' | 'retained-scores' | 'replay-only';
		readonly maxBytes?: number;
	};
};

function validateReplayProposal(value: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'invalid-proposal-identity', 'Proposal identity must be an object.'));
		return;
	}
	const p = value as Record<string, unknown>;
	if (!isNonEmptyString(p.sourceId))
		issues.push(issue(`${path}.sourceId`, 'invalid-source-id', 'Proposal source id is required.'));
	if (!isNonEmptyString(p.proposalEpoch))
		issues.push(
			issue(`${path}.proposalEpoch`, 'invalid-proposal-epoch', 'Proposal epoch is required.'),
		);
	if (
		!Array.isArray(p.proposalKeys) ||
		p.proposalKeys.length === 0 ||
		!p.proposalKeys.every(isNonEmptyString)
	)
		issues.push(
			issue(
				`${path}.proposalKeys`,
				'invalid-proposal-keys',
				'Proposal keys must be a nonempty list.',
			),
		);
	else if (new Set(p.proposalKeys).size !== p.proposalKeys.length)
		issues.push(
			issue(`${path}.proposalKeys`, 'duplicate-proposal-key', 'Proposal keys must be unique.'),
		);
}

function validateManifestVersionsAndKeys(
	m: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): void {
	if (m.manifestVersion !== 1)
		issues.push(
			issue(
				`${path}.manifestVersion`,
				'unsupported-manifest-version',
				'Unsupported replay manifest version.',
			),
		);
	if (m.recipeVersion !== G4_RECIPE_VERSION)
		issues.push(
			issue(`${path}.recipeVersion`, 'unsupported-recipe-version', 'Unsupported recipe version.'),
		);
	if (m.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	if (m.dimensionMapVersion !== G4_DIMENSION_MAP_VERSION)
		issues.push(
			issue(
				`${path}.dimensionMapVersion`,
				'dimension-map-version-mismatch',
				'Replay manifest dimension map version mismatch.',
			),
		);
	if (m.branchMapVersion !== G4_BRANCH_MAP_VERSION)
		issues.push(
			issue(
				`${path}.branchMapVersion`,
				'branch-map-version-mismatch',
				'Replay manifest branch map version mismatch.',
			),
		);
	for (const key of ['recipeKey', 'snapshotKey', 'optionsKey'] as const)
		if (!isNonEmptyString(m[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-replay-identity', `${key} must be a nonempty string.`),
			);
}

function validateManifestSources(
	m: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): Set<string> {
	const sources = new Set<string>();
	if (
		!Array.isArray(m.sourceIds) ||
		m.sourceIds.length === 0 ||
		!m.sourceIds.every(isNonEmptyString)
	)
		issues.push(
			issue(
				`${path}.sourceIds`,
				'invalid-sources',
				'Replay manifest needs at least one source id.',
			),
		);
	else {
		m.sourceIds.forEach((source, index) => {
			if (sources.has(source))
				issues.push(
					issue(`${path}.sourceIds[${index}]`, 'duplicate-source-id', 'Source ids must be unique.'),
				);
			sources.add(source);
		});
	}
	if (
		!Array.isArray(m.sourceStrataKeys) ||
		m.sourceStrataKeys.length !== (Array.isArray(m.sourceIds) ? m.sourceIds.length : 0) ||
		!m.sourceStrataKeys.every(isNonEmptyString)
	)
		issues.push(
			issue(
				`${path}.sourceStrataKeys`,
				'invalid-source-strata-keys',
				'One source stratum key is required per source.',
			),
		);
	return sources;
}

function validateManifestProposals(
	m: Record<string, unknown>,
	sources: ReadonlySet<string>,
	path: string,
	issues: ValidationIssue[],
): void {
	const proposalSources = new Set<string>();
	if (!Array.isArray(m.proposals)) {
		issues.push(
			issue(`${path}.proposals`, 'missing-proposals', 'Proposal identities are required.'),
		);
	} else {
		m.proposals.forEach((proposal, index) => {
			const base = `${path}.proposals[${index}]`;
			validateReplayProposal(proposal, base, issues);
			const source = (proposal as Record<string, unknown> | undefined)?.sourceId;
			if (typeof source === 'string') {
				if (!sources.has(source))
					issues.push(
						issue(
							`${base}.sourceId`,
							'unknown-proposal-source',
							'Proposal source is not declared.',
						),
					);
				if (proposalSources.has(source))
					issues.push(
						issue(
							`${base}.sourceId`,
							'duplicate-proposal-source',
							'Each source has one proposal generation.',
						),
					);
				proposalSources.add(source);
			}
		});
		for (const source of sources) {
			if (!proposalSources.has(source))
				issues.push(
					issue(
						`${path}.proposals`,
						'missing-source-proposal',
						`Missing proposal generation for source ${source}.`,
					),
				);
		}
	}
}

function validateManifestRandom(
	m: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): Set<string> {
	const replicates = new Set<string>();
	const random = m.random as Record<string, unknown> | undefined;
	if (typeof random !== 'object' || random === null) {
		issues.push(
			issue(`${path}.random`, 'missing-random-design', 'Randomization design is required.'),
		);
	} else {
		if (!isNonEmptyString(random.designEpoch))
			issues.push(
				issue(`${path}.random.designEpoch`, 'invalid-design-epoch', 'Design epoch is required.'),
			);
		if (!SAMPLING_PURPOSES.includes(random.purpose as SamplingPurpose))
			issues.push(
				issue(
					`${path}.random.purpose`,
					'invalid-sampling-purpose',
					'Replay manifest needs a declared sampling purpose.',
				),
			);
		if (random.rejectionStreams !== 'separate-named')
			issues.push(
				issue(
					`${path}.random.rejectionStreams`,
					'rejection-streams-not-separate',
					'Rejection loops must use separate named streams.',
				),
			);
		if (random.childStreams !== 'separate-named')
			issues.push(
				issue(
					`${path}.random.childStreams`,
					'child-streams-not-separate',
					'Child split branches must use separate named streams.',
				),
			);
		if (!Array.isArray(random.replicates) || random.replicates.length === 0)
			issues.push(
				issue(`${path}.random.replicates`, 'missing-replicates', 'Replicates are required.'),
			);
		else {
			const randomizations = new Set<string>();
			random.replicates.forEach((entry, index) => {
				const r = entry as Record<string, unknown>;
				const base = `${path}.random.replicates[${index}]`;
				if (typeof r !== 'object' || r === null) {
					issues.push(issue(base, 'invalid-replicate', 'Replicate must be an object.'));
					return;
				}
				if (!isNonEmptyString(r.replicateId))
					issues.push(
						issue(`${base}.replicateId`, 'invalid-replicate-id', 'Replicate id is required.'),
					);
				else if (replicates.has(r.replicateId))
					issues.push(
						issue(`${base}.replicateId`, 'duplicate-replicate-id', 'Replicate ids must be unique.'),
					);
				else replicates.add(r.replicateId);
				if (!isNonEmptyString(r.randomizationId))
					issues.push(
						issue(
							`${base}.randomizationId`,
							'missing-randomization-id',
							'Randomization id is required.',
						),
					);
				else if (randomizations.has(r.randomizationId))
					issues.push(
						issue(
							`${base}.randomizationId`,
							'duplicate-randomization-id',
							'Replicate randomizations must be independent.',
						),
					);
				else randomizations.add(r.randomizationId);
			});
		}
	}
	return replicates;
}

function validateManifestDependencies(
	m: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): void {
	for (const key of ['geometryDependencies', 'materialDependencies', 'boundaries'] as const) {
		const list = m[key];
		if (!Array.isArray(list) || !list.every(isNonEmptyString))
			issues.push(
				issue(
					`${path}.${key}`,
					'invalid-replay-dependencies',
					`${key} must be a list of nonempty ids.`,
				),
			);
		else if (new Set(list).size !== list.length)
			issues.push(
				issue(`${path}.${key}`, 'duplicate-replay-dependency', `${key} entries must be unique.`),
			);
	}
}

function validateManifestUnitsAndState(
	m: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): void {
	for (const problem of validateFieldUnits(m.units, `${path}.units`)) issues.push(problem);
	for (const problem of validateSpectralModel(m.spectral, `${path}.spectral`)) issues.push(problem);
	const units = m.units as Record<string, unknown> | undefined;
	const unitSpectral = (units?.source as Record<string, unknown> | undefined)?.spectral;
	if (
		unitSpectral !== undefined &&
		m.spectral !== undefined &&
		JSON.stringify(unitSpectral) !== JSON.stringify(m.spectral)
	)
		issues.push(
			issue(
				`${path}.spectral`,
				'spectral-unit-mismatch',
				'Manifest spectral model must match the unit source spectral model.',
			),
		);
	const state = m.state as Record<string, unknown> | undefined;
	if (typeof state !== 'object' || state === null) {
		issues.push(issue(`${path}.state`, 'missing-replay-state', 'Replay state kind is required.'));
	} else if (state.kind === 'streamed-field') {
		if (state.pagePackingVersion !== G4_PACKING_VERSION)
			issues.push(
				issue(
					`${path}.state.pagePackingVersion`,
					'unsupported-packing-version',
					'Streamed field state needs the current page packing version.',
				),
			);
	} else if (state.kind !== 'stateless-root-transactions') {
		issues.push(issue(`${path}.state.kind`, 'unknown-replay-state', 'Unknown replay state kind.'));
	}
	const retention = m.retention as Record<string, unknown> | undefined;
	if (typeof retention !== 'object' || retention === null) {
		issues.push(
			issue(`${path}.retention`, 'missing-replay-retention', 'Retention policy is required.'),
		);
	} else {
		if (!['streamed', 'retained-scores', 'replay-only'].includes(String(retention.class)))
			issues.push(
				issue(`${path}.retention.class`, 'unknown-retention-class', 'Unknown retention class.'),
			);
		if (
			retention.maxBytes !== undefined &&
			(!isFiniteNumber(retention.maxBytes) || retention.maxBytes < 0)
		)
			issues.push(
				issue(
					`${path}.retention.maxBytes`,
					'invalid-max-bytes',
					'Retention byte limit must be finite and nonnegative.',
				),
			);
	}
}

export function validateReplayManifest(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-replay-manifest', 'A replay manifest is required.'));
		return issues;
	}
	const m = value as Record<string, unknown>;
	validateManifestVersionsAndKeys(m, path, issues);
	const sources = validateManifestSources(m, path, issues);
	validateManifestProposals(m, sources, path, issues);
	const replicates = validateManifestRandom(m, path, issues);
	if (!Array.isArray(m.ranges)) {
		issues.push(issue(`${path}.ranges`, 'missing-ranges', 'Complete replay ranges are required.'));
	} else {
		issues.push(...validateReadRanges(m.ranges, sources, replicates, `${path}.ranges`));
	}
	validateManifestDependencies(m, path, issues);
	validateManifestUnitsAndState(m, path, issues);
	return issues;
}

export function readReplayManifest(value: unknown, path = '$'): ValidationResult<ReplayManifest> {
	return resultOf<ReplayManifest>(validateReplayManifest(value, path), value);
}

export function createReplayManifest(value: ReplayManifest): ReplayManifest {
	return freezeContract(assertValid('ReplayManifest', readReplayManifest(value)));
}

/**
 * Canonical manifest identity. It covers recipe/options/units/spectral,
 * exact source/proposal strata, randomization and dimension/branch maps,
 * ranges, dependencies/boundaries and state/retention; a content hit is never
 * a substitute.
 */
export function replayManifestKey(manifest: ReplayManifest): string {
	return JSON.stringify([
		'g4-replay-manifest/v1',
		manifest.manifestVersion,
		manifest.recipeVersion,
		manifest.identityVersion,
		manifest.dimensionMapVersion,
		manifest.branchMapVersion,
		manifest.recipeKey,
		manifest.snapshotKey,
		manifest.optionsKey,
		manifest.sourceIds,
		manifest.sourceStrataKeys,
		manifest.proposals.map((p) => [p.sourceId, p.proposalEpoch, p.proposalKeys]),
		manifest.random,
		manifest.ranges.map((r) => [
			r.sourceId,
			r.replicateId,
			r.sequenceId,
			r.firstOrdinal,
			r.count,
			r.complete,
		]),
		manifest.geometryDependencies,
		manifest.materialDependencies,
		manifest.boundaries,
		manifest.units,
		manifest.spectral,
		manifest.state,
		manifest.retention.class,
		manifest.retention.maxBytes ?? null,
	]);
}

export function sameReplayManifest(a: ReplayManifest, b: ReplayManifest): boolean {
	return replayManifestKey(a) === replayManifestKey(b);
}

/** Replaying uses the same deterministic seed name as the original sampling role. */
export function replaySeedIdentity(
	manifest: ReplayManifest,
	role: RandomRole,
	sourceId: string,
	replicateId: string,
	stream: SeedStream,
): ValidationResult<SeedIdentity> {
	if (!manifest.sourceIds.includes(sourceId))
		return {
			ok: false,
			issues: [
				issue(
					'$.sourceId',
					'unknown-replay-source',
					'Source is not declared in the replay manifest.',
				),
			],
		};
	const replicate = manifest.random.replicates.find((entry) => entry.replicateId === replicateId);
	if (!replicate)
		return {
			ok: false,
			issues: [
				issue(
					'$.replicateId',
					'unknown-replay-replicate',
					'Replicate is not declared in the replay manifest.',
				),
			],
		};
	const containing = manifest.ranges.filter(
		(entry) =>
			entry.sourceId === sourceId &&
			entry.replicateId === replicateId &&
			stream.ordinal >= entry.firstOrdinal &&
			stream.ordinal < entry.firstOrdinal + entry.count,
	);
	if (containing.length === 0)
		return {
			ok: false,
			issues: [
				issue(
					'$.ranges',
					'unknown-replay-range',
					'Replay source, replicate and ordinal need a declared committed range.',
				),
			],
		};
	if (containing.length > 1)
		return {
			ok: false,
			issues: [
				issue(
					'$.ranges',
					'ambiguous-replay-range',
					'Replay ordinal lies inside more than one committed range.',
				),
			],
		};
	const range = containing[0]!;
	const identity: SeedIdentity = {
		identityVersion: G4_IDENTITY_VERSION,
		recipeKey: manifest.recipeKey,
		role,
		purpose: manifest.random.purpose,
		designEpoch: manifest.random.designEpoch,
		randomizationId: replicate.randomizationId,
		replicateId,
		sourceId,
		sequenceId: range.sequenceId,
		stream,
	};
	const issues = validateSeedIdentity(identity);
	if (issues.length) return { ok: false, issues };
	return { ok: true, value: identity };
}
export function replaySeedKey(
	manifest: ReplayManifest,
	role: RandomRole,
	sourceId: string,
	replicateId: string,
	stream: SeedStream,
): ValidationResult<string> {
	const identity = replaySeedIdentity(manifest, role, sourceId, replicateId, stream);
	if (!identity.ok) return { ok: false, issues: identity.issues };
	return { ok: true, value: seedIdentityKey(identity.value) };
}
export function replayCoverageRanges(manifest: ReplayManifest): Map<string, number> {
	const totals = new Map<string, number>();
	for (const range of manifest.ranges) {
		const key = `${range.sourceId}|${range.replicateId}`;
		totals.set(key, (totals.get(key) ?? 0) + range.count);
	}
	return totals;
}

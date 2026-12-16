/**
 * G4 · serialized replay metadata verification against a trusted SamplingPlan.
 */
import {
	compareCodeUnits,
	encodeCanonicalTuple,
	issue,
	isPlainObject,
	type G4IdentityVersion,
	type G4RecipeVersion,
	type ValidationIssue,
} from './contract';
import type { G4_BRANCH_MAP_VERSION, G4_DIMENSION_MAP_VERSION } from './contract';
import type { ProposalOrigin, SamplingPurpose } from './random-coordinates';
import {
	getRegisteredPlanSpec,
	type ReplicateRandomization,
	type SamplingPlan,
	type SpectralSamplingSpec,
} from './sampling-plan';
import {
	sameSpectralModel,
	sourceUnitsKey,
	validateSourceUnits,
	type SourceUnits,
	type SpectralModel,
} from './units';

export type CommittedIntervalSummary = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly sequenceId: string;
	readonly firstOrdinal: number;
	readonly count: number;
};

export type SerializedReplayMetadata = {
	readonly identityVersion: G4IdentityVersion;
	readonly recipeVersion: G4RecipeVersion;
	readonly dimensionMapVersion: typeof G4_DIMENSION_MAP_VERSION;
	readonly branchMapVersion: typeof G4_BRANCH_MAP_VERSION;
	readonly snapshotKey: string;
	readonly measurementEpoch: string;
	readonly sourceId: string;
	readonly physicalRecipeKey: string;
	readonly samplingRecipeKey: string;
	readonly proposalEpoch: string;
	readonly proposalKeys: readonly string[];
	readonly proposalOrigin?: ProposalOrigin;
	readonly purpose: SamplingPurpose;
	readonly designEpoch: string;
	readonly units: SourceUnits;
	readonly spectral: SpectralModel;
	readonly spectralSampling?: SpectralSamplingSpec;
	readonly replicates: readonly ReplicateRandomization[];
	readonly committedIntervals: readonly CommittedIntervalSummary[];
};

function canonicalIntervalsSignature(intervals: readonly CommittedIntervalSummary[]): string {
	const sorted = [...intervals]
		.map((entry) => [
			entry.sourceId,
			entry.replicateId,
			entry.sequenceId,
			entry.firstOrdinal,
			entry.count,
		])
		.sort((a, b) => compareCodeUnits(encodeCanonicalTuple(a), encodeCanonicalTuple(b)));
	return encodeCanonicalTuple(sorted);
}

/** Verify serialized replay metadata against the trusted SamplingPlan and committed intervals. */
export function verifyReplayMetadata(
	metadata: unknown,
	plan: SamplingPlan,
	committedIntervals: readonly CommittedIntervalSummary[],
	path = '$',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const spec = getRegisteredPlanSpec(plan);
	if (!spec) {
		issues.push(
			issue(
				'$.plan',
				'unregistered-sampling-plan',
				'Replay verification requires a registered sampling plan.',
			),
		);
		return issues;
	}
	if (!isPlainObject(metadata)) {
		issues.push(issue(path, 'missing-replay-metadata', 'Serialized replay metadata is required.'));
		return issues;
	}
	if (metadata.identityVersion !== spec.identityVersion)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'identity-version-mismatch',
				'Replay identity version disagrees with plan.',
			),
		);
	if (metadata.recipeVersion !== spec.recipeVersion)
		issues.push(
			issue(
				`${path}.recipeVersion`,
				'recipe-version-mismatch',
				'Replay recipe version disagrees with plan.',
			),
		);
	if (metadata.dimensionMapVersion !== spec.dimensionMapVersion)
		issues.push(
			issue(
				`${path}.dimensionMapVersion`,
				'dimension-map-version-mismatch',
				'Replay dimension map version disagrees with plan.',
			),
		);
	if (metadata.branchMapVersion !== spec.branchMapVersion)
		issues.push(
			issue(
				`${path}.branchMapVersion`,
				'branch-map-version-mismatch',
				'Replay branch map version disagrees with plan.',
			),
		);
	for (const key of [
		'snapshotKey',
		'measurementEpoch',
		'sourceId',
		'physicalRecipeKey',
		'samplingRecipeKey',
		'proposalEpoch',
		'purpose',
		'designEpoch',
	] as const) {
		if (metadata[key] !== spec[key])
			issues.push(
				issue(
					`${path}.${key}`,
					`replay-${key}-mismatch`,
					`Replay ${key} disagrees with frozen sampling plan.`,
				),
			);
	}
	if (encodeCanonicalTuple([metadata.proposalKeys]) !== encodeCanonicalTuple([spec.proposalKeys]))
		issues.push(
			issue(
				`${path}.proposalKeys`,
				'replay-proposal-keys-mismatch',
				'Replay proposal keys disagree with plan.',
			),
		);
	if (
		!isPlainObject(metadata.units) ||
		validateSourceUnits(metadata.units).length > 0 ||
		sourceUnitsKey(metadata.units as SourceUnits) !== sourceUnitsKey(spec.units)
	)
		issues.push(
			issue(`${path}.units`, 'replay-units-mismatch', 'Replay source units disagree with plan.'),
		);
	if (
		!isPlainObject(metadata.spectral) ||
		!sameSpectralModel(metadata.spectral as SpectralModel, spec.units.spectral)
	)
		issues.push(
			issue(
				`${path}.spectral`,
				'replay-spectral-mismatch',
				'Replay spectral model disagrees with plan.',
			),
		);
	if (
		encodeCanonicalTuple([metadata.spectralSampling ?? null]) !==
		encodeCanonicalTuple([spec.spectralSampling ?? null])
	)
		issues.push(
			issue(
				`${path}.spectralSampling`,
				'replay-spectral-sampling-mismatch',
				'Replay spectral sampling specification disagrees with plan.',
			),
		);
	if (
		encodeCanonicalTuple([metadata.proposalOrigin ?? null]) !==
		encodeCanonicalTuple([spec.proposalOrigin ?? null])
	)
		issues.push(
			issue(
				`${path}.proposalOrigin`,
				'replay-proposal-origin-mismatch',
				'Replay proposalOrigin disagrees with plan.',
			),
		);
	if (encodeCanonicalTuple([metadata.replicates]) !== encodeCanonicalTuple([spec.replicates]))
		issues.push(
			issue(
				`${path}.replicates`,
				'replay-replicates-mismatch',
				'Replay replicate randomizations disagree with plan.',
			),
		);
	if (!Array.isArray(metadata.committedIntervals)) {
		issues.push(
			issue(
				`${path}.committedIntervals`,
				'missing-committed-intervals',
				'Committed intervals are required.',
			),
		);
	} else {
		const expected = canonicalIntervalsSignature(committedIntervals);
		const actual = canonicalIntervalsSignature(
			metadata.committedIntervals as CommittedIntervalSummary[],
		);
		if (actual !== expected)
			issues.push(
				issue(
					`${path}.committedIntervals`,
					'replay-committed-intervals-mismatch',
					'Replay committed intervals disagree with committed draw set.',
				),
			);
	}
	return issues;
}

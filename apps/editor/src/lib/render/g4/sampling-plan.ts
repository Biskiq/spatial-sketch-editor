/**
 * G4 · Authority 2: Sampling plan, draw resolution and replay verification.
 */
import {
	G4_IDENTITY_VERSION,
	assertValid,
	encodeCanonicalTuple,
	freezeContract,
	issue,
	isNonNegativeInteger,
	isPositiveInteger,
	type G4_BRANCH_MAP_VERSION,
	type G4_DIMENSION_MAP_VERSION,
	type G4IdentityVersion,
	type G4RecipeVersion,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	BOUNCE_DIMENSION_SLOTS,
	DIMENSION_MAP,
	LAUNCH_DIMENSION_SLOTS,
	RANDOM_ROLES,
	SAMPLING_PURPOSES,
	bounceDimension,
	isEstimationPurpose,
	launchDimension,
	launchIdentityKey,
	randomCoordinateKey,
	validateProposalOrigin,
	type BounceDimensionSlot,
	type LaunchDimensionSlot,
	type LaunchIdentity,
	type PilotSamplingPurpose,
	type ProposalOrigin,
	type RandomCoordinate,
	type RandomRole,
	type SamplingPurpose,
} from './random-coordinates';
import {
	readSamplingPlanSpec,
	validateCheckedOrdinalIntervals,
	validateSamplingPlanSpec,
} from './sampling-plan-validation';
import type { SourceUnits } from './units';
import type { SpectralBundleSpec } from './wavelength-lanes';

export {
	BOUNCE_DIMENSION_SLOTS,
	DIMENSION_MAP,
	LAUNCH_DIMENSION_SLOTS,
	RANDOM_ROLES,
	SAMPLING_PURPOSES,
	bounceDimension,
	isEstimationPurpose,
	launchDimension,
	launchIdentityKey,
	randomCoordinateKey,
	readSamplingPlanSpec,
	validateCheckedOrdinalIntervals,
	validateProposalOrigin,
	validateSamplingPlanSpec,
	type BounceDimensionSlot,
	type LaunchDimensionSlot,
	type LaunchIdentity,
	type PilotSamplingPurpose,
	type ProposalOrigin,
	type RandomCoordinate,
	type RandomRole,
	type SamplingPurpose,
};

export type SamplingDesignKind = 'per-source-complete' | 'global-source-mixture' | 'unequal-strata';

export type SamplingLaw =
	| { readonly kind: 'iid'; readonly lawKey: string }
	| { readonly kind: 'rqmc-prefix'; readonly lawKey: string; readonly scrambleKind: string }
	| {
			readonly kind: 'mixture';
			readonly lawKey: string;
			readonly componentKeys: readonly string[];
	  };

export type ReplicateRandomization = {
	readonly replicateId: string;
	readonly randomizationId: string;
};

export type CheckedOrdinalInterval = {
	readonly replicateId: string;
	readonly sequenceId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly samplingLaw: SamplingLaw;
};

export type SpectralQuadratureNodeSpec = {
	readonly nodeKey: string;
	readonly wavelengthNm: number;
	readonly nodeWeight: number;
	readonly selectionProbability: number;
	readonly expectedLane?: number;
};

export type SpectralSamplingSpec =
	| SpectralBundleSpec
	| {
			readonly kind: 'full-domain-sampling';
			readonly minNm: number;
			readonly maxNm: number;
			readonly expectedLane: number;
	  }
	| {
			readonly kind: 'selected-stratum';
			readonly expectedLane: number;
			readonly strata: readonly {
				readonly stratumId: string;
				readonly selectionProbability: number;
				readonly minNm: number;
				readonly maxNm: number;
			}[];
	  }
	| {
			readonly kind: 'complete-stratified-bundle';
			readonly strata: readonly {
				readonly stratumId: string;
				readonly sampleCount: number;
				readonly selectionProbability: number;
				readonly minNm: number;
				readonly maxNm: number;
				readonly expectedLanes: readonly number[];
			}[];
	  }
	| {
			readonly kind: 'discrete-shared-quadrature';
			readonly quadratureId: string;
			readonly nodes: readonly SpectralQuadratureNodeSpec[];
	  };

export type SamplingPlanSpec = {
	readonly identityVersion: G4IdentityVersion;
	readonly recipeVersion: G4RecipeVersion;
	readonly dimensionMapVersion: typeof G4_DIMENSION_MAP_VERSION;
	readonly branchMapVersion: typeof G4_BRANCH_MAP_VERSION;
	readonly snapshotKey: string;
	readonly measurementEpoch: string;
	readonly sourceId: string;
	readonly units: SourceUnits;
	readonly spectralSampling?: SpectralSamplingSpec;
	readonly baseGain: number;
	readonly shapeKey: string;
	readonly spectrumKey: string;
	readonly mediumKey: string;
	readonly physicalRecipeKey: string;
	readonly samplingRecipeKey: string;
	readonly pdfFamily: string;
	readonly proposalEpoch: string;
	readonly proposalKeys: readonly string[];
	readonly proposalOrigin?: ProposalOrigin;
	readonly designKind: SamplingDesignKind;
	readonly purpose: SamplingPurpose;
	readonly designEpoch: string;
	readonly replicates: readonly ReplicateRandomization[];
	readonly plannedIntervals: readonly CheckedOrdinalInterval[];
};

export type ResolvedDraw = {
	readonly identity: LaunchIdentity;
	readonly launchKey: string;
	readonly snapshotKey: string;
	readonly sourceId: string;
	readonly replicateId: string;
	readonly ordinal: number;
	readonly sequenceId: string;
	readonly designEpoch: string;
	readonly randomizationId: string;
	readonly proposalEpoch: string;
	readonly proposalKeys: readonly string[];
	readonly samplingLaw: SamplingLaw;
	readonly purpose: SamplingPurpose;
	readonly physicalRecipeKey: string;
	readonly samplingRecipeKey: string;
};

export type SamplingPlan = {
	readonly contract: 'g4-sampling-plan/v1';
	readonly planKey: string;
	readonly sourceId: string;
	readonly snapshotKey: string;
	readonly measurementEpoch: string;
	getSpec(): SamplingPlanSpec;
	resolveDraw(replicateId: string, ordinal: number): ValidationResult<ResolvedDraw>;
	isIntervalPlanned(
		replicateId: string,
		firstOrdinal: number,
		count: number,
	): ValidationResult<{ readonly sequenceId: string; readonly samplingLaw: SamplingLaw }>;
	deriveCoordinate(input: {
		readonly replicateId: string;
		readonly ordinal: number;
		readonly role: RandomRole;
		readonly lane?: number;
		readonly splitAncestry?: readonly number[];
		readonly bounce?: number;
		readonly eventDimension: number;
		readonly rejectionAttempt?: number;
	}): ValidationResult<{ readonly coordinate: RandomCoordinate; readonly key: string }>;
};

type PlanRecord = {
	readonly spec: SamplingPlanSpec;
	readonly planKey: string;
	readonly replicatesById: ReadonlyMap<string, ReplicateRandomization>;
	readonly intervalsByReplicate: ReadonlyMap<string, readonly CheckedOrdinalInterval[]>;
	/** The launch, its admission and the store each resolve the same draw in turn. */
	lastDraw: ValidationResult<ResolvedDraw> | null;
};

/** Characters of a plan key hashed between two pauses. */
export const PLAN_KEY_STEP = 32_768;

const REGISTERED_PLANS = new WeakMap<SamplingPlan, PlanRecord>();

export function isRegisteredSamplingPlan(value: unknown): value is SamplingPlan {
	return typeof value === 'object' && value !== null && REGISTERED_PLANS.has(value as SamplingPlan);
}

export function getRegisteredPlanSpec(plan: SamplingPlan): SamplingPlanSpec | null {
	return REGISTERED_PLANS.get(plan)?.spec ?? null;
}

export function samplingPlanKey(spec: SamplingPlanSpec): string {
	return encodeCanonicalTuple(['g4-sampling-plan/v1', spec]);
}

function resolveDrawFromRecord(
	record: PlanRecord,
	replicateId: string,
	ordinal: number,
): ValidationResult<ResolvedDraw> {
	const { spec, lastDraw } = record;
	if (
		lastDraw?.ok &&
		lastDraw.value.ordinal === ordinal &&
		lastDraw.value.replicateId === replicateId
	)
		return lastDraw;
	const rep = record.replicatesById.get(replicateId);
	if (!rep)
		return {
			ok: false,
			issues: [
				issue('$.replicateId', 'unknown-replicate', 'Replicate is not declared in sampling plan.'),
			],
		};
	if (!isNonNegativeInteger(ordinal))
		return {
			ok: false,
			issues: [
				issue('$.ordinal', 'invalid-ordinal', 'Ordinal must be a nonnegative safe integer.'),
			],
		};
	const list = record.intervalsByReplicate.get(replicateId) ?? [];
	const interval = list.find(
		(entry) => ordinal >= entry.firstOrdinal && ordinal < entry.firstOrdinal + entry.count,
	);
	if (!interval)
		return {
			ok: false,
			issues: [
				issue(
					'$.ordinal',
					'unplanned-ordinal',
					'Ordinal does not lie inside any planned interval.',
				),
			],
		};
	const identity: LaunchIdentity = Object.freeze({
		measurementEpoch: spec.measurementEpoch,
		sourceId: spec.sourceId,
		replicateId,
		ordinal,
	});
	record.lastDraw = Object.freeze({
		ok: true as const,
		value: Object.freeze({
			identity,
			launchKey: launchIdentityKey(identity),
			snapshotKey: spec.snapshotKey,
			sourceId: spec.sourceId,
			replicateId,
			ordinal,
			sequenceId: interval.sequenceId,
			designEpoch: spec.designEpoch,
			randomizationId: rep.randomizationId,
			proposalEpoch: spec.proposalEpoch,
			proposalKeys: spec.proposalKeys,
			samplingLaw: interval.samplingLaw,
			purpose: spec.purpose,
			physicalRecipeKey: spec.physicalRecipeKey,
			samplingRecipeKey: spec.samplingRecipeKey,
		}),
	});
	return record.lastDraw;
}

export function createSamplingPlan(specInput: SamplingPlanSpec): SamplingPlan {
	const spec = freezeContract(assertValid('SamplingPlanSpec', readSamplingPlanSpec(specInput)));
	const planKey = samplingPlanKey(spec);
	const replicatesById = new Map(spec.replicates.map((rep) => [rep.replicateId, rep]));
	const intervalsByReplicate = new Map<string, CheckedOrdinalInterval[]>();
	for (const interval of spec.plannedIntervals) {
		const list = intervalsByReplicate.get(interval.replicateId) ?? [];
		list.push(interval);
		intervalsByReplicate.set(interval.replicateId, list);
	}
	for (const list of intervalsByReplicate.values())
		list.sort((a, b) => a.firstOrdinal - b.firstOrdinal);
	const record: PlanRecord = {
		spec,
		planKey,
		replicatesById,
		intervalsByReplicate,
		lastDraw: null,
	};

	const handle: SamplingPlan = Object.freeze({
		contract: 'g4-sampling-plan/v1',
		planKey,
		sourceId: spec.sourceId,
		snapshotKey: spec.snapshotKey,
		measurementEpoch: spec.measurementEpoch,
		getSpec: () => record.spec,
		resolveDraw: (replicateId: string, ordinal: number) =>
			resolveDrawFromRecord(record, replicateId, ordinal),
		isIntervalPlanned(replicateId: string, firstOrdinal: number, count: number) {
			if (!record.replicatesById.has(replicateId))
				return {
					ok: false,
					issues: [
						issue(
							'$.replicateId',
							'unknown-replicate',
							'Replicate is not declared in sampling plan.',
						),
					],
				};
			if (!isNonNegativeInteger(firstOrdinal) || !isPositiveInteger(count))
				return {
					ok: false,
					issues: [
						issue(
							'$.interval',
							'invalid-interval',
							'Interval requires nonnegative firstOrdinal and positive count.',
						),
					],
				};
			const end = firstOrdinal + count;
			if (!Number.isSafeInteger(end))
				return {
					ok: false,
					issues: [
						issue(
							'$.count',
							'interval-endpoint-overflow',
							'Interval endpoint exceeds safe integer range.',
						),
					],
				};
			const list = record.intervalsByReplicate.get(replicateId) ?? [];
			const containing = list.find(
				(entry) => firstOrdinal >= entry.firstOrdinal && end <= entry.firstOrdinal + entry.count,
			);
			if (!containing)
				return {
					ok: false,
					issues: [
						issue(
							'$.interval',
							'interval-outside-plan',
							'Interval must fall within a single planned interval (one sequence and frozen sampling law).',
						),
					],
				};
			return {
				ok: true,
				value: freezeContract({
					sequenceId: containing.sequenceId,
					samplingLaw: containing.samplingLaw,
				}),
			};
		},
		deriveCoordinate(input) {
			const drawResult = resolveDrawFromRecord(record, input.replicateId, input.ordinal);
			if (!drawResult.ok) return drawResult;
			const issues: ValidationIssue[] = [];
			if (!RANDOM_ROLES.includes(input.role))
				issues.push(issue('$.role', 'unknown-random-role', 'Unknown random role.'));
			const lane = input.lane ?? 0;
			const splitAncestry = input.splitAncestry ?? [];
			const bounce = input.bounce ?? 0;
			const rejectionAttempt = input.rejectionAttempt ?? 0;
			if (!isNonNegativeInteger(lane))
				issues.push(issue('$.lane', 'invalid-lane', 'Lane must be nonnegative integer.'));
			if (!Array.isArray(splitAncestry) || !splitAncestry.every(isNonNegativeInteger))
				issues.push(
					issue(
						'$.splitAncestry',
						'invalid-split-ancestry',
						'Split ancestry must be nonnegative integers.',
					),
				);
			if (!isNonNegativeInteger(bounce))
				issues.push(issue('$.bounce', 'invalid-bounce', 'Bounce must be nonnegative integer.'));
			if (!isNonNegativeInteger(input.eventDimension))
				issues.push(
					issue(
						'$.eventDimension',
						'invalid-event-dimension',
						'Event dimension must be nonnegative integer.',
					),
				);
			if (!isNonNegativeInteger(rejectionAttempt))
				issues.push(
					issue(
						'$.rejectionAttempt',
						'invalid-rejection-attempt',
						'Rejection attempt must be nonnegative integer.',
					),
				);
			if (issues.length) return { ok: false, issues };
			const draw = drawResult.value;
			const coordinate: RandomCoordinate = {
				identityVersion: G4_IDENTITY_VERSION,
				planKey,
				sourceId: draw.sourceId,
				purpose: draw.purpose,
				role: input.role,
				designEpoch: draw.designEpoch,
				randomizationId: draw.randomizationId,
				proposalEpoch: draw.proposalEpoch,
				replicateId: draw.replicateId,
				sequenceId: draw.sequenceId,
				ordinal: draw.ordinal,
				lane,
				splitAncestry: [...splitAncestry],
				bounce,
				eventDimension: input.eventDimension,
				rejectionAttempt,
			};
			return {
				ok: true,
				value: freezeContract({ coordinate, key: randomCoordinateKey(coordinate) }),
			};
		},
	});
	REGISTERED_PLANS.set(handle, record);
	return handle;
}

export {
	verifyReplayMetadata,
	type CommittedIntervalSummary,
	type SerializedReplayMetadata,
} from './replay-verify';

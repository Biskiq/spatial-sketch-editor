/**
 * G4 · root transactions and sink observations.
 *
 * A root transaction carries the proposal randomness, selected emission,
 * complete descendant histories with their medium stacks and the first-arrival
 * sink observations (including misses and cancellations). Counting belongs to
 * a committed complete root, not to a descendant.
 *
 * Completeness is executable, not declared metadata: every non-launch history
 * names its parent with bounce+1 and split ancestry extended by one child
 * index; terminal and cancelled leaves match exactly one sink of their
 * outcome; continuing histories carry at most one incident observation; sink
 * event ids are unique; and a complete root has no open or cancelled branch.
 * Incomplete and cancelled roots (and duplicate root identities) never enter
 * the normalization denominator.
 */
import {
	G4_IDENTITY_VERSION,
	assertValid,
	freezeContract,
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	isRecord,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import { validateDescendant, validateSinkEvent, type RootTransaction } from './source-root-schema';
import { validateAncestry } from './source-root-ancestry';
import { validateCompleteness, validateSinkBindings } from './source-root-validation';
import type { SourceUnits, SpectralModel } from './units';

export type {
	CoupledSpectralNode,
	DescendantEvent,
	DescendantOutcome,
	DescendantStatus,
	MediumStackEntry,
	PrefixFlags,
	RootDescendant,
	RootTransaction,
	RootTransactionStatus,
	SinkEvent,
	SinkEventKind,
	SinkNormalizationStage,
	SinkSpectral,
} from './source-root-schema';

export function validateRootTransaction(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isRecord(value)) {
		issues.push(issue(path, 'missing-root-transaction', 'A root transaction is required.'));
		return issues;
	}
	const t = value;
	if (t.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	for (const key of [
		'sourceId',
		'replicateId',
		'designEpoch',
		'randomizationId',
		'proposalId',
		'snapshotKey',
		'sequenceId',
	] as const)
		if (!isNonEmptyString(t[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-root-identity', `${key} must be a nonempty string.`),
			);
	if (!isNonNegativeInteger(t.ordinal))
		issues.push(
			issue(
				`${path}.ordinal`,
				'invalid-root-ordinal',
				'Root ordinal must be a nonnegative integer.',
			),
		);
	if (t.status !== 'complete' && t.status !== 'incomplete' && t.status !== 'cancelled')
		issues.push(
			issue(
				`${path}.status`,
				'invalid-root-status',
				'Root status must be complete, incomplete or cancelled.',
			),
		);
	if (typeof t.complete !== 'boolean')
		issues.push(issue(`${path}.complete`, 'invalid-complete-flag', 'complete must be boolean.'));
	else if (t.complete !== (t.status === 'complete'))
		issues.push(
			issue(
				`${path}.complete`,
				'completeness-status-mismatch',
				'complete must equal status === "complete".',
			),
		);
	let descendants: Record<string, unknown>[] = [];
	const rawDescendants = Array.isArray(t.descendants) ? t.descendants : [];
	if (!Array.isArray(t.descendants) || rawDescendants.length === 0) {
		issues.push(
			issue(
				`${path}.descendants`,
				'missing-descendants',
				'A root transaction needs at least its launch descendant.',
			),
		);
	} else {
		for (let index = 0; index < rawDescendants.length; index++)
			validateDescendant(rawDescendants[index], `${path}.descendants[${index}]`, issues);
		descendants = Array.from(rawDescendants).filter(isRecord);
	}
	let sinks: Record<string, unknown>[] = [];
	const rawSinks = Array.isArray(t.sink) ? t.sink : [];
	if (!Array.isArray(t.sink)) {
		issues.push(issue(`${path}.sink`, 'missing-sink', 'Sink observations must be a list.'));
	} else {
		const historyIds = new Set(descendants.map((d) => d.historyId).filter(isNonEmptyString));
		const seenEventIds = new Set<string>();
		for (let index = 0; index < rawSinks.length; index++)
			validateSinkEvent(
				rawSinks[index],
				`${path}.sink[${index}]`,
				historyIds,
				seenEventIds,
				issues,
			);
		sinks = Array.from(rawSinks).filter(isRecord);
	}
	if (descendants.length) {
		const { children } = validateAncestry(descendants, path, issues);
		validateSinkBindings(descendants, sinks, path, issues);
		validateCompleteness(t.status, descendants, sinks, children, path, issues);
	}
	return issues;
}

export function readRootTransaction(value: unknown, path = '$'): ValidationResult<RootTransaction> {
	return resultOf<RootTransaction>(validateRootTransaction(value, path), value);
}

export function createRootTransaction(value: RootTransaction): RootTransaction {
	const issues = validateRootTransaction(value);
	if (issues.length === 0 && value.status !== 'complete')
		issues.push(
			issue(
				'$.status',
				'incomplete-root-transaction',
				'Only complete root transactions can be committed.',
			),
		);
	return freezeContract(assertValid('RootTransaction', resultOf<RootTransaction>(issues, value)));
}

export function rootTransactionKey(root: RootTransaction): string {
	// Proposal choice is an attribute of one draw, not a second draw identity: the
	// same ordinal under a changed proposal ID must not be counted twice.
	return JSON.stringify([
		root.sourceId,
		root.replicateId,
		root.designEpoch,
		root.randomizationId,
		root.snapshotKey,
		root.sequenceId,
		root.ordinal,
	]);
}

export type RootAdmissionResult =
	| {
			readonly admitted: true;
			readonly root: RootTransaction;
			readonly counts: {
				readonly descendants: number;
				readonly sinks: number;
				readonly terminal: number;
				readonly incident: number;
			};
	  }
	| {
			readonly admitted: false;
			readonly reason: 'invalid' | 'incomplete' | 'cancelled';
			readonly issues: readonly ValidationIssue[];
	  };

export function admitRootTransaction(root: RootTransaction): RootAdmissionResult {
	const issues = validateRootTransaction(root);
	if (issues.length) return { admitted: false, reason: 'invalid', issues };
	if (root.status === 'incomplete')
		return {
			admitted: false,
			reason: 'incomplete',
			issues: [
				issue(
					'$.status',
					'incomplete-root-transaction',
					'Incomplete root cannot enter the denominator.',
				),
			],
		};
	if (root.status === 'cancelled')
		return {
			admitted: false,
			reason: 'cancelled',
			issues: [
				issue(
					'$.status',
					'cancelled-root-transaction',
					'Cancelled root cannot enter the denominator.',
				),
			],
		};
	return {
		admitted: true,
		root,
		counts: {
			descendants: root.descendants.length,
			sinks: root.sink.length,
			terminal: root.descendants.filter((d) => d.status === 'terminal').length,
			incident: root.sink.filter((s) => s.kind === 'incident').length,
		},
	};
}

export type RootExclusion = {
	readonly key: string;
	readonly reason: 'invalid' | 'incomplete' | 'cancelled' | 'duplicate';
	readonly issues: readonly ValidationIssue[];
};

export type RootNormalizationCount = {
	readonly sourceId: string;
	readonly replicateId: string;
	/** Snapshot identity prevents two accepted scenes from sharing one denominator. */
	readonly snapshotKey: string;
	readonly designEpoch: string;
	readonly randomizationId: string;
	readonly sequenceId: string;
	readonly roots: number;
	readonly misses: number;
};

export type RootAdmissionBatch = {
	readonly admitted: readonly RootTransaction[];
	readonly excluded: readonly RootExclusion[];
	/** Exactly-once complete-root counts per source and replicate; never one pooled denominator. */
	readonly normalizationCounts: readonly RootNormalizationCount[];
};

/** Admit complete roots at most once each; excluded roots never enter the denominator. */
export function admitRootTransactions(
	roots: readonly RootTransaction[],
	stratum?: RootSourceStratum,
): RootAdmissionBatch {
	const admitted: RootTransaction[] = [];
	const excluded: RootExclusion[] = [];
	const seenKeys = new Set<string>();
	type MutableNormalizationCount = {
		sourceId: string;
		replicateId: string;
		snapshotKey: string;
		designEpoch: string;
		randomizationId: string;
		sequenceId: string;
		roots: number;
		misses: number;
	};
	const counts = new Map<string, MutableNormalizationCount>();
	for (const root of roots) {
		const key =
			typeof root === 'object' && root !== null ? rootTransactionKey(root) : '<invalid-root>';
		const result = admitRootTransaction(root);
		if (!result.admitted) {
			excluded.push({ key, reason: result.reason, issues: result.issues });
			continue;
		}
		if (stratum) {
			const joinIssues = validateRootAgainstSourceStratum(result.root, stratum);
			if (joinIssues.length) {
				excluded.push({ key, reason: 'invalid', issues: joinIssues });
				continue;
			}
		}
		if (seenKeys.has(key)) {
			excluded.push({
				key,
				reason: 'duplicate',
				issues: [
					issue('$.ordinal', 'duplicate-root-identity', 'A root identity was already admitted.'),
				],
			});
			continue;
		}
		seenKeys.add(key);
		admitted.push(result.root);
		const countKey = JSON.stringify([
			result.root.sourceId,
			result.root.replicateId,
			result.root.snapshotKey,
			result.root.designEpoch,
			result.root.randomizationId,
			result.root.sequenceId,
		]);
		const entry = counts.get(countKey) ?? {
			sourceId: result.root.sourceId,
			replicateId: result.root.replicateId,
			snapshotKey: result.root.snapshotKey,
			designEpoch: result.root.designEpoch,
			randomizationId: result.root.randomizationId,
			sequenceId: result.root.sequenceId,
			roots: 0,
			misses: 0,
		};
		entry.roots += 1;
		if (result.root.sink.every((sink) => sink.kind === 'miss')) entry.misses += 1;
		counts.set(countKey, entry);
	}
	return { admitted, excluded, normalizationCounts: [...counts.values()] };
}

/** Structural source-stratum join accepted by root admission. */
export type RootSourceStratum = {
	readonly sourceId: string;
	readonly snapshotKey: string;
	readonly units: SourceUnits;
	readonly proposalEpoch: string;
	readonly proposalKeys: readonly string[];
	readonly sequence: {
		readonly sequenceId: string;
		readonly designEpoch: string;
	};
	readonly replicates: readonly {
		readonly replicateId: string;
		readonly randomizationId: string;
	}[];
	readonly ranges: readonly {
		readonly replicateId: string;
		readonly sequenceId?: string;
		readonly firstOrdinal: number;
		readonly count: number;
	}[];
};

/**
 * Whether an incident sink preserves wavelength-conditioned amplitudes and is
 * admissible as input to a coupled spectral query (distinct from a projected
 * RGB diagnostic).
 */
export function sinkAdmissibleForCoupledQuery(sink: RootTransaction['sink'][number]): boolean {
	if (sink.kind !== 'incident') return false;
	if (sink.spectral.kind === 'coupled-spectral') return sink.spectral.dualApplied === false;
	if (sink.spectral.kind === 'monochromatic') return true;
	return false;
}

function sinkMatchesSourceSpectral(
	sink: RootTransaction['sink'][number],
	spectral: SpectralModel,
): boolean {
	if (spectral.kind === 'rgb')
		return sink.spectral.kind === 'rgb' && sink.spectral.projectedDiagnostic !== true;
	if (spectral.kind === 'monochromatic')
		return (
			sink.spectral.kind === 'monochromatic' && sink.spectral.wavelengthNm === spectral.wavelengthNm
		);
	// Coupled spectral incident sinks must preserve wavelength-conditioned
	// amplitudes (either coupled spectral nodes or a single-lane wavelength sample
	// inside the source spectral range). Projected RGB is irreversible and refused.
	if (sink.spectral.kind === 'coupled-spectral')
		return (
			sink.spectral.dualApplied === false &&
			sink.spectral.nodes.length > 0 &&
			sink.spectral.nodes.every(
				(node) => node.wavelengthNm >= spectral.minNm && node.wavelengthNm <= spectral.maxNm,
			)
		);
	if (sink.spectral.kind === 'monochromatic')
		return (
			sink.spectral.wavelengthNm >= spectral.minNm && sink.spectral.wavelengthNm <= spectral.maxNm
		);
	return false;
}

/** Validate that a root draw identity joins an accepted source stratum and committed range. */
export function validateRootAgainstSourceStratum(
	root: RootTransaction,
	stratum: RootSourceStratum,
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isNonEmptyString(stratum.sourceId))
		issues.push(issue('$.stratum.sourceId', 'invalid-source-id', 'Source stratum id is required.'));
	if (!isNonEmptyString(stratum.snapshotKey))
		issues.push(
			issue(
				'$.stratum.snapshotKey',
				'invalid-snapshot-key',
				'Source stratum snapshot is required.',
			),
		);
	if (!isNonEmptyString(stratum.sequence?.sequenceId))
		issues.push(
			issue(
				'$.stratum.sequence.sequenceId',
				'invalid-sequence-id',
				'Source sequence id is required.',
			),
		);
	if (!isNonEmptyString(stratum.sequence?.designEpoch))
		issues.push(
			issue(
				'$.stratum.sequence.designEpoch',
				'invalid-design-epoch',
				'Source design epoch is required.',
			),
		);
	if (!Array.isArray(stratum.proposalKeys) || !stratum.proposalKeys.includes(root.proposalId))
		issues.push(
			issue(
				'$.proposalId',
				'root-proposal-mismatch',
				'Root proposal must be one of the stratum proposal keys.',
			),
		);
	if (root.sourceId !== stratum.sourceId)
		issues.push(
			issue('$.sourceId', 'root-source-mismatch', 'Root source must match the source stratum.'),
		);
	if (root.snapshotKey !== stratum.snapshotKey)
		issues.push(
			issue(
				'$.snapshotKey',
				'root-snapshot-mismatch',
				'Root snapshot must match the source stratum snapshot.',
			),
		);
	if (root.designEpoch !== stratum.sequence.designEpoch)
		issues.push(
			issue(
				'$.designEpoch',
				'root-design-mismatch',
				'Root design epoch must match the source stratum sequence design epoch.',
			),
		);
	const replicate = stratum.replicates.find((entry) => entry.replicateId === root.replicateId);
	if (!replicate)
		issues.push(
			issue(
				'$.replicateId',
				'root-replicate-mismatch',
				'Root replicate is absent from the source stratum.',
			),
		);
	else if (replicate.randomizationId !== root.randomizationId)
		issues.push(
			issue(
				'$.randomizationId',
				'root-randomization-mismatch',
				'Root randomization must match the declared replicate randomization.',
			),
		);
	const containingRanges = stratum.ranges.filter(
		(range) =>
			range.replicateId === root.replicateId &&
			root.ordinal >= range.firstOrdinal &&
			root.ordinal < range.firstOrdinal + range.count,
	);
	if (containingRanges.length === 0) {
		issues.push(
			issue(
				'$.ordinal',
				'root-outside-committed-range',
				'Root ordinal must lie inside a committed complete range.',
			),
		);
		if (root.sequenceId !== stratum.sequence.sequenceId)
			issues.push(
				issue(
					'$.sequenceId',
					'root-sequence-mismatch',
					'Root sequence must match the source stratum sequence.',
				),
			);
	} else if (containingRanges.length > 1) {
		issues.push(
			issue(
				'$.ordinal',
				'root-ambiguous-committed-range',
				'Root ordinal lies inside more than one committed range.',
			),
		);
	} else {
		const expectedSequenceId = containingRanges[0]!.sequenceId ?? stratum.sequence.sequenceId;
		if (root.sequenceId !== expectedSequenceId)
			issues.push(
				issue(
					'$.sequenceId',
					'root-sequence-mismatch',
					`Root sequence ${root.sequenceId} does not match committed range sequence ${expectedSequenceId}.`,
				),
			);
	}
	for (const sink of root.sink) {
		if (sink.kind !== 'incident') continue;
		if (!sinkMatchesSourceSpectral(sink, stratum.units.spectral))
			issues.push(
				issue(
					'$.sink',
					'root-sink-spectral-mismatch',
					'Incident sink spectral mode must match the source stratum spectral mode.',
				),
			);
	}
	return issues;
}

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
import { validateCompleteness, validateSinkBindings } from './source-root-validation';

export type {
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
} from './source-root-schema';

function validateExpectedChildren(
	descendants: readonly Record<string, unknown>[],
	children: ReadonlyMap<string, string[]>,
	childIndices: ReadonlyMap<string, number[]>,
	path: string,
	issues: ValidationIssue[],
) {
	descendants.forEach((d, index) => {
		if (!isNonEmptyString(d.historyId) || !isNonNegativeInteger(d.expectedChildCount)) return;
		const base = `${path}.descendants[${index}]`;
		const id = d.historyId;
		const expected = d.expectedChildCount;
		const actual = children.get(id)?.length ?? 0;
		if (actual !== expected)
			issues.push(
				issue(
					`${base}.expectedChildCount`,
					'expected-child-count-mismatch',
					`History expects ${expected} direct children but records ${actual}.`,
				),
			);
		const indices = childIndices.get(id) ?? [];
		const unique = new Set(indices);
		const inRange = indices.every((entry) => entry >= 0 && entry < expected);
		if (indices.length !== expected || unique.size !== expected || !inRange)
			issues.push(
				issue(
					`${base}.splitAncestry`,
					'split-child-index-mismatch',
					'Direct children must cover contiguous unique split indices 0..expectedChildCount-1.',
				),
			);
	});
}

function validateAncestry(
	descendants: readonly Record<string, unknown>[],
	path: string,
	issues: ValidationIssue[],
) {
	const byId = new Map<string, Record<string, unknown>>();
	descendants.forEach((d, index) => {
		const id = d.historyId;
		if (typeof id !== 'string') return;
		if (byId.has(id))
			issues.push(
				issue(
					`${path}.descendants[${index}].historyId`,
					'duplicate-history-id',
					'History ids must be unique in a root.',
				),
			);
		else byId.set(id, d);
	});
	const launches: Record<string, unknown>[] = [];
	const children = new Map<string, string[]>();
	const childIndices = new Map<string, number[]>();
	for (const d of descendants) {
		if (!isNonEmptyString(d.historyId)) continue;
		children.set(d.historyId, []);
		childIndices.set(d.historyId, []);
	}
	descendants.forEach((d, index) => {
		const base = `${path}.descendants[${index}]`;
		if (d.parentHistoryId === null) {
			launches.push(d);
			if (d.event !== 'launch')
				issues.push(
					issue(
						`${base}.event`,
						'launch-event-mismatch',
						'The launch descendant must carry the launch event.',
					),
				);
			if (d.bounce !== 0 || !Array.isArray(d.splitAncestry) || d.splitAncestry.length !== 0)
				issues.push(
					issue(
						base,
						'invalid-launch-lineage',
						'Launch must have bounce 0 and empty split ancestry.',
					),
				);
			return;
		}
		if (!isNonEmptyString(d.parentHistoryId)) return;
		if (d.event === 'launch')
			issues.push(
				issue(
					`${base}.event`,
					'unexpected-launch-event',
					'Only the launch descendant may carry the launch event.',
				),
			);
		const parent = byId.get(d.parentHistoryId);
		if (!parent) {
			issues.push(
				issue(
					`${base}.parentHistoryId`,
					'unknown-parent-history',
					'Parent history is not in this root.',
				),
			);
			return;
		}
		if (parent.status !== 'continuing')
			issues.push(
				issue(
					`${base}.parentHistoryId`,
					'parent-not-continuing',
					'A closed history cannot have children.',
				),
			);
		if (d.bounce !== (parent.bounce as number) + 1)
			issues.push(
				issue(
					`${base}.bounce`,
					'bounce-mismatch',
					'Child bounce must equal parent bounce plus one.',
				),
			);
		const parentAncestry = Array.isArray(parent.splitAncestry)
			? (parent.splitAncestry as number[])
			: [];
		const ancestry = Array.isArray(d.splitAncestry) ? (d.splitAncestry as number[]) : [];
		if (
			ancestry.length !== parentAncestry.length + 1 ||
			!parentAncestry.every((entry, i) => ancestry[i] === entry)
		)
			issues.push(
				issue(
					`${base}.splitAncestry`,
					'ancestry-prefix-mismatch',
					'Child split ancestry must extend its parent by one child index.',
				),
			);
		if (isNonEmptyString(d.historyId)) {
			const list = children.get(d.parentHistoryId);
			if (list) list.push(d.historyId);
			const last = ancestry[ancestry.length - 1];
			if (isNonNegativeInteger(last)) {
				const indices = childIndices.get(d.parentHistoryId);
				if (indices) indices.push(last);
			}
		}
	});
	if (launches.length !== 1)
		issues.push(
			issue(
				`${path}.descendants`,
				'invalid-launch-count',
				'A root needs exactly one launch descendant.',
			),
		);
	descendants.forEach((d, index) => {
		const base = `${path}.descendants[${index}]`;
		const flags = d.prefixFlags as Record<string, unknown> | undefined;
		if (d.parentHistoryId === null) {
			if (flags && (flags.hasSpecular !== false || flags.hasDiffuse !== false))
				issues.push(
					issue(
						`${base}.prefixFlags`,
						'launch-prefix-not-empty',
						'Launch has an empty light-side prefix.',
					),
				);
			return;
		}
		const parent = byId.get(String(d.parentHistoryId));
		const parentFlags = parent?.prefixFlags as Record<string, unknown> | undefined;
		if (!flags || !parentFlags) return;
		const sEvent = d.event === 'specular' || d.event === 'transmission' || d.event === 'sheet';
		const expectedSpecular = Boolean(parentFlags.hasSpecular) || sEvent;
		const expectedDiffuse = Boolean(parentFlags.hasDiffuse) || d.event === 'diffuse';
		if (flags.hasSpecular !== expectedSpecular || flags.hasDiffuse !== expectedDiffuse)
			issues.push(
				issue(
					`${base}.prefixFlags`,
					'prefix-transition-mismatch',
					'Prefix flags must accumulate S and diffuse events along the history.',
				),
			);
	});
	const seenKeys = new Set<string>();
	descendants.forEach((d, index) => {
		if (
			isNonNegativeInteger(d.lane) &&
			Array.isArray(d.splitAncestry) &&
			Array.from(d.splitAncestry).every(isNonNegativeInteger)
		) {
			const key = `${d.lane}:${d.splitAncestry.join('.')}`;
			if (seenKeys.has(key))
				issues.push(
					issue(
						`${path}.descendants[${index}]`,
						'duplicate-branch',
						'Lane and split ancestry must be unique within a root.',
					),
				);
			seenKeys.add(key);
		}
	});
	validateExpectedChildren(descendants, children, childIndices, path, issues);
	return { byId, children };
}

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
export function admitRootTransactions(roots: readonly RootTransaction[]): RootAdmissionBatch {
	const admitted: RootTransaction[] = [];
	const excluded: RootExclusion[] = [];
	const seenKeys = new Set<string>();
	const counts = new Map<
		string,
		{ sourceId: string; replicateId: string; roots: number; misses: number }
	>();
	for (const root of roots) {
		const key =
			typeof root === 'object' && root !== null ? rootTransactionKey(root) : '<invalid-root>';
		const result = admitRootTransaction(root);
		if (!result.admitted) {
			excluded.push({ key, reason: result.reason, issues: result.issues });
			continue;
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
		const countKey = JSON.stringify([result.root.sourceId, result.root.replicateId]);
		const entry = counts.get(countKey) ?? {
			sourceId: result.root.sourceId,
			replicateId: result.root.replicateId,
			roots: 0,
			misses: 0,
		};
		entry.roots += 1;
		if (result.root.sink.every((sink) => sink.kind === 'miss')) entry.misses += 1;
		counts.set(countKey, entry);
	}
	return { admitted, excluded, normalizationCounts: [...counts.values()] };
}

/** Validate that a root draw identity joins an accepted source stratum and committed range. */
export function validateRootAgainstSourceStratum(
	root: RootTransaction,
	stratum: {
		readonly sourceId: string;
		readonly designEpoch: string;
		readonly replicates: readonly {
			readonly replicateId: string;
			readonly randomizationId: string;
		}[];
		readonly ranges: readonly {
			readonly replicateId: string;
			readonly firstOrdinal: number;
			readonly count: number;
		}[];
	},
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (root.sourceId !== stratum.sourceId)
		issues.push(
			issue('$.sourceId', 'root-source-mismatch', 'Root source must match the source stratum.'),
		);
	if (root.designEpoch !== stratum.designEpoch)
		issues.push(
			issue(
				'$.designEpoch',
				'root-design-mismatch',
				'Root design epoch must match the source stratum.',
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
	const inRange = stratum.ranges.some(
		(range) =>
			range.replicateId === root.replicateId &&
			root.ordinal >= range.firstOrdinal &&
			root.ordinal < range.firstOrdinal + range.count,
	);
	if (!inRange)
		issues.push(
			issue(
				'$.ordinal',
				'root-outside-committed-range',
				'Root ordinal must lie inside a committed complete range.',
			),
		);
	return issues;
}

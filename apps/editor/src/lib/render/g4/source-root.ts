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
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import { validateDescendant, validateSinkEvent, type RootTransaction } from './source-root-schema';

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
	for (const d of descendants) {
		const id = String(d.historyId);
		if (!children.has(id)) children.set(id, []);
	}
	descendants.forEach((d, index) => {
		const base = `${path}.descendants[${index}]`;
		if (d.parentHistoryId === null) {
			launches.push(d);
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
		const list = children.get(String(d.parentHistoryId));
		if (list) list.push(String(d.historyId));
	});
	if (launches.length !== 1)
		issues.push(
			issue(
				`${path}.descendants`,
				'invalid-launch-count',
				'A root needs exactly one launch descendant.',
			),
		);
	const seenKeys = new Set<string>();
	descendants.forEach((d, index) => {
		if (typeof d.lane === 'number' && Array.isArray(d.splitAncestry)) {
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
	return { byId, children };
}

function validateSinkBindings(
	descendants: readonly Record<string, unknown>[],
	sinks: readonly Record<string, unknown>[],
	path: string,
	issues: ValidationIssue[],
) {
	const byHistory = new Map<string, Record<string, unknown>[]>();
	for (const sink of sinks) {
		if (typeof sink.historyId !== 'string') continue;
		const list = byHistory.get(sink.historyId) ?? [];
		list.push(sink);
		byHistory.set(sink.historyId, list);
	}
	descendants.forEach((d, index) => {
		const id = String(d.historyId);
		const base = `${path}.descendants[${index}]`;
		const attached = byHistory.get(id) ?? [];
		const incidents = attached.filter((sink) => sink.kind === 'incident');
		if (incidents.length > 1)
			issues.push(
				issue(
					base,
					'multiple-incident-sinks',
					'At most one incident observation is allowed per history.',
				),
			);
		if (d.status === 'continuing') {
			if (attached.some((sink) => sink.kind !== 'incident'))
				issues.push(
					issue(
						base,
						'continuing-terminal-sink',
						'A continuing history can only carry an incident sink.',
					),
				);
			return;
		}
		const expected = String(d.outcome);
		if (attached.length !== 1)
			issues.push(
				issue(
					base,
					'missing-terminal-sink',
					'A terminal or cancelled history needs exactly one matching sink.',
				),
			);
		else if (attached[0]!.kind !== expected)
			issues.push(
				issue(
					base,
					'outcome-sink-mismatch',
					`History outcome ${expected} does not match sink kind ${String(attached[0]!.kind)}.`,
				),
			);
	});
}

function validateCompleteness(
	status: unknown,
	descendants: readonly Record<string, unknown>[],
	sinks: readonly Record<string, unknown>[],
	children: ReadonlyMap<string, string[]>,
	path: string,
	issues: ValidationIssue[],
) {
	const openLeaves = descendants.filter(
		(d) => d.status === 'continuing' && (children.get(String(d.historyId))?.length ?? 0) === 0,
	);
	if (status === 'complete') {
		if (descendants.some((d) => d.status === 'cancelled'))
			issues.push(
				issue(
					`${path}.descendants`,
					'complete-with-cancelled-branch',
					'Complete root cannot contain a cancelled branch.',
				),
			);
		if (sinks.some((sink) => sink.kind === 'cancelled'))
			issues.push(
				issue(
					`${path}.sink`,
					'complete-with-cancellation',
					'Complete root cannot contain a cancellation sink.',
				),
			);
		if (openLeaves.length > 0)
			issues.push(
				issue(
					`${path}.descendants`,
					'complete-with-open-branch',
					'Complete root cannot contain an open continuing leaf.',
				),
			);
		if (!descendants.some((d) => d.status === 'terminal'))
			issues.push(
				issue(
					`${path}.descendants`,
					'complete-without-terminal',
					'Complete root needs at least one terminal leaf.',
				),
			);
	} else if (status === 'cancelled') {
		if (!sinks.some((sink) => sink.kind === 'cancelled'))
			issues.push(
				issue(
					`${path}.sink`,
					'cancelled-without-marker',
					'Cancelled root needs an explicit cancelled sink.',
				),
			);
	} else if (status === 'incomplete') {
		if (openLeaves.length === 0)
			issues.push(
				issue(
					`${path}.descendants`,
					'incomplete-without-open-branch',
					'Incomplete root needs an open continuing leaf.',
				),
			);
	}
}

export function validateRootTransaction(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-root-transaction', 'A root transaction is required.'));
		return issues;
	}
	const t = value as Record<string, unknown>;
	if (t.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	for (const key of ['sourceId', 'replicateId', 'proposalId', 'snapshotKey', 'sequenceId'] as const)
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
	if (!Array.isArray(t.descendants) || t.descendants.length === 0) {
		issues.push(
			issue(
				`${path}.descendants`,
				'missing-descendants',
				'A root transaction needs at least its launch descendant.',
			),
		);
	} else {
		t.descendants.forEach((entry, index) => {
			validateDescendant(entry, `${path}.descendants[${index}]`, issues);
		});
		descendants = t.descendants as Record<string, unknown>[];
	}
	let sinks: Record<string, unknown>[] = [];
	if (!Array.isArray(t.sink)) {
		issues.push(issue(`${path}.sink`, 'missing-sink', 'Sink observations must be a list.'));
	} else {
		const historyIds = new Set(descendants.map((d) => String(d.historyId)));
		const seenEventIds = new Set<string>();
		t.sink.forEach((entry, index) => {
			validateSinkEvent(entry, `${path}.sink[${index}]`, historyIds, seenEventIds, issues);
		});
		sinks = t.sink as Record<string, unknown>[];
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
	return [
		root.sourceId,
		root.replicateId,
		root.proposalId,
		root.snapshotKey,
		root.sequenceId,
		String(root.ordinal),
	].join('|');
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

export type RootAdmissionBatch = {
	readonly admitted: readonly RootTransaction[];
	readonly excluded: readonly RootExclusion[];
	/** Exactly-once complete-root count; incomplete, cancelled and duplicate roots never add. */
	readonly normalizationDenominator: number;
};

/** Admit complete roots at most once each; excluded roots never enter the denominator. */
export function admitRootTransactions(roots: readonly RootTransaction[]): RootAdmissionBatch {
	const admitted: RootTransaction[] = [];
	const excluded: RootExclusion[] = [];
	const seenKeys = new Set<string>();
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
	}
	return { admitted, excluded, normalizationDenominator: admitted.length };
}

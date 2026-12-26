/**
 * G4 · root history node schema, ancestry closure and prefix derivation.
 */
import type { Rgb } from '../atmosphere/types';
import {
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	isPlainObject,
	isRgb,
	type PlainObjectTest,
	type ValidationIssue,
} from './contract';
import type { NoDepositOutcome } from './incident-quantity';
import {
	EMPTY_PREFIX_FLAGS,
	advancePrefixFlags,
	validatePrefixFlags,
	type PrefixEvent,
	type PrefixFlags,
} from './path';

export type MediumStackEntry = {
	readonly occurrencePath: string;
	readonly mediumKey: string;
};

export type DescendantStatus = 'continuing' | 'terminal' | 'cancelled';
export type DescendantOutcome = 'incident' | NoDepositOutcome | 'cancelled';

export type HistoryNode = {
	readonly historyId: string;
	readonly parentHistoryId: string | null;
	readonly lane: number;
	readonly splitAncestry: readonly number[];
	readonly expectedChildCount: number;
	readonly bounce: number;
	readonly event: PrefixEvent;
	readonly sheetBreaksExchange?: boolean;
	readonly measure: 'mass' | 'density';
	readonly mediumStack: readonly MediumStackEntry[];
	readonly throughput: Rgb;
	readonly prefixFlags: PrefixFlags;
	readonly status: DescendantStatus;
	readonly outcome: DescendantOutcome | null;
};

const PREFIX_EVENTS: readonly PrefixEvent[] = [
	'launch',
	'specular',
	'diffuse',
	'transmission',
	'sheet-reflection',
	'sheet-transmission',
	'identity-connector',
	'escape',
	'terminated',
];

const TERMINAL_OUTCOMES: readonly DescendantOutcome[] = [
	'incident',
	'miss',
	'escape',
	'absorbed',
	'intercepted',
	'truncated',
	'unresolved',
];

function validateMediumStack(
	stack: unknown,
	path: string,
	issues: ValidationIssue[],
	isPlain: PlainObjectTest,
): void {
	if (!Array.isArray(stack)) {
		issues.push(issue(path, 'missing-medium-stack', 'Medium stack list is required.'));
		return;
	}
	if (stack.length === 0) return;
	const seen = new Set<string>();
	stack.forEach((raw, idx) => {
		const base = `${path}[${idx}]`;
		if (!isPlain(raw)) {
			issues.push(issue(base, 'invalid-medium-entry', 'Medium entry must be a plain object.'));
			return;
		}
		if (!isNonEmptyString(raw.occurrencePath))
			issues.push(
				issue(
					`${base}.occurrencePath`,
					'invalid-occurrence-path',
					'Medium occurrencePath is required.',
				),
			);
		else if (seen.has(raw.occurrencePath))
			issues.push(
				issue(
					`${base}.occurrencePath`,
					'repeated-medium-occurrence',
					'Medium occurrence stack entries must be unique.',
				),
			);
		else seen.add(raw.occurrencePath);
		if (!isNonEmptyString(raw.mediumKey))
			issues.push(issue(`${base}.mediumKey`, 'invalid-medium-key', 'Medium key is required.'));
	});
}

export function validateHistoryNodes(
	rawNodes: unknown,
	path: string,
	issues: ValidationIssue[],
	isPlain: PlainObjectTest = isPlainObject,
): {
	readonly nodes: readonly HistoryNode[];
	readonly byId: ReadonlyMap<string, HistoryNode>;
	readonly derivedFlags: ReadonlyMap<string, PrefixFlags>;
	readonly children: ReadonlyMap<string, string[]>;
} {
	const empty = {
		nodes: [] as HistoryNode[],
		byId: new Map<string, HistoryNode>(),
		derivedFlags: new Map<string, PrefixFlags>(),
		children: new Map<string, string[]>(),
	};
	if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
		issues.push(
			issue(path, 'missing-descendants', 'Root history requires at least its launch node.'),
		);
		return empty;
	}
	const validNodes: HistoryNode[] = [];
	const byId = new Map<string, HistoryNode>();
	const children = new Map<string, string[]>();
	const childIndices = new Map<string, number[]>();
	const seenBranch = new Set<string>();

	rawNodes.forEach((raw, index) => {
		const base = `${path}[${index}]`;
		if (!isPlain(raw)) {
			issues.push(issue(base, 'invalid-descendant', 'History node must be a plain object.'));
			return;
		}
		const start = issues.length;
		if (!isNonEmptyString(raw.historyId))
			issues.push(issue(`${base}.historyId`, 'invalid-history-id', 'historyId is required.'));
		else if (byId.has(raw.historyId))
			issues.push(issue(`${base}.historyId`, 'duplicate-history-id', 'historyId must be unique.'));
		if (raw.parentHistoryId !== null && !isNonEmptyString(raw.parentHistoryId))
			issues.push(
				issue(
					`${base}.parentHistoryId`,
					'invalid-parent-history',
					'parentHistoryId must be null or nonempty string.',
				),
			);
		if (!isNonNegativeInteger(raw.lane))
			issues.push(issue(`${base}.lane`, 'invalid-lane', 'lane must be nonnegative integer.'));
		if (!Array.isArray(raw.splitAncestry) || !raw.splitAncestry.every(isNonNegativeInteger))
			issues.push(
				issue(
					`${base}.splitAncestry`,
					'invalid-split-ancestry',
					'splitAncestry must be nonnegative integers.',
				),
			);
		if (!isNonNegativeInteger(raw.expectedChildCount))
			issues.push(
				issue(
					`${base}.expectedChildCount`,
					'invalid-expected-child-count',
					'expectedChildCount must be nonnegative integer.',
				),
			);
		if (!isNonNegativeInteger(raw.bounce))
			issues.push(issue(`${base}.bounce`, 'invalid-bounce', 'bounce must be nonnegative integer.'));
		if (!PREFIX_EVENTS.includes(raw.event as PrefixEvent))
			issues.push(issue(`${base}.event`, 'unknown-descendant-event', 'Unknown descendant event.'));
		if (raw.sheetBreaksExchange !== undefined && typeof raw.sheetBreaksExchange !== 'boolean')
			issues.push(
				issue(
					`${base}.sheetBreaksExchange`,
					'invalid-sheet-policy',
					'sheetBreaksExchange must be boolean.',
				),
			);
		if (raw.measure !== 'mass' && raw.measure !== 'density')
			issues.push(issue(`${base}.measure`, 'invalid-measure', 'measure must be mass or density.'));
		if (!isRgb(raw.throughput) || raw.throughput.some((entry) => entry < 0))
			issues.push(
				issue(
					`${base}.throughput`,
					'invalid-throughput',
					'throughput must be finite nonnegative RGB.',
				),
			);
		validatePrefixFlags(raw.prefixFlags, `${base}.prefixFlags`, issues, isPlain);
		validateMediumStack(raw.mediumStack, `${base}.mediumStack`, issues, isPlain);
		if (raw.status !== 'continuing' && raw.status !== 'terminal' && raw.status !== 'cancelled')
			issues.push(
				issue(`${base}.status`, 'invalid-descendant-status', 'Unknown descendant status.'),
			);
		else if (raw.status === 'continuing' && raw.outcome !== null)
			issues.push(
				issue(
					`${base}.outcome`,
					'continuing-with-outcome',
					'Continuing node must have null outcome.',
				),
			);
		else if (
			raw.status === 'terminal' &&
			!TERMINAL_OUTCOMES.includes(raw.outcome as DescendantOutcome)
		)
			issues.push(
				issue(
					`${base}.outcome`,
					'invalid-terminal-outcome',
					'Terminal node requires a valid terminal outcome.',
				),
			);
		else if (raw.status === 'cancelled' && raw.outcome !== 'cancelled')
			issues.push(
				issue(
					`${base}.outcome`,
					'invalid-cancelled-outcome',
					'Cancelled node requires cancelled outcome.',
				),
			);
		if ((raw.status === 'terminal' || raw.status === 'cancelled') && raw.expectedChildCount !== 0)
			issues.push(
				issue(
					`${base}.expectedChildCount`,
					'closed-child-expectation',
					'Closed node cannot expect children.',
				),
			);
		if (issues.length === start) {
			const node = raw as unknown as HistoryNode;
			validNodes.push(node);
			byId.set(node.historyId, node);
			children.set(node.historyId, []);
			childIndices.set(node.historyId, []);
			// Both are checked integers, so this text is unique.
			const branchKey = `${node.lane}|${node.splitAncestry.join()}`;
			if (seenBranch.has(branchKey))
				issues.push(
					issue(base, 'duplicate-branch', 'Lane and splitAncestry must be unique within a root.'),
				);
			seenBranch.add(branchKey);
		}
	});

	const launches: HistoryNode[] = [];
	validNodes.forEach((node, index) => {
		const base = `${path}[${index}]`;
		if (node.parentHistoryId === null) {
			launches.push(node);
			if (node.event !== 'launch')
				issues.push(
					issue(`${base}.event`, 'launch-event-mismatch', 'Launch node must carry event launch.'),
				);
			if (node.bounce !== 0 || node.splitAncestry.length !== 0)
				issues.push(
					issue(
						base,
						'invalid-launch-lineage',
						'Launch node must have bounce 0 and empty splitAncestry.',
					),
				);
			return;
		}
		if (node.event === 'launch')
			issues.push(
				issue(
					`${base}.event`,
					'unexpected-launch-event',
					'Only the launch node may carry event launch.',
				),
			);
		const parent = byId.get(node.parentHistoryId);
		if (!parent) {
			issues.push(
				issue(`${base}.parentHistoryId`, 'unknown-parent-history', 'Parent history not found.'),
			);
			return;
		}
		if (parent.status !== 'continuing')
			issues.push(
				issue(
					`${base}.parentHistoryId`,
					'parent-not-continuing',
					'Closed parent cannot have children.',
				),
			);
		if (node.bounce !== parent.bounce + 1)
			issues.push(
				issue(`${base}.bounce`, 'bounce-mismatch', 'Child bounce must equal parent bounce + 1.'),
			);
		if (
			node.splitAncestry.length !== parent.splitAncestry.length + 1 ||
			!parent.splitAncestry.every((v, idx) => node.splitAncestry[idx] === v)
		)
			issues.push(
				issue(
					`${base}.splitAncestry`,
					'ancestry-prefix-mismatch',
					'Child splitAncestry must extend parent by one index.',
				),
			);
		children.get(parent.historyId)!.push(node.historyId);
		childIndices.get(parent.historyId)!.push(node.splitAncestry[node.splitAncestry.length - 1]!);
	});
	if (launches.length !== 1)
		issues.push(
			issue(path, 'invalid-launch-count', 'Root history requires exactly one launch node.'),
		);

	const derivedFlags = new Map<string, PrefixFlags>();
	const derive = (node: HistoryNode, visiting: Set<string>): PrefixFlags => {
		const cached = derivedFlags.get(node.historyId);
		if (cached) return cached;
		if (visiting.has(node.historyId)) return EMPTY_PREFIX_FLAGS;
		visiting.add(node.historyId);
		let expected: PrefixFlags;
		if (node.parentHistoryId === null) {
			expected = EMPTY_PREFIX_FLAGS;
		} else {
			const parent = byId.get(node.parentHistoryId);
			expected = parent
				? advancePrefixFlags(derive(parent, visiting), node.event, {
						sheetBreaksExchange: node.sheetBreaksExchange,
					})
				: EMPTY_PREFIX_FLAGS;
		}
		visiting.delete(node.historyId);
		derivedFlags.set(node.historyId, expected);
		return expected;
	};
	validNodes.forEach((node, index) => {
		const base = `${path}[${index}]`;
		const expected = derive(node, new Set<string>());
		if (
			node.prefixFlags.hasSpecular !== expected.hasSpecular ||
			node.prefixFlags.hasDiffuse !== expected.hasDiffuse ||
			node.prefixFlags.exchangeGap !== expected.exchangeGap
		)
			issues.push(
				issue(
					`${base}.prefixFlags`,
					node.parentHistoryId === null ? 'launch-prefix-not-empty' : 'prefix-transition-mismatch',
					'Prefix flags must equal the derived light-side prefix transition.',
				),
			);
		const actualChildren = children.get(node.historyId)?.length ?? 0;
		if (actualChildren !== node.expectedChildCount)
			issues.push(
				issue(
					`${base}.expectedChildCount`,
					'expected-child-count-mismatch',
					`Node expects ${node.expectedChildCount} children but has ${actualChildren}.`,
				),
			);
		if (actualChildren === 0 && node.expectedChildCount === 0) return;
		const indices = childIndices.get(node.historyId) ?? [];
		const unique = new Set(indices);
		if (
			indices.length !== node.expectedChildCount ||
			unique.size !== node.expectedChildCount ||
			!indices.every((v) => v >= 0 && v < node.expectedChildCount)
		)
			issues.push(
				issue(
					`${base}.splitAncestry`,
					'split-child-index-mismatch',
					'Direct children must cover contiguous unique split indices 0..expectedChildCount-1.',
				),
			);
	});
	return { nodes: validNodes, byId, derivedFlags, children };
}

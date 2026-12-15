/** G4 · root ancestry, branch and prefix validation. */
import { issue, isNonEmptyString, isNonNegativeInteger, type ValidationIssue } from './contract';
import { advancePrefixFlags, type PrefixEvent, type PrefixFlags } from './prefix';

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

export function validateAncestry(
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
			if (
				flags &&
				(flags.hasSpecular !== false || flags.hasDiffuse !== false || flags.exchangeGap !== false)
			)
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
		const parentFlags = parent?.prefixFlags as PrefixFlags | undefined;
		if (!flags || !parentFlags) return;
		const expected = advancePrefixFlags(parentFlags, d.event as PrefixEvent);
		if (
			flags.hasSpecular !== expected.hasSpecular ||
			flags.hasDiffuse !== expected.hasDiffuse ||
			flags.exchangeGap !== expected.exchangeGap
		)
			issues.push(
				issue(
					`${base}.prefixFlags`,
					'prefix-transition-mismatch',
					'Prefix flags must follow the shared S/diffuse/exchange-break transition.',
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

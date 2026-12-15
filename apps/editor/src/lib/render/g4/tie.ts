/**
 * G4 · stable half-open tie rule for score domains.
 *
 * Score ownership uses half-open intervals `[start, end)` per coordinate domain.
 * Exact boundary equality belongs to the interval that starts there and never to
 * the interval that ends there. Intervals must not overlap in any domain, with
 * no epsilon tolerance, and the result is independent of input order.
 */
import {
	issue,
	isFiniteNumber,
	isNonEmptyString,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type ScoreTieInterval = {
	readonly leafId: string;
	/** Second coordinate domain (chart/axis) preserving stable tie identity. */
	readonly domainKey: string;
	readonly start: number;
	readonly end: number;
};

export function validateScoreTieIntervals(intervals: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(intervals)) {
		issues.push(issue(path, 'missing-tie-intervals', 'Tie intervals must be a list.'));
		return issues;
	}
	const byDomain = new Map<string, { start: number; end: number; index: number }[]>();
	const keys = new Set<string>();
	intervals.forEach((raw, index) => {
		const base = `${path}[${index}]`;
		if (typeof raw !== 'object' || raw === null) {
			issues.push(issue(base, 'invalid-tie-interval', 'Tie interval must be an object.'));
			return;
		}
		const entry = raw as Record<string, unknown>;
		if (!isNonEmptyString(entry.leafId))
			issues.push(issue(`${base}.leafId`, 'invalid-leaf-id', 'Tie interval leaf id is required.'));
		if (!isNonEmptyString(entry.domainKey))
			issues.push(
				issue(`${base}.domainKey`, 'invalid-domain-key', 'Tie interval domain key is required.'),
			);
		if (!isFiniteNumber(entry.start))
			issues.push(issue(`${base}.start`, 'invalid-tie-bound', 'Tie start must be finite.'));
		if (!isFiniteNumber(entry.end))
			issues.push(issue(`${base}.end`, 'invalid-tie-bound', 'Tie end must be finite.'));
		if (isFiniteNumber(entry.start) && isFiniteNumber(entry.end)) {
			if (!(entry.end > entry.start))
				issues.push(
					issue(`${base}`, 'empty-tie-interval', 'Tie interval must have positive length.'),
				);
			if (isNonEmptyString(entry.domainKey)) {
				const list = byDomain.get(entry.domainKey) ?? [];
				list.push({ start: entry.start, end: entry.end, index });
				byDomain.set(entry.domainKey, list);
			}
		}
		const key = JSON.stringify([entry.leafId, entry.domainKey, entry.start, entry.end]);
		if (keys.has(key))
			issues.push(issue(base, 'duplicate-tie-interval', 'Tie intervals must be unique.'));
		keys.add(key);
	});
	for (const [domainKey, list] of byDomain) {
		list.sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
		for (let i = 1; i < list.length; i += 1) {
			const previous = list[i - 1]!;
			const current = list[i]!;
			// Half-open overlap is exact: [a,b) and [c,d) intersect iff c < b.
			if (current.start < previous.end)
				issues.push(
					issue(
						`${path}[${current.index}]`,
						'overlapping-tie-interval',
						`Half-open intervals overlap in domain ${domainKey}; refine the partition instead of relying on input order.`,
					),
				);
		}
	}
	return issues;
}

export function resolveHalfOpenScoreTie(
	intervals: readonly ScoreTieInterval[],
	coordinate: number,
	domainKey?: string,
): ValidationResult<ScoreTieInterval | null> {
	const issues = validateScoreTieIntervals(intervals);
	if (!isFiniteNumber(coordinate))
		issues.push(issue('$.coordinate', 'invalid-tie-coordinate', 'Tie coordinate must be finite.'));
	const domains = new Set(intervals.map((entry) => entry.domainKey));
	let resolvedDomain = domainKey;
	if (resolvedDomain === undefined) {
		if (domains.size !== 1)
			issues.push(
				issue(
					'$.domainKey',
					'missing-tie-domain',
					'A tie coordinate must name its domain when intervals span more than one domain.',
				),
			);
		else resolvedDomain = [...domains][0];
	}
	if (issues.length) return { ok: false, issues };
	// Half-open rule: coordinate === end is not inside; coordinate === start is.
	const match = intervals.find(
		(entry) =>
			entry.domainKey === resolvedDomain && coordinate >= entry.start && coordinate < entry.end,
	);
	return { ok: true, value: match ?? null };
}

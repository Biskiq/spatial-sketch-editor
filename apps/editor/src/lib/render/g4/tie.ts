/**
 * G4 · stable half-open tie rule for score domains.
 *
 * Score ownership uses half-open intervals `[start, end)`: a boundary coordinate
 * belongs to the interval that starts at it and never to the interval that ends
 * at it. Intervals must not overlap, and the result is independent of input
 * order because matching is deterministic and validated.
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
	/** Optional second coordinate domain (chart/axis) preserving stable tie identity. */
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
	const intervalsTyped: { start: number; end: number; index: number }[] = [];
	const keys = new Set<string>();
	intervals.forEach((raw, index) => {
		const base = `${path}[${index}]`;
		const entry = raw as Record<string, unknown>;
		if (typeof entry !== 'object' || entry === null) {
			issues.push(issue(base, 'invalid-tie-interval', 'Tie interval must be an object.'));
			return;
		}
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
			intervalsTyped.push({ start: entry.start, end: entry.end, index });
		}
		const key = `${String(entry.leafId)}|${String(entry.domainKey)}|${String(entry.start)}|${String(entry.end)}`;
		if (keys.has(key))
			issues.push(issue(base, 'duplicate-tie-interval', 'Tie intervals must be unique.'));
		keys.add(key);
	});
	intervalsTyped.sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
	for (let i = 1; i < intervalsTyped.length; i += 1) {
		const previous = intervalsTyped[i - 1]!;
		const current = intervalsTyped[i]!;
		if (current.start < previous.end - 1e-12)
			issues.push(
				issue(
					`${path}[${current.index}]`,
					'overlapping-tie-interval',
					'Half-open score intervals must not overlap; refine the partition instead of relying on overlap order.',
				),
			);
	}
	return issues;
}

export function resolveHalfOpenScoreTie(
	intervals: readonly ScoreTieInterval[],
	coordinate: number,
): ValidationResult<ScoreTieInterval | null> {
	const issues = validateScoreTieIntervals(intervals);
	if (!isFiniteNumber(coordinate))
		issues.push(issue('$.coordinate', 'invalid-tie-coordinate', 'Tie coordinate must be finite.'));
	if (issues.length) return { ok: false, issues };
	// Half-open rule: coordinate === end is not inside; coordinate === start is.
	const match = intervals.find((entry) => coordinate >= entry.start && coordinate < entry.end);
	return { ok: true, value: match ?? null };
}

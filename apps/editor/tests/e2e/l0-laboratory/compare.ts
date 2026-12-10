/**
 * L0 · independent numerical comparison under the LF5 rules.
 *
 * - Sealed: candidate median and p95 ≤ 1% of the equally oriented exposed
 *   reference signal (and the reference itself must be sealed).
 * - Exposed: |candidate − reference| ≤ 10% of the reference, the reference must
 *   be a positive control, and full coverage is required.
 * - Reference uncertainty: the 95% half-width must be below one third of the
 *   tolerance, otherwise the verdict is `inconclusive`, never `pass`.
 * - A dark failed rendering cannot pass through normalization: an exposed
 *   candidate below half the reference fails whatever its relative scale.
 * Sentinels are reported with the same errors and never gate.
 */
import type { Fixture } from './fixtures';
import { validateReading, type OpticalReading } from './query';

export const COMPARISON_VERSION = 'l0-comparison@1';
export const SEALED_FRACTION = 0.01;
export const EXPOSED_FRACTION = 0.1;

export type Verdict = 'pass' | 'fail' | 'inconclusive' | 'report';

export type Comparison = {
	readonly queryId: string;
	readonly role: string;
	readonly verdict: Verdict;
	readonly candidate: { readonly mean: number; readonly median: number; readonly p95: number; readonly coverage: number };
	readonly reference: { readonly mean: number; readonly halfWidth95: number; readonly producer: string };
	readonly absoluteError: number;
	readonly relativeError: number | null;
	readonly sign: -1 | 0 | 1;
	/** Largest per-point absolute luminance error when both sides carry point values. */
	readonly spatialMaxAbsError: number | null;
	readonly tolerance: number;
	readonly reasons: readonly string[];
};

export type PointValues = Readonly<Record<string, readonly number[]>>;

export function compareReadings(input: {
	readonly fixture: Pick<Fixture, 'queries' | 'normalizers'>;
	readonly candidate: readonly OpticalReading[];
	readonly reference: readonly OpticalReading[];
	readonly candidatePoints?: PointValues;
	readonly referencePoints?: PointValues;
}): Comparison[] {
	const byId = <T extends { queryId: string }>(list: readonly T[]) => new Map(list.map((r) => [r.queryId, r]));
	const candidates = byId(input.candidate);
	const references = byId(input.reference);
	const out: Comparison[] = [];
	for (const query of input.fixture.queries) {
		const c = candidates.get(query.id);
		const r = references.get(query.id);
		const reasons: string[] = [];
		if (!c || !r) {
			out.push(missing(query.id, query.role, !c ? 'candidate reading missing' : 'reference reading missing'));
			continue;
		}
		for (const issue of [...validateReading(c), ...validateReading(r)]) reasons.push(`invalid reading: ${issue.path}: ${issue.message}`);
		const absoluteError = c.mean - r.mean;
		const sign = absoluteError > 0 ? 1 : absoluteError < 0 ? -1 : 0;
		const relativeError = r.mean > 0 ? Math.abs(absoluteError) / r.mean : null;
		const cp = input.candidatePoints?.[query.id];
		const rp = input.referencePoints?.[query.id];
		const spatialMaxAbsError =
			cp && rp && cp.length === rp.length && cp.length > 0
				? Math.max(...cp.map((value, i) => (Number.isFinite(value) ? Math.abs(value - rp[i]!) : Infinity)))
				: null;
		let tolerance = 0;
		let verdict: Verdict = 'report';
		if (query.role === 'sealed') {
			const exposedId = input.fixture.normalizers[query.id];
			const exposed = exposedId ? references.get(exposedId) : undefined;
			if (!exposed) reasons.push(`no exposed normalizer for ${query.id}`);
			const signal = exposed?.median ?? 0;
			tolerance = SEALED_FRACTION * signal;
			if (!(signal > 0)) reasons.push('the exposed normalizer is not a positive control');
			if (c.median > tolerance) reasons.push(`candidate median ${fmt(c.median)} > 1% of exposed ${fmt(signal)}`);
			if (c.p95 > tolerance) reasons.push(`candidate p95 ${fmt(c.p95)} > 1% of exposed ${fmt(signal)}`);
			if (r.median > tolerance || r.p95 > tolerance) reasons.push('the reference itself is not sealed');
			if (c.coverage.supported < 1) reasons.push(`candidate coverage ${c.coverage.supported} < 1`);
			verdict = reasons.length > 0 ? 'fail' : r.estimator.halfWidth95 >= tolerance / 3 ? 'inconclusive' : 'pass';
		} else if (query.role === 'exposed') {
			tolerance = EXPOSED_FRACTION * r.mean;
			if (!(r.mean > 0)) reasons.push('the reference is not a positive control');
			if (c.coverage.supported < 1) reasons.push(`candidate coverage ${c.coverage.supported} < 1`);
			if (r.coverage.supported < 1) reasons.push(`reference coverage ${r.coverage.supported} < 1`);
			if (c.mean < 0.5 * r.mean) reasons.push('dark candidate: below half the reference');
			if (Math.abs(absoluteError) > tolerance) reasons.push(`|error| ${fmt(Math.abs(absoluteError))} > 10% of ${fmt(r.mean)}`);
			verdict = reasons.length > 0 ? 'fail' : r.estimator.halfWidth95 >= tolerance / 3 ? 'inconclusive' : 'pass';
		} else if (reasons.length > 0) {
			verdict = 'fail';
		}
		out.push({
			queryId: query.id,
			role: query.role,
			verdict,
			candidate: { mean: c.mean, median: c.median, p95: c.p95, coverage: c.coverage.supported },
			reference: { mean: r.mean, halfWidth95: r.estimator.halfWidth95, producer: r.producer },
			absoluteError,
			relativeError,
			sign,
			spatialMaxAbsError,
			tolerance,
			reasons,
		});
	}
	return out;
}

function missing(queryId: string, role: string, reason: string): Comparison {
	return {
		queryId,
		role,
		verdict: 'fail',
		candidate: { mean: Number.NaN, median: Number.NaN, p95: Number.NaN, coverage: 0 },
		reference: { mean: Number.NaN, halfWidth95: Number.NaN, producer: 'none' },
		absoluteError: Number.NaN,
		relativeError: null,
		sign: 0,
		spatialMaxAbsError: null,
		tolerance: 0,
		reasons: [reason],
	};
}

const fmt = (value: number) => value.toPrecision(4);

/** Gate: every sealed and exposed comparison passes. */
export function gate(comparisons: readonly Comparison[]): 'pass' | 'fail' | 'inconclusive' {
	const gated = comparisons.filter((c) => c.role !== 'sentinel');
	if (gated.some((c) => c.verdict === 'fail')) return 'fail';
	if (gated.some((c) => c.verdict === 'inconclusive')) return 'inconclusive';
	return 'pass';
}

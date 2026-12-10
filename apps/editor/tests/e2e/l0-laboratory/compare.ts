/**
 * L0 · numerical comparison under the LF5 rules, bound to one matched experiment.
 *
 * A pair is compared only if both readings answer the same experiment: the
 * expected epoch (content and revision), the same query definition digest, the
 * query's own quantity, basis and path classes, the same integrated source
 * records, units and calibration. Anything else is an identity diagnostic and
 * fails, whatever the numbers say.
 *
 * - Sealed: candidate median and p95 ≤ 1% of the equally oriented exposed
 *   reference signal; the reference itself must be sealed and fully covered.
 * - Exposed: |candidate − reference| ≤ 10% of the reference, the reference must
 *   be a positive control, and both sides need full coverage.
 * - A dark failed rendering cannot pass through normalization: an exposed
 *   candidate below half the reference fails whatever its relative scale.
 * - Reference precision: the 95% half-width must reach its predeclared target
 *   and stay below a third of the tolerance; otherwise `inconclusive`, never
 *   `pass`.
 * - Sentinels never gate on accuracy (their band is reported), but an invalid,
 *   refused or mismatched sentinel fails, and an imprecise one is inconclusive.
 */
import type { Fixture } from './fixtures';
import { digest, LUMINANCE, validateReading, type OpticalQuery, type OpticalReading } from './query';

export const COMPARISON_VERSION = 'l0-comparison@2';
export const SEALED_FRACTION = 0.01;
export const EXPOSED_FRACTION = 0.1;

/** `report`: a sentinel compared validly; its accuracy is informational. */
export type Verdict = 'pass' | 'fail' | 'inconclusive' | 'report';

/** Blocking diagnostics fail a comparison; informational ones only describe it. */
export const BLOCKING = [
	'missing-reading',
	'invalid-reading',
	'epoch-mismatch',
	'query-mismatch',
	'quantity-mismatch',
	'basis-mismatch',
	'path-class-mismatch',
	'source-mismatch',
	'unit-mismatch',
	'refused',
	'unavailable',
	'no-normalizer',
	'not-positive-control',
	'candidate-not-sealed',
	'reference-not-sealed',
	'candidate-coverage',
	'reference-coverage',
	'dark-candidate',
	'exposed-error',
] as const;
export const INFORMATIONAL = ['sentinel-unavailable', 'sentinel-partial-coverage', 'sentinel-outside-band'] as const;
export const INCONCLUSIVE = ['reference-precision-insufficient'] as const;
export type DiagnosticCode = (typeof BLOCKING)[number] | (typeof INFORMATIONAL)[number] | (typeof INCONCLUSIVE)[number];
export type Diagnostic = { readonly code: DiagnosticCode; readonly message: string };

type Side = {
	readonly producer: string;
	readonly status: OpticalReading['status'] | 'missing';
	readonly mean: number | null;
	readonly median: number | null;
	readonly p95: number | null;
	readonly coverage: number;
	readonly halfWidth95: number | null;
	readonly target95: number | null;
};

export type Comparison = {
	readonly queryId: string;
	readonly role: OpticalQuery['role'];
	readonly verdict: Verdict;
	readonly candidate: Side;
	readonly reference: Side;
	readonly absoluteError: number | null;
	readonly relativeError: number | null;
	readonly sign: -1 | 0 | 1;
	/** Largest per-point absolute luminance error over points both sides measured. */
	readonly spatialMaxAbsError: number | null;
	readonly tolerance: number | null;
	readonly diagnostics: readonly Diagnostic[];
};

export type PointValues = Readonly<Record<string, readonly (number | null)[]>>;

const side = (r: OpticalReading | undefined): Side =>
	r === undefined
		? { producer: 'none', status: 'missing', mean: null, median: null, p95: null, coverage: 0, halfWidth95: null, target95: null }
		: {
				producer: r.producer,
				status: r.status,
				mean: r.mean,
				median: r.median,
				p95: r.p95,
				coverage: r.coverage?.supported ?? 0,
				halfWidth95: r.estimator?.halfWidth95 ?? null,
				target95: r.estimator?.target95 ?? null,
			};

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Identity diagnostics of one reading against the experiment it must answer. */
export function identityDiagnostics(
	query: OpticalQuery,
	reading: OpticalReading,
	expected: { readonly epoch: OpticalReading['epoch'] },
	label: string,
): Diagnostic[] {
	const out: Diagnostic[] = [];
	const add = (code: DiagnosticCode, message: string) => out.push({ code, message: `${label}: ${message}` });
	if (reading.epoch?.sourceContentId !== expected.epoch.sourceContentId || reading.epoch?.revisionId !== expected.epoch.revisionId) {
		add('epoch-mismatch', `epoch ${reading.epoch?.revisionId}/${reading.epoch?.sourceContentId} is not the run's ${expected.epoch.revisionId}/${expected.epoch.sourceContentId}`);
	}
	if (reading.querySha256 !== digest(query)) add('query-mismatch', 'answers a different query definition');
	if (reading.quantity !== query.quantity) add('quantity-mismatch', `reports ${reading.quantity}, the query asks ${query.quantity}`);
	if (reading.basis !== query.basis) add('basis-mismatch', `reports ${reading.basis}, the query asks ${query.basis}`);
	if (!same(reading.pathClasses ?? [], query.pathClasses)) {
		add('path-class-mismatch', `reports ${(reading.pathClasses ?? []).join('+')}, the query asks ${query.pathClasses.join('+')}`);
	}
	return out;
}

export function compareReadings(input: {
	readonly fixture: Pick<Fixture, 'queries' | 'normalizers'>;
	readonly epoch: OpticalReading['epoch'];
	readonly candidate: readonly OpticalReading[];
	readonly reference: readonly OpticalReading[];
	readonly candidatePoints?: PointValues;
	readonly referencePoints?: PointValues;
}): Comparison[] {
	const byId = (list: readonly OpticalReading[]) => new Map(list.map((r) => [r.queryId, r]));
	const candidates = byId(input.candidate);
	const references = byId(input.reference);
	const out: Comparison[] = [];
	for (const query of input.fixture.queries) {
		const c = candidates.get(query.id);
		const r = references.get(query.id);
		const diagnostics: Diagnostic[] = [];
		const add = (code: DiagnosticCode, message: string) => diagnostics.push({ code, message });
		let tolerance: number | null = null;
		const base = { queryId: query.id, role: query.role, candidate: side(c), reference: side(r) };
		if (!c || !r) {
			add('missing-reading', !c ? 'candidate reading missing' : 'reference reading missing');
			out.push({ ...base, verdict: 'fail', absoluteError: null, relativeError: null, sign: 0, spatialMaxAbsError: null, tolerance, diagnostics });
			continue;
		}
		for (const [label, reading] of [['candidate', c], ['reference', r]] as const) {
			for (const issue of validateReading(reading)) add('invalid-reading', `${label}: ${issue.path}: ${issue.message}`);
			diagnostics.push(...identityDiagnostics(query, reading, { epoch: input.epoch }, label));
		}
		if (c.sourceTableSha256 !== r.sourceTableSha256 || !same(c.sourceGroup ?? [], r.sourceGroup ?? [])) {
			add('source-mismatch', `candidate integrates [${(c.sourceGroup ?? []).join(', ')}], reference [${(r.sourceGroup ?? []).join(', ')}] with different records`);
		}
		if (c.status === 'measured' && r.status === 'measured' && (c.units.quantity !== r.units.quantity || c.units.calibration !== r.units.calibration || c.units.sourceScale !== r.units.sourceScale)) {
			add('unit-mismatch', `${c.units.quantity}/${c.units.calibration} against ${r.units.quantity}/${r.units.calibration}`);
		}
		for (const [label, reading] of [['candidate', c], ['reference', r]] as const) {
			if (reading.status === 'refused') add('refused', `${label} refuses the query: ${reading.reasons.join('; ')}`);
		}
		const sentinel = query.role === 'sentinel';
		if (r.status === 'unavailable') add('unavailable', `reference has no receiver: ${r.reasons.join('; ')}`);
		if (c.status === 'unavailable') {
			add(sentinel ? 'sentinel-unavailable' : 'unavailable', `candidate has no receiver: ${c.reasons.join('; ')}`);
		}
		const both = c.status === 'measured' && r.status === 'measured' && c.mean !== null && r.mean !== null;
		const absoluteError = both ? c.mean! - r.mean! : null;
		const sign = absoluteError === null ? 0 : absoluteError > 0 ? 1 : absoluteError < 0 ? -1 : 0;
		const relativeError = both && r.mean! > 0 ? Math.abs(absoluteError!) / r.mean! : null;
		const cp = input.candidatePoints?.[query.id];
		const rp = input.referencePoints?.[query.id];
		let spatialMaxAbsError: number | null = null;
		if (cp && rp && cp.length === rp.length) {
			const errors = cp.flatMap((value, i) => (value !== null && rp[i] !== null && Number.isFinite(value) ? [Math.abs(value - rp[i]!)] : []));
			spatialMaxAbsError = errors.length > 0 ? Math.max(...errors) : null;
		}
		const precise = (limit: number) => {
			const hw = r.estimator.halfWidth95;
			const targetMissed = r.estimator.precision === 'insufficient';
			if (targetMissed || !(hw < limit)) {
				add('reference-precision-insufficient', `reference 95% half-width ${fmt(hw)} ${targetMissed ? `missed its target ${fmt(r.estimator.target95 ?? Number.NaN)}` : `is not below ${fmt(limit)}`}`);
			}
		};
		if (both && query.role === 'sealed') {
			const exposedId = input.fixture.normalizers[query.id];
			const exposed = exposedId ? references.get(exposedId) : undefined;
			const signal = exposed?.status === 'measured' ? (exposed.median ?? 0) : 0;
			tolerance = SEALED_FRACTION * signal;
			if (!exposed) add('no-normalizer', `no exposed normalizer for ${query.id}`);
			else if (!(signal > 0)) add('not-positive-control', 'the exposed normalizer is not a positive control');
			if (c.median! > tolerance || c.p95! > tolerance) {
				add('candidate-not-sealed', `candidate median ${fmt(c.median!)} / p95 ${fmt(c.p95!)} > 1% of exposed ${fmt(signal)}`);
			}
			if (r.median! > tolerance || r.p95! > tolerance) add('reference-not-sealed', `reference median ${fmt(r.median!)} / p95 ${fmt(r.p95!)} > 1% of exposed ${fmt(signal)}`);
			if (c.coverage.supported < 1) add('candidate-coverage', `candidate coverage ${c.coverage.supported} < 1`);
			if (r.coverage.supported < 1) add('reference-coverage', `reference coverage ${r.coverage.supported} < 1`);
			precise(tolerance / 3);
		} else if (both && query.role === 'exposed') {
			tolerance = EXPOSED_FRACTION * r.mean!;
			if (!(r.mean! > 0)) add('not-positive-control', 'the reference is not a positive control');
			if (c.coverage.supported < 1) add('candidate-coverage', `candidate coverage ${c.coverage.supported} < 1`);
			if (r.coverage.supported < 1) add('reference-coverage', `reference coverage ${r.coverage.supported} < 1`);
			if (c.mean! < 0.5 * r.mean!) add('dark-candidate', 'dark candidate: below half the reference');
			if (Math.abs(absoluteError!) > tolerance) add('exposed-error', `|error| ${fmt(Math.abs(absoluteError!))} > 10% of ${fmt(r.mean!)}`);
			precise(tolerance / 3);
		} else if (both && sentinel) {
			tolerance = EXPOSED_FRACTION * r.mean!;
			if (c.coverage.supported < 1) add('sentinel-partial-coverage', `candidate coverage ${c.coverage.supported}`);
			if (r.coverage.supported < 1) add('reference-coverage', `reference coverage ${r.coverage.supported} < 1`);
			if (Math.abs(absoluteError!) > tolerance) add('sentinel-outside-band', `|error| ${fmt(Math.abs(absoluteError!))} > 10% of ${fmt(r.mean!)}`);
			precise(Math.max(tolerance / 3, r.estimator.target95 ?? 0) + Number.EPSILON);
		}
		const blocking = diagnostics.some((d) => (BLOCKING as readonly string[]).includes(d.code));
		const inconclusive = diagnostics.some((d) => (INCONCLUSIVE as readonly string[]).includes(d.code));
		const verdict: Verdict = blocking ? 'fail' : inconclusive ? 'inconclusive' : sentinel ? 'report' : 'pass';
		out.push({ ...base, verdict, absoluteError, relativeError, sign, spatialMaxAbsError, tolerance, diagnostics });
	}
	return out;
}

const fmt = (value: number) => value.toPrecision(4);

/** Gate: every comparison is valid, gated ones pass, and no reference precision is short. */
export function gate(comparisons: readonly Comparison[]): 'pass' | 'fail' | 'inconclusive' {
	if (comparisons.some((c) => c.verdict === 'fail')) return 'fail';
	if (comparisons.some((c) => c.verdict === 'inconclusive')) return 'inconclusive';
	return 'pass';
}

/** Footprint luminance per point from an RGB point buffer, null where the producer had no receiver. */
export function pointLuminance(values: Float32Array): (number | null)[] {
	const out: (number | null)[] = [];
	for (let i = 0; i < values.length; i += 3) {
		const rgb = [values[i]!, values[i + 1]!, values[i + 2]!] as const;
		out.push(rgb.every(Number.isFinite) ? LUMINANCE(rgb) : null);
	}
	return out;
}

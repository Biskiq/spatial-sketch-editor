import { createHash } from 'node:crypto';

/**
 * L0 · versioned optical queries and readings.
 *
 * A query names what to read and where, in the World frame, before any albedo,
 * view gain, tone mapping or output encoding. A reading answers it with its
 * units, calibration, footprint, coverage and estimator. Both are plain JSON so
 * the offline reference (another language) writes the same records.
 *
 * Laboratory tooling only: nothing here is imported by the product.
 */

export type Vec3 = readonly [number, number, number];
export type Rgb = readonly [number, number, number];

export const OPTICAL_QUERY_VERSION = 'l0-optical-query@1';
export const OPTICAL_READING_VERSION = 'l0-optical-reading@2';

/** Metres, +Y up, right-handed: the accepted World frame of Layout and Scene. */
export const WORLD_FRAME = 'world-m-y-up-right-handed';

/**
 * A point, or a finite planar rectangle `center ± u/2 ± v/2` sampled on an
 * `n × n` midpoint grid. Per-point values are kept so median and p95 are exact.
 */
export type QueryFootprint =
	| { readonly kind: 'point'; readonly position: Vec3 }
	| {
			readonly kind: 'area';
			readonly center: Vec3;
			readonly u: Vec3;
			readonly v: Vec3;
			readonly grid: number;
	  };

export type OpticalQuantity =
	| 'incoming-radiance'
	| 'hemispherical-irradiance'
	| 'outgoing-radiance'
	| 'integral-flux';

/** Light transport classes a reading may include. */
export type PathClass =
	| 'sky-direct'
	| 'sun-direct'
	| 'punctual-direct'
	| 'emitted'
	| 'diffuse-bounce-1'
	| 'diffuse-multibounce'
	| 'specular';

export type SpectralBasis = 'linear-rec709-rgb' | 'photopic-luminance';

export type OpticalQuery = {
	readonly version: typeof OPTICAL_QUERY_VERSION;
	readonly id: string;
	readonly footprint: QueryFootprint;
	readonly frame: typeof WORLD_FRAME;
	/** The oriented receiving side: the unit normal the receiver faces. */
	readonly side: Vec3;
	readonly quantity: OpticalQuantity;
	/** Only for `incoming-radiance`: the unit direction light arrives from. */
	readonly direction?: Vec3;
	/** Only for `outgoing-radiance`: the declared Lambert reflectance applied after incidence. */
	readonly albedo?: Rgb;
	readonly basis: SpectralBasis;
	readonly pathClasses: readonly PathClass[];
	/** `all`, or the named source identities of the exported source table. */
	readonly sourceGroup: 'all' | readonly string[];
	/** Comparison role under the LF5 rules. */
	readonly role: 'exposed' | 'sealed' | 'sentinel';
	/** Free text naming the recipe that defined this receiver. */
	readonly recipe: string;
};

/**
 * Calibration says what the number means. `relative` and `unitless-rgb` can
 * never carry a photometric unit: the laboratory refuses that relabelling.
 */
export type Calibration = 'photometric' | 'radiometric' | 'relative' | 'unitless-rgb';

export type ReadingUnits = {
	readonly quantity: string;
	readonly calibration: Calibration;
	/** The scale applied to sources before integration (1 = as exported). */
	readonly sourceScale: number;
};

export type EstimatorMeta = {
	readonly name: string;
	readonly version: string;
	readonly deterministic: boolean;
	/** Directions or rays per point, and the replicate count. */
	readonly samplesPerPoint: number;
	readonly replicates: number;
	readonly seeds: readonly number[];
	/** 95% confidence half-width of the footprint mean (luminance), or the quantization bound. */
	readonly halfWidth95: number;
	/** The predeclared half-width this estimate had to reach; absent for deterministic producers. */
	readonly target95?: number;
	/** `met` below target, `insufficient` at the sample ceiling, `exact` for closed forms and deterministic quadrature. */
	readonly precision: 'met' | 'insufficient' | 'exact';
	readonly notes?: readonly string[];
};

/**
 * `measured`: values describe the covered footprint. `unavailable`: the
 * producer admitted the query but no footprint point has a supported receiver,
 * so there is no value (never a physical zero). `refused`: the producer cannot
 * answer this query combination and says why instead of substituting another.
 */
export type ReadingStatus = 'measured' | 'unavailable' | 'refused';

export type OpticalReading = {
	readonly version: typeof OPTICAL_READING_VERSION;
	readonly queryId: string;
	/** sha256 of the canonical query definition this reading answers. */
	readonly querySha256: string;
	readonly producer: string;
	readonly status: ReadingStatus;
	/** Why a reading is unavailable or refused; empty when measured. */
	readonly reasons: readonly string[];
	readonly epoch: { readonly sourceContentId: string; readonly revisionId: string };
	/** The physical question answered, echoed so a comparison can refuse a mismatch. */
	readonly quantity: OpticalQuantity;
	readonly basis: SpectralBasis;
	readonly pathClasses: readonly PathClass[];
	/** The source identities actually integrated, and the digest of their records. */
	readonly sourceGroup: readonly string[];
	readonly sourceTableSha256: string;
	readonly units: ReadingUnits;
	/** Stage of the value in the pipeline; always before albedo/display for incident quantities. */
	readonly stage: 'incident-before-albedo' | 'outgoing-after-declared-albedo';
	readonly footprint: {
		readonly kind: 'point' | 'area';
		readonly areaM2: number;
		readonly points: number;
		readonly angular: 'hemisphere' | 'direction';
		readonly time: 'static';
	};
	readonly coverage: {
		/** Share of footprint points that found a supported receiving surface. */
		readonly supported: number;
		readonly unsupportedParticipants: readonly string[];
	};
	readonly estimator: EstimatorMeta;
	/** Footprint mean over covered points, RGB in the stated basis; null unless measured. */
	readonly rgb: Rgb | null;
	/** Rec. 709 luminance statistics over covered points (unit follows `units`); null unless measured. */
	readonly mean: number | null;
	readonly median: number | null;
	readonly p95: number | null;
	readonly min: number | null;
	readonly max: number | null;
	/** Declared approximations and substitutions in force for this reading. */
	readonly labels: readonly string[];
};

/** Canonical JSON: sorted keys, no whitespace. The Python references reproduce it byte for byte. */
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	if (value !== null && typeof value === 'object') {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
	}
	if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('canonical JSON has no non-finite numbers');
	return JSON.stringify(value);
}

export const digest = (value: unknown): string => createHash('sha256').update(canonicalJson(value)).digest('hex');

/** Source identities a query's group names, in table order; unknown names are returned separately. */
export function resolveSourceGroup<S extends { readonly id: string }>(group: OpticalQuery['sourceGroup'], table: readonly S[]) {
	if (group === 'all') return { sources: [...table], unknown: [] as string[] };
	const ids = new Set(group);
	return { sources: table.filter((s) => ids.has(s.id)), unknown: group.filter((id) => !table.some((s) => s.id === id)) };
}

export const LUMINANCE = (rgb: Rgb): number => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];

const PHOTOMETRIC = /^(lx|cd\/m2|cd\/m²|lm|cd)$/;

export type ValidationIssue = { readonly path: string; readonly message: string };

const isVec = (value: unknown): value is Vec3 =>
	Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === 'number' && Number.isFinite(v));

const unitLength = (v: Vec3) => Math.abs(Math.hypot(v[0], v[1], v[2]) - 1) < 1e-6;

export function validateQuery(query: OpticalQuery): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const issue = (path: string, message: string) => issues.push({ path, message });
	if (query.version !== OPTICAL_QUERY_VERSION) issue('version', `unsupported query version ${String(query.version)}`);
	if (query.frame !== WORLD_FRAME) issue('frame', `queries are stated in ${WORLD_FRAME}`);
	if (!isVec(query.side) || !unitLength(query.side)) issue('side', 'the receiving side must be a unit normal');
	const footprint = query.footprint;
	if (footprint.kind === 'point') {
		if (!isVec(footprint.position)) issue('footprint.position', 'a point needs a finite position');
	} else if (footprint.kind === 'area') {
		if (!isVec(footprint.center) || !isVec(footprint.u) || !isVec(footprint.v)) {
			issue('footprint', 'an area needs finite center, u and v');
		} else {
			const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
			if (Math.abs(dot(footprint.u, query.side)) > 1e-6 || Math.abs(dot(footprint.v, query.side)) > 1e-6) {
				issue('footprint', 'an area footprint must lie in the receiving plane');
			}
		}
		if (!Number.isInteger(footprint.grid) || footprint.grid < 1 || footprint.grid > 64) {
			issue('footprint.grid', 'grid must be an integer in 1..64');
		}
	} else {
		issue('footprint.kind', 'unknown footprint');
	}
	if (query.quantity === 'incoming-radiance' && (!isVec(query.direction) || !unitLength(query.direction))) {
		issue('direction', 'incoming radiance needs a unit arrival direction');
	}
	if (query.quantity === 'outgoing-radiance' && !isVec(query.albedo)) {
		issue('albedo', 'outgoing radiance needs a declared albedo');
	}
	if (query.pathClasses.length === 0) issue('pathClasses', 'name at least one path class');
	if (query.sourceGroup !== 'all' && (!Array.isArray(query.sourceGroup) || query.sourceGroup.length === 0)) {
		issue('sourceGroup', 'a source group is `all` or names at least one source');
	}
	return issues;
}

/** Refuse a reading that cannot be interpreted, or that relabels relative values as measured. */
export function validateReading(reading: OpticalReading): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const issue = (path: string, message: string) => issues.push({ path, message });
	if (reading.version !== OPTICAL_READING_VERSION) issue('version', `unsupported reading version ${String(reading.version)}`);
	if (!/^[0-9a-f]{64}$/.test(reading.querySha256 ?? '')) issue('querySha256', 'a reading names the digest of the query it answers');
	if (!/^[0-9a-f]{64}$/.test(reading.sourceTableSha256 ?? '')) issue('sourceTableSha256', 'a reading names the digest of its source records');
	if (PHOTOMETRIC.test(reading.units.quantity) && reading.units.calibration !== 'photometric') {
		issue(
			'units',
			`a ${reading.units.calibration} reading cannot be labelled ${reading.units.quantity}; only photometrically calibrated scenes report photometric units`,
		);
	}
	if (reading.status !== 'measured' && reading.status !== 'unavailable' && reading.status !== 'refused') {
		issue('status', `unknown status ${String(reading.status)}`);
	}
	if (reading.status !== 'measured' && (reading.reasons ?? []).length === 0) issue('reasons', `an ${reading.status} reading says why`);
	if (reading.status === 'refused') return issues;
	if (reading.status === 'measured' && (!(reading.estimator.samplesPerPoint > 0) || !(reading.estimator.replicates > 0))) {
		issue('estimator', 'a measured reading states its sample count and replicates');
	}
	if (!reading.estimator.deterministic) {
		if (reading.estimator.seeds.length < reading.estimator.replicates) issue('estimator.seeds', 'a stochastic reading lists every seed');
		if (new Set(reading.estimator.seeds).size !== reading.estimator.seeds.length) issue('estimator.seeds', 'replicate seeds must be distinct');
	}
	if (!Number.isFinite(reading.estimator.halfWidth95) || reading.estimator.halfWidth95 < 0) {
		issue('estimator.halfWidth95', 'a reading states its error estimate');
	}
	if (!(reading.coverage.supported >= 0 && reading.coverage.supported <= 1)) {
		issue('coverage.supported', 'coverage is a share in [0, 1]');
	}
	const values = ['mean', 'median', 'p95', 'min', 'max'] as const;
	if (reading.status === 'measured') {
		if (!(reading.coverage.supported > 0)) issue('coverage.supported', 'a measured reading covers at least one point');
		for (const key of values) if (!Number.isFinite(reading[key])) issue(key, `${key} must be finite`);
	} else {
		if (reading.coverage.supported !== 0) issue('coverage.supported', 'an unavailable reading covers no point');
		for (const key of values) if (reading[key] !== null) issue(key, `an unavailable reading has no ${key}, not a zero`);
	}
	return issues;
}

/** Nearest-rank percentile of an unsorted list. */
export function percentile(values: readonly number[], fraction: number): number {
	if (values.length === 0) return Number.NaN;
	const sorted = [...values].sort((a, b) => a - b);
	const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
	return sorted[rank]!;
}

/** The point set of a footprint, in a fixed order shared with the reference. */
export function footprintPoints(footprint: QueryFootprint): Vec3[] {
	if (footprint.kind === 'point') return [footprint.position];
	const out: Vec3[] = [];
	const { center, u, v, grid } = footprint;
	for (let j = 0; j < grid; j++) {
		for (let i = 0; i < grid; i++) {
			const a = (i + 0.5) / grid - 0.5;
			const b = (j + 0.5) / grid - 0.5;
			out.push([
				center[0] + a * u[0] + b * v[0],
				center[1] + a * u[1] + b * v[1],
				center[2] + a * u[2] + b * v[2],
			]);
		}
	}
	return out;
}

export function footprintArea(footprint: QueryFootprint): number {
	if (footprint.kind === 'point') return 0;
	const [ux, uy, uz] = footprint.u;
	const [vx, vy, vz] = footprint.v;
	return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

/** Statistics of per-point RGB values, shared by every producer (at least one value). */
export function summarize(values: readonly Rgb[]) {
	const lums = values.map(LUMINANCE);
	const n = Math.max(1, values.length);
	const rgb: Rgb = [0, 1, 2].map((k) => values.reduce((s, v) => s + v[k]!, 0) / n) as unknown as Rgb;
	return {
		rgb,
		mean: LUMINANCE(rgb),
		median: percentile(lums, 0.5),
		p95: percentile(lums, 0.95),
		min: Math.min(...lums),
		max: Math.max(...lums),
	};
}

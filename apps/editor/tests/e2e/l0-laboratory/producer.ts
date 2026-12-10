/**
 * L0 · the LF5 surface-skylight producer as a Laboratory candidate.
 *
 * Runs the production visibility acquisition and field integration on the
 * evaluated world under the declared source table, then answers each admitted
 * query through a CPU mirror of LF5's own receiver read (`chartRead` and
 * `chartTapWeights`): the charts of the mesh that owns the receiving triangle,
 * the production plane and containment tolerances, the unclamped lattice
 * mapping, and bilinear taps dropped across chart cuts. Values are incident
 * irradiance before albedo, display or encoding.
 *
 * `readRawAtlas` keeps the earlier plain bilinear atlas lookup as a labelled
 * diagnostic only; it never answers a candidate query.
 */
import { DataUtils } from 'three';
import { directions } from '$lib/render/skylight/sampling';
import { acquireSurfaceVisibility, integrateSurfaceField, type SurfaceVisibility } from '$lib/render/skylight/surface-field';
import { SURFACE_NORMALS, type SurfaceChart } from '$lib/render/skylight/surface-layout';
import { SOURCE_STRIDE } from '$lib/render/skylight/surface-meshes';
import { radianceExponent } from '$lib/render/skylight/atlas';
import type { ControlSource } from './fixtures';
import {
	digest,
	footprintArea,
	footprintPoints,
	OPTICAL_READING_VERSION,
	resolveSourceGroup,
	summarize,
	type OpticalQuery,
	type OpticalReading,
	type Rgb,
	type Vec3,
} from './query';
import type { EvaluatedWorld } from './world';

export const CANDIDATE_PRODUCER = 'lf5-surface-skylight';
export const RAW_ATLAS_PRODUCER = 'lf5-raw-atlas-diagnostic';
/** The geometric-normal entry of `chartNormals` (offset 0, 0). */
const GEOMETRIC_NORMAL = 4;

/** Declared errors inside the candidate; `none` is the qualified path. */
export type CandidateFault = 'none' | 'duplicate-source' | 'radiometric-scale-pi';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * What a sky-direct producer over constant-sky sources can answer. Anything
 * else is refused with its reason; no other quantity is substituted.
 */
export function admitSkyDirect(query: OpticalQuery, table: readonly ControlSource[]): { reasons: string[]; sources: ControlSource[] } {
	const reasons: string[] = [];
	if (query.quantity !== 'hemispherical-irradiance' && query.quantity !== 'outgoing-radiance') {
		reasons.push(`unsupported-quantity: ${query.quantity}`);
	}
	if (query.quantity === 'outgoing-radiance' && !query.albedo) reasons.push('unsupported-quantity: outgoing radiance without a declared albedo');
	if (query.basis !== 'linear-rec709-rgb') reasons.push(`unsupported-basis: ${query.basis}`);
	if (query.pathClasses.length !== 1 || query.pathClasses[0] !== 'sky-direct') {
		reasons.push(`unsupported-path-classes: ${query.pathClasses.join('+')} (only sky-direct)`);
	}
	const group = resolveSourceGroup(query.sourceGroup, table);
	if (group.unknown.length > 0) reasons.push(`unknown-source: ${group.unknown.join(', ')}`);
	if (group.sources.length === 0) reasons.push('empty-source-group');
	for (const source of group.sources) if (source.kind !== 'constant-sky') reasons.push(`unsupported-source-kind: ${String(source.kind)}`);
	return { reasons, sources: group.sources };
}

/** The identity fields every reading of `query` carries. */
export function readingIdentity(query: OpticalQuery, sources: readonly ControlSource[], epoch: OpticalReading['epoch']) {
	return {
		version: OPTICAL_READING_VERSION as typeof OPTICAL_READING_VERSION,
		queryId: query.id,
		querySha256: digest(query),
		epoch,
		quantity: query.quantity,
		basis: query.basis,
		pathClasses: query.pathClasses,
		sourceGroup: sources.map((s) => s.id),
		sourceTableSha256: digest(sources),
		stage: query.quantity === 'outgoing-radiance' ? ('outgoing-after-declared-albedo' as const) : ('incident-before-albedo' as const),
		footprint: {
			kind: query.footprint.kind,
			areaM2: footprintArea(query.footprint),
			points: footprintPoints(query.footprint).length,
			angular: query.quantity === 'incoming-radiance' ? ('direction' as const) : ('hemisphere' as const),
			time: 'static' as const,
		},
	};
}

const NULL_STATS = { rgb: null, mean: null, median: null, p95: null, min: null, max: null };

/** A reading that refuses its query instead of answering a different one. */
export function refusedReading(
	query: OpticalQuery,
	sources: readonly ControlSource[],
	epoch: OpticalReading['epoch'],
	producer: string,
	reasons: readonly string[],
): OpticalReading {
	return {
		...readingIdentity(query, sources, epoch),
		producer,
		status: 'refused',
		reasons,
		units: { quantity: 'none', calibration: 'relative', sourceScale: 1 },
		coverage: { supported: 0, unsupportedParticipants: [] },
		estimator: { name: producer, version: 'admission', deterministic: true, samplesPerPoint: 0, replicates: 0, seeds: [], halfWidth95: 0, precision: 'exact' },
		...NULL_STATS,
		labels: ['refused: unsupported query combination'],
	};
}

/** The per-direction quadrature samples of a source table, summed source by source. */
export function sourceSamples(sources: readonly ControlSource[], fault: CandidateFault = 'none') {
	const table = fault === 'duplicate-source' ? [...sources, sources[0]!] : sources;
	const gain = fault === 'radiometric-scale-pi' ? Math.PI : 1;
	const samples = directions.map(({ direction }) => {
		const rgb: [number, number, number] = [0, 0, 0];
		for (const source of table) {
			const below = dot(direction as Vec3, source.up) < 0;
			const radiance = below && source.ground !== 'sky' ? [0, 0, 0] : source.radiance;
			for (let k = 0; k < 3; k++) rgb[k]! += gain * radiance[k]!;
		}
		return rgb;
	});
	let peak = 0;
	for (const rgb of samples) peak = Math.max(peak, ...rgb);
	return { samples, exponent: radianceExponent(peak) };
}

export type CandidateField = {
	readonly world: EvaluatedWorld;
	readonly visibility: SurfaceVisibility;
	readonly values: Uint16Array;
	readonly decode: number;
	readonly sources: readonly string[];
	readonly seconds: { readonly visibility: number; readonly integration: number };
};

/** One LF5 field per source group: the production integration over exactly the admitted sources. */
export function runCandidate(world: EvaluatedWorld, sources: readonly ControlSource[], fault: CandidateFault = 'none'): CandidateField {
	const t0 = performance.now();
	const visibility = acquireSurfaceVisibility(world.snapshot);
	const t1 = performance.now();
	const { values, decode } = integrateSurfaceField(visibility, sourceSamples(sources, fault));
	const t2 = performance.now();
	return {
		world,
		visibility,
		values,
		decode,
		sources: sources.map((s) => s.id),
		seconds: { visibility: (t1 - t0) / 1000, integration: (t2 - t1) / 1000 },
	};
}

function sampleAt(field: CandidateField, chart: SurfaceChart, x: number, y: number): Rgb {
	const i = chart.offset + y * chart.width + x;
	const at = 4 * (SURFACE_NORMALS * i + GEOMETRIC_NORMAL);
	return [0, 1, 2].map((k) => DataUtils.fromHalfFloat(field.values[at + k]!) * field.decode) as unknown as Rgb;
}

// --- production receiver read (CPU mirror of surface-receiver / surface-taps) ---

type Uv = readonly [number, number];
const cross2 = (a: Uv, b: Uv) => a[0] * b[1] - a[1] * b[0];

/** `blocked` of surface-taps.ts: does the segment receiver→point cross the cut start→end? */
function blocked(receiver: Uv, point: Uv, start: Uv, end: Uv): boolean {
	const ray: Uv = [point[0] - receiver[0], point[1] - receiver[1]];
	const edge: Uv = [end[0] - start[0], end[1] - start[1]];
	const offset: Uv = [start[0] - receiver[0], start[1] - receiver[1]];
	const determinant = cross2(ray, edge);
	const sign = determinant > 0 ? 1 : -1;
	const scale = Math.abs(determinant);
	const t = cross2(offset, edge) * sign;
	const u = cross2(offset, ray) * sign;
	const epsilon = scale * 1e-5;
	return scale > 1e-10 && t > epsilon && t <= scale + epsilon && u >= -epsilon && u <= scale + epsilon;
}

export type ReceiverRead = {
	readonly rgb: Rgb;
	/** Chart index in the published layout, and the owning snapshot mesh. */
	readonly chart: number;
	readonly mesh: number;
	/** Bilinear weight dropped across chart cuts, before renormalization. */
	readonly cutWeight: number;
};

/** Snapshot meshes whose triangle holds `point` facing `side`, in triangle order (the drawn mesh). */
function receivingMeshes(world: EvaluatedWorld, point: Vec3, side: Vec3): number[] {
	const { snapshot } = world;
	const out: number[] = [];
	for (let t = 0; t < snapshot.triangles.length; t++) {
		const shading = snapshot.sources.ids[SOURCE_STRIDE * t]!;
		if (shading < 0) continue;
		const { a, b, c } = snapshot.triangles[t]!;
		const ab = sub(b, a);
		const ac = sub(c, a);
		const n = cross3(ab, ac);
		const length = Math.hypot(n[0], n[1], n[2]);
		if (!(length > 0) || Math.abs(dot(n, side)) / length < 0.9999) continue;
		const ap = sub(point, a);
		if (Math.abs(dot(ap, n)) / length >= 0.001) continue;
		// Barycentric containment with a hair of tolerance for shared edges.
		const d00 = dot(ab, ab);
		const d01 = dot(ab, ac);
		const d11 = dot(ac, ac);
		const d20 = dot(ap, ab);
		const d21 = dot(ap, ac);
		const den = d00 * d11 - d01 * d01;
		const v = (d11 * d20 - d01 * d21) / den;
		const w = (d00 * d21 - d01 * d20) / den;
		const eps = 1e-6;
		if (v < -eps || w < -eps || v + w > 1 + eps) continue;
		const meshIndex = snapshot.objects.get(snapshot.sources.meshes[shading]!.mesh);
		if (meshIndex !== undefined && !out.includes(meshIndex)) out.push(meshIndex);
	}
	return out;
}

/**
 * `chartRead` for the geometric normal: the drawn mesh's charts in order, the
 * first chart that holds the point and keeps tap weight answers.
 */
function chartRead(field: CandidateField, meshIndex: number, point: Vec3, geometric: Vec3): Omit<ReceiverRead, 'mesh'> | null {
	const { visibility } = field;
	const first = visibility.ranges[2 * meshIndex]!;
	const count = visibility.ranges[2 * meshIndex + 1]!;
	for (let i = 0; i < count; i++) {
		const chartIndex = first + i;
		const chart = visibility.charts[chartIndex]!;
		const delta = sub(point, chart.anchor);
		if (!(dot(chart.normal, geometric) > 0.9999 && Math.abs(dot(chart.normal, delta)) < 0.001)) continue;
		const b = dot(delta, chart.inverseU);
		const c = dot(delta, chart.inverseV);
		const inside = chart.rectangle ? Math.max(b, c) : b + c;
		if (!(b >= -1e-4 && c >= -1e-4 && inside <= 1.0001)) continue;
		const extent: Uv = [chart.width - 1, chart.height - 1];
		const clamp = (x: number) => Math.min(1, Math.max(0, x));
		const p: Uv = [clamp(chart.rectangle ? b : b / Math.max(1 - c, 1e-5)) * extent[0], clamp(c) * extent[1]];
		const a: Uv = [Math.floor(p[0]), Math.floor(p[1])];
		const z: Uv = [Math.ceil(p[0]), Math.ceil(p[1])];
		const f: Uv = [p[0] - a[0], p[1] - a[1]];
		const weights = [(1 - f[0]) * (1 - f[1]), f[0] * (1 - f[1]), (1 - f[0]) * f[1], f[0] * f[1]];
		const cuts = chart.cuts ?? [];
		const taps: Uv[] = [a, [z[0], a[1]], [a[0], z[1]], z];
		let dropped = 0;
		if (cuts.length > 0) {
			const receiver: Uv = [b, c];
			const position = (tap: Uv): Uv => {
				const uv: Uv = [(tap[0] / extent[0]) * 0.998 + 0.001, (tap[1] / extent[1]) * 0.998 + 0.001];
				return [chart.rectangle ? uv[0] : uv[0] * (1 - uv[1]), uv[1]];
			};
			for (const [k, tap] of taps.entries()) {
				if (!(weights[k]! > 0)) continue;
				const at = position(tap);
				if (cuts.some((cut) => blocked(receiver, at, [cut[0], cut[1]], [cut[2], cut[3]]))) {
					dropped += weights[k]!;
					weights[k] = 0;
				}
			}
		}
		const sum = weights[0]! + weights[1]! + weights[2]! + weights[3]!;
		const cutCount = chart.cuts === null ? -1 : chart.cuts.length;
		if (!(sum > 0 && cutCount >= 0)) continue;
		const rgb = [0, 0, 0];
		for (const [k, tap] of taps.entries()) {
			if (!(weights[k]! > 0)) continue;
			const value = sampleAt(field, chart, tap[0], tap[1]);
			for (let j = 0; j < 3; j++) rgb[j]! += (weights[k]! * value[j]!) / sum;
		}
		return { rgb: rgb as unknown as Rgb, chart: chartIndex, cutWeight: dropped };
	}
	return null;
}

/** The production receiver reading at one position and oriented side, or null where LF5 has none. */
export function readReceiver(field: CandidateField, point: Vec3, side: Vec3): ReceiverRead | null {
	for (const mesh of receivingMeshes(field.world, point, side)) {
		const read = chartRead(field, mesh, point, side);
		if (read !== null) return { ...read, mesh };
	}
	return null;
}

/**
 * Diagnostic only: the nearest chart plane anywhere in the atlas, an inset
 * lattice mapping, and plain bilinear taps with no cut test. It shows how far a
 * naive atlas lookup departs from what a production receiver reads.
 */
export function readRawAtlas(field: CandidateField, point: Vec3, side: Vec3): { rgb: Rgb; chart: number } | null {
	let best: { chart: SurfaceChart; s: number; v: number } | null = null;
	let bestDistance = Infinity;
	for (const chart of field.visibility.charts) {
		if (chart.cuts === null || dot(chart.normal, side) < 0.999) continue;
		const d = sub(point, chart.anchor);
		const distance = Math.abs(dot(d, chart.normal));
		if (distance > 0.01 || distance >= bestDistance) continue;
		const u = dot(d, chart.inverseU);
		const v = dot(d, chart.inverseV);
		const eps = 1e-6;
		if (v < -eps || v > 1 + eps || u < -eps) continue;
		let s = u;
		if (!chart.rectangle) {
			if (u > 1 - v + eps) continue;
			s = v >= 1 ? 0 : u / (1 - v);
		} else if (u > 1 + eps) continue;
		best = { chart, s: Math.min(1, Math.max(0, s)), v: Math.min(1, Math.max(0, v)) };
		bestDistance = distance;
	}
	if (best === null) return null;
	const { chart, s, v } = best;
	const gx = Math.min(chart.width - 1, Math.max(0, ((s - 0.001) / 0.998) * (chart.width - 1)));
	const gy = Math.min(chart.height - 1, Math.max(0, ((v - 0.001) / 0.998) * (chart.height - 1)));
	const chartIndex = field.visibility.charts.indexOf(chart);
	if (!chart.rectangle) return { rgb: sampleAt(field, chart, Math.round(gx), Math.round(gy)), chart: chartIndex };
	const x0 = Math.min(chart.width - 2, Math.floor(gx));
	const y0 = Math.min(chart.height - 2, Math.floor(gy));
	const fx = gx - x0;
	const fy = gy - y0;
	const c00 = sampleAt(field, chart, x0, y0);
	const c10 = sampleAt(field, chart, x0 + 1, y0);
	const c01 = sampleAt(field, chart, x0, y0 + 1);
	const c11 = sampleAt(field, chart, x0 + 1, y0 + 1);
	const rgb = [0, 1, 2].map(
		(k) => (1 - fy) * ((1 - fx) * c00[k]! + fx * c10[k]!) + fy * ((1 - fx) * c01[k]! + fx * c11[k]!),
	) as unknown as Rgb;
	return { rgb, chart: chartIndex };
}

export type CandidateReading = { readonly reading: OpticalReading; readonly points: Float32Array };

/**
 * Answer one query. `fields` resolves the LF5 field integrated over exactly a
 * query's admitted source group; `reader` is the production read unless the
 * raw-atlas diagnostic is requested.
 */
export function readQuery(
	fields: (sources: readonly ControlSource[]) => CandidateField,
	table: readonly ControlSource[],
	query: OpticalQuery,
	epoch: OpticalReading['epoch'],
	fault: CandidateFault = 'none',
	reader: 'production' | 'raw-atlas' = 'production',
): CandidateReading {
	const producer = reader === 'production' ? CANDIDATE_PRODUCER : RAW_ATLAS_PRODUCER;
	const positions = footprintPoints(query.footprint);
	const points = new Float32Array(3 * positions.length).fill(Number.NaN);
	const admission = admitSkyDirect(query, table);
	if (admission.reasons.length > 0) return { reading: refusedReading(query, admission.sources, epoch, producer, admission.reasons), points };
	const field = fields(admission.sources);
	const found: Rgb[] = [];
	let cutPoints = 0;
	for (const [index, position] of positions.entries()) {
		const hit = reader === 'production' ? readReceiver(field, position, query.side) : readRawAtlas(field, position, query.side);
		if (hit === null) continue;
		if ('cutWeight' in hit && hit.cutWeight > 0) cutPoints++;
		let rgb = hit.rgb;
		if (query.quantity === 'outgoing-radiance') {
			const albedo = query.albedo!;
			rgb = [0, 1, 2].map((k) => (albedo[k]! * rgb[k]!) / Math.PI) as unknown as Rgb;
		}
		points.set(rgb, 3 * index);
		found.push(rgb);
	}
	const outgoing = query.quantity === 'outgoing-radiance';
	const measured = found.length > 0;
	const reading: OpticalReading = {
		...readingIdentity(query, admission.sources, epoch),
		producer,
		status: measured ? 'measured' : 'unavailable',
		reasons: measured ? [] : ['no-receiver: no footprint point has an LF5 chart on this side (omitted, absent or unsupported surface)'],
		units: {
			quantity: outgoing ? 'relative radiance (W·sr⁻¹·m⁻² per unit source)' : 'relative irradiance (W·m⁻² per unit source radiance)',
			calibration: 'relative',
			sourceScale: 1,
		},
		coverage: {
			supported: found.length / positions.length,
			unsupportedParticipants: [...field.world.unsupported],
		},
		estimator: {
			name: reader === 'production' ? 'lf5-surface-visibility-cube-quadrature' : 'lf5-field-raw-atlas-bilinear',
			version: 'surface-field@main',
			deterministic: true,
			samplesPerPoint: directions.length,
			replicates: 1,
			seeds: [],
			halfWidth95: 0,
			precision: 'exact',
			notes: [
				'deterministic 6 × 16² cube-direction quadrature, half-float storage',
				reader === 'production'
					? `production receiver read: owning mesh charts, cut-aware bilinear taps (${cutPoints}/${positions.length} points dropped taps across a cut)`
					: 'raw atlas diagnostic: nearest chart plane, inset lattice mapping, bilinear with no cut test',
				'discretization error is measured against the references, not stated here',
			],
		},
		...(measured ? summarize(found) : NULL_STATS),
		labels: [
			'relative: unit control radiance, not photometric',
			'sky-direct only: no bounce, no punctual or emitter paths',
			'shell producer: Scene entities unsupported',
			...(outgoing ? ['outgoing = ρE/π for the declared Lambert albedo'] : []),
			...(reader === 'raw-atlas' ? ['diagnostic: not a production receiver reading'] : []),
			...(fault === 'none' ? [] : [`deliberate candidate fault: ${fault}`]),
			...(field.world.fault === 'none' ? [] : [`deliberate world fault: ${field.world.fault}`]),
		],
	};
	return { reading, points };
}

/** One LF5 field per distinct source group of a world, computed on first use. */
export function candidateFields(world: EvaluatedWorld, fault: CandidateFault = 'none') {
	const fields = new Map<string, CandidateField>();
	return (sources: readonly ControlSource[]): CandidateField => {
		const key = sources.map((s) => s.id).join('\n');
		let field = fields.get(key);
		if (field === undefined) {
			field = runCandidate(world, sources, fault);
			fields.set(key, field);
		}
		return field;
	};
}

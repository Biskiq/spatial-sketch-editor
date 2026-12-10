/**
 * L0 · the LF5 surface-skylight producer as a Laboratory candidate.
 *
 * Runs the production visibility acquisition and field integration on the
 * evaluated world under the declared source table, then answers each query by
 * reading LF5's own field at the query's footprint: the chart whose plane and
 * receiving side hold the point, bilinear over the chart lattice (rectangles) or
 * nearest (triangle charts), geometric normal only. Values are incident
 * irradiance before albedo, display or encoding.
 */
import { DataUtils } from 'three';
import { directions } from '$lib/render/skylight/sampling';
import { acquireSurfaceVisibility, integrateSurfaceField, type SurfaceVisibility } from '$lib/render/skylight/surface-field';
import { SURFACE_NORMALS, type SurfaceChart } from '$lib/render/skylight/surface-layout';
import { radianceExponent } from '$lib/render/skylight/atlas';
import type { ControlSource } from './fixtures';
import {
	footprintArea,
	footprintPoints,
	OPTICAL_READING_VERSION,
	summarize,
	type OpticalQuery,
	type OpticalReading,
	type Rgb,
	type Vec3,
} from './query';
import type { EvaluatedWorld } from './world';

export const CANDIDATE_PRODUCER = 'lf5-surface-skylight';
/** The geometric-normal entry of `chartNormals` (offset 0, 0). */
const GEOMETRIC_NORMAL = 4;
const PLANE_TOLERANCE = 0.01;

/** Declared errors inside the candidate; `none` is the qualified path. */
export type CandidateFault = 'none' | 'duplicate-source' | 'radiometric-scale-pi';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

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

type Located = { chart: SurfaceChart; s: number; v: number };

function locate(visibility: SurfaceVisibility, point: Vec3, side: Vec3): Located | null {
	let best: Located | null = null;
	let bestDistance = Infinity;
	for (const chart of visibility.charts) {
		if (chart.cuts === null || dot(chart.normal, side) < 0.999) continue;
		const d = sub(point, chart.anchor);
		const distance = Math.abs(dot(d, chart.normal));
		if (distance > PLANE_TOLERANCE || distance >= bestDistance) continue;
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
	return best;
}

export type CandidateField = {
	readonly visibility: SurfaceVisibility;
	readonly values: Uint16Array;
	readonly decode: number;
	readonly seconds: { readonly visibility: number; readonly integration: number };
};

export function runCandidate(world: EvaluatedWorld, sources: readonly ControlSource[], fault: CandidateFault = 'none'): CandidateField {
	const t0 = performance.now();
	const visibility = acquireSurfaceVisibility(world.snapshot);
	const t1 = performance.now();
	const { values, decode } = integrateSurfaceField(visibility, sourceSamples(sources, fault));
	const t2 = performance.now();
	return { visibility, values, decode, seconds: { visibility: (t1 - t0) / 1000, integration: (t2 - t1) / 1000 } };
}

function sampleAt(field: CandidateField, chart: SurfaceChart, x: number, y: number): Rgb {
	const i = chart.offset + y * chart.width + x;
	const at = 4 * (SURFACE_NORMALS * i + GEOMETRIC_NORMAL);
	return [0, 1, 2].map((k) => DataUtils.fromHalfFloat(field.values[at + k]!) * field.decode) as unknown as Rgb;
}

/** Read one receiver at one position and oriented side: the debugger's single read. */
export function readReceiver(field: CandidateField, point: Vec3, side: Vec3): { rgb: Rgb; chart: number } | null {
	const located = locate(field.visibility, point, side);
	if (located === null) return null;
	const { chart, s, v } = located;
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

export function readQuery(
	field: CandidateField,
	world: EvaluatedWorld,
	query: OpticalQuery,
	epoch: OpticalReading['epoch'],
	fault: CandidateFault = 'none',
): CandidateReading {
	const positions = footprintPoints(query.footprint);
	const points = new Float32Array(3 * positions.length).fill(Number.NaN);
	const found: Rgb[] = [];
	for (const [index, position] of positions.entries()) {
		const hit = readReceiver(field, position, query.side);
		if (hit === null) continue;
		let rgb = hit.rgb;
		if (query.quantity === 'outgoing-radiance') {
			const albedo = query.albedo ?? [1, 1, 1];
			rgb = [0, 1, 2].map((k) => (albedo[k]! * rgb[k]!) / Math.PI) as unknown as Rgb;
		}
		points.set(rgb, 3 * index);
		found.push(rgb);
	}
	const stats = found.length > 0 ? summarize(found) : { rgb: [0, 0, 0] as Rgb, mean: 0, median: 0, p95: 0, min: 0, max: 0 };
	const outgoing = query.quantity === 'outgoing-radiance';
	const reading: OpticalReading = {
		version: OPTICAL_READING_VERSION,
		queryId: query.id,
		producer: CANDIDATE_PRODUCER,
		epoch,
		units: {
			quantity: outgoing ? 'relative radiance (W·sr⁻¹·m⁻² per unit source)' : 'relative irradiance (W·m⁻² per unit source radiance)',
			calibration: 'relative',
			sourceScale: 1,
		},
		stage: outgoing ? 'outgoing-after-declared-albedo' : 'incident-before-albedo',
		footprint: {
			kind: query.footprint.kind,
			areaM2: footprintArea(query.footprint),
			points: positions.length,
			angular: 'hemisphere',
			time: 'static',
		},
		pathClasses: ['sky-direct'],
		coverage: {
			supported: found.length / positions.length,
			unsupportedParticipants: [...world.unsupported],
		},
		estimator: {
			name: 'lf5-surface-visibility-cube-quadrature',
			version: 'surface-field@main',
			deterministic: true,
			samplesPerPoint: directions.length,
			replicates: 1,
			seeds: [],
			halfWidth95: 0,
			notes: [
				'deterministic 6 × 16² cube-direction quadrature, half-float storage',
				'chart lattice at ≤0.27 m with bilinear lookup; discretization error is measured against the reference, not stated here',
			],
		},
		...stats,
		labels: [
			'relative: unit control radiance, not photometric',
			'sky-direct only: no bounce, no punctual or emitter paths',
			'shell producer: Scene entities unsupported',
			...(outgoing ? ['outgoing = ρE/π for the declared Lambert albedo'] : []),
			...(fault === 'none' ? [] : [`deliberate candidate fault: ${fault}`]),
			...(world.fault === 'none' ? [] : [`deliberate world fault: ${world.fault}`]),
		],
	};
	return { reading, points };
}

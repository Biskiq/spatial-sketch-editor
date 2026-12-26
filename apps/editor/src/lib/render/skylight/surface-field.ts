import { DataUtils } from 'three';
import type { Vec3 } from '../atmosphere/types';
import type { prepareSkyQuadrature } from './atlas';
import { directions, dot, DIRECTION_COUNT } from './sampling';
import {
	chartNormals,
	chartPosition,
	makeSurfaceLayout,
	SURFACE_NORMALS,
	type SurfaceLayout,
} from './surface-layout';
import type { SurfaceSnapshot } from './surface-meshes';
import { createSurfaceOcclusion } from './surface-rays';
import { chartCuts } from './surface-cuts';

const WORDS = DIRECTION_COUNT / 32;
const inverse = directions.map(({ direction: [x, y, z] }): Vec3 => [1 / x, 1 / y, 1 / z]);
/** `hits` holds, per sample and in ascending direction order over its chart
 * hemisphere, the signed nearest-hit distance of each blocked direction
 * (negative = back face); `hitOffsets[sample]` indexes the first. `facings`
 * holds three snorm8 components per hit: the hit plane's normal on the side
 * the ray arrived from, and `primitives` the hit triangle's snapshot index.
 * LF6 shades each hit point from its primitive. */
export type SurfaceVisibility = SurfaceLayout & {
	escaped: Uint32Array;
	hits: Float32Array;
	facings: Int8Array;
	primitives: Uint32Array;
	hitOffsets: Uint32Array;
	provisional: number;
};
export type SurfaceLight = { values: Uint16Array; decode: number };

/**
 * What the surface worker traces. `layout` defaults to LF5's coarse field.
 * `hits: false` keeps only the escape bits (D1 recasts its own display rays; only
 * LF6 reads hit records). `skip[chart]` leaves a chart's samples untraced: the
 * caller restores escape bits it retained for an identical chart (I2 reuse).
 * `part` is the share of one of `of` workers (without hits); `joinSurfaceVisibility`
 * puts the shares together.
 */
export type SurfaceTraceRequest = {
	readonly snapshot: SurfaceSnapshot;
	readonly layout?: SurfaceLayout;
	readonly hits?: boolean;
	readonly skip?: Uint8Array;
	readonly part?: { readonly index: number; readonly of: number };
};

export function acquireSurfaceVisibility(
	snapshot: SurfaceSnapshot,
	request: Omit<SurfaceTraceRequest, 'snapshot'> = {},
): SurfaceVisibility {
	const layout = request.layout ?? makeSurfaceLayout(snapshot);
	const keepHits = request.hits ?? true;
	const { index: part, of: parts } = request.part ?? { index: 0, of: 1 };
	if (keepHits && parts > 1) throw new Error('Hit records are not shared between workers.');
	const { closest, visit } = createSurfaceOcclusion(snapshot.triangles);
	const escaped = new Uint32Array(WORDS * layout.samples);
	const hitOffsets = new Uint32Array(layout.samples + 1);
	let hits = new Float32Array(keepHits ? Math.max(1024, layout.samples * 256) : 0);
	let facings = new Int8Array(3 * hits.length);
	let primitives = new Uint32Array(hits.length);
	const facing: [number, number, number] = [0, 0, 0];
	const primitive = { index: 0 };
	let count = 0;
	let row = 0;
	for (const [index, chart] of layout.charts.entries()) {
		if (index % parts === part) {
			const { cuts, trimmed } = chartCuts(chart, visit);
			chart.cuts = cuts;
			if (trimmed) layout.trimmed++;
		}
		if (request.skip?.[index]) {
			for (let i = chart.offset; i < chart.offset + chart.width * chart.height; i++) {
				hitOffsets[i] = count;
				hitOffsets[i + 1] = count;
			}
			continue;
		}
		const hemisphere = directions.flatMap(({ direction }, index) =>
			dot(chart.normal, direction) > 0 ? [index] : [],
		);
		for (let y = 0; y < chart.height; y++) {
			if (row++ % parts !== part) continue;
			for (let x = 0; x < chart.width; x++) {
				const origin = chartPosition(chart, x, y);
				const sample = chart.offset + y * chart.width + x;
				hitOffsets[sample] = count;
				for (const i of hemisphere) {
					const distance = closest(
						origin,
						directions[i]!.direction,
						inverse[i]!,
						facing,
						primitive,
					);
					if (distance === 0) {
						const address = WORDS * sample + (i >>> 5);
						escaped[address] = escaped[address]! | (1 << (i & 31));
					} else if (keepHits) {
						if (count === hits.length) {
							const grown = new Float32Array(2 * hits.length);
							grown.set(hits);
							hits = grown;
							const wider = new Int8Array(3 * grown.length);
							wider.set(facings);
							facings = wider;
							const ids = new Uint32Array(grown.length);
							ids.set(primitives);
							primitives = ids;
						}
						primitives[count] = primitive.index;
						for (let k = 0; k < 3; k++) facings[3 * count + k] = Math.round(127 * facing[k]!);
						hits[count++] = distance;
					}
				}
				hitOffsets[sample + 1] = count;
			}
		}
	}
	return {
		...layout,
		escaped,
		hits: hits.slice(0, count),
		facings: facings.slice(0, 3 * count),
		primitives: primitives.slice(0, count),
		hitOffsets,
		provisional: snapshot.provisional,
	};
}

/** The whole of what several workers traced, given in the order of their parts. */
export function joinSurfaceVisibility(parts: readonly SurfaceVisibility[]): SurfaceVisibility {
	const whole = parts[0]!;
	for (const [index, part] of parts.entries()) {
		if (index === 0) continue;
		for (let i = 0; i < whole.escaped.length; i++) whole.escaped[i]! |= part.escaped[i]!;
		for (let i = index; i < whole.charts.length; i += parts.length)
			whole.charts[i]!.cuts = part.charts[i]!.cuts;
		whole.trimmed += part.trimmed;
	}
	return whole;
}

export function integrateSurfaceField(
	surface: SurfaceVisibility,
	{ samples: rgb, at, exponent }: ReturnType<typeof prepareSkyQuadrature>,
): SurfaceLight {
	const scale = 2 ** exponent;
	const values = new Uint16Array(4 * SURFACE_NORMALS * surface.samples);
	const redWeight = new Float32Array(DIRECTION_COUNT);
	const greenWeight = new Float32Array(DIRECTION_COUNT);
	const blueWeight = new Float32Array(DIRECTION_COUNT);
	for (const chart of surface.charts) {
		for (const [normalIndex, normal] of chartNormals(chart).entries()) {
			for (const [i, { direction, omega }] of directions.entries()) {
				const [red, green, blue] = rgb[i]!;
				const weight = Math.max(0, dot(normal, direction)) * omega * scale;
				redWeight[i] = red * weight;
				greenWeight[i] = green * weight;
				blueWeight[i] = blue * weight;
			}
			for (let i = chart.offset; i < chart.offset + chart.width * chart.height; i++) {
				const origin = at
					? chartPosition(
							chart,
							(i - chart.offset) % chart.width,
							Math.floor((i - chart.offset) / chart.width),
						)
					: null;
				let red = 0;
				let green = 0;
				let blue = 0;
				for (let word = 0; word < WORDS; word++) {
					let bits = surface.escaped[i * WORDS + word]!;
					while (bits !== 0) {
						const bit = 31 - Math.clz32(bits & -bits);
						const direction = word * 32 + bit;
						if (at && origin) {
							const L = at(origin, direction),
								d = directions[direction]!;
							const w = Math.max(0, dot(normal, d.direction)) * d.omega * scale;
							red += w * L[0];
							green += w * L[1];
							blue += w * L[2];
						} else {
							red += redWeight[direction]!;
							green += greenWeight[direction]!;
							blue += blueWeight[direction]!;
						}
						bits &= bits - 1;
					}
				}
				const offset = 4 * (SURFACE_NORMALS * i + normalIndex);
				values[offset] = DataUtils.toHalfFloat(red);
				values[offset + 1] = DataUtils.toHalfFloat(green);
				values[offset + 2] = DataUtils.toHalfFloat(blue);
			}
		}
	}
	return { values, decode: 2 ** -exponent };
}

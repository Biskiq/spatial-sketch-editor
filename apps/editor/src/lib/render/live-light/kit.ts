/**
 * What the page needs to carry a solved World through an edit of its lights.
 *
 * The solver's own samples, links and display rays, packed for the GPU. With them the light of a
 * lamp can be worked out again in one frame, by the very sum that the next solve will do: the same
 * points look at the lamp, the same links pass its light on and the same rays gather it. So what is
 * shown while a lamp moves is what the solve will show, up to rounding, and the solve that follows
 * changes nothing that can be seen.
 *
 * Nothing here is authored or saved; it is made again from the solve whenever that changes.
 */
import type { Vec3 } from '../atmosphere/types';
import { pageCorners, pageParents } from '../diffuse/display-pages';
import { type DisplayLevel, type DisplayState, displayPointKey } from '../diffuse/display';
import type { PointRays } from '../diffuse/display-rays';
import { directionSet } from '../diffuse/directions';
import type { PatchSet } from '../diffuse/exchange';
import { type Operator, operatorValue } from '../diffuse/operator';
import { shadowPoints } from '../diffuse/shadow-blocks';
import { ESCAPE, type DiffuseOptions } from '../diffuse/types';
import { MATERIAL_ROWS, packSheet } from '../gpu-view/material-pack';
import { packScene, sceneRefusal } from '../gpu-view/scene-pack';
import type { OpticalScene } from '../optics/scene';
import { IRRADIANCE_SIZE, paddedOctTile } from '../skylight/sampling';
import {
	chartNormals,
	chartPosition,
	SURFACE_NORMALS,
	type SurfaceChart,
	type SurfaceLayout,
} from '../skylight/surface-layout';

/** Targets of a display ray that are not patches. */
export const RAY_NOTHING = 0xffff;
export const RAY_SKY = 0xfffe;
export const NO_ROW = 0xffffffff;
/** Normals that one probe gathers for: a chart sample has nine, a site's 64 are cut in four. */
export const PROBE_NORMALS = 16;
export const PROBE_WORDS = 8;
export const TEXEL_WORDS = 8;
export const SITE_NORMALS = (IRRADIANCE_SIZE + 2) ** 2;
/** Points of a patch, or probes, between two pauses. */
const STEP = 64;

export type LiveKit = {
	/** World surfaces, as every ray kernel reads them. */
	readonly geometry: Uint32Array;
	readonly at: {
		readonly entries: number;
		readonly triangles: number;
		readonly normals: number;
	};
	readonly sheets: Float32Array;
	readonly patches: number;
	/** Points of each patch that look at a lamp. */
	readonly samples: number;
	/** Of each point: position and first emitter number, normal and second. A first below zero: none. */
	readonly points: Float32Array;
	/** Of each patch: what share of each colour it sends on. */
	readonly reflect: Float32Array;
	/** Links in rows: three shares and the patch they come from. */
	readonly offsets: Uint32Array;
	readonly links: Uint32Array;
	/** Largest share of its light that a patch passes on, by the solve's own measure. */
	readonly passes: number;
	/** What display rays meet, two to a word. */
	readonly rays: Uint32Array;
	/** Directions and their solid angles, one list for each side that points look to. */
	readonly directions: Float32Array;
	readonly normals: Float32Array;
	/** Of each probe: first ray, rays, first direction, first normal, normals, first row, tints. */
	readonly probes: Uint32Array;
	/** What glass changes of a ray: three shares less one, and its place in its probe. */
	readonly tints: Float32Array;
	/** Rows that all probes write. */
	readonly rows: number;
	/** For each site and each chart sample, up to four rows and their shares. */
	readonly sites: Uint32Array;
	readonly charts: Uint32Array;
};

export type LiveSolve = {
	readonly scene: OpticalScene;
	readonly set: PatchSet;
	readonly operator: Operator;
	readonly rho: Float64Array;
	readonly withheld: Uint8Array | null;
	readonly passes: number;
	readonly options: DiffuseOptions;
	readonly display: DisplayState;
	readonly level: DisplayLevel;
	readonly sites: readonly (Vec3 | null)[];
	readonly charts: SurfaceLayout | null;
};

/** The kit of a solved World, or why it can have none. */
export function* liveKitSteps(solve: LiveSolve): Generator<void, LiveKit | string, void> {
	const { scene, set, operator, rho, withheld, options, display } = solve;
	const refusal = sceneRefusal(scene);
	if (refusal) return refusal;
	const n = set.patches.length;
	if (n === 0) return 'no-patches';
	if (n >= RAY_SKY) return 'patch-count';
	const packed = packScene(scene);
	yield;
	const samples = options.shadowRays;
	const points = new Float32Array(n * samples * 8);
	for (const [i, patch] of set.patches.entries()) {
		const pointOf = shadowPoints(scene, patch, options);
		for (let k = 0; k < samples; k++) {
			const at = 8 * (i * samples + k);
			const point = pointOf(k);
			if (!point) points[at + 3] = -1;
			else
				points.set([...point.origin, Math.max(0, point.uv[0]), ...point.normal, point.uv[1]], at);
		}
		if (i % STEP === STEP - 1) yield;
	}
	const reflect = new Float32Array(4 * n);
	for (let i = 0; i < n; i++)
		if (!withheld?.[i]) for (let c = 0; c < 3; c++) reflect[4 * i + c] = rho[3 * i + c]!;
	const links = new Uint32Array(4 * operator.col.length);
	const shares = new Float32Array(links.buffer);
	for (let e = 0; e < operator.col.length; e++) {
		for (let c = 0; c < 3; c++) shares[4 * e + c] = operatorValue(operator, e, c);
		links[4 * e + 3] = operator.col[e]!;
	}
	yield;
	const gather = yield* probesOf(solve, display);
	if (typeof gather === 'string') return gather;
	const sheets = new Float32Array(Math.max(1, packed.materials.length) * MATERIAL_ROWS * 4);
	for (const [i, material] of packed.materials.entries()) {
		const at = i * MATERIAL_ROWS * 4;
		sheets[at + 11] = packSheet(material, sheets, at);
	}
	const { entries, triangles, normals } = packed.at;
	return {
		geometry: packed.geometry,
		at: { entries, triangles, normals },
		sheets,
		patches: n,
		samples,
		points,
		reflect,
		offsets: Uint32Array.from(operator.rowPtr),
		links,
		passes: solve.passes,
		...gather,
	};
}

function* probesOf({ level, sites, charts }: LiveSolve, display: DisplayState) {
	const ds = directionSet(level === 'coarse' ? 2 : 1);
	const directions: number[] = [];
	const listAt = new Map<Uint16Array, number>();
	const normals: number[] = [];
	const normalsAt = new Map<string, number>();
	const probes: number[] = [];
	const tints: number[] = [];
	const targets: Uint16Array[] = [];
	let rays = 0;
	let rows = 0;

	const listOf = (indices: Uint16Array) => {
		let at = listAt.get(indices);
		if (at === undefined) {
			listAt.set(indices, (at = directions.length / 4));
			for (const j of indices) directions.push(...ds.direction[j]!, ds.omega[j]!);
		}
		return at;
	};
	const normalsOf = (own: readonly Vec3[]) => {
		const key = own.map((v) => v.join()).join(';');
		let at = normalsAt.get(key);
		if (at === undefined) {
			normalsAt.set(key, (at = normals.length / 4));
			for (const v of own) normals.push(...v, 0);
		}
		return at;
	};
	/** The row that a point's first normal is written to. */
	const probe = (point: PointRays, own: readonly Vec3[]): number => {
		const { target, transmission, indices } = point;
		// Two to a word, so that each point begins with a word.
		const met = new Uint16Array(target.length + (target.length & 1)).fill(RAY_NOTHING);
		for (let k = 0; k < target.length; k++) {
			const t = target[k]!;
			if (t >= 0) met[k] = t;
			else if (t === ESCAPE) met[k] = RAY_SKY;
		}
		const firstTint = tints.length / 4;
		for (const [k, left] of transmission) tints.push(left[0] - 1, left[1] - 1, left[2] - 1, k);
		const first = rows;
		for (let from = 0; from < own.length; from += PROBE_NORMALS) {
			const count = Math.min(PROBE_NORMALS, own.length - from);
			probes.push(
				rays,
				target.length,
				listOf(indices),
				normalsOf(own) + from,
				count,
				rows,
				firstTint,
				tints.length / 4 - firstTint,
			);
			rows += count;
		}
		targets.push(met);
		rays += met.length;
		return first;
	};

	const tile = paddedOctTile(IRRADIANCE_SIZE);
	const siteTexels = new Uint32Array(TEXEL_WORDS * sites.length).fill(NO_ROW);
	const texel = (into: Uint32Array, at: number, of: readonly (readonly [number, number])[]) => {
		const shares = new Float32Array(into.buffer);
		for (const [k, [row, share]] of of.entries()) {
			into[TEXEL_WORDS * at + k] = row;
			shares[TEXEL_WORDS * at + 4 + k] = share;
		}
	};
	for (const [i, origin] of sites.entries()) {
		if (!origin) continue;
		const point = display.points.get(displayPointKey(level, origin, null));
		if (!point) return 'display-rays';
		texel(siteTexels, i, [[probe(point, tile), 1]]);
	}
	yield;
	const chartTexels = new Uint32Array(TEXEL_WORDS * (charts?.samples ?? 0)).fill(NO_ROW);
	if (charts) {
		const parents = pageParents(charts);
		/** First rows of the samples of a chart that was traced. */
		const traced = new Map<number, number[]>();
		let seen = 0;
		for (const [index, chart] of charts.charts.entries()) {
			if (chart.cuts === null || parents.has(index)) continue;
			const own = chartNormals(chart);
			const first: number[] = [];
			for (const [x, y] of samplesOf(chart)) {
				const at = chartPosition(chart, x, y);
				const point = display.points.get(displayPointKey(level, at, chart.normal));
				if (!point) return 'display-rays';
				first.push(probe(point, own));
				texel(chartTexels, chart.offset + first.length - 1, [[first.at(-1)!, 1]]);
				if (++seen % STEP === 0) yield;
			}
			traced.set(index, first);
		}
		for (const [index, parent] of parents) {
			const chart = charts.charts[index]!;
			if (chart.cuts === null) continue;
			const of = charts.charts[parent]!;
			const first = traced.get(parent)!;
			let at = chart.offset;
			for (const [x, y] of samplesOf(chart))
				texel(
					chartTexels,
					at++,
					pageCorners(of, chartPosition(chart, x, y)).map(([k, share]) => [first[k]!, share]),
				);
			yield;
		}
	}
	const met = new Uint16Array(Math.max(2, rays));
	let at = 0;
	for (const part of targets) {
		met.set(part, at);
		at += part.length;
	}
	return {
		rays: new Uint32Array(met.buffer),
		directions: Float32Array.from(directions),
		normals: Float32Array.from(normals),
		probes: Uint32Array.from(probes),
		tints: Float32Array.from(tints.length ? tints : [0, 0, 0, 0]),
		rows,
		sites: siteTexels,
		charts: chartTexels,
	};
}

function* samplesOf({ width, height }: SurfaceChart): Generator<readonly [number, number]> {
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) yield [x, y];
}

export { SURFACE_NORMALS };
export const kitBytes = (kit: LiveKit): number =>
	Object.values(kit).reduce<number>(
		(sum, part) => sum + (ArrayBuffer.isView(part) ? part.byteLength : 0),
		0,
	);

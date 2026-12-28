/**
 * What the page needs to carry a solved World through an edit: of its lamps, its sky, its colours, or
 * of where its objects stand.
 *
 * The solver's own samples, links and display rays, packed for the GPU. With them all light can be
 * worked out again in one frame, by the very sum that the next solve will do: the same points look
 * at each lamp, the same rays escape to the sky, the same links pass light on and the same rays
 * gather it. So what is shown during an edit is what the solve will show, up to rounding, and the
 * solve that follows changes nothing that can be seen.
 *
 * Nothing here is authored or saved; it is made again from the solve whenever that changes.
 */
import type { Vec3 } from '../atmosphere/types';
import { pageCorners, pageParents, recordedSamples } from '../diffuse/display-pages';
import { type DisplayLevel, displayPointKey } from '../diffuse/display';
import type { ReadRays } from '../diffuse/resident-rays';
import { directionSet } from '../diffuse/directions';
import type { PatchSet, RayRow } from '../diffuse/exchange';
import { hashString } from '../diffuse/random';
import { type Operator, operatorValue } from '../diffuse/operator';
import { shadowPoints } from '../diffuse/shadow-blocks';
import { addDirect, type ShadowRow } from '../diffuse/sources';
import { type DiffuseLight, type DiffuseOptions, ESCAPE } from '../diffuse/types';
import { MATERIAL_ROWS, packMedium, packSheet } from '../gpu-view/material-pack';
import { packPatchReferences } from '../gpu-view/closure-pack';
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
export const ESCAPE_WORDS = 8;
export const CAST_WORDS = 8;
export const BLOCK_WORDS = 8;
export const SPOT_WORDS = 8;
/** Display rays that one block holds. */
export const BLOCK_RAYS = 64;
/** Names an owner that is no occurrence: a point of the lattice belongs to nothing. */
export const NOBODY = 0xffff;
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
	/** What the World draws each row of `sheets` with (`drawableIdOf`). */
	readonly materials: readonly string[];
	/** Least and greatest corner of each entry of the geometry. */
	readonly boxes: Float64Array;
	/** Occurrences, by the number that entries and owners give. */
	readonly paths: readonly string[];
	/** Which patch lies where (`packPatchReferences`). */
	readonly places: Uint32Array;
	/** Of each patch: the occurrence that it belongs to. */
	readonly owners: Uint32Array;
	readonly patches: number;
	readonly areas: Float32Array;
	/** Points of each patch that look at a lamp. */
	readonly samples: number;
	/** Of each point: position and first emitter number, normal and second. A first below zero: none. */
	readonly points: Float32Array;
	/** Of each patch: the light it sends out, to begin with. */
	readonly light: Float32Array;
	/** Drawables of the World, by occurrence and material (`drawableKey`), and which of them each patch is; `NO_ROW` for one that sends nothing. */
	readonly drawables: readonly string[];
	readonly drawn: Uint32Array;
	/** Of each lamp that was solved, by where it is: its light on each patch at unit strength. */
	readonly lit: readonly (readonly [aim: string, seen: Float32Array])[];
	/** Rays of patches that reach the sky, in rows: direction and three shares. */
	readonly skyOffsets: Uint32Array;
	readonly escapes: Uint32Array;
	/**
	 * Rays that patches exchange light along, in rows: start, owner and what it met; direction by the
	 * share of the ray, and what is left of light along it (`packLeft`).
	 */
	readonly castOffsets: Uint32Array;
	readonly casts: Uint32Array;
	/** Links in rows: three shares and the patch they come from. */
	readonly offsets: Uint32Array;
	readonly links: Uint32Array;
	/** Largest share of its light that a patch passes on, by the solve's own measure. */
	readonly passes: number;
	/** What display rays meet, two to a word. */
	readonly rays: Uint32Array;
	/** Runs of display rays: start, owner; first ray, rays, first direction. */
	readonly blocks: Uint32Array;
	/** Directions and their solid angles, one list for each side that points look to. */
	readonly directions: Float32Array;
	readonly normals: Float32Array;
	/** Of each probe: first ray, rays, first direction, first normal, normals and owner, first row, tints. */
	readonly probes: Uint32Array;
	/** What glass changes of a ray: three shares less one, and its place in its probe. */
	readonly tints: Float32Array;
	/**
	 * Points of the display that look at area lamps: start, owner; what names their samples up to
	 * the name of a lamp (`hashString`), first normal, normals and first row.
	 */
	readonly spots: Uint32Array;
	readonly seed: number;
	/** Rows that all probes write. */
	readonly rows: number;
	/** For each site and each chart sample, up to four rows and their shares. */
	readonly sites: Uint32Array;
	readonly charts: Uint32Array;
};

/** Rays of the display, by point, whoever cast them. */
export type LiveRays = { readonly points: ReadonlyMap<string, ReadRays> };
/** The points whose rays a kit needs. */
export function* livePoints({
	level,
	sites,
	charts,
}: Pick<LiveSolve, 'level' | 'sites' | 'charts'>): Generator<string> {
	for (const origin of sites) if (origin) yield displayPointKey(level, origin, null);
	for (const [chart, x, y] of charts ? recordedSamples(charts) : [])
		yield displayPointKey(level, chartPosition(chart, x, y), chart.normal);
}

export type LiveSolve = {
	readonly scene: OpticalScene;
	readonly set: PatchSet;
	readonly operator: Operator;
	readonly rows: readonly RayRow[];
	readonly lamps: ReadonlyMap<
		string,
		{ readonly light: DiffuseLight; readonly rows: readonly ShadowRow[] }
	>;
	readonly light: Float64Array;
	readonly withheld: Uint8Array | null;
	readonly passes: number;
	readonly options: DiffuseOptions;
	readonly display: LiveRays;
	readonly level: DisplayLevel;
	readonly sites: readonly (Vec3 | null)[];
	readonly charts: SurfaceLayout | null;
	/** Of each mesh that charts are laid out for: its occurrence, or `null` for one that repeats. */
	readonly chartOwners: readonly (string | null)[];
};

/** The kit of a solved World, or why it can have none. */
export function* liveKitSteps(solve: LiveSolve): Generator<void, LiveKit | string, void> {
	const { scene, set, operator, rows, light, withheld, options, display } = solve;
	const refusal = sceneRefusal(scene);
	if (refusal) return refusal;
	const n = set.patches.length;
	if (n === 0) return 'no-patches';
	if (n >= RAY_SKY) return 'patch-count';
	const packed = packScene(scene);
	if (packed.paths.length >= NOBODY) return 'occurrence-count';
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
	const pathAt = new Map(packed.paths.map((path, i) => [path, i]));
	const owners = Uint32Array.from(set.patches, ({ path }) => pathAt.get(path)!);
	const drawableOf = new Map<string, string>();
	for (const { materials } of scene.occurrences.values())
		for (const material of materials)
			if (material?.drawableId) drawableOf.set(material.id, material.drawableId);
	const drawables: string[] = [];
	const indexOf = new Map<string, number>();
	const drawn = new Uint32Array(n).fill(NO_ROW);
	const sent = new Float32Array(4 * n);
	for (const [i, patch] of set.patches.entries()) {
		sent.set(light.subarray(3 * i, 3 * i + 3), 4 * i);
		if (withheld?.[i]) continue;
		const key = drawableKey(patch.path, drawableOf.get(patch.material) ?? '');
		let index = indexOf.get(key);
		if (index === undefined) {
			indexOf.set(key, (index = drawables.length));
			drawables.push(key);
		}
		drawn[i] = index;
	}
	const lit: [string, Float32Array][] = [];
	for (const [aim, lamp] of solve.lamps) {
		const seen = new Float32Array(4 * n);
		const unit = atUnitStrength(lamp.light);
		const sum = new Float64Array(3);
		for (let i = 0; i < n; i++) {
			sum.fill(0);
			addDirect(lamp.rows[i]!, unit, sum, 0);
			seen.set(sum, 4 * i);
		}
		lit.push([aim, seen]);
		yield;
	}
	const sky = skyRays(rows);
	yield;
	const cast = castRays(rows, owners);
	yield;
	const links = new Uint32Array(4 * operator.col.length);
	const shares = new Float32Array(links.buffer);
	for (let e = 0; e < operator.col.length; e++) {
		for (let c = 0; c < 3; c++) shares[4 * e + c] = operatorValue(operator, e, c);
		links[4 * e + 3] = operator.col[e]!;
	}
	yield;
	const gather = yield* probesOf(solve, display, pathAt);
	if (typeof gather === 'string') return gather;
	const sheets = new Float32Array(Math.max(1, packed.materials.length) * MATERIAL_ROWS * 4);
	for (const [i, material] of packed.materials.entries()) {
		const at = i * MATERIAL_ROWS * 4;
		sheets[at + 11] = packSheet(material, sheets, at) | packMedium(material, sheets, at);
	}
	const { entries, triangles, normals } = packed.at;
	return {
		// Its own copy, since the page changes it as things move.
		geometry: packed.geometry.slice(0, 4 * packed.at.directions),
		at: { entries, triangles, normals },
		sheets,
		materials: packed.materials.map(({ id, drawableId }) => drawableId ?? id),
		boxes: packed.boxes,
		paths: packed.paths,
		places: packPatchReferences(packed, set.occurrences),
		owners,
		patches: n,
		areas: Float32Array.from(set.patches, ({ area }) => area),
		samples,
		points,
		light: sent,
		drawables,
		drawn,
		lit,
		...sky,
		...cast,
		offsets: Uint32Array.from(operator.rowPtr),
		links,
		passes: solve.passes,
		seed: options.seed >>> 0,
		...gather,
	};
}

/** The same lamp, sending out one of each colour. */
function atUnitStrength(light: DiffuseLight): DiffuseLight {
	const one = [1, 1, 1] as const;
	return light.kind === 'distant'
		? { ...light, irradiance: [...one] }
		: light.kind === 'rect'
			? { ...light, radiance: [...one] }
			: { ...light, intensity: [...one] };
}

/** What each patch sees of the sky, weighed as `skyIrradiance` does. */
function skyRays(rows: readonly RayRow[]) {
	const skyOffsets = new Uint32Array(rows.length + 1);
	for (const [i, row] of rows.entries()) {
		let count = 0;
		for (let k = 0; k < row.cast; k++) if (row.target[k] === ESCAPE) count++;
		skyOffsets[i + 1] = skyOffsets[i]! + count;
	}
	const escapes = new Uint32Array(ESCAPE_WORDS * Math.max(1, skyOffsets[rows.length]!));
	const values = new Float32Array(escapes.buffer);
	let at = 0;
	for (const row of rows) {
		const scale = row.accepted ? Math.PI / row.accepted : 0;
		for (let k = 0; k < row.cast; k++) {
			if (row.target[k] !== ESCAPE) continue;
			for (let c = 0; c < 3; c++) {
				values[at + c] = row.direction[3 * k + c]!;
				values[at + 4 + c] = row.weight[k]! * row.transmission[3 * k + c]! * scale;
			}
			at += ESCAPE_WORDS;
		}
	}
	return { skyOffsets, escapes };
}

/** Names what a patch sends its light with: an occurrence, however often it repeats, and a drawable. */
export const drawableKey = (path: string, drawable: string): string =>
	`${path.replace(/\/instance\/\d+$/, '')}\n${drawable}`;

/** Three shares of one in 11, 11 and 10 bits. */
export function packLeft(r: number, g: number, b: number): number {
	const bits = (v: number, most: number) => Math.round(Math.min(1, Math.max(0, v)) * most);
	return (bits(r, 2047) | (bits(g, 2047) << 11) | (bits(b, 1023) << 22)) >>> 0;
}

function castRays(rows: readonly RayRow[], owners: Uint32Array) {
	const castOffsets = new Uint32Array(rows.length + 1);
	for (const [i, row] of rows.entries()) castOffsets[i + 1] = castOffsets[i]! + row.cast;
	const casts = new Uint32Array(CAST_WORDS * Math.max(1, castOffsets[rows.length]!));
	const values = new Float32Array(casts.buffer);
	let at = 0;
	for (const [i, row] of rows.entries())
		for (let k = 0; k < row.cast; k++, at += CAST_WORDS) {
			const target = row.target[k]!;
			const share = row.accepted ? row.weight[k]! / row.accepted : 0;
			const left = [0, 1, 2].map((c) =>
				target === ESCAPE || row.chord[k] ? row.transmission[3 * k + c]! : 1,
			) as [number, number, number];
			for (let c = 0; c < 3; c++) {
				values[at + c] = row.origin[3 * k + c]!;
				values[at + 4 + c] = row.direction[3 * k + c]! * share;
			}
			casts[at + 3] = ((owners[i]! << 16) | metBy(target)) >>> 0;
			casts[at + 7] = packLeft(...left);
		}
	return { castOffsets, casts };
}

const metBy = (target: number) =>
	target >= 0 ? target : target === ESCAPE ? RAY_SKY : RAY_NOTHING;

function* probesOf(
	{ level, sites, charts, chartOwners, options }: LiveSolve,
	display: LiveRays,
	pathAt: ReadonlyMap<string, number>,
) {
	const ds = directionSet(level === 'coarse' ? 2 : 1);
	const directions: number[] = [];
	const listAt = new Map<Uint16Array, number>();
	const normals: number[] = [];
	const normalsAt = new Map<string, number>();
	const probes: number[] = [];
	const blocks: number[] = [];
	const tints: number[] = [];
	const spots: number[] = [];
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
	const probe = (
		point: ReadRays,
		own: readonly Vec3[],
		owner: number,
		side: Vec3 | null,
	): number => {
		for (const [k, v] of point.origin.entries())
			spots.push(bitsOf(v + (side?.[k] ?? 0) * options.offset));
		const name = hashString(`${displayPointKey(level, point.origin, side)}#direct:`);
		spots.push(owner, name, normalsOf(own), own.length, rows);
		const { target, transmission, indices } = point;
		// Two to a word, so that each point begins with a word.
		const met = new Uint16Array(target.length + (target.length & 1)).fill(RAY_NOTHING);
		for (let k = 0; k < target.length; k++) met[k] = metBy(target[k]!);
		for (let from = 0; from < target.length; from += BLOCK_RAYS) {
			for (const v of point.origin) blocks.push(bitsOf(v));
			const count = Math.min(BLOCK_RAYS, target.length - from);
			blocks.push(owner, rays + from, count, listOf(indices) + from, 0);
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
				count | (owner << 16),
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

	const float = new Float32Array(1);
	const word = new Uint32Array(float.buffer);
	const bitsOf = (value: number) => {
		float[0] = value;
		return word[0]!;
	};
	const chartOwner = new Uint32Array(charts?.charts.length ?? 0).fill(NOBODY);
	for (const [mesh, path] of chartOwners.entries()) {
		const [first, count] = [charts?.ranges[2 * mesh] ?? 0, charts?.ranges[2 * mesh + 1] ?? 0];
		chartOwner.fill(pathAt.get(path ?? '') ?? NOBODY, first, first + count);
	}
	const ownerOf = (chart: number) => chartOwner[chart]!;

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
		texel(siteTexels, i, [[probe(point, tile, NOBODY, null), 1]]);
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
			const owner = ownerOf(index);
			const first: number[] = [];
			for (const [x, y] of samplesOf(chart)) {
				const at = chartPosition(chart, x, y);
				const point = display.points.get(displayPointKey(level, at, chart.normal));
				if (!point) return 'display-rays';
				first.push(probe(point, own, owner, chart.normal));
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
		blocks: Uint32Array.from(blocks),
		probes: Uint32Array.from(probes),
		spots: Uint32Array.from(spots),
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
	[...Object.values(kit), ...kit.lit.map(([, seen]) => seen)].reduce<number>(
		(sum, part) => sum + (ArrayBuffer.isView(part) ? part.byteLength : 0),
		0,
	);

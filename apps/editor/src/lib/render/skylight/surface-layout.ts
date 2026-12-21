import type { Vec3 } from '../atmosphere/types';
import { dot, unit } from './sampling';
import type { ChartCut } from './surface-cuts';
import type { SurfaceMesh, SurfaceSnapshot, SurfaceTriangle } from './surface-meshes';

export const SURFACE_COLUMNS = 128;
/** Stacked receiver chart banks: direct, display, correction, caustic raw, caustic return. */
export const SURFACE_BANKS = 5;
/** Texture rows the stacked receiver banks of a `capacity`-sample field occupy. */
export const surfaceTextureRows = (capacity: number) =>
	SURFACE_BANKS * Math.ceil((capacity * SURFACE_NORMALS) / SURFACE_COLUMNS);
export const SURFACE_ROWS = 64;
export const SURFACE_NORMALS = 9;
export const SURFACE_ORIGIN_OFFSET = 0.002;
export const MAX_CHART_CUTS = 16;
/** Coarse charts LF admits by count (LF5's whole-mesh rule). */
export const MAX_COARSE_CHARTS = 512;
/** Fine page slots the field can address (I2 trial: 256 pages). */
export const MAX_FINE_SLOTS = 256;
export const MAX_SURFACE_CHARTS = MAX_COARSE_CHARTS + MAX_FINE_SLOTS;
export const MAX_MESH_CHARTS = 48;
/** Samples of the complete coarse field (LF5's whole field). */
export const COARSE_CAPACITY = SURFACE_COLUMNS * SURFACE_ROWS;
/** A fine page: at most 16 × 16 samples at LF5 spacing, one slot each. */
export const TILE_EDGE = 16;
export const TILE_SAMPLES = TILE_EDGE * TILE_EDGE;
/** Spacing doublings a coarse field may take; one still over `COARSE_CAPACITY` there is kept whole as required coverage. */
export const MAX_COARSE_LEVEL = 4;
const MAX_SUBDIVISIONS = 18;
const SPACING = 0.27;

export type Plane = {
	anchor: Vec3;
	normal: Vec3;
	edgeU: Vec3;
	edgeV: Vec3;
	rectangle: boolean;
	tangent: Vec3;
};
export type SurfaceChart = Plane & {
	inverseU: Vec3;
	inverseV: Vec3;
	width: number;
	height: number;
	offset: number;
	cuts: ChartCut[] | null;
	/** I2 page or coarse-chart key: identical keys trace identical samples. */
	key?: string;
};
export type SurfaceLayout = {
	charts: SurfaceChart[];
	ranges: Int32Array;
	/** One past the highest written sample. */
	samples: number;
	/** Samples the field addresses: the coarse field plus every fine slot. */
	capacity: number;
	omitted: number;
	/** Charts that keep only their longest cuts (see `chartCuts`). */
	trimmed: number;
	coarseLevel: number;
	/** Resident fine pages: key, slot and chart index. */
	pages: { key: string; slot: number; chart: number }[];
};

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const linear = (a: Vec3, au: number, b: Vec3, bu: number): Vec3 => [
	a[0] * au + b[0] * bu,
	a[1] * au + b[1] * bu,
	a[2] * au + b[2] * bu,
];

function vertexKey(point: Vec3) {
	return point.map((value) => Math.round(value * 1e6)).join(',');
}

function meshPlanes(mesh: SurfaceMesh, triangles: readonly SurfaceTriangle[]) {
	const planes: Plane[] = [];
	const edges = new Map<string, { plane: Plane; corner: Vec3 }>();
	const combined = new Set<Plane>();
	for (const entry of mesh.charts) {
		const { a, b, c } = triangles[entry.triangle]!;
		const edgeU = minus(b, a);
		const edgeV = minus(c, a);
		const n = cross(edgeU, edgeV);
		if (dot(n, n) < 1e-12) continue;
		const normal = unit(linear(n, entry.side, n, 0));
		const plane: Plane = {
			anchor: a,
			normal,
			edgeU,
			edgeV,
			tangent: unit(edgeU),
			rectangle: false,
		};
		planes.push(plane);
		for (const [p, q, corner] of [
			[a, b, c],
			[b, c, a],
			[c, a, b],
		] as const) {
			const key = vertexKey(normal) + '|' + [vertexKey(p), vertexKey(q)].sort().join('|');
			const existing = edges.get(key);
			const diagonal = existing && linear(minus(p, existing.corner), 1, minus(q, corner), 1);
			if (
				existing &&
				!combined.has(existing.plane) &&
				diagonal &&
				dot(diagonal, diagonal) < 1e-12 &&
				dot(existing.plane.normal, normal) > 0.999999
			) {
				combined.add(existing.plane);
				combined.add(plane);
				const edge = minus(p, corner);
				planes.push({
					anchor: corner,
					normal,
					edgeU: edge,
					edgeV: minus(q, corner),
					tangent: unit(edge),
					rectangle: true,
				});
				break;
			}
			if (!existing || combined.has(existing.plane)) edges.set(key, { plane, corner });
		}
	}
	return planes.filter((plane) => !combined.has(plane));
}

function chartOf(plane: Plane, offset: number, level = 0, limit = MAX_SUBDIVISIONS): SurfaceChart {
	const { edgeU, edgeV, rectangle } = plane;
	const uu = dot(edgeU, edgeU);
	const vv = dot(edgeV, edgeV);
	const uv = dot(edgeU, edgeV);
	const inv = 1 / (uu * vv - uv * uv);
	const spacing = SPACING * 2 ** level;
	const size = (edge: number) =>
		Math.min(limit, Math.max(level === 0 ? 3 : 2, Math.ceil(edge / spacing) + 1));
	return {
		...plane,
		offset,
		cuts: [],
		inverseU: linear(edgeU, vv * inv, edgeV, -uv * inv),
		inverseV: linear(edgeV, uu * inv, edgeU, -uv * inv),
		width: size(Math.sqrt(uu)),
		height: size(
			rectangle ? Math.sqrt(vv) : Math.max(Math.sqrt(vv), Math.hypot(...minus(edgeV, edgeU))),
		),
	};
}

/**
 * A tessellated wall can exhaust a mesh's side budget on a single flat face.
 * Recover contiguous strips before refusing it. Match the full directed weld
 * and continuation direction, never a bounding box across an opening. Only
 * the sampling domain changes; visibility still traces the original triangles.
 */
function joinStrips(planes: Plane[], axis: 'edgeU' | 'edgeV'): Plane[] {
	const starts = new Map<string, Plane>();
	const ends = new Map<string, Plane>();
	const result = new Set<Plane>();
	for (const plane of planes) {
		if (!plane.rectangle) {
			result.add(plane);
			continue;
		}
		const span = plane[axis === 'edgeU' ? 'edgeV' : 'edgeU'];
		const direction = vertexKey(unit(plane[axis]));
		const key = (point: Vec3) => [point, span, direction, vertexKey(plane.normal)].join('|');
		const start = key(plane.anchor);
		const end = key(linear(plane.anchor, 1, plane[axis], 1));
		const before = ends.get(start);
		const after = starts.get(end);
		let strip = plane;
		if (before || after) {
			const anchor = before?.anchor ?? plane.anchor;
			const last = after ?? plane;
			const edge = minus(linear(last.anchor, 1, last[axis], 1), anchor);
			strip = { ...plane, anchor, [axis]: edge };
			if (before) result.delete(before);
			if (after) result.delete(after);
			ends.delete(start);
			starts.delete(end);
		}
		starts.set(key(strip.anchor), strip);
		ends.set(key(linear(strip.anchor, 1, strip[axis], 1)), strip);
		result.add(strip);
	}
	return [...result];
}

const horizontal = (plane: Plane) => Math.abs(plane.normal[1]) > 0.999;

/** Stable identity of a plane within its occurrence: side, anchor and edges at 0.1 mm. */
function planeKey(plane: Plane): string {
	const q = (v: Vec3) => v.map((value) => Math.round(value * 1e4)).join(',');
	return `${q(plane.normal)}|${q(plane.anchor)}|${q(plane.edgeU)}|${q(plane.edgeV)}`;
}

/** The fine page of one chart region (I2): a sub-rectangle at LF's own spacing. */
export type SurfaceTile = {
	/** `occurrence|side+plane|i,j`: the logical page key. */
	readonly key: string;
	/** The coarse parent chart this page refines (and reveals on eviction). */
	readonly parent: string;
	readonly mesh: number;
	readonly plane: Plane;
	readonly center: Vec3;
	/** Metric area of the page (m²). */
	readonly area: number;
	/** Sample spacing (m) of the coarse parent the page refines. */
	readonly parentSpacing: number;
};

export type SurfaceDirectory = {
	/** Coarsening steps applied to every coarse chart (0 = LF5's own spacing). */
	readonly coarseLevel: number;
	/** Per snapshot mesh: admitted planes and their stable keys, sides first. */
	readonly meshes: readonly { mesh: number; planes: readonly { key: string; plane: Plane }[] }[];
	readonly tiles: readonly SurfaceTile[];
	readonly coarseSamples: number;
	/** Meshes refused by chart count (their receivers read the site lattice). */
	readonly omitted: number;
};

function edgeLength(plane: Plane, axis: 'u' | 'v') {
	const { edgeU, edgeV } = plane;
	if (axis === 'u') return Math.sqrt(dot(edgeU, edgeU));
	return plane.rectangle
		? Math.sqrt(dot(edgeV, edgeV))
		: Math.max(Math.sqrt(dot(edgeV, edgeV)), Math.hypot(...minus(edgeV, edgeU)));
}

const fineCount = (edge: number) => Math.ceil(edge / SPACING) + 1;

function pagesOf(mesh: number, parent: string, plane: Plane, coarse: SurfaceChart): SurfaceTile[] {
	const lu = edgeLength(plane, 'u');
	const lv = edgeLength(plane, 'v');
	const nu = fineCount(lu);
	const nv = fineCount(lv);
	if (nu <= coarse.width && nv <= coarse.height) return [];
	const parentSpacing = Math.max(lu / (coarse.width - 1), lv / (coarse.height - 1));
	if (!plane.rectangle) {
		// A triangle pages as one region at LF5 spacing within a slot.
		const area =
			0.5 * Math.sqrt(dot(cross(plane.edgeU, plane.edgeV), cross(plane.edgeU, plane.edgeV)));
		const center = linear(plane.anchor, 1, linear(plane.edgeU, 1 / 3, plane.edgeV, 1 / 3), 1);
		return [{ key: `${parent}|t`, parent, mesh, plane, center, area, parentSpacing }];
	}
	const su = Math.ceil((nu - 1) / (TILE_EDGE - 1));
	const sv = Math.ceil((nv - 1) / (TILE_EDGE - 1));
	const tiles: SurfaceTile[] = [];
	for (let j = 0; j < sv; j++) {
		for (let i = 0; i < su; i++) {
			const edgeU = linear(plane.edgeU, 1 / su, plane.edgeU, 0);
			const edgeV = linear(plane.edgeV, 1 / sv, plane.edgeV, 0);
			const anchor = linear(plane.anchor, 1, linear(plane.edgeU, i / su, plane.edgeV, j / sv), 1);
			const tile: Plane = { ...plane, anchor, edgeU, edgeV };
			const area = Math.sqrt(dot(cross(edgeU, edgeV), cross(edgeU, edgeV)));
			const center = linear(anchor, 1, linear(edgeU, 0.5, edgeV, 0.5), 1);
			tiles.push({
				key: `${parent}|${i},${j}`,
				parent,
				mesh,
				plane: tile,
				center,
				area,
				parentSpacing,
			});
		}
	}
	return tiles;
}

/**
 * The logical chart-tile directory (I2). Count admission keeps LF5's rule:
 * sides first under the whole-mesh rule, then horizontal charts from what count
 * remains. Samples no longer omit a mesh: every admitted chart keeps a complete
 * coarse reading, coarsened uniformly (`coarseLevel`, spacing doubling) until the
 * occupied Hall fits the coarse field. Planes whose LF5 spacing exceeds their
 * coarse chart contribute fine pages; residency decides which are present.
 * Camera never enters here: every receiver keeps its coarse chart.
 */
export function makeSurfaceDirectory(
	snapshot: SurfaceSnapshot,
	minimumLevel = 0,
): SurfaceDirectory {
	const plans = snapshot.meshes.map((mesh) => {
		const planes = meshPlanes(mesh, snapshot.triangles);
		const sides = planes.filter((plane) => !horizontal(plane));
		const flats = planes.filter(horizontal);
		return { mesh, sides, flats, admitted: null as Plane[] | null };
	});
	let count = 0;
	let omitted = 0;
	for (const plan of plans) {
		if (plan.sides.length > MAX_MESH_CHARTS) {
			plan.sides = joinStrips(joinStrips(plan.sides, 'edgeU'), 'edgeV');
		}
		if (plan.sides.length > MAX_MESH_CHARTS || count + plan.sides.length > MAX_COARSE_CHARTS) {
			omitted++;
			continue;
		}
		plan.admitted = [...plan.sides];
		count += plan.sides.length;
	}
	for (const plan of plans) {
		if (plan.admitted === null || plan.flats.length === 0) continue;
		if (
			plan.admitted.length + plan.flats.length > MAX_MESH_CHARTS ||
			count + plan.flats.length > MAX_COARSE_CHARTS
		)
			continue;
		plan.admitted.push(...plan.flats);
		count += plan.flats.length;
	}
	const admitted = plans.filter((plan) => plan.admitted !== null && plan.admitted.length > 0);
	const samplesAt = (level: number) =>
		admitted.reduce(
			(sum, plan) =>
				sum +
				plan.admitted!.reduce((total, plane) => {
					const chart = chartOf(plane, 0, level);
					return total + chart.width * chart.height;
				}, 0),
			0,
		);
	let coarseLevel = Math.max(0, Math.min(MAX_COARSE_LEVEL, minimumLevel));
	while (coarseLevel < MAX_COARSE_LEVEL && samplesAt(coarseLevel) > COARSE_CAPACITY) coarseLevel++;
	const meshes = admitted.map(({ mesh, admitted: planes }) => ({
		mesh: mesh.index,
		planes: planes!.map((plane) => ({
			key: `${mesh.key ?? mesh.index}|${planeKey(plane)}`,
			plane,
		})),
	}));
	const tiles = meshes.flatMap(({ mesh, planes }) =>
		planes.flatMap(({ key, plane }) => pagesOf(mesh, key, plane, chartOf(plane, 0, coarseLevel))),
	);
	return { coarseLevel, meshes, tiles, coarseSamples: samplesAt(coarseLevel), omitted };
}

/**
 * Lay out the coarse field and the resident fine pages. Coarse offsets depend
 * on the directory alone, so a residency change never moves a coarse reading;
 * a page occupies its slot after the coarse field. Within an occurrence's chart
 * range resident pages come first: LF reads the first containing chart, so a
 * page shadows its parent and evicting it reveals the parent.
 */
export function layoutFromDirectory(
	directory: SurfaceDirectory,
	resident: ReadonlyMap<string, number> = new Map(),
	fineSlots = 0,
): SurfaceLayout {
	const charts: SurfaceChart[] = [];
	const pages: { key: string; slot: number; chart: number }[] = [];
	const ranges = new Int32Array(2 * Math.max(0, ...directory.meshes.map(({ mesh }) => mesh + 1)));
	const byMesh = new Map<number, SurfaceTile[]>();
	for (const tile of directory.tiles) {
		if (!resident.has(tile.key)) continue;
		const list = byMesh.get(tile.mesh) ?? [];
		list.push(tile);
		byMesh.set(tile.mesh, list);
	}
	// The coarse field takes whole texture rows; fine slots follow it, so a
	// coarser fallback also shrinks the GPU field.
	const coarseRegion = Math.ceil(directory.coarseSamples / SURFACE_COLUMNS) * SURFACE_COLUMNS;
	let coarseEnd = 0;
	let end = 0;
	for (const { mesh, planes } of directory.meshes) {
		ranges[2 * mesh] = charts.length;
		for (const tile of byMesh.get(mesh) ?? []) {
			const slot = resident.get(tile.key)!;
			const chart = chartOf(tile.plane, coarseRegion + slot * TILE_SAMPLES, 0, TILE_EDGE);
			chart.key = tile.key;
			pages.push({ key: tile.key, slot, chart: charts.length });
			end = Math.max(end, chart.offset + chart.width * chart.height);
			charts.push(chart);
		}
		for (const { key, plane } of planes) {
			const chart = chartOf(plane, coarseEnd, directory.coarseLevel);
			chart.key = `${key}|c${directory.coarseLevel}`;
			coarseEnd += chart.width * chart.height;
			charts.push(chart);
		}
		ranges[2 * mesh + 1] = charts.length - ranges[2 * mesh]!;
	}
	return {
		charts,
		ranges,
		samples: Math.max(end, coarseEnd),
		capacity: coarseRegion + fineSlots * TILE_SAMPLES,
		omitted: directory.omitted,
		trimmed: 0,
		coarseLevel: directory.coarseLevel,
		pages,
	};
}

/** LF5's layout with no fine pages: the complete coarse field. */
export function makeSurfaceLayout(snapshot: SurfaceSnapshot): SurfaceLayout {
	return layoutFromDirectory(makeSurfaceDirectory(snapshot));
}

export function chartPosition(chart: SurfaceChart, x: number, y: number): Vec3 {
	// Keep perimeter samples within this chart at a weld or open edge.
	const v = 0.001 + (0.998 * y) / (chart.height - 1);
	const u = (0.001 + (0.998 * x) / (chart.width - 1)) * (chart.rectangle ? 1 : 1 - v);
	const d = linear(chart.edgeU, u, chart.edgeV, v);
	const { anchor, normal } = chart;
	return [
		anchor[0] + d[0] + SURFACE_ORIGIN_OFFSET * normal[0],
		anchor[1] + d[1] + SURFACE_ORIGIN_OFFSET * normal[1],
		anchor[2] + d[2] + SURFACE_ORIGIN_OFFSET * normal[2],
	];
}

export function packSurfaceCharts(charts: readonly SurfaceChart[]) {
	const meta = new Float32Array(20 * charts.length);
	for (const [index, chart] of charts.entries()) {
		meta.set(
			[
				...chart.anchor,
				chart.offset,
				...chart.normal,
				chart.width,
				...chart.inverseU,
				chart.height,
				...chart.inverseV,
				chart.rectangle ? 1 : 0,
				...chart.tangent,
				chart.cuts?.length ?? -1,
			],
			index * 20,
		);
	}
	return meta;
}

export function chartNormals(chart: SurfaceChart): Vec3[] {
	const bitangent = cross(chart.normal, chart.tangent);
	return Array.from({ length: SURFACE_NORMALS }, (_, index) => {
		const offset = linear(chart.tangent, (index % 3) - 1, bitangent, Math.floor(index / 3) - 1);
		return unit(linear(chart.normal, 1, offset, 1));
	});
}

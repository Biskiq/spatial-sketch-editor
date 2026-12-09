import type { Vec3 } from '../atmosphere/types';
import { dot, unit } from './sampling';
import type { ChartCut } from './surface-cuts';
import type { SurfaceMesh, SurfaceSnapshot, SurfaceTriangle } from './surface-meshes';

export const SURFACE_COLUMNS = 128;
export const SURFACE_ROWS = 64;
export const SURFACE_NORMALS = 9;
export const SURFACE_ORIGIN_OFFSET = 0.002;
export const MAX_CHART_CUTS = 16;
export const MAX_SURFACE_CHARTS = 512;
export const MAX_MESH_CHARTS = 48;
const MAX_SUBDIVISIONS = 18;
const SPACING = 0.27;

type Plane = {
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
};
export type SurfaceLayout = {
	charts: SurfaceChart[];
	ranges: Int32Array;
	samples: number;
	omitted: number;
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
		// Every static orientation is charted. With one bounce a ceiling's light is
		// almost all reflected, and the sparse lattice cannot resolve it (LF6).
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

function chartOf(plane: Plane, offset: number): SurfaceChart {
	const { edgeU, edgeV, rectangle } = plane;
	const uu = dot(edgeU, edgeU);
	const vv = dot(edgeV, edgeV);
	const uv = dot(edgeU, edgeV);
	const inv = 1 / (uu * vv - uv * uv);
	const size = (edge: number) =>
		Math.min(MAX_SUBDIVISIONS, Math.max(3, Math.ceil(edge / SPACING) + 1));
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

export function makeSurfaceLayout(snapshot: SurfaceSnapshot): SurfaceLayout {
	const charts: SurfaceChart[] = [];
	const ranges = new Int32Array(2 * snapshot.meshes.length);
	let samples = 0;
	let omitted = 0;
	for (const mesh of snapshot.meshes) {
		let end = samples;
		const next = meshPlanes(mesh, snapshot.triangles).map((plane) => {
			const chart = chartOf(plane, end);
			end += chart.width * chart.height;
			return chart;
		});
		if (
			next.length > MAX_MESH_CHARTS ||
			charts.length + next.length > MAX_SURFACE_CHARTS ||
			end > SURFACE_COLUMNS * SURFACE_ROWS
		) {
			omitted++;
			continue;
		}
		ranges[2 * mesh.index] = charts.length;
		ranges[2 * mesh.index + 1] = next.length;
		charts.push(...next);
		samples = end;
	}
	return { charts, ranges, samples, omitted };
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

/**
 * S1 · Layout surface correspondence.
 *
 * Wall sides are charted by the builder's own development attribution: centre
 * line chainage `s` from the Wall start and height `y` above the subject base,
 * read from the exact (Float64) twin, never from rendered UVs or rounded
 * positions. Persistent identity comes from the builder's pick ranges: a
 * triangle on a Wall face, a lintel face or an outward Opening strip carries
 * its `paintSide` and so names `wall-side(wallId, side)`. Reveals, bridges,
 * tops and caps have no authored identity; they answer a revision-local
 * triangle chart only and never transfer.
 *
 * Room floors and lids are charted in world X/−Z, the contract the Layout
 * lineage states for horizontal faces. A dormant lid (open to sky) is a
 * present identity with zero covered area.
 *
 * The relation between revisions is the accepted Layout lineage: `chartShift`
 * and `sourceChartShifts` are the only witnesses, a reversed source is
 * refused, and a Wall side without a shift has no map.
 */
import { ShapeUtils, Vector2 } from 'three';
import {
	chartDomainTransition,
	type Chart2,
	type ChartDomain,
	type ChartSource,
	type ChartTransition,
	type ChartTransitionOptions,
	type ChartTriangle,
} from '@portfolio/geometry-core';
import { legJoinsByWall } from '@portfolio/layout-core/wall';
import { subjectBaseY, type CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	resolveLayoutSurface,
	resolveLayoutSurfaceReference,
	surfaceKey,
	wallSideSurfaceRef,
	type LayoutSurfaceLineage,
	type LayoutSurfaceRef,
} from '@portfolio/layout-core/plan';
import type { LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { buildStandaloneWallMesh } from '$lib/layout/wall-mesh-standalone';
import type { IndexedWallMesh, Layout3dPickRange } from '$lib/layout/wall-mesh-types';

type World3 = readonly [number, number, number];
type WorldTriangle = readonly [World3, World3, World3];

function tri<T, U>(corners: readonly T[], map: (corner: T) => U): readonly [U, U, U] {
	return [map(corners[0]!), map(corners[1]!), map(corners[2]!)];
}

/** Revision-local identity of a triangle with no authored surface. */
export type LayoutLocalTriangle = {
	readonly wallId: string;
	readonly pick: Omit<Layout3dPickRange, 'start' | 'count'>;
	readonly triangle: number;
};

export type LayoutTriangleRole =
	| { readonly kind: 'persistent'; readonly roleKey: string; readonly domainTriangle: number }
	| { readonly kind: 'revision-local'; readonly local: LayoutLocalTriangle };

export type LayoutWallChart = {
	readonly wallId: string;
	readonly mesh: IndexedWallMesh;
	readonly domains: readonly ChartDomain[];
	/** One entry per mesh triangle, in index-buffer order. */
	readonly triangles: readonly LayoutTriangleRole[];
	readonly references: ReadonlyMap<string, LayoutSurfaceRef>;
};

export type LayoutChartRefusal = {
	readonly kind: 'refused';
	readonly code: 'missing-wall' | 'no-subject-base' | 'no-mesh' | 'missing-attribution';
	readonly message: string;
};

const pickOf = (range: Layout3dPickRange) => {
	const { start: _start, count: _count, ...pick } = range;
	return pick;
};

/** Chart one Wall exactly as the production builder emits it. */
export function layoutWallChart(
	geometry: CompiledLayoutGeometry,
	wallId: string,
): LayoutWallChart | LayoutChartRefusal {
	const wall = geometry.walls.find((candidate) => candidate.wallId === wallId);
	if (wall === undefined) return { kind: 'refused', code: 'missing-wall', message: wallId };
	const baseY = subjectBaseY(geometry, wall);
	if (baseY === null) return { kind: 'refused', code: 'no-subject-base', message: wallId };
	const built = buildStandaloneWallMesh(
		wall,
		baseY,
		legJoinsByWall(geometry.junctions).get(wallId) ?? null,
		{ attribution: true },
	);
	const mesh = built.mesh;
	if (mesh === undefined || mesh.indices.length === 0)
		return { kind: 'refused', code: 'no-mesh', message: wallId };
	const exact = mesh.attributionExact;
	const source = mesh.attributionSourcePositions;
	if (exact === undefined || source === undefined || exact.length !== source.length)
		return { kind: 'refused', code: 'missing-attribution', message: wallId };

	const charts = new Map<string, { chart: ChartTriangle[]; world: WorldTriangle[] }>();
	const references = new Map<string, LayoutSurfaceRef>();
	const triangles: LayoutTriangleRole[] = [];
	for (const range of mesh.pickRanges) {
		const pick = pickOf(range);
		const side = pick.paintSide;
		for (let index = range.start; index < range.start + range.count; index += 3) {
			const triangle = index / 3;
			if (side === undefined) {
				triangles[triangle] = { kind: 'revision-local', local: { wallId, pick, triangle } };
				continue;
			}
			const reference = wallSideSurfaceRef(wallId, side);
			const roleKey = surfaceKey(reference);
			references.set(roleKey, reference);
			const entry = charts.get(roleKey) ?? { chart: [], world: [] };
			charts.set(roleKey, entry);
			const corners = [0, 1, 2].map((corner) => mesh.indices[index + corner]!);
			entry.chart.push(
				corners.map(
					(vertex) => [exact[vertex * 3]!, exact[vertex * 3 + 2]!] as Chart2,
				) as unknown as ChartTriangle,
			);
			entry.world.push(
				tri(
					corners,
					(vertex): World3 => [
						source[vertex * 3]!,
						source[vertex * 3 + 1]!,
						source[vertex * 3 + 2]!,
					],
				),
			);
			triangles[triangle] = { kind: 'persistent', roleKey, domainTriangle: entry.chart.length - 1 };
		}
	}
	const domains = [...charts].map(([roleKey, entry]) => ({
		roleKey,
		chart: entry.chart,
		world: entry.world,
	}));
	// Both Wall sides are identities even if one face is wholly absent.
	for (const side of ['left', 'right'] as const) {
		const reference = wallSideSurfaceRef(wallId, side);
		const roleKey = surfaceKey(reference);
		if (charts.has(roleKey)) continue;
		references.set(roleKey, reference);
		domains.push({ roleKey, chart: [], world: [] });
	}
	return { wallId, mesh, domains, triangles, references };
}

/**
 * Room floor and lid domains in world X/−Z. A Room whose lid is dormant keeps
 * a lid identity with an empty domain; a retired Room has none.
 */
export function layoutRoomCharts(
	document: LayoutDocumentFields,
	geometry: CompiledLayoutGeometry,
): ChartDomain[] {
	const domains: ChartDomain[] = [];
	for (const room of document.rooms) {
		for (const kind of ['room-floor', 'room-lid'] as const) {
			const reference = { kind, roomId: room.id } as const;
			const lifecycle = resolveLayoutSurface(document, reference);
			if (lifecycle === 'retired') continue;
			const chart: ChartTriangle[] = [];
			const world: WorldTriangle[] = [];
			const resolved =
				lifecycle === 'present' ? resolveLayoutSurfaceReference(geometry, reference) : null;
			for (const face of resolved?.kind === 'resolved' ? resolved.faces : []) {
				const polygon = face.polygon;
				for (const triangle of ShapeUtils.triangulateShape(
					polygon.map(([x, , z]) => new Vector2(x, z)),
					[],
				)) {
					const corners = triangle.map((index) => polygon[index]!);
					chart.push(corners.map(([x, , z]) => [x, -z] as Chart2) as unknown as ChartTriangle);
					world.push(tri(corners, ([x, y, z]): World3 => [x, y, z]));
				}
			}
			domains.push({ roleKey: surfaceKey(reference), chart, world });
		}
	}
	return domains;
}

/**
 * Accepted Layout lineage as chart relations. A horizontal source without a
 * shift is world phase (zero); a Wall side without one has no witness.
 */
export function layoutLineageRelations(lineage: LayoutSurfaceLineage): Map<string, ChartSource[]> {
	const relations = new Map<string, ChartSource[]>();
	for (const entry of lineage) {
		const reversed = new Set((entry.reversedSources ?? []).map(surfaceKey));
		const perSource = entry.sourceChartShifts;
		const sources = entry.from.map((reference): ChartSource => {
			const roleKey = surfaceKey(reference);
			const witnessed = perSource
				? perSource.find((candidate) => surfaceKey(candidate.source) === roleKey)?.chartShift
				: entry.chartShift;
			const shift: Chart2 | null =
				witnessed !== undefined
					? [witnessed[0], witnessed[1]]
					: reference.kind === 'wall-side'
						? null
						: [0, 0];
			return { roleKey, shift, ...(reversed.has(roleKey) ? { reversed: true } : {}) };
		});
		const key = surfaceKey(entry.to);
		relations.set(key, [...(relations.get(key) ?? []), ...sources]);
	}
	return relations;
}

export function layoutSurfaceTransition(
	previous: readonly ChartDomain[],
	next: readonly ChartDomain[],
	lineage: LayoutSurfaceLineage = [],
	options: ChartTransitionOptions = {},
): ChartTransition {
	return chartDomainTransition(previous, next, layoutLineageRelations(lineage), options);
}

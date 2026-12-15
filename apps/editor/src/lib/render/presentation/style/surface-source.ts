/**
 * X1 · the surfaces a style may mark.
 *
 * Three sources, all evaluated from accepted physical truth:
 *
 * 1. **Layout Wall sides** through S1's `layoutWallChart`: chainage/height in
 *    metres, the builder's own attribution. This is the correspondence-bearing
 *    source X1 qualifies (a surviving mark keeps its chainage and height).
 * 2. **Room floors and lids** through S1's horizontal X/−Z chart.
 * 3. **Native primitives** as triangle-local charts in the item's own metric
 *    frame. A native part has no authored chart, so the qualified island rule
 *    applies: a stable role per evaluated triangle, regenerated when the shape
 *    is replaced.
 *
 * Artwork is not a source at all: its calibrated image plane is protected by
 * default. A model body has no qualified island chart in this slice and is also
 * absent; its own shaded colour still receives the World's tone because a
 * style never rewrites a pixel.
 */
import { ShapeUtils, Vector2, BufferGeometry, BoxGeometry, PlaneGeometry } from 'three';
import { CylinderGeometry, SphereGeometry, Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { ChartDomain, ChartTriangle } from '@portfolio/geometry-core';
import { resolveLayoutSurfaceReference, surfaceKey } from '@portfolio/layout-core/plan';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { ScenePrimitiveEntity, RuntimeScene } from '@portfolio/project-model/scene';
import { isScenePrimitiveEntity } from '@portfolio/project-model/scene';
import { layoutWallChart } from '$lib/render/correspondence/layout-correspondence';
import { triangleLocalDomain } from '$lib/render/correspondence/triangle-local-chart';
import { chartStyleLayout, type ChartMarkOptions, type StyleLayout } from './marks';
import { createStyleLighting } from './illumination';
import { styleIdentity, type StyleRecipe } from './recipe';

type Vec3 = readonly [number, number, number];

export type StyleSurfaceStats = {
	readonly walls: number;
	readonly wallSides: number;
	readonly rooms: number;
	readonly roomFaces: number;
	readonly primitives: number;
	readonly domains: number;
	readonly refused: number;
};

export type StyleSurfaceSource = {
	layout(recipe: StyleRecipe, options?: ChartMarkOptions): StyleLayout;
	stats(): StyleSurfaceStats;
	dispose(): void;
};

const wallChartCache = new WeakMap<
	CompiledLayoutGeometry,
	Map<string, readonly ChartDomain[]>
>();

function wallDomains(geometry: CompiledLayoutGeometry): { domains: ChartDomain[]; walls: number; refused: number } {
	let byWall = wallChartCache.get(geometry);
	if (byWall === undefined) {
		byWall = new Map();
		wallChartCache.set(geometry, byWall);
	}
	const domains: ChartDomain[] = [];
	let walls = 0;
	let refused = 0;
	for (const wall of geometry.walls ?? []) {
		walls += 1;
		let cached = byWall.get(wall.wallId);
		if (cached === undefined) {
			const chart = layoutWallChart(geometry, wall.wallId);
			cached = 'kind' in chart ? [] : chart.domains;
			byWall.set(wall.wallId, cached);
		}
		if (cached.length === 0) refused += 1;
		else domains.push(...cached.filter((domain) => domain.chart.length > 0));
	}
	return { domains, walls, refused };
}

/** Room floors and lids, in world X/−Z, exactly as S1 charts them. */
export function roomStyleDomains(geometry: CompiledLayoutGeometry): ChartDomain[] {
	const domains: ChartDomain[] = [];
	for (const room of geometry.rooms ?? []) {
		for (const kind of ['room-floor', 'room-lid'] as const) {
			const reference = { kind, roomId: room.roomId } as const;
			const resolved = resolveLayoutSurfaceReference(geometry, reference);
			if (resolved.kind !== 'resolved') continue;
			const chart: ChartTriangle[] = [];
			const world: ChartDomain['world'][number][] = [];
			for (const face of resolved.faces) {
				const polygon = face.polygon as unknown as Vec3[];
				const flat = polygon.map(([x, , z]) => new Vector2(x, z));
				for (const triangle of ShapeUtils.triangulateShape(flat, [])) {
					const corners = triangle.map((index) => polygon[index]!) as [Vec3, Vec3, Vec3];
					chart.push(corners.map(([x, , z]) => [x, -z]) as unknown as ChartTriangle);
					world.push(corners.map(([x, y, z]) => [x, y, z]) as unknown as ChartDomain['world'][number]);
				}
			}
			if (chart.length > 0) domains.push({ roleKey: surfaceKey(reference), chart, world });
		}
	}
	return domains;
}

function primitiveBuffer(entity: ScenePrimitiveEntity): { geometry: BufferGeometry; scale: Vec3 } {
	switch (entity.primitive) {
		case 'box':
			return {
				geometry: new BoxGeometry(entity.dimensions.width, entity.dimensions.height, entity.dimensions.depth),
				scale: [1, 1, 1],
			};
		case 'plane':
			return {
				geometry: new PlaneGeometry(entity.dimensions.width, entity.dimensions.height),
				scale: [1, 1, 1],
			};
		case 'cylinder':
			return {
				geometry: new CylinderGeometry(
					entity.dimensions.radius,
					entity.dimensions.radius,
					entity.dimensions.height,
					32,
				),
				scale: [1, 1, 1],
			};
		case 'sphere':
			return {
				geometry: new SphereGeometry(entity.dimensions.radius, 32, 24),
				scale: [1, 1, 1],
			};
	}
}

function primitiveMatrix(entity: ScenePrimitiveEntity): Matrix4 {
	const uniform = entity.scale ?? 1;
	return new Matrix4().compose(
		new Vector3(...(entity.position as unknown as Vec3)),
		new Quaternion().setFromEuler(new Euler(...(entity.rotation as unknown as Vec3))),
		new Vector3(uniform, uniform, uniform),
	);
}

/** Native primitives as qualified triangle-local charts in world metres. */
export function primitiveStyleDomains(scene: RuntimeScene | null): {
	domains: ChartDomain[];
	primitives: number;
} {
	const domains: ChartDomain[] = [];
	let primitives = 0;
	if (scene === null) return { domains, primitives };
	for (const entity of scene.entities) {
		if (!isScenePrimitiveEntity(entity)) continue;
		primitives += 1;
		const { geometry, scale } = primitiveBuffer(entity);
		const matrix = primitiveMatrix(entity);
		const position = geometry.getAttribute('position');
		const index = geometry.getIndex();
		const triangleCount = index === null ? position.count / 3 : index.count / 3;
		const corner = (triangle: number, k: number): Vec3 => {
			const vertex = index === null ? triangle * 3 + k : index.getX(triangle * 3 + k);
			const local = new Vector3(
				position.getX(vertex) * scale[0],
				position.getY(vertex) * scale[1],
				position.getZ(vertex) * scale[2],
			).applyMatrix4(matrix);
			return [local.x, local.y, local.z];
		};
		for (let triangle = 0; triangle < triangleCount; triangle += 1) {
			const roleKey = `primitive/${entity.id}/t${triangle}`;
			const domain = triangleLocalDomain(roleKey, [corner(triangle, 0), corner(triangle, 1), corner(triangle, 2)]);
			if (domain !== null) domains.push(domain);
		}
		geometry.dispose();
	}
	return { domains, primitives };
}

export function createStyleSurfaceSource(input: {
	readonly geometry: CompiledLayoutGeometry;
	readonly scene: RuntimeScene | null;
}): StyleSurfaceSource {
	const walls = wallDomains(input.geometry);
	const roomDomains = roomStyleDomains(input.geometry);
	const primitives = primitiveStyleDomains(input.scene);
	const domains = [...walls.domains, ...roomDomains, ...primitives.domains];
	const stats: StyleSurfaceStats = {
		walls: walls.walls,
		wallSides: walls.domains.length,
		rooms: input.geometry.rooms?.length ?? 0,
		roomFaces: roomDomains.length,
		primitives: primitives.primitives,
		domains: domains.length,
		refused: walls.refused,
	};
	const cache = new Map<string, StyleLayout>();
	let disposed = false;
	return {
		layout(recipe, options = {}) {
			if (disposed) throw new Error('the style surface source has been disposed');
			// The light field is scene state, not recipe state: the cache key names
			// both, so a relight cannot reuse a layout built under other lights.
			const lighting = options.lightAt === undefined
				? createStyleLighting(input.scene, recipe.bounce)
				: null;
			const key = `${styleIdentity(recipe)}|${lighting?.key ?? 'caller-light'}`;
			const hit = cache.get(key);
			if (hit !== undefined) return hit;
			const layout = chartStyleLayout(domains, recipe, {
				...options,
				...(lighting === null ? {} : { lightAt: lighting.sample }),
			});
			cache.set(key, layout);
			return layout;
		},
		stats: () => stats,
		dispose() {
			disposed = true;
			cache.clear();
		},
	};
}

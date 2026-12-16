/**
 * X1 · the surfaces a style may mark.
 *
 * Four sources, all evaluated from accepted physical truth:
 *
 * 1. **Layout Wall sides** through S1's `layoutWallChart`: chainage/height in
 *    metres, the builder's own attribution. This is the correspondence-bearing
 *    source X1 qualifies (a surviving mark keeps its chainage and height).
 * 2. **Room floors and lids** through S1's horizontal X/−Z chart.
 * 3. **Native primitives** as triangle-local charts in the item's own metric
 *    frame, with the primitive's smooth corner normal field.
 * 4. **Approved imported models** as pinned oriented triangle islands, keyed by
 *    the content pin and parser mesh/primitive identity. A rigid move keeps the
 *    islands; a re-export or replaced pin regenerates them.
 *
 * Artwork is not a source at all: its calibrated image plane is protected by
 * default and its pixels are never rewritten.
 */
import { ShapeUtils, Vector2, BufferGeometry, BoxGeometry, PlaneGeometry } from 'three';
import {
	CylinderGeometry,
	SphereGeometry,
	Euler,
	Matrix3,
	Matrix4,
	Quaternion,
	Vector3,
} from 'three';
import type { ChartDomain, ChartTriangle } from '@portfolio/geometry-core';
import { resolveLayoutSurfaceReference, surfaceKey } from '@portfolio/layout-core/plan';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { ScenePrimitiveEntity, RuntimeScene } from '@portfolio/project-model/scene';
import { isScenePrimitiveEntity } from '@portfolio/project-model/scene';
import { layoutWallChart } from '$lib/render/correspondence/layout-correspondence';
import { triangleLocalDomain } from '$lib/render/correspondence/triangle-local-chart';
import { importStyleDomains, type ImportStyleOccurrence } from './import-domains';
import { chartStyleLayout, type ChartMarkOptions, type StyleLayout } from './marks';
import { sampleStyleIllumination } from './illumination';
import { illuminationFieldIdentity, type IlluminationField } from '$lib/render/illumination/field';
import { styleIdentity, type StyleRecipe } from './recipe';

type Vec3 = readonly [number, number, number];

export type StyleSurfaceStats = {
	readonly walls: number;
	readonly wallSides: number;
	readonly rooms: number;
	readonly roomFaces: number;
	readonly primitives: number;
	readonly imports: number;
	readonly importDomains: number;
	readonly domains: number;
	readonly refused: number;
};

export type StyleSurfaceSource = {
	layout(recipe: StyleRecipe, options?: ChartMarkOptions): StyleLayout;
	stats(): StyleSurfaceStats;
	dispose(): void;
};

const wallChartCache = new WeakMap<CompiledLayoutGeometry, Map<string, readonly ChartDomain[]>>();

function wallDomains(geometry: CompiledLayoutGeometry): {
	domains: ChartDomain[];
	walls: number;
	refused: number;
} {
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
					world.push(
						corners.map(([x, y, z]) => [x, y, z]) as unknown as ChartDomain['world'][number],
					);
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
				geometry: new BoxGeometry(
					entity.dimensions.width,
					entity.dimensions.height,
					entity.dimensions.depth,
				),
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
		const normal = geometry.getAttribute('normal');
		const normalMatrix = new Matrix3().getNormalMatrix(matrix);
		const index = geometry.getIndex();
		const triangleCount = index === null ? position.count / 3 : index.count / 3;
		const vertexOf = (triangle: number, k: number): number =>
			index === null ? triangle * 3 + k : index.getX(triangle * 3 + k);
		const corner = (triangle: number, k: number): Vec3 => {
			const vertex = vertexOf(triangle, k);
			const local = new Vector3(
				position.getX(vertex) * scale[0],
				position.getY(vertex) * scale[1],
				position.getZ(vertex) * scale[2],
			).applyMatrix4(matrix);
			return [local.x, local.y, local.z];
		};
		const cornerNormal = (triangle: number, k: number): Vec3 => {
			if (normal === undefined) return [0, 0, 0];
			const vertex = vertexOf(triangle, k);
			const transformed = new Vector3(
				normal.getX(vertex),
				normal.getY(vertex),
				normal.getZ(vertex),
			).applyMatrix3(normalMatrix);
			const length = transformed.length();
			return length > 1e-12
				? [transformed.x / length, transformed.y / length, transformed.z / length]
				: [0, 0, 0];
		};
		for (let triangle = 0; triangle < triangleCount; triangle += 1) {
			const roleKey = `primitive/${entity.id}/t${triangle}`;
			const cornerNormals =
				normal === undefined
					? undefined
					: ([
							cornerNormal(triangle, 0),
							cornerNormal(triangle, 1),
							cornerNormal(triangle, 2),
						] as const);
			const domain = triangleLocalDomain(
				roleKey,
				[corner(triangle, 0), corner(triangle, 1), corner(triangle, 2)],
				cornerNormals,
			);
			if (domain !== null) domains.push(domain);
		}
		geometry.dispose();
	}
	return { domains, primitives };
}

export function createStyleSurfaceSource(input: {
	readonly geometry: CompiledLayoutGeometry;
	readonly scene: RuntimeScene | null;
	readonly imports?: readonly ImportStyleOccurrence[];
}): StyleSurfaceSource {
	// The optional `illumination` option is supplied per layout call, never stored.
	const walls = wallDomains(input.geometry);
	const roomDomains = roomStyleDomains(input.geometry);
	const primitives = primitiveStyleDomains(input.scene);
	const imports = input.imports ?? [];
	const importDomains = imports.flatMap((occurrence) => importStyleDomains(occurrence));
	const domains = [...walls.domains, ...roomDomains, ...primitives.domains, ...importDomains];
	const stats: StyleSurfaceStats = {
		walls: walls.walls,
		wallSides: walls.domains.length,
		rooms: input.geometry.rooms?.length ?? 0,
		roomFaces: roomDomains.length,
		primitives: primitives.primitives,
		imports: imports.length,
		importDomains: importDomains.length,
		domains: domains.length,
		refused: walls.refused,
	};
	const cache = new Map<string, StyleLayout>();
	let disposed = false;
	return {
		layout(recipe, options = {}) {
			if (disposed) throw new Error('the style surface source has been disposed');
			// The illumination field is optical state, not recipe state: the cache key
			// names both, so a relight cannot reuse a layout built under other light.
			const { illumination = null, ...markOptions } = options as ChartMarkOptions & {
				readonly illumination?: IlluminationField | null;
			};
			const fieldIdentity = illumination === null ? null : illuminationFieldIdentity(illumination);
			const lightAt =
				options.lightAt ??
				(illumination === null
					? undefined
					: (position: Vec3, normal: Vec3) =>
							sampleStyleIllumination(illumination, position, normal, recipe.bounce));
			const effectiveLightIdentity = fieldIdentity ?? markOptions.lightIdentity ?? null;
			const lightKey =
				fieldIdentity !== null
					? `field:${fieldIdentity}`
					: lightAt !== undefined
						? `caller:${effectiveLightIdentity ?? 'anonymous'}`
						: 'no-field';
			// Key the cache by the published field identity (stable inputs plus
			// generation), not just the input key: a coarse-to-fine publication with
			// unchanged inputs still carries new illumination and must rebuild marks.
			// Layout-affecting options and caller light identity are part of the key too.
			const optionKey = [
				markOptions.levels ?? '',
				markOptions.maxMarks ?? '',
				markOptions.maxSegments ?? '',
				markOptions.maxCells ?? '',
			].join(',');
			const key = `${styleIdentity(recipe)}|${lightKey}|${optionKey}`;
			const hit = cache.get(key);
			if (hit !== undefined) return hit;
			const layout = chartStyleLayout(domains, recipe, {
				...markOptions,
				...(lightAt === undefined ? {} : { lightAt }),
				...(effectiveLightIdentity === null ? {} : { lightIdentity: effectiveLightIdentity }),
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

import { registerPhysicalProjection } from '../delta/snapshots';
import type {
	CompiledLayoutGeometry,
	CompiledLayoutGeometryResult,
	CompiledQueryPolygon,
} from '../types';
import { evaluateSurfaceStage, roomsWithSurfaces, type SurfaceStage } from './stage';
import type { PhysicalSurface } from './types';

const rawByPublished = new WeakMap<CompiledLayoutGeometry, CompiledLayoutGeometry>();

export function localGeometryOf(geometry: CompiledLayoutGeometry): CompiledLayoutGeometry {
	return rawByPublished.get(geometry) ?? geometry;
}

function publishedPolygons(
	geometry: CompiledLayoutGeometry,
	stage: SurfaceStage,
): CompiledQueryPolygon[] {
	const floors = new Map<string, PhysicalSurface['pieces'][number]['ring'][]>();
	for (const surface of stage.surfaces) {
		if (surface.ref.kind !== 'room-floor') continue;
		const id = surface.ref.roomId;
		const rings = floors.get(id) ?? [];
		rings.push(...surface.pieces.map(({ ring }) => ring));
		floors.set(id, rings);
	}
	const roomElevations = new Map(
		geometry.rooms.map(({ roomId, floorElevation }) => [roomId, floorElevation]),
	);
	return geometry.queries.polygons.map((query) => {
		if (query.kind === 'room-floor')
			return {
				...query,
				rings: floors.get(query.sourceId) ?? [],
				elevation: roomElevations.get(query.sourceId)!,
			};
		if (query.kind === 'object-footprint') return query;
		const carrier = stage.regions.get(query.sourceId);
		return carrier?.material ? { ...query, rings: carrier.material.pieces } : query;
	});
}

type Projection = { readonly stage: SurfaceStage; readonly geometry: CompiledLayoutGeometry };

function publish(raw: CompiledLayoutGeometry, stage: SurfaceStage): CompiledLayoutGeometry {
	const regions = raw.regions.map((region) => stage.regions.get(region.regionId) ?? region);
	const rooms = roomsWithSurfaces(raw.rooms, stage);
	let polygons: CompiledQueryPolygon[] | undefined;
	const queries: CompiledLayoutGeometry['queries'] = {
		get points() {
			return raw.queries.points;
		},
		get spans() {
			return raw.queries.spans;
		},
		get polygons() {
			return (polygons ??= publishedPolygons(raw, stage));
		},
		get aabbs() {
			return raw.queries.aabbs;
		},
	};
	const geometry: CompiledLayoutGeometry = {
		regions,
		rooms,
		floors: raw.floors,
		objects: raw.objects,
		queries,
		bounds: raw.bounds,
		get walls() {
			return raw.walls;
		},
		get junctions() {
			return raw.junctions;
		},
		surfaces: stage.surfaces,
		surfaceRevision: stage.revision,
	};
	rawByPublished.set(geometry, raw);
	registerPhysicalProjection(
		raw,
		geometry,
		() => (polygons ??= publishedPolygons(raw, stage)),
		(sealed) => {
			polygons = sealed;
		},
	);
	return geometry;
}

export type PhysicalCompileRetention = {
	publish(result: CompiledLayoutGeometryResult): CompiledLayoutGeometryResult;
	reset(): void;
};

export function createPhysicalCompileRetention(): PhysicalCompileRetention {
	let previous: Projection | undefined;
	let lastRaw: CompiledLayoutGeometry | undefined;
	return {
		publish(result) {
			const raw = result.geometry;
			const prior = lastRaw === raw ? previous : undefined;
			const projection = prior ?? projectionOf(raw, previous?.stage);
			previous = projection;
			lastRaw = raw;
			return withPhysicalResult(result, projection);
		},
		reset() {
			previous = undefined;
			lastRaw = undefined;
		},
	};
}

const passiveProjections = new WeakMap<CompiledLayoutGeometry, Projection>();
function projectionOf(raw: CompiledLayoutGeometry, previous?: SurfaceStage): Projection {
	const staged = evaluateSurfaceStage(raw, previous);
	return { stage: staged, geometry: publish(raw, staged) };
}

function withPhysicalResult(result: CompiledLayoutGeometryResult, { stage, geometry }: Projection) {
	return {
		geometry,
		get issues() {
			return stage.issues.length ? [...result.issues, ...stage.issues] : result.issues;
		},
	};
}

/** The common bare compile and post-merge publication seam. */
export function publishPhysicalLayout(
	result: CompiledLayoutGeometryResult,
): CompiledLayoutGeometryResult {
	if (result.geometry.surfaces !== undefined) return result;
	let projection = passiveProjections.get(result.geometry);
	if (!projection) {
		projection = projectionOf(result.geometry);
		passiveProjections.set(result.geometry, projection);
	}
	return withPhysicalResult(result, projection);
}

const physicalByReuse = new WeakMap<object, PhysicalCompileRetention>();

export function retainPhysicalLayout(
	result: CompiledLayoutGeometryResult,
	reuse?: object,
): CompiledLayoutGeometryResult {
	if (!reuse) return publishPhysicalLayout(result);
	let physical = physicalByReuse.get(reuse);
	if (!physical) physicalByReuse.set(reuse, (physical = createPhysicalCompileRetention()));
	return physical.publish(result);
}

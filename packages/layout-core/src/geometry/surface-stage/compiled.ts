import { registerPhysicalProjection } from '../delta/snapshots';
import type {
	CompiledLayoutGeometry,
	CompiledLayoutGeometryResult,
	CompiledQueryPolygon,
} from '../types';
import { evaluateSurfaceStage, roomsWithSurfaces, type SurfaceStage } from './stage';
import type { PhysicalSurface, SurfaceVoid } from './types';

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

type Projection = {
	readonly stage: SurfaceStage;
	readonly geometry: CompiledLayoutGeometry;
	/** The compiled voids this projection evaluated, by identity. */
	readonly voids: readonly SurfaceVoid[];
};

/** Inputs are memoised per record, so identity is the complete equality. */
function sameVoids(
	left: readonly SurfaceVoid[] | undefined,
	right: readonly SurfaceVoid[],
): boolean {
	return (
		left !== undefined &&
		left.length === right.length &&
		left.every((voidRecord, index) => voidRecord === right[index])
	);
}

/** Built on first read; frozen then when the snapshot is already sealed. */
function lazySealed<T>(build: () => T) {
	let value: T | undefined;
	let freeze: ((records: unknown) => void) | undefined;
	return {
		get(): T {
			if (value !== undefined) return value;
			value = build();
			freeze?.(value);
			return value;
		},
		seal(freezer: (records: unknown) => void) {
			freeze = freezer;
			if (value !== undefined) freezer(value);
		},
	};
}

/** Keep the prior array when every record is the retained one. */
function sameRecords<T>(next: T[], prior: readonly T[] | undefined): T[] {
	return prior && prior.length === next.length && next.every((value, i) => value === prior[i])
		? (prior as T[])
		: next;
}

function publish(
	raw: CompiledLayoutGeometry,
	stage: SurfaceStage,
	prior?: CompiledLayoutGeometry,
): CompiledLayoutGeometry {
	const regions = sameRecords(
		raw.regions.map((region) => stage.regions.get(region.regionId) ?? region),
		prior?.regions,
	);
	// Rooms stay lazy: a Wall edit must not materialize every retained Room slot.
	const rooms = lazySealed(() => sameRecords(roomsWithSurfaces(raw.rooms, stage), prior?.rooms));
	const polygons = lazySealed(() => publishedPolygons(raw, stage));
	const queries: CompiledLayoutGeometry['queries'] = {
		get points() {
			return raw.queries.points;
		},
		get spans() {
			return raw.queries.spans;
		},
		get polygons() {
			return polygons.get();
		},
		get aabbs() {
			return raw.queries.aabbs;
		},
	};
	// Keep the compiler's key order so serialized G0 output stays byte-identical.
	const geometry: CompiledLayoutGeometry = {
		regions,
		floors: raw.floors,
		get rooms() {
			return rooms.get();
		},
		get walls() {
			return raw.walls;
		},
		objects: raw.objects,
		queries,
		bounds: raw.bounds,
		get junctions() {
			return raw.junctions;
		},
		surfaces: stage.surfaces,
		surfaceRevision: stage.revision,
	};
	rawByPublished.set(geometry, raw);
	registerPhysicalProjection(raw, geometry, (freeze) => {
		rooms.seal(freeze);
		polygons.seal(freeze);
	});
	return geometry;
}

export type PhysicalCompileRetention = {
	/**
	 * Publish one compiled document's physical projection. `voids` are the
	 * document's compiled openings; the retention keeps them because a void edit
	 * can leave the raw geometry array identical while changing the stage.
	 */
	publish(
		result: CompiledLayoutGeometryResult,
		voids?: readonly SurfaceVoid[],
	): CompiledLayoutGeometryResult;
	reset(): void;
};

export function createPhysicalCompileRetention(): PhysicalCompileRetention {
	let previous: Projection | undefined;
	let lastRaw: CompiledLayoutGeometry | undefined;
	return {
		publish(result, voids = []) {
			const raw = result.geometry;
			const prior = lastRaw === raw && sameVoids(previous?.voids, voids) ? previous : undefined;
			const projection = prior ?? projectionOf(raw, previous, voids);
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
function projectionOf(
	raw: CompiledLayoutGeometry,
	previous: Projection | undefined,
	voids: readonly SurfaceVoid[],
): Projection {
	const passive = passiveProjections.get(raw);
	if (passive && sameVoids(passive.voids, voids)) return passive;
	const staged = evaluateSurfaceStage(raw, previous?.stage, voids);
	const projection = { stage: staged, geometry: publish(raw, staged, previous?.geometry), voids };
	// A bare read of the same raw record publishes the session's geometry by
	// identity. Only the void-free projection is a safe passive record: a
	// document store owns the void-bearing one.
	if (voids.length === 0) passiveProjections.set(raw, projection);
	return projection;
}

function withPhysicalResult(result: CompiledLayoutGeometryResult, { geometry }: Projection) {
	return { geometry, issues: result.issues };
}

/** The common bare compile and post-merge publication seam. */
export function publishPhysicalLayout(
	result: CompiledLayoutGeometryResult,
	voids: readonly SurfaceVoid[] = [],
): CompiledLayoutGeometryResult {
	if (result.geometry.surfaces !== undefined) return result;
	return withPhysicalResult(result, projectionOf(result.geometry, undefined, voids));
}

const physicalByReuse = new WeakMap<object, PhysicalCompileRetention>();

export function retainPhysicalLayout(
	result: CompiledLayoutGeometryResult,
	reuse?: object,
	voids: readonly SurfaceVoid[] = [],
): CompiledLayoutGeometryResult {
	if (!reuse) return publishPhysicalLayout(result, voids);
	let physical = physicalByReuse.get(reuse);
	if (!physical) physicalByReuse.set(reuse, (physical = createPhysicalCompileRetention()));
	return physical.publish(result, voids);
}

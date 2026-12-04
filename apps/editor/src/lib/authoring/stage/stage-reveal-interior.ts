/**
 * `Reveal interior` (§6.5, J13): whether a Level above overlaps the working
 * Level's footprint, and the next storey's slab undersides the Plan cut clamps to.
 *
 * Both are geometric facts over the accepted compiled geometry, never inferred
 * visibility: a Level above that stands beside the working Level offers nothing
 * to reveal, however many Levels exist. Nothing here is hidden automatically;
 * the offer arms the existing Slice Level cut at the Plan cut (§6.4).
 */
import {
	LAYOUT_GEOMETRY_EPSILON,
	ringOverlapArea,
	type CompiledLayoutGeometry,
	type LayoutBounds2,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';

type LevelGeometry = Pick<CompiledLayoutGeometry, 'walls' | 'rooms' | 'regions'>;
type LevelDatum = { readonly id: string; readonly elevationMeters: number };

/** Positive area, as the carry qualifier and the stage read it. */
const POSITIVE_AREA = LAYOUT_GEOMETRY_EPSILON * LAYOUT_GEOMETRY_EPSILON;
const SAME_DATUM_METERS = 1e-3;

function rectangle(bounds: LayoutBounds2): LayoutVec2[] {
	return [
		[bounds.min[0], bounds.min[1]],
		[bounds.max[0], bounds.min[1]],
		[bounds.max[0], bounds.max[1]],
		[bounds.min[0], bounds.max[1]],
	];
}

/** One Wall's plan body as quads along its centreline samples. */
function wallRings(wall: LevelGeometry['walls'][number]): LayoutVec2[][] {
	const half = wall.thickness / 2;
	const rings: LayoutVec2[][] = [];
	for (let index = 0; index + 1 < wall.samples.length; index += 1) {
		const [ax, az] = wall.samples[index]!.point;
		const [bx, bz] = wall.samples[index + 1]!.point;
		const length = Math.hypot(bx - ax, bz - az);
		if (length === 0) continue;
		const nx = (-(bz - az) / length) * half;
		const nz = ((bx - ax) / length) * half;
		rings.push([
			[ax + nx, az + nz],
			[bx + nx, bz + nz],
			[bx - nx, bz - nz],
			[ax - nx, az - nz],
		]);
	}
	return rings.length > 0 ? rings : [rectangle(wall.bounds2)];
}

/**
 * The X/Z rings a Level's compiled architecture occupies: Room floors, Region
 * footprints and Wall bodies. A Room without compiled floor rings stands in by
 * its plan bounds, which only ever widens the footprint.
 */
export function levelFootprintRings(geometry: LevelGeometry, levelId: string): LayoutVec2[][] {
	const rings: LayoutVec2[][] = [];
	for (const room of geometry.rooms) {
		if (room.floorId !== levelId) continue;
		if (room.floorRings !== undefined && room.floorRings.length > 0) {
			rings.push(...room.floorRings.filter((ring) => ring.length >= 3));
		} else {
			rings.push(rectangle(room.bounds2));
		}
	}
	for (const region of geometry.regions) {
		if (region.floorId === levelId && region.footprint.length >= 3) rings.push(region.footprint);
	}
	for (const wall of geometry.walls) {
		if (wall.floorId === levelId) rings.push(...wallRings(wall));
	}
	return rings;
}

function boundsOf(rings: readonly LayoutVec2[][]): LayoutBounds2 | null {
	let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
	for (const ring of rings) {
		for (const [x, z] of ring) {
			x0 = Math.min(x0, x);
			z0 = Math.min(z0, z);
			x1 = Math.max(x1, x);
			z1 = Math.max(z1, z);
		}
	}
	return x0 <= x1 && z0 <= z1 ? { min: [x0, z0], max: [x1, z1] } : null;
}

function boundsMeet(a: LayoutBounds2, b: LayoutBounds2): boolean {
	return a.min[0] < b.max[0] && b.min[0] < a.max[0] && a.min[1] < b.max[1] && b.min[1] < a.max[1];
}

/**
 * §6.5: `Reveal interior` is offered when any Level above the working Level
 * overlaps its footprint with positive area. An empty working Level has no
 * interior to reveal, and a Level above that only borders it does not cover it.
 */
export function levelInteriorCovered(input: {
	readonly geometry: LevelGeometry;
	readonly levels: readonly LevelDatum[];
	readonly levelId: string;
}): boolean {
	const working = input.levels.find((level) => level.id === input.levelId);
	if (working === undefined) return false;
	const own = levelFootprintRings(input.geometry, working.id);
	const ownBounds = boundsOf(own);
	if (ownBounds === null) return false;
	for (const level of input.levels) {
		if (level.elevationMeters <= working.elevationMeters + SAME_DATUM_METERS) continue;
		const above = levelFootprintRings(input.geometry, level.id);
		const aboveBounds = boundsOf(above);
		// The bounds test only nominates; the exact ring overlap decides.
		if (aboveBounds === null || !boundsMeet(ownBounds, aboveBounds)) continue;
		for (const ring of above) {
			for (const mine of own) {
				if (ringOverlapArea(ring, mine) > POSITIVE_AREA) return true;
			}
		}
	}
	return false;
}

/**
 * The undersides of the next storey's slabs above a horizon: flat floor
 * Regions owned by the first Level above it whose top sits at that Level's
 * datum (§6.4's `B`). A mezzanine or a sloped carrier is not a storey slab.
 */
export function nextStoreySlabUndersides(input: {
	readonly geometry: Pick<CompiledLayoutGeometry, 'regions'>;
	readonly levels: readonly LevelDatum[];
	readonly horizonMeters: number;
}): readonly number[] {
	const next = [...input.levels]
		.sort((a, b) => a.elevationMeters - b.elevationMeters)
		.find((level) => level.elevationMeters > input.horizonMeters + 1e-9);
	if (next === undefined) return [];
	return input.geometry.regions
		.filter(
			(region) =>
				region.floorId === next.id &&
				region.role === 'floor' &&
				(region.form === undefined || region.form.kind === 'flat') &&
				Math.abs(region.topY - next.elevationMeters) <= SAME_DATUM_METERS &&
				region.bottomY < region.topY,
		)
		.map((region) => region.bottomY);
}

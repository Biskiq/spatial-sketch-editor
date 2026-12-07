/**
 * A closed 8 × 6 × 3 m room compiled by the production Layout compiler. The
 * probe never authors renderer-side truth: the same Rooma box LF3 selects in a
 * project comes from this compiled geometry.
 */
import { compileWallFirstLayoutGeometry, type CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import { captureFor } from '../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import { qualifiedLocalRooms } from '$lib/render/reflection/local-reflection-geometry';

export type QualificationFixture = {
	readonly geometry: CompiledLayoutGeometry;
	readonly roomId: string;
};

export function createQualificationFixture(): QualificationFixture {
	const baseline = createEmptyWallFirstLayoutDocument();
	const walls = planWallChain({
		baseline,
		points: [[0, 0], [8, 0], [8, 6], [0, 6]],
		close: true,
		height: 3,
		thickness: 0.2,
		capture: captureFor('lf3-qualification-room'),
		levelId: baseline.levels[0]!.id,
	});
	if (walls.kind !== 'success') throw new Error('qualification Room refused');
	const compiled = compileWallFirstLayoutGeometry(walls.document);
	if (compiled.issues.length > 0) throw new Error('qualification Layout refused');
	const [room] = qualifiedLocalRooms(compiled.geometry);
	if (room === undefined) throw new Error('qualification Room is not a qualified local box');
	return { geometry: compiled.geometry, roomId: room.roomId };
}

/** A second qualified Room in the same compiled world, for selection bounds. */
export function withSecondRoom(geometry: CompiledLayoutGeometry): CompiledLayoutGeometry {
	const room = geometry.rooms[0]!;
	const shift = 20;
	const moved = <T>(point: T): T => point;
	void moved;
	return {
		...geometry,
		rooms: [
			room,
			{
				...room,
				roomId: `${room.roomId}-east`,
				floorPolygon: room.floorPolygon.map(([x, z]) => [x + shift, z]) as never,
				ceilingPolygon: room.ceilingPolygon.map(([x, z]) => [x + shift, z]) as never,
				bounds2: {
					min: [room.bounds2.min[0] + shift, room.bounds2.min[1]],
					max: [room.bounds2.max[0] + shift, room.bounds2.max[1]],
				},
			},
		],
	};
}

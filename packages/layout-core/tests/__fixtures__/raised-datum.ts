/**
 * The ML0 raised-datum witness: one single-level Layout whose Floor datum is
 * moved away from the origin.
 *
 * A single-level project at 3.5 m separates floor-local compiled values from
 * world values exactly as a second storey does (T1 X0, T2 C1). Every ML0
 * consumer is proved at 0, +3.5 and −2.75 against this one document, so a
 * missing or doubled datum is a visible failure rather than an accident of the
 * origin.
 *
 * The shape is the canonical wall-first rectangle the kernel suites use — a 4 × 3
 * Room with four boundary Walls, one 0.9 m door and one floor Region inset from
 * the outline — so the witness never invents a second way to build a valid
 * document.
 */
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	WALL_AUTHORING_DEFAULT_HEIGHT,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';

/** The Level datum the raised-datum witnesses use, in world metres. */
export const RAISED_DATUM_METERS = 3.5;

/** A negative datum, so a sign error cannot hide behind a positive offset. */
export const LOWERED_DATUM_METERS = -2.75;

/** The three datums every ML0 differential runs at. */
export const SUBJECT_BASE_ELEVATIONS = [0, RAISED_DATUM_METERS, LOWERED_DATUM_METERS] as const;

export const RAISED_DATUM_FLOOR_ID = 'floor';
export const RAISED_DATUM_ROOM_ID = 'room-a';

/**
 * The witness Layout at one Level datum.
 *
 * Everything authored here is floor-relative, so moving `floor.elevation` moves
 * the whole storey and changes no authored value.
 */
export function raisedDatumLayout(
	elevation: number = RAISED_DATUM_METERS,
): LayoutDocumentWallFirst {
	const corners: Array<[string, number, number]> = [
		['j1', 0, 0],
		['j2', 4, 0],
		['j3', 4, 3],
		['j4', 0, 3],
	];
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [{ id: RAISED_DATUM_FLOOR_ID, name: 'Ground', elevation }],
		junctions: corners.map(([id, x, z]) => ({ id, point: [x, z] as LayoutVec2 })),
		walls: (
			[
				['w1', 'j1', 'j2'],
				['w2', 'j2', 'j3'],
				['w3', 'j3', 'j4'],
				['w4', 'j4', 'j1'],
			] as const
		).map(([id, startJunctionId, endJunctionId]) => ({
			id,
			levelId: 'floor',
			startJunctionId,
			endJunctionId,
			thickness: 0.2,
			height: WALL_AUTHORING_DEFAULT_HEIGHT,
			top: { kind: 'level' } as const,
			centerline: { kind: 'line' } as const,
		})),
		rooms: [
			{
				id: RAISED_DATUM_ROOM_ID,
				name: 'Room A',
				boundary: [
					{ wallId: 'w1', direction: 'forward' as const },
					{ wallId: 'w2', direction: 'forward' as const },
					{ wallId: 'w3', direction: 'forward' as const },
					{ wallId: 'w4', direction: 'forward' as const },
				],
				virtualEdges: [],
				overhead: 'closed' as const,
			},
		],
		openings: [
			{
				id: 'door-1',
				wallId: 'w1',
				kind: 'door' as const,
				offset: 1,
				width: 0.9,
				height: 2.1,
				sillHeight: 0,
				profile: 'rectangular' as const,
			},
		],
		objects: [],
		voids: [],
		regions: [
			{
				id: 'terrace',
				levelId: 'floor',
				role: 'floor' as const,
				footprint: {
					kind: 'polygon' as const,
					points: [
						[0.5, 0.5],
						[2.5, 0.5],
						[2.5, 2.5],
						[0.5, 2.5],
					] as LayoutVec2[],
				},
				elevation: 0.2,
				thickness: 0.1,
				form: { kind: 'flat' as const },
				intendedGaps: [],
			},
		],
	};
}

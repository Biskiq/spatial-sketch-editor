import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { findSpaceCreationOutline, planCreateOpenSpace } from '@portfolio/layout-core/room';
import {
	createEmptyWallFirstLayoutDocument,
	planWallChain,
	type LayoutDocument,
	type LayoutRegion,
} from '@portfolio/layout-core/wall';
import { captureFor } from './layout-id-capture';

export const box = (x0: number, z0: number, x1: number, z1: number): LayoutVec2[] => [
	[x0, z0],
	[x1, z0],
	[x1, z1],
	[x0, z1],
];

function wallChain(
	baseline: LayoutDocument,
	levelId: string,
	id: string,
	points: LayoutVec2[],
	height: number,
	close: boolean,
	endpointHostSnaps?: { pointIndex: number; wallId: string }[],
) {
	const plan = planWallChain({
		baseline,
		levelId,
		points,
		height,
		close,
		capture: captureFor(id),
		endpointHostSnaps,
	});
	if (plan.kind !== 'success') throw new Error(plan.rejection.message);
	return plan.document;
}

export function storey(
	levelId: string,
	datum: number,
	height: number,
	depth = 4,
	divisions = false,
) {
	let doc = {
		...createEmptyWallFirstLayoutDocument(),
		levels: [{ id: levelId, name: levelId, elevation: datum }],
	};
	doc = wallChain(doc, levelId, levelId + '-outline', box(0, 0, 12, depth), height, true);
	if (divisions) {
		for (const x of [4, 8]) {
			const host = (z: number) =>
				doc.walls.find((wall) => {
					const a = doc.junctions.find(({ id }) => id === wall.startJunctionId)!.point;
					const b = doc.junctions.find(({ id }) => id === wall.endJunctionId)!.point;
					return a[1] === z && b[1] === z && Math.min(a[0], b[0]) < x && Math.max(a[0], b[0]) > x;
				})!.id;
			doc = wallChain(
				doc,
				levelId,
				levelId + '-divider-' + x,
				[
					[x, 0],
					[x, depth],
				],
				height,
				false,
				[
					{ pointIndex: 0, wallId: host(0) },
					{ pointIndex: 1, wallId: host(depth) },
				],
			);
		}
	}
	return doc;
}

export function stackStoreys(lower: LayoutDocument, upper: LayoutDocument): LayoutDocument {
	return {
		...lower,
		levels: [...lower.levels, ...upper.levels],
		junctions: [...lower.junctions, ...upper.junctions],
		walls: [...lower.walls, ...upper.walls],
		rooms: [...lower.rooms, ...upper.rooms],
		regions: [...lower.regions, ...upper.regions],
	};
}

export function slab(
	id: string,
	levelId: string,
	role: LayoutRegion['role'],
	elevation: number,
	points: LayoutVec2[],
	thickness = 0.25,
): LayoutRegion {
	return {
		id,
		levelId,
		role,
		elevation,
		thickness,
		footprint: { kind: 'polygon', points },
		form: { kind: 'flat' },
		intendedGaps: [],
	};
}

export function nestedHall() {
	const hall = storey('floor', 0, 3, 8);
	const boothWalls = wallChain(
		hall,
		'floor',
		'claim-booth-walls',
		[
			[2, 5],
			[2, 2],
			[5, 2],
			[5, 5],
		],
		3,
		false,
	);
	const outline = findSpaceCreationOutline(boothWalls, 'floor', [3, 3]);
	if (outline.kind !== 'outline') throw new Error(JSON.stringify(outline));
	const booth = planCreateOpenSpace({
		baseline: boothWalls,
		levelId: 'floor',
		capture: captureFor('claim-booth'),
		cycle: outline.cycle,
	});
	if (booth.kind !== 'planned') throw new Error(JSON.stringify(booth));
	return {
		doc: booth.document,
		hall,
		boothId: booth.roomId,
		hallId: hall.rooms[0]!.id,
		carrier: slab('nested-slab', 'floor', 'floor', 0, box(-0.1, -0.1, 12.1, 8.1)),
	};
}

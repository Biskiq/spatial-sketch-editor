/** Package-local physical-surface Layout fixtures for project-model suites. */
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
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

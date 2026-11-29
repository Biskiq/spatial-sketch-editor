/** DISPOSABLE fixtures shared by the round-2 multilevel experiments. */
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { planWallChain, type LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import { freshCapture } from '../__fixtures__/layout-id-capture';
import { project2, rectRing, splice2, type Ml2Document } from './ml2-harness';

export const ok = <T extends { kind: string }>(plan: T) => {
	if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
	return (plan as unknown as { document: LayoutDocumentWallFirst }).document;
};
export const draw = (view: LayoutDocumentWallFirst, points: LayoutVec2[], height: number, close = false, host?: { pointIndex: number; wallId: string }[]) =>
	ok(planWallChain({ baseline: view, points, close, capture: freshCapture(), levelId: view.floor.id, height, ...(host ? { endpointHostSnaps: host } : {}) }));

export const SLAB_T = 0.25;
export const UPPER = 4.0;

/** Ground: one 12 x 4 Room with `groundHeight` Walls. Upper at 4 m: three Rooms on one slab. */
export function stack(groundHeight: number): Ml2Document {
	let doc: Ml2Document = {
		levels: [
			{ id: 'ground', name: 'Ground', elevation: 0 },
			{ id: 'upper', name: 'Upper', elevation: UPPER },
		],
		junctions: [],
		walls: [],
		rooms: [],
		openings: [],
		regions: [],
	};
	const box: LayoutVec2[] = [[0, 0], [12, 0], [12, 4], [0, 4]];
	doc = splice2(doc, 'ground', draw(project2(doc, 'ground'), box, groundHeight, true));
	let upper = draw(project2(doc, 'upper'), box, 3, true);
	const south = (u: LayoutDocumentWallFirst, x: number) =>
		u.walls.find((wall) => {
			const a = u.junctions.find((j) => j.id === wall.startJunctionId)!.point;
			const b = u.junctions.find((j) => j.id === wall.endJunctionId)!.point;
			return a[1] === 0 && b[1] === 0 && Math.min(a[0], b[0]) < x && x < Math.max(a[0], b[0]);
		})!.id;
	const north = (u: LayoutDocumentWallFirst, x: number) =>
		u.walls.find((wall) => {
			const a = u.junctions.find((j) => j.id === wall.startJunctionId)!.point;
			const b = u.junctions.find((j) => j.id === wall.endJunctionId)!.point;
			return a[1] === 4 && b[1] === 4 && Math.min(a[0], b[0]) < x && x < Math.max(a[0], b[0]);
		})!.id;
	for (const x of [4, 8])
		upper = draw(upper, [[x, 0], [x, 4]], 3, false, [
			{ pointIndex: 0, wallId: south(upper, x) },
			{ pointIndex: 1, wallId: north(upper, x) },
		]);
	doc = splice2(doc, 'upper', upper);
	doc.regions.push({
		id: 'slab',
		levelId: 'upper',
		role: 'floor',
		footprint: { kind: 'polygon', points: rectRing(-0.1, -0.1, 12.1, 4.1) as LayoutVec2[] },
		elevation: 0,
		thickness: SLAB_T,
		form: { kind: 'flat' },
		intendedGaps: [],
		name: 'Gallery slab',
	});
	return doc;
}


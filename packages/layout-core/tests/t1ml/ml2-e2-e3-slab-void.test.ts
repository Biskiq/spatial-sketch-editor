/**
 * DISPOSABLE — E2 shared physical slab and semantic surfaces; E3 vertical voids.
 * Real planners, compiler, support queries and Section. The exposed-surface
 * stage and the planar material kernel are simulated (ml2-harness.ts).
 */
import { describe, expect, it } from 'vitest';
import type { CompiledLayoutGeometry, LayoutVec2 } from '@portfolio/layout-core/geometry';
import { planDeleteWall } from '@portfolio/layout-core/wall';
import {
	floorSupportSnapshotOf,
	overheadSupportSnapshotOf,
	queryFloorSupports,
	queryOverheadSupports,
} from '@portfolio/layout-core/room';
import { evaluateLayoutSection } from '@portfolio/layout-core/world';
import { freshCapture } from '../__fixtures__/layout-id-capture';
import { blocking, sha } from './ml-harness';
import {
	carriersOf,
	circleRing,
	compile2,
	containsPoint,
	exposedLength,
	exposedSurfaces,
	exposedTags,
	floorSupportsAt,
	overheadAt,
	piecesArea,
	piecesOf,
	project2,
	rectRing,
	ringArea,
	roomsOf,
	splice2,
	type Ml2Document,
	type Piece,
	type VoidFacts,
} from './ml2-harness';

import { SLAB_T, UPPER, draw, ok, stack } from './ml2-fixtures';

const surfacesOf = (doc: Ml2Document, voids: VoidFacts[] = []) => {
	const merged = compile2(doc);
	expect(blocking(merged.issues)).toEqual([]);
	return { merged: merged.geometry, ...exposedSurfaces({ rooms: roomsOf(merged.geometry), carriers: carriersOf(merged.geometry), voids }) };
};
const areaOf = (surfaces: { ref: string; pieces: Piece[] }[], ref: string) =>
	Number(surfaces.filter((s) => s.ref === ref).reduce((sum, s) => sum + piecesArea(s.pieces), 0).toFixed(9));
const SLAB_AREA = 12.2 * 4.2;

describe('E2 — one physical slab, three upper Rooms with their own floors, the Ground ceiling below', () => {
	const doc = stack(UPPER - SLAB_T);
	const { merged, material, surfaces } = surfacesOf(doc);
	const upperRooms = roomsOf(merged).filter((room) => room.floorY === UPPER);
	const groundRoom = roomsOf(merged).find((room) => room.floorY === 0)!;

	it('the slab stays one carrier; each upper Room floor and the Ground lid are partitions of its faces', () => {
		expect(merged.regions.map((region) => region.regionId)).toEqual(['slab']);
		expect(upperRooms.length).toBe(3);
		expect(Number(piecesArea(material.get('slab')!).toFixed(9))).toBe(Number(SLAB_AREA.toFixed(9)));
		for (const room of upperRooms) {
			// One surface per Room floor: the generated membrane is suppressed, the slab top claims it.
			expect(surfaces.filter((s) => s.ref === `room-floor:${room.id}`).length).toBe(1);
			expect(surfaces.find((s) => s.ref === `room-floor:${room.id}`)!.y).toBe(UPPER);
			expect(areaOf(surfaces, `room-floor:${room.id}`)).toBe(Number(Math.abs(ringArea(room.outline)).toFixed(9)));
		}
		// The strip under the outer half of the Walls stays the slab's own top.
		expect(areaOf(surfaces, 'region-top:slab')).toBe(Number((SLAB_AREA - 48).toFixed(9)));
		// Ground lid at 3.75 is straddled: no membrane, the slab underside claims it.
		const lids = surfaces.filter((s) => s.ref === `room-lid:${groundRoom.id}`);
		expect(lids.length).toBe(1);
		expect(lids[0]!.y).toBe(UPPER - SLAB_T);
		expect(areaOf(surfaces, `room-lid:${groundRoom.id}`)).toBe(48);
	});

	it('Walls meet the slab: Ground tops at its underside, Upper bases on its top', () => {
		const ground = merged.walls.filter((wall) => wall.bounds3.min[1] === 0);
		const upper = merged.walls.filter((wall) => wall.bounds3.min[1] === UPPER);
		expect(ground.every((wall) => wall.bounds3.max[1] === UPPER - SLAB_T)).toBe(true);
		expect(upper.length).toBeGreaterThan(0);
	});

	it('today the real support query already merges a coincident Room floor and slab top into one candidate', () => {
		const result = queryFloorSupports(floorSupportSnapshotOf(merged), { generationId: 'g', x: 6, z: 2 }) as unknown as {
			candidates: { elevation: number; witnesses: { source: string }[] }[];
		};
		const top = result.candidates.find((candidate) => candidate.elevation === UPPER)!;
		expect(top.witnesses.length).toBe(2);
		// The stage gives the same single support, claimed by the Room floor.
		expect(floorSupportsAt(surfaces, [6, 2])).toEqual([
			{ y: 0, refs: [`room-floor:${groundRoom.id}`] },
			{ y: UPPER, refs: [`room-floor:${upperRooms.find((room) => containsPoint(piecesOf(room.outline, () => 'i'), [6, 2]))!.id}`] },
		]);
		expect(overheadAt(surfaces, [6, 2], 1)).toEqual({ y: UPPER - SLAB_T, ref: `room-lid:${groundRoom.id}` });
	});

	it('deleting an upper divider merges Rooms; the slab and its own faces are untouched', () => {
		const upperView = project2(doc, 'upper');
		const divider = upperView.walls.find((wall) => {
			const a = upperView.junctions.find((j) => j.id === wall.startJunctionId)!.point;
			const b = upperView.junctions.find((j) => j.id === wall.endJunctionId)!.point;
			return a[0] === 8 && b[0] === 8;
		})!;
		const plan = planDeleteWall(upperView, divider.id, freshCapture(), 'upper');
		const next = splice2(doc, 'upper', ok(plan));
		const after = surfacesOf(next);
		expect(sha(after.material.get('slab'))).toBe(sha(material.get('slab')));
		const rooms = roomsOf(after.merged).filter((room) => room.floorY === UPPER);
		expect(rooms.length).toBe(2);
		expect(rooms.map((room) => areaOf(after.surfaces, `room-floor:${room.id}`)).sort((a, b) => a - b)).toEqual([16, 32]);
		expect(areaOf(after.surfaces, 'region-top:slab')).toBe(areaOf(surfaces, 'region-top:slab'));
		const survivors = new Set(rooms.map((room) => room.id));
		const retired = upperRooms.filter((room) => !survivors.has(room.id));
		expect(retired.length).toBe(1);
		expect(after.surfaces.some((s) => s.ref === `room-floor:${retired[0]!.id}`)).toBe(false);
	});
});

describe('E2b — a mezzanine in a double-height hall needs no Level and no membrane change', () => {
	let doc: Ml2Document = { levels: [{ id: 'ground', name: 'Ground', elevation: 0 }], junctions: [], walls: [], rooms: [], openings: [], regions: [] };
	doc = splice2(doc, 'ground', draw(project2(doc, 'ground'), [[0, 0], [12, 0], [12, 8], [0, 8]], 8, true));
	doc.regions.push({
		id: 'mezz', levelId: 'ground', role: 'floor',
		footprint: { kind: 'polygon', points: rectRing(0.1, 0.1, 5, 7.9) as LayoutVec2[] },
		elevation: 2.4, thickness: 0.3, form: { kind: 'flat' }, intendedGaps: [],
	});
	const { merged, surfaces } = surfacesOf(doc);
	const hall = roomsOf(merged)[0]!;

	it('membranes stay whole; the mezzanine top and underside are its own surfaces', () => {
		expect(areaOf(surfaces, `room-floor:${hall.id}`)).toBe(96);
		expect(areaOf(surfaces, `room-lid:${hall.id}`)).toBe(96);
		expect(floorSupportsAt(surfaces, [3, 2]).map((s) => s.y)).toEqual([0, 2.4]);
		expect(overheadAt(surfaces, [3, 2], 1)).toEqual({ y: 2.1, ref: 'region-underside:mezz' });
		expect(overheadAt(surfaces, [9, 2], 1)).toEqual({ y: 8, ref: `room-lid:${hall.id}` });
		expect(overheadAt(surfaces, [3, 2], 3)).toEqual({ y: 8, ref: `room-lid:${hall.id}` });
	});

	it('today a floor Region underside is not an overhead host: a pendant under the mezzanine reads the 8 m lid', () => {
		const result = queryOverheadSupports(overheadSupportSnapshotOf(merged), { generationId: 'g', x: 3, z: 2, aboveElevation: 1 }) as unknown as {
			candidates: { elevation: number }[];
		};
		expect(result.candidates[0]!.elevation).toBe(8);
	});
});

const stairVoid = (ring = rectRing(5, 1, 7, 3)): VoidFacts => ({
	id: 'stair',
	ring,
	edgeIds: ['south', 'east', 'north', 'west'],
	cuts: ['slab'],
	membraneSpan: [2.9, UPPER + 0.1],
});

describe('E3 — an independently editable stairwell void through the slab and the lower ceiling', () => {
	// Ground Walls 3 m: its lid at 3 is NOT straddled by the slab [3.75, 4]; a plenum remains.
	const doc = stack(3);
	const base = surfacesOf(doc);
	const groundRoom = roomsOf(base.merged).find((room) => room.floorY === 0)!;
	const cut = surfacesOf(doc, [stairVoid()]);

	it('material loses exactly the void; supports and overhead agree there is nothing in the opening', () => {
		expect(Number(piecesArea(cut.material.get('slab')!).toFixed(9))).toBe(Number((SLAB_AREA - 4).toFixed(9)));
		expect(floorSupportsAt(cut.surfaces, [6, 2]).map((s) => s.y)).toEqual([0]);
		expect(floorSupportsAt(cut.surfaces, [3, 2]).map((s) => s.y)).toEqual([0, UPPER]);
		// From the Ground floor you look up through lid, slab and upper floor to the upper ceiling.
		expect(overheadAt(cut.surfaces, [6, 2], 1)!.y).toBe(UPPER + 3);
		expect(overheadAt(base.surfaces, [6, 2], 1)).toEqual({ y: 3, ref: `room-lid:${groundRoom.id}` });
		const reveal = exposedLength(cut.material.get('slab')!);
		for (const edge of ['south', 'east', 'north', 'west']) expect(reveal[`v:stair:${edge}`]).toBeCloseTo(2, 12);
	});

	it('no generated membrane reappears inside the opening, on either Level', () => {
		// Inside the void's span (2.9..4.1) nothing remains; the Ground floor and the upper ceiling at 7 do.
		for (const surface of cut.surfaces)
			if (surface.y > 2.9 && surface.y < UPPER + 0.1) expect(containsPoint(surface.pieces, [6, 2])).toBe(false);
		expect(cut.surfaces.filter((s) => containsPoint(s.pieces, [6, 2])).map((s) => s.y).sort((a, b) => a - b)).toEqual([0, UPPER + 3]);
	});

	it('moving across the slab edge makes a notch; only in-material reveal edges exist', () => {
		const notch = surfacesOf(doc, [stairVoid(rectRing(11, 1, 13, 3))]);
		const lengths = exposedLength(notch.material.get('slab')!);
		expect(Number(piecesArea(notch.material.get('slab')!).toFixed(9))).toBe(Number((SLAB_AREA - 2.2).toFixed(9)));
		expect(lengths['v:stair:west']).toBeCloseTo(2, 12);
		expect(lengths['v:stair:south']).toBeCloseTo(1.1, 12);
		expect(lengths['v:stair:north']).toBeCloseTo(1.1, 12);
		expect(lengths['v:stair:east']).toBeUndefined();
		expect(lengths['c:slab:1']).toBeCloseTo(4.2 - 2, 12);
	});

	it('a void that bisects the slab leaves two material components with one identity', () => {
		const split = surfacesOf(doc, [stairVoid(rectRing(-1, 1.9, 13, 2.1))]);
		const pieces = split.material.get('slab')!;
		expect(containsPoint(pieces, [6, 1])).toBe(true);
		expect(containsPoint(pieces, [6, 3])).toBe(true);
		expect(containsPoint(pieces, [6, 2])).toBe(false);
		expect(Number(piecesArea(pieces).toFixed(9))).toBe(Number((SLAB_AREA - 12.2 * 0.2).toFixed(9)));
	});

	it('overlapping voids subtract their union; no reveal survives inside the other void', () => {
		const second: VoidFacts = { ...stairVoid(rectRing(6, 2, 8, 4)), id: 'well' };
		const both = surfacesOf(doc, [stairVoid(), second]);
		const pieces = both.material.get('slab')!;
		expect(Number(piecesArea(pieces).toFixed(9))).toBe(Number((SLAB_AREA - 7).toFixed(9)));
		for (const piece of pieces)
			piece.ring.forEach((p, i) => {
				const q = piece.ring[(i + 1) % piece.ring.length]!;
				const mid: [number, number] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
				const tag = piece.tags[i]!;
				if (tag.startsWith('v:stair')) expect(mid[0] > 6 && mid[0] < 8 && mid[1] > 2 && mid[1] < 4).toBe(false);
				if (tag.startsWith('v:well')) expect(mid[0] > 5 && mid[0] < 7 && mid[1] > 1 && mid[1] < 3).toBe(false);
			});
	});

	it('deleting the void restores the original material exactly; output is order-independent and repeatable', () => {
		expect(sha(surfacesOf(doc, []).material.get('slab'))).toBe(sha(base.material.get('slab')));
		expect(sha(base.material.get('slab'))).toBe(sha(piecesOf(rectRing(-0.1, -0.1, 12.1, 4.1), (edge) => `c:slab:${edge}`)));
		const second: VoidFacts = { ...stairVoid(rectRing(6, 2, 8, 4)), id: 'well' };
		expect(sha(surfacesOf(doc, [second, stairVoid()]).surfaces)).toBe(sha(surfacesOf(doc, [stairVoid(), second]).surfaces));
	});

	it('explicit targets protect a bridge crossing an atrium void; spatial-all would erase it', () => {
		const withBridge: Ml2Document = {
			...doc,
			regions: [
				...doc.regions,
				{ id: 'bridge', levelId: 'ground', role: 'floor', footprint: { kind: 'polygon', points: rectRing(4, 1.6, 8, 2.4) as LayoutVec2[] }, elevation: 2.0, thickness: 0.2, form: { kind: 'flat' }, intendedGaps: [] },
			],
		};
		const atrium: VoidFacts = { id: 'atrium', ring: rectRing(4.5, 0.5, 7.5, 3.5), edgeIds: ['s', 'e', 'n', 'w'], cuts: ['slab'], membraneSpan: [0.5, 7.5] };
		const explicit = surfacesOf(withBridge, [atrium]);
		expect(Number(piecesArea(explicit.material.get('bridge')!).toFixed(9))).toBe(3.2);
		expect(floorSupportsAt(explicit.surfaces, [6, 2]).map((s) => s.y)).toEqual([0, 2]);
		const spatialAll = surfacesOf(withBridge, [{ ...atrium, cuts: ['slab', 'bridge'] }]);
		expect(Number(piecesArea(spatialAll.material.get('bridge')!).toFixed(9))).toBe(Number((3.2 - 3 * 0.8).toFixed(9)));
	});

	it('a curved void keeps one logical reveal identity at any chord tolerance', () => {
		const round = (tolerance: number): VoidFacts => {
			const ring = circleRing(6, 2, 1, tolerance);
			return { id: 'round', ring, edgeIds: ring.map(() => 'arc'), cuts: ['slab'], membraneSpan: [2.9, UPPER + 0.1] };
		};
		const coarse = surfacesOf(doc, [round(0.005)]).material.get('slab')!;
		const fine = surfacesOf(doc, [round(0.001)]).material.get('slab')!;
		expect(exposedTags(coarse)).toEqual(exposedTags(fine));
		expect(exposedTags(coarse).filter((tag) => tag.startsWith('v:'))).toEqual(['v:round:arc']);
		expect(exposedLength(coarse)['v:round:arc']).toBeCloseTo(2 * Math.PI, 1);
		expect(Math.abs(piecesArea(coarse) - piecesArea(fine))).toBeLessThan(0.02);
	});

	it('real consumers: support and Section read the void only when they iterate material pieces', () => {
		const merged = cut.merged;
		const pieces = cut.material.get('slab')!;
		const slab = merged.regions.find((region) => region.regionId === 'slab')!;
		const slabPolygon = merged.queries.polygons.find((polygon) => polygon.sourceId === 'slab')!;
		// Today: one footprint polygon, so the real query reports a phantom floor in the opening.
		const today = queryFloorSupports(floorSupportSnapshotOf(merged), { generationId: 'g', x: 6, z: 2, scope: { floorId: 'upper' } }) as unknown as { kind: string; candidates?: { elevation: number }[] };
		expect(today.kind).toBe('candidates');
		// Seam: one query polygon per material piece, same source.
		const perPiece: CompiledLayoutGeometry = {
			...merged,
			queries: {
				...merged.queries,
				polygons: [
					...merged.queries.polygons.filter((polygon) => polygon !== slabPolygon && !(polygon.kind === 'room-floor' && polygon.floorId === 'upper')),
					...pieces.map((piece, k) => ({ ...slabPolygon, id: `${slabPolygon.id}#${k}`, polygon: piece.ring.map(([x, z]) => [x, z] as LayoutVec2) })),
				],
			},
		};
		const seam = queryFloorSupports(floorSupportSnapshotOf(perPiece), { generationId: 'g', x: 6, z: 2, scope: { floorId: 'upper' } }) as unknown as { kind: string };
		expect(seam.kind).toBe('none');
		const solid = queryFloorSupports(floorSupportSnapshotOf(perPiece), { generationId: 'g', x: 3, z: 2, scope: { floorId: 'upper' } }) as unknown as { candidates: { elevation: number }[] };
		expect(solid.candidates.map((candidate) => candidate.elevation)).toEqual([UPPER]);
		// Section along z at x = 6: the slab cut is continuous today and gapped per piece.
		const sectionCut = (geometry: CompiledLayoutGeometry) => {
			const result = evaluateLayoutSection(
				geometry,
				{ origin: [6, -1], along: [0, 1], normal: [1, 0], halfLength: 7, depthMeters: 0.5, datumMeters: 0, sourceKindFilter: null, reveal: [] } as never,
				{ generationId: 'gen' },
			);
			if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
			const fragments = (result as unknown as { section: { streams: { cut: { ref?: { sourceId: string }; geometry?: unknown }[] } } }).section.streams.cut;
			const us: number[][] = [];
			for (const fragment of fragments.filter((entry) => entry.ref?.sourceId === 'slab' || entry.ref?.sourceId?.startsWith('slab#'))) {
				const values: number[] = [];
				const walk = (v: unknown) => {
					if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number') values.push(v[0]);
					else if (Array.isArray(v)) v.forEach(walk);
					else if (v && typeof v === 'object') Object.values(v).forEach(walk);
				};
				walk(fragment.geometry ?? fragment);
				us.push([Math.min(...values), Math.max(...values)]);
			}
			return us;
		};
		const covers = (intervals: number[][], u: number) => intervals.some(([a, b]) => a! < u && u < b!);
		expect(covers(sectionCut(merged), 3)).toBe(true); // u = z + 1; z = 2 is inside the opening
		// Section membership is per source: pieces sharing one source id are silently excluded,
		// so the production seam is many rings inside one source (`regionBody` already returns rings).
		const sameSource: CompiledLayoutGeometry = {
			...merged,
			regions: [...merged.regions.filter((region) => region !== slab), ...pieces.map((piece) => ({ ...slab, footprint: piece.ring.map(([x, z]) => [x, z] as LayoutVec2) }))],
		};
		expect(sectionCut(sameSource)).toEqual([]);
		// Simulated seam: one ring per piece (distinct ids here only to pass per-source membership).
		const pieceRegions: CompiledLayoutGeometry = {
			...merged,
			regions: [
				...merged.regions.filter((region) => region !== slab),
				...pieces.map((piece, k) => ({ ...slab, id: `${slab.id}#${k}`, regionId: `slab#${k}`, footprint: piece.ring.map(([x, z]) => [x, z] as LayoutVec2) })),
			],
		};
		const gapped = sectionCut(pieceRegions);
		expect(covers(gapped, 3)).toBe(false);
		expect(covers(gapped, 1.5)).toBe(true);
		expect(covers(gapped, 4.5)).toBe(true);
	});
});

describe('E3b — locality: moving a void changes only the surfaces its dependency set predicts', () => {
	const doc = stack(3);
	const before = surfacesOf(doc, [stairVoid()]);
	const moved = stairVoid(rectRing(6, 1, 8, 3));
	const after = surfacesOf(doc, [moved]);
	const key = (s: { ref: string; owner: string; y: number }) => `${s.ref}|${s.owner}|${s.y}`;

	it('every changed surface is owned by a cut carrier or a membrane the void box and span reach', () => {
		const box = { x0: 5, x1: 8, z0: 1, z1: 3 };
		const rooms = roomsOf(before.merged);
		const predicted = new Set<string>(['slab']);
		for (const room of rooms) {
			const xs = room.outline.map((p) => p[0]);
			const zs = room.outline.map((p) => p[1]);
			const reaches = Math.min(...xs) < box.x1 && box.x0 < Math.max(...xs) && Math.min(...zs) < box.z1 && box.z0 < Math.max(...zs);
			const inSpan = [room.floorY, room.ceilY].some((y) => y > moved.membraneSpan[0] && y < moved.membraneSpan[1]);
			if (reaches && inSpan) predicted.add(room.id);
		}
		const beforeByKey = new Map(before.surfaces.map((s) => [key(s), sha(s.pieces)]));
		const afterByKey = new Map(after.surfaces.map((s) => [key(s), sha(s.pieces)]));
		const changedOwners = new Set<string>();
		for (const k of new Set([...beforeByKey.keys(), ...afterByKey.keys()]))
			if (beforeByKey.get(k) !== afterByKey.get(k)) changedOwners.add(k.split('|')[1]!);
		for (const owner of changedOwners) expect(predicted.has(owner)).toBe(true);
		// Upper Room floors are slab partitions (owner = slab); their membranes stay suppressed.
		expect(changedOwners.size).toBeLessThanOrEqual(predicted.size);
		expect(predicted.size).toBeLessThan(rooms.length + 1);
		// Untouched: the upper Room lids at 7 m are outside the span.
		for (const s of before.surfaces.filter((entry) => entry.y === UPPER + 3)) expect(afterByKey.get(key(s))).toBe(sha(s.pieces));
	});
});

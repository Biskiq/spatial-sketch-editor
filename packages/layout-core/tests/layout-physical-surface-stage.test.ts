import { expect, it } from 'vitest';
import {
	compileLayoutDocumentFreshly,
	createLayoutDocumentCompileSession,
	type CompiledLayoutGeometry,
	type PhysicalSurface,
} from '@portfolio/layout-core/geometry';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import { validateLayoutDocument } from '@portfolio/layout-core/level';
import {
	floorSupportSnapshotOf,
	overheadHostFacets,
	overheadSupportSnapshotOf,
	queryFloorSupports,
	queryOverheadSupports,
} from '@portfolio/layout-core/room';
import { planDeleteWall, planWallChain, type LayoutDocument } from '@portfolio/layout-core/wall';
import { planDuplicateIsolatedRoom } from '@portfolio/layout-core/plan';
import { evaluateLayoutSection } from '@portfolio/layout-core/world';
import { localGeometryOf } from '../src/geometry/surface-stage/compiled';
import { signedArea } from '../src/geometry/surface-stage/clip';
import { evaluateSurfaceStage } from '../src/geometry/surface-stage/stage';
import type { SurfaceVoid } from '../src/geometry/surface-stage/types';
import { captureFor } from './__fixtures__/layout-id-capture';
import { box, slab, stackStoreys, storey } from './__fixtures__/physical-surface-layout';

function area(surfaces: readonly PhysicalSurface[]) {
	return surfaces
		.flatMap(({ pieces }) => pieces)
		.reduce((total, { ring }) => total + signedArea(ring), 0);
}

const GENERATION = { generationId: 'stage-test' };
function floor(geometry: CompiledLayoutGeometry, x: number, z: number) {
	const result = queryFloorSupports(floorSupportSnapshotOf(geometry), { ...GENERATION, x, z });
	if (result.kind !== 'candidates') throw new Error(JSON.stringify(result));
	return result.candidates;
}
function overhead(geometry: CompiledLayoutGeometry, x: number, z: number, aboveElevation: number) {
	const result = queryOverheadSupports(overheadSupportSnapshotOf(geometry), {
		...GENERATION,
		x,
		z,
		aboveElevation,
	});
	if (result.kind !== 'candidates') throw new Error(JSON.stringify(result));
	return result.candidates[0]!;
}

it('E2 keeps one slab, three upper Room floors, and the lower lid through divider retirement', () => {
	const ground = storey('ground', 0, 3.75);
	const upper = storey('upper', 4, 3, 4, true);
	const carrier = slab('slab', 'upper', 'floor', 0, box(-0.1, -0.1, 12.1, 4.1));
	const document = stackStoreys(ground, { ...upper, regions: [carrier] });
	const session = createLayoutDocumentCompileSession();
	const before = session.compile(document);
	expect(before.issues).toEqual([]);
	const { geometry } = before;
	const surfaces = geometry.surfaces!;
	expect(geometry.regions.map(({ regionId }) => regionId)).toEqual(['slab']);
	expect(geometry.rooms.filter(({ floorId }) => floorId === 'upper')).toHaveLength(3);
	for (const room of geometry.rooms.filter(({ floorId }) => floorId === 'upper')) {
		const claimed = surfaces.filter(
			({ ref }) => ref.kind === 'room-floor' && ref.roomId === room.roomId,
		);
		expect(claimed.map(({ owner }) => owner.id)).toEqual(['slab']);
		expect(area(claimed)).toBeCloseTo(16, 11);
	}
	const outside = surfaces.filter(({ ref }) => ref.kind === 'region-face' && ref.face === 'top');
	expect(area(outside)).toBeCloseTo(3.24, 11);
	const lid = overhead(geometry, 6, 2, 1);
	expect(lid.elevation).toBe(3.75);
	expect(lid.witnesses).toMatchObject([{ ref: { kind: 'room-lid' }, owner: { id: 'slab' } }]);
	expect(floor(geometry, 6, 2).map(({ elevation }) => elevation)).toEqual([0, 4]);
	expect(
		geometry.walls
			.filter(({ floorId }) => floorId === 'ground')
			.every(({ bounds3 }) => bounds3.max[1] === 3.75),
	).toBe(true);

	const divider = upper.walls.find((wall) =>
		[wall.startJunctionId, wall.endJunctionId].every(
			(id) => upper.junctions.find((junction) => junction.id === id)?.point[0] === 8,
		),
	)!;
	const removed = planDeleteWall(upper, divider.id, captureFor('ml4-remove'), 'upper');
	if (removed.kind !== 'success') throw new Error(removed.rejection.message);
	const after = session.compile(stackStoreys(ground, { ...removed.document, regions: [carrier] }));
	expect(after.issues).toEqual([]);
	expect(after.geometry.regions[0]?.material?.pieces).toEqual(
		geometry.regions[0]?.material?.pieces,
	);
	const claimedAreas = after.geometry
		.surfaces!.filter(({ ref, owner }) => ref.kind === 'room-floor' && owner.id === 'slab')
		.map((surface) => area([surface]))
		.sort((a, b) => a - b);
	expect(claimedAreas).toHaveLength(2);
	expect(claimedAreas[0]).toBeCloseTo(16, 11);
	expect(claimedAreas[1]).toBeCloseTo(32, 11);
	expect(
		area(
			after.geometry.surfaces!.filter(
				({ ref }) => ref.kind === 'region-face' && ref.face === 'top',
			),
		),
	).toBeCloseTo(3.24, 11);
});

it('E2b preserves hall membranes and exposes the mezzanine underside as a physical host', () => {
	const hall = storey('floor', 0, 8, 8);
	const region = slab('mezzanine', 'floor', 'floor', 2.4, box(0.1, 0.1, 5, 7.9), 0.3);
	const { geometry } = compileLayoutDocumentFreshly({ ...hall, regions: [region] });
	expect(area(geometry.surfaces!.filter(({ ref }) => ref.kind === 'room-floor'))).toBe(96);
	expect(area(geometry.surfaces!.filter(({ ref }) => ref.kind === 'room-lid'))).toBe(96);
	expect(floor(geometry, 3, 2).map(({ elevation }) => elevation)).toEqual([2.4, 0]);
	const mount = overhead(geometry, 3, 2, 1);
	expect(mount.elevation).toBe(2.1);
	expect(mount.witnesses[0]?.source).toEqual({ kind: 'region', regionId: region.id });
	expect(overheadHostFacets(geometry, mount.witnesses[0]!)).toMatchObject([{ normal: [0, -1, 0] }]);
	expect(overhead(geometry, 9, 2, 1).elevation).toBe(8);
	expect(overhead(geometry, 3, 2, 3).elevation).toBe(8);
});

it('claims across a two-carrier seam, keeps inlays distinct, and hides only contacted material', () => {
	const hall = storey('floor', 0, 3);
	const west = slab('west', 'floor', 'floor', 0, box(0, 0, 6, 4), 0.25);
	const east = slab('east', 'floor', 'floor', 0, box(6, 0, 12, 4), 0.5);
	const platform = slab('platform', 'floor', 'floor', 0.5, box(1, 1, 2, 2), 0.5);
	const session = createLayoutDocumentCompileSession();
	const partial = session.compile({ ...hall, regions: [west] });
	expect(partial.geometry.surfaces?.find(({ ref }) => ref.kind === 'room-floor')?.owner.id).toBe(
		hall.rooms[0]!.id,
	);
	expect(floor(partial.geometry, 2, 2)[0]?.witnesses[0]?.source).toEqual({
		kind: 'region',
		regionId: 'west',
	});
	const joined = { ...hall, regions: [west, east] };
	const both = session.compile(joined);
	expect(both.generationId).toBe(compileLayoutDocumentFreshly(joined).generationId);
	expect(
		both.geometry.surfaces
			?.filter(({ ref }) => ref.kind === 'room-floor')
			.map(({ owner }) => owner.id)
			.sort(),
	).toEqual(['east', 'west']);
	const all = session.compile({ ...hall, regions: [west, east, platform] });
	expect(all.issues).toEqual([]);
	expect(floor(all.geometry, 1.5, 1.5).map(({ elevation }) => elevation)).toEqual([0.5]);
	expect(
		all.geometry.surfaces?.some(
			({ owner, facing }) => owner.id === 'platform' && facing === 'down',
		),
	).toBe(false);
	for (const [id, expected] of [
		['west', []],
		['east', [[-0.5, -0.25]]],
	] as const) {
		const edges = all.geometry.regions.find(({ regionId }) => regionId === id)!.material!.edges;
		expect(
			edges
				.filter(({ from, to }) => from[0] === 6 && to[0] === 6)
				.map(({ bottom, top }) => [bottom, top]),
		).toEqual(expected);
	}
	const restored = session.compile(hall);
	expect(restored.generationId).toBe(compileLayoutDocumentFreshly(hall).generationId);
	expect(floor(restored.geometry, 1.5, 1.5)[0]?.witnesses[0]?.source.kind).toBe('room');
});

it('admits overlapping same-Level Rooms and gives the shared area to the lower Room id', () => {
	// Owner decision: independent Rooms may overlap at one elevation. With no
	// containment winner, the deterministic fallback keeps coverage whole.
	const hall = storey('floor', 0, 3);
	const plan = planDuplicateIsolatedRoom(
		hall,
		{ roomId: hall.rooms[0]!.id, delta: [6, 2] },
		captureFor('overlap-copy'),
		'floor',
	);
	if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
	const ids = [hall.rooms[0]!.id, plan.createdRoomId].sort();
	const owned = (geometry: CompiledLayoutGeometry, kind: 'room-floor' | 'room-lid') =>
		ids.map((id) =>
			area(geometry.surfaces!.filter(({ ref }) => ref.kind === kind && ref.roomId === id)),
		);
	const compiled = compileLayoutDocumentFreshly(plan.document);
	expect(compiled.issues).toEqual([]);
	for (const kind of ['room-floor', 'room-lid'] as const) {
		const [winner, other] = owned(compiled.geometry, kind);
		expect(winner).toBeCloseTo(48, 11);
		expect(other).toBeCloseTo(36, 11);
	}
	expect(floor(compiled.geometry, 9, 3).map(({ elevation }) => elevation)).toEqual([0]);
	const reversed = compileLayoutDocumentFreshly({
		...plan.document,
		rooms: [...plan.document.rooms].reverse(),
	});
	expect(reversed.geometry.surfaceRevision).toBe(compiled.geometry.surfaceRevision);
});

it('orders nested and overlapping Rooms totally so no shared area is lost', () => {
	// Hall A contains booth B; copy C overlaps both, with ids A < C < B. Pairwise
	// rules cycle here (B beats A by nesting, A beats C and C beats B by id) and
	// the area all three share would be subtracted by everyone.
	const hall = storey('floor', 0, 3, 8);
	const booth = planWallChain({
		baseline: hall,
		levelId: 'floor',
		points: box(2, 2, 5, 5),
		height: 3,
		close: true,
		capture: captureFor('booth-walls'),
	});
	if (booth.kind !== 'success') throw new Error(booth.rejection.message);
	const hallId = hall.rooms[0]!.id;
	const boothId = booth.document.rooms.find(({ id }) => id !== hallId)!.id;
	const copy = planDuplicateIsolatedRoom(
		booth.document,
		{ roomId: hallId, delta: [4, 4] },
		captureFor('cross-copy'),
		'floor',
	);
	if (copy.kind !== 'success') throw new Error(JSON.stringify(copy));
	const renamed = new Map([
		[hallId, 'room-a-hall'],
		[copy.createdRoomId, 'room-b-cross'],
		[boothId, 'room-c-booth'],
	]);
	const rename = (document: LayoutDocument): LayoutDocument => ({
		...document,
		rooms: document.rooms.map((room) => ({ ...room, id: renamed.get(room.id) ?? room.id })),
	});
	const nested = rename(booth.document);
	const crossed = rename(copy.document);
	const owned = (geometry: CompiledLayoutGeometry, kind: 'room-floor' | 'room-lid') =>
		['room-a-hall', 'room-c-booth', 'room-b-cross'].map((id) =>
			area(geometry.surfaces!.filter(({ ref }) => ref.kind === kind && ref.roomId === id)),
		);

	const fresh = compileLayoutDocumentFreshly(crossed);
	expect(fresh.issues).toEqual([]);
	for (const kind of ['room-floor', 'room-lid'] as const) {
		const [a, b, c] = owned(fresh.geometry, kind);
		expect(b).toBeCloseTo(9, 11); // the booth keeps its nested outline
		expect(a).toBeCloseTo(87, 11); // the hall keeps the remainder and beats C by id
		expect(c).toBeCloseTo(64, 11); // 96 − 32 shared with the hall, booth corner included
	}
	expect(floor(fresh.geometry, 4.5, 4.5).map(({ elevation }) => elevation)).toEqual([0]);

	const session = createLayoutDocumentCompileSession();
	session.compile(nested);
	const retained = session.compile(crossed);
	expect(retained.geometry.surfaces).toEqual(fresh.geometry.surfaces);
	expect(retained.geometry.surfaceRevision).toBe(fresh.geometry.surfaceRevision);
	expect(retained.generationId).toBe(fresh.generationId);
});

it('keeps the higher-floor lid at a coincident cross-Level elevation and derives a raised floor soffit', () => {
	const ground = storey('ground', 0, 6);
	const upper = storey('upper', 3, 3);
	const { geometry } = compileLayoutDocumentFreshly(stackStoreys(ground, upper));
	expect(overhead(geometry, 5, 2, 3).witnesses[0]?.source).toEqual({
		kind: 'room',
		roomId: upper.rooms[0]!.id,
	});
	expect(overhead(geometry, 5, 2, 1).witnesses[0]?.ref).toEqual({
		kind: 'room-soffit',
		roomId: upper.rooms[0]!.id,
	});
	expect(
		geometry.surfaces?.some(
			({ ref }) => ref.kind === 'room-lid' && ref.roomId === ground.rooms[0]!.id,
		),
	).toBe(false);
});

it('returns only the qualified facets for a Room that has both a lid and a soffit', () => {
	const upper = storey('upper', 4, 3);
	const { geometry } = compileLayoutDocumentFreshly(stackStoreys(storey('ground', 0, 3.75), upper));
	for (const [above, elevation] of [
		[3.8, 4],
		[4.1, 7],
	] as const) {
		const host = overhead(geometry, 6, 2, above);
		expect(host.elevation).toBe(elevation);
		expect(host.witnesses[0]?.source).toEqual({ kind: 'room', roomId: upper.rooms[0]!.id });
		const facets = overheadHostFacets(geometry, host.witnesses[0]!);
		expect(facets).toHaveLength(1);
		expect(facets[0]?.polygon.map((point) => point[1])).toEqual([
			elevation,
			elevation,
			elevation,
			elevation,
		]);
	}
});

it('re-evaluates only the Region and its dependent floor after a thickness edit', () => {
	const hall = storey('floor', 0, 3);
	const carrier = slab('slab', 'floor', 'floor', 0, box(0, 0, 12, 4));
	const remote = slab('remote', 'floor', 'floor', 0, box(18, 0, 20, 4));
	const document = stackStoreys({ ...hall, regions: [carrier, remote] }, storey('upper', 4, 3));
	const session = createLayoutDocumentCompileSession();
	const initial = session.compile(document);
	const count = new Map<string, number>();
	const observer = setWorkObserver({
		span() {},
		count(name, amount) {
			count.set(name, (count.get(name) ?? 0) + amount);
		},
	});
	try {
		const edited = { ...document, regions: [{ ...carrier, thickness: 0.4 }, remote] };
		const incremental = session.compile(edited);
		expect(count.get('surface-stage:evaluated')).toBe(2);
		expect(count.get('surface-stage:evaluated:floor')).toBe(2);
		expect(count.get('surface-stage:evaluated:upper') ?? 0).toBe(0);
		expect(incremental.geometry.regions.find(({ regionId }) => regionId === remote.id)).toBe(
			initial.geometry.regions.find(({ regionId }) => regionId === remote.id),
		);
		expect(incremental.generationId).toBe(compileLayoutDocumentFreshly(edited).generationId);
	} finally {
		setWorkObserver(observer);
	}
});

it('keeps the incremental stage equivalent across carrier add, move, re-level, datum and removal', () => {
	const ground = storey('ground', 0, 3.75);
	const upper = storey('upper', 4, 3);
	const document = stackStoreys(ground, upper);
	const carrier = slab('slab', 'upper', 'floor', 0, box(0, 0, 12, 4));
	const moved = { ...carrier, footprint: { kind: 'polygon' as const, points: box(1, 1, 5, 3) } };
	const session = createLayoutDocumentCompileSession();
	const count = new Map<string, number>();
	const observer = setWorkObserver({
		span() {},
		count(name, amount) {
			count.set(name, (count.get(name) ?? 0) + amount);
		},
	});
	try {
		for (const candidate of [
			document,
			{ ...document, regions: [carrier] },
			{ ...document, regions: [moved] },
			{ ...document, regions: [{ ...moved, levelId: 'ground', elevation: 4 }] },
			{
				...document,
				regions: [moved],
				levels: [document.levels[0]!, { ...document.levels[1]!, elevation: 4.25 }],
			},
			document,
		]) {
			const incremental = session.compile(candidate);
			const fresh = compileLayoutDocumentFreshly(candidate);
			expect(incremental.geometry.surfaces).toEqual(fresh.geometry.surfaces);
			expect(incremental.geometry.regions.map(({ material }) => material)).toEqual(
				fresh.geometry.regions.map(({ material }) => material),
			);
			expect(incremental.geometry.rooms.map(({ cover }) => cover)).toEqual(
				fresh.geometry.rooms.map(({ cover }) => cover),
			);
			expect(incremental.geometry.surfaceRevision).toBe(fresh.geometry.surfaceRevision);
			expect(incremental.generationId).toBe(fresh.generationId);
		}
		count.clear();
		const edited = {
			...document,
			walls: document.walls.map((wall, index) => (index === 0 ? { ...wall, height: 3.8 } : wall)),
		};
		session.compile(edited);
		expect(count.get('surface-stage:evaluated:upper') ?? 0).toBe(0);
	} finally {
		setWorkObserver(observer);
	}
});

it('E3b reads targeted void material within one source and retains remote lids', () => {
	const ground = storey('ground', 0, 3);
	const upper = storey('upper', 4, 3);
	const document = stackStoreys(ground, {
		...upper,
		regions: [slab('slab', 'upper', 'floor', 0, box(0, 0, 12, 4))],
	});
	const baseline = compileLayoutDocumentFreshly(document).geometry;
	const raw = localGeometryOf(baseline);
	const opening: SurfaceVoid = {
		id: 'well',
		ring: box(5, 1, 7, 3),
		span: [2.9, 4.1],
		cuts: ['slab'],
		edgeIds: ['s', 'e', 'n', 'w'],
	};
	const base = evaluateSurfaceStage(raw);
	let previous = base;
	for (const voids of [
		[opening],
		[{ ...opening, ring: box(6, 1, 8, 3) }],
		[{ ...opening, cuts: [] }],
		[],
	]) {
		const incremental = evaluateSurfaceStage(raw, previous, voids);
		const fresh = evaluateSurfaceStage(raw, undefined, voids);
		expect(incremental.surfaces).toEqual(fresh.surfaces);
		expect(incremental.regions).toEqual(fresh.regions);
		expect(incremental.covers).toEqual(fresh.covers);
		expect(incremental.revision).toBe(fresh.revision);
		const upperLid = (surfaces: readonly PhysicalSurface[]) =>
			surfaces.find(({ ref }) => ref.kind === 'room-lid' && ref.roomId === upper.rooms[0]!.id);
		expect(upperLid(incremental.surfaces)).toBe(upperLid(base.surfaces));
		previous = incremental;
	}
	const cut = evaluateSurfaceStage(raw, base, [opening]);
	const physical = { ...baseline, surfaces: cut.surfaces, regions: [...cut.regions.values()] };
	expect(cut.covers.get(ground.rooms[0]!.id)).toBe('perforated');
	expect(cut.covers.get(upper.rooms[0]!.id)).toBe('closed');
	expect(floor(physical, 6, 2).map(({ elevation }) => elevation)).toEqual([0]);
	expect(overhead(physical, 6, 2, 1).elevation).toBe(7);
	expect(
		physical.regions[0]?.material?.edges.filter(({ provenance }) => provenance.kind === 'void'),
	).toHaveLength(4);
	const result = evaluateLayoutSection(
		physical,
		{
			origin: [6, 2],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 7,
			depthMeters: 4,
			datumMeters: 0,
			sourceKindFilter: ['region'],
			reveal: [],
		},
		GENERATION,
	);
	if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
	const cuts = result.section.streams.cut.filter(({ ref }) => ref.sourceId === 'slab');
	expect(cuts).toHaveLength(2);
	expect(validateLayoutDocument(document).success).toBe(true);
});

it('conceals abutting diagonal carrier edges across floating-point collinear seams', () => {
	const hall = storey('floor', 0, 3);
	const north = slab(
		'north',
		'floor',
		'floor',
		0,
		[
			[0, 0],
			[3, 1],
			[3, 4],
			[0, 4],
		],
		0.5,
	);
	const south = slab(
		'south',
		'floor',
		'floor',
		0,
		[
			[1, -2],
			[2, -2],
			[2, 2 / 3],
			[1, 1 / 3],
		],
		0.5,
	);
	const compiled = compileLayoutDocumentFreshly({ ...hall, regions: [north, south] });
	expect(compiled.issues).toEqual([]);
	const northSeam = compiled.geometry.regions
		.find(({ regionId }) => regionId === 'north')!
		.material!.edges.filter(
			({ provenance }) => provenance.kind === 'carrier' && provenance.edge === 0,
		);
	const southSeam = compiled.geometry.regions
		.find(({ regionId }) => regionId === 'south')!
		.material!.edges.filter(
			({ provenance }) => provenance.kind === 'carrier' && provenance.edge === 2,
		);
	expect(southSeam).toEqual([]);
	expect(northSeam).toHaveLength(2);
});

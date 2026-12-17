/**
 * ML11a constructed below-codec cases: base-aware planar participation.
 *
 * The admitted format refuses `baseOffset` until ML11b, so every case here is built
 * in memory and handed to the topology gate, face extraction and reconciliation
 * directly. Each name states the physical situation it stands for.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
	canonicalBoundaryCycleKey,
	extractBoundaryCandidateFaces,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import { validateLayoutDocument } from '@portfolio/layout-core/level';
import { reconcileRooms, type ComponentLineage } from '@portfolio/layout-core/room';
import { validateWallFirstTopology } from '@portfolio/layout-core/topology';
import {
	createAuthoringRoomAllocator,
	createClosedWallCircleDocument,
	createEmptyWallFirstLayoutDocument,
	type LayoutDocumentFields,
	type LayoutJunction,
	type LayoutWall,
	type LayoutWallFirstRoom,
	type LayoutWallTop,
	wallCenterlineSamples,
} from '@portfolio/layout-core/wall';
import { reconcileRoomsInBaseClass } from '../src/room/reconciliation';
import { captureFor } from './__fixtures__/layout-id-capture';

type WallSpec = {
	base?: number;
	height?: number;
	thickness?: number;
	top?: LayoutWallTop;
};

function junction(id: string, point: LayoutVec2): LayoutJunction {
	return { id, point };
}

function wall(id: string, start: string, end: string, spec: WallSpec = {}): LayoutWall {
	return {
		id,
		levelId: 'floor',
		...(spec.base !== undefined ? { baseOffset: spec.base } : {}),
		startJunctionId: start,
		endJunctionId: end,
		thickness: spec.thickness ?? 0.2,
		height: spec.height ?? 3,
		top: spec.top ?? { kind: 'level' },
		centerline: { kind: 'line' },
	};
}

/** A closed rectangle ring of four Walls, its Junctions and the Room over it. */
function ring(
	prefix: string,
	[x0, z0, x1, z1]: [number, number, number, number],
	spec: WallSpec = {},
): { junctions: LayoutJunction[]; walls: LayoutWall[]; room: LayoutWallFirstRoom } {
	const corners: LayoutVec2[] = [
		[x0, z0],
		[x1, z0],
		[x1, z1],
		[x0, z1],
	];
	const junctions = corners.map((point, index) => junction(`${prefix}-j${index}`, point));
	const walls = corners.map((_, index) =>
		wall(`${prefix}-w${index}`, `${prefix}-j${index}`, `${prefix}-j${(index + 1) % 4}`, spec),
	);
	return {
		junctions,
		walls,
		room: {
			id: `${prefix}-room`,
			name: `${prefix} Room`,
			boundary: walls.map((entry) => ({ wallId: entry.id, direction: 'forward' as const })),
			virtualEdges: [],
			overhead: 'closed',
		},
	};
}

function documentOf(parts: {
	junctions?: LayoutJunction[];
	walls?: LayoutWall[];
	rooms?: LayoutWallFirstRoom[];
}): LayoutDocumentFields {
	return {
		...createEmptyWallFirstLayoutDocument(),
		junctions: parts.junctions ?? [],
		walls: parts.walls ?? [],
		rooms: parts.rooms ?? [],
	};
}

/** A straight Wall between two fresh Junctions. */
function line(id: string, from: LayoutVec2, to: LayoutVec2, spec: WallSpec = {}) {
	return {
		junctions: [junction(`${id}-a`, from), junction(`${id}-b`, to)],
		wall: wall(id, `${id}-a`, `${id}-b`, spec),
	};
}

function withLines(
	base: { junctions: LayoutJunction[]; walls: LayoutWall[]; rooms?: LayoutWallFirstRoom[] },
	...lines: ReturnType<typeof line>[]
): LayoutDocumentFields {
	return documentOf({
		junctions: [...base.junctions, ...lines.flatMap((entry) => entry.junctions)],
		walls: [...base.walls, ...lines.map((entry) => entry.wall)],
		rooms: base.rooms ?? [],
	});
}

function counting<T>(run: () => T): { result: T; counts: Map<string, number> } {
	const counts = new Map<string, number>();
	const previous = setWorkObserver({
		span() {},
		count(name, amount) {
			counts.set(name, (counts.get(name) ?? 0) + amount);
		},
	});
	try {
		return { result: run(), counts };
	} finally {
		setWorkObserver(previous);
	}
}

/** Every planner's identity lineage: each Room claims its own cycle, new faces are born. */
function reconcileIdentity(baseline: LayoutDocumentFields, candidate: LayoutDocumentFields) {
	const extraction = extractBoundaryCandidateFaces(candidate);
	const claimed = new Set<string>();
	const components: ComponentLineage[] = [];
	for (const room of baseline.rooms) {
		const key = canonicalBoundaryCycleKey(room.boundary);
		if (!extraction.faces.some((face) => face.key === key)) continue;
		claimed.add(key);
		components.push({ candidateFaceKeys: [key], predecessorRoomIds: [room.id] });
	}
	for (const face of extraction.faces) {
		if (!claimed.has(face.key)) components.push({ candidateFaceKeys: [face.key], predecessorRoomIds: [] });
	}
	return reconcileRooms({
		baseline,
		candidateDocument: candidate,
		extraction,
		components,
		allocator: createAuthoringRoomAllocator(captureFor('ml11a-identity')),
	});
}

afterEach(() => setWorkObserver(null));

describe('ML11a codec boundary', () => {
	it('format 15 carries an authored base, and format 14 is refused whole', () => {
		const closet = ring('closet', [0, 0, 4, 3]);
		const document = documentOf({
			junctions: closet.junctions,
			walls: closet.walls.map((entry) => ({ ...entry, baseOffset: 0.5 })),
			rooms: [closet.room],
		});
		const result = validateLayoutDocument(JSON.parse(JSON.stringify(document)));
		expect(result.success).toBe(true);
		if (result.success) expect(result.document.walls[0]!.baseOffset).toBe(0.5);

		// A raised Wall in a mixed-base Junction is a class violation, not a
		// codec one; this document is still one class, so it admits.
		const oldFormat = validateLayoutDocument(
			JSON.parse(JSON.stringify({ ...document, formatVersion: 14 })),
		);
		expect(oldFormat.success).toBe(false);
		if (!oldFormat.success) expect(oldFormat.issues[0]!.code).toBe('unsupported_format_version');
	});
});

describe('ML11a band-gated planarity', () => {
	const closet = ring('closet', [0, 0, 4, 3], { height: 2.4 });
	const closetLevel = { junctions: closet.junctions, walls: closet.walls, rooms: [closet.room] };

	it('admits a railing crossing a closet wall when the bands are disjoint', () => {
		const railing = line('railing', [-1, 1.5], [5, 1.5], { base: 2.6, height: 1.1 });
		expect(validateWallFirstTopology(withLines(closetLevel, railing))).toBeUndefined();
	});

	it('admits the railing when its band only touches the closet top', () => {
		const railing = line('railing', [-1, 1.5], [5, 1.5], { base: 2.4, height: 1.1 });
		expect(validateWallFirstTopology(withLines(closetLevel, railing))).toBeUndefined();
	});

	it('refuses the same railing when the bands overlap', () => {
		const railing = line('railing', [-1, 1.5], [5, 1.5], { base: 2, height: 1.1 });
		expect(validateWallFirstTopology(withLines(closetLevel, railing))).toMatchObject({
			code: 'wall_crossing',
		});
	});

	it('reads the band to the highest top: a gable apex reaches a railing above the eave', () => {
		const gable: LayoutWallTop = {
			kind: 'gable',
			startRise: 0,
			endRise: 0,
			apexRise: 1,
			apexOffset: 2,
		};
		const gabled = ring('gabled', [0, 0, 4, 3], { height: 2.4 });
		const level = {
			junctions: gabled.junctions,
			walls: [{ ...gabled.walls[0]!, top: gable }, ...gabled.walls.slice(1)],
			rooms: [gabled.room],
		};
		const railing = line('railing', [2, -1], [2, 1], { base: 2.6, height: 1.1 });
		expect(validateWallFirstTopology(withLines(level, railing))).toMatchObject({
			code: 'wall_crossing',
		});
		expect(validateWallFirstTopology(withLines(closetLevel, railing))).toBeUndefined();
	});

	it('admits a parapet stacked on a lower Wall, coincident in plan', () => {
		const lower = line('lower', [0, 0], [4, 0], { height: 1.2 });
		const parapet = line('parapet', [0, 0], [4, 0], { base: 1.2, height: 1 });
		expect(validateWallFirstTopology(withLines({ junctions: [], walls: [] }, lower, parapet))).toBeUndefined();
	});

	it('refuses coincident Walls whose bands overlap', () => {
		const lower = line('lower', [0, 0], [4, 0], { height: 1.2 });
		const upper = line('upper', [0, 0], [4, 0], { base: 1, height: 1 });
		expect(validateWallFirstTopology(withLines({ junctions: [], walls: [] }, lower, upper))).toMatchObject({
			code: 'wall_crossing',
		});
	});

	it('admits a raised Wall crossing a round Room below it, and refuses it at an overlapping band', () => {
		const tall = line('tall', [0, -3], [0, 3], { height: 6 });
		const over = line('over', [-2, 0], [2, 0], { base: 6.5, height: 1 });
		const into = line('into', [-2, 0], [2, 0], { base: 5, height: 2 });
		expect(validateWallFirstTopology(withLines({ junctions: [], walls: [] }, tall, over))).toBeUndefined();
		expect(validateWallFirstTopology(withLines({ junctions: [], walls: [] }, tall, into))).toMatchObject({
			code: 'wall_crossing',
		});
	});
	it('band-gates closed-Wall contact: a beam over a round tower is admitted, one through it refused', () => {
		const tower = createClosedWallCircleDocument({
			center: [0, 0],
			rim: [3, 0],
			junctionId: 'tower-j',
			wallId: 'tower',
			thickness: 0.3,
			height: 4,
		});
		if (tower.kind !== 'success') throw new Error(tower.rejection.message);
		const level = { junctions: tower.document.junctions, walls: tower.document.walls };
		const over = line('beam', [-5, 0.5], [5, 0.5], { base: 4.5, height: 0.5 });
		const through = line('beam', [-5, 0.5], [5, 0.5], { base: 3, height: 2 });
		expect(validateWallFirstTopology(withLines(level, over))).toBeUndefined();
		expect(validateWallFirstTopology(withLines(level, through))).toMatchObject({
			code: 'wall_crossing',
		});
	});
});

describe('ML11a abutment', () => {
	// A 6 m tall Wall along x = 0, 0.2 m thick: its faces are x = ±0.1.
	const tall = line('tall', [0, -5], [0, 5], { height: 6 });
	const level = (partition: ReturnType<typeof line>) =>
		withLines({ junctions: [], walls: [] }, tall, partition);

	it('admits a different-base end stopping flush on the face', () => {
		const partition = line('partition', [0.1, 2], [5, 2], { base: 3, height: 2.5 });
		expect(validateWallFirstTopology(level(partition))).toBeUndefined();
	});

	it('refuses an oblique square end on the face: its corner enters the thickness', () => {
		const partition = line('partition', [0.1, 2], [5, 4], { base: 3, height: 2.5 });
		expect(validateWallFirstTopology(level(partition))).toMatchObject({ code: 'wall_crossing' });
	});

	it('admits an oblique Wall whose leading corner touches the face', () => {
		// Direction (2, 1)/√5 away from the face; the end's near corner sits at x = 0.1.
		const reach = 0.1 / Math.sqrt(5);
		const end: LayoutVec2 = [0.1 + reach, 2];
		const partition = line('partition', end, [end[0] + 4, end[1] + 2], { base: 3, height: 2.5 });
		expect(validateWallFirstTopology(level(partition))).toBeUndefined();
	});

	it('refuses a Wall side by side whose thickness overlaps the face by 5 cm', () => {
		const partition = line('partition', [0.15, -2], [0.15, 2], { base: 3, height: 2 });
		expect(validateWallFirstTopology(level(partition))).toMatchObject({ code: 'wall_crossing' });
	});

	it('refuses an end that enters the thickness', () => {
		const partition = line('partition', [0.05, 2], [5, 2], { base: 3, height: 2.5 });
		expect(validateWallFirstTopology(level(partition))).toMatchObject({ code: 'wall_crossing' });
	});

	it('refuses an end on the centerline', () => {
		const partition = line('partition', [0, 2], [5, 2], { base: 3, height: 2.5 });
		expect(validateWallFirstTopology(level(partition))).toMatchObject({ code: 'wall_crossing' });
	});

	it('refuses a thin Wall whose end enters a thick one away from either centerline', () => {
		const thick = line('thick', [0, -5], [0, 5], { height: 6, thickness: 1 });
		const partition = line('partition', [0.4, 2], [5, 2], { base: 3, height: 2.5 });
		expect(validateWallFirstTopology(withLines({ junctions: [], walls: [] }, thick, partition))).toMatchObject({
			code: 'wall_crossing',
		});
	});

	it('admits two different-base ends meeting end to end', () => {
		const partition = line('partition', [0, 5], [0, 8], { base: 3, height: 2.5 });
		expect(validateWallFirstTopology(level(partition))).toBeUndefined();
	});

	it('admits a parallel Wall standing flush against the face', () => {
		const partition = line('partition', [0.2, -2], [0.2, 2], { base: 3, height: 2.5 });
		expect(validateWallFirstTopology(level(partition))).toBeUndefined();
	});
});

describe('ML11a abutment on a curved Wall, against its compiled faces', () => {
	// A round tower: 129 samples, faces at sample ± 0.15 · normal (normal points in).
	const tower = createClosedWallCircleDocument({
		center: [0, 0],
		rim: [3, 0],
		junctionId: 'tower-j',
		wallId: 'tower',
		thickness: 0.3,
		height: 4,
	});
	if (tower.kind !== 'success') throw new Error(tower.rejection.message);
	const seam = tower.document.junctions[0]!.point;
	const samples = wallCenterlineSamples(tower.wall, seam, seam, 'forward')!.samples;
	const at = (index: number, offset: number): LayoutVec2 => {
		const sample = samples[index]!;
		return [sample.point[0] + offset * sample.normal[0], sample.point[1] + offset * sample.normal[1]];
	};
	const mid = (a: LayoutVec2, b: LayoutVec2): LayoutVec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
	const verdict = (from: LayoutVec2, to: LayoutVec2) =>
		validateWallFirstTopology(
			withLines(
				{ junctions: tower.document.junctions, walls: tower.document.walls },
				line('beam', from, to, { base: 2, height: 3 }),
			),
		);

	it('refuses an end reaching through the outer face at a sample joint to near the centerline', () => {
		expect(verdict(at(10, -2), at(10, -0.01))).toMatchObject({ code: 'wall_crossing' });
	});

	it('admits a square end flush on the convex outer face at a sample joint', () => {
		expect(verdict(at(10, -2), at(10, -0.15))).toBeUndefined();
	});

	it('refuses an oblique square end on the outer face: its corner enters', () => {
		expect(verdict(at(14, -2), at(10, -0.15))).toMatchObject({ code: 'wall_crossing' });
	});

	it('refuses a square end on the concave inner face: its corners enter', () => {
		expect(verdict(at(10, 2), at(10, 0.15))).toMatchObject({ code: 'wall_crossing' });
		expect(verdict(at(10, 2), mid(at(10, 0.15), at(11, 0.15)))).toMatchObject({
			code: 'wall_crossing',
		});
	});

	it('refuses a beam touching the closed Wall centerline as wall_crossing', () => {
		expect(verdict(at(10, -2), at(10, 0))).toMatchObject({ code: 'wall_crossing' });
	});

	it('admits an end flush on the outer face mid-chord, and refuses one just inside it', () => {
		const face = mid(at(10, -0.15), at(11, -0.15));
		const outward = mid(at(10, -2), at(11, -2));
		expect(verdict(outward, face)).toBeUndefined();
		const inside = mid(at(10, -0.149), at(11, -0.149));
		expect(verdict(outward, inside)).toMatchObject({ code: 'wall_crossing' });
	});
});

describe('ML11a single-base topology invariance', () => {
	it('gives an implicit, explicit-zero and raised base the same topology and faces', () => {
		const ringSource = ring('single-base-invariance', [0, 0, 4, 3]);
		const source = documentOf({
			junctions: ringSource.junctions,
			walls: ringSource.walls,
			rooms: [ringSource.room],
		});
		const withBase = (document: LayoutDocumentFields, baseOffset: number): LayoutDocumentFields => ({
			...document,
			walls: document.walls.map((wall) => ({ ...wall, baseOffset }))
		});
		const withoutBase = (document: LayoutDocumentFields): LayoutDocumentFields => ({
			...document,
			walls: document.walls.map(({ baseOffset: _baseOffset, ...wall }) => wall)
		});
		const read = (document: LayoutDocumentFields) => ({
			topology: validateWallFirstTopology(document),
			faces: extractBoundaryCandidateFaces(document)
		});
		const implicit = read(withoutBase(source));
		expect(read(withBase(source, 0))).toStrictEqual(implicit);
		expect(read(withBase(source, 1.25))).toStrictEqual(implicit);
	});
});

describe('ML11a class rules', () => {
	it('refuses a Junction whose incident Walls stand on different bases', () => {
		const document = documentOf({
			junctions: [junction('a', [0, 0]), junction('b', [4, 0]), junction('c', [4, 3])],
			walls: [wall('low', 'a', 'b'), wall('high', 'b', 'c', { base: 1 })],
		});
		expect(validateWallFirstTopology(document)).toMatchObject({
			code: 'junction_mixed_base',
			targetId: 'b',
		});
	});

	it('compares bases on the exact stored value: an explicit 0 joins an absent base', () => {
		const document = documentOf({
			junctions: [junction('a', [0, 0]), junction('b', [4, 0]), junction('c', [4, 3])],
			walls: [wall('low', 'a', 'b'), wall('zero', 'b', 'c', { base: 0 })],
		});
		expect(validateWallFirstTopology(document)).toBeUndefined();
	});

	it('refuses distinct bases closer than 1 mm, so classes never chain by tolerance', () => {
		const near = line('near', [0, 5], [4, 5], { base: 1.0005, height: 1 });
		const at = line('at', [0, 0], [4, 0], { base: 1, height: 1 });
		expect(validateWallFirstTopology(withLines({ junctions: [], walls: [] }, at, near))).toMatchObject({
			code: 'near_coincident_bases',
		});
		const apart = line('apart', [0, 5], [4, 5], { base: 1.001, height: 1 });
		expect(validateWallFirstTopology(withLines({ junctions: [], walls: [] }, at, apart))).toBeUndefined();
	});

	it('refuses a Space that closes against another class', () => {
		const document = documentOf({
			junctions: [
				junction('a', [0, 0]),
				junction('b', [4, 0]),
				junction('c', [4, 3]),
				junction('d', [0, 3]),
			],
			walls: [wall('low', 'a', 'b'), wall('high', 'c', 'd', { base: 1 })],
			rooms: [
				{
					id: 'space',
					name: 'Space',
					boundary: [
						{ wallId: 'low', direction: 'forward' },
						{ wallId: 'high', direction: 'forward' },
					],
					virtualEdges: [
						{ startJunctionId: 'b', endJunctionId: 'c' },
						{ startJunctionId: 'd', endJunctionId: 'a' },
					],
					overhead: 'open-to-sky',
				},
			],
		});
		expect(validateWallFirstTopology(document)).toMatchObject({ code: 'space_mixed_base' });
	});
});

describe('ML11a Room discovery and reconciliation per base class', () => {
	const outer = ring('hall', [0, 0, 10, 8]);
	const hall = documentOf({ junctions: outer.junctions, walls: outer.walls, rooms: [outer.room] });
	// A mezzanine enclosure inside the hall, on a base above the floor.
	const mezzanine = ring('mezz', [3, 3, 6, 5], { base: 2.4, height: 1.1 });
	const withMezzanine = documentOf({
		junctions: [...outer.junctions, ...mezzanine.junctions],
		walls: [...outer.walls, ...mezzanine.walls],
		rooms: [outer.room],
	});

	it('discovers a raised ring as its own face and leaves the outer face unchanged', () => {
		expect(validateWallFirstTopology(withMezzanine)).toBeUndefined();
		const alone = extractBoundaryCandidateFaces(hall);
		const both = extractBoundaryCandidateFaces(withMezzanine);
		const outerFace = alone.faces[0]!;
		expect(both.faces).toHaveLength(2);
		expect(both.faces.find((face) => face.key === outerFace.key)).toEqual(outerFace);
		// Another class never holes a class's faces: no nesting is reported across classes.
		expect(both.diagnostics.filter((entry) => entry.code === 'nested_boundary_loop')).toEqual([]);
	});

	it('the same ring on the hall base is nested in the one planar graph, as before ML11a', () => {
		const flat = ring('mezz', [3, 3, 6, 5]);
		const document = documentOf({
			junctions: [...outer.junctions, ...flat.junctions],
			walls: [...outer.walls, ...flat.walls],
			rooms: [outer.room],
		});
		const extraction = extractBoundaryCandidateFaces(document);
		expect(extraction.diagnostics.map((entry) => entry.code)).toContain('nested_boundary_loop');
	});

	it('births an independent raised Room and carries the outer class untouched', () => {
		const { result, counts } = counting(() => reconcileIdentity(hall, withMezzanine));
		if ('rejection' in result) throw new Error(result.rejection.message);
		expect(result.document.rooms).toHaveLength(2);
		expect(result.document.rooms[0]).toBe(outer.room);
		const raised = result.document.rooms[1]!;
		expect(raised.boundary.map((ref) => ref.wallId).sort()).toEqual(mezzanine.walls.map((entry) => entry.id).sort());
		expect(counts.get('reconcile:base-class')).toBe(1);
		expect(counts.get('reconcile:base-class-carried')).toBe(1);
	});

	it('an edit in one class leaves the other class reconciliation untouched, by counters', () => {
		const baseline = documentOf({
			junctions: withMezzanine.junctions,
			walls: withMezzanine.walls,
			rooms: [outer.room, mezzanine.room],
		});
		// Widen the mezzanine: move two of its Junctions.
		const moved = baseline.junctions.map((entry) =>
			entry.id === 'mezz-j1' || entry.id === 'mezz-j2'
				? { ...entry, point: [7, entry.point[1]] as LayoutVec2 }
				: entry,
		);
		const candidate = { ...baseline, junctions: moved };
		const { result, counts } = counting(() => reconcileIdentity(baseline, candidate));
		if ('rejection' in result) throw new Error(result.rejection.message);
		expect(counts.get('reconcile:base-class')).toBe(1);
		expect(counts.get('reconcile:base-class-carried')).toBe(1);
		expect(result.document.rooms[0]).toBe(outer.room);
		expect(result.document.rooms[1]!.id).toBe(mezzanine.room.id);

		// And the converse: an edit in the hall class carries the mezzanine.
		const hallMoved = baseline.junctions.map((entry) =>
			entry.id === 'hall-j2' ? { ...entry, point: [11, 9] as LayoutVec2 } : entry,
		);
		const converse = counting(() => reconcileIdentity(baseline, { ...baseline, junctions: hallMoved }));
		if ('rejection' in converse.result) throw new Error(converse.result.rejection.message);
		expect(converse.result.document.rooms[1]).toBe(mezzanine.room);
		expect(converse.counts.get('reconcile:base-class')).toBe(1);
		expect(converse.counts.get('reconcile:base-class-carried')).toBe(1);
	});

	it('a carried class returns the full single-class contract: preserved lineage, same Rooms', () => {
		const baseline = documentOf({
			junctions: withMezzanine.junctions,
			walls: withMezzanine.walls,
			rooms: [outer.room, mezzanine.room],
		});
		const moved = baseline.junctions.map((entry) =>
			entry.id === 'mezz-j1' ? { ...entry, point: [7, 3] as LayoutVec2 } : entry,
		);
		const candidate = { ...baseline, junctions: moved };
		const result = reconcileIdentity(baseline, candidate);
		if ('rejection' in result) throw new Error(result.rejection.message);
		const hallKey = canonicalBoundaryCycleKey(outer.room.boundary);
		expect(result.lineage).toContainEqual({
			faceKey: hallKey,
			roomId: outer.room.id,
			predecessorRoomIds: [outer.room.id],
			kind: 'preserved',
		});
		expect(result.lineage).toHaveLength(2);
		// The single-class pass over the hall class alone, which the carry skips.
		const hallOnly = documentOf({ junctions: outer.junctions, walls: outer.walls, rooms: [outer.room] });
		const reference = reconcileRoomsInBaseClass({
			baseline: hallOnly,
			candidateDocument: hallOnly,
			extraction: extractBoundaryCandidateFaces(hallOnly),
			components: [{ candidateFaceKeys: [hallKey], predecessorRoomIds: [outer.room.id] }],
			allocator: createAuthoringRoomAllocator(captureFor('ml11a-reference')),
		});
		if ('rejection' in reference) throw new Error(reference.rejection.message);
		expect(result.lineage.filter((record) => record.roomId === outer.room.id)).toEqual(reference.lineage);
		expect(result.document.rooms[0]).toEqual(reference.document.rooms[0]);
		expect(reference.retiredRoomIds).toEqual([]);
		expect(reference.carriedRoomIds).toEqual([]);
	});

	it('a duplicate claim in an untouched class keeps the single-class refusal, not a carry', () => {
		const second = ring('loft', [7, 1, 9, 2], { base: 2.4, height: 1.1 });
		const baseline = documentOf({
			junctions: [...withMezzanine.junctions, ...second.junctions],
			walls: [...withMezzanine.walls, ...second.walls],
			rooms: [outer.room, mezzanine.room, second.room],
		});
		const candidate = {
			...baseline,
			junctions: baseline.junctions.map((entry) =>
				entry.id === 'hall-j2' ? { ...entry, point: [11, 9] as LayoutVec2 } : entry,
			),
		};
		const extraction = extractBoundaryCandidateFaces(candidate);
		const mezzKey = canonicalBoundaryCycleKey(mezzanine.room.boundary);
		const hallKey = extraction.faces.find((face) => face.boundary[0]!.wallId.startsWith('hall'))!.key;
		const result = reconcileRooms({
			baseline,
			candidateDocument: candidate,
			extraction,
			components: [
				{ candidateFaceKeys: [hallKey], predecessorRoomIds: [outer.room.id] },
				// The same face and Room twice; the loft is never claimed.
				{ candidateFaceKeys: [mezzKey], predecessorRoomIds: [mezzanine.room.id] },
				{ candidateFaceKeys: [mezzKey], predecessorRoomIds: [mezzanine.room.id] },
			],
			allocator: createAuthoringRoomAllocator(captureFor('ml11a-duplicate')),
		});
		expect('rejection' in result && result.rejection.code).toBe('ambiguous_room_correspondence');
	});

	it('an unknown retire id keeps the single-class refusal', () => {
		const baseline = documentOf({
			junctions: withMezzanine.junctions,
			walls: withMezzanine.walls,
			rooms: [outer.room, mezzanine.room],
		});
		const extraction = extractBoundaryCandidateFaces(baseline);
		const result = reconcileRooms({
			baseline,
			candidateDocument: baseline,
			extraction,
			components: [outer.room, mezzanine.room].map((room) => ({
				candidateFaceKeys: [canonicalBoundaryCycleKey(room.boundary)],
				predecessorRoomIds: [room.id],
			})),
			spacePolicy: { invalidOutline: 'reject', retireRoomIds: ['ghost'] },
			allocator: createAuthoringRoomAllocator(captureFor('ml11a-ghost')),
		});
		expect('rejection' in result && result.rejection.code).toBe('unsupported_component');
	});

	it('a component naming only unknown faces keeps the single-class refusal', () => {
		const extraction = extractBoundaryCandidateFaces(withMezzanine);
		const result = reconcileRooms({
			baseline: hall,
			candidateDocument: withMezzanine,
			extraction,
			components: [
				...extraction.faces.map((face) => ({
					candidateFaceKeys: [face.key],
					predecessorRoomIds: face.boundary[0]!.wallId.startsWith('hall') ? [outer.room.id] : [],
				})),
				{ candidateFaceKeys: ['no-such-face'], predecessorRoomIds: [] },
			],
			allocator: createAuthoringRoomAllocator(captureFor('ml11a-unknown')),
		});
		expect('rejection' in result && result.rejection.code).toBe('unsupported_component');
	});

	it('refuses a lineage component that spans two classes', () => {
		const extraction = extractBoundaryCandidateFaces(withMezzanine);
		const result = reconcileRooms({
			baseline: hall,
			candidateDocument: withMezzanine,
			extraction,
			components: [
				{ candidateFaceKeys: extraction.faces.map((face) => face.key), predecessorRoomIds: [outer.room.id] },
			],
			allocator: createAuthoringRoomAllocator(captureFor('ml11a-span-test')),
		});
		expect('rejection' in result && result.rejection.code).toBe('unsupported_component');
	});

	it('a raised partition across the hall does not split the hall Room', () => {
		const partition = line('partition', [0, 4], [10, 4], { base: 3, height: 1 });
		const document = withLines(
			{ junctions: outer.junctions, walls: outer.walls, rooms: [outer.room] },
			partition,
		);
		expect(validateWallFirstTopology(document)).toBeUndefined();
		const extraction = extractBoundaryCandidateFaces(document);
		expect(extraction.faces.map((face) => face.key)).toEqual(
			extractBoundaryCandidateFaces(hall).faces.map((face) => face.key),
		);
	});
});

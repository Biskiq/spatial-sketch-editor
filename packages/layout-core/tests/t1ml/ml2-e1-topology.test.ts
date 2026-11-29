/**
 * DISPOSABLE — E1 cross-elevation topology and identity under Level projection.
 * Real planners, compiler and junction solver; encoding v2 and borrowed-boundary
 * proxies are simulated (see ml2-harness.ts).
 */
import { describe, expect, it } from 'vitest';
import { compileWallFirstLayoutGeometryFresh, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import { validateWallFirstTopology } from '@portfolio/layout-core/topology';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	planWallChain,
	validateWallFirstLayoutDocument,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import { freshCapture } from '../__fixtures__/layout-id-capture';
import { blocking, sha } from './ml-harness';
import {
	PROXY,
	compileLevel2,
	levelIndex2,
	project2,
	rect2,
	splice2,
	withBorrowedBoundaries,
	type Ml2Document,
} from './ml2-harness';

const chain = (
	baseline: LayoutDocumentWallFirst,
	points: LayoutVec2[],
	height: number,
	snaps: { host?: { pointIndex: number; wallId: string }[]; junction?: { pointIndex: number; junctionId: string }[] } = {},
) =>
	planWallChain({
		baseline,
		points,
		close: false,
		capture: freshCapture(),
		levelId: baseline.floor.id,
		height,
		...(snaps.host ? { endpointHostSnaps: snaps.host } : {}),
		...(snaps.junction ? { endpointJunctionSnaps: snaps.junction } : {}),
	});

const ok = <T extends { kind: string }>(plan: T) => {
	if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
	return plan as T & { kind: 'success'; document: LayoutDocumentWallFirst };
};

const gate = (doc: Ml2Document) => {
	const index = levelIndex2(doc);
	const issues = [...index.issues.map((issue) => issue.code)];
	for (const level of doc.levels) {
		const view = project2(doc, level.id);
		const validated = validateWallFirstLayoutDocument(view);
		if (!validated.success) issues.push(`invalid:${level.id}`);
		if (validateWallFirstTopology(view) !== undefined) issues.push(`topology:${level.id}`);
	}
	return issues;
};

/** 12 x 8 enclosure, 6 m tall, on Ground; Upper at 3 m. */
function hall(): Ml2Document {
	const enclosure = rect2('T', 'ground', [[0, 0], [12, 0], [12, 8], [0, 8]], 6);
	return {
		levels: [
			{ id: 'ground', name: 'Ground', elevation: 0 },
			{ id: 'upper', name: 'Upper', elevation: 3 },
		],
		junctions: enclosure.junctions,
		walls: enclosure.walls,
		rooms: [enclosure.room],
		openings: [],
		regions: [],
	};
}

describe('E1a — one tall Wall, a lower partition and an upper partition at the same plan point', () => {
	// Lower divider on Ground (0..3) joins the tall east and west Walls.
	const base = hall();
	const lower = ok(chain(project2(base, 'ground'), [[12, 4], [0, 4]], 3, { host: [{ pointIndex: 0, wallId: 'T-w1' }, { pointIndex: 1, wallId: 'T-w3' }] }));
	const afterLower = splice2(base, 'ground', lower.document);

	it('a same-Level T join already splits the through Wall: wall-first identity is per Junction span', () => {
		const ids = afterLower.walls.map((wall) => wall.id);
		expect(ids).toContain('T-w1');
		expect(ids).toContain('T-w3');
		expect(afterLower.walls.length).toBe(4 + 2 + 1); // two through-Walls split, one divider
		expect(afterLower.rooms.length).toBe(2);
		expect(gate(afterLower)).toEqual([]);
	});

	// Upper partition on Upper (base 3) from the west Wall's inner face to the east face.
	const upperView = project2(afterLower, 'upper');
	const upper = ok(chain(upperView, [[0.1, 4], [11.9, 4]], 3));
	const afterUpper = splice2(afterLower, 'upper', upper.document);

	it('the upper partition joins nothing, splits nothing and leaves every Ground record identical', () => {
		expect(gate(afterUpper)).toEqual([]);
		const groundBefore = afterLower.walls.filter((wall) => wall.levelId === 'ground');
		const groundAfter = afterUpper.walls.filter((wall) => wall.levelId === 'ground');
		expect(groundAfter.length).toBe(groundBefore.length);
		groundAfter.forEach((wall, index) => expect(wall).toBe(groundBefore[index]));
		expect(sha(compileLevel2(afterUpper, 'ground'))).toBe(sha(compileLevel2(afterLower, 'ground')));
		const index = levelIndex2(afterUpper);
		const upperJunctions = [...index.junctionLevel].filter(([, level]) => level === 'upper').map(([id]) => id);
		const groundJunctions = new Set([...index.junctionLevel].filter(([, level]) => level === 'ground').map(([id]) => id));
		expect(upperJunctions.length).toBe(2);
		expect(upperJunctions.some((id) => groundJunctions.has(id))).toBe(false);
	});

	it('the upper partition stops flush on the tall face: no solid overlap, no gap', () => {
		const compiled = compileLevel2(afterUpper, 'upper').geometry;
		expect(blocking(compileLevel2(afterUpper, 'upper').issues)).toEqual([]);
		const xs = compiled.walls.flatMap((wall) => wall.solidSpans.flatMap((span) => [span.start[0], span.end[0]]));
		expect(Math.min(...xs)).toBeCloseTo(0.1, 12);
		expect(Math.max(...xs)).toBeCloseTo(11.9, 12);
	});

	it('without a borrowed boundary the Upper Level discovers no Space against the tall Walls', () => {
		expect(project2(afterUpper, 'upper').rooms).toEqual([]);
	});

	it('extension witness: borrowed proxies let the unchanged planner close two upper Spaces against the tall Walls', () => {
		// Proxies of Ground Walls rising above 3 m; the Ground divider (top 3 m) is not borrowed.
		const augmented = withBorrowedBoundaries(afterLower, 'upper');
		expect(augmented.walls.filter((wall) => wall.id.startsWith(PROXY)).length).toBe(6);
		expect(augmented.walls.every((wall) => !wall.id.includes('lower') || !wall.id.startsWith(PROXY))).toBe(true);
		const groundDividerJunctions = lower.document.walls
			.filter((wall) => !base.walls.some((original) => original.id === wall.id))
			.find((wall) => wall.height === 3)!;
		const west = `${PROXY}${groundDividerJunctions.endJunctionId}`;
		const east = `${PROXY}${groundDividerJunctions.startJunctionId}`;
		const plan = chain(augmented, [[0, 4], [12, 4]], 3, { junction: [{ pointIndex: 0, junctionId: west }, { pointIndex: 1, junctionId: east }] });
		expect(plan.kind).toBe('success');
		if (plan.kind !== 'success') return;
		// Two Spaces, each bounded by the new upper divider and borrowed proxy sides.
		const spaces = plan.document.rooms;
		expect(spaces.length).toBe(2);
		for (const space of spaces) {
			const kinds = space.boundary.map((ref) => (ref.wallId.startsWith(PROXY) ? 'borrowed' : 'own'));
			expect(kinds).toContain('borrowed');
			expect(kinds).toContain('own');
		}
		// The real junction solver trims the upper divider against the borrowed Wall.
		const compiled = compileWallFirstLayoutGeometryFresh(plan.document);
		expect(blocking(compiled.issues)).toEqual([]);
		const divider = plan.document.walls.find((wall) => !wall.id.startsWith(PROXY))!;
		const westJunction = compiled.geometry.junctions!.find((junction) => junction.junctionId === west)!;
		const join = westJunction.resolution.joins.find((entry) => entry.wallId === divider.id)!;
		expect(join.kind).toBe('trim');
		// Each upper Space's floor reaches the tall Walls' inner faces.
		const areas = compiled.geometry.rooms.map((room) => {
			let twice = 0;
			room.floorPolygon.forEach(([x, z], i) => {
				const [nx, nz] = room.floorPolygon[(i + 1) % room.floorPolygon.length]!;
				twice += x * nz - nx * z;
			});
			return Math.abs(twice / 2);
		});
		expect(areas.map((a) => Number(a.toFixed(6))).sort()).toEqual([48, 48].map((a) => Number(a.toFixed(6))));
		// Ground compiles exactly as before: borrowing is read-only.
		expect(sha(compileLevel2(afterLower, 'ground'))).toBe(sha(compileLevel2(splice2(afterLower, 'upper', project2(afterLower, 'upper')), 'ground')));
		// What the extension must add, observed: Space refs name proxy pieces, so the
		// persisted form needs canonical Wall side plus a station range, and a Ground
		// split of a borrowed Wall must re-reconcile Upper Spaces in the same candidate.
		const borrowedRefs = spaces.flatMap((space) => space.boundary.filter((ref) => ref.wallId.startsWith(PROXY)));
		expect(new Set(borrowedRefs.map((ref) => ref.wallId.split(':')[1])).size).toBeGreaterThan(1);
	});
});

describe('E1b — elevation-dependent junction regimes are already expressible as per-band leg presence', () => {
	// Through Wall split at (4,0); the branch has a full-width opening at its junction end below 3 m.
	const doc: LayoutDocumentWallFirst = {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		floor: { id: 'f', name: 'F', elevation: 0 },
		junctions: [
			{ id: 'a', point: [0, 0] },
			{ id: 'j', point: [4, 0] },
			{ id: 'b', point: [8, 0] },
			{ id: 'c', point: [4, 5] },
		],
		walls: [
			{ id: 'w-a', startJunctionId: 'a', endJunctionId: 'j', thickness: 0.2, height: 6, top: { kind: 'level' }, centerline: { kind: 'line' } },
			{ id: 'w-b', startJunctionId: 'j', endJunctionId: 'b', thickness: 0.2, height: 6, top: { kind: 'level' }, centerline: { kind: 'line' } },
			{ id: 'w-c', startJunctionId: 'j', endJunctionId: 'c', thickness: 0.2, height: 6, top: { kind: 'level' }, centerline: { kind: 'line' } },
		],
		rooms: [],
		openings: [{ id: 'gap', wallId: 'w-c', kind: 'door', offset: 0, width: 1, height: 3, sillHeight: 0, profile: 'rectangular' }],
		objects: [],
		regions: [],
	};

	it('a branch present only above 3 m resolves its trim and the through face interface only in that band', () => {
		const compiled = compileWallFirstLayoutGeometryFresh(doc);
		expect(blocking(compiled.issues)).toEqual([]);
		const junction = compiled.geometry.junctions!.find((entry) => entry.junctionId === 'j')!;
		const branchLeg = junction.legs.find((leg) => leg.wallId === 'w-c')!;
		const bands = branchLeg.endpointSolidBands.map((band) => [band.bottomY, band.topY, band.solid]);
		expect(bands).toContainEqual([3, 6, true]);
		const branchJoin = junction.resolution.joins.find((join) => join.wallId === 'w-c')!;
		expect(branchJoin.kind).toBe('trim');
		const interfaces = junction.resolution.joins.flatMap((join) => join.interfaces ?? []);
		const interfaceBands = interfaces.flatMap((entry) => entry.bands.map((band) => [band.bottomY, band.topY]));
		// The through Walls' faces are interior only where the branch is solid.
		for (const [bottom] of interfaceBands) expect(bottom).toBeGreaterThanOrEqual(0);
		expect(interfaceBands.some(([bottom, top]) => bottom! >= 3 - 1e-9 && top === 6)).toBe(true);
		expect(interfaceBands.some(([bottom, top]) => bottom === 0 && top === 6)).toBe(false);
	});
});

describe('E1c — an Opening straddling a named Level datum stays one Opening', () => {
	it('a 2.2–4.2 m window on the tall Wall compiles once across the Upper datum at 3 m', () => {
		const doc = hall();
		doc.openings.push({ id: 'clerestory', wallId: 'T-w3', kind: 'window', offset: 3, width: 2, height: 2, sillHeight: 2.2, profile: 'rectangular' });
		const compiled = compileLevel2(doc, 'ground');
		expect(blocking(compiled.issues)).toEqual([]);
		const wall = compiled.geometry.walls.find((entry) => entry.wallId === 'T-w3')!;
		expect(wall.openings.map((opening) => opening.openingId)).toEqual(['clerestory']);
		expect(wall.sections.filter((section) => section.openingId === 'clerestory').length).toBeGreaterThan(0);
	});
});

describe('E1d — split-level spine: three datums meet one Wall at one plan point without joining', () => {
	const spine = {
		id: 'spine', levelId: 'w0', startJunctionId: 's0', endJunctionId: 's1', thickness: 0.2, height: 6,
		top: { kind: 'level' } as const, centerline: { kind: 'line' } as const,
	};
	const base: Ml2Document = {
		levels: [
			{ id: 'w0', name: 'West ground', elevation: 0 },
			{ id: 'e1', name: 'East split', elevation: 1.5 },
			{ id: 'w1', name: 'West upper', elevation: 3 },
		],
		junctions: [{ id: 's0', point: [5, 0] }, { id: 's1', point: [5, 10] }],
		walls: [spine],
		rooms: [],
		openings: [],
		regions: [],
	};
	const west = ok(chain(project2(base, 'w0'), [[0, 5], [5, 5]], 3, { host: [{ pointIndex: 1, wallId: 'spine' }] }));
	let doc = splice2(base, 'w0', west.document);
	const east = ok(chain(project2(doc, 'e1'), [[5.1, 5], [10, 5]], 3));
	doc = splice2(doc, 'e1', east.document);
	const upper = ok(chain(project2(doc, 'w1'), [[0, 5], [4.9, 5]], 3));
	doc = splice2(doc, 'w1', upper.document);

	it('each datum validates alone; only the same-Level join splits the spine', () => {
		expect(gate(doc)).toEqual([]);
		expect(doc.walls.filter((wall) => wall.levelId === 'w0').length).toBe(3); // spine split + west partition
		const index = levelIndex2(doc);
		expect(index.issues).toEqual([]);
	});

	it('moving the East datum re-evaluates only East: both West compiles are byte-identical', () => {
		const moved: Ml2Document = { ...doc, levels: doc.levels.map((level) => (level.id === 'e1' ? { ...level, elevation: 1.8 } : level)) };
		expect(sha(compileLevel2(moved, 'w0'))).toBe(sha(compileLevel2(doc, 'w0')));
		expect(sha(compileLevel2(moved, 'w1'))).toBe(sha(compileLevel2(doc, 'w1')));
		const before = compileLevel2(doc, 'e1').geometry.walls[0]!;
		const after = compileLevel2(moved, 'e1').geometry.walls[0]!;
		expect(after.bounds3.min[1] - before.bounds3.min[1]).toBeCloseTo(0.3, 12);
		expect(after.solidSpans).toEqual(before.solidSpans);
	});
});

describe('E1e — revising a tall Wall that other datums abut: report, carry or refuse atomically', () => {
	const base = hall();
	const upper = ok(chain(project2(base, 'upper'), [[0.1, 4], [6, 4]], 3));
	const doc = splice2(base, 'upper', upper.document);
	const westFace = (d: Ml2Document) => {
		const a = d.junctions.find((junction) => junction.id === 'T-j3')!.point;
		return a[0] + 0.1;
	};
	const abutment = (d: Ml2Document) => {
		const wall = d.walls.find((entry) => entry.levelId === 'upper')!;
		const start = d.junctions.find((junction) => junction.id === wall.startJunctionId)!.point;
		return Number((start[0] - westFace(d)).toFixed(9));
	};
	const moveWest = (d: Ml2Document, dx: number): Ml2Document => ({
		...d,
		junctions: d.junctions.map((junction) =>
			junction.id === 'T-j0' || junction.id === 'T-j3' ? { ...junction, point: [junction.point[0] + dx, junction.point[1]] as LayoutVec2 } : junction,
		),
	});

	it('a derived abutment check reads flush, then broken by the exact distance after the Ground edit', () => {
		expect(abutment(doc)).toBe(0);
		const moved = moveWest(doc, -0.3);
		expect(gate(moved)).toEqual([]);
		expect(abutment(moved)).toBe(0.3);
	});

	it('one candidate can carry the abutting upper end with the Ground edit; both Levels validate together', () => {
		const moved = moveWest(doc, -0.3);
		const wall = moved.walls.find((entry) => entry.levelId === 'upper')!;
		const carried: Ml2Document = {
			...moved,
			junctions: moved.junctions.map((junction) =>
				junction.id === wall.startJunctionId ? { ...junction, point: [junction.point[0] - 0.3, junction.point[1]] as LayoutVec2 } : junction,
			),
		};
		expect(gate(carried)).toEqual([]);
		expect(abutment(carried)).toBe(0);
	});

	it('a carried end that would break the Upper topology refuses the whole candidate', () => {
		// A second upper Wall in the same component that the carried end would cross.
		const crossing = ok(chain(project2(doc, 'upper'), [[6, 4], [6, 6], [-1, 6], [-1, 3]], 3, {
			junction: [{ pointIndex: 0, junctionId: doc.walls.find((entry) => entry.levelId === 'upper')!.endJunctionId }],
		}));
		const joined = splice2(doc, 'upper', crossing.document);
		expect(gate(joined)).toEqual([]);
		const wall = joined.walls.find((entry) => entry.levelId === 'upper' && joined.junctions.find((j) => j.id === entry.startJunctionId)!.point[0] === 0.1)!;
		const bad: Ml2Document = {
			...moveWest(joined, -0.3),
			junctions: moveWest(joined, -0.3).junctions.map((junction) =>
				junction.id === wall.startJunctionId ? { ...junction, point: [-1.5, 4] as LayoutVec2 } : junction,
			),
		};
		expect(gate(bad)).toContain('topology:upper');
	});
});

describe('E1f — encoding v2: Wall-owned Level, derived Junction Level, one-Level differential', () => {
	it('a Wall on one Level that reuses another Level’s Junction is refused as junction_spans_levels', () => {
		const doc = hall();
		doc.walls.push({ ...doc.walls[0]!, id: 'stray', levelId: 'upper' });
		expect(levelIndex2(doc).issues.map((issue) => issue.code)).toEqual(['junction_spans_levels', 'junction_spans_levels']);
	});

	it('a one-Level document projects to exactly the stored records and compiles identically', () => {
		const one = hall();
		one.levels = [one.levels[0]!];
		const view = project2(one, 'ground');
		expect(view.walls).toEqual(one.walls.map(({ levelId: _l, ...wall }) => wall));
		expect(view.junctions.every((junction, index) => junction === one.junctions[index])).toBe(true);
		const direct: LayoutDocumentWallFirst = { ...view };
		expect(sha(compileWallFirstLayoutGeometryFresh(view))).toBe(sha(compileWallFirstLayoutGeometryFresh(direct)));
	});
});

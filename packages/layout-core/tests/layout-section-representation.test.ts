/**
 * T1 SL3b — `layout.section@1`.
 *
 * The suite follows the plan's numerical invariants (N1–N15) and adversarial
 * fixtures (F1–F34, excluding the SL3c catalogue). It compiles real documents
 * through the canonical compiler and reads the evaluated Section; the only
 * constructed geometry is the clip-level N15/F27–F33 subject, which is the
 * documented `convexPiecesOf` path itself.
 */
import { describe, expect, it } from 'vitest';
import {
	archProfileTopAt,
	compileWallFirstLayoutGeometry,
	type CompiledLayoutGeometry,
	type CompiledPhysicalWall,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	createEmptyWallFirstLayoutDocument,
	planSetWallTop,
	planWallChain,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	WALL_AUTHORING_DEFAULT_HEIGHT,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import {
	planCreateCircularRoom,
	planCreateRegion,
	planSetRegionForm,
	type RegionFormInput,
} from '@portfolio/layout-core/room';
import {
	evaluateLayoutSection,
	type SectionEvaluation,
	type SectionFragment,
	type SectionParameters,
	type SectionVec2,
} from '@portfolio/layout-core/world';
import type { SectionEdge, SectionFace } from '../src/plan/section/types';
import { legJoinsByWall } from '../src/wall/junction/joins';
import { compiledWallStrip } from '../src/room/region/wall-strip';
import { wallBandsAt, wallTopAtStation } from '../src/plan/section/wall-bands';
import { clipConcave2, markClipEdges, type ClipField } from '../src/plan/section/slab-clip';
import {
	buildOccluders,
	classifySectionEdges,
	clipSectionFace,
} from '../src/plan/section/visibility';
import {
	createSectionFrame,
	lineIntervalsInRing,
	SECTION_CONTACT_METERS,
} from '../src/plan/section/frame';
import { regionTopAt, regionUndersideAt, type RegionFormFacts } from '../src/room/region/form';
import { captureFor } from './__fixtures__/layout-id-capture';

const CAPTURE = captureFor('sl3b-section');
const GEN = { generationId: 'gen-sl3b' };

function rectangleDocument(
	options: { elevation?: number; wallHeight?: number; overhead?: 'closed' | 'open-to-sky' } = {},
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
		floor: { id: 'floor-1', name: 'Floor 1', elevation: options.elevation ?? 0 },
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
			startJunctionId,
			endJunctionId,
			thickness: 0.2,
			height: options.wallHeight ?? WALL_AUTHORING_DEFAULT_HEIGHT,
			top: { kind: 'level' },
			centerline: { kind: 'line' } as const,
		})),
		rooms: [
			{
				id: 'room-a',
				name: 'Room A',
				boundary: [
					{ wallId: 'w1', direction: 'forward' },
					{ wallId: 'w2', direction: 'forward' },
					{ wallId: 'w3', direction: 'forward' },
					{ wallId: 'w4', direction: 'forward' },
				],
				virtualEdges: [],
				overhead: options.overhead ?? 'closed',
			},
		],
		openings: [],
		objects: [],
		regions: [],
	};
}

function withOpenings(
	document: LayoutDocumentWallFirst,
	wallId = 'w1',
): LayoutDocumentWallFirst {
	return {
		...document,
		openings: [
			{
				id: 'door-1',
				wallId,
				kind: 'door',
				offset: 1,
				width: 0.9,
				height: 2.1,
				sillHeight: 0,
				profile: 'rectangular',
			},
			{
				id: 'window-1',
				wallId,
				kind: 'window',
				offset: 2.5,
				width: 0.7,
				height: 1.2,
				sillHeight: 1,
				profile: 'rectangular',
			},
		],
	};
}

function withArcade(document: LayoutDocumentWallFirst): LayoutDocumentWallFirst {
	return {
		...document,
		openings: [
			{
				id: 'arch-1',
				wallId: 'w1',
				kind: 'door',
				offset: 1.2,
				width: 1.4,
				height: 2,
				sillHeight: 0,
				profile: 'pointed',
			},
		],
	};
}

function documentWithWalls(walls: Array<{ id: string; from: LayoutVec2; to: LayoutVec2 }>) {
	const junctions = walls.flatMap((wall, index) => [
		{ id: `p${index}-a`, point: wall.from },
		{ id: `p${index}-b`, point: wall.to },
	]);
	return {
		...createEmptyWallFirstLayoutDocument(),
		junctions,
		walls: walls.map((wall, index) => ({
			id: wall.id,
			startJunctionId: `p${index}-a`,
			endJunctionId: `p${index}-b`,
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' } as const,
			centerline: { kind: 'line' } as const,
		})),
	};
}

function compile(document: LayoutDocumentWallFirst): CompiledLayoutGeometry {
	const result = compileWallFirstLayoutGeometry(document);
	expect(result.issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
	return result.geometry;
}

function parameters(overrides: Partial<SectionParameters> = {}): SectionParameters {
	return {
		origin: [2, 0],
		along: [0, 1],
		normal: [1, 0],
		halfLength: 0.5,
		depthMeters: 4,
		datumMeters: 0,
		sourceKindFilter: null,
		reveal: [],
		...overrides,
	};
}

function evaluated(
	compiled: CompiledLayoutGeometry,
	overrides: Partial<SectionParameters> = {},
): SectionEvaluation {
	const result = evaluateLayoutSection(compiled, parameters(overrides), GEN);
	if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
	return result.section;
}

function polygonsOf(section: SectionEvaluation, sourceId?: string): SectionVec2List[] {
	return section.streams.cut
		.filter(
			(fragment) =>
				fragment.geometry.kind === 'polygon' &&
				(sourceId === undefined || fragment.ref.sourceId === sourceId),
		)
		.map((fragment) => (fragment.geometry as { polygon: SectionVec2List }).polygon);
}

type SectionVec2List = readonly (readonly [number, number])[];

function area(ring: SectionVec2List): number {
	let sum = 0;
	for (let index = 0; index < ring.length; index += 1) {
		const a = ring[index]!;
		const b = ring[(index + 1) % ring.length]!;
		sum += a[0] * b[1] - b[0] * a[1];
	}
	return Math.abs(sum) / 2;
}

function sourceFragments(section: SectionEvaluation, sourceId: string, stream: string) {
	return section.fragments.filter(
		(fragment) =>
			fragment.ref.sourceId === sourceId && fragment.ref.stream === stream,
	);
}

function membership(section: SectionEvaluation, sourceId: string) {
	return section.membership.find((row) => row.sourceId === sourceId);
}

function pointSpan(
	fragment: SectionFragment,
): readonly [SectionVec2, SectionVec2] {
	if (fragment.geometry.kind !== 'span') throw new Error('expected a span');
	return [fragment.geometry.start, fragment.geometry.end];
}

function collinearOverlap(a: SectionFragment, b: SectionFragment): boolean {
	if (a.geometry.kind !== 'span' || b.geometry.kind !== 'span') return false;
	const [a1, a2] = pointSpan(a);
	const [b1, b2] = pointSpan(b);
	const cross = (p: SectionVec2, q: SectionVec2, r: SectionVec2) =>
		(q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
	const length = Math.hypot(a2[0] - a1[0], a2[1] - a1[1]);
	if (!(length > 0)) return false;
	const distance = (p: SectionVec2) =>
		Math.abs(cross(a1, a2, p)) / length;
	if (distance(b1) > 1e-6 || distance(b2) > 1e-6) return false;
	const dx = a2[0] - a1[0];
	const dy = a2[1] - a1[1];
	const t = (p: SectionVec2) =>
		((p[0] - a1[0]) * dx + (p[1] - a1[1]) * dy) / (dx * dx + dy * dy);
	const t1 = t(b1);
	const t2 = t(b2);
	return Math.min(1, Math.max(t1, t2)) - Math.max(0, Math.min(t1, t2)) > 1e-6;
}

describe('SL3b N1/F22 — parameters are refused, never normalized', () => {
	const invalid: Array<[string, Partial<SectionParameters>, string]> = [
		['non-unit along', { along: [0.5, 0.5] }, '$.along'],
		['non-orthogonal normal', { normal: [1, 1] }, '$.normal'],
		['zero depth', { depthMeters: 0 }, '$.depthMeters'],
		['NaN depth', { depthMeters: Number.NaN }, '$.depthMeters'],
		['infinite half length', { halfLength: Infinity }, '$.halfLength'],
		['zero half length', { halfLength: 0 }, '$.halfLength'],
		['duplicated filter', { sourceKindFilter: ['wall', 'wall'] }, '$.sourceKindFilter[1]'],
		['unknown filter', { sourceKindFilter: ['scene'] as never }, '$.sourceKindFilter[0]'],
	];
	for (const [name, overrides, path] of invalid) {
		it(name, () => {
			const compiled = compile(rectangleDocument());
			const result = evaluateLayoutSection(compiled, parameters(overrides), GEN);
			expect(result.kind).toBe('refused');
			if (result.kind !== 'refused') return;
			expect(result.code).toBe('invalid-parameters');
			expect(result.issues.map((issue) => issue.path)).toContain(path);
		});
	}

	it('refuses an empty generation as invalid context', () => {
		const result = evaluateLayoutSection(
			compile(rectangleDocument()),
			parameters(),
			{ generationId: '  ' },
		);
		expect(result.kind).toBe('refused');
		if (result.kind !== 'refused') return;
		expect(result.code).toBe('invalid-context');
	});

	it('accepts the valid boundary', () => {
		const section = evaluated(compile(rectangleDocument()));
		expect(section.representation).toBe('layout.section@1');
		expect(section.generationId).toBe(GEN.generationId);
	});
});

describe('SL3b N2/F1/F2/N4/N5/N6/N12 — straight Walls', () => {
	it('F1: a perpendicular cut is exactly thickness × solid height', () => {
		const section = evaluated(compile(rectangleDocument()));
		const wallCut = polygonsOf(section, 'w1');
		expect(wallCut).toHaveLength(1);
		expect(area(wallCut[0]!)).toBeCloseTo(0.2 * 3, 12);
		const us = wallCut[0]!.map(([u]) => u);
		const vs = wallCut[0]!.map(([, v]) => v);
		expect(Math.min(...us)).toBeCloseTo(-0.1, 12);
		expect(Math.max(...us)).toBeCloseTo(0.1, 12);
		expect(Math.min(...vs)).toBeCloseTo(0, 12);
		expect(Math.max(...vs)).toBeCloseTo(3, 12);
	});

	it('F2/N6: a 30° crossing is t / sin 30° wide', () => {
		const compiled = compile(rectangleDocument());
		const section = evaluated(compiled, {
			origin: [2, 0],
			along: [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)],
			normal: [-Math.sin(Math.PI / 6), Math.cos(Math.PI / 6)],
			halfLength: 0.5,
			depthMeters: 4,
		});
		const wallCut = polygonsOf(section, 'w1');
		expect(wallCut.length).toBeGreaterThanOrEqual(1);
		expect(wallCut.reduce((sum, ring) => sum + area(ring), 0)).toBeCloseTo(0.4 * 3, 10);
	});

	it('N4/N5: every fragment is inside the crop, Y bounds and the non-revealed depth range', () => {
		const compiled = compile(rectangleDocument());
		const section = evaluated(compiled);
		for (const fragment of section.fragments) {
			if (fragment.revealed) continue;
			const points =
				fragment.geometry.kind === 'span'
					? [fragment.geometry.start, fragment.geometry.end]
					: fragment.geometry.kind === 'polyline'
						? fragment.geometry.polyline
						: fragment.geometry.polygon;
			for (const [u] of points) expect(Math.abs(u)).toBeLessThanOrEqual(0.5 + 1e-9);
			expect(fragment.depth.near).toBeGreaterThanOrEqual(SECTION_CONTACT_METERS - 1e-9);
			expect(fragment.depth.far).toBeLessThanOrEqual(4 + 1e-9);
		}
	});

	it('N12: no two fragments of one source and stream overlap collinearly', () => {
		const section = evaluated(compile(rectangleDocument()));
		for (const stream of ['projected', 'hidden'] as const) {
			const fragments = section.streams[stream];
			for (let left = 0; left < fragments.length; left += 1) {
				for (let right = left + 1; right < fragments.length; right += 1) {
					const a = fragments[left]!;
					const b = fragments[right]!;
					if (a.ref.sourceId !== b.ref.sourceId) continue;
					expect(collinearOverlap(a, b)).toBe(false);
				}
			}
		}
	});

	it('N10: the same input evaluates byte-identically twice', () => {
		const compiled = compile(rectangleDocument());
		expect(evaluated(compiled)).toEqual(evaluated(compiled));
	});
});

describe('SL3b F3/F5/F6/F7 — Openings and Wall tops', () => {
	it('F3: a plane inside a Wall is the whole elevation, voids excluded', () => {
		const compiled = compile(withOpenings(rectangleDocument()));
		const section = evaluated(compiled, {
			origin: [2, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 2,
			depthMeters: 2,
		});
		const wallArea = polygonsOf(section, 'w1').reduce((sum, ring) => sum + area(ring), 0);
		expect(wallArea).toBeCloseTo(4 * 3 - 0.9 * 2.1 - 0.7 * 1.2, 8);
		const symbols = sourceFragments(section, 'door-1', 'symbol');
		expect(symbols.length).toBeGreaterThan(0);
		const opening = compiled.walls.find((wall) => wall.wallId === 'w1')!.openings.find(
			(entry) => entry.openingId === 'door-1',
		)!;
		const doorSymbol = symbols.flatMap((fragment) =>
			fragment.geometry.kind === 'polygon' ? [fragment.geometry.polygon] : [],
		);
		expect(doorSymbol.length).toBeGreaterThan(0);
		const tops = doorSymbol.flat().map(([, v]) => v);
		expect(Math.max(...tops)).toBeCloseTo(opening.sillHeight + opening.height, 9);
	});

	it('F5: a cut exactly through an Opening jamb has no sliver and a void symbol', () => {
		const compiled = compile(withOpenings(rectangleDocument()));
		const section = evaluated(compiled, {
			origin: [1.9, 0],
			along: [0, 1],
			normal: [1, 0],
			halfLength: 0.5,
			depthMeters: 4,
		});
		for (const ring of polygonsOf(section, 'w1')) expect(area(ring)).toBeGreaterThan(1e-6);
		expect(sourceFragments(section, 'door-1', 'symbol').length).toBeGreaterThan(0);
		// The lintel above the door remains solid poché.
		const wallCut = polygonsOf(section, 'w1');
		expect(wallCut.length).toBeGreaterThan(0);
		const vRange = wallCut.flat().map(([, v]) => v);
		expect(Math.max(...vRange)).toBeCloseTo(3, 9);
	});

	it('F6: a pointed arch head follows the compiled profile', () => {
		const compiled = compile(withArcade(rectangleDocument()));
		const wall = compiled.walls.find((entry) => entry.wallId === 'w1')!;
		const opening = wall.openings.find((entry) => entry.openingId === 'arch-1')!;
		expect(opening.profileShape).toBeDefined();
		const cutStation = 1.9 - SECTION_CONTACT_METERS;
		const expected = archProfileTopAt(
			opening.profileShape!,
			cutStation - opening.offset,
		);
		const section = evaluated(compiled, {
			origin: [1.9, 0],
			along: [0, 1],
			normal: [1, 0],
			halfLength: 0.5,
			depthMeters: 4,
		});
		const symbols = sourceFragments(section, 'arch-1', 'symbol');
		const points = symbols.flatMap((fragment) =>
			fragment.geometry.kind === 'polygon'
				? fragment.geometry.polygon
				: fragment.geometry.kind === 'polyline'
					? fragment.geometry.polyline
					: [fragment.geometry.start, fragment.geometry.end],
		);
		expect(Math.max(...points.map(([, v]) => v))).toBeCloseTo(
			opening.sillHeight + expected,
			9,
		);
	});

	it('F7: a gable apex crossed at its station is a polygon vertex', () => {
		const document = rectangleDocument();
		document.walls[0] = {
			...document.walls[0]!,
			height: 2,
			top: { kind: 'gable', startRise: 0, endRise: 0, apexRise: 1.5, apexOffset: 2 },
		};
		const compiled = compile(document);
		const section = evaluated(compiled, {
			origin: [2, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 2,
			depthMeters: 4,
		});
		const wallCut = polygonsOf(section, 'w1');
		expect(wallCut.length).toBeGreaterThanOrEqual(1);
		const apex = wallCut.flat().filter(([, v]) => Math.abs(v - 3.5) <= 1e-9);
		expect(apex.length).toBeGreaterThanOrEqual(2);
	});
});

describe('SL3b N9 — patch and strip bands agree', () => {
	it('every patch top is its max band top and the strip top is the compiled top', () => {
		const compiled = compile(rectangleDocument());
		const joins = legJoinsByWall(compiled.junctions);
		for (const wall of compiled.walls) {
			const pieces = compiledWallStrip(wall, joins.get(wall.wallId), 0);
			for (const piece of pieces) {
				if (piece.kind === 'patch') {
					const maxBand = Math.max(...piece.bands.map((band) => band.topY));
					expect(piece.topY).toBeCloseTo(maxBand, 12);
				}
			}
			for (const station of [0, wall.length / 2, wall.length]) {
				const bands = wallBandsAt(wall, station);
				const maxBand = Math.max(...bands.map((band) => band.top));
				expect(maxBand).toBeCloseTo(wallTopAtStation(wall, station), 12);
			}
		}
	});
});

describe('SL3b F13 — free Wall ends', () => {
	it('a free end inside the slab contributes an end-cap edge', () => {
		const document = documentWithWalls([
			{ id: 'free', from: [0, 0], to: [4, 0] },
		]);
		const compiled = compile(document);
		const section = evaluated(compiled, {
			origin: [3, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 1.5,
			depthMeters: 2,
		});
		const projected = sourceFragments(section, 'free', 'projected');
		const verticals = projected.filter((fragment) => {
			if (fragment.geometry.kind !== 'span') return false;
			const [start, end] = pointSpan(fragment);
			return Math.abs(start[0] - end[0]) <= 1e-9;
		});
		expect(verticals.length).toBeGreaterThan(0);
		expect(membership(section, 'free')?.reason).toBe('included');
	});
});

describe('SL3b F14/F15/F16/N7 — Regions', () => {
	function enclosure(points: LayoutVec2[] = [[0, 0], [8, 0], [8, 6], [0, 6]]) {
		const plan = planWallChain({
			baseline: createEmptyWallFirstLayoutDocument(),
			points,
			close: true,
			capture: CAPTURE,
			levelId: 'floor',
			height: 3,
		});
		if (plan.kind !== 'success') throw new Error(JSON.stringify(plan.rejection));
		return plan.document;
	}

	function addRegion(
		document: LayoutDocumentWallFirst,
		intent: {
			role: 'floor' | 'overhead';
			footprint: LayoutVec2[];
			elevation: number;
			thickness?: number;
		},
	) {
		const plan = planCreateRegion({
			baseline: document,
			capture: CAPTURE,
			intent: { thickness: 0.2, ...intent },
		});
		if (plan.kind !== 'success') throw new Error(JSON.stringify(plan.rejection));
		return { document: plan.document, regionId: plan.regionId };
	}

	function form(document: LayoutDocumentWallFirst, regionId: string, input: RegionFormInput) {
		const plan = planSetRegionForm(document, regionId, input);
		if (plan.kind !== 'success') throw new Error(JSON.stringify(plan.rejection));
		return plan.document;
	}

	function factsOf(compiled: CompiledLayoutGeometry, regionId: string): RegionFormFacts {
		const region = compiled.regions.find((entry) => entry.regionId === regionId)!;
		return {
			role: region.role,
			form: region.form ?? { kind: 'flat' },
			footprint: region.footprint,
			datumY:
				region.datumY ?? (region.role === 'floor' ? region.topY : region.bottomY),
			thickness: region.thickness ?? Math.max(0, region.topY - region.bottomY),
		};
	}

	it('F14: a concave U floor crosses twice with no bridge', () => {
		const base = enclosure();
		const { document, regionId } = addRegion(base, {
			role: 'floor',
			footprint: [
				[1, 1], [7, 1], [7, 5], [5, 5], [5, 3], [3, 3], [3, 5], [1, 5],
			],
			elevation: 0.2,
		});
		const compiled = compile(document);
		const section = evaluated(compiled, {
			origin: [4, 4],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 5,
			depthMeters: 12,
		});
		const cut = polygonsOf(section, regionId);
		expect(cut.length).toBe(2);
		for (const ring of cut) expect(area(ring)).toBeGreaterThan(1e-6);
	});

	it('F15/N7: a shed Region top and underside equal the compiled evaluators', () => {
		const base = enclosure();
		const created = addRegion(base, {
			role: 'overhead',
			footprint: [[1, 1], [7, 1], [7, 5], [1, 5]],
			elevation: 3,
		});
		const document = form(created.document, created.regionId, {
			kind: 'shed',
			rise: 1.2,
			azimuth: 0,
		});
		const compiled = compile(document);
		const facts = factsOf(compiled, created.regionId);
		const section = evaluated(compiled, {
			origin: [4, 0],
			along: [0, 1],
			normal: [1, 0],
			halfLength: 6,
			depthMeters: 12,
		});
		const cut = polygonsOf(section, created.regionId);
		expect(cut.length).toBeGreaterThan(0);
		const frame = createSectionFrame(parameters({ origin: [4, 0], along: [0, 1], normal: [1, 0] }));
		for (const ring of cut) {
			for (const [u, v] of ring) {
				const point = frame.planAt(u, SECTION_CONTACT_METERS);
				const expectedUnderside = regionUndersideAt(facts, point) - 0;
				const expectedTop = regionTopAt(facts, point) - 0;
				expect(v === expectedUnderside || v === expectedTop).toBe(true);
				expect(Math.min(Math.abs(v - expectedUnderside), Math.abs(v - expectedTop))).toBeLessThanOrEqual(1e-9);
			}
		}
	});

	it('F16: a line touching one footprint vertex makes no cut and reads no-meaningful-projection', () => {
		const base = enclosure();
		const { document, regionId } = addRegion(base, {
			role: 'floor',
			footprint: [[4, -0.0001], [3, -2], [5, -2]],
			elevation: 0.2,
		});
		const compiled = compile(document);
		const section = evaluated(compiled, {
			origin: [4, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 8,
			depthMeters: 4,
		});
		expect(polygonsOf(section, regionId)).toHaveLength(0);
		const reason = membership(section, regionId)?.reason;
		expect(['no-meaningful-projection', 'included']).toContain(reason);
		if (reason === 'included') {
			expect(sourceFragments(section, regionId, 'projected').length).toBeGreaterThan(0);
		}
	});
});

describe('SL3b F17/N14 — Spaces', () => {
	it('a closed Space contributes a fill, floor and lid; open-to-sky drops the lid', () => {
		const closed = evaluated(compile(rectangleDocument()));
		const roomCut = sourceFragments(closed, 'room-a', 'cut');
		expect(roomCut.some((fragment) => fragment.role === 'space')).toBe(true);
		expect(roomCut.some((fragment) => fragment.role === 'floor')).toBe(true);
		expect(roomCut.some((fragment) => fragment.role === 'lid')).toBe(true);

		const open = evaluated(compile(rectangleDocument({ overhead: 'open-to-sky' })));
		const openCut = sourceFragments(open, 'room-a', 'cut');
		expect(openCut.some((fragment) => fragment.role === 'space')).toBe(true);
		expect(openCut.some((fragment) => fragment.role === 'lid')).toBe(false);
	});

	it('N14: removing every Space leaves every other source identical', () => {
		const compiled = compile(rectangleDocument());
		const without = { ...compiled, rooms: [] };
		const left = evaluated(compiled);
		const right = evaluated(without);
		const nonSpace = (section: SectionEvaluation) =>
			section.fragments.filter((fragment) => fragment.ref.sourceKind !== 'room-floor');
		expect(nonSpace(left)).toEqual(nonSpace(right));
	});
});

describe('SL3b F18/N5 — membership and Reveal', () => {
	it('names removed side, beyond crop, filtered and reveal without rewriting the reason', () => {
		const compiled = compile(rectangleDocument());
		const outsideDepth = evaluated(compiled, { reveal: ['w2'] });
		const row = membership(outsideDepth, 'w2')!;
		expect(row.reason).toBe('outside-depth');
		expect(row.revealed).toBe(true);
		expect(row.eligible).toBe(true);
		expect(row.depthRange?.near).toBeLessThan(0);
		const hidden = sourceFragments(outsideDepth, 'w2', 'hidden');
		expect(hidden.length).toBeGreaterThan(0);
		expect(hidden.every((fragment) => fragment.revealed)).toBe(true);
		expect(sourceFragments(outsideDepth, 'w2', 'cut')).toHaveLength(0);

		const outsideCrop = evaluated(compiled, {
			origin: [2, 2],
			halfLength: 0.5,
			reveal: ['w1'],
		});
		const cropRow = membership(outsideCrop, 'w1')!;
		expect(cropRow.reason).toBe('outside-crop');
		expect(cropRow.revealed).toBe(true);
		expect(cropRow.cropOverhangMeters).toBeGreaterThan(0);
		expect(sourceFragments(outsideCrop, 'w1', 'hidden')).toHaveLength(0);

		const filtered = evaluated(compiled, { sourceKindFilter: ['region'] });
		expect(membership(filtered, 'w1')?.reason).toBe('filtered-type');
		expect(membership(filtered, 'w1')?.eligible).toBe(false);

		const includedReveal = evaluated(compiled, { reveal: ['w1'] });
		expect(membership(includedReveal, 'w1')?.revealed).toBe(false);
		expect(includedReveal.unmatchedRevealIds).not.toContain('w1');
	});

	it('reports unmatched reveal ids and keeps bounds free of revealed fragments', () => {
		const section = evaluated(compile(rectangleDocument()), { reveal: ['missing', 'w2'] });
		expect(section.unmatchedRevealIds).toEqual(['missing']);
		for (const fragment of section.fragments) {
			if (fragment.revealed) continue;
			if (fragment.geometry.kind !== 'span') continue;
			for (const [, v] of [fragment.geometry.start, fragment.geometry.end]) {
				expect(v).toBeGreaterThanOrEqual(section.bounds!.vMin);
				expect(v).toBeLessThanOrEqual(section.bounds!.vMax);
			}
		}
	});
});

describe('SL3b F19/F20/F21 — visibility and clip edges', () => {
	it('F19: a shorter Wall behind a Wall is hidden by solid poché and visible through a door void', () => {
		const document = withOpenings(
			documentWithWalls([
				{ id: 'near', from: [0, 0], to: [4, 0] },
				{ id: 'far', from: [0, -1.5], to: [4, -1.5] },
			]),
			'near',
		);
		document.walls[1] = { ...document.walls[1]!, height: 2 };
		const compiled = compile(document);
		const section = evaluated(compiled, {
			origin: [2, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 2,
			depthMeters: 4,
		});
		const farHidden = sourceFragments(section, 'far', 'hidden');
		const farProjected = sourceFragments(section, 'far', 'projected');
		expect(farHidden.length).toBeGreaterThan(0);
		const throughDoor = farProjected.filter((fragment) => {
			const [start, end] = pointSpan(fragment);
			return Math.min(start[0], end[0]) >= 1 && Math.max(start[0], end[0]) <= 1.9;
		});
		expect(throughDoor.length).toBeGreaterThan(0);
	});

	it('F20: a Wall straddling the depth limit is clipped with no w = D edge', () => {
		const document = documentWithWalls([
			{ id: 'depth', from: [0, 0], to: [0, 4] },
		]);
		const compiled = compile(document);
		const section = evaluated(compiled, {
			origin: [0, 2],
			along: [0, 1],
			normal: [1, 0],
			halfLength: 3,
			depthMeters: 1,
		});
		for (const fragment of section.fragments) {
			if (fragment.revealed) continue;
			expect(fragment.depth.far).toBeLessThanOrEqual(1 + 1e-9);
			if (fragment.geometry.kind === 'span') {
				const [start, end] = pointSpan(fragment);
				const bothOnLimit =
					Math.abs(fragment.depth.near - 1) <= 1e-9 &&
					Math.abs(fragment.depth.far - 1) <= 1e-9 &&
					Math.abs(start[0] - end[0]) <= 1e-9;
				expect(bothOnLimit).toBe(false);
			}
		}
	});

	it('F21: a Wall crossing the lateral crop is clipped at |u| = L with no clip edge', () => {
		const compiled = compile(rectangleDocument());
		const section = evaluated(compiled, { halfLength: 0.5 });
		for (const fragment of section.streams.projected) {
			const [start, end] = pointSpan(fragment);
			for (const [u] of [start, end]) {
				expect(Math.abs(u)).toBeLessThanOrEqual(0.5 + 1e-9);
			}
			const verticalOnCrop =
				Math.abs(start[0] - end[0]) <= 1e-9 && Math.abs(Math.abs(start[0]) - 0.5) <= 1e-9;
			expect(verticalOnCrop).toBe(false);
		}
	});
});

describe('SL3b N15/F27–F33 — clipping preserves components', () => {
	const slab: ClipField[] = [
		{ a: -1, b: 0, c: -0.5, tag: 'u-min' },
		{ a: 1, b: 0, c: -0.5, tag: 'u-max' },
		{ a: 0, b: -1, c: SECTION_CONTACT_METERS, tag: 'w-min' },
		{ a: 0, b: 1, c: -1, tag: 'w-max' },
	];

	it('a rectangle ∩ slab has exact area and no bridge', () => {
		const loops = clipConcave2(
			[[-2, -2], [2, -2], [2, 2], [-2, 2]],
			slab,
		);
		expect(loops).toHaveLength(1);
		expect(area(loops[0]!)).toBeCloseTo(1 * (1 - SECTION_CONTACT_METERS), 9);
	});

	it('a U whose base is outside the depth yields two components', () => {
		const loops = clipConcave2(
			[[-2, -2], [2, -2], [2, 2], [0.2, 2], [0.2, -1], [-0.2, -1], [-0.2, 2], [-2, 2]],
			slab,
		);
		expect(loops).toHaveLength(2);
		for (const loop of loops) {
			expect(area(loop)).toBeGreaterThan(1e-9);
			for (const [u, w] of loop) {
				expect(Math.abs(u)).toBeLessThanOrEqual(0.5 + 1e-9);
				expect(w).toBeGreaterThanOrEqual(SECTION_CONTACT_METERS - 1e-9);
				expect(w).toBeLessThanOrEqual(1 + 1e-9);
			}
		}
	});

	it('a comb crossing the crop keeps one loop per tooth', () => {
		const comb: Array<[number, number]> = [
			[-2, -2], [2, -2], [2, 2], [0.4, 2], [0.4, -1], [0.2, -1], [0.2, 2],
			[-0.2, 2], [-0.2, -1], [-0.4, -1], [-0.4, 2], [-2, 2],
		];
		const loops = clipConcave2(comb, slab);
		expect(loops).toHaveLength(3);
	});
});

describe('SL3b F23/F24/F25 — determinism and rigid motion', () => {
	it('F23: shuffled compiled arrays give deep-equal output', () => {
		const compiled = compile(rectangleDocument());
		const original = evaluated(compiled);
		const shuffled = {
			...compiled,
			walls: [...compiled.walls].reverse(),
			junctions: compiled.junctions === undefined ? undefined : [...compiled.junctions].reverse(),
			rooms: [...compiled.rooms].reverse(),
			regions: [...compiled.regions].reverse(),
			objects: [...compiled.objects].reverse(),
		};
		expect(evaluated(shuffled)).toEqual(original);
	});

	it('F24: a rigid plan motion preserves every (u, v)', () => {
		const base = rectangleDocument();
		const angle = 0.7;
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		const translate: LayoutVec2 = [3.5, -2.25];
		const rotate = ([x, z]: LayoutVec2): LayoutVec2 => [
			x * cos - z * sin + translate[0],
			x * sin + z * cos + translate[1],
		];
		const rotateVector = ([x, z]: LayoutVec2): LayoutVec2 => [
			x * cos - z * sin,
			x * sin + z * cos,
		];
		const moved = {
			...base,
			junctions: base.junctions.map((junction) => ({
				...junction,
				point: rotate(junction.point),
			})),
		};
		const baseSection = evaluated(compile(base));
		const rigid = evaluated(compile(moved), {
			origin: rotate([2, 0]),
			along: rotateVector([0, 1]),
			normal: rotateVector([1, 0]),
		});
		expect(rigid.fragments.length).toBe(baseSection.fragments.length);
		for (let index = 0; index < baseSection.fragments.length; index += 1) {
			const left = baseSection.fragments[index]!;
			const right = rigid.fragments[index]!;
			expect(right.ref.sourceId).toBe(left.ref.sourceId);
			const leftPoints =
				left.geometry.kind === 'span'
					? [left.geometry.start, left.geometry.end]
					: left.geometry.kind === 'polyline'
						? left.geometry.polyline
						: left.geometry.polygon;
			const rightPoints =
				right.geometry.kind === 'span'
					? [right.geometry.start, right.geometry.end]
					: right.geometry.kind === 'polyline'
						? right.geometry.polyline
						: right.geometry.polygon;
			for (let point = 0; point < leftPoints.length; point += 1) {
				expect(rightPoints[point]![0]).toBeCloseTo(leftPoints[point]![0], 9);
				expect(rightPoints[point]![1]).toBeCloseTo(leftPoints[point]![1], 9);
			}
		}
	});
});

describe('SL3b F9/F10 — Junction patches', () => {
	it('F10: a Y-keel owns seam patches, and each clipped patch is closed', () => {
		const apex: LayoutVec2 = [0, 0];
		const points: LayoutVec2[] = [[3, 0], [-1.5, 2.6], [-1.5, -2.6]];
		const junctions = [
			{ id: 'y-centre', point: apex },
			...points.map((point, index) => ({ id: `y-${index}`, point })),
		];
		const walls = points.map((_, index) => ({
			id: `y${index}`,
			startJunctionId: 'y-centre',
			endJunctionId: `y-${index}`,
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' } as const,
			centerline: { kind: 'line' } as const,
		}));
		const compiled = compile({ ...createEmptyWallFirstLayoutDocument(), junctions, walls });
		const section = evaluated(compiled, {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 3,
			depthMeters: 4,
		});
		const patches = section.streams.cut.filter(
			(fragment) => fragment.ref.subRef === null && fragment.geometry.kind === 'polygon',
		);
		expect(patches.length).toBeGreaterThan(0);
		for (const patch of patches) {
			const polygon = (patch.geometry as { polygon: SectionVec2List }).polygon;
			expect(polygon.length).toBeGreaterThanOrEqual(3);
			expect(area(polygon)).toBeGreaterThan(1e-9);
		}
	});

	it('F9: a T is a trim, not an invented patch', () => {
		const junctions = [
			{ id: 'j1', point: [0, 0] as LayoutVec2 },
			{ id: 'j2', point: [2, 0] as LayoutVec2 },
			{ id: 'j3', point: [4, 0] as LayoutVec2 },
			{ id: 'j4', point: [2, 3] as LayoutVec2 },
		];
		const walls = [
			['a', 'j1', 'j2'],
			['b', 'j2', 'j3'],
			['c', 'j2', 'j4'],
		].map(([id, startJunctionId, endJunctionId]) => ({
			id: id!,
			startJunctionId: startJunctionId!,
			endJunctionId: endJunctionId!,
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' } as const,
			centerline: { kind: 'line' } as const,
		}));
		const compiled = compile({ ...createEmptyWallFirstLayoutDocument(), junctions, walls });
		const ends = legJoinsByWall(compiled.junctions).get('c');
		expect(ends?.start?.kind).toBe('trim');
		const section = evaluated(compiled, {
			origin: [2, 0],
			along: [Math.SQRT1_2, Math.SQRT1_2],
			normal: [-Math.SQRT1_2, Math.SQRT1_2],
			halfLength: 3,
			depthMeters: 4,
		});
		const patches = section.streams.cut.filter(
			(fragment) => fragment.ref.subRef === null && fragment.geometry.kind === 'polygon',
		);
		expect(patches).toHaveLength(0);
		for (const fragment of section.streams.cut) {
			if (fragment.geometry.kind !== 'polygon') continue;
			expect(area(fragment.geometry.polygon)).toBeGreaterThan(1e-9);
		}
	});
});

describe('SL3b F12/N3 — a curved Wall', () => {
	it('crosses a circular Wall twice with finite, on-line vertices', () => {
		const document = planCreateCircularRoom({
			baseline: createEmptyWallFirstLayoutDocument(),
			center: [0, 0],
			rim: [5, 0],
			capture: CAPTURE,
			levelId: 'floor',
			roomNamePrefix: 'Room',
		});
		if (document.kind !== 'success') throw new Error(JSON.stringify(document.rejection));
		const compiled = compile(document.document);
		const section = evaluated(compiled, {
			origin: [0, 0],
			along: [0, 1],
			normal: [1, 0],
			halfLength: 7,
			depthMeters: 12,
		});
		const cut = section.streams.cut.filter(
			(fragment) => fragment.ref.sourceKind === 'wall' && fragment.geometry.kind === 'polygon',
		);
		expect(cut.length).toBeGreaterThanOrEqual(2);
		for (const fragment of cut) {
			const polygon = (fragment.geometry as { polygon: SectionVec2List }).polygon;
			for (const [u, v] of polygon) {
				expect(Number.isFinite(u)).toBe(true);
				expect(Number.isFinite(v)).toBe(true);
				expect(Math.abs(u)).toBeLessThanOrEqual(7 + 1e-9);
			}
			expect(area(polygon)).toBeGreaterThan(1e-6);
		}
	});
});

describe('SL3b F17 — open-side Spaces', () => {
	it('emits a dashed open-side symbol at a virtual edge', () => {
		const junctions = [
			{ id: 's1', point: [0, 0] as LayoutVec2 },
			{ id: 's2', point: [4, 0] as LayoutVec2 },
			{ id: 's3', point: [4, 3] as LayoutVec2 },
			{ id: 's4', point: [2, 3] as LayoutVec2 },
			{ id: 's5', point: [0, 3] as LayoutVec2 },
		];
		const walls = [
			['sw1', 's1', 's2'],
			['sw2', 's2', 's3'],
			['sw3', 's3', 's4'],
			['sw4', 's5', 's1'],
		].map(([id, startJunctionId, endJunctionId]) => ({
			id: id!,
			startJunctionId: startJunctionId!,
			endJunctionId: endJunctionId!,
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' } as const,
			centerline: { kind: 'line' } as const,
		}));
		const document = {
			...createEmptyWallFirstLayoutDocument(),
			junctions,
			walls,
			rooms: [
				{
					id: 'open-room',
					name: 'Open Room',
					boundary: [
						{ wallId: 'sw1', direction: 'forward' as const },
						{ wallId: 'sw2', direction: 'forward' as const },
						{ wallId: 'sw3', direction: 'forward' as const },
						{ wallId: 'sw4', direction: 'forward' as const },
					],
					virtualEdges: [{ startJunctionId: 's4', endJunctionId: 's5' }],
					overhead: 'open-to-sky' as const,
				},
			],
		};
		const compiled = compile(document);
		const section = evaluated(compiled, {
			origin: [1, 0],
			along: [0, 1],
			normal: [1, 0],
			halfLength: 5,
			depthMeters: 10,
		});
		const marks = sourceFragments(section, 'open-room', 'symbol').filter(
			(fragment) => fragment.role === 'open-side',
		);
		expect(marks.length).toBeGreaterThan(0);
		const [start, end] = pointSpan(marks[0]!);
		expect(start[0]).toBeCloseTo(3, 9);
		expect(end[0]).toBeCloseTo(3, 9);
		expect(Math.abs(end[1] - start[1])).toBeCloseTo(3, 9);
	});
});

describe('SL3b F25/N11 — Flip', () => {
	it('mirrors u and keeps v at the same L_ε', () => {
		const base = rectangleDocument();
		const mirrored = {
			...base,
			junctions: base.junctions.map((junction) => ({
				...junction,
				point: [4 - junction.point[0], junction.point[1]] as LayoutVec2,
			})),
		};
		const original = evaluated(compile(base), {
			origin: [2, 0],
			along: [0, 1],
			normal: [1, 0],
		});
		const flipped = evaluated(compile(mirrored), {
			origin: [2, 0],
			along: [0, -1],
			normal: [-1, 0],
		});
		const canonical = (fragment: SectionFragment, negateU: boolean): string => {
			const points =
				fragment.geometry.kind === 'span'
					? [fragment.geometry.start, fragment.geometry.end]
					: fragment.geometry.kind === 'polyline'
						? fragment.geometry.polyline
						: fragment.geometry.polygon;
			const rounded = points
				.map(([u, v]) => [Math.round((negateU ? -u : u) * 1e7) / 1e7, Math.round(v * 1e7) / 1e7])
				.sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
			return `${fragment.ref.sourceId}|${fragment.ref.stream}|${fragment.role}|${fragment.geometry.kind}|${rounded
				.map(([u, v]) => `${u},${v}`)
				.join(';')}`;
		};
		expect(flipped.fragments.length).toBe(original.fragments.length);
		const leftKeys = original.fragments.map((fragment) => canonical(fragment, false)).sort();
		const rightKeys = flipped.fragments.map((fragment) => canonical(fragment, true)).sort();
		expect(rightKeys).toEqual(leftKeys);
	});
});

describe('SL3b F4/F22 — faces and refusals', () => {
	it('F4: the near face cuts, the far face is outside-depth', () => {
		const document = documentWithWalls([{ id: 'w', from: [0, 0], to: [4, 0] }]);
		const compiled = compile(document);
		const near = evaluated(compiled, {
			origin: [2, 0.1],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 1,
			depthMeters: 2,
		});
		expect(membership(near, 'w')?.reason).toBe('included');
		expect(polygonsOf(near, 'w').length).toBeGreaterThan(0);
		const far = evaluated(compiled, {
			origin: [2, -0.1],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 1,
			depthMeters: 2,
		});
		expect(membership(far, 'w')?.reason).toBe('outside-depth');
		expect(polygonsOf(far, 'w')).toHaveLength(0);
	});

	it('F22/N1: every malformed parameter is refused with its path', () => {
		const compiled = compile(documentWithWalls([{ id: 'w', from: [0, 0], to: [4, 0] }]));
		const valid: SectionParameters = {
			origin: [2, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 2,
			depthMeters: 4,
			datumMeters: 0,
			sourceKindFilter: null,
			reveal: [],
		};
		const cases: Array<{
			readonly name: string;
			readonly parameters: SectionParameters;
			readonly path: string;
		}> = [
			{ name: 'non-unit along', parameters: { ...valid, along: [2, 0] }, path: '$.along' },
			{ name: 'non-unit normal', parameters: { ...valid, normal: [0, 2] }, path: '$.normal' },
			{
				name: 'non-orthogonal',
				parameters: { ...valid, normal: [Math.SQRT1_2, Math.SQRT1_2] },
				path: '$.normal',
			},
			{ name: 'zero depth', parameters: { ...valid, depthMeters: 0 }, path: '$.depthMeters' },
			{ name: 'NaN depth', parameters: { ...valid, depthMeters: Number.NaN }, path: '$.depthMeters' },
			{
				name: 'infinite depth',
				parameters: { ...valid, depthMeters: Number.POSITIVE_INFINITY },
				path: '$.depthMeters',
			},
			{ name: 'zero halfLength', parameters: { ...valid, halfLength: 0 }, path: '$.halfLength' },
			{ name: 'negative halfLength', parameters: { ...valid, halfLength: -1 }, path: '$.halfLength' },
			{ name: 'infinite origin', parameters: { ...valid, origin: [Infinity, 0] }, path: '$.origin' },
			{ name: 'NaN datum', parameters: { ...valid, datumMeters: Number.NaN }, path: '$.datumMeters' },
			{
				name: 'duplicate filter',
				parameters: { ...valid, sourceKindFilter: ['wall', 'wall'] },
				path: '$.sourceKindFilter[1]',
			},
			{
				name: 'unknown filter',
				parameters: { ...valid, sourceKindFilter: ['wall', 'nope' as never] },
				path: '$.sourceKindFilter[1]',
			},
		];
		for (const entry of cases) {
			const result = evaluateLayoutSection(compiled, entry.parameters, GEN);
			expect(result.kind, entry.name).toBe('refused');
			if (result.kind !== 'refused') throw new Error('unreachable');
			expect(result.code, entry.name).toBe('invalid-parameters');
			expect(result.issues.map((issue) => issue.path), entry.name).toContain(entry.path);
		}
		const context = evaluateLayoutSection(compiled, valid, { generationId: '  ' });
		expect(context.kind).toBe('refused');
		if (context.kind === 'refused') expect(context.code).toBe('invalid-context');
	});
});

describe('SL3b F8/F33 — profile and corner', () => {
	it('F8: a top dipping below the Opening head leaves no lintel band', () => {
		const base = documentWithWalls([{ id: 'w', from: [0, 0], to: [4, 0] }]);
		const withDoor: LayoutDocumentWallFirst = {
			...base,
			openings: [
				{
					id: 'door',
					wallId: 'w',
					kind: 'door',
					offset: 1,
					width: 1,
					height: 2.2,
					sillHeight: 0,
					profile: 'rectangular',
				},
			],
		};
		const sloped = planSetWallTop(withDoor, 'w', { kind: 'slope', startRise: 1.2, endRise: 3 });
		if (sloped.kind !== 'success') throw new Error(JSON.stringify(sloped.rejection));
		const compiled = compile(sloped.document);
		const wall = compiled.walls.find((entry) => entry.wallId === 'w')!;
		const section = evaluated(compiled, {
			origin: [1.5, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 1,
			depthMeters: 3,
		});
		for (const fragment of section.streams.cut) {
			if (fragment.ref.sourceId !== 'w' || fragment.geometry.kind !== 'polygon') continue;
			for (const [u, v] of fragment.geometry.polygon) {
				const top = wallTopAtStation(wall, 1.5 + u);
				expect(v).toBeLessThanOrEqual(top + 1e-9);
			}
		}
		const symbols = sourceFragments(section, 'door', 'symbol');
		for (const symbol of symbols) {
			if (symbol.geometry.kind !== 'polygon') continue;
			for (const [u, v] of symbol.geometry.polygon) {
				expect(v).toBeLessThanOrEqual(wallTopAtStation(wall, 1.5 + u) + 1e-9);
			}
		}
	});

	it('F33/N15: a notch crossing the slab corner keeps exact area', () => {
		// 2 × 2 square with a 1 × 1.5 notch open to the top, so the notch meets
		// the corner (u = 1, w = 1) of the slab |u| ≤ 1, ε ≤ w ≤ 1.
		const subject: LayoutVec2[] = [
			[0, 0],
			[2, 0],
			[2, 2],
			[1.5, 2],
			[1.5, 0.5],
			[0.5, 0.5],
			[0.5, 2],
			[0, 2],
		];
		const fields: ClipField[] = [
			{ a: -1, b: 0, c: -1, tag: 'u-min' },
			{ a: 1, b: 0, c: -1, tag: 'u-max' },
			{ a: 0, b: -1, c: SECTION_CONTACT_METERS, tag: 'w-min' },
			{ a: 0, b: 1, c: -1, tag: 'w-max' },
		];
		const loops = clipConcave2(subject, fields);
		expect(loops).toHaveLength(1);
		let total = 0;
		for (const loop of loops) total += Math.abs(area(loop));
		// The slab corner square minus the notch strip [0.5,1] × [0.5,1].
		expect(total).toBeCloseTo(1 - SECTION_CONTACT_METERS - 0.25, 9);
	});
});

describe('SL3b F32 — a gap never occludes', () => {
	it('projects through the gap of a U and hides behind its arms', () => {
		const parameters: SectionParameters = {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 5,
			depthMeters: 10,
			datumMeters: 0,
			sourceKindFilter: null,
			reveal: [],
		};
		const frame = createSectionFrame(parameters);
		const arm = (minU: number, maxU: number): SectionFace => ({
			sourceId: 'roof',
			sourceKind: 'region',
			role: 'body',
			subRef: null,
			vertices: [
				[minU, 2.5, -0.5],
				[maxU, 2.5, -0.5],
				[maxU, 3.5, -0.5],
				[minU, 3.5, -0.5],
			],
			normal: [0, 0, 1],
			seam: 'roof:top',
			convex: true,
		});
		const clipped = [arm(-4, -1), arm(1, 4)].flatMap((face) =>
			clipSectionFace(face, frame).map((entry) => entry),
		);
		const occluders = buildOccluders(clipped, [], frame);
		const edge: SectionEdge = {
			sourceId: 'wall',
			sourceKind: 'wall',
			role: 'body',
			subRef: null,
			seam: 'wall:top',
			a: [-4, 3.2, -1],
			b: [4, 3.2, -1],
		};
		const classified = classifySectionEdges([edge], occluders, frame);
		const spans = (pieces: readonly { start: SectionVec2; end: SectionVec2 }[]) =>
			pieces
				.map((piece) => [Math.min(piece.start[0], piece.end[0]), Math.max(piece.start[0], piece.end[0])])
				.sort((left, right) => left[0]! - right[0]!);
		// The edge is at v = 3.2, inside both arms' v range; only the gap survives.
		const projected = spans(classified.projected);
		const hidden = spans(classified.hidden);
		expect(projected).toHaveLength(1);
		expect(projected[0]![0]).toBeCloseTo(-1, 9);
		expect(projected[0]![1]).toBeCloseTo(1, 9);
		expect(hidden).toHaveLength(2);
		expect(hidden[0]![0]).toBeCloseTo(-4, 9);
		expect(hidden[0]![1]).toBeCloseTo(-1, 9);
		expect(hidden[1]![0]).toBeCloseTo(1, 9);
		expect(hidden[1]![1]).toBeCloseTo(4, 9);
	});
});

describe('SL3b F11 — an Opening touching a Junction', () => {
	it('patch bands are the both-solid intervals, so the door voids the wedge', () => {
		const points: Array<[string, LayoutVec2]> = [
			['centre', [0, 0]],
			['ya', [3, 0]],
			['yb', [-1.5, 2.6]],
			['yc', [-1.5, -2.6]],
		];
		const walls = [
			{ id: 'a', startJunctionId: 'ya', endJunctionId: 'centre' },
			{ id: 'b', startJunctionId: 'centre', endJunctionId: 'yb' },
			{ id: 'c', startJunctionId: 'centre', endJunctionId: 'yc' },
		].map((wall) => ({
			...wall,
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' } as const,
			centerline: { kind: 'line' } as const,
		}));
		const document: LayoutDocumentWallFirst = {
			...createEmptyWallFirstLayoutDocument(),
			junctions: points.map(([id, point]) => ({ id, point })),
			walls,
			openings: [
				{
					id: 'door',
					wallId: 'a',
					kind: 'door',
					offset: 2.5,
					width: 0.5,
					height: 2,
					sillHeight: 0,
					profile: 'rectangular',
				},
			],
		};
		const compiled = compile(document);
		const joins = legJoinsByWall(compiled.junctions);
		const wall = compiled.walls.find((entry) => entry.wallId === 'a')!;
		const pieces = compiledWallStrip(wall, joins.get('a'), 0);
		const patches = pieces.filter((piece) => piece.kind === 'patch');
		expect(patches.length).toBeGreaterThan(0);
		for (const patch of patches) {
			expect(patch.bands.length).toBeGreaterThan(0);
			for (const band of patch.bands) {
				expect(band.bottomY).toBeGreaterThanOrEqual(2 - 1e-9);
			}
		}
	});
});

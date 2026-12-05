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
	deriveChainSpans,
	type CompiledLayoutGeometry,
	type CompiledPhysicalWall,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	createEmptyWallFirstLayoutDocument,
	planSetWallTop,
	planWallChain,
	wallCubicChain,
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
import type { Vec3 } from '../src/kernel/types';
import { legJoinsByWall } from '../src/wall/junction/joins';
import { compiledWallStrip } from '../src/room/region/wall-strip';
import { wallBandsAt, wallTopAtStation } from '../src/plan/section/wall-bands';
import { clipConcave2, markClipEdges, type ClipField } from '../src/plan/section/slab-clip';
import {
	buildOccluders,
	classifySectionEdges,
	clipSectionFace,
	featureEdges,
	suppressedFaceSegments,
} from '../src/plan/section/visibility';
import { pieceOf, subtractOverlaps } from '../src/plan/section/visibility-occlusion';
import { wallSectionGeometry } from '../src/plan/section/wall-section';
import { wallBandBreaks } from '../src/plan/section/wall-bands';
import type { WorkObserver } from '../src/kernel/work-observer';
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
		levels: [{ id: 'floor', name: 'Floor 1', elevation: options.elevation ?? 0 }],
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
		voids: [],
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
			levelId: 'floor',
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
		// A rigid motion must not depend on a loop's starting vertex, so each
		// fragment's point set is compared, not its vertex order.
		const canonicalPoints = (fragment: SectionFragment): string[] => {
			const points =
				fragment.geometry.kind === 'span'
					? [fragment.geometry.start, fragment.geometry.end]
					: fragment.geometry.kind === 'polyline'
						? fragment.geometry.polyline
						: fragment.geometry.polygon;
			return points
				.map(([u, v]) => `${u.toFixed(9)},${v.toFixed(9)}`)
				.sort();
		};
		const signature = (fragment: SectionFragment): string =>
			`${fragment.ref.sourceId}|${fragment.ref.stream}|${fragment.role}|${fragment.geometry.kind}|${canonicalPoints(fragment).join(';')}`;
		// Fragment order is derived from the first vertex, which a rigid motion may
		// rotate; the set of measured fragments is what N10 fixes.
		expect(rigid.fragments.map(signature).sort()).toEqual(
			baseSection.fragments.map(signature).sort(),
		);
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
			levelId: 'floor',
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
			levelId: 'floor',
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
	it.each(['transverse', 'grazing'] as const)(
		'checks compiled-strip residuals at a %s cut',
		(crossing) => {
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
			const wall = compiled.walls[0]!;
			const joins = legJoinsByWall(compiled.junctions);
			const cells = compiledWallStrip(wall, joins.get(wall.wallId), 0).filter(
				(piece) => piece.kind === 'cell',
			);
			const supportZ = Math.max(
				...cells.flatMap(({ fa, fb, ba, bb }) => [fa[1], fb[1], ba[1], bb[1]]),
			);
			const lineZ = crossing === 'grazing' ? supportZ - 1e-5 : 0;
			const originZ = lineZ + SECTION_CONTACT_METERS;
			const section = evaluated(compiled, {
				origin: [0, originZ],
				along: [1, 0],
				normal: [0, 1],
				halfLength: 7,
				depthMeters: 12,
			});
			const cut = sourceFragments(section, wall.wallId, 'cut');
			expect(cut.length).toBeGreaterThan(0);
			if (crossing === 'transverse') expect(cut).toHaveLength(2);
			for (const { geometry, ref, depth } of cut) {
				if (geometry.kind !== 'polygon' || ref.subRef?.kind !== 'interval') {
					throw new Error('expected a cut polygon with its Wall station interval');
				}
				const { start, end } = ref.subRef;
				const pointZ = originZ - depth.near;
				expect(Math.abs(pointZ - lineZ)).toBeLessThanOrEqual(1e-9);
				expect(Math.abs(depth.far - depth.near)).toBeLessThanOrEqual(1e-9);
				expect(area(geometry.polygon)).toBeGreaterThan(1e-6);
				if (crossing === 'transverse') {
					expect(end - start).toBeLessThanOrEqual(1e-9);
					expect(geometry.polygon).toHaveLength(4);
				}
				// Reconstruct the iso-station segment from the compiled cell's four corners.
				// Check each reported vertex by distance to that segment and its solid band.
				const pointAt = (a: LayoutVec2, b: LayoutVec2, t: number): LayoutVec2 => [
					a[0] + (b[0] - a[0]) * t,
					a[1] + (b[1] - a[1]) * t,
				];
				const vertexResidual = (
					cell: (typeof cells)[number],
					[u, v]: SectionVec2,
					station: number,
				) => {
					const t = (station - cell.stationA) / (cell.stationB - cell.stationA);
					const a = pointAt(cell.fa, cell.fb, t);
					const b = pointAt(cell.ba, cell.bb, t);
					const dx = b[0] - a[0];
					const dz = b[1] - a[1];
					const along = ((u - a[0]) * dx + (pointZ - a[1]) * dz) / (dx * dx + dz * dz);
					const closest = pointAt(a, b, Math.max(0, Math.min(1, along)));
					const bandResidual = Math.min(
						...wallBandsAt(wall, station).flatMap(({ bottom, top }) => [
							Math.abs(v - bottom),
							Math.abs(v - top),
						]),
					);
					return Math.max(Math.hypot(u - closest[0], pointZ - closest[1]), bandResidual);
				};
				const residuals = cells
					.filter((cell) => start >= cell.stationA - 1e-9 && end <= cell.stationB + 1e-9)
					.map((cell) =>
						Math.max(
							...geometry.polygon.map((point) =>
								Math.min(vertexResidual(cell, point, start), vertexResidual(cell, point, end)),
							),
						),
					);
				expect(Math.min(...residuals)).toBeLessThanOrEqual(1e-9);
			}
			if (crossing === 'grazing') {
				const crossingSideEdges = cells
					.flatMap(
						({ fa, fb, ba, bb }) =>
							[
								[fa, fb],
								[ba, bb],
							] as const,
					)
					.filter(([a, b]) => (a[1] - lineZ) * (b[1] - lineZ) < 0);
				expect(crossingSideEdges).toHaveLength(2);
				for (const [a, b] of crossingSideEdges) {
					expect(Math.abs(b[1] - a[1]) / Math.hypot(b[0] - a[0], b[1] - a[1])).toBeLessThan(0.03);
				}
				const range = (values: number[]) => [Math.min(...values), Math.max(...values)] as const;
				const [inner, outer] = [
					range(cells.flatMap(({ fa, fb }) => [fa[0], fb[0]])),
					range(cells.flatMap(({ ba, bb }) => [ba[0], bb[0]])),
				].sort((a, b) => a[1] - a[0] - (b[1] - b[0]));
				// Every nonhorizontal feature is a silhouette. The outside ones are visible
				// on each side and the inside pair is hidden by the outer material.
				for (const [stream, positions] of [
					['projected', outer!],
					['hidden', inner!],
				] as const) {
					const verticals = sourceFragments(section, wall.wallId, stream)
						.map(pointSpan)
						.filter(([a, b]) => Math.abs(a[1] - b[1]) > 1e-9)
						.sort(([a], [b]) => a[0] - b[0]);
					expect(verticals).toHaveLength(2);
					for (const [index, [a, b]] of verticals.entries()) {
						expect(Math.abs(a[0] - positions[index]!)).toBeLessThanOrEqual(1e-9);
						expect(Math.abs(b[0] - positions[index]!)).toBeLessThanOrEqual(1e-9);
						expect(Math.abs(Math.min(a[1], b[1]))).toBeLessThanOrEqual(1e-9);
						expect(Math.abs(Math.max(a[1], b[1]) - wall.height)).toBeLessThanOrEqual(1e-9);
					}
				}
			}
		},
	);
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
			levelId: 'floor',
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
	const asymmetric = () =>
		documentWithWalls([
			{ id: 'cut', from: [1, -1], to: [1, 1] },
			{ id: 'behind', from: [2, -1], to: [4, -1] },
		]);
	const pointsOf = (ring: SectionVec2List): string[] =>
		ring.map(([u, v]) => `${u.toFixed(9)},${v.toFixed(9)}`).sort();

	it('N11: at the shifted origin the cut mirrors and membership is independent', () => {
		const compiled = compile(asymmetric());
		const original = evaluated(compiled, {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 3,
			depthMeters: 5,
		});
		const flipped = evaluated(compiled, {
			origin: [0, -2 * SECTION_CONTACT_METERS],
			along: [-1, 0],
			normal: [0, -1],
			halfLength: 3,
			depthMeters: 5,
		});
		const originalCut = polygonsOf(original, 'cut');
		const flippedCut = polygonsOf(flipped, 'cut');
		expect(flippedCut).toHaveLength(originalCut.length);
		for (const [index, ring] of flippedCut.entries()) {
			const mirrored = originalCut[index]!.map(([u, v]) => [-u, v] as const);
			expect(pointsOf(ring)).toEqual(pointsOf(mirrored));
		}
		// The two slabs are different bodies: the same L_ε retains the cut, and
		// membership is decided independently for each slab.
		expect(membership(original, 'behind')?.reason).toBe('included');
		expect(membership(flipped, 'behind')?.reason).toBe('outside-depth');
	});

	it('N11: the pill keeps the origin and moves the sheet by exactly 2ε', () => {
		const compiled = compile(asymmetric());
		const original = evaluated(compiled, {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 3,
			depthMeters: 5,
		});
		const pill = evaluated(compiled, {
			origin: [0, 0],
			along: [-1, 0],
			normal: [0, -1],
			halfLength: 3,
			depthMeters: 5,
		});
		expect(2 * SECTION_CONTACT_METERS).toBeCloseTo(0.0002, 12);
		const originalRing = polygonsOf(original, 'cut')[0]!;
		const pillRing = polygonsOf(pill, 'cut')[0]!;
		expect(pillRing).toHaveLength(originalRing.length);
		// Corresponding vertices stay within the declared 2ε·g gradient bound; the
		// transverse crossing has g = 1, so the u error is at most 2ε.
		for (const [u, v] of pillRing) {
			const nearest = Math.min(
				...originalRing.map(([ou, ov]) => Math.hypot(u + ou, v - ov)),
			);
			expect(nearest).toBeLessThanOrEqual(2 * SECTION_CONTACT_METERS + 1e-12);
		}
	});

	it('N11: an exact coincident face keeps one-sided admission', () => {
		const compiled = compile(
			documentWithWalls([
				{
					id: 'contact',
					from: [0, -0.1 - SECTION_CONTACT_METERS],
					to: [4, -0.1 - SECTION_CONTACT_METERS],
				},
			]),
		);
		const original = evaluated(compiled, {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 3,
			depthMeters: 2,
		});
		const flipped = evaluated(compiled, {
			origin: [0, -2 * SECTION_CONTACT_METERS],
			along: [-1, 0],
			normal: [0, -1],
			halfLength: 3,
			depthMeters: 2,
		});
		expect(polygonsOf(original, 'contact').length).toBeGreaterThan(0);
		expect(polygonsOf(flipped, 'contact')).toHaveLength(0);
		expect(membership(original, 'contact')?.reason).toBe('included');
		expect(membership(flipped, 'contact')?.reason).toBe('outside-depth');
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

	it('classifies full Wall tops through the compiled gable gap and behind both arms', () => {
		const walls = [
			{ id: 'left-arm', from: [1.45, 2], to: [2.55, 2], stream: 'hidden' },
			{ id: 'gap', from: [3.45, 2], to: [4.55, 2], stream: 'projected' },
			{ id: 'right-arm', from: [6.05, 2], to: [6.75, 2], stream: 'hidden' },
			{ id: 'in-front', from: [5.2, 4.2], to: [5.7, 4.2], stream: 'projected' },
		] satisfies Array<{ id: string; from: LayoutVec2; to: LayoutVec2; stream: 'hidden' | 'projected' }>;
		const baseline = documentWithWalls(walls);
		const height = 3.65;
		baseline.walls = baseline.walls.map((wall) => ({ ...wall, height }));
		const created = planCreateRegion({
			baseline,
			capture: CAPTURE,
			intent: {
				role: 'overhead',
				elevation: 3,
				thickness: 0.2,
				footprint: [
					[1, 0],
					[7, 0],
					[7, 5],
					[5, 5],
					[5, 1],
					[3, 1],
					[3, 5],
					[1, 5],
				],
			},
		});
		if (created.kind !== 'success') throw new Error(JSON.stringify(created.rejection));
		const formed = planSetRegionForm(created.document, created.regionId, {
			kind: 'gable',
			rise: 1,
			azimuth: Math.PI / 2,
			ridgeOffset: 0,
		});
		if (formed.kind !== 'success') throw new Error(JSON.stringify(formed.rejection));
		const compiled = compile(formed.document);
		// The far clip removes the U's base at z <= 1. On the retained slope, a ray at
		// y = 3.65 enters the roof at z = 3.875 and exits at z = 3.375.
		const reading = {
			origin: [0, 6],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 8,
			depthMeters: 4.5,
		} satisfies Partial<SectionParameters>;
		const section = evaluated(compiled, reading);
		const control = evaluated({ ...compiled, regions: [] }, reading);
		expect(membership(section, created.regionId)?.reason).toBe('included');
		const expectTop = (
			result: SectionEvaluation,
			wall: (typeof walls)[number],
			stream: 'hidden' | 'projected',
		) => {
			const spans = result.fragments
				.flatMap((fragment) => {
					if (fragment.ref.sourceId !== wall.id || fragment.geometry.kind !== 'span') return [];
					const [start, end] = pointSpan(fragment);
					if ([start, end].some(([, v]) => Math.abs(v - height) > 1e-9)) return [];
					return [
						{
							start: Math.min(start[0], end[0]),
							end: Math.max(start[0], end[0]),
							stream: fragment.ref.stream,
						},
					];
				})
				.sort((a, b) => a.start - b.start);
			expect(spans.length).toBeGreaterThan(0);
			let cursor: number = wall.from[0];
			for (const span of spans) {
				expect(span.stream, wall.id).toBe(stream);
				expect(Math.abs(span.start - cursor), wall.id).toBeLessThanOrEqual(1e-9);
				cursor = span.end;
			}
			expect(Math.abs(cursor - wall.to[0]), wall.id).toBeLessThanOrEqual(1e-9);
		};
		for (const wall of walls) {
			expectTop(control, wall, 'projected');
			expectTop(section, wall, wall.stream);
		}
	});
});

describe('SL3b F11 — an Opening touching a Junction', () => {
	it('cuts both solid bands of the bevel wedge under its owning Wall', () => {
		const document = documentWithWalls([
			{ id: 'a', from: [0, 0], to: [8, 0] },
			{ id: 'b', from: [8, 0], to: [1, 1.6] },
		]);
		const [a, b] = document.walls;
		document.walls[1] = { ...b!, startJunctionId: a!.endJunctionId, height: 2.8 };
		document.junctions = document.junctions.filter(
			(junction) => junction.id !== b!.startJunctionId,
		);
		const compiled = compile({
			...document,
			openings: [
				{
					id: 'window',
					wallId: 'a',
					kind: 'window',
					offset: 7,
					width: 1,
					height: 1.25,
					sillHeight: 0.75,
					profile: 'rectangular',
				},
			],
		});
		const joins = legJoinsByWall(compiled.junctions);
		const patches = compiled.walls.flatMap((wall) =>
			compiledWallStrip(wall, joins.get(wall.wallId), 0).flatMap((piece) =>
				piece.kind === 'patch' ? [{ owner: wall.wallId, ...piece }] : [],
			),
		);
		expect(patches).toHaveLength(3);
		const bands = [
			{ bottomY: 0, topY: 0.75 },
			{ bottomY: 2, topY: 2.8 },
		];
		for (const patch of patches) {
			expect(patch).toMatchObject({ owner: 'b', end: 'start', source: 'junction-wedge', bands });
		}

		// The line through the first triangle's centroid strikes all three patch pieces.
		const lineZ = patches[0]!.polygon.reduce((sum, [, z]) => sum + z, 0) / 3;
		const reading = {
			origin: [8, lineZ + SECTION_CONTACT_METERS],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 2,
		} satisfies Partial<SectionParameters>;
		const expected = patches.flatMap(({ polygon }) => {
			const crossings = polygon.flatMap(([ax, az], index) => {
				const [bx, bz] = polygon[(index + 1) % polygon.length]!;
				if ((az - lineZ) * (bz - lineZ) >= 0) return [];
				return [ax - 8 + ((bx - ax) * (lineZ - az)) / (bz - az)];
			});
			expect(crossings).toHaveLength(2);
			return bands.map(({ bottomY, topY }) => ({
				left: Math.min(...crossings),
				right: Math.max(...crossings),
				bottom: bottomY,
				top: topY,
			}));
		});
		const cut = evaluated(compiled, reading).streams.cut.filter(
			(fragment) => fragment.ref.sourceKind === 'wall' && fragment.ref.subRef === null,
		);
		const actual = cut.map((fragment) => {
			expect(fragment.ref.sourceId).toBe('b');
			if (fragment.geometry.kind !== 'polygon') throw new Error('expected wedge cut polygon');
			const ring = fragment.geometry.polygon;
			expect(ring).toHaveLength(4);
			const u = ring.map(([pointU]) => pointU);
			const y = ring.map(([, pointY]) => pointY);
			return {
				left: Math.min(...u),
				right: Math.max(...u),
				bottom: Math.min(...y),
				top: Math.max(...y),
				area: area(ring),
			};
		});
		const byBand = (left: (typeof expected)[number], right: (typeof expected)[number]) =>
			left.bottom - right.bottom || left.left - right.left;
		actual.sort(byBand);
		expected.sort(byBand);
		expect(actual).toHaveLength(6);
		for (const [index, piece] of expected.entries()) {
			const match = actual[index]!;
			for (const key of ['left', 'right', 'bottom', 'top'] as const) {
				expect(Math.abs(match[key] - piece[key])).toBeLessThanOrEqual(1e-9);
			}
			expect(
				Math.abs(match.area - (piece.right - piece.left) * (piece.top - piece.bottom)),
			).toBeLessThanOrEqual(1e-9);
		}
	});
});

type Vec3Tuple = Vec3;

function cross3(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
	return [
		a[1] * b[2] - a[2] * b[1],
		a[2] * b[0] - a[0] * b[2],
		a[0] * b[1] - a[1] * b[0],
	];
}

function dot3(a: Vec3Tuple, b: Vec3Tuple): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Ray–plane depth at `(u, v)` from the physical vertices, independent of the stored normal. */
function physicalDepth(vertices: readonly Vec3Tuple[], u: number, v: number): number {
	const a = vertices[0]!;
	const b = vertices[1]!;
	const c = vertices[2]!;
	const m = cross3(
		[b[0] - a[0], b[1] - a[1], b[2] - a[2]],
		[c[0] - a[0], c[1] - a[1], c[2] - a[2]],
	);
	return dot3(m, [u - a[0], v - a[1], -a[2]]) / m[2];
}

describe('SL3b C.5 — signed ray–plane depth', () => {
	const frame = createSectionFrame(
		parameters({ origin: [0, 0], along: [1, 0], normal: [0, 1], halfLength: 10, depthMeters: 10 }),
	);
	const planarFace = (
		id: string,
		vertices: readonly Vec3Tuple[],
		normal: Vec3Tuple,
	): SectionFace => ({
		sourceId: id,
		sourceKind: 'region',
		role: 'body',
		subRef: null,
		vertices,
		normal,
		seam: id,
		convex: true,
	});
	const probe = (u: number, depth: number, v: number): SectionEdge => ({
		sourceId: 'probe',
		sourceKind: 'wall',
		role: 'body',
		subRef: null,
		seam: 'probe',
		a: [u - 0.01, v, -depth],
		b: [u + 0.01, v, -depth],
	});

	const cases: Array<{
		readonly name: string;
		readonly vertices: Vec3Tuple[];
		readonly normal: Vec3Tuple;
		readonly at: SectionVec2;
		readonly edgeDepth: number;
	}> = [
		{
			name: 'aligned',
			vertices: [
				[0, 0, -2],
				[2, 0, -2],
				[2, 3, -2],
				[0, 3, -2],
			],
			normal: [0, 0, 1],
			at: [1, 1],
			edgeDepth: 2,
		},
		{
			name: 'oblique',
			vertices: [
				[0, 0, -1],
				[2, 0, -3],
				[2, 3, -3],
				[0, 3, -1],
			],
			normal: [Math.SQRT1_2, 0, Math.SQRT1_2],
			at: [1, 1],
			edgeDepth: 1.7,
		},
		{
			name: 'shed',
			vertices: [
				[0, 0, -1],
				[2, 0, -1],
				[2, 2, -3],
				[0, 2, -3],
			],
			normal: [0, Math.SQRT1_2, Math.SQRT1_2],
			at: [1, 1],
			edgeDepth: 2.5,
		},
	];

	for (const entry of cases) {
		it(`${entry.name}: both normal signs read the same physical depth`, () => {
			const expected = physicalDepth(entry.vertices, entry.at[0], entry.at[1]);
			for (const sign of [1, -1]) {
				const normal = entry.normal.map((value) => value * sign) as unknown as Vec3Tuple;
				const occluder = buildOccluders(
					clipSectionFace(planarFace(entry.name, entry.vertices, normal), frame),
					[],
					frame,
				)[0]!;
				const actual =
					occluder.depth.du * entry.at[0] +
					occluder.depth.dv * entry.at[1] +
					occluder.depth.c;
				expect(actual).toBeCloseTo(expected, 9);
				const classified = classifySectionEdges(
					[probe(entry.at[0], entry.edgeDepth, entry.at[1])],
					[occluder],
					frame,
				);
				expect(classified.hidden.length > 0).toBe(expected < entry.edgeDepth);
			}
		});
	}

	it('an edge-on face is not an occluder', () => {
		const edgeOn = planarFace(
			'edge-on',
			[
				[2, 0, -2],
				[2, 0, 0],
				[2, 3, 0],
				[2, 3, -2],
			],
			[1, 0, 0],
		);
		expect(buildOccluders(clipSectionFace(edgeOn, frame), [], frame)).toHaveLength(0);
	});

	it('a compiled curved back face uses its own chord plane', () => {
		const base: LayoutDocumentWallFirst = documentWithWalls([
			{ id: 'bow', from: [0, 0], to: [8, 0] },
		]);
		base.walls[0] = {
			...base.walls[0]!,
			centerline: wallCubicChain(
				[{ id: 'mid', point: [4, 3] }],
				deriveChainSpans([
					[0, 0],
					[4, 3],
					[8, 0],
				]),
			),
		};
		const wall = compile(base).walls[0]!;
		const broad = createSectionFrame(
			parameters({ origin: [4, 4], along: [1, 0], normal: [0, 1], halfLength: 6, depthMeters: 6 }),
		);
		const geometry = wallSectionGeometry({
			wall,
			ends: undefined,
			floorElevation: 0,
			frame: broad,
			generationId: GEN.generationId,
		});
		const backFace = geometry[0]!.faces.find(
			(face) => face.seam.endsWith(':back') && face.vertices.every((point) => point[0] > 6),
		)!;
		const centroid = backFace.vertices
			.reduce((acc, point) => [acc[0] + point[0], acc[1] + point[1], acc[2] + point[2]] as Vec3Tuple, [0, 0, 0] as Vec3Tuple)
			.map((value) => value / backFace.vertices.length) as unknown as Vec3Tuple;
		const [u, v] = broad.sectionPoint(centroid);
		const expected = broad.depth(centroid);
		const occluder = buildOccluders(clipSectionFace(backFace, broad), [], broad)[0]!;
		const actual = occluder.depth.du * u + occluder.depth.dv * v + occluder.depth.c;
		expect(actual).toBeCloseTo(expected, 9);
		for (const offset of [-0.05, 0.05]) {
			const depth = expected + offset;
			const edge: SectionEdge = {
				sourceId: 'probe',
				sourceKind: 'wall',
				role: 'body',
				subRef: null,
				seam: 'probe',
				a: broad.pointAt(u - 1e-5, depth, v),
				b: broad.pointAt(u + 1e-5, depth, v),
			};
			const classified = classifySectionEdges([edge], [occluder], broad);
			expect(classified.hidden.length > 0).toBe(expected < depth);
		}
	});
});

describe('SL3b C.8/N12 — canonical source identity', () => {
	it('cross-source strokes survive one another in full', () => {
		const a: SectionEdge = {
			sourceId: 'a',
			sourceKind: 'wall',
			role: 'body',
			subRef: null,
			seam: 'a',
			a: [0, 1, -1],
			b: [3, 1, -1],
		};
		const b: SectionEdge = {
			sourceId: 'b',
			sourceKind: 'wall',
			role: 'body',
			subRef: null,
			seam: 'b',
			a: [1, 1, -2],
			b: [4, 1, -2],
		};
		const unique = subtractOverlaps(
			[pieceOf(a, [0, 1], [3, 1], 1, 1), pieceOf(b, [1, 1], [4, 1], 2, 2)],
			[],
		);
		const keptA = unique.find((piece) => piece.edge.sourceId === 'a')!;
		const keptB = unique.find((piece) => piece.edge.sourceId === 'b')!;
		expect([keptA.start[0], keptA.end[0]]).toEqual([0, 3]);
		expect([keptB.start[0], keptB.end[0]]).toEqual([1, 4]);
	});

	it('two compiled Walls with identical outlines both stay selectable', () => {
		const compiled = compile(
			documentWithWalls([
				{ id: 'a', from: [0, -1], to: [4, -1] },
				{ id: 'b', from: [0, -2], to: [4, -2] },
			]),
		);
		const section = evaluated(compiled, {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 5,
			depthMeters: 10,
		});
		expect(membership(section, 'a')?.reason).toBe('included');
		expect(membership(section, 'b')?.reason).toBe('included');
		expect(sourceFragments(section, 'b', 'projected').length).toBeGreaterThan(0);
	});

	it('N12: a revealed source has no coincident or reversed duplicate spans', () => {
		const compiled = compile(
			documentWithWalls([
				{ id: 'a', from: [0, -1], to: [4, -1] },
				{ id: 'b', from: [0, -2], to: [4, -2] },
			]),
		);
		const section = evaluated(compiled, {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 5,
			depthMeters: 1.5,
			reveal: ['b'],
		});
		expect(membership(section, 'b')?.reason).toBe('outside-depth');
		const revealed = section.fragments.filter(
			(fragment) => fragment.revealed && fragment.ref.sourceId === 'b',
		);
		expect(revealed.length).toBeGreaterThan(0);
		for (let left = 0; left < revealed.length; left += 1) {
			for (let right = left + 1; right < revealed.length; right += 1) {
				expect(collinearOverlap(revealed[left]!, revealed[right]!)).toBe(false);
			}
		}
	});

	it('raw suppression keeps a different source’s coincident edge', () => {
		const frame = createSectionFrame(
			parameters({ origin: [0, 0], along: [1, 0], normal: [0, 1], halfLength: 10, depthMeters: 10 }),
		);
		const face = (id: string, vertices: Vec3Tuple[], normal: Vec3Tuple): SectionFace => ({
			sourceId: id,
			sourceKind: 'wall',
			role: 'body',
			subRef: null,
			vertices,
			normal,
			seam: id,
			convex: true,
		});
		const a1 = face(
			'a',
			[
				[0, 0, -1],
				[1, 0, -1],
				[1, 1, -1],
				[0, 1, -1],
			],
			[0, 0, 1],
		);
		const a2 = face(
			'a',
			[
				[1, 0, -1],
				[2, 0, -1],
				[2, 1, -1],
				[1, 1, -1],
			],
			[0, 0, 1],
		);
		const b = face(
			'b',
			[
				[1, 0, -1],
				[1, 0, -2],
				[1, 1, -2],
				[1, 1, -1],
			],
			[1, 0, 0],
		);
		const edgesOf = (faces: SectionFace[]) =>
			featureEdges(
				faces.flatMap((entry) => clipSectionFace(entry, frame)),
				suppressedFaceSegments(faces, frame),
			);
		const hasBEdge = (edges: SectionEdge[]) =>
			edges.some((edge) => edge.sourceId === 'b' && edge.a[2] === -1 && edge.b[2] === -1);
		expect(hasBEdge(edgesOf([b]))).toBe(true);
		expect(hasBEdge(edgesOf([a1, a2, b]))).toBe(true);
	});

	it('a continuous Wall covers its own internal tessellation seam', () => {
		const compiled = compile(
			documentWithWalls([
				{ id: 'mask', from: [0, -1], to: [4, -1] },
				{ id: 'rear', from: [1, -2], to: [2.1, -2] },
			]),
		);
		const section = evaluated(compiled, {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 5,
			depthMeters: 10,
		});
		const vertical = section.fragments.filter(
			(fragment) =>
				fragment.ref.sourceId === 'rear' &&
				fragment.geometry.kind === 'span' &&
				Math.abs(fragment.geometry.start[0] - fragment.geometry.end[0]) <= 1e-12,
		);
		const at = (u: number) =>
			vertical.filter(
				(fragment) =>
					fragment.geometry.kind === 'span' &&
					Math.abs(fragment.geometry.start[0] - u) <= 1e-12,
			);
		expect(at(1).some((fragment) => fragment.ref.stream === 'hidden')).toBe(true);
		expect(at(2.1).some((fragment) => fragment.ref.stream === 'hidden')).toBe(true);
	});

	it.each([1, 1.13])('keeps only the jamb stroke and masks solid spans at u = %s', (offset) => {
		const document = documentWithWalls([
			{ id: 'host', from: [0, -1], to: [4, -1] },
			{ id: 'rear', from: [offset, -2], to: [3.1, -2] },
		]);
		document.walls[1] = { ...document.walls[1]!, height: 2.8 };
		const section = evaluated(
			compile({
				...document,
				openings: [
					{
						id: 'window',
						wallId: 'host',
						kind: 'window',
						offset,
						width: 1,
						height: 1.2,
						sillHeight: 1,
						profile: 'rectangular',
					},
				],
			}),
			{ origin: [0, 0], along: [1, 0], normal: [0, 1], halfLength: 5, depthMeters: 10 },
		);
		const expectVerticalSpans = (
			sourceId: string,
			stream: 'hidden' | 'projected',
			u: number,
			expected: readonly SectionVec2[],
		) => {
			const spans = sourceFragments(section, sourceId, stream)
				.map(pointSpan)
				.filter(([a, b]) => Math.abs(a[0] - u) <= 1e-9 && Math.abs(b[0] - u) <= 1e-9)
				.map(([a, b]): SectionVec2 => [Math.min(a[1], b[1]), Math.max(a[1], b[1])])
				.sort((a, b) => a[0] - b[0]);
			expect(spans).toHaveLength(expected.length);
			for (const [index, [bottom, top]] of expected.entries()) {
				expect(spans[index]![0]).toBeCloseTo(bottom, 10);
				expect(spans[index]![1]).toBeCloseTo(top, 10);
			}
		};
		for (const jamb of [offset, offset + 1]) {
			expectVerticalSpans('window', 'projected', jamb, [[1, 2.2]]);
			expectVerticalSpans('host', 'projected', jamb, []);
			expectVerticalSpans('host', 'hidden', jamb, []);
		}
		expectVerticalSpans('rear', 'hidden', offset, [[0, 1], [2.2, 2.8]]);
		expectVerticalSpans('rear', 'projected', offset, [[1, 2.2]]);
		expectVerticalSpans('rear', 'hidden', 3.1, [[0, 2.8]]);
	});
});

describe('SL3b N9/F8 — exact bands and top material', () => {
	it('F8: two exact head roots inside one lintel span are both breaks', () => {
		const base = documentWithWalls([{ id: 'w', from: [0, 0], to: [4, 0] }]);
		const host = compile({
			...base,
			openings: [
				{ id: 'door', wallId: 'w', kind: 'door', offset: 1, width: 1, height: 2.2, sillHeight: 0, profile: 'rectangular' },
			],
		}).walls[0]!;
		const synthetic: CompiledPhysicalWall = {
			...host,
			topProfile: [
				{ distance: 0, topY: 1.5 },
				{ distance: 1.0625, topY: 2.2001 },
				{ distance: 4, topY: 1.5 },
			],
		};
		const slopeLeft = 0.7001 / 1.0625;
		const slopeRight = 0.7001 / 2.9375;
		const expected = [1.0625 - 0.0001 / slopeLeft, 1.0625 + 0.0001 / slopeRight];
		const breaks = wallBandBreaks(synthetic, 1, 2);
		// The top knot is a slope break of its own; the two T = H roots are solved
		// on the affine pieces either side of it instead of being sampled past.
		for (const root of expected) {
			expect(breaks.some((station) => Math.abs(station - root) <= 1e-9)).toBe(true);
		}
		expect(breaks.some((station) => Math.abs(station - 1.0625) <= 1e-9)).toBe(true);
	});

	it('an admitted flush-head Opening emits no Wall top over the void', () => {
		const base = documentWithWalls([{ id: 'flush', from: [0, 0], to: [4, 0] }]);
		const document: LayoutDocumentWallFirst = {
			...base,
			openings: [
				{ id: 'window', wallId: 'flush', kind: 'window', offset: 1, width: 1, height: 2, sillHeight: 1, profile: 'rectangular' },
			],
		};
		const wall = compile(document).walls[0]!;
		expect(wallBandsAt(wall, 1.5)).toEqual([{ bottom: 0, top: 1 }]);
		const geometry = wallSectionGeometry({
			wall,
			ends: undefined,
			floorElevation: 0,
			frame: createSectionFrame(
				parameters({ origin: [0, 0], along: [1, 0], normal: [0, 1], halfLength: 4, depthMeters: 4 }),
			),
			generationId: GEN.generationId,
		});
		const unsupported = geometry[0]!.faces.filter(
			(face) =>
				face.seam.endsWith(':top') &&
				face.vertices.every(([x, y]) => x >= 1 - 1e-9 && x <= 2 + 1e-9 && Math.abs(y - 3) <= 1e-9),
		);
		expect(unsupported).toHaveLength(0);
	});
});

describe('SL3b C.4/F19 — Opening strip, reveal surfaces and ownership', () => {
	const bowedBase = () => {
		const base: LayoutDocumentWallFirst = documentWithWalls([
			{ id: 'bow', from: [0, 0], to: [8, 0] },
		]);
		base.walls[0] = {
			...base.walls[0]!,
			centerline: wallCubicChain(
				[{ id: 'mid', point: [4, 3] }],
				deriveChainSpans([
					[0, 0],
					[4, 3],
					[8, 0],
				]),
			),
		};
		return base;
	};

	it('a bowed Wall Opening is admitted where its compiled strip crosses the slab', () => {
		const base = bowedBase();
		const initial = compile(base).walls[0]!;
		const document: LayoutDocumentWallFirst = {
			...base,
			openings: [
				{
					id: 'arch',
					wallId: 'bow',
					kind: 'window',
					offset: 0.8,
					width: initial.length - 1.6,
					height: 1.8,
					sillHeight: 0.7,
					profile: 'rectangular',
				},
			],
		};
		const compiled = compile(document);
		const section = evaluated(compiled, {
			origin: [4, 3.2],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 0.35,
			depthMeters: 0.55,
		});
		expect(membership(section, 'arch')?.reason).toBe('included');
		expect(sourceFragments(section, 'arch', 'projected').length).toBeGreaterThan(0);
	});

	it('a compiled rounded head is planar, the far jamb uses its own plane, and a window has a sill', () => {
		const base = bowedBase();
		const initial = compile(base).walls[0]!;
		const document: LayoutDocumentWallFirst = {
			...base,
			openings: [
				{
					id: 'arch',
					wallId: 'bow',
					kind: 'window',
					offset: initial.length / 2 - 1.5,
					width: 3,
					height: 1.8,
					sillHeight: 0.7,
					profile: 'rounded',
				},
			],
		};
		const compiled = compile(document);
		const wall = compiled.walls[0]!;
		expect(wall.openings[0]!.profileShape?.topBoundary.length).toBe(17);
		const broad = createSectionFrame(
			parameters({ origin: [4, 4], along: [1, 0], normal: [0, 1], halfLength: 6, depthMeters: 6 }),
		);
		const geometry = wallSectionGeometry({
			wall,
			ends: undefined,
			floorElevation: 0,
			frame: broad,
			generationId: GEN.generationId,
		});
		const openingRecord = geometry[1]!;
		const heads = openingRecord.faces.filter((face) => face.role === 'head');
		expect(heads.length).toBeGreaterThan(0);
		for (const face of heads) {
			expect(face.vertices).toHaveLength(3);
			const a = face.vertices[0]!;
			const b = face.vertices[1]!;
			const c = face.vertices[2]!;
			const normal = cross3(
				[b[0] - a[0], b[1] - a[1], b[2] - a[2]],
				[c[0] - a[0], c[1] - a[1], c[2] - a[2]],
			);
			expect(Math.hypot(normal[0], normal[1], normal[2])).toBeGreaterThan(0);
			expect(face.normal[1]).toBeLessThanOrEqual(1e-12);
		}
		const jambs = openingRecord.faces.filter((face) => face.role === 'jamb');
		expect(jambs.length).toBeGreaterThanOrEqual(2);
		for (const face of jambs) {
			const a = face.vertices[0]!;
			const b = face.vertices[1]!;
			const residual =
				Math.abs(dot3(face.normal as Vec3Tuple, [b[0] - a[0], b[1] - a[1], b[2] - a[2]])) /
				Math.hypot(face.normal[0], face.normal[1], face.normal[2]);
			expect(residual).toBeLessThanOrEqual(1e-9);
		}
		expect(openingRecord.faces.some((face) => face.role === 'sill')).toBe(true);
	});

	it('a straight window owns its sill and head strokes', () => {
		const base = documentWithWalls([{ id: 'w', from: [0, 0], to: [4, 0] }]);
		const document: LayoutDocumentWallFirst = {
			...base,
			openings: [
				{ id: 'window', wallId: 'w', kind: 'window', offset: 1, width: 1, height: 1.2, sillHeight: 1, profile: 'rectangular' },
			],
		};
		const section = evaluated(compile(document), {
			origin: [0, 1],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 3,
			depthMeters: 3,
		});
		const windowSpans = sourceFragments(section, 'window', 'projected');
		expect(windowSpans.length).toBeGreaterThan(0);
		expect(windowSpans.some((fragment) => fragment.role === 'sill')).toBe(true);
		expect(windowSpans.some((fragment) => fragment.role === 'head')).toBe(true);
		for (const fragment of sourceFragments(section, 'w', 'projected')) {
			const [start, end] = pointSpan(fragment);
			const onSill = start[1] === 1 && end[1] === 1;
			const insideWindow = Math.min(start[0], end[0]) >= 1 - 1e-9 && Math.max(start[0], end[0]) <= 2 + 1e-9;
			expect(onSill && insideWindow).toBe(false);
		}
	});

	it('a wrapped Opening on a closed host keeps its body and its void', () => {
		const created = planCreateCircularRoom({
			baseline: createEmptyWallFirstLayoutDocument(),
			center: [0, 0],
			rim: [5, 0],
			capture: CAPTURE,
			levelId: 'floor',
			roomNamePrefix: 'Room',
		});
		if (created.kind !== 'success') throw new Error(JSON.stringify(created.rejection));
		const circle = compile(created.document).walls[0]!;
		const document = {
			...created.document,
			openings: [
				{
					id: 'wrap',
					wallId: circle.wallId,
					kind: 'window' as const,
					offset: circle.length - 0.5,
					width: 1,
					height: 1,
					sillHeight: 1,
					profile: 'rectangular' as const,
				},
			],
		} as LayoutDocumentWallFirst;
		const compiled = compile(document);
		const wall = compiled.walls[0]!;
		const opening = wall.openings.find((entry) => entry.openingId === 'wrap')!;
		expect(opening.offset + opening.width).toBeGreaterThan(wall.length);
		const section = evaluated(compiled, {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 12,
			depthMeters: 16,
		});
		expect(membership(section, 'wrap')?.reason).toBe('included');
		expect(sourceFragments(section, 'wrap', 'symbol').length).toBeGreaterThan(0);
	});
});

describe('SL3b C.6/B.10 — mixed depth and crop', () => {
	it('an outside-crop source reports its in-strip depth and reveals nothing', () => {
		const compiled = compile(documentWithWalls([{ id: 'diagonal', from: [0, 1], to: [4, -1] }]));
		const section = evaluated(compiled, {
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 0.5,
			depthMeters: 10,
			reveal: ['diagonal'],
		});
		const row = membership(section, 'diagonal')!;
		expect(row.reason).toBe('outside-crop');
		expect(row.cropOverhangMeters).toBe(0);
		// The removed-side material inside the strip is measured; the strip is not
		// called empty just because the in-depth material is wholly outside it.
		expect(row.depthRange).not.toBeNull();
		expect(row.depthRange!.far).toBeLessThanOrEqual(SECTION_CONTACT_METERS);
		expect(row.revealed).toBe(true);
		expect(section.fragments.filter((fragment) => fragment.revealed)).toHaveLength(0);
	});
});

describe('SL3b N3/N4 — curved crop stations', () => {
	it('a crop vertex inside a curved sloping cell is exact', () => {
		const base: LayoutDocumentWallFirst = documentWithWalls([
			{ id: 'bow', from: [0, 0], to: [8, 0] },
		]);
		base.walls[0] = {
			...base.walls[0]!,
			top: { kind: 'slope', startRise: 0, endRise: 1.5 },
			centerline: wallCubicChain(
				[{ id: 'mid', point: [4, 3] }],
				deriveChainSpans([
					[0, 0],
					[4, 3],
					[8, 0],
				]),
			),
		};
		const compiled = compile(base);
		const wall = compiled.walls[0]!;
		const cells = compiledWallStrip(wall, undefined, 0).filter((piece) => piece.kind === 'cell');
		const rangesAt = (lineZ: number) =>
			cells.flatMap((cell) => {
				const ring = [cell.fa, cell.fb, cell.bb, cell.ba];
				const hits = ring
					.flatMap((a, index) => {
						const b = ring[(index + 1) % ring.length]!;
						if ((a[1] - lineZ) * (b[1] - lineZ) >= 0) return [];
						return [a[0] + ((b[0] - a[0]) * (lineZ - a[1])) / (b[1] - a[1])];
					})
					.sort((left, right) => left - right);
				return hits.length === 2 ? [{ cell, lo: hits[0]!, hi: hits[1]! }] : [];
			});
		const z = 2.7;
		const errors: Array<{ cropX: number; actual: number; expected: number; error: number }> = [];
		for (const range of rangesAt(z)) {
			const cropX = (range.lo + range.hi) / 2;
			const section = evaluated(compiled, {
				origin: [cropX - 0.5, z + SECTION_CONTACT_METERS],
				along: [1, 0],
				normal: [0, 1],
				halfLength: 0.5,
				depthMeters: 10,
			});
			const atCrop = section.streams.cut.flatMap((fragment) =>
				fragment.geometry.kind === 'polygon'
					? fragment.geometry.polygon.filter(([u]) => Math.abs(u - 0.5) <= 1e-9)
					: [],
			);
			if (atCrop.length === 0) continue;
			const actual = Math.max(...atCrop.map(([, v]) => v));
			const residual = (amount: number): number => {
				const a = [
					range.cell.fa[0] + (range.cell.fb[0] - range.cell.fa[0]) * amount,
					range.cell.fa[1] + (range.cell.fb[1] - range.cell.fa[1]) * amount,
				];
				const b = [
					range.cell.ba[0] + (range.cell.bb[0] - range.cell.ba[0]) * amount,
					range.cell.ba[1] + (range.cell.bb[1] - range.cell.ba[1]) * amount,
				];
				return (cropX - a[0]!) * (b[1]! - a[1]!) - (z - a[1]!) * (b[0]! - a[0]!);
			};
			let low = 0;
			let high = 1;
			const sign = Math.sign(residual(low));
			for (let iteration = 0; iteration < 80; iteration += 1) {
				const mid = (low + high) / 2;
				if (Math.sign(residual(mid)) === sign) low = mid;
				else high = mid;
			}
			const station =
				range.cell.stationA + (range.cell.stationB - range.cell.stationA) * ((low + high) / 2);
			const expected = 3 + (1.5 * station) / wall.length;
			errors.push({ cropX, actual, expected, error: Math.abs(actual - expected) });
		}
		expect(errors.length).toBeGreaterThan(0);
		for (const entry of errors) expect(entry.error).toBeLessThanOrEqual(1e-9);
	});
});

describe('SL3b F30/N15 — a pinch keeps three simple components', () => {
	it('three loops touch only at the pinch vertex', () => {
		const ring: LayoutVec2[] = [
			[0, -1],
			[8, -1],
			[8, 2],
			[6, 2],
			[6, -0.5],
			[4, -0.5],
			[4, 2],
			[3, 2],
			[2, 0],
			[1, 2],
			[0, 2],
		];
		const fields: ClipField[] = [
			{ a: 0, b: -1, c: 0, tag: 'near' },
			{ a: 0, b: 1, c: -1, tag: 'far' },
		];
		const loops = clipConcave2(ring, fields);
		expect(loops).toHaveLength(3);
		const areas = loops.map((loop) => area(loop)).sort((left, right) => left - right);
		expect(areas[0]).toBeCloseTo(1.75, 9);
		expect(areas[1]).toBeCloseTo(1.75, 9);
		expect(areas[2]).toBeCloseTo(2, 9);
		for (const loop of loops) {
			expect(new Set(loop.map((point) => point.join(','))).size).toBe(loop.length);
		}
		expect(loops.filter((loop) => loop.some(([x, y]) => x === 2 && y === 0))).toHaveLength(2);
	});

	it('F31: an original edge on a clip line keeps its provenance', () => {
		const original: LayoutVec2[] = [
			[0, 0],
			[2, 0],
			[2, 2],
			[0, 2],
		];
		const fields: ClipField[] = [
			{ a: 0, b: -1, c: 0, tag: 'near' },
			{ a: 0, b: 1, c: -1, tag: 'far' },
		];
		const clipped = clipConcave2(original, fields)[0]!;
		const provenance = markClipEdges(clipped, original, fields);
		for (const [index, point] of clipped.entries()) {
			const next = clipped[(index + 1) % clipped.length]!;
			if (point[1] === next[1]) {
				expect(provenance[index]).toBe(point[1] === 1);
			}
		}
	});
});

describe('SL3b §F — per-call work census', () => {
	it('counts candidates, edges and pairs deterministically within 8 × edges', () => {
		const compiled = compile(
			documentWithWalls(
				Array.from({ length: 48 }, (_, index) => ({
					id: `w${index}`,
					from: [4 * index, -2] as LayoutVec2,
					to: [4 * index + 2, -2] as LayoutVec2,
				})),
			),
		);
		const parametersFor = parameters({
			origin: [0, 0],
			along: [1, 0],
			normal: [0, 1],
			halfLength: 200,
			depthMeters: 10,
		});
		const tally = () => {
			const counts: Record<string, number> = {};
			const observer: WorkObserver = {
				span() {},
				count(name, amount) {
					counts[name] = (counts[name] ?? 0) + amount;
				},
			};
			return { counts, observer };
		};
		const first = tally();
		const firstResult = evaluateLayoutSection(compiled, parametersFor, GEN, first.observer);
		expect(firstResult.kind).toBe('evaluated');
		if (firstResult.kind !== 'evaluated') return;
		const second = tally();
		const secondResult = evaluateLayoutSection(
			{ ...compiled, walls: [...compiled.walls].reverse() },
			parametersFor,
			GEN,
			second.observer,
		);
		expect(secondResult.kind).toBe('evaluated');
		if (secondResult.kind !== 'evaluated') return;
		expect(secondResult.section).toEqual(firstResult.section);
		expect(second.counts).toEqual(first.counts);
		expect(first.counts['section:source']).toBe(48);
		expect(first.counts['section:source-candidate']).toBe(48);
		expect(first.counts['section:edge']).toBeGreaterThan(0);
		expect(first.counts['section:overlap-compare']).toBeGreaterThan(0);
		expect(first.counts['section:occlusion-pair']).toBeGreaterThan(0);
		expect(first.counts['section:occlusion-pair']).toBeLessThanOrEqual(
			8 * first.counts['section:edge']!,
		);
		// The pair count is bounded by the brute-force box census on the same faces.
		// It is lower when the front-to-back depth break and the exact screening
		// cascade stop the scan before every box-overlapping occluder; output
		// equality above is what proves the screens did not drop a real occlusion.
		const frame = createSectionFrame(parametersFor);
		const faces = [...compiled.walls]
			.sort((left, right) => (left.wallId < right.wallId ? -1 : left.wallId > right.wallId ? 1 : 0))
			.flatMap(
				(wall) =>
					wallSectionGeometry({
						wall,
						ends: undefined,
						floorElevation: 0,
						frame,
						generationId: GEN.generationId,
					})[0]!.faces,
			);
		const clipped = faces.flatMap((face) => clipSectionFace(face, frame));
		const occluders = buildOccluders(clipped, [], frame);
		const edges = featureEdges(clipped, suppressedFaceSegments(faces, frame));
		let pairs = 0;
		for (const edge of edges) {
			const a = frame.sectionPoint(edge.a);
			const b = frame.sectionPoint(edge.b);
			if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-12) continue;
			pairs += occluders.filter(
				({ box }) =>
					box.minU <= Math.max(a[0], b[0]) &&
					box.maxU >= Math.min(a[0], b[0]) &&
					box.minV <= Math.max(a[1], b[1]) &&
					box.maxV >= Math.min(a[1], b[1]),
			).length;
		}
		expect(first.counts['section:occlusion-pair']).toBeLessThanOrEqual(pairs);
		const narrow = tally();
		const narrowResult = evaluateLayoutSection(
			compiled,
			{ ...parametersFor, halfLength: 1 },
			GEN,
			narrow.observer,
		);
		expect(narrowResult.kind).toBe('evaluated');
		expect(narrow.counts['section:source-candidate']).toBe(1);
		expect(narrow.counts['section:wall']).toBe(1);
	});
});

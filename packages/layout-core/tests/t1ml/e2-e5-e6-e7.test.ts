/**
 * DISPOSABLE T1 multilevel experiments: E2 upper-storey edits, E5 support and
 * overhead scoping, E6 fits on a raised datum, E7 multilevel Section, P1 Plan
 * contamination.
 */
import { describe, expect, it } from 'vitest';
import { compileWallFirstLayoutGeometryFresh, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import {
	createEmptyWallFirstLayoutDocument,
	planWallChain,
	type LayoutDocumentWallFirst,
	type LayoutWall,
} from '@portfolio/layout-core/wall';
import {
	floorSupportSnapshotOf,
	overheadSupportSnapshotOf,
	planCreateRegion,
	planFitWallsToRegion,
	planFitRegionToWalls,
	planSetRegionForm,
	queryFloorSupports,
	queryOverheadSupports,
} from '@portfolio/layout-core/room';
import { evaluateLayoutPlan, evaluateLayoutSection } from '@portfolio/layout-core/world';
import { captureFor, freshCapture } from '../__fixtures__/layout-id-capture';
import { blocking, compileLevels, levelIndex, projectLevel, sha, spliceLevel, stackedDocument, type MlDocument } from './ml-harness';

const log = (label: string, value: unknown) => console.log(`[t1ml] ${label}: ${JSON.stringify(value)}`);

function chain(baseline: LayoutDocumentWallFirst, points: LayoutVec2[], close: boolean, height = 3) {
	const plan = planWallChain({ baseline, points, close, capture: freshCapture(), levelId: baseline.floor.id, height });
	return plan;
}

describe('E2 — overlapping storeys: draw, then edit upper walls', () => {
	const CROSS: LayoutVec2[] = [
		[-1, 1.5],
		[5, 1.5],
	];

	it('today (one floor): a stroke crossing the lower Room nodes into it and divides it', () => {
		const flat = projectLevel(stackedDocument(), 'level-0');
		const plan = chain(flat, CROSS, false);
		if (plan.kind !== 'success') {
			log('flat cross stroke', plan.rejection.code);
			return;
		}
		log('flat cross: rooms before→after', [flat.rooms.map((room) => room.id), plan.document.rooms.map((room) => room.id)]);
		log('flat cross: walls before→after', [flat.walls.length, plan.document.walls.length]);
		log('flat cross: L0-room boundary after', plan.document.rooms[0]!.boundary.map((ref) => ref.wallId));
		log('flat cross: new wall endpoints', plan.document.walls.slice(4).map((w) => [w.startJunctionId, w.endJunctionId]));
		log('flat cross: compile blocking', blocking(compileWallFirstLayoutGeometryFresh(plan.document).issues).map((i) => (i as { code: string }).code));
	});

	it('projection: the same stroke on level-1 leaves every level-0 record identical by reference', () => {
		const doc = stackedDocument();
		const view = projectLevel(doc, 'level-1');
		const plan = chain(view, CROSS, false);
		expect(plan.kind).toBe('success');
		if (plan.kind !== 'success') return;
		const next = spliceLevel(doc, 'level-1', plan.document);
		expect(levelIndex(next).issues).toEqual([]);
		const idx0 = levelIndex(doc);
		const idx1 = levelIndex(next);
		const stored = (d: MlDocument, idx: typeof idx0) => ({
			junctions: d.junctions.filter((j) => j.levelId === 'level-0'),
			walls: d.walls.filter((w) => idx.wallLevel.get(w.id) === 'level-0'),
			rooms: d.rooms.filter((r) => idx.roomLevel.get(r.id) === 'level-0'),
		});
		const before = stored(doc, idx0);
		const after = stored(next, idx1);
		for (const key of ['junctions', 'walls', 'rooms'] as const) {
			expect(after[key].length).toBe(before[key].length);
			after[key].forEach((record, index) => expect(record).toBe(before[key][index]));
		}
		const lowerCompiled = (d: MlDocument) => compileWallFirstLayoutGeometryFresh(projectLevel(d, 'level-0'));
		expect(sha(lowerCompiled(next))).toBe(sha(lowerCompiled(doc)));
		log('projection cross: level-1 rooms after', projectLevel(next, 'level-1').rooms.map((room) => [room.id, room.boundary.length]));
		const compiled = compileLevels(next);
		expect(blocking(compiled.issues)).toEqual([]);
		// Delete-equivalent: splicing the untouched level-1 back keeps level-0 identity too.
		const back = spliceLevel(next, 'level-1', view);
		expect(back.rooms.find((r) => r.id === 'L0-room')).toBe(before.rooms[0]);
	});
});

describe('E5 — support at one (x, z) with two storeys stacked', () => {
	const merged = compileLevels(stackedDocument()).geometry;

	it('floor support: unscoped finds both floors; a level scope selects exactly one', () => {
		const snapshot = floorSupportSnapshotOf(merged);
		const unscoped = queryFloorSupports(snapshot, { generationId: 'g', x: 2, z: 1.5 });
		log('floor support unscoped', unscoped.kind === 'supported' || unscoped.kind === 'ambiguous' ? (unscoped as { candidates?: unknown }).candidates ?? unscoped : unscoped);
		const scoped = queryFloorSupports(snapshot, { generationId: 'g', x: 2, z: 1.5, scope: { floorId: 'level-1' } });
		log('floor support scoped level-1', scoped);
	});

	it('overhead support from a level-0 pendant at y=1.0', () => {
		const snapshot = overheadSupportSnapshotOf(merged);
		const fromLower = queryOverheadSupports(snapshot, { generationId: 'g', x: 2, z: 1.5, aboveElevation: 1.0 });
		log('overhead from y=1.0 (expect level-0 lid at 3.0)', fromLower);
		const fromUpper = queryOverheadSupports(snapshot, { generationId: 'g', x: 2, z: 1.5, aboveElevation: 4.5 });
		log('overhead from y=4.5 (expect level-1 lid at 6.5)', fromUpper);
	});
});

describe('E6 — sloped/gabled Wall on a +3.5 m datum, then fit to a roof', () => {
	const HALL: LayoutVec2[] = [[0, 0], [12, 0], [12, 6], [0, 6]];
	const FOOT: LayoutVec2[] = [[-0.5, -0.5], [12.5, -0.5], [12.5, 6.5], [-0.5, 6.5]];

	function hallAt(elevation: number) {
		const empty = createEmptyWallFirstLayoutDocument();
		const base = { ...empty, floor: { ...empty.floor, elevation } };
		const walls = chain(base, HALL, true, 2.5);
		if (walls.kind !== 'success') throw new Error(walls.rejection.message);
		const created = planCreateRegion({
			baseline: walls.document,
			capture: captureFor(`t1ml-e6-${elevation}`),
			intent: { role: 'overhead', footprint: FOOT, elevation: 3, thickness: 0.2 },
		});
		if (created.kind !== 'success') throw new Error(created.rejection.message);
		const formed = planSetRegionForm(created.document, created.regionId, {
			kind: 'gable',
			rise: 2,
			azimuth: Math.PI / 2,
			ridgeOffset: 0,
		});
		if (formed.kind !== 'success') throw new Error(formed.rejection.message);
		return { document: formed.document, regionId: created.regionId };
	}

	const authoredTops = (document: LayoutDocumentWallFirst) =>
		document.walls.map((wall: LayoutWall) => [wall.height, wall.top]);

	it('fit roof→walls then walls→roof writes identical floor-relative values at datum 0 and 3.5', () => {
		const results = [0, 3.5].map((elevation) => {
			const { document, regionId } = hallAt(elevation);
			const compiled = compileWallFirstLayoutGeometryFresh(document);
			expect(blocking(compiled.issues)).toEqual([]);
			const roofFit = planFitRegionToWalls(document, compiled.geometry, regionId, document.walls.map((wall) => wall.id));
			if (roofFit.kind !== 'success') throw new Error(JSON.stringify(roofFit));
			const roofCompiled = compileWallFirstLayoutGeometryFresh(roofFit.document).geometry;
			const wallFit = planFitWallsToRegion(roofFit.document, roofCompiled, regionId, roofFit.document.walls.map((wall) => wall.id));
			if (wallFit.kind !== 'success') throw new Error(JSON.stringify(wallFit));
			return {
				region: roofFit.document.regions[0],
				walls: authoredTops(wallFit.document),
			};
		});
		log('E6 region @0 vs @3.5', [results[0]!.region!.elevation, results[1]!.region!.elevation]);
		log('E6 first wall @0 vs @3.5', [results[0]!.walls[0], results[1]!.walls[0]]);
		log('E6 walls @0', results[0]!.walls);
		log('E6 walls @3.5', results[1]!.walls);
		expect(results[1]!.region!.elevation).toBe(results[0]!.region!.elevation);
	});
});

describe('E7 — multilevel Section through two storeys', () => {
	it('cuts each storey at its own datum; records bottom faces and dimension inputs', () => {
		const merged = compileLevels(stackedDocument()).geometry;
		const result = evaluateLayoutSection(
			merged,
			{ origin: [2, -1], along: [0, 1], normal: [1, 0], halfLength: 3, depthMeters: 4, datumMeters: 0, sourceKindFilter: null, reveal: [] } as never,
			{ generationId: 'gen' },
		);
		if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
		const section = (result as unknown as { section: Record<string, unknown> }).section;
		log('E7 section keys', Object.keys(section));
		const streams = section.streams as Record<string, { ref?: { sourceId: string }; sourceId?: string; geometry?: unknown }[]>;
		log('E7 stream counts', Object.fromEntries(Object.entries(streams).map(([k, v]) => [k, v.length])));
		const first = Object.values(streams).flat()[0];
		log('E7 first fragment', first);
		const ys = (value: unknown): number[] => {
			const out: number[] = [];
			const walk = (v: unknown) => {
				if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number') out.push(v[1]);
				else if (Array.isArray(v)) v.forEach(walk);
				else if (v && typeof v === 'object') Object.values(v).forEach(walk);
			};
			walk(value);
			return out;
		};
		const bySource: Record<string, [number, number]> = {};
		for (const [stream, fragments] of Object.entries(streams))
			for (const fragment of fragments) {
				const id = `${stream}:${(fragment as { ref?: { sourceId: string } }).ref?.sourceId ?? (fragment as { sourceId?: string }).sourceId}`;
				const v = ys((fragment as { geometry?: unknown }).geometry ?? fragment);
				if (!v.length) continue;
				const prev = bySource[id] ?? [Infinity, -Infinity];
				bySource[id] = [Math.min(prev[0], ...v), Math.max(prev[1], ...v)];
			}
		log('E7 v-extent by stream:source', bySource);
	});
});

describe('P1 — Plan contamination and the missing upper cut bound', () => {
	const params = (over: Record<string, unknown> = {}) => ({
		cutHeightMeters: 1.2,
		depthMeters: 100,
		lateralSpanHalfWidthMeters: null,
		sourceKindFilter: null,
		reveal: [],
		...over,
	});
	const tally = (evaluation: unknown) => {
		const fragments = (evaluation as { fragments: { ref: { sourceId: string; stream: string } }[] }).fragments;
		const counts: Record<string, number> = {};
		for (const fragment of fragments) {
			const level = fragment.ref.sourceId.startsWith('L1') ? 'L1' : fragment.ref.sourceId.startsWith('L0') ? 'L0' : 'other';
			const key = `${level}:${fragment.ref.stream}`;
			counts[key] = (counts[key] ?? 0) + 1;
		}
		return counts;
	};

	it('merged geometry at the level-1 datum draws level-0 walls as cut; the level-1 subset does not', () => {
		const doc = stackedDocument();
		const merged = compileLevels(doc).geometry;
		const upperOnly = compileWallFirstLayoutGeometryFresh(projectLevel(doc, 'level-1')).geometry;
		const at = (geometry: typeof merged, datumMeters: number) => {
			const result = evaluateLayoutPlan(geometry, params() as never, { generationId: 'g', target: [2, 1.5], datumMeters } as never);
			if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
			return result.plan;
		};
		log('P1 merged @ level-1 datum 3.5', tally(at(merged, 3.5)));
		log('P1 merged @ level-0 datum 0', tally(at(merged, 0)));
		log('P1 level-1 subset @ 3.5', tally(at(upperOnly, 3.5)));
		// Subject-datum counterfactual: lower walls are 0..3 world; at viewer datum 3.5 the cut is 4.7.
		const membership = (at(merged, 3.5) as unknown as { membership: { sourceId: string; reason: string }[] }).membership;
		log('P1 merged @3.5 membership L0-w0', membership.find((row) => row.sourceId === 'L0-w0'));
	});
});

describe('E2b — a stroke that starts on an existing corner', () => {
	const FROM_CORNER: LayoutVec2[] = [
		[4, 3],
		[6, 5],
	];
	it('flat: joins the lower storey corner; projection: joins only its own level corner', () => {
		const flat = projectLevel(stackedDocument(), 'level-0');
		const flatPlan = chain(flat, FROM_CORNER, false);
		if (flatPlan.kind !== 'success') throw new Error(flatPlan.rejection.code);
		log('E2b flat new wall start junction', flatPlan.document.walls.at(-1)!.startJunctionId);
		const doc = stackedDocument();
		const view = projectLevel(doc, 'level-1');
		const plan = chain(view, FROM_CORNER, false);
		if (plan.kind !== 'success') throw new Error(plan.rejection.code);
		const next = spliceLevel(doc, 'level-1', plan.document);
		log('E2b projection new wall start junction', plan.document.walls.at(-1)!.startJunctionId);
		expect(levelIndex(next).issues).toEqual([]);
		expect(levelIndex(next).wallLevel.get(plan.document.walls.at(-1)!.id)).toBe('level-1');
	});
});

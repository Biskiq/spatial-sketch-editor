/**
 * DISPOSABLE T1 multilevel experiment E8: per-level compile and reuse at scale.
 * Deterministic counters and record identity only; no wall-clock assertion.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	compileWallFirstLayoutGeometryFresh,
	createLayoutCompileReuse,
} from '@portfolio/layout-core/geometry';
import { LAYOUT_WALL_FIRST_FORMAT_VERSION, type LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import { buildScaleFixture, SCALE_FIXTURE_SEEDS } from '../__fixtures__/layout-scale-fixtures';
import { blocking, mergeCompiled, projectLevel, spliceLevel, stableProjector, type MlDocument } from './ml-harness';

function prefixed(document: LayoutDocumentWallFirst, prefix: string): LayoutDocumentWallFirst {
	const ids = new Set<string>([
		...document.junctions.map((r) => r.id),
		...document.walls.map((r) => r.id),
		...document.rooms.map((r) => r.id),
		...document.openings.map((r) => r.id),
		...document.regions.map((r) => r.id),
	]);
	const text = JSON.stringify({ ...document, objects: [] }).replace(/"([^"\\]+)"/g, (whole, value: string) =>
		ids.has(value) ? `"${prefix}${value}"` : whole,
	);
	return JSON.parse(text) as LayoutDocumentWallFirst;
}

describe('E8 — three stacked medium storeys: flat vs per-level compile', { timeout: 120_000 }, () => {
	const base = buildScaleFixture(SCALE_FIXTURE_SEEDS.medium);
	const parts = ['L0-', 'L1-', 'L2-'].map((p) => prefixed(base, p));
	const ml: MlDocument = {
		units: 'meters',
		formatVersion: 13,
		levels: parts.map((_, i) => ({ id: `level-${i}`, name: `L${i}`, elevation: i * 3.5 })),
		junctions: parts.flatMap((p, i) => p.junctions.map((j) => ({ ...j, levelId: `level-${i}` }))),
		walls: parts.flatMap((p) => p.walls),
		rooms: parts.flatMap((p) => p.rooms),
		openings: parts.flatMap((p) => p.openings),
		objects: [],
		regions: parts.flatMap((p, i) => p.regions.map((r) => ({ ...r, levelId: `level-${i}` }))),
	};
	const flat: LayoutDocumentWallFirst = {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		floor: { id: 'floor-0', name: 'Ground', elevation: 0 },
		junctions: parts.flatMap((p) => p.junctions),
		walls: parts.flatMap((p) => p.walls),
		rooms: parts.flatMap((p) => p.rooms),
		openings: parts.flatMap((p) => p.openings),
		objects: [],
		regions: parts.flatMap((p) => p.regions),
	};
	const views = ml.levels.map((level) => projectLevel(ml, level.id));

	const editWall = (document: LayoutDocumentWallFirst, id: string, height: number): LayoutDocumentWallFirst => ({
		...document,
		walls: document.walls.map((wall) => (wall.id === id ? { ...wall, height } : wall)),
	});
	const target = parts[2]!.walls[0]!.id;
	const EDIT_COUNTERS = {
		wallsEvaluated: 1,
		wallsReused: 399,
		openingsEvaluated: 1,
		junctionsEvaluated: 2,
		junctionsReused: 398,
		roomsEvaluated: 1,
		roomsReused: 99,
		signatureVisits: 900,
		entities: 500,
	};

	it('per-level compile equals the flat compile floor-locally, with world Y offset by exactly the datum', () => {
		const flatCompiled = compileWallFirstLayoutGeometryFresh(flat);
		expect(blocking(flatCompiled.issues)).toEqual([]);
		const merged = mergeCompiled(views.map((view) => compileWallFirstLayoutGeometryFresh(view)));
		expect(blocking(merged.issues)).toEqual([]);
		const flatById = new Map(flatCompiled.geometry.walls.map((wall) => [wall.wallId, wall]));
		expect(merged.geometry.walls.length).toBe(1200);
		for (const wall of merged.geometry.walls) {
			const twin = flatById.get(wall.wallId)!;
			expect(wall.solidSpans).toEqual(twin.solidSpans);
			expect(wall.sections).toEqual(twin.sections);
			const datum = ml.levels.find((level) => level.id === wall.floorId)!.elevation;
			expect(wall.bounds3.min[1] - twin.bounds3.min[1]).toBeCloseTo(datum, 12);
			expect(wall.bounds3.max[1] - twin.bounds3.max[1]).toBeCloseTo(datum, 12);
		}
	});

	it('an edit on one storey re-evaluates only its neighbourhood inside that storey alone', () => {
		const flatReuse = createLayoutCompileReuse();
		compileWallFirstLayoutGeometry(flat, undefined, flatReuse);
		compileWallFirstLayoutGeometry(editWall(flat, target, 3.1), undefined, flatReuse);
		// The flat session revisits every storey's signatures for a one-wall edit.
		expect(flatReuse.counters).toMatchObject({ wallsEvaluated: 1, wallsReused: 1199, signatureVisits: 2700 });
		const sessions = views.map(() => createLayoutCompileReuse());
		views.forEach((view, i) => compileWallFirstLayoutGeometry(view, undefined, sessions[i]));
		const untouched = sessions.slice(0, 2).map((session) => ({ ...session.counters }));
		compileWallFirstLayoutGeometry(editWall(views[2]!, target, 3.1), undefined, sessions[2]);
		expect(sessions[2]!.counters).toMatchObject(EDIT_COUNTERS);
		// The other storeys' sessions are not consulted at all.
		expect(sessions.slice(0, 2).map((session) => ({ ...session.counters }))).toEqual(untouched);
	});

	it('re-projection after splice: signature reuse holds; a memoised projector also keeps record identity', () => {
		const sessions = views.map(() => createLayoutCompileReuse());
		views.forEach((view, i) => compileWallFirstLayoutGeometry(view, undefined, sessions[i]));
		const next = spliceLevel(ml, 'level-2', editWall(views[2]!, target, 3.3));
		const naive = projectLevel(next, 'level-2');
		// The naive projection re-strips Junctions: new objects, same signatures.
		expect(naive.junctions[0]).not.toBe(views[2]!.junctions[0]);
		expect(naive.walls[1]).toBe(views[2]!.walls[1]);
		compileWallFirstLayoutGeometry(naive, undefined, sessions[2]);
		expect(sessions[2]!.counters).toMatchObject(EDIT_COUNTERS);
		// A projector memoised on stored records returns the same stripped record.
		const project = stableProjector();
		const first = project(ml, 'level-2');
		const again = project(spliceLevel(ml, 'level-2', editWall(first, target, 3.4)), 'level-2');
		first.junctions.forEach((junction, index) => expect(again.junctions[index]).toBe(junction));
		first.walls.forEach((wall, index) => {
			if (wall.id !== target) expect(again.walls[index]).toBe(wall);
		});
	});
});

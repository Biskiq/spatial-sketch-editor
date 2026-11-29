/** DISPOSABLE T1 multilevel experiment E8: per-level compile and reuse cost. */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	compileWallFirstLayoutGeometryFresh,
	createLayoutCompileReuse,
} from '@portfolio/layout-core/geometry';
import { LAYOUT_WALL_FIRST_FORMAT_VERSION, type LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import { buildScaleFixture, SCALE_FIXTURE_SEEDS } from '../__fixtures__/layout-scale-fixtures';
import { blocking, mergeCompiled, projectLevel, spliceLevel, type MlDocument } from './ml-harness';

const log = (label: string, value: unknown) => console.log(`[t1ml] ${label}: ${JSON.stringify(value)}`);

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

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
function time(fn: () => void, runs = 5): number {
	const samples: number[] = [];
	for (let i = 0; i < runs; i += 1) {
		const t = performance.now();
		fn();
		samples.push(performance.now() - t);
	}
	return Math.round(median(samples) * 10) / 10;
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

	it('cold: one flat compile vs three per-level compiles of the same content', () => {
		expect(blocking(compileWallFirstLayoutGeometryFresh(flat).issues)).toEqual([]);
		for (const view of views) expect(blocking(compileWallFirstLayoutGeometryFresh(view).issues)).toEqual([]);
		const flatMs = time(() => compileWallFirstLayoutGeometryFresh(flat));
		const levelsMs = time(() => views.forEach((view) => compileWallFirstLayoutGeometryFresh(view)));
		log('E8 cold ms flat vs per-level (walls)', { flatMs, levelsMs, walls: flat.walls.length });
	});

	it('warm edit on the top storey: flat reuse vs per-level reuse sessions', () => {
		const editWall = (document: LayoutDocumentWallFirst, id: string, height: number): LayoutDocumentWallFirst => ({
			...document,
			walls: document.walls.map((wall) => (wall.id === id ? { ...wall, height } : wall)),
		});
		const target = parts[2]!.walls[0]!.id;
		const flatReuse = createLayoutCompileReuse();
		compileWallFirstLayoutGeometry(flat, undefined, flatReuse);
		let h = 3;
		const flatWarm = time(() => {
			h += 0.01;
			compileWallFirstLayoutGeometry(editWall(flat, target, h), undefined, flatReuse);
		});
		const flatStats = { ...flatReuse.counters };
		const sessions = views.map(() => createLayoutCompileReuse());
		views.forEach((view, i) => compileWallFirstLayoutGeometry(view, undefined, sessions[i]));
		const levelWarm = time(() => {
			h += 0.01;
			compileWallFirstLayoutGeometry(editWall(views[2]!, target, h), undefined, sessions[2]);
		});
		const levelStats = { ...sessions[2]!.counters };
		log('E8 warm ms flat vs edited-level only', { flatWarm, levelWarm });
		log('E8 warm counters flat', flatStats);
		log('E8 warm counters level-2', levelStats);
	});

	it('re-projection from the stored document: record identity and merge cost', () => {
		const sessions = views.map(() => createLayoutCompileReuse());
		const parts0 = views.map((view, i) => compileWallFirstLayoutGeometry(view, undefined, sessions[i]));
		const target = parts[2]!.walls[0]!.id;
		const edited = { ...views[2]!, walls: views[2]!.walls.map((w) => (w.id === target ? { ...w, height: 3.3 } : w)) };
		const next = spliceLevel(ml, 'level-2', edited);
		const reprojected = projectLevel(next, 'level-2');
		const sameJunction = reprojected.junctions[0] === views[2]!.junctions[0];
		const sameWall = reprojected.walls[1] === views[2]!.walls[1];
		compileWallFirstLayoutGeometry(reprojected, undefined, sessions[2]);
		log('E8b naive re-projection identity {junction, wall}', { sameJunction, sameWall });
		log('E8b warm counters after naive re-projection', { ...sessions[2]!.counters });
		const mergeMs = time(() => mergeCompiled(parts0), 9);
		log('E8b merge ms (3 x 400 walls)', mergeMs);
	});
});


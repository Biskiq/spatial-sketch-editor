/**
 * ML11b — the raised-Wall retained-delta fallback, qualified on a mixed-base edit.
 *
 * A document with any raised Wall deliberately bypasses the datum-relative
 * retained delta and recompiles fresh. That is a correctness guard, not an
 * optimization claim. This case measures the representative cost against the
 * same authored edit on a flat document and pins that the fallback result is
 * exactly the fresh result.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	compileWallFirstLayoutGeometryFresh,
	createLayoutCompileReuse,
	type CompiledLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	createEmptyWallFirstLayoutDocument,
	planWallChain,
	type LayoutDocumentFields,
} from '@portfolio/layout-core/wall';
import { captureFor } from './__fixtures__/layout-id-capture';

const CELLS_X = 6;
const CELLS_Z = 5;
const FOOTPRINT: LayoutVec2[] = [
	[0, 0],
	[4, 0],
	[4, 3],
	[0, 3],
];

function build(mixed: boolean): LayoutDocumentFields {
	let document = createEmptyWallFirstLayoutDocument();
	const levelId = document.levels[0]!.id;
	for (let row = 0; row < CELLS_Z; row += 1) {
		for (let column = 0; column < CELLS_X; column += 1) {
			const raised = mixed && (row + column) % 2 === 1;
			const plan = planWallChain({
				baseline: document,
				points: FOOTPRINT.map(
					([x, z]) => [x + column * 6, z + row * 4] as LayoutVec2,
				),
				close: true,
				capture: captureFor(`ml11b-retained-${mixed ? 'mixed' : 'flat'}-${row}-${column}`),
				levelId,
				baseOffset: raised ? 2.6 : 0,
				height: raised ? 1.1 : 2.4,
			});
			if (plan.kind !== 'success') throw new Error(plan.rejection.message);
			document = plan.document;
		}
	}
	return document;
}

function editOneWall(document: LayoutDocumentFields): {
	document: LayoutDocumentFields;
	wallId: string;
} {
	const wallId = document.walls[0]!.id;
	return {
		wallId,
		document: {
			...document,
			walls: document.walls.map((wall) =>
				wall.id === wallId ? { ...wall, height: wall.height + 0.1 } : wall,
			),
		},
	};
}

function milliseconds(run: () => void, iterations = 9): number {
	for (let index = 0; index < 2; index += 1) run();
	const samples: number[] = [];
	for (let index = 0; index < iterations; index += 1) {
		const started = performance.now();
		run();
		samples.push(performance.now() - started);
	}
	samples.sort((a, b) => a - b);
	return samples[Math.floor(samples.length / 2)]!;
}

function geometryFacts(geometry: CompiledLayoutGeometry) {
	return {
		walls: geometry.walls.map(({ wallId, bounds3, baseOffset }) => ({
			wallId,
			bounds3,
			baseOffset,
		})),
		rooms: geometry.rooms.map(({ roomId, floorElevation, ceilingElevation }) => ({
			roomId,
			floorElevation,
			ceilingElevation,
		})),
		junctions: (geometry.junctions ?? []).map(({ junctionId, bounds3, baseOffset }) => ({
			junctionId,
			bounds3,
			baseOffset,
		})),
	};
}

describe('ML11b — retained delta falls back for raised Walls', () => {
	// The cost probe builds two 30-Wall documents and runs a median of nine full
	// compiles; measured 3.4–5.2 s on CI runners, so this declares the fast-lane
	// budget explicitly instead of inheriting Vitest's 5 s default.
	it('matches fresh geometry and measures the mixed-base edit cost', () => {
		const mixed = build(true);
		const flat = build(false);
		const mixedEdit = editOneWall(mixed);
		const flatEdit = editOneWall(flat);

		const mixedReuse = createLayoutCompileReuse();
		compileWallFirstLayoutGeometry(mixed, undefined, mixedReuse);
		const retained = compileWallFirstLayoutGeometry(
			mixedEdit.document,
			undefined,
			mixedReuse,
		);
		expect(retained.issues).toEqual([]);
		expect(geometryFacts(retained.geometry)).toEqual(
			geometryFacts(compileWallFirstLayoutGeometryFresh(mixedEdit.document).geometry),
		);
		// The datum-relative delta is bypassed, but the base-aware full compiler
		// still reuses every untouched Wall: the fallback is not a cold pass.
		expect(mixedReuse.stats.cold).toBe(false);
		expect(mixedReuse.stats.wallsEvaluated).toBeLessThan(mixedEdit.document.walls.length);
		expect(mixedReuse.stats.wallsReused).toBeGreaterThan(0);
		expect(
			mixedReuse.stats.wallsEvaluated + mixedReuse.stats.wallsReused,
		).toBe(mixedEdit.document.walls.length);

		const flatReuse = createLayoutCompileReuse();
		compileWallFirstLayoutGeometry(flat, undefined, flatReuse);
		const flatRetained = compileWallFirstLayoutGeometry(
			flatEdit.document,
			undefined,
			flatReuse,
		);
		expect(flatRetained.issues).toEqual([]);
		// The flat control keeps locality: only the edited Wall and its Room are
		// evaluated, so the mixed-base fallback's cost is visible against a
		// genuinely retained same-size edit.
		expect(flatReuse.stats.wallsReused).toBeGreaterThan(0);
		expect(flatReuse.stats.wallsEvaluated).toBeLessThan(flatEdit.document.walls.length);

		const timingReuse = createLayoutCompileReuse();
		compileWallFirstLayoutGeometry(mixed, undefined, timingReuse);
		const mixedMs = milliseconds(() =>
			compileWallFirstLayoutGeometry(mixedEdit.document, undefined, timingReuse),
		);
		const freshMs = milliseconds(() => compileWallFirstLayoutGeometryFresh(mixedEdit.document));
		// Keep the measurements meaningful without making a wall-clock budget a
		// product assertion: the fallback must not be slower than a cold fresh pass
		// by an order of magnitude on this representative document.
		expect(mixedMs).toBeLessThan(freshMs * 10 + 50);
	}, 30_000);
});

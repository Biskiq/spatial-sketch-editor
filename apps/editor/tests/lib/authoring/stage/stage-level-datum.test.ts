/**
 * ML2 — the Stage's datum on a multi-Level compile.
 *
 * A compiled document now carries one datum per Level, so admission's domain
 * names the **working horizon's** Level when its caller has one (ML6a) and keeps
 * the documented project datum (the first Level) when it does not: boot,
 * Preview and the visitor runtime have no working context.
 *
 * This is the seam only: the capability gate still refuses a multi-Level
 * source before admission (ML8 lifts it), so no production path exercises the
 * split yet. The test names both answers on one compile so the rule is decided
 * here rather than inferred from the gate's state.
 */
import { describe, expect, it } from 'vitest';

import { compileLayoutDocument, type CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { LayoutDocument, LayoutLevel, LayoutWall } from '@portfolio/layout-core/wall';
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';

import { layoutDatumMeters } from '$lib/authoring/stage/source-admission';

const GROUND: LayoutLevel = { id: 'ground', name: 'Ground', elevation: 0 };
const GALLERY: LayoutLevel = { id: 'gallery', name: 'Gallery', elevation: 4.2 };

function enclosure(level: LayoutLevel, x: number): Pick<LayoutDocument, 'junctions' | 'walls' | 'rooms'> {
	const points: Array<[number, number]> = [
		[x, 0],
		[x + 4, 0],
		[x + 4, 4],
		[x, 4],
	];
	const junctions = points.map((point, index) => ({ id: `${level.id}-j${index}`, point }));
	const walls: LayoutWall[] = points.map((_, index) => ({
		id: `${level.id}-w${index}`,
		levelId: level.id,
		startJunctionId: `${level.id}-j${index}`,
		endJunctionId: `${level.id}-j${(index + 1) % points.length}`,
		thickness: 0.2,
		height: 3,
		top: { kind: 'level' },
		centerline: { kind: 'line' },
	}));
	return {
		junctions,
		walls,
		rooms: [
			{
				id: `${level.id}-room`,
				name: `${level.id} room`,
				boundary: walls.map((wall) => ({ wallId: wall.id, direction: 'forward' })),
				virtualEdges: [],
				overhead: 'closed',
			},
		],
	};
}

function twoStoreyCompile(): CompiledLayoutGeometry {
	const base = createEmptyWallFirstLayoutDocument();
	const ground = enclosure(GROUND, 0);
	const gallery = enclosure(GALLERY, 10);
	const document: LayoutDocument = {
		...base,
		levels: [GROUND, GALLERY],
		junctions: [...ground.junctions, ...gallery.junctions],
		walls: [...ground.walls, ...gallery.walls],
		rooms: [...ground.rooms, ...gallery.rooms],
	} as LayoutDocument;
	expect(compileLayoutDocument(document).issues).toEqual([]);
	return compileLayoutDocument(document).geometry;
}

describe('ML2 · the Stage datum of a compiled document', () => {
	it('reads the working horizon\'s Level when the caller names one', () => {
		const geometry = twoStoreyCompile();
		expect(layoutDatumMeters(geometry, GALLERY.id)).toBe(4.2);
		expect(layoutDatumMeters(geometry, GROUND.id)).toBe(0);
	});

	it('keeps the documented project datum when the caller has no working context', () => {
		const geometry = twoStoreyCompile();
		expect(layoutDatumMeters(geometry)).toBe(0);
	});
});

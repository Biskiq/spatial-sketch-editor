/**
 * ML9 — a closed two-storey Wall chain caps without an unmatched vertex.
 *
 * The runtime warning this pins is `cap group "..." did not balance`. A closed
 * chain must never report one: its Slice section is the same solid the Slice
 * draws, and its near-wall stub is capped from the same rendered Wall meshes.
 * The fixtures section the **rendered** meshes (`createWallRepresentation`), not
 * a stand-in builder, so Wall-hosted Openings are part of the cut exactly as the
 * Stage cuts them.
 *
 * Known residual, deliberately not pinned here: a 0.4 m-thick Wall whose Window
 * head sits on the Section plane (within the 0.1 mm offset) still yields an open
 * reveal section. That imbalance is in the rendered Wall mesh's head/reveal
 * triangulation (`wall-mesh-sections.ts` `buildRevealFaces`/`buildSectionFaces`),
 * not in the cap assembly, and a mesh-owner fix is required rather than a weaker
 * balance check here.
 */
import { describe, expect, it } from 'vitest';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	type LayoutDocumentFields,
	type LayoutWall,
} from '@portfolio/layout-core/wall';
import { createWallRepresentation } from '$lib/render/layout-wall-representation';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { createScenePickSource } from '$lib/authoring/scene/scene-pick-source';
import { assembleCutawayCaps } from '$lib/authoring/stage/cutaway/cutaway-caps';
import { sectionMeshes, type SectionInput } from '$lib/authoring/stage/slice/mesh-plane-section';
import { sectionForSlice } from '$lib/authoring/stage/slice/slice-section';

type WallSeed = {
	readonly id: string;
	readonly start: readonly [string, LayoutVec2];
	readonly end: readonly [string, LayoutVec2];
	readonly levelId: string;
};

function twoStoreyRing(options: {
	readonly width: number;
	readonly depth: number;
	readonly storeyHeight: number;
	readonly thick: number;
	readonly withOpenings?: boolean;
}): LayoutDocumentFields {
	const { width, depth, storeyHeight, thick, withOpenings = true } = options;
	const corners: readonly [string, LayoutVec2][] = [
		['c0', [0, 0]],
		['c1', [width, 0]],
		['c2', [width, depth]],
		['c3', [0, depth]],
	];
	const walls: WallSeed[] = [];
	for (const suffix of ['g', 'u'] as const) {
		corners.forEach(([id, point], index) => {
			const next = corners[(index + 1) % 4]!;
			walls.push({
				id: `${suffix}-${index}`,
				start: [`${suffix}${id}`, point],
				end: [`${suffix}${next[0]}`, next[1]],
				levelId: suffix === 'g' ? 'ground' : 'gallery',
			});
		});
	}
	const junctionById = new Map<string, LayoutVec2>();
	for (const wall of walls) {
		junctionById.set(wall.start[0], wall.start[1]);
		junctionById.set(wall.end[0], wall.end[1]);
	}
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [
			{ id: 'ground', name: 'Ground', elevation: 0 },
			{ id: 'gallery', name: 'Gallery', elevation: storeyHeight }
		],
		junctions: [...junctionById].map(([id, point]) => ({ id, point })),
		walls: walls.map(
			(wall): LayoutWall =>
				({
					id: wall.id,
					levelId: wall.levelId,
					startJunctionId: wall.start[0],
					endJunctionId: wall.end[0],
					thickness: thick,
					height: storeyHeight,
					top: { kind: 'level' },
					centerline: { kind: 'line' }
				}) as LayoutWall
		),
		rooms: [
			{
				id: 'ground-room',
				name: 'Ground Room',
				boundary: ['g-0', 'g-1', 'g-2', 'g-3'].map((wallId) => ({
					wallId,
					direction: 'forward' as const
				})),
				virtualEdges: [],
				overhead: 'closed'
			},
			{
				id: 'gallery-room',
				name: 'Gallery Room',
				boundary: ['u-0', 'u-1', 'u-2', 'u-3'].map((wallId) => ({
					wallId,
					direction: 'forward' as const
				})),
				virtualEdges: [],
				overhead: 'closed'
			}
		],
		openings: withOpenings
			? [
					{
						id: 'g-window',
						wallId: 'g-0',
						kind: 'window' as const,
						profile: 'rectangular' as const,
						offset: 1,
						width: 1.2,
						height: 1.2,
						sillHeight: 1
					},
					{
						id: 'g-door',
						wallId: 'g-1',
						kind: 'door' as const,
						profile: 'rectangular' as const,
						offset: 1,
						width: 0.9,
						height: 2.1,
						sillHeight: 0
					},
					{
						id: 'u-window',
						wallId: 'u-0',
						kind: 'window' as const,
						profile: 'rectangular' as const,
						offset: 1,
						width: 1.2,
						height: 1.2,
						sillHeight: 1
					}
				]
			: [],
		objects: [],
		voids: [],
		regions: []
	};
}

/** The drawn Wall meshes, exactly as the Stage's Slice and cutaway read them. */
function drawnInputs(document: LayoutDocumentFields, hiddenWallIds: readonly string[] = []): {
	inputs: SectionInput[];
	geometry: ReturnType<typeof compileWallFirstLayoutGeometry>['geometry'];
} {
	const compilation = compileWallFirstLayoutGeometry(document);
	expect(compilation.issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
	const materials = createMaterialStore();
	const walls = createWallRepresentation(materials);
	walls.update(compilation.geometry);
	walls.setHidden(new Set(hiddenWallIds));
	const scenePick = createScenePickSource();
	const unregister = scenePick.registerLayout(walls.object3d);
	const inputs = scenePick.sectionSources();
	unregister();
	walls.dispose();
	materials.dispose();
	return { inputs, geometry: compilation.geometry };
}

describe('two-storey Wall-chain Slice caps', () => {
	for (const width of [4, 6, 7]) {
		it(`sections both stores of a ${width} m chain without an unmatched vertex`, () => {
			const { inputs } = drawnInputs(twoStoreyRing({ width, depth: 4, storeyHeight: 3, thick: 0.2 }));
			// The Gallery's Plan cut, through the upper storey only.
			const result = sectionMeshes(inputs, { normal: [0, -1, 0], constant: 4.2 });
			expect(result.issues).toEqual([]);
			expect(result.groups).toHaveLength(1);
		});
	}

	for (const constant of [1, 1.2, 2.2, 3, 4, 4.2, 5]) {
		it(`sections a chain with Wall-hosted Openings at ${constant} m without an issue`, () => {
			const { inputs } = drawnInputs(twoStoreyRing({ width: 6, depth: 4, storeyHeight: 3, thick: 0.2 }));
			const result = sectionMeshes(inputs, { normal: [0, -1, 0], constant });
			expect(result.issues).toEqual([]);
		});
	}

	it('caps the lower ring at a raised Wall base and takes ownership from the raised ring above it', () => {
		const base = 2.6;
		const document = twoStoreyRing({
			width: 6, depth: 4, storeyHeight: base, thick: 0.2, withOpenings: false,
		});
		// Keep both rings on one Level. Their vertical bands meet at 2.6 m.
		const { inputs } = drawnInputs({
			...document,
			levels: document.levels.slice(0, 1),
			walls: document.walls.map((wall) =>
				wall.levelId === 'gallery' ? { ...wall, levelId: 'ground', baseOffset: base } : wall,
			),
		});
		for (const [cutY, owner] of [[base, 'g'], [base + 0.01, 'u']] as const) {
			const { result } = sectionForSlice(inputs, { kind: 'level', cutY, lowerY: null });
			expect(result.issues).toEqual([]);
			const loops = result.groups.flatMap((group) => group.loops);
			expect(loops.map((loop) => loop.role).sort()).toEqual(['hole', 'outer']);
			expect(new Set(loops.flatMap((loop) => loop.edgeIdentities))).toEqual(
				new Set([0, 1, 2, 3].map((index) => `wall:${owner}-${index}`)),
			);
			expect(loops.reduce((area, loop) => area + loop.signedArea, 0)).toBeCloseTo(4);
		}
	});

	it('caps the visible near Wall without making seam paper for an Align-hidden Wall', () => {
		const { inputs, geometry } = drawnInputs(
			twoStoreyRing({ width: 6, depth: 4, storeyHeight: 3, thick: 0.2 }),
			['g-0'],
		);
		const assembly = assembleCutawayCaps({
			cut: new Set(['g-0', 'g-2']),
			stubTopY: 1,
			junctions: geometry.junctions ?? [],
			walls: geometry.walls,
			floors: geometry.floors,
			sources: inputs,
		});
		expect(assembly.issues).toEqual([]);
		expect(assembly.failedWallIds.size).toBe(0);
		expect(assembly.components.map((component) => component.wallIds)).toEqual([['g-2']]);
		expect(assembly.components[0]?.loops).toHaveLength(1);
	});

	it('caps the near-wall stub of the ground storey without an issue', () => {
		const { inputs, geometry } = drawnInputs(
			twoStoreyRing({ width: 6, depth: 4, storeyHeight: 3, thick: 0.2 })
		);
		const assembly = assembleCutawayCaps({
			cut: new Set(['g-0', 'g-1', 'g-2', 'g-3']),
			stubTopY: 1,
			junctions: geometry.junctions ?? [],
			walls: geometry.walls,
			floors: [
				{ floorId: 'ground', elevation: 0 },
				{ floorId: 'gallery', elevation: 3 }
			],
			sources: inputs
		});
		expect(assembly.issues).toEqual([]);
	});
});

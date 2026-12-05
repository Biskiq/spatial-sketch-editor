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
import { Group, Mesh } from 'three';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	type LayoutDocumentWallFirst,
	type LayoutWall,
} from '@portfolio/layout-core/wall';
import { createWallRepresentation } from '$lib/render/layout-wall-representation';
import { renderIdentityOf } from '$lib/render/render-identity';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { assembleCutawayCaps } from '$lib/authoring/stage/cutaway/cutaway-caps';
import { sectionMeshes, type SectionInput } from '$lib/authoring/stage/slice/mesh-plane-section';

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
}): LayoutDocumentWallFirst {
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
function drawnInputs(document: LayoutDocumentWallFirst): {
	inputs: SectionInput[];
	geometry: ReturnType<typeof compileWallFirstLayoutGeometry>['geometry'];
} {
	const compilation = compileWallFirstLayoutGeometry(document);
	expect(compilation.issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
	const materials = createMaterialStore();
	const walls = createWallRepresentation(materials);
	walls.update(compilation.geometry);
	const root = new Group();
	root.add(walls.object3d);
	root.updateWorldMatrix(true, true);
	const inputs: SectionInput[] = [];
	root.traverse((node) => {
		if (!(node instanceof Mesh)) return;
		const identity = renderIdentityOf(node);
		if (identity === null) return;
		if (identity.kind === 'floor' || identity.kind === 'lid' || identity.kind === 'wall-failure')
			return;
		const position = node.geometry.getAttribute('position');
		if (position === undefined || position.count < 3) return;
		inputs.push({
			identity: `${identity.kind}:${identity.id}`,
			group: 'structure',
			positions: position.array as ArrayLike<number>,
			index: node.geometry.getIndex()?.array ?? null,
			matrix: node.matrixWorld.elements
		});
	});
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

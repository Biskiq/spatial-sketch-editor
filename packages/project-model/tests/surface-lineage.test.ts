import { describe, expect, it } from 'vitest';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { createEmptyWallFirstLayoutDocument, planDissolveJunction, planWallChain, type LayoutDocumentWallFirst, type LayoutRegion } from '@portfolio/layout-core/wall';
import { duplicateRegionSurfaceLineage, duplicateRoomSurfaceLineage, joinWallSurfaceLineage, normalizeLayoutSurfaceLineage, planDuplicateIsolatedRoom, roomSurfaceLineage, splitWallSurfaceLineage, spaceOfSurface, surfaceKey, surfacesOfSpace, wallSideAt, resolveLayoutSurface, type LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import {
	applySurfaceLineage,
	newlyRetiredSurfaceReferenceKeys,
	surfaceLineageConsequence
} from '@portfolio/project-model/scene-planning';
import type { CameraFreeSceneDocument, ProjectEnvelope } from '@portfolio/project-model/units';
import { SCENE_UNIT_FORMAT_VERSION } from '@portfolio/project-model/units';
import { NEUTRAL_RECIPE } from '@portfolio/project-model/materials';
import { g1DocumentWithRooms, g1RoomPolygon } from '../../layout-core/tests/__fixtures__/layout-g1-fixtures';
import { freshCapture } from '../../layout-core/tests/__fixtures__/layout-id-capture';

function wallLayout(ids: readonly string[]): LayoutDocumentWallFirst {
	const layout = createEmptyWallFirstLayoutDocument();
	layout.walls = ids.map((id, index) => ({
		id,
		levelId: 'floor',
		startJunctionId: `${id}:start`,
		endJunctionId: `${id}:end`,
		thickness: 0.2,
		height: 3,
		top: { kind: 'level' },
		centerline: { kind: 'line' as const }
	}));
	return layout;
}

function joinablePairLayout(): LayoutDocumentWallFirst {
	const layout = createEmptyWallFirstLayoutDocument();
	const levelId = layout.levels[0]!.id;
	layout.junctions = [
		{ id: 'e1', point: [0, 0] },
		{ id: 'j', point: [2.5, 0] },
		{ id: 'e2', point: [6, 0] }
	];
	layout.walls = [
		{
			id: 'wa',
			levelId,
			startJunctionId: 'e1',
			endJunctionId: 'j',
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' },
			centerline: { kind: 'line' }
		},
		{
			id: 'wb',
			levelId,
			startJunctionId: 'j',
			endJunctionId: 'e2',
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' },
			centerline: { kind: 'line' }
		}
	];
	return layout;
}

function scene(
	assignments: CameraFreeSceneDocument['surfaceFinishes'] = [],
	materials: CameraFreeSceneDocument['materials'] = [],
): CameraFreeSceneDocument {
	return { formatVersion: SCENE_UNIT_FORMAT_VERSION, textures: [], materials, entities: [], surfaceFinishes: assignments };
}

function slab(id: string, role: 'floor' | 'overhead', points: readonly [number, number][]): LayoutRegion {
	return {
		id,
		levelId: 'floor-ground',
		role,
		footprint: { kind: 'polygon', points: points.map(([x, z]) => [x, z]) },
		elevation: 0.2,
		thickness: 0.2,
		form: { kind: 'flat' },
		intendedGaps: []
	};
}

describe('Layout surface identity and lineage', () => {
	it('maps reversed-survivor orientation before applying Join Finish precedence', () => {
		const beforeLayout = wallLayout(['a-survivor', 'b-absorbed']);
		const afterLayout = wallLayout(['a-survivor']);
		const lineage = joinWallSurfaceLineage({
			survivorWallId: 'a-survivor', absorbedWallId: 'b-absorbed', survivorForward: false, absorbedForward: true
		});
		const beforeScene = scene([
			{ surface: { kind: 'wall-side', wallId: 'a-survivor', side: 'left' }, finish: { materialId: 'paper-aged' } },
			{ surface: { kind: 'wall-side', wallId: 'a-survivor', side: 'right' }, finish: { materialId: 'marble-light' } },
			{ surface: { kind: 'wall-side', wallId: 'b-absorbed', side: 'left' }, finish: { materialId: 'velvet-dark' } },
			{ surface: { kind: 'wall-side', wallId: 'b-absorbed', side: 'right' }, finish: { materialId: 'brass-aged' } }
		]);
		const result = applySurfaceLineage({ beforeScene, beforeLayout, afterLayout, lineage });
		expect(result.kind).toBe('ready');
		if (result.kind !== 'ready') return;
		const byKey = new Map(result.scene.surfaceFinishes?.map((entry) => [surfaceKey(entry.surface), entry.finish]));
		expect(byKey.get(surfaceKey({ kind: 'wall-side', wallId: 'a-survivor', side: 'left' }))).toEqual({ materialId: 'marble-light' });
		expect(byKey.get(surfaceKey({ kind: 'wall-side', wallId: 'a-survivor', side: 'right' }))).toEqual({ materialId: 'paper-aged' });
		expect(result.report.replaced).toEqual([
			{
				target: { kind: 'wall-side', wallId: 'a-survivor', side: 'left' },
				winner: { kind: 'wall-side', wallId: 'a-survivor', side: 'right' },
				losing: { kind: 'wall-side', wallId: 'b-absorbed', side: 'left' }
			},
			{
				target: { kind: 'wall-side', wallId: 'a-survivor', side: 'right' },
				winner: { kind: 'wall-side', wallId: 'a-survivor', side: 'left' },
				losing: { kind: 'wall-side', wallId: 'b-absorbed', side: 'right' }
			}
		]);
		expect(surfaceLineageConsequence(result.report)).toContain('replace the Finish from Wall b-absorbed left');
		expect(result.report.pruned).toEqual([
			{ kind: 'wall-side', wallId: 'b-absorbed', side: 'left' },
			{ kind: 'wall-side', wallId: 'b-absorbed', side: 'right' }
		]);
	});

	it('refuses rather than discarding an Align when its chart witness is absent', () => {
		const beforeLayout = wallLayout(['source', 'target']);
		const afterLayout = wallLayout(['target']);
		const source = { kind: 'wall-side', wallId: 'source', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'target', side: 'left' } as const;
		const result = applySurfaceLineage({
			beforeScene: scene([
				{
					surface: source,
					finish: { materialId: 'paper-aged' },
					alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
				}
			]),
			beforeLayout,
			afterLayout,
			lineage: [{ to: target, from: [source] }]
		});
		// Temporary missing evidence is not an incompatible predecessor. Refusing
		// keeps the accepted Scene and its Align intact for a later retry.
		expect(result).toMatchObject({ kind: 'rejected', code: 'surface_lineage_unwitnessed' });
		if (result.kind === 'rejected') expect(result.message).toContain('not discarded');
	});

	it('refuses a same-key datum change with no witness instead of discarding its Align', () => {
		const layout = wallLayout(['wall']);
		const wall = { kind: 'wall-side', wallId: 'wall', side: 'left' } as const;
		const result = applySurfaceLineage({
			beforeScene: scene([
				{
					surface: wall,
					finish: { materialId: 'paper-aged' },
					alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
				}
			]),
			beforeLayout: layout,
			afterLayout: layout,
			lineage: [{ to: wall, from: [wall] }]
		});
		expect(result).toMatchObject({ kind: 'rejected', code: 'surface_lineage_unwitnessed' });
		if (result.kind === 'rejected') expect(result.message).toContain('datum');
	});

	it('refuses a predecessor comparison without a common chart witness', () => {
		const beforeLayout = wallLayout(['source-a', 'source-b', 'target']);
		const afterLayout = wallLayout(['target']);
		const sourceA = { kind: 'wall-side', wallId: 'source-a', side: 'left' } as const;
		const sourceB = { kind: 'wall-side', wallId: 'source-b', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'target', side: 'left' } as const;
		const finish = { materialId: 'stone-travertine' } as const;
		const result = applySurfaceLineage({
			beforeScene: scene([
				{
					surface: sourceA,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [0, 0] }
				},
				{
					surface: sourceB,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [0.5, 0] }
				}
			]),
			beforeLayout,
			afterLayout,
			lineage: [{ to: target, from: [sourceA, sourceB] }]
		});
		expect(result).toMatchObject({ kind: 'rejected', code: 'surface_lineage_unwitnessed' });
	});

	it('carries and compares forward Join predecessors in the common output chart', () => {
		const beforeLayout = joinablePairLayout();
		const joined = planDissolveJunction(
			beforeLayout,
			'j',
			freshCapture(),
			beforeLayout.levels[0]!.id
		);
		expect(joined.kind, joined.kind === 'rejected' ? joined.rejection.message : '').toBe('success');
		if (joined.kind !== 'success') return;
		const survivor = { kind: 'wall-side', wallId: 'wa', side: 'left' } as const;
		const absorbed = { kind: 'wall-side', wallId: 'wb', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'wa', side: 'left' } as const;
		const finish = { materialId: 'stone-travertine' } as const;
		const run = (absorbedOffset: number) =>
			applySurfaceLineage({
				beforeScene: scene([
					{
						surface: survivor,
						finish,
						alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
					},
					{
						surface: absorbed,
						finish,
						alignment: { scale: 2, angle: 0, offsetMeters: [absorbedOffset, 0] }
					}
				]),
				beforeLayout,
				afterLayout: joined.document,
				lineage: joined.surfaceLineage
			});

		// The absorbed source starts at the Junction, 2.5 m into the joined chart:
		// 6 m − 2·2.5 m = the survivor's 1 m phase.
		const carried = run(6);
		expect(carried.kind).toBe('ready');
		if (carried.kind !== 'ready') return;
		expect(carried.scene.surfaceFinishes).toEqual([
			{
				surface: target,
				finish,
				alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
			}
		]);
		expect(carried.report.clearedAlignments).toEqual([]);

		// Equal raw offsets are not equal output phases. The deterministic survivor
		// keeps its valid transported Align; only the incompatible losing Align is
		// reported as replaced.
		const different = run(1);
		expect(different.kind).toBe('ready');
		if (different.kind !== 'ready') return;
		expect(different.scene.surfaceFinishes).toEqual([
			{
				surface: target,
				finish,
				alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
			}
		]);
		expect(different.report.clearedAlignments).toEqual([]);
		expect(different.report.replaced).toEqual([
			{ target, winner: survivor, losing: absorbed, localAlignment: true }
		]);
	});

	it('keeps a rigid Room duplicate behind an explicit zero-shift witness', () => {
		const sourceDocument = g1DocumentWithRooms([g1RoomPolygon('source-room', [[0, 0], [4, 0], [4, 3], [0, 3]])]);
		const copyDocument = g1DocumentWithRooms([g1RoomPolygon('copy-room', [[0, 0], [4, 0], [4, 3], [0, 3]])]);
		const sourceRoom = sourceDocument.rooms[0]!;
		const copyRoom = copyDocument.rooms[0]!;
		const wallIdMap = new Map(
			sourceRoom.boundary.map((wall, index) => [wall.wallId, copyRoom.boundary[index]!.wallId])
		);
		const source = { kind: 'wall-side', wallId: sourceRoom.boundary[0]!.wallId, side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: copyRoom.boundary[0]!.wallId, side: 'left' } as const;
		const duplicate = duplicateRoomSurfaceLineage(wallIdMap, 'source-room', 'copy-room');
		expect(
			duplicate.find((entry) => entry.to.kind === 'wall-side' && entry.to.wallId === target.wallId)
		).toMatchObject({ chartShift: [0, 0] });
		const result = applySurfaceLineage({
			beforeScene: scene([
				{
					surface: source,
					finish: { materialId: 'paper-aged' },
					alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
				}
			]),
			beforeLayout: sourceDocument,
			afterLayout: copyDocument,
			lineage: duplicate
		});
		expect(result.kind, result.kind === 'rejected' ? result.message : '').toBe('ready');
		if (result.kind !== 'ready') return;
		expect(result.scene.surfaceFinishes).toEqual([
			{
				surface: target,
				finish: { materialId: 'paper-aged' },
				alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
			}
		]);
		expect(result.report.clearedAlignments).toEqual([]);
	});

	it('canonicalizes a transported identity alignment to field absence', () => {
		const sourceDocument = g1DocumentWithRooms([g1RoomPolygon('source-room', [[0, 0], [4, 0], [4, 3], [0, 3]])]);
		const copyDocument = g1DocumentWithRooms([g1RoomPolygon('copy-room', [[0, 0], [4, 0], [4, 3], [0, 3]])]);
		const sourceRoom = sourceDocument.rooms[0]!;
		const copyRoom = copyDocument.rooms[0]!;
		const wallIdMap = new Map(
			sourceRoom.boundary.map((wall, index) => [wall.wallId, copyRoom.boundary[index]!.wallId])
		);
		const source = { kind: 'wall-side', wallId: sourceRoom.boundary[0]!.wallId, side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: copyRoom.boundary[0]!.wallId, side: 'left' } as const;
		const result = applySurfaceLineage({
			beforeScene: scene([
				{
					surface: source,
					finish: { materialId: 'stone-travertine' },
					alignment: { scale: 1, angle: 0, offsetMeters: [0, 0] }
				}
			]),
			beforeLayout: sourceDocument,
			afterLayout: copyDocument,
			lineage: duplicateRoomSurfaceLineage(wallIdMap, 'source-room', 'copy-room')
		});
		expect(result.kind, result.kind === 'rejected' ? result.message : '').toBe('ready');
		if (result.kind !== 'ready') return;
		expect(result.scene.surfaceFinishes).toEqual([
			{ surface: target, finish: { materialId: 'stone-travertine' } }
		]);
	});

	it('carries an absorbed Finish when the survivor side is unpainted', () => {
		const beforeLayout = wallLayout(['survivor', 'absorbed']);
		const afterLayout = wallLayout(['survivor']);
		const source = { kind: 'wall-side', wallId: 'absorbed', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'survivor', side: 'left' } as const;
		const result = applySurfaceLineage({
			beforeScene: scene([{ surface: source, finish: { materialId: 'velvet-dark' } }]),
			beforeLayout,
			afterLayout,
			lineage: joinWallSurfaceLineage({
				survivorWallId: 'survivor', absorbedWallId: 'absorbed', survivorForward: true, absorbedForward: true
			})
		});
		expect(result.kind).toBe('ready');
		if (result.kind !== 'ready') return;
		expect(result.scene.surfaceFinishes).toEqual([{ surface: target, finish: { materialId: 'velvet-dark' } }]);
		expect(result.report.replaced).toEqual([]);
	});

	it('copies split sides and Room floor/lid lineage without cloning Finish identity', () => {
		expect(splitWallSurfaceLineage('old-wall', 'new-wall')).toEqual([
			{ to: { kind: 'wall-side', wallId: 'new-wall', side: 'left' }, from: [{ kind: 'wall-side', wallId: 'old-wall', side: 'left' }] },
			{ to: { kind: 'wall-side', wallId: 'new-wall', side: 'right' }, from: [{ kind: 'wall-side', wallId: 'old-wall', side: 'right' }] }
		]);
		expect(roomSurfaceLineage([{ roomId: 'new-room', predecessorRoomIds: ['old-room'], kind: 'created' }])).toEqual([
			{ to: { kind: 'room-floor', roomId: 'new-room' }, from: [{ kind: 'room-floor', roomId: 'old-room' }] },
			{ to: { kind: 'room-lid', roomId: 'new-room' }, from: [{ kind: 'room-lid', roomId: 'old-room' }] }
		]);
		const duplicated = duplicateRoomSurfaceLineage(new Map([['wall-a', 'wall-copy']]), 'room-a', 'room-copy');
		expect(duplicated).toContainEqual({
			to: { kind: 'room-floor', roomId: 'room-copy' }, from: [{ kind: 'room-floor', roomId: 'room-a' }]
		});
		expect(duplicated).toContainEqual({
			to: { kind: 'room-lid', roomId: 'room-copy' }, from: [{ kind: 'room-lid', roomId: 'room-a' }]
		});
	});

	it('carries noded Wall sides and both Room planes through an actual Room divide', () => {
		const beforeLayout = g1DocumentWithRooms([g1RoomPolygon('source-space', [[0, 0], [6, 0], [6, 4], [0, 4]])]);
		const sourceRoom = beforeLayout.rooms[0]!;
		const bottom = sourceRoom.boundary[0]!.wallId;
		const top = sourceRoom.boundary[2]!.wallId;
		const divide = planWallChain({
			baseline: beforeLayout,
			points: [[2, 0], [2, 4]],
			close: false,
			capture: freshCapture(),
			levelId: beforeLayout.levels[0]!.id,
			endpointHostSnaps: [
				{ pointIndex: 0, wallId: bottom },
				{ pointIndex: 1, wallId: top }
			]
		});
		expect(divide.kind, divide.kind === 'rejected' ? divide.rejection.message : '').toBe('success');
		if (divide.kind !== 'success') return;
		expect(divide.document.rooms).toHaveLength(2);
		const createdRoomId = divide.document.rooms.find((room) => room.id !== sourceRoom.id)!.id;
		const dividerWallId = divide.authoredWallIds[0]!;
		const sourceScene = scene([
			{ surface: { kind: 'room-floor', roomId: sourceRoom.id }, finish: { materialInstanceId: 'shared-finish' } },
			{ surface: { kind: 'room-lid', roomId: sourceRoom.id }, finish: { materialInstanceId: 'shared-finish' } },
			{ surface: { kind: 'wall-side', wallId: bottom, side: 'left' }, finish: { materialId: 'marble-light' } },
			{ surface: { kind: 'wall-side', wallId: top, side: 'right' }, finish: { materialId: 'velvet-dark' } }
		]);
		const applied = applySurfaceLineage({
			beforeScene: sourceScene, beforeLayout, afterLayout: divide.document, lineage: divide.surfaceLineage
		});
		expect(applied.kind).toBe('ready');
		if (applied.kind !== 'ready') return;
		const byKey = new Map(applied.scene.surfaceFinishes?.map((entry) => [surfaceKey(entry.surface), entry.finish]));
		expect(byKey.get(surfaceKey({ kind: 'room-floor', roomId: createdRoomId }))).toEqual({ materialInstanceId: 'shared-finish' });
		expect(byKey.get(surfaceKey({ kind: 'room-lid', roomId: createdRoomId }))).toEqual({ materialInstanceId: 'shared-finish' });
		expect(byKey.get(surfaceKey({ kind: 'wall-side', wallId: dividerWallId, side: 'left' }))).toBeUndefined();
		expect(byKey.get(surfaceKey({ kind: 'wall-side', wallId: dividerWallId, side: 'right' }))).toBeUndefined();
		const nodedFragmentId = divide.createdWallIds.find((id) => id !== dividerWallId)!;
		expect(byKey.get(surfaceKey({ kind: 'wall-side', wallId: nodedFragmentId, side: 'left' }))).toEqual({ materialId: 'marble-light' });
		expect(byKey.get(surfaceKey({ kind: 'wall-side', wallId: nodedFragmentId, side: 'right' }))).toBeUndefined();
	});

	it('duplicates assignments by identity while keeping the same project Finish reference', () => {
		const beforeLayout = g1DocumentWithRooms([g1RoomPolygon('source-space', [[0, 0], [6, 0], [6, 4], [0, 4]])]);
		const sourceRoom = beforeLayout.rooms[0]!;
		const duplicate = planDuplicateIsolatedRoom(
			beforeLayout, { roomId: sourceRoom.id, delta: [12, 0] }, freshCapture(), beforeLayout.levels[0]!.id
		);
		expect(duplicate.kind).toBe('success');
		if (duplicate.kind !== 'success') return;
		const cloneRoomId = duplicate.document.rooms.find((room) => room.id !== sourceRoom.id)!.id;
		const cloneWallId = duplicate.createdWallIds[0]!;
		const sourceWallSide = { kind: 'wall-side', wallId: sourceRoom.boundary[0]!.wallId, side: 'left' } as const;
		const cloneWallSide = { kind: 'wall-side', wallId: cloneWallId, side: 'left' } as const;
		const shared = { materialInstanceId: 'shared-finish' } as const;
		const beforeScene = scene([
			{ surface: sourceWallSide, finish: shared },
			{ surface: { kind: 'room-floor', roomId: sourceRoom.id }, finish: shared },
			{ surface: { kind: 'room-lid', roomId: sourceRoom.id }, finish: shared }
		]);
		const result = applySurfaceLineage({
			beforeScene, beforeLayout, afterLayout: duplicate.document, lineage: duplicate.surfaceLineage
		});
		expect(result.kind).toBe('ready');
		if (result.kind !== 'ready') return;
		const byKey = new Map(result.scene.surfaceFinishes?.map((entry) => [surfaceKey(entry.surface), entry.finish]));
		expect(byKey.get(surfaceKey(cloneWallSide))).toEqual(shared);
		expect(byKey.get(surfaceKey({ kind: 'room-floor', roomId: cloneRoomId }))).toEqual(shared);
		expect(byKey.get(surfaceKey({ kind: 'room-lid', roomId: cloneRoomId }))).toEqual(shared);
		expect(result.scene.materials).toEqual(beforeScene.materials);
	});

	it('prunes retired assignments in the accepted Scene and detects new orphan identities as a set', () => {
		const beforeLayout = wallLayout(['wall-kept', 'wall-erased']);
		const afterLayout = wallLayout(['wall-kept']);
		const erased = { kind: 'wall-side', wallId: 'wall-erased', side: 'left' } as const;
		const beforeScene = scene([{ surface: erased, finish: { materialId: 'brass-aged' } }]);
		const result = applySurfaceLineage({ beforeScene, beforeLayout, afterLayout, lineage: [] });
		expect(result.kind).toBe('ready');
		if (result.kind === 'ready') {
			expect(result.scene.surfaceFinishes).toBeUndefined();
			expect(result.report.dropped).toEqual([erased]);
		}

		const oldOrphan = { kind: 'wall-side', wallId: 'old-orphan', side: 'left' } as const;
		const newOrphan = { kind: 'wall-side', wallId: 'new-orphan', side: 'right' } as const;
		const oldLayout = wallLayout([]);
		const candidateLayout = wallLayout([]);
		const before = scene([{ surface: oldOrphan, finish: { materialId: 'paper-aged' } }]);
		const after = scene([{ surface: newOrphan, finish: { materialId: 'paper-aged' } }]);
		expect(newlyRetiredSurfaceReferenceKeys({
			beforeScene: before, beforeLayout: oldLayout, afterScene: after, afterLayout: candidateLayout
		})).toEqual([surfaceKey(newOrphan)]);
	});

	it('composes operation-born intermediate lineage back to accepted identities and rejects assigned orphans', () => {
		const beforeLayout = wallLayout(['kept', 'source']);
		const afterLayout = wallLayout(['kept', 'source', 'target']);
		const intermediate = { kind: 'wall-side', wallId: 'operation-born-wall', side: 'left' } as const;
		const source = { kind: 'wall-side', wallId: 'source', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'target', side: 'left' } as const;
		const lineage = [
			{ to: intermediate, from: [source] },
			{ to: target, from: [intermediate] }
		];
		const normalized = normalizeLayoutSurfaceLineage({ beforeLayout, afterLayout, lineage });
		expect(normalized).toEqual({ kind: 'ready', lineage: [{ to: target, from: [source] }] });
		const noAssignment = applySurfaceLineage({
			beforeScene: scene([{ surface: source, finish: { materialId: 'paper-aged' } }]),
			beforeLayout, afterLayout, lineage
		});
		expect(noAssignment).toMatchObject({ kind: 'ready' });
		if (noAssignment.kind === 'ready') {
			expect(noAssignment.scene.surfaceFinishes).toEqual([
				{ surface: source, finish: { materialId: 'paper-aged' } },
				{ surface: target, finish: { materialId: 'paper-aged' } }
			]);
		}

		const stale = applySurfaceLineage({
			beforeScene: scene([{ surface: intermediate, finish: { materialId: 'paper-aged' } }]),
			beforeLayout, afterLayout, lineage: [{ to: target, from: [intermediate] }]
		});
		expect(stale).toMatchObject({ kind: 'rejected', code: 'surface_lineage_invalid' });
	});

	it('composes a chart witness through an operation-born source and drops an unproved intermediate', () => {
		const beforeLayout = wallLayout(['kept', 'source']);
		const afterLayout = wallLayout(['kept', 'source', 'target']);
		const source = { kind: 'wall-side', wallId: 'source', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'target', side: 'left' } as const;
		const direct = normalizeLayoutSurfaceLineage({
			beforeLayout,
			afterLayout,
			lineage: [{ to: target, from: [source], chartShift: [2.75, 0] }]
		});
		expect(direct).toEqual({
			kind: 'ready',
			lineage: [{ to: target, from: [source], chartShift: [2.75, 0] }]
		});

		const intermediate = { kind: 'wall-side', wallId: 'operation-born-wall', side: 'left' } as const;
		const expanded = normalizeLayoutSurfaceLineage({
			beforeLayout,
			afterLayout,
			lineage: [
				{ to: intermediate, from: [source], chartShift: [1.25, 0] },
				{ to: target, from: [intermediate], chartShift: [2.75, 0] }
			]
		});
		expect(expanded).toEqual({
			kind: 'ready',
			lineage: [{ to: target, from: [source], chartShift: [4, 0] }]
		});

		const unproved = normalizeLayoutSurfaceLineage({
			beforeLayout,
			afterLayout,
			lineage: [
				{ to: intermediate, from: [source] },
				{ to: target, from: [intermediate], chartShift: [2.75, 0] }
			]
		});
		expect(unproved).toEqual({ kind: 'ready', lineage: [{ to: target, from: [source] }] });

		const reversed = normalizeLayoutSurfaceLineage({
			beforeLayout,
			afterLayout,
			lineage: [
				{ to: intermediate, from: [source], chartShift: [1, 0] },
				{
					to: target,
					from: [intermediate],
					chartShift: [2, 0],
					reversedSources: [intermediate]
				}
			]
		});
		expect(reversed).toEqual({
			kind: 'ready',
			lineage: [{ to: target, from: [source], reversedSources: [source] }]
		});

		// Reversal expands through an operation-born intermediate, so every final
		// source clears its chart relation, including a source-specific witness.
		const sourceChartedReversal = normalizeLayoutSurfaceLineage({
			beforeLayout,
			afterLayout,
			lineage: [
				{
					to: intermediate,
					from: [source],
					sourceChartShifts: [{ source, chartShift: [1.25, 0] }]
				},
				{
					to: target,
					from: [intermediate],
					sourceChartShifts: [{ source: intermediate, chartShift: [2.75, 0] }],
					reversedSources: [intermediate]
				}
			]
		});
		expect(sourceChartedReversal).toEqual({
			kind: 'ready',
			lineage: [{ to: target, from: [source], reversedSources: [source] }]
		});

		const forwardSource = { kind: 'wall-side', wallId: 'forward-source', side: 'left' } as const;
		const reversedSource = { kind: 'wall-side', wallId: 'reversed-source', side: 'left' } as const;
		const independent = normalizeLayoutSurfaceLineage({
			beforeLayout: wallLayout(['forward-source', 'reversed-source', 'target']),
			afterLayout,
			lineage: [
				{ to: intermediate, from: [reversedSource], chartShift: [1.5, 0] },
				{
					to: target,
					from: [forwardSource, intermediate],
					sourceChartShifts: [
						{ source: forwardSource, chartShift: [0.75, 0] },
						{ source: intermediate, chartShift: [2, 0] }
					],
					reversedSources: [intermediate]
				}
			]
		});
		expect(independent).toEqual({
			kind: 'ready',
			lineage: [
				{
					to: target,
					from: [forwardSource, reversedSource],
					// Only the forward source's own witness survives; the reversed path
					// discards its chart relation.
					sourceChartShifts: [{ source: forwardSource, chartShift: [0.75, 0] }],
					reversedSources: [reversedSource]
				}
			]
		});
	});

	it('clears a known reversed source instead of deferring or reusing its phase', () => {
		const beforeLayout = wallLayout(['source', 'target']);
		const afterLayout = wallLayout(['target']);
		const source = { kind: 'wall-side', wallId: 'source', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'target', side: 'left' } as const;
		const result = applySurfaceLineage({
			beforeScene: scene([
				{
					surface: source,
					finish: { materialId: 'paper-aged' },
					alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
				}
			]),
			beforeLayout,
			afterLayout,
			lineage: [{ to: target, from: [source], reversedSources: [source] }]
		});
		expect(result.kind).toBe('ready');
		if (result.kind !== 'ready') return;
		expect(result.scene.surfaceFinishes).toEqual([
			{ surface: target, finish: { materialId: 'paper-aged' } }
		]);
		expect(result.report.clearedAlignments).toEqual([
			{ target, reason: expect.stringContaining('reversed') }
		]);
	});

	it('replaces a reversed losing predecessor without clearing the survivor Align', () => {
		const beforeLayout = wallLayout(['survivor', 'absorbed']);
		const afterLayout = wallLayout(['survivor']);
		const survivor = { kind: 'wall-side', wallId: 'survivor', side: 'left' } as const;
		const absorbed = { kind: 'wall-side', wallId: 'absorbed', side: 'right' } as const;
		const target = { kind: 'wall-side', wallId: 'survivor', side: 'left' } as const;
		const finish = { materialId: 'stone-travertine' } as const;
		const entry = joinWallSurfaceLineage({
			survivorWallId: 'survivor',
			absorbedWallId: 'absorbed',
			survivorForward: true,
			absorbedForward: false
		}).find((candidate) => candidate.to.kind === 'wall-side' && candidate.to.side === 'left')!;
		expect(entry.reversedSources).toEqual([absorbed]);
		const result = applySurfaceLineage({
			beforeScene: scene([
				{ surface: survivor, finish, alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] } },
				{ surface: absorbed, finish, alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] } }
			]),
			beforeLayout,
			afterLayout,
			lineage: [entry]
		});
		expect(result.kind).toBe('ready');
		if (result.kind !== 'ready') return;
		expect(result.scene.surfaceFinishes).toEqual([
			{
				surface: target,
				finish,
				alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
			}
		]);
		expect(result.report.clearedAlignments).toEqual([]);
		expect(result.report.replaced).toEqual([
			{ target, winner: survivor, losing: absorbed, localAlignment: true }
		]);
	});

	it('does not report a surviving winner Align that transport clears', () => {
		const beforeLayout = wallLayout(['source-a', 'source-b']);
		const afterLayout = wallLayout(['target']);
		const sourceA = { kind: 'wall-side', wallId: 'source-a', side: 'left' } as const;
		const sourceB = { kind: 'wall-side', wallId: 'source-b', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'target', side: 'left' } as const;
		const finish = { materialId: 'stone-travertine' } as const;
		const result = applySurfaceLineage({
			beforeScene: scene([
				{
					surface: sourceA,
					finish,
					alignment: { scale: 1, angle: 0, offsetMeters: [9999.5, 0] }
				},
				{
					surface: sourceB,
					finish,
					alignment: { scale: 1, angle: 0, offsetMeters: [0.123, 0] }
				}
			]),
			beforeLayout,
			afterLayout,
			lineage: [{ to: target, from: [sourceA, sourceB], chartShift: [1, 0] }]
		});
		expect(result.kind).toBe('ready');
		if (result.kind !== 'ready') return;
		// The +1 m shift takes the winner's 9999.5 m offset past the authored
		// bound, so the committed result has no local Align at all.
		expect(result.report.clearedAlignments).toEqual([
			{ target, reason: expect.stringContaining('authored bound') }
		]);
		expect(result.report.replaced).toEqual([{ target, winner: sourceA, losing: sourceB }]);
		expect(result.scene.surfaceFinishes).toEqual([{ surface: target, finish }]);
	});

	it('does not clear a reversed winner that has no local adjustment', () => {
		const beforeLayout = wallLayout(['source-a', 'source-b']);
		const afterLayout = wallLayout(['target']);
		const sourceA = { kind: 'wall-side', wallId: 'source-a', side: 'left' } as const;
		const sourceB = { kind: 'wall-side', wallId: 'source-b', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'target', side: 'left' } as const;
		const finish = { materialId: 'stone-travertine' } as const;
		const result = applySurfaceLineage({
			beforeScene: scene([
				{ surface: sourceA, finish },
				{
					surface: sourceB,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
				}
			]),
			beforeLayout,
			afterLayout,
			lineage: [
				{ to: target, from: [sourceA, sourceB], chartShift: [0, 0], reversedSources: [sourceA] }
			]
		});
		expect(result.kind).toBe('ready');
		if (result.kind !== 'ready') return;
		// The survivor stores no adjustment, so its identity Align needs no clear;
		// only the losing local Align is replaced.
		expect(result.report.clearedAlignments).toEqual([]);
		expect(result.report.replaced).toEqual([
			{ target, winner: sourceA, losing: sourceB, localAlignment: true }
		]);
		expect(result.scene.surfaceFinishes).toEqual([{ surface: target, finish }]);
	});

	it('treats whole-tile predecessor offsets as the same rendered phase and clears a real difference', () => {
		const beforeLayout = wallLayout(['source-a', 'source-b', 'target']);
		const afterLayout = wallLayout(['target']);
		const sourceA = { kind: 'wall-side', wallId: 'source-a', side: 'left' } as const;
		const sourceB = { kind: 'wall-side', wallId: 'source-b', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'target', side: 'left' } as const;
		const entry = { to: target, from: [sourceA, sourceB], chartShift: [0, 0] as const };
		const finish = { materialId: 'stone-travertine' } as const;
		const equivalent = applySurfaceLineage({
			beforeScene: scene([
				{
					surface: sourceA,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [0, 0] }
				},
				{
					surface: sourceB,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [1.2, 0] }
				}
			]),
			beforeLayout,
			afterLayout,
			lineage: [entry]
		});
		expect(equivalent.kind).toBe('ready');
		if (equivalent.kind === 'ready') {
			expect(equivalent.report.clearedAlignments).toEqual([]);
		}

		const different = applySurfaceLineage({
			beforeScene: scene([
				{
					surface: sourceA,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [0, 0] }
				},
				{
					surface: sourceB,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [0.5, 0] }
				}
			]),
			beforeLayout,
			afterLayout,
			lineage: [entry]
		});
		expect(different.kind).toBe('ready');
		if (different.kind === 'ready') {
			expect(different.report.clearedAlignments).toEqual([]);
			expect(different.report.replaced).toEqual([
				{ target, winner: sourceA, losing: sourceB, localAlignment: true }
			]);
		}

		// 1 m is not a whole tile for a 1.2 m finish, so the phases render apart.
		const partialTile = applySurfaceLineage({
			beforeScene: scene([
				{
					surface: sourceA,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [0, 0] }
				},
				{
					surface: sourceB,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
				}
			]),
			beforeLayout,
			afterLayout,
			lineage: [entry]
		});
		expect(partialTile.kind).toBe('ready');
		if (partialTile.kind === 'ready') {
			expect(partialTile.report.clearedAlignments).toEqual([]);
			expect(partialTile.report.replaced).toEqual([
				{ target, winner: sourceA, losing: sourceB, localAlignment: true }
			]);
		}
	});

	it('uses every enabled project role period, not an assumed native tile', () => {
		const beforeLayout = wallLayout(['source-a', 'source-b', 'target']);
		const afterLayout = wallLayout(['target']);
		const sourceA = { kind: 'wall-side', wallId: 'source-a', side: 'left' } as const;
		const sourceB = { kind: 'wall-side', wallId: 'source-b', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'target', side: 'left' } as const;
		const metric = (tileMeters: number) => ({
			kind: 'surface' as const,
			metric: { tileMeters: [tileMeters, tileMeters] as [number, number], rotation: 0, offset: [0, 0] as [number, number] },
		});
		const finish = { materialInstanceId: 'project-finish' } as const;
		const beforeScene = scene(
			[
				{
					surface: sourceA,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [0, 0] }
				},
				{
					surface: sourceB,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [1, 0] }
				}
			],
			[
				{
					id: 'project-finish',
					name: 'Project finish',
					base: { material: 'project-material' },
					overrides: {
						maps: {
							color: { image: { textureId: 'tex' }, mapping: metric(1) },
							roughness: {
								image: { textureId: 'tex' },
								component: 'g',
								invert: false,
								mapping: metric(1.2)
							}
						}
					}
				}
			]
		);
		const source = {
			units: {
				resources: {
					data: {
						resources: [
							{ kind: 'material', id: 'project-material', material: { recipe: NEUTRAL_RECIPE } }
						]
					}
				}
			}
		} as unknown as ProjectEnvelope;
		const result = applySurfaceLineage({
			beforeScene,
			beforeLayout,
			afterLayout,
			lineage: [{ to: target, from: [sourceA, sourceB], chartShift: [0, 0] }],
			source
		});
		expect(result.kind).toBe('ready');
		if (result.kind === 'ready') {
			expect(result.report.clearedAlignments).toEqual([]);
			expect(result.report.replaced).toEqual([
				{ target, winner: sourceA, losing: sourceB, localAlignment: true }
			]);
		}
	});

	it('inherits the set mapping when an overriding role binding has no mapping of its own', () => {
		const beforeLayout = wallLayout(['source-a', 'source-b', 'target']);
		const afterLayout = wallLayout(['target']);
		const sourceA = { kind: 'wall-side', wallId: 'source-a', side: 'left' } as const;
		const sourceB = { kind: 'wall-side', wallId: 'source-b', side: 'left' } as const;
		const target = { kind: 'wall-side', wallId: 'target', side: 'left' } as const;
		const metric = (tileMeters: number) => ({
			kind: 'surface' as const,
			metric: {
				tileMeters: [tileMeters, tileMeters] as [number, number],
				rotation: 0,
				offset: [0, 0] as [number, number]
			}
		});
		const finish = { materialInstanceId: 'project-finish' } as const;
		const beforeScene = scene(
			[
				{
					surface: sourceA,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [0, 0] }
				},
				{
					surface: sourceB,
					finish,
					alignment: { scale: 2, angle: 0, offsetMeters: [0.4, 0] }
				}
			],
			[
				{
					id: 'project-finish',
					name: 'Project finish',
					base: { material: 'project-material' },
					overrides: {
						// No mapping on the overriding colour binding: its effective
						// mapping is the set mapping, never the colour role's original
						// binding mapping.
						maps: { color: { image: { textureId: 'tex' } } }
					}
				}
			]
		);
		const source = {
			units: {
				resources: {
					data: {
						resources: [
							{
								kind: 'material',
								id: 'project-material',
								material: {
									recipe: {
										...NEUTRAL_RECIPE,
										mapping: metric(0.4),
										maps: { color: { image: 'sha256-color', mapping: metric(2) } }
									}
								}
							}
						]
					}
				}
			}
		} as unknown as ProjectEnvelope;
		const result = applySurfaceLineage({
			beforeScene,
			beforeLayout,
			afterLayout,
			lineage: [{ to: target, from: [sourceA, sourceB], chartShift: [0, 0] }],
			source
		});
		expect(result.kind).toBe('ready');
		if (result.kind !== 'ready') return;
		// A 0.4 m difference is one whole 0.4 m set tile, so both predecessors
		// render the same phase; the base colour role's 2 m tile would not.
		expect(result.report.replaced).toEqual([]);
		expect(result.scene.surfaceFinishes).toEqual([
			{ surface: target, finish, alignment: { scale: 2, angle: 0, offsetMeters: [0, 0] } }
		]);
	});

	it('expands an L-shaped Space to its oriented boundary without the adjacent Space side', () => {
		const document = g1DocumentWithRooms([
			g1RoomPolygon('L', [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]]),
			g1RoomPolygon('neighbour', [[6, 0], [8, 0], [8, 2], [6, 2]])
		]);
		const primary = document.rooms.find((room) => room.id === 'L')!;
		const neighbour = document.rooms.find((room) => room.id === 'neighbour')!;
		const primaryShared = primary.boundary[1]!;
		const neighbourShared = neighbour.boundary[3]!;
		const wallById = new Map(document.walls.map((wall) => [wall.id, wall]));
		const primaryWall = wallById.get(primaryShared.wallId)!;
		const neighbourWall = wallById.get(neighbourShared.wallId)!;
		const junctionMap = new Map([
			[neighbourWall.startJunctionId, primaryWall.endJunctionId],
			[neighbourWall.endJunctionId, primaryWall.startJunctionId]
		]);
		for (const wall of document.walls) {
			if (!wall.id.startsWith('neighbour:') || wall.id === neighbourShared.wallId) continue;
			wall.startJunctionId = junctionMap.get(wall.startJunctionId) ?? wall.startJunctionId;
			wall.endJunctionId = junctionMap.get(wall.endJunctionId) ?? wall.endJunctionId;
		}
		document.walls = document.walls.filter((wall) => wall.id !== neighbourShared.wallId);
		neighbour.boundary[3] = { wallId: primaryShared.wallId, direction: 'reverse' };
		document.junctions = document.junctions.filter((junction) => !junctionMap.has(junction.id));

		const membership = surfacesOfSpace(document, primary.id);
		const ownSides = primary.boundary.map((edge) => ({
			kind: 'wall-side' as const,
			wallId: edge.wallId,
			side: edge.direction === 'forward' ? 'left' as const : 'right' as const
		}));
		expect(membership.surfaces).toEqual([
			...ownSides,
			{ kind: 'room-floor', roomId: primary.id },
			{ kind: 'room-lid', roomId: primary.id }
		]);
		const primarySide = primaryShared.direction === 'forward' ? 'left' : 'right';
		const neighbourSide = 'right';
		expect(membership.surfaces).toContainEqual({ kind: 'wall-side', wallId: primaryShared.wallId, side: primarySide });
		expect(membership.surfaces).not.toContainEqual({ kind: 'wall-side', wallId: primaryShared.wallId, side: neighbourSide });
		expect(surfacesOfSpace(document, neighbour.id).surfaces).toContainEqual({
			kind: 'wall-side', wallId: primaryShared.wallId, side: neighbourSide
		});
		expect(spaceOfSurface(document, { kind: 'wall-side', wallId: primaryShared.wallId, side: primarySide })).toEqual({ kind: 'unique', roomId: primary.id });
		expect(spaceOfSurface(document, { kind: 'wall-side', wallId: primaryShared.wallId, side: neighbourSide })).toEqual({ kind: 'unique', roomId: neighbour.id });
	});

	it('maps Plan picks by signed lateral offset, not a rendered face normal', () => {
		const document = g1DocumentWithRooms([g1RoomPolygon('room', [[0, 0], [6, 0], [6, 4], [0, 4]])]);
		const compiled = compileWallFirstLayoutGeometry(document).geometry;
		expect(wallSideAt(compiled, 'room:wall:0', [3, 1])).toBe('left');
		expect(wallSideAt(compiled, 'room:wall:0', [3, -1])).toBe('right');
		expect(wallSideAt(compiled, 'room:wall:0', [3, 0])).toBeNull();
	});

	it('names a floor, lid and wholly-contained Region face in the one Space that owns them', () => {
		const document = g1DocumentWithRooms([g1RoomPolygon('room', [[0, 0], [6, 0], [6, 4], [0, 4]])]);
		document.regions.push(slab('terrace', 'floor', [[1, 1], [5, 1], [5, 3], [1, 3]]));
		const floor = { kind: 'room-floor', roomId: 'room' } as const;
		const lid = { kind: 'room-lid', roomId: 'room' } as const;
		const top = { kind: 'region-face', regionId: 'terrace', face: 'top' } as const;
		expect(surfacesOfSpace(document, 'room').surfaces).toContainEqual(floor);
		expect(surfacesOfSpace(document, 'room').surfaces).toContainEqual(lid);
		expect(surfacesOfSpace(document, 'room').surfaces).toContainEqual(top);
		expect(spaceOfSurface(document, floor)).toEqual({ kind: 'unique', roomId: 'room' });
		expect(spaceOfSurface(document, lid)).toEqual({ kind: 'unique', roomId: 'room' });
		expect(spaceOfSurface(document, top)).toEqual({ kind: 'unique', roomId: 'room' });
		expect(spaceOfSurface(document, { kind: 'region-face', regionId: 'missing', face: 'top' })).toEqual({ kind: 'none' });
	});

	it('duplicates a painted Region top and underside by shared Finish identity', () => {
		const beforeLayout = g1DocumentWithRooms([g1RoomPolygon('room', [[0, 0], [6, 0], [6, 4], [0, 4]])]);
		beforeLayout.regions.push(slab('canopy', 'overhead', [[1, 1], [5, 1], [5, 3], [1, 3]]));
		const afterLayout: LayoutDocumentWallFirst = {
			...beforeLayout,
			regions: [...beforeLayout.regions, slab('canopy-copy', 'overhead', [[2, 1], [6, 1], [6, 3], [2, 3]])]
		};
		const shared = { materialInstanceId: 'shared-finish' } as const;
		const sourceTop = { kind: 'region-face', regionId: 'canopy', face: 'top' } as const;
		const sourceUnderside = { kind: 'region-face', regionId: 'canopy', face: 'underside' } as const;
		const lineage = duplicateRegionSurfaceLineage('canopy', 'canopy-copy');
		expect(lineage).toEqual([
			{ to: { kind: 'region-face', regionId: 'canopy-copy', face: 'top' }, from: [sourceTop] },
			{ to: { kind: 'region-face', regionId: 'canopy-copy', face: 'underside' }, from: [sourceUnderside] }
		]);
		const result = applySurfaceLineage({
			beforeScene: scene([
				{ surface: sourceTop, finish: shared },
				{ surface: sourceUnderside, finish: shared }
			]),
			beforeLayout,
			afterLayout,
			lineage
		});
		expect(result.kind).toBe('ready');
		if (result.kind !== 'ready') return;
		expect(result.scene.surfaceFinishes).toEqual([
			{ surface: sourceTop, finish: shared },
			{ surface: sourceUnderside, finish: shared },
			{ surface: { kind: 'region-face', regionId: 'canopy-copy', face: 'top' }, finish: shared },
			{ surface: { kind: 'region-face', regionId: 'canopy-copy', face: 'underside' }, finish: shared }
		]);
		expect(result.scene.materials).toEqual([]);
	});

	it('prunes a retired Region face and keeps a dormant lid through an open-to-sky edit', () => {
		const beforeLayout = g1DocumentWithRooms([g1RoomPolygon('room', [[0, 0], [6, 0], [6, 4], [0, 4]])]);
		beforeLayout.regions.push(slab('terrace', 'floor', [[1, 1], [5, 1], [5, 3], [1, 3]]));
		const top = { kind: 'region-face', regionId: 'terrace', face: 'top' } as const;
		const lid = { kind: 'room-lid', roomId: 'room' } as const;
		const removed = applySurfaceLineage({
			beforeScene: scene([{ surface: top, finish: { materialId: 'marble-light' } }]),
			beforeLayout,
			afterLayout: { ...beforeLayout, regions: [] },
			lineage: []
		});
		expect(removed.kind).toBe('ready');
		if (removed.kind === 'ready') {
			expect(removed.scene.surfaceFinishes).toBeUndefined();
			expect(removed.report.dropped).toEqual([top]);
		}

		const openToSky: LayoutDocumentWallFirst = {
			...beforeLayout,
			rooms: beforeLayout.rooms.map((room) => ({ ...room, overhead: 'open-to-sky' }))
		};
		expect(resolveLayoutSurface(openToSky, lid)).toBe('dormant');
		const dormant = applySurfaceLineage({
			beforeScene: scene([{ surface: lid, finish: { materialId: 'velvet-dark' } }]),
			beforeLayout,
			afterLayout: openToSky,
			lineage: []
		});
		expect(dormant.kind).toBe('ready');
		if (dormant.kind === 'ready') {
			expect(dormant.scene.surfaceFinishes).toEqual([{ surface: lid, finish: { materialId: 'velvet-dark' } }]);
			expect(dormant.report.dropped).toEqual([]);
		}
		expect(newlyRetiredSurfaceReferenceKeys({
			beforeScene: scene([{ surface: lid, finish: { materialId: 'velvet-dark' } }]),
			beforeLayout,
			afterScene: scene([{ surface: lid, finish: { materialId: 'velvet-dark' } }]),
			afterLayout: openToSky
		})).toEqual([]);
	});

	it('keeps a Region face assignment across an edit that preserves the id', () => {
		const beforeLayout = g1DocumentWithRooms([g1RoomPolygon('room', [[0, 0], [6, 0], [6, 4], [0, 4]])]);
		beforeLayout.regions.push(slab('terrace', 'floor', [[1, 1], [5, 1], [5, 3], [1, 3]]));
		const afterLayout: LayoutDocumentWallFirst = {
			...beforeLayout,
			regions: beforeLayout.regions.map((region) => ({
				...region,
				elevation: 0.5,
				thickness: 0.3,
				footprint: { kind: 'polygon', points: [[1.5, 1.5], [4.5, 1.5], [4.5, 2.5], [1.5, 2.5]] }
			}))
		};
		const top = { kind: 'region-face', regionId: 'terrace', face: 'top' } as const;
		const result = applySurfaceLineage({
			beforeScene: scene([{ surface: top, finish: { materialId: 'marble-light' } }]),
			beforeLayout,
			afterLayout,
			lineage: []
		});
		expect(result.kind).toBe('ready');
		if (result.kind !== 'ready') return;
		expect(result.scene.surfaceFinishes).toEqual([{ surface: top, finish: { materialId: 'marble-light' } }]);
		expect(result.report.dropped).toEqual([]);
	});

	it('excludes a Region whose vertices fit a concave Space but whose edge crosses its notch', () => {
		const document = g1DocumentWithRooms([
			g1RoomPolygon('concave-space', [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]])
		]);
		const reference = { kind: 'region-face', regionId: 'straddles-notch', face: 'top' } as const;
		document.regions.push({
			id: reference.regionId,
			levelId: 'floor-ground',
			role: 'floor',
			footprint: { kind: 'polygon', points: [[1, 1], [5, 1], [1, 5]] },
			elevation: 0.2,
			thickness: 0.2,
			form: { kind: 'flat' },
			intendedGaps: []
		});

		const result = surfacesOfSpace(document, 'concave-space');
		expect(result.surfaces).not.toContainEqual(reference);
		expect(result.excluded).toContainEqual({ ref: reference, reason: 'spans-spaces' });
	});
});

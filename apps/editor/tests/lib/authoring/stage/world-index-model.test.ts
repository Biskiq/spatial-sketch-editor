import { describe, expect, it } from 'vitest';
import { createEmptyWallFirstLayoutDocument, planWallChain, type LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	createWorldIndexModel,
	resolveWorldScope,
	worldScopeRows
} from '$lib/authoring/stage/shell/world-index-model';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

function twoRooms(): LayoutDocumentFields {
	const base = createEmptyWallFirstLayoutDocument();
	const outer = planWallChain({
		baseline: base,
		points: [
			[0, 0],
			[6, 0],
			[6, 4],
			[0, 4]
		],
		close: true,
		capture: freshCapture(),
		levelId: base.levels[0]!.id
	});
	if (outer.kind !== 'success') throw new Error('enclosure refused');
	const split = planWallChain({
		baseline: outer.document,
		points: [
			[3, 0],
			[3, 4]
		],
		endpointHostSnaps: [
			{ pointIndex: 0, wallId: outer.document.walls[0]!.id },
			{ pointIndex: 1, wallId: outer.document.walls[2]!.id }
		],
		close: false,
		capture: freshCapture(),
		levelId: base.levels[0]!.id
	});
	if (split.kind !== 'success') throw new Error('divider refused');
	return split.document;
}
it('projects real Room boundaries, one shared Wall identity, loose Scene subjects and deletion fallback', () => {
	const layout = twoRooms();
	expect(layout.rooms).toHaveLength(2);
	const shared = layout.rooms[0]!.boundary.find((a) =>
		layout.rooms[1]!.boundary.some((b) => b.wallId === a.wallId)
	)!.wallId;
	const project = createWorldIndexModel();
	const sharedId = `layout:wall:${shared}`;
	const model = project(
		layout,
		[
			{
				sourceId: sharedId,
				label: 'Divider',
				authored: true,
				kind: 'Wall',
				eligible: true,
				revealed: false,
				membership: 'included',
				group: 'wall'
			},
			...layout.rooms.map((room) => ({
				sourceId: `layout:room-floor:${room.id}`,
				label: room.name,
				authored: true,
				kind: 'Floor',
				eligible: true,
				revealed: false,
				membership: 'included',
				group: 'room-floor'
			})),
			{
				sourceId: 'scene:entity:sculpture',
				label: 'Sculpture',
				authored: true,
				kind: 'Model',
				eligible: true,
				revealed: false,
				membership: 'included',
				group: 'scene'
			},
			{
				sourceId: 'scene:entity:spot',
				label: 'Spot light',
				authored: true,
				kind: 'Light',
				eligible: true,
				revealed: false,
				membership: 'included',
				group: 'light'
			}
		],
		'Project'
	);
	for (const room of layout.rooms) {
		const rows = worldScopeRows(model, `room:${room.id}`, 'wall', '');
		expect(rows.rows.map((r) => r.sourceId)).toEqual([sharedId]);
	}
	expect(model.rows.find((r) => r.sourceId === 'scene:entity:sculpture')?.relations).toEqual(['free']);
	expect(worldScopeRows(model, 'project', 'scene', 'sculpture').rows[0]?.sourceId).toBe(
		'scene:entity:sculpture'
	);
	expect(worldScopeRows(model, 'project', 'lights', '').rows.map((row) => row.sourceId)).toEqual([
		'scene:entity:spot'
	]);
	expect(resolveWorldScope(model, 'room:deleted')).toBe('project');
	const empty = project(null, [], 'Replacement');
	expect(resolveWorldScope(empty, `room:${layout.rooms[0]!.id}`)).toBe('project');
});
it('caps lists without renumbering or discarding excluded/revealed identities', () => {
	const project = createWorldIndexModel();
	const model = project(
		null,
		Array.from({ length: 45 }, (_, i) => ({
			sourceId: `scene:${i}`,
			label: `Object ${i}`,
			authored: false,
			kind: 'Object',
			eligible: i !== 0,
			revealed: i === 1,
			membership: i === 0 ? 'excluded' : 'included',
			group: 'scene'
		})),
		'Project'
	);
	const first = worldScopeRows(model, 'project', 'all', '');
	expect(first.total).toBe(45);
	expect(first.rows).toHaveLength(40);
	expect(worldScopeRows(model, 'project', 'all', 'Object 44').rows[0]?.label).toBe('Object 44');
	expect(first.rows[0]?.eligible).toBe(false);
	expect(first.rows[1]?.revealed).toBe(true);
});

// Review pass 2 §6: a lifted object groups with the Room whose floor is beneath it.
it('groups accepted resting and lifted Scene contacts and restores Free visibility when a Room disappears', async () => {
	const { acceptedSceneRoomMembership } = await import('$lib/authoring/adapters/scene/room-membership');
	const layout = twoRooms();
	const box = (id: string, y: number) => ({ id, kind: 'primitive', name: id, primitive: 'box', dimensions: { width: 1, height: 1, depth: 1 }, position: [1, y, 1], rotation: [0,0,0] });
	const native = { id: 'native', kind: 'form', name: 'Native', position: [1,0,1], rotation:[0,0,0], form: { generator: { kind:'extrude', plane:'plan', extent:1, outline:[{key:1,u:0,v:0,smooth:false},{key:2,u:1,v:0,smooth:false},{key:3,u:1,v:1,smooth:false},{key:4,u:0,v:1,smooth:false}], holes: [] }, scale:[1,1,1], nextKey:5 } };
	const envelope = {
		units: {
			layout: { header: { contentRevision: 'accepted-layout' }, data: layout },
			scene: { data: { entities: [native, box('resting', .5), box('floating', 2), { ...box('unverified-model', .5), kind: 'model', assetId: 'missing' }] } },
			resources: { data: { resources: [] } }
		}
	} as unknown as import('@portfolio/project-model/units').ProjectEnvelope;
	const before = JSON.stringify(envelope);
	const geometry = compileWallFirstLayoutGeometry(layout).geometry;
	const rooms = acceptedSceneRoomMembership(envelope, geometry);
	expect([...rooms.keys()]).toEqual(['native', 'resting', 'floating']);
	expect(rooms.get('floating')).toBe(rooms.get('resting'));
	expect(layout.rooms.some(room => room.id === rooms.get('resting'))).toBe(true);
	expect(JSON.stringify(envelope)).toBe(before);
	const deletedLayout = { ...layout, rooms: [] };
	const deleted = { ...envelope, units: { ...envelope.units, layout: { ...envelope.units.layout, data: deletedLayout } } };
	expect(
		acceptedSceneRoomMembership(deleted, compileWallFirstLayoutGeometry(deletedLayout).geometry).size
	).toBe(0);
	expect(deleted.units.scene.data.entities).toHaveLength(4);
});

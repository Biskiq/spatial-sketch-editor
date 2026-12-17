import { describe, expect, it } from 'vitest';
import { createEmptyWallFirstLayoutDocument, planWallChain, type LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	createWorldIndexModel,
	resolveWorldScope,
	worldLevelGroups,
	worldScopeRows,
	type WorldIndexItem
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

type LevelItem = Omit<WorldIndexItem, 'relations' | 'context'>;

function levelItem(sourceId: string, group: string): LevelItem {
	return {
		sourceId,
		label: sourceId,
		authored: true,
		kind: group === 'wall' ? 'Wall' : 'Space',
		eligible: true,
		revealed: false,
		membership: 'included',
		group,
	};
}

const levelWall = (id: string, levelId: string) => ({
	id,
	levelId,
	startJunctionId: `${id}-start`,
	endJunctionId: `${id}-end`,
	thickness: 0.12,
	height: 3,
	top: { kind: 'flat', rise: 0 },
	centerline: { kind: 'line', start: [0, 0], end: [1, 0] },
});
const levelRoom = (id: string, wallIds: readonly string[]) => ({
	id,
	name: id,
	boundary: wallIds.map((wallId) => ({ wallId, side: 'left' as const })),
	virtualEdges: [],
	overhead: 'open' as const,
});

const levelDocumentRecord: Record<string, unknown> = {
	units: 'meters',
	formatVersion: 16,
	levels: [
		{ id: 'ground', name: 'Ground', elevation: 0 },
		{ id: 'gallery', name: 'Gallery', elevation: 3.2 },
		{ id: 'roof', name: 'Roof', elevation: 6.4 },
	],
	junctions: [],
	walls: [levelWall('ground-wall', 'ground'), levelWall('gallery-wall', 'gallery')],
	rooms: [
		levelRoom('ground-room', ['ground-wall']),
		levelRoom('gallery-room', ['gallery-wall']),
		// A floor-backed Space takes its floor Region's Level.
		{
			id: 'gallery-terrace',
			name: 'Terrace',
			boundary: [],
			virtualEdges: [],
			overhead: 'open-to-sky' as const,
			floorRegionId: 'gallery-slab',
		},
	],
	openings: [
		{
			id: 'gallery-opening',
			name: 'Window',
			kind: 'window',
			profile: { kind: 'rectangle' },
			offset: 0.4,
			width: 1,
			height: 1.2,
			sillHeight: 0.9,
			wallId: 'gallery-wall',
		},
	],
	objects: [
		{ id: 'gallery-table', kind: 'model', levelId: 'gallery', position: [0, 3.2, 0] },
		{ id: 'ground-chair', kind: 'model', levelId: 'ground', position: [0, 0, 0] },
	],
	voids: [],
	regions: [
		{
			id: 'gallery-slab',
			levelId: 'gallery',
			role: 'floor',
			footprint: { kind: 'polygon', points: [] },
			elevation: 0,
			thickness: 0.25,
			form: 'slab',
			intendedGaps: [],
		},
	],
};
const levelDocument = levelDocumentRecord as never;

const levelRecords = [
	{ id: 'roof', name: 'Roof', elevationMeters: 6.4 },
	{ id: 'gallery', name: 'Gallery', elevationMeters: 3.2 },
	{ id: 'ground', name: 'Ground', elevationMeters: 0 },
];

function levelRowsOf(items: readonly LevelItem[]): WorldIndexItem[] {
	const built = createWorldIndexModel()(levelDocument, items, 'Project');
	return [...built.rows];
}

function levelModel(rows: readonly WorldIndexItem[]) {
	return {
		contexts: [{ id: 'project', label: 'Project', parent: null }],
		rows,
		levels: levelRecords,
	} as never;
}

describe('Index Level ownership and grouping', () => {
	it('derives every row Level from its own canonical fact', () => {
		const rows = levelRowsOf([
			levelItem('layout:wall:gallery-wall', 'wall'),
			levelItem('layout:opening:gallery-opening', 'opening'),
			levelItem('layout:room-floor:gallery-room', 'room-floor'),
			levelItem('layout:room-floor:gallery-terrace', 'room-floor'),
			levelItem('layout:region:gallery-slab', 'region'),
			levelItem('layout:object:gallery-table', 'object'),
			levelItem('layout:object:ground-chair', 'object'),
			levelItem('scene:entity:sofa', 'scene'),
		]);
		const levelOf = new Map(rows.map((row) => [row.sourceId, row.levelId]));
		expect(levelOf.get('layout:wall:gallery-wall')).toBe('gallery');
		expect(levelOf.get('layout:opening:gallery-opening')).toBe('gallery');
		expect(levelOf.get('layout:room-floor:gallery-room')).toBe('gallery');
		expect(levelOf.get('layout:room-floor:gallery-terrace')).toBe('gallery');
		expect(levelOf.get('layout:region:gallery-slab')).toBe('gallery');
		expect(levelOf.get('layout:object:gallery-table')).toBe('gallery');
		expect(levelOf.get('layout:object:ground-chair')).toBe('ground');
		// A Scene entity is on no Level, and none is fabricated for it.
		expect(levelOf.get('scene:entity:sofa')).toBeUndefined();
	});

	it('does not fabricate a Level for a Room whose boundary spans Levels', () => {
		const spanning = {
			...levelDocumentRecord,
			rooms: [levelRoom('spanning-room', ['ground-wall', 'gallery-wall'])],
		} as never;
		const built = createWorldIndexModel()(
			spanning,
			[levelItem('layout:room-floor:spanning-room', 'room-floor')],
			'Project',
		);
		expect(built.rows[0]?.levelId).toBeUndefined();
	});

	it('groups Level headings top-down, keeps an empty Level reachable, and groups a facet by its rows', () => {
		const rows = levelRowsOf([
			levelItem('layout:wall:gallery-wall', 'wall'),
			levelItem('layout:room-floor:gallery-room', 'room-floor'),
			levelItem('layout:wall:ground-wall', 'wall'),
			levelItem('scene:entity:sofa', 'scene'),
		]);
		const groups = worldLevelGroups(levelModel(rows), 'all', '');
		expect(groups.map((group) => group.levelId)).toEqual([
			'roof',
			'gallery',
			'ground',
			undefined,
		]);
		expect(groups[0]?.count).toBe(0);
		expect(groups[1]?.rows.map((row) => row.sourceId)).toEqual([
			'layout:wall:gallery-wall',
			'layout:room-floor:gallery-room',
		]);
		expect(groups[3]?.label).toBe('Scene');

		// A facet lists only the Levels that own matching rows, keeping each row
		// under its own Level heading; a facet with no rows lists no headings.
		const walls = worldLevelGroups(levelModel(rows), 'wall', '');
		expect(walls.map((group) => group.levelId)).toEqual(['gallery', 'ground']);
		expect(walls.map((group) => group.rows.map((row) => row.sourceId))).toEqual([
			['layout:wall:gallery-wall'],
			['layout:wall:ground-wall'],
		]);
		expect(worldLevelGroups(levelModel(rows), 'opening', '')).toEqual([]);
	});
});

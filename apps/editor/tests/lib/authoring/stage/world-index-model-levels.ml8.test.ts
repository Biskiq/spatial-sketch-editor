/**
 * ML8 §6.8: Index Level ownership.
 *
 * Every row's Level is a canonical fact: a Wall, Region and Object name one,
 * a Room's is `roomLevels` over its boundary Walls, and a Scene entity has
 * none. The project scope groups under Level headings, top-down, keeps an empty
 * Level reachable and lists Scene entities under Scene.
 */
import { describe, expect, it } from 'vitest';

import {
	createWorldIndexModel,
	worldLevelGroups,
	type WorldIndexItem,
} from '$lib/authoring/stage/shell/world-index-model';

type Item = Omit<WorldIndexItem, 'relations' | 'context'>;

function item(sourceId: string, group: string): Item {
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

const wall = (id: string, levelId: string) => ({
	id,
	levelId,
	startJunctionId: `${id}-start`,
	endJunctionId: `${id}-end`,
	thickness: 0.12,
	height: 3,
	top: { kind: 'flat', rise: 0 },
	centerline: { kind: 'line', start: [0, 0], end: [1, 0] },
});
const room = (id: string, wallIds: readonly string[]) => ({
	id,
	name: id,
	boundary: wallIds.map((wallId) => ({ wallId, side: 'left' as const })),
	virtualEdges: [],
	overhead: 'open' as const,
});

const documentRecord: Record<string, unknown> = {
	units: 'meters',
	formatVersion: 15,
	levels: [
		{ id: 'ground', name: 'Ground', elevation: 0 },
		{ id: 'gallery', name: 'Gallery', elevation: 3.2 },
		{ id: 'roof', name: 'Roof', elevation: 6.4 },
	],
	junctions: [],
	walls: [wall('ground-wall', 'ground'), wall('gallery-wall', 'gallery')],
	rooms: [
		room('ground-room', ['ground-wall']),
		room('gallery-room', ['gallery-wall']),
		// SP3: a floor-backed Space takes its floor Region's Level.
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
const document = documentRecord as never;

const levels = [
	{ id: 'roof', name: 'Roof', elevationMeters: 6.4 },
	{ id: 'gallery', name: 'Gallery', elevationMeters: 3.2 },
	{ id: 'ground', name: 'Ground', elevationMeters: 0 },
];

function rowsOf(items: readonly Item[]): WorldIndexItem[] {
	const built = createWorldIndexModel()(document, items, 'Project');
	return [...built.rows];
}

function model(rows: readonly WorldIndexItem[]) {
	return {
		contexts: [{ id: 'project', label: 'Project', parent: null }],
		rows,
		levels,
	} as never;
}

describe('ML8 · Index Level ownership', () => {
	it('derives every row Level from its own canonical fact', () => {
		const rows = rowsOf([
			item('layout:wall:gallery-wall', 'wall'),
			item('layout:opening:gallery-opening', 'opening'),
			item('layout:room-floor:gallery-room', 'room-floor'),
			item('layout:room-floor:gallery-terrace', 'room-floor'),
			item('layout:region:gallery-slab', 'region'),
			item('layout:object:gallery-table', 'object'),
			item('layout:object:ground-chair', 'object'),
			item('scene:entity:sofa', 'scene'),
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
			...documentRecord,
			rooms: [room('spanning-room', ['ground-wall', 'gallery-wall'])],
		} as never;
		const built = createWorldIndexModel()(
			spanning,
			[item('layout:room-floor:spanning-room', 'room-floor')],
			'Project',
		);
		expect(built.rows[0]?.levelId).toBeUndefined();
	});

	it('groups Level headings top-down and keeps an empty Level reachable', () => {
		const rows = rowsOf([
			item('layout:wall:gallery-wall', 'wall'),
			item('layout:room-floor:gallery-room', 'room-floor'),
			item('layout:wall:ground-wall', 'wall'),
			item('scene:entity:sofa', 'scene'),
		]);
		const groups = worldLevelGroups(model(rows), 'all', '');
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
	});

	it('does not list a Level whose own rows the facet filters out', () => {
		const rows = rowsOf([
			item('layout:wall:gallery-wall', 'wall'),
			item('layout:wall:ground-wall', 'wall'),
		]);
		const groups = worldLevelGroups(model(rows), 'opening', '');
		expect(groups).toEqual([]);
		const walls = worldLevelGroups(model(rows), 'wall', '');
		expect(walls.map((group) => group.levelId)).toEqual(['gallery', 'ground']);
	});
});

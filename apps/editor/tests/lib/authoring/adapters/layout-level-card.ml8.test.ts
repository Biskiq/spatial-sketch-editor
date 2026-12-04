/**
 * ML8 §6.5/§6.8: the Level surface's two new shared seams.
 *
 * The Level Card and an Index Level heading select a Level through one
 * reference encoder, and the project scope groups rows under Level headings
 * only once a second Level exists. Both are read here without a Stage mount:
 * the encoder is pure, and the grouping reads the model the Index already
 * projects.
 */
import { describe, expect, it } from 'vitest';

import { levelSelectionReference } from '$lib/authoring/adapters/layout/level-reference';
import {
	worldLevelGroups,
	type WorldIndexItem,
	type WorldIndexModel,
} from '$lib/authoring/stage/shell/world-index-model';

function row(overrides: Partial<WorldIndexItem> & Pick<WorldIndexItem, 'sourceId' | 'levelId'>): WorldIndexItem {
	return {
		label: overrides.sourceId,
		authored: true,
		kind: 'room',
		eligible: true,
		revealed: false,
		membership: 'included',
		group: 'room-floor',
		relations: [],
		...overrides,
	};
}

const model = {
	contexts: [{ id: 'project', label: 'Gallery', parent: null }],
	rows: [
		row({ sourceId: 'layout:room-floor:ground', levelId: 'ground' }),
		row({ sourceId: 'layout:room-floor:gallery', levelId: 'gallery' }),
		row({ sourceId: 'layout:wall:host', levelId: 'gallery', group: 'wall', kind: 'wall' }),
	],
	levels: [
		{ id: 'gallery', name: 'Gallery', elevationMeters: 3.2 },
		{ id: 'ground', name: 'Ground', elevationMeters: 0 },
	],
} as unknown as WorldIndexModel;

describe('ML8 · Level selection reference', () => {
	it('names the Level in both its subject and its layout location', () => {
		expect(levelSelectionReference('gallery', null)).toEqual({
			version: 1,
			domain: 'layout',
			revision: { kind: 'exact', contentRevision: 'unadmitted' },
			subject: { kind: 'level', id: 'gallery' },
			instancePath: [],
			location: { kind: 'layout-location', levelId: 'gallery', structureInstancePath: [] },
			componentId: null,
			capabilityId: null,
		});
	});
});

describe('ML8 · Index Level groups', () => {
	it('groups top-down, keeping the Level heading that owns each row', () => {
		const groups = worldLevelGroups(model, 'all', '');
		expect(groups.map((group) => group.levelId)).toEqual(['gallery', 'ground']);
		expect(groups[0]?.rows.map((entry) => entry.sourceId)).toEqual([
			'layout:room-floor:gallery',
			'layout:wall:host',
		]);
		expect(groups[1]?.rows.map((entry) => entry.sourceId)).toEqual(['layout:room-floor:ground']);
	});

	it('keeps a facet flat: a Level heading is a project-scope grouping only', () => {
		const walls = worldLevelGroups(model, 'wall', '');
		expect(walls).toHaveLength(1);
		expect(walls[0]?.rows.map((entry) => entry.sourceId)).toEqual(['layout:wall:host']);
	});
});

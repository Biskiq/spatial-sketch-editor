import { roomLevels as canonicalRoomLevels } from '@portfolio/layout-core/wall';
import type { LayoutUnitPayload } from '@portfolio/project-model/units';
/** A navigation projection only. It never changes source, selection or Camera. */
export type WorldScope = 'project' | 'free' | `room:${string}`;
export type WorldIndexItem = {
	sourceId: string;
	label: string;
	authored: boolean;
	kind: string;
	eligible: boolean;
	revealed: boolean;
	membership: string;
	group: string;
	/** A secondary reading such as `Artwork · in Still life`; absent for a top-level row. */
	relation?: string;
	context?: WorldScope;
	relations: readonly string[];
	/** The Level the row's subject sits on; absent only before the first read. */
	levelId?: string;
};
export type WorldIndexModel = ReturnType<ReturnType<typeof createWorldIndexModel>>;

/**
 * One Index section: a Level heading, or the Scene section for rows that are on
 * no Level. `levelId` and its elevation are absent on the Scene section.
 */
export type WorldLevelGroup = {
	readonly label: string;
	readonly rows: readonly WorldIndexItem[];
	readonly count: number;
	readonly levelId?: string;
	readonly elevationMeters?: number;
};
export function createWorldIndexModel() {
	let previous: LayoutUnitPayload | null | undefined;
	let relations:
		| {
				roomsByWall: Map<string, string[]>;
				openingHosts: Map<string, string>;
				objectRooms: Map<string, string>;
				wallLevels: Map<string, string>;
				roomLevels: Map<string, string>;
				regionLevels: Map<string, string>;
				objectLevels: Map<string, string>;
				levels: readonly { id: string; name: string; elevationMeters: number }[];
		  }
		| undefined;
	return function worldIndexModel(
		layout: LayoutUnitPayload | null,
		items: readonly Omit<WorldIndexItem, 'relations' | 'context'>[],
		projectName: string,
		sceneRooms: ReadonlyMap<string, string> = new Map(),
	) {
		const contexts = [
			{ id: 'project' as WorldScope, label: projectName, parent: null as WorldScope | null },
		];
		if (layout) {
			contexts.push({ id: 'free', label: 'Free objects', parent: 'project' });
			for (const room of layout.rooms)
				contexts.push({
					id: `room:${room.id}`,
					label: room.name || (room.virtualEdges.length > 0 ? 'Open space' : 'Room'),
					parent: 'project',
				});
		}
		if (layout !== previous || relations === undefined) {
			const roomsByWall = new Map<string, string[]>();
			for (const room of layout?.rooms ?? [])
				for (const ref of room.boundary)
					roomsByWall.set(ref.wallId, [...(roomsByWall.get(ref.wallId) ?? []), room.id]);
			const openingHosts = new Map(layout?.openings.map((o) => [o.id, o.wallId]) ?? []);
			const objectRooms = new Map(
				layout?.objects.filter((o) => o.roomId).map((o) => [o.id, o.roomId!]) ?? [],
			);
			// Every record names its own Level: a Wall, Region and Object carry
			// one, and a Room's Level is the canonical derivation from its
			// boundary Walls, or a floor-backed Space's floor (`roomLevels`). Nothing here re-derives a Level from
			// geometry, and a Room whose boundary spans Levels has none.
			const wallLevels = new Map(layout?.walls.map((wall) => [wall.id, wall.levelId]) ?? []);
			const roomLevels = layout === null ? new Map<string, string>() : canonicalRoomLevels(layout);
			const regionLevels = new Map(
				layout?.regions.map((region) => [region.id, region.levelId]) ?? [],
			);
			const objectLevels = new Map(
				layout?.objects.map((object) => [object.id, object.levelId]) ?? [],
			);
			// Top-down: the highest Level's heading comes first, exactly as the
			// Level menu lists them.
			const levels = [...(layout?.levels ?? [])]
				.sort((a, b) => b.elevation - a.elevation)
				.map((level) => ({
					id: level.id,
					name: level.name,
					elevationMeters: level.elevation,
				}));
			relations = {
				roomsByWall,
				openingHosts,
				objectRooms,
				wallLevels,
				roomLevels,
				regionLevels,
				objectLevels,
				levels,
			};
			previous = layout;
		}
		const {
			roomsByWall,
			openingHosts,
			objectRooms,
			wallLevels,
			roomLevels,
			regionLevels,
			objectLevels,
		} = relations;
		const levels = relations.levels;
		const rows: WorldIndexItem[] = items.map((item) => {
			const relations: string[] = [];
			let context: WorldScope | undefined;
			let levelId = '';
			if (item.sourceId.startsWith('layout:')) {
				const [, kind, ...tail] = item.sourceId.split(':');
				const id = tail.join(':');
				if (kind === 'room-floor' || kind === 'room') {
					context = `room:${id}`;
					relations.push(`room:${id}`);
					levelId = roomLevels.get(id) ?? '';
				}
				if (kind === 'wall') {
					for (const roomId of roomsByWall.get(id) ?? []) relations.push(`room:${roomId}`);
					levelId = wallLevels.get(id) ?? '';
				}
				if (kind === 'opening') {
					const host = openingHosts.get(id);
					if (host) {
						relations.push(`layout:wall:${host}`);
						for (const roomId of roomsByWall.get(host) ?? []) relations.push(`room:${roomId}`);
						levelId = wallLevels.get(host) ?? '';
					}
				}
				if (kind === 'region') levelId = regionLevels.get(id) ?? '';
				if (kind === 'object') {
					// The Object's own Level is canonical; a Room membership only
					// classifies its scope, never a second Level derivation.
					const roomId = objectRooms.get(id);
					relations.push(
						roomId && layout?.rooms.some((room) => room.id === roomId) ? `room:${roomId}` : 'free',
					);
					levelId = objectLevels.get(id) ?? (roomId ? (roomLevels.get(roomId) ?? '') : '');
				}
			}
			if (item.sourceId.startsWith('scene:entity:')) {
				const room = sceneRooms.get(item.sourceId.slice('scene:entity:'.length));
				if (room && layout?.rooms.some((candidate) => candidate.id === room))
					relations.push(`room:${room}`);
				else relations.push('free');
			}
			// A Scene entity belongs to no Level: it is grouped under Scene. A
			// Level is never fabricated for a row that names none.
			return { ...item, context, relations, ...(levelId === '' ? {} : { levelId }) };
		});
		return { contexts, rows, levels };
	};
}
/**
 * §6.8: the project scope groups Spaces under Level headings, top-down.
 *
 * Only the project scope groups: a Room's own scope, an explicit facet and a
 * query stay flat, so a creator who is looking inside one Room still sees that
 * Room's own subjects first. With one Level the Index is unchanged.
 *
 * An empty Level keeps its heading, so its Card stays reachable from the Index;
 * a Level whose records the facet or query filters out is not listed, because
 * the list already says 'No matching subjects'. Scene entities belong to no
 * Level and are grouped under Scene, last, without inventing a Level for them.
 */
export function worldLevelGroups(
	model: WorldIndexModel,
	facet: string,
	query: string,
	limit = 40,
): readonly WorldLevelGroup[] {
	const needle = query.trim().toLowerCase();
	const matches = (row: WorldIndexModel['rows'][number]): boolean =>
		(facet === 'all' ||
			row.group === facet ||
			(facet === 'objects' && (row.group === 'object' || row.group === 'scene')) ||
			(facet === 'lights' && row.group === 'light')) &&
		(!needle || `${row.label} ${row.kind} ${row.sourceId}`.toLowerCase().includes(needle));
	const rows = model.rows.filter(matches);
	// A Level with no records at all is empty; one whose records the facet or
	// query filters out is not, and its heading must not appear.
	const owned = new Map<string, number>();
	for (const row of model.rows)
		if (row.levelId !== undefined) owned.set(row.levelId, (owned.get(row.levelId) ?? 0) + 1);
	const groups: WorldLevelGroup[] = model.levels
		.map((level) => {
			const own = rows.filter((row) => row.levelId === level.id);
			return {
				levelId: level.id,
				label: level.name,
				elevationMeters: level.elevationMeters,
				rows: own.slice(0, limit),
				count: own.length,
			};
		})
		.filter(
			(group) =>
				group.count > 0 ||
				// An actually empty Level stays reachable in the unfiltered project
				// scope; under a facet or query it is filtered like any other.
				(facet === 'all' && needle === '' && (owned.get(group.levelId) ?? 0) === 0),
		);
	const scene = rows.filter((row) => row.levelId === undefined);
	return scene.length === 0
		? groups
		: [...groups, { label: 'Scene', rows: scene.slice(0, limit), count: scene.length }];
}

export function resolveWorldScope(model: WorldIndexModel, scope: WorldScope): WorldScope {
	return model.contexts.some((c) => c.id === scope) ? scope : 'project';
}
export function worldScopeRows(
	model: WorldIndexModel,
	scope: WorldScope,
	facet: string,
	query: string,
	limit = 40,
) {
	const needle = query.trim().toLowerCase();
	const rows = model.rows.filter(
		(row) =>
			(scope === 'project' || row.relations.includes(scope)) &&
			row.context !== scope &&
			(facet === 'all' ||
				row.group === facet ||
				(facet === 'objects' && (row.group === 'object' || row.group === 'scene')) ||
				(facet === 'lights' && row.group === 'light')) &&
			(!needle || `${row.label} ${row.kind} ${row.sourceId}`.toLowerCase().includes(needle)),
	);
	// All at project/Floor shows Rooms and loose subjects; explicit facets flatten the scope.
	const visible =
		facet === 'all' && !needle && !scope.startsWith('room:')
			? rows.filter((row) => row.context || !row.relations.some((r) => r.startsWith('room:')))
			: rows;
	return { rows: visible.slice(0, limit), total: visible.length };
}

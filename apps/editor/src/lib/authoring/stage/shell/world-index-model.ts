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
export function createWorldIndexModel() {
	let previous: LayoutUnitPayload | null | undefined;
	let relations:
		| {
				roomsByWall: Map<string, string[]>;
				openingHosts: Map<string, string>;
				objectRooms: Map<string, string>;
				wallLevels: Map<string, string>;
				roomLevels: Map<string, string | undefined>;
				objectLevels: Map<string, string | undefined>;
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
			// A Wall names its Level and a Room derives it from its boundary Walls,
			// so the grouping reads the structure's own authority rather than
			// re-deriving a Level from geometry.
			const wallLevels = new Map(layout?.walls.map((wall) => [wall.id, wall.levelId]) ?? []);
			const roomLevels = new Map(
				layout?.rooms.map((room) => {
					const first = room.boundary[0];
					return [room.id, first ? wallLevels.get(first.wallId) : undefined] as const;
				}) ?? [],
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
			relations = { roomsByWall, openingHosts, objectRooms, wallLevels, roomLevels, objectLevels, levels };
			previous = layout;
		}
		const { roomsByWall, openingHosts, objectRooms, wallLevels, roomLevels, objectLevels } =
			relations;
		const levels = relations.levels;
		const fallbackLevelId = levels[0]?.id ?? '';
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
				if (kind === 'object') {
					const roomId = objectRooms.get(id);
					if (roomId && layout?.rooms.some((room) => room.id === roomId)) {
						relations.push(`room:${roomId}`);
						levelId = roomLevels.get(roomId) ?? '';
					} else {
						relations.push('free');
						levelId = objectLevels.get(id) ?? '';
					}
				}
			}
			if (item.sourceId.startsWith('scene:entity:')) {
				const room = sceneRooms.get(item.sourceId.slice('scene:entity:'.length));
				if (room && layout?.rooms.some((candidate) => candidate.id === room))
					relations.push(`room:${room}`);
				else relations.push('free');
			}
			return { ...item, context, relations, levelId: levelId || fallbackLevelId };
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
 */
export function worldLevelGroups(
	model: WorldIndexModel,
	facet: string,
	query: string,
	limit = 40,
) {
	const needle = query.trim().toLowerCase();
	const rows = model.rows.filter(
		(row) =>
			(facet === 'all' ||
				row.group === facet ||
				(facet === 'objects' && (row.group === 'object' || row.group === 'scene')) ||
				(facet === 'lights' && row.group === 'light')) &&
			(!needle || `${row.label} ${row.kind} ${row.sourceId}`.toLowerCase().includes(needle)),
	);
	return model.levels
		.map((level) => ({
			levelId: level.id,
			label: level.name,
			elevationMeters: level.elevationMeters,
			rows: rows.filter((row) => row.levelId === level.id).slice(0, limit),
			count: rows.filter((row) => row.levelId === level.id).length,
		}))
		.filter((group) => group.count > 0);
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

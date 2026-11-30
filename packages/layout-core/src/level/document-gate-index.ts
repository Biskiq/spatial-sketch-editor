import type { LayoutDocumentIssue } from '../plan/issue';
import type {
	LayoutDocument,
	LayoutJunction,
	LayoutObject,
	LayoutRegion,
	LayoutWall,
	LayoutWallFirstRoom,
	LayoutWallOpening,
} from '../wall/types';
import { parseObject, parseOpening } from '../wall/codec/parse-contents';
import { parseJunction, parseRegion, parseRoom, parseWall } from '../wall/codec/parse-structure';
import type { ParsedValue } from '../wall/codec/schema';
import { roomLevelOf } from '../wall/junction-ownership';

export const FAMILIES = [
	'levels',
	'junctions',
	'walls',
	'rooms',
	'openings',
	'objects',
	'regions',
] as const;
export type Family = (typeof FAMILIES)[number];

export type FamilyChange = {
	readonly changed: ReadonlySet<string>;
	readonly removed: ReadonlySet<string>;
};

export type GateStructureCounters = {
	recordsParsed: number;
	recordsReused: number;
	idsChecked: number;
	levelsChecked: number;
	referencesChecked: number;
	wallPairsChecked: number;
	roomsChecked: number;
	openingsChecked: number;
	objectsChecked: number;
	regionsChecked: number;
	ownershipJunctionsChecked: number;
	roundRoomsChecked: number;
	indexRecords: number;
};

export type GateStructureState = {
	readonly input: LayoutDocument;
	readonly parsed: LayoutDocument;
	readonly index: GateIndex;
};

export type GateStructureResult = {
	/** Incremental canonical document, or `undefined` on a refusal/fallback. */
	readonly document?: LayoutDocument;
	readonly issues: LayoutDocumentIssue[];
	readonly counters: GateStructureCounters;
	/** The typed document could not be shaped incrementally; use the full reader. */
	readonly fallback: boolean;
};

export type GateIndex = {
	readonly idLocations: Map<
		string,
		Array<{ readonly family: Family; readonly index: number; readonly path: string }>
	>;
	readonly wallById: Map<string, LayoutWall>;
	readonly wallLevelById: Map<string, string>;
	readonly junctionIds: Set<string>;
	readonly wallPairWalls: Map<string, number[]>;
	readonly roomIndexById: Map<string, number>;
	readonly roomLevelById: Map<string, string>;
	readonly roomsByWall: Map<string, Set<string>>;
	readonly roomsByJunction: Map<string, Set<string>>;
	readonly sideOwners: Map<string, number[]>;
	readonly openingsByWall: Map<string, Set<number>>;
	readonly openingsByRoom: Map<string, Set<number>>;
	readonly objectsByRoom: Map<string, Set<number>>;
};

/**
 * Seed the incremental structural gate from a document the full reader has
 * already admitted. The full reader remains the authority on the shape and on
 * the first may not be representable by the typed model.
 */
export function createGateStructureState(
	input: LayoutDocument,
	parsed: LayoutDocument,
): GateStructureState {
	return { input, parsed, index: buildIndex(parsed) };
}

export function buildIndex(document: LayoutDocument): GateIndex {
	const idLocations = new Map<
		string,
		Array<{ readonly family: Family; readonly index: number; readonly path: string }>
	>();
	const locate = (family: Family, id: string, index: number, path: string) => {
		const locations = idLocations.get(id);
		const location = { family, index, path };
		if (locations) locations.push(location);
		else idLocations.set(id, [location]);
	};
	const wallById = new Map<string, LayoutWall>();
	const wallLevelById = new Map<string, string>();
	const junctionIds = new Set<string>();
	const wallPairWalls = new Map<string, number[]>();
	const roomIndexById = new Map<string, number>();
	const roomLevelById = new Map<string, string>();
	const roomsByWall = new Map<string, Set<string>>();
	const roomsByJunction = new Map<string, Set<string>>();
	const sideOwners = new Map<string, number[]>();
	const openingsByWall = new Map<string, Set<number>>();
	const openingsByRoom = new Map<string, Set<number>>();
	const objectsByRoom = new Map<string, Set<number>>();

	for (const [index, level] of document.levels.entries())
		locate('levels', level.id, index, `$.levels[${index}].id`);
	for (const [index, junction] of document.junctions.entries()) {
		junctionIds.add(junction.id);
		locate('junctions', junction.id, index, `$.junctions[${index}].id`);
	}
	for (const [index, wall] of document.walls.entries()) {
		locate('walls', wall.id, index, `$.walls[${index}].id`);
		wallById.set(wall.id, wall);
		wallLevelById.set(wall.id, wall.levelId);
		const pairKey = [wall.startJunctionId, wall.endJunctionId].sort().join('|');
		const group = wallPairWalls.get(pairKey);
		if (group) group.push(index);
		else wallPairWalls.set(pairKey, [index]);
	}
	for (const [index, room] of document.rooms.entries()) {
		locate('rooms', room.id, index, `$.rooms[${index}].id`);
		roomIndexById.set(room.id, index);
		const level = roomLevelOf(room, wallLevelById);
		if (level !== undefined) roomLevelById.set(room.id, level);
		for (const ref of room.boundary) {
			addToSet(roomsByWall, ref.wallId, room.id);
			const wall = wallById.get(ref.wallId);
			if (wall) {
				addToSet(roomsByJunction, wall.startJunctionId, room.id);
				addToSet(roomsByJunction, wall.endJunctionId, room.id);
			}
			const owners = sideOwners.get(`${ref.wallId}:${ref.direction}`);
			if (owners) owners.push(index);
			else sideOwners.set(`${ref.wallId}:${ref.direction}`, [index]);
		}
		for (const edge of room.virtualEdges) {
			addToSet(roomsByJunction, edge.startJunctionId, room.id);
			addToSet(roomsByJunction, edge.endJunctionId, room.id);
		}
	}
	for (const [index, opening] of document.openings.entries()) {
		locate('openings', opening.id, index, `$.openings[${index}].id`);
		addToSet(openingsByWall, opening.wallId, index);
		for (const roomId of opening.connectsRoomIds ?? []) addToSet(openingsByRoom, roomId, index);
	}
	for (const [index, object] of document.objects.entries()) {
		locate('objects', object.id, index, `$.objects[${index}].id`);
		if (object.roomId) addToSet(objectsByRoom, object.roomId, index);
	}
	for (const [index, region] of document.regions.entries()) {
		locate('regions', region.id, index, `$.regions[${index}].id`);
	}
	return {
		idLocations,
		wallById,
		wallLevelById,
		junctionIds,
		wallPairWalls,
		roomIndexById,
		roomLevelById,
		roomsByWall,
		roomsByJunction,
		sideOwners,
		openingsByWall,
		openingsByRoom,
		objectsByRoom,
	};
}

function addToSet<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
	const set = map.get(key);
	if (set) set.add(value);
	else map.set(key, new Set([value]));
}

export function emptyCounters(): GateStructureCounters {
	return {
		recordsParsed: 0,
		recordsReused: 0,
		idsChecked: 0,
		levelsChecked: 0,
		referencesChecked: 0,
		wallPairsChecked: 0,
		roomsChecked: 0,
		openingsChecked: 0,
		objectsChecked: 0,
		regionsChecked: 0,
		ownershipJunctionsChecked: 0,
		roundRoomsChecked: 0,
		indexRecords: 0,
	};
}

function identityMap<T extends { id: string }>(records: readonly T[]): Map<string, T> {
	return new Map(records.map((record) => [record.id, record] as const));
}

export function diffFamily<T extends { id: string }>(
	previousInput: readonly T[],
	previousParsed: readonly T[],
	next: readonly T[],
): { readonly change: FamilyChange; readonly parsed: T[] } {
	const previousInputById = identityMap(previousInput);
	const previousParsedById = identityMap(previousParsed);
	const changed = new Set<string>();
	const removed = new Set<string>();
	const parsed: T[] = [];
	for (const record of next) {
		const previous = previousInputById.get(record.id);
		const canonical = previousParsedById.get(record.id);
		if (previous === record || (canonical !== undefined && canonical === record)) {
			if (canonical === undefined) {
				changed.add(record.id);
				parsed.push(record);
				continue;
			}
			parsed.push(canonical);
		} else {
			changed.add(record.id);
			parsed.push(record);
		}
	}
	const nextIds = new Set(next.map((record) => record.id));
	for (const record of previousInput) if (!nextIds.has(record.id)) removed.add(record.id);
	return { change: { changed, removed }, parsed };
}

export function parseChanged(
	records: readonly { id: string }[],
	change: FamilyChange,
	parser: (input: unknown, path: string, issues: LayoutDocumentIssue[]) => ParsedValue<unknown>,
	path: string,
	issues: LayoutDocumentIssue[],
	counters: GateStructureCounters,
): { id: string }[] | undefined {
	const result: { id: string }[] = [];
	for (const [index, record] of records.entries()) {
		if (change.changed.has(record.id)) {
			const parsed = parser(record, `${path}[${index}]`, issues) as { id: string } | undefined;
			counters.recordsParsed += 1;
			if (parsed === undefined) return undefined;
			result.push(parsed);
		} else {
			result.push(record);
			counters.recordsReused += 1;
		}
	}
	return result;
}

export function assembleFamilies(
	state: GateStructureState,
	next: LayoutDocument,
	levelChange: FamilyChange,
	counters: GateStructureCounters,
):
	| {
			junctions: LayoutJunction[];
			walls: LayoutWall[];
			rooms: LayoutWallFirstRoom[];
			openings: LayoutWallOpening[];
			objects: LayoutObject[];
			regions: LayoutRegion[];
			changes: Record<Family, FamilyChange>;
	  }
	| undefined {
	const changes = {} as Record<Family, FamilyChange>;
	const result = {} as {
		junctions: LayoutJunction[];
		walls: LayoutWall[];
		rooms: LayoutWallFirstRoom[];
		openings: LayoutWallOpening[];
		objects: LayoutObject[];
		regions: LayoutRegion[];
	};
	const diffs = {
		junctions: diffFamily(state.input.junctions, state.parsed.junctions, next.junctions),
		walls: diffFamily(state.input.walls, state.parsed.walls, next.walls),
		rooms: diffFamily(state.input.rooms, state.parsed.rooms, next.rooms),
		openings: diffFamily(state.input.openings, state.parsed.openings, next.openings),
		objects: diffFamily(state.input.objects, state.parsed.objects, next.objects),
		regions: diffFamily(state.input.regions, state.parsed.regions, next.regions),
	};
	changes.junctions = diffs.junctions.change;
	changes.walls = diffs.walls.change;
	changes.rooms = diffs.rooms.change;
	changes.openings = diffs.openings.change;
	changes.objects = diffs.objects.change;
	changes.regions = diffs.regions.change;
	changes.levels = levelChange;
	const parsers = {
		junctions: parseJunction,
		walls: parseWall,
		rooms: parseRoom,
		openings: parseOpening,
		objects: parseObject,
		regions: parseRegion,
	} as const;
	for (const family of ['junctions', 'walls', 'rooms', 'openings', 'objects', 'regions'] as const) {
		const diff = diffs[family];
		const issues: LayoutDocumentIssue[] = [];
		const parsed = parseChanged(
			diff.parsed,
			diff.change,
			parsers[family],
			`$.${family}`,
			issues,
			counters,
		);
		if (!parsed || issues.length > 0) return undefined;
		result[family] = parsed as never;
	}
	return { ...result, changes };
}

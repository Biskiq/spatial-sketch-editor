import type { LayoutDocumentIssue } from '../plan/issue';
import type {
	LayoutDocument,
	LayoutJunction,
	LayoutLevel,
	LayoutObject,
	LayoutRegion,
	LayoutVoid,
	LayoutWall,
	LayoutWallFirstRoom,
	LayoutWallOpening,
} from '../wall/types';
import { parseObject, parseOpening } from '../wall/codec/parse-contents';
import { parseJunction, parseRegion, parseRoom, parseWall } from '../wall/codec/parse-structure';
import { parseVoid } from '../wall/codec/parse-void';
import type { ParsedValue } from '../wall/codec/schema';
import { roomLevelOf } from '../wall/junction-ownership';
import { hasImmutableJsonProof, rememberImmutableJsonNode } from '../kernel/immutable-json';

export const FAMILIES = [
	'levels',
	'junctions',
	'walls',
	'rooms',
	'openings',
	'objects',
	'regions',
	'voids',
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
	voidsChecked: number;
	ownershipJunctionsChecked: number;
	roundRoomsChecked: number;
	indexRecords: number;
};

export type GateStructureState = {
	readonly parsed: LayoutDocument;
	readonly index: GateIndex;
	/** Independent copy of the admitted family arrays; caller roots may change. */
	readonly previousFamilies: {
		readonly levels: readonly LayoutLevel[];
		readonly junctions: readonly LayoutJunction[];
		readonly walls: readonly LayoutWall[];
		readonly rooms: readonly LayoutWallFirstRoom[];
		readonly openings: readonly LayoutWallOpening[];
		readonly objects: readonly LayoutObject[];
		readonly regions: readonly LayoutRegion[];
		readonly voids: readonly LayoutVoid[];
	};
	/** The admitted identity reference, independent of later root replacement. */
	readonly previousIdentity: LayoutDocument['identity'];
	/** Records proven deeply immutable when this state was admitted. */
	readonly inputProof: WeakSet<object>;
	/** True when the admitted identity ledger was immutable at admission. */
	readonly identityProof: boolean;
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
	/** Floor-backed Space ids by the floor Region they follow (SP3). */
	readonly roomsByRegion: Map<string, Set<string>>;
	readonly sideOwners: Map<string, number[]>;
	readonly openingsByWall: Map<string, Set<string>>;
	readonly openingsByRoom: Map<string, Set<string>>;
	readonly objectsByRoom: Map<string, Set<string>>;
	readonly regionIds: Set<string>;
	readonly regionById: Map<string, LayoutRegion>;
	/** Void ids whose explicit `cuts` name one Region. */
	readonly voidsByRegion: Map<string, Set<string>>;
};

/**
 * Seed the incremental structural gate from a document the full reader has
 * already admitted. Retains an independent shallow snapshot of family
 * membership and the identity reference, so caller root edits after admission
 * are candidate changes rather than rewritten previous state. The full reader
 * remains the authority on the shape and on the first may not be representable
 * by the typed model.
 */
export function createGateStructureState(
	input: LayoutDocument,
	parsed: LayoutDocument,
): GateStructureState {
	// The retained canonical copy is session-owned state. Freezing it makes the
	// immutability proof independent of a caller that still holds the document
	// returned by the first full read. Input records are proven at admission,
	// not when a later candidate happens to share the same reference.
	const inputProof = new WeakSet<object>();
	for (const family of FAMILIES) {
		for (const record of input[family]) {
			if (isImmutableJson(record)) inputProof.add(record);
		}
	}
	const identityProof = input.identity === undefined || isImmutableJson(input.identity);
	// The caller owns the document root. Copy the array references now so a
	// later `document.walls = [...]` (or an identity replacement) cannot rewrite
	// the state this pass is diffing against.
	const previousFamilies = {
		levels: [...input.levels],
		junctions: [...input.junctions],
		walls: [...input.walls],
		rooms: [...input.rooms],
		openings: [...input.openings],
		objects: [...input.objects],
		regions: [...input.regions],
		voids: [...input.voids],
	} as const;
	const previousIdentity = input.identity;
	freezeJsonTree(parsed);
	return {
		parsed,
		index: buildIndex(parsed),
		previousFamilies,
		previousIdentity,
		inputProof,
		identityProof,
	};
}

/** Deeply frozen plain JSON. Reference reuse is sound only under this proof. */
export function isImmutableJson(value: unknown): boolean {
	if (typeof value !== 'object' || value === null) return true;
	if (hasImmutableJsonProof(value)) return true;
	if (!Object.isFrozen(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) {
		return false;
	}
	for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
		if (descriptor.get !== undefined || descriptor.set !== undefined) return false;
		if (descriptor.value !== undefined && !isImmutableJson(descriptor.value)) return false;
	}
	return rememberImmutableJsonNode(value);
}

function freezeJsonTree(value: unknown): void {
	if (typeof value !== 'object' || value === null) return;
	// Prove children even when a parent arrived frozen; a shallow frozen root
	// with mutable children must not become canonical state.
	for (const child of Object.values(value as Record<string, unknown>)) freezeJsonTree(child);
	Object.freeze(value);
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
	const roomsByRegion = new Map<string, Set<string>>();
	const sideOwners = new Map<string, number[]>();
	const openingsByWall = new Map<string, Set<string>>();
	const openingsByRoom = new Map<string, Set<string>>();
	const objectsByRoom = new Map<string, Set<string>>();
	const regionIds = new Set<string>();
	const regionById = new Map<string, LayoutRegion>();
	const voidsByRegion = new Map<string, Set<string>>();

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
	// A floor-backed Space derives its Level from its Region (SP3). Id
	// locations keep family order: the first location of a duplicate is the
	// one the incremental gate treats as original.
	const regionLevelById = new Map(
		document.regions.map((region) => [region.id, region.levelId] as const),
	);
	for (const [index, room] of document.rooms.entries()) {
		locate('rooms', room.id, index, `$.rooms[${index}].id`);
		roomIndexById.set(room.id, index);
		const level = roomLevelOf(room, wallLevelById, regionLevelById);
		if (level !== undefined) roomLevelById.set(room.id, level);
		if (room.floorRegionId !== undefined) addToSet(roomsByRegion, room.floorRegionId, room.id);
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
		addToSet(openingsByWall, opening.wallId, opening.id);
		for (const roomId of opening.connectsRoomIds ?? [])
			addToSet(openingsByRoom, roomId, opening.id);
	}
	for (const [index, object] of document.objects.entries()) {
		locate('objects', object.id, index, `$.objects[${index}].id`);
		if (object.roomId) addToSet(objectsByRoom, object.roomId, object.id);
	}
	for (const [index, region] of document.regions.entries()) {
		locate('regions', region.id, index, `$.regions[${index}].id`);
		regionIds.add(region.id);
		regionById.set(region.id, region);
	}
	for (const [index, voidRecord] of document.voids.entries()) {
		locate('voids', voidRecord.id, index, `$.voids[${index}].id`);
		for (const regionId of voidRecord.cuts) addToSet(voidsByRegion, regionId, voidRecord.id);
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
		roomsByRegion,
		sideOwners,
		openingsByWall,
		openingsByRoom,
		objectsByRoom,
		regionIds,
		regionById,
		voidsByRegion,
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
		voidsChecked: 0,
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
	inputProof: WeakSet<object>,
): { readonly change: FamilyChange; readonly parsed: T[]; readonly fallback: boolean } {
	const previousInputById = identityMap(previousInput);
	const previousParsedById = identityMap(previousParsed);
	const changed = new Set<string>();
	const removed = new Set<string>();
	const parsed: T[] = [];
	let fallback = false;
	const seen = new Set<string>();
	for (const record of next) {
		// A repeated ID is a duplicate even when both entries are the same
		// retained reference. Put it through the ID ledger instead of letting the
		// reference fast path hide it.
		if (seen.has(record.id)) changed.add(record.id);
		else seen.add(record.id);
		const previous = previousInputById.get(record.id);
		const canonical = previousParsedById.get(record.id);
		const retained = previous === record || (canonical !== undefined && canonical === record);
		if (retained) {
			// The input object must have been proven immutable at admission. A
			// caller can mutate a retained record and only freeze it afterwards;
			// proving it now would bless that stale mutation. The canonical copy
			// is session-owned and can be proven directly.
			const previousProven = previous !== undefined && inputProof.has(previous);
			// A canonical proof only covers a candidate that is itself the
			// retained canonical object. Otherwise previous === record is the
			// claim being made, and only admission-time proof supports it.
			const canonicalProven = canonical === record && isImmutableJson(canonical);
			if (canonical === undefined || !(previousProven || canonicalProven)) {
				fallback = true;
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
	return { change: { changed, removed }, parsed, fallback };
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
			voids: LayoutVoid[];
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
		voids: LayoutVoid[];
	};
	const diffs = {
		junctions: diffFamily(
			state.previousFamilies.junctions,
			state.parsed.junctions,
			next.junctions,
			state.inputProof,
		),
		walls: diffFamily(
			state.previousFamilies.walls,
			state.parsed.walls,
			next.walls,
			state.inputProof,
		),
		rooms: diffFamily(
			state.previousFamilies.rooms,
			state.parsed.rooms,
			next.rooms,
			state.inputProof,
		),
		openings: diffFamily(
			state.previousFamilies.openings,
			state.parsed.openings,
			next.openings,
			state.inputProof,
		),
		objects: diffFamily(
			state.previousFamilies.objects,
			state.parsed.objects,
			next.objects,
			state.inputProof,
		),
		regions: diffFamily(
			state.previousFamilies.regions,
			state.parsed.regions,
			next.regions,
			state.inputProof,
		),
		voids: diffFamily(
			state.previousFamilies.voids,
			state.parsed.voids,
			next.voids,
			state.inputProof,
		),
	};
	changes.junctions = diffs.junctions.change;
	changes.walls = diffs.walls.change;
	changes.rooms = diffs.rooms.change;
	changes.openings = diffs.openings.change;
	changes.objects = diffs.objects.change;
	changes.regions = diffs.regions.change;
	changes.voids = diffs.voids.change;
	changes.levels = levelChange;
	for (const family of [
		'junctions',
		'walls',
		'rooms',
		'openings',
		'objects',
		'regions',
		'voids',
	] as const) {
		if (diffs[family].fallback) return undefined;
	}
	const parsers = {
		junctions: parseJunction,
		walls: parseWall,
		rooms: parseRoom,
		openings: parseOpening,
		objects: parseObject,
		regions: parseRegion,
		voids: parseVoid,
	} as const;
	for (const family of [
		'junctions',
		'walls',
		'rooms',
		'openings',
		'objects',
		'regions',
		'voids',
	] as const) {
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

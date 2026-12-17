/** Package-local wall-first Layout fixtures for project-model suites. */
import {
	createEmptyWallFirstLayoutDocument,
	wallCubicChain,
	type LayoutDocumentFields,
	type LayoutWallCenterline,
	type LayoutWallOpening,
} from '@portfolio/layout-core/wall';
import { deriveChainSpans, type LayoutVec2 } from '@portfolio/layout-core/geometry';

/** One authored Wall edge of a fixture Room, in boundary-traversal order. */
export type G1Edge = {
	start: LayoutVec2;
	end: LayoutVec2;
	/** Optional interior bend point: turns the Wall into a cubic chain. */
	knot?: LayoutVec2;
};

/** An Opening authored on one of the Room's edges (by index). */
export type G1OpeningSpec = Omit<LayoutWallOpening, 'wallId'> & { wallIndex: number };

export type G1RoomSpec = {
	id: string;
	name: string;
	edges: readonly G1Edge[];
	openings: readonly G1OpeningSpec[];
	wallThickness?: number;
	wallHeight?: number;
	floorThickness?: number;
	ceilingThickness?: number;
};

const DEFAULT_WALL_THICKNESS = 0.16;
const DEFAULT_WALL_HEIGHT = 3;

/** Build a wall-first document from authored Room specs. */
export function g1DocumentWithRooms(rooms: readonly G1RoomSpec[]): LayoutDocumentFields {
	const document = createEmptyWallFirstLayoutDocument();
	document.levels[0]!.id = 'floor-ground';
	document.levels[0]!.name = 'Ground Floor';
	document.levels[0]!.elevation = 0;
	for (const roomSpec of rooms) appendRoom(document, roomSpec);
	return document;
}

function appendRoom(document: LayoutDocumentFields, roomSpec: G1RoomSpec): void {
	const junctionIdByPoint = new Map<string, string>();
	const junctionFor = (point: LayoutVec2): string => {
		const key = `${point[0]},${point[1]}`;
		const existing = junctionIdByPoint.get(key);
		if (existing) return existing;
		const id = `${roomSpec.id}:j${junctionIdByPoint.size}`;
		junctionIdByPoint.set(key, id);
		document.junctions.push({ id, point: [point[0], point[1]] });
		return id;
	};

	const wallIds: string[] = [];
	roomSpec.edges.forEach((_edge, index) => {
		wallIds.push(`${roomSpec.id}:wall:${index}`);
	});
	roomSpec.edges.forEach((edge, index) => {
		document.walls.push({
			id: wallIds[index]!,
			levelId: document.levels[0]!.id,
			startJunctionId: junctionFor(edge.start),
			endJunctionId: junctionFor(edge.end),
			thickness: roomSpec.wallThickness ?? DEFAULT_WALL_THICKNESS,
			height: roomSpec.wallHeight ?? DEFAULT_WALL_HEIGHT,
			top: { kind: 'level' },
			centerline: edge.knot ? g1CurvedCenterline(edge.start, edge.end, edge.knot, wallIds[index]!) : { kind: 'line' }
		});
	});

	document.rooms.push({
		id: roomSpec.id,
		name: roomSpec.name,
		boundary: wallIds.map((wallId) => ({ wallId, direction: 'forward' as const })),
		virtualEdges: [],
		overhead: 'closed',
	});

	for (const opening of roomSpec.openings) {
		const { wallIndex, ...rest } = opening;
		document.openings.push({ ...rest, wallId: wallIds[wallIndex]! });
	}
}

function g1CurvedCenterline(
	start: LayoutVec2,
	end: LayoutVec2,
	knot: LayoutVec2,
	wallId: string
): LayoutWallCenterline {
	return wallCubicChain([{ id: `${wallId}:knot:0`, point: [knot[0], knot[1]] }], deriveChainSpans([start, knot, end]));
}

/** Closed polygon Room: one line Wall per edge, all forward from `points`. */
export function g1RoomPolygon(
	id: string,
	points: readonly LayoutVec2[],
	overrides: Partial<Omit<G1RoomSpec, 'id' | 'edges'>> = {}
): G1RoomSpec {
	return {
		id,
		name: overrides.name ?? id,
		edges: points.map((start, index) => ({ start, end: points[(index + 1) % points.length]! })),
		openings: overrides.openings ?? [],
		...(overrides.wallThickness === undefined ? {} : { wallThickness: overrides.wallThickness }),
		...(overrides.wallHeight === undefined ? {} : { wallHeight: overrides.wallHeight }),
		...(overrides.floorThickness === undefined ? {} : { floorThickness: overrides.floorThickness }),
		...(overrides.ceilingThickness === undefined ? {} : { ceilingThickness: overrides.ceilingThickness })
	};
}

export function g1RectangleRoom(
	id: string,
	x: number,
	z: number,
	width: number,
	depth: number,
	openings: readonly G1OpeningSpec[] = []
): G1RoomSpec {
	return g1RoomPolygon(
		id,
		[
			[x, z],
			[x + width, z],
			[x + width, z + depth],
			[x, z + depth]
		],
		{ openings }
	);
}

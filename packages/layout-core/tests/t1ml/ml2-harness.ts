/**
 * T1 multilevel reconciliation harness, round 2. DISPOSABLE, never production.
 *
 * Simulated, and labelled as such in every test that uses it:
 * - encoding v2: `levelId` stored on Walls (the Wall's base reference), Regions and
 *   Objects; Junctions derive their Level from incident Walls;
 * - borrowed boundaries: read-only proxy Walls injected into a Level projection;
 * - the planar material kernel: convex pieces, exact-sign half-plane clipping,
 *   logical edge provenance;
 * - the exposed-surface stage: carrier material, membrane precedence and semantic
 *   partition;
 * - the support-qualified carry planner.
 * Everything else (planners, compiler, junction solver, support queries, Section,
 * Plan) is the real layout-core code at the branch base.
 */
import { orient2d as rawOrient2d } from 'robust-predicates';

/** robust-predicates returns a negative value for counter-clockwise; flip it so left of a→b is positive. */
const orient2d = (ax: number, az: number, bx: number, bz: number, px: number, pz: number) => -rawOrient2d(ax, az, bx, bz, px, pz);
import {
	compileWallFirstLayoutGeometryFresh,
	type CompiledLayoutGeometry,
	type CompiledLayoutGeometryResult,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	type LayoutDocumentWallFirst,
	type LayoutJunction,
	type LayoutRegion,
	type LayoutWall,
	type LayoutWallFirstRoom,
	type LayoutWallOpening,
} from '@portfolio/layout-core/wall';
import { convexPiecesOf } from '../../src/room/region/form-partition';
import { mergeCompiled } from './ml-harness';

// ---------------------------------------------------------------------------
// Encoding v2: Wall-owned level (base reference), Junctions derive.
// ---------------------------------------------------------------------------

export type Ml2Level = { id: string; name: string; elevation: number };
export type Ml2Wall = LayoutWall & { levelId: string };
export type Ml2Region = LayoutRegion & { levelId: string };
export type Ml2Document = {
	levels: Ml2Level[];
	junctions: LayoutJunction[];
	walls: Ml2Wall[];
	rooms: LayoutWallFirstRoom[];
	openings: LayoutWallOpening[];
	regions: Ml2Region[];
};
export type Issue = { code: string; id: string; detail?: string };

export function levelIndex2(doc: Ml2Document) {
	const issues: Issue[] = [];
	const levels = new Set(doc.levels.map((level) => level.id));
	const wallLevel = new Map<string, string>();
	const junctionLevels = new Map<string, Set<string>>();
	for (const wall of doc.walls) {
		if (!levels.has(wall.levelId)) issues.push({ code: 'missing_reference', id: wall.id });
		wallLevel.set(wall.id, wall.levelId);
		for (const junctionId of [wall.startJunctionId, wall.endJunctionId]) {
			const set = junctionLevels.get(junctionId) ?? new Set<string>();
			set.add(wall.levelId);
			junctionLevels.set(junctionId, set);
		}
	}
	const junctionLevel = new Map<string, string>();
	for (const [junctionId, set] of junctionLevels) {
		if (set.size > 1) issues.push({ code: 'junction_spans_levels', id: junctionId, detail: [...set].sort().join(',') });
		else junctionLevel.set(junctionId, [...set][0]!);
	}
	const roomLevel = new Map<string, string>();
	for (const room of doc.rooms) {
		const found = new Set(room.boundary.map((ref) => wallLevel.get(ref.wallId)));
		if (found.size !== 1 || found.has(undefined)) {
			issues.push({ code: 'space_spans_levels', id: room.id });
			continue;
		}
		const level = [...found][0]!;
		roomLevel.set(room.id, level);
		// Junctions referenced only by virtual edges derive from their Space.
		for (const edge of room.virtualEdges)
			for (const junctionId of [edge.startJunctionId, edge.endJunctionId])
				if (!junctionLevel.has(junctionId)) junctionLevel.set(junctionId, level);
	}
	const openingLevel = new Map<string, string>();
	for (const opening of doc.openings) {
		const level = wallLevel.get(opening.wallId);
		if (level !== undefined) openingLevel.set(opening.id, level);
	}
	return { wallLevel, junctionLevel, roomLevel, openingLevel, issues };
}

const datum2 = (doc: Ml2Document, levelId: string) => doc.levels.find((level) => level.id === levelId)!.elevation;

export function project2(doc: Ml2Document, levelId: string): LayoutDocumentWallFirst {
	const level = doc.levels.find((entry) => entry.id === levelId)!;
	const index = levelIndex2(doc);
	if (index.issues.length) throw new Error(JSON.stringify(index.issues));
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		floor: { id: level.id, name: level.name, elevation: level.elevation },
		junctions: doc.junctions.filter((junction) => index.junctionLevel.get(junction.id) === levelId),
		walls: doc.walls.filter((wall) => wall.levelId === levelId).map(({ levelId: _l, ...wall }) => wall),
		rooms: doc.rooms.filter((room) => index.roomLevel.get(room.id) === levelId),
		openings: doc.openings.filter((opening) => index.openingLevel.get(opening.id) === levelId),
		objects: [],
		regions: doc.regions.filter((region) => region.levelId === levelId).map(({ levelId: _l, ...region }) => region),
	};
}

/** Replace one Level's records; other Levels keep object identity. */
export function splice2(doc: Ml2Document, levelId: string, view: LayoutDocumentWallFirst): Ml2Document {
	const index = levelIndex2(doc);
	const oldWalls = new Map(doc.walls.map((wall) => [wall.id, wall]));
	const tagWall = (wall: LayoutWall): Ml2Wall => {
		const old = oldWalls.get(wall.id);
		if (old && old.levelId === levelId) {
			const { levelId: _l, ...rest } = old;
			if (JSON.stringify(rest) === JSON.stringify(wall)) return old;
		}
		return { ...wall, levelId };
	};
	const oldRegions = new Map(doc.regions.map((region) => [region.id, region]));
	const tagRegion = (region: LayoutRegion): Ml2Region => {
		const old = oldRegions.get(region.id);
		if (old && old.levelId === levelId) {
			const { levelId: _l, ...rest } = old;
			if (JSON.stringify(rest) === JSON.stringify(region)) return old;
		}
		return { ...region, levelId };
	};
	const keep = <T extends { id: string }>(values: readonly T[], belongs: (value: T) => boolean) =>
		values.filter((value) => !belongs(value));
	return {
		levels: doc.levels.map((level) =>
			level.id === levelId && level.elevation !== view.floor.elevation
				? { ...level, elevation: view.floor.elevation }
				: level,
		),
		junctions: [...keep(doc.junctions, (j) => index.junctionLevel.get(j.id) === levelId), ...view.junctions],
		walls: [...keep(doc.walls, (w) => w.levelId === levelId), ...view.walls.map(tagWall)],
		rooms: [...keep(doc.rooms, (r) => index.roomLevel.get(r.id) === levelId), ...view.rooms],
		openings: [...keep(doc.openings, (o) => index.openingLevel.get(o.id) === levelId), ...view.openings],
		regions: [...keep(doc.regions, (r) => r.levelId === levelId), ...view.regions.map(tagRegion)],
	};
}

export function compile2(doc: Ml2Document): CompiledLayoutGeometryResult {
	return mergeCompiled(doc.levels.map((level) => compileWallFirstLayoutGeometryFresh(project2(doc, level.id))));
}

export function compileLevel2(doc: Ml2Document, levelId: string): CompiledLayoutGeometryResult {
	return compileWallFirstLayoutGeometryFresh(project2(doc, levelId));
}

/** Rectangle parts with a chosen Level, Wall-owned. */
export function rect2(prefix: string, levelId: string, corners: readonly LayoutVec2[], height = 3, thickness = 0.2) {
	const junctions = corners.map((point, index) => ({ id: `${prefix}-j${index}`, point: [...point] as LayoutVec2 }));
	const walls: Ml2Wall[] = corners.map((_, index) => ({
		id: `${prefix}-w${index}`,
		levelId,
		startJunctionId: `${prefix}-j${index}`,
		endJunctionId: `${prefix}-j${(index + 1) % corners.length}`,
		thickness,
		height,
		top: { kind: 'level' } as const,
		centerline: { kind: 'line' } as const,
	}));
	const room: LayoutWallFirstRoom = {
		id: `${prefix}-room`,
		name: `${prefix} room`,
		boundary: walls.map((wall) => ({ wallId: wall.id, direction: 'forward' as const })),
		virtualEdges: [],
		overhead: 'closed',
	};
	return { junctions, walls, room };
}

// ---------------------------------------------------------------------------
// Borrowed boundaries (simulated extension): proxies of lower-Level Walls that
// rise through a Level are injected into that Level's projection as read-only
// records. They are never spliced back and their compiled output is discarded.
// ---------------------------------------------------------------------------

export const PROXY = 'proxy:';

export function withBorrowedBoundaries(
	doc: Ml2Document,
	levelId: string,
	splits: readonly { wallId: string; at: LayoutVec2; junctionId: string }[] = [],
): LayoutDocumentWallFirst {
	const view = project2(doc, levelId);
	const datum = datum2(doc, levelId);
	const byId = new Map(doc.junctions.map((junction) => [junction.id, junction]));
	const junctions: LayoutJunction[] = [];
	const walls: LayoutWall[] = [];
	const seen = new Set<string>();
	const proxyJunction = (id: string) => {
		const key = `${PROXY}${id}`;
		if (!seen.has(key)) {
			seen.add(key);
			junctions.push({ id: key, point: [...byId.get(id)!.point] as LayoutVec2 });
		}
		return key;
	};
	for (const wall of doc.walls) {
		const base = datum2(doc, wall.levelId);
		if (wall.levelId === levelId || base >= datum) continue;
		const top = base + wall.height;
		if (top <= datum + 1e-6) continue;
		const cuts = splits.filter((split) => split.wallId === wall.id);
		const chain = [proxyJunction(wall.startJunctionId)];
		const start = byId.get(wall.startJunctionId)!.point;
		cuts
			.slice()
			.sort((a, b) => Math.hypot(a.at[0] - start[0], a.at[1] - start[1]) - Math.hypot(b.at[0] - start[0], b.at[1] - start[1]))
			.forEach((cut) => {
				junctions.push({ id: cut.junctionId, point: [...cut.at] as LayoutVec2 });
				chain.push(cut.junctionId);
			});
		chain.push(proxyJunction(wall.endJunctionId));
		for (let i = 0; i + 1 < chain.length; i++)
			walls.push({
				...(({ levelId: _l, ...rest }) => rest)(wall),
				id: `${PROXY}${wall.id}:${i}`,
				startJunctionId: chain[i]!,
				endJunctionId: chain[i + 1]!,
				height: top - datum,
			});
	}
	return { ...view, junctions: [...view.junctions, ...junctions], walls: [...view.walls, ...walls] };
}

// ---------------------------------------------------------------------------
// Planar material kernel (simulated): convex pieces, exact-sign half-plane
// clipping with robust-predicates, logical edge provenance per piece edge.
// ---------------------------------------------------------------------------

export type P = readonly [number, number];
/** `c:<carrier>:<edge>` carrier boundary, `v:<void>:<edge>` reveal, `i` internal. */
export type Tag = string;
export type Piece = { ring: P[]; tags: Tag[] };

export const ringArea = (ring: readonly P[]) => {
	let twice = 0;
	for (let i = 0; i < ring.length; i++) {
		const [x, z] = ring[i]!;
		const [nx, nz] = ring[(i + 1) % ring.length]!;
		twice += x * nz - nx * z;
	}
	return twice / 2;
};
export const piecesArea = (pieces: readonly Piece[]) => pieces.reduce((sum, piece) => sum + ringArea(piece.ring), 0);
const AREA_FLOOR = 1e-12; // below LAYOUT_GEOMETRY_EPSILON squared: no admissible feature is this small

/** Triangulate a simple CCW ring into convex pieces; original edges keep `tagOf(i)`. */
export function piecesOf(ring: readonly P[], tagOf: (edge: number) => Tag): Piece[] {
	const built = convexPiecesOf(ring as LayoutVec2[]);
	if (built === null) throw new Error('ring could not be partitioned');
	const indexOf = new Map<P, number>();
	built.ring.forEach((point, index) => indexOf.set(point as P, index));
	const n = built.ring.length;
	// Map cleaned-ring edges back to the authored ring edge they lie on.
	const authoredEdge = (a: P, b: P): number => {
		for (let i = 0; i < ring.length; i++) {
			const p = ring[i]!;
			const q = ring[(i + 1) % ring.length]!;
			if (orient2d(p[0], p[1], q[0], q[1], a[0], a[1]) === 0 && orient2d(p[0], p[1], q[0], q[1], b[0], b[1]) === 0) return i;
		}
		return -1;
	};
	return built.pieces.map((keys) => {
		const points = keys.map((key) => built.field.point.get(key)! as P);
		const tags = points.map((point, k) => {
			const next = points[(k + 1) % points.length]!;
			const i = indexOf.get(point)!;
			const j = indexOf.get(next)!;
			if ((i + 1) % n === j) return tagOf(authoredEdge(point, next));
			return 'i';
		});
		return { ring: points, tags };
	});
}

/** Keep the side of line a→b where `sign * orient >= 0`; new edge on the line gets `newTag`. */
export function clipHalf(piece: Piece, a: P, b: P, sign: 1 | -1, newTag: Tag): Piece | null {
	const { ring, tags } = piece;
	const d = ring.map((p) => sign * orient2d(a[0], a[1], b[0], b[1], p[0], p[1]));
	if (d.every((value) => value >= 0)) return piece;
	if (d.every((value) => value <= 0)) return null;
	const out: P[] = [];
	const outTags: Tag[] = [];
	for (let i = 0; i < ring.length; i++) {
		const j = (i + 1) % ring.length;
		const [pi, pj, di, dj] = [ring[i]!, ring[j]!, d[i]!, d[j]!];
		const cross = (): P => {
			const t = di / (di - dj);
			return [pi[0] + (pj[0] - pi[0]) * t, pi[1] + (pj[1] - pi[1]) * t];
		};
		if (di >= 0) {
			out.push(pi);
			outTags.push(dj < 0 ? (di === 0 ? newTag : tags[i]!) : tags[i]!);
			if (di > 0 && dj < 0) {
				out.push(cross());
				outTags.push(newTag);
			}
		} else if (dj > 0) {
			out.push(cross());
			outTags.push(tags[i]!);
		}
	}
	// Drop repeated points.
	const ringOut: P[] = [];
	const tagOut: Tag[] = [];
	for (let i = 0; i < out.length; i++) {
		const next = out[(i + 1) % out.length]!;
		if (out[i]![0] === next[0] && out[i]![1] === next[1]) continue;
		ringOut.push(out[i]!);
		tagOut.push(outTags[i]!);
	}
	if (ringOut.length < 3 || ringArea(ringOut) <= AREA_FLOOR) return null;
	return { ring: ringOut, tags: tagOut };
}

const boxOf = (ring: readonly P[]) => {
	let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
	for (const [x, z] of ring) [x0, z0, x1, z1] = [Math.min(x0, x), Math.min(z0, z), Math.max(x1, x), Math.max(z1, z)];
	return { x0, z0, x1, z1 };
};
const boxesOverlap = (a: readonly P[], b: readonly P[]) => {
	const p = boxOf(a);
	const q = boxOf(b);
	return p.x0 < q.x1 && q.x0 < p.x1 && p.z0 < q.z1 && q.z0 < p.z1;
};

/** Split edges on line a→b tagged `placeholder` into the reveal (inside segment) and internal parts. */
function splitOnSegment(piece: Piece, a: P, b: P, placeholder: Tag, revealTag: Tag): Piece {
	const ring: P[] = [];
	const tags: Tag[] = [];
	const dx = b[0] - a[0];
	const dz = b[1] - a[1];
	const len2 = dx * dx + dz * dz;
	const s = (p: P) => ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2;
	for (let i = 0; i < piece.ring.length; i++) {
		const p = piece.ring[i]!;
		const q = piece.ring[(i + 1) % piece.ring.length]!;
		ring.push(p);
		if (piece.tags[i] !== placeholder) {
			tags.push(piece.tags[i]!);
			continue;
		}
		const [sp, sq] = [s(p), s(q)];
		const cuts = [0, 1].filter((value) => value > Math.min(sp, sq) && value < Math.max(sp, sq));
		cuts.sort((u, v) => (sp < sq ? u - v : v - u));
		let from = sp;
		for (const cut of cuts) {
			const mid = (from + cut) / 2;
			tags.push(mid > 0 && mid < 1 ? revealTag : 'i');
			ring.push(cut === 0 ? a : b);
			from = cut;
		}
		const mid = (from + sq) / 2;
		tags.push(mid > 0 && mid < 1 ? revealTag : 'i');
	}
	return { ring, tags };
}

/** Subtract one convex CCW ring from every piece; reveals carry `v:<id>:<edgeId>`. */
export function subtractConvex(pieces: readonly Piece[], voidRing: readonly P[], voidId: string, edgeIds: readonly string[]): Piece[] {
	const out: Piece[] = [];
	for (const piece of pieces) {
		if (!boxesOverlap(piece.ring, voidRing)) {
			out.push(piece);
			continue;
		}
		let rest: Piece | null = piece;
		for (let k = 0; k < voidRing.length && rest; k++) {
			const a = voidRing[k]!;
			const b = voidRing[(k + 1) % voidRing.length]!;
			const placeholder = `edge:${k}`;
			const outside = clipHalf(rest, a, b, -1, placeholder);
			if (outside) out.push(splitOnSegment(outside, a, b, placeholder, `v:${voidId}:${edgeIds[k]}`));
			rest = clipHalf(rest, a, b, 1, 'i');
		}
	}
	return out;
}

/** Subtract a simple (possibly concave) ring, triangle by triangle. */
export function subtractRing(pieces: readonly Piece[], ring: readonly P[], id: string, edgeIdOf: (edge: number) => string): Piece[] {
	let out: Piece[] = [...pieces];
	for (const tri of piecesOf(ring, (edge) => (edge < 0 ? 'i' : edgeIdOf(edge)))) {
		const ids = tri.tags.map((tag) => tag);
		out = subtractConvex(out, tri.ring, id, ids).map((piece) => ({
			...piece,
			tags: piece.tags.map((tag) => (tag === `v:${id}:i` ? 'i' : tag)),
		}));
	}
	return out;
}

/** Intersect pieces with a simple ring (partition); new seams are internal. */
export function intersectRing(pieces: readonly Piece[], ring: readonly P[]): Piece[] {
	const out: Piece[] = [];
	for (const tri of piecesOf(ring, () => 'i')) {
		for (const piece of pieces) {
			if (!boxesOverlap(piece.ring, tri.ring)) continue;
			let rest: Piece | null = piece;
			for (let k = 0; k < tri.ring.length && rest; k++)
				rest = clipHalf(rest, tri.ring[k]!, tri.ring[(k + 1) % tri.ring.length]!, 1, 'i');
			if (rest) out.push(rest);
		}
	}
	return out;
}

/** Point membership with the support query's own kind of boundary tolerance (1 nm here). */
export const containsPoint = (pieces: readonly Piece[], p: P, tolerance = 1e-9) =>
	pieces.some((piece) =>
		piece.ring.every((a, i) => {
			const b = piece.ring[(i + 1) % piece.ring.length]!;
			const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
			return orient2d(a[0], a[1], b[0], b[1], p[0], p[1]) / length >= -tolerance;
		}),
	);

/** Logical edge ids on exposed edges, sorted and unique. */
export const exposedTags = (pieces: readonly Piece[]) =>
	[...new Set(pieces.flatMap((piece) => piece.tags.filter((tag) => tag !== 'i')))].sort();

/** Exposed boundary length per logical tag. */
export function exposedLength(pieces: readonly Piece[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const piece of pieces)
		piece.ring.forEach((p, i) => {
			const tag = piece.tags[i]!;
			if (tag === 'i') return;
			const q = piece.ring[(i + 1) % piece.ring.length]!;
			out[tag] = (out[tag] ?? 0) + Math.hypot(q[0] - p[0], q[1] - p[1]);
		});
	return out;
}

export const rectRing = (x0: number, z0: number, x1: number, z1: number): P[] => [
	[x0, z0],
	[x1, z0],
	[x1, z1],
	[x0, z1],
];

/** A CCW circle as chords; every chord carries one logical edge id. */
export const circleRing = (cx: number, cz: number, r: number, chordTolerance: number): P[] => {
	const n = Math.max(8, Math.ceil(Math.PI / Math.acos(1 - chordTolerance / r)));
	return Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cz + r * Math.sin((2 * Math.PI * i) / n)] as P);
};

// ---------------------------------------------------------------------------
// Exposed-surface stage (simulated): carriers, voids, membranes.
// ---------------------------------------------------------------------------

export type CarrierFacts = { id: string; levelId: string; role: 'floor' | 'overhead'; footprint: P[]; bottomY: number; topY: number };
export type RoomFacts = { id: string; levelId: string; floorY: number; ceilY: number; closed: boolean; outline: P[] };
export type VoidFacts = { id: string; ring: P[]; edgeIds: string[]; cuts: string[]; membraneSpan: [number, number] };
export type Surface = { ref: string; y: number; facing: 'up' | 'down'; pieces: Piece[]; owner: string };

export const EPS_Y = 1e-6;
const straddles = (carrier: CarrierFacts, y: number) => carrier.bottomY - EPS_Y <= y && y <= carrier.topY + EPS_Y;
const voidCutsMembrane = (v: VoidFacts, y: number) => v.membraneSpan[0] + EPS_Y < y && y < v.membraneSpan[1] - EPS_Y;

export function carriersOf(compiled: CompiledLayoutGeometry): CarrierFacts[] {
	return compiled.regions.map((region) => ({
		id: region.regionId,
		levelId: (region as { floorId?: string }).floorId ?? compiled.floors.find((floor) => floor.bounds3)?.floorId ?? '',
		role: region.role,
		footprint: region.footprint.map(([x, z]) => [x, z] as P),
		bottomY: region.bottomY,
		topY: region.topY,
	}));
}

export function roomsOf(compiled: CompiledLayoutGeometry): RoomFacts[] {
	const floorOf = new Map<string, string>();
	for (const floor of compiled.floors) for (const roomId of floor.roomIds) floorOf.set(roomId, floor.floorId);
	return compiled.rooms.map((room) => {
		const outline = room.floorPolygon.map(([x, z]) => [x, z] as P);
		return {
			id: room.roomId,
			levelId: floorOf.get(room.roomId) ?? '',
			floorY: room.floorElevation,
			ceilY: room.ceilingElevation,
			closed: room.overhead === 'closed',
			outline: ringArea(outline) < 0 ? outline.reverse() : outline,
		};
	});
}

export function exposedSurfaces(input: { rooms: RoomFacts[]; carriers: CarrierFacts[]; voids: VoidFacts[] }) {
	const { rooms, carriers } = input;
	// Canonical order: the result never depends on the order voids were authored or listed.
	const voids = [...input.voids].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	const material = new Map<string, Piece[]>();
	for (const carrier of carriers) {
		let pieces = piecesOf(carrier.footprint, (edge) => `c:${carrier.id}:${edge}`);
		for (const v of voids)
			if (v.cuts.includes(carrier.id)) pieces = subtractRing(pieces, v.ring, v.id, (edge) => v.edgeIds[edge]!);
		material.set(carrier.id, pieces);
	}
	const surfaces: Surface[] = [];
	const membrane = (room: RoomFacts, y: number, kind: 'floor' | 'lid') => {
		let pieces = piecesOf(room.outline, () => `m:${room.id}`);
		for (const carrier of carriers)
			if (straddles(carrier, y)) pieces = subtractRing(pieces, carrier.footprint, carrier.id, () => 'i').map(internalise);
		for (const v of voids) if (voidCutsMembrane(v, y)) pieces = subtractRing(pieces, v.ring, v.id, (edge) => v.edgeIds[edge]!);
		return pieces;
	};
	const internalise = (piece: Piece): Piece => ({ ...piece, tags: piece.tags.map((tag) => (tag.endsWith(':i') ? 'i' : tag)) });
	const lids = new Map<string, Piece[]>();
	for (const room of rooms) {
		const floor = membrane(room, room.floorY, 'floor');
		if (floor.length) surfaces.push({ ref: `room-floor:${room.id}`, y: room.floorY, facing: 'up', pieces: floor, owner: room.id });
		if (room.closed) {
			const lid = membrane(room, room.ceilY, 'lid');
			lids.set(room.id, lid);
			if (lid.length) surfaces.push({ ref: `room-lid:${room.id}`, y: room.ceilY, facing: 'down', pieces: lid, owner: room.id });
		}
	}
	// Soffit of a floor membrane, unless a coincident closed lid below claims it.
	for (const room of rooms) {
		const floor = surfaces.find((s) => s.ref === `room-floor:${room.id}`);
		if (!floor) continue;
		let pieces = floor.pieces;
		for (const below of rooms)
			if (below.id !== room.id && below.closed && Math.abs(below.ceilY - room.floorY) <= EPS_Y)
				for (const lidPiece of lids.get(below.id) ?? []) pieces = subtractConvex(pieces, lidPiece.ring, below.id, lidPiece.ring.map(() => 'i')).map(internalise);
		if (pieces.length && rooms.some((r) => r.floorY < room.floorY - EPS_Y))
			surfaces.push({ ref: `soffit:${room.id}`, y: room.floorY, facing: 'down', pieces, owner: room.id });
	}
	for (const carrier of carriers) {
		const mat = material.get(carrier.id)!;
		// Top: partition by co-datum Room floors.
		let rest = mat;
		for (const room of rooms) {
			if (Math.abs(room.floorY - carrier.topY) > EPS_Y) continue;
			const inside = intersectRing(rest, room.outline);
			if (!inside.length) continue;
			surfaces.push({ ref: `room-floor:${room.id}`, y: carrier.topY, facing: 'up', pieces: inside, owner: carrier.id });
			rest = subtractRing(rest, room.outline, room.id, () => 'i').map(internalise);
		}
		if (carrier.role === 'floor' && rest.length) surfaces.push({ ref: `region-top:${carrier.id}`, y: carrier.topY, facing: 'up', pieces: rest, owner: carrier.id });
		// Underside: partition by closed Rooms whose lid elevation the carrier straddles.
		let under = mat;
		for (const room of rooms) {
			if (!room.closed || !straddles(carrier, room.ceilY)) continue;
			const inside = intersectRing(under, room.outline);
			if (!inside.length) continue;
			surfaces.push({ ref: `room-lid:${room.id}`, y: carrier.bottomY, facing: 'down', pieces: inside, owner: carrier.id });
			under = subtractRing(under, room.outline, room.id, () => 'i').map(internalise);
		}
		if (under.length) surfaces.push({ ref: `region-underside:${carrier.id}`, y: carrier.bottomY, facing: 'down', pieces: under, owner: carrier.id });
	}
	return { material, surfaces };
}

export function floorSupportsAt(surfaces: readonly Surface[], p: P): { y: number; refs: string[] }[] {
	const hits = surfaces.filter((s) => s.facing === 'up' && containsPoint(s.pieces, p));
	const byY = new Map<number, string[]>();
	for (const hit of hits) {
		const key = [...byY.keys()].find((y) => Math.abs(y - hit.y) <= 1e-6) ?? hit.y;
		byY.set(key, [...(byY.get(key) ?? []), hit.ref]);
	}
	return [...byY.entries()].sort((a, b) => a[0] - b[0]).map(([y, refs]) => ({ y, refs: refs.sort() }));
}

export function overheadAt(surfaces: readonly Surface[], p: P, aboveY: number): { y: number; ref: string } | null {
	const hits = surfaces
		.filter((s) => s.facing === 'down' && s.y > aboveY + 1e-9 && containsPoint(s.pieces, p))
		.sort((a, b) => a.y - b.y || (a.ref < b.ref ? -1 : 1));
	return hits.length ? { y: hits[0]!.y, ref: hits[0]!.ref } : null;
}

// ---------------------------------------------------------------------------
// Support-qualified carry (simulated planner over real-compile surfaces).
// ---------------------------------------------------------------------------

export type CarryRoot2 = {
	id: string;
	/** Analytic primitives carry an exact footprint; a model's is its conservative AABB. */
	contact: 'exact' | 'conservative' | 'unknown' | 'free';
	/** World Y of the contact plane; null when the contact is unknown or free. */
	base: number | null;
	top: number;
	footprint: P[];
	/** What the root offers to roots above it; exact for primitives, conservative for models. */
	topFootprint: P[];
	cluster?: string;
	/** A mounted root names its host: a Wall side, or 'overhead' for a fixture under a soffit. */
	host?: { kind: 'wall'; wallId: string } | { kind: 'overhead' };
};
export type CarryStay = { id: string; reason: string };
export type CarryPlan = { carry: string[]; stay: CarryStay[]; warnings: { id: string; code: string }[] };

const intersectionArea = (pieces: readonly Piece[], ring: readonly P[]) => piecesArea(intersectRing(pieces, ring));
const asPieces = (ring: readonly P[]): Piece[] => piecesOf(ring, () => 'i');
const TOL = 0.005; // FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters order of magnitude
const CONTACT_AREA = 1e-9;

export function planCarry(input: {
	surfaces: readonly Surface[];
	movingOwner: (owner: string) => boolean;
	movingWall: (wallId: string) => boolean;
	roots: readonly CarryRoot2[];
	/** World bands of moved carriers after the edit, for consequence warnings. */
	movedCarriers?: readonly { footprint: P[]; bottomY: number; topY: number }[];
}): CarryPlan {
	const { surfaces, roots } = input;
	type Support = { kind: 'layout'; moving: boolean } | { kind: 'root'; id: string };
	const supports = new Map<string, Support[]>();
	for (const root of roots) {
		const list: Support[] = [];
		if (root.host?.kind === 'wall') list.push({ kind: 'layout', moving: input.movingWall(root.host.wallId) });
		else if (root.host?.kind === 'overhead') {
			for (const s of surfaces)
				if (s.facing === 'down' && Math.abs(s.y - root.top) <= TOL && intersectionArea(s.pieces, root.footprint) > CONTACT_AREA)
					list.push({ kind: 'layout', moving: input.movingOwner(s.owner) });
		} else if (root.base !== null) {
			for (const s of surfaces)
				if (s.facing === 'up' && Math.abs(s.y - root.base) <= TOL && intersectionArea(s.pieces, root.footprint) > CONTACT_AREA)
					list.push({ kind: 'layout', moving: input.movingOwner(s.owner) });
			for (const other of roots)
				if (other !== root && other.contact !== 'free' && Math.abs(other.top - root.base) <= TOL && intersectionArea(asPieces(other.topFootprint), root.footprint) > CONTACT_AREA)
					list.push({ kind: 'root', id: other.id });
		}
		supports.set(root.id, list);
	}
	const demotedClusters = new Set<string>();
	let carried = new Set<string>();
	for (;;) {
		// Least fixpoint: a root carries only when every qualified support moves or is carried.
		carried = new Set<string>();
		let changed = true;
		while (changed) {
			changed = false;
			for (const root of roots) {
				if (carried.has(root.id) || root.contact === 'unknown' || root.contact === 'free') continue;
				if (root.cluster && demotedClusters.has(root.cluster)) continue;
				const list = supports.get(root.id)!;
				if (!list.length) continue;
				if (list.every((s) => (s.kind === 'layout' ? s.moving : carried.has(s.id)))) {
					carried.add(root.id);
					changed = true;
				}
			}
		}
		// A group moves whole or not at all.
		let demoted = false;
		for (const root of roots)
			if (root.cluster && !demotedClusters.has(root.cluster) && root.contact !== 'free' && !carried.has(root.id)) {
				demotedClusters.add(root.cluster);
				demoted = true;
			}
		if (!demoted) break;
	}
	for (const root of roots) if (root.contact === 'free' && root.cluster && !demotedClusters.has(root.cluster) && roots.some((r) => r.cluster === root.cluster && carried.has(r.id))) carried.add(root.id);
	const stay: CarryStay[] = [];
	const warnings: { id: string; code: string }[] = [];
	for (const root of roots) {
		if (carried.has(root.id)) continue;
		const list = supports.get(root.id)!;
		let reason: string;
		const layoutMoving = list.some((s) => s.kind === 'layout' && s.moving);
		const layoutStill = list.some((s) => s.kind === 'layout' && !s.moving);
		const rootSupports = list.filter((s): s is { kind: 'root'; id: string } => s.kind === 'root');
		const cyclic = rootSupports.length === list.length && rootSupports.some((s) => supports.get(s.id)!.some((t) => t.kind === 'root' && t.id === root.id));
		const ownSupportsMove = list.every((s) => (s.kind === 'layout' ? s.moving : carried.has(s.id) || roots.find((r) => r.id === s.id)?.cluster === root.cluster));
		if (root.contact === 'free') reason = 'keeps-position';
		else if (root.contact === 'unknown') reason = 'unknown-contact';
		else if (!list.length) reason = 'not-resting';
		else if (layoutStill && (layoutMoving || rootSupports.length)) reason = 'mixed-support';
		else if (cyclic) reason = 'unresolved-support';
		else if (root.cluster && demotedClusters.has(root.cluster) && ownSupportsMove) reason = 'group-member-stays';
		else if (rootSupports.some((s) => !carried.has(s.id))) reason = 'rests-on-content-that-stays';
		else reason = 'rests-on-stationary';
		stay.push({ id: root.id, reason });
		if (reason === 'mixed-support') warnings.push({ id: root.id, code: 'loses-part-of-support' });
		if (root.base !== null)
			for (const moved of input.movedCarriers ?? [])
				if (moved.bottomY < root.top - TOL && root.base < moved.topY - TOL && intersectionArea(asPieces(moved.footprint), root.footprint) > CONTACT_AREA)
					warnings.push({ id: root.id, code: 'intersects-moved-architecture' });
	}
	return { carry: roots.filter((root) => carried.has(root.id)).map((root) => root.id), stay, warnings };
}

export const boxFootprint = (cx: number, cz: number, w: number, d: number, yaw = 0): P[] => {
	const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
	return ([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]] as const).map(([u, v]) => [cx + u * c - v * s, cz + u * s + v * c] as P);
};
/** Circumscribed polygon: a conservative footprint of a disk. */
export const diskFootprint = (cx: number, cz: number, r: number, n = 32): P[] =>
	Array.from({ length: n }, (_, i) => {
		const R = r / Math.cos(Math.PI / n);
		const a = (2 * Math.PI * (i + 0.5)) / n;
		return [cx + R * Math.cos(a), cz + R * Math.sin(a)] as P;
	});

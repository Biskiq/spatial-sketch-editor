import type { Vec3 } from '../kernel/types';
import { firstLevel, projectLevel } from '../level/projection';
import { isCanonicalWallSampling, type WallSamplingDerivation } from '../wall/centerline';
import type { LayoutDocument, LayoutDocumentWallFirst, LayoutLevelProjection } from '../wall/types';
import { cacheKeyOf } from './keys';
import { aabbRecord } from './query-records';
import type { LayoutCompileReuse, LayoutCompileStats } from './reuse';
import { createLayoutCompileSession, type LayoutCompileSession } from './session';
import type {
	CompiledFloor,
	CompiledJunction,
	CompiledLayoutGeometry,
	CompiledLayoutGeometryResult,
	CompiledLayoutObject,
	CompiledPhysicalWall,
	CompiledQueryAabb,
	CompiledQueryPoint,
	CompiledQueryPolygon,
	CompiledQuerySpan,
	CompiledRegion,
	CompiledRoom,
	LayoutBounds3,
	LayoutGeometryIssue,
} from './types';

/**
 * `layout-level-compile.ts` — the document compile: per-Level sessions, merged
 * geometry (ML2).
 *
 * One document has one compile per Level, each against **that Level's own
 * projection** and **that Level's own retained store**, and then one merge.
 * There is no second compiler and no second output shape:
 *
 * - a Level's compile is exactly the canonical compile of a one-Level
 *   document, so a projection compiles identically wherever it is compiled;
 * - a whole Level result is reused when its projection is the retained object,
 *   which is what makes a one-Wall edit on Ground leave Gallery's session
 *   untouched rather than re-entering it;
 * - the merge is concatenation in Level order with unioned bounds, so two
 *   Levels can never interleave their families (identity and datum stay with
 *   the records that own them).
 *
 * Per-Level stores are keyed by `levelId` and released when a Level leaves the
 * document, so the store is bounded by the document, not by its history. The
 * merge never mutates a Level's compiled records: it assembles new family
 * arrays over the records themselves, so a reused Level hands out the very
 * objects it handed out last time.
 *
 * `generationId` is the digest of the per-Level generations and, from ML4, the
 * physical surface stage's revision. A Level's generation is the digest of its
 * compiled output's own identities, so it is equal exactly when the output is
 * equal: a whole-reused Level keeps its generation, and a recompile that
 * rebuilds records with the same identities keeps it too.
 */

/** One Level's compile within a document compile. */
export type CompiledLayoutLevel = {
	readonly levelId: string;
	readonly projection: LayoutLevelProjection;
	readonly result: CompiledLayoutGeometryResult;
	/** Digest of this Level's compiled output; equal iff that output is equal. */
	readonly generation: string;
	/** This Level's whole result was reused: its projection was the retained object. */
	readonly wholeReused: boolean;
	/** The Level session's own counters, from its last real compile. */
	readonly stats: LayoutCompileStats;
};

/** A document compile's counters: the per-Level counters, plus the Level split. */
export type LayoutDocumentCompileStats = LayoutCompileStats & {
	readonly levels: number;
	/** Levels whose whole result was reused without entering their session. */
	readonly levelsReused: number;
};

export type CompiledLayoutDocument = {
	/** Families concatenated in Level order, bounds unioned. */
	readonly geometry: CompiledLayoutGeometry;
	/** Every Level's issues, in Level order (`levels[i].` prefixed when there are several). */
	readonly issues: readonly LayoutGeometryIssue[];
	readonly levels: readonly CompiledLayoutLevel[];
	/** Digest of the per-Level generations and the surface stage revision. */
	readonly generationId: string;
	readonly stats: LayoutDocumentCompileStats;
	/** Levels whose retained store was released because they left the document. */
	readonly releasedLevelIds: readonly string[];
};

export type LayoutDocumentCompileOptions = {
	/**
	 * The physical surface stage's revision (§5.2).
	 *
	 * ML4 owns the stage and supplies this; until then a compile has no stage,
	 * so the document generation is the per-Level generations alone.
	 */
	readonly stageRevision?: string;
};

export type LayoutDocumentCompileSession = {
	/** Compile every Level of `document` and merge the results. */
	compile(
		document: LayoutDocument,
		sampling?: WallSamplingDerivation,
		options?: LayoutDocumentCompileOptions,
	): CompiledLayoutDocument;
	/** One Level's retained store, for a caller that compiles that Level alone. */
	sessionForLevel(levelId: string): LayoutCompileSession | undefined;
	/** Counters from the most recent compile. */
	stats(): LayoutDocumentCompileStats;
	/** Seed every Level from a passive compile record of `document`, when one exists. */
	seedFromCompiled(document: LayoutDocument): boolean;
	/** Units the store currently holds, summed over Levels. */
	retained(): {
		levels: number;
		walls: number;
		junctions: number;
		rooms: number;
		objects: number;
	};
	/** Release one Level's store; the next compile of that Level is cold. */
	releaseLevel(levelId: string): boolean;
	/** Drop every Level's store: the next compile is cold. */
	reset(): void;
	/** Release every Level's store; further compiles are refused. */
	dispose(): void;
};

type RetainedLevel = {
	/** The projection object this Level last compiled: the whole-result key. */
	readonly projection: LayoutLevelProjection;
	/** The derivation that compile ran under: a reused unit must name it. */
	readonly sampling: WallSamplingDerivation | undefined;
	/** That compile's record; `wholeReused` is false because it compiled. */
	readonly level: CompiledLayoutLevel;
};

type MutableDocumentStats = {
	-readonly [K in keyof LayoutDocumentCompileStats]: LayoutDocumentCompileStats[K];
};

function emptyDocumentStats(): LayoutDocumentCompileStats {
	return {
		wallsEvaluated: 0,
		wallsReused: 0,
		openingsEvaluated: 0,
		openingsReused: 0,
		junctionsEvaluated: 0,
		junctionsReused: 0,
		roomsEvaluated: 0,
		roomsReused: 0,
		regionsEvaluated: 0,
		regionsReused: 0,
		objectsEvaluated: 0,
		objectsReused: 0,
		signatureVisits: 0,
		cold: true,
		entities: 0,
		levels: 0,
		levelsReused: 0,
	};
}

function mutableDocumentStats(): MutableDocumentStats {
	return { ...emptyDocumentStats() };
}

function sumDocumentStats(levels: readonly CompiledLayoutLevel[]): LayoutDocumentCompileStats {
	const stats = mutableDocumentStats();
	for (const level of levels) {
		const own = level.stats;
		stats.levels += 1;
		stats.entities += own.entities;
		stats.signatureVisits += own.signatureVisits;
		stats.cold = stats.cold && own.cold;
		if (level.wholeReused) {
			// A whole-reused Level was not evaluated: every unit it holds counts
			// as reused, exactly as its own session reported it last time.
			stats.levelsReused += 1;
			stats.wallsReused += own.wallsEvaluated + own.wallsReused;
			stats.openingsReused += own.openingsEvaluated + own.openingsReused;
			stats.junctionsReused += own.junctionsEvaluated + own.junctionsReused;
			stats.roomsReused += own.roomsEvaluated + own.roomsReused;
			stats.regionsReused += own.regionsEvaluated + own.regionsReused;
			stats.objectsReused += own.objectsEvaluated + own.objectsReused;
			continue;
		}
		stats.wallsEvaluated += own.wallsEvaluated;
		stats.wallsReused += own.wallsReused;
		stats.openingsEvaluated += own.openingsEvaluated;
		stats.openingsReused += own.openingsReused;
		stats.junctionsEvaluated += own.junctionsEvaluated;
		stats.junctionsReused += own.junctionsReused;
		stats.roomsEvaluated += own.roomsEvaluated;
		stats.roomsReused += own.roomsReused;
		stats.regionsEvaluated += own.regionsEvaluated;
		stats.regionsReused += own.regionsReused;
		stats.objectsEvaluated += own.objectsEvaluated;
		stats.objectsReused += own.objectsReused;
	}
	return stats;
}

/** Whether one Level's projection names exactly the records `previous` named. */
function sameProjectionRecords(
	previous: LayoutLevelProjection,
	next: LayoutLevelProjection,
): boolean {
	if (previous === next) return true;
	if (previous.units !== next.units || previous.formatVersion !== next.formatVersion) return false;
	if (previous.identity !== next.identity) return false;
	return (
		sameRecords(previous.levels, next.levels) &&
		sameRecords(previous.junctions, next.junctions) &&
		sameRecords(previous.walls, next.walls) &&
		sameRecords(previous.rooms, next.rooms) &&
		sameRecords(previous.openings, next.openings) &&
		sameRecords(previous.objects, next.objects) &&
		sameRecords(previous.regions, next.regions)
	);
}

/** Element-wise identity: a projection is the same when it names the same records. */
function sameRecords(previous: readonly unknown[], next: readonly unknown[]): boolean {
	if (previous === next) return true;
	if (previous.length !== next.length) return false;
	for (let index = 0; index < previous.length; index += 1) {
		if (!Object.is(previous[index], next[index])) return false;
	}
	return true;
}

/**
 * Whether a Level compiled under `retained` may serve a compile under `next`.
 * Canonical derivations are process-constant, so any two agree; an injected
 * wrapper reuses only itself.
 */
export function sameWallSampling(
	retained: WallSamplingDerivation | undefined,
	next: WallSamplingDerivation | undefined,
): boolean {
	if (retained === next) return true;
	return isCanonicalWallSampling(retained) && isCanonicalWallSampling(next);
}

/** The digest of one Level's compiled output, from the records' own identities. */
function compiledLevelGeneration(geometry: CompiledLayoutGeometry, levelId: string): string {
	const parts: unknown[] = ['level-generation', levelId, geometry.bounds];
	for (const floor of geometry.floors)
		parts.push(['floor', floor.floorId, floor.elevation, floor.bounds3, floor.cacheKey]);
	for (const room of geometry.rooms) parts.push(['room', room.roomId, room.floorId, room.cacheKey]);
	for (const wall of geometry.walls) parts.push(['wall', wall.wallId, wall.floorId, wall.cacheKey]);
	for (const junction of geometry.junctions ?? [])
		parts.push(['junction', junction.junctionId, junction.floorId, junction.cacheKey]);
	for (const region of geometry.regions)
		parts.push(['region', region.regionId, region.floorId, region.cacheKey]);
	for (const object of geometry.objects)
		parts.push(['object', object.objectId, object.cacheKey, object.worldAabb]);
	parts.push([
		'queries',
		geometry.queries.points.length,
		geometry.queries.spans.length,
		geometry.queries.polygons.length,
		geometry.queries.aabbs.length,
	]);
	return cacheKeyOf(parts);
}

/**
 * The document generation: the per-Level generations, the surface stage's
 * revision and the merge's own document-global facts. The per-Level generations
 * name every Level record; the merged bounds and the one `document` query
 * record make the digest equal exactly when the merged geometry is equal.
 */
function documentGeneration(
	geometry: CompiledLayoutGeometry,
	levels: readonly Pick<CompiledLayoutLevel, 'levelId' | 'generation'>[],
	stageRevision: string | undefined,
): string {
	return cacheKeyOf([
		'layout-document-generation',
		stageRevision,
		levels.map((level) => [level.levelId, level.generation]),
		geometry.bounds,
		geometry.queries.aabbs
			.filter((aabb) => aabb.kind === 'document')
			.map((aabb) => [aabb.sourceId, aabb.aabb]),
	]);
}

function unionBounds(
	current: LayoutBounds3 | null,
	next: LayoutBounds3 | null,
): LayoutBounds3 | null {
	if (next === null) return current;
	if (current === null) return { min: [...next.min] as Vec3, max: [...next.max] as Vec3 };
	return {
		min: [
			Math.min(current.min[0], next.min[0]),
			Math.min(current.min[1], next.min[1]),
			Math.min(current.min[2], next.min[2]),
		] as Vec3,
		max: [
			Math.max(current.max[0], next.max[0]),
			Math.max(current.max[1], next.max[1]),
			Math.max(current.max[2], next.max[2]),
		] as Vec3,
	};
}

/**
 * Merge every Level's compile into one document geometry.
 *
 * One Level is the identity case: the merged result *is* that Level's result,
 * so a one-Level document compiles byte-identically to the Level entry (G0).
 */
function mergeLevels(levels: readonly CompiledLayoutLevel[]): {
	geometry: CompiledLayoutGeometry;
	issues: LayoutGeometryIssue[];
} {
	if (levels.length === 1) {
		const only = levels[0]!;
		return { geometry: only.result.geometry, issues: [...only.result.issues] };
	}
	const regions: CompiledRegion[] = [];
	const floors: CompiledFloor[] = [];
	const rooms: CompiledRoom[] = [];
	const walls: CompiledPhysicalWall[] = [];
	let junctions: CompiledJunction[] | null = null;
	const objects: CompiledLayoutObject[] = [];
	const points: CompiledQueryPoint[] = [];
	const spans: CompiledQuerySpan[] = [];
	const polygons: CompiledQueryPolygon[] = [];
	const aabbs: CompiledQueryAabb[] = [];
	const issues: LayoutGeometryIssue[] = [];
	let bounds: LayoutBounds3 | null = null;
	for (const [index, level] of levels.entries()) {
		const geometry = level.result.geometry;
		regions.push(...geometry.regions);
		floors.push(...geometry.floors);
		rooms.push(...geometry.rooms);
		walls.push(...geometry.walls);
		if (geometry.junctions !== undefined) {
			junctions ??= [];
			junctions.push(...geometry.junctions);
		}
		objects.push(...geometry.objects);
		points.push(...geometry.queries.points);
		spans.push(...geometry.queries.spans);
		polygons.push(...geometry.queries.polygons);
		// A Level's `document` query record names only that Level's extent, so
		// the merge aggregates it once below instead of once per Level.
		for (const aabb of geometry.queries.aabbs) if (aabb.kind !== 'document') aabbs.push(aabb);
		bounds = unionBounds(bounds, geometry.bounds);
		// A merged refusal must name its Level: one `walls.<id>` path cannot say
		// which storey the Wall is on. A one-Level document keeps its own paths.
		for (const issue of level.result.issues) {
			issues.push({ ...issue, path: `levels[${index}].${issue.path}` });
		}
	}
	if (bounds) aabbs.push(aabbRecord('document', 'document', ['document'], bounds.min, bounds.max));
	const merged: CompiledLayoutGeometry = {
		regions,
		floors,
		rooms,
		walls,
		...(junctions === null ? {} : { junctions }),
		objects,
		queries: { points, spans, polygons, aabbs },
		bounds,
	};
	return { geometry: merged, issues };
}

/** Create one document compile store: one per-Level session, keyed by Level id. */
export function createLayoutDocumentCompileSession(): LayoutDocumentCompileSession {
	const sessions = new Map<string, LayoutCompileSession>();
	const retained = new Map<string, RetainedLevel>();
	let stats = emptyDocumentStats();
	let disposed = false;

	function sessionOf(levelId: string): LayoutCompileSession {
		const existing = sessions.get(levelId);
		if (existing) return existing;
		const session = createLayoutCompileSession();
		sessions.set(levelId, session);
		return session;
	}

	function compileLevel(
		document: LayoutDocument,
		levelId: string,
		sampling: WallSamplingDerivation | undefined,
	): CompiledLayoutLevel {
		const previous = retained.get(levelId);
		const projection = projectLevel(document, levelId);
		if (
			previous &&
			sameProjectionRecords(previous.projection, projection) &&
			sameWallSampling(previous.sampling, sampling)
		) {
			// The projection is the retained object, so the result it produced is
			// still this Level's compile and its session is not entered at all.
			return { ...previous.level, wholeReused: true };
		}
		const session = sessionOf(levelId);
		const result = session.compile(projection, sampling);
		return {
			levelId,
			projection,
			result,
			generation: compiledLevelGeneration(result.geometry, levelId),
			wholeReused: false,
			stats: session.stats(),
		};
	}

	return {
		compile(document, sampling, options = {}) {
			if (disposed) throw new Error('a disposed layout document compile session cannot compile');
			const present = new Set(document.levels.map((level) => level.id));
			const releasedLevelIds: string[] = [];
			// A Level seeded from an accepted document has a session before it
			// has a retained entry, so the session set decides the releases.
			for (const levelId of new Set([...retained.keys(), ...sessions.keys()])) {
				if (present.has(levelId)) continue;
				retained.delete(levelId);
				sessions.get(levelId)?.reset();
				sessions.delete(levelId);
				releasedLevelIds.push(levelId);
			}
			const levels: CompiledLayoutLevel[] = [];
			for (const level of document.levels) {
				const compiled = compileLevel(document, level.id, sampling);
				retained.set(level.id, {
					projection: compiled.projection,
					sampling,
					level: compiled.wholeReused ? (retained.get(level.id)?.level ?? compiled) : compiled,
				});
				levels.push(compiled);
			}
			const merged = mergeLevels(levels);
			stats = sumDocumentStats(levels);
			return {
				geometry: merged.geometry,
				issues: merged.issues,
				levels,
				generationId: documentGeneration(merged.geometry, levels, options.stageRevision),
				stats,
				releasedLevelIds,
			};
		},
		sessionForLevel: (levelId) => sessions.get(levelId),
		stats: () => stats,
		seedFromCompiled(document) {
			if (disposed) return false;
			// A passive compile record names a whole document, so it seeds a Level
			// only when that document *is* the Level's projection (one Level).
			if (document.levels.length !== 1) return false;
			const level = document.levels[0]!;
			return sessionOf(level.id).seedFromCompiled(document);
		},
		retained() {
			let walls = 0;
			let junctions = 0;
			let rooms = 0;
			let objects = 0;
			for (const session of sessions.values()) {
				const units = session.retained();
				walls += units.walls;
				junctions += units.junctions;
				rooms += units.rooms;
				objects += units.objects;
			}
			return { levels: sessions.size, walls, junctions, rooms, objects };
		},
		releaseLevel(levelId) {
			const session = sessions.get(levelId);
			retained.delete(levelId);
			if (!session) return false;
			session.reset();
			sessions.delete(levelId);
			return true;
		},
		reset() {
			for (const session of sessions.values()) session.reset();
			sessions.clear();
			retained.clear();
			stats = emptyDocumentStats();
		},
		dispose() {
			disposed = true;
			retained.clear();
			for (const session of sessions.values()) session.reset();
			sessions.clear();
		},
	};
}

/**
 * The document compile bound for the current synchronous authoring step, if any.
 *
 * Like the per-Level binding, this is not ambient across events: a nested bind
 * is refused rather than shadowing, and a body that returns a promise cannot
 * observe it across an `await`.
 */
let boundDocumentSession: LayoutDocumentCompileSession | null = null;

/** The document session bound to this synchronous step, or `undefined`. */
export function activeLayoutDocumentCompileSession(): LayoutDocumentCompileSession | undefined {
	return boundDocumentSession ?? undefined;
}

/** Run one synchronous step with `session` bound to the document compile. */
export function withLayoutDocumentCompileSession<T>(
	session: LayoutDocumentCompileSession | undefined,
	body: () => T,
): T {
	if (!session) return body();
	if (boundDocumentSession) {
		throw new Error('a layout document compile session is already bound to this synchronous step');
	}
	boundDocumentSession = session;
	try {
		return body();
	} finally {
		boundDocumentSession = null;
	}
}

/** Compile `document` through the bound session, or cold when none is bound. */
export function compileLayoutDocument(
	document: LayoutDocument,
	sampling?: WallSamplingDerivation,
	options?: LayoutDocumentCompileOptions,
): CompiledLayoutDocument {
	const active = boundDocumentSession;
	if (active) return active.compile(document, sampling, options);
	return compileLayoutDocumentFreshly(document, sampling, options);
}

/** The cold document oracle: always a new store, never the bound one. */
export function compileLayoutDocumentFreshly(
	document: LayoutDocument,
	sampling?: WallSamplingDerivation,
	options?: LayoutDocumentCompileOptions,
): CompiledLayoutDocument {
	const session = createLayoutDocumentCompileSession();
	try {
		return session.compile(document, sampling, options);
	} finally {
		session.dispose();
	}
}

/**
 * The document generation of a one-Level session-less read: a one-Level merge
 * is that Level's own geometry (G0), so this is exactly the generation
 * `compileLayoutDocument` names for it.
 */
export function layoutDocumentGenerationOf(
	document: LayoutDocumentWallFirst,
	geometry: CompiledLayoutGeometry,
	stageRevision?: string,
): string {
	const levelId = firstLevel(document).id;
	return documentGeneration(
		geometry,
		[{ levelId, generation: compiledLevelGeneration(geometry, levelId) }],
		stageRevision,
	);
}

/** The one compiler result shape for a compiled document. */
export function layoutDocumentResultOf(
	compiled: CompiledLayoutDocument,
): CompiledLayoutGeometryResult {
	return { geometry: compiled.geometry, issues: [...compiled.issues] };
}

/**
 * Route the one-Level entry's compile to the store that owns it: a stored
 * document goes to the document compile, otherwise a bound session holds this
 * Level's units. `null` means the one-Level entry owns the compile.
 */
export function compileLevelThroughBoundSession(
	document: LayoutDocumentWallFirst,
	sampling: WallSamplingDerivation | undefined,
	reuse: LayoutCompileReuse | undefined,
): CompiledLayoutGeometryResult | null {
	if (document.levels.length > 1)
		return layoutDocumentResultOf(
			compileLayoutDocument(document as unknown as LayoutDocument, sampling),
		);
	if (reuse) return null;
	const levelSession = activeLayoutDocumentCompileSession()?.sessionForLevel(
		firstLevel(document).id,
	);
	return levelSession ? levelSession.compile(document, sampling) : null;
}

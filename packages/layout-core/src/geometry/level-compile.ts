import type { Vec3 } from '../kernel/types';
import { firstLevel, projectLevel } from '../level/projection';
import { isCanonicalWallSampling, type WallSamplingDerivation } from '../wall/centerline';
import type { LayoutDocument, LayoutDocumentWallFirst, LayoutLevelProjection } from '../wall/types';
import { verifiedFrozenSource } from './delta/snapshots';
import {
	emptyDocumentStats,
	mutableDocumentStats,
	type LayoutDocumentCompileStats,
} from './document-stats';
import { compiledLevelGeneration, documentGeneration } from './generation';
import { sameProjectionContent, sharesLevelRecords } from './level-reuse';
import { countWork } from '../kernel/work-observer';
import { aabbRecord } from './query-records';
import type { LayoutCompileReuse, LayoutCompileStats } from './reuse';
import {
	createLocalLayoutCompileSession,
	publishLayoutCompileSession,
	type LayoutCompileSession,
} from './session';
import { createPhysicalCompileRetention, localGeometryOf } from './surface-stage/compiled';
import { compiledLayoutVoids } from './voids';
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
 * `generationId` is a fixed-size digest of the per-Level generations and the physical surface
 * stage's revision. A Level's generation is a
 * fixed-size digest of its compiled output's own identities, combined from
 * memoized per-record digests: an unchanged compiled record contributes one
 * short digest instead of having its full key rehashed. It is equal exactly when
 * that output is equal (up to a digest collision): a whole-reused Level keeps
 * its generation, and a recompile that rebuilds records with the same identities
 * keeps it too. Neither generation grows with the document or re-serializes a
 * nested Level generation.
 */

/** One Level's compile within a document compile. */
export type CompiledLayoutLevel = {
	readonly levelId: string;
	readonly projection: LayoutLevelProjection;
	readonly result: CompiledLayoutGeometryResult;
	/** Fixed-size digest of this Level's compiled output; equal iff that output is equal. */
	readonly generation: string;
	/** This Level's whole result was reused: its projection was the retained object. */
	readonly wholeReused: boolean;
	/** The Level session's own counters, from its last real compile. */
	readonly stats: LayoutCompileStats;
};

export type { LayoutDocumentCompileStats } from './document-stats';

export type CompiledLayoutDocument = {
	/** Families concatenated in Level order, bounds unioned. */
	readonly geometry: CompiledLayoutGeometry;
	/** Every Level's issues, in Level order (`levels[i].` prefixed when there are several). */
	readonly issues: readonly LayoutGeometryIssue[];
	readonly levels: readonly CompiledLayoutLevel[];
	/** Fixed-size digest of the per-Level generations and the surface stage revision. */
	readonly generationId: string;
	readonly stats: LayoutDocumentCompileStats;
	/** Levels whose retained store was released because they left the document. */
	readonly releasedLevelIds: readonly string[];
};

export type LayoutDocumentCompileSession = {
	/** Compile every Level of `document` and merge the results. */
	compile(document: LayoutDocument, sampling?: WallSamplingDerivation): CompiledLayoutDocument;
	/** One Level's retained store, for a caller that compiles that Level alone. */
	sessionForLevel(levelId: string): LayoutCompileSession | undefined;
	/**
	 * The Level session that owns a bare one-Level compile, when that document is
	 * this document's Level (its projection, or a candidate derived from it).
	 *
	 * A planner runs inside the document binding, but a foreign one-Level
	 * document is not this document's Level just because it reuses the same Level
	 * id: lending it the project's store would replace the units the project is
	 * holding. `undefined` keeps that compile on the cold authority.
	 */
	sessionForLevelDocument(document: LayoutDocumentWallFirst): LayoutCompileSession | undefined;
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
	/** Release every Level's store; a later compile is cold and keeps the store empty. */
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

function sumDocumentStats(levels: readonly CompiledLayoutLevel[]): LayoutDocumentCompileStats {
	const stats = mutableDocumentStats();
	let anyCompiled = false;
	let cold = true;
	for (const level of levels) {
		const own = level.stats;
		stats.levels += 1;
		stats.entities += own.entities;
		if (level.wholeReused) {
			// A whole-reused Level was not evaluated: every unit it holds counts
			// as reused, exactly as its own session reported it last time. Its own
			// counters describe an earlier compile, so they must not leak this
			// compile's `cold` or `signatureVisits`.
			stats.levelsReused += 1;
			stats.wallsReused += own.wallsEvaluated + own.wallsReused;
			stats.openingsReused += own.openingsEvaluated + own.openingsReused;
			stats.junctionsReused += own.junctionsEvaluated + own.junctionsReused;
			stats.roomsReused += own.roomsEvaluated + own.roomsReused;
			stats.regionsReused += own.regionsEvaluated + own.regionsReused;
			stats.objectsReused += own.objectsEvaluated + own.objectsReused;
			continue;
		}
		anyCompiled = true;
		stats.signatureVisits += own.signatureVisits;
		cold = cold && own.cold;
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
	// A compile where every Level was whole-reused did no cold work at all.
	stats.cold = levels.length === 0 ? true : anyCompiled && cold;
	return stats;
}

/**
 * Whether a Level compiled under `retained` may serve a compile under `next`.
 * Canonical derivations are process-constant, so any two agree; an injected
 * wrapper is opaque, so even the same wrapper object does not authorize reuse.
 */
export function sameWallSampling(
	retained: WallSamplingDerivation | undefined,
	next: WallSamplingDerivation | undefined,
): boolean {
	return isCanonicalWallSampling(retained) && isCanonicalWallSampling(next);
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
			// The Level-local issue path is rooted at `$.`; a merged path is not a
			// JSON pointer, so the root is dropped rather than landing mid-path.
			const local = issue.path.startsWith('$.') ? issue.path.slice(2) : issue.path;
			issues.push({ ...issue, path: `levels[${index}].${local}` });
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
	const localSessions = new Map<string, LayoutCompileSession>();
	const physical = createPhysicalCompileRetention();
	const retained = new Map<string, RetainedLevel>();
	// A Level seeded from a passive record has a store before it has a retained
	// entry. Its seeded projection is the lineage a bare compile must name to be
	// allowed into that store.
	const seeded = new Map<string, LayoutLevelProjection>();
	let stats = emptyDocumentStats();
	let disposed = false;

	function sessionOf(levelId: string): LayoutCompileSession {
		const existing = localSessions.get(levelId);
		if (existing) return existing;
		const session = createLocalLayoutCompileSession();
		localSessions.set(levelId, session);
		sessions.set(levelId, publishLayoutCompileSession(session));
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
			sameProjectionContent(previous.projection, projection) &&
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
		compile(document, sampling) {
			// A host can be disposed while an admission is suspended at a task
			// boundary. The compile that resumes must still answer canonically; it
			// must not repopulate the store this lifetime already released.
			if (disposed) return compileLayoutDocumentFreshly(document, sampling);
			const present = new Set(document.levels.map((level) => level.id));
			const releasedLevelIds: string[] = [];
			// A Level seeded from an accepted document has a session before it
			// has a retained entry, so the session set decides the releases.
			for (const levelId of new Set([...retained.keys(), ...sessions.keys()])) {
				if (present.has(levelId)) continue;
				retained.delete(levelId);
				seeded.delete(levelId);
				sessions.get(levelId)?.reset();
				sessions.delete(levelId);
				localSessions.delete(levelId);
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
			const local = mergeLevels(levels);
			// Voids are a document input: one may cut a Region on another Level,
			// so the stage reads the whole document's compiled openings.
			const merged = physical.publish(local, compiledLayoutVoids(document));
			stats = sumDocumentStats(levels);
			return {
				geometry: merged.geometry,
				issues: merged.issues,
				levels,
				generationId: documentGeneration(merged.geometry, levels, merged.geometry.surfaceRevision),
				stats,
				releasedLevelIds,
			};
		},
		sessionForLevel: (levelId) => sessions.get(levelId),
		sessionForLevelDocument(document) {
			if (document.levels.length !== 1) return undefined;
			const levelId = document.levels[0]!.id;
			const session = sessions.get(levelId);
			if (!session) return undefined;
			const projection = document as unknown as LayoutLevelProjection;
			const previous = retained.get(levelId);
			const lineage = previous?.projection ?? seeded.get(levelId);
			if (!lineage) return undefined;
			if (sameProjectionContent(lineage, projection)) return session;
			return sharesLevelRecords(lineage, projection) ? session : undefined;
		},
		stats: () => stats,
		seedFromCompiled(document) {
			if (disposed) return false;
			// A passive compile record names a whole document, so it seeds a Level
			// only when that document *is* the Level's projection (one Level).
			if (document.levels.length !== 1) return false;
			const level = document.levels[0]!;
			const accepted = sessionOf(level.id).seedFromCompiled(document);
			if (accepted) seeded.set(level.id, document as unknown as LayoutLevelProjection);
			return accepted;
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
			seeded.delete(levelId);
			if (!session) return false;
			session.reset();
			sessions.delete(levelId);
			localSessions.delete(levelId);
			return true;
		},
		reset() {
			for (const session of sessions.values()) session.reset();
			sessions.clear();
			localSessions.clear();
			physical.reset();
			retained.clear();
			seeded.clear();
			stats = emptyDocumentStats();
		},
		dispose() {
			disposed = true;
			retained.clear();
			seeded.clear();
			for (const session of sessions.values()) session.reset();
			sessions.clear();
			localSessions.clear();
			physical.reset();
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

/**
 * The session-less record of a whole document compile.
 *
 * `seedFromCompiled` is separate: a record proves this frozen document object's
 * compile for a later read, while seeding a Level store is a distinct decision
 * (and only a one-Level document has a passive record that can seed). Recording
 * here is what makes repeated session-less reads of a multi-Level document
 * constant-time instead of a cold compile each time.
 */
type PassiveDocumentCompile = {
	readonly compiled: CompiledLayoutDocument;
	/** The document already carried a deep immutable-JSON proof when recorded. */
	readonly sealed: boolean;
};

const PASSIVE_DOCUMENT_COMPILE = new WeakMap<LayoutDocument, PassiveDocumentCompile>();

/**
 * Compile `document` through the bound session, or through the session-less read
 * when none is bound.
 *
 * A canonical session-less read of the same frozen document object re-serves the
 * compile it already recorded; the cold oracle stays `compileLayoutDocumentFreshly`.
 * A stage revision is a different generation identity, so it is never served from
 * the record.
 */
export function compileLayoutDocument(
	document: LayoutDocument,
	sampling?: WallSamplingDerivation,
): CompiledLayoutDocument {
	const active = boundDocumentSession;
	if (active) return active.compile(document, sampling);
	if (!isCanonicalWallSampling(sampling)) {
		return compileLayoutDocumentFreshly(document, sampling);
	}
	const recorded = PASSIVE_DOCUMENT_COMPILE.get(document);
	if (recorded?.sealed === true) {
		countWork('compile:passive-read');
		return { ...recorded.compiled, issues: [...recorded.compiled.issues] };
	}
	const compiled = compileLayoutDocumentFreshly(document, sampling);
	PASSIVE_DOCUMENT_COMPILE.set(document, {
		compiled,
		sealed: verifiedFrozenSource(document),
	});
	return compiled;
}

/** The cold document oracle: always a new store, never the bound one. */
export function compileLayoutDocumentFreshly(
	document: LayoutDocument,
	sampling?: WallSamplingDerivation,
): CompiledLayoutDocument {
	const session = createLayoutDocumentCompileSession();
	try {
		return session.compile(document, sampling);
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
): string {
	const levelId = firstLevel(document).id;
	return documentGeneration(
		geometry,
		[{ levelId, generation: compiledLevelGeneration(localGeometryOf(geometry), levelId) }],
		geometry.surfaceRevision,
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
	const levelSession = activeLayoutDocumentCompileSession()?.sessionForLevelDocument(document);
	return levelSession ? levelSession.compile(document, sampling) : null;
}

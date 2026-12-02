/**
 * The Layout adapter's project-epoch compile seam.
 *
 * One context per Layout adapter: `createAdapter` runs exactly once per Stage
 * facade / acceptance-host pair, so the context lives for one opened project and
 * is released when the facade ends the adapter's registration. Bindings (rebuilt
 * on every accepted install) borrow it and never dispose it.
 *
 * It is the only module in the Layout adapter that reaches the compiler:
 *
 * - `plan` binds this project's incremental session for one synchronous planner
 *  step, seeded from the accepted baseline, so the precision planners' candidate
 *  compiles reuse every unchanged entity;
 * - `compiled` is the canonical session-less read (the record of a frozen
 *  document, or one compile) used by candidate presentation; a planner step's
 *  own last compile is handed over once for that exact document object, and the
 *  context keeps one identity-keyed entry of the last document it compiled, so a
 *  new Plan evaluation of an unchanged candidate (a bounded-span pan) reads that
 *  geometry instead of compiling it again. That entry is released when the task
 *  ends or its binding is disposed, so a gesture's whole-candidate compile is
 *  never retained for the rest of the project.
 *
 * It is a cache, never decision state: a cold run of either is equal by the
 * session's construction proof. After `dispose`, `plan` runs its body with no
 * session bound and the store stays empty, so a late planner step of a closed
 * project cannot hold that project's units.
 */
import {
	activeLayoutDocumentCompileSession,
	compileWallFirstLayoutGeometry,
	compileWallFirstLayoutGeometryFresh,
	createLayoutDocumentCompileSession,
	withLayoutCompileSession,
	withLayoutDocumentCompileSession,
	type CompiledLayoutGeometry,
	type CompiledLayoutGeometryResult,
	type LayoutCompileSession,
	type LayoutDocumentCompileSession,
} from '@portfolio/layout-core/geometry';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import type { DomainPlanner } from '@portfolio/project-model/f4';
import type { ProjectEnvelope } from '@portfolio/project-model/units';

export type LayoutCompileContext = {
	/** Run one planner step with this project's session bound (seeded from `accepted`). */
	plan<T>(accepted: LayoutDocumentWallFirst, body: () => T): T;
	/** The canonical session-less read of `document`. */
	compiled(document: LayoutDocumentWallFirst): CompiledLayoutGeometryResult;
	/** Release the one cached candidate compile (task end, binding dispose). */
	releaseCandidate(): void;
	/** Whether a candidate compile is still held, for release proofs. */
	candidateHeld(): boolean;
	/** Retained units, per entity class. */
	retained(): { walls: number; junctions: number; rooms: number; objects: number };
	/** Whether `dispose` has run. */
	disposed(): boolean;
	/** Release every retained unit; idempotent. */
	dispose(): void;
};

export function createLayoutCompileContext(): LayoutCompileContext {
	// One store per Level for this project epoch (ML2): a planner step projects
	// the candidate per Level, and only the Levels that moved compile. A
	// one-Level document keeps today's single store — its only Level's.
	const session: LayoutDocumentCompileSession = createLayoutDocumentCompileSession();
	let live = true;
	/**
	 * The last document a planner step compiled in this session, and that
	 * compile, handed over once: a proposal planned and then presented in the
	 * same frame (Opening Repeat) reads the planner's own compile of that exact
	 * object instead of compiling it a second time.
	 */
	let handover: { document: LayoutDocumentWallFirst; result: CompiledLayoutGeometryResult } | null =
		null;
	/**
	 * The last document this context compiled, and that compile.
	 *
	 * A candidate stays one document object while only the view moves. A bounded
	 * Plan lateral span makes the inspection target a Plan input, so a pan is a new
	 * Plan evaluation and the presenter rebuilds its Paper from the same candidate;
	 * without this entry that rebuild would repeat a whole-project compile for an
	 * object that has not changed. One entry, matched by object identity only, and
	 * cleared by `plan`, `releaseCandidate` (task end and binding dispose) and
	 * `dispose`.
	 *
	 * Contract: a document passed to `compiled` is treated as unchanged from the
	 * moment it is compiled. Production callers pass planner-produced candidates
	 * and accepted documents, both replaced rather than edited.
	 */
	let lastCompiled: {
		document: LayoutDocumentWallFirst;
		result: CompiledLayoutGeometryResult;
	} | null = null;
	const bound: LayoutDocumentCompileSession = {
		...session,
		compile(document, sampling, options) {
			const merged = session.compile(document, sampling, options);
			const result = { geometry: merged.geometry, issues: [...merged.issues] };
			handover = sampling === undefined ? { document, result } : null;
			return merged;
		},
	};
	// A planner step that compiles one Level through the compiler entry reads
	// that Level's store; its compile is the handover too.
	const boundLevel = (levelId: string) => {
		const level = session.sessionForLevel(levelId);
		if (!level) return undefined;
		const observed: LayoutCompileSession = {
			...level,
			compile(document, sampling) {
				const result = level.compile(document, sampling);
				handover = sampling === undefined ? { document, result } : null;
				return result;
			},
		};
		return observed;
	};
	return {
		plan(accepted, body) {
			handover = null;
			lastCompiled = null;
			if (!live) return body();
			return withLayoutDocumentCompileSession(bound, () => {
				session.seedFromCompiled(accepted);
				// A one-Level candidate keeps today's Level binding as well.
				const level = accepted.levels.length === 1 ? boundLevel(accepted.levels[0]!.id) : undefined;
				return withLayoutCompileSession(level, body);
			});
		},
		compiled(document) {
			const taken = handover;
			handover = null;
			if (live && taken !== null && taken.document === document) {
				lastCompiled = { document, result: taken.result };
				return { geometry: taken.result.geometry, issues: [...taken.result.issues] };
			}
			if (live && lastCompiled !== null && lastCompiled.document === document) {
				return { geometry: lastCompiled.result.geometry, issues: [...lastCompiled.result.issues] };
			}
			// A stored document's compile reuses each Level whose projection is
			// unchanged. A one-Level candidate keeps the session-less read: its Level
			// store belongs to the planner step that bound it, and a presentation must
			// not consume it (an equal clone is not the object that step compiled).
			const compile = () => compileWallFirstLayoutGeometry(document);
			const result =
				document.levels.length < 2 || activeLayoutDocumentCompileSession() === bound
					? compile()
					: withLayoutDocumentCompileSession(bound, compile);
			if (live) lastCompiled = { document, result };
			return result;
		},
		releaseCandidate() {
			handover = null;
			lastCompiled = null;
		},
		candidateHeld: () => handover !== null || lastCompiled !== null,
		retained: () => {
			const units = session.retained();
			return {
				walls: units.walls,
				junctions: units.junctions,
				rooms: units.rooms,
				objects: units.objects,
			};
		},
		disposed: () => !live,
		dispose() {
			live = false;
			handover = null;
			lastCompiled = null;
			session.dispose();
		},
	};
}

/**
 * The relation oracle for a rare planner gate.
 *
 * Planner requests carry the prior source, not derived geometry. A fit or a gap
 * mark must read the same compiled relations the Card shows, and it is rare
 * enough that the cold compile is the honest answer rather than a second cache.
 * The compile itself stays in this seam so no planner module reaches a compiler
 * (E4); callers receive only compiled geometry.
 */
export function compileLayoutGeometryNow(
	document: LayoutDocumentWallFirst,
): CompiledLayoutGeometry {
	return compileWallFirstLayoutGeometryFresh(document).geometry;
}

/** The same planner with each `prepare` run through `context.plan`. */
export function plannerInContext(
	context: LayoutCompileContext,
	planner: DomainPlanner<ProjectEnvelope>,
): DomainPlanner<ProjectEnvelope> {
	return {
		...planner,
		prepare: (request) =>
			context.plan(request.snapshot.domain.source.units.layout.data, () =>
				planner.prepare(request),
			),
	};
}

/** What lifetime proofs read about one Layout adapter: its context and live binding's memo. */
export type LayoutAdapterLifetime = {
	readonly context: LayoutCompileContext;
	/** Entries held by the live binding's candidate memo, or `null` with no live binding. */
	memoHeld: (() => number) | null;
};

const LIFETIME_BY_ADAPTER = new WeakMap<object, LayoutAdapterLifetime>();

/** Record a Layout adapter's lifetime handles (read by lifetime tests only). */
export function bindLayoutCompileContext(adapter: object, lifetime: LayoutAdapterLifetime): void {
	LIFETIME_BY_ADAPTER.set(adapter, lifetime);
}

/** A Layout adapter's compile context and live memo, for lifetime proofs. */
export function layoutAdapterLifetimeOf(adapter: object): LayoutAdapterLifetime | undefined {
	return LIFETIME_BY_ADAPTER.get(adapter);
}

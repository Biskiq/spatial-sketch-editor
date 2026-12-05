/**
 * ML8 — which Level a Layout operation belongs to.
 *
 * The admitted source stays the one authority; nothing here re-admits or
 * re-compiles. Three readings, by responsibility:
 *
 * - **New creation** belongs to the working Level, read from the working
 *   horizon (`StageHeightSheet.levelId()`), never from the first authored Level.
 * - **Existing subjects** belong to their own authored Level, by the same rules
 *   the F.1 Layout resolver qualifies them with. Editing a tall Ground Wall from
 *   Level 1 edits it on Ground.
 * - **Planning** runs a single-Level planner on that Level's projection and
 *   splices the result back (`projectLevel` / `spliceLevel`), so a preview and
 *   its committed operation see exactly the same working set.
 */
import { projectLevel, spliceLevel } from '@portfolio/layout-core/level';
import {
	junctionLevel,
	layoutJunctionOwnership,
	roomLevelOf,
	type LayoutDocument,
	type LayoutDocumentWallFirst,
	type LayoutLevelProjection,
} from '@portfolio/layout-core/wall';
import type { StageReadSnapshot } from './accepted-read';
import { stageLayout } from './unit-stage-source';

export type LayoutOwnedKind =
	| 'wall'
	| 'room'
	| 'region'
	| 'opening'
	| 'object'
	| 'junction'
	| 'void';

/** The authored Level a Layout subject lives on, or `undefined` when it spans or is absent. */
export function layoutOwnerLevel(
	document: LayoutDocumentWallFirst,
	kind: LayoutOwnedKind,
	id: string,
): string | undefined {
	const wallLevelById = () =>
		new Map(document.walls.map((wall) => [wall.id, wall.levelId] as const));
	switch (kind) {
		case 'wall':
			return document.walls.find((wall) => wall.id === id)?.levelId;
		case 'region':
			return document.regions.find((region) => region.id === id)?.levelId;
		case 'void':
			return document.voids.find((voidRecord) => voidRecord.id === id)?.levelId;
		case 'object':
			return document.objects.find((object) => object.id === id)?.levelId;
		case 'opening': {
			const opening = document.openings.find((candidate) => candidate.id === id);
			return opening === undefined ? undefined : wallLevelById().get(opening.wallId);
		}
		case 'room': {
			const room = document.rooms.find((candidate) => candidate.id === id);
			return room === undefined
				? undefined
				: roomLevelOf(
						room,
						wallLevelById(),
						new Map(document.regions.map((region) => [region.id, region.levelId] as const)),
					);
		}
		case 'junction':
			return junctionLevel(layoutJunctionOwnership(document), id);
	}
}

/** The owner Level of an existing subject, falling back to `fallback` (never invented). */
export function layoutSubjectLevelId(
	document: LayoutDocumentWallFirst,
	kind: LayoutOwnedKind,
	id: string,
	fallback: string,
): string {
	return layoutOwnerLevel(document, kind, id) ?? fallback;
}

/**
 * The working Level new creation belongs to: the working horizon's Level when
 * the admitted source authors it, else `fallback` (the admitted Layout level).
 */
export function layoutWorkingLevelId(
	document: LayoutDocumentWallFirst,
	horizonLevelId: string | null | undefined,
	fallback: string,
): string {
	return horizonLevelId !== null &&
		horizonLevelId !== undefined &&
		document.levels.some((level) => level.id === horizonLevelId)
		? horizonLevelId
		: fallback;
}

/** One Level's records as the single-Level working set its planners read. */
export function layoutLevelWorkingSet(
	document: LayoutDocumentWallFirst,
	levelId: string,
): LayoutDocumentWallFirst {
	if (document.levels.length < 2) return document;
	return projectLevel(document as LayoutDocument, levelId) as LayoutDocumentWallFirst;
}

/** A planned working set spliced back into the stored document. */
export function spliceLayoutWorkingSet(
	document: LayoutDocumentWallFirst,
	levelId: string,
	planned: LayoutDocumentWallFirst,
): LayoutDocumentWallFirst {
	if (document.levels.length < 2) return planned;
	return spliceLevel(
		document as LayoutDocument,
		levelId,
		planned as unknown as LayoutLevelProjection,
	) as LayoutDocumentWallFirst;
}

/**
 * ML8: an Instrument's Levels. Edits of its subject use the subject's own Level;
 * a placement creates on the working Level when one is given.
 */
export function layoutInstrumentLevels(options: {
	readonly document: LayoutDocumentWallFirst;
	readonly subject: { readonly kind: LayoutOwnedKind; readonly id: string };
	readonly workingLevelId?: string;
}): { readonly levelId: string; readonly placement: LayoutDocumentWallFirst['levels'][number] } {
	const { document, subject } = options;
	const levelId = layoutSubjectLevelId(document, subject.kind, subject.id, document.levels[0]!.id);
	const placementId = options.workingLevelId ?? levelId;
	const placement = document.levels.find(({ id }) => id === placementId) ?? document.levels[0]!;
	return { levelId, placement };
}

/**
 * Run a single-Level preview planner on `levelId`'s working set. A planned
 * result's `document` is spliced back, so a preview presents the whole storey
 * stack with exactly the change its commit would install.
 */
/**
 * ML8: plan changes to existing `kind` subjects on each subject's own Level, as
 * their commits are. The returned function forwards to a planner whose second
 * argument is the subject id, so a preview reads exactly like its planner call.
 */
export function subjectPlanner(
	document: LayoutDocumentWallFirst,
	kind: LayoutOwnedKind,
	fallback = document.levels[0]?.id ?? '',
) {
	return <A extends unknown[], R extends object>(
		plan: (baseline: LayoutDocumentWallFirst, id: string, ...rest: A) => R,
		id: string,
		...rest: A
	): R =>
		planOnLevel(document, layoutSubjectLevelId(document, kind, id, fallback), (baseline) =>
			plan(baseline, id, ...rest),
		);
}

export function planOnLevel<R extends object>(
	document: LayoutDocumentWallFirst,
	levelId: string,
	plan: (baseline: LayoutDocumentWallFirst) => R,
): R {
	if (document.levels.length < 2) return plan(document);
	const result = plan(layoutLevelWorkingSet(document, levelId));
	const planned = (result as { readonly document?: unknown }).document;
	if (planned === undefined || planned === null || typeof planned !== 'object') return result;
	return {
		...result,
		document: spliceLayoutWorkingSet(document, levelId, planned as LayoutDocumentWallFirst),
	};
}

/** The owner Level of an existing Layout subject in an admitted snapshot. */
export function stageSubjectLevelId(
	snapshot: StageReadSnapshot,
	kind: LayoutOwnedKind,
	id: string,
): string {
	return layoutSubjectLevelId(stageLayout(snapshot), kind, id, snapshot.domain.layoutLevelId);
}

/** `stageSubjectLevelId` for a `{ kind, id }` subject. */
export function stageSubjectLevel(
	snapshot: StageReadSnapshot,
	subject: { readonly kind: LayoutOwnedKind; readonly id: string },
): string {
	return stageSubjectLevelId(snapshot, subject.kind, subject.id);
}

/** The working Level new creation belongs to, from the working horizon. */
export function stageWorkingLevelId(
	snapshot: StageReadSnapshot,
	horizonLevelId: string | null | undefined,
): string {
	return layoutWorkingLevelId(stageLayout(snapshot), horizonLevelId, snapshot.domain.layoutLevelId);
}

/**
 * ML8: new creation's Level, the records it plans, snaps and hosts on, and the
 * datum its pointer plane and candidates stand on. The facade rebinds adapters
 * when the working Level changes, so a binding's working set never goes stale.
 */
export function stageWorkingSet(
	snapshot: StageReadSnapshot,
	horizonLevelId: string | null | undefined,
): {
	readonly levelId: string;
	readonly document: LayoutDocumentWallFirst;
	readonly datumMeters: number;
} {
	const levelId = stageWorkingLevelId(snapshot, horizonLevelId);
	// The admitted Level datum: admission stays the one owner of the active datum.
	const levels = snapshot.domain.levels;
	const level = levels.find(({ id }) => id === levelId) ?? levels[0];
	return {
		levelId,
		document: layoutLevelWorkingSet(stageLayout(snapshot), levelId),
		datumMeters: level?.elevationMeters ?? 0,
	};
}

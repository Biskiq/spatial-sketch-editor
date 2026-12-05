/**
 * Level authoring: Card facts, writers and F.4 intents (ML8, §6.8–§6.11).
 *
 * The Level Card reads one Level's own facts and writes only through the
 * retained planners:
 *
 * | Operation | Kind | Canonical planner |
 * | --- | --- | --- |
 * | Rename a Level | `layout-level-set` | `planSetLevel` |
 * | Move a Level datum, carrying what rests on it | `layout-level-elevation` | `planSetLevelElevation` + `planArchitecturalMovement` |
 * | Add a storey above or below | `layout-level-create` | `planCreateLevel` |
 * | Delete a Level and its contents | `layout-level-remove` | `planRemoveLevel` |
 * | Room → Add a floor above | `layout-room-floor-above` | `planAddFloorAbove` |
 *
 * Nothing here re-derives a datum, a storey height or a slab. The preview and
 * the commit both read the same planner, so the disclosure a creator reads and
 * the carry that is written cannot disagree, and a refusal writes nothing.
 */
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import { regionVerticalBand } from '@portfolio/layout-core/room';
import {
	formatLevelElevation,
	levelContents,
	planSetLevelElevation,
	type LevelContents,
	type OverheadOverRoomChoice,
} from '@portfolio/layout-core/level';
import { mintLayoutIdCapture, type LayoutIdCapture } from '@portfolio/layout-core/plan';
import type { LayoutDocumentWallFirst, LayoutLevel } from '@portfolio/layout-core/wall';
import type { AuthoringIntent } from '@portfolio/project-model/f4';
import {
	levelDatumMovement,
	planArchitecturalMovement,
	type ArchitecturalMovementPlan,
	type ArchitecturalMovementStay,
	type ArchitecturalMovementWarning,
} from '@portfolio/project-model/scene-planning';
import type { SceneEntity } from '@portfolio/project-model/scene';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import { architecturalMovementHost } from '$lib/authoring/movement-carry-host';

import type { StageCardFact, StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { stageLayout, stageUnitRevision } from '$lib/authoring/stage/stage-adapter-host';
import type { LayoutFact } from './precision-facts';
import { buildLayoutIntent, layoutSubjectReference } from './precision';
import {
	LAYOUT_LEVEL_CREATE_KIND,
	LAYOUT_LEVEL_ELEVATION_KIND,
	LAYOUT_LEVEL_REMOVE_KIND,
	LAYOUT_LEVEL_SET_KIND,
	LAYOUT_ROOM_FLOOR_ABOVE_KIND,
} from './level-planners';

/**
 * The storey height a new Level takes when its source Level has neither a Room
 * nor a Wall to measure (§6.9): the Wall creation default of 3 m.
 */
export const LEVEL_DEFAULT_STOREY_HEIGHT_METERS = 3;

/** A Level is addressed as its own subject, never as one of its records. */
export type LayoutLevelSubject = { readonly kind: 'level'; readonly id: string };

/** The Level a Card subject names, or `null` for any other subject kind. */
export function layoutLevelSubjectOf(subject: {
	readonly sourceKind: string;
	readonly sourceId: string;
}): LayoutLevelSubject | null {
	return subject.sourceKind === 'level' ? { kind: 'level', id: subject.sourceId } : null;
}

export function layoutLevelOf(
	document: LayoutDocumentWallFirst,
	levelId: string,
): LayoutLevel | null {
	return document.levels.find((level) => level.id === levelId) ?? null;
}

function countWord(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * The Level Card's facts (§6.8): its datum, the storey height to the Level
 * above and what it owns.
 *
 * The datum is a world elevation; the storey height is the next Level's datum
 * minus this one and is absent on the top Level. Contents count the records the
 * Level owns, including its authored voids.
 */
export function layoutLevelFacts(
	document: LayoutDocumentWallFirst,
	geometry: CompiledLayoutGeometry,
	levelId: string,
): LayoutFact[] {
	const index = document.levels.findIndex((level) => level.id === levelId);
	if (index < 0) return [];
	const level = document.levels[index]!;
	const above = document.levels[index + 1];
	const contents = levelContents(document, levelId);
	const facts: LayoutFact[] = [
		{ label: 'Elevation', value: formatLevelElevation(level.elevation), fieldId: 'elevation' },
	];
	if (above !== undefined) {
		facts.push({
			label: 'Height to level above',
			value: formatLevelElevation(above.elevation - level.elevation),
			fieldId: 'heightToAbove',
		});
	}
	facts.push({
		label: 'Contents',
		value: levelContentsWords(contents, geometry, levelId),
		fieldId: 'contents',
	});
	return facts;
}

/** `3 spaces · 14 walls · 1 slab`; only what the Level owns is named. */
export function levelContentsWords(
	contents: LevelContents,
	geometry: CompiledLayoutGeometry,
	levelId: string,
): string {
	const slabs = geometry.regions.filter(
		(region) => region.role === 'floor' && region.floorId === levelId,
	).length;
	const words = [
		countWord(contents.spaces, 'space'),
		countWord(contents.walls, 'wall'),
		...(contents.openings === 0 ? [] : [countWord(contents.openings, 'opening')]),
		...(slabs === 0 ? [] : [countWord(slabs, 'slab')]),
		...(contents.regions - slabs === 0 ? [] : [countWord(contents.regions - slabs, 'region')]),
		...(contents.objects === 0 ? [] : [countWord(contents.objects, 'object')]),
		...(contents.voids === 0 ? [] : [countWord(contents.voids, 'void')]),
	];
	return words.join(' · ');
}

/** One F.4 intent's captured inputs, built from the accepted snapshot. */
function capturedLevelIntent(
	services: StageAdapterServices,
	input: {
		readonly kind: string;
		readonly target: ReturnType<typeof layoutSubjectReference>;
		readonly subjectId: string;
		readonly payload: AuthoringIntent['payload'];
		readonly capture?: LayoutIdCapture;
	},
): AuthoringIntent {
	const snapshot = services.stage.snapshot();
	return buildLayoutIntent({
		kind: input.kind,
		operationId: globalThis.crypto.randomUUID(),
		projectId: snapshot.acceptedRevision.projectId,
		revisionId: services.authoring.acceptedRevision().revisionId,
		contentRevision: stageUnitRevision(snapshot, 'layout'),
		levelId: snapshot.domain.layoutLevelId,
		targets: [input.target],
		payload: input.payload,
		...(input.capture === undefined ? {} : { capture: input.capture }),
	});
}

function levelReference(
	services: StageAdapterServices,
	levelId: string,
): ReturnType<typeof layoutSubjectReference> {
	return layoutSubjectReference({
		kind: 'level',
		id: levelId,
		contentRevision: stageUnitRevision(services.stage.snapshot(), 'layout'),
		levelId,
	});
}

/**
 * The Level Card's header writer: the one `layout-level-set` planner.
 *
 * A blank name is refused with the prior name kept; duplicates are allowed,
 * because two Levels may honestly share a name.
 */
export function levelNameTarget(
	services: StageAdapterServices,
	levelId: string,
): {
	readonly value: string;
	commit(
		name: string,
	): Promise<
		| { readonly kind: 'accepted' }
		| { readonly kind: 'refused'; readonly code: string; readonly message: string }
	>;
} | null {
	const level = layoutLevelOf(stageLayout(services.stage.snapshot()), levelId);
	if (level === null) return null;
	return {
		value: level.name,
		async commit(name: string) {
			const outcome = await services.authoring.accept(levelNameIntent(services, levelId, name));
			if (outcome.kind === 'installed' || outcome.kind === 'unchanged') {
				return { kind: 'accepted' };
			}
			if (outcome.kind === 'no-op') return { kind: 'accepted' };
			return { kind: 'refused', code: outcome.code, message: outcome.message };
		},
	};
}

/** The Level Card's name writer: blank is refused and duplicates are allowed. */
export function levelNameIntent(
	services: StageAdapterServices,
	levelId: string,
	name: string,
): AuthoringIntent {
	return capturedLevelIntent(services, {
		kind: LAYOUT_LEVEL_SET_KIND,
		target: levelReference(services, levelId),
		subjectId: levelId,
		payload: { levelId, name },
	});
}

/** `Add level above` / `Add level below`: one Layout write and no slab. */
export function levelCreateIntent(
	services: StageAdapterServices,
	input: {
		readonly sourceLevelId: string;
		readonly direction: 'above' | 'below';
		readonly capture?: LayoutIdCapture;
	},
): AuthoringIntent {
	return capturedLevelIntent(services, {
		kind: LAYOUT_LEVEL_CREATE_KIND,
		target: levelReference(services, input.sourceLevelId),
		subjectId: input.sourceLevelId,
		payload: {
			sourceLevelId: input.sourceLevelId,
			direction: input.direction,
			defaultStoreyHeight: LEVEL_DEFAULT_STOREY_HEIGHT_METERS,
		},
		capture: input.capture ?? mintLayoutIdCapture(),
	});
}

/** `Delete level and contents`: the gate refuses the last Level. */
export function levelRemoveIntent(
	services: StageAdapterServices,
	levelId: string,
): AuthoringIntent {
	return capturedLevelIntent(services, {
		kind: LAYOUT_LEVEL_REMOVE_KIND,
		target: levelReference(services, levelId),
		subjectId: levelId,
		payload: { levelId },
	});
}

/**
 * A datum edit with the creator's carry choice. `carry` is the toggle the
 * preview derived; `false` moves only the Level's architecture and leaves what
 * rested on it where it stood.
 */
export function levelElevationIntent(
	services: StageAdapterServices,
	input: {
		readonly levelId: string;
		readonly elevation: number;
		readonly carry: boolean;
	},
): AuthoringIntent {
	return capturedLevelIntent(services, {
		kind: LAYOUT_LEVEL_ELEVATION_KIND,
		target: levelReference(services, input.levelId),
		subjectId: input.levelId,
		payload: { levelId: input.levelId, elevation: input.elevation, carry: input.carry },
	});
}

/**
 * Room → `Add a floor above` (§6.9): one document operation and one Undo.
 *
 * The slab thickness is the plan's 0.25 m default in this delivery; the
 * planner owns the new datum, the slab Region, the cloned enclosure and the
 * overhead decision, so this intent only names the Room.
 */
export function roomFloorAboveIntent(
	services: StageAdapterServices,
	input: {
		readonly roomId: string;
		readonly slabThickness?: number;
		readonly overhead?: Readonly<Record<string, OverheadOverRoomChoice>>;
		readonly capture?: LayoutIdCapture;
	},
): AuthoringIntent {
	return capturedLayoutRoomIntent(services, input);
}

function capturedLayoutRoomIntent(
	services: StageAdapterServices,
	input: {
		readonly roomId: string;
		readonly slabThickness?: number;
		readonly overhead?: Readonly<Record<string, OverheadOverRoomChoice>>;
		readonly capture?: LayoutIdCapture;
	},
): AuthoringIntent {
	const snapshot = services.stage.snapshot();
	return buildLayoutIntent({
		kind: LAYOUT_ROOM_FLOOR_ABOVE_KIND,
		operationId: globalThis.crypto.randomUUID(),
		projectId: snapshot.acceptedRevision.projectId,
		revisionId: services.authoring.acceptedRevision().revisionId,
		contentRevision: stageUnitRevision(snapshot, 'layout'),
		levelId: snapshot.domain.layoutLevelId,
		targets: [
			layoutSubjectReference({
				kind: 'room',
				id: input.roomId,
				contentRevision: stageUnitRevision(snapshot, 'layout'),
				levelId:
					snapshot.domain.geometry.rooms.find((room) => room.roomId === input.roomId)?.floorId ??
					snapshot.domain.layoutLevelId,
			}),
		],
		payload: {
			roomId: input.roomId,
			...(input.slabThickness === undefined ? {} : { slabThickness: input.slabThickness }),
			...(input.overhead === undefined ? {} : { overhead: input.overhead }),
		},
		capture: input.capture ?? mintLayoutIdCapture(),
	});
}

export type LevelDatumPreview =
	| {
			readonly kind: 'planned';
			readonly movement: ArchitecturalMovementPlan;
			/** The gated Layout candidate: the moved Level's architecture. */
			readonly document: LayoutDocumentWallFirst;
			/** World metres the Level moves by. */
			readonly delta: number;
			/**
			 * ML10: authored openings on the moved Level whose floor-local span no
			 * longer meets any explicit target. A warning, never a block.
			 */
			readonly openingWarnings: readonly string[];
	  }
	| { readonly kind: 'refused'; readonly message: string };

/**
 * `opening-no-longer-reaches` — a datum move carries the Level's voids rigidly,
 * but a target on another Level stays put. When the moved span stops overlapping
 * every listed target's material band, the edit is still allowed and the opening
 * is named.
 */
export function levelDatumOpeningWarnings(
	document: LayoutDocumentWallFirst,
	levelId: string,
): readonly string[] {
	const level = document.levels.find((candidate) => candidate.id === levelId);
	if (level === undefined) return [];
	const elevationById = new Map(
		document.levels.map((entry) => [entry.id, entry.elevation] as const),
	);
	return document.voids
		.filter((voidRecord) => voidRecord.levelId === levelId)
		.filter((voidRecord) => {
			const bottom = level.elevation + voidRecord.span.bottom;
			const top = level.elevation + voidRecord.span.top;
			return !voidRecord.cuts.some((regionId) => {
				const region = document.regions.find((candidate) => candidate.id === regionId);
				if (region === undefined) return false;
				const band = regionVerticalBand(region, elevationById.get(region.levelId) ?? 0);
				return bottom < band[1] && top > band[0];
			});
		})
		.map((voidRecord) => {
			const targets = voidRecord.cuts
				.map(
					(regionId) =>
						document.regions.find((candidate) => candidate.id === regionId)?.name ?? regionId,
				)
				.join(' · ');
			return `${voidRecord.name ?? 'Opening'} · Opening no longer reaches ${targets}`;
		});
}

/**
 * The datum edit's preview: the planner's own carry, stay and warning sets.
 *
 * The order, range and canonical-overlap refusals come first, from the same
 * planner acceptance re-plans, so an inadmissible elevation is stated before a
 * Scene carry is computed. The carry reads the same host the registered planner
 * reads (`architecturalMovementHost`), so the disclosure is the commit's plan,
 * never a second opinion.
 */
export function previewLevelDatum(input: {
	readonly envelope: ProjectEnvelope;
	readonly document: LayoutDocumentWallFirst;
	readonly geometry: CompiledLayoutGeometry;
	readonly levelId: string;
	readonly elevation: number;
}): LevelDatumPreview {
	const plan = planSetLevelElevation(input.document, input.levelId, input.elevation);
	if (plan.kind === 'rejected') return { kind: 'refused', message: plan.message };
	const level = layoutLevelOf(input.document, input.levelId);
	if (level === null) return { kind: 'refused', message: 'That level is gone.' };
	const delta = input.elevation - level.elevation;
	return {
		kind: 'planned',
		document: plan.document as LayoutDocumentWallFirst,
		delta,
		movement: planArchitecturalMovement({
			geometry: input.geometry,
			scene: input.envelope.units.scene.data,
			movement: levelDatumMovement(input.levelId, delta),
			host: architecturalMovementHost(input.envelope, input.geometry),
		}),
		openingWarnings: levelDatumOpeningWarnings(
			plan.document as unknown as LayoutDocumentWallFirst,
			input.levelId,
		),
	};
}

/**
 * §6.11: how many roots rest on a Level — the ones its datum would carry. The
 * same qualifier and host as the elevation preview, read at a nominal lift;
 * which roots qualify does not depend on the distance moved.
 */
export function levelRestingCount(input: {
	readonly envelope: ProjectEnvelope;
	readonly geometry: CompiledLayoutGeometry;
	readonly levelId: string;
}): number {
	return planArchitecturalMovement({
		geometry: input.geometry,
		scene: input.envelope.units.scene.data,
		movement: levelDatumMovement(input.levelId, 0.01),
		host: architecturalMovementHost(input.envelope, input.geometry),
	}).carried.length;
}

/** The names a disclosure may use, read once from the accepted Scene. */
export function levelEntityNames(
	scene: ProjectEnvelope['units']['scene']['data'],
): Map<string, string> {
	return new Map(scene.entities.map((entity: SceneEntity) => [entity.id, entity.name] as const));
}

const STAY_WORDS: Readonly<Record<ArchitecturalMovementStay['reason'], string>> = {
	'mixed-support': 'Also rests on',
	'possible-stationary-support': 'May also rest on',
	'rests-on-stationary': 'Rests on',
	'rests-on-content-that-stays': 'Rests on',
	'group-member-stays': 'Its group stays',
	'unknown-contact': "Couldn't confirm what it rests on",
	'unresolved-support': 'Its supports depend on each other',
	'not-resting': 'Not resting on this level',
};

export type LevelCarryDisclosure = {
	/** `Carries 12 · 3 stay · 1 needs attention` */
	readonly line: string;
	/** One line per staying root, with its reason's own words. */
	readonly stays: readonly string[];
	readonly warnings: readonly string[];
};

/**
 * §6.10's disclosure line and its expansion.
 *
 * The counts are the planner's arrays, never a second classification: a root is
 * carried, stays or keeps its position exactly once. A stay reason that names a
 * support prints that support's name; the planner's own default supplies the
 * words when it names none.
 */
export function levelCarryDisclosure(
	movement: ArchitecturalMovementPlan,
	names: ReadonlyMap<string, string>,
	regionName: (id: string) => string = (id) => id,
	roomName: (id: string) => string = (id) => id,
	carry = true,
): LevelCarryDisclosure {
	const supportName = (stay: ArchitecturalMovementStay): string => {
		const support = stay.support;
		if (support === undefined) return 'something that stays';
		if (support.kind === 'root') return names.get(support.rootId) ?? 'another object';
		return support.owner.kind === 'region'
			? regionName(support.owner.id)
			: roomName(support.owner.id);
	};
	const stays = movement.stays.map((stay) => {
		const subject = names.get(stay.rootId) ?? 'It';
		const member =
			stay.member === undefined ? null : (names.get(stay.member.rootId) ?? 'another object');
		const words = STAY_WORDS[stay.reason];
		if (stay.reason === 'group-member-stays' && member !== null) {
			return `${subject} · Its group stays: ${member} also rests on ${supportName(stay)}`;
		}
		if (stay.reason === 'rests-on-stationary' || stay.reason === 'rests-on-content-that-stays') {
			return `${subject} · ${words} ${supportName(stay)}, which stays`;
		}
		if (stay.reason === 'mixed-support') {
			return `${subject} · ${words} ${supportName(stay)}, which stays`;
		}
		if (stay.reason === 'possible-stationary-support') {
			return `${subject} · ${words} ${supportName(stay)}, which stays`;
		}
		return `${subject} · ${words}`;
	});
	const warnings = movement.warnings.map((warning: ArchitecturalMovementWarning) =>
		warning.kind === 'loses-part-of-support'
			? `${names.get(warning.rootId) ?? 'It'} · Loses part of its support`
			: `${names.get(warning.rootId) ?? 'It'} · Meets the moved architecture`,
	);
	if (!carry) {
		// Carry off moves no content: every root the plan would carry is left
		// behind its floor, so it stays and needs attention alongside the plan's
		// own warnings for content that stays either way.
		const left = movement.carried.length + movement.stays.length;
		const behind = movement.carried.map(
			(id) => `${names.get(id) ?? 'It'} · Left behind as its floor moves`,
		);
		const attention = levelAttentionRoots(movement, false).length;
		return {
			line: [
				'Moves only the architecture',
				`${left} ${left === 1 ? 'thing stays' : 'things stay'} where ${left === 1 ? 'it is' : 'they are'}`,
				`${attention} ${attention === 1 ? 'needs' : 'need'} attention`,
			].join(' · '),
			stays,
			warnings: [...behind, ...warnings],
		};
	}
	const attention = levelAttentionRoots(movement, true).length;
	const line = [
		`Carries ${movement.carried.length}`,
		`${movement.stays.length} stay`,
		`${attention} ${attention === 1 ? 'needs' : 'need'} attention`,
		...(movement.keepsPosition.length === 0
			? []
			: [`${movement.keepsPosition.length} keep position`]),
	].join(' · ');
	return { line, stays, warnings };
}

/**
 * The roots the proposed movement leaves needing attention: the plan's own
 * warnings and, with carry off, every root whose floor moves without it.
 */
export function levelAttentionRoots(
	movement: ArchitecturalMovementPlan,
	carry: boolean,
): readonly string[] {
	return [
		...new Set([
			...(carry ? [] : movement.carried),
			...movement.warnings.map(({ rootId }) => rootId),
		]),
	];
}

/** The Card's facts, stamped with the one adapter id the host groups them by. */
export function levelCardFacts(facts: readonly LayoutFact[]): readonly StageCardFact[] {
	return facts.map((fact) => ({ label: fact.label, value: fact.value, fieldId: fact.fieldId }));
}

/**
 * Level operations as F.4 planners (ML5, §6.9–6.11).
 *
 * | Operation | Kind | Canonical planner |
 * | --- | --- | --- |
 * | Add a Level above or below | `layout-level-create` | `planCreateLevel` |
 * | Rename a Level | `layout-level-set` | `planSetLevel` |
 * | Delete a Level and its contents | `layout-level-remove` | `planRemoveLevel` |
 * | Move a Level datum, carrying what rests on it | `layout-level-elevation` | `planSetLevelElevation` + `planArchitecturalMovement` |
 * | Room → Add a floor above | `layout-room-floor-above` | `planAddFloorAbove` |
 *
 * Every operation is one document candidate through the one Layout gate, so
 * preview and commit are the same candidate and one Undo restores it. A datum
 * edit with carry is one compound candidate: the Layout unit and the carried
 * Scene translations install together, and one Undo restores both. Refusals
 * come only from the Layout gate or from Scene admission of the candidate; a
 * carried root is never silently dropped.
 *
 * These planners address Levels by id; they do not read the working level.
 * They stay unregistered on the Stage until the capability lift (ML8).
 */
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	planAddFloorAbove,
	planCreateLevel,
	planRemoveLevel,
	planSetLevel,
	planSetLevelElevation,
	type LevelPlan,
	type OverheadOverRoomChoice,
} from '@portfolio/layout-core/level';
import { readLayoutIdCapture } from '@portfolio/layout-core/plan';
import { materializeLayoutSourceForCapture } from '@portfolio/layout-core/kernel';
import type { LayoutDocument } from '@portfolio/layout-core/wall';
import { recordPreparedCowCandidate } from '@portfolio/layout-core/world';
import type {
	DomainPlanner,
	PlannerOutcome,
	PlannerRequest,
	PreparedCandidate,
} from '@portfolio/project-model/f4';
import type { SemanticReference } from '@portfolio/project-model/references';
import {
	levelDatumMovement,
	planArchitecturalMovement,
	type ArchitecturalMovementHost,
	type ArchitecturalMovementPlan,
} from '@portfolio/project-model/scene-planning';
import {
	canonicalUnitJson,
	replaceUnitData,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';

import { layoutPlanner, layoutSubjectReference, registerLayoutSurfaceLineage } from './precision';
import { compileLayoutGeometryNow } from './compile-context';

export const LAYOUT_LEVEL_CREATE_KIND = 'layout-level-create';
export const LAYOUT_LEVEL_SET_KIND = 'layout-level-set';
export const LAYOUT_LEVEL_REMOVE_KIND = 'layout-level-remove';
export const LAYOUT_LEVEL_ELEVATION_KIND = 'layout-level-elevation';
export const LAYOUT_ROOM_FLOOR_ABOVE_KIND = 'layout-room-floor-above';

/** The Undo label names whether content was carried (§6.10). */
export function levelElevationHistoryLabel(carried: number): string {
	return carried > 0 ? 'Move level and what rests on it' : 'Move level';
}

export type LevelPlannerOptions = {
	/**
	 * Host facts the carry qualifier cannot read itself (approved model contact,
	 * admitted ceiling fixtures, hung artwork). Without them such roots stay with
	 * `unknown-contact`, never guessed.
	 */
	readonly carryHost?: (
		source: ProjectEnvelope,
		geometry: CompiledLayoutGeometry,
	) => ArchitecturalMovementHost;
};

type Payload = Readonly<Record<string, unknown>>;

function refused(message: string, code = 'invalid-value'): PlannerOutcome<ProjectEnvelope> {
	return { kind: 'rejected', code, message, diagnostics: [] };
}

function readPayload(
	payload: unknown,
	required: readonly string[],
	optional: readonly string[] = [],
):
	| { readonly ok: true; readonly value: Payload }
	| { readonly ok: false; readonly message: string } {
	if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
		return { ok: false, message: 'A Level payload must be an object.' };
	}
	const record = payload as Payload;
	const extra = Object.keys(record).filter(
		(key) => !required.includes(key) && !optional.includes(key),
	);
	if (extra.length > 0)
		return {
			ok: false,
			message: `A Level payload cannot carry ${extra.join(', ')}.`,
		};
	const missing = required.find((key) => !(key in record));
	if (missing !== undefined)
		return { ok: false, message: `A Level payload is missing "${missing}".` };
	return { ok: true, value: record };
}

const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const finite = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value);

function addresses(
	request: PlannerRequest<ProjectEnvelope>,
	kind: 'level' | 'room',
	id: string,
): boolean {
	const targets = request.intent.targets;
	return (
		targets.length === 1 &&
		targets[0]!.domain === 'layout' &&
		targets[0]!.subject.kind === kind &&
		targets[0]!.subject.id === id
	);
}

function sceneEntityReference(id: string, contentRevision: string): SemanticReference {
	return {
		version: 1,
		domain: 'scene',
		revision: { kind: 'exact', contentRevision },
		subject: { kind: 'entity', id },
		instancePath: [],
		location: { kind: 'project-root' },
		componentId: null,
		capabilityId: null,
	};
}

type Planned = Extract<LevelPlan, { kind: 'planned' }>;

/** One prepared candidate from a gated Level plan, with an optional Scene carry. */
function levelCandidate(
	request: PlannerRequest<ProjectEnvelope>,
	kind: string,
	plan: Planned,
	subject: {
		readonly relation: 'created' | 'preserved' | 'retired';
		readonly kind: 'level' | 'room';
		readonly id: string;
		/** The Level a Room subject stands on; a Level is its own. */
		readonly levelId?: string;
	},
	created: readonly { readonly kind: string; readonly id: string }[] = [],
	carry: ArchitecturalMovementPlan | null = null,
): PlannerOutcome<ProjectEnvelope> {
	const accepted = request.snapshot.domain.source;
	const layoutRevision = accepted.units.layout.header.contentRevision;
	const sceneRevision = accepted.units.scene.header.contentRevision;
	const reference = (entry: {
		readonly kind: string;
		readonly id: string;
		readonly levelId?: string;
	}) =>
		layoutSubjectReference({
			kind: entry.kind,
			id: entry.id,
			contentRevision: layoutRevision,
			levelId: entry.kind === 'level' ? entry.id : (entry.levelId ?? plan.levelId),
		});
	recordPreparedCowCandidate(
		request.intent.operationId,
		plan.document,
		canonicalUnitJson(request.intent),
	);
	materializeLayoutSourceForCapture(plan.document);
	let source = replaceUnitData(accepted, 'layout', plan.document);
	const changes: PreparedCandidate<ProjectEnvelope>['changes'][number][] = [
		{
			kind,
			subjectIds: [subject.id, ...created.map(({ id }) => id)],
			fields: ['levels', 'walls', 'junctions', 'rooms', 'regions', 'openings', 'objects'],
		},
	];
	const correspondence: PreparedCandidate<ProjectEnvelope>['correspondence'][number][] = [
		subject.relation === 'created'
			? { relation: 'created', before: null, after: reference(subject) }
			: subject.relation === 'retired'
				? { relation: 'retired', before: reference(subject), after: null }
				: {
						relation: 'preserved',
						before: reference(subject),
						after: reference(subject),
					},
		...created.map((entry) => ({
			relation: 'created' as const,
			before: null,
			after: reference(entry),
		})),
	];
	if (carry !== null && carry.carried.length > 0) {
		const scene = accepted.units.scene.data;
		source = replaceUnitData(source, 'scene', {
			...scene,
			entities: [...carry.entities],
		});
		changes.push({
			kind: `${kind}.carry`,
			subjectIds: [...carry.carried],
			fields: ['position'],
		});
		for (const id of carry.carried) {
			const entity = sceneEntityReference(id, sceneRevision);
			correspondence.push({
				relation: 'preserved',
				before: entity,
				after: entity,
			});
		}
	}
	const candidate: PreparedCandidate<ProjectEnvelope> = {
		operationId: request.intent.operationId,
		sourceKind: UNIT_SOURCE_KIND,
		sourceVersion: UNIT_SOURCE_VERSION,
		source,
		changes,
		correspondence,
		diagnostics: [],
	};
	registerLayoutSurfaceLineage(candidate, plan.surfaceLineage);
	return { kind: 'prepared', candidate };
}

function rejectedPlan(plan: Exclude<LevelPlan, Planned>): PlannerOutcome<ProjectEnvelope> {
	return refused(plan.message, plan.code);
}

function layoutOf(request: PlannerRequest<ProjectEnvelope>): LayoutDocument {
	return request.snapshot.domain.source.units.layout.data as LayoutDocument;
}

function compiled(document: LayoutDocument): CompiledLayoutGeometry {
	return compileLayoutGeometryNow(document);
}

function createLevelPlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(
		LAYOUT_LEVEL_CREATE_KIND,
		(request) => {
			const payload = readPayload(request.intent.payload, [
				'sourceLevelId',
				'direction',
				'defaultStoreyHeight',
			]);
			if (!payload.ok) return refused(payload.message);
			const { sourceLevelId, direction, defaultStoreyHeight } = payload.value;
			if (
				!text(sourceLevelId) ||
				(direction !== 'above' && direction !== 'below') ||
				!finite(defaultStoreyHeight)
			) {
				return refused('Adding a level needs a source level, a direction and a storey height.');
			}
			if (!addresses(request, 'level', sourceLevelId)) {
				return refused(`The intent must address the level "${sourceLevelId}" it adds beside.`);
			}
			const capture = readLayoutIdCapture(request.capturedInputs);
			if (capture === null)
				return refused('The operation must capture its Layout identity before evaluation.');
			const document = layoutOf(request);
			const plan = planCreateLevel(
				document,
				compiled(document),
				{ sourceLevelId, direction, defaultStoreyHeight },
				capture,
			);
			if (plan.kind === 'rejected') return rejectedPlan(plan);
			return levelCandidate(request, LAYOUT_LEVEL_CREATE_KIND, plan, {
				relation: 'created',
				kind: 'level',
				id: plan.levelId,
			});
		},
		'document',
	);
}

function setLevelPlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(
		LAYOUT_LEVEL_SET_KIND,
		(request) => {
			const payload = readPayload(request.intent.payload, ['levelId', 'name']);
			if (!payload.ok) return refused(payload.message);
			const { levelId, name } = payload.value;
			if (!text(levelId) || typeof name !== 'string')
				return refused('Renaming a level needs its id and a name.');
			if (!addresses(request, 'level', levelId))
				return refused(`The intent must address the level "${levelId}".`);
			const plan = planSetLevel(layoutOf(request), levelId, { name });
			if (plan.kind === 'rejected') return rejectedPlan(plan);
			return levelCandidate(request, LAYOUT_LEVEL_SET_KIND, plan, {
				relation: 'preserved',
				kind: 'level',
				id: levelId,
			});
		},
		'document',
	);
}

function removeLevelPlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(
		LAYOUT_LEVEL_REMOVE_KIND,
		(request) => {
			const payload = readPayload(request.intent.payload, ['levelId']);
			if (!payload.ok) return refused(payload.message);
			const { levelId } = payload.value;
			if (!text(levelId)) return refused('Deleting a level needs its id.');
			if (!addresses(request, 'level', levelId))
				return refused(`The intent must address the level "${levelId}".`);
			const plan = planRemoveLevel(layoutOf(request), levelId);
			if (plan.kind === 'rejected') return rejectedPlan(plan);
			return levelCandidate(request, LAYOUT_LEVEL_REMOVE_KIND, plan, {
				relation: 'retired',
				kind: 'level',
				id: levelId,
			});
		},
		'document',
	);
}

function levelElevationPlanner(options: LevelPlannerOptions): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(
		LAYOUT_LEVEL_ELEVATION_KIND,
		(request) => {
			const payload = readPayload(request.intent.payload, ['levelId', 'elevation', 'carry']);
			if (!payload.ok) return refused(payload.message);
			const { levelId, elevation, carry } = payload.value;
			if (!text(levelId) || !finite(elevation) || typeof carry !== 'boolean') {
				return refused('Moving a level needs its id, a finite elevation and the carry choice.');
			}
			if (!addresses(request, 'level', levelId))
				return refused(`The intent must address the level "${levelId}".`);
			const document = layoutOf(request);
			const before = document.levels.find(({ id }) => id === levelId);
			const plan = planSetLevelElevation(document, levelId, elevation);
			if (plan.kind === 'rejected') return rejectedPlan(plan);
			const source = request.snapshot.domain.source;
			const geometry = carry && before !== undefined ? compiled(document) : null;
			const movement =
				geometry !== null && before !== undefined
					? planArchitecturalMovement({
							geometry,
							scene: source.units.scene.data,
							movement: levelDatumMovement(levelId, elevation - before.elevation),
							...(options.carryHost ? { host: options.carryHost(source, geometry) } : {}),
						})
					: null;
			return levelCandidate(
				request,
				LAYOUT_LEVEL_ELEVATION_KIND,
				plan,
				{ relation: 'preserved', kind: 'level', id: levelId },
				[],
				movement,
			);
		},
		'document',
	);
}

function floorAbovePlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(
		LAYOUT_ROOM_FLOOR_ABOVE_KIND,
		(request) => {
			const payload = readPayload(
				request.intent.payload,
				['roomId'],
				['slabThickness', 'overhead'],
			);
			if (!payload.ok) return refused(payload.message);
			const { roomId, slabThickness, overhead } = payload.value;
			if (!text(roomId)) return refused('Adding a floor above needs one room id.');
			if (slabThickness !== undefined && !finite(slabThickness))
				return refused('A slab thickness must be finite.');
			const choices: Record<string, OverheadOverRoomChoice> = {};
			if (overhead !== undefined) {
				if (typeof overhead !== 'object' || overhead === null || Array.isArray(overhead)) {
					return refused('Overhead choices must name each Region with lift or leave.');
				}
				for (const [regionId, choice] of Object.entries(overhead)) {
					if (choice !== 'lift' && choice !== 'leave')
						return refused(`Region '${regionId}' needs lift or leave.`);
					choices[regionId] = choice;
				}
			}
			if (!addresses(request, 'room', roomId))
				return refused(`The intent must address the room "${roomId}".`);
			const capture = readLayoutIdCapture(request.capturedInputs);
			if (capture === null)
				return refused('The operation must capture its Layout identity before evaluation.');
			const document = layoutOf(request);
			const geometry = compiled(document);
			const roomLevel = geometry.rooms.find((room) => room.roomId === roomId)?.floorId;
			const plan = planAddFloorAbove(
				document,
				geometry,
				{
					roomId,
					...(slabThickness !== undefined ? { slabThickness } : {}),
					...(overhead !== undefined ? { overhead: choices } : {}),
				},
				capture,
			);
			if (plan.kind === 'rejected') return rejectedPlan(plan);
			const made = plan.floorAbove!;
			return levelCandidate(
				request,
				LAYOUT_ROOM_FLOOR_ABOVE_KIND,
				plan,
				{ relation: 'preserved', kind: 'room', id: roomId, levelId: roomLevel },
				[
					...(made.levelCreated ? [{ kind: 'level', id: plan.levelId }] : []),
					...made.createdJunctionIds.map((id) => ({ kind: 'junction', id })),
					...made.createdWallIds.map((id) => ({ kind: 'wall', id })),
					{ kind: 'room', id: made.roomId },
					...(made.slabRegionId !== undefined ? [{ kind: 'region', id: made.slabRegionId }] : []),
				],
			);
		},
		'document',
	);
}

export function createLevelPlanners(
	options: LevelPlannerOptions = {},
): readonly DomainPlanner<ProjectEnvelope>[] {
	return [
		createLevelPlanner(),
		setLevelPlanner(),
		removeLevelPlanner(),
		levelElevationPlanner(options),
		floorAbovePlanner(),
	];
}

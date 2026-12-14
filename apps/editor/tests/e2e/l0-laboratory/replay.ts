/**
 * L0 · accepted-edit replay through the real F4 acceptance coordinator.
 *
 * Each step is an ordinary `AuthoringIntent` addressed by an exact F1 semantic
 * reference and accepted by the planners the Stage registers; Undo and Redo use
 * the coordinator's own history. Every accepted revision is identified by its
 * deterministic revision id, the envelope's source content id and the digest of
 * its canonical JSON, and a cold re-admission must reproduce the content id.
 */
import type { AuthoringIntent } from '@portfolio/project-model/f4';
import type { SemanticReference } from '@portfolio/project-model/references';
import { createScenePlanners } from '@portfolio/project-model/scene-planning';
import { computeEnvelopeSourceContentId, serializeProjectEnvelope, type ProjectEnvelope } from '@portfolio/project-model/units';
import {
	buildLayoutIntent,
	LAYOUT_OPENING_MEASURE_KIND,
	LAYOUT_ROOM_OVERHEAD_KIND,
	layoutSubjectReference,
} from '$lib/authoring/adapters/layout/precision';
import { createLayoutPlanners } from '$lib/authoring/adapters/layout/precision-planners';
import { createUnitCoordinator } from '../../lib/authoring/__fixtures__/unit-envelope-fixtures';
import { sha256, STUDY_EDIT_IDS } from './fixtures';

export const REPLAY_VERSION = 'l0-replay@1';

/** Deterministic, UUID-shaped revision ids: the n-th accepted install is always the same id. */
export function revisionUuid(ordinal: number): string {
	const h = sha256(`l0-revision:${ordinal}`);
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export type EditStep =
	| { readonly op: 'move-door'; readonly delta: number }
	| { readonly op: 'overhead'; readonly value: 'closed' | 'open-to-sky' }
	| { readonly op: 'practical'; readonly on: boolean }
	| { readonly op: 'undo' }
	| { readonly op: 'redo' };

/** Named sequences a run can select with `--edits`. */
export const EDIT_SEQUENCES: Readonly<Record<string, readonly EditStep[]>> = {
	none: [],
	'study-l0': [
		{ op: 'move-door', delta: 0.4 },
		{ op: 'overhead', value: 'open-to-sky' },
		{ op: 'overhead', value: 'closed' },
		{ op: 'practical', on: false },
		{ op: 'practical', on: true },
		{ op: 'undo' },
		{ op: 'undo' },
		{ op: 'redo' },
		{ op: 'redo' },
	],
};

export type RevisionRecord = {
	readonly ordinal: number;
	readonly step: string;
	readonly outcome: string;
	readonly revisionId: string;
	readonly sourceContentId: string;
	readonly canonicalSha256: string;
	/** Content id recomputed from a cold parse of the canonical JSON. */
	readonly coldSourceContentId: string;
	readonly envelope: ProjectEnvelope;
};

const describe = (step: EditStep) =>
	step.op === 'move-door'
		? `move door offset ${step.delta >= 0 ? '+' : ''}${step.delta} m`
		: step.op === 'overhead'
			? `overhead → ${step.value}`
			: step.op === 'practical'
				? `practical ${step.on ? 'on' : 'off'}`
				: step.op;

export async function replay(project: ProjectEnvelope, steps: readonly EditStep[]): Promise<RevisionRecord[]> {
	const coordinator = await createUnitCoordinator({
		baseline: project,
		planners: [...createLayoutPlanners(), ...createScenePlanners()],
		mintRevisionId: revisionUuid,
	});
	const lamp = project.units.scene.data.entities.find((entity) => entity.id === STUDY_EDIT_IDS.lamp);
	const lampIntensity = lamp?.kind === 'light' && lamp.light !== 'area' ? lamp.intensity : null;
	const records: RevisionRecord[] = [];
	const record = async (step: string, outcome: string) => {
		const current = coordinator.current();
		const canonical = serializeProjectEnvelope(current.source);
		const cold = JSON.parse(canonical) as ProjectEnvelope;
		records.push({
			ordinal: records.length,
			step,
			outcome,
			revisionId: coordinator.acceptedRevision().revisionId,
			sourceContentId: current.sourceContentId,
			canonicalSha256: sha256(canonical),
			coldSourceContentId: await computeEnvelopeSourceContentId(cold),
			envelope: current.source,
		});
	};
	await record('baseline', 'admitted');
	for (const [index, step] of steps.entries()) {
		const operationId = `l0-op-${String(index + 1).padStart(2, '0')}`;
		if (step.op === 'undo' || step.op === 'redo') {
			const outcome = step.op === 'undo' ? await coordinator.undo() : await coordinator.redo();
			if (outcome.kind !== 'restored') throw new Error(`L0 replay: ${step.op} was ${outcome.kind}`);
			await record(describe(step), outcome.kind);
			continue;
		}
		const intent = buildIntent(coordinator.current().source, coordinator.acceptedRevision(), step, operationId, lampIntensity);
		const outcome = await coordinator.accept(intent);
		if (outcome.kind !== 'accepted') throw new Error(`L0 replay: ${describe(step)} was ${outcome.kind}: ${JSON.stringify(outcome).slice(0, 400)}`);
		await record(describe(step), outcome.kind);
	}
	return records;
}

function buildIntent(
	source: ProjectEnvelope,
	revision: { readonly projectId: string; readonly revisionId: string },
	step: Exclude<EditStep, { op: 'undo' } | { op: 'redo' }>,
	operationId: string,
	lampIntensity: number | null,
): AuthoringIntent {
	const layout = source.units.layout.data;
	const levelId = layout.levels[0]!.id;
	const layoutRevision = source.units.layout.header.contentRevision;
	const common = { operationId, projectId: revision.projectId, revisionId: revision.revisionId, contentRevision: layoutRevision, levelId };
	if (step.op === 'move-door') {
		const door = layout.openings.find((opening) => opening.id === STUDY_EDIT_IDS.door);
		if (!door) throw new Error('L0 replay: the fixture has no door');
		return buildLayoutIntent({
			...common,
			kind: LAYOUT_OPENING_MEASURE_KIND,
			targets: [layoutSubjectReference({ kind: 'opening', id: door.id, contentRevision: layoutRevision, levelId })],
			payload: { openingId: door.id, field: 'offset', value: door.offset + step.delta },
		});
	}
	if (step.op === 'overhead') {
		const roomId = layout.rooms[0]!.id;
		return buildLayoutIntent({
			...common,
			kind: LAYOUT_ROOM_OVERHEAD_KIND,
			targets: [layoutSubjectReference({ kind: 'room', id: roomId, contentRevision: layoutRevision, levelId })],
			payload: { roomId, overhead: step.value },
		});
	}
	if (lampIntensity === null) throw new Error('L0 replay: the fixture has no practical');
	const target: SemanticReference = {
		version: 1,
		domain: 'scene',
		revision: { kind: 'exact', contentRevision: source.units.scene.header.contentRevision },
		subject: { kind: 'entity', id: STUDY_EDIT_IDS.lamp },
		instancePath: [],
		location: { kind: 'project-root' },
		componentId: null,
		capabilityId: null,
	};
	return {
		version: 1,
		kind: 'update-light',
		operationId,
		expectedRevision: revision,
		targets: [target],
		payload: { entityId: STUDY_EDIT_IDS.lamp, intensity: step.on ? lampIntensity : 0 },
		capturedInputs: [],
		allocatedIds: [],
	};
}

/**
 * Identity checks every replay must satisfy: each cold parse reproduces its
 * content id, each accepted edit changes content, and Undo/Redo land exactly on
 * the content a linear history model predicts.
 */
export function replayIdentityIssues(records: readonly RevisionRecord[]): string[] {
	const issues: string[] = [];
	const history: string[] = [];
	let position = -1;
	for (const r of records) {
		if (r.coldSourceContentId !== r.sourceContentId) issues.push(`${r.ordinal} ${r.step}: cold content id differs`);
		if (r.step === 'undo' || r.step === 'redo') {
			position += r.step === 'undo' ? -1 : 1;
			const expected = history[position];
			if (expected !== r.sourceContentId) issues.push(`${r.ordinal} ${r.step}: restored ${r.sourceContentId}, expected ${String(expected)}`);
			continue;
		}
		if (position >= 0 && history[position] === r.sourceContentId) issues.push(`${r.ordinal} ${r.step}: an accepted edit did not change content`);
		history.length = position + 1;
		history.push(r.sourceContentId);
		position = history.length - 1;
	}
	return issues;
}

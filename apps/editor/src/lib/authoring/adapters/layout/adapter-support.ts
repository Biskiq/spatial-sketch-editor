/**
 * Wiring between the adapter's public services and the
 * framework-free instrument controller.
 *
 * It reads the accepted F.2 Layout unit and the one canonical selection; it owns
 * no state and reaches no host internals.
 */

import {
	stageSubjectLevelId,
	stageWorkingLevelId,
} from '$lib/authoring/stage/layout-level-ownership';
import { stageLayout } from '$lib/authoring/stage/stage-adapter-host';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import type { StageAcceptOutcome } from '$lib/authoring/stage/stage-adapter-host';
import type { GestureAcquisition } from '$lib/authoring/stage/stage-adapter-host';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import type { AuthoringIntent } from '@portfolio/project-model/f4';

import {
	createLayoutInstrument,
	type LayoutGesturePort,
	type LayoutInstrument,
	type LayoutInstrumentOptions,
	type LayoutWriteOutcome,
} from './instrument';
import {
	LAYOUT_ENTITY_NAME_KIND,
	buildLayoutIntent,
	layoutSubjectOf,
	type LayoutSubject,
} from './precision';
import { layoutSubjectReference } from './drawing-planners';

function writeOutcome(outcome: StageAcceptOutcome): LayoutWriteOutcome {
	switch (outcome.kind) {
		case 'installed':
		case 'unchanged':
		case 'no-op':
			return { kind: outcome.kind };
		case 'refused':
			return { kind: 'refused', code: outcome.code, message: outcome.message };
	}
}

function port(services: StageAdapterServices): LayoutInstrumentOptions['port'] {
	return {
		accept: async (intent: AuthoringIntent) =>
			writeOutcome(await services.authoring.accept(intent)),
		acceptedRevision: () => ({
			revisionId: services.authoring.acceptedRevision().revisionId,
		}),
	};
}

function documentOf(services: StageAdapterServices): LayoutDocumentWallFirst {
	return stageLayout(services.stage.snapshot());
}

/**
 * One gesture lease per instrument instance. The host owns the lease; this port
 * only remembers the acquisition it was granted so release can never release a
 * gesture someone else now holds.
 */
function gesturePort(services: StageAdapterServices): LayoutGesturePort {
	let lease: GestureAcquisition | null = null;
	return {
		acquire() {
			if (lease !== null) {
				// A reading change can end the lease while the instrument still holds
				// the object; a spent grant must be replaced, not reported as held.
				if (lease.kind === 'granted' && lease.lease.active) return true;
				lease = null;
			}
			const evaluationId = services.stage.evaluationId();
			if (evaluationId === null) return false;
			const outcome = services.stage.acquireGesture({
				owner: 'layout-precision',
				evaluationId,
				policy: 'cancel-on-reading-change',
			});
			if (outcome.kind !== 'granted') return false;
			lease = outcome;
			return true;
		},
		release() {
			if (lease !== null && lease.kind === 'granted') lease.lease.release();
			lease = null;
		},
	};
}

/**
 * The Card's name writer for one Layout subject, delegated to the same planner.
 *
 * It deliberately takes **no host gesture lease**: the uncommitted text in the Card
 * is transient UI state, not a document proposal. A *draft* builds no intent, so a
 * draft can never enter history. Both its value and the writer it commits through
 * are rebuilt from the current accepted snapshot, so a draft can only rename the
 * current subject against the current revision, never write against the one it was
 * typed under — and the committed rename is one ordinary `layout-entity-name`
 * history entry, refused rather than applied against a stale revision. Holding the
 * lease for the draft would disable Undo on a shell keystroke while protecting no
 * history. The Dimensions/placement instruments are different: their typed values
 * are settled-fact proposals, so they do hold the lease.
 */
export function layoutNameTarget(
	services: StageAdapterServices,
	subject: LayoutSubject,
): {
	readonly value: string;
	commit(
		name: string,
	): Promise<{ kind: 'accepted' } | { kind: 'refused'; code: string; message: string }>;
} | null {
	if (subject.kind === 'object') return null;
	const document = documentOf(services);
	const value =
		subject.kind === 'wall'
			? (document.walls.find((candidate) => candidate.id === subject.id)?.name ?? '')
			: (document.openings.find((candidate) => candidate.id === subject.id)?.name ?? '');
	const snapshot = services.stage.snapshot();
	const instrument = createLayoutInstrument({
		subject,
		document,
		projectId: snapshot.acceptedRevision.projectId,
		contentRevision: snapshot.domain.unitRevisions.layout,
		port: port(services),
	});
	return {
		value,
		async commit(name: string) {
			instrument.edit('name', name);
			const outcome = await instrument.commit('name');
			instrument.dispose();
			if (outcome.kind === 'accepted') return { kind: 'accepted' };
			return {
				kind: 'refused',
				code: outcome.kind === 'refused' ? outcome.code : outcome.kind,
				message:
					outcome.kind === 'refused' || outcome.kind === 'invalid'
						? outcome.message
						: 'The name was not accepted.',
			};
		},
	};
}

/**
 * The Card's Room name writer (review pass 2 §5): the same `layout-entity-name`
 * planner Walls and Openings use, so a rename is one history entry and a blank
 * name is refused with the prior name kept.
 */
export function layoutRoomNameTarget(
	services: StageAdapterServices,
	roomId: string,
): {
	readonly value: string;
	commit(
		name: string,
	): Promise<{ kind: 'accepted' } | { kind: 'refused'; code: string; message: string }>;
} | null {
	const room = documentOf(services).rooms.find((candidate) => candidate.id === roomId);
	if (room === undefined) return null;
	return {
		value: room.name ?? '',
		async commit(name: string) {
			const trimmed = name.trim();
			if (trimmed.length === 0) {
				return {
					kind: 'refused',
					code: 'blank',
					message: 'Enter a name; an empty name is not a rename.',
				};
			}
			const snapshot = services.stage.snapshot();
			const contentRevision = snapshot.domain.unitRevisions.layout;
			const levelId = stageSubjectLevelId(snapshot, 'room', roomId);
			const outcome = await port(services).accept(
				buildLayoutIntent({
					kind: LAYOUT_ENTITY_NAME_KIND,
					operationId: globalThis.crypto.randomUUID(),
					projectId: snapshot.acceptedRevision.projectId,
					revisionId: services.authoring.acceptedRevision().revisionId,
					contentRevision,
					levelId,
					targets: [
						layoutSubjectReference({
							kind: 'room',
							id: roomId,
							contentRevision,
							levelId,
						}),
					],
					payload: { subjectKind: 'room', subjectId: roomId, name: trimmed },
				}),
			);
			return outcome.kind === 'refused'
				? { kind: 'refused', code: outcome.code, message: outcome.message }
				: { kind: 'accepted' };
		},
	};
}

/**
 * The Card's field-writer input for a selected Wall or Opening; `null` when there
 * is none. The ordinary Layout fields live on the Card and use the Dimensions
 * instrument's controller.
 */
export function layoutCardFieldsInput(
	services: StageAdapterServices,
): LayoutInstrumentOptions | null {
	const snapshot = services.stage.snapshot();
	const subject = layoutSubjectOf(services.stage.selection());
	if (subject === null || subject.kind === 'object') return null;
	return {
		subject,
		document: documentOf(services),
		projectId: snapshot.acceptedRevision.projectId,
		contentRevision: snapshot.domain.unitRevisions.layout,
		port: port(services),
		gesture: gesturePort(services),
	};
}

/**
 * The placement instrument input. Placement addresses no existing subject, so
 * it does not depend on a selection; the controller never reads its fields.
 */
export function layoutPlacementInput(services: StageAdapterServices): LayoutInstrumentOptions {
	const snapshot = services.stage.snapshot();
	const subject: LayoutSubject = layoutSubjectOf(services.stage.selection()) ?? {
		kind: 'object',
		id: '(placement)',
	};
	return {
		subject,
		document: documentOf(services),
		workingLevelId: stageWorkingLevelId(snapshot, services.stage.heightSheet?.().levelId()),
		projectId: snapshot.acceptedRevision.projectId,
		contentRevision: snapshot.domain.unitRevisions.layout,
		port: port(services),
		gesture: gesturePort(services),
	};
}

export function createCardFieldsInstrument(
	services: StageAdapterServices,
): LayoutInstrument | null {
	const input = layoutCardFieldsInput(services);
	return input === null ? null : createLayoutInstrument(input);
}

export function createPlacementInstrument(services: StageAdapterServices): LayoutInstrument {
	return createLayoutInstrument(layoutPlacementInput(services));
}

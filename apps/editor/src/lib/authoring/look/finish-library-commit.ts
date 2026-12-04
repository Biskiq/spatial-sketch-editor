/**
 * One derived Finish commit from a Library draft.
 *
 * The draft has already proved its edits; this module projects exactly one
 * assign/register intent onto the captured target and consumes the resulting
 * key. It never edits a definition or another user's Finish.
 */
import { stageSubjectLevelId } from '$lib/authoring/stage/layout-level-ownership';
import type { SemanticReference } from '@portfolio/project-model/references';
import type { SceneFinishRef } from '@portfolio/project-model/scene-planning';
import type { StageAdapterServices } from '../stage/stage-adapter-host';
import {
	libraryDraftChanged,
	predictDerivedAssign,
	type LibraryDraft,
} from '../library/library-draft';
import type { LibraryTarget } from '../library/library-target';
import { ITEM_DRAFT_MODEL_REFUSAL } from './item-draft-policy';
import {
	entityReference,
	newId,
	surfaceTargetComponent,
	surfaceTargetSubject,
	type FinishAcceptInput,
	type FinishAcceptOutcome,
	type FinishAuthoringHost,
	type PaintableSurface,
} from './finish-authoring-contract';

type CommitPorts = {
	readonly services: () => StageAdapterServices | null;
	readonly accept: (input: FinishAcceptInput) => Promise<FinishAcceptOutcome>;
	readonly noteUsed: (key: string) => void;
	readonly host: FinishAuthoringHost;
	readonly busy: () => boolean;
	readonly setBusy: (value: boolean) => void;
};

type DerivedPlan = {
	readonly kind: 'derive';
	readonly target: LibraryTarget;
	readonly allocates: boolean;
	readonly existingKey: string | null;
};

export async function commitDerivedDraft(input: {
	readonly ports: CommitPorts;
	readonly draft: LibraryDraft;
	readonly plan: DerivedPlan;
	readonly sceneRef: Exclude<SceneFinishRef, 'model-own'>;
	readonly refuse: (message: string) => void;
	readonly cancel: () => void;
}): Promise<boolean> {
	const { ports, draft, plan, sceneRef } = input;
	const target = plan.target;
	const services = ports.services();
	if (services === null) {
		input.refuse('The Stage is still opening.');
		return false;
	}
	const allocatedId = plan.allocates ? `finish:${crypto.randomUUID()}` : null;
	const snapshot = services.stage.snapshot();
	ports.setBusy(true);
	try {
		const isEntity = target.kind === 'entity';
		const intentTargets: SemanticReference[] = isEntity
			? [entityReference(services, target.entityId)]
			: [
					{
						version: 1,
						domain: 'layout',
						revision: { kind: 'exact', contentRevision: snapshot.domain.unitRevisions.layout },
						subject: surfaceTargetSubject(target.surface as PaintableSurface),
						instancePath: [],
						location: {
							kind: 'layout-location',
							levelId: stageSubjectLevelId(
								snapshot,
								surfaceTargetSubject(target.surface as PaintableSurface).kind,
								surfaceTargetSubject(target.surface as PaintableSurface).id,
							),
							structureInstancePath: [],
						},
						componentId: surfaceTargetComponent(target.surface as PaintableSurface),
						capabilityId: null,
					},
				];
		const outcome = await ports.accept({
			kind: isEntity ? 'scene-finish-assign' : 'scene-surface-finish-assign',
			payload: isEntity
				? {
						finish: sceneRef,
						entityIds: [target.entityId],
						derive: { edits: draft.edits, identity: 'reuse' },
					}
				: {
						finish: sceneRef,
						surfaces: [target.surface],
						derive: { edits: draft.edits, identity: 'reuse' },
					},
			targets: intentTargets,
			allocatedIds: allocatedId === null ? [] : [newId('scene-finish', allocatedId)],
		});
		if (outcome.kind !== 'accepted') {
			input.refuse('That change could not be made. Nothing changed.');
			return false;
		}
		const resultingKey =
			plan.existingKey ?? (allocatedId !== null ? `project:${allocatedId}` : draft.finishKey);
		ports.noteUsed(resultingKey);
		ports.host.onNotice(`Applied ${draft.name} to ${target.label} · one undo`);
		input.cancel();
		return true;
	} finally {
		ports.setBusy(false);
	}
}

export type LibraryDraftPlan =
	| { readonly kind: 'assign'; readonly target: LibraryTarget }
	| { readonly kind: 'item'; readonly target: LibraryTarget }
	| {
			readonly kind: 'derive';
			readonly target: LibraryTarget;
			readonly allocates: boolean;
			readonly existingKey: string | null;
	  }
	| { readonly kind: 'refused'; readonly message: string };

/** What Apply would write for a changed or unchanged draft, or why not. */
export function planLibraryDraft(input: {
	readonly draft: LibraryDraft;
	readonly target: LibraryTarget;
	readonly scene: ReturnType<StageAdapterServices['stage']['snapshot']>['domain']['scene'];
	readonly source: import('@portfolio/project-model/scene').SceneMaterialInstance;
	readonly entityKind: (entityId: string) => string | null;
	readonly changed: boolean;
}): LibraryDraftPlan {
	const { draft, target, scene } = input;
	if (draft.item !== undefined) {
		if (target.kind === 'entity' && input.entityKind(target.entityId) === 'model') {
			return {
				kind: 'refused',
				message: ITEM_DRAFT_MODEL_REFUSAL,
			};
		}
		return { kind: 'item', target };
	}
	if (!input.changed) {
		if (target.finishKey === draft.finishKey) {
			return {
				kind: 'refused',
				message: `${target.label} already wears ${draft.name}. Change a field or pick another surface.`,
			};
		}
		return { kind: 'assign', target };
	}
	const recipes = (scene.materialIndex?.definitions ?? new Map()) as ReadonlyMap<
		string,
		import('@portfolio/project-model/materials').Recipe
	>;
	const includesModel = target.kind === 'entity' && input.entityKind(target.entityId) === 'model';
	const prediction = predictDerivedAssign({
		materials: scene.materials,
		sourceInstance: input.source,
		edits: draft.edits,
		recipes,
		includesModel,
	});
	if (!prediction.ok) {
		return { kind: 'refused', message: prediction.message };
	}
	if (prediction.existingKey !== null && target.finishKey === prediction.existingKey) {
		return { kind: 'refused', message: `${target.label} already wears this.` };
	}
	return {
		kind: 'derive',
		target,
		allocates: prediction.allocates,
		existingKey: prediction.existingKey,
	};
}

/** The footer's Apply/Paint/Save answer, computed without a host call. */
export function draftStatusView(input: {
	readonly draft: LibraryDraft | null;
	readonly targetLabel: string | null;
	readonly plan: LibraryDraftPlan;
	readonly refusal: string | null;
	readonly busy: boolean;
}) {
	if (input.draft === null) {
		return {
			active: false,
			canApply: false,
			changed: false,
			targetLabel: null,
			reason: null,
			canPaint: false,
			paintReason: null,
			canSave: false,
			saveReason: null,
		};
	}
	const item = input.draft.item !== undefined;
	return {
		active: true,
		canApply: input.plan.kind !== 'refused' && !input.busy,
		changed: libraryDraftChanged(input.draft),
		targetLabel: input.targetLabel,
		reason: input.refusal ?? (input.plan.kind === 'refused' ? input.plan.message : null),
		canPaint: !input.busy,
		paintReason: null,
		canSave: !input.busy && item,
		saveReason: item ? null : 'Save as new is for a saved item.',
	};
}

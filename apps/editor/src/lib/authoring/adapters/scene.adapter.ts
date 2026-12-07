/**
 * The Scene adapter: the first coherent Scene editing surface.
 *
 * It registers the Scene planners with the one F.4 coordinator and contributes
 * Place, Compose and Import through the contribution points. It also publishes
 * the shared Stage mark vocabulary for a selected object: Move, Turn, a Scale point
 * disclosure and the Size ray it reveals. The same exact Position, Yaw and Size
 * values are the Card's writer. It edits no host core, route or shell module, and
 * it never writes Layout: support is consulted by the retained planner.
 *
 * The behavior lives in owned modules; this file keeps what only an adapter can: registering the planners, composing one binding per
 * bind, and dispatching each Stage entry point to the module that owns the
 * lifetime it touches. The three never share state.
 *
 * - `./scene/placement-binding`: the placement session's arm, reopen, complete,
 *  clear and rebind lifetimes, and the drawn Shape tile.
 * - `./scene/object-mark-session`: the no-task Move, Turn, Size, Lift and Form-ray
 *  gestures, each holding its own lease and submitting the same planner the Card
 *  field does.
 * - `./scene/scene-contributions`: read-only facts, marks, tasks and Card
 *  projections.
 * - `./scene/candidate-presenter`: the pure Paper preview, overlay and ghost
 *  projection of whichever proposal is live.
 */

import type {
	StageAdapterContext,
	StageAdapterFactory,
	StageAdapterServices,
	StageCandidatePreview,
	StageGhostMesh,
} from '$lib/authoring/stage/stage-adapter-host';
import type { SceneEntity } from '@portfolio/project-model/scene';
import type { StageAdapterBinding } from '$lib/authoring/stage/stage-adapter-host';
import { createProfileRevisionBinding } from './scene/profile-revision-binding';
import { createParametricBinding } from './scene/parametric-binding';
import { publishProfileRevision } from './scene/profile-revision';
import {
	NATIVE_PLACEMENT_PRIMITIVES,
	admittedPlacementDefinitions,
	nativePlacementDefinition,
} from '$lib/authoring/scene/object-definition-policy';
import {
	createFinishPlanners,
	createScenePlanners,
	createObjectDefinitionPlanner,
	createObjectDefinitionParametricPlanner,
	createArtworkPlanners,
	type NormalizedPlacementDefinition,
} from '@portfolio/project-model/scene-planning';
import { createSceneEnvironmentSetPlanner } from '@portfolio/project-model/units/planning';
import { getMaterial, materialById } from '$lib/content/materials';
import { materialTreatmentFacts } from '$lib/content/material-presentation';
import type { MaterialId } from '$lib/types/materials';
import SceneTransformInstrument from './scene/SceneTransformInstrument.svelte';
import ImportModelInstrumentLazy from './scene/import/ImportModelInstrumentLazy.svelte';
import {
	presentDrawnCandidate,
	presentGhosts,
	presentMarkOutline,
	presentOverlay,
	presentPlacementPreview,
	sceneCandidatePaperPreview,
} from './scene/candidate-presenter';
import { createObjectMarkSession } from './scene/object-mark-session';
import { createSceneGroupSession } from './scene/group-session';
import { createGroupCopyBinding } from './scene/group-copy-binding';
import { groupFreeMemberPreview } from './scene/group-preview';
import { scenePlacementDefinitions } from './scene/scene-placement-definitions';
import { createPlacementBinding } from './scene/placement-binding';
import { createRevolveRevisionBinding, publishRevolveRevision } from './scene/revolve-revision';
import { createSceneContributions } from './scene/scene-contributions';
import {
	SCENE_COMPOSE_TASK,
	SCENE_IMPORT_KIND,
	SCENE_PARAMETERS_KIND,
	SCENE_PLACE_KIND,
	SCENE_PROFILE_REVISION_KIND,
	SCENE_REPEAT_KIND,
	SCENE_REVOLVE_REVISION_KIND,
} from './scene/scene-task-ids';

const catalogueLabel = (id: MaterialId): string =>
	materialById.has(id) ? getMaterial(id).label : id;

/** One composed member's Plan outline; the session cannot import the presenter itself. */
function groupCopyOutline(
	context: StageAdapterContext,
	member: SceneEntity,
	role: StageCandidatePreview['role'],
): StageCandidatePreview | null {
	if (member.kind === 'light') {
		const preview = groupFreeMemberPreview(member, context);
		return preview === null ? null : { ...preview, role };
	}
	return sceneCandidatePaperPreview(member, context.snapshot.domain.datumMeters, undefined, role);
}

/** Capture the asynchronous native and admitted definitions once per mount. */
function primePlacementDefinitions(admitted: NormalizedPlacementDefinition[]): void {
	void Promise.all(
		NATIVE_PLACEMENT_PRIMITIVES.map((primitive) => nativePlacementDefinition(primitive)),
	).then((natives) => admitted.push(...natives));
	// The one admission: floor catalogue models and the qualified fixtures that
	// are placeable only as a group member, so Save and the planner read the same
	// set and no fixture contact is kept in a second list.
	void admittedPlacementDefinitions().then((definitions) => admitted.push(...definitions));
}

function createSceneScopePlanners() {
	return [
		createObjectDefinitionPlanner(),
		createObjectDefinitionParametricPlanner(),
		createSceneEnvironmentSetPlanner(),
		...createArtworkPlanners(),
	];
}

function openSceneParametric(
	parametric: ReturnType<typeof createParametricBinding>,
	profile: ReturnType<typeof createProfileRevisionBinding>,
	context: StageAdapterContext,
	kind: typeof SCENE_PARAMETERS_KIND | typeof SCENE_REPEAT_KIND,
	fallbackId?: string,
) {
	if (profile.active()) {
		profile.taskClosed();
		publishProfileRevision(null, profile.session);
	}
	const primary = context.selectionState().primary;
	const liveTarget = primary?.domain === 'scene' ? primary.subject.id : null;
	return parametric.open(
		kind === SCENE_PARAMETERS_KIND ? 'parameters' : 'repeat',
		liveTarget ?? fallbackId ?? null,
		primary?.componentId ?? null,
	);
}

function openSceneProfile(
	profile: ReturnType<typeof createProfileRevisionBinding>,
	context: StageAdapterContext,
	fallbackId?: string,
) {
	// The Card action opens this task for the **live** selected form. A
	// contributed task's targetRef was captured when the binding was built,
	// and a later selection does not rebuild every contribution; the
	// selection at the moment of opening is the target that was acted on.
	// `selectionState` is the canonical selection and is populated by both
	// selection paths, including `setSelection` without a plan representation.
	const primary = context.selectionState().primary;
	const liveTarget = primary?.domain === 'scene' ? primary.subject.id : null;
	const content = profile.open(
		liveTarget ?? fallbackId ?? null,
		context,
		primary?.componentId ?? null,
	);
	publishProfileRevision(content === null ? null : profile.session, profile.session);
	return content;
}

function openSceneRevolve(
	revolve: ReturnType<typeof createRevolveRevisionBinding>,
	context: StageAdapterContext,
	fallbackId?: string,
) {
	const primary = context.selectionState().primary;
	const liveTarget = primary?.domain === 'scene' ? primary.subject.id : null;
	const content = revolve.open(
		liveTarget ?? fallbackId ?? null,
		context,
		primary?.componentId ?? null,
	);
	publishRevolveRevision(content === null ? null : revolve.session, revolve.session);
	return content;
}

function closeActiveRevisions(
	profile: ReturnType<typeof createProfileRevisionBinding>,
	revolve: ReturnType<typeof createRevolveRevisionBinding>,
): void {
	if (profile.active()) {
		profile.taskClosed();
		publishProfileRevision(null, profile.session);
	}
	if (revolve.active()) {
		revolve.taskClosed();
		publishRevolveRevision(null, revolve.session);
	}
}

export const createAdapter: StageAdapterFactory = (services: StageAdapterServices) => {
	// Every planner is registered once, and the placement planner's definitions
	// are re-read for each preparation instead of being frozen at registration:
	// a native definition's metadata identity is captured asynchronously, and an
	// approved creator model becomes placeable after the adapter is already
	// mounted. The intent still carries `metadataContentId`, so a stale
	// definition refuses (`definition-changed`) rather than placing something
	// else. Built-in catalogue models enter this set only after their r186 contact
	// verification is recorded; approved creator models remain project-scoped.
	const admitted: NormalizedPlacementDefinition[] = [];
	// The planners and the group-copy preview read the same definitions.
	const sceneDefinitions = () => scenePlacementDefinitions(services, admitted);
	const planners = [
		...createSceneScopePlanners(),
		...createFinishPlanners({
			labelForMaterial: catalogueLabel,
			treatmentFacts: materialTreatmentFacts(catalogueLabel),
			materialProof: () => services.materialProofs.proof(),
			targetAnalysis: services.targetAnalysis,
		}),
		...createScenePlanners({ definitions: sceneDefinitions }),
	];
	for (const planner of planners) {
		const registration = services.authoring.registerPlanner(planner);
		if (registration.kind !== 'registered') {
			throw new Error(
				`Scene adapter planner "${planner.kind}" was refused: ${registration.reason} — ${registration.message}`,
			);
		}
	}
	primePlacementDefinitions(admitted);

	return {
		id: 'scene',
		// Handle admission refuses a grip that names anything outside this set. The
		// Scene marks name place-on-floor, set-yaw and resize-on-floor, all of which
		// are registered here; no mark introduces a fourth planner.
		plannerKinds: planners.map((planner) => planner.kind),
		requiredCapabilities: ['stage-instrument-v1'],
		bind: (context) => createSceneBinding(services, context, admitted),
	};
};

function createSceneBinding(
	services: StageAdapterServices,
	context: StageAdapterContext,
	admitted: NormalizedPlacementDefinition[],
): StageAdapterBinding {
	const placement = createPlacementBinding(services, context);
	const marks = createObjectMarkSession(services);
	const group = createSceneGroupSession(services, presentMarkOutline);
	const groupCopy = createGroupCopyBinding(services, admitted, groupCopyOutline);
	const contributions = createSceneContributions(services, context, marks, group);
	const profile = createProfileRevisionBinding(services);
	const revolve = createRevolveRevisionBinding(services);
	const parametric = createParametricBinding(services);

	function resetPlacementAndMarks(): void {
		marks.reset();
		group.reset();
		placement.selectionChanged();
	}

	return {
		...contributions,
		pointerWhenNoSelection: () => groupCopy.armed(),
		// The pointer claim is offered before host navigation and only while this
		// adapter's task owns the press (or a mark is live). A refused clamp or a
		// missing selection refuses the claim rather than starting a drag.
		pointerIntent(intent, adapterContext) {
			if (profile.active()) return profile.pointer(intent, adapterContext);
			if (revolve.active()) return revolve.pointer(intent, adapterContext);
			// An armed group copy owns the pointer outright: its preview, refusal
			// and one-release commit never mix with Place's held-release state.
			if (groupCopy.armed()) return groupCopy.pointer(intent, adapterContext);
			if (placement.pointerPrelude(intent)) return true;
			const taskKind = placement.taskKind();
			// Compose is a typed command surface. It claims no pointer: a press over
			// the Stage during Compose is ordinary navigation, never an accidental
			// move/yaw of the selected entity.
			if (taskKind === SCENE_COMPOSE_TASK) return false;
			// With no contributed task open this binding is the selection's direct
			// manipulation surface: an admitted group mark (or the group's own body)
			// claims its rigid drag, then an object or form mark claims its own.
			if (taskKind === null)
				return group.pointer(intent, adapterContext) || marks.pointer(intent, adapterContext);
			return placement.pointerInTask(intent, adapterContext);
		},
		/**
		 * Escape during a live mark gesture cancels that writer before the host
		 * unwinds the selection. No task is open, so this is reached through the
		 * host's gesture-key path, not the contributed-task key path.
		 */
		keyIntent(intent) {
			if (groupCopy.key(intent)) return true;
			if (placement.key(intent)) return true;
			if (placement.taskKind() !== null) return false;
			return group.key(intent) || marks.key(intent);
		},
		hoverIntent(intent, adapterContext) {
			// The outline task owns the surface; placement proposes no placement.
			if (profile.active() || revolve.active()) return false;
			if (groupCopy.armed()) return groupCopy.hover(intent, adapterContext);
			return placement.hover(intent, adapterContext);
		},
		// An armed group copy is a no-task tool: its ghost follows the idle
		// pointer before the first press. The Scene adapter stays the binding
		// that owns the surface, and the claim is a preview only.
		idleHoverIntent(intent, adapterContext) {
			if (profile.active() || revolve.active()) return false;
			return groupCopy.idleHover(intent, adapterContext);
		},
		selectionChanged() {
			// A mark belongs to the subject it was drawn for; a new subject's
			// descriptors replace it, and a stale refusal would name the old one.
			resetPlacementAndMarks();
		},
		// Closing the task (Esc at the shell, replacement) uses the one cancel path.
		taskClosed() {
			closeActiveRevisions(profile, revolve);
			if (parametric.active()) parametric.taskClosed();
			resetPlacementAndMarks();
			placement.taskClosed();
		},
		candidatePreview(adapterContext): readonly StageCandidatePreview[] {
			if (profile.active()) return profile.candidatePreview();
			if (revolve.active()) {
				const preview = revolve.candidatePreview();
				return preview === null ? [] : [preview];
			}
			if (groupCopy.armed()) return groupCopy.candidatePreviews(adapterContext);
			if (placement.drawing()) {
				return presentDrawnCandidate(
					placement.drawPreview(adapterContext),
					adapterContext.snapshot.domain.datumMeters,
				);
			}
			const groupOutlines = group.candidatePreviews(adapterContext);
			if (groupOutlines.length > 0) return groupOutlines;
			// Plan hides the Canvas ghost, so a mark gesture's proposal is drawn
			// there as its dashed footprint in the ghost colour.
			if (adapterContext.evaluation.settledReading === 'plan') {
				marks.prune();
				const markOutline = presentMarkOutline(adapterContext, marks.candidate());
				if (markOutline !== null) return [markOutline];
			}
			if (
				adapterContext.evaluation.settledReading !== 'plan' ||
				adapterContext.evaluation.renderedReading !== 'plan'
			)
				return [];
			return presentPlacementPreview(
				adapterContext,
				placement.view(adapterContext),
				marks.candidate(),
			);
		},
		// The captured candidate is shown through the existing overlay surface,
		// so Plan and 3D present the same pose the planner would commit.
		overlay(adapterContext) {
			if (profile.active() || revolve.active()) return [];
			if (groupCopy.armed()) return groupCopy.overlays(adapterContext);
			if (placement.drawing()) return placement.drawOverlay(adapterContext);
			return presentOverlay(adapterContext, placement.view(adapterContext));
		},
		// The candidate is drawn as the object's own body at the captured pose,
		// in the one Canvas, so Plan and 3D show what Commit will install.
		ghosts(adapterContext): readonly StageGhostMesh[] {
			if (profile.active()) {
				const candidate = profile.ghost();
				return candidate === null ? [] : [candidate];
			}
			if (revolve.active()) {
				const candidate = revolve.ghost();
				return candidate === null ? [] : [candidate];
			}
			if (parametric.active()) return parametric.ghosts();
			if (groupCopy.armed()) return groupCopy.ghosts(adapterContext);
			const object = marks.ghost(adapterContext);
			const leading: StageGhostMesh[] = [];
			if (placement.drawing()) leading.push(...placement.drawGhosts());
			// Every group member proposes its own rigid pose: the ghost set is the
			// same candidate acceptance installs, never one proxy for the group.
			leading.push(...group.ghosts(adapterContext));
			if (object !== null) leading.push(object);
			return presentGhosts(adapterContext, placement.view(adapterContext), leading);
		},
		instrument(task) {
			return openSceneInstrument(task, services, context, profile, revolve, parametric, placement);
		},
		dispose() {
			marks.reset();
			group.reset();
			groupCopy.dispose();
			placement.dispose();
			profile.dispose();
			revolve.dispose();
			parametric.dispose();
			publishProfileRevision(null, profile.session);
			publishRevolveRevision(null, revolve.session);
		},
	};
}

function openSceneInstrument(
	task: Parameters<NonNullable<StageAdapterBinding['instrument']>>[0],
	services: StageAdapterServices,
	context: StageAdapterContext,
	profile: ReturnType<typeof createProfileRevisionBinding>,
	revolve: ReturnType<typeof createRevolveRevisionBinding>,
	parametric: ReturnType<typeof createParametricBinding>,
	placement: ReturnType<typeof createPlacementBinding>,
) {
	if (task.kind === SCENE_PROFILE_REVISION_KIND) {
		if (revolve.active()) {
			revolve.taskClosed();
			publishRevolveRevision(null, revolve.session);
		}
		if (parametric.active()) parametric.taskClosed();
		return openSceneProfile(profile, context, task.targetRef?.sourceId);
	}
	if (task.kind === SCENE_REVOLVE_REVISION_KIND) {
		if (profile.active()) {
			profile.taskClosed();
			publishProfileRevision(null, profile.session);
		}
		if (parametric.active()) parametric.taskClosed();
		return openSceneRevolve(revolve, context, task.targetRef?.sourceId);
	}
	if (task.kind === SCENE_PARAMETERS_KIND || task.kind === SCENE_REPEAT_KIND) {
		if (revolve.active()) {
			revolve.taskClosed();
			publishRevolveRevision(null, revolve.session);
		}
		return openSceneParametric(parametric, profile, context, task.kind, task.targetRef?.sourceId);
	}
	closeActiveRevisions(profile, revolve);
	if (parametric.active()) parametric.taskClosed();
	if (task.kind === 'artwork-trim') return null;
	placement.openTask(task.kind);
	if (task.kind === SCENE_IMPORT_KIND) {
		return {
			summary: 'Import a model',
			view: { component: ImportModelInstrumentLazy, services },
		};
	}
	return {
		summary:
			task.kind === SCENE_PLACE_KIND
				? 'Objects'
				: task.kind === SCENE_COMPOSE_TASK
					? 'Compose'
					: 'Import model',
		view: { component: SceneTransformInstrument, services },
	};
}

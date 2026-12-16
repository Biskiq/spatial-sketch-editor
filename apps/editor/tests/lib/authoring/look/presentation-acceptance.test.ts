/**
 * X1 · Scene 26 presentation through the real acceptance coordinator.
 *
 * The accepted Scene record is the authority for presentation: one intent
 * installs it, Undo/Redo restores exact accepted content through the same
 * history, and a serialized cold reopen prepares the same accepted presentation
 * for Stage and detached Preview. Presentation-only edits touch no optical
 * product.
 */
import { describe, expect, it } from 'vitest';
import { F4_VERSION, type AuthoringIntent } from '@portfolio/project-model/f4';
import { createUnitAcceptanceProfile } from '@portfolio/project-model/units/planning';
import {
	prepareUnitRuntime,
	serializeProjectEnvelope,
	validateProjectEnvelope,
	type ProjectEnvelope
} from '@portfolio/project-model/units';
import { stylePresentationOfRecipe, STYLE_PRESETS } from '$lib/render/presentation/style/recipe';
import {
	ARCHITECTURAL_PRESENTATION,
	isArchitecturalPresentation,
	MINIATURE_PRESENTATION
} from '$lib/authoring/look/look-authoring.svelte';
import type { AcceptanceCoordinator } from '$lib/authoring/f4/acceptance-coordinator';
import {
	admitUnitProject,
	createUnitCoordinator,
	createUnitProject
} from '../__fixtures__/unit-envelope-fixtures';

const PROJECT_ID = 'project-presentation-lifecycle';
const REVISION = { projectId: PROJECT_ID, revisionId: 'revision-1' };

function intent(
	coordinator: AcceptanceCoordinator<ProjectEnvelope>,
	operationId: string,
	presentation: ReturnType<typeof stylePresentationOfRecipe>
): AuthoringIntent {
	return {
		version: F4_VERSION,
		kind: 'scene-presentation-set',
		operationId,
		expectedRevision: coordinator.current().revision,
		targets: [],
		payload: { presentation },
		capturedInputs: [],
		allocatedIds: []
	};
}

async function boot() {
	const project = await createUnitProject({ id: PROJECT_ID, name: 'Presentation', acceptedRevision: REVISION });
	const admitted = await admitUnitProject(project, REVISION);
	if (admitted.kind !== 'admitted') throw new Error('the fixture project was not admitted');
	const profile = createUnitAcceptanceProfile();
	const coordinator = await createUnitCoordinator({
		sessionEpoch: 'session-1',
		baseline: {
			revision: REVISION,
			source: project,
			canonicalJson: admitted.canonicalJson,
			sourceContentId: admitted.sourceContentId
		},
		planners: profile.planners,
		mintRevisionId: (ordinal) => `revision-${ordinal + 1}`
	});
	return coordinator;
}

const acceptedPresentation = (envelope: ProjectEnvelope) =>
	envelope.units.scene.data.environment?.presentation;

describe('X1 Scene 26 presentation acceptance lifecycle', () => {
	it('accepts Illustrated and Painterly, Undo/Redo restores exact accepted content, and Physical clears', async () => {
		const coordinator = await boot();
		const illustrated = stylePresentationOfRecipe(STYLE_PRESETS.illustrated);
		const painterly = stylePresentationOfRecipe(STYLE_PRESETS.painterly);
		expect(illustrated).not.toBeNull();
		expect(painterly).not.toBeNull();
		const initialBytes = serializeProjectEnvelope(coordinator.current().source);
		const initialContentId = coordinator.current().sourceContentId;

		const acceptedIllustrated = await coordinator.accept(intent(coordinator, 'op-illustrated', illustrated));
		expect(acceptedIllustrated.kind).toBe('accepted');
		const afterIllustrated = serializeProjectEnvelope(coordinator.current().source);
		const illustratedContentId = coordinator.current().sourceContentId;
		expect(acceptedPresentation(coordinator.current().source)).toEqual(illustrated);

		const acceptedPainterly = await coordinator.accept(intent(coordinator, 'op-painterly', painterly));
		expect(acceptedPainterly.kind).toBe('accepted');
		expect(acceptedPresentation(coordinator.current().source)).toEqual(painterly);
		const afterPainterly = serializeProjectEnvelope(coordinator.current().source);
		const painterlyContentId = coordinator.current().sourceContentId;

		const undonePainterly = await coordinator.undo();
		expect(undonePainterly.kind).toBe('restored');
		if (undonePainterly.kind === 'restored') {
			expect(undonePainterly.restoredContentId).toBe(illustratedContentId);
		}
		expect(acceptedPresentation(coordinator.current().source)).toEqual(illustrated);
		expect(serializeProjectEnvelope(coordinator.current().source)).toBe(afterIllustrated);

		const undoneIllustrated = await coordinator.undo();
		expect(undoneIllustrated.kind).toBe('restored');
		if (undoneIllustrated.kind === 'restored') {
			expect(undoneIllustrated.restoredContentId).toBe(initialContentId);
		}
		expect(serializeProjectEnvelope(coordinator.current().source)).toBe(initialBytes);
		expect(acceptedPresentation(coordinator.current().source)).toBeUndefined();

		const redoneIllustrated = await coordinator.redo();
		expect(redoneIllustrated.kind).toBe('restored');
		if (redoneIllustrated.kind === 'restored') {
			expect(redoneIllustrated.restoredContentId).toBe(illustratedContentId);
		}
		expect(serializeProjectEnvelope(coordinator.current().source)).toBe(afterIllustrated);
		expect(acceptedPresentation(coordinator.current().source)).toEqual(illustrated);

		const redonePainterly = await coordinator.redo();
		expect(redonePainterly.kind).toBe('restored');
		if (redonePainterly.kind === 'restored') {
			expect(redonePainterly.restoredContentId).toBe(painterlyContentId);
		}
		expect(serializeProjectEnvelope(coordinator.current().source)).toBe(afterPainterly);
		expect(acceptedPresentation(coordinator.current().source)).toEqual(painterly);

		const cleared = await coordinator.accept(intent(coordinator, 'op-physical', null));
		expect(cleared.kind).toBe('accepted');
		expect(acceptedPresentation(coordinator.current().source)).toBeUndefined();
		const physicalBytes = serializeProjectEnvelope(coordinator.current().source);
		const physicalIntent = intent(coordinator, 'op-physical-again', null);
		const repeat = await coordinator.accept(physicalIntent);
		expect(repeat.kind).toBe('rejected');
		if (repeat.kind === 'rejected') expect(repeat.reason).toBe('no-change');
		expect(serializeProjectEnvelope(coordinator.current().source)).toBe(physicalBytes);
	});

	it('rejects a no-op recipe and leaves saved bytes untouched', async () => {
		const coordinator = await boot();
		const painterly = stylePresentationOfRecipe(STYLE_PRESETS.painterly);
		expect((await coordinator.accept(intent(coordinator, 'op-first', painterly))).kind).toBe('accepted');
		const bytes = serializeProjectEnvelope(coordinator.current().source);
		const revision = coordinator.current().revision;
		const result = await coordinator.accept(intent(coordinator, 'op-same', painterly));
		expect(result.kind).toBe('rejected');
		if (result.kind === 'rejected') expect(result.reason).toBe('no-change');
		expect(serializeProjectEnvelope(coordinator.current().source)).toBe(bytes);
		expect(coordinator.current().revision).toEqual(revision);
	});

	it('stores presentation under SceneEnvironment and survives a cold serialized reopen', async () => {
		const coordinator = await boot();
		const painterly = stylePresentationOfRecipe(STYLE_PRESETS.painterly);
		expect((await coordinator.accept(intent(coordinator, 'op-painterly', painterly))).kind).toBe('accepted');
		const before = coordinator.current().source;
		const saved = serializeProjectEnvelope(before);
		const reopened = prepareUnitRuntime(JSON.parse(saved));
		expect(reopened.kind).toBe('ready');
		if (reopened.kind !== 'ready') return;
		expect(validateProjectEnvelope(JSON.parse(saved)).success).toBe(true);
		expect(reopened.envelope.units.scene.data.environment?.presentation).toEqual(painterly);
		expect(reopened.runtimeScene.environment?.presentation).toEqual(painterly);
		// The accepted record is the same state for Stage and Preview, and no
		// derived style layout or optical product is stored in the document.
		expect(JSON.stringify(JSON.parse(saved))).not.toContain('"marks"');
		expect(JSON.stringify(JSON.parse(saved))).not.toContain('"fragments"');
		expect(reopened.envelope.units.scene.data.environment?.presentation).toEqual(
			before.units.scene.data.environment?.presentation
		);
	});

	it('classifies architectural only for the exact zero-aperture identity record', () => {
		expect(isArchitecturalPresentation(ARCHITECTURAL_PRESENTATION)).toBe(true);
		expect(isArchitecturalPresentation(null)).toBe(false);
		expect(isArchitecturalPresentation(MINIATURE_PRESENTATION)).toBe(false);
		expect(isArchitecturalPresentation({ ...ARCHITECTURAL_PRESENTATION, focusMeters: 6 })).toBe(false);
		expect(
			isArchitecturalPresentation({
				...ARCHITECTURAL_PRESENTATION,
				sourceAngularScale: { kind: 'artistic', scale: 1 }
			})
		).toBe(false);
		expect(isArchitecturalPresentation({ ...ARCHITECTURAL_PRESENTATION, halo: 0.1 })).toBe(false);
	});

	it('accepts architectural, miniature and illustrated in one World through Undo/Redo and cold reopen', async () => {
		const coordinator = await boot();
		const illustrated = stylePresentationOfRecipe(STYLE_PRESETS.illustrated);
		const accepted: string[] = [];
		for (const [operationId, presentation] of [
			['op-arch', ARCHITECTURAL_PRESENTATION],
			['op-miniature', MINIATURE_PRESENTATION],
			['op-illustrated', illustrated]
		] as const) {
			const result = await coordinator.accept({
				version: F4_VERSION,
				kind: 'scene-presentation-set',
				operationId,
				expectedRevision: coordinator.current().revision,
				targets: [],
				payload: { presentation },
				capturedInputs: [],
				allocatedIds: []
			});
			expect(result.kind).toBe('accepted');
			accepted.push(serializeProjectEnvelope(coordinator.current().source));
		}
		expect(acceptedPresentation(coordinator.current().source)).toEqual(illustrated);

		const undone = await coordinator.undo();
		expect(undone.kind).toBe('restored');
		expect(acceptedPresentation(coordinator.current().source)).toEqual(MINIATURE_PRESENTATION);
		expect(serializeProjectEnvelope(coordinator.current().source)).toBe(accepted[1]);
		const redone = await coordinator.redo();
		expect(redone.kind).toBe('restored');
		expect(acceptedPresentation(coordinator.current().source)).toEqual(illustrated);
		expect(serializeProjectEnvelope(coordinator.current().source)).toBe(accepted[2]);

		const saved = serializeProjectEnvelope(coordinator.current().source);
		const reopened = prepareUnitRuntime(JSON.parse(saved));
		expect(reopened.kind).toBe('ready');
		if (reopened.kind !== 'ready') return;
		expect(validateProjectEnvelope(JSON.parse(saved)).success).toBe(true);
		expect(reopened.envelope.units.scene.data.environment?.presentation).toEqual(illustrated);
		expect(reopened.runtimeScene.environment?.presentation).toEqual(illustrated);
	});
});

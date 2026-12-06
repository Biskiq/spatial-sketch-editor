import type {
	StageAdapterServices,
	StageCandidatePreview,
	StageGhostMesh,
	StageInstrumentContent,
} from '$lib/authoring/stage/stage-adapter-host';
import {
	ParametricSessionController,
	publishParametricSession,
} from './parametric-session';
import SceneParametersInstrument from './SceneParametersInstrument.svelte';
import SceneRepeatInstrument from './SceneRepeatInstrument.svelte';

export type ParametricBinding = {
	readonly session: ParametricSessionController;
	active(): boolean;
	open(
		mode: 'parameters' | 'repeat',
		entityId: string | null,
		componentId?: string | null,
	): StageInstrumentContent | null;
	candidatePreview(): readonly StageCandidatePreview[];
	ghosts(): readonly StageGhostMesh[];
	taskClosed(): void;
	dispose(): void;
};

export function createParametricBinding(services: StageAdapterServices): ParametricBinding {
	const session = new ParametricSessionController(services);
	let active = false;
	let activeMode: 'parameters' | 'repeat' = 'parameters';

	return {
		session,
		active: () => active,
		open(mode, entityId, componentId = null) {
			if (active && activeMode === mode) {
				return {
					summary: mode === 'parameters' ? 'Parameters' : 'Repeat',
					view: {
						component:
							mode === 'parameters' ? SceneParametersInstrument : SceneRepeatInstrument,
						services,
					},
				};
			}
			active = true;
			activeMode = mode;
			if (!session.open(mode, entityId, componentId)) {
				active = false;
				return null;
			}
			publishParametricSession(session);
			return {
				summary: mode === 'parameters' ? 'Parameters' : 'Repeat',
				view: {
					component:
						mode === 'parameters' ? SceneParametersInstrument : SceneRepeatInstrument,
					services,
				},
			};
		},
		candidatePreview: () => [],
		ghosts: () => (active ? session.ghosts() : []),
		taskClosed() {
			const wasActive = active;
			active = false;
			if (wasActive) session.discard();
			publishParametricSession(null);
		},
		dispose() {
			active = false;
			session.dispose();
			publishParametricSession(null);
		},
	};
}

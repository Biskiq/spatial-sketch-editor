/**
 * `Work here` on a Card whose subject is on another Level (§6.5, §6.6).
 *
 * Selecting never moves the working horizon; this explicit action does, through
 * the route's one Level navigation. It writes nothing and adds no history.
 */
import {
	stageLayout,
	stageSubjectLevelId,
	stageWorkingLevelId,
	type StageAdapterServices,
	type StageCardAction,
} from '$lib/authoring/stage/stage-adapter-host';

export function workHereActions(
	services: StageAdapterServices,
	kind: 'wall' | 'room' | 'opening' | 'region',
	id: string,
): readonly StageCardAction[] {
	if (services.levels === undefined) return [];
	const snapshot = services.stage.snapshot();
	const levels = stageLayout(snapshot).levels;
	if (levels.length < 2) return [];
	const own = stageSubjectLevelId(snapshot, kind, id);
	if (own === stageWorkingLevelId(snapshot, services.stage.heightSheet?.().levelId())) return [];
	const level = levels.find((entry) => entry.id === own);
	if (level === undefined) return [];
	return [
		{
			id: 'layout-work-here',
			label: `Work here on ${level.name}`,
			compactLabel: `On ${level.name} · Work here`,
			inline: true,
			detail: `This is on ${level.name}. Moves the sheet to ${level.name} at its floor.`,
			run: async () => {
				services.levels?.navigate(own);
				return { kind: 'accepted' };
			},
		},
	];
}

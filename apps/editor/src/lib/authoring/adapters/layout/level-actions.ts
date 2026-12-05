/**
 * The Level Card's scoped actions (ML8, §6.8/§6.11).
 *
 * Go to level, the two storey writes and Delete each disclose the canonical
 * planner's consequence before the click; every run is one ordinary F.4
 * acceptance, one Undo and explicit navigation to the new Level.
 */
import { mintLayoutIdCapture } from '@portfolio/layout-core/plan';
import {
	formatLevelElevation,
	levelContents,
	planCreateLevel,
	planRemoveLevel,
} from '@portfolio/layout-core/level';
import type {
	StageAdapterServices,
	StageCardAction,
	StageCardActionOutcome,
} from '$lib/authoring/stage/stage-adapter-host';
import { stageEnvelope, stageLayout } from '$lib/authoring/stage/stage-adapter-host';
import {
	LEVEL_DEFAULT_STOREY_HEIGHT_METERS,
	levelContentsWords,
	levelCreateIntent,
	levelRemoveIntent,
	levelRestingCount,
} from './level-card';

/**
 * ML8 (§6.8, §6.11): the Level Card's scoped actions.
 *
 * Navigation and the two storey writes join the Card foot; Delete is
 * destructive, states the records it removes from the same `levelContents` the
 * planner gate re-reads, and is disabled for the last Level. Adding a storey is
 * one Layout write and one Undo, followed by explicit navigation to the new
 * Level — the planner mints its datum, so the disclosure reads its plan.
 */
export function layoutLevelActions(
	services: StageAdapterServices,
	levelId: string,
): readonly StageCardAction[] {
	const snapshot = services.stage.snapshot();
	const document = stageLayout(snapshot);
	const geometry = snapshot.domain.geometry;
	const level = document.levels.find((entry) => entry.id === levelId);
	if (level === undefined) {
		return [
			{
				id: 'layout-level-gone',
				label: 'Delete level',
				detail: 'That level is gone. Select the level again.',
				destructive: true,
				run: async () => ({ kind: 'refused', message: 'That level is gone.' }),
			},
		];
	}
	const actions: StageCardAction[] = [];
	if (services.levels !== undefined) {
		actions.push({
			id: 'layout-level-go',
			label: 'Go to level',
			inline: true,
			detail: `Moves the sheet to ${level.name} at its floor.`,
			run: async () => {
				services.levels?.navigate(levelId);
				return { kind: 'accepted' };
			},
		});
	}
	for (const direction of ['above', 'below'] as const) {
		const capture = mintLayoutIdCapture();
		const plan = planCreateLevel(
			document,
			geometry,
			{
				sourceLevelId: levelId,
				direction,
				defaultStoreyHeight: LEVEL_DEFAULT_STOREY_HEIGHT_METERS,
			},
			capture,
		);
		const created =
			plan.kind === 'planned'
				? plan.document.levels.find((entry) => entry.id === plan.levelId)
				: undefined;
		actions.push({
			id: `layout-level-add-${direction}`,
			label: direction === 'above' ? 'Add level above' : 'Add level below',
			group: 'secondary',
			disabled: plan.kind !== 'planned',
			detail:
				plan.kind !== 'planned'
					? plan.message
					: created === undefined
						? 'Adds a storey beside this level.'
						: `Adds ${created.name} at ${formatLevelElevation(created.elevation)} with no slab, then works on it.`,
			run: async (): Promise<StageCardActionOutcome> => {
				// The disclosed capture is the installed one; re-read against the
				// snapshot the intent captures, the Level navigated to is the one the
				// operation reports as created.
				const now = services.stage.snapshot();
				const installing = planCreateLevel(
					stageLayout(now),
					now.domain.geometry,
					{
						sourceLevelId: levelId,
						direction,
						defaultStoreyHeight: LEVEL_DEFAULT_STOREY_HEIGHT_METERS,
					},
					capture,
				);
				const outcome = await services.authoring.accept(
					levelCreateIntent(services, { sourceLevelId: levelId, direction, capture }),
				);
				if (outcome.kind === 'refused') return { kind: 'refused', message: outcome.message };
				if (outcome.kind !== 'installed') return { kind: 'no-op', message: 'No level was added.' };
				services.stage.notifySurfaceChange();
				const added = installing.kind === 'planned' ? installing.levelId : null;
				if (added !== null && outcome.changes?.some(({ subjectIds }) => subjectIds.includes(added)))
					services.levels?.navigate(added);
				return { kind: 'accepted' };
			},
		});
	}
	const contents = levelContents(document, levelId);
	const removable = planRemoveLevel(document, levelId);
	const resting =
		removable.kind === 'planned'
			? levelRestingCount({ envelope: stageEnvelope(snapshot), geometry, levelId })
			: 0;
	const stays =
		resting === 0
			? ''
			: ` ${resting} ${resting === 1 ? 'thing' : 'things'} resting on it ${resting === 1 ? 'stays' : 'stay'} where ${resting === 1 ? 'it is' : 'they are'}.`;
	const removedRegions = new Set(
		document.regions.filter((region) => region.levelId === levelId).map((region) => region.id),
	);
	const affectedVoids = document.voids.filter(
		(voidRecord) =>
			voidRecord.levelId !== levelId &&
			voidRecord.cuts.some((regionId) => removedRegions.has(regionId)),
	);
	const removedOpenings = affectedVoids.filter((voidRecord) =>
		voidRecord.cuts.every((regionId) => removedRegions.has(regionId)),
	).length;
	const retargetedOpenings = affectedVoids.length - removedOpenings;
	const lostTargets =
		affectedVoids.length === 0
			? ''
			: ` ${[
					removedOpenings === 0
						? null
						: `${removedOpenings} ${removedOpenings === 1 ? 'opening on another level is' : 'openings on other levels are'} removed with it`,
					retargetedOpenings === 0
						? null
						: `${retargetedOpenings} ${retargetedOpenings === 1 ? 'opening on another level loses' : 'openings on other levels lose'} a target`,
				]
					.filter((part): part is string => part !== null)
					.join('; ')}.`;
	actions.push({
		id: 'layout-level-delete',
		label: 'Delete level',
		destructive: true,
		confirmInCard: true,
		disabled: removable.kind !== 'planned',
		detail:
			removable.kind !== 'planned'
				? removable.message
				: `Deletes ${level.name} and its ${levelContentsWords(contents, geometry, levelId).replaceAll(' · ', ', ')}.${stays}${lostTargets}`,
		run: async (): Promise<StageCardActionOutcome> => {
			const outcome = await services.authoring.accept(levelRemoveIntent(services, levelId));
			if (outcome.kind === 'refused') return { kind: 'refused', message: outcome.message };
			services.stage.notifySurfaceChange();
			return outcome.kind === 'no-op'
				? { kind: 'no-op', message: 'The level was already gone.' }
				: { kind: 'accepted' };
		},
	});
	return actions;
}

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
import { stageLayout } from '$lib/authoring/stage/stage-adapter-host';
import {
	LEVEL_DEFAULT_STOREY_HEIGHT_METERS,
	levelCreateIntent,
	levelRemoveIntent,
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
		const plan = planCreateLevel(
			document,
			geometry,
			{
				sourceLevelId: levelId,
				direction,
				defaultStoreyHeight: LEVEL_DEFAULT_STOREY_HEIGHT_METERS,
			},
			mintLayoutIdCapture(),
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
				const before = new Set(stageLayout(services.stage.snapshot()).levels.map(({ id }) => id));
				const outcome = await services.authoring.accept(
					levelCreateIntent(services, { sourceLevelId: levelId, direction }),
				);
				if (outcome.kind === 'refused') return { kind: 'refused', message: outcome.message };
				services.stage.notifySurfaceChange();
				const added = stageLayout(services.stage.snapshot()).levels.find(
					(entry) => !before.has(entry.id),
				);
				if (added !== undefined) services.levels?.navigate(added.id);
				return outcome.kind === 'no-op'
					? { kind: 'no-op', message: 'No level was added.' }
					: { kind: 'accepted' };
			},
		});
	}
	const contents = levelContents(document, levelId);
	const removable = planRemoveLevel(document, levelId);
	actions.push({
		id: 'layout-level-delete',
		label: 'Delete level',
		destructive: true,
		confirmInCard: true,
		disabled: removable.kind !== 'planned',
		detail:
			removable.kind !== 'planned'
				? removable.message
				: `Deletes ${level.name} and its ${levelContentsWords(contents)}. What rests on it stays where it is.`,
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

/** `3 spaces, 14 walls, 1 slab` for the delete disclosure (§6.11). */
function levelContentsWords(contents: ReturnType<typeof levelContents>): string {
	const words = [
		`${contents.spaces} ${contents.spaces === 1 ? 'space' : 'spaces'}`,
		`${contents.walls} ${contents.walls === 1 ? 'wall' : 'walls'}`,
		...(contents.openings === 0
			? []
			: [`${contents.openings} ${contents.openings === 1 ? 'opening' : 'openings'}`]),
		...(contents.regions === 0
			? []
			: [`${contents.regions} ${contents.regions === 1 ? 'region' : 'regions'}`]),
		...(contents.objects === 0
			? []
			: [`${contents.objects} ${contents.objects === 1 ? 'object' : 'objects'}`]),
	];
	return words.join(', ');
}

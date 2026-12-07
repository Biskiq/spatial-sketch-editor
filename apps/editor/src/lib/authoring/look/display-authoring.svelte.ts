/**
 * The display response's authoring half: preview without writing, then one accepted
 * commit through the Scene environment write the Look authoring already owns.
 *
 * Minimal functional controls only (owner ruling, December 6): this is the behaviour
 * the eventual unified Environment design will present, not that design.
 */
import {
	SCENE_REPRODUCTION_EV_MAX,
	SCENE_REPRODUCTION_EV_MIN,
	type SceneEnvironment,
	type SceneReproduction,
} from '@portfolio/project-model/units';
import { SCENE_REPRODUCTION_SET_KIND } from '@portfolio/project-model/units/planning';

type DisplayWrite = (
	kind: string,
	payload: { kind: string; exposureEV?: number },
) => Promise<boolean>;

export function createDisplayAuthoring(input: {
	readonly environment: () => SceneEnvironment | undefined;
	readonly write: DisplayWrite;
	readonly busy: () => boolean;
	/** Cancel a competing Sky gesture before a commit. */
	readonly cancelGesture: () => void;
}) {
	/** An uncommitted preview; `value: undefined` previews Calibrated. */
	let preview = $state.raw<{ value: SceneReproduction | undefined } | null>(null);
	const shown = $derived(preview === null ? input.environment()?.reproduction : preview.value);
	const clamp = (value: number): number =>
		Math.min(SCENE_REPRODUCTION_EV_MAX, Math.max(SCENE_REPRODUCTION_EV_MIN, value));

	return {
		/** The display response the World shows now: the preview, else the accepted recipe. */
		get shown(): SceneReproduction | undefined {
			return shown;
		},
		/** Preview without writing. */
		preview(next: SceneReproduction | undefined): void {
			if (!input.busy()) preview = { value: next };
		},
		cancel(): void {
			preview = null;
		},
		/**
		 * Commit as one accepted operation, so Undo restores the previous recipe
		 * byte-identically. `undefined` selects Calibrated and removes only the recipe;
		 * every optical producer stays as it was. With no argument, commits the preview.
		 */
		async commit(...args: [] | [SceneReproduction | undefined]): Promise<void> {
			if (args.length === 0 && preview === null) return;
			const wanted = args.length === 0 ? preview?.value : args[0];
			input.cancelGesture();
			const accepted = input.environment()?.reproduction;
			if (
				wanted?.kind === accepted?.kind &&
				(wanted === undefined || wanted.exposureEV === accepted?.exposureEV)
			) {
				preview = null;
				return;
			}
			preview = { value: wanted };
			await input.write(
				SCENE_REPRODUCTION_SET_KIND,
				wanted === undefined
					? { kind: 'calibrated' }
					: { kind: wanted.kind, exposureEV: clamp(wanted.exposureEV) },
			);
			preview = null;
		},
	};
}

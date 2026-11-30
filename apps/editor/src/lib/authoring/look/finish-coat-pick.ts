/**
 * The one colour-coat Pick a Finish arms.
 *
 * A literal coat arms a literal colour; a palette slot arms only when the
 * project resolves it now. No write, no fallback.
 */
import type { Recipe } from '@portfolio/project-model/materials';
import type { SceneMaterialInstance } from '@portfolio/project-model/scene';
import { coatColourOf } from '@portfolio/project-model/scene-planning';
import { colourKey, type PaintColour } from './paint-pick';

export function coatColourPick(
	instance: SceneMaterialInstance,
	recipes: ReadonlyMap<string, Recipe> | undefined,
	resolves: (key: string) => boolean,
): PaintColour | null {
	const colour = coatColourOf(instance, recipes);
	if (colour === null) return null;
	const pick: PaintColour =
		typeof colour === 'string'
			? { kind: 'literal', hex: colour }
			: { kind: 'slot', slotId: colour.slot };
	if (pick.kind === 'slot' && !resolves(colourKey(pick))) return null;
	return pick;
}

/** Arm the coat colour a Finish already reads, if the project resolves it. */
export function createCoatArmer(input: {
	readonly scene: () => {
		readonly materialIndex?: { readonly definitions?: ReadonlyMap<string, Recipe> };
	} | null;
	readonly hasCoat: () => boolean;
	readonly resolves: (key: string) => boolean;
	readonly label: (pick: PaintColour) => string;
	readonly arm: (pick: PaintColour) => void;
	readonly notice: (message: string) => void;
}) {
	return (instance: SceneMaterialInstance | null | undefined): boolean => {
		if (!input.hasCoat() || instance === null || instance === undefined) return false;
		const pick = coatColourPick(
			instance,
			input.scene()?.materialIndex?.definitions,
			input.resolves,
		);
		if (pick === null) return false;
		input.arm(pick);
		input.notice(`Paint · ${input.label(pick)}`);
		return true;
	};
}

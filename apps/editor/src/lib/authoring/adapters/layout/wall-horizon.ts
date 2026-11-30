/**
 * §6.3: in Phase 1 a Wall starts on a Level datum, never in the air above one.
 * The refusal names the Levels the creator can move to, so it is a route rather
 * than a rule — with one Level that is simply its own name.
 */
export function wallHorizonRefusalFor(stage: {
	readonly heightSheet?: () => { height(): number };
	readonly snapshot: () => {
		readonly domain: { readonly levels: readonly { readonly name: string }[] };
	};
}): string | null {
	const heightMeters = stage.heightSheet?.().height() ?? 0;
	if (Math.abs(heightMeters) <= 1e-9) return null;
	const names = stage
		.snapshot()
		.domain.levels.slice(0, 2)
		.map((level) => level.name);
	const where = names.length === 0 ? 'a level' : names.join(' or ');
	return `Walls start on a level's floor until raised walls are available. Move the sheet to ${where}.`;
}

/**
 * X1 · the session's presentation choice.
 *
 * A style is a **comparison of the same accepted World**, so it lives for the
 * session and is never written to the document. Stage and Preview read this one
 * value, which is why both surfaces show the same treatment without a second
 * authority. Selecting `null` is the physical presentation.
 */
import { STYLE_PRESETS, normalizeStyleRecipe, type StyleChoice, type StyleKind } from './recipe';

class StyleSession {
	choice = $state<StyleChoice>(null);

	select(kind: StyleKind | null): void {
		this.choice = kind === null ? null : normalizeStyleRecipe(STYLE_PRESETS[kind]);
	}

	set(choice: StyleChoice): void {
		this.choice = choice === null ? null : normalizeStyleRecipe(choice);
	}
}

export const styleSession = new StyleSession();

/** A creator-facing name for the active treatment, or `Physical`. */
export function styleLabel(choice: StyleChoice): string {
	return choice === null ? 'Physical' : choice.kind === 'illustrated' ? 'Illustrated' : 'Painterly';
}

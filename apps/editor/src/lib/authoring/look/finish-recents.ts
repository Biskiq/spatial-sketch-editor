/** Recents for Paint: references only, one preference write per use. */
import type { PaintPreferences } from './paint-preferences';
import { rememberColour, rememberKey } from './paint-preferences';
import type { PaintColour } from './paint-pick';

export function createPaintRecents(input: {
	readonly prefs: () => PaintPreferences;
	readonly save: (prefs: PaintPreferences) => void;
}): {
	noteUsed: (key: string) => void;
	noteUsedColour: (colour: PaintColour) => void;
} {
	return {
		noteUsed: (key) => {
			if (key !== 'model-own') input.save(rememberKey(input.prefs(), key));
		},
		noteUsedColour: (colour) => input.save(rememberColour(input.prefs(), colour)),
	};
}

/**
 * The Layout readings' own Escape rungs: the Room strip, Lift and Slice.
 *
 * They live together because they share one rule — the deepest open reading
 * folds first, and a claimed or already-closed reading passes the step on.
 * Keeping them here holds the keyboard's built-in ladder to its budget without
 * giving the readings a second dispatch.
 */
import type { EscapeContext, EscapeResult } from '../../workspace/protocol';
import type { StageKeyboardInput } from './stage-keyboard';

type ReadingEscapeInput = Pick<
	StageKeyboardInput,
	| 'liftActive'
	| 'putBackLift'
	| 'sliceActive'
	| 'putBackSlice'
	| 'roomUnrollActive'
	| 'putBackRoomUnroll'
>;

/** R — the Room strip folds before Lift and Slice. */
export function roomUnrollRung(
	input: ReadingEscapeInput,
	{ claimed }: EscapeContext,
): EscapeResult {
	if (claimed || input.roomUnrollActive?.() !== true) return 'pass';
	input.putBackRoomUnroll?.();
	return 'handled';
}

export function liftRung(input: ReadingEscapeInput, { claimed }: EscapeContext): EscapeResult {
	if (claimed || !input.liftActive()) return 'pass';
	input.putBackLift();
	return 'handled';
}

export function sliceRung(input: ReadingEscapeInput, { claimed }: EscapeContext): EscapeResult {
	if (claimed || !input.sliceActive()) return 'pass';
	input.putBackSlice();
	return 'handled';
}

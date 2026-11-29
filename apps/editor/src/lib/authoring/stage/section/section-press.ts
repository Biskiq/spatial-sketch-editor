/**
 * The Section's press guard (SL3c, B.8).
 *
 * Runs in the input arbiter before any adapter, task or tool gesture. A press
 * that begins on the presented sheet is a reading press:
 *
 * - a task, an armed editing tool or a drawing tool is refused in words;
 * - a plain Select press selects its source in place and is refused too, so
 *   the same press can never become a drag that authors geometry or history.
 *
 * Returns true when it owned the press.
 */
import { SECTION_EDIT_REFUSAL } from './section-contracts';
import type { StageFacade, StageSourceHit } from '../stage-facade';
import { sectionSheetCoversCssNow } from './section-resolved';

export function sectionPressClaim(input: {
	readonly stage: StageFacade;
	readonly evaluationId: string;
	readonly css: readonly [number, number];
	readonly shift: boolean;
	readonly armedHostTool: string | null;
	readonly task: unknown;
	refuse(): void;
	notice(message: string): void;
	selectHit(hit: StageSourceHit, tap?: { readonly additive?: boolean }): void;
}): boolean {
	if (!sectionSheetCoversCssNow(input.css)) return false;
	if (input.task !== null || (input.armedHostTool !== null && input.armedHostTool !== 'select')) {
		input.refuse();
		input.notice(SECTION_EDIT_REFUSAL);
		return true;
	}
	const hit = input.stage.resolveSourceHit({
		evaluationId: input.evaluationId,
		css: input.css,
	});
	if (hit.kind === 'resolved') {
		input.notice('');
		input.selectHit(hit.hit, { additive: input.shift });
	} else if (hit.kind === 'refused') {
		input.notice(hit.message);
	}
	input.refuse();
	return true;
}

/** Bind the arbiter's ports to one pointer event, so the route adds no body. */
export function sectionPressClaimForEvent(
	input: {
		readonly facade: () => StageFacade | null;
		readonly stageCss: (event: PointerEvent) => readonly [number, number];
		readonly armedHostTool: () => string | null;
		readonly task: () => unknown;
		readonly press: { refuse(pointerId: number): void };
		readonly onNotice: (message: string) => void;
		readonly selectHit: (hit: StageSourceHit, tap?: { readonly additive?: boolean }) => void;
	},
	event: PointerEvent,
): boolean {
	const stage = input.facade();
	const evaluationId = stage?.evaluationId() ?? null;
	if (stage === null || evaluationId === null) return false;
	return sectionPressClaim({
		stage,
		evaluationId,
		css: input.stageCss(event),
		shift: event.shiftKey,
		armedHostTool: input.armedHostTool(),
		task: input.task(),
		refuse: () => input.press.refuse(event.pointerId),
		notice: input.onNotice,
		selectHit: input.selectHit,
	});
}

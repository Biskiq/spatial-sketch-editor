/**
 * The Section's press guard (SL3c, B.8, B.9).
 *
 * Runs in the input arbiter before any adapter, task or tool gesture. A press
 * that begins on the **visible** sheet is a reading press:
 *
 * - a task, an armed editing tool or a drawing tool is refused in words;
 * - a plain Select press selects its source in place and is refused too, so
 *   the same press can never become a drag that authors geometry or history.
 *
 * "Visible" is the same question the pick asks: the pointer's ray must reach
 * the sheet plane from the removed side, inside the Face rect. A back-side
 * sheet is not drawn, so it owns no press. The press also yields to content the
 * existing pick arbitration places **nearer** than the sheet: a model in front
 * of the vellum is what the creator sees, and it keeps its presses. Blank
 * vellum is opaque: when nothing is nearer, the sheet still claims the press.
 *
 * Returns true when it owned the press.
 */
import { pointerRay, type ViewportEvaluation } from '@portfolio/camera-core/viewport';
import { SECTION_EDIT_REFUSAL } from './section-contracts';
import type { StageFacade, StageSourceHit } from '../stage-facade';
import {
	presentedSectionNow,
	sectionLocalHitAtCssOf,
	type PresentedSection,
} from './section-resolved';

/** A hit this much nearer than the sheet is in front of it. */
const NEARER_CONTENT_METERS = 1e-3;

/** The ray distance of a world point, through the evaluation's own ray. */
function rayDepthAt(
	worldPoint: readonly [number, number, number],
	css: readonly [number, number],
	evaluation: ViewportEvaluation,
): number | null {
	const ray = pointerRay(
		[css[0] + evaluation.rect.left, css[1] + evaluation.rect.top],
		evaluation,
		evaluation.token,
	);
	if (ray.kind !== 'ray') return null;
	const origin = ray.ray.origin;
	const direction = ray.ray.direction;
	return (
		(worldPoint[0] - origin[0]) * direction[0] +
		(worldPoint[1] - origin[1]) * direction[1] +
		(worldPoint[2] - origin[2]) * direction[2]
	);
}

export function sectionPressClaim(input: {
	readonly stage: StageFacade;
	readonly evaluation: ViewportEvaluation;
	readonly evaluationId: string;
	readonly css: readonly [number, number];
	readonly coarse: boolean;
	readonly shift: boolean;
	readonly armedHostTool: string | null;
	readonly task: unknown;
	/** Test seam: the presented Section, defaulting to the live mirror. */
	readonly section?: PresentedSection | null;
	refuse(): void;
	notice(message: string): void;
	selectHit(hit: StageSourceHit, tap?: { readonly additive?: boolean }): void;
}): boolean {
	const section = input.section === undefined ? presentedSectionNow() : input.section;
	if (section === null) return false;
	const sheet = sectionLocalHitAtCssOf(
		section,
		input.css,
		input.evaluation,
		input.evaluation.token,
	);
	if (sheet === null) return false;
	// The same arbitration the pick uses decides what is in front of the sheet.
	const pick = input.stage.resolvePick({
		evaluationId: input.evaluationId,
		css: input.css,
		purpose: 'select',
		tool: null,
		coarse: input.coarse,
	});
	if (pick.kind === 'resolved' || pick.kind === 'refused') {
		const depth = rayDepthAt(pick.hit.worldPoint, input.css, input.evaluation);
		if (depth !== null && depth < sheet.depthMeters - NEARER_CONTENT_METERS) return false;
	}
	if (input.task !== null || (input.armedHostTool !== null && input.armedHostTool !== 'select')) {
		input.refuse();
		input.notice(SECTION_EDIT_REFUSAL);
		return true;
	}
	if (pick.kind === 'resolved') {
		input.notice('');
		input.selectHit(pick.hit, { additive: input.shift });
	} else if (pick.kind === 'refused') {
		input.notice(pick.message);
	} else if (pick.kind === 'failed') {
		// A stale or invalid point is not evidence that the sheet owns the press.
		return false;
	}
	input.refuse();
	return true;
}

/** Bind the arbiter's ports to one pointer event, so the route adds no body. */
export function sectionPressClaimForEvent(
	input: {
		readonly facade: () => StageFacade | null;
		readonly evaluation: () => ViewportEvaluation | null;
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
	const evaluation = input.evaluation();
	if (stage === null || evaluation === null) return false;
	const evaluationId = stage.evaluationId();
	if (evaluationId === null) return false;
	return sectionPressClaim({
		stage,
		evaluation,
		evaluationId,
		css: input.stageCss(event),
		coarse: event.pointerType !== 'mouse',
		shift: event.shiftKey,
		armedHostTool: input.armedHostTool(),
		task: input.task(),
		refuse: () => input.press.refuse(event.pointerId),
		notice: input.onNotice,
		selectHit: input.selectHit,
	});
}

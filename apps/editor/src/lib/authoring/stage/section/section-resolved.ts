/**
 * The presented Section, for consumers that are not Svelte components (D.2, D.3).
 *
 * The reading is session state owned by the Slice host. The pick provider is a
 * plain module created by the adapter factory, so it cannot read a route's
 * `$derived` value; this mirror is the same shape `resolvedSlice` already uses:
 * the host writes the one value, and `layout.adapter.ts` reads it on the pointer.
 *
 * It also owns the two cheap pointer questions the input and pick paths ask:
 * whether a press lands on the sheet, and how deep the sheet is along the
 * pointer's ray (the B.9 occluder).
 */
import {
	pointerRay,
	type ViewportEvaluation,
	type ViewportEvaluationToken,
} from '@portfolio/camera-core/viewport';
import type { SectionEvaluation } from '@portfolio/layout-core/world';
import {
	sectionRayOnPlane,
	sectionRayOnSheet,
	sectionSheetContains,
	type SectionFaceRect,
	type SectionFrame,
	type SectionSheetRayHit,
} from './section-frame';

/** The live Section as the Canvas draws it. */
export type PresentedSection = {
	readonly evaluation: SectionEvaluation;
	readonly frame: SectionFrame;
	readonly face: SectionFaceRect;
	/** The sheet's projected quad in Stage-local CSS, or null while unprojectable. */
	readonly css: readonly (readonly [number, number])[] | null;
	/** Sources whose hidden ink is the selection's x-ray (O-4). */
	readonly xrayIds: ReadonlySet<string>;
};

let current: PresentedSection | null = null;

/** Called by the Slice host whenever its presented Section changes, including to null. */
export function setPresentedSection(section: PresentedSection | null): void {
	current = section;
}

/** The live Section, exactly as the Canvas received it; null when Section is off. */
export function presentedSectionNow(): PresentedSection | null {
	return current;
}

/** Even-odd point-in-polygon, on the projected sheet quad. */
function quadContains(
	quad: readonly (readonly [number, number])[],
	css: readonly [number, number],
): boolean {
	let inside = false;
	for (
		let index = 0, previous = quad.length - 1;
		index < quad.length;
		previous = index, index += 1
	) {
		const a = quad[index]!;
		const b = quad[previous]!;
		const spans = a[1] > css[1] !== b[1] > css[1];
		if (!spans) continue;
		const x = ((b[0] - a[0]) * (css[1] - a[1])) / (b[1] - a[1]) + a[0];
		if (css[0] < x) inside = !inside;
	}
	return inside;
}

/** Whether a Stage-local press lands on the presented sheet. */
export function sectionSheetCoversCssNow(css: readonly [number, number]): boolean {
	const section = current;
	if (section === null || section.css === null) return false;
	return quadContains(section.css, css);
}

function rayOf(
	css: readonly [number, number],
	evaluation: ViewportEvaluation,
	token: ViewportEvaluationToken,
) {
	const result = pointerRay(
		[css[0] + evaluation.rect.left, css[1] + evaluation.rect.top],
		evaluation,
		token,
	);
	return result.kind === 'ray' ? result.ray : null;
}

/** A front-side ray hit on the sheet's face, in Stage-local CSS. */
export function sectionSheetHitAtCss(
	css: readonly [number, number],
	evaluation: ViewportEvaluation,
	token: ViewportEvaluationToken,
): SectionSheetRayHit | null {
	const section = current;
	if (section === null) return null;
	const ray = rayOf(css, evaluation, token);
	return ray === null ? null : sectionRayOnSheet(section.frame, section.face, ray);
}

/**
 * The ray distance to the sheet when the pointer is over it from the removed
 * side, or null for a blank/back-side ray. `resolveStagePick` uses it as the
 * opaque occluder depth (B.9).
 */
export function sectionOccluderDepthAtCss(
	css: readonly [number, number],
	evaluation: ViewportEvaluation,
	token: ViewportEvaluationToken,
): number | null {
	const hit = sectionSheetHitAtCss(css, evaluation, token);
	return hit !== null && hit.frontSide ? hit.depthMeters : null;
}

/** The local `(u, v)` of a front-side press, for the Section pick. */
export function sectionLocalHitAtCssOf(
	section: PresentedSection,
	css: readonly [number, number],
	evaluation: ViewportEvaluation,
	token: ViewportEvaluationToken,
): SectionSheetRayHit | null {
	if (section.css === null) return null;
	const ray = rayOf(css, evaluation, token);
	if (ray === null) return null;
	const plane = sectionRayOnPlane(section.frame, ray);
	if (plane === null || !plane.frontSide) return null;
	if (!sectionSheetContains(section.face, plane.u, plane.v)) return null;
	return plane;
}

export function sectionLocalHitAtCss(
	css: readonly [number, number],
	evaluation: ViewportEvaluation,
	token: ViewportEvaluationToken,
): SectionSheetRayHit | null {
	const section = current;
	return section === null ? null : sectionLocalHitAtCssOf(section, css, evaluation, token);
}

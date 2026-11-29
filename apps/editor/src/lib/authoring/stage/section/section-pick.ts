/**
 * Section pick and its composition with the Layout provider (SL3c, D.2, B.8, B.9).
 *
 * The pick runs in the sheet's local `(u, v)`: fills by containment of the
 * pointer's plane point, strokes by CSS distance between projected segments.
 * It ranks by the drawn treatment's layer (symbol > cut > projected > hidden >
 * revealed x-ray > Space fill), then by distance, and returns the fragment's
 * own source ref so selection, marks and tools address the real source.
 *
 * The exact predicate is per candidate, but the candidate set is not the whole
 * sheet: a grid over fragment boxes (`section-pick-index.ts`) is built once per
 * evaluation and queried within the pick radius. It is a broad phase only; the
 * linear scan remains the fallback when the sheet cannot be projected.
 *
 * A `tool` query on the sheet is a refusal: the Section is a reading. The
 * pressure's press guard stops the adapters' gestures before they start; this
 * refusal covers an armed tool's own target query.
 */
import {
	projectWorld,
	type ViewportEvaluation,
	type ViewportEvaluationToken,
} from '@portfolio/camera-core/viewport';
import type { SectionEvaluation, SectionVec2 } from '@portfolio/layout-core/world';
import type { StageAdapterContext, StageDomainPick, StagePickQuery } from '../stage-facade';
import {
	sectionLocalHitAtCssOf,
	presentedSectionNow,
	type PresentedSection,
} from './section-resolved';
import { sectionWorldPoint, type SectionSheetRayHit } from './section-frame';
import { PLAN_HIT_TOLERANCE_CSS_PX } from '../../layout/plan-pick-geometry';
import { SECTION_EDIT_REFUSAL } from './section-contracts';
import {
	closestOnSegment,
	contains,
	createSectionPickIndex,
	layerOf,
	segmentsOf,
	type LocalProjection,
	type SectionPickCandidate,
	type SectionPickIndex,
} from './section-pick-index';

const SECTION_COARSE_TOLERANCE_CSS_PX = 44;
/**
 * The grid's radius comes from the sheet's CSS scale per metre. A projection is
 * affine only locally, so widen the broad phase and let the exact CSS distance
 * test decide; a wider radius costs candidates, a narrower one loses hits.
 */
const PICK_RADIUS_SAFETY = 1.5;

type Candidate = SectionPickCandidate & { readonly depthMeters: number };

function projected(
	local: SectionVec2,
	section: PresentedSection,
	evaluation: ViewportEvaluation,
	token: ViewportEvaluationToken,
): readonly [number, number] | null {
	const world = sectionWorldPoint(section.frame, local[0], local[1]);
	const point = projectWorld(world, evaluation, token);
	return point.kind === 'projected'
		? [point.css[0] - evaluation.rect.left, point.css[1] - evaluation.rect.top]
		: null;
}

const indexes = new WeakMap<
	SectionEvaluation,
	{ readonly xrayIds: ReadonlySet<string>; readonly index: SectionPickIndex | null }
>();

/** The grid is a function of the evaluation and the x-ray set, not the pointer. */
function pickIndexFor(section: PresentedSection): SectionPickIndex | null {
	const cached = indexes.get(section.evaluation);
	if (cached !== undefined && cached.xrayIds === section.xrayIds) return cached.index;
	const index = createSectionPickIndex(section.evaluation, section.xrayIds);
	indexes.set(section.evaluation, { xrayIds: section.xrayIds, index });
	return index;
}

/** The shipped linear scan; also the fallback when the sheet is unprojectable. */
function candidatesLinear(
	css: readonly [number, number],
	section: PresentedSection,
	query: StagePickQuery,
	evaluation: ViewportEvaluation,
	token: ViewportEvaluationToken,
	localHit: SectionSheetRayHit,
): Candidate[] {
	const local: SectionVec2 = [localHit.u, localHit.v];
	const tolerance = query.coarse ? SECTION_COARSE_TOLERANCE_CSS_PX : PLAN_HIT_TOLERANCE_CSS_PX;
	const candidates: Candidate[] = [];
	for (const fragment of section.evaluation.fragments) {
		const xray = section.xrayIds.has(fragment.ref.sourceId);
		if (fragment.ref.stream === 'hidden' && !fragment.revealed && !xray) continue;
		const layer = layerOf(fragment, xray);
		const polygon = fragment.geometry.kind === 'polygon' ? fragment.geometry.polygon : null;
		let best: { distanceCss: number; local: SectionVec2 } | null = null;
		if (polygon !== null && contains(polygon, local)) {
			best = { distanceCss: 0, local };
		} else if (polygon === null) {
			for (const [a, b] of segmentsOf(fragment)) {
				const worldA = projected(a, section, evaluation, token);
				const worldB = projected(b, section, evaluation, token);
				if (worldA === null || worldB === null) continue;
				const dx = worldB[0] - worldA[0];
				const dy = worldB[1] - worldA[1];
				const squared = dx * dx + dy * dy;
				const amount =
					squared === 0
						? 0
						: Math.max(
								0,
								Math.min(1, ((css[0] - worldA[0]) * dx + (css[1] - worldA[1]) * dy) / squared),
							);
				const nearest: readonly [number, number] = [
					worldA[0] + dx * amount,
					worldA[1] + dy * amount,
				];
				const distanceCss = Math.hypot(css[0] - nearest[0], css[1] - nearest[1]);
				if (distanceCss > tolerance) continue;
				const hit = closestOnSegment(local, a, b);
				if (best === null || distanceCss < best.distanceCss) {
					best = { distanceCss, local: hit.point };
				}
			}
		}
		if (best === null) continue;
		candidates.push({
			fragment,
			layer,
			distanceCss: best.distanceCss,
			local: best.local,
			depthMeters: localHit.depthMeters,
		});
	}
	candidates.sort(
		(a, b) =>
			b.layer - a.layer ||
			a.distanceCss - b.distanceCss ||
			a.fragment.ref.sourceId.localeCompare(b.fragment.ref.sourceId),
	);
	return candidates;
}

function candidatesAt(
	css: readonly [number, number],
	section: PresentedSection,
	query: StagePickQuery,
	evaluation: ViewportEvaluation,
	token: ViewportEvaluationToken,
	localHit: SectionSheetRayHit,
): Candidate[] {
	const local: SectionVec2 = [localHit.u, localHit.v];
	const tolerance = query.coarse ? SECTION_COARSE_TOLERANCE_CSS_PX : PLAN_HIT_TOLERANCE_CSS_PX;
	const project: LocalProjection = (point) => projected(point, section, evaluation, token);
	const base = project(local);
	const alongU = project([local[0] + 1, local[1]]);
	const alongV = project([local[0], local[1] + 1]);
	if (base === null || alongU === null || alongV === null) {
		return candidatesLinear(css, section, query, evaluation, token, localHit);
	}
	// CSS pixels per local metre near the pointer, in the two frame directions.
	const perU = Math.hypot(alongU[0] - base[0], alongU[1] - base[1]);
	const perV = Math.hypot(alongV[0] - base[0], alongV[1] - base[1]);
	const metresPerCss = 1 / Math.max(1e-9, Math.min(perU, perV));
	const radius = tolerance * metresPerCss * PICK_RADIUS_SAFETY;
	const index = pickIndexFor(section);
	if (index === null) {
		return candidatesLinear(css, section, query, evaluation, token, localHit);
	}
	const hit = index.query(css, local, tolerance, radius, project);
	return hit === null ? [] : [{ ...hit, depthMeters: localHit.depthMeters }];
}

/**
 * Wrap the Layout pick: on the presented sheet it answers for the Section;
 * off it, or on a back-side/blank ray, it defers unchanged.
 */
export function withSectionPick<C extends Pick<StageAdapterContext, 'evaluation' | 'snapshot'>>(
	inner: (query: StagePickQuery, context: C) => StageDomainPick | null,
	sectionOf: () => PresentedSection | null = presentedSectionNow,
): (query: StagePickQuery, context: C) => StageDomainPick | null {
	return (query, context) => {
		const section = sectionOf();
		if (section === null) return inner(query, context);
		const evaluation = context.evaluation;
		const token = evaluation.token;
		const localHit = sectionLocalHitAtCssOf(section, query.css, evaluation, token);
		if (localHit === null) return inner(query, context);
		const best = candidatesAt(query.css, section, query, evaluation, token, localHit)[0];
		if (best === undefined) {
			// Blank vellum is opaque, but only to what is behind it: a pick the
			// arbitration places nearer than the sheet keeps its press and its
			// hover. A null depth cannot be shown to be in front, so it stays out.
			const behind = inner(query, context);
			if (behind === null) return null;
			return behind.depthMeters !== null &&
				Number.isFinite(behind.depthMeters) &&
				behind.depthMeters <= localHit.depthMeters + 0.001
				? behind
				: null;
		}
		const worldPoint = sectionWorldPoint(section.frame, best.local[0], best.local[1]);
		const hit = { ...best.fragment.ref, worldPoint };
		return {
			hit,
			refusal:
				query.purpose === 'tool' ||
				(best.fragment.ref.stream === 'hidden' && !best.fragment.revealed)
					? SECTION_EDIT_REFUSAL
					: null,
			depthMeters: localHit.depthMeters,
			planLayer: best.layer,
			cssDistance: best.distanceCss,
		};
	};
}

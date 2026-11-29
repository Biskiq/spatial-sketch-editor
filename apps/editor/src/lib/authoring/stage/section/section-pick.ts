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
 * evaluation and queried within the pick radius. It is a broad phase only. The
 * radius is **proven**, not guessed: `sectionPickRadiusMeters` derives a lower
 * bound on CSS pixels per local metre from the evaluation's own matrices, and
 * the linear scan — the pre-index algorithm — is the fallback whenever that
 * bound does not exist.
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
	createSectionPickIndex,
	layerOf,
	pickOnFragment,
	rankOf,
	type LocalProjection,
	type SectionPickCandidate,
	type SectionPickExtent,
	type SectionPickIndex,
} from './section-pick-index';

const SECTION_COARSE_TOLERANCE_CSS_PX = 44;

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

/**
 * A **proven** lower bound on CSS pixels per local metre over the sheet.
 *
 * The sheet is a plane, so an in-plane segment projects to a segment, and the
 * chord between two projected points is the integral of the image speed along
 * it — the map is a homography with a constant-sign denominator, so a segment's
 * image is traversed monotonically and nothing cancels. Three facts bound that
 * speed from below:
 *
 * - at a sheet point `p`, a unit in-plane direction moves the image by at least
 *   `f · |n̂ · r̂| / w`: `f` is the focal length in CSS pixels (the evaluation's
 *   own `projectionMatrix[5]`, times half the viewport height), `r̂` is the unit
 *   ray from the eye to `p`, `w` its clip depth, and the direction most aligned
 *   with that ray is the slowest. The exact scale carries a further `1/cos`
 *   factor, which only makes the bound safer;
 * - `|n̂ · r̂| = h / ‖p − eye‖`, where `h` is the eye's perpendicular distance to
 *   the sheet plane — a constant over the plane, because every sheet point is
 *   reached by a displacement within it;
 * - `w ≤ wMax` and `‖p − eye‖ ≤ distMax` over the sheet's own box. Both are
 *   affine or convex in `(u, v)` and a box's extremes are corners, so four
 *   matrix rows and four distances settle it — no sampling.
 *
 * Therefore `‖P(p) − P(q)‖css ≥ (f · h / (wMax · distMax)) · ‖p − q‖` for any two
 * points of the box, and `tolerance / (f · h / (wMax · distMax))` is a local
 * radius that cannot exclude a stroke the exact CSS test would accept.
 *
 * The derivation is perspective-only: `w` is camera depth and `r̂` is a ray from
 * the projection centre. An orthographic image speed is bounded by the view
 * direction (`f · |n̂ · v̂|`), not by `h / distMax` — a vertical sheet seen from
 * a top-down Plan has zero speed along `v` — so any other projection kind
 * returns `null`. The Slice host presents a Section only in the settled 3d
 * reading, which is pure perspective, so the guard never fires in production.
 *
 * Returns `null` when the bound does not exist: a non-perspective projection, a
 * sheet point at or behind the eye (`w ≤ 0`, where the projection is a mirror),
 * an eye in the sheet's plane
 * (`h = 0`, where a CSS tolerance covers an unbounded local strip), or a
 * degenerate focal length. The caller then scans linearly; the fallback is the
 * pre-index algorithm, never a wider guess.
 */
export function sectionPickRadiusMeters(
	section: PresentedSection,
	evaluation: ViewportEvaluation,
	toleranceCss: number,
	extent: SectionPickExtent,
): number | null {
	if (evaluation.projectionKind !== 'perspective-3d') return null;
	const { rect, projectionMatrix, viewProjectionMatrix, eye } = evaluation;
	const focal = 0.5 * rect.height * projectionMatrix[5]!;
	if (!(focal > 0) || !Number.isFinite(focal)) return null;
	const normalLength = Math.hypot(section.frame.normal[0], section.frame.normal[1]);
	if (!(normalLength > 0)) return null;
	const normal: readonly [number, number, number] = [
		section.frame.normal[0] / normalLength,
		0,
		section.frame.normal[1] / normalLength,
	];
	const origin = sectionWorldPoint(section.frame, 0, 0);
	const planeDistance = Math.abs(
		normal[0] * (origin[0] - eye[0]) +
			normal[1] * (origin[1] - eye[1]) +
			normal[2] * (origin[2] - eye[2]),
	);
	const minU = Math.min(section.face.uMin, extent.minU);
	const maxU = Math.max(section.face.uMax, extent.maxU);
	const minV = Math.min(section.face.vMin, extent.minV);
	const maxV = Math.max(section.face.vMax, extent.maxV);
	let wMax = Number.NEGATIVE_INFINITY;
	let wMin = Number.POSITIVE_INFINITY;
	let distMax = Number.NEGATIVE_INFINITY;
	for (const [u, v] of [
		[minU, minV],
		[maxU, minV],
		[maxU, maxV],
		[minU, maxV],
	] as const) {
		const world = sectionWorldPoint(section.frame, u!, v!);
		const w =
			viewProjectionMatrix[3]! * world[0] +
			viewProjectionMatrix[7]! * world[1] +
			viewProjectionMatrix[11]! * world[2] +
			viewProjectionMatrix[15]!;
		if (w > wMax) wMax = w;
		if (w < wMin) wMin = w;
		const distance = Math.hypot(world[0] - eye[0], world[1] - eye[1], world[2] - eye[2]);
		if (distance > distMax) distMax = distance;
	}
	// A box that reaches the eye plane has no single-signed denominator, so the
	// monotonicity the chord bound relies on is gone.
	if (!(wMin > 0) || !Number.isFinite(wMax) || !(distMax > 0)) return null;
	if (!(planeDistance > 1e-12 * distMax)) return null;
	const scaleMin = (focal * planeDistance) / (wMax * distMax);
	if (!(scaleMin > 0) || !Number.isFinite(scaleMin)) return null;
	const radius = toleranceCss / scaleMin;
	return Number.isFinite(radius) && radius > 0 ? radius : null;
}

/**
 * The shipped linear scan: every fragment, exact test, shipped rank.
 *
 * This is the algorithm the broad phase replaced and the fallback it degrades
 * to, so it is also the reference the index is differentially checked against.
 */
export function sectionPickCandidatesLinear(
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
	for (let order = 0; order < section.evaluation.fragments.length; order += 1) {
		const fragment = section.evaluation.fragments[order]!;
		const xray = section.xrayIds.has(fragment.ref.sourceId);
		if (fragment.ref.stream === 'hidden' && !fragment.revealed && !xray) continue;
		const hit = pickOnFragment(fragment, css, local, tolerance, (point) =>
			projected(point, section, evaluation, token),
		);
		if (hit === null) continue;
		candidates.push({
			fragment,
			layer: layerOf(fragment, xray),
			distanceCss: hit.distanceCss,
			local: hit.local,
			order,
			depthMeters: localHit.depthMeters,
		});
	}
	candidates.sort(rankOf);
	return candidates;
}

/**
 * The winning candidate at one pointer position, through the broad phase.
 *
 * Falls back to `sectionPickCandidatesLinear` when no index can be built, when
 * no conservative radius exists, and when that radius would cover the whole
 * lattice (where the query is the scan with extra bookkeeping).
 */
export function sectionPickCandidateAt(
	css: readonly [number, number],
	section: PresentedSection,
	query: StagePickQuery,
	evaluation: ViewportEvaluation,
	token: ViewportEvaluationToken,
	localHit: SectionSheetRayHit,
): Candidate | null {
	const local: SectionVec2 = [localHit.u, localHit.v];
	const tolerance = query.coarse ? SECTION_COARSE_TOLERANCE_CSS_PX : PLAN_HIT_TOLERANCE_CSS_PX;
	// The pre-index algorithm, for every case where the grid cannot prove it is
	// complete: no index, no radius, or a radius that covers the whole lattice.
	const scan = () =>
		sectionPickCandidatesLinear(css, section, query, evaluation, token, localHit)[0] ?? null;
	const index = pickIndexFor(section);
	if (index === null) return scan();
	const radius = sectionPickRadiusMeters(section, evaluation, tolerance, index.extent);
	if (radius === null) return scan();
	const span = Math.max(
		index.extent.maxU - index.extent.minU,
		index.extent.maxV - index.extent.minV,
	);
	if (!(radius < span)) return scan();
	const project: LocalProjection = (point) => projected(point, section, evaluation, token);
	const hit = index.query(css, local, tolerance, radius, project);
	return hit === null ? null : { ...hit, depthMeters: localHit.depthMeters };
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
		const best = sectionPickCandidateAt(query.css, section, query, evaluation, token, localHit);
		if (best === null) {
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

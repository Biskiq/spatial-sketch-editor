/**
 * Section pick and its composition with the Layout provider (SL3c, D.2, B.8, B.9).
 *
 * The pick runs in the sheet's local `(u, v)`: fills by containment of the
 * pointer's plane point, strokes by CSS distance between projected segments.
 * It ranks by the drawn treatment's layer (symbol > cut > projected > hidden >
 * revealed x-ray > Space fill), then by distance, and returns the fragment's
 * own source ref so selection, marks and tools address the real source.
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
import type { SectionFragment, SectionVec2 } from '@portfolio/layout-core/world';
import type { StageAdapterContext, StageDomainPick, StagePickQuery } from '../stage-facade';
import {
	sectionLocalHitAtCssOf,
	presentedSectionNow,
	type PresentedSection,
} from './section-resolved';
import { sectionWorldPoint } from './section-frame';
import { PLAN_HIT_TOLERANCE_CSS_PX } from '../../layout/plan-pick-geometry';
import { SECTION_EDIT_REFUSAL } from './section-contracts';

const SECTION_COARSE_TOLERANCE_CSS_PX = 44;

/** D.2's rank: symbol > cut > projected > hidden > revealed x-ray > Space fill. */
function layerOf(fragment: SectionFragment, xray: boolean): number {
	if (fragment.role === 'space' && fragment.ref.stream === 'cut') return 10;
	if (fragment.revealed || xray) return 15;
	switch (fragment.ref.stream) {
		case 'symbol':
			return 50;
		case 'cut':
			return 40;
		case 'projected':
			return 30;
		default:
			return 20;
	}
}

function pointsOf(fragment: SectionFragment): readonly SectionVec2[] {
	const geometry = fragment.geometry;
	if (geometry.kind === 'span') return [geometry.start, geometry.end];
	if (geometry.kind === 'polyline') return geometry.polyline;
	return geometry.polygon;
}

/** Closed ring for a polygon, chain otherwise. */
function segmentsOf(fragment: SectionFragment): readonly (readonly [SectionVec2, SectionVec2])[] {
	const points = pointsOf(fragment);
	if (points.length < 2) return [];
	const closed = fragment.geometry.kind === 'polygon';
	const segments: (readonly [SectionVec2, SectionVec2])[] = [];
	const last = closed ? points.length : points.length - 1;
	for (let index = 0; index < last; index += 1) {
		segments.push([points[index]!, points[(index + 1) % points.length]!]);
	}
	return segments;
}

function contains(polygon: readonly SectionVec2[], [u, v]: SectionVec2): boolean {
	let inside = false;
	for (
		let index = 0, previous = polygon.length - 1;
		index < polygon.length;
		previous = index, index += 1
	) {
		const a = polygon[index]!;
		const b = polygon[previous]!;
		if (a[1] > v !== b[1] > v) {
			const x = ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1]) + a[0];
			if (u < x) inside = !inside;
		}
	}
	return inside;
}

function closestOnSegment(
	point: SectionVec2,
	a: SectionVec2,
	b: SectionVec2,
): { distance: number; point: SectionVec2 } {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const squared = dx * dx + dy * dy;
	const amount =
		squared === 0
			? 0
			: Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / squared));
	const closest: SectionVec2 = [a[0] + dx * amount, a[1] + dy * amount];
	return { distance: Math.hypot(point[0] - closest[0], point[1] - closest[1]), point: closest };
}

type Candidate = {
	readonly fragment: SectionFragment;
	readonly layer: number;
	readonly distanceCss: number;
	readonly local: SectionVec2;
	readonly depthMeters: number;
};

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

function candidatesAt(
	css: readonly [number, number],
	section: PresentedSection,
	query: StagePickQuery,
	evaluation: ViewportEvaluation,
	token: ViewportEvaluationToken,
): Candidate[] {
	const localHit = sectionLocalHitAtCssOf(section, css, evaluation, token);
	if (localHit === null) return [];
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
		const best = candidatesAt(query.css, section, query, evaluation, token)[0];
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

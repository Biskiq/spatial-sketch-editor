/**
 * The Section's Paper drawing (SL3c, D.1).
 *
 * One `PaperPlanDrawing` in the sheet's local `[u, −v]` coordinates at
 * elevation 0, so Paper's scene, marks and layer ranks work unchanged:
 *
 * | Fragment | Treatment |
 * | --- | --- |
 * | Space fill | `room-floor` (10) |
 * | Hidden edge | `hidden` (20), only for the selection's x-ray or a revealed source |
 * | Projected edge | `projected` (30) |
 * | Cut poché | `cut` fill and stroke (40) |
 * | Symbol | `symbol` (50), `open-side` dashed |
 *
 * No entry merges sources: every fragment keeps its own key and `sourceId`, and
 * the fully revealed source keeps its own x-ray entries. Display unions fills
 * only, in Paper's own fill geometry.
 */
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import type { SectionEvaluation, SectionFragment, SectionVec2 } from '@portfolio/layout-core/world';
import type { StageSelectionEntry } from '../semantic-selection';
import {
	PAPER_LAYER,
	type PaperFillDraw,
	type PaperLineDraw,
	type PaperPlanDrawing,
	type PaperSegment,
} from '../paper-plan';

/** The selected source's id, when the primary selection is a Layout source. */
export function sectionSelectionIds(selection: StageSelectionEntry | null): ReadonlySet<string> {
	if (selection === null || selection.reference.domain !== 'layout') return new Set();
	return new Set([selection.reference.subject.id]);
}

/** Paper's local point: `[u, −v]`. */
function local([u, v]: SectionVec2): LayoutVec2 {
	return [u, -v];
}

function ringSegments(points: readonly SectionVec2[]): PaperSegment[] {
	if (points.length < 2) return [];
	const segments: PaperSegment[] = [];
	for (let index = 0; index < points.length; index += 1) {
		segments.push([local(points[index]!), local(points[(index + 1) % points.length]!)]);
	}
	return segments;
}

function chainSegments(points: readonly SectionVec2[]): PaperSegment[] {
	const segments: PaperSegment[] = [];
	for (let index = 1; index < points.length; index += 1) {
		segments.push([local(points[index - 1]!), local(points[index]!)]);
	}
	return segments;
}

function fragmentSegments(fragment: SectionFragment): PaperSegment[] {
	const geometry = fragment.geometry;
	if (geometry.kind === 'span') return [[local(geometry.start), local(geometry.end)]];
	if (geometry.kind === 'polyline') return chainSegments(geometry.polyline);
	return ringSegments(geometry.polygon);
}

function fragmentPolygon(fragment: SectionFragment): readonly SectionVec2[] | null {
	return fragment.geometry.kind === 'polygon' ? fragment.geometry.polygon : null;
}

/** The one line treatment a fragment's stream and role ask for, or null for a Space. */
function lineOf(fragment: SectionFragment, index: number): PaperLineDraw | null {
	const segments = fragmentSegments(fragment);
	if (segments.length === 0) return null;
	const key = `section:${index}:${fragment.ref.stream}:${fragment.role}`;
	const common = {
		key,
		sourceId: fragment.ref.sourceId,
		stream: fragment.ref.stream,
		elevationMeters: 0,
		segments,
	};
	if (fragment.ref.stream === 'symbol') {
		return {
			...common,
			layer: PAPER_LAYER.symbol,
			treatment: 'symbol',
			...(fragment.role === 'open-side' ? { dashed: true } : {}),
		};
	}
	if (fragment.ref.stream === 'projected') {
		return { ...common, layer: PAPER_LAYER.projected, treatment: 'projected' };
	}
	if (fragment.ref.stream === 'cut') {
		// A Space fill is not poché; its floor and lid spans still read as cut lines.
		if (fragment.role === 'space') return null;
		return { ...common, layer: PAPER_LAYER.cut, treatment: 'cut' };
	}
	return { ...common, layer: PAPER_LAYER.hidden, treatment: 'hidden' };
}

export function sectionPaperDrawing(
	evaluation: SectionEvaluation,
	xrayIds: ReadonlySet<string>,
): PaperPlanDrawing {
	const lines: PaperLineDraw[] = [];
	const fills: PaperFillDraw[] = [];
	evaluation.fragments.forEach((fragment, index) => {
		const sourceId = fragment.ref.sourceId;
		// Hidden ink is the selection's x-ray plus a revealed source (O-4, B.10).
		if (fragment.ref.stream === 'hidden' && !fragment.revealed && !xrayIds.has(sourceId)) return;
		const polygon = fragmentPolygon(fragment);
		if (polygon !== null && fragment.ref.stream === 'cut') {
			if (fragment.role === 'space') {
				fills.push({
					key: `section:${index}:space`,
					sourceId,
					layer: PAPER_LAYER.roomFloor,
					treatment: 'room-floor',
					elevationMeters: 0,
					polygons: [polygon.map(local)],
				});
				return;
			}
			fills.push({
				key: `section:${index}:cut`,
				sourceId,
				layer: PAPER_LAYER.cut,
				treatment: 'cut',
				elevationMeters: 0,
				polygons: [polygon.map(local)],
			});
		}
		const line = lineOf(fragment, index);
		if (line !== null) lines.push(line);
	});
	// A cut polygon is both poché and its stroke; `lineOf` already emitted the
	// stroke for every cut fragment with a boundary, so the fill is additive.
	return { lines, fills, footprints: [] };
}

import type { LayoutVec2 } from '../../geometry/coordinates';
import { convexRings, intersectRings, signedArea } from '../../geometry/surface-stage/clip';
import { VOID_SPAN_MARGIN_METERS, layoutVoidRing } from '../../geometry/voids';
import { regionVerticalBand } from '../region-validation';
import type { LayoutDocumentWallFirst, LayoutRegion, LayoutVoidContour } from '../../wall/types';
import type { VoidColumn, VoidColumnTarget } from './contracts';
import { regionLabel } from './shared';

const EPSILON = 1e-9;

type ColumnInput = {
	/** The working Level the opening is drawn on. */
	readonly levelId: string;
	/** The drawn rectangle, when the tool has one. */
	readonly contour?: LayoutVoidContour;
	/** The flat carrier picked under the pointer, if any. */
	readonly hostRegionId?: string;
};

type Candidate = { readonly region: LayoutRegion; readonly top: number; readonly bottom: number };

/**
 * §6.14 target and span discovery for `Cut opening`.
 *
 * The column is what the creator can see in the drawn rectangle: the picked
 * flat carrier (or the highest flat carrier meeting the rectangle), then every
 * flat carrier of any Level below whose footprint **meets** that rectangle. A
 * carrier that only touches the contour does not meet it. The column stops at
 * the first storey floor surface — a floor-role Region whose top is its own
 * Level datum — and reports that floor as an obstruction rather than cutting
 * its material.
 *
 * The span reaches 0.01 m above the highest target top and 0.01 m below the
 * lowest obstruction's top surface, so the cut clears the material it names
 * and the opening reaches the surface that ends the column.
 *
 * Explicit targets only: this function proposes; `planCreateVoid` records.
 */
export function discoverVoidColumn(
	document: LayoutDocumentWallFirst,
	input: ColumnInput,
): VoidColumn | null {
	const level = document.levels.find((candidate) => candidate.id === input.levelId);
	if (level === undefined) return null;
	const elevationById = new Map(
		document.levels.map((entry) => [entry.id, entry.elevation] as const),
	);
	const ring = input.contour === undefined ? null : layoutVoidRing(input.contour);
	if (ring === null) return null;
	const containing = document.regions.filter((region) => {
		if (region.form.kind !== 'flat') return false;
		return voidMeetsFootprint(ring, region.footprint.points);
	});
	if (containing.length === 0) return null;
	const candidates: Candidate[] = containing
		.map((region) => {
			const band = regionVerticalBand(region, elevationById.get(region.levelId) ?? 0);
			return { region, top: band[1], bottom: band[0] };
		})
		.sort((left, right) => right.top - left.top || (left.region.id < right.region.id ? -1 : 1));
	// A host the caller picked is never silently replaced: a sloped, unknown or
	// non-meeting carrier is a refusal, not a reason to cut a different one.
	const pickedHost =
		input.hostRegionId === undefined
			? undefined
			: candidates.find(({ region }) => region.id === input.hostRegionId);
	if (input.hostRegionId !== undefined && pickedHost === undefined) return null;
	const host = pickedHost ?? candidates[0]!;
	const targets: Candidate[] = [];
	const obstructions: Candidate[] = [];
	for (const candidate of candidates) {
		if (candidate.top > host.top + EPSILON) continue;
		const isStoreyFloor =
			candidate.region.role === 'floor' &&
			Math.abs(candidate.region.elevation) <= EPSILON &&
			candidate.region.id !== host.region.id;
		if (isStoreyFloor && candidate.bottom < host.bottom - EPSILON) {
			obstructions.push(candidate);
			break;
		}
		targets.push(candidate);
	}
	if (targets.length === 0) return null;
	const highestTop = Math.max(...targets.map(({ top }) => top));
	const lowestBottom = Math.min(...targets.map(({ bottom }) => bottom));
	const stop = obstructions[0]?.top ?? lowestBottom;
	const span = {
		bottom: stop - level.elevation - VOID_SPAN_MARGIN_METERS,
		top: highestTop - level.elevation + VOID_SPAN_MARGIN_METERS,
	};
	return {
		levelId: input.levelId,
		hostRegionId: host.region.id,
		targets: targets.map(toTarget),
		obstructions: obstructions.map(toTarget),
		span,
	};
}

/** Does the drawn rectangle share interior area with this footprint? */
function voidMeetsFootprint(
	ring: readonly LayoutVec2[],
	footprint: readonly LayoutVec2[],
): boolean {
	const pieces = intersectRings(convexRings([...footprint]), convexRings([...ring]));
	return pieces.some((piece) => Math.abs(signedArea(piece)) > EPSILON);
}

function toTarget(candidate: Candidate): VoidColumnTarget {
	return {
		regionId: candidate.region.id,
		levelId: candidate.region.levelId,
		name: regionLabel(candidate.region),
		top: candidate.top,
		bottom: candidate.bottom,
	};
}

import type { LayoutVec2 } from '../../geometry/coordinates';
import { convexRings, intersectRings, signedArea } from '../../geometry/surface-stage/clip';
import type { CompiledLayoutGeometry } from '../../geometry/types';
import { VOID_SPAN_MARGIN_METERS, layoutVoidRing } from '../../geometry/voids';
import { floorDatumOf } from '../../geometry/subject-base';
import type { LayoutDocumentWallFirst, LayoutVoidContour } from '../../wall/types';
import type { VoidColumn, VoidColumnObstruction, VoidColumnTarget } from './contracts';
import { regionLabel } from './shared';

const EPSILON = 1e-9;

type ColumnInput = {
	/** The working Level the opening is drawn on. */
	readonly levelId: string;
	/** The drawn rectangle, when the tool has one. */
	readonly contour?: LayoutVoidContour;
	/** The flat carrier picked under the pointer, if any. */
	readonly hostRegionId?: string;
	/**
	 * World elevation of the working horizon. Without a picked carrier, only a
	 * flat Region whose top is at or below this horizon can host the opening.
	 * Omitted preserves the old topmost-carrier behaviour for callers that do
	 * not have a horizon (the authored Card, for example).
	 */
	readonly horizonMeters?: number;
};

type Candidate = {
	readonly regionId: string;
	readonly levelId: string;
	readonly name: string;
	readonly top: number;
	readonly bottom: number;
};

/**
 * §6.14 target and span discovery for `Cut opening`.
 *
 * The column is what the creator can see in the drawn rectangle: the picked
 * flat carrier (or the highest flat carrier meeting the rectangle at or below
 * the working horizon), then every flat carrier of any Level below whose
 * footprint **meets** that rectangle. A carrier that only touches the contour
 * does not meet it.
 *
 * Compiled geometry is the authority. Authored flat Regions are the only
 * carriers the tool can cut; generated Room floors and lids are physical
 * obstructions that end the column but are never inferred as cuts. The column
 * stops at the nearest such obstruction — an authored storey floor, a generated
 * Room floor or a generated Room lid — and reports it rather than cutting it.
 *
 * The span reaches 0.01 m above the highest target top and 0.01 m below the
 * nearest obstruction's top surface, so the cut clears the material it names
 * and reaches the first membrane that ends the column. Membranes below that
 * one stay material: a stairwell through an upper slab stops at the ceiling
 * beneath it rather than also opening the ground floor.
 *
 * Explicit targets only: this function proposes; `planCreateVoid` records.
 */
export function discoverVoidColumn(
	document: LayoutDocumentWallFirst,
	geometry: CompiledLayoutGeometry,
	input: ColumnInput,
): VoidColumn | null {
	const level = document.levels.find((candidate) => candidate.id === input.levelId);
	if (level === undefined) return null;
	const ring = input.contour === undefined ? null : layoutVoidRing(input.contour);
	if (ring === null) return null;

	const candidates = geometry.regions
		.filter((region) => region.form === undefined || region.form.kind === 'flat')
		.filter((region) => voidMeetsFootprint(ring, region.footprint))
		.map((region) => ({
			regionId: region.regionId,
			levelId: region.floorId,
			name: regionLabelOf(document, region.regionId),
			top: region.topY,
			bottom: region.bottomY,
		}))
		.sort((left, right) => right.top - left.top || compareIds(left.regionId, right.regionId));
	if (candidates.length === 0) return null;

	// A host the caller picked is never silently replaced: a sloped, unknown or
	// non-meeting carrier is a refusal, not a reason to cut a different one.
	const pickedHost =
		input.hostRegionId === undefined
			? undefined
			: candidates.find(({ regionId }) => regionId === input.hostRegionId);
	if (input.hostRegionId !== undefined && pickedHost === undefined) return null;
	const horizon = input.horizonMeters ?? Number.POSITIVE_INFINITY;
	const host =
		pickedHost ?? candidates.find((candidate) => candidate.top <= horizon + EPSILON) ?? undefined;
	if (host === undefined) return null;

	// The nearest storey floor ends the authored column. Candidates are sorted
	// top-down, so the first one that is a floor at its own datum is nearest.
	const authoredObstruction = candidates.find(
		(candidate) =>
			candidate.regionId !== host.regionId &&
			candidate.top <= host.top + EPSILON &&
			storeyFloor(candidate, geometry) &&
			candidate.bottom < host.bottom - EPSILON,
	);
	const generatedObstructions = roomObstructions(document, geometry, ring, host.bottom);
	const obstructions = dedupeObstructions([
		...generatedObstructions,
		...(authoredObstruction === undefined ? [] : [toAuthoredObstruction(authoredObstruction)]),
	]);
	// A carrier below the nearest membrane is not in this column: the opening
	// reaches that membrane, never through it. Listing it as a target would make
	// its cut look intentional while the span stopped above its material.
	const nearestTop =
		obstructions.length === 0 ? null : Math.max(...obstructions.map(({ top }) => top));
	const targets = candidates.filter(
		(candidate) =>
			candidate.top <= host.top + EPSILON &&
			(nearestTop === null || candidate.top > nearestTop + EPSILON),
	);
	if (targets.length === 0) return null;
	const hostElevation = floorDatumOf(geometry, host.levelId) ?? level.elevation;
	const hostSpan = spanOfTargets(targets, obstructions, hostElevation);
	if (hostSpan === null) return null;
	return {
		levelId: input.levelId,
		hostLevelId: host.levelId,
		hostElevationMeters: hostElevation,
		hostRegionId: host.regionId,
		targets: targets.map(toTarget),
		obstructions,
		span: hostSpan,
	};
}

/**
 * The floor-local span for exactly the targets the creator kept in the
 * pre-commit proposal. Excluding the highest carrier must lower the opening's
 * top rather than leave a cut reaching air above the remaining targets.
 */
export function voidColumnSpanForTargets(
	column: Pick<VoidColumn, 'targets' | 'obstructions'>,
	chosenRegionIds: readonly string[],
	levelElevation: number,
): { readonly bottom: number; readonly top: number } | null {
	const chosen = new Set(chosenRegionIds);
	const targets = column.targets.filter(({ regionId }) => chosen.has(regionId));
	return targets.length === 0 ? null : spanOfTargets(targets, column.obstructions, levelElevation);
}

function spanOfTargets(
	targets: readonly Candidate[],
	obstructions: readonly VoidColumnObstruction[],
	levelElevation: number,
): { readonly bottom: number; readonly top: number } | null {
	const highestTop = Math.max(...targets.map(({ top }) => top));
	const lowestBottom = Math.min(...targets.map(({ bottom }) => bottom));
	const stop =
		obstructions.length === 0 ? lowestBottom : Math.max(...obstructions.map(({ top }) => top));
	if (!(highestTop > stop + EPSILON)) return null;
	return {
		bottom: stop - levelElevation - VOID_SPAN_MARGIN_METERS,
		top: highestTop - levelElevation + VOID_SPAN_MARGIN_METERS,
	};
}

function toAuthoredObstruction(candidate: Candidate): VoidColumnObstruction {
	return {
		kind: 'region',
		id: candidate.regionId,
		levelId: candidate.levelId,
		name: candidate.name,
		top: candidate.top,
		bottom: candidate.bottom,
	};
}

function compareIds(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

function regionLabelOf(document: LayoutDocumentWallFirst, regionId: string): string {
	const region = document.regions.find((candidate) => candidate.id === regionId);
	return region === undefined ? regionId : regionLabel(region);
}

/**
 * A storey floor is a floor-role Region whose top is the Level datum, not a
 * drop ceiling or a raised terrace. Its compiled band is world; the Level
 * datum comes from the compiled Floor so a re-datumed Region is still correct.
 */
function storeyFloor(candidate: Candidate, geometry: CompiledLayoutGeometry): boolean {
	const floorElevation = floorDatumOf(geometry, candidate.levelId);
	if (floorElevation === null) return false;
	return (
		Math.abs(candidate.top - floorElevation) <= EPSILON &&
		candidate.bottom < candidate.top - EPSILON
	);
}

/**
 * Generated Room floors and lids that meet the rectangle and lie below the
 * host's underside. A Room membrane is a physical obstruction, never a target:
 * the opening may reach it, but its material is not authored Region material.
 */
function roomObstructions(
	document: LayoutDocumentWallFirst,
	geometry: CompiledLayoutGeometry,
	ring: readonly LayoutVec2[],
	hostBottom: number,
): VoidColumnObstruction[] {
	const obstructions: VoidColumnObstruction[] = [];
	for (const surface of geometry.surfaces ?? []) {
		const ref = surface.ref;
		if (ref.kind !== 'room-floor' && ref.kind !== 'room-lid') continue;
		if (!surface.pieces.some(({ ring: piece }) => voidMeetsFootprint(ring, piece))) continue;
		const room = geometry.rooms.find(({ roomId }) => roomId === ref.roomId);
		if (room === undefined) continue;
		const top = ref.kind === 'room-floor' ? room.floorElevation : room.ceilingElevation;
		if (!(top < hostBottom - EPSILON)) continue;
		const authored = document.rooms.find(({ id }) => id === ref.roomId);
		const levelName =
			document.levels.find(({ id }) => id === room.floorId)?.name ??
			`${room.floorId.charAt(0).toUpperCase()}${room.floorId.slice(1)}`;
		// A compiled Room id is a wall-chain digest, not creator-facing text.
		// Never leak it into the pre-commit obstruction disclosure.
		const fallback = levelName === undefined ? 'Room' : `${levelName} room`;
		const name = authored?.name?.trim() || fallback;
		obstructions.push({
			kind: ref.kind,
			id: ref.roomId,
			levelId: room.floorId,
			name: `${name} ${ref.kind === 'room-floor' ? 'floor' : 'ceiling'}`,
			top,
			bottom: top,
		});
	}
	return obstructions;
}

/**
 * Nearest first. Two compiled records at the same Level elevation are the same
 * physical membrane: one authored storey floor and its generated Room floor
 * must not be reported as two obstructions.
 */
function dedupeObstructions(
	obstructions: readonly VoidColumnObstruction[],
): VoidColumnObstruction[] {
	const seen = new Set<string>();
	return [...obstructions]
		.sort((left, right) => right.top - left.top || compareIds(left.id, right.id))
		.filter((obstruction) => {
			const key = `${obstruction.levelId}:${obstruction.top.toFixed(6)}`;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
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
		regionId: candidate.regionId,
		levelId: candidate.levelId,
		name: candidate.name,
		top: candidate.top,
		bottom: candidate.bottom,
	};
}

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
	/**
	 * World span of the existing opening being re-read (its Card). Its own cut
	 * has already removed the Room membrane under its contour from the compiled
	 * surfaces; a membrane that span passes through still ends the column, so
	 * the Card reports the same stop the pre-commit proposal did.
	 */
	readonly ownSpan?: { readonly bottom: number; readonly top: number };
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
 * The span reaches 0.01 m above the highest target top. Below, it reaches
 * 0.01 m below the nearest obstruction when that is a generated Room lid (the
 * stairwell opens the ceiling beneath it) and stops 0.01 m above it when it is
 * a floor, generated or authored, which stays whole. Membranes below the
 * nearest one stay material: a stairwell through an upper slab never also
 * opens the ground floor.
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
	const generatedObstructions = roomObstructions(
		document,
		geometry,
		ring,
		host.bottom,
		input.ownSpan,
	);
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
	const hostElevation =
		floorDatumOf(geometry, host.levelId) ??
		document.levels.find(({ id }) => id === host.levelId)?.elevation ??
		level.elevation;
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
 * Does an authored rectangle still meet a compiled Region's footprint? This is
 * the stage's own condition for a listed target losing material: `cuts` are
 * explicit and full-thickness, so a target the span no longer reaches is still
 * cut, while one the contour has left loses nothing.
 */
export function voidContourMeetsRegion(
	geometry: CompiledLayoutGeometry,
	contour: LayoutVoidContour,
	regionId: string,
): boolean {
	const region = geometry.regions.find((candidate) => candidate.regionId === regionId);
	return region !== undefined && voidMeetsFootprint(layoutVoidRing(contour), region.footprint);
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
	// A Room lid ends the column by opening: a stairwell cuts the ceiling below
	// it. A floor (generated or an authored storey slab) ends it by standing:
	// the span stops just above it, so the stair below keeps its floor.
	const nearestIsFloor = obstructions.some(
		({ kind, top }) => kind !== 'room-lid' && Math.abs(top - stop) <= EPSILON,
	);
	const margin = nearestIsFloor ? -VOID_SPAN_MARGIN_METERS : VOID_SPAN_MARGIN_METERS;
	return {
		bottom: stop - levelElevation - margin,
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
	ownSpan: ColumnInput['ownSpan'],
): VoidColumnObstruction[] {
	const obstructions: VoidColumnObstruction[] = [];
	const surfaces = geometry.surfaces ?? [];
	for (const room of geometry.rooms) {
		for (const kind of ['room-floor', 'room-lid'] as const) {
			const top = kind === 'room-floor' ? room.floorElevation : room.ceilingElevation;
			if (!(top < hostBottom - EPSILON)) continue;
			const surface = surfaces.find(({ ref }) => ref.kind === kind && ref.roomId === room.roomId);
			const remains =
				surface?.pieces.some(({ ring: piece }) => voidMeetsFootprint(ring, piece)) ?? false;
			// Re-reading an existing opening: its own cut removed the membrane
			// pieces under its contour, yet that membrane is still what it reaches.
			const planeExists =
				surface !== undefined || kind === 'room-floor' || room.overhead === 'closed';
			const ownCut =
				ownSpan !== undefined &&
				planeExists &&
				ownSpan.bottom < top &&
				top < ownSpan.top &&
				voidMeetsFootprint(ring, kind === 'room-floor' ? room.floorPolygon : room.ceilingPolygon);
			if (!remains && !ownCut) continue;
			const authored = document.rooms.find(({ id }) => id === room.roomId);
			const levelName =
				document.levels.find(({ id }) => id === room.floorId)?.name ??
				`${room.floorId.charAt(0).toUpperCase()}${room.floorId.slice(1)}`;
			// A compiled Room id is a wall-chain digest, not creator-facing text.
			// Never leak it into the pre-commit obstruction disclosure.
			const name = authored?.name?.trim() || `${levelName} room`;
			obstructions.push({
				kind,
				id: room.roomId,
				levelId: room.floorId,
				name: `${name} ${kind === 'room-floor' ? 'floor' : 'ceiling'}`,
				top,
				bottom: top,
			});
		}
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

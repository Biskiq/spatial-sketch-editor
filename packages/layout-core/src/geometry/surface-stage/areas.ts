/**
 * SP3 · the areas a Card may show (plan §4.4), never conflated.
 *
 * - Physical material area: the carrier's evaluated top material, footprint
 *   minus every void that cuts it. Shown on the Region Card.
 * - Owned surface area: the stage pieces published as one Space's floor, read
 *   from the one partition and never recomputed by polygon Booleans. Shown on
 *   the Space Card. Summed over the Spaces on one surface it never exceeds that
 *   surface's material area.
 */
import type { CompiledLayoutGeometry, CompiledRegion } from '../types';
import { signedArea } from './clip';
import { evaluateCarrierMaterial } from './material';

function ringsArea(rings: readonly (readonly [number, number])[][]): number {
	return rings.reduce((total, ring) => total + Math.abs(signedArea(ring as [number, number][])), 0);
}

/** Area of the stage pieces published as `roomId`'s floor, or `undefined` before publication. */
export function ownedFloorArea(
	geometry: Pick<CompiledLayoutGeometry, 'surfaces'>,
	roomId: string,
): number | undefined {
	if (geometry.surfaces === undefined) return undefined;
	return ringsArea(
		geometry.surfaces
			.filter(({ ref }) => ref.kind === 'room-floor' && ref.roomId === roomId)
			.flatMap(({ pieces }) => pieces.map(({ ring }) => ring)),
	);
}

/**
 * Area of a carrier's material: its footprint minus every void that cuts it,
 * as the compiled Region publishes it.
 */
export function carrierMaterialArea(region: CompiledRegion): number {
	return ringsArea((region.material ?? evaluateCarrierMaterial(region)).pieces);
}

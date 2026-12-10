/**
 * S1 · the occurrence-aware boundary of a surface transition.
 *
 * Owners (Layout, native Form) transition surfaces in their own local
 * evaluation and report which roles survived (`mapEligible`) and which are
 * physically unchanged there. An occurrence's placement is not theirs: this
 * boundary composes the local transition with the previous and next occurrence
 * transforms. A rigid move or rotation keeps every surviving correspondence and
 * touches every covered role; a handedness change reverses every oriented side
 * and refuses all correspondence. Bounds are world-space, from the transformed
 * corners of the local boxes.
 */
import type { TransitionClass, WorldBounds } from '@portfolio/geometry-core';
import { occurrenceMotionClass, validTransform, type Matrix4Elements } from './trace-primitive';

/** The part of an owner's local transition this boundary reads. */
export type LocalSurfaceTransition = {
	readonly from: string;
	readonly to: string;
	readonly pieces: readonly {
		readonly roleKey: string;
		readonly mapEligible: boolean;
		readonly physicallyUnchanged: boolean;
		readonly oldBounds: WorldBounds | null;
		readonly newBounds: WorldBounds | null;
	}[];
	readonly touchedRoleKeys: readonly string[];
};

export type OccurrenceSurfaceTransition = {
	readonly from: string;
	readonly to: string;
	/** `none` when the placement is identical; otherwise the motion's class. */
	readonly placement: 'none' | TransitionClass;
	/** False when the occurrence change refuses every correspondence. */
	readonly correspondence: boolean;
	readonly reason: string;
	/** Roles that survive with a map after composing the placement. */
	readonly mapEligibleRoleKeys: readonly string[];
	/** Roles whose world coverage or placement changed. */
	readonly touchedRoleKeys: readonly string[];
	readonly oldBounds: WorldBounds | null;
	readonly newBounds: WorldBounds | null;
};

function worldBounds(box: WorldBounds, m: Matrix4Elements): WorldBounds {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (let corner = 0; corner < 8; corner += 1) {
		const x = corner & 1 ? box.max[0] : box.min[0];
		const y = corner & 2 ? box.max[1] : box.min[1];
		const z = corner & 4 ? box.max[2] : box.min[2];
		for (let axis = 0; axis < 3; axis += 1) {
			const value = m[axis]! * x + m[axis + 4]! * y + m[axis + 8]! * z + m[axis + 12]!;
			min[axis] = Math.min(min[axis]!, value);
			max[axis] = Math.max(max[axis]!, value);
		}
	}
	return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] };
}

function union(boxes: readonly WorldBounds[]): WorldBounds | null {
	if (boxes.length === 0) return null;
	const pick = (side: 'min' | 'max', axis: number) =>
		(side === 'min' ? Math.min : Math.max)(...boxes.map((box) => box[side][axis]!));
	return {
		min: [pick('min', 0), pick('min', 1), pick('min', 2)],
		max: [pick('max', 0), pick('max', 1), pick('max', 2)],
	};
}

export function occurrenceSurfaceTransition(
	local: LocalSurfaceTransition,
	previousMatrix: Matrix4Elements,
	nextMatrix: Matrix4Elements,
): OccurrenceSurfaceTransition {
	const valid = validTransform(previousMatrix) && validTransform(nextMatrix);
	const same = valid && previousMatrix.every((value, index) => value === nextMatrix[index]);
	const placement = !valid
		? 'ambiguous'
		: same
			? 'none'
			: occurrenceMotionClass(previousMatrix, nextMatrix);
	const correspondence = placement !== 'ambiguous';
	const covered = local.pieces.filter(
		(piece) => piece.oldBounds !== null || piece.newBounds !== null,
	);
	const touchedPieces =
		placement === 'none' ? local.pieces.filter((piece) => !piece.physicallyUnchanged) : covered;
	const touched = new Set(touchedPieces.map((piece) => piece.roleKey));
	if (placement === 'none') for (const key of local.touchedRoleKeys) touched.add(key);
	const eligible = new Set(
		local.pieces.filter((piece) => piece.mapEligible).map((piece) => piece.roleKey),
	);
	for (const piece of local.pieces) if (!piece.mapEligible) eligible.delete(piece.roleKey);
	const transformed = (side: 'oldBounds' | 'newBounds', m: Matrix4Elements) =>
		valid
			? union(
					touchedPieces
						.map((piece) => piece[side])
						.filter((box): box is WorldBounds => box !== null)
						.map((box) => worldBounds(box, m)),
				)
			: null;
	return {
		from: local.from,
		to: local.to,
		placement,
		correspondence,
		reason: !valid
			? 'invalid-transform'
			: placement === 'ambiguous'
				? 'occurrence-handedness-changed'
				: placement === 'none'
					? 'placement unchanged'
					: placement === 'isometry'
						? 'rigid occurrence motion'
						: 'non-rigid occurrence transform',
		mapEligibleRoleKeys: correspondence ? [...eligible].sort() : [],
		touchedRoleKeys: [...touched].sort(),
		oldBounds: transformed('oldBounds', previousMatrix),
		newBounds: transformed('newBounds', nextMatrix),
	};
}

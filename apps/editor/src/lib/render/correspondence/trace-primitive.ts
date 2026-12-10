/**
 * S1 · the owned tracing primitive of one mesh revision.
 *
 * The active triangles are the intersections of the draw range with each
 * material group under the existing LF6 draw policy
 * (`skylight/surface-meshes.ts`): a single-material mesh draws one implicit
 * group covering the whole index; a multi-material mesh draws each group
 * clipped to the draw range, in group order, so overlapping groups draw a
 * triangle once per group and gaps draw nothing. The owned primitive
 * concatenates those ranges into a fresh index; a side table maps every owned
 * triangle back to its original triangle, its range and its material. The
 * source index is never modified. An intersection that does not start and end
 * on a triangle boundary is refused, never rounded.
 */
import type { TransitionClass } from '@portfolio/geometry-core';

/** Column-major 4×4, as Three's `Matrix4.elements`. */
export type Matrix4Elements = readonly number[];

export type DrawGroup = {
	readonly start: number;
	readonly count: number;
	readonly materialIndex?: number;
};

export type ActiveTraceRange = {
	/** First index of the intersection (a multiple of 3). */
	readonly start: number;
	/** Index count (a multiple of 3). */
	readonly count: number;
	readonly materialIndex: number;
	/** Position of the material group in `geometry.groups`, or -1 for the implicit group. */
	readonly groupIndex: number;
};

export type TracePrimitiveRefusal = {
	readonly kind: 'refused';
	readonly code: 'unaligned-range' | 'empty-range';
	readonly message: string;
};

export type OwnedTracePrimitive = {
	/** Owned index: vertex ids of the active triangles, concatenated in range order. */
	readonly indices: Uint32Array;
	readonly triangleCount: number;
	readonly ranges: readonly ActiveTraceRange[];
	/** Per owned triangle: its original triangle in the source index. */
	readonly sourceTriangle: Uint32Array;
	/** Per owned triangle: the material index of the range it was drawn by. */
	readonly materialIndex: Int32Array;
	/** Per owned triangle: its range in `ranges`. */
	readonly rangeIndex: Uint32Array;
};

/**
 * Active draw ranges of one mesh. `groups` is `null` for a single-material
 * mesh, which draws one implicit group over the whole index.
 */
export function activeTraceRanges(input: {
	readonly indexCount: number;
	readonly drawRange: { readonly start: number; readonly count: number };
	readonly groups: readonly DrawGroup[] | null;
}): readonly ActiveTraceRange[] | TracePrimitiveRefusal {
	const { indexCount, drawRange } = input;
	const groups = input.groups ?? [{ start: 0, count: indexCount, materialIndex: 0 }];
	const ranges: ActiveTraceRange[] = [];
	for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
		const group = groups[groupIndex]!;
		const first = Math.max(group.start, drawRange.start);
		const end = Math.min(group.start + group.count, drawRange.start + drawRange.count, indexCount);
		if (!(end > first)) continue;
		if (first % 3 !== 0 || (end - first) % 3 !== 0) {
			return {
				kind: 'refused',
				code: 'unaligned-range',
				message: `Group ${groupIndex} ∩ draw range covers indices [${first}, ${end}), not whole triangles.`,
			};
		}
		ranges.push({
			start: first,
			count: end - first,
			materialIndex: group.materialIndex ?? 0,
			groupIndex: input.groups === null ? -1 : groupIndex,
		});
	}
	if (ranges.length === 0)
		return { kind: 'refused', code: 'empty-range', message: 'No triangle is drawn.' };
	return ranges;
}

/**
 * Concatenate the active ranges into an owned index. `index` is the source
 * index, or `null` for non-indexed geometry (vertex `i` is index `i`).
 */
export function ownedTracePrimitive(
	index: ArrayLike<number> | null,
	ranges: readonly ActiveTraceRange[],
): OwnedTracePrimitive {
	const total = ranges.reduce((sum, range) => sum + range.count, 0);
	const indices = new Uint32Array(total);
	const triangleCount = total / 3;
	const sourceTriangle = new Uint32Array(triangleCount);
	const materialIndex = new Int32Array(triangleCount);
	const rangeIndex = new Uint32Array(triangleCount);
	let cursor = 0;
	ranges.forEach((range, which) => {
		for (let offset = 0; offset < range.count; offset += 1) {
			const at = range.start + offset;
			indices[cursor * 3 + (offset % 3)] = index === null ? at : index[at]!;
			if (offset % 3 === 2) {
				sourceTriangle[cursor] = (at - 2) / 3;
				materialIndex[cursor] = range.materialIndex;
				rangeIndex[cursor] = which;
				cursor += 1;
			}
		}
	});
	return { indices, triangleCount, ranges, sourceTriangle, materialIndex, rangeIndex };
}

/** Relative floor below which a transform's linear part is singular. */
export const TRANSFORM_DETERMINANT_FLOOR = 1e-12;

export function determinant3(m: Matrix4Elements): number {
	return (
		m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) -
		m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) +
		m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!)
	);
}

/**
 * An admissible occurrence transform: 16 finite entries, affine bottom row
 * and a linear part whose determinant is not singular relative to its scale.
 */
export function validTransform(m: Matrix4Elements): boolean {
	if (m.length !== 16 || !m.every(Number.isFinite)) return false;
	if (m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1) return false;
	let scale = 0;
	for (const column of [0, 4, 8])
		scale = Math.max(
			scale,
			Math.sqrt(
				m[column]! * m[column]! + m[column + 1]! * m[column + 1]! + m[column + 2]! * m[column + 2]!,
			),
		);
	return Math.abs(determinant3(m)) > TRANSFORM_DETERMINANT_FLOOR * scale * scale * scale;
}

/** True when `order` is a permutation of `[0, count)`. */
export function validSlotOrder(order: ArrayLike<number>, count: number): boolean {
	if (order.length !== count) return false;
	const seen = new Uint8Array(count);
	for (let slot = 0; slot < count; slot += 1) {
		const triangle = order[slot]!;
		if (!Number.isInteger(triangle) || triangle < 0 || triangle >= count || seen[triangle])
			return false;
		seen[triangle] = 1;
	}
	return true;
}

function linearPart(m: Matrix4Elements): number[] {
	return [m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!];
}

/**
 * Classify an occurrence motion `next ∘ previous⁻¹` by its linear part: a
 * handedness change reverses every oriented side (ambiguous), equal Gram
 * matrices are a rigid motion (isometry), anything else a deformation. A
 * proper rotation is rigid, never a side reversal.
 */
export function occurrenceMotionClass(
	previous: Matrix4Elements,
	next: Matrix4Elements,
): TransitionClass {
	const a = linearPart(previous);
	const b = linearPart(next);
	if (Math.sign(determinant3(previous)) !== Math.sign(determinant3(next))) return 'ambiguous';
	// Same metric iff the Gram matrices of the column frames agree.
	const gram = (l: number[]) =>
		[0, 1, 2].flatMap((i) =>
			[0, 1, 2].map(
				(j) =>
					l[i * 3]! * l[j * 3]! + l[i * 3 + 1]! * l[j * 3 + 1]! + l[i * 3 + 2]! * l[j * 3 + 2]!,
			),
		);
	const ga = gram(a);
	const gb = gram(b);
	const scale = Math.max(1, ...ga.map(Math.abs));
	return ga.every((value, index) => Math.abs(value - gb[index]!) <= 1e-9 * scale)
		? 'isometry'
		: 'deformation';
}

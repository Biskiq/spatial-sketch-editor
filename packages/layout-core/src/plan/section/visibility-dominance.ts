/**
 * `visibility-dominance.ts` — exact dominance between a source's own faces.
 *
 * A Wall parallel to the cut projects its two faces to the same sheet region.
 * The far face can then only hide what the near face already hides, and the
 * near face does it from a strictly smaller depth. The check is an identity
 * (same ring, nearer at every vertex by the classifier's own 1e-6 margin), not
 * an approximation; a mitered or oblique projection never matches.
 */
import type { SectionVec2 } from './types';

export type DominanceFace = {
	readonly sourceId: string;
	readonly polygon: readonly SectionVec2[];
	readonly depth: { readonly du: number; readonly dv: number; readonly c: number };
	readonly meanDepth: number;
	readonly box: {
		readonly minU: number;
		readonly maxU: number;
		readonly minV: number;
		readonly maxV: number;
	};
	readonly interior: readonly (readonly [SectionVec2, SectionVec2])[];
};
function sameProjection(left: DominanceFace, right: DominanceFace): boolean {
	const count = left.polygon.length;
	if (count !== right.polygon.length) return false;
	const near = (a: SectionVec2, b: SectionVec2): boolean =>
		Math.abs(a[0] - b[0]) <= 1e-12 && Math.abs(a[1] - b[1]) <= 1e-12;
	for (let offset = 0; offset < count; offset += 1) {
		if (!near(left.polygon[0]!, right.polygon[offset]!)) continue;
		let forward = true;
		let backward = true;
		for (let step = 1; step < count; step += 1) {
			if (forward && !near(left.polygon[step]!, right.polygon[(offset + step) % count]!))
				forward = false;
			if (
				backward &&
				!near(left.polygon[step]!, right.polygon[(offset - step + count * 2) % count]!)
			)
				backward = false;
			if (!forward && !backward) break;
		}
		if (forward || backward) return true;
	}
	return false;
}

/**
 * Drop a face that its own source's nearer face covers exactly (C.5).
 *
 * A Wall parallel to the cut projects its two faces to the same sheet region;
 * the back face can then only hide what the front face already hides, and the
 * front face does it from a strictly smaller depth. The 1e-6 separation is the
 * classifier's own hiding margin, so every point the dropped face hid stays
 * hidden. A mitered, oblique or otherwise different projection never matches
 * and both faces stay: the check is an identity, not an approximation. The
 * near face must also carry every interior seam of the far face, or dropping it
 * would lose the material that seam represents.
 */
function sameSegment(
	left: readonly [SectionVec2, SectionVec2],
	right: readonly [SectionVec2, SectionVec2],
): boolean {
	const near = (a: SectionVec2, b: SectionVec2): boolean =>
		Math.abs(a[0] - b[0]) <= 1e-9 && Math.abs(a[1] - b[1]) <= 1e-9;
	return (
		(near(left[0], right[0]) && near(left[1], right[1])) ||
		(near(left[0], right[1]) && near(left[1], right[0]))
	);
}

/**
 * The dropped face may not carry material the surviving face lacks. A seam is
 * material, so every interior segment of the far face must already be covered
 * by the near face's interior set before the far face can be dropped.
 */
function coversInterior(near: DominanceFace, far: DominanceFace): boolean {
	if (far.interior.length === 0) return true;
	return far.interior.every((segment) =>
		near.interior.some((other) => sameSegment(segment, other)),
	);
}

export function dropDominatedFaces<T extends DominanceFace>(drafts: T[]): T[] {
	const bySource = new Map<string, number[]>();
	for (const [index, draft] of drafts.entries()) {
		const group = bySource.get(draft.sourceId);
		if (group === undefined) bySource.set(draft.sourceId, [index]);
		else group.push(index);
	}
	const dropped = new Uint8Array(drafts.length);
	for (const group of bySource.values()) {
		if (group.length < 2) continue;
		group.sort((left, right) => drafts[left]!.meanDepth - drafts[right]!.meanDepth);
		for (let farAt = 1; farAt < group.length; farAt += 1) {
			const far = drafts[group[farAt]!]!;
			for (let nearAt = 0; nearAt < farAt; nearAt += 1) {
				const nearIndex = group[nearAt]!;
				if (dropped[nearIndex]) continue;
				const near = drafts[nearIndex]!;
				if (!sameProjection(near, far) || !coversInterior(near, far)) continue;
				let covers = true;
				for (const point of far.polygon) {
					const nearDepth = near.depth.du * point[0] + near.depth.dv * point[1] + near.depth.c;
					const farDepth = far.depth.du * point[0] + far.depth.dv * point[1] + far.depth.c;
					if (!(nearDepth <= farDepth - 1e-6)) {
						covers = false;
						break;
					}
				}
				if (covers) {
					dropped[group[farAt]!] = 1;
					break;
				}
			}
		}
	}
	return drafts.filter((_draft, index) => dropped[index] === 0);
}

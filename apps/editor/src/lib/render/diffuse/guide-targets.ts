/** G4 Stage 6b WS8 · the patches of a solved scene, as places a bounce can aim at. */
import type { OpticalHit } from '../optics/types';
import type { GuideTargets } from '../transport/broad-guide';
import { samplePatch } from './exchange';
import type { PatchGeometry } from './patches';

const luminance = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** `exitance` has three values per patch. */
export function patchTargets(
	patches: readonly PatchGeometry[],
	exitance: ArrayLike<number>,
	targetOf: (hit: OpticalHit) => number,
): GuideTargets {
	const count = patches.length;
	const centres = new Float64Array(count * 3);
	const normals = new Float64Array(count * 3);
	const areas = new Float64Array(count);
	const powers = new Float64Array(count);
	for (let i = 0; i < count; i++) {
		const patch = patches[i]!;
		centres.set(patch.centroid, i * 3);
		normals.set(patch.normal, i * 3);
		areas[i] = patch.area;
		powers[i] =
			patch.area *
			Math.max(0, luminance(exitance[i * 3]!, exitance[i * 3 + 1]!, exitance[i * 3 + 2]!));
	}
	return {
		count,
		centres,
		normals,
		areas,
		powers,
		targetOf,
		point: (target, u0, u1, u2) => samplePatch(patches[target]!, u0, u1, u2).position,
	};
}

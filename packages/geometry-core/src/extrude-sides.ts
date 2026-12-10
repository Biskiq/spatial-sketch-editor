/** Append the socketed side runs of every loop and return their mesh metadata. */
import type { EvaluatedProfile } from './profile';
import type { EvaluatedLoop } from './profile-holes';
import type { FormMeshLoop } from './extrude';

export function appendSideMesh(input: {
	readonly profile: EvaluatedProfile;
	readonly loops: readonly EvaluatedLoop[];
	readonly plane: 'plan' | 'elevation';
	readonly scaleX: number;
	readonly scaleY: number;
	readonly scaleZ: number;
	readonly scaleU: number;
	readonly scaleV: number;
	readonly extent: number;
	readonly positions: number[];
	readonly indices: number[];
	readonly regions: number[];
	readonly vertexLoop: number[];
	readonly vertexArclength: number[];
	readonly vertexPoint: number[];
}): FormMeshLoop[] {
	const { profile, loops, plane, scaleX, scaleY, scaleZ, scaleU, scaleV, extent } = input;
	const { positions, indices, regions, vertexLoop, vertexArclength, vertexPoint } = input;
	const meshLoops: FormMeshLoop[] = [];
	let runIndex = 0;
	for (const [loopIndex, loop] of loops.entries()) {
		const startBottom = new Uint32Array(loop.pointCount);
		const startTop = new Uint32Array(loop.pointCount);
		const endBottom = new Uint32Array(loop.pointCount);
		const endTop = new Uint32Array(loop.pointCount);
		// Each loop owns its arclength, measured in evaluated object metres so the
		// side UV matches the rendered surface at any per-axis scale.
		const arclength = new Float64Array(loop.pointCount);
		for (let point = 1; point < loop.pointCount; point += 1) {
			const previous = loop.pointStart + point - 1;
			const current = loop.pointStart + point;
			const du = (profile.points[current * 2]! - profile.points[previous * 2]!) * scaleU;
			const dv = (profile.points[current * 2 + 1]! - profile.points[previous * 2 + 1]!) * scaleV;
			arclength[point] = arclength[point - 1]! + Math.sqrt(du * du + dv * dv);
		}
		const closingDu =
			(profile.points[loop.pointStart * 2]! -
				profile.points[(loop.pointStart + loop.pointCount - 1) * 2]!) *
			scaleU;
		const closingDv =
			(profile.points[loop.pointStart * 2 + 1]! -
				profile.points[(loop.pointStart + loop.pointCount - 1) * 2 + 1]!) *
			scaleV;
		const perimeter =
			arclength[loop.pointCount - 1]! + Math.sqrt(closingDu * closingDu + closingDv * closingDv);

		for (let point = 0; point < loop.pointCount; point += 1) {
			const index = loop.pointStart + point;
			const u = profile.points[index * 2]!;
			const v = profile.points[index * 2 + 1]!;
			const bottom = plane === 'plan' ? [u * scaleX, 0, v * scaleZ] : [u * scaleX, v * scaleY, 0];
			const top =
				plane === 'plan'
					? [u * scaleX, extent * scaleY, v * scaleZ]
					: [u * scaleX, v * scaleY, extent * scaleZ];
			const crease = profile.pointCreases[index] === 1;
			const startBottomIndex = positions.length / 3;
			positions.push(...bottom);
			const startTopIndex = positions.length / 3;
			positions.push(...top);
			if (crease) {
				const endBottomIndex = positions.length / 3;
				positions.push(...bottom);
				const endTopIndex = positions.length / 3;
				positions.push(...top);
				startBottom[point] = startBottomIndex;
				startTop[point] = startTopIndex;
				endBottom[point] = endBottomIndex;
				endTop[point] = endTopIndex;
			} else {
				startBottom[point] = startBottomIndex;
				startTop[point] = startTopIndex;
				endBottom[point] = startBottomIndex;
				endTop[point] = startTopIndex;
			}
			// Outer loops keep the landed UV mapping (the closing point reads 0).
			// A hole loop duplicates its closing seam: every hole point is a crease,
			// so its end vertex is distinct and can carry the perimeter instead.
			const startArclength = arclength[point]!;
			vertexLoop.push(loopIndex, loopIndex);
			vertexArclength.push(startArclength, startArclength);
			vertexPoint.push(index, index);
			if (crease) {
				const endArclength =
					loop.kind === 'hole' && point === loop.pointCount - 1
						? perimeter
						: arclength[(point + 1) % loop.pointCount]!;
				vertexLoop.push(loopIndex, loopIndex);
				vertexArclength.push(endArclength, endArclength);
				vertexPoint.push(index, index);
			}
		}

		const triangleStart = indices.length;
		for (let segment = 0; segment < loop.pointCount; segment += 1) {
			const next = (segment + 1) % loop.pointCount;
			const bs = startBottom[segment]!;
			const ts = startTop[segment]!;
			const be = endBottom[next]!;
			const te = endTop[next]!;
			if (loop.kind === 'hole') {
				// The material lies outside the hole ring, so its outward normal is the
				// reverse of the outer loop's winding.
				if (plane === 'plan') {
					indices.push(bs, te, ts);
					regions.push(2 + runIndex);
					indices.push(bs, be, te);
					regions.push(2 + runIndex);
				} else {
					indices.push(bs, te, be);
					regions.push(2 + runIndex);
					indices.push(bs, ts, te);
					regions.push(2 + runIndex);
				}
			} else if (plane === 'plan') {
				indices.push(bs, ts, te);
				regions.push(2 + runIndex);
				indices.push(bs, te, be);
				regions.push(2 + runIndex);
			} else {
				indices.push(bs, be, te);
				regions.push(2 + runIndex);
				indices.push(bs, te, ts);
				regions.push(2 + runIndex);
			}
			runIndex += 1;
		}
		meshLoops.push({
			kind: loop.kind,
			key: loop.key,
			pointStart: loop.pointStart,
			pointCount: loop.pointCount,
			triangleStart,
			triangleCount: indices.length - triangleStart,
		});
	}
	return meshLoops;
}

import type { CompiledOpening, CompiledPhysicalWall } from '@portfolio/layout-core/geometry';
import type { OpticalAperture } from './optics/types';

const finite = (values: readonly number[]) => values.every(Number.isFinite);

/**
 * The evaluated openings of one compiled Wall as D3 sampling proposals.
 *
 * One record per Opening, in the Wall's world frame. The centre is the
 * rectangle centre on the Wall's mid-plane; `tangent` is the wall tangent (the
 * opening's width axis) and `v` is world up projected into the opening plane.
 * The profile is the authored arch top in centred elevation metres
 * (`x` from -width/2 to +width/2, `y` from -height/2 up), so a sampler never
 * has to re-read Layout records and a worker never has to carry them.
 *
 * Openings that are not finite or degenerate are dropped rather than repaired:
 * a proposal is optional, and a wrong rectangle would bias the estimator.
 */
export function wallApertures(wall: CompiledPhysicalWall, elevation: number): OpticalAperture[] {
	const result: OpticalAperture[] = [];
	for (const opening of wall.openings) {
		const aperture = apertureOf(wall, opening, elevation);
		if (aperture) result.push(aperture);
	}
	return result;
}

function apertureOf(
	wall: CompiledPhysicalWall,
	opening: CompiledOpening,
	elevation: number,
): OpticalAperture | null {
	const width = opening.width;
	const height = opening.height;
	if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
		return null;
	}
	const [px, pz] = opening.center.point;
	const [tx, tz] = opening.center.tangent;
	const [nx, nz] = opening.center.normal;
	const tangentLength = Math.hypot(tx, tz);
	const normalLength = Math.hypot(nx, nz);
	const centerY = elevation + opening.sillHeight + height / 2;
	if (!finite([px, pz, tx, tz, nx, nz, centerY]) || !(tangentLength > 0) || !(normalLength > 0)) {
		return null;
	}
	const top = opening.profileShape?.topBoundary;
	let profile: readonly (readonly [number, number])[] | null = null;
	if (top && top.length >= 2) {
		const centred: [number, number][] = [];
		let previous = -Infinity;
		let valid = true;
		for (const [x, y] of top) {
			if (!Number.isFinite(x) || !Number.isFinite(y) || x < previous) {
				valid = false;
				break;
			}
			previous = x;
			centred.push([x - width / 2, y - height / 2]);
		}
		if (!valid) return null;
		// The proposal support is exactly the physical profile. A top boundary
		// that does not span the full width would leave un-modelled solid corners,
		// so the opening is dropped rather than guessed as a rectangle.
		if (centred[0]![0] > -width / 2 + 1e-6 || centred[centred.length - 1]![0] < width / 2 - 1e-6)
			return null;
		profile = centred;
	}
	return {
		id: `${wall.wallId}\u0000${opening.openingId}`,
		center: [px, centerY, pz],
		tangent: [tx / tangentLength, 0, tz / tangentLength],
		normal: [nx / normalLength, 0, nz / normalLength],
		width,
		height,
		profile,
	};
}

/** Transform one aperture into another frame (occurrence world transform). */
export function transformAperture(
	aperture: OpticalAperture,
	position: readonly [number, number, number],
	rotation: readonly number[],
): OpticalAperture {
	const apply = (x: number, y: number, z: number): [number, number, number] => [
		rotation[0]! * x + rotation[4]! * y + rotation[8]! * z + position[0],
		rotation[1]! * x + rotation[5]! * y + rotation[9]! * z + position[1],
		rotation[2]! * x + rotation[6]! * y + rotation[10]! * z + position[2],
	];
	const center = apply(aperture.center[0], aperture.center[1], aperture.center[2]);
	const end = apply(
		aperture.center[0] + aperture.tangent[0],
		aperture.center[1],
		aperture.center[2] + aperture.tangent[2],
	);
	const normalEnd = apply(
		aperture.center[0] + aperture.normal[0],
		aperture.center[1],
		aperture.center[2] + aperture.normal[2],
	);
	const tangent = normalize([end[0] - center[0], end[1] - center[1], end[2] - center[2]]);
	const normal = normalize([
		normalEnd[0] - center[0],
		normalEnd[1] - center[1],
		normalEnd[2] - center[2],
	]);
	if (!tangent || !normal) return aperture;
	return {
		...aperture,
		center,
		tangent,
		normal,
	};
}

function normalize(value: readonly [number, number, number]): [number, number, number] | null {
	const length = Math.hypot(value[0], value[1], value[2]);
	if (!(length > 0) || !Number.isFinite(length)) return null;
	return [value[0] / length, value[1] / length, value[2] / length];
}

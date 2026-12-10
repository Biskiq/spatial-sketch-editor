/**
 * Spherical planet/atmosphere geometry.
 *
 * The atmosphere is rotationally symmetric about the observer's radial, so a
 * ray is fully described by the observer radius and the cosine `mu` between
 * the ray and the outward radial. Density is integrated over the radial
 * branches of that line; no world position is needed.
 */

import { clamp, dot } from './math';
import type { AtmosphereProfile, Vec3 } from './types';

/** One radial branch of a straight line through the spherical shell. */
export type RadialBranch = {
	/** Lower radius, at or above the line's impact parameter. */
	readonly lo: number;
	/** Upper radius. */
	readonly hi: number;
};

export type AtmospherePathGeometry = {
	/** Impact parameter of the line: `r0 * sqrt(1 − mu²)`. */
	readonly impactParameterMeters: number;
	readonly groundHit: boolean;
	/** Straight-line distance from the observer to the first ground or top hit. */
	readonly endDistanceMeters: number;
	/** Minimum radius reached before the path leaves the atmosphere. */
	readonly tangentRadiusMeters: number;
	/** Radial branches that make up the optical path, from low to high radius. */
	readonly branches: readonly RadialBranch[];
};

export function observerRadius(profile: AtmosphereProfile, heightMeters: number): number {
	if (!Number.isFinite(heightMeters)) throw new RangeError('height must be finite');
	const maxHeight = profile.topRadiusMeters - profile.groundRadiusMeters;
	if (heightMeters < 0 || heightMeters > maxHeight) {
		throw new RangeError(`height must be within [0, ${maxHeight}] metres`);
	}
	return profile.groundRadiusMeters + heightMeters;
}

/**
 * Resolve a straight ray from `heightMeters` with radial cosine `mu`.
 *
 * The near ground root is used only for a downward ray (`mu < 0`). A ray
 * exactly tangent to the ground is not a ground hit: it skims the surface and
 * continues to the top, which preserves the horizon's long optical path.
 */
export function atmospherePathGeometry(
	profile: AtmosphereProfile,
	heightMeters: number,
	mu: number,
): AtmospherePathGeometry {
	const r0 = observerRadius(profile, heightMeters);
	if (!Number.isFinite(mu) || mu < -1 || mu > 1) {
		throw new RangeError('mu must be within [-1, 1]');
	}
	const top = profile.topRadiusMeters;
	const ground = profile.groundRadiusMeters;
	const oneMinusMu2 = Math.max(0, 1 - mu * mu);
	const impact = r0 * Math.sqrt(oneMinusMu2);

	const groundDiscriminant = ground * ground - r0 * r0 * oneMinusMu2;
	if (mu < 0 && groundDiscriminant >= 0) {
		const tGround = -r0 * mu - Math.sqrt(groundDiscriminant);
		const endDistance = Math.max(0, tGround);
		return {
			impactParameterMeters: impact,
			groundHit: true,
			endDistanceMeters: endDistance,
			tangentRadiusMeters: Math.max(impact, ground),
			branches: endDistance === 0 ? [] : [{ lo: ground, hi: r0 }],
		};
	}

	const topDiscriminant = top * top - r0 * r0 * oneMinusMu2;
	if (topDiscriminant < 0) {
		// Only reachable for a malformed profile whose observer is outside the top.
		return {
			impactParameterMeters: impact,
			groundHit: false,
			endDistanceMeters: 0,
			tangentRadiusMeters: r0,
			branches: [],
		};
	}
	const tTop = Math.max(0, -r0 * mu + Math.sqrt(topDiscriminant));

	if (mu >= 0) {
		return {
			impactParameterMeters: impact,
			groundHit: false,
			endDistanceMeters: tTop,
			tangentRadiusMeters: r0,
			branches: r0 < top ? [{ lo: r0, hi: top }] : [],
		};
	}

	// A downward ray that misses the plain ground descends to its tangent and
	// rises again. Both radial branches carry atmosphere; the straight-line
	// distance to the top is still tTop.
	const tangent = Math.max(impact, ground);
	const branches: RadialBranch[] = [];
	if (tangent < r0) branches.push({ lo: tangent, hi: r0 });
	if (tangent < top) branches.push({ lo: tangent, hi: top });
	return {
		impactParameterMeters: impact,
		groundHit: false,
		endDistanceMeters: tTop,
		tangentRadiusMeters: tangent,
		branches,
	};
}

/**
 * Cosine of the local geometric horizon direction relative to the outward
 * radial. Directions with a smaller cosine meet the ground sphere. At ground
 * level this is exactly zero.
 */
export function horizonCosine(profile: AtmosphereProfile, heightMeters: number): number {
	const r = observerRadius(profile, heightMeters);
	const ratio = profile.groundRadiusMeters / r;
	const cosine = -Math.sqrt(Math.max(0, 1 - ratio * ratio));
	return cosine === 0 ? 0 : cosine;
}

/** True when a direction lies above the local spherical horizon. */
export function isAboveHorizon(
	profile: AtmosphereProfile,
	heightMeters: number,
	direction: Vec3,
	up: Vec3,
): boolean {
	return dot(direction, up) >= horizonCosine(profile, heightMeters);
}

/**
 * Cosine of the direction toward `target` with the outward radial at a point
 * on a ray. Used for the body-transmittance lookup at each in-scattering
 * sample.
 */
export function radialCosineAt(
	up: Vec3,
	viewDirection: Vec3,
	observerHeightMeters: number,
	profile: AtmosphereProfile,
	distanceMeters: number,
	targetDirection: Vec3,
): number {
	const r0 = observerRadius(profile, observerHeightMeters);
	const x = up[0] * r0 + viewDirection[0] * distanceMeters;
	const y = up[1] * r0 + viewDirection[1] * distanceMeters;
	const z = up[2] * r0 + viewDirection[2] * distanceMeters;
	const r = Math.hypot(x, y, z);
	if (!(r > 0)) return 1;
	const radial: Vec3 = [x / r, y / r, z / r];
	return clamp(dot(radial, targetDirection), -1, 1);
}

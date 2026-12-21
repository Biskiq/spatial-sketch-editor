/**
 * G4 Stage 2a · Enclosing optical-scene sphere and directional aperture launch (A2).
 *
 * Computes the union AABB of all V1 occurrences (plus any optional remote
 * casters) and derives the half-diagonal enclosing sphere so that all 8 AABB
 * corners project strictly inside the upstream launch disc for every direction.
 * Never uses a max-coordinate radius that clips elongated scene corners.
 */
import type { Vec3 } from '../atmosphere/types';
import { concentricDisc, tangentFrame } from '../emitters/sampling';
import type { OpticalScene } from '../optics/scene';
import { dot3, freezeContract } from './contract';

export type SceneBox = {
	readonly min: Vec3;
	readonly max: Vec3;
};

export type SceneAperture = {
	readonly bounds: SceneBox;
	readonly center: Vec3;
	readonly halfDiagonal: number;
	readonly padding: number;
	readonly radius: number;
	readonly area: number;
	readonly launchDistance: number;
};

export type ApertureCornerCheck = {
	readonly enclosed: boolean;
	readonly maxProjectedRadius: number;
	readonly apertureRadius: number;
	readonly margin: number;
};

export type ApertureLaunchSample = {
	readonly origin: Vec3;
	/** Travel direction into the scene (`-sourceDirection`). */
	readonly direction: Vec3;
	readonly pdfPerp: number;
	readonly area: number;
};

/** Defensive share of the unguided sky aperture proposal (A7 / ADR §6: ≥ 1/4). */
export const SKY_CASTER_GUIDE_BASE_SHARE = 0.25;

/** Projected caster bounds targeted by a defensive sky-emission mixture. */
export type SkyCasterGuide = {
	readonly baseShare: number;
	readonly boxes: readonly SceneBox[];
};

/** Build a validated caster-bounds sky guide; null when no usable bounds exist. */
export function createSkyCasterGuide(
	bounds: readonly SceneBox[],
	baseShare = SKY_CASTER_GUIDE_BASE_SHARE,
): SkyCasterGuide | null {
	if (!Number.isFinite(baseShare) || baseShare < SKY_CASTER_GUIDE_BASE_SHARE || baseShare > 1)
		throw new Error('Sky caster-guide baseShare must lie in [1/4, 1].');
	const boxes: SceneBox[] = [];
	for (const box of bounds) {
		// A flat caster (a pane or mirror sheet) has one zero extent and still
		// presents a full face; two zero extents present no area at all.
		let flatAxes = 0;
		let usable = true;
		for (let k = 0; k < 3; k += 1) {
			const extent = box.max[k]! - box.min[k]!;
			if (!Number.isFinite(extent) || extent < 0) usable = false;
			else if (extent === 0) flatAxes += 1;
		}
		if (usable && flatAxes <= 1)
			boxes.push({
				min: [box.min[0], box.min[1], box.min[2]],
				max: [box.max[0], box.max[1], box.max[2]],
			});
	}
	return boxes.length ? freezeContract({ baseShare, boxes }) : null;
}

function expandBox(
	acc: { min: [number, number, number]; max: [number, number, number] },
	box: SceneBox,
): void {
	for (let k = 0; k < 3; k += 1) {
		if (box.min[k]! < acc.min[k]!) acc.min[k] = box.min[k]!;
		if (box.max[k]! > acc.max[k]!) acc.max[k] = box.max[k]!;
	}
}

/** Build a scene aperture directly from an explicit union AABB. */
export function createSceneApertureFromBounds(
	bounds: SceneBox,
	options: { readonly padding?: number; readonly launchMargin?: number } = {},
): SceneAperture {
	for (let k = 0; k < 3; k += 1) {
		if (!Number.isFinite(bounds.min[k]!) || !Number.isFinite(bounds.max[k]!))
			throw new Error('SceneAperture bounds must be finite.');
		if (bounds.max[k]! < bounds.min[k]!)
			throw new Error('SceneAperture max must be >= min on every axis.');
	}
	const center: Vec3 = [
		0.5 * (bounds.min[0] + bounds.max[0]),
		0.5 * (bounds.min[1] + bounds.max[1]),
		0.5 * (bounds.min[2] + bounds.max[2]),
	];
	const dx = bounds.max[0] - bounds.min[0];
	const dy = bounds.max[1] - bounds.min[1];
	const dz = bounds.max[2] - bounds.min[2];
	const halfDiagonal = 0.5 * Math.hypot(dx, dy, dz);
	const padding =
		options.padding !== undefined ? options.padding : Math.max(1e-3, 1e-3 * halfDiagonal);
	if (!Number.isFinite(padding) || padding < 0)
		throw new Error('SceneAperture padding must be finite and nonnegative.');
	const radius = Math.max(1e-3, halfDiagonal + padding);
	const launchMargin =
		options.launchMargin !== undefined ? options.launchMargin : Math.max(1e-2, 0.05 * radius);
	if (!Number.isFinite(launchMargin) || launchMargin < 0)
		throw new Error('SceneAperture launchMargin must be finite and nonnegative.');
	return freezeContract({
		bounds: {
			min: [bounds.min[0], bounds.min[1], bounds.min[2]],
			max: [bounds.max[0], bounds.max[1], bounds.max[2]],
		},
		center,
		halfDiagonal,
		padding,
		radius,
		area: Math.PI * radius * radius,
		launchDistance: radius + launchMargin,
	});
}

/**
 * Compute the union enclosing sphere from all live V1 occurrences and optional
 * extra bounds (e.g. remote casters).
 */
export function computeOpticalSceneAperture(
	scene: OpticalScene,
	options: {
		readonly padding?: number;
		readonly launchMargin?: number;
		readonly extraBounds?: readonly SceneBox[];
	} = {},
): SceneAperture {
	const acc: { min: [number, number, number]; max: [number, number, number] } = {
		min: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
		max: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
	};
	let count = 0;
	for (const occurrence of scene.occurrences.values()) {
		const b = occurrence.bounds;
		if (!b || b.isEmpty()) continue;
		expandBox(acc, {
			min: [b.min.x, b.min.y, b.min.z],
			max: [b.max.x, b.max.y, b.max.z],
		});
		count += 1;
	}
	if (options.extraBounds) {
		for (const box of options.extraBounds) {
			expandBox(acc, box);
			count += 1;
		}
	}
	if (count === 0) {
		return createSceneApertureFromBounds({ min: [-1, -1, -1], max: [1, 1, 1] }, options);
	}
	return createSceneApertureFromBounds(acc, options);
}

/**
 * Project all 8 corners of `aperture.bounds` perpendicular to unit `direction`
 * and verify that every corner lies inside the aperture disc of radius
 * `aperture.radius`.
 */
export function verifyApertureEnclosesBounds(
	aperture: SceneAperture,
	direction: Vec3,
): ApertureCornerCheck {
	const len = Math.hypot(direction[0], direction[1], direction[2]);
	if (!(len > 0) || !Number.isFinite(len))
		throw new Error('Aperture check direction must be a finite nonzero vector.');
	const unit: Vec3 = [direction[0] / len, direction[1] / len, direction[2] / len];
	const { min, max } = aperture.bounds;
	const { center } = aperture;
	let maxProjectedRadius = 0;
	for (let ix = 0; ix < 2; ix += 1) {
		const x = (ix === 0 ? min[0] : max[0]) - center[0];
		for (let iy = 0; iy < 2; iy += 1) {
			const y = (iy === 0 ? min[1] : max[1]) - center[1];
			for (let iz = 0; iz < 2; iz += 1) {
				const z = (iz === 0 ? min[2] : max[2]) - center[2];
				const proj = dot3([x, y, z], unit);
				const px = x - proj * unit[0];
				const py = y - proj * unit[1];
				const pz = z - proj * unit[2];
				const r = Math.hypot(px, py, pz);
				if (r > maxProjectedRadius) maxProjectedRadius = r;
			}
		}
	}
	const margin = aperture.radius - maxProjectedRadius;
	return freezeContract({
		enclosed: margin >= -1e-12,
		maxProjectedRadius,
		apertureRadius: aperture.radius,
		margin,
	});
}

/**
 * Sample an upstream launch origin on the perpendicular aperture disc for a
 * distant or sky direction `sourceDirection` (pointing toward the source).
 * The emitted photon travels along `-sourceDirection`.
 */
export function sampleApertureLaunch(
	aperture: SceneAperture,
	sourceDirection: Vec3,
	u1: number,
	u2: number,
): ApertureLaunchSample {
	const [dx, dy] = concentricDisc(u1, u2);
	const [t, b] = tangentFrame(sourceDirection);
	const r = aperture.radius;
	const d = aperture.launchDistance;
	const origin: Vec3 = [
		aperture.center[0] + d * sourceDirection[0] + r * (dx * t[0] + dy * b[0]),
		aperture.center[1] + d * sourceDirection[1] + r * (dx * t[1] + dy * b[1]),
		aperture.center[2] + d * sourceDirection[2] + r * (dx * t[2] + dy * b[2]),
	];
	return freezeContract({
		origin,
		direction: [-sourceDirection[0], -sourceDirection[1], -sourceDirection[2]],
		pdfPerp: 1 / aperture.area,
		area: aperture.area,
	});
}

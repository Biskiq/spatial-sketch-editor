/**
 * G1 pinned Type C profile as a direction factor: the one evaluation the G1
 * estimator and D1's settled direct light share.
 *
 * `axes` are the world images of the light's local +X, +Y and +Z. The
 * photometric axis (γ = 0) is local −Z and C = 0 is local +X, so an authored
 * rotation turns the distribution with its light. The factor is h(ω) / h_peak:
 * the Point's stored candela is its intensity along the peak, and
 * I(ω) = candela · factor(ω).
 */
import {
	photometricAngles,
	tableIntensity,
	type PhotometricTable,
} from '@portfolio/project-model/photometry';
import type { Vec3 } from './sampling';

export type ProfileFrame = readonly [Vec3, Vec3, Vec3];

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The profile factor toward a world direction leaving the source (any length). */
export function profileFactor(
	table: PhotometricTable,
	peak: number,
	axes: ProfileFrame,
	outgoing: Vec3,
): number {
	if (!(peak > 0)) return 0;
	const local: Vec3 = [dot(outgoing, axes[0]), dot(outgoing, axes[1]), dot(outgoing, axes[2])];
	const { gamma, c } = photometricAngles(local);
	return Math.max(0, tableIntensity(table, gamma, c)) / peak;
}

/** A `DirectSource` profile closure over one table and frame. */
export function typeCProfile(
	table: PhotometricTable,
	peak: number,
	axes: ProfileFrame,
): (outgoing: Vec3) => number {
	return (outgoing) => profileFactor(table, peak, axes, outgoing);
}

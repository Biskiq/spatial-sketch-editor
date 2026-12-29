/**
 * G4 · CP3C.2 light of a rectangular lamp that goes straight to a convex planar solid.
 *
 * For one direction the start on the lamp is integrated exactly, as the start on a pane is for the
 * sun: the lamp's rectangle clips the light like an opening does. What is left to draw is the
 * direction. It comes evenly out of a box of slopes that holds every line from the lamp to the solid.
 */
import type { Vec3 } from '../atmosphere/types';
import type { RectEmitter } from '../emitters/sampling';
import { queryOpticalScene } from '../optics/query';
import type { OpticalScene } from '../optics/scene';
import type { AdmittedForwardSource } from './forward-source-admission';

export type PlanarLamp = {
	readonly emitter: RectEmitter;
	readonly centre: Vec3;
	/** Half edges. */
	readonly u: Vec3;
	readonly v: Vec3;
	/** The way it shines. */
	readonly normal: Vec3;
	/** Slopes along `u` and `v` over the way out: `[from, to]` of each. */
	readonly slopes: readonly [readonly [number, number], readonly [number, number]];
};

/**
 * Whether production may own lamp words. It may not: with the photons that carry the rest of the
 * light, neither of the two lamp controls of `synthesis/c2-controls.ts` clears the B threshold.
 */
export const LAMP_WORDS_ADMITTED = false;

/** A solid nearer to the plane of the lamp than this is left to photons: its slopes have no bound. */
const LEAST_GAP_M = 1e-2;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (a: Vec3): Vec3 => {
	const l = Math.hypot(a[0], a[1], a[2]);
	return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];

/** The lamp as an opening towards the convex hull of `corners`, or null when it has no bound. */
export function planarLampTowards(
	emitter: RectEmitter,
	corners: readonly Vec3[],
): PlanarLamp | null {
	const { center, u, v } = emitter;
	const normal = unit(cross(u, v));
	const [eu, ev] = [unit(u), unit(v)];
	const [ru, rv] = [Math.hypot(...u), Math.hypot(...v)];
	const range = (): [number, number] => [Infinity, -Infinity];
	const [su, sv] = [range(), range()];
	for (const corner of corners) {
		const to = sub(corner, center);
		const gap = dot(to, normal);
		if (!(gap > LEAST_GAP_M)) return null;
		for (const [slope, at, reach] of [
			[su, dot(to, eu), ru],
			[sv, dot(to, ev), rv],
		] as const) {
			slope[0] = Math.min(slope[0], (at - reach) / gap);
			slope[1] = Math.max(slope[1], (at + reach) / gap);
		}
	}
	return corners.length ? { emitter, centre: center, u, v, normal, slopes: [su, sv] } : null;
}

/** A way out of the lamp, and the solid angle over its density. */
export function samplePlanarLamp(
	{ u, v, normal, slopes: [su, sv] }: PlanarLamp,
	u1: number,
	u2: number,
): { readonly travel: Vec3; readonly solidAngle: number } {
	const [eu, ev] = [unit(u), unit(v)];
	const a = su[0] + u1 * (su[1] - su[0]);
	const b = sv[0] + u2 * (sv[1] - sv[0]);
	const travel = unit([
		normal[0] + a * eu[0] + b * ev[0],
		normal[1] + a * eu[1] + b * ev[1],
		normal[2] + a * eu[2] + b * ev[2],
	]);
	return { travel, solidAngle: planarLampSlopeArea(su, sv) * dot(travel, normal) ** 3 };
}

const planarLampSlopeArea = (
	su: readonly [number, number],
	sv: readonly [number, number],
): number => (su[1] - su[0]) * (sv[1] - sv[0]);

/** No draw brings more than this solid angle. */
export const planarLampBound = ({ slopes }: PlanarLamp): number => planarLampSlopeArea(...slopes);

/** Whether some line from the lamp reaches the solid; one that is all in shadow costs nothing then. */
export function lampReachesSolid(
	scene: OpticalScene,
	lamp: PlanarLamp,
	solidPath: string,
	targets: readonly Vec3[],
): boolean {
	for (const [a, b] of [
		[0, 0],
		[0.8, 0.8],
		[-0.8, 0.8],
		[0.8, -0.8],
		[-0.8, -0.8],
	] as const) {
		const origin = [0, 1, 2].map(
			(k) => lamp.centre[k]! + a * lamp.u[k]! + b * lamp.v[k]! + 1e-4 * lamp.normal[k]!,
		) as unknown as Vec3;
		for (const target of targets) {
			const found = queryOpticalScene(scene, {
				kind: 'nearest',
				ignoreRefusedDielectrics: true,
				ray: { origin, direction: unit(sub(target, origin)), mip: 0, blockBackfaces: true },
			});
			if (found.status === 'uncertain') return true;
			if (found.status === 'hit' && found.hit.instancePath === solidPath) return true;
		}
	}
	return false;
}

export const isPlanarLampSource = (
	source: AdmittedForwardSource,
): source is Extract<AdmittedForwardSource, { kind: 'rect' }> =>
	source.kind === 'rect' && source.shadow;

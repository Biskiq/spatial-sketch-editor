/** S1 · the revision-local chart of one evaluated triangle. */
import type { ChartDomain, ChartTriangle } from '@portfolio/geometry-core';

export type World3 = readonly [number, number, number];
export type WorldTriangle = readonly [World3, World3, World3];

/**
 * Isometric chart of one triangle: origin at its first corner, first axis
 * along its first edge, second axis `n × e1`. Its parity is +1 by construction.
 */
export function triangleLocalDomain(
	roleKey: string,
	world: WorldTriangle,
	cornerNormals?: readonly [World3, World3, World3],
): ChartDomain | null {
	const [a, b, c] = world;
	const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
	const n = [
		ab[1]! * ac[2]! - ab[2]! * ac[1]!,
		ab[2]! * ac[0]! - ab[0]! * ac[2]!,
		ab[0]! * ac[1]! - ab[1]! * ac[0]!,
	];
	const nl = Math.hypot(n[0]!, n[1]!, n[2]!);
	const el = Math.hypot(ab[0]!, ab[1]!, ab[2]!);
	if (!(nl > 0) || !(el > 0)) return null;
	const e1 = ab.map((value) => value / el);
	const unit = n.map((value) => value / nl);
	const e2 = [
		unit[1]! * e1[2]! - unit[2]! * e1[1]!,
		unit[2]! * e1[0]! - unit[0]! * e1[2]!,
		unit[0]! * e1[1]! - unit[1]! * e1[0]!,
	];
	const dot = (x: readonly number[], y: readonly number[]) =>
		x[0]! * y[0]! + x[1]! * y[1]! + x[2]! * y[2]!;
	const chart: ChartTriangle = [
		[0, 0],
		[el, 0],
		[dot(ac, e1), dot(ac, e2)],
	];
	return {
		roleKey,
		chart: [chart],
		world: [world],
		...(cornerNormals === undefined ? {} : { cornerNormals: [cornerNormals] }),
	};
}

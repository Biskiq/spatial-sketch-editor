/** A flat rectangular sheet of the scene, found from its bounds and proved by rays. */
import type { Vec3 } from '../atmosphere/types';
import { queryOpticalScene } from './query';
import type { OpticalScene } from './scene';
import type { OpticalHit } from './types';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export type FlatSheet = {
	readonly path: string;
	readonly centre: Vec3;
	/** Half edges. */
	readonly u: Vec3;
	readonly v: Vec3;
	readonly normal: Vec3;
	readonly area: number;
	/** Hits met along `-normal` and along `+normal`. */
	readonly hits: readonly [OpticalHit, OpticalHit];
};

const FLATNESS_M = 1e-3;
/** Points of the rectangle a sheet must fill, off the seams of its triangles. */
const SHEET_PROBES = [
	[0.31, 0.17],
	[-0.97, 0.95],
	[0.96, 0.94],
	[0.95, -0.97],
	[-0.94, -0.96],
] as const;

export function flatSheet(
	scene: OpticalScene,
	path: string,
	min: Vec3,
	max: Vec3,
): FlatSheet | null {
	const centre: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
	const half: Vec3 = [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2];
	const order = ([0, 1, 2] as const).toSorted((a, b) => half[a] - half[b]);
	const [thin, first, second] = [order[0]!, order[1]!, order[2]!];
	if (!(half[thin] <= FLATNESS_M && half[first] > FLATNESS_M && Number.isFinite(half[second])))
		return null;
	const axis = (i: number, length: number): Vec3 => [
		i === 0 ? length : 0,
		i === 1 ? length : 0,
		i === 2 ? length : 0,
	];
	const [u, v, normal] = [axis(first, half[first]), axis(second, half[second]), axis(thin, 1)];
	const hits: OpticalHit[] = [];
	for (const side of [1, -1]) {
		const lift = side * (half[thin] + FLATNESS_M);
		let found: OpticalHit | null = null;
		for (const [a, b] of SHEET_PROBES) {
			const result = queryOpticalScene(scene, {
				kind: 'nearest',
				ignoreRefusedDielectrics: true,
				ray: {
					origin: [
						centre[0] + a * u[0] + b * v[0] + lift * normal[0],
						centre[1] + a * u[1] + b * v[1] + lift * normal[1],
						centre[2] + a * u[2] + b * v[2] + lift * normal[2],
					],
					direction: [-side * normal[0], -side * normal[1], -side * normal[2]],
					mip: 0,
				},
			});
			// A hole, a bend or something lying on the sheet leaves its light to the photons.
			if (result.status !== 'hit' || result.hit.instancePath !== path) return null;
			if (!(Math.abs(dot(result.hit.normal as Vec3, normal)) > 1 - 1e-9)) return null;
			found ??= result.hit;
		}
		hits.push(found!);
	}
	return {
		path,
		centre,
		u,
		v,
		normal,
		area: 4 * half[first] * half[second],
		hits: [hits[0]!, hits[1]!],
	};
}

/** Every flat sheet of the scene. */
export function* flatSheets(scene: OpticalScene): Generator<FlatSheet, void, undefined> {
	for (const [path, occurrence] of scene.occurrences) {
		if (!occurrence.materials.some((material) => material?.surface.kind === 'thin-sheet')) continue;
		const { min, max } = occurrence.bounds;
		const sheet = flatSheet(scene, path, [min.x, min.y, min.z], [max.x, max.y, max.z]);
		if (sheet) yield sheet;
	}
}

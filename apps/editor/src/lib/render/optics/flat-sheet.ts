/** A flat rectangular sheet of the scene, found from its bounds and proved by its triangles. */
import type { Vec3 } from '../atmosphere/types';
import { FLAT_M, tilesFill } from './flat-tiles';
import { queryOpticalScene } from './query';
import type { BuiltOccurrence, OpticalScene } from './scene';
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
/**
 * Points of the rectangle, off the seams of its triangles, where the scene has to answer with the
 * sheet itself. They find its two faces and what lies on it; they say nothing about openings.
 */
const SHEET_PROBES = [
	[0.31, 0.17],
	[-0.97, 0.95],
	[0.96, 0.94],
	[0.95, -0.97],
	[-0.94, -0.96],
] as const;

/**
 * Whether the triangles of an occurrence are one layer over the whole rectangle: in its plane, all
 * wound one way, of one material that lets nothing through unasked, and with no opening. Rays
 * cannot tell this, for an opening may lie between any of them.
 */
function coversRectangle(
	occurrence: BuiltOccurrence,
	centre: Vec3,
	u: Vec3,
	v: Vec3,
	normal: Vec3,
	area: number,
): boolean {
	const { mesh, world, materials } = occurrence;
	if (occurrence.exact) return false;
	const m = world.elements;
	const { position } = mesh.data;
	const at = (k: number): Vec3 => {
		const [x, y, z] = [position[3 * k]!, position[3 * k + 1]!, position[3 * k + 2]!];
		return [
			m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
			m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
			m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
		];
	};
	const tiles: (readonly [Vec3, Vec3, Vec3])[] = [];
	let material: string | null = null;
	let covered = 0;
	let wound = 0;
	for (const { range, primitive } of mesh.ranges) {
		const own = materials[range.materialIndex];
		// A mask cuts openings that no triangle shows.
		if (own?.surface.kind !== 'thin-sheet' || own.coverage !== null) return false;
		if (material !== null && material !== own.id) return false;
		material = own.id;
		const { indices } = primitive;
		for (let t = 0; t + 2 < indices.length; t += 3) {
			const [a, b, c] = [at(indices[t]!), at(indices[t + 1]!), at(indices[t + 2]!)];
			for (const p of [a, b, c])
				if (Math.abs(dot(p, normal) - dot(centre, normal)) > FLAT_M) return false;
			const [e, f] = [
				[b[0] - a[0], b[1] - a[1], b[2] - a[2]],
				[c[0] - a[0], c[1] - a[1], c[2] - a[2]],
			] as const;
			const twice =
				normal[0] * (e[1] * f[2] - e[2] * f[1]) +
				normal[1] * (e[2] * f[0] - e[0] * f[2]) +
				normal[2] * (e[0] * f[1] - e[1] * f[0]);
			if (twice === 0) continue;
			if (wound !== 0 && Math.sign(twice) !== wound) return false;
			wound = Math.sign(twice);
			covered += Math.abs(twice) / 2;
			tiles.push([a, b, c]);
		}
	}
	const edges = [u, v].flatMap((half) => {
		const length = Math.sqrt(dot(half, half));
		return [1, -1].map((side) => {
			const inward: Vec3 = [
				(-side * half[0]) / length,
				(-side * half[1]) / length,
				(-side * half[2]) / length,
			];
			return { normal: inward, d: length - dot(inward, centre) };
		});
	});
	// One count over every point inside, and by the area that count is one.
	return tilesFill(tiles, normal, edges) && Math.abs(covered - area) <= 1e-6 * area;
}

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
	const area = 4 * half[first] * half[second];
	const occurrence = scene.occurrences.get(path);
	if (!occurrence || !coversRectangle(occurrence, centre, u, v, normal, area)) return null;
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
			// A bend or something lying on the sheet leaves its light to the photons.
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
		area,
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

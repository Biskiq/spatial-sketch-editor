/**
 * X1 · imported triangle islands as marked surfaces.
 *
 * An import has no authored chart. Its identity is the pinned content address
 * S1 already qualifies: content pin, mesh, primitive and local triangle, and a
 * role is the connected, consistently oriented island of that primitive's
 * index topology. X1 seeds marks in **barycentric triangle-local metres** on
 * those islands, keyed by the pin.
 *
 * Consequences, all of them S1's:
 * - the same pin under a rigid move keeps every island role and every mark;
 * - a re-exported or replaced pin has no point correspondence, so its marks
 *   are new (never old pigment on new topology);
 * - a mirrored occurrence is refused by S1 and gets no inherited marks.
 */
import { primitiveIslands } from '$lib/render/correspondence/import-correspondence';
import { triangleLocalDomain } from '$lib/render/correspondence/triangle-local-chart';
import type { ChartDomain } from '@portfolio/geometry-core';

type Vec3 = readonly [number, number, number];

export type ImportStylePrimitive = {
	readonly mesh: number;
	readonly primitive: number;
	/** Stable parser identity `node:mesh:primitive`, when one is available. */
	readonly partKey?: string;
	readonly indices: ArrayLike<number>;
	readonly positions: ArrayLike<number>;
	/** Local-space vertex normals (XYZ), aligned with `positions`. */
	readonly normals?: ArrayLike<number>;
};

export type ImportStyleOccurrence = {
	readonly pin: string;
	/** Scene entity id, separating two placements of the same pinned bytes. */
	readonly occurrence?: string;
	readonly primitives: readonly ImportStylePrimitive[];
	/** Column-major local-to-world matrix, as S1 uses. */
	readonly matrixWorld: ArrayLike<number>;
};

function transform(m: ArrayLike<number>, p: Vec3): Vec3 {
	return [
		m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!,
		m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!,
		m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!,
	];
}

/** Transform a normal by the inverse-transpose of the linear part, then normalize. */
function transformNormal(m: ArrayLike<number>, n: Vec3): Vec3 {
	const a = m[0]!,
		b = m[4]!,
		c = m[8]!;
	const d = m[1]!,
		e = m[5]!,
		f = m[9]!;
	const g = m[2]!,
		h = m[6]!,
		i = m[10]!;
	const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
	if (!(Math.abs(det) > 1e-15)) return [0, 0, 0];
	// Inverse-transpose columns = cofactors of the original matrix / det.
	const x = (e * i - f * h) * n[0] + (f * g - d * i) * n[1] + (d * h - e * g) * n[2];
	const y = (c * h - b * i) * n[0] + (a * i - c * g) * n[1] + (b * g - a * h) * n[2];
	const z = (b * f - c * e) * n[0] + (c * d - a * f) * n[1] + (a * e - b * d) * n[2];
	const length = Math.hypot(x, y, z);
	return length > 1e-12 ? [x / length, y / length, z / length] : [0, 0, 0];
}

const ROLE_PREFIX = 'import-style/1';

/**
 * One chart domain per imported triangle, in its own isometric triangle-local
 * metres. The role key names the S1 island, so a mark survives exactly while
 * the island does, and two triangles never share a cell by accident.
 */
export function importStyleDomains(occurrence: ImportStyleOccurrence): ChartDomain[] {
	const domains: ChartDomain[] = [];
	for (const primitive of occurrence.primitives) {
		const count = Math.floor(primitive.indices.length / 3);
		if (count === 0) continue;
		const islands = primitiveIslands(primitive.indices);
		for (let triangle = 0; triangle < count; triangle += 1) {
			const corner = (k: number): Vec3 => {
				const vertex = primitive.indices[triangle * 3 + k]!;
				return [
					primitive.positions[vertex * 3]!,
					primitive.positions[vertex * 3 + 1]!,
					primitive.positions[vertex * 3 + 2]!,
				];
			};
			const island = islands[triangle]!;
			const owner = occurrence.occurrence === undefined ? '' : `${occurrence.occurrence}|`;
			const part = primitive.partKey ?? `${primitive.mesh}|${primitive.primitive}`;
			const roleKey = `${ROLE_PREFIX}|${occurrence.pin}|${owner}${part}|${island}|t${triangle}`;
			const cornerNormal = (k: number): Vec3 => {
				if (primitive.normals === undefined) return [0, 0, 0];
				const vertex = primitive.indices[triangle * 3 + k]!;
				const localNormal: Vec3 = [
					primitive.normals[vertex * 3] ?? 0,
					primitive.normals[vertex * 3 + 1] ?? 0,
					primitive.normals[vertex * 3 + 2] ?? 0,
				];
				return transformNormal(occurrence.matrixWorld, localNormal);
			};
			const cornerNormals =
				primitive.normals === undefined
					? undefined
					: ([cornerNormal(0), cornerNormal(1), cornerNormal(2)] as const);
			const local = triangleLocalDomain(roleKey, [corner(0), corner(1), corner(2)], cornerNormals);
			if (local === null) continue;
			const world = local.world.map(
				(tri) =>
					tri.map((point) =>
						transform(occurrence.matrixWorld, point as Vec3),
					) as unknown as ChartDomain['world'][number],
			);
			domains.push({
				roleKey,
				chart: local.chart,
				world,
				...(local.cornerNormals === undefined ? {} : { cornerNormals: local.cornerNormals }),
			});
		}
	}
	return domains;
}

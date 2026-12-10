/**
 * S1 · imported geometry correspondence.
 *
 * An imported surface point is joined by its source address: pinned content,
 * mesh, primitive, local triangle, barycentrics, material group and the
 * occurrence transform. Roles are the connected, consistently oriented islands
 * of each primitive's index topology (shared edges, opposite directed use), so
 * a role never spans a fold where winding disagrees.
 *
 * Transitions are deliberately narrow. A byte-identical pin keeps every point:
 * a rigid occurrence motion is an isometry, a non-rigid one a deformation and
 * a change of handedness is refused. Any other pin (a re-export, a replaced
 * GLB) has no point correspondence: every old role dies and every new role is
 * born, whatever the positions say. An invalid (singular or nonfinite)
 * occurrence transform on either side is refused.
 *
 * Each point answers a revision-local triangle chart of its local triangle;
 * the persistent coordinate is the address itself under the pin.
 */
import { validBarycentric, type TransitionClass, type WorldBounds } from '@portfolio/geometry-core';
import type { Matrix4Elements, SurfaceAnswer } from './trace-correspondence';
import { determinant3, validTransform } from './trace-primitive';
import { triangleLocalDomain, type World3 } from './triangle-local-chart';
import { chartDomainPoint } from '@portfolio/geometry-core';

export const IMPORT_EVALUATOR = 'import/oriented-island/1';

export type ImportedPrimitive = {
	readonly mesh: number;
	readonly primitive: number;
	readonly indices: ArrayLike<number>;
	/** Local vertex positions, XYZ. */
	readonly positions: ArrayLike<number>;
	/** Material group per local triangle. */
	readonly materialGroups: ArrayLike<number>;
};

export type ImportedOccurrence = {
	/** Content digest of the pinned source bytes. */
	readonly pin: string;
	readonly primitives: readonly ImportedPrimitive[];
	readonly matrixWorld: Matrix4Elements;
};

export type ImportedIslands = {
	readonly roleKey: (mesh: number, primitive: number, triangle: number) => string | null;
	readonly roles: ReadonlyMap<string, { readonly triangles: number }>;
};

export type ImportedSurfaceAddress = {
	readonly pin: string;
	readonly mesh: number;
	readonly primitive: number;
	readonly triangle: number;
	readonly barycentric: readonly [number, number, number];
	readonly materialGroup: number;
};

/** Oriented islands: triangles joined across an edge only when used in opposite directions. */
export function primitiveIslands(indices: ArrayLike<number>): Int32Array {
	const count = Math.floor(indices.length / 3);
	const parent = Int32Array.from({ length: count }, (_, index) => index);
	const find = (value: number): number => {
		while (parent[value] !== value) {
			parent[value] = parent[parent[value]!]!;
			value = parent[value]!;
		}
		return value;
	};
	const directed = new Map<string, number>();
	for (let triangle = 0; triangle < count; triangle += 1) {
		for (let corner = 0; corner < 3; corner += 1) {
			const a = indices[triangle * 3 + corner]!;
			const b = indices[triangle * 3 + ((corner + 1) % 3)]!;
			directed.set(`${a}>${b}`, triangle);
		}
	}
	for (let triangle = 0; triangle < count; triangle += 1) {
		for (let corner = 0; corner < 3; corner += 1) {
			const a = indices[triangle * 3 + corner]!;
			const b = indices[triangle * 3 + ((corner + 1) % 3)]!;
			const twin = directed.get(`${b}>${a}`);
			if (twin !== undefined) parent[find(twin)] = find(triangle);
		}
	}
	// Dense island ids in first-triangle order, so they are stable for one pin.
	const dense = new Map<number, number>();
	const islands = new Int32Array(count);
	for (let triangle = 0; triangle < count; triangle += 1) {
		const root = find(triangle);
		if (!dense.has(root)) dense.set(root, dense.size);
		islands[triangle] = dense.get(root)!;
	}
	return islands;
}

export function importedIslands(occurrence: ImportedOccurrence): ImportedIslands {
	const table = new Map<string, Int32Array>();
	const roles = new Map<string, { triangles: number }>();
	for (const primitive of occurrence.primitives) {
		const islands = primitiveIslands(primitive.indices);
		table.set(`${primitive.mesh}:${primitive.primitive}`, islands);
		for (const island of islands) {
			const key = JSON.stringify([
				'import',
				occurrence.pin,
				primitive.mesh,
				primitive.primitive,
				island,
			]);
			roles.set(key, { triangles: (roles.get(key)?.triangles ?? 0) + 1 });
		}
	}
	return {
		roles,
		roleKey: (mesh, primitive, triangle) => {
			const island = table.get(`${mesh}:${primitive}`)?.[triangle];
			return island === undefined
				? null
				: JSON.stringify(['import', occurrence.pin, mesh, primitive, island]);
		},
	};
}

export function importedSurfaceAddress(
	occurrence: ImportedOccurrence,
	mesh: number,
	primitive: number,
	triangle: number,
	barycentric: readonly [number, number, number],
): ImportedSurfaceAddress | null {
	const source = occurrence.primitives.find(
		(candidate) => candidate.mesh === mesh && candidate.primitive === primitive,
	);
	if (
		source === undefined ||
		!Number.isInteger(triangle) ||
		triangle < 0 ||
		triangle * 3 + 2 >= source.indices.length ||
		!validBarycentric(barycentric)
	)
		return null;
	return {
		pin: occurrence.pin,
		mesh,
		primitive,
		triangle,
		barycentric,
		materialGroup: source.materialGroups[triangle] ?? -1,
	};
}

/** Answer one imported surface point: its island role and a triangle-local frame. */
export function importedSurfaceAnswer(
	occurrence: ImportedOccurrence,
	mesh: number,
	primitive: number,
	triangle: number,
	barycentric: readonly [number, number, number],
): SurfaceAnswer {
	const address = importedSurfaceAddress(occurrence, mesh, primitive, triangle, barycentric);
	const roleKey = importedIslands(occurrence).roleKey(mesh, primitive, triangle);
	if (address === null || roleKey === null)
		return { kind: 'refused', owner: 'import', code: 'bad-address' };
	const source = occurrence.primitives.find(
		(candidate) => candidate.mesh === mesh && candidate.primitive === primitive,
	)!;
	const corner = (k: number): World3 => {
		const vertex = source.indices[triangle * 3 + k]!;
		return [
			source.positions[vertex * 3]!,
			source.positions[vertex * 3 + 1]!,
			source.positions[vertex * 3 + 2]!,
		];
	};
	const domain = triangleLocalDomain(roleKey, [corner(0), corner(1), corner(2)]);
	const point = domain ? chartDomainPoint(domain, 0, barycentric) : null;
	if (point === null) return { kind: 'refused', owner: 'import', code: 'degenerate' };
	return {
		kind: 'persistent',
		owner: 'import',
		roleKey,
		chartKind: 'triangle-local',
		orientedSide: 'front',
		intrinsic: point.intrinsic,
		position: point.position,
		normal: point.normal,
		dPda: point.dPda,
		dPdb: point.dPdb,
		chartParity: point.parity,
		hints: { defined: [], provenance: `${mesh}:${primitive}:material-${address.materialGroup}` },
	};
}

/** World bounds of every imported vertex under the occurrence transform. */
export function importedBounds(occurrence: ImportedOccurrence): WorldBounds | null {
	const m = occurrence.matrixWorld;
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (const primitive of occurrence.primitives)
		for (let at = 0; at + 2 < primitive.positions.length; at += 3) {
			const [x, y, z] = [
				primitive.positions[at]!,
				primitive.positions[at + 1]!,
				primitive.positions[at + 2]!,
			];
			for (let axis = 0; axis < 3; axis += 1) {
				const value = m[axis]! * x + m[axis + 4]! * y + m[axis + 8]! * z + m[axis + 12]!;
				min[axis] = Math.min(min[axis]!, value);
				max[axis] = Math.max(max[axis]!, value);
			}
		}
	return min[0] === Infinity
		? null
		: { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] };
}

export type ImportedTransition = {
	/** Accepted content identities: the two pins. */
	readonly from: string;
	readonly to: string;
	readonly class: TransitionClass;
	readonly reason: string;
	readonly touchedRoleKeys: readonly string[];
	readonly oldBounds: WorldBounds | null;
	readonly newBounds: WorldBounds | null;
	readonly births: readonly string[];
	readonly deaths: readonly string[];
	readonly toNew: (address: ImportedSurfaceAddress) => ImportedSurfaceAddress | null;
};

function linearPart(m: Matrix4Elements): number[] {
	return [m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!];
}

/** Classify an occurrence motion `next ∘ previous⁻¹` by its linear part. */
function motionClass(previous: Matrix4Elements, next: Matrix4Elements): TransitionClass {
	const a = linearPart(previous);
	const b = linearPart(next);
	if (Math.sign(determinant3(previous)) !== Math.sign(determinant3(next))) return 'ambiguous';
	// Same metric iff the Gram matrices of the column frames agree.
	const gram = (l: number[]) =>
		[0, 1, 2].flatMap((i) =>
			[0, 1, 2].map(
				(j) =>
					l[i * 3]! * l[j * 3]! + l[i * 3 + 1]! * l[j * 3 + 1]! + l[i * 3 + 2]! * l[j * 3 + 2]!,
			),
		);
	const ga = gram(a);
	const gb = gram(b);
	const scale = Math.max(1, ...ga.map(Math.abs));
	return ga.every((value, index) => Math.abs(value - gb[index]!) <= 1e-9 * scale)
		? 'isometry'
		: 'deformation';
}

export function importedTransition(
	previous: ImportedOccurrence,
	next: ImportedOccurrence,
): ImportedTransition {
	const oldRoles = [...importedIslands(previous).roles.keys()];
	const newRoles = [...importedIslands(next).roles.keys()];
	const frame = {
		from: previous.pin,
		to: next.pin,
		oldBounds: importedBounds(previous),
		newBounds: importedBounds(next),
	};
	const refused = (reason: string, touched: readonly string[]) => ({
		...frame,
		class: 'ambiguous' as const,
		reason,
		touchedRoleKeys: touched,
		births: [],
		deaths: [],
		toNew: () => null,
	});
	if (!validTransform(previous.matrixWorld) || !validTransform(next.matrixWorld))
		return refused('invalid-transform', [...new Set([...oldRoles, ...newRoles])].sort());
	if (previous.pin !== next.pin) {
		return {
			...refused('source-replaced', [...oldRoles, ...newRoles].sort()),
			births: newRoles,
			deaths: oldRoles,
		};
	}
	const motion = motionClass(previous.matrixWorld, next.matrixWorld);
	if (motion === 'ambiguous') return refused('handedness-changed', [...oldRoles].sort());
	const moved = previous.matrixWorld.some((value, index) => value !== next.matrixWorld[index]);
	return {
		...frame,
		touchedRoleKeys: moved ? [...oldRoles].sort() : [],
		class: motion,
		reason: motion === 'isometry' ? 'same pin, rigid motion' : 'same pin, non-rigid transform',
		births: [],
		deaths: [],
		toNew: (address) =>
			address.pin === previous.pin
				? importedSurfaceAddress(
						next,
						address.mesh,
						address.primitive,
						address.triangle,
						address.barycentric,
					)
				: null,
	};
}

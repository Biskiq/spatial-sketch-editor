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
 * born, whatever the positions say.
 */
import type { TransitionClass } from '@portfolio/geometry-core';
import type { Matrix4Elements } from './trace-correspondence';

export type ImportedPrimitive = {
	readonly mesh: number;
	readonly primitive: number;
	readonly indices: ArrayLike<number>;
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
	if (source === undefined || triangle < 0 || triangle * 3 + 2 >= source.indices.length)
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

export type ImportedTransition = {
	readonly class: TransitionClass;
	readonly reason: string;
	readonly births: readonly string[];
	readonly deaths: readonly string[];
	readonly toNew: (address: ImportedSurfaceAddress) => ImportedSurfaceAddress | null;
};

function linearPart(m: Matrix4Elements): number[] {
	return [m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!];
}

/** Classify an occurrence motion `next ∘ previous⁻¹` by its linear part. */
function motionClass(previous: Matrix4Elements, next: Matrix4Elements): TransitionClass {
	const det = (l: number[]) =>
		l[0]! * (l[4]! * l[8]! - l[5]! * l[7]!) -
		l[3]! * (l[1]! * l[8]! - l[2]! * l[7]!) +
		l[6]! * (l[1]! * l[5]! - l[2]! * l[4]!);
	const a = linearPart(previous);
	const b = linearPart(next);
	if (Math.sign(det(a)) !== Math.sign(det(b))) return 'ambiguous';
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
	if (previous.pin !== next.pin) {
		return {
			class: 'ambiguous',
			reason: 'source-replaced',
			births: newRoles,
			deaths: oldRoles,
			toNew: () => null,
		};
	}
	const motion = motionClass(previous.matrixWorld, next.matrixWorld);
	if (motion === 'ambiguous') {
		return {
			class: 'ambiguous',
			reason: 'handedness-changed',
			births: [],
			deaths: [],
			toNew: () => null,
		};
	}
	return {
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

/**
 * World faces of an occurrence range, welded by position, and the closed-solid test
 * that decides whether a mesh buries what lies inside it (see contact.ts).
 */
import type { Vec3 } from '../atmosphere/types';
import { cylinderPrism, type WorldSurface } from '../optics/exact-surface';
import type { BuiltOccurrence } from '../optics/scene';
import type { SliceClock } from '../optics/cooperative';

const WELD = 1e6;

/** Oriented world triangles of a closed front-sided surface: a, b, c and outward n per face (12 numbers). */
export type SolidFaces = Float64Array;

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const unitOf = (a: Vec3): Vec3 | null => {
	const l = Math.hypot(...a);
	return l > 0 && Number.isFinite(l) ? scale(a, 1 / l) : null;
};

export type Face = {
	a: Vec3;
	b: Vec3;
	c: Vec3;
	n: Vec3;
	area: number;
	ids: [number, number, number];
};

const IDENTITY4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const;
const IDENTITY3 = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;

export function worldFaces(
	occurrence: BuiltOccurrence,
	rangeIndex: number,
	welded = new Map<string, number>(),
	localFrame = false,
) {
	const { primitive } = occurrence.mesh.ranges[rangeIndex]!;
	const position = occurrence.mesh.data.position;
	const m = localFrame ? IDENTITY4 : occurrence.world.elements;
	const nm = localFrame ? IDENTITY3 : occurrence.normal.elements;
	const point = (vertex: number): [Vec3, number] => {
		const x = position[vertex * 3]!;
		const y = position[vertex * 3 + 1]!;
		const z = position[vertex * 3 + 2]!;
		const w: Vec3 = [
			m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
			m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
			m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
		];
		const key = w.map((value) => Math.round(value * WELD)).join(',');
		let id = welded.get(key);
		if (id === undefined) welded.set(key, (id = welded.size));
		return [w, id];
	};
	const faces: (Face | null)[] = [];
	for (let f = 0; f < primitive.triangleCount; f++) {
		const [a, ia] = point(primitive.indices[f * 3]!);
		const [b, ib] = point(primitive.indices[f * 3 + 1]!);
		const [c, ic] = point(primitive.indices[f * 3 + 2]!);
		const local = (k: number) => {
			const v = primitive.indices[f * 3 + k]!;
			return [position[v * 3]!, position[v * 3 + 1]!, position[v * 3 + 2]!] as Vec3;
		};
		const lc = cross(sub(local(1), local(0)), sub(local(2), local(0)));
		const n = unitOf([
			nm[0]! * lc[0] + nm[3]! * lc[1] + nm[6]! * lc[2],
			nm[1]! * lc[0] + nm[4]! * lc[1] + nm[7]! * lc[2],
			nm[2]! * lc[0] + nm[5]! * lc[1] + nm[8]! * lc[2],
		]);
		const area = Math.hypot(...cross(sub(b, a), sub(c, a))) / 2;
		faces.push(n && area > 1e-12 ? { a, b, c, n, area, ids: [ia, ib, ic] } : null);
	}
	return faces;
}

/**
 * The faces an exact surface cuts receivers with. A sphere is admitted only in clear space,
 * so it buries nothing. A cylinder may rest a cap on another surface, and buries the disc
 * under it; the prism keeps that outline within `RIM_TOLERANCE`.
 */
function exactContact(surface: WorldSurface, sides: ReadonlySet<number>): SolidFaces | null {
	return surface.kind === 'sphere' || sides.has(1) ? null : cylinderPrism(surface);
}

/**
 * A closed solid: all ranges opaque and one-sided on the same side, and every welded
 * directed edge matched by exactly one opposite edge. A ray whose first hit is such a
 * mesh's non-receiving side started inside it.
 */
export function closedSolid(occurrence: BuiltOccurrence): {
	closed: boolean;
	solid: SolidFaces | null;
} {
	const no = { closed: false, solid: null };
	const sides = new Set<number>();
	for (const { range } of occurrence.mesh.ranges) {
		const material = occurrence.materials[range.materialIndex];
		// Qualified dielectric solids are closed contact occluders too: a diffuse
		// receiver under a glass block must not keep a patch inside its medium.
		const dielectric =
			material?.surface.kind === 'dielectric' && occurrence.solid?.status === 'qualified';
		const contactSolid = material?.surface.kind === 'opaque' || dielectric;
		if (!material || !contactSolid || (!dielectric && material.side === 2)) return no;
		sides.add(material.side);
	}
	if (sides.size !== 1) return no;
	if (occurrence.exact) return { closed: true, solid: exactContact(occurrence.exact, sides) };
	const all: Face[] = [];
	const edges = new Map<string, number>();
	const welded = new Map<string, number>();
	let triangles = 0;
	for (let r = 0; r < occurrence.mesh.ranges.length; r++)
		for (const face of worldFaces(occurrence, r, welded)) {
			if (!face) continue;
			triangles++;
			all.push(face);
			const [a, b, c] = face.ids;
			for (const [p, q] of [
				[a, b],
				[b, c],
				[c, a],
			] as const)
				edges.set(`${p}>${q}`, (edges.get(`${p}>${q}`) ?? 0) + 1);
		}
	if (!triangles) return no;
	for (const [edge, count] of edges) {
		const [p, q] = edge.split('>');
		if (count !== 1 || edges.get(`${q}>${p}`) !== 1) return no;
	}
	if (sides.has(1)) return { closed: true, solid: null };
	const solid = new Float64Array(all.length * 12);
	all.forEach((f, i) => {
		solid.set([...f.a, ...f.b, ...f.c, ...f.n], i * 12);
	});
	return { closed: true, solid };
}

/** Cooperative variant of `closedSolid` (WS5/C18) yielding across `clock` budgets. */
export async function closedSolidCooperative(
	occurrence: BuiltOccurrence,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<{ closed: boolean; solid: SolidFaces | null } | null> {
	const no = { closed: false, solid: null };
	const sides = new Set<number>();
	for (const { range } of occurrence.mesh.ranges) {
		const material = occurrence.materials[range.materialIndex];
		// Qualified dielectric solids are closed contact occluders too: a diffuse
		// receiver under a glass block must not keep a patch inside its medium.
		const dielectric =
			material?.surface.kind === 'dielectric' && occurrence.solid?.status === 'qualified';
		const contactSolid = material?.surface.kind === 'opaque' || dielectric;
		if (!material || !contactSolid || (!dielectric && material.side === 2)) return no;
		sides.add(material.side);
	}
	if (sides.size !== 1) return no;
	if (occurrence.exact) return { closed: true, solid: exactContact(occurrence.exact, sides) };
	const all: Face[] = [];
	const edges = new Map<string, number>();
	const welded = new Map<string, number>();
	let triangles = 0;
	for (let r = 0; r < occurrence.mesh.ranges.length; r++) {
		if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
		const rangeFaces = worldFaces(occurrence, r, welded);
		for (let fi = 0; fi < rangeFaces.length; fi++) {
			if (fi > 0 && fi % 256 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
				return null;
			const face = rangeFaces[fi];
			if (!face) continue;
			triangles++;
			all.push(face);
			const [a, b, c] = face.ids;
			for (const [p, q] of [
				[a, b],
				[b, c],
				[c, a],
			] as const)
				edges.set(`${p}>${q}`, (edges.get(`${p}>${q}`) ?? 0) + 1);
		}
	}
	if (!triangles) return no;
	let edgeCount = 0;
	for (const [edge, count] of edges) {
		edgeCount += 1;
		if (edgeCount % 512 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		const [p, q] = edge.split('>');
		if (count !== 1 || edges.get(`${q}>${p}`) !== 1) return no;
	}
	if (sides.has(1)) return { closed: true, solid: null };
	const solid = new Float64Array(all.length * 12);
	for (let i = 0; i < all.length; i++) {
		if (i > 0 && i % 512 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		const f = all[i]!;
		solid.set([...f.a, ...f.b, ...f.c, ...f.n], i * 12);
	}
	return { closed: true, solid };
}

/**
 * D4 · rigid translation of local-frame patch geometry to world space.
 */
import type { Vec3 } from '../atmosphere/types';
import type { BuiltOccurrence } from '../optics/scene';
import { unitOf } from './faces';

export type Frame = {
	origin: Vec3;
	u: Vec3;
	v: Vec3;
	du: number;
	dv: number;
	nu: number;
	nv: number;
};

export type LocalPatchGeometry = {
	area: number;
	centroid: Vec3;
	normal: Vec3;
	triangles: Float64Array;
	normals: Float64Array;
	faces: Int32Array;
	cdf: Float64Array;
};

/** Transform local patch geometry to the occurrence's world frame (rigid placements). */
export function worldGeometry(
	occurrence: BuiltOccurrence,
	geometry: LocalPatchGeometry,
): LocalPatchGeometry {
	const m = occurrence.world.elements;
	const nm = occurrence.normal.elements;
	const point = (triangles: Float64Array, at: number): Vec3 => {
		const x = triangles[at]!;
		const y = triangles[at + 1]!;
		const z = triangles[at + 2]!;
		return [
			m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
			m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
			m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
		];
	};
	const triangles = new Float64Array(geometry.triangles.length);
	for (let i = 0; i < geometry.triangles.length; i += 3) {
		const p = point(geometry.triangles, i);
		triangles[i] = p[0];
		triangles[i + 1] = p[1];
		triangles[i + 2] = p[2];
	}
	const normals = new Float64Array(geometry.normals.length);
	for (let i = 0; i < geometry.normals.length; i += 3) {
		const x = geometry.normals[i]!;
		const y = geometry.normals[i + 1]!;
		const z = geometry.normals[i + 2]!;
		const n = unitOf([
			nm[0]! * x + nm[3]! * y + nm[6]! * z,
			nm[1]! * x + nm[4]! * y + nm[7]! * z,
			nm[2]! * x + nm[5]! * y + nm[8]! * z,
		]) ?? [0, 1, 0];
		normals[i] = n[0];
		normals[i + 1] = n[1];
		normals[i + 2] = n[2];
	}
	const transformVec = (v: Vec3): Vec3 => [
		m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2],
		m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2],
		m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2],
	];
	const origin = point(new Float64Array([...geometry.centroid, 0, 0, 0, 0, 0, 0]), 0);
	const normal = unitOf(transformVec(geometry.normal)) ?? [0, 1, 0];
	return {
		area: geometry.area * Math.abs(occurrence.world.determinant()),
		centroid: origin,
		normal,
		triangles,
		normals,
		faces: geometry.faces,
		cdf: geometry.cdf,
	};
}

export function worldFrame(occurrence: BuiltOccurrence, frame: Frame): Frame {
	const m = occurrence.world.elements;
	const point = (v: Vec3): Vec3 => [
		m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2] + m[12]!,
		m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2] + m[13]!,
		m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2] + m[14]!,
	];
	const linear = (v: Vec3): Vec3 => [
		m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2],
		m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2],
		m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2],
	];
	const u = linear(frame.u);
	const v = linear(frame.v);
	const su = Math.hypot(...u);
	const sv = Math.hypot(...v);
	return {
		origin: point(frame.origin),
		u: unitOf(u) ?? frame.u,
		v: unitOf(v) ?? frame.v,
		du: frame.du * su,
		dv: frame.dv * sv,
		nu: frame.nu,
		nv: frame.nv,
	};
}

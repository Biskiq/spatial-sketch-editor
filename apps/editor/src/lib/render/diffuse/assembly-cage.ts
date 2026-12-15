/**
 * D4 · rigid assembly geometry, local cages and source/cage predicates.
 *
 * A native definition placement is described in the local frame of its first
 * member. All members of a placement share one rigid relative layout, so the
 * whole multi-member assembly can be tested, transformed and clipped once.
 */
import type { Vec3 } from '../atmosphere/types';
import type { BuiltOccurrence } from '../optics/scene';
import type { DiffuseSources } from './types';

export type MutableVec3 = [number, number, number];
export type AssemblyBox = { min: MutableVec3; max: MutableVec3 };

/** Column-major 4×4 matrix elements (three.js `Matrix4.elements`). */
export type Frame = readonly number[];

export const frameOf = (occurrence: BuiltOccurrence): Frame => occurrence.world.elements;

export function rigidTransform(world: readonly number[]): boolean {
	if (!world.every(Number.isFinite)) return false;
	const cols: Vec3[] = [
		[world[0]!, world[1]!, world[2]!],
		[world[4]!, world[5]!, world[6]!],
		[world[8]!, world[9]!, world[10]!],
	];
	for (const col of cols) {
		const length = Math.hypot(...col);
		if (!(Math.abs(length - 1) <= 1e-4)) return false;
	}
	const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
	if (Math.abs(dot(cols[0]!, cols[1]!)) > 1e-4) return false;
	if (Math.abs(dot(cols[0]!, cols[2]!)) > 1e-4) return false;
	if (Math.abs(dot(cols[1]!, cols[2]!)) > 1e-4) return false;
	const determinant =
		cols[0]![0] * (cols[1]![1] * cols[2]![2] - cols[1]![2] * cols[2]![1]) -
		cols[1]![0] * (cols[0]![1] * cols[2]![2] - cols[0]![2] * cols[2]![1]) +
		cols[2]![0] * (cols[0]![1] * cols[1]![2] - cols[0]![2] * cols[1]![1]);
	return determinant > 0;
}

/** Inverse of a rigid column-major transform (rotation transpose, −Rᵀt). */
export function inverseRigid(m: Frame): number[] {
	const r00 = m[0]!,
		r10 = m[1]!,
		r20 = m[2]!;
	const r01 = m[4]!,
		r11 = m[5]!,
		r21 = m[6]!;
	const r02 = m[8]!,
		r12 = m[9]!,
		r22 = m[10]!;
	const tx = m[12]!,
		ty = m[13]!,
		tz = m[14]!;
	return [
		r00,
		r01,
		r02,
		0,
		r10,
		r11,
		r12,
		0,
		r20,
		r21,
		r22,
		0,
		-(r00 * tx + r10 * ty + r20 * tz),
		-(r01 * tx + r11 * ty + r21 * tz),
		-(r02 * tx + r12 * ty + r22 * tz),
		1,
	];
}

export function multiplyFrame(a: Frame, b: Frame): number[] {
	const out = new Array<number>(16);
	for (let col = 0; col < 4; col++)
		for (let row = 0; row < 4; row++) {
			let sum = 0;
			for (let k = 0; k < 4; k++) sum += a[k * 4 + row]! * b[col * 4 + k]!;
			out[col * 4 + row] = sum;
		}
	return out;
}

/** Map target-local coordinates into the coordinate frame of `frame` (inverse(frame) · target). */
export const intoFrame = (frame: Frame, target: Frame): number[] =>
	multiplyFrame(inverseRigid(frame), target);

/** Rigid world transform taking world coordinates in `from` to world coordinates in `to`. */
export const worldTransform = (from: Frame, to: Frame): number[] =>
	multiplyFrame(to, inverseRigid(from));

export const transformPoint = (m: Frame, p: Vec3): MutableVec3 => [
	m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!,
	m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!,
	m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!,
];

export function transformDirection(m: Frame, d: Vec3): Vec3 {
	const v: Vec3 = [
		m[0]! * d[0] + m[4]! * d[1] + m[8]! * d[2],
		m[1]! * d[0] + m[5]! * d[1] + m[9]! * d[2],
		m[2]! * d[0] + m[6]! * d[1] + m[10]! * d[2],
	];
	const length = Math.hypot(...v);
	return length > 0 ? [v[0] / length, v[1] / length, v[2] / length] : v;
}

export function framesClose(a: Frame, b: Frame, tolerance = 1e-4): boolean {
	for (let i = 0; i < 16; i++) if (Math.abs(a[i]! - b[i]!) > tolerance) return false;
	return true;
}

export function expandedBox(box: AssemblyBox, margin: number): AssemblyBox {
	return {
		min: [box.min[0] - margin, box.min[1] - margin, box.min[2] - margin],
		max: [box.max[0] + margin, box.max[1] + margin, box.max[2] + margin],
	};
}

export function emptyBounds(): AssemblyBox {
	return {
		min: [Infinity, Infinity, Infinity],
		max: [-Infinity, -Infinity, -Infinity],
	};
}

export function includePoint(box: AssemblyBox, p: Vec3) {
	box.min[0] = Math.min(box.min[0], p[0]);
	box.min[1] = Math.min(box.min[1], p[1]);
	box.min[2] = Math.min(box.min[2], p[2]);
	box.max[0] = Math.max(box.max[0], p[0]);
	box.max[1] = Math.max(box.max[1], p[1]);
	box.max[2] = Math.max(box.max[2], p[2]);
}

export function includeBox(box: AssemblyBox, other: AssemblyBox) {
	includePoint(box, other.min);
	includePoint(box, other.max);
}

export function localBoundsOf(occurrence: BuiltOccurrence): AssemblyBox {
	const { min, max } = occurrence.mesh.bounds;
	return { min: [min.x, min.y, min.z], max: [max.x, max.y, max.z] };
}

/** World AABB of a local box transformed by a rigid frame (fast rejection only). */
export function worldAabbFromFrame(frame: Frame, local: AssemblyBox): AssemblyBox {
	const out = emptyBounds();
	for (let i = 0; i < 8; i++) {
		const point = transformPoint(frame, [
			i & 1 ? local.max[0] : local.min[0],
			i & 2 ? local.max[1] : local.min[1],
			i & 4 ? local.max[2] : local.min[2],
		]);
		includePoint(out, point);
	}
	return out;
}

export function boxesOverlap(a: AssemblyBox, b: AssemblyBox): boolean {
	return (
		b.min[0] <= a.max[0] &&
		b.max[0] >= a.min[0] &&
		b.min[1] <= a.max[1] &&
		b.max[1] >= a.min[1] &&
		b.min[2] <= a.max[2] &&
		b.max[2] >= a.min[2]
	);
}

export function insideBox(box: AssemblyBox, p: Vec3, pad = 1e-9): boolean {
	return (
		p[0] >= box.min[0] - pad &&
		p[0] <= box.max[0] + pad &&
		p[1] >= box.min[1] - pad &&
		p[1] <= box.max[1] + pad &&
		p[2] >= box.min[2] - pad &&
		p[2] <= box.max[2] + pad
	);
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
function normalized(a: Vec3): Vec3 | null {
	const length = Math.hypot(a[0], a[1], a[2]);
	return length > 1e-12 ? [a[0] / length, a[1] / length, a[2] / length] : null;
}

/** Separating-axis test between an AABB cage and a one-sided rectangle emitter OBB. */
export function rectIntersectsBox(box: AssemblyBox, center: Vec3, u: Vec3, v: Vec3): boolean {
	if (insideBox(box, center)) return true;
	const uLength = Math.hypot(u[0], u[1], u[2]);
	const vLength = Math.hypot(v[0], v[1], v[2]);
	if (uLength <= 1e-12 || vLength <= 1e-12) return false;
	const uDir = normalized(u);
	const vDir = normalized(v);
	if (!uDir || !vDir) return false;
	const normal = normalized(cross(uDir, vDir));
	const rectAxes: { axis: Vec3; extent: number }[] = [
		{ axis: uDir, extent: uLength },
		{ axis: vDir, extent: vLength },
	];
	if (normal) rectAxes.push({ axis: normal, extent: 0 });
	else {
		const corners: Vec3[] = [
			[center[0] + u[0] + v[0], center[1] + u[1] + v[1], center[2] + u[2] + v[2]],
			[center[0] + u[0] - v[0], center[1] + u[1] - v[1], center[2] + u[2] - v[2]],
			[center[0] - u[0] + v[0], center[1] - u[1] + v[1], center[2] - u[2] + v[2]],
			[center[0] - u[0] - v[0], center[1] - u[1] - v[1], center[2] - u[2] - v[2]],
		];
		return corners.some((corner) => insideBox(box, corner));
	}
	const boxCenter: Vec3 = [
		(box.min[0] + box.max[0]) / 2,
		(box.min[1] + box.max[1]) / 2,
		(box.min[2] + box.max[2]) / 2,
	];
	const half: Vec3 = [
		(box.max[0] - box.min[0]) / 2,
		(box.max[1] - box.min[1]) / 2,
		(box.max[2] - box.min[2]) / 2,
	];
	const delta: Vec3 = [
		center[0] - boxCenter[0],
		center[1] - boxCenter[1],
		center[2] - boxCenter[2],
	];
	const boxAxes: Vec3[] = [
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1],
	];
	const axes: Vec3[] = [...boxAxes, ...rectAxes.map((entry) => entry.axis)];
	for (const rectAxis of rectAxes.map((entry) => entry.axis))
		for (const boxAxis of boxAxes) {
			const candidate = normalized(cross(rectAxis, boxAxis));
			if (candidate) axes.push(candidate);
		}
	for (const rawAxis of axes) {
		const axis = normalized(rawAxis);
		if (!axis) continue;
		const distance = Math.abs(dot(delta, axis));
		const boxRadius =
			half[0] * Math.abs(axis[0]) + half[1] * Math.abs(axis[1]) + half[2] * Math.abs(axis[2]);
		let rectRadius = 0;
		for (const entry of rectAxes) rectRadius += entry.extent * Math.abs(dot(entry.axis, axis));
		if (distance > boxRadius + rectRadius + 1e-9) return false;
	}
	return true;
}

/** An emitter inside or touching a cage makes shared internal rows ambiguous. */
export function hasInternalSource(box: AssemblyBox, sources: DiffuseSources): boolean {
	for (const light of sources.lights) {
		if (light.kind === 'point') {
			if (insideBox(box, light.position)) return true;
		} else if (light.kind === 'rect') {
			const { center, u, v } = light.emitter;
			if (rectIntersectsBox(box, center, u, v)) return true;
		}
	}
	return false;
}

/** Slab intersection with a local box; returns entry/exit distances and faces. */
export function rayBox(
	local: AssemblyBox,
	origin: Vec3,
	direction: Vec3,
): { enter: number; exit: number; enterFace: number; exitFace: number } | null {
	let near = -Infinity;
	let far = Infinity;
	let enterAxis = -1;
	let exitAxis = -1;
	let enterSign = 0;
	let exitSign = 0;
	for (let axis = 0; axis < 3; axis++) {
		const o = origin[axis]!;
		const d = direction[axis]!;
		if (Math.abs(d) < 1e-15) {
			if (o < local.min[axis]! || o > local.max[axis]!) return null;
			continue;
		}
		let t0 = (local.min[axis]! - o) / d;
		let t1 = (local.max[axis]! - o) / d;
		let s0 = 0;
		let s1 = 1;
		if (t0 > t1) {
			[t0, t1] = [t1, t0];
			[s0, s1] = [s1, s0];
		}
		if (t0 > near) {
			near = t0;
			enterAxis = axis;
			enterSign = s0;
		}
		if (t1 < far) {
			far = t1;
			exitAxis = axis;
			exitSign = s1;
		}
		if (near > far) return null;
	}
	if (enterAxis < 0) return null;
	return {
		enter: near,
		exit: far,
		enterFace: enterAxis * 2 + enterSign,
		exitFace: exitAxis * 2 + exitSign,
	};
}

// Object Studio specimen · column-major 4x4 matrix & 3D transform helpers (Y-up, metres).

export const v3 = {
	add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
	sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
	scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
	dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
	cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
	len: (a) => Math.hypot(a[0], a[1], a[2]),
	norm: (a) => {
		const l = Math.hypot(a[0], a[1], a[2]) || 1;
		return [a[0] / l, a[1] / l, a[2] / l];
	},
	lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
};

export function identity() {
	return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

export function multiply(a, b) {
	const o = new Array(16);
	for (let c = 0; c < 4; c += 1) {
		for (let r = 0; r < 4; r += 1) {
			o[c * 4 + r] =
				a[r] * b[c * 4] +
				a[4 + r] * b[c * 4 + 1] +
				a[8 + r] * b[c * 4 + 2] +
				a[12 + r] * b[c * 4 + 3];
		}
	}
	return o;
}

export function perspective(fovy, aspect, near, far) {
	const f = 1 / Math.tan(fovy / 2);
	const nf = 1 / (near - far);
	return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
}

export function ortho(l, r, b, t, n, f) {
	return [
		2 / (r - l), 0, 0, 0,
		0, 2 / (t - b), 0, 0,
		0, 0, -2 / (f - n), 0,
		-(r + l) / (r - l), -(t + b) / (t - b), -(f + n) / (f - n), 1,
	];
}

export function lookAt(eye, target, up) {
	const z = v3.norm(v3.sub(eye, target));
	let x = v3.cross(up, z);
	if (v3.len(x) < 1e-6) x = v3.cross([0, 0, 1], z);
	x = v3.norm(x);
	const y = v3.cross(z, x);
	return [
		x[0], y[0], z[0], 0,
		x[1], y[1], z[1], 0,
		x[2], y[2], z[2], 0,
		-v3.dot(x, eye), -v3.dot(y, eye), -v3.dot(z, eye), 1,
	];
}

export function translation(t) {
	return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0], t[1], t[2], 1];
}

export function scaleMat(s) {
	const [sx, sy, sz] = Array.isArray(s) ? s : [s, s, s];
	return [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1];
}

/** Euler XYZ applied as Rx·Ry·Rz (column-major). */
export function rotation(r) {
	const [x, y, z] = r || [0, 0, 0];
	const cx = Math.cos(x);
	const sx = Math.sin(x);
	const cy = Math.cos(y);
	const sy = Math.sin(y);
	const cz = Math.cos(z);
	const sz = Math.sin(z);
	const rx = [1, 0, 0, 0, 0, cx, sx, 0, 0, -sx, cx, 0, 0, 0, 0, 1];
	const ry = [cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1];
	const rz = [cz, sz, 0, 0, -sz, cz, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
	return multiply(multiply(rx, ry), rz);
}

/** Rodrigues axis-angle rotation matrix (unit axis, radians). */
export function axisAngle(axis, rad) {
	const [x, y, z] = v3.norm(axis);
	const c = Math.cos(rad);
	const s = Math.sin(rad);
	const t = 1 - c;
	return [
		t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
		t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
		t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
		0, 0, 0, 1,
	];
}

/** Extract Euler XYZ [rx, ry, rz] from a pure rotation matrix matching Rx·Ry·Rz. */
export function matToEuler(m) {
	// For M = Rx·Ry·Rz:
	// M[8] = m02 = sin(y), M[4] = m01 = -cos(y)sin(z), M[0] = m00 = cos(y)cos(z)
	// M[9] = m12 = -sin(x)cos(y), M[10] = m22 = cos(x)cos(y)
	const sy = clamp(m[8], -1, 1);
	const y = Math.asin(sy);
	let x;
	let z;
	if (Math.abs(sy) < 0.99999) {
		x = Math.atan2(-m[9], m[10]);
		z = Math.atan2(-m[4], m[0]);
	} else {
		x = Math.atan2(m[6], m[5]);
		z = 0;
	}
	return [x, y, z];
}

export function compose(pos, rot, scale = null) {
	const tr = multiply(translation(pos || [0, 0, 0]), rotation(rot || [0, 0, 0]));
	return scale ? multiply(tr, scaleMat(scale)) : tr;
}

/** Decompose an affine TRS matrix (assuming positive scale, negligible shear). */
export function decomposeTRS(m) {
	const pos = [m[12], m[13], m[14]];
	const sx = Math.hypot(m[0], m[1], m[2]) || 1;
	const sy = Math.hypot(m[4], m[5], m[6]) || 1;
	const sz = Math.hypot(m[8], m[9], m[10]) || 1;
	const rm = [
		m[0] / sx, m[1] / sx, m[2] / sx, 0,
		m[4] / sy, m[5] / sy, m[6] / sy, 0,
		m[8] / sz, m[9] / sz, m[10] / sz, 0,
		0, 0, 0, 1,
	];
	return { pos, rot: matToEuler(rm), scale: [sx, sy, sz] };
}

/** Extract orthonormal [xAxis, yAxis, zAxis] columns from a transform matrix. */
export function basisOf(m) {
	return [
		v3.norm([m[0], m[1], m[2]]),
		v3.norm([m[4], m[5], m[6]]),
		v3.norm([m[8], m[9], m[10]]),
	];
}

export function transformPoint(m, p) {
	const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
	const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
	const z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
	const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
	return [x / w, y / w, z / w, w];
}

export function transformDir(m, d) {
	return [
		m[0] * d[0] + m[4] * d[1] + m[8] * d[2],
		m[1] * d[0] + m[5] * d[1] + m[9] * d[2],
		m[2] * d[0] + m[6] * d[1] + m[10] * d[2],
	];
}

export function invert(m) {
	const a = m;
	const o = new Array(16);
	const b00 = a[0] * a[5] - a[1] * a[4];
	const b01 = a[0] * a[6] - a[2] * a[4];
	const b02 = a[0] * a[7] - a[3] * a[4];
	const b03 = a[1] * a[6] - a[2] * a[5];
	const b04 = a[1] * a[7] - a[3] * a[5];
	const b05 = a[2] * a[7] - a[3] * a[6];
	const b06 = a[8] * a[13] - a[9] * a[12];
	const b07 = a[8] * a[14] - a[10] * a[12];
	const b08 = a[8] * a[15] - a[11] * a[12];
	const b09 = a[9] * a[14] - a[10] * a[13];
	const b10 = a[9] * a[15] - a[11] * a[13];
	const b11 = a[10] * a[15] - a[11] * a[14];
	let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
	if (!det) return identity();
	det = 1 / det;
	o[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * det;
	o[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * det;
	o[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * det;
	o[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * det;
	o[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * det;
	o[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * det;
	o[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * det;
	o[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * det;
	o[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * det;
	o[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * det;
	o[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * det;
	o[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * det;
	o[12] = (a[5] * b07 - a[4] * b09 - a[6] * b06) * det;
	o[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * det;
	o[14] = (a[13] * b01 - a[12] * b03 - a[14] * b00) * det;
	o[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * det;
	return o;
}

export function rayPlane(origin, dir, p0, n) {
	const d = v3.dot(dir, n);
	if (Math.abs(d) < 1e-9) return null;
	const t = v3.dot(v3.sub(p0, origin), n) / d;
	if (t < 0) return null;
	return v3.add(origin, v3.scale(dir, t));
}

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const round = (x, step) => Math.round(x / step) * step;
export const fmt = (x, d = 3) => (Math.abs(x) < 0.5 * 10 ** -d ? 0 : x).toFixed(d);

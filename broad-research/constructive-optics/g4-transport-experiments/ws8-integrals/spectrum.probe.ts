import { it } from 'vitest';
import { wavelengthTables, NODE_BAND } from '$lib/render/g4/wavelength-lanes';
import { sampler } from '$lib/render/transport/random';

// Products of three nonnegative, basis-linear factors.
// Two interior Bernstein residuals on each of BG and GR.
function coefficients(a, b, c) {
	const v = a.map((x, j) => x * b[j] * c[j]);
	for (const i of [2, 1]) {
		const j = i - 1;
		v.push((a[j] * b[i] * c[i] + a[i] * b[j] * c[i] + a[i] * b[i] * c[j] - 2 * v[i] - v[j]) / 3);
		v.push((a[i] * b[j] * c[j] + a[j] * b[i] * c[j] + a[j] * b[j] * c[i] - v[i] - 2 * v[j]) / 3);
	}
	return v;
}
const { basis, dual } = wavelengthTables();
const D = 7,
	C = 4;
function weights(i) {
	const [r, g, b] = basis.subarray(i * 3, i * 3 + 3);
	return [r, g, b, 3 * b * b * g, 3 * b * g * g, 3 * g * g * r, 3 * g * r * r];
}
const projectors = Array.from({ length: 13 }, () => new Float64Array(D * C));
for (let i = 0; i < 800; i++)
	for (const p of [projectors[0], projectors[1 + NODE_BAND[i]]]) {
		weights(i).forEach((w, j) => {
			for (let k = 0; k < C; k++) p[j * C + k] += 0.5 * w * (k === 3 ? 1 : dual[3 * i + k]);
		});
	}
function direct(a, b, c, stride = 1, offset = 0) {
	const v = new Float64Array(C);
	for (let i = offset; i < 800; i += stride) {
		const f = (q) => q[0] * basis[i * 3] + q[1] * basis[i * 3 + 1] + q[2] * basis[i * 3 + 2];
		const w = 0.5 * stride * f(a) * f(b) * f(c);
		for (let k = 0; k < C; k++) v[k] += w * (k === 3 ? 1 : dual[3 * i + k]);
	}
	return v;
}
// Self-contained SIMD contraction. Generate one fixed loop over rows, using
// FP64 lanes in pairs. No native compiler or package needed.
// Signature (input byte offset, output byte offset, row count) -> void.
// The 7 x 4 matrix is stored at byte zero.
function wasm(pages) {
	const leb = (n) => (n < 128 ? [n] : [(n & 127) | 128, ...leb(n >>> 7)]);
	const chunk = (a) => [...leb(a.length), ...a];
	const sec = (id, a) => [id, ...chunk(a)];
	const get = (i) => [32, i],
		constant = (i) => [65, ...leb(i)];
	const advance = (i, s) => [...get(i), ...constant(s), 106, 33, i];
	const code = [0, 3, 64]; // no locals, loop (void)
	for (const c of [0, 2]) {
		code.push(...get(1));
		for (let j = 0; j < D; j++) {
			// v128.load64_splat, v128.load, f64x2.mul, f64x2.add
			code.push(
				...get(0),
				253,
				10,
				3,
				j * 8,
				...constant(0),
				253,
				0,
				4,
				...leb(8 * (C * j + c)),
				253,
				...leb(242),
			);
			if (j) code.push(253, ...leb(240));
		}
		code.push(253, 11, 4, c * 8); // v128.store
	}
	code.push(
		...advance(0, 56),
		...advance(1, 32),
		...get(2),
		...constant(1),
		107,
		34,
		2,
		13,
		0,
		11,
		11,
	);
	const section = [
		0,
		97,
		115,
		109,
		1,
		0,
		0,
		0,
		...sec(1, [1, 96, 3, 127, 127, 127, 0]),
		...sec(3, [1, 0]),
		...sec(5, [1, 0, ...leb(pages)]),
		...sec(7, [2, 1, 109, 2, 0, 1, 102, 0, 0]),
		...sec(10, [1, ...chunk(code)]),
	];
	return new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(section))).exports;
}
it('seven shape coefficients and packed projection', () => {
	const r = sampler(312, 75, 4);
	const rgb = () => [r.next(), r.next(), r.next()];
	let err = 0,
		split = 0,
		den = 0,
		noise = 0;
	for (let i = 0; i < 1000; i++) {
		const a = rgb(),
			b = rgb(),
			c = rgb(),
			v = coefficients(a, b, c),
			ref = direct(a, b, c),
			mc = direct(a, b, c, 100, i % 100);
		for (let k = 0; k < C; k++) {
			const read = (p) => v.reduce((s, x, j) => s + x * p[4 * j + k], 0);
			const z = read(projectors[0]);
			err = Math.max(err, Math.abs(z - ref[k]));
			split = Math.max(split, Math.abs(z - projectors.slice(1).reduce((s, p) => s + read(p), 0)));
			if (k < 3) {
				den += ref[k] ** 2;
				noise += (mc[k] - ref[k]) ** 2;
			}
		}
	}
	const n = 65536;
	const t = performance.now();
	const { m, f } = wasm(90);
	const compiled = performance.now() - t;
	const mat = new Float64Array(m.buffer, 0, D * C),
		x = new Float64Array(m.buffer, 256, n * D);
	const y = new Float64Array(m.buffer, x.byteOffset + x.byteLength, n * C),
		z = new Float64Array(n * C);
	mat.set(projectors[0]);
	for (let i = 0; i < n; i++) x.set(coefficients(rgb(), rgb(), rgb()), D * i);
	function js() {
		for (let i = 0; i < n; i++)
			for (let c = 0; c < C; c++) {
				let s = 0;
				for (let j = 0; j < D; j++) s += x[D * i + j] * mat[C * j + c];
				z[C * i + c] = s;
			}
	}
	function unrolled() {
		for (let i = 0; i < n; i++)
			for (let c = 0; c < C; c++) {
				const a = i * 7;
				z[i * 4 + c] =
					x[a] * mat[c] +
					x[a + 1] * mat[4 + c] +
					x[a + 2] * mat[8 + c] +
					x[a + 3] * mat[12 + c] +
					x[a + 4] * mat[16 + c] +
					x[a + 5] * mat[20 + c] +
					x[a + 6] * mat[24 + c];
			}
	}
	const run = () => f(x.byteOffset, y.byteOffset, n);
	const ms = [[], [], []];
	for (let i = 0; i < 24; i++)
		for (const k of i % 2 ? [0, 1, 2] : [2, 1, 0]) {
			const start = performance.now();
			[js, run, unrolled][k]();
			ms[k].push(performance.now() - start);
		}
	const diff = z.reduce((s, v, j) => s + Number(v !== y[j]), 0);
	console.log(
		'spectrum',
		JSON.stringify({ err, split, noise: Math.sqrt(noise / den), n, compiled, ms, diff }),
	);
	if (diff || err > 1e-10 || split > 1e-10) throw Error('spectral discrepancy');
});

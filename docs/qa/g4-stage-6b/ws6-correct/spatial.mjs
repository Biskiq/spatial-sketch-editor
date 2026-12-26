// Node 26. Use the exact WS6-measure lens and PRNG, resolving its Vite-relative TS import.
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
const hook = registerHooks({
	resolve(id, context, next) {
		return next(id === './stats' ? './stats.ts' : id, context);
	},
});
const {
	createIndependentRng: rng,
	traceIndependentBallLensRay,
	DEFAULT_BALL_LENS_SPEC: lens,
} = await import('../../../../apps/editor/tests/lib/render/g4/ws6-measure/references.ts');
hook.deregister();
const N = 32768,
	seed = 0x61c00,
	cap = 8192,
	side = 4,
	base = 32;
const key = (n, x, y) => n * n + x + n * y;
// A and B are independent. No centre, width, source or fixture argument to the selector.
function select(streams) {
	const votes = [];
	for (let n = base; n <= 512; n *= 2) {
		const bins = new Map();
		for (let s = 0; s < 2; s++) {
			const a = streams[s];
			for (let i = 0; i < a.length; i += 3) {
				const u = (a[i] * n) / side,
					v = (a[i + 1] * n) / side,
					w = a[i + 2];
				if (!w || u < 0 || u >= n || v < 0 || v >= n) continue;
				const x = Math.floor(u),
					y = Math.floor(v),
					id = x + n * y;
				let b = bins.get(id);
				if (!b) bins.set(id, (b = new Float64Array(12)));
				b[s * 6 + ((2 * u) & 1) + 2 * ((2 * v) & 1)] += w;
				b[s * 6 + 4] += w;
				b[s * 6 + 5] += w * w;
			}
		}
		for (const [id, b] of bins) {
			const m = b[4],
				t = b[10],
				ess = Math.min((m * m) / b[5], (t * t) / b[11]);
			if (!(ess >= 64)) continue;
			let j = 0;
			for (let k = 0; k < 4; k++) j += 4 * (b[k] / m - 0.25) * (b[k + 6] / t - 0.25);
			if (j >= 0.085 && j * ess >= 20)
				votes.push({ x: id % n, y: Math.floor(id / n), n, score: j * m * t * n * n });
		}
	}
	return votes;
}
function build(votes, limit) {
	const splits = new Map();
	// Cover each selected box to three levels below it, including ancestor paths.
	function request(n, x, y, score) {
		if (n < base) return;
		const id = key(n, x, y);
		if ((splits.get(id)?.score ?? 0) >= score) return;
		splits.set(id, { n, x, y, score });
		request(n / 2, x >> 1, y >> 1, score);
	}
	for (const { n, x, y, score } of votes)
		for (let j = -2; j < 6; j++)
			for (let i = -2; i < 6; i++)
				if (4 * x + i >= 0 && 4 * x + i < 4 * n && 4 * y + j >= 0 && 4 * y + j < 4 * n)
					request(4 * n, 4 * x + i, 4 * y + j, score / 64);
	const tree = new Map();
	function add(n, x, y) {
		tree.set(key(n, x, y), { n, x, y });
	}
	for (let y = 0; y < base; y++) for (let x = 0; x < base; x++) add(base, x, y);
	let rejected = 0;
	for (const { n, x, y } of [...splits.values()].sort(
		(a, b) => b.score - a.score || a.n - b.n || a.y - b.y || a.x - b.x,
	)) {
		if (!tree.has(key(n, x, y))) continue;
		const close = new Map();
		function mark(n, x, y) {
			if (n < base || x < 0 || x >= n || y < 0 || y >= n) return;
			const id = key(n, x, y);
			if (close.has(id) || !tree.has(id)) return;
			close.set(id, { n, x, y });
			for (const [i, j] of [
				[x - 1, y],
				[x + 1, y],
				[x, y - 1],
				[x, y + 1],
			])
				mark(n / 2, i >> 1, j >> 1);
		}
		mark(n, x, y);
		if (tree.size + 3 * close.size > limit) {
			rejected++;
			continue;
		}
		for (const [id, c] of close) {
			tree.delete(id);
			for (let j = 0; j < 2; j++)
				for (let i = 0; i < 2; i++) add(c.n * 2, 2 * c.x + i, 2 * c.y + j);
		}
	}
	return { tree, rejected };
}
function locate(tree, x, y) {
	for (let n = base; n <= 4096; n *= 2) {
		const cell = tree.get(key(n, Math.floor((x * n) / 4), Math.floor((y * n) / 4)));
		if (cell) return cell;
	}
	throw Error('hole');
}
function graph(tree) {
	const cells = [...tree.values()],
		edges = [];
	for (const [i, c] of cells.entries()) {
		c.i = i;
		c.h = side / c.n;
	}
	for (const c of cells)
		for (const horizontal of [true, false]) {
			if ((horizontal ? c.x : c.y) + 1 >= c.n) continue;
			for (const f of [0.25, 0.75]) {
				const d = locate(
					tree,
					(c.x + (horizontal ? 1 : f)) * c.h,
					(c.y + (horizontal ? f : 1)) * c.h,
				);
				assert(Math.max(d.h / c.h, c.h / d.h) <= 2);
				if (f === 0.75 && d.h >= c.h) continue;
				edges.push([c.i, d.i, Math.min(c.h, d.h)]);
			}
		}
	assert.equal(
		cells.reduce((s, c) => s + c.h ** 2, 0),
		16,
	);
	return { cells, edges };
}
function sample(kind, random, x, y, sigma, p = 1) {
	const a = new Float64Array(3 * N);
	for (let i = 0; i < a.length; i += 3) {
		if (random() >= p) continue;
		let u,
			v,
			w = 1;
		if (kind === 'flat') {
			u = random() * 4;
			v = random() * 4;
		} else if (kind === 'lens') {
			const co = 1 - random() * (1 - Math.cos(lens.sunHalfAngleRad)),
				si = Math.sqrt(1 - co * co);
			const phi = random() * 2 * Math.PI,
				r = 0.1001 * Math.sqrt(random()),
				theta = random() * 2 * Math.PI;
			const d = [si * Math.cos(phi), -co, si * Math.sin(phi)];
			const origin = [0, 0.165, 0].map(
				(z, k) =>
					z -
					0.6 * d[k] +
					r *
						(Math.cos(theta) * [co * Math.cos(phi), si, co * Math.sin(phi)][k] +
							Math.sin(theta) * [-Math.sin(phi), 0, Math.cos(phi)][k]),
			);
			const hit = traceIndependentBallLensRay(lens, origin, d);
			if (!hit.hit) continue;
			u = x + hit.x;
			v = y + hit.z;
			w = hit.throughput;
		} else {
			const r = sigma * Math.sqrt(-2 * Math.log(1 - random())),
				theta = random() * 2 * Math.PI;
			u = x + r * Math.cos(theta);
			v = y + r * Math.sin(theta);
		}
		a[i] = u;
		a[i + 1] = v;
		a[i + 2] = w;
	}
	return a;
}
// Independent deterministic continuous quadrature. Subdivide large cells near the feature.
function project(cells, x, y, sigma, measured) {
	let peak = 0,
		l1 = 0,
		mass = 0;
	for (const c of cells) {
		const h = side / c.n,
			u = c.x * h - x,
			v = c.y * h - y;
		if (Math.max(u, v, -u - h, -v - h) > 8 * sigma) continue;
		const m = Math.max(12, Math.ceil((16 * h) / sigma)),
			step = h / m;
		const a = Array.from({ length: m }, (_, k) =>
			Math.exp(-0.5 * ((u + (k + 0.5) * step) / sigma) ** 2),
		);
		const b = Array.from({ length: m }, (_, k) =>
			Math.exp(-0.5 * ((v + (k + 0.5) * step) / sigma) ** 2),
		);
		const mean = measured
			? measured[c.i] * 2 * Math.PI * sigma * sigma
			: (a.reduce((s, z) => s + z, 0) * b.reduce((s, z) => s + z, 0)) / (m * m);
		peak = Math.max(peak, mean);
		mass += h * h * mean;
		let delta = 0;
		for (const p of a) for (const q of b) delta += Math.abs(p * q - mean);
		l1 += step * step * delta;
	}
	return {
		l1: l1 / (2 * Math.PI * sigma * sigma),
		peakLoss: 1 - peak,
		massError: mass / (2 * Math.PI * sigma * sigma) - 1,
	};
}
// Finite-volume interface test. Jacobi iterated to a fixed precision on the
// same equations as PCG. Tiny separate two-patch exchange has an exact inverse.
function checkField({ cells, edges }, x, y, sigma, state) {
	const L = cells.length,
		E = edges.length,
		roots = 2 ** 21;
	const f = () => new Float64Array(L),
		power = f(),
		area = f(),
		index = new Map();
	for (const c of cells) {
		area[c.i] = c.h ** 2;
		index.set(key(c.n, c.x, c.y), c);
	}
	const random = rng(state);
	for (let i = 0; i < roots; i++) {
		const r = sigma * Math.sqrt(-2 * Math.log(1 - random())),
			theta = random() * 2 * Math.PI;
		power[locate(index, x + r * Math.cos(theta), y + r * Math.sin(theta)).i] += 1 / roots;
	}
	const fac = (1 + roots / 1000) ** (-1 / 3);
	const g = new Float64Array(E),
		diag = area.slice(),
		ij = new Uint32Array(2 * E);
	let hanging = 0;
	for (const [k, [a, b, length]] of edges.entries()) {
		const u = cells[a].h,
			v = cells[b].h;
		if (u !== v) hanging++;
		ij[k * 2] = a;
		ij[k * 2 + 1] = b;
		g[k] = ((((u * u + v * v) * fac) / 16) * length * 2) / (u + v) / 4;
		diag[a] += g[k];
		diag[b] += g[k];
	}
	const scratch = [f(), f(), f()];
	function solve(source) {
		let [z, w, rhs] = scratch;
		z.set(source);
		for (let step = 0; step < 4; step++) {
			for (let i = 0; i < L; i++) rhs[i] = z[i] * area[i];
			for (let t = 0; t < 16; t++) {
				w.set(rhs);
				for (let k = 0; k < E; k++) {
					const a = ij[2 * k],
						b = ij[2 * k + 1];
					w[a] += g[k] * z[b];
					w[b] += g[k] * z[a];
				}
				for (let i = 0; i < L; i++) w[i] /= diag[i];
				[z, w] = [w, z];
			}
		}
		return z.slice();
	}
	const flat = solve(f().fill(1)),
		raw = power.map((p, i) => p / area[i]),
		focus = solve(raw);
	const constant = Math.max(...flat.map((v) => Math.abs(v - 1)));
	const mass = Math.abs(1 - focus.reduce((s, v, i) => s + area[i] * v, 0));
	const mix = (a, b) => a.map((v, i) => v + 100 * b[i]);
	const retained = mix(flat, focus),
		direct = solve(mix(f().fill(1), raw));
	const gainErr =
		Math.max(...direct.map((v, i) => Math.abs(v - retained[i]))) / Math.max(...direct);
	// D1 divide at a non-grid location and integrate different albedos in each leaf.
	const cut = x + 0.003;
	const a = [0, 0],
		b = [0, 0],
		q = [0, 0];
	let transferError = 0;
	for (const c of cells) {
		const left = Math.max(0, Math.min(c.h, cut - c.x * c.h)) * c.h;
		const parts = [left, area[c.i] - left];
		const rho = c.y % 2 ? 0.25 : 0.75;
		for (let j = 0; j < 2; j++) {
			a[j] += parts[j];
			b[j] += parts[j] * rho * retained[c.i];
			q[j] += parts[j] * retained[c.i];
		}
		transferError = Math.max(
			transferError,
			Math.abs((parts[0] * retained[c.i] + parts[1] * retained[c.i]) / area[c.i] - retained[c.i]),
		);
	}
	const [u, v] = b.map((p, j) => p / a[j]),
		l = 0.3 / a[0],
		r = 0.3 / a[1];
	let s = 0,
		t = 0;
	for (let k = 0; k < 30; k++) [s, t] = [u + l * t, v + r * s];
	const coupledError = Math.max(
		Math.abs(s - (u + l * v) / (1 - l * r)),
		Math.abs(t - (v + r * u) / (1 - l * r)),
	);
	const restrictedMassError = Math.abs(q[0] + q[1] - 116) / 116;
	assert(
		Math.max(
			constant,
			mass,
			gainErr,
			transferError / Math.max(...direct),
			coupledError,
			restrictedMassError,
		) < 1e-9,
	);
	assert(Math.min(...focus) >= 0 && hanging > 0);
	const arrays = [area, ij, g, diag];
	const bytes = (list) => list.reduce((sum, v) => sum + v.byteLength, 0);
	const result = project(cells, x, y, sigma, focus);
	return {
		roots,
		hanging,
		constant,
		mass,
		gainErr,
		transferError,
		coupledError,
		restrictedMassError,
		packedGraphBytes: bytes(arrays),
		solveWorkBytes: bytes(scratch),
		...result,
	};
}

const trials = [];
let serial = 0;
for (const [kind, sigma, p] of [
	['flat', 0, 1],
	['gaussian', 0.02, 1],
	['gaussian', 0.04, 1],
	['gaussian', 0.007, 1],
	['lens', 0, 0.55],
	['gaussian', 0.02, 0.55],
	['gaussian', 0.02, 0.00111],
	['gaussian', 0.02, 0],
]) {
	for (let phase = 0; phase < 12; phase++) {
		const rand = rng(seed + 3 * serial++),
			x = phase === 0 ? 2 : 0.5 + 3 * rand(),
			y = phase === 0 ? 2 : 0.5 + 3 * rand();
		const votes = select(
			[1, 2].map((k) => sample(kind, rng(seed + 3 * (serial - 1) + k), x, y, sigma, p)),
		);
		const { tree, rejected } = build(votes, cap);
		const { cells, edges } = graph(tree);
		const h = locate(tree, x, y).h;
		const controls = {};
		if (p === 0) {
			// A blind initial wave, then independent caster-guided probes of the same unknown spot.
			const renewed = select(
				[0, 1].map((k) => sample(kind, rng(seed + 4000 + 2 * phase + k), x, y, sigma, 0.55)),
			);
			const retry = build(renewed, cap);
			controls.retry = {
				leaves: retry.tree.size,
				h: locate(retry.tree, x, y).n ** -1 * side,
				...project(graph(retry.tree).cells, x, y, sigma),
			};
		}
		if (sigma === 0.02 && p === 1) {
			const constrained = build(votes, 4096);
			controls.capped = {
				leaves: constrained.tree.size,
				rejected: constrained.rejected,
				...project(graph(constrained.tree).cells, x, y, sigma),
			};
			// Match cap and target accuracy. Uniform omitted cells are >8 sigma away.
			controls.uniform = [64, 1024, 2048].map((n) => {
				const h = 4 / n,
					roi = [];
				for (let i = Math.floor((x - 8 * sigma) / h); i <= (x + 8 * sigma) / h; i++)
					for (let j = Math.floor((y - 8 * sigma) / h); j <= (y + 8 * sigma) / h; j++)
						roi.push({ n, x: i, y: j });
				return { leaves: n * n, ...project(roi, x, y, sigma) };
			});
			controls.field = checkField({ cells, edges }, x, y, sigma, seed + 3000 + phase);
		}
		trials.push({
			kind,
			controls,
			sigma,
			p,
			phase,
			boxes: votes.length,
			leaves: tree.size,
			edges: edges.length,
			rejected,
			h,
			...(sigma ? project(cells, x, y, sigma) : {}),
		});
	}
}
console.log(JSON.stringify({ seed, N, cap, trials }, null, 2));

// Scalar reference, tightly packed arrays. Borrow the row polygons from the publication.
// Geometry changes the probability only. Both proposals require real endpoint tests.
export function lightTree(leaves) {
	const ids = leaves.flatMap((l, i) => (l.L * l.a > 0 ? [i] : []));
	const size = 2 * ids.length - 1;
	const data = new Float32Array(8 * size);
	const parent = new Int32Array(size);
	const two = new Int32Array(2 * size);
	const node = new Int32Array(leaves.length).fill(-1);
	let count = 0;
	function make(list, up) {
		const j = count++,
			k = 8 * j;
		parent[j] = up;
		const lo = [Infinity, Infinity, Infinity, Infinity, Infinity, Infinity];
		const hi = lo.map((x) => -x),
			avg = lo.map((x) => 0);
		let total = 0;
		for (const i of list) {
			const l = leaves[i],
				mass = l.a * l.L;
			total += mass;
			for (let t = 0; t < 6; t++) {
				const v = t < 3 ? l.p[t] : l.n[t - 3] * 3;
				lo[t] = Math.min(lo[t], v);
				hi[t] = Math.max(hi[t], v);
				avg[t] += mass * v;
			}
		}
		let axis = 0;
		for (let t = 0; t < 6; t++) {
			data[k + t] = avg[t] / total / (t < 3 ? 1 : 3);
			if (hi[t] - lo[t] > hi[axis] - lo[axis]) axis = t;
		}
		data[k + 6] = total;
		data[k + 7] = ((hi[0] - lo[0]) ** 2 + (hi[1] - lo[1]) ** 2 + (hi[2] - lo[2]) ** 2) / 4;
		if (list.length === 1) {
			node[list[0]] = j;
			two[2 * j] = -1 - list[0];
			return j;
		}
		const coord = axis < 3 ? (i) => leaves[i].p[axis] : (i) => leaves[i].n[axis - 3];
		list.sort((a, b) => coord(a) - coord(b));
		const mid = list.length >> 1;
		two[j * 2] = make(list.slice(0, mid), j);
		two[j * 2 + 1] = make(list.slice(mid), j);
		return j;
	}
	make(ids, -1);
	function at(x, n, beta) {
		function weight(j) {
			const k = 8 * j,
				dx = data[k] - x[0],
				dy = data[k + 1] - x[1],
				dz = data[k + 2] - x[2];
			const d2 = dx * dx + dy * dy + dz * dz + 1e-9,
				s = data[k + 7],
				r = Math.sqrt(s);
			const a = dx * n[0] + dy * n[1] + dz * n[2];
			const b = -(dx * data[k + 3] + dy * data[k + 4] + dz * data[k + 5]);
			const g = d2 + beta * s;
			return (
				(data[k + 6] * (0.01 + (Math.max(0, a + 0.45 * r) * Math.max(0, b + 0.45 * r)) / g)) / g
			);
		}
		function left(j) {
			const l = weight(two[j * 2]),
				r = weight(two[j * 2 + 1]);
			return l / (l + r);
		}
		function draw(u) {
			let j = 0,
				p = 1;
			while (two[2 * j] >= 0) {
				const v = left(j);
				if (u < v) {
					j = two[2 * j];
					p *= v;
					u /= v;
				} else {
					j = two[2 * j + 1];
					p *= 1 - v;
					u = (u - v) / (1 - v);
				}
			}
			return [-1 - two[2 * j], p];
		}
		function pdf(i) {
			let j = node[i];
			if (j < 0) return 0;
			let p = 1;
			while (j > 0) {
				const up = parent[j],
					v = left(up);
				p *= two[up * 2] === j ? v : 1 - v;
				j = up;
			}
			return p;
		}
		return { draw, pdf };
	}
	return {
		at,
		bytes: data.byteLength + parent.byteLength + two.byteLength + node.byteLength,
		count,
	};
}

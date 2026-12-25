// A single distribution per mappable receiver tile over a fixed partition
// of bright endpoint rows. Per-group membership and masses are shared.
export function cluster(leaves, pitch) {
	const groups = [],
		map = new Map(),
		groupId = new Int32Array(leaves.length).fill(-1);
	const local = new Float64Array(leaves.length);
	const pick = (cdf, u) => {
		let a = 0,
			b = cdf.length - 1;
		while (a < b) {
			const m = (a + b) >> 1;
			if (u < cdf[m]) b = m;
			else a = m + 1;
		}
		return a;
	};
	for (let i = 0; i < leaves.length; i++) {
		const { n, p, a, L, path } = leaves[i],
			m = L * a;
		if (!(m > 0)) continue;
		const key =
			path +
			'/' +
			n.map((x) => Math.round(2 * x)).join(',') +
			'/' +
			p.map((x) => Math.floor(x / pitch)).join(',');
		if (!map.has(key)) {
			map.set(key, groups.length);
			groups.push({ n: [0, 0, 0], p: [0, 0, 0], m: 0, ids: [], cdf: [] });
		}
		const j = map.get(key),
			g = groups[j];
		groupId[i] = j;
		g.ids.push(i);
		g.m += m;
		g.cdf.push(g.m);
		for (let t = 0; t < 3; t++) {
			g.n[t] += m * n[t];
			g.p[t] += m * p[t];
		}
	}
	let rows = 0;
	for (const g of groups) {
		for (let k = 0; k < 3; k++) {
			g.p[k] /= g.m;
			g.n[k] /= g.m;
		}
		for (const i of g.ids) {
			local[i] = (leaves[i].L * leaves[i].a) / g.m;
			rows++;
		}
	}
	function at(x, n) {
		const cdf = new Float64Array(groups.length);
		let total = 0;
		for (let i = 0; i < groups.length; i++) {
			const g = groups[i],
				p = g.p,
				b = g.n;
			const dx = p[0] - x[0],
				dy = p[1] - x[1],
				dz = p[2] - x[2];
			const a = dx * n[0] + dy * n[1] + dz * n[2];
			const c = -(dx * b[0] + dy * b[1] + dz * b[2]);
			const r = Math.max(0.01, dx * dx + dy * dy + dz * dz);
			total += (g.m * Math.max(0, a) * Math.max(0, c)) / (r * r);
			cdf[i] = total;
		}
		if (!total) throw Error('unlit');
		function pdf(i) {
			const j = groupId[i];
			return j < 0 ? 0 : (local[i] * (cdf[j] - (cdf[j - 1] ?? 0))) / total;
		}
		function draw(u) {
			const v = u * total,
				j = pick(cdf, v),
				a = cdf[j - 1] ?? 0,
				g = groups[j];
			const i = g.ids[pick(g.cdf, (g.m * (v - a)) / (cdf[j] - a))];
			return [i, pdf(i)];
		}
		return { draw, pdf };
	}
	return { at, count: groups.length, rows };
}

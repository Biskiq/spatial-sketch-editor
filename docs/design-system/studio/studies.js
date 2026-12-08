// Forest Atelier · Object Studio · Studies of future construction families.
// Each plate is drawn by a tiny painter's renderer so the same Reading dial can
// show or hide its construction layers. These are studies (○), not designs of
// capabilities, and they write nothing.

const NS = 'http://www.w3.org/2000/svg';
const INK = '#1f3026';
const RELATE = '#7d5fa8';
const REFUSE = '#c46d12';
const OAK = [205, 166, 112];
const WALNUT = [122, 82, 54];
const SAGE = [176, 190, 156];
const IVORY = [232, 226, 207];
const GRAPHITE = [96, 104, 100];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => mul(a, 1 / (Math.hypot(...a) || 1));
const LIGHT = norm([0.35, 1, 0.6]);

function plate(host, view) {
	const { k, ox, oy } = fitting || view;
	const w = 400;
	const hgt = 250;
	const svg = document.createElementNS(NS, 'svg');
	svg.__view = { k, ox, oy };
	svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
	svg.setAttribute('role', 'img');
	host.append(svg);
	const layers = {};
	for (const name of ['body', 'shape', 'measure', 'relate', 'held']) {
		const g = document.createElementNS(NS, 'g');
		g.setAttribute('class', `l-${name}`);
		svg.append(g);
		layers[name] = g;
	}
	const P = (p) => [ox + (p[0] - p[2]) * 0.866 * k, oy - p[1] * k + (p[0] + p[2]) * 0.5 * k];
	const el = (tag, attrs, layer = 'shape') => {
		const e = document.createElementNS(NS, tag);
		for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, v);
		(typeof layer === 'string' ? layers[layer] : layer).append(e);
		return e;
	};
	const pts = (list) => list.map((p) => P(p).map((v) => v.toFixed(1)).join(',')).join(' ');
	const api = {
		svg,
		P,
		el,
		layers,
		faces: [],
		/** Queue a face for the painter. */
		face(points, rgb, extra = {}) {
			api.faces.push({ points, rgb, ...extra });
		},
		box(min, max, rgb, extra) {
			const [x0, y0, z0] = min;
			const [x1, y1, z1] = max;
			api.face([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], rgb, extra);
			api.face([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], rgb, extra);
			api.face([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], rgb, extra);
		},
		/** Paint queued faces far to near, shaded by their facing to the light. */
		paint(layer = 'body', order = 'depth') {
			const list = order === 'depth' ? [...api.faces].sort((a, b) => depth(a) - depth(b)) : api.faces;
			for (const f of list) {
				const n = norm(cross(sub(f.points[1], f.points[0]), sub(f.points[f.points.length - 1], f.points[0])));
				const s = 0.6 + 0.4 * Math.abs(dot(n, LIGHT));
				const c = f.rgb.map((v) => Math.round(Math.min(255, v * s)));
				el('polygon', { points: pts(f.points), fill: `rgb(${c})`, stroke: `rgb(${c})`, 'stroke-width': 0.6, 'stroke-linejoin': 'round', ...(f.cls ? { class: f.cls } : {}) }, f.layer || layer);
			}
			api.faces = [];
		},
		line(a, b, attrs = {}, layer = 'shape') {
			const [x1, y1] = P(a);
			const [x2, y2] = P(b);
			return el('line', { x1, y1, x2, y2, stroke: INK, 'stroke-width': 1, ...attrs }, layer);
		},
		poly(list, attrs = {}, layer = 'shape', closed = false) {
			return el(closed ? 'polygon' : 'polyline', { points: pts(list), fill: 'none', stroke: INK, 'stroke-width': 1, ...attrs }, layer);
		},
		anchor(p, layer = 'shape', color = INK) {
			const [x, y] = P(p);
			return el('rect', { x: x - 2.6, y: y - 2.6, width: 5.2, height: 5.2, fill: '#fff', stroke: color, 'stroke-width': 1.1 }, layer);
		},
		/** A value chip in the Stage's dimension style. Hollow marks a derived value. */
		chip(at, text, { layer = 'measure', color = INK, derived = false, anchor = 'middle', dx = 0, dy = 0 } = {}) {
			const [x0, y0] = Array.isArray(at[0]) ? P(at[0]) : at.length === 3 ? P(at) : at;
			const x = x0 + dx;
			const y = y0 + dy;
			const g = el('g', { transform: `translate(${x.toFixed(1)},${y.toFixed(1)})` }, layer);
			const t = el('text', { x: 0, y: 3.5, 'font-size': 9, 'font-family': 'ui-monospace,SFMono-Regular,monospace', fill: color, 'text-anchor': anchor }, g);
			t.textContent = text;
			const wd = text.length * 5.45 + (derived ? 12 : 8);
			const left = anchor === 'middle' ? -wd / 2 : anchor === 'end' ? -wd + 4 : -4;
			const r = el('rect', { x: left - (derived ? 0 : 0), y: -7, width: wd, height: 14, rx: 3, fill: '#fbfaf5', stroke: color, 'stroke-width': 0.8, ...(derived ? { 'stroke-dasharray': '2 1.6' } : {}) }, g);
			g.insertBefore(r, t);
			if (derived) {
				el('path', { d: `M${left + 4},-3 l3,5 l3,-5 z`, fill: 'none', stroke: color, 'stroke-width': 0.9 }, g);
				t.setAttribute('x', anchor === 'start' ? 8 : anchor === 'middle' ? 4 : 0);
			}
			return g;
		},
		/** A dimension between two points, offset along a screen direction. */
		dim(a, b, text, { off = [0, 12], layer = 'measure', derived = false } = {}) {
			const [x1, y1] = P(a);
			const [x2, y2] = P(b);
			const [dx, dy] = off;
			el('line', { x1, y1, x2: x1 + dx, y2: y1 + dy, stroke: INK, 'stroke-width': 0.6, opacity: 0.6 }, layer);
			el('line', { x1: x2, y1: y2, x2: x2 + dx, y2: y2 + dy, stroke: INK, 'stroke-width': 0.6, opacity: 0.6 }, layer);
			el('line', { x1: x1 + dx * 0.8, y1: y1 + dy * 0.8, x2: x2 + dx * 0.8, y2: y2 + dy * 0.8, stroke: INK, 'stroke-width': 0.9, 'marker-start': 'url(#tick)', 'marker-end': 'url(#tick)' }, layer);
			api.chip([(x1 + x2) / 2 + dx * 0.8, (y1 + y2) / 2 + dy * 0.8], text, { layer, derived });
		},
		/** A tie: a purple string from a measure chip to the port it drives. */
		tie(from2d, to, name, { layer = 'relate' } = {}) {
			const [x2, y2] = to.length === 3 ? P(to) : to;
			const [x1, y1] = from2d;
			el('path', { d: `M${x1},${y1} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}`, fill: 'none', stroke: RELATE, 'stroke-width': 1.1, 'stroke-dasharray': '3 2' }, layer);
			el('circle', { cx: x2, cy: y2, r: 2.6, fill: RELATE }, layer);
			api.chip([x1, y1], `◆ ${name}`, { layer, color: RELATE, anchor: 'start', dy: -8 });
		},
		/** The held attempt: amber, with its named cause. */
		held(at, text) {
			const [x, y] = at.length === 3 ? P(at) : at;
			el('circle', { cx: x, cy: y, r: 8, fill: 'none', stroke: REFUSE, 'stroke-width': 1.6 }, 'held');
			el('circle', { cx: x, cy: y, r: 2.4, fill: REFUSE }, 'held');
			const g = el('g', { transform: 'translate(10,226)' }, 'held');
			el('rect', { x: 0, y: -10, width: 380, height: 20, rx: 4, fill: '#f6e3c9', stroke: REFUSE, 'stroke-width': 0.9 }, g);
			el('text', { x: 8, y: 4, 'font-size': 9.5, fill: '#6b3a06' }, g).textContent = `Held · ${text}`;
		},
	};
	const defs = el('defs', {}, svg);
	const m = el('marker', { id: 'tick', viewBox: '-4 -4 8 8', markerWidth: 6, markerHeight: 6, orient: 'auto' }, defs);
	el('path', { d: 'M-2,3 L2,-3', stroke: INK, 'stroke-width': 1.2 }, m);
	const ma = el('marker', { id: 'arrow', viewBox: '0 -4 8 8', markerWidth: 7, markerHeight: 7, orient: 'auto', refX: 6 }, defs);
	el('path', { d: 'M0,-3 L7,0 L0,3 z', fill: INK }, ma);
	return api;
}

const depth = (f) => {
	let s = 0;
	for (const p of f.points) s += p[0] + p[1] * 0.9 + p[2];
	return s / f.points.length;
};

// ---------------------------------------------------------------------------
// The eight plates.

const PLATES = {
	sweep(host) {
		const p = plate(host, { k: 255, ox: 150, oy: 190 });
		// A chair-back hoop: a round profile swept along a path in a standing sheet.
		const R = 0.2;
		const path = [];
		for (let i = 0; i <= 8; i++) path.push([0, (0.45 * i) / 8, 0]);
		for (let i = 1; i < 24; i++) {
			const a = Math.PI - (Math.PI * i) / 24;
			path.push([R + R * Math.cos(a), 0.45 + R * Math.sin(a), 0]);
		}
		for (let i = 0; i <= 8; i++) path.push([0.4, 0.45 - (0.45 * i) / 8, 0]);
		const r = 0.022;
		const N = 10;
		const rings = path.map((c, i) => {
			const t = norm(sub(path[Math.min(i + 1, path.length - 1)], path[Math.max(i - 1, 0)]));
			const n = [0, 0, 1];
			const b = cross(t, n);
			return Array.from({ length: N }, (_, j) => {
				const a = (2 * Math.PI * j) / N;
				return add(c, add(mul(n, r * Math.cos(a)), mul(b, r * Math.sin(a))));
			});
		});
		for (let i = 0; i < rings.length - 1; i++) for (let j = 0; j < N; j++) p.face([rings[i][j], rings[i][(j + 1) % N], rings[i + 1][(j + 1) % N], rings[i + 1][j]], WALNUT);
		p.paint();
		// Shape: the spine, the path's anchors, the profile sheet and its stations.
		p.poly(path, { 'stroke-dasharray': '4 3', opacity: 0.8 });
		for (const a of [[0, 0, 0], [0, 0.45, 0], [0.2, 0.65, 0], [0.4, 0.45, 0], [0.4, 0, 0]]) p.anchor(a);
		p.poly([[-0.06, 0, -0.06], [0.06, 0, -0.06], [0.06, 0, 0.06], [-0.06, 0, 0.06]], { 'stroke-dasharray': '2 2' }, 'shape', true);
		for (const i of [0, 20, rings.length - 1]) p.poly(rings[i], { stroke: '#8a6a2f', 'stroke-width': 1.2 }, 'shape', true);
		p.chip([-0.06, 0, 0.06], 'Profile sheet', { layer: 'shape', anchor: 'end', dx: -4, dy: 6 });
		// Measure.
		p.dim([0, 0, 0], [0, 0.45, 0], 'Height 0.450', { off: [-30, 0] });
		p.dim([0, 0, 0], [0.4, 0, 0], 'Span 0.400', { off: [10, 16] });
		p.chip([0.2, 0.65, 0], 'r 0.200', { dy: -14 });
		p.chip([0.4, 0.2, 0], 'Path 1.528', { derived: true, anchor: 'start', dx: 16 });
		p.chip([0.06, 0, 0.06], 'Ø 0.044', { anchor: 'start', dx: 8, dy: 10 });
		// Relate.
		p.tie([250, 36], [0.2, 0, 0], 'Back width → Span');
		p.tie([250, 70], [0.4, 0.3, 0], 'Rail Ø → Profile');
		// Held: a bend tighter than the profile.
		p.poly([[0.12, 0.6, 0], [0.2, 0.66, 0], [0.28, 0.6, 0]], { stroke: REFUSE, 'stroke-width': 1.6 }, 'held');
		p.held([0.2, 0.65, 0], 'the profile (Ø 0.044) is wider than the bend (r 0.015 at anchor 3).');
	},

	loft(host) {
		const p = plate(host, { k: 330, ox: 175, oy: 200 });
		const M = 16;
		const sq = (h, half) => Array.from({ length: M }, (_, i) => {
			const a = (2 * Math.PI * i) / M + Math.PI / 4;
			const c = Math.cos(a);
			const s = Math.sin(a);
			const f = half / Math.max(Math.abs(c), Math.abs(s));
			return [0.12 + c * f, h, 0.12 + s * f];
		});
		const ci = (h, rad) => Array.from({ length: M }, (_, i) => {
			const a = (2 * Math.PI * i) / M + Math.PI / 4;
			return [0.12 + Math.cos(a) * rad, h, 0.12 + Math.sin(a) * rad];
		});
		const secs = [sq(0, 0.12), ci(0.22, 0.07), ci(0.42, 0.12)];
		// Smooth between sections with two interpolated rings each.
		const rings = [];
		for (let s = 0; s < secs.length - 1; s++) {
			for (let t = 0; t < 4; t++) {
				const u = t / 4;
				const e = u * u * (3 - 2 * u);
				rings.push(secs[s].map((a, i) => [a[0] + (secs[s + 1][i][0] - a[0]) * e, a[1] + (secs[s + 1][i][1] - a[1]) * u, a[2] + (secs[s + 1][i][2] - a[2]) * e]));
			}
		}
		rings.push(secs[2]);
		for (let i = 0; i < rings.length - 1; i++) for (let j = 0; j < M; j++) p.face([rings[i][j], rings[i][(j + 1) % M], rings[i + 1][(j + 1) % M], rings[i + 1][j]], IVORY);
		p.paint();
		p.el('polygon', { points: secs[2].map((q) => p.P(q).join(',')).join(' '), fill: '#5b5a4c', stroke: '#5b5a4c' }, 'body');
		// Shape: the section sheets and their keyed correspondence.
		const frame = (h, half) => [[0.12 - half, h, 0.12 - half], [0.12 + half, h, 0.12 - half], [0.12 + half, h, 0.12 + half], [0.12 - half, h, 0.12 + half]];
		for (const [h, half] of [[0, 0.16], [0.22, 0.12], [0.42, 0.16]]) p.poly(frame(h, half), { 'stroke-dasharray': '3 3', opacity: 0.55 }, 'shape', true);
		for (let i = 0; i < M; i += 2) p.poly([secs[0][i], secs[1][i], secs[2][i]], { stroke: '#8a6a2f', 'stroke-width': 0.9, opacity: 0.85 });
		for (const s of secs) for (let i = 0; i < M; i += 2) p.anchor(s[i]);
		p.chip([0.28, 0.42, 0.28], 'C', { layer: 'shape', dx: 14 });
		p.chip([0.19, 0.22, 0.19], 'B', { layer: 'shape', dx: 14 });
		p.chip([0.24, 0, 0.24], 'A', { layer: 'shape', dx: 12 });
		// Measure.
		p.dim([0.28, 0, -0.04], [0.28, 0.42, -0.04], '0.420', { off: [24, 0] });
		p.chip([0.0, 0.22, 0.24], 'B at 0.220', { anchor: 'end', dx: -8 });
		p.chip([0, 0, 0.24], 'Base 0.240', { anchor: 'end', dx: -6, dy: 6 });
		p.chip([0.12, 0.42, 0.0], 'Mouth Ø 0.240', { dy: -22 });
		// Relate.
		p.tie([16, 40], [0.0, 0.42, 0.12], 'Base → Mouth Ø');
		// Held: section B with fewer anchors leaves two unpaired.
		for (const i of [12, 14]) {
			p.poly([secs[0][i], [secs[0][i][0], 0.11, secs[0][i][2]]], { stroke: REFUSE, 'stroke-width': 1.5, 'stroke-dasharray': '3 2' }, 'held');
			p.anchor(secs[0][i], 'held', REFUSE);
		}
		p.held([secs[0][13][0], 0.11, secs[0][13][2]], 'B has 6 anchors and A has 8. Pair A7 and A8, or add two to B.');
	},

	fit(host) {
		const p = plate(host, { k: 330, ox: 140, oy: 190 });
		const T = 0.018;
		// Back to front: left side, shelf, top, right side.
		p.box([0, 0, 0], [T, 0.46, 0.28], OAK);
		p.paint();
		p.box([T + 0.001, 0.22, 0.01], [0.4 - 0.001, 0.22 + T, 0.27], OAK);
		p.paint();
		p.box([0, 0.46, 0], [0.4 + T, 0.46 + T, 0.28], OAK);
		p.paint();
		p.box([0.4, 0, 0], [0.4 + T, 0.46, 0.28], OAK);
		p.paint();
		// Shape: fit brackets at both ends of the shelf, with their clearance.
		for (const x of [T, 0.4]) {
			const s = x === T ? 1 : -1;
			p.poly([[x + s * 0.012, 0.215, 0.27], [x, 0.215, 0.27], [x, 0.243, 0.27], [x + s * 0.012, 0.243, 0.27]], { stroke: INK, 'stroke-width': 1.4 });
		}
		p.chip([T, 0.23, 0.27], 'Fit', { layer: 'shape', anchor: 'end', dx: -10 });
		// Measure.
		p.chip([0.21, 0.24, 0.27], 'Shelf 0.380', { derived: true, dy: 16 });
		p.chip([0.4, 0.23, 0.27], 'Clear 0.001 × 2', { anchor: 'start', dx: 14, dy: 4 });
		p.dim([0.4 + T, 0, 0.28], [0.4 + T, 0.22, 0.28], 'Lift 0.220', { off: [18, 0] });
		// Relate: the fit is a relationship between faces, not a value tie.
		const a = p.P([T, 0.3, 0.14]);
		const b = p.P([0.4, 0.3, 0.14]);
		p.el('path', { d: `M${a[0]},${a[1]} L${b[0]},${b[1]}`, stroke: RELATE, 'stroke-width': 3.4, fill: 'none', opacity: 0.25 }, 'relate');
		p.el('path', { d: `M${a[0]},${a[1]} L${b[0]},${b[1]}`, stroke: RELATE, 'stroke-width': 1, fill: 'none' }, 'relate');
		p.chip([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 12], 'fits between Left side ↔ Right side', { layer: 'relate', color: RELATE });
		// Held: a fit asked between faces that do not face each other.
		p.poly([[0, 0.46, 0.28], [T, 0.46, 0.28], [T, 0.3, 0.28]], { stroke: REFUSE, 'stroke-width': 1.6 }, 'held');
		p.held([T, 0.46, 0.28], 'Left side and Top meet at a corner: a fit needs two facing faces.');
	},

	surface(host) {
		const p = plate(host, { k: 380, ox: 175, oy: 150 });
		const W = 0.38;
		const D = 0.34;
		const H = 0.04;
		const dish = (u, v) => 0.015 * (1 - (2 * u - 1) ** 2) * (1 - (2 * v - 1) ** 2) * (1.0 + 0.6 * (v - 0.5));
		const G = 10;
		const top = (i, j) => [(W * i) / G, H - dish(i / G, j / G), (D * j) / G];
		for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) p.face([top(i, j), top(i + 1, j), top(i + 1, j + 1), top(i, j + 1)], SAGE);
		p.face([[W, 0, 0], [W, H, 0], [W, H, D], [W, 0, D]], SAGE);
		p.face([[0, 0, D], [W, 0, D], [W, H, D], [0, H, D]], SAGE);
		p.paint('body', 'list');
		// Shape: the control net floats over the face it shapes.
		const C = 4;
		const lift = 0.05;
		const cp = (i, j) => {
			const q = top((i * G) / (C - 1), (j * G) / (C - 1));
			const sink = i > 0 && i < C - 1 && j > 0 && j < C - 1 ? -0.02 : 0;
			return [q[0], H + lift + sink, q[2]];
		};
		for (let i = 0; i < C; i++) {
			p.poly(Array.from({ length: C }, (_, j) => cp(i, j)), { stroke: '#8a6a2f', 'stroke-width': 0.9 });
			p.poly(Array.from({ length: C }, (_, j) => cp(j, i)), { stroke: '#8a6a2f', 'stroke-width': 0.9 });
		}
		for (let i = 0; i < C; i++) for (let j = 0; j < C; j++) {
			const [x, y] = p.P(cp(i, j));
			p.el('circle', { cx: x, cy: y, r: 2.6, fill: '#fff', stroke: INK, 'stroke-width': 1 }, 'shape');
		}
		p.chip(cp(3, 0), 'Control net 4 × 4', { layer: 'shape', anchor: 'end', dx: -8, dy: -14 });
		// Measure.
		p.dim([0, 0, D], [W, 0, D], 'Seat 0.380', { off: [0, 18] });
		p.chip(top(5, 5), 'Dish 0.015', { dy: 26 });
		// Relate.
		p.tie([16, 210], top(5, 6), 'Seat depth → Dish');
		// Held: a control pushed through the underside.
		const low = [W * 0.66, -0.03, D * 0.33];
		p.line(cp(2, 1), low, { stroke: REFUSE, 'stroke-width': 1.4, 'stroke-dasharray': '3 2' }, 'held');
		p.held(low, 'control (3,2) sinks 0.070 into a 0.040 seat: it would fold through.');
	},

	deform(host) {
		const p = plate(host, { k: 290, ox: 200, oy: 205 });
		const S = 0.045;
		const Hl = 0.6;
		const reg = 0.35;
		const scale = (y) => (y < reg ? 0.6 + 0.4 * (y / reg) : 1);
		const L = 10;
		const at = (y, sx, sz) => {
			const f = scale(y);
			return [S / 2 + sx * (S / 2) * f, y, S / 2 + sz * (S / 2) * f];
		};
		for (let i = 0; i < L; i++) {
			const y0 = (Hl * i) / L;
			const y1 = (Hl * (i + 1)) / L;
			p.face([at(y0, 1, -1), at(y1, 1, -1), at(y1, 1, 1), at(y0, 1, 1)], WALNUT);
			p.face([at(y0, -1, 1), at(y0, 1, 1), at(y1, 1, 1), at(y1, -1, 1)], WALNUT);
		}
		p.face([at(Hl, -1, -1), at(Hl, 1, -1), at(Hl, 1, 1), at(Hl, -1, 1)], WALNUT);
		p.paint('body', 'list');
		// A stub of rail, for scale.
		p.box([S, 0.5, 0.01], [0.32, 0.58, 0.03], WALNUT);
		p.paint();
		// Shape: the region band between two planes, and its amount handle.
		const band = (y) => [[-0.04, y, -0.04], [S + 0.04, y, -0.04], [S + 0.04, y, S + 0.04], [-0.04, y, S + 0.04]];
		p.poly(band(0), { 'stroke-dasharray': '3 3' }, 'shape', true);
		p.poly(band(reg), { 'stroke-dasharray': '3 3' }, 'shape', true);
		for (let i = 1; i < 6; i++) p.line([-0.04, (reg * i) / 6, S + 0.04], [-0.04, (reg * (i + 0.5)) / 6, S + 0.04], { 'stroke-width': 0.8, opacity: 0.7 });
		const [hx, hy] = p.P([S + 0.04, 0, S + 0.04]);
		p.el('path', { d: `M${hx},${hy - 5} l5,5 l-5,5 l-5,-5 z`, fill: '#fff', stroke: INK }, 'shape');
		p.chip([S + 0.04, reg, -0.04], 'Taper region', { layer: 'shape', anchor: 'start', dx: 8 });
		// Measure.
		p.chip([S + 0.04, 0, S + 0.04], 'Taper 60 %', { anchor: 'start', dx: 10, dy: 2 });
		p.dim([-0.04, 0, S + 0.04], [-0.04, reg, S + 0.04], '0.000–0.350', { off: [-26, 0] });
		// Relate.
		p.tie([258, 40], [S + 0.04, 0, S + 0.04], 'Leg taper → 4 legs');
		// Held: a region that leaves the part.
		p.poly(band(0.65), { stroke: REFUSE, 'stroke-width': 1.4 }, 'held', true);
		p.held([S + 0.04, 0.65, S + 0.04], 'the region ends at 0.650; Leg 1 ends at 0.600.');
	},

	solid(host) {
		const p = plate(host, { k: 360, ox: 120, oy: 190 });
		const rail = [0.3, 0.36];
		// Leg (the cutter) behind; the rail with its housing in front.
		p.box([0.05, 0, -0.03], [0.095, 0.5, 0.01], WALNUT, { cls: 'cutter', layer: 'body' });
		p.paint();
		p.box([0, rail[0], 0], [0.05, rail[1], 0.022], OAK);
		p.paint();
		p.box([0.05, rail[0], 0.01], [0.095, rail[1], 0.022], OAK);
		p.paint();
		// The cut faces, lit at Shape so the joint reads.
		p.el('polygon', { points: [[0.05, rail[0], 0.01], [0.095, rail[0], 0.01], [0.095, rail[1], 0.01], [0.05, rail[1], 0.01]].map((q) => p.P(q).join(',')).join(' '), fill: '#e6c78d', opacity: 0.85 }, 'shape');
		p.box([0.095, rail[0], 0], [0.5, rail[1], 0.022], OAK);
		p.paint();
		// Shape: the cutter's outline.
		const c = [[0.05, 0, 0.01], [0.095, 0, 0.01], [0.095, 0.5, 0.01], [0.05, 0.5, 0.01]];
		p.poly(c, { 'stroke-dasharray': '4 3' }, 'shape', true);
		p.chip([0.05, 0.45, 0.01], 'Cutter · Leg 1', { layer: 'shape', anchor: 'end', dx: -8 });
		// Measure.
		p.chip([0.095, rail[1], 0.022], 'Housing 0.010', { anchor: 'start', dx: 10, dy: -12 });
		p.dim([0.095, rail[0], 0.022], [0.5, rail[0], 0.022], 'Rail 0.405', { off: [0, 16] });
		// Relate.
		p.tie([230, 40], [0.072, rail[1], 0.01], 'Cut by Leg 1 · follows it');
		// Held: a cutter that would split the rail.
		p.poly([[0.05, rail[0] - 0.03, 0.03], [0.095, rail[0] - 0.03, 0.03], [0.095, rail[1] + 0.03, 0.03], [0.05, rail[1] + 0.03, 0.03]], { stroke: REFUSE, 'stroke-width': 1.5 }, 'held', true);
		p.held([0.072, rail[1] + 0.03, 0.03], 'the cut would split Shelf rail A in two: a part stays one body.');
	},

	pattern(host) {
		const p = plate(host, { k: 420, ox: 120, oy: 110 });
		const W = 0.5;
		const D = 0.32;
		const T = 0.012;
		p.box([0, 0, 0], [W, T, D], GRAPHITE);
		p.paint();
		const m = 0.04;
		const pitch = 0.05;
		const nx = Math.floor((W - 2 * m) / pitch) + 1;
		const nz = Math.floor((D - 2 * m) / pitch) + 1;
		const x0 = (W - (nx - 1) * pitch) / 2;
		const z0 = (D - (nz - 1) * pitch) / 2;
		const hole = (cx, cz, r, layer = 'body', attrs = {}) => p.el('polygon', { points: Array.from({ length: 18 }, (_, i) => p.P([cx + r * Math.cos((i / 18) * 2 * Math.PI), T, cz + r * Math.sin((i / 18) * 2 * Math.PI)]).join(',')).join(' '), fill: '#2a302c', ...attrs }, layer);
		for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) hole(x0 + i * pitch, z0 + j * pitch, 0.012);
		// Shape: the fill region and the two rails of the grid.
		p.poly([[m, T, m], [W - m, T, m], [W - m, T, D - m], [m, T, D - m]], { 'stroke-dasharray': '3 3', stroke: '#e8eee3' }, 'shape', true);
		p.line([x0, T, z0 - 0.025], [x0 + (nx - 1) * pitch, T, z0 - 0.025], { stroke: '#e6c78d', 'stroke-width': 1.4 });
		p.line([x0 - 0.025, T, z0], [x0 - 0.025, T, z0 + (nz - 1) * pitch], { stroke: '#e6c78d', 'stroke-width': 1.4 });
		for (let i = 0; i < nx; i++) p.anchor([x0 + i * pitch, T, z0 - 0.025]);
		for (let j = 0; j < nz; j++) p.anchor([x0 - 0.025, T, z0 + j * pitch]);
		// Measure.
		p.chip([x0 + pitch / 2, T, z0 - 0.025], 'Pitch 0.050', { anchor: 'end', dx: -10, dy: -14 });
		p.chip([W, T, D / 2], 'Count 9 × 5', { derived: true, anchor: 'start', dx: 12 });
		p.chip([x0 + pitch * 2, T, D - m + 0.02], 'Ø 0.024', { dy: 14 });
		p.chip([W - m, T, D - m], 'Margin 0.040', { anchor: 'start', dx: 10, dy: 16 });
		// Relate.
		p.tie([250, 24], [x0 + pitch / 2, T, z0 - 0.025], 'Hole pitch → Pitch');
		// Held: a pitch that leaves too thin a web.
		hole(x0 + 3 * pitch + 0.013, z0 + 2 * pitch, 0.012, 'held', { fill: 'none', stroke: REFUSE, 'stroke-width': 1.5 });
		p.held([x0 + 3 * pitch + 0.006, T, z0 + 2 * pitch], 'pitch 0.026 leaves a 0.002 web; this panel needs 0.006.');
	},

	treatment(host) {
		const p = plate(host, { k: 420, ox: 130, oy: 140 });
		const W = 0.5;
		const D = 0.3;
		const H = 0.03;
		const r = 0.008;
		// The cross-section (z, y) with round-overs on both top edges.
		const prof = [[0, 0]];
		const arc = (cz, cy, a0, a1) => {
			for (let i = 0; i <= 6; i++) {
				const a = a0 + ((a1 - a0) * i) / 6;
				prof.push([cz + r * Math.cos(a), cy + r * Math.sin(a)]);
			}
		};
		prof.push([D, 0]);
		arc(D - r, H - r, 0, Math.PI / 2);
		arc(r, H - r, Math.PI / 2, Math.PI);
		const at = (x, q) => [x, q[1], q[0]];
		for (let i = 0; i < prof.length; i++) {
			const a = prof[i];
			const b = prof[(i + 1) % prof.length];
			p.face([at(0, a), at(W, a), at(W, b), at(0, b)], OAK);
		}
		p.paint();
		p.el('polygon', { points: prof.map((q) => p.P(at(W, q)).join(',')).join(' '), fill: 'rgb(176,136,86)', stroke: 'rgb(176,136,86)' }, 'body');
		// Shape: grain direction, and the edge profile drawn large.
		for (const z of [0.07, 0.15, 0.23]) p.line([0.08, H, z], [0.38, H, z], { stroke: '#7a5a2c', 'stroke-width': 1, 'marker-end': 'url(#arrow)' });
		p.chip([0.08, H, 0.07], 'Grain along U', { layer: 'shape', anchor: 'end', dx: -6 });
		const [ex, ey] = p.P(at(W, [D - r, H - r]));
		p.el('circle', { cx: ex, cy: ey, r: 22, fill: 'none', stroke: INK, 'stroke-width': 0.8, 'stroke-dasharray': '2 2' }, 'shape');
		const [mx, my] = [ex + 110, ey - 30];
		p.el('line', { x1: ex + 20, y1: ey - 6, x2: mx - 25, y2: my + 8, stroke: INK, 'stroke-width': 0.6, 'stroke-dasharray': '2 2' }, 'shape');
		p.el('circle', { cx: mx, cy: my, r: 26, fill: '#fbfaf5', stroke: INK, 'stroke-width': 0.8 }, 'shape');
		p.el('path', { d: `M${mx - 20},${my + 20} L${mx - 20},${my - 8} A 18 18 0 0 1 ${mx - 2},${my - 26} L${mx + 22},${my - 26}`, fill: 'none', stroke: INK, 'stroke-width': 1.4 }, 'shape');
		p.chip([mx, my + 38], 'Edge profile · round-over', { layer: 'shape' });
		// Measure.
		p.chip([mx, my], 'r 0.008', { dy: 2 });
		p.dim(at(W, [D, 0]), at(W, [D, H]), '0.030', { off: [16, 0] });
		// Relate: finish regions follow face identities.
		p.tie([16, 26], [0.25, H, 0.15], 'Top face · Oiled oak');
		p.tie([16, 200], at(W, [0.15, 0.015]), 'End grain · Dark oil');
		// Held.
		p.held(at(W, [D - r, H - r]), 'a round-over of r 0.018 exceeds half the 0.030 thickness.');
	},
};

// Each plate is drawn twice: once to measure its body, then fitted so the body
// fills the same frame in every plate while marks keep their type size.
const FRAME = { sweep: [120, 34, 300, 196], loft: [110, 30, 290, 200], fit: [90, 30, 300, 200], surface: [70, 60, 300, 200], deform: [150, 26, 300, 200], solid: [120, 24, 300, 196], pattern: [40, 60, 300, 196], treatment: [40, 70, 300, 190] };
let fitting = null;
for (const host of document.querySelectorAll('[data-plate]')) {
	const name = host.dataset.plate;
	fitting = null;
	PLATES[name]?.(host);
	const svg = host.querySelector('svg');
	if (!svg) continue;
	const b = svg.querySelector('.l-body').getBBox();
	const { k, ox, oy } = svg.__view;
	const [tx0, ty0, tx1, ty1] = FRAME[name];
	const f = Math.min((tx1 - tx0) / b.width, (ty1 - ty0) / b.height);
	const ac = (b.x + b.width / 2 - ox) / k;
	const bc = (b.y + b.height / 2 - oy) / k;
	const k2 = k * f;
	fitting = { k: k2, ox: (tx0 + tx1) / 2 - k2 * ac, oy: (ty0 + ty1) / 2 - k2 * bc };
	svg.remove();
	PLATES[name](host);
}

// The page-wide Reading dial and the held toggle.
const plates = document.getElementById('plates');
const dial = document.getElementById('dial');
dial.addEventListener('click', (e) => {
	const b = e.target.closest('button[data-reading]');
	if (!b) return;
	plates.dataset.reading = b.dataset.reading;
	for (const x of dial.querySelectorAll('button')) x.setAttribute('aria-checked', String(x === b));
});
document.getElementById('held-toggle').addEventListener('change', (e) => {
	plates.dataset.held = String(e.target.checked);
});

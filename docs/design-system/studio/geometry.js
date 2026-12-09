// Object Studio specimen · geometry mirror.
//
// A small, dependency-free mirror of the shapes the landed evaluator accepts so the
// specimen can show truthful construction: keyed outlines with smooth anchors
// (quadratic midpoint curves), straight keyed holes, pushed (extruded) bodies on
// the plan or elevation sheet and turned (revolved) bodies from a meridian.
// It is illustration code for the design study. It is not, and must not become,
// a production geometry algorithm: production evaluation stays in
// @portfolio/geometry-core, and every limit and refusal code below is copied
// from it so the specimen refuses what the product refuses.

export const LIMITS = Object.freeze({
	minAnchors: 3,
	maxAnchors: 256,
	minEdge: 0.001,
	maxCoord: 50,
	minExtent: 0.001,
	maxExtent: 100,
	minScale: 0.01,
	maxScale: 100,
	maxHoles: 8,
	maxControlVertices: 256,
	holeSeparation: 0.001,
});

const EPS = 1e-12;
const SMOOTH_STEPS = 8;
export const TURN_STEPS = 64;

/** Orientation of c relative to the directed line a→b (positive = left). */
export function orient(a, b, c) {
	return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

export function signedArea(points) {
	let area = 0;
	for (let i = 0; i < points.length; i += 1) {
		const a = points[i];
		const b = points[(i + 1) % points.length];
		area += a[0] * b[1] - b[0] * a[1];
	}
	return area / 2;
}

/**
 * Evaluate one keyed loop into a ring of points. Smooth anchors become a
 * quadratic curve from the midpoint of the incoming edge to the midpoint of the
 * outgoing edge with the anchor as control, exactly like the landed profile.
 * Each ring point remembers the key of the anchor whose curve or corner made it.
 */
export function ringOf(anchors, steps = SMOOTH_STEPS) {
	const n = anchors.length;
	const points = [];
	const keys = [];
	const smooth = [];
	for (let i = 0; i < n; i += 1) {
		const a = anchors[i];
		if (!a.smooth) {
			points.push([a.u, a.v]);
			keys.push(a.key);
			smooth.push(false);
			continue;
		}
		const p = anchors[(i - 1 + n) % n];
		const q = anchors[(i + 1) % n];
		const s = [(p.u + a.u) / 2, (p.v + a.v) / 2];
		const e = [(a.u + q.u) / 2, (a.v + q.v) / 2];
		for (let k = 0; k <= steps; k += 1) {
			const t = k / steps;
			const it = 1 - t;
			points.push([
				it * it * s[0] + 2 * t * it * a.u + t * t * e[0],
				it * it * s[1] + 2 * t * it * a.v + t * t * e[1],
			]);
			keys.push(a.key);
			smooth.push(k > 0 && k < steps);
		}
	}
	// Adjacent smooth anchors share a midpoint: weld exact duplicates.
	const outPoints = [];
	const outKeys = [];
	const outSmooth = [];
	for (let i = 0; i < points.length; i += 1) {
		const prev = outPoints[outPoints.length - 1];
		const p = points[i];
		if (prev && Math.abs(prev[0] - p[0]) < 1e-12 && Math.abs(prev[1] - p[1]) < 1e-12) {
			outSmooth[outSmooth.length - 1] = true;
			continue;
		}
		outPoints.push(p);
		outKeys.push(keys[i]);
		outSmooth.push(smooth[i]);
	}
	if (outPoints.length > 1) {
		const f = outPoints[0];
		const l = outPoints[outPoints.length - 1];
		if (Math.abs(f[0] - l[0]) < 1e-12 && Math.abs(f[1] - l[1]) < 1e-12) {
			outPoints.pop();
			outKeys.pop();
			outSmooth[0] = true;
			outSmooth.pop();
		}
	}
	return { points: outPoints, keys: outKeys, smooth: outSmooth };
}

function segmentsIntersect(a, b, c, d) {
	const o1 = orient(a, b, c);
	const o2 = orient(a, b, d);
	const o3 = orient(c, d, a);
	const o4 = orient(c, d, b);
	if (((o1 > EPS && o2 < -EPS) || (o1 < -EPS && o2 > EPS)) && ((o3 > EPS && o4 < -EPS) || (o3 < -EPS && o4 > EPS))) {
		return true;
	}
	const on = (p, q, r) =>
		Math.min(p[0], q[0]) - EPS <= r[0] &&
		r[0] <= Math.max(p[0], q[0]) + EPS &&
		Math.min(p[1], q[1]) - EPS <= r[1] &&
		r[1] <= Math.max(p[1], q[1]) + EPS;
	if (Math.abs(o1) <= EPS && on(a, b, c)) return true;
	if (Math.abs(o2) <= EPS && on(a, b, d)) return true;
	if (Math.abs(o3) <= EPS && on(c, d, a)) return true;
	if (Math.abs(o4) <= EPS && on(c, d, b)) return true;
	return false;
}

/** First pair of crossing ring segments, as ring indices, or null. */
export function ringCrossing(points) {
	const n = points.length;
	for (let i = 0; i < n; i += 1) {
		const a = points[i];
		const b = points[(i + 1) % n];
		for (let j = i + 1; j < n; j += 1) {
			if (j === i || (j + 1) % n === i || (i + 1) % n === j) continue;
			const c = points[j];
			const d = points[(j + 1) % n];
			if (segmentsIntersect(a, b, c, d)) return [i, j];
		}
	}
	return null;
}

export function pointInRing(p, ring) {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
		const a = ring[i];
		const b = ring[j];
		if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) {
			inside = !inside;
		}
	}
	return inside;
}

export function pointSegmentDistance(p, a, b) {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const len = dx * dx + dy * dy;
	let t = len > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len : 0;
	t = Math.max(0, Math.min(1, t));
	const x = a[0] + t * dx - p[0];
	const y = a[1] + t * dy - p[1];
	return Math.sqrt(x * x + y * y);
}

function loopDistance(r1, r2) {
	let best = Infinity;
	for (const p of r1) {
		for (let i = 0; i < r2.length; i += 1) {
			best = Math.min(best, pointSegmentDistance(p, r2[i], r2[(i + 1) % r2.length]));
		}
	}
	for (const p of r2) {
		for (let i = 0; i < r1.length; i += 1) {
			best = Math.min(best, pointSegmentDistance(p, r1[i], r1[(i + 1) % r1.length]));
		}
	}
	return best;
}

function controlIssues(anchors, loopKey) {
	const issues = [];
	const n = anchors.length;
	for (const a of anchors) {
		if (!Number.isFinite(a.u) || !Number.isFinite(a.v) || Math.abs(a.u) > LIMITS.maxCoord || Math.abs(a.v) > LIMITS.maxCoord) {
			issues.push({ code: 'out-of-range', keys: [a.key], loop: loopKey });
		}
	}
	for (let i = 0; i < n; i += 1) {
		const a = anchors[i];
		const b = anchors[(i + 1) % n];
		if (Math.hypot(b.u - a.u, b.v - a.v) < LIMITS.minEdge) {
			issues.push({ code: 'edge-too-short', keys: [a.key, b.key], loop: loopKey });
		}
	}
	// Collinear anchors are admitted (a revision proposal, see interaction.md):
	// they keep their identity and are excluded only from cap triangulation.
	return issues;
}

/**
 * Validate a pushed drawing: outer outline plus straight holes. Returns the
 * first blocking issues, each naming the anchor or hole keys to mark in
 * refusal ink. An empty array means the landed evaluator would admit it.
 */
export function validateDrawing(outline, holes = []) {
	if (outline.length < LIMITS.minAnchors) return [{ code: 'too-few-anchors', keys: outline.map((a) => a.key), loop: 0 }];
	const control = outline.length + holes.reduce((s, h) => s + h.outline.length, 0);
	if (control > LIMITS.maxControlVertices) return [{ code: 'too-many-vertices', keys: [], loop: 0 }];
	if (holes.length > LIMITS.maxHoles) return [{ code: 'too-many-holes', keys: [], loop: 0 }];
	let issues = controlIssues(outline, 0);
	if (issues.length) return issues;
	const ring = ringOf(outline);
	const cross = ringCrossing(ring.points);
	if (cross) {
		return [{ code: 'self-intersecting', keys: [ring.keys[cross[0]], ring.keys[cross[1]]], loop: 0, at: intersectionPoint(ring.points, cross) }];
	}
	if (signedArea(ring.points) <= 0) return [{ code: 'clockwise', keys: outline.map((a) => a.key), loop: 0 }];
	const holeRings = [];
	for (const hole of holes) {
		if (hole.outline.length < 3) return [{ code: 'too-few-hole-anchors', keys: [hole.key], loop: hole.key }];
		issues = controlIssues(hole.outline, hole.key);
		if (issues.length) return issues;
		// Curved holes evaluate through the same keyed ring as the outline.
		const hringOf = ringOf(hole.outline);
		const hr = hringOf.points;
		const hc = ringCrossing(hr);
		if (hc) return [{ code: 'self-intersecting', keys: [hringOf.keys[hc[0]], hringOf.keys[hc[1]]], loop: hole.key, at: intersectionPoint(hr, hc) }];
		for (let i = 0; i < hr.length; i += 1) {
			if (!pointInRing(hr[i], ring.points)) return [{ code: 'hole-outside', keys: [hringOf.keys[i]], loop: hole.key, at: hr[i] }];
		}
		holeRings.push({ hole, ring: hr });
	}
	for (let i = 0; i < holeRings.length; i += 1) {
		const h = holeRings[i];
		const outerGap = loopDistance(h.ring, ring.points);
		if (outerGap < LIMITS.holeSeparation) return [{ code: 'hole-touching', keys: [h.hole.key], loop: h.hole.key, gap: outerGap, against: 0 }];
		for (let j = 0; j < i; j += 1) {
			const o = holeRings[j];
			if (pointInRing(h.ring[0], o.ring) || pointInRing(o.ring[0], h.ring)) {
				return [{ code: 'hole-nesting', keys: [o.hole.key, h.hole.key], loop: h.hole.key, against: o.hole.key }];
			}
			const gap = loopDistance(h.ring, o.ring);
			if (gap < LIMITS.holeSeparation) return [{ code: 'hole-touching', keys: [o.hole.key, h.hole.key], loop: h.hole.key, gap, against: o.hole.key }];
		}
	}
	return [];
}

function intersectionPoint(points, [i, j]) {
	const a = points[i];
	const b = points[(i + 1) % points.length];
	const c = points[j];
	const d = points[(j + 1) % points.length];
	const den = (a[0] - b[0]) * (c[1] - d[1]) - (a[1] - b[1]) * (c[0] - d[0]);
	if (Math.abs(den) < 1e-15) return [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
	const t = ((a[0] - c[0]) * (c[1] - d[1]) - (a[1] - c[1]) * (c[0] - d[0])) / den;
	return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
}

/**
 * Validate a turned meridian: every point at or beside the axis (u ≥ 0),
 * exactly one contiguous on-axis run of at least two points, simple and
 * counter-clockwise. Mirrors the landed revolve refusals.
 */
export function validateMeridian(meridian) {
	if (meridian.length < LIMITS.minAnchors) return [{ code: 'too-few-anchors', keys: meridian.map((a) => a.key), loop: 0 }];
	const negative = meridian.filter((a) => a.u < -1e-12);
	if (negative.length) return [{ code: 'revolve-negative-radius', keys: negative.map((a) => a.key), loop: 0 }];
	let issues = controlIssues(meridian, 0);
	if (issues.length) return issues;
	const ring = ringOf(meridian);
	const cross = ringCrossing(ring.points);
	if (cross) return [{ code: 'self-intersecting', keys: [ring.keys[cross[0]], ring.keys[cross[1]]], loop: 0, at: intersectionPoint(ring.points, cross) }];
	const onAxis = ring.points.map((p) => Math.abs(p[0]) < 1e-9);
	let runs = 0;
	for (let i = 0; i < onAxis.length; i += 1) {
		if (onAxis[i] && !onAxis[(i - 1 + onAxis.length) % onAxis.length]) runs += 1;
	}
	const axisCount = onAxis.filter(Boolean).length;
	if (runs !== 1 || axisCount < 2) {
		return [{ code: 'revolve-unsupported-topology', keys: meridian.filter((a) => Math.abs(a.u) < 1e-9).map((a) => a.key), loop: 0 }];
	}
	if (signedArea(ring.points) <= 0) return [{ code: 'clockwise', keys: meridian.map((a) => a.key), loop: 0 }];
	return [];
}

/** Reverse a loop to counter-clockwise, keeping keys and flags (canonicalize). */
export function canonicalize(anchors) {
	const ring = ringOf(anchors).points;
	return signedArea(ring) < 0 ? [...anchors].reverse() : anchors;
}

// ---------------------------------------------------------------------------
// Triangulation: ear clipping with hole bridges. Small, readable, adequate for
// specimen-sized outlines (tens of points). Production uses its own triangulator.

function bridgeHoles(outer, holes) {
	let poly = outer.map((p, i) => ({ p, i }));
	let running = outer.length;
	const sorted = holes
		.map((ring) => {
			let best = 0;
			for (let i = 1; i < ring.length; i += 1) if (ring[i][0] > ring[best][0]) best = i;
			const offset = running;
			running += ring.length;
			return { ring, best, offset };
		})
		.sort((a, b) => b.ring[b.best][0] - a.ring[a.best][0]);
	for (const { ring, best, offset } of sorted) {
		const h = ring[best];
		const blockers = [];
		for (let i = 0; i < poly.length; i += 1) blockers.push([poly[i].p, poly[(i + 1) % poly.length].p]);
		for (const other of holes) {
			for (let i = 0; i < other.length; i += 1) blockers.push([other[i], other[(i + 1) % other.length]]);
		}
		let chosen = -1;
		let chosenDist = Infinity;
		for (let i = 0; i < poly.length; i += 1) {
			const c = poly[i].p;
			if (c[0] < h[0] - 1e-9) continue;
			const d = Math.hypot(c[0] - h[0], c[1] - h[1]);
			if (d >= chosenDist) continue;
			let clear = true;
			for (const [a, b] of blockers) {
				if (a === c || b === c || a === h || b === h) continue;
				if (segmentsIntersect(h, c, a, b)) {
					clear = false;
					break;
				}
			}
			if (clear) {
				chosen = i;
				chosenDist = d;
			}
		}
		if (chosen < 0) {
			for (let i = 0; i < poly.length; i += 1) {
				const d = Math.hypot(poly[i].p[0] - h[0], poly[i].p[1] - h[1]);
				if (d < chosenDist) {
					chosen = i;
					chosenDist = d;
				}
			}
		}
		const holeSeq = [];
		for (let k = 0; k <= ring.length; k += 1) {
			const idx = (best + k) % ring.length;
			holeSeq.push({ p: ring[idx], i: offset + idx });
		}
		const bridge = poly[chosen];
		poly = [...poly.slice(0, chosen + 1), ...holeSeq, { ...bridge }, ...poly.slice(chosen + 1)];
	}
	return poly;
}

function pointInTriangle(p, a, b, c) {
	const d1 = orient(a, b, p);
	const d2 = orient(b, c, p);
	const d3 = orient(c, a, p);
	const neg = d1 < -1e-14 || d2 < -1e-14 || d3 < -1e-14;
	const pos = d1 > 1e-14 || d2 > 1e-14 || d3 > 1e-14;
	return !(neg && pos);
}

/** Triangulate a CCW outer ring with CW hole rings. Returns index triples into outer ++ holes. */
export function triangulate(outer, holes = []) {
	const poly = holes.length ? bridgeHoles(outer, holes) : outer.map((p, i) => ({ p, i }));
	const tris = [];
	const v = poly.slice();
	let guard = v.length * v.length + 10;
	while (v.length > 3 && guard-- > 0) {
		let clipped = false;
		for (let i = 0; i < v.length; i += 1) {
			const a = v[(i - 1 + v.length) % v.length];
			const b = v[i];
			const c = v[(i + 1) % v.length];
			if (orient(a.p, b.p, c.p) <= 1e-14) continue;
			let ear = true;
			for (let j = 0; j < v.length; j += 1) {
				const w = v[j];
				if (w === a || w === b || w === c) continue;
				if (w.p === a.p || w.p === b.p || w.p === c.p) continue;
				if (pointInTriangle(w.p, a.p, b.p, c.p)) {
					ear = false;
					break;
				}
			}
			if (!ear) continue;
			tris.push(a.i, b.i, c.i);
			v.splice(i, 1);
			clipped = true;
			break;
		}
		if (!clipped) {
			// Degenerate leftovers: fan the remainder rather than fail the specimen.
			for (let i = 1; i < v.length - 1; i += 1) tris.push(v[0].i, v[i].i, v[i + 1].i);
			return tris;
		}
	}
	if (v.length === 3) tris.push(v[0].i, v[1].i, v[2].i);
	return tris;
}

// ---------------------------------------------------------------------------
// Mesh builders. Output: { positions, normals, indices, bounds } in object metres.

function meshBuilder() {
	return { positions: [], normals: [], indices: [] };
}

function pushVertex(m, p, n) {
	m.positions.push(p[0], p[1], p[2]);
	m.normals.push(n[0], n[1], n[2]);
	return m.positions.length / 3 - 1;
}

function finishMesh(m, scale) {
	const [sx, sy, sz] = scale;
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < m.positions.length; i += 3) {
		m.positions[i] *= sx;
		m.positions[i + 1] *= sy;
		m.positions[i + 2] *= sz;
		let nx = m.normals[i] / sx;
		let ny = m.normals[i + 1] / sy;
		let nz = m.normals[i + 2] / sz;
		const l = Math.hypot(nx, ny, nz) || 1;
		m.normals[i] = nx / l;
		m.normals[i + 1] = ny / l;
		m.normals[i + 2] = nz / l;
		for (let k = 0; k < 3; k += 1) {
			min[k] = Math.min(min[k], m.positions[i + k]);
			max[k] = Math.max(max[k], m.positions[i + k]);
		}
	}
	return {
		positions: new Float32Array(m.positions),
		normals: new Float32Array(m.normals),
		indices: new Uint32Array(m.indices),
		bounds: { min, max },
	};
}

/** Map a sheet coordinate to object space for the pushed body's sheet. */
export function sheetPoint(plane, u, v, w = 0) {
	return plane === 'plan' ? [u, w, v] : [u, v, w];
}

export function sheetNormal(plane) {
	return plane === 'plan' ? [0, 1, 0] : [0, 0, 1];
}

const CREASE = Math.cos((28 * Math.PI) / 180);

// ---------------------------------------------------------------------------
// Revision geometry · Quiet Stage specimen.
//
// Every pushed body is drawn in its part's local sheet (u → x, v → z) and
// pushed along local +y; upright and leaning sheets are expressed by the part's
// rotation, never by a second mapping. Features (recess, boss, pattern) and the
// edge band are evaluated here from source; nothing derived is stored.

/** Points that would make a zero-area ear: kept for walls, skipped for caps. */
function capRing(points) {
	const n = points.length;
	const keep = [];
	for (let i = 0; i < n; i += 1) {
		const p = points[(i - 1 + n) % n];
		const q = points[(i + 1) % n];
		if (Math.abs(orient(p, points[i], q)) > 1e-12) keep.push(i);
	}
	return keep.length >= 3 ? keep : points.map((_, i) => i);
}

/** Triangulate a CCW outer ring and CW hole rings, skipping collinear points. */
export function capTriangles(outer, holes = []) {
	const rings = [outer, ...holes];
	const keeps = rings.map(capRing);
	const offsets = [];
	let run = 0;
	for (const r of rings) {
		offsets.push(run);
		run += r.length;
	}
	const tris = triangulate(
		keeps[0].map((i) => outer[i]),
		holes.map((h, k) => keeps[k + 1].map((i) => h[i])),
	);
	const map = [];
	keeps.forEach((keep, r) => keep.forEach((i) => map.push(offsets[r] + i)));
	return tris.map((t) => map[t]);
}

/**
 * Offset a CCW ring by d (negative = inward). Each vertex moves along its
 * miter; returns points and the unit outward normal at each vertex.
 */
export function offsetRing(points, d) {
	const n = points.length;
	const edgeN = [];
	for (let i = 0; i < n; i += 1) {
		const a = points[i];
		const b = points[(i + 1) % n];
		const du = b[0] - a[0];
		const dv = b[1] - a[1];
		const l = Math.hypot(du, dv) || 1;
		edgeN.push([dv / l, -du / l]);
	}
	const out = [];
	const normals = [];
	for (let i = 0; i < n; i += 1) {
		const n1 = edgeN[(i - 1 + n) % n];
		const n2 = edgeN[i];
		let m = [n1[0] + n2[0], n1[1] + n2[1]];
		const ml = Math.hypot(m[0], m[1]);
		m = ml < 1e-9 ? n2 : [m[0] / ml, m[1] / ml];
		const c = Math.max(0.25, m[0] * n2[0] + m[1] * n2[1]);
		out.push([points[i][0] + (m[0] * d) / c, points[i][1] + (m[1] * d) / c]);
		normals.push(m);
	}
	return { points: out, normals };
}

const BAND_STEPS = 6;

function wall(m, ring, smooth, y0, y1, flip, normalsAt) {
	const n = ring.length;
	const segN = [];
	for (let i = 0; i < n; i += 1) {
		const a = ring[i];
		const b = ring[(i + 1) % n];
		const du = b[0] - a[0];
		const dv = b[1] - a[1];
		const l = Math.hypot(du, dv) || 1;
		segN.push([(flip * dv) / l, 0, (-flip * du) / l]);
	}
	const endN = (i, atStart) => {
		const k = atStart ? i : (i + 1) % n;
		const own = segN[i];
		const other = atStart ? segN[(i - 1 + n) % n] : segN[(i + 1) % n];
		const dot = own[0] * other[0] + own[2] * other[2];
		if ((smooth && smooth[k]) || dot > CREASE) {
			const s = [own[0] + other[0], 0, own[2] + other[2]];
			const l = Math.hypot(s[0], s[2]) || 1;
			return [s[0] / l, 0, s[2] / l];
		}
		return own;
	};
	for (let i = 0; i < n; i += 1) {
		const a = ring[i];
		const b = ring[(i + 1) % n];
		const na = normalsAt ? normalsAt(i) : endN(i, true);
		const nb = normalsAt ? normalsAt((i + 1) % n) : endN(i, false);
		const a0 = pushVertex(m, [a[0], y0, a[1]], na);
		const b0 = pushVertex(m, [b[0], y0, b[1]], nb);
		const a1 = pushVertex(m, [a[0], y1, a[1]], na);
		const b1 = pushVertex(m, [b[0], y1, b[1]], nb);
		if (flip > 0) m.indices.push(a0, b1, b0, a0, a1, b1);
		else m.indices.push(a0, b0, b1, a0, b1, a1);
	}
}

function cap(m, outer, holes, y, up) {
	const tris = capTriangles(outer, holes);
	const all = [...outer, ...holes.flat()];
	const start = m.positions.length / 3;
	const nrm = up ? [0, 1, 0] : [0, -1, 0];
	for (const p of all) pushVertex(m, [p[0], y, p[1]], nrm);
	for (let t = 0; t < tris.length; t += 3) {
		if (up) m.indices.push(start + tris[t], start + tris[t + 2], start + tris[t + 1]);
		else m.indices.push(start + tris[t], start + tris[t + 1], start + tris[t + 2]);
	}
}

/** Rounded or chamfered rim: rings between the wall top and the inset cap. */
function band(m, ring, r, kind, yWall, top) {
	const rings = [];
	for (let k = 0; k <= BAND_STEPS; k += 1) {
		const a = (k / BAND_STEPS) * (Math.PI / 2);
		const t = k / BAND_STEPS;
		const inset = kind === 'chamfer' ? r * t : r * (1 - Math.cos(a));
		const rise = kind === 'chamfer' ? r * t : r * Math.sin(a);
		const off = offsetRing(ring, -inset);
		const ny = kind === 'chamfer' ? Math.SQRT1_2 : Math.sin(a);
		const nh = kind === 'chamfer' ? Math.SQRT1_2 : Math.cos(a);
		rings.push({ pts: off.points, nrm: off.normals.map((q) => [q[0] * nh, top ? ny : -ny, q[1] * nh]), y: top ? yWall + rise : yWall - rise });
	}
	const n = ring.length;
	for (let k = 0; k < BAND_STEPS; k += 1) {
		const A0 = rings[k];
		const A1 = rings[k + 1];
		const s = m.positions.length / 3;
		for (let i = 0; i < n; i += 1) {
			pushVertex(m, [A0.pts[i][0], A0.y, A0.pts[i][1]], A0.nrm[i]);
			pushVertex(m, [A1.pts[i][0], A1.y, A1.pts[i][1]], A1.nrm[i]);
		}
		for (let i = 0; i < n; i += 1) {
			const j = (i + 1) % n;
			const a0 = s + i * 2;
			const a1 = a0 + 1;
			const b0 = s + j * 2;
			const b1 = b0 + 1;
			if (top) m.indices.push(a0, a1, b1, a0, b1, b0);
			else m.indices.push(a0, b1, a1, a0, b0, b1);
		}
	}
	return rings[BAND_STEPS].pts;
}

const cw = (r) => (signedArea(r) > 0 ? [...r].reverse() : r);
const ccw = (r) => (signedArea(r) < 0 ? [...r].reverse() : r);

/** Members of a feature pattern: the loop's ring repeated by a sheet step. */
export function patternRings(ring, pattern) {
	if (!pattern || pattern.count <= 1) return [ring];
	const out = [];
	for (let i = 0; i < pattern.count; i += 1) out.push(ring.map((p) => [p[0] + pattern.step[0] * i, p[1] + pattern.step[1] * i]));
	return out;
}

/**
 * Pushed body from a part's drawing and push operation.
 * spec: { outline, holes:[{key, outline, pattern}], extent,
 *         recesses:[{outline, depth, pattern}], bosses:[{outline, height, pattern}],
 *         edge:{kind:'round'|'chamfer', top, bottom} }
 */
export function pushedMesh(spec) {
	const m = meshBuilder();
	const outer = ringOf(spec.outline);
	const holeRings = [];
	for (const h of spec.holes || []) for (const r of patternRings(ringOf(h.outline).points, h.pattern)) holeRings.push(cw(r));
	const pockets = [];
	for (const f of spec.recesses || []) for (const r of patternRings(ringOf(f.outline).points, f.pattern)) pockets.push({ ring: cw(r), depth: f.depth });
	const e = spec.edge || {};
	const rt = Math.max(0, e.top || 0);
	const rb = Math.max(0, e.bottom || 0);
	const H = spec.extent;
	const outerPts = ccw(outer.points);
	const smooth = signedArea(outer.points) < 0 ? [...outer.smooth].reverse() : outer.smooth;
	wall(m, outerPts, smooth, rb, H - rt, 1);
	const topRing = rt > 0 ? band(m, outerPts, rt, e.kind, H - rt, true) : outerPts;
	const botRing = rb > 0 ? band(m, outerPts, rb, e.kind, rb, false) : outerPts;
	cap(m, topRing, [...holeRings, ...pockets.map((p) => p.ring)], H, true);
	cap(m, botRing, holeRings, 0, false);
	for (const h of holeRings) wall(m, h, null, 0, H, 1);
	for (const p of pockets) {
		const y0 = H - p.depth;
		wall(m, p.ring, null, y0, H, 1);
		cap(m, ccw(p.ring), [], y0, true);
	}
	for (const b of spec.bosses || []) {
		for (const r of patternRings(ringOf(b.outline).points, b.pattern)) {
			const br = ccw(r);
			wall(m, br, null, H, H + b.height, 1);
			cap(m, br, [], H + b.height, true);
		}
	}
	return finishMesh(m, [1, 1, 1]);
}

/** A flat drawing (no volume operation yet): a thin double-sided card. */
export function flatMesh(outline, holes = []) {
	const m = meshBuilder();
	const outer = ccw(ringOf(outline).points);
	const hr = holes.map((h) => cw(ringOf(h.outline).points));
	cap(m, outer, hr, 0.0006, true);
	cap(m, outer, hr, 0, false);
	return finishMesh(m, [1, 1, 1]);
}

/** Open polyline of an open silhouette (endpoints never curve). */
export function pathOf(anchors, steps = SMOOTH_STEPS) {
	const pts = [];
	const keys = [];
	const n = anchors.length;
	for (let i = 0; i < n; i += 1) {
		const a = anchors[i];
		if (!a.smooth || i === 0 || i === n - 1) {
			pts.push([a.u, a.v]);
			keys.push(a.key);
			continue;
		}
		const p = anchors[i - 1];
		const q = anchors[i + 1];
		const s = [(p.u + a.u) / 2, (p.v + a.v) / 2];
		const e = [(a.u + q.u) / 2, (a.v + q.v) / 2];
		for (let k = 0; k <= steps; k += 1) {
			const t = k / steps;
			const it = 1 - t;
			pts.push([it * it * s[0] + 2 * t * it * a.u + t * t * e[0], it * it * s[1] + 2 * t * it * a.v + t * t * e[1]]);
			keys.push(a.key);
		}
	}
	return { points: pts, keys };
}

/**
 * Turned meridian from an open silhouette (u = radius, v = height) and a Turn
 * interpretation. Solid closes both ends to the centre line; Vessel offsets the
 * wall inward and adds a floor; Custom uses a closed, authored meridian.
 * Returns { meridian (keyed anchors), closure (dashed segments), inner, issues }.
 */
export function turnMeridian(anchors, op) {
	const issues = [];
	const across = anchors.filter((a) => a.u < -1e-9);
	if (across.length) issues.push({ code: 'crosses-centre-line', keys: across.map((a) => a.key) });
	if (op.mode === 'custom') {
		const v = validateMeridian(anchors);
		return { meridian: anchors, closure: [], inner: [], issues: [...issues, ...v] };
	}
	if (anchors.length < 2) return { meridian: [], closure: [], inner: [], issues: [{ code: 'too-few-anchors', keys: anchors.map((a) => a.key) }] };
	let sil = anchors;
	if (sil[0].v > sil[sil.length - 1].v) sil = [...sil].reverse();
	const first = sil[0];
	const last = sil[sil.length - 1];
	const closure = [];
	const out = [];
	if (Math.abs(first.u) > 1e-9) {
		out.push({ key: 'c0', u: 0, v: first.v, smooth: false, derived: true });
		closure.push([[0, first.v], [first.u, first.v]]);
	}
	for (const a of sil) out.push({ ...a, u: Math.max(0, a.u) });
	if (op.mode === 'vessel') {
		const w = op.wall;
		const floor = op.floor;
		// Derived samples (not authored anchors) closer than the minimum edge are
		// thinned so evaluation artefacts never read as authoring errors.
		const path = thinSamples(pathOf(sil).points);
		const off = [];
		for (let i = 0; i < path.length; i += 1) {
			const p = path[Math.max(0, i - 1)];
			const q = path[Math.min(path.length - 1, i + 1)];
			const du = q[0] - p[0];
			const dv = q[1] - p[1];
			const l = Math.hypot(du, dv) || 1;
			// Outward normal of an upward silhouette is to its right (+u).
			off.push([path[i][0] - (w * dv) / l, path[i][1] + (w * du) / l]);
		}
		const yFloor = first.v + floor;
		const inner = [];
		for (let i = off.length - 1; i >= 0; i -= 1) {
			const p = off[i];
			if (p[1] < yFloor) {
				const prev = off[i + 1];
				if (prev && prev[1] > yFloor) {
					const t = (yFloor - p[1]) / (prev[1] - p[1]);
					inner.push([p[0] + (prev[0] - p[0]) * t, yFloor]);
				}
				break;
			}
			inner.push(p);
		}
		const tooThick = inner.some((p) => p[0] <= 1e-4) || floor >= last.v - first.v || w <= 0 || floor <= 0;
		if (tooThick) issues.push({ code: 'wall-too-thick', keys: [] });
		const rimTop = [Math.max(1e-4, last.u - w), last.v];
		const innerAnchors = thinSamples([rimTop, ...inner.slice(1)]).map((p, i) => ({ key: `i${i}`, u: Math.max(0, p[0]), v: p[1], smooth: false, derived: true }));
		// Smooth sampling already lives in the offset path: the outer chain is sampled too.
		const outerSampled = path.map((p, i) => ({ key: `o${i}`, u: Math.max(0, p[0]), v: p[1], smooth: false, derived: true }));
		const mer = [];
		if (Math.abs(first.u) > 1e-9) mer.push({ key: 'c0', u: 0, v: first.v, smooth: false, derived: true });
		mer.push(...outerSampled, ...innerAnchors);
		if (!tooThick) mer.push({ key: 'c1', u: 0, v: yFloor, smooth: false, derived: true });
		return { meridian: mer, closure, inner: [rimTop, ...inner.slice(1), [0, yFloor]], issues };
	}
	if (Math.abs(last.u) > 1e-9) {
		out.push({ key: 'c1', u: 0, v: last.v, smooth: false, derived: true });
		closure.push([[last.u, last.v], [0, last.v]]);
	}
	return { meridian: out, closure, inner: [], issues };
}

function thinSamples(points) {
	const out = [];
	for (const p of points) {
		const q = out[out.length - 1];
		if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) >= LIMITS.minEdge * 1.5) out.push(p);
	}
	const lastP = points[points.length - 1];
	if (out.length > 1 && out[out.length - 1] !== lastP) out[out.length - 1] = lastP;
	return out;
}

/** Turned body about local y from a closed meridian (CCW with u = radius). */
export function turnedMesh(meridian) {
	const ring = ringOf(meridian);
	const pts = signedArea(ring.points) < 0 ? [...ring.points].reverse() : ring.points;
	const sm = signedArea(ring.points) < 0 ? [...ring.smooth].reverse() : ring.smooth;
	const n = pts.length;
	const m = meshBuilder();
	const segs = [];
	for (let i = 0; i < n; i += 1) {
		const a = pts[i];
		const b = pts[(i + 1) % n];
		if (Math.abs(a[0]) < 1e-9 && Math.abs(b[0]) < 1e-9) {
			segs.push(null);
			continue;
		}
		const du = b[0] - a[0];
		const dv = b[1] - a[1];
		const l = Math.hypot(du, dv) || 1;
		segs.push([dv / l, -du / l]);
	}
	const end = (i, atStart) => {
		const own = segs[i];
		const k = atStart ? i : (i + 1) % n;
		const other = segs[atStart ? (i - 1 + n) % n : (i + 1) % n];
		if (!other) return own;
		const dot = own[0] * other[0] + own[1] * other[1];
		if (sm[k] || dot > CREASE) {
			const s = [own[0] + other[0], own[1] + other[1]];
			const l = Math.hypot(s[0], s[1]) || 1;
			return [s[0] / l, s[1] / l];
		}
		return own;
	};
	const place = (r, h, th) => [r * Math.cos(th), h, r * Math.sin(th)];
	for (let i = 0; i < n; i += 1) {
		if (!segs[i]) continue;
		const a = pts[i];
		const b = pts[(i + 1) % n];
		const na = end(i, true);
		const nb = end(i, false);
		const start = m.positions.length / 3;
		for (let k = 0; k <= TURN_STEPS; k += 1) {
			const th = (k / TURN_STEPS) * Math.PI * 2;
			pushVertex(m, place(a[0], a[1], th), place(na[0], na[1], th));
			pushVertex(m, place(b[0], b[1], th), place(nb[0], nb[1], th));
		}
		for (let k = 0; k < TURN_STEPS; k += 1) {
			const a0 = start + k * 2;
			m.indices.push(a0, a0 + 3, a0 + 2, a0, a0 + 1, a0 + 3);
		}
	}
	return finishMesh(m, [1, 1, 1]);
}

/** Bounds of a set of 2D rings. */
export function ringBounds(rings) {
	const b = { u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity };
	for (const r of rings) {
		for (const p of r) {
			b.u0 = Math.min(b.u0, p[0]);
			b.u1 = Math.max(b.u1, p[0]);
			b.v0 = Math.min(b.v0, p[1]);
			b.v1 = Math.max(b.v1, p[1]);
		}
	}
	return b;
}

/**
 * Edge band validity: the inset cap must stay simple, keep its winding, stay
 * clear of every hole and pocket, and the two bands must fit the thickness.
 */
export function validateEdge(spec) {
	const e = spec.edge || {};
	const r = Math.max(e.top || 0, e.bottom || 0);
	if (!r) return [];
	if ((e.top || 0) + (e.bottom || 0) > spec.extent - LIMITS.minEdge) return [{ code: 'edge-too-large', keys: [], why: 'thickness' }];
	const outer = ccw(ringOf(spec.outline).points);
	const off = offsetRing(outer, -r).points;
	if (ringCrossing(off) || signedArea(off) <= 0) return [{ code: 'edge-too-large', keys: [], why: 'outline' }];
	const inner = [...(spec.holes || []).map((h) => ringOf(h.outline).points), ...(spec.recesses || []).map((f) => ringOf(f.outline).points)];
	for (const h of inner) {
		if (h.some((p) => !pointInRing(p, off)) || loopDistance(h, off) < LIMITS.holeSeparation) return [{ code: 'edge-too-large', keys: [], why: 'hole' }];
	}
	return [];
}

/** Ray against a mesh placed by `model`. Returns { t, point, normal, local } or null. */
export function raycast(mesh, model, inv, origin, dir) {
	const o = mulPoint(inv, origin);
	const d = mulDir(inv, dir);
	const P = mesh.positions;
	const I = mesh.indices;
	let best = null;
	for (let k = 0; k < I.length; k += 3) {
		const a = I[k] * 3;
		const b = I[k + 1] * 3;
		const c = I[k + 2] * 3;
		const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
		const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
		const p = cross3(d, e2);
		const det = dot3(e1, p);
		if (Math.abs(det) < 1e-14) continue;
		const inv2 = 1 / det;
		const s = [o[0] - P[a], o[1] - P[a + 1], o[2] - P[a + 2]];
		const u = dot3(s, p) * inv2;
		if (u < 0 || u > 1) continue;
		const q = cross3(s, e1);
		const v = dot3(d, q) * inv2;
		if (v < 0 || u + v > 1) continue;
		const t = dot3(e2, q) * inv2;
		if (t <= 1e-6 || (best && t >= best.t)) continue;
		let n = cross3(e1, e2);
		const nl = Math.hypot(n[0], n[1], n[2]) || 1;
		n = [n[0] / nl, n[1] / nl, n[2] / nl];
		if (dot3(n, d) > 0) n = [-n[0], -n[1], -n[2]];
		best = { t, localPoint: [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t], localNormal: n };
	}
	if (!best) return null;
	best.point = mulPoint(model, best.localPoint);
	const wn = mulDir(model, best.localNormal);
	const l = Math.hypot(wn[0], wn[1], wn[2]) || 1;
	best.normal = [wn[0] / l, wn[1] / l, wn[2] / l];
	return best;
}

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mulPoint = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
const mulDir = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2], m[1] * p[0] + m[5] * p[1] + m[9] * p[2], m[2] * p[0] + m[6] * p[1] + m[10] * p[2]];

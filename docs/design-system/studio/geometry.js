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
const TURN_STEPS = 64;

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
	if (issues.length) return issues;
	for (let i = 0; i < n; i += 1) {
		const p = anchors[(i - 1 + n) % n];
		const a = anchors[i];
		const q = anchors[(i + 1) % n];
		if (Math.abs(orient([p.u, p.v], [a.u, a.v], [q.u, q.v])) <= EPS) {
			issues.push({ code: 'collinear', keys: [p.key, a.key, q.key], loop: loopKey });
		}
	}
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
		if (hole.outline.some((a) => a.smooth)) return [{ code: 'curved-hole', keys: [hole.key], loop: hole.key }];
		issues = controlIssues(hole.outline, hole.key);
		if (issues.length) return issues;
		const hr = hole.outline.map((a) => [a.u, a.v]);
		const hc = ringCrossing(hr);
		if (hc) return [{ code: 'self-intersecting', keys: [hole.outline[hc[0]].key, hole.outline[hc[1]].key], loop: hole.key, at: intersectionPoint(hr, hc) }];
		for (let i = 0; i < hr.length; i += 1) {
			if (!pointInRing(hr[i], ring.points)) return [{ code: 'hole-outside', keys: [hole.outline[i].key], loop: hole.key, at: hr[i] }];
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

function sideStrip(m, ring, smoothFlags, plane, extent, outward) {
	const n = ring.length;
	const segN = [];
	for (let i = 0; i < n; i += 1) {
		const a = ring[i];
		const b = ring[(i + 1) % n];
		const du = b[0] - a[0];
		const dv = b[1] - a[1];
		const l = Math.hypot(du, dv) || 1;
		const nu = (outward * dv) / l;
		const nv = (-outward * du) / l;
		segN.push(plane === 'plan' ? [nu, 0, nv] : [nu, nv, 0]);
	}
	const endNormal = (i, atStart) => {
		const k = atStart ? i : (i + 1) % n;
		const own = segN[i];
		const other = atStart ? segN[(i - 1 + n) % n] : segN[(i + 1) % n];
		const dot = own[0] * other[0] + own[1] * other[1] + own[2] * other[2];
		if (smoothFlags[k] || dot > CREASE) {
			const s = [own[0] + other[0], own[1] + other[1], own[2] + other[2]];
			const l = Math.hypot(s[0], s[1], s[2]) || 1;
			return [s[0] / l, s[1] / l, s[2] / l];
		}
		return own;
	};
	for (let i = 0; i < n; i += 1) {
		const a = ring[i];
		const b = ring[(i + 1) % n];
		const na = endNormal(i, true);
		const nb = endNormal(i, false);
		const a0 = pushVertex(m, sheetPoint(plane, a[0], a[1], 0), na);
		const b0 = pushVertex(m, sheetPoint(plane, b[0], b[1], 0), nb);
		const a1 = pushVertex(m, sheetPoint(plane, a[0], a[1], extent), na);
		const b1 = pushVertex(m, sheetPoint(plane, b[0], b[1], extent), nb);
		m.indices.push(a0, b0, b1, a0, b1, a1);
	}
}

/** Pushed body: drawing on its sheet, pushed by `extent` along the sheet normal. */
export function extrudeMesh(form) {
	const outer = ringOf(form.outline);
	const holes = (form.holes || []).map((h) => {
		const r = h.outline.map((a) => [a.u, a.v]);
		return signedArea(r) > 0 ? r.reverse() : r;
	});
	const m = meshBuilder();
	const all = [...outer.points, ...holes.flat()];
	const tris = triangulate(outer.points, holes);
	const nrm = sheetNormal(form.plane);
	const neg = [-nrm[0], -nrm[1], -nrm[2]];
	const baseStart = m.positions.length / 3;
	for (const p of all) pushVertex(m, sheetPoint(form.plane, p[0], p[1], 0), neg);
	const topStart = m.positions.length / 3;
	for (const p of all) pushVertex(m, sheetPoint(form.plane, p[0], p[1], form.extent), nrm);
	for (let t = 0; t < tris.length; t += 3) {
		m.indices.push(baseStart + tris[t], baseStart + tris[t + 2], baseStart + tris[t + 1]);
		m.indices.push(topStart + tris[t], topStart + tris[t + 1], topStart + tris[t + 2]);
	}
	sideStrip(m, outer.points, outer.smooth, form.plane, form.extent, 1);
	for (const h of holes) sideStrip(m, h, h.map(() => false), form.plane, form.extent, 1);
	return finishMesh(m, form.scale || [1, 1, 1]);
}

/** Turned body: the meridian (u = radius, v = height) revolved about its axis. */
export function revolveMesh(form) {
	const ring = ringOf(form.meridian);
	const pts = ring.points;
	const n = pts.length;
	const seam = form.seam || 0;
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
		const j = atStart ? (i - 1 + n) % n : (i + 1) % n;
		const other = segs[j];
		if (!other) return own;
		const dot = own[0] * other[0] + own[1] * other[1];
		if (ring.smooth[k] || dot > CREASE) {
			const s = [own[0] + other[0], own[1] + other[1]];
			const l = Math.hypot(s[0], s[1]) || 1;
			return [s[0] / l, s[1] / l];
		}
		return own;
	};
	const axis = form.axis || 'y';
	const place = (r, h, th) => {
		const c = Math.cos(th);
		const s = Math.sin(th);
		if (axis === 'y') return [r * c, h, r * s];
		if (axis === 'x') return [h, r * c, r * s];
		return [r * c, r * s, h];
	};
	for (let i = 0; i < n; i += 1) {
		if (!segs[i]) continue;
		const a = pts[i];
		const b = pts[(i + 1) % n];
		const na = end(i, true);
		const nb = end(i, false);
		const start = m.positions.length / 3;
		for (let k = 0; k <= TURN_STEPS; k += 1) {
			const th = seam + (k / TURN_STEPS) * Math.PI * 2;
			pushVertex(m, place(a[0], a[1], th), place(na[0], na[1], th));
			pushVertex(m, place(b[0], b[1], th), place(nb[0], nb[1], th));
		}
		for (let k = 0; k < TURN_STEPS; k += 1) {
			const a0 = start + k * 2;
			const b0 = a0 + 1;
			const a1 = a0 + 2;
			const b1 = a0 + 3;
			m.indices.push(a0, a1, b1, a0, b1, b0);
		}
	}
	return finishMesh(m, form.scale || [1, 1, 1]);
}

export function formMesh(form) {
	return form.gen === 'revolve' ? revolveMesh(form) : extrudeMesh(form);
}

/** Unscaled bounds of a form, from its source alone (used for Size ports). */
export function unscaledBounds(form) {
	if (form.gen === 'revolve') {
		const pts = ringOf(form.meridian).points;
		const r = Math.max(...pts.map((p) => p[0]));
		const h0 = Math.min(...pts.map((p) => p[1]));
		const h1 = Math.max(...pts.map((p) => p[1]));
		if ((form.axis || 'y') === 'y') return { min: [-r, h0, -r], max: [r, h1, r] };
		if (form.axis === 'x') return { min: [h0, -r, -r], max: [h1, r, r] };
		return { min: [-r, -r, h0], max: [r, r, h1] };
	}
	const pts = ringOf(form.outline).points;
	const u0 = Math.min(...pts.map((p) => p[0]));
	const u1 = Math.max(...pts.map((p) => p[0]));
	const v0 = Math.min(...pts.map((p) => p[1]));
	const v1 = Math.max(...pts.map((p) => p[1]));
	if (form.plane === 'plan') return { min: [u0, 0, v0], max: [u1, form.extent, v1] };
	return { min: [u0, v0, 0], max: [u1, v1, form.extent] };
}

export function scaledBounds(form) {
	const b = unscaledBounds(form);
	const s = form.scale || [1, 1, 1];
	return { min: b.min.map((x, i) => x * s[i]), max: b.max.map((x, i) => x * s[i]) };
}

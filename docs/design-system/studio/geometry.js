// Object Studio specimen · geometry evaluation & truthful validation.
//
// Supports:
//  - On-curve smooth anchors with optional cubic Bezier tangent handles (hIn, hOut)
//    so sculpted points sit directly ON the outline or silhouette.
//  - 3D spatial paths with XYZ coordinates for freeform 3D sketching.
//  - Ordered construction evaluation for extruded bodies (extrude, face inset,
//    recess/boss/through features + patterns, universal Shell, universal Bevel)
//    and revolved bodies (turn solid/open, universal Shell, universal Bevel).
//  - Truthful domain-level validation with localized pinch/collision loci and
//    verified numeric limits (never emitting synthetic anchor errors on derived walls).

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
const CURVE_STEPS = 10;
export const TURN_STEPS = 64;
const BAND_STEPS = 6;
const CREASE = Math.cos((28 * Math.PI) / 180);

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

export const cw = (r) => (signedArea(r) > 0 ? [...r].reverse() : r);
export const ccw = (r) => (signedArea(r) < 0 ? [...r].reverse() : r);

// ---------------------------------------------------------------------------
// On-curve smooth points + optional cubic Bezier tangent handles.

/**
 * Compute effective [hIn, hOut] relative tangent vectors for every anchor.
 * Explicit anchor.hIn / anchor.hOut win; otherwise smooth anchors derive a
 * gentle centripetal tangent from neighbours so the curve passes smoothly
 * THROUGH every anchor without overshooting.
 */
export function effectiveHandles(anchors, closed = true) {
	const n = anchors.length;
	const out = anchors.map((a) => ({
		in: a.hIn ? [...a.hIn] : null,
		out: a.hOut ? [...a.hOut] : null,
	}));
	if (n < 2) return out;
	for (let i = 0; i < n; i += 1) {
		const a = anchors[i];
		if (!a.smooth && !a.hIn && !a.hOut) continue;
		const prev = i > 0 ? anchors[i - 1] : closed ? anchors[n - 1] : null;
		const next = i < n - 1 ? anchors[i + 1] : closed ? anchors[0] : null;
		if (!a.hIn || !a.hOut) {
			let tx = 0;
			let ty = 0;
			if (prev && next) {
				tx = next.u - prev.u;
				ty = next.v - prev.v;
			} else if (next) {
				tx = next.u - a.u;
				ty = next.v - a.v;
			} else if (prev) {
				tx = a.u - prev.u;
				ty = a.v - prev.v;
			}
			const tl = Math.hypot(tx, ty) || 1;
			const ux = tx / tl;
			const uy = ty / tl;
			const dPrev = prev ? Math.hypot(a.u - prev.u, a.v - prev.v) : 0;
			const dNext = next ? Math.hypot(next.u - a.u, next.v - a.v) : 0;
			if (!out[i].in && a.smooth && prev) {
				const l = Math.min(dPrev * 0.34, tl * 0.2);
				out[i].in = [-ux * l, -uy * l];
			}
			if (!out[i].out && a.smooth && next) {
				const l = Math.min(dNext * 0.34, tl * 0.2);
				out[i].out = [ux * l, uy * l];
			}
		}
	}
	return out;
}

function sampleCubic(a, c1, c2, b, steps) {
	const pts = [];
	for (let k = 1; k <= steps; k += 1) {
		const t = k / steps;
		const it = 1 - t;
		const u = it * it * it * a[0] + 3 * it * it * t * c1[0] + 3 * it * t * t * c2[0] + t * t * t * b[0];
		const v = it * it * it * a[1] + 3 * it * it * t * c1[1] + 3 * it * t * t * c2[1] + t * t * t * b[1];
		pts.push([u, v]);
	}
	return pts;
}

function evalChain(anchors, closed, steps = CURVE_STEPS) {
	const n = anchors.length;
	if (!n) return { points: [], keys: [], smooth: [] };
	if (n === 1) return { points: [[anchors[0].u, anchors[0].v]], keys: [anchors[0].key], smooth: [!!anchors[0].smooth] };
	const handles = effectiveHandles(anchors, closed);
	const segCount = closed ? n : n - 1;
	const points = [[anchors[0].u, anchors[0].v]];
	const keys = [anchors[0].key];
	const smooth = [!!anchors[0].smooth];
	for (let i = 0; i < segCount; i += 1) {
		const j = (i + 1) % n;
		const a = anchors[i];
		const b = anchors[j];
		const ha = handles[i].out;
		const hb = handles[j].in;
		const isCurved = !!(ha || hb);
		if (!isCurved) {
			if (!(closed && j === 0)) {
				points.push([b.u, b.v]);
				keys.push(b.key);
				smooth.push(!!b.smooth);
			}
			continue;
		}
		const p0 = [a.u, a.v];
		const p3 = [b.u, b.v];
		const c1 = ha ? [a.u + ha[0], a.v + ha[1]] : [a.u + (b.u - a.u) / 3, a.v + (b.v - a.v) / 3];
		const c2 = hb ? [b.u + hb[0], b.v + hb[1]] : [b.u - (b.u - a.u) / 3, b.v - (b.v - a.v) / 3];
		const seg = sampleCubic(p0, c1, c2, p3, steps);
		for (let k = 0; k < seg.length; k += 1) {
			const isEnd = k === seg.length - 1;
			if (closed && j === 0 && isEnd) continue;
			points.push(seg[k]);
			keys.push(isEnd ? b.key : k < seg.length / 2 ? a.key : b.key);
			smooth.push(isEnd ? !!b.smooth : true);
		}
	}
	return { points, keys, smooth };
}

/** Closed on-curve ring evaluation. */
export function ringOf(anchors, steps = CURVE_STEPS) {
	return evalChain(anchors, true, steps);
}

/** Open on-curve polyline evaluation (passes through every anchor). */
export function pathOf(anchors, steps = CURVE_STEPS) {
	return evalChain(anchors, false, steps);
}

/** 3D spatial curve evaluation (anchors with x, y, z, smooth). */
export function path3DOf(anchors, closed = false, steps = 8) {
	const n = anchors.length;
	if (n < 2) return anchors.map((a) => [a.x ?? a.u, a.y ?? a.w ?? 0, a.z ?? a.v]);
	const pt = (a) => [a.x ?? a.u, a.y ?? a.w ?? 0, a.z ?? a.v];
	const pts = [pt(anchors[0])];
	const segs = closed ? n : n - 1;
	for (let i = 0; i < segs; i += 1) {
		const a = anchors[i];
		const b = anchors[(i + 1) % n];
		const p0 = pt(a);
		const p3 = pt(b);
		if (!a.smooth && !b.smooth) {
			if (!(closed && i === n - 1)) pts.push(p3);
			continue;
		}
		const prev = i > 0 ? pt(anchors[i - 1]) : closed ? pt(anchors[n - 1]) : p0;
		const next = i + 2 < n ? pt(anchors[i + 2]) : closed ? pt(anchors[(i + 2) % n]) : p3;
		const c1 = [p0[0] + (p3[0] - prev[0]) * 0.2, p0[1] + (p3[1] - prev[1]) * 0.2, p0[2] + (p3[2] - prev[2]) * 0.2];
		const c2 = [p3[0] - (next[0] - p0[0]) * 0.2, p3[1] - (next[1] - p0[1]) * 0.2, p3[2] - (next[2] - p0[2]) * 0.2];
		for (let k = 1; k <= steps; k += 1) {
			if (closed && i === n - 1 && k === steps) continue;
			const t = k / steps;
			const it = 1 - t;
			pts.push([
				it * it * it * p0[0] + 3 * it * it * t * c1[0] + 3 * it * t * t * c2[0] + t * t * t * p3[0],
				it * it * it * p0[1] + 3 * it * it * t * c1[1] + 3 * it * t * t * c2[1] + t * t * t * p3[1],
				it * it * it * p0[2] + 3 * it * it * t * c1[2] + 3 * it * t * t * c2[2] + t * t * t * p3[2],
			]);
		}
	}
	return pts;
}

// ---------------------------------------------------------------------------
// 2D Predicates & Validation

function segmentsIntersect(a, b, c, d) {
	const o1 = orient(a, b, c);
	const o2 = orient(a, b, d);
	const o3 = orient(c, d, a);
	const o4 = orient(c, d, b);
	if (((o1 > EPS && o2 < -EPS) || (o1 < -EPS && o2 > EPS)) && ((o3 > EPS && o4 < -EPS) || (o3 < -EPS && o4 > EPS))) return true;
	const on = (p, q, r) =>
		Math.min(p[0], q[0]) - EPS <= r[0] && r[0] <= Math.max(p[0], q[0]) + EPS &&
		Math.min(p[1], q[1]) - EPS <= r[1] && r[1] <= Math.max(p[1], q[1]) + EPS;
	if (Math.abs(o1) <= EPS && on(a, b, c)) return true;
	if (Math.abs(o2) <= EPS && on(a, b, d)) return true;
	if (Math.abs(o3) <= EPS && on(c, d, a)) return true;
	if (Math.abs(o4) <= EPS && on(c, d, b)) return true;
	return false;
}

export function intersectionPoint(points, [i, j]) {
	const a = points[i];
	const b = points[(i + 1) % points.length];
	const c = points[j];
	const d = points[(j + 1) % points.length];
	const den = (a[0] - b[0]) * (c[1] - d[1]) - (a[1] - b[1]) * (c[0] - d[0]);
	if (Math.abs(den) < 1e-15) return [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
	const t = ((a[0] - c[0]) * (c[1] - d[1]) - (a[1] - c[1]) * (c[0] - d[0])) / den;
	return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
}

export function ringCrossing(points, closed = true) {
	const n = points.length;
	const segs = closed ? n : n - 1;
	for (let i = 0; i < segs; i += 1) {
		const a = points[i];
		const b = points[(i + 1) % n];
		for (let j = i + 2; j < segs; j += 1) {
			if (closed && i === 0 && j === n - 1) continue;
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
		if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
	}
	return inside;
}

export function pointSegmentDistance(p, a, b) {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const len = dx * dx + dy * dy;
	const t = Math.max(0, Math.min(1, len > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len : 0));
	return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
}

/** Smallest distance from a point to the edges of a closed ring. */
export function ringDistance(p, ring) {
	let best = Infinity;
	for (let i = 0; i < ring.length; i += 1) best = Math.min(best, pointSegmentDistance(p, ring[i], ring[(i + 1) % ring.length]));
	return best;
}

/**
 * An inward offset is only real if every offset vertex stays inside the source ring
 * AND keeps its promised distance from it. A large offset can invert a narrow ring
 * through its centre yet still land inside, so the distance test is the honest one.
 */
export function offsetStaysInside(outer, off, w) {
	return off.every((p) => pointInRing(p, outer) && ringDistance(p, outer) >= w * 0.9);
}

export function loopDistance(r1, r2) {
	let best = Infinity;
	let at = r1[0] || [0, 0];
	for (const p of r1) {
		for (let i = 0; i < r2.length; i += 1) {
			const d = pointSegmentDistance(p, r2[i], r2[(i + 1) % r2.length]);
			if (d < best) {
				best = d;
				at = p;
			}
		}
	}
	for (const p of r2) {
		for (let i = 0; i < r1.length; i += 1) {
			const d = pointSegmentDistance(p, r1[i], r1[(i + 1) % r1.length]);
			if (d < best) {
				best = d;
				at = p;
			}
		}
	}
	return { dist: best, at };
}

function controlIssues(anchors, loopKey, closed = true) {
	const issues = [];
	const n = anchors.length;
	for (const a of anchors) {
		if (!Number.isFinite(a.u) || !Number.isFinite(a.v) || Math.abs(a.u) > LIMITS.maxCoord || Math.abs(a.v) > LIMITS.maxCoord) {
			issues.push({ code: 'out-of-range', keys: [a.key], loop: loopKey, at: [a.u, a.v] });
		}
	}
	const segs = closed ? n : n - 1;
	for (let i = 0; i < segs; i += 1) {
		const a = anchors[i];
		const b = anchors[(i + 1) % n];
		if (Math.hypot(b.u - a.u, b.v - a.v) < LIMITS.minEdge) {
			issues.push({ code: 'edge-too-short', keys: [a.key, b.key], loop: loopKey, at: [(a.u + b.u) / 2, (a.v + b.v) / 2] });
		}
	}
	return issues;
}

export function validateDrawing(outline, holes = []) {
	if (outline.length < LIMITS.minAnchors) return [{ code: 'too-few-anchors', keys: outline.map((a) => a.key), loop: 0 }];
	const control = outline.length + holes.reduce((s, h) => s + h.outline.length, 0);
	if (control > LIMITS.maxControlVertices) return [{ code: 'too-many-vertices', keys: [], loop: 0 }];
	if (holes.length > LIMITS.maxHoles) return [{ code: 'too-many-holes', keys: [], loop: 0 }];
	let issues = controlIssues(outline, 0, true);
	if (issues.length) return issues;
	const ring = ringOf(outline);
	const cross = ringCrossing(ring.points, true);
	if (cross) return [{ code: 'self-intersecting', keys: [ring.keys[cross[0]], ring.keys[cross[1]]], loop: 0, at: intersectionPoint(ring.points, cross) }];
	if (Math.abs(signedArea(ring.points)) < 1e-10) return [{ code: 'zero-area', keys: outline.map((a) => a.key), loop: 0 }];
	const outerCCW = ccw(ring.points);
	const holeRings = [];
	for (const hole of holes) {
		if (hole.outline.length < 3) return [{ code: 'too-few-hole-anchors', keys: [hole.key], loop: hole.key }];
		issues = controlIssues(hole.outline, hole.key, true);
		if (issues.length) return issues;
		const hrObj = ringOf(hole.outline);
		const hr = hrObj.points;
		const hc = ringCrossing(hr, true);
		if (hc) return [{ code: 'self-intersecting', keys: [hrObj.keys[hc[0]], hrObj.keys[hc[1]]], loop: hole.key, at: intersectionPoint(hr, hc) }];
		for (let i = 0; i < hr.length; i += 1) {
			if (!pointInRing(hr[i], outerCCW)) return [{ code: 'hole-outside', keys: [hrObj.keys[i]], loop: hole.key, at: hr[i] }];
		}
		holeRings.push({ hole, ring: hr });
	}
	for (let i = 0; i < holeRings.length; i += 1) {
		const h = holeRings[i];
		const outerGap = loopDistance(h.ring, outerCCW);
		if (outerGap.dist < LIMITS.holeSeparation) return [{ code: 'hole-touching', keys: [h.hole.key], loop: h.hole.key, gap: outerGap.dist, at: outerGap.at }];
		for (let j = 0; j < i; j += 1) {
			const o = holeRings[j];
			if (pointInRing(h.ring[0], o.ring) || pointInRing(o.ring[0], h.ring)) {
				return [{ code: 'hole-nesting', keys: [o.hole.key, h.hole.key], loop: h.hole.key, at: h.ring[0] }];
			}
			const gap = loopDistance(h.ring, o.ring);
			if (gap.dist < LIMITS.holeSeparation) return [{ code: 'hole-touching', keys: [o.hole.key, h.hole.key], loop: h.hole.key, gap: gap.dist, at: gap.at }];
		}
	}
	return [];
}

export function canonicalize(anchors) {
	const ring = ringOf(anchors).points;
	if (signedArea(ring) >= 0) return anchors;
	return [...anchors].reverse().map((a) => ({
		...a,
		hIn: a.hOut ? [...a.hOut] : null,
		hOut: a.hIn ? [...a.hIn] : null,
	}));
}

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

// ---------------------------------------------------------------------------
// Triangulation (ear clipping with hole bridges & collinear tolerance)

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
		for (const other of holes) for (let i = 0; i < other.length; i += 1) blockers.push([other[i], other[(i + 1) % other.length]]);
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
	return !((d1 < -1e-14 || d2 < -1e-14 || d3 < -1e-14) && (d1 > 1e-14 || d2 > 1e-14 || d3 > 1e-14));
}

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
				if (w === a || w === b || w === c || w.p === a.p || w.p === b.p || w.p === c.p) continue;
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
			for (let i = 1; i < v.length - 1; i += 1) tris.push(v[0].i, v[i].i, v[i + 1].i);
			return tris;
		}
	}
	if (v.length === 3) tris.push(v[0].i, v[1].i, v[2].i);
	return tris;
}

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

// ---------------------------------------------------------------------------
// Offset & Mesh Builders

/**
 * Offset a CCW ring by d (negative = inward). Miters are bounded so sharp corners
 * never explode to infinity. Returns { points, normals }.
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
		const c = Math.max(0.35, m[0] * n2[0] + m[1] * n2[1]);
		out.push([points[i][0] + (m[0] * d) / c, points[i][1] + (m[1] * d) / c]);
		normals.push(m);
	}
	return { points: out, normals };
}

function meshBuilder() {
	return { positions: [], normals: [], indices: [] };
}

function pushVertex(m, p, n) {
	m.positions.push(p[0], p[1], p[2]);
	m.normals.push(n[0], n[1], n[2]);
	return m.positions.length / 3 - 1;
}

function finishMesh(m, scale = [1, 1, 1]) {
	const [sx, sy, sz] = scale;
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < m.positions.length; i += 3) {
		m.positions[i] *= sx;
		m.positions[i + 1] *= sy;
		m.positions[i + 2] *= sz;
		const nx = m.normals[i] / sx;
		const ny = m.normals[i + 1] / sy;
		const nz = m.normals[i + 2] / sz;
		const l = Math.hypot(nx, ny, nz) || 1;
		m.normals[i] = nx / l;
		m.normals[i + 1] = ny / l;
		m.normals[i + 2] = nz / l;
		for (let k = 0; k < 3; k += 1) {
			min[k] = Math.min(min[k], m.positions[i + k]);
			max[k] = Math.max(max[k], m.positions[i + k]);
		}
	}
	if (!Number.isFinite(min[0])) return { positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(), bounds: { min: [0, 0, 0], max: [0, 0, 0] } };
	return {
		positions: new Float32Array(m.positions),
		normals: new Float32Array(m.normals),
		indices: new Uint32Array(m.indices),
		bounds: { min, max },
	};
}

function wall(m, ring, smooth, y0, y1, flip) {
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
		const na = endN(i, true);
		const nb = endN(i, false);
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

function band(m, ring, r, style, yWall, top) {
	const rings = [];
	for (let k = 0; k <= BAND_STEPS; k += 1) {
		const a = (k / BAND_STEPS) * (Math.PI / 2);
		const t = k / BAND_STEPS;
		const inset = style === 'chamfer' ? r * t : r * (1 - Math.cos(a));
		const rise = style === 'chamfer' ? r * t : r * Math.sin(a);
		const off = offsetRing(ring, -inset);
		const ny = style === 'chamfer' ? Math.SQRT1_2 : Math.sin(a);
		const nh = style === 'chamfer' ? Math.SQRT1_2 : Math.cos(a);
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

export function patternRings(ring, pattern) {
	if (!pattern || pattern.count <= 1) return [ring];
	const out = [];
	for (let i = 0; i < pattern.count; i += 1) out.push(ring.map((p) => [p[0] + pattern.step[0] * i, p[1] + pattern.step[1] * i]));
	return out;
}

// ---------------------------------------------------------------------------
// Extruded body evaluation & validation (supports Inset, Features, Shell, Bevel)

export function validatePushOps(spec) {
	const outerObj = ringOf(spec.outline);
	const outerPts = ccw(outerObj.points);
	const H = spec.extent;
	if (H < LIMITS.minExtent) return [{ code: 'extent-too-small', keys: [] }];
	const innerLoops = [];
	for (const h of spec.holes || []) for (const r of patternRings(ringOf(h.outline).points, h.pattern)) innerLoops.push({ ring: r, kind: 'hole' });
	for (const f of spec.recesses || []) {
		if (f.depth >= H - LIMITS.minEdge) return [{ code: 'recess-too-deep', keys: [f.id], limit: Math.max(0, H - LIMITS.minEdge) }];
		for (const r of patternRings(ringOf(f.outline).points, f.pattern)) innerLoops.push({ ring: r, kind: 'recess' });
	}
	// Validate Insets
	for (const ins of spec.insets || []) {
		if (ins.amount <= 0) continue;
		const off = offsetRing(outerPts, -ins.amount).points;
		const cross = ringCrossing(off, true);
		if (cross || signedArea(off) <= 0) {
			return [{ code: 'inset-too-large', opId: ins.id, at: cross ? intersectionPoint(off, cross) : off[0] }];
		}
		if (ins.depth < 0 && -ins.depth >= H - LIMITS.minEdge) {
			return [{ code: 'recess-too-deep', opId: ins.id, limit: Math.max(0, H - LIMITS.minEdge) }];
		}
		innerLoops.push({ ring: off, kind: 'inset' });
	}
	// Validate Universal Shell on Pushed Body
	if (spec.shell) {
		if (shellOpening(spec.shell) === 'bottom' && (spec.holes?.length || spec.insets?.length || spec.recesses?.length)) {
			return [{ code: 'shell-bottom-features' }];
		}
		const { wall: w, floor } = spec.shell;
		if (!(w > 0)) return [{ code: 'shell-wall-too-thin', opId: spec.shell.id }];
		if (!(floor > 0)) return [{ code: 'shell-floor-too-thin', opId: spec.shell.id }];
		if (floor >= H - LIMITS.minEdge) {
			return [{ code: 'shell-floor-too-thick', opId: spec.shell.id, limit: Math.max(0, H - LIMITS.minEdge), at: [0, 0] }];
		}
		const off = offsetRing(outerPts, -w).points;
		const cross = ringCrossing(off, true);
		if (cross || signedArea(off) <= 1e-8) {
			return [{ code: 'shell-wall-too-thick', opId: spec.shell.id, at: cross ? intersectionPoint(off, cross) : outerPts[0], why: 'outline' }];
		}
		if (!offsetStaysInside(outerPts, off, w)) {
			const bad = off.find((p) => !pointInRing(p, outerPts) || ringDistance(p, outerPts) < w * 0.9) || off[0];
			return [{ code: 'shell-wall-too-thick', opId: spec.shell.id, at: bad, why: 'outline' }];
		}
	}
	// Validate Bevel (Round / Chamfer) — report the TIGHTEST failing constraint honestly!
	const be = spec.bevel || {};
	const rt = Math.max(0, be.top || 0);
	const rb = Math.max(0, be.bottom || 0);
	const rMax = Math.max(rt, rb);
	if (rMax > 0) {
		// Check shell wall constraint first when shelled
		if (spec.shell && (shellOpening(spec.shell) === 'top' ? rt : rb) > spec.shell.wall - LIMITS.minEdge * 0.5) {
			return [{ code: 'bevel-too-large', why: 'wall', limit: Math.max(0, spec.shell.wall - LIMITS.minEdge), at: outerPts[0] }];
		}
		if (rt + rb > H - LIMITS.minEdge) {
			return [{ code: 'bevel-too-large', why: rt > 0 && rb > 0 ? 'both-thickness' : 'thickness', limit: Math.max(0, H - LIMITS.minEdge - (rt >= rb ? rb : rt)), at: outerPts[0] }];
		}
		const off = offsetRing(outerPts, -rMax).points;
		const cross = ringCrossing(off, true);
		if (cross || signedArea(off) <= 0) {
			return [{ code: 'bevel-too-large', why: 'outline', at: cross ? intersectionPoint(off, cross) : outerPts[0] }];
		}
		for (const item of innerLoops) {
			const h = item.ring;
			const outPt = h.find((p) => !pointInRing(p, off));
			if (outPt) return [{ code: 'bevel-too-large', why: 'hole', at: outPt }];
			const gap = loopDistance(h, off);
			if (gap.dist < LIMITS.holeSeparation) return [{ code: 'bevel-too-large', why: 'hole', at: gap.at }];
		}
	}
	return [];
}

export function shellOpening(shell) {
	return shell?.openFaces?.[0] === 'bottom' ? 'bottom' : 'top';
}

export function pushedMesh(spec) {
	const m = meshBuilder();
	const outer = ringOf(spec.outline);
	const holeRings = [];
	for (const h of spec.holes || []) for (const r of patternRings(ringOf(h.outline).points, h.pattern)) holeRings.push(cw(r));
	const pockets = [];
	for (const f of spec.recesses || []) for (const r of patternRings(ringOf(f.outline).points, f.pattern)) pockets.push({ ring: cw(r), depth: f.depth });
	const bosses = [];
	for (const b of spec.bosses || []) for (const r of patternRings(ringOf(b.outline).points, b.pattern)) bosses.push({ ring: ccw(r), height: b.height });
	const outerPts = ccw(outer.points);
	const smooth = signedArea(outer.points) < 0 ? [...outer.smooth].reverse() : outer.smooth;
	const H = spec.extent;
	// Insets on top face act as coplanar offset regions (with optional depth recess or outward pull!)
	for (const ins of spec.insets || []) {
		if (ins.amount <= 0) continue;
		const off = offsetRing(outerPts, -ins.amount).points;
		if (ins.depth < -1e-5) pockets.push({ ring: cw(off), depth: -ins.depth });
		else if (ins.depth > 1e-5) bosses.push({ ring: ccw(off), height: ins.depth });
		else {
			// Zero-depth inset: draw as subtle hairline pocket (0.25 mm) so the inset face reads visually
			pockets.push({ ring: cw(off), depth: 0.0004 });
		}
	}
	// Universal Shell on pushed body adds a full hollow cavity down to `floor`
	let bottomCavity = null;
	if (spec.shell) {
		const cavity = cw(offsetRing(outerPts, -spec.shell.wall).points);
		const depth = H - spec.shell.floor;
		if (shellOpening(spec.shell) === 'bottom') bottomCavity = { ring: cavity, depth };
		else pockets.push({ ring: cavity, depth });
	}
	const be = spec.bevel || {};
	const rt = Math.max(0, be.top || 0);
	const rb = Math.max(0, be.bottom || 0);
	wall(m, outerPts, smooth, rb, H - rt, 1);
	const topRing = rt > 0 ? band(m, outerPts, rt, be.style || 'round', H - rt, true) : outerPts;
	const botRing = rb > 0 ? band(m, outerPts, rb, be.style || 'round', rb, false) : outerPts;
	cap(m, topRing, [...holeRings, ...pockets.map((p) => p.ring)], H, true);
	cap(m, botRing, bottomCavity ? [...holeRings, bottomCavity.ring] : holeRings, 0, false);
	if (bottomCavity) {
		wall(m, bottomCavity.ring, null, 0, bottomCavity.depth, 1);
		cap(m, ccw(bottomCavity.ring), [], bottomCavity.depth, false);
	}
	for (const h of holeRings) wall(m, h, null, 0, H, 1);
	for (const p of pockets) {
		const y0 = H - p.depth;
		wall(m, p.ring, null, y0, H, 1);
		cap(m, ccw(p.ring), [], y0, true);
	}
	for (const b of bosses) {
		wall(m, b.ring, null, H, H + b.height, 1);
		cap(m, b.ring, [], H + b.height, true);
	}
	return finishMesh(m, spec.scale || [1, 1, 1]);
}

export function flatMesh(outline, holes = []) {
	const m = meshBuilder();
	const outer = ccw(ringOf(outline).points);
	const hr = holes.map((h) => cw(ringOf(h.outline).points));
	cap(m, outer, hr, 0.0006, true);
	cap(m, outer, hr, 0, false);
	return finishMesh(m, [1, 1, 1]);
}

// ---------------------------------------------------------------------------
// Revolved body evaluation & validation (Solid / Open + Universal Shell + Universal Bevel)

function thinSamples(points, minStep = LIMITS.minEdge * 1.4) {
	const out = [];
	for (const p of points) {
		const q = out[out.length - 1];
		if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) >= minStep) out.push(p);
	}
	const lastP = points[points.length - 1];
	if (out.length > 1 && lastP && Math.hypot(out[out.length - 1][0] - lastP[0], out[out.length - 1][1] - lastP[1]) > 1e-9) {
		out[out.length - 1] = lastP;
	}
	return out;
}

/**
 * Evaluate a revolved silhouette with optional universal Shell and Bevel operations.
 * Accepts silhouettes drawn in ANY vertical direction (bottom-up or top-down).
 * Validates in domain terms first so derived offset walls never leak synthetic anchor errors.
 */
export function evaluateTurn(anchors, { closed = false, shell = null, bevel = null } = {}) {
	const issues = [];
	const across = anchors.filter((a) => a.u < -1e-9);
	if (across.length) {
		issues.push({ code: 'crosses-centre-line', keys: across.map((a) => a.key), at: [across[0].u, across[0].v] });
		return { meridian: [], closure: [], inner: [], issues };
	}
	const minPts = closed ? 3 : 2;
	if (anchors.length < minPts) return { meridian: [], closure: [], inner: [], issues: [{ code: 'too-few-anchors', keys: anchors.map((a) => a.key) }] };
	const ctrlErrs = controlIssues(anchors, 0, closed);
	if (ctrlErrs.length) return { meridian: [], closure: [], inner: [], issues: ctrlErrs };

	if (closed) {
		const ring = ringOf(anchors);
		const cross = ringCrossing(ring.points, true);
		if (cross) return { meridian: [], closure: [], inner: [], issues: [{ code: 'self-intersecting', keys: [ring.keys[cross[0]], ring.keys[cross[1]]], at: intersectionPoint(ring.points, cross) }] };
		return { meridian: ring.points, smooth: ring.smooth, closure: [], inner: [], issues: [] };
	}

	// Open silhouette: normalize direction bottom → top without mutating user anchors
	let sil = anchors;
	if (sil[0].v > sil[sil.length - 1].v) {
		sil = [...sil].reverse().map((a) => ({ ...a, hIn: a.hOut ? [...a.hOut] : null, hOut: a.hIn ? [...a.hIn] : null }));
	}
	const sampled = pathOf(sil);
	const rawPts = thinSamples(sampled.points, 0.0012);
	const silCross = ringCrossing(rawPts, false);
	if (silCross) {
		return { meridian: [], closure: [], inner: [], issues: [{ code: 'self-intersecting', keys: [], at: intersectionPoint(rawPts, silCross) }] };
	}
	const first = rawPts[0];
	const last = rawPts[rawPts.length - 1];
	const height = last[1] - first[1];
	if (height < LIMITS.minExtent) return { meridian: [], closure: [], inner: [], issues: [{ code: 'extent-too-small', keys: [] }] };

	const closure = [];
	if (first[0] > 1e-9) closure.push([[0, first[1]], [first[0], first[1]]]);

	// Universal Shell on Revolved Body (replaces old Turn-only Vessel silo!)
	if (shell) {
		const w = shell.wall;
		const floor = shell.floor;
		if (!(w > 0)) return { meridian: [], closure, inner: [], issues: [{ code: 'shell-wall-too-thin', opId: shell.id }] };
		if (!(floor > 0)) return { meridian: [], closure, inner: [], issues: [{ code: 'shell-floor-too-thin', opId: shell.id }] };
		if (floor >= height - LIMITS.minEdge) {
			return { meridian: [], closure, inner: [], issues: [{ code: 'shell-floor-too-thick', opId: shell.id, limit: Math.max(0, height - LIMITS.minEdge), at: [first[0] * 0.5, first[1] + floor] }] };
		}
		// Compute inward offset along silhouette normals
		const off = [];
		for (let i = 0; i < rawPts.length; i += 1) {
			const p = rawPts[Math.max(0, i - 1)];
			const q = rawPts[Math.min(rawPts.length - 1, i + 1)];
			const du = q[0] - p[0];
			const dv = q[1] - p[1];
			const l = Math.hypot(du, dv) || 1;
			// Outward normal of upward silhouette is (+dv/l, -du/l); inward is (-dv/l, +du/l)
			off.push([rawPts[i][0] - (w * dv) / l, rawPts[i][1] + (w * du) / l]);
		}
		const yFloor = first[1] + floor;
		// Clip offset chain at floor elevation yFloor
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
		const rimTop = [last[0] - w, last[1]];
		const innerChain = [rimTop, ...inner.slice(1)];
		// Domain-level checks with exact failure locus!
		const crossedAxis = innerChain.find((p) => p[0] <= 0.0005);
		if (crossedAxis) {
			const pinch = rawPts.reduce((best, p) => (p[1] >= yFloor && p[0] < best[0] ? p : best), rawPts[rawPts.length - 1]);
			issues.push({ code: 'shell-wall-too-thick', opId: shell.id, why: 'axis', at: [Math.max(0, crossedAxis[0]), crossedAxis[1]], neckRadius: pinch[0] });
			return { meridian: [], closure, inner: [...innerChain, [0, yFloor]], issues };
		}
		const innerCross = ringCrossing(innerChain, false);
		if (innerCross) {
			issues.push({ code: 'shell-wall-too-thick', opId: shell.id, why: 'fold', at: intersectionPoint(innerChain, innerCross) });
			return { meridian: [], closure, inner: [...innerChain, [0, yFloor]], issues };
		}
		if (innerChain.length < 2) {
			issues.push({ code: 'shell-floor-too-thick', opId: shell.id, at: [last[0] * 0.5, yFloor] });
			return { meridian: [], closure, inner: [...innerChain, [0, yFloor]], issues };
		}

		// Optional Universal Bevel on shelled lip rim!
		let outerUse = [...rawPts];
		let innerUse = [...innerChain];
		let lipArc = [];
		const br = bevel?.radius || 0;
		if (br > 0) {
			if (br > w * 0.48) {
				return { meridian: [], closure, inner: [...innerChain, [0, yFloor]], issues: [{ code: 'bevel-too-large', why: 'wall', limit: Math.max(0, w * 0.45), at: last }] };
			}
			if (br > height * 0.4) {
				return { meridian: [], closure, inner: [...innerChain, [0, yFloor]], issues: [{ code: 'bevel-too-large', why: 'thickness', limit: Math.max(0, height * 0.35), at: last }] };
			}
			// Round both outer and inner top rim edges cleanly
			const outerTop = outerUse[outerUse.length - 1];
			const innerTop = innerUse[0];
			outerUse[outerUse.length - 1] = [outerTop[0], outerTop[1] - br];
			innerUse[0] = [innerTop[0], innerTop[1] - br];
			const steps = bevel.style === 'chamfer' ? 1 : 5;
			for (let k = 1; k <= steps; k += 1) {
				const a = (k / steps) * (Math.PI / 2);
				const dx = bevel.style === 'chamfer' ? br * (k / steps) : br * (1 - Math.cos(a));
				const dy = bevel.style === 'chamfer' ? br * (k / steps) : br * Math.sin(a);
				lipArc.push([outerTop[0] - dx, outerTop[1] - br + dy]);
			}
			for (let k = 0; k < steps; k += 1) {
				const a = (k / steps) * (Math.PI / 2);
				const dx = bevel.style === 'chamfer' ? br * (1 - k / steps) : br * Math.sin(a);
				const dy = bevel.style === 'chamfer' ? br * (1 - k / steps) : br * Math.cos(a);
				lipArc.push([innerTop[0] + dx, innerTop[1] - br + dy]);
			}
		}

		const mer = [];
		if (first[0] > 1e-9) mer.push([0, first[1]]);
		mer.push(...outerUse, ...lipArc, ...innerUse, [0, yFloor]);
		const cleanMer = thinSamples(mer, 0.0004);
		return { meridian: cleanMer, smooth: cleanMer.map(() => false), closure, inner: [...innerChain, [0, yFloor]], issues: [] };
	}

	// Solid Turn (no Shell) + optional Bevel on top rim!
	if (last[0] > 1e-9) closure.push([[last[0], last[1]], [0, last[1]]]);
	let outerUse = [...rawPts];
	let rimArc = [];
	const br = bevel?.radius || 0;
	if (br > 0) {
		if (br > last[0] - LIMITS.minEdge) {
			return { meridian: [], closure, inner: [], issues: [{ code: 'bevel-too-large', why: 'outline', limit: Math.max(0, last[0] - LIMITS.minEdge), at: last }] };
		}
		if (br > height - LIMITS.minEdge) {
			return { meridian: [], closure, inner: [], issues: [{ code: 'bevel-too-large', why: 'thickness', limit: Math.max(0, height - LIMITS.minEdge), at: last }] };
		}
		outerUse[outerUse.length - 1] = [last[0], last[1] - br];
		const steps = bevel.style === 'chamfer' ? 1 : 6;
		for (let k = 1; k <= steps; k += 1) {
			const a = (k / steps) * (Math.PI / 2);
			const dx = bevel.style === 'chamfer' ? br * (k / steps) : br * (1 - Math.cos(a));
			const dy = bevel.style === 'chamfer' ? br * (k / steps) : br * Math.sin(a);
			rimArc.push([last[0] - dx, last[1] - br + dy]);
		}
	}
	const mer = [];
	if (first[0] > 1e-9) mer.push([0, first[1]]);
	mer.push(...outerUse, ...rimArc);
	if (last[0] > 1e-9) mer.push([0, last[1]]);
	return { meridian: mer, smooth: mer.map(() => false), closure, inner: [], issues: [] };
}

export function turnedMesh(meridianPts, scale = [1, 1, 1]) {
	if (!meridianPts || meridianPts.length < 3) return null;
	const pts = signedArea(meridianPts) < 0 ? [...meridianPts].reverse() : meridianPts;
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
	const endN = (i, atStart) => {
		const own = segs[i];
		const other = segs[atStart ? (i - 1 + n) % n : (i + 1) % n];
		if (!other) return own;
		const dot = own[0] * other[0] + own[1] * other[1];
		if (dot > CREASE) {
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
		const na = endN(i, true);
		const nb = endN(i, false);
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
	return finishMesh(m, scale);
}

// ---------------------------------------------------------------------------
// Raycasting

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
const mulPoint = (m, p) => [
	m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
	m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
	m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
];
const mulDir = (m, p) => [
	m[0] * p[0] + m[4] * p[1] + m[8] * p[2],
	m[1] * p[0] + m[5] * p[1] + m[9] * p[2],
	m[2] * p[0] + m[6] * p[1] + m[10] * p[2],
];

// Object Studio specimen · source, evaluation and operations (Quiet Stage revision).
//
// A part owns a DRAWING (keyed loops on its own sheet) and, separately, a VOLUME
// OPERATION (none, Push, Turn). Features (recess, boss) and through cuts belong to
// the pushed part; a through cut is a hole loop, so it stays through when the
// part changes thickness. Parameters, single-driver affine bindings and linear
// repeats mirror the landed parametric source. Operations are pure: each returns
// { ok, obj, label } or a refusal { ok:false, code, message } or a held attempt
// { ok:false, held:true, part, issues }. Nothing here writes project data.

import * as G from './geometry.js';
import * as M from './math.js';

export const FINISHES = [
	{ id: 'oak', name: 'Oiled oak', color: [0.71, 0.53, 0.34], rough: 0.62, metal: 0 },
	{ id: 'walnut', name: 'Walnut', color: [0.39, 0.26, 0.18], rough: 0.5, metal: 0 },
	{ id: 'ivory', name: 'Ivory lacquer', color: [0.9, 0.87, 0.8], rough: 0.32, metal: 0 },
	{ id: 'sage', name: 'Sage paint', color: [0.58, 0.65, 0.52], rough: 0.7, metal: 0 },
	{ id: 'clay', name: 'Terracotta', color: [0.7, 0.41, 0.28], rough: 0.8, metal: 0 },
	{ id: 'brass', name: 'Brushed brass', color: [0.78, 0.6, 0.35], rough: 0.36, metal: 1 },
	{ id: 'graphite', name: 'Graphite steel', color: [0.24, 0.27, 0.26], rough: 0.42, metal: 0.7 },
];
export const finishById = (id) => FINISHES.find((f) => f.id === id) || FINISHES[0];
export const LIMITS = { parts: 128, params: 16, bindings: 128, repeats: 16, repeatCount: 128, minSpacing: 0.001 };

let sequence = 0x5a0;
export function freshId(kind) {
	sequence += 13 + Math.floor(Math.random() * 7);
	return `${kind}-${sequence.toString(36)}`;
}
export const clone = (x) => structuredClone(x);
export const A = (key, u, v, smooth = false) => ({ key, u, v, smooth });

// ---------------------------------------------------------------------------
// Units: lengths are metres; under one metre they read in millimetres.

export function fmtLen(x) {
	if (!Number.isFinite(x)) return '—';
	const a = Math.abs(x);
	if (a < 1) {
		const mm = Math.round(x * 10000) / 10;
		return `${Number.isInteger(mm) ? mm : mm.toFixed(1)} mm`;
	}
	return `${x.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} m`;
}

/** Parse "24", "24 mm", "0.6 m", "1.2m"; a bare number uses `unit`. */
export function parseLen(text, unit = 'mm') {
	const m = String(text).trim().match(/^(-?\d*\.?\d+)\s*(mm|cm|m)?$/i);
	if (!m) return null;
	const v = parseFloat(m[1]);
	const u = (m[2] || unit).toLowerCase();
	return u === 'mm' ? v / 1000 : u === 'cm' ? v / 100 : v;
}
export const unitOf = (x) => (Math.abs(x) < 1 ? 'mm' : 'm');

// ---------------------------------------------------------------------------
// Shapes

export function rectLoop(key0, u0, v0, u1, v1) {
	const [a, b] = [Math.min(u0, u1), Math.max(u0, u1)];
	const [c, d] = [Math.min(v0, v1), Math.max(v0, v1)];
	return [A(key0, a, c), A(key0 + 1, b, c), A(key0 + 2, b, d), A(key0 + 3, a, d)];
}
/** A circle is four smooth anchors on the square that encloses it. */
export function circleLoop(key0, cu, cv, r) {
	return [A(key0, cu - r, cv - r, true), A(key0 + 1, cu + r, cv - r, true), A(key0 + 2, cu + r, cv + r, true), A(key0 + 3, cu - r, cv + r, true)];
}
/** A slot of overall length len and width w: smooth corners give round ends. */
export function slotLoop(key0, cu, cv, len, w) {
	const h = w / 2;
	const e = Math.max(len / 2, 2 * h + 0.002);
	const s = e - 2 * h;
	return [A(key0, cu - e, cv - h, true), A(key0 + 1, cu - s, cv - h), A(key0 + 2, cu + s, cv - h), A(key0 + 3, cu + e, cv - h, true), A(key0 + 4, cu + e, cv + h, true), A(key0 + 5, cu + s, cv + h), A(key0 + 6, cu - s, cv + h), A(key0 + 7, cu - e, cv + h, true)];
}

// ---------------------------------------------------------------------------
// Documents

export function emptyObject(name = 'Untitled object') {
	return { id: freshId('obj'), name, parts: [], params: [], bindings: [], repeats: [], links: [] };
}

export function freshDocument() {
	const o = emptyObject('Untitled object');
	return { project: 'Garden room', objects: { [o.id]: o }, world: [], library: [], activeObject: o.id };
}

// ---------------------------------------------------------------------------
// Parts

export const partOf = (obj, id) => obj.parts.find((p) => p.id === id);
export const repeatOf = (obj, id) => obj.repeats.find((r) => r.id === id);
export const outlineOf = (part) => part.drawing.loops[0];
export const holesOf = (part) => part.drawing.loops.slice(1);

function nextKeyOf(drawing) {
	let k = drawing.nextKey || 1;
	for (const l of drawing.loops) {
		k = Math.max(k, (l.key || 0) + 1);
		for (const a of l.anchors) k = Math.max(k, a.key + 1);
	}
	return k;
}

export function newPart(name, { pos = [0, 0, 0], rot = [0, 0, 0], loops, up = false, host = null, finish = 'oak' }) {
	const drawing = { loops: loops.map((l, i) => ({ key: l.key ?? 100 + i, closed: l.closed !== false, anchors: l.anchors })), up };
	drawing.nextKey = nextKeyOf(drawing);
	return { id: freshId('part'), name, finish, pos, rot, link: null, host, drawing, op: { kind: 'none' } };
}

/** The part as evaluated: bound ports applied (region-preserving for sizes). */
export function effectivePart(obj, part, values = paramValues(obj)) {
	let p = part;
	for (const b of obj.bindings) {
		if (b.target.scope !== 'part' || b.target.id !== part.id) continue;
		const v = exprValue(b.expr, values);
		p = applyPort(p, b.target.port, v, 'max');
	}
	return p;
}

/** Bounds of the drawing in its sheet (all loops, smooth curves sampled). */
export function drawingBounds(part) {
	const rings = part.drawing.loops.map((l) => (l.closed ? G.ringOf(l.anchors).points : G.pathOf(l.anchors).points));
	return G.ringBounds(rings.length ? rings : [[[0, 0]]]);
}

/** Port values read from a part (sizes are measured from its evaluated source). */
export function portValue(part, port) {
	if (port === 'x' || port === 'y' || port === 'z') return part.pos['xyz'.indexOf(port)];
	const b = drawingBounds(part);
	if (part.op.kind === 'turn') {
		const r = Math.max(b.u1, 0);
		if (port === 'height') return b.v1 - b.v0;
		return 2 * r;
	}
	if (port === 'width') return b.u1 - b.u0;
	if (port === 'depth') return b.v1 - b.v0;
	if (port === 'height') return part.op.kind === 'push' ? part.op.extent : 0;
	return 0;
}

/** Region-preserving stretch: anchors (and whole loops) on one side move. */
function stretchLoops(loops, axis, mid, delta, side) {
	const k = axis === 'u' ? 'u' : 'v';
	const moves = (c) => (side === 'max' ? c > mid + 1e-9 : c < mid - 1e-9);
	return loops.map((l, i) => {
		if (i > 0 && l.closed) {
			const c = l.anchors.reduce((s, a) => s + a[k], 0) / l.anchors.length;
			if (!moves(c)) return l;
			return { ...l, anchors: l.anchors.map((a) => ({ ...a, [k]: a[k] + delta })) };
		}
		return { ...l, anchors: l.anchors.map((a) => (moves(a[k]) ? { ...a, [k]: a[k] + delta } : a)) };
	});
}

function stretchFeatures(op, axis, mid, delta, side) {
	if (op.kind !== 'push' || !op.features.length) return op;
	const k = axis === 'u' ? 'u' : 'v';
	return {
		...op,
		features: op.features.map((f) => {
			const c = f.loop.anchors.reduce((s, a) => s + a[k], 0) / f.loop.anchors.length;
			const moves = side === 'max' ? c > mid : c < mid;
			return moves ? { ...f, loop: { ...f.loop, anchors: f.loop.anchors.map((a) => ({ ...a, [k]: a[k] + delta })) } } : f;
		}),
	};
}

/** Set one port on a part (pure). side picks which face moves for a stretch. */
export function applyPort(part, port, value, side = 'max') {
	const p = { ...part };
	if (port === 'x' || port === 'y' || port === 'z') {
		p.pos = [...part.pos];
		p.pos['xyz'.indexOf(port)] = value;
		return p;
	}
	if (port === 'height' && part.op.kind === 'push') {
		p.op = { ...part.op, extent: value };
		return p;
	}
	const b = drawingBounds(part);
	if (part.op.kind === 'turn') {
		if (port === 'height') {
			const mid = (b.v0 + b.v1) / 2;
			const d = value - (b.v1 - b.v0);
			p.drawing = { ...part.drawing, loops: stretchLoops(part.drawing.loops, 'v', mid, side === 'max' ? d : -d, side) };
			return p;
		}
		const r = Math.max(b.u1, 1e-6);
		const s = value / 2 / r;
		p.drawing = { ...part.drawing, loops: part.drawing.loops.map((l) => ({ ...l, anchors: l.anchors.map((a) => ({ ...a, u: a.u * s })) })) };
		return p;
	}
	const axis = port === 'width' ? 'u' : 'v';
	const lo = axis === 'u' ? b.u0 : b.v0;
	const hi = axis === 'u' ? b.u1 : b.v1;
	const mid = (lo + hi) / 2;
	const d = value - (hi - lo);
	const delta = side === 'max' ? d : -d;
	p.drawing = { ...part.drawing, loops: stretchLoops(part.drawing.loops, axis, mid, delta, side) };
	p.op = stretchFeatures(part.op, axis, mid, delta, side);
	return p;
}

/** Scale: everything grows together about the drawing's base (features too). */
export function scalePart(part, s) {
	const b = drawingBounds(part);
	const cu = part.op.kind === 'turn' ? 0 : (b.u0 + b.u1) / 2;
	const cv = part.op.kind === 'turn' ? b.v0 : (b.v0 + b.v1) / 2;
	const sc = (a) => ({ ...a, u: cu + (a.u - cu) * s, v: cv + (a.v - cv) * s });
	const p = { ...part, drawing: { ...part.drawing, loops: part.drawing.loops.map((l) => ({ ...l, anchors: l.anchors.map(sc), ...(l.pattern ? { pattern: { ...l.pattern, step: l.pattern.step.map((x) => x * s) } } : {}) })) } };
	if (part.op.kind === 'push') {
		const e = part.op.edge;
		p.op = { ...part.op, extent: part.op.extent * s, edge: { ...e, top: e.top * s, bottom: e.bottom * s }, features: part.op.features.map((f) => ({ ...f, loop: { ...f.loop, anchors: f.loop.anchors.map(sc) }, ...(f.depth ? { depth: f.depth * s } : {}), ...(f.height ? { height: f.height * s } : {}) })) };
	} else if (part.op.kind === 'turn') p.op = { ...part.op, wall: part.op.wall * s, floor: part.op.floor * s };
	return p;
}

// ---------------------------------------------------------------------------
// Validation (what the evaluator would admit) · issues are held, never fixed.

export function validatePart(part) {
	const loops = part.drawing.loops;
	if (!loops.length) return [{ code: 'too-few-anchors', keys: [] }];
	const outline = loops[0];
	if (part.op.kind === 'turn') {
		const t = G.turnMeridian(outline.anchors, part.op);
		const issues = [...t.issues];
		if (!issues.length && t.meridian.length) issues.push(...G.validateMeridian(t.meridian).filter((i) => i.code !== 'clockwise'));
		return issues;
	}
	if (!outline.closed) return [{ code: 'open-outline', keys: [] }];
	const holes = [];
	for (const h of loops.slice(1)) {
		const rings = G.patternRings(h.anchors.map((a) => [a.u, a.v]), h.pattern);
		rings.forEach((r, i) => holes.push({ key: i ? `${h.key}.${i}` : h.key, outline: i ? h.anchors.map((a, j) => ({ ...a, u: r[j][0], v: r[j][1] })) : h.anchors }));
	}
	const feats = part.op.kind === 'push' ? part.op.features : [];
	for (const f of feats) {
		const rings = G.patternRings(f.loop.anchors.map((a) => [a.u, a.v]), f.pattern);
		if (f.kind === 'recess') rings.forEach((r, i) => holes.push({ key: i ? `${f.id}.${i}` : f.id, outline: f.loop.anchors.map((a, j) => ({ ...a, u: r[j][0], v: r[j][1] })) }));
	}
	const issues = G.validateDrawing(outline.anchors, holes);
	if (issues.length) return issues;
	if (part.op.kind === 'push') {
		const op = part.op;
		if (op.extent < G.LIMITS.minExtent) return [{ code: 'extent-too-small', keys: [] }];
		for (const f of feats) {
			if (f.kind === 'recess' && f.depth >= op.extent - G.LIMITS.minEdge) return [{ code: 'recess-too-deep', keys: [f.id] }];
		}
		const e = G.validateEdge(pushSpec(part));
		if (e.length) return e;
	}
	return [];
}

export const ISSUE_WORDS = {
	'too-few-anchors': 'needs at least three anchors',
	'edge-too-short': 'two anchors sit closer than 1 mm',
	'self-intersecting': 'the outline crosses itself',
	clockwise: 'the outline runs the wrong way round',
	'hole-outside': 'an opening leaves the outline',
	'hole-touching': 'two openings or an opening and the edge touch',
	'hole-nesting': 'an opening sits inside another',
	'too-many-holes': 'more than eight openings and recesses on one drawing',
	'too-many-vertices': 'more than 256 anchors',
	'out-of-range': 'an anchor is too far from the sheet origin',
	'revolve-negative-radius': 'the silhouette crosses the centre line',
	'crosses-centre-line': 'the silhouette crosses the centre line',
	'revolve-unsupported-topology': 'a closed profile must touch the centre line along one run',
	'wall-too-thick': 'the wall or floor is thicker than the silhouette allows',
	'edge-too-large': 'the round is larger than the part allows',
	'recess-too-deep': 'the recess is as deep as the part',
	'extent-too-small': 'the push is thinner than 1 mm',
	'open-outline': 'the outline is open',
};
const WHY_WORDS = {
	'edge-too-large': { thickness: 'the top and bottom edges together are thicker than the part', outline: 'the round is wider than the outline allows', hole: 'the round reaches an opening' },
};
export const issueWords = (i) => WHY_WORDS[i.code]?.[i.why] || ISSUE_WORDS[i.code] || i.code;

// ---------------------------------------------------------------------------
// Evaluation

export function pushSpec(part) {
	const op = part.op;
	return {
		outline: part.drawing.loops[0].anchors,
		holes: part.drawing.loops.slice(1).map((l) => ({ key: l.key, outline: l.anchors, pattern: l.pattern })),
		extent: op.extent,
		recesses: op.features.filter((f) => f.kind === 'recess').map((f) => ({ outline: f.loop.anchors, depth: f.depth, pattern: f.pattern })),
		bosses: op.features.filter((f) => f.kind === 'boss').map((f) => ({ outline: f.loop.anchors, height: f.height, pattern: f.pattern })),
		edge: op.edge,
	};
}

const meshCache = new Map();
export function partMesh(part) {
	const key = JSON.stringify([part.drawing.loops, part.op]);
	let mesh = meshCache.get(key);
	if (mesh) return mesh;
	const outline = part.drawing.loops[0];
	try {
		if (part.op.kind === 'push') mesh = G.pushedMesh(pushSpec(part));
		else if (part.op.kind === 'turn') {
			const t = G.turnMeridian(outline.anchors, part.op);
			mesh = t.meridian.length >= 3 ? G.turnedMesh(t.meridian) : null;
		} else if (outline.closed && outline.anchors.length >= 3) mesh = G.flatMesh(outline.anchors, part.drawing.loops.slice(1).map((l) => ({ outline: l.anchors })));
		else mesh = null;
	} catch {
		mesh = null;
	}
	if (meshCache.size > 600) meshCache.clear();
	meshCache.set(key, mesh);
	return mesh;
}

export const AXES = ['x', 'y', 'z'];
export function paramValues(obj) {
	return Object.fromEntries(obj.params.map((p) => [p.id, p.value]));
}
export function exprValue(expr, values) {
	if (expr.kind === 'integer') return Math.round(values[expr.param] ?? 0);
	return expr.c + expr.terms.reduce((s, t) => s + t.k * (values[t.param] ?? 0), 0);
}
export function bindingFor(obj, scope, id, port) {
	return obj.bindings.find((b) => b.target.scope === scope && b.target.id === id && b.target.port === port) || null;
}

export function repeatSpacing(r) {
	return r.mode === 'fit' ? (r.count > 1 ? r.length / (r.count - 1) : 0) : r.spacing;
}

/** Repeat with bound ports applied. */
export function effectiveRepeat(obj, r, values = paramValues(obj)) {
	let e = r;
	for (const b of obj.bindings) {
		if (b.target.scope !== 'repeat' || b.target.id !== r.id) continue;
		const v = exprValue(b.expr, values);
		e = { ...e, [b.target.port]: b.target.port === 'count' ? Math.max(1, Math.round(v)) : v };
	}
	return e;
}

/** Evaluate every part and repeat member into renderable items. */
export function evaluate(obj) {
	const values = paramValues(obj);
	const items = [];
	for (const part of obj.parts) {
		const eff = effectivePart(obj, part, values);
		const mesh = partMesh(eff);
		const model = M.compose(eff.pos, eff.rot);
		items.push({ key: part.id, partId: part.id, member: null, part: eff, mesh, model });
		for (const r0 of obj.repeats.filter((r) => r.partId === part.id)) {
			const r = effectiveRepeat(obj, r0, values);
			const step = repeatSpacing(r);
			const ax = AXES.indexOf(r.axis);
			for (let i = 1; i < r.count; i += 1) {
				const id = r.members[i - 1];
				if (r.suppressed.includes(id)) continue;
				const pos = [...eff.pos];
				pos[ax] += step * i * (r.dir || 1);
				items.push({ key: `${r.id}:${id}`, partId: part.id, repeatId: r.id, member: id, index: i, part: { ...eff, pos }, mesh, model: M.compose(pos, eff.rot) });
			}
		}
	}
	return { items, values };
}

/** World-space bounds of an item (from mesh bounds and model). */
export function itemBounds(it) {
	if (!it.mesh) return null;
	const { min, max } = it.mesh.bounds;
	const out = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
	for (let i = 0; i < 8; i += 1) {
		const p = M.transformPoint(it.model, [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]);
		for (let k = 0; k < 3; k += 1) {
			out.min[k] = Math.min(out.min[k], p[k]);
			out.max[k] = Math.max(out.max[k], p[k]);
		}
	}
	return out;
}

export function objectBounds(obj) {
	const ev = evaluate(obj);
	let b = null;
	for (const it of ev.items) {
		const ib = itemBounds(it);
		if (!ib) continue;
		if (!b) b = { min: [...ib.min], max: [...ib.max] };
		else for (let k = 0; k < 3; k += 1) {
			b.min[k] = Math.min(b.min[k], ib.min[k]);
			b.max[k] = Math.max(b.max[k], ib.max[k]);
		}
	}
	return b || { min: [-0.2, 0, -0.2], max: [0.2, 0.2, 0.2] };
}

// ---------------------------------------------------------------------------
// Operations · each returns a whole new object.

const ok = (obj, label, extra = {}) => ({ ok: true, obj, label, ...extra });
const refuse = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

function replacePart(obj, part) {
	const o = clone(obj);
	o.parts = o.parts.map((p) => (p.id === part.id ? clone(part) : p));
	// Linked copies share drawing, volume operation and finish.
	if (part.link) for (const p of o.parts) if (p.link === part.link && p.id !== part.id) Object.assign(p, { drawing: clone(part.drawing), op: clone(part.op), finish: part.finish });
	return o;
}

/** Ties that own a port, named for refusals and driven drags. */
export function tiesOn(obj, partId, ports) {
	return obj.bindings.filter((b) => b.target.scope === 'part' && b.target.id === partId && ports.includes(b.target.port));
}

/** Accept a part change, or hold it when the evaluator would refuse it. */
export function changePart(obj, part, label) {
	const issues = validatePart(effectivePart(obj, part));
	if (issues.length) return { ok: false, held: true, part, issues, label };
	return ok(replacePart(obj, part), label);
}

export function addPart(obj, part, label) {
	if (obj.parts.length >= LIMITS.parts) return refuse('too-many-parts', 'An object holds at most 128 parts.');
	const o = clone(obj);
	o.parts.push(clone(part));
	return ok(o, label, { partId: part.id });
}

export function setDrawing(obj, partId, drawing, label = 'Edit drawing') {
	const part = partOf(obj, partId);
	const sizeTies = tiesOn(obj, partId, ['width', 'depth', ...(part.op.kind === 'turn' ? ['height'] : [])]);
	if (sizeTies.length) return refuse('tie-owns-size', `${portWords(sizeTies[0].target.port)} of ${part.name} is set by ${exprWords(obj, sizeTies[0].expr)}. Change the tie or make it independent first.`, { ties: sizeTies.map((t) => t.id) });
	return changePart(obj, { ...part, drawing }, label);
}

export function push(obj, partId, extent, label) {
	const part = partOf(obj, partId);
	if (tiesOn(obj, partId, ['height']).length && part.op.kind === 'push') return drivenRefusal(obj, part, 'height');
	const op = part.op.kind === 'push' ? { ...part.op, extent } : { kind: 'push', extent, features: [], edge: { kind: 'round', top: 0, bottom: 0 } };
	return changePart(obj, { ...part, op }, label || `Push ${fmtLen(extent)}`);
}

export function drivenRefusal(obj, part, port) {
	const t = tiesOn(obj, part.id, [port])[0];
	return refuse('tie-owns-size', `${portWords(port)} of ${part.name} is set by ${exprWords(obj, t.expr)}.`, { ties: [t.id] });
}

/** A region drawn on a host's cap becomes a feature of the host (Join or Cut). */
export function regionToFeature(obj, regionId, hostId, kind, amount) {
	const region = partOf(obj, regionId);
	const host = partOf(obj, hostId);
	if (!host || host.op.kind !== 'push') return refuse('host-not-pushed', 'Only a pushed part takes a recess, boss or through cut.');
	const loop = { key: region.drawing.loops[0].key, anchors: clone(region.drawing.loops[0].anchors) };
	const h = clone(host);
	let label;
	if (kind === 'through') {
		const key = nextKeyOf(h.drawing);
		h.drawing.loops.push({ key, closed: true, anchors: loop.anchors.map((a, i) => ({ ...a, key: key + 1 + i })), through: true });
		h.drawing.nextKey = key + 1 + loop.anchors.length;
		label = 'Cut through';
	} else {
		const f = { id: freshId('feat'), kind, loop, ...(kind === 'recess' ? { depth: amount } : { height: amount }) };
		h.op.features.push(f);
		label = kind === 'recess' ? `Recess ${fmtLen(amount)}` : `Join ${fmtLen(amount)}`;
	}
	const issues = validatePart(h);
	if (issues.length) return { ok: false, held: true, part: h, issues, label, region: regionId };
	const o = replacePart(obj, h);
	o.parts = o.parts.filter((p) => p.id !== regionId);
	o.bindings = o.bindings.filter((b) => b.target.id !== regionId);
	return ok(o, label);
}

export function setFeature(obj, partId, featureId, patch, label) {
	const part = clone(partOf(obj, partId));
	const f = part.op.features.find((x) => x.id === featureId);
	Object.assign(f, patch);
	return changePart(obj, part, label);
}

export function setHolePattern(obj, partId, loopKey, pattern, label) {
	const part = clone(partOf(obj, partId));
	const l = part.drawing.loops.find((x) => x.key === loopKey);
	l.pattern = pattern;
	return changePart(obj, part, label);
}

export function setFeaturePattern(obj, partId, featureId, pattern, label) {
	return setFeature(obj, partId, featureId, { pattern }, label);
}

export function turn(obj, partId, mode = 'solid', label) {
	const part = partOf(obj, partId);
	const prev = part.op.kind === 'turn' ? part.op : { wall: 0.006, floor: 0.008 };
	let drawing = part.drawing;
	if (mode === 'custom' && part.op.mode !== 'custom') {
		// Custom materializes the closed meridian as an authored, keyed loop.
		const t = G.turnMeridian(part.drawing.loops[0].anchors, { ...prev, mode: part.op.mode || 'solid' });
		let k = nextKeyOf(part.drawing);
		const anchors = t.meridian.map((a) => (a.derived ? { key: k++, u: a.u, v: a.v, smooth: false } : { ...a }));
		drawing = { ...part.drawing, loops: [{ key: part.drawing.loops[0].key, closed: true, anchors }], nextKey: k };
	}
	const op = { kind: 'turn', mode, wall: prev.wall ?? 0.006, floor: prev.floor ?? 0.008 };
	return changePart(obj, { ...part, drawing, op }, label || `Turn · ${modeWords(mode)}`);
}
export const modeWords = (m) => ({ solid: 'Solid', vessel: 'Vessel', custom: 'Custom profile' })[m] || m;

export function setTurnWall(obj, partId, patch, label) {
	const part = partOf(obj, partId);
	return changePart(obj, { ...part, op: { ...part.op, ...patch } }, label);
}

export function setEdge(obj, partId, edge, label) {
	const part = partOf(obj, partId);
	return changePart(obj, { ...part, op: { ...part.op, edge: { ...part.op.edge, ...edge } } }, label);
}

export function toggleSmooth(obj, partId, loopKey, key) {
	const part = clone(partOf(obj, partId));
	const l = part.drawing.loops.find((x) => x.key === loopKey);
	const a = l.anchors.find((x) => x.key === key);
	a.smooth = !a.smooth;
	return changePart(obj, part, a.smooth ? 'Smooth anchor' : 'Sharpen anchor');
}

export function setPose(obj, partId, pos, rot, label = 'Move part') {
	const part = partOf(obj, partId);
	const tied = tiesOn(obj, partId, ['x', 'y', 'z']).filter((b) => Math.abs(pos['xyz'.indexOf(b.target.port)] - part.pos['xyz'.indexOf(b.target.port)]) > 1e-9);
	if (tied.length) return refuse('port-bound', `Position ${tied[0].target.port.toUpperCase()} of ${part.name} is set by ${exprWords(obj, tied[0].expr)}.`, { ties: tied.map((t) => t.id) });
	const o = clone(obj);
	const p = partOf(o, partId);
	p.pos = pos;
	p.rot = rot || p.rot;
	return ok(o, label);
}

export function setFinish(obj, partId, finish) {
	const part = partOf(obj, partId);
	return ok(replacePart(obj, { ...part, finish }), `Finish · ${finishById(finish).name}`);
}

export function renamePart(obj, partId, name) {
	const o = clone(obj);
	partOf(o, partId).name = name;
	return ok(o, `Rename to ${name}`);
}

/** Independent duplicate: fresh identity, accepted source only, no link. */
export function duplicatePart(obj, partId, offset = [0.1, 0, 0]) {
	const src = partOf(obj, partId);
	const copy = { ...clone(src), id: freshId('part'), name: `${src.name} copy`, link: null, pos: M.v3.add(src.pos, offset) };
	return addPart(obj, copy, `Duplicate ${src.name}`);
}

/** Linked copy: an explicit group sharing drawing, volume operation and finish. */
export function linkedCopy(obj, partId, offset = [0.1, 0, 0]) {
	const o = clone(obj);
	const src = partOf(o, partId);
	if (!src.link) {
		src.link = freshId('link');
		o.links.push({ id: src.link, name: src.name });
	}
	const copy = { ...clone(src), id: freshId('part'), name: `${src.name.replace(/ \d+$/, '')} ${o.parts.filter((p) => p.link === src.link).length + 1}`, pos: M.v3.add(src.pos, offset) };
	o.parts.push(copy);
	return ok(o, `Linked copy of ${src.name}`, { partId: copy.id });
}

export function makeIndependent(obj, partId) {
	const o = clone(obj);
	const p = partOf(o, partId);
	const link = p.link;
	p.link = null;
	const rest = o.parts.filter((x) => x.link === link);
	if (rest.length === 1) rest[0].link = null;
	if (rest.length <= 1) o.links = o.links.filter((l) => l.id !== link);
	return ok(o, `Make ${p.name} independent`);
}

export function removePart(obj, partId) {
	const o = clone(obj);
	const p = partOf(o, partId);
	o.parts = o.parts.filter((x) => x.id !== partId);
	o.repeats = o.repeats.filter((r) => r.partId !== partId);
	const gone = new Set([partId, ...obj.repeats.filter((r) => r.partId === partId).map((r) => r.id)]);
	o.bindings = o.bindings.filter((b) => !gone.has(b.target.id));
	if (p.link && o.parts.filter((x) => x.link === p.link).length <= 1) {
		for (const x of o.parts) if (x.link === p.link) x.link = null;
		o.links = o.links.filter((l) => l.id !== p.link);
	}
	return ok(o, `Delete ${p.name}`);
}

// ---------------------------------------------------------------------------
// Repeats · member identities are minted and retired, never re-derived.

function reconcile(r) {
	const want = Math.max(0, r.count - 1);
	const members = r.members.slice(0, want);
	while (members.length < want) members.push(freshId('m'));
	return { ...r, members, suppressed: r.suppressed.filter((id) => members.includes(id)) };
}

export function createRepeat(obj, partId, axis, spacing, count = 2) {
	if (obj.repeats.length >= LIMITS.repeats) return refuse('too-many-repeats', 'An object holds at most 16 repeats.');
	if (tiesOn(obj, partId, ['x', 'y', 'z']).length) return refuse('part-has-bindings', 'A part with a tied position cannot be repeated yet; make the position independent first.');
	const o = clone(obj);
	const r = reconcile({ id: freshId('rep'), partId, axis, dir: spacing < 0 ? -1 : 1, mode: 'spacing', spacing: Math.abs(spacing), length: Math.abs(spacing) * (count - 1), count, members: [], suppressed: [] });
	o.repeats.push(r);
	return ok(o, `Repeat ${partOf(obj, partId).name} ×${count}`, { repeatId: r.id });
}

export function updateRepeat(obj, repeatId, patch, label) {
	const o = clone(obj);
	const i = o.repeats.findIndex((r) => r.id === repeatId);
	let r = { ...o.repeats[i], ...patch };
	if (r.count < 1 || r.count > LIMITS.repeatCount) return refuse('repeat-count', 'A repeat holds 1 to 128 members.');
	if (repeatSpacing(r) < LIMITS.minSpacing && r.count > 1) return refuse('repeat-spacing', 'Members must be at least 1 mm apart.');
	for (const port of Object.keys(patch)) {
		const t = bindingFor(obj, 'repeat', repeatId, port);
		if (t) return refuse('port-bound', `The repeat's ${port} is set by ${exprWords(obj, t.expr)}.`, { ties: [t.id] });
	}
	if (r.mode === 'fit' && patch.mode === 'fit' && !patch.length) r.length = r.spacing * (r.count - 1);
	if (r.mode === 'spacing' && patch.mode === 'spacing' && !patch.spacing) r.spacing = r.count > 1 ? r.length / (r.count - 1) : r.spacing;
	r = reconcile(r);
	o.repeats[i] = r;
	const part = partOf(o, r.partId);
	return ok(o, label || `Repeat ${part.name} ×${r.count}`);
}

export function setMemberSuppressed(obj, repeatId, memberId, on) {
	const o = clone(obj);
	const r = repeatOf(o, repeatId);
	r.suppressed = on ? [...r.suppressed, memberId] : r.suppressed.filter((x) => x !== memberId);
	return ok(o, on ? 'Skip one member' : 'Restore member');
}

export function removeRepeat(obj, repeatId) {
	const o = clone(obj);
	o.repeats = o.repeats.filter((r) => r.id !== repeatId);
	o.bindings = o.bindings.filter((b) => b.target.id !== repeatId);
	return ok(o, 'Remove repeat');
}

// ---------------------------------------------------------------------------
// Parameters · values first, names on demand, `=` to reference.

export const PORT_WORDS = { x: 'Position X', y: 'Position Y', z: 'Position Z', width: 'Width', depth: 'Depth', height: 'Height', count: 'Count', spacing: 'Spacing', length: 'Fit length' };
export const portWords = (p) => PORT_WORDS[p] || p;

export function exprWords(obj, expr) {
	if (!expr) return '';
	const name = (id) => obj.params.find((p) => p.id === id)?.name || '?';
	if (expr.kind === 'integer') return `= ${name(expr.param)}`;
	const t = expr.terms[0];
	if (!t) return `= ${fmtLen(expr.c)}`;
	let s = t.k === 1 ? name(t.param) : `${+t.k.toFixed(4)} × ${name(t.param)}`;
	if (Math.abs(expr.c) > 1e-9) s += ` ${expr.c > 0 ? '+' : '−'} ${fmtLen(Math.abs(expr.c))}`;
	return `= ${s}`;
}

/**
 * Parse "= Name", "= Name + 18 mm", "= 2*Name", "= Name - 0.018". Expressions
 * that name two parameters are not simulated: they need production confirmation.
 */
export function parseExpr(obj, text, integer = false) {
	const body = text.replace(/^\s*=\s*/, '').replace(/[−–]/g, '-').replace(/×/g, '*');
	const names = obj.params.map((p) => p.name).sort((a, b) => b.length - a.length);
	const used = names.filter((n) => new RegExp(`(^|[^\\w])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w])`, 'i').test(body));
	if (used.length > 1) return { error: 'multi', message: 'Two names in one expression need production confirmation; the specimen does not simulate them.' };
	if (!used.length) return { error: 'unknown', message: `No parameter named in “${body.trim()}”.` };
	const p = obj.params.find((x) => x.name.toLowerCase() === used[0].toLowerCase());
	if (integer) return { expr: { kind: 'integer', param: p.id } };
	const rest = body.replace(new RegExp(used[0], 'i'), 'X').replace(/\s+/g, '');
	const m = rest.match(/^(?:(-?\d*\.?\d+)\*)?X(?:\*(-?\d*\.?\d+))?(?:([+-])(\d*\.?\d+)(mm|cm|m)?)?$/i);
	if (!m) return { error: 'form', message: 'Write = Name, = Name + 18 mm or = 2 × Name.' };
	const k = parseFloat(m[1] || m[2] || '1');
	const c = m[3] ? (m[3] === '-' ? -1 : 1) * (parseLen(`${m[4]}${m[5] || ''}`, Math.abs(p.value) < 1 ? 'mm' : 'm') ?? 0) : 0;
	return { expr: { kind: 'affine', c, terms: [{ param: p.id, k }] } };
}

export function bind(obj, target, expr, label) {
	const o = clone(obj);
	if (o.bindings.length >= LIMITS.bindings) return refuse('too-many-bindings', 'An object holds at most 128 ties.');
	o.bindings = o.bindings.filter((b) => !(b.target.scope === target.scope && b.target.id === target.id && b.target.port === target.port));
	o.bindings.push({ id: freshId('tie'), target, expr });
	return ok(o, label || `Tie ${portWords(target.port)} ${exprWords(o, expr)}`);
}

/** Name a value: a parameter holding the current value, tied to its port. */
export function nameValue(obj, target, name, value) {
	if (obj.params.length >= LIMITS.params) return refuse('too-many-params', 'An object holds at most 16 named values.');
	if (obj.params.some((p) => p.name.toLowerCase() === name.toLowerCase())) return refuse('name-taken', `“${name}” already names a value.`);
	const o = clone(obj);
	const id = freshId('param');
	const integer = target.port === 'count';
	o.params.push({ id, name, value, kind: integer ? 'count' : 'length' });
	o.bindings = o.bindings.filter((b) => !(b.target.scope === target.scope && b.target.id === target.id && b.target.port === target.port));
	o.bindings.push({ id: freshId('tie'), target, expr: integer ? { kind: 'integer', param: id } : { kind: 'affine', c: 0, terms: [{ param: id, k: 1 }] } });
	return ok(o, `Name ${name}`, { paramId: id });
}

export function setParam(obj, paramId, value, label) {
	const o = clone(obj);
	const p = o.params.find((x) => x.id === paramId);
	p.value = p.kind === 'count' ? Math.max(1, Math.round(value)) : value;
	// Every dependant must still evaluate: an invalid result is held, not clamped.
	for (const part of o.parts) {
		const issues = validatePart(effectivePart(o, part));
		if (issues.length) return { ok: false, held: true, param: true, part, issues, label: label || `${p.name} = ${fmtLen(value)}` };
	}
	return ok(o, label || `${p.name} = ${p.kind === 'count' ? p.value : fmtLen(p.value)}`);
}

export function unbind(obj, tieId) {
	const o = clone(obj);
	const t = o.bindings.find((b) => b.id === tieId);
	const values = paramValues(o);
	const v = exprValue(t.expr, values);
	o.bindings = o.bindings.filter((b) => b.id !== tieId);
	// Keep the evaluated value as an ordinary value: nothing jumps.
	if (t.target.scope === 'part') {
		const i = o.parts.findIndex((p) => p.id === t.target.id);
		o.parts[i] = applyPort(o.parts[i], t.target.port, v, 'max');
	} else {
		const r = repeatOf(o, t.target.id);
		Object.assign(r, { [t.target.port]: t.target.port === 'count' ? Math.round(v) : v });
		Object.assign(r, reconcile(r));
	}
	return ok(o, `Make ${portWords(t.target.port)} independent`);
}

/** Who drives a port: [{tie, param, k, c}] (one entry for a single-driver tie). */
export function driversOf(obj, scope, id, port) {
	const t = bindingFor(obj, scope, id, port);
	if (!t) return [];
	if (t.expr.kind === 'integer') return [{ tie: t, param: t.expr.param, k: 1, c: 0 }];
	return t.expr.terms.map((term) => ({ tie: t, param: term.param, k: term.k, c: t.expr.c }));
}

/** Parts and repeats that depend on a parameter (for driven previews). */
export function dependantsOf(obj, paramId) {
	const ids = new Set();
	for (const b of obj.bindings) {
		const uses = b.expr.kind === 'integer' ? b.expr.param === paramId : b.expr.terms.some((t) => t.param === paramId);
		if (uses) ids.add(b.target.scope === 'repeat' ? repeatOf(obj, b.target.id)?.partId : b.target.id);
	}
	return [...ids].filter(Boolean);
}

/** Set a port value directly, or through its single driver (driven drag). */
export function setPortValue(obj, scope, id, port, value, label) {
	const drivers = driversOf(obj, scope, id, port);
	if (drivers.length === 1) {
		const d = drivers[0];
		const pv = d.tie.expr.kind === 'integer' ? value : (value - d.c) / d.k;
		return setParam(obj, d.param, pv, label);
	}
	if (scope === 'repeat') return updateRepeat(obj, id, { [port]: value }, label);
	const part = partOf(obj, id);
	if (port === 'height' && part.op.kind === 'push') return push(obj, id, value, label);
	if (['x', 'y', 'z'].includes(port)) {
		const pos = [...part.pos];
		pos['xyz'.indexOf(port)] = value;
		return setPose(obj, id, pos, part.rot, label);
	}
	return changePart(obj, applyPort(part, port, value, 'max'), label || `${portWords(port)} ${fmtLen(value)}`);
}

// ---------------------------------------------------------------------------
// Recipe · the source read back, step by step.

const shapeWords = (loop) => {
	const n = loop.anchors.length;
	const s = loop.anchors.filter((a) => a.smooth).length;
	if (n === 4 && s === 4) return 'circle';
	if (n === 4 && s === 0) return 'rectangle';
	if (n === 8 && s === 4) return 'slot';
	return `${n} anchors${s ? `, ${s} smooth` : ''}`;
};

export function recipe(obj, part) {
	const steps = [];
	const l0 = part.drawing.loops[0];
	const b = drawingBounds(part);
	steps.push({ kind: 'drawing', label: 'Drawing', detail: part.op.kind === 'turn' ? `${l0.closed ? 'closed profile' : 'silhouette'} · ${l0.anchors.length} anchors` : `${shapeWords(l0)} · ${fmtLen(b.u1 - b.u0)} × ${fmtLen(b.v1 - b.v0)}` });
	if (part.op.kind === 'push') {
		steps.push({ kind: 'push', label: 'Push', detail: fmtLen(part.op.extent) });
		for (const f of part.op.features) steps.push({ kind: 'feature', id: f.id, label: f.kind === 'recess' ? 'Recess' : 'Join', detail: `${shapeWords(f.loop)} · ${fmtLen(f.depth ?? f.height)}${f.pattern ? ` · ×${f.pattern.count}` : ''}` });
		for (const h of part.drawing.loops.slice(1)) steps.push({ kind: 'hole', id: h.key, label: 'Cut through', detail: `${shapeWords(h)}${h.pattern ? ` · ×${h.pattern.count}` : ''}` });
		const e = part.op.edge;
		if (e.top || e.bottom) steps.push({ kind: 'edge', label: e.kind === 'chamfer' ? 'Chamfer edges' : 'Round edges', detail: [e.top ? `top ${fmtLen(e.top)}` : '', e.bottom ? `bottom ${fmtLen(e.bottom)}` : ''].filter(Boolean).join(' · ') });
	} else if (part.op.kind === 'turn') {
		steps.push({ kind: 'turn', label: 'Turn', detail: part.op.mode === 'vessel' ? `Vessel · wall ${fmtLen(part.op.wall)} · floor ${fmtLen(part.op.floor)}` : modeWords(part.op.mode) });
	}
	for (const r of obj.repeats.filter((x) => x.partId === part.id)) steps.push({ kind: 'repeat', id: r.id, label: 'Repeat', detail: `×${r.count} along ${r.axis.toUpperCase()} · ${r.mode === 'fit' ? `fit ${fmtLen(r.length)}` : `every ${fmtLen(r.spacing)}`}` });
	steps.push({ kind: 'finish', label: 'Finish', detail: finishById(part.finish).name });
	return steps;
}

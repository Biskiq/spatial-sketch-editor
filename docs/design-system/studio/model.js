// Object Studio specimen · Graduated Composable Construction source model.
//
// Independent references (planes, axes), reusable drawings (2D plane or 3D
// spatial paths), nested groups, unified bodies with ordered construction ops
// (extrude, revolve, inset, recess/boss/through features, universal Shell,
// universal Bevel), multi-term affine parameter bindings, linear Repeats
// (Spacing / Span), and explicit Linked Copies.
// Pure operations return { ok, obj, label } | { ok:false, code, message } |
// { ok:false, held:true, part, issues, label }.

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
export const AXES = ['x', 'y', 'z'];

let sequence = 0x5a0;
export function freshId(kind) {
	sequence += 13 + Math.floor(Math.random() * 7);
	return `${kind}-${sequence.toString(36)}`;
}
export const clone = (x) => structuredClone(x);

/** On-curve anchor. When smooth=true, curve passes THROUGH (u, v); hIn/hOut are optional cubic handles. */
export const A = (key, u, v, smooth = false, hIn = null, hOut = null, broken = false) => ({
	key,
	u,
	v,
	smooth: !!smooth,
	...(hIn ? { hIn } : {}),
	...(hOut ? { hOut } : {}),
	...(broken ? { broken: true } : {}),
});

// ---------------------------------------------------------------------------
// Units

export function fmtLen(x) {
	if (!Number.isFinite(x)) return '—';
	const a = Math.abs(x);
	if (a < 1) {
		const mm = Math.round(x * 10000) / 10;
		return `${Number.isInteger(mm) ? mm : mm.toFixed(1)} mm`;
	}
	return `${x.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} m`;
}

export function parseLen(text, unit = 'mm') {
	const m = String(text).trim().match(/^(-?\d*\.?\d+)\s*(mm|cm|m)?$/i);
	if (!m) return null;
	const v = parseFloat(m[1]);
	const u = (m[2] || unit).toLowerCase();
	return u === 'mm' ? v / 1000 : u === 'cm' ? v / 100 : v;
}
export const unitOf = (x) => (Math.abs(x) < 1 ? 'mm' : 'm');

// ---------------------------------------------------------------------------
// On-curve shape builders (normalized around local origin!)

export function rectLoop(key0, u0, v0, u1, v1) {
	const [a, b] = [Math.min(u0, u1), Math.max(u0, u1)];
	const [c, d] = [Math.min(v0, v1), Math.max(v0, v1)];
	return [A(key0, a, c), A(key0 + 1, b, c), A(key0 + 2, b, d), A(key0 + 3, a, d)];
}

/** Exact on-curve circular loop using 4 cubic Bezier anchors on the circle itself. */
export function circleLoop(key0, cu, cv, r) {
	const k = 0.5522847498 * r;
	return [
		A(key0, cu + r, cv, true, [0, -k], [0, k]),
		A(key0 + 1, cu, cv + r, true, [k, 0], [-k, 0]),
		A(key0 + 2, cu - r, cv, true, [0, k], [0, -k]),
		A(key0 + 3, cu, cv - r, true, [-k, 0], [k, 0]),
	];
}

export function slotLoop(key0, cu, cv, len, w) {
	const r = w / 2;
	const halfStraight = Math.max(0.001, len / 2 - r);
	const k = 0.5522847498 * r;
	return [
		A(key0, cu - halfStraight, cv - r, false, null, null),
		A(key0 + 1, cu + halfStraight, cv - r, true, [-0.0001, 0], [k, 0], true),
		A(key0 + 2, cu + halfStraight + r, cv, true, [0, -k], [0, k]),
		A(key0 + 3, cu + halfStraight, cv + r, true, [k, 0], [-0.0001, 0], true),
		A(key0 + 4, cu - halfStraight, cv + r, true, [0.0001, 0], [-k, 0], true),
		A(key0 + 5, cu - halfStraight - r, cv, true, [0, k], [0, -k]),
	];
}

// ---------------------------------------------------------------------------
// Documents & Lookups

export function emptyObject(name = 'Untitled object') {
	return {
		id: freshId('obj'),
		name,
		refs: [],
		drawings: [],
		groups: [],
		parts: [],
		params: [],
		bindings: [],
		repeats: [],
		links: [],
	};
}

export function freshDocument() {
	const o = emptyObject('Untitled object');
	return { project: 'Garden room', objects: { [o.id]: o }, world: [], library: [], activeObject: o.id };
}

export const refOf = (obj, id) => (obj.refs || []).find((r) => r.id === id) || null;
export const drawingOf = (obj, id) => (obj.drawings || []).find((d) => d.id === id) || null;
export const groupOf = (obj, id) => (obj.groups || []).find((g) => g.id === id) || null;
export const partOf = (obj, id) => (obj.parts || []).find((p) => p.id === id) || null;
export const repeatOf = (obj, id) => (obj.repeats || []).find((r) => r.id === id) || null;

export function partDrawing(obj, part) {
	if (!part) return null;
	return part.drawing || drawingOf(obj, part.drawingId);
}

export function genOp(part) {
	return (part?.ops || [])[0] || null;
}

export function findOp(part, kind) {
	return (part?.ops || []).find((o) => o.kind === kind) || null;
}

export function nextKeyOf(drawing) {
	let k = drawing.nextKey || 1;
	for (const l of drawing.loops || []) {
		k = Math.max(k, (l.key || 0) + 1);
		for (const a of l.anchors || []) k = Math.max(k, a.key + 1);
	}
	return k;
}

/** Create an independent Drawing (2D plane or 3D spatial path). */
export function newDrawing(name, { pos = [0, 0, 0], rot = [0, 0, 0], loops = [], standing = false, spatial = false, pts3d = null, host = null, standalone = true } = {}) {
	const d = {
		id: freshId('drw'),
		name,
		pos: [...pos],
		rot: [...rot],
		scale: [1, 1, 1],
		standing: !!standing,
		spatial: !!spatial,
		host: host || null,
		standalone: !!standalone,
		loops: loops.map((l, i) => ({ key: l.key ?? 100 + i, closed: l.closed !== false, anchors: l.anchors, ...(l.through ? { through: true } : {}), ...(l.pattern ? { pattern: l.pattern } : {}) })),
		...(pts3d ? { pts3d } : {}),
	};
	d.nextKey = nextKeyOf(d);
	return d;
}

export function newPart(name, { parentId = null, pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1], finish = 'oak', drawingId = null, ops = [] }) {
	return {
		id: freshId('part'),
		name,
		parentId,
		pos: [...pos],
		rot: [...rot],
		scale: [...scale],
		finish,
		link: null,
		drawingId,
		ops,
	};
}

// ---------------------------------------------------------------------------
// Group Hierarchy & World Transforms

export function groupWorldMatrix(obj, groupId) {
	const chain = [];
	let cur = groupOf(obj, groupId);
	const guard = new Set();
	while (cur && !guard.has(cur.id)) {
		guard.add(cur.id);
		chain.unshift(cur);
		cur = cur.parentId ? groupOf(obj, cur.parentId) : null;
	}
	let m = M.identity();
	for (const g of chain) m = M.multiply(m, M.compose(g.pos, g.rot, g.scale));
	return m;
}

export function entityWorldMatrix(obj, entity) {
	const parentM = entity.parentId ? groupWorldMatrix(obj, entity.parentId) : M.identity();
	return M.multiply(parentM, M.compose(entity.pos, entity.rot, entity.scale));
}

export function isDescendantGroup(obj, maybeChildId, ancestorId) {
	let cur = groupOf(obj, maybeChildId);
	const guard = new Set();
	while (cur && !guard.has(cur.id)) {
		if (cur.id === ancestorId) return true;
		guard.add(cur.id);
		cur = cur.parentId ? groupOf(obj, cur.parentId) : null;
	}
	return false;
}

export function partsInGroup(obj, groupId) {
	const out = [];
	const walk = (gid) => {
		for (const p of obj.parts) if (p.parentId === gid) out.push(p);
		for (const g of obj.groups) if (g.parentId === gid) walk(g.id);
	};
	walk(groupId);
	return out;
}

// ---------------------------------------------------------------------------
// Drawing Bounds & Port Values

export function drawingBoundsOf(drawing) {
	if (!drawing) return { u0: 0, u1: 0, v0: 0, v1: 0 };
	if (drawing.spatial && drawing.pts3d?.length) {
		const pts = G.path3DOf(drawing.pts3d, false);
		return {
			u0: Math.min(...pts.map((p) => p[0])),
			u1: Math.max(...pts.map((p) => p[0])),
			v0: Math.min(...pts.map((p) => p[2])),
			v1: Math.max(...pts.map((p) => p[2])),
		};
	}
	const rings = (drawing.loops || []).map((l) => (l.closed !== false ? G.ringOf(l.anchors).points : G.pathOf(l.anchors).points)).filter((r) => r.length);
	return G.ringBounds(rings.length ? rings : [[[0, 0]]]);
}

export function drawingBounds(obj, part) {
	return drawingBoundsOf(partDrawing(obj, part));
}

export function portValue(obj, part, port) {
	if (!part) return 0;
	if (port === 'x' || port === 'y' || port === 'z') return part.pos['xyz'.indexOf(port)];
	const d = partDrawing(obj, part);
	const gen = genOp(part);
	if (port === 'wall' || port === 'floor') return findOp(part, 'shell')?.[port] ?? 0;
	if (port === 'bevelTop') return findOp(part, 'bevel')?.top ?? findOp(part, 'bevel')?.radius ?? 0;
	if (port === 'bevelBottom') return findOp(part, 'bevel')?.bottom ?? 0;
	const b = drawingBoundsOf(d);
	const [sx, sy, sz] = [part.scale[0], part.scale[d?.standing && gen?.kind === 'extrude' ? 2 : 1], part.scale[d?.standing && gen?.kind === 'extrude' ? 1 : 2]];
	if (gen?.kind === 'revolve') {
		if (port === 'height') return (b.v1 - b.v0) * sy;
		return 2 * Math.max(b.u1, 0) * Math.max(sx, sz);
	}
	if (port === 'width') return (b.u1 - b.u0) * sx;
	if (port === 'depth') return (b.v1 - b.v0) * sz;
	if (port === 'height') return gen?.kind === 'extrude' ? gen.extent * sy : 0;

	return 0;
}

// ---------------------------------------------------------------------------
// Region-Preserving Stretch (Resize) vs Geometric Scale

function stretchLoops(loops, axis, mid, delta, side) {
	const k = axis === 'u' ? 'u' : 'v';
	const moves = (c) => (side === 'max' ? c > mid + 1e-9 : c < mid - 1e-9);
	return loops.map((l, i) => {
		if (i > 0 && l.closed !== false) {
			const c = l.anchors.reduce((s, a) => s + a[k], 0) / l.anchors.length;
			if (!moves(c)) return l;
			return { ...l, anchors: l.anchors.map((a) => ({ ...a, [k]: a[k] + delta })) };
		}
		return { ...l, anchors: l.anchors.map((a) => (moves(a[k]) ? { ...a, [k]: a[k] + delta } : a)) };
	});
}

function stretchOps(obj, ops, axis, mid, delta, side) {
	const k = axis === 'u' ? 'u' : 'v';
	return ops.map((op) => {
		if (op.kind !== 'feature' || !op.loop) return op;
		const c = op.loop.anchors.reduce((s, a) => s + a[k], 0) / op.loop.anchors.length;
		const moves = side === 'max' ? c > mid : c < mid;
		if (!moves) return op;
		return { ...op, loop: { ...op.loop, anchors: op.loop.anchors.map((a) => ({ ...a, [k]: a[k] + delta })) } };
	});
}

/**
 * Apply a port change to a cloned (obj, part) pair using region-preserving stretch
 * for Width / Depth / Height (keeping openings, recesses, walls & bevels their authored size).
 */
export function applyPortInObject(obj, partId, port, value, side = 'max') {
	const o = clone(obj);
	const p = partOf(o, partId);
	if (!p) return o;
	if (port === 'x' || port === 'y' || port === 'z') {
		p.pos['xyz'.indexOf(port)] = value;
		return o;
	}
	const gen = genOp(p);
	const standing = gen?.kind === 'extrude' && partDrawing(o, p)?.standing;
	const [sx, sy, sz] = [p.scale[0], p.scale[standing ? 2 : 1], p.scale[standing ? 1 : 2]];
	if (port === 'height' && gen?.kind === 'extrude') {
		gen.extent = value / sy;
		return o;
	}
	if (port === 'wall') {
		const sh = findOp(p, 'shell');
		if (sh) sh.wall = value;
		return o;
	}
	if (port === 'floor') {
		const sh = findOp(p, 'shell');
		if (sh) sh.floor = value;
		return o;
	}
	if (port === 'bevelTop' || port === 'bevelBottom') {
		const bevel = findOp(p, 'bevel');
		if (bevel) bevel[port === 'bevelTop' ? 'top' : 'bottom'] = value;
		return o;
	}
	const d = drawingOf(o, p.drawingId);
	if (!d) return o;
	const b = drawingBoundsOf(d);
	if (gen?.kind === 'revolve') {
		if (port === 'height') {
			const target = value / sy;
			const mid = (b.v0 + b.v1) / 2;
			const delta = target - (b.v1 - b.v0);
			d.loops = stretchLoops(d.loops, 'v', mid, side === 'max' ? delta : -delta, side);
			return o;
		}
		const targetR = value / (2 * Math.max(sx, sz));
		const curR = Math.max(b.u1, 1e-6);
		const factor = targetR / curR;
		d.loops = d.loops.map((l) => ({
			...l,
			anchors: l.anchors.map((a) => ({
				...a,
				u: a.u * factor,
				...(a.hIn ? { hIn: [a.hIn[0] * factor, a.hIn[1]] } : {}),
				...(a.hOut ? { hOut: [a.hOut[0] * factor, a.hOut[1]] } : {}),
			})),
		}));
		return o;
	}
	const axis = port === 'width' ? 'u' : 'v';
	const sc = axis === 'u' ? sx : sz;
	const target = value / sc;
	const lo = axis === 'u' ? b.u0 : b.v0;
	const hi = axis === 'u' ? b.u1 : b.v1;
	const mid = (lo + hi) / 2;
	const diff = target - (hi - lo);
	const delta = side === 'max' ? diff : -diff;
	d.loops = stretchLoops(d.loops, axis, mid, delta, side);
	p.ops = stretchOps(o, p.ops, axis, mid, delta, side);
	return o;
}

// ---------------------------------------------------------------------------
// Multi-Term Affine Parameters & Bindings

export const PORT_WORDS = {
	x: 'Position X',
	y: 'Position Y',
	z: 'Position Z',
	width: 'Width',
	diameter: 'Diameter',
	depth: 'Depth',
	height: 'Height',
	wall: 'Shell wall',
	floor: 'Shell floor',
	bevelTop: 'Top bevel',
	bevelBottom: 'Bottom bevel',
	count: 'Count',
	spacing: 'Spacing',
	length: 'Span length',
};
export const portWords = (p) => PORT_WORDS[p] || p;

export function paramValues(obj) {
	return Object.fromEntries((obj.params || []).map((p) => [p.id, p.value]));
}

export function exprValue(expr, values) {
	if (!expr) return 0;
	if (expr.kind === 'integer') return Math.round(values[expr.param] ?? 0);
	return (expr.c || 0) + (expr.terms || []).reduce((s, t) => s + t.k * (values[t.param] ?? 0), 0);
}

export function exprWords(obj, expr, exact = false) {
	if (!expr) return '';
	const decimal = (v) => v.toLocaleString('en-US', { useGrouping: false, maximumSignificantDigits: 21 });
	const name = (id) => obj.params.find((p) => p.id === id)?.name || '?';
	if (expr.kind === 'integer') return `= ${name(expr.param)}`;
	const parts = [];
	for (const t of expr.terms || []) {
		const neg = t.k < 0;
		const ak = Math.abs(t.k);
		const term = (exact ? ak === 1 : Math.abs(ak - 1) < 1e-6) ? name(t.param) : `${exact ? decimal(ak) : +ak.toFixed(4)} × ${name(t.param)}`;
		if (!parts.length) parts.push(neg ? `−${term}` : term);
		else parts.push(`${neg ? '−' : '+'} ${term}`);
	}
	if (exact ? !!expr.c : Math.abs(expr.c || 0) > 1e-9) {
		const cStr = exact ? `${decimal(Math.abs(expr.c))} m` : fmtLen(Math.abs(expr.c));
		if (!parts.length) parts.push(expr.c < 0 ? `−${cStr}` : cStr);
		else parts.push(`${expr.c > 0 ? '+' : '−'} ${cStr}`);
	}
	return `= ${parts.join(' ')}`;
}

/**
 * Parse arbitrary multi-term affine expressions:
 *   = Height
 *   = Width - 18 mm
 *   = Width - 2 * Wall
 *   = 0.5 * Height + Gap - 10 mm
 *   = Height / 2
 */
export function parseExpr(obj, text, integer = false) {
	const raw = String(text).replace(/^\s*=\s*/, '').replace(/[−–]/g, '-').replace(/×/g, '*').trim();
	if (!raw) return { error: 'empty', message: 'Type = followed by a parameter, e.g. = Width − 18 mm.' };
	const paramsByLen = obj.params.filter((p) => (p.kind === 'count') === integer).sort((a, b) => b.name.length - a.name.length);
	if (integer) {
		const p = paramsByLen.find((x) => x.name.toLowerCase() === raw.toLowerCase());
		if (!p) return { error: 'unknown', message: `No count parameter “${raw}”.` };
		return { expr: { kind: 'integer', param: p.id } };
	}
	// Tokenize signed additive terms: split on + / - outside leading sign
	// First replace parameter names with safe tokens @P{index}@
	let s = raw;
	const idByToken = {};
	paramsByLen.forEach((p, idx) => {
		const tok = `@P${idx}@`;
		const re = new RegExp(`(^|[^\\w@])(${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=$|[^\\w@])`, 'gi');
		s = s.replace(re, (_, pre) => {
			idByToken[tok] = p.id;
			return `${pre}${tok}`;
		});
	});
	// Split additive clauses
	const compact = s.replace(/\s+/g, '');
	const clauses = compact.match(/[+-]?[^+-]+/g);
	if (!clauses || clauses.join('') !== compact) return { error: 'form', message: 'Write a linear expression like = Width − 2 × Wall or = Height − 18 mm.' };
	const termMap = new Map();
	let c = 0;
	for (const cl of clauses) {
		const sign = cl.startsWith('-') ? -1 : 1;
		const body = cl.replace(/^[+-]/, '');
		const pMatch = body.match(/@P\d+@/);
		if (pMatch) {
			const tok = pMatch[0];
			const pid = idByToken[tok];
			if (!pid) return { error: 'unknown', message: 'Choose an existing parameter.' };
			// Support k*P, P*k, P/k, P
			const m = body.match(/^(?:(\d*\.?\d+)\*)?(@P\d+@)(?:\*(\d*\.?\d+)|\/(\d*\.?\d+))?$/);
			if (!m) return { error: 'form', message: `Could not read “${cl}”. Multiply or divide a parameter by a number, e.g. 2 × Wall.` };
			let k = sign;
			if (m[1]) k *= parseFloat(m[1]);
			if (m[3]) k *= parseFloat(m[3]);
			if (m[4]) {
				const div = parseFloat(m[4]);
				if (!div) return { error: 'div0', message: 'Cannot divide by zero.' };
				k /= div;
			}
			termMap.set(pid, (termMap.get(pid) || 0) + k);
		} else {
			const lv = parseLen(body, 'mm');
			if (lv === null) return { error: 'unknown', message: `Unknown value or unit “${body}”. Choose a compatible parameter or include a length unit.` };
			c += sign * lv;
		}
	}
	const terms = [...termMap.entries()].filter(([, k]) => Math.abs(k) > 1e-9).map(([param, k]) => ({ param, k }));
	if (!terms.length) return { error: 'noparam', message: 'An = expression should reference at least one parameter.' };
	return { expr: { kind: 'affine', c, terms } };
}

export function bindingFor(obj, scope, id, port) {
	return (obj.bindings || []).find((b) => b.target.scope === scope && b.target.id === id && b.target.port === port) || null;
}

export function driversOf(obj, scope, id, port) {
	const t = bindingFor(obj, scope, id, port);
	if (!t) return [];
	if (t.expr.kind === 'integer') return [{ tie: t, param: t.expr.param, k: 1, c: 0 }];
	return (t.expr.terms || []).map((term) => ({ tie: t, param: term.param, k: term.k, c: t.expr.c }));
}

export function dependantsOf(obj, paramId) {
	const ids = new Set();
	for (const b of obj.bindings || []) {
		const uses = b.expr.kind === 'integer' ? b.expr.param === paramId : (b.expr.terms || []).some((t) => t.param === paramId);
		if (uses) ids.add(b.target.scope === 'repeat' ? repeatOf(obj, b.target.id)?.partId : b.target.id);
	}
	return [...ids].filter(Boolean);
}

/** Apply all bound ports across the object to produce an evaluated snapshot (non-mutating). */
export function effectiveObject(obj) {
	if (!obj.bindings?.length) return obj;
	const values = paramValues(obj);
	let cur = obj;
	for (const b of obj.bindings) {
		if (b.target.scope !== 'part') continue;
		const v = exprValue(b.expr, values);
		cur = applyPortInObject(cur, b.target.id, b.target.port, v, 'max');
	}
	return cur;
}

export function effectivePart(obj, part) {
	const eo = effectiveObject(obj);
	return partOf(eo, part.id) || part;
}

export function repeatSpacing(r) {
	return r.mode === 'span' ? (r.count > 1 ? (r.length ?? r.span ?? 0) / (r.count - 1) : 0) : r.spacing;
}

export function effectiveRepeat(obj, r, values = paramValues(obj)) {
	let e = r;
	for (const b of obj.bindings || []) {
		if (b.target.scope !== 'repeat' || b.target.id !== r.id) continue;
		const v = exprValue(b.expr, values);
		e = { ...e, [b.target.port]: b.target.port === 'count' ? Math.max(1, Math.round(v)) : v };
	}
	return e;
}

// ---------------------------------------------------------------------------
// Spec Construction & Truthful Validation

export function pushSpec(obj, part) {
	const d = partDrawing(obj, part);
	const gen = genOp(part);
	const ops = part.ops || [];
	const insets = ops.filter((x) => x.kind === 'inset');
	const recesses = ops.filter((x) => x.kind === 'feature' && x.subkind === 'recess').map((f) => ({ id: f.id, outline: f.loop.anchors, depth: f.depth, pattern: f.pattern }));
	const bosses = ops.filter((x) => x.kind === 'feature' && x.subkind === 'boss').map((f) => ({ id: f.id, outline: f.loop.anchors, height: f.height, pattern: f.pattern }));
	const shell = findOp(part, 'shell');
	const bevelOp = findOp(part, 'bevel');
	const bevel = bevelOp ? { style: bevelOp.style || 'round', top: bevelOp.top || 0, bottom: bevelOp.bottom || 0 } : null;
	return {
		outline: d.loops[0].anchors,
		holes: d.loops.slice(1).map((l) => ({ key: l.key, outline: l.anchors, pattern: l.pattern })),
		extent: gen.extent,
		insets,
		recesses,
		bosses,
		shell,
		bevel,
	};
}

export function validatePart(obj, part) {
	const d = partDrawing(obj, part);
	if (!d || !d.loops?.length) return [{ code: 'too-few-anchors', keys: [] }];
	const gen = genOp(part);
	if (gen?.kind === 'revolve') {
		const shell = findOp(part, 'shell');
		if (shell && d.loops[0].closed !== false) return [{ code: 'shell-closed-profile' }];
		const bevelOp = findOp(part, 'bevel');
		const bevel = bevelOp ? { style: bevelOp.style || 'round', radius: bevelOp.top ?? bevelOp.radius ?? 0 } : null;
		const res = G.evaluateTurn(d.loops[0].anchors, { closed: d.loops[0].closed !== false, shell, bevel });
		return res.issues;
	}
	const outline = d.loops[0];
	if (outline.closed === false) return [{ code: 'open-outline', keys: [] }];
	const holes = [];
	for (const h of d.loops.slice(1)) {
		const rings = G.patternRings(h.anchors.map((a) => [a.u, a.v]), h.pattern);
		rings.forEach((r, i) => holes.push({ key: i ? `${h.key}.${i}` : h.key, outline: i ? h.anchors.map((a, j) => ({ ...a, u: r[j][0], v: r[j][1] })) : h.anchors }));
	}
	for (const f of (part.ops || []).filter((x) => x.kind === 'feature' && x.subkind === 'recess')) {
		const rings = G.patternRings(f.loop.anchors.map((a) => [a.u, a.v]), f.pattern);
		rings.forEach((r, i) => holes.push({ key: i ? `${f.id}.${i}` : f.id, outline: f.loop.anchors.map((a, j) => ({ ...a, u: r[j][0], v: r[j][1] })) }));
	}
	const drawIssues = G.validateDrawing(outline.anchors, holes);
	if (drawIssues.length) return drawIssues;
	if (gen?.kind === 'extrude') return G.validatePushOps(pushSpec(obj, part));
	return [];
}

/**
 * Compute a VERIFIED maximum valid value for a numeric op parameter by binary search.
 * Returns null if no strictly positive valid value can be verified (never promises a bogus fix!).
 */
export function verifiedMaxParam(obj, part, mutator, currentValue) {
	if (!(currentValue > 0)) return null;
	const test = (v) => {
		const copy = clone(part);
		mutator(copy, v);
		return validatePart(obj, copy).length === 0;
	};
	// Find a verified valid lower bracket (handles parts with existing bevels/ops that fail at 0.5 mm)
	let lo = null;
	for (const seed of [0.0005, 0.002, 0.004, 0.006, 0.008, 0.012, 0.02, currentValue * 0.25, currentValue * 0.5]) {
		if (seed < currentValue && test(seed)) {
			lo = seed;
			break;
		}
	}
	if (lo === null) return null;
	let hi = currentValue;
	for (let i = 0; i < 24; i += 1) {
		const mid = (lo + hi) / 2;
		if (test(mid)) lo = mid;
		else hi = mid;
	}
	const clean = Math.floor(lo * 2000) / 2000;
	return clean >= 0.0005 && test(clean) ? clean : null;
}

/** Plain-language recovery guidance for a refused change. Never invents a limit. */
export function issueRemedy(i) {
	if (!i) return '';
	if (i.code === 'shell-wall-too-thick') {
		if (i.why === 'axis' || i.why === 'fold') return 'Reduce the wall, or widen the narrowest part of the silhouette.';
		return 'Reduce the wall, or give the outline more room.';
	}
	if (i.code === 'shell-floor-too-thick') return 'Reduce the floor thickness.';
	if (i.code === 'bevel-too-large') {
		if (i.why === 'wall') return 'Reduce the bevel, or thicken the shell wall first.';
		if (i.why === 'hole') return 'Reduce the bevel, or move the opening away from the edge.';
		return 'Reduce the bevel amount.';
	}
	if (i.code === 'inset-too-large') return 'Reduce the offset until the inner boundary stays inside the face.';
	if (i.code === 'recess-too-deep') return 'Reduce the depth so it stays short of the far face.';
	if (i.code === 'crosses-centre-line') return 'Keep every silhouette point on one side of the centre line.';
	if (i.code === 'open-outline') return 'Close the outline before making a solid.';
	return '';
}

export function issueWords(i) {
	if (!i) return 'invalid geometry';
	if (i.code === 'shell-wall-too-thick') {
		if (i.why === 'axis') return i.neckRadius ? `the wall is wider than the narrowest part of this body (${fmtLen(i.neckRadius)} radius)` : 'the wall is wider than the narrowest part of this body';
		if (i.why === 'fold') return 'wall folds into itself along a tight curve';
		return 'wall is thicker than the body allows';
	}
	if (i.code === 'shell-floor-too-thick') return i.limit ? `floor exceeds body height (max ${fmtLen(i.limit)})` : 'floor is thicker than the body height';
	if (i.code === 'shell-wall-too-thin') return 'wall must be greater than 0 mm';
	if (i.code === 'shell-floor-too-thin') return 'floor must be greater than 0 mm';
	if (i.code === 'bevel-too-large') {
		if (i.why === 'wall') return i.limit ? `bevel exceeds the shell wall (max ${fmtLen(i.limit)})` : 'bevel exceeds the shell wall thickness';
		if (i.why === 'both-thickness') return 'top and bottom bevels together exceed part thickness';
		if (i.why === 'thickness') return i.limit ? `bevel exceeds part height (max ${fmtLen(i.limit)})` : 'bevel exceeds part height';
		if (i.why === 'hole') return 'bevel reaches an opening or recess';
		return 'bevel is wider than the outline allows';
	}
	if (i.code === 'inset-too-large') return 'inset is wider than the face allows';
	const map = {
		'shell-closed-profile': 'Shell needs an open turned silhouette',
		'shell-bottom-features': 'bottom Shell needs a profile without through-holes, inset or recessed features',
		'too-few-anchors': 'needs at least three anchors',
		'edge-too-short': 'two anchors sit closer than 1 mm',
		'self-intersecting': 'the outline crosses itself',
		'zero-area': 'the outline has zero area',
		'hole-outside': 'an opening leaves the outline',
		'hole-touching': 'an opening touches another opening or the outer edge',
		'hole-nesting': 'an opening sits inside another opening',
		'too-many-holes': 'at most eight openings and recesses per drawing',
		'too-many-vertices': 'at most 256 anchors per drawing',
		'out-of-range': 'an anchor is outside the ±50 m working limit',
		'crosses-centre-line': 'the silhouette crosses the centre line',
		'recess-too-deep': 'the recess reaches or passes through the far face',
		'extent-too-small': 'thickness must be at least 1 mm',
		'open-outline': 'a solid extrusion needs a closed outline',
	};
	return map[i.code] || i.code;
}

// ---------------------------------------------------------------------------
// Mesh Evaluation & Caching

const meshCache = new Map();

function standUpMesh(mesh) {
	if (!mesh) return null;
	const pos = new Float32Array(mesh.positions.length);
	const nor = new Float32Array(mesh.normals.length);
	for (let i = 0; i < mesh.positions.length; i += 3) {
		pos[i] = mesh.positions[i];
		pos[i + 1] = mesh.positions[i + 2];
		pos[i + 2] = mesh.positions[i + 1];
		nor[i] = mesh.normals[i];
		nor[i + 1] = mesh.normals[i + 2];
		nor[i + 2] = mesh.normals[i + 1];
	}
	const idx = new Uint32Array(mesh.indices.length);
	for (let i = 0; i < mesh.indices.length; i += 3) {
		idx[i] = mesh.indices[i];
		idx[i + 1] = mesh.indices[i + 2];
		idx[i + 2] = mesh.indices[i + 1];
	}
	const b = mesh.bounds;
	return {
		positions: pos,
		normals: nor,
		indices: idx,
		bounds: {
			min: [b.min[0], b.min[2], b.min[1]],
			max: [b.max[0], b.max[2], b.max[1]],
		},
	};
}

export function partMesh(obj, part) {
	const d = partDrawing(obj, part);
	if (!d || !d.loops?.length) return null;
	const key = JSON.stringify([d.loops, d.standing, part.ops]);
	let mesh = meshCache.get(key);
	if (mesh !== undefined) return mesh;
	const gen = genOp(part);
	try {
		if (gen?.kind === 'extrude') {
			mesh = G.pushedMesh(pushSpec(obj, part));
			if (mesh && d.standing) mesh = standUpMesh(mesh);
		} else if (gen?.kind === 'revolve') {
			const shell = findOp(part, 'shell');
			const bevelOp = findOp(part, 'bevel');
			const bevel = bevelOp ? { style: bevelOp.style || 'round', radius: bevelOp.top ?? bevelOp.radius ?? 0 } : null;
			const t = G.evaluateTurn(d.loops[0].anchors, { closed: d.loops[0].closed !== false, shell, bevel });
			mesh = t.meridian.length >= 3 && !t.issues.length ? G.turnedMesh(t.meridian) : null;
		} else {
			mesh = null;
		}
	} catch {
		mesh = null;
	}
	if (meshCache.size > 600) meshCache.clear();
	meshCache.set(key, mesh);
	return mesh;
}

export function drawingMesh(d) {
	if (!d || d.spatial || !d.loops?.length || d.loops[0].closed === false || d.loops[0].anchors.length < 3) return null;
	const key = 'flat:' + JSON.stringify([d.loops, d.standing]);
	let mesh = meshCache.get(key);
	if (mesh !== undefined) return mesh;
	try {
		mesh = G.flatMesh(d.loops[0].anchors, d.loops.slice(1).map((l) => ({ outline: l.anchors })));
		if (mesh && d.standing) mesh = standUpMesh(mesh);
	} catch {
		mesh = null;
	}
	meshCache.set(key, mesh);
	return mesh;
}

/**
 * Evaluate the complete ObjectDef into renderable items:
 *  - Parts (and Repeat members), composed through nested Group world matrices
 *  - Standalone Drawings (pickable flat cards or 3D spatial paths)
 */
export function evaluate(obj) {
	const eo = effectiveObject(obj);
	const values = paramValues(eo);
	const items = [];
	for (const part of eo.parts) {
		const mesh = partMesh(eo, part);
		const model = entityWorldMatrix(eo, part);
		const draw = partDrawing(eo, part);
		items.push({ kind: 'part', key: part.id, partId: part.id, member: null, part, drawing: draw, mesh, model });
		for (const r0 of eo.repeats.filter((r) => r.partId === part.id)) {
			const r = effectiveRepeat(eo, r0, values);
			const step = repeatSpacing(r);
			const ax = AXES.indexOf(r.axis);
			const parentM = part.parentId ? groupWorldMatrix(eo, part.parentId) : M.identity();
			for (let i = 1; i < r.count; i += 1) {
				const mid = r.members[i - 1];
			if (mid === undefined) continue;
				if (r.suppressed.includes(mid)) continue;
				const pos = [...part.pos];
				pos[ax] += step * i * (r.dir || 1);
				const mModel = M.multiply(parentM, M.compose(pos, part.rot, part.scale));
				items.push({ kind: 'part', key: `${r.id}:${mid}`, partId: part.id, repeatId: r.id, member: mid, index: i, part: { ...part, pos }, drawing: draw, mesh, model: mModel });
			}
		}
	}
	for (const d of eo.drawings) {
		if (!d.standalone) continue;
		const mesh = drawingMesh(d);
		const model = M.compose(d.pos, d.rot, d.scale);
		items.push({ kind: 'drawing', key: d.id, drawingId: d.id, drawing: d, mesh, model });
	}
	return { items, values, effective: eo };
}

export function itemBounds(it) {
	if (!it.mesh) {
		if (it.kind === 'drawing' && it.drawing) {
			const b = drawingBoundsOf(it.drawing);
			const pts = it.drawing.spatial && it.drawing.pts3d?.length
				? G.path3DOf(it.drawing.pts3d, false)
				: it.drawing.standing
					? [[b.u0, b.v0, 0], [b.u1, b.v1, 0]]
					: [[b.u0, 0, b.v0], [b.u1, 0, b.v1]];
			const out = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
			for (const q of pts) {
				const p = M.transformPoint(it.model, q);
				for (let k = 0; k < 3; k += 1) {
					out.min[k] = Math.min(out.min[k], p[k]);
					out.max[k] = Math.max(out.max[k], p[k]);
				}
			}
			return Number.isFinite(out.min[0]) ? out : null;
		}
		return null;
	}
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
	return b || { min: [-0.25, 0, -0.25], max: [0.25, 0.25, 0.25] };
}

export function groupBounds(obj, groupId) {
	const ev = evaluate(obj);
	const memberIds = new Set(partsInGroup(obj, groupId).map((p) => p.id));
	let b = null;
	for (const it of ev.items) {
		if (!memberIds.has(it.partId)) continue;
		const ib = itemBounds(it);
		if (!ib) continue;
		if (!b) b = { min: [...ib.min], max: [...ib.max] };
		else for (let k = 0; k < 3; k += 1) {
			b.min[k] = Math.min(b.min[k], ib.min[k]);
			b.max[k] = Math.max(b.max[k], ib.max[k]);
		}
	}
	return b;
}

// ---------------------------------------------------------------------------
// Pure Operations

const ok = (obj, label, extra = {}) => ({ ok: true, obj, label, ...extra });
const refuse = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

function syncLinked(o, part) {
	if (!part.link) return;
	const srcDraw = drawingOf(o, part.drawingId);
	for (const other of o.parts) {
		if (other.link !== part.link || other.id === part.id) continue;
		other.ops = clone(part.ops);
		other.finish = part.finish;
		const od = drawingOf(o, other.drawingId);
		if (od && srcDraw && od.id !== srcDraw.id) {
			od.loops = clone(srcDraw.loops);
			od.nextKey = srcDraw.nextKey;
		}
	}
}

export function tiesOn(obj, partId, ports) {
	return (obj.bindings || []).filter((b) => b.target.scope === 'part' && b.target.id === partId && ports.includes(b.target.port));
}

export function validateAndCommitPart(o, part, label) {
	const eo = effectiveObject(o);
	const ep = partOf(eo, part.id);
	const issues = validatePart(eo, ep);
	if (issues.length) return { ok: false, held: true, part: clone(part), drawing: clone(drawingOf(o, part.drawingId)), issues, label };
	syncLinked(o, part);
	return ok(o, label, { partId: part.id });
}

// --- References ---

export function addRef(obj, ref, label) {
	const o = clone(obj);
	o.refs.push(ref);
	return ok(o, label || `Add ${ref.kind === 'axis' ? 'axis' : 'plane'}`, { refId: ref.id });
}

export function removeRef(obj, refId) {
	const o = clone(obj);
	o.refs = o.refs.filter((r) => r.id !== refId);
	return ok(o, 'Delete reference');
}

// --- Drawings ---

export function addDrawing(obj, drawing, label = 'Draw') {
	const o = clone(obj);
	o.drawings.push(clone(drawing));
	return ok(o, label, { drawingId: drawing.id });
}

export function removeDrawing(obj, drawingId) {
	const usedBy = obj.parts.filter((p) => p.drawingId === drawingId);
	if (usedBy.length) return refuse('drawing-in-use', `Used by ${usedBy.map((p) => p.name).join(', ')}. Delete the body first, or detach its drawing.`);
	const o = clone(obj);
	o.drawings = o.drawings.filter((d) => d.id !== drawingId);
	return ok(o, 'Delete drawing');
}

export function setDrawingLoops(obj, targetId, isPart, newLoops, nextKey, label = 'Edit drawing') {
	const o = clone(obj);
	if (!isPart) {
		const d = drawingOf(o, targetId);
		if (!d) return refuse('missing', 'Drawing not found.');
		d.loops = clone(newLoops);
		if (nextKey) d.nextKey = nextKey;
		return ok(o, label, { drawingId: d.id });
	}
	const p = partOf(o, targetId);
	if (!p) return refuse('missing', 'Part not found.');
	const gen = genOp(p);
	const sizeTies = tiesOn(obj, p.id, ['width', 'depth', 'diameter', ...(gen?.kind === 'revolve' ? ['height'] : [])]);
	if (sizeTies.length) {
		return refuse('tie-owns-size', `${portWords(sizeTies[0].target.port)} of ${p.name} is driven by ${exprWords(obj, sizeTies[0].expr)}. Change the tie or make it independent first.`, { ties: sizeTies.map((t) => t.id) });
	}
	const d = drawingOf(o, p.drawingId);
	d.loops = clone(newLoops);
	if (nextKey) d.nextKey = nextKey;
	return validateAndCommitPart(o, p, label);
}

/** Promote an implicitly-owned part drawing to standalone so it can be reused by other ops. */
export function promoteDrawing(obj, partId) {
	const o = clone(obj);
	const p = partOf(o, partId);
	const d = p && drawingOf(o, p.drawingId);
	if (!d) return refuse('missing', 'Drawing not found.');
	d.standalone = true;
	d.pos = [...p.pos];
	d.rot = [...p.rot];
	return ok(o, `Share drawing of ${p.name}`, { drawingId: d.id });
}

// --- Extrude / Push-Pull / Inset / Features ---

export function extrudeDrawing(obj, drawingId, extent, { keepStandalone = false, name = null, finish = 'oak' } = {}) {
	if (obj.parts.length >= LIMITS.parts) return refuse('too-many-parts', 'An object holds at most 128 parts.');
	const o = clone(obj);
	const d = drawingOf(o, drawingId);
	if (!d) return refuse('missing', 'Drawing not found.');
	if (d.loops[0].closed === false) return refuse('open-outline', 'Close the outline before extruding it into a solid.');
	const useId = keepStandalone ? (() => { const copy = clone(d); copy.id = freshId('drw'); copy.standalone = false; o.drawings.push(copy); return copy.id; })() : d.id;
	if (!keepStandalone) d.standalone = false;
	const part = newPart(name || d.name || 'Part', {
		pos: [...d.pos],
		rot: [...d.rot],
		scale: [...(d.scale || [1, 1, 1])],
		finish,
		drawingId: useId,
		ops: [{ id: freshId('op'), kind: 'extrude', drawingId: useId, extent }],
	});
	o.parts.push(part);
	return validateAndCommitPart(o, part, `Push/Pull ${fmtLen(extent)}`);
}

export function setExtrudeExtent(obj, partId, extent, label) {
	const o = clone(obj);
	const p = partOf(o, partId);
	const gen = genOp(p);
	if (!gen || gen.kind !== 'extrude') return refuse('wrong-kind', 'This body is not extruded.');
	if (tiesOn(obj, partId, ['height']).length) {
		const t = tiesOn(obj, partId, ['height'])[0];
		return refuse('tie-owns-size', `Height of ${p.name} is driven by ${exprWords(obj, t.expr)}.`, { ties: [t.id] });
	}
	gen.extent = Math.max(LIMITS.minSpacing, extent);
	return validateAndCommitPart(o, p, label || `Push/Pull ${fmtLen(extent)}`);
}

/** The inset-derived region owned by this body, if any (an editable offset relationship). */
export function offsetRegionOf(obj, partId) {
	return (obj.drawings || []).find((d) => d.offsetOf?.partId === partId) || null;
}

/**
 * Compute the boundary derived from a host body's top outline at `amount` offset.
 * Never mutates; invalid offsets report a local reason instead of disappearing.
 */
export function insetBoundary(obj, partId, amount) {
	const p = partOf(obj, partId);
	if (!p) return { ok: false, message: 'Part not found.' };
	if (genOp(p)?.kind !== 'extrude') return { ok: false, message: 'Inset needs a planar face of an extruded body.' };
	const hd = drawingOf(obj, p.drawingId);
	if (!hd?.loops?.length) return { ok: false, message: 'This body has no drawing to offset.' };
	if (!(amount >= 0)) return { ok: false, message: 'The offset must be zero or greater.' };
	const outer = G.ringOf(hd.loops[0].anchors).points;
	const off = G.offsetRing(outer, -amount).points;
	const cross = G.ringCrossing(off, true);
	// An oversized offset can invert a narrow face and still yield a simple ring that
	// lands inside it, so the boundary must also keep its distance from the outer ring.
	const outside = off.find((q) => !G.pointInRing(q, outer) || G.ringDistance(q, outer) < amount * 0.9);
	if (cross || outside || G.signedArea(off) <= 1e-6) {
		return {
			ok: false,
			message: amount <= 1e-4 ? 'Increase the offset to create an inner boundary.' : 'The face is too small for this offset — decrease it.',
			at: cross ? G.intersectionPoint(off, cross) : outside || off[0],
			points: off,
		};
	}
	return { ok: true, points: off, host: p, outline: hd.loops[0] };
}

/**
 * Inset accepts an inner boundary derived from a body's face and leaves it as a
 * selectable region. It creates no recess and no volume of its own.
 */
export function insetRegion(obj, partId, amount, label) {
	const o = clone(obj);
	const b = insetBoundary(o, partId, amount);
	if (!b.ok) return refuse('inset-too-large', b.message, b.at ? { at: b.at } : {});
	const host = b.host;
	const us = b.points.map((q) => q[0]);
	const vs = b.points.map((q) => q[1]);
	const cu = (Math.min(...us) + Math.max(...us)) / 2;
	const cv = (Math.min(...vs) + Math.max(...vs)) / 2;
	const anchors = b.points.map((q, i) => A(i + 1, q[0] - cu, q[1] - cv, false));
	const gen = genOp(host);
	const origin = M.transformPoint(entityWorldMatrix(o, host), [cu, gen.extent + 0.0002, cv]).slice(0, 3);
	const existing = offsetRegionOf(o, partId);
	if (existing) {
		existing.pos = origin;
		existing.rot = [...host.rot];
		existing.standing = false;
		existing.spatial = false;
		existing.host = { partId, face: 'top' };
		existing.loops = [{ key: 100, closed: true, anchors }];
		existing.nextKey = 101 + anchors.length;
		existing.offsetOf = { partId, amount };
		existing.name = `${host.name} inset`;
		return ok(o, label || `Inset ${fmtLen(amount)}`, { drawingId: existing.id, partId });
	}
	const d = newDrawing(`${host.name} inset`, {
		pos: origin,
		rot: [...host.rot],
		standing: false,
		host: { partId, face: 'top' },
		standalone: true,
		loops: [{ key: 100, closed: true, anchors }],
	});
	d.offsetOf = { partId, amount };
	d.insetRegion = true;
	o.drawings.push(d);
	return ok(o, label || `Inset ${fmtLen(amount)}`, { drawingId: d.id, partId });
}

export function addOrUpdateInset(obj, partId, amount, depth = 0, label) {
	const o = clone(obj);
	const p = partOf(o, partId);
	if (genOp(p)?.kind !== 'extrude') return refuse('wrong-kind', 'Inset applies to planar extruded faces.');
	let op = findOp(p, 'inset');
	if (!op) {
		op = { id: freshId('op'), kind: 'inset', face: 'top', amount, depth };
		p.ops.push(op);
	} else {
		op.amount = amount;
		if (depth !== undefined) op.depth = depth;
	}
	return validateAndCommitPart(o, p, label || `Inset ${fmtLen(amount)}`);
}

export function regionToFeature(obj, drawingId, hostId, subkind, amount) {
	const o = clone(obj);
	const drw = drawingOf(o, drawingId);
	const host = partOf(o, hostId);
	if (!drw || !host || genOp(host)?.kind !== 'extrude') return refuse('host-not-pushed', 'Only an extruded body accepts a hosted recess, join or through cut.');
	const hd = drawingOf(o, host.drawingId);
	// Convert drawing's anchors from drawing-local frame into host-local frame
	const hmInv = M.invert(entityWorldMatrix(o, host));
	const dm = M.compose(drw.pos, drw.rot, drw.scale);
	const toHost = M.multiply(hmInv, dm);
	const mapped = drw.loops[0].anchors.map((a) => {
		const p3 = M.transformPoint(toHost, [a.u, 0, a.v]);
		const hIn = a.hIn ? (() => { const q = M.transformDir(toHost, [a.hIn[0], 0, a.hIn[1]]); return [q[0], q[2]]; })() : null;
		const hOut = a.hOut ? (() => { const q = M.transformDir(toHost, [a.hOut[0], 0, a.hOut[1]]); return [q[0], q[2]]; })() : null;
		return A(a.key, p3[0], p3[2], a.smooth, hIn, hOut, a.broken);
	});
	let label;
	if (subkind === 'through') {
		const key = nextKeyOf(hd);
		hd.loops.push({ key, closed: true, through: true, anchors: mapped.map((a, i) => ({ ...a, key: key + 1 + i })) });
		hd.nextKey = key + 1 + mapped.length;
		label = 'Cut through';
	} else {
		const f = { id: freshId('feat'), kind: 'feature', subkind, face: 'top', loop: { key: nextKeyOf(hd), anchors: mapped }, ...(subkind === 'recess' ? { depth: amount } : { height: amount }) };
		host.ops.push(f);
		label = subkind === 'recess' ? `Recess ${fmtLen(amount)}` : `Join ${fmtLen(amount)}`;
	}
	o.drawings = o.drawings.filter((d) => d.id !== drawingId);
	return validateAndCommitPart(o, host, label);
}

export function setFeatureAmount(obj, partId, featId, value, label) {
	const o = clone(obj);
	const p = partOf(o, partId);
	const f = (p.ops || []).find((x) => x.id === featId);
	if (!f) return refuse('missing', 'Feature not found.');
	if (f.subkind === 'recess') f.depth = value;
	else f.height = value;
	return validateAndCommitPart(o, p, label || `${f.subkind === 'recess' ? 'Recess' : 'Join'} ${fmtLen(value)}`);
}

export function setHolePattern(obj, partId, loopKey, pattern, label) {
	const o = clone(obj);
	const p = partOf(o, partId);
	const d = drawingOf(o, p.drawingId);
	const l = d.loops.find((x) => x.key === loopKey);
	if (!l) return refuse('missing', 'Opening not found.');
	l.pattern = pattern;
	return validateAndCommitPart(o, p, label);
}

export function setFeaturePattern(obj, partId, featId, pattern, label) {
	const o = clone(obj);
	const p = partOf(o, partId);
	const f = (p.ops || []).find((x) => x.id === featId);
	if (!f) return refuse('missing', 'Feature not found.');
	f.pattern = pattern;
	return validateAndCommitPart(o, p, label);
}

// --- Turn (Revolve) ---

export function revolveSilhouette(obj, axisPos, yaw, pts, { name = 'Turned body', finish = 'clay', closed = false } = {}) {
	if (obj.parts.length >= LIMITS.parts) return refuse('too-many-parts', 'An object holds at most 128 parts.');
	// Allow user to draw on either side of centre line; only refuse if points span BOTH sides!
	const hasPos = pts.some((p) => p[0] > 1e-6);
	const hasNeg = pts.some((p) => p[0] < -1e-6);
	if (hasPos && hasNeg) {
		const negPt = pts.find((p) => p[0] < -1e-6);
		return refuse('crosses-centre-line', 'The silhouette crosses the centre line. Keep every point on one side of the axis.', { at: [negPt[0], negPt[1]] });
	}
	const flipSide = hasNeg && !hasPos;
	const anchors = pts.map((p, i) => A(i + 1, flipSide ? -p[0] : p[0], p[1], !!p[2]));
	const o = clone(obj);
	const drw = newDrawing(`${name} silhouette`, {
		pos: [...axisPos],
		rot: [0, yaw, 0],
		standing: true,
		standalone: false,
		loops: [{ key: 100, closed, anchors }],
	});
	o.drawings.push(drw);
	const part = newPart(name, {
		pos: [...axisPos],
		rot: [0, yaw, 0],
		finish,
		drawingId: drw.id,
		ops: [{ id: freshId('op'), kind: 'revolve', drawingId: drw.id }],
	});
	o.parts.push(part);
	const issues = validatePart(o, part);
	if (issues.length) return refuse(issues[0].code, issueWords(issues[0]), { issues });
	return ok(o, `Turn · ${name}`, { partId: part.id });
}

/** Drawing-first Turn: revolve an existing standalone standing drawing about its local Y axis (or given axis). */
export function revolveDrawing(obj, drawingId, { name = null, finish = 'clay' } = {}) {
	const d = drawingOf(obj, drawingId);
	if (!d) return refuse('missing', 'Drawing not found.');
	const pts = d.loops[0].anchors.map((a) => [a.u, a.v, a.smooth]);
	const res = revolveSilhouette(obj, d.pos, d.rot[1] || 0, pts, { name: name || d.name, finish, closed: d.loops[0].closed !== false });
	if (res.ok) res.obj.drawings = res.obj.drawings.filter((x) => x.id !== drawingId);
	return res;
}

// --- Universal Shell (works on BOTH pushed bodies AND turned bodies!) ---

export function setShell(obj, partId, patch, label) {
	const o = clone(obj);
	const p = partOf(o, partId);
	if (!p) return refuse('missing', 'Part not found.');
	let sh = findOp(p, 'shell');
	if (patch === null) {
		p.ops = p.ops.filter((x) => x.kind !== 'shell');
		return validateAndCommitPart(o, p, 'Remove shell');
	}
	if (!sh) {
		sh = { id: freshId('op'), kind: 'shell', openFaces: ['top'], wall: 0.006, floor: 0.008, ...patch };
		p.ops.push(sh);
	} else {
		Object.assign(sh, patch);
	}
	return validateAndCommitPart(o, p, label || `Shell · wall ${fmtLen(sh.wall)}`);
}

// --- Universal Bevel (Round / Chamfer on BOTH pushed AND turned/shelled bodies!) ---

export function setBevel(obj, partId, patch, label) {
	const o = clone(obj);
	const p = partOf(o, partId);
	if (!p) return refuse('missing', 'Part not found.');
	if (patch === null) {
		p.ops = p.ops.filter((x) => x.kind !== 'bevel');
		return validateAndCommitPart(o, p, 'Remove bevel');
	}
	let be = findOp(p, 'bevel');
	if (!be) {
		be = { id: freshId('op'), kind: 'bevel', style: 'round', top: 0, bottom: 0, ...patch };
		p.ops.push(be);
	} else {
		Object.assign(be, patch);
	}
	if ((be.top || 0) <= 0 && (be.bottom || 0) <= 0) p.ops = p.ops.filter((x) => x.id !== be.id);
	const which = patch.bottom !== undefined ? 'bottom' : 'top';
	const val = which === 'bottom' ? be.bottom : be.top;
	return validateAndCommitPart(o, p, label || `${be.style === 'chamfer' ? 'Chamfer' : 'Round'} ${which} ${fmtLen(val || 0)}`);
}

export function removeOp(obj, partId, opId) {
	const o = clone(obj);
	const p = partOf(o, partId);
	if (!p) return refuse('missing', 'Part not found.');
	const idx = p.ops.findIndex((x) => x.id === opId);
	if (idx <= 0) return refuse('cannot-remove-gen', 'Cannot remove the base generator; delete the part instead.');
	const removed = p.ops[idx];
	const ports = removed.kind === 'shell' ? ['wall', 'floor'] : removed.kind === 'bevel' ? ['bevelTop', 'bevelBottom'] : [];
	o.bindings = o.bindings.filter((b) => b.target.scope !== 'part' || b.target.id !== partId || !ports.includes(b.target.port));
	p.ops.splice(idx, 1);
	return validateAndCommitPart(o, p, `Remove ${removed.kind}`);
}

// --- Transforms (Move, Rotate, Scale on Parts, Groups, Drawings, Refs) ---

export function setEntityTransform(obj, kind, id, { pos, rot, scale }, label = 'Transform') {
	const o = clone(obj);
	if (kind === 'part') {
		const p = partOf(o, id);
		if (!p) return refuse('missing', 'Part not found.');
		if (pos) {
			const tied = tiesOn(obj, id, ['x', 'y', 'z']).filter((b) => Math.abs(pos['xyz'.indexOf(b.target.port)] - p.pos['xyz'.indexOf(b.target.port)]) > 1e-6);
			if (tied.length) return refuse('port-bound', `${portWords(tied[0].target.port)} of ${p.name} is driven by ${exprWords(obj, tied[0].expr)}.`, { ties: tied.map((t) => t.id) });
			p.pos = [...pos];
		}
		if (rot) p.rot = [...rot];
		if (scale) p.scale = scale.map((s) => M.clamp(s, G.LIMITS.minScale, G.LIMITS.maxScale));
		return ok(o, label);
	}
	if (kind === 'group') {
		const g = groupOf(o, id);
		if (!g) return refuse('missing', 'Group not found.');
		if (pos) g.pos = [...pos];
		if (rot) g.rot = [...rot];
		if (scale) g.scale = scale.map((s) => M.clamp(s, G.LIMITS.minScale, G.LIMITS.maxScale));
		return ok(o, label);
	}
	if (kind === 'drawing') {
		const d = drawingOf(o, id);
		if (!d) return refuse('missing', 'Drawing not found.');
		if (pos) d.pos = [...pos];
		if (rot) d.rot = [...rot];
		if (scale) d.scale = [...scale];
		return ok(o, label);
	}
	if (kind === 'ref') {
		const r = refOf(o, id);
		if (!r) return refuse('missing', 'Reference not found.');
		if (pos) r.pos = [...pos];
		if (rot) r.rot = [...rot];
		return ok(o, label);
	}
	return refuse('unknown-kind', 'Unsupported selection.');
}

// --- Nested Grouping & Reparenting ---

export function groupItems(obj, items, name = 'Group') {
	// items: [{ kind: 'part'|'group', id }]
	const valid = items.filter((x) => (x.kind === 'part' ? partOf(obj, x.id) : groupOf(obj, x.id)));
	if (!valid.length) return refuse('empty-group', 'Select one or more parts or groups to group.');
	const o = clone(obj);
	// Common parent = parent of first item
	const firstEnt = valid[0].kind === 'part' ? partOf(o, valid[0].id) : groupOf(o, valid[0].id);
	const commonParent = firstEnt.parentId || null;
	// Compute meaningful pivot = base-center of all selected items in world space
	const ev = evaluate(o);
	let min = [Infinity, Infinity, Infinity];
	let max = [-Infinity, -Infinity, -Infinity];
	const allPartIds = new Set();
	for (const x of valid) {
		if (x.kind === 'part') allPartIds.add(x.id);
		else for (const p of partsInGroup(o, x.id)) allPartIds.add(p.id);
	}
	for (const it of ev.items) {
		if (!allPartIds.has(it.partId)) continue;
		const ib = itemBounds(it);
		if (!ib) continue;
		for (let k = 0; k < 3; k += 1) {
			min[k] = Math.min(min[k], ib.min[k]);
			max[k] = Math.max(max[k], ib.max[k]);
		}
	}
	const worldPivot = Number.isFinite(min[0]) ? [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2] : [...firstEnt.pos];
	const parentM = commonParent ? groupWorldMatrix(o, commonParent) : M.identity();
	const localPivot = M.transformPoint(M.invert(parentM), worldPivot).slice(0, 3);
	const grp = { id: freshId('grp'), name, parentId: commonParent, pos: localPivot, rot: [0, 0, 0], scale: [1, 1, 1] };
	o.groups.push(grp);
	const grpWorldM = M.multiply(parentM, M.compose(grp.pos, grp.rot, grp.scale));
	const grpWorldInv = M.invert(grpWorldM);
	// Reparent every item preserving exact world pose!
	for (const x of valid) {
		const ent = x.kind === 'part' ? partOf(o, x.id) : groupOf(o, x.id);
		const wm = entityWorldMatrix(obj, x.kind === 'part' ? partOf(obj, x.id) : groupOf(obj, x.id));
		const rel = M.decomposeTRS(M.multiply(grpWorldInv, wm));
		ent.parentId = grp.id;
		ent.pos = rel.pos;
		ent.rot = rel.rot;
		ent.scale = rel.scale;
	}
	return ok(o, `Group ${name}`, { groupId: grp.id });
}

export function ungroup(obj, groupId) {
	const g = groupOf(obj, groupId);
	if (!g) return refuse('missing', 'Group not found.');
	const o = clone(obj);
	const newParent = g.parentId || null;
	const newParentInv = newParent ? M.invert(groupWorldMatrix(obj, newParent)) : M.identity();
	for (const p of o.parts.filter((x) => x.parentId === groupId)) {
		const wm = entityWorldMatrix(obj, partOf(obj, p.id));
		const rel = M.decomposeTRS(M.multiply(newParentInv, wm));
		p.parentId = newParent;
		p.pos = rel.pos;
		p.rot = rel.rot;
		p.scale = rel.scale;
	}
	for (const cg of o.groups.filter((x) => x.parentId === groupId)) {
		const wm = entityWorldMatrix(obj, groupOf(obj, cg.id));
		const rel = M.decomposeTRS(M.multiply(newParentInv, wm));
		cg.parentId = newParent;
		cg.pos = rel.pos;
		cg.rot = rel.rot;
		cg.scale = rel.scale;
	}
	o.groups = o.groups.filter((x) => x.id !== groupId);
	return ok(o, `Ungroup ${g.name}`);
}

export function reparent(obj, kind, id, newParentId) {
	if (kind === 'group' && (id === newParentId || isDescendantGroup(obj, newParentId, id))) {
		return refuse('cycle', 'Cannot move a group inside itself.');
	}
	const o = clone(obj);
	const ent = kind === 'part' ? partOf(o, id) : groupOf(o, id);
	if (!ent) return refuse('missing', 'Item not found.');
	if (ent.parentId === newParentId) return ok(o, 'No change');
	const origEnt = kind === 'part' ? partOf(obj, id) : groupOf(obj, id);
	const wm = entityWorldMatrix(obj, origEnt);
	const parentInv = newParentId ? M.invert(groupWorldMatrix(obj, newParentId)) : M.identity();
	const rel = M.decomposeTRS(M.multiply(parentInv, wm));
	ent.parentId = newParentId || null;
	ent.pos = rel.pos;
	ent.rot = rel.rot;
	ent.scale = rel.scale;
	return ok(o, `Move ${ent.name} in hierarchy`);
}

// --- Parts Lifecycle: Duplicate, Linked Copy, Make Independent, Delete, Finish, Rename ---

export function duplicatePart(obj, partId, offset = [0.1, 0, 0]) {
	const src = partOf(obj, partId);
	if (!src) return refuse('missing', 'Part not found.');
	const o = clone(obj);
	const srcDraw = drawingOf(o, src.drawingId);
	const newDraw = clone(srcDraw);
	newDraw.id = freshId('drw');
	newDraw.standalone = false;
	o.drawings.push(newDraw);
	const copy = clone(src);
	copy.id = freshId('part');
	copy.name = `${src.name} copy`;
	copy.link = null;
	copy.drawingId = newDraw.id;
	copy.ops = copy.ops.map((op) => ({ ...op, id: freshId('op'), ...(op.drawingId ? { drawingId: newDraw.id } : {}) }));
	copy.pos = M.v3.add(src.pos, offset);
	o.parts.push(copy);
	return ok(o, `Duplicate ${src.name}`, { partId: copy.id });
}

export function linkedCopy(obj, partId, offset = [0.1, 0, 0]) {
	const o = clone(obj);
	const src = partOf(o, partId);
	if (!src) return refuse('missing', 'Part not found.');
	if (!src.link) {
		src.link = freshId('link');
		o.links.push({ id: src.link, name: src.name });
	}
	const srcDraw = drawingOf(o, src.drawingId);
	const newDraw = clone(srcDraw);
	newDraw.id = freshId('drw');
	newDraw.standalone = false;
	o.drawings.push(newDraw);
	const copy = clone(src);
	copy.id = freshId('part');
	copy.name = `${src.name.replace(/ \d+$/, '')} ${o.parts.filter((p) => p.link === src.link).length + 1}`;
	copy.drawingId = newDraw.id;
	copy.ops = copy.ops.map((op) => ({ ...op, id: freshId('op'), ...(op.drawingId ? { drawingId: newDraw.id } : {}) }));
	copy.pos = M.v3.add(src.pos, offset);
	o.parts.push(copy);
	return ok(o, `Linked copy of ${src.name}`, { partId: copy.id });
}

export function makeIndependent(obj, partId) {
	const o = clone(obj);
	const p = partOf(o, partId);
	if (!p) return refuse('missing', 'Part not found.');
	const link = p.link;
	p.link = null;
	const rest = o.parts.filter((x) => x.link === link);
	if (rest.length <= 1) {
		for (const r of rest) r.link = null;
		o.links = o.links.filter((l) => l.id !== link);
	}
	return ok(o, `Make ${p.name} independent`);
}

export function removePart(obj, partId) {
	const p = partOf(obj, partId);
	if (!p) return refuse('missing', 'Part not found.');
	const o = clone(obj);
	o.parts = o.parts.filter((x) => x.id !== partId);
	o.repeats = o.repeats.filter((r) => r.partId !== partId);
	const gone = new Set([partId, ...obj.repeats.filter((r) => r.partId === partId).map((r) => r.id)]);
	o.bindings = o.bindings.filter((b) => !gone.has(b.target.id));
	// Remove owned non-standalone drawing if unused
	const d = drawingOf(o, p.drawingId);
	if (d && !d.standalone && !o.parts.some((x) => x.drawingId === d.id)) {
		o.drawings = o.drawings.filter((x) => x.id !== d.id);
	}
	if (p.link && o.parts.filter((x) => x.link === p.link).length <= 1) {
		for (const x of o.parts) if (x.link === p.link) x.link = null;
		o.links = o.links.filter((l) => l.id !== p.link);
	}
	return ok(o, `Delete ${p.name}`);
}

export function removeGroup(obj, groupId) {
	const g = groupOf(obj, groupId);
	if (!g) return refuse('missing', 'Group not found.');
	let cur = obj;
	for (const p of partsInGroup(obj, groupId)) {
		const r = removePart(cur, p.id);
		if (r.ok) cur = r.obj;
	}
	const o = clone(cur);
	const gone = new Set([groupId]);
	let changed = true;
	while (changed) {
		changed = false;
		for (const x of o.groups) if (gone.has(x.parentId) && !gone.has(x.id)) (gone.add(x.id), (changed = true));
	}
	o.groups = o.groups.filter((x) => !gone.has(x.id));
	return ok(o, `Delete group ${g.name}`);
}

export function setFinish(obj, partId, finish) {
	const o = clone(obj);
	const p = partOf(o, partId);
	if (!p) return refuse('missing', 'Part not found.');
	p.finish = finish;
	syncLinked(o, p);
	return ok(o, `Finish · ${finishById(finish).name}`);
}

export function renameEntity(obj, kind, id, name) {
	const o = clone(obj);
	const ent = kind === 'part' ? partOf(o, id) : kind === 'group' ? groupOf(o, id) : kind === 'drawing' ? drawingOf(o, id) : refOf(o, id);
	if (!ent) return refuse('missing', 'Not found.');
	ent.name = name;
	return ok(o, `Rename to ${name}`);
}

// --- Repeats (Spacing / Span) ---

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
	if (i < 0) return refuse('missing', 'Repeat not found.');
	const normPatch = { ...patch };
	if (normPatch.span !== undefined && normPatch.length === undefined) {
		normPatch.length = normPatch.span;
		delete normPatch.span;
	}
	let r = { ...o.repeats[i], ...normPatch };
	if (r.count < 1 || r.count > LIMITS.repeatCount) return refuse('repeat-count', 'A repeat holds 1 to 128 members.');
	for (const port of Object.keys(normPatch)) {
		const t = bindingFor(obj, 'repeat', repeatId, port);
		if (t) return refuse('port-bound', `The repeat's ${port} is driven by ${exprWords(obj, t.expr)}.`, { ties: [t.id] });
	}
	if (r.mode === 'span' && normPatch.mode === 'span' && normPatch.length === undefined) r.length = r.spacing * (r.count - 1);
	if (r.mode === 'spacing' && normPatch.mode === 'spacing' && normPatch.spacing === undefined) r.spacing = r.count > 1 ? r.length / (r.count - 1) : r.spacing;
	const effective = effectiveRepeat(o, r);
	if ((effective.count > 1 || effective.mode !== 'span') && repeatSpacing(effective) < LIMITS.minSpacing) {
		return refuse('repeat-spacing', 'Members must be at least 1 mm apart.');
	}
	if (!bindingFor(o, 'repeat', r.id, 'count')) r = reconcile(r);
	o.repeats[i] = r;
	return ok(o, label || `Repeat ${partOf(o, r.partId).name} ×${effective.count}`);
}

export function removeRepeat(obj, repeatId) {
	const o = clone(obj);
	o.repeats = o.repeats.filter((r) => r.id !== repeatId);
	o.bindings = o.bindings.filter((b) => b.target.id !== repeatId);
	return ok(o, 'Remove repeat');
}

// --- Parameters, Ties & Driven Manipulation (including Explicit Multi-Driver Solve!) ---

function parameterNameError(obj, name, except) {
	if (/^(mm|cm|m)$/i.test(name)) return refuse('reserved-name', 'Choose a name other than a length unit.');
	if (!/^[a-z][a-z0-9_]*(?: +[a-z0-9_]+)*$/i.test(name) || name.length > 64) {
		return refuse('invalid-name', 'Use up to 64 letters, digits, underscores or spaces. Start with a letter.');
	}
	if (obj.params.some((p) => p.id !== except && p.name.toLowerCase() === name.toLowerCase())) {
		return refuse('name-taken', `“${name}” already names a parameter.`);
	}
	return null;
}

export function renameParam(obj, id, name) {
	const error = parameterNameError(obj, name, id);
	if (error) return error;
	const o = clone(obj);
	const p = o.params.find((candidate) => candidate.id === id);
	if (!p) return refuse('missing', 'Parameter not found.');
	p.name = name;
	return ok(o, `Rename parameter to ${name}`);
}

export function addParam(obj, name, value, kind = 'length') {
	if (obj.params.length >= LIMITS.params) return refuse('too-many-params', 'An object holds at most 16 parameters.');
	const error = parameterNameError(obj, name);
	if (error) return error;
	if (!Number.isFinite(value) || (kind === 'count' && (!Number.isInteger(value) || value < 1 || value > LIMITS.repeatCount))) {
		return refuse('invalid-value', 'Enter a valid parameter value.');
	}
	const o = clone(obj);
	const id = freshId('param');
	o.params.push({ id, name, value, kind });
	return ok(o, `Create parameter ${name}`, { paramId: id });
}

export function nameValue(obj, target, name, value) {
	const integer = target.port === 'count';
	const added = addParam(obj, name, value, integer ? 'count' : 'length');
	if (!added.ok) return added;
	const id = added.paramId;
	const expr = integer ? { kind: 'integer', param: id } : { kind: 'affine', c: 0, terms: [{ param: id, k: 1 }] };
	return bind(added.obj, target, expr, `Create and bind ${name}`);
}

function validateRelationships(o, label, { paramId, attemptedValue } = {}) {
	for (const r of o.repeats) {
		const effective = effectiveRepeat(o, r);
		const spacing = repeatSpacing(effective);
		if (effective.count > LIMITS.repeatCount || !Number.isFinite(spacing) || ((effective.count > 1 || effective.mode !== 'span') && spacing < LIMITS.minSpacing)) {
			return refuse('repeat-range', 'Repeat needs up to 128 members and at least 1 mm spacing.');
		}
		if (r.members.length < effective.count - 1) {
			// Allocate new keys on acceptance. Retain inactive keys and suppressions
			// while a driver temporarily lowers the count.
			r.members = reconcile({ ...r, count: effective.count }).members;
		}
	}
	const eo = effectiveObject(o);
	for (const part of eo.parts) {
		const issues = validatePart(eo, part);
		if (issues.length) return { ok: false, held: true, param: true, paramId, attemptedValue, part, drawing: partDrawing(eo, part), issues, label };
	}
	return ok(o, label);
}

export function bind(obj, target, expr, label) {
	const o = clone(obj);
	const previous = bindingFor(o, target.scope, target.id, target.port);
	if (!previous && o.bindings.length >= LIMITS.bindings) return refuse('too-many-bindings', 'An object holds at most 128 expressions.');
	if (previous) previous.expr = expr;
	else o.bindings.push({ id: freshId('tie'), target, expr });
	return validateRelationships(o, label || `Bind ${portWords(target.port)} ${exprWords(o, expr)}`);
}

export function setParam(obj, paramId, value, label) {
	const o = clone(obj);
	const p = o.params.find((x) => x.id === paramId);
	if (!p) return refuse('missing', 'Parameter not found.');
	if (!Number.isFinite(value) || (p.kind === 'count' && (value < 1 || value > LIMITS.repeatCount))) {
		return refuse('invalid-value', 'Enter a valid parameter value.');
	}
	p.value = p.kind === 'count' ? Math.round(value) : value;
	return validateRelationships(o, label || `${p.name} = ${p.kind === 'count' ? p.value : fmtLen(p.value)}`, { paramId, attemptedValue: p.value });
}

export function unbind(obj, tieId) {
	const o = clone(obj);
	const t = o.bindings.find((b) => b.id === tieId);
	if (!t) return refuse('missing', 'Expression not found.');
	const v = exprValue(t.expr, paramValues(o));
	o.bindings = o.bindings.filter((b) => b.id !== tieId);
	if (t.target.scope === 'part') {
		const updated = applyPortInObject(o, t.target.id, t.target.port, v, 'max');
		return ok(updated, `Make ${portWords(t.target.port)} independent`);
	}
	const r = repeatOf(o, t.target.id);
	if (r) {
		Object.assign(r, { [t.target.port]: t.target.port === 'count' ? Math.round(v) : v });
		Object.assign(r, reconcile(r));
	}
	return ok(o, `Make ${portWords(t.target.port)} independent`);
}

/**
 * Set a port directly or solve through a driver parameter.
 * For multi-term expressions (e.g. = Width - 2*Wall), if `chosenParamId` is not supplied,
 * returns `{ ok: false, ambiguous: true, drivers, target, value }` so UI prompts explicit driver selection!
 */
export function setPortValue(obj, scope, id, port, value, { label, side = 'max', driverParamId = null } = {}) {
	const drivers = driversOf(obj, scope, id, port);
	if (drivers.length === 1) {
		const d = drivers[0];
		const pv = d.tie.expr.kind === 'integer' ? value : (value - d.c) / d.k;
		return setParam(obj, d.param, pv, label);
	}
	if (drivers.length > 1) {
		if (!driverParamId) {
			const names = drivers.map((d) => obj.params.find((p) => p.id === d.param)?.name || '?');
			return {
				ok: false,
				ambiguous: true,
				code: 'multi-driver',
				drivers: drivers.map((d) => ({ ...obj.params.find((p) => p.id === d.param), k: d.k })),
				target: { scope, id, port },
				value,
				message: `${portWords(port)} is driven by ${names.join(' and ')}. Choose which parameter to adjust, or make it independent.`,
			};
		}
		const chosen = drivers.find((d) => d.param === driverParamId);
		if (!chosen) return refuse('unknown-driver', 'Selected driver does not drive this port.');
		const vals = paramValues(obj);
		const otherSum = chosen.c + drivers.filter((d) => d.param !== driverParamId).reduce((s, d) => s + d.k * (vals[d.param] ?? 0), 0);
		const pv = (value - otherSum) / chosen.k;
		return setParam(obj, chosen.param, pv, label);
	}
	if (scope === 'repeat') return updateRepeat(obj, id, { [port]: value }, label);
	const o = applyPortInObject(obj, id, port, value, side);
	const p = partOf(o, id);
	return validateAndCommitPart(o, p, label || `${portWords(port)} ${fmtLen(value)}`);
}

// --- Library Capture (My Objects: detached reusable definitions!) ---

export function captureToLibrary(obj, groupId = null) {
	const snap = emptyObject(groupId ? groupOf(obj, groupId)?.name || 'Saved group' : obj.name);
	if (!groupId) {
		const copy = clone(obj);
		return { id: freshId('lib'), name: copy.name, savedAt: Date.now(), source: copy };
	}
	const g = groupOf(obj, groupId);
	const subParts = partsInGroup(obj, groupId);
	const subGroupIds = new Set([groupId]);
	let changed = true;
	while (changed) {
		changed = false;
		for (const x of obj.groups) if (subGroupIds.has(x.parentId) && !subGroupIds.has(x.id)) (subGroupIds.add(x.id), (changed = true));
	}
	snap.groups = obj.groups.filter((x) => subGroupIds.has(x.id)).map((x) => {
		const c = clone(x);
		if (c.id === groupId) {
			c.parentId = null;
			c.pos = [0, 0, 0];
		}
		return c;
	});
	const drawIds = new Set();
	snap.parts = subParts.map((p) => {
		drawIds.add(p.drawingId);
		return clone(p);
	});
	snap.drawings = obj.drawings.filter((d) => drawIds.has(d.id)).map((d) => clone(d));
	return { id: freshId('lib'), name: g.name, savedAt: Date.now(), source: snap };
}

export function insertLibraryCopy(obj, libItem, offset = [0.25, 0, 0]) {
	const src = clone(libItem.source);
	const o = clone(obj);
	const idMap = new Map();
	for (const d of src.drawings) {
		const nid = freshId('drw');
		idMap.set(d.id, nid);
		d.id = nid;
		o.drawings.push(d);
	}
	const singleRoot = src.groups.length >= 1 && src.groups.filter((g) => !g.parentId).length === 1 && src.parts.every((p) => !!p.parentId);
	let rootGrpId;
	if (singleRoot) {
		for (const g of src.groups) idMap.set(g.id, freshId('grp'));
		for (const g of src.groups) {
			const isRoot = !g.parentId;
			g.id = idMap.get(g.id);
			g.parentId = g.parentId ? idMap.get(g.parentId) : null;
			if (isRoot) {
				rootGrpId = g.id;
				g.pos = [g.pos[0] + offset[0], g.pos[1] + offset[1], g.pos[2] + offset[2]];
			}
			o.groups.push(g);
		}
	} else {
		const rootGrp = { id: freshId('grp'), name: libItem.name, parentId: null, pos: [...offset], rot: [0, 0, 0], scale: [1, 1, 1] };
		rootGrpId = rootGrp.id;
		o.groups.push(rootGrp);
		for (const g of src.groups) idMap.set(g.id, freshId('grp'));
		for (const g of src.groups) {
			g.id = idMap.get(g.id);
			g.parentId = g.parentId ? idMap.get(g.parentId) : rootGrp.id;
			o.groups.push(g);
		}
	}
	for (const p of src.parts) {
		p.id = freshId('part');
		p.parentId = p.parentId ? idMap.get(p.parentId) : rootGrpId;
		p.drawingId = idMap.get(p.drawingId) || p.drawingId;
		p.link = null;
		p.ops = p.ops.map((op) => ({ ...op, id: freshId('op'), ...(op.drawingId ? { drawingId: idMap.get(op.drawingId) || op.drawingId } : {}) }));
		o.parts.push(p);
	}
	return ok(o, `Insert ${libItem.name} (detached copy)`, { groupId: rootGrpId });
}

// --- Inline Construction Lineage (replaces permanent Recipe tab!) ---

export function constructionSteps(obj, part) {
	if (!part) return [];
	const d = partDrawing(obj, part);
	const steps = [];
	if (d) {
		const l0 = d.loops[0];
		const b = drawingBoundsOf(d);
		steps.push({
			id: d.id,
			kind: 'drawing',
			label: d.standing ? 'Silhouette' : 'Drawing',
			detail: `${l0.anchors.length} pts · ${fmtLen(b.u1 - b.u0)} × ${fmtLen(b.v1 - b.v0)}`,
		});
	}
	for (const op of part.ops || []) {
		if (op.kind === 'extrude') steps.push({ id: op.id, kind: 'extrude', label: 'Push/Pull', detail: fmtLen(op.extent) });
		else if (op.kind === 'revolve') steps.push({ id: op.id, kind: 'revolve', label: 'Turn', detail: '360°' });
		else if (op.kind === 'inset') steps.push({ id: op.id, kind: 'inset', label: 'Inset', detail: `${fmtLen(op.amount)}${op.depth ? ` · ${fmtLen(op.depth)}` : ''}` });
		else if (op.kind === 'feature') steps.push({ id: op.id, kind: 'feature', label: op.subkind === 'recess' ? 'Recess' : 'Join', detail: `${fmtLen(op.depth ?? op.height)}${op.pattern ? ` · ×${op.pattern.count}` : ''}` });
		else if (op.kind === 'shell') steps.push({ id: op.id, kind: 'shell', label: 'Shell', detail: `wall ${fmtLen(op.wall)} · floor ${fmtLen(op.floor)}` });
		else if (op.kind === 'bevel') steps.push({ id: op.id, kind: 'bevel', label: op.style === 'chamfer' ? 'Chamfer' : 'Round', detail: [op.top ? `top ${fmtLen(op.top)}` : '', op.bottom ? `bot ${fmtLen(op.bottom)}` : ''].filter(Boolean).join(' · ') });
	}
	for (const h of (d?.loops || []).slice(1)) {
		steps.push({ id: `hole:${h.key}`, kind: 'hole', loopKey: h.key, label: 'Cut through', detail: h.pattern ? `×${h.pattern.count}` : 'through' });
	}
	for (const r of (obj.repeats || []).filter((x) => x.partId === part.id)) {
		const er = effectiveRepeat(obj, r);
		steps.push({ id: r.id, kind: 'repeat', label: 'Repeat', detail: `×${er.count} · ${er.axis.toUpperCase()} · ${er.mode === 'span' ? `span ${fmtLen(er.length)}` : fmtLen(er.spacing)}` });
	}
	return steps;
}

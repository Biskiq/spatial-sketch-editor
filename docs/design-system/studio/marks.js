// Object Studio specimen · construction marks and their handles.
//
// Every mark of an object's making is drawn here and, where it is editable,
// registered as a handle: sheet frames, outlines and anchors, holes, span and
// size dimensions, the Push arrow, the turning centreline and seam, repeat rails,
// relationship strings and transform handles. Handles own their gestures: live
// candidates while dragging, one accepted entry on release, a Held attempt when
// the result is invalid. Nothing here mutates source except through state.commit.

import * as G from './geometry.js';
import * as M from './math.js';
import * as D from './model.js';
import { S, hooks, obj, shownObj, evalOf, commit, emit, toast, refusal, project, screenRay, snapStep, snapped, effectiveReading, isSelectedItem } from './state.js';

export const INK = {
	graphite: '#1f3026',
	soft: 'rgba(31,48,38,.42)',
	faint: 'rgba(31,48,38,.22)',
	ivory: '#f4f1e7',
	sel: '#e6c78d',
	selDeep: '#9a7426',
	relate: '#7d5fa8',
	refuse: '#c46d12',
	x: '#d86157',
	y: '#71a957',
	z: '#769fe2',
};

export let handles = [];
let V = null;
let ctx = null;
const guides = [];
const DRAW_STEP = 0.005;

// ---------------------------------------------------------------------------
// Frames and transforms

export function itemMatrix(item, root = null) {
	const m = M.compose(item.pos, item.rot);
	return root ? M.multiply(root, m) : m;
}

/** Unit sheet directions of a form in part space (before Size). */
export function sheetFrame(form) {
	if (form.gen === 'revolve') {
		const t = form.seam || 0;
		const axis = form.axis || 'y';
		let u;
		let v;
		if (axis === 'y') {
			u = [Math.cos(t), 0, Math.sin(t)];
			v = [0, 1, 0];
		} else if (axis === 'x') {
			u = [0, Math.cos(t), Math.sin(t)];
			v = [1, 0, 0];
		} else {
			u = [Math.cos(t), Math.sin(t), 0];
			v = [0, 0, 1];
		}
		return { u, v, n: M.v3.norm(M.v3.cross(u, v)) };
	}
	if (form.plane === 'plan') return { u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] };
	return { u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
}

export function localPoint(form, u, v, w = 0) {
	const f = sheetFrame(form);
	const s = form.scale || [1, 1, 1];
	return [0, 1, 2].map((i) => (f.u[i] * u + f.v[i] * v + f.n[i] * w) * s[i]);
}

export function worldPoint(item, form, u, v, w = 0, root = null) {
	return M.transformPoint(itemMatrix(item, root), localPoint(form, u, v, w)).slice(0, 3);
}

function worldDir(item, form, local) {
	const s = form.scale || [1, 1, 1];
	return M.v3.norm(M.transformDir(itemMatrix(item), local.map((x, i) => x * s[i])));
}

/** Sheet coordinates under a screen point, or null when the ray misses the sheet plane. */
export function uvAt(item, form, x, y) {
	const ray = screenRay(V, x, y);
	const inv = M.invert(itemMatrix(item));
	const o = M.transformPoint(inv, ray.origin).slice(0, 3);
	const d = M.v3.norm(M.transformDir(inv, ray.dir));
	const f = sheetFrame(form);
	const s = form.scale || [1, 1, 1];
	const U = f.u.map((x, i) => x * s[i]);
	const W = f.v.map((x, i) => x * s[i]);
	const N = M.v3.cross(U, W);
	const hit = M.rayPlane(o, d, [0, 0, 0], M.v3.norm(N));
	if (!hit) {
		// Edge-on or behind: fall back to the plane through the camera-facing axis.
		const back = M.rayPlane(o, M.v3.scale(d, -1), [0, 0, 0], M.v3.norm(N));
		if (!back) return null;
		return [M.v3.dot(back, U) / M.v3.dot(U, U), M.v3.dot(back, W) / M.v3.dot(W, W)];
	}
	return [M.v3.dot(hit, U) / M.v3.dot(U, U), M.v3.dot(hit, W) / M.v3.dot(W, W)];
}

/** Parameter along a world line under a screen point (closest approach). */
function lineParam(origin, dir, x, y) {
	const ray = screenRay(V, x, y);
	const w0 = M.v3.sub(origin, ray.origin);
	const a = M.v3.dot(dir, dir);
	const b = M.v3.dot(dir, ray.dir);
	const c = M.v3.dot(ray.dir, ray.dir);
	const d = M.v3.dot(dir, w0);
	const e = M.v3.dot(ray.dir, w0);
	const den = a * c - b * b;
	if (Math.abs(den) < 1e-9) return 0;
	return (b * e - c * d) / den;
}

// ---------------------------------------------------------------------------
// Ink primitives

function P(p) {
	return project(V, p);
}

function strokePath(pts, color, width = 1.4, dash = null, halo = true, close = false) {
	if (pts.length < 2 || pts.some((p) => !p)) return;
	ctx.save();
	ctx.lineJoin = 'round';
	ctx.lineCap = 'round';
	const path = () => {
		ctx.beginPath();
		ctx.moveTo(pts[0][0], pts[0][1]);
		for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
		if (close) ctx.closePath();
	};
	if (halo) {
		ctx.setLineDash([]);
		path();
		ctx.strokeStyle = 'rgba(244,241,231,.55)';
		ctx.lineWidth = width + 2.4;
		ctx.stroke();
	}
	ctx.setLineDash(dash || []);
	path();
	ctx.strokeStyle = color;
	ctx.lineWidth = width;
	ctx.stroke();
	ctx.restore();
}

// Chips placed this frame: a later chip that would cover an earlier one steps
// clear of it (below, then above), so value chips on thin parts stay legible.
let placed = [];

function clearSpot(x, y, w, h) {
	const hits = (cy) => placed.some((r) => x - w / 2 < r.x + r.w + 2 && x + w / 2 > r.x - 2 && cy - h / 2 < r.y + r.h + 1 && cy + h / 2 > r.y - 1);
	for (const k of [0, 1, -1, 2, -2, 3]) {
		const cy = y + k * (h + 3);
		if (!hits(cy)) return cy;
	}
	return y;
}

function chip(x, y, text, opts = {}) {
	ctx.save();
	ctx.font = `${opts.bold ? '600 ' : ''}11px ${opts.serif ? 'Georgia,serif' : 'SFMono-Regular,ui-monospace,monospace'}`;
	const w = ctx.measureText(text).width + 10;
	const h = 17;
	y = clearSpot(x, y, w, h);
	const bx = x - w / 2;
	const by = y - h / 2;
	placed.push({ x: bx, y: by, w, h });
	ctx.fillStyle = opts.fill || 'rgba(244,241,231,.94)';
	ctx.strokeStyle = opts.stroke || 'rgba(31,48,38,.35)';
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.roundRect(bx, by, w, h, 3);
	ctx.fill();
	ctx.stroke();
	ctx.fillStyle = opts.color || INK.graphite;
	ctx.textBaseline = 'middle';
	ctx.textAlign = 'center';
	ctx.fillText(text, x, y + 0.5);
	ctx.restore();
	return { x: bx, y: by, w, h };
}

function knot(x, y, color = INK.relate) {
	ctx.save();
	ctx.fillStyle = color;
	ctx.strokeStyle = INK.ivory;
	ctx.lineWidth = 1.5;
	ctx.beginPath();
	ctx.arc(x, y, 4, 0, Math.PI * 2);
	ctx.fill();
	ctx.stroke();
	ctx.restore();
}

function anchorMark(p, smooth, state) {
	if (!p) return;
	ctx.save();
	const r = state === 'selected' ? 5.5 : 4.5;
	ctx.lineWidth = 1.5;
	ctx.strokeStyle = state === 'refused' ? INK.refuse : INK.graphite;
	ctx.fillStyle = state === 'selected' ? INK.sel : state === 'moving' ? '#f3dfae' : state === 'refused' ? '#ffe2bd' : INK.ivory;
	ctx.beginPath();
	if (smooth) ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
	else ctx.rect(p[0] - r + 0.5, p[1] - r + 0.5, 2 * r - 1, 2 * r - 1);
	ctx.fill();
	ctx.stroke();
	if (state === 'refused') {
		ctx.strokeStyle = INK.refuse;
		ctx.lineWidth = 1.5;
		ctx.beginPath();
		ctx.arc(p[0], p[1], r + 5, 0, Math.PI * 2);
		ctx.stroke();
	}
	ctx.restore();
}

function arrowHead(from, to, color, size = 8) {
	if (!from || !to) return;
	const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
	ctx.save();
	ctx.fillStyle = color;
	ctx.strokeStyle = 'rgba(244,241,231,.8)';
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.moveTo(to[0], to[1]);
	ctx.lineTo(to[0] - size * Math.cos(a - 0.42), to[1] - size * Math.sin(a - 0.42));
	ctx.lineTo(to[0] - size * Math.cos(a + 0.42), to[1] - size * Math.sin(a + 0.42));
	ctx.closePath();
	ctx.fill();
	ctx.stroke();
	ctx.restore();
}

/**
 * A drafting dimension between two world points, offset along a world
 * direction: extension lines, oblique ticks and a centred value chip.
 */
function dimension(a, b, dir, offset, label, opts = {}) {
	const a2 = M.v3.add(a, M.v3.scale(dir, offset));
	const b2 = M.v3.add(b, M.v3.scale(dir, offset));
	const pa = P(a);
	const pb = P(b);
	const qa = P(a2);
	const qb = P(b2);
	if (!pa || !pb || !qa || !qb) return null;
	const color = opts.color || INK.graphite;
	strokePath([pa, P(M.v3.add(a, M.v3.scale(dir, offset * 1.15)))], opts.faint ? INK.faint : INK.soft, 1, null, false);
	strokePath([pb, P(M.v3.add(b, M.v3.scale(dir, offset * 1.15)))], opts.faint ? INK.faint : INK.soft, 1, null, false);
	strokePath([qa, qb], color, 1.2, opts.dash || null);
	for (const q of [qa, qb]) {
		ctx.save();
		ctx.strokeStyle = color;
		ctx.lineWidth = 1.6;
		ctx.beginPath();
		ctx.moveTo(q[0] - 4, q[1] + 4);
		ctx.lineTo(q[0] + 4, q[1] - 4);
		ctx.stroke();
		ctx.restore();
	}
	const mid = [(qa[0] + qb[0]) / 2, (qa[1] + qb[1]) / 2];
	const rect = chip(mid[0], mid[1], label, { color, stroke: opts.driven ? INK.relate : opts.refused ? INK.refuse : 'rgba(31,48,38,.35)', fill: opts.refused ? '#fff0dc' : undefined });
	if (opts.driven) knot(rect.x - 3, rect.y + rect.h / 2, INK.relate);
	return { rect, mid, qa, qb };
}

function addHandle(h) {
	handles.push(h);
	return h;
}

function rectHandle(rect, h) {
	return addHandle({ ...h, x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, rect });
}

// ---------------------------------------------------------------------------
// Entry point

export function drawMarks(context, view) {
	ctx = context;
	V = view;
	handles = [];
	placed = [];
	ctx.clearRect(0, 0, V.w, V.h);
	if (S.workspace === 'world') return drawWorldMarks();
	const o = shownObj();
	if (!o) {
		if (S.draft || S.make) drawDraft();
		return;
	}
	const ev = evalOf(o);
	// The resting reading governs what is not in hand; the subject of an
	// operation in hand is drawn at its lifted depth (see state.lift).
	const rest = S.reading;
	const reading = effectiveReading();

	if (rest >= 4) drawAllRelations(o, ev);
	if (S.drawing) drawDrawingScope(o, ev);
	else {
		const s = S.sel;
		if (s?.kind === 'part' || s?.kind === 'member') {
			const item = ev.items.find((it) => isSelectedItem(it));
			if (item) drawBodyMarks(o, ev, item, reading);
		}
		if (s?.kind === 'repeat' || s?.kind === 'member') drawRepeatRail(o, ev, D.repeatOf(o, s.repeatId));
		else if (rest >= 4) for (const r of o.repeats) drawRepeatRail(o, ev, r, true);
	}
	if (S.measure || S.measureHover || S.drag?.measure) drawStrings(o, ev, S.drag?.measure || S.measureHover || S.measure, 1);
	if (S.reveal) drawIdentities(o, ev);
	if (S.draft || (S.make && S.make !== 'pierce')) drawDraft();
	if (S.make === 'pierce' && S.drawing && S.pierceHover) drawPierceHover(o, ev);
	for (const g of guides) strokePath(g, INK.relate, 1, [3, 3], false);
	if (S.tieDrag) drawTieDrag();
}

/** The handle under a Stage point (rect chips first, then the nearest round handle). */
export function hitHandle(x, y, filter = null) {
	// A round handle under the pointer wins; then chips; then a near-miss round handle.
	const round = (slack) => {
		let best = null;
		let bestD = Infinity;
		for (let i = handles.length - 1; i >= 0; i -= 1) {
			const hd = handles[i];
			if (hd.rect || (filter && !filter(hd))) continue;
			const d = Math.hypot(hd.x - x, hd.y - y);
			if (d <= (hd.r || 8) + slack && d < bestD) {
				best = hd;
				bestD = d;
			}
		}
		return best;
	};
	const exact = round(0);
	if (exact) return exact;
	for (let i = handles.length - 1; i >= 0; i -= 1) {
		const hd = handles[i];
		if (!hd.rect || (filter && !filter(hd))) continue;
		const r = hd.rect;
		if (x >= r.x - 3 && x <= r.x + r.w + 3 && y >= r.y - 3 && y <= r.y + r.h + 3) return hd;
	}
	return round(3);
}

function drawTieDrag() {
	const t = S.tieDrag;
	const start = [t.from ?? t.x, V.h + 4];
	for (const hd of handles) {
		if (!hd.port || !hd.rect) continue;
		ctx.save();
		ctx.strokeStyle = INK.relate;
		ctx.lineWidth = 1.5;
		ctx.setLineDash([3, 3]);
		ctx.strokeRect(hd.rect.x - 4, hd.rect.y - 4, hd.rect.w + 8, hd.rect.h + 8);
		ctx.restore();
	}
	ctx.save();
	ctx.strokeStyle = INK.relate;
	ctx.lineWidth = 2;
	ctx.setLineDash([2, 4]);
	ctx.beginPath();
	ctx.moveTo(start[0], start[1]);
	ctx.bezierCurveTo(start[0], start[1] - 90, t.x, t.y + 90, t.x, t.y);
	ctx.stroke();
	ctx.restore();
	knot(t.x, t.y);
}

// ---------------------------------------------------------------------------
// World: the object's placement marks only (World tools are outside this study).

function drawWorldMarks() {
	const place = S.doc.world.find((w) => w.id === S.worldSel);
	if (!place) return;
	const o = obj(place.objectId);
	const ev = evalOf(o);
	const root = M.compose(place.pos, [0, place.yaw, 0]);
	let max = -Infinity;
	let top = null;
	for (const it of ev.items) {
		const b = it.mesh.bounds;
		const p = M.transformPoint(itemMatrix(it, root), [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2]);
		if (p[1] > max) {
			max = p[1];
			top = p;
		}
	}
	const q = top && P([top[0], top[1] + 0.08, top[2]]);
	if (q) chip(q[0], q[1], `${o.name}${o.uses > 1 ? ` · shared ×${o.uses}` : ''}`, { serif: true });
}

// ---------------------------------------------------------------------------
// Body marks: the drawing ghost, the gesture, sizes and transform handles.

function subjectForm(item) {
	return item.form;
}

function bodyBox(item) {
	return item.mesh.bounds;
}

function drawBodyMarks(o, ev, item, reading) {
	const form = subjectForm(item);
	const ref = item.ref.kind === 'part' ? { kind: 'part', id: item.key } : { kind: 'template', repeatId: item.ref.repeatId };
	if (reading >= 2) {
		drawSheetLoop(item, form, { faint: true });
		if (form.gen === 'extrude') drawPushArrow(o, item, form, ref, false);
		else drawTurnAxis(item, form, false);
	}
	if (reading >= 3) drawSizeDims(o, item, form, ref);
	if (S.tool === 'move' && item.ref.kind === 'part') drawMoveGizmo(o, item);
	if (S.tool === 'rotate' && item.ref.kind === 'part') drawRotateGizmo(o, item);
	if (S.tool === 'scale') drawScaleGizmo(o, item, ref);
	// Body drag: free move on the part's horizontal plane (Select tool).
}

function drawSheetLoop(item, form, opts = {}) {
	const color = opts.color || (opts.faint ? INK.soft : INK.graphite);
	const width = opts.faint ? 1.1 : 1.6;
	if (form.gen === 'revolve') {
		const ring = G.ringOf(form.meridian).points;
		strokePath(ring.map(([u, v]) => P(worldPoint(item, form, u, v))), color, width, opts.dash, true, true);
		return;
	}
	const ring = G.ringOf(form.outline).points;
	strokePath(ring.map(([u, v]) => P(worldPoint(item, form, u, v, 0))), color, width, opts.dash, true, true);
	for (const h of form.holes || []) strokePath(h.outline.map((a) => P(worldPoint(item, form, a.u, a.v, 0))), color, width, opts.dash, true, true);
	if (!opts.noEcho) {
		strokePath(ring.map(([u, v]) => P(worldPoint(item, form, u, v, form.extent))), INK.faint, 1, [4, 4], false, true);
	}
}

function ringBox(form) {
	const pts = G.ringOf(form.gen === 'revolve' ? form.meridian : form.outline).points;
	const u = pts.map((p) => p[0]);
	const v = pts.map((p) => p[1]);
	return { u0: Math.min(...u), u1: Math.max(...u), v0: Math.min(...v), v1: Math.max(...v) };
}

/** The binding that drives a port of the subject, or null. */
function drivenBy(o, ref, port) {
	return ref.kind === 'part' ? D.bindingFor(o, 'part', ref.id, port) : D.bindingFor(o, 'template', ref.repeatId, port);
}

function invertible(b) {
	return b && (b.expr.kind === 'integer' || (b.expr.terms.length === 1 && Math.abs(b.expr.terms[0].k) > 1e-9));
}

/** Drive-through: dragging a driven mark moves its single measure instead. */
function driveThroughValue(o, b, target) {
	if (b.expr.kind === 'integer') return { param: b.expr.param, value: Math.round(target) };
	const t = b.expr.terms[0];
	return { param: t.param, value: (target - b.expr.c) / t.k };
}

function insideRing(ring, u, v) {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
		const [ui, vi] = ring[i];
		const [uj, vj] = ring[j];
		if (vi > v !== vj > v && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) inside = !inside;
	}
	return inside;
}

/** Where the Push arrow stands: on solid material, clear of holes. */
function pushSpot(form) {
	const box = ringBox(form);
	const cu = (box.u0 + box.u1) / 2;
	const holes = (form.holes || []).map((hl) => hl.outline.map((a) => [a.u, a.v]));
	const outer = form.outline.map((a) => [a.u, a.v]);
	for (const t of [0.5, 0.12, 0.88, 0.3, 0.7]) {
		const cv = box.v0 + (box.v1 - box.v0) * t;
		if (insideRing(outer, cu, cv) && !holes.some((r) => insideRing(r, cu, cv))) return [cu, cv];
	}
	return [cu, (box.v0 + box.v1) / 2];
}

function drawPushArrow(o, item, form, ref, live) {
	const [cu, cv] = pushSpot(form);
	const top = worldPoint(item, form, cu, cv, form.extent);
	const base = worldPoint(item, form, cu, cv, 0);
	const n = worldDir(item, form, sheetFrame(form).n);
	const reach = Math.max(0.05, 46 * V.mpp);
	const tip = M.v3.add(top, M.v3.scale(n, reach));
	const pushAxis = form.plane === 'plan' ? 'y' : 'z';
	const b = drivenBy(o, ref, `size-${pushAxis}`);
	const color = b ? INK.relate : INK.graphite;
	const pt = P(top);
	const pp = P(tip);
	if (!pt || !pp) return;
	strokePath([P(base), pt], INK.faint, 1, [2, 4], false);
	strokePath([pt, pp], color, 1.8);
	arrowHead(pt, pp, color, 10);
	const evaluatedDepth = form.extent * (form.scale[pushAxis === 'y' ? 1 : 2] || 1);
	const label = `Push ${evaluatedDepth.toFixed(3)}`;
	const r = chip(pp[0] + 18 + label.length * 3.3, pp[1] - 2, label, { color, stroke: b ? INK.relate : undefined });
	if (b) knot(r.x - 3, pp[1] - 2);
	const hint = b
		? invertible(b)
			? `${D.paramName(o, b)} drives this depth · drag to change ${D.paramName(o, b)} (moves everything it drives)`
			: `${D.paramName(o, b)} drives this depth through a formula · change it on the Measures stick`
		: 'Push · drag along the arrow or type a depth (E)';
	addHandle({
		x: pp[0],
		y: pp[1],
		r: 12,
		kind: 'push',
		cursor: b && !invertible(b) ? 'not-allowed' : 'grab',
		hint,
		down: (e) => startPush(o, item, form, ref, b, top, n, e),
	});
	rectHandle(r, { kind: 'push-label', cursor: 'pointer', hint: `${hint} · click to type`, click: () => typePush(o, form, ref, b, r) });
}

function typePush(o, form, ref, b, rect) {
	const axisIdx = form.plane === 'plan' ? 1 : 2;
	const current = form.extent * form.scale[axisIdx];
	hooks.editValue({
		x: rect.x + rect.w / 2,
		y: rect.y + rect.h / 2,
		value: current,
		label: 'Push depth',
		apply: (v) => {
			if (b) {
				if (!invertible(b)) return refusal({ code: 'port-bound', message: `${D.paramName(o, b)} drives this depth through a formula.` });
				const d = driveThroughValue(o, b, v);
				return commit(D.setParamValue(obj(), d.param, d.value), { last: null });
			}
			return commitPush(ref, v / form.scale[axisIdx], form);
		},
	});
}

function commitPush(ref, extent, form) {
	const res = D.setExtent(obj(), ref, extent);
	return commit(res, {
		last: res.ok
			? { label: 'Push depth', value: extent * form.scale[form.plane === 'plan' ? 1 : 2], unit: 'm', redo: (v) => D.setExtent(S.history.entries[S.history.cursor - 1].before.doc.objects[S.objectId], ref, v / form.scale[form.plane === 'plan' ? 1 : 2]) }
			: null,
	});
}

function startPush(o, item, form, ref, b, top, n, e) {
	if (b && !invertible(b)) {
		refusal({ code: 'port-bound', message: `${D.paramName(o, b)} drives this depth through a formula. Change it on the Measures stick, or untie it.` });
		return null;
	}
	const axisIdx = form.plane === 'plan' ? 1 : 2;
	const base = M.v3.sub(top, M.v3.scale(n, form.extent * form.scale[axisIdx]));
	const t0 = lineParam(base, n, e.offsetX, e.offsetY);
	const start = form.extent * form.scale[axisIdx];
	const baseObj = obj();
	let last = null;
	if (b) S.measure = driveThroughValue(o, b, 0).param;
	return {
		measure: b ? driveThroughValue(o, b, 0).param : null,
		move(ev) {
			const t = lineParam(base, n, ev.offsetX, ev.offsetY);
			let depth = Math.max(0.001, start + (t - t0));
			depth = snapped(depth, snapStep(ev, DRAW_STEP)) || depth;
			if (b) {
				const d = driveThroughValue(baseObj, b, depth);
				const p = baseObj.params.find((q) => q.id === d.param);
				d.value = M.clamp(d.value, p.min, p.max);
				last = D.setParamValue(baseObj, d.param, d.value);
			} else last = D.setExtent(baseObj, ref, depth / form.scale[axisIdx]);
			S.preview = last.ok ? { obj: last.obj } : null;
			hooks.operation(`Push`, last.ok ? `${depth.toFixed(3)} m` : '—', last.ok ? (b ? `through ${D.paramName(baseObj, b)}` : 'depth along the sheet normal') : last.message);
		},
		up() {
			hooks.operation(null);
			if (!last) return;
			if (b) commit(last);
			else if (last.ok) {
				const ext = D.formAt(last.obj, ref).extent;
				commit(last, { last: { label: 'Push depth', value: ext * form.scale[axisIdx], unit: 'm', redo: (v) => D.setExtent(baseObj, ref, v / form.scale[axisIdx]) } });
			} else refusal(last);
			emit('push');
		},
		cancel() {
			hooks.operation(null);
			S.preview = null;
		},
	};
}

function drawTurnAxis(item, form, live) {
	const box = ringBox(form);
	const a = worldPoint(item, form, 0, box.v0 - 0.04);
	const b = worldPoint(item, form, 0, box.v1 + 0.04);
	strokePath([P(a), P(b)], INK.graphite, 1.1, [10, 3, 2, 3]);
	const pb = P(b);
	if (pb) chip(pb[0], pb[1] - 10, `turn · ${(form.axis || 'y').toUpperCase()}`, {});
}

function drawSizeDims(o, item, form, ref) {
	const b = bodyBox(item);
	const m = itemMatrix(item);
	const W = (p) => M.transformPoint(m, p).slice(0, 3);
	const dirW = (d) => M.v3.norm(M.transformDir(m, d));
	const off = 22 * V.mpp;
	const specs = [
		{ axis: 'x', a: [b.min[0], b.min[1], b.max[2]], b: [b.max[0], b.min[1], b.max[2]], dir: dirW([0, 0, 1]), color: INK.x },
		{ axis: 'z', a: [b.max[0], b.min[1], b.min[2]], b: [b.max[0], b.min[1], b.max[2]], dir: dirW([1, 0, 0]), color: INK.z },
		{ axis: 'y', a: [b.max[0], b.min[1], b.max[2]], b: [b.max[0], b.max[1], b.max[2]], dir: M.v3.norm(M.v3.add(dirW([1, 0, 0]), dirW([0, 0, 1]))), color: INK.y },
	];
	for (const sp of specs) {
		const i = 'xyz'.indexOf(sp.axis);
		const size = b.max[i] - b.min[i];
		const bind = drivenBy(o, ref, `size-${sp.axis}`);
		const name = { x: 'W', y: 'H', z: 'D' }[sp.axis];
		const d = dimension(W(sp.a), W(sp.b), sp.dir, off, `${name} ${size.toFixed(3)}`, { color: bind ? INK.relate : INK.graphite, driven: !!bind });
		if (!d) continue;
		const hint = bind
			? `${D.paramName(o, bind)} drives this ${D.PORT_WORDS[`size-${sp.axis}`]} (${D.affineWords(o, bind.expr)}) · click to ${invertible(bind) ? 'drive it' : 'see the formula'}`
			: `Size ${D.PORT_WORDS[`size-${sp.axis}`]} · proportional, scales the whole drawing · click to type`;
		rectHandle(d.rect, {
			kind: 'size',
			port: { scope: ref.kind === 'part' ? 'part' : 'template', id: ref.kind === 'part' ? ref.id : ref.repeatId, port: `size-${sp.axis}` },
			value: size,
			cursor: 'pointer',
			hint,
			click: () =>
				hooks.editValue({
					x: d.mid[0],
					y: d.mid[1],
					value: size,
					label: `Size ${D.PORT_WORDS[`size-${sp.axis}`]}`,
					apply: (v) => {
						if (bind) {
							if (!invertible(bind)) return refusal({ code: 'port-bound', message: `${D.paramName(o, bind)} drives this through a formula.` });
							const dd = driveThroughValue(o, bind, v);
							return commit(D.setParamValue(obj(), dd.param, dd.value));
						}
						const res = D.setSize(obj(), ref, sp.axis, v);
						return commit(res, { last: res.ok ? { label: `Size ${D.PORT_WORDS[`size-${sp.axis}`]}`, value: v, unit: 'm', redo: (x) => D.setSize(S.history.entries[S.history.cursor - 1].before.doc.objects[S.objectId], ref, sp.axis, x) } : null });
					},
				}),
		});
	}
	// Position lift (Y) from the mat, when it is not zero.
	if (Math.abs(item.pos[1]) > 0.001 && item.ref.kind === 'part') {
		const bind = D.bindingFor(o, 'part', item.key, 'position-y');
		const a = [item.pos[0], 0, item.pos[2]];
		const top = [item.pos[0], item.pos[1], item.pos[2]];
		const d = dimension(a, top, M.v3.norm(V.view ? [-V.view[0], 0, -V.view[8]] : [1, 0, 0]), 0, `lift ${item.pos[1].toFixed(3)}`, { color: bind ? INK.relate : INK.soft, driven: !!bind, dash: [2, 3] });
		if (d) {
			rectHandle(d.rect, {
				kind: 'size',
				port: { scope: 'part', id: item.key, port: 'position-y' },
				value: item.pos[1],
				cursor: 'pointer',
				hint: bind ? `${D.paramName(o, bind)} drives this lift (${D.affineWords(o, bind.expr)})` : 'Lift above the object origin · click to type',
				click: () =>
					hooks.editValue({
						x: d.mid[0],
						y: d.mid[1],
						value: item.pos[1],
						label: 'Lift',
						apply: (v) => {
							if (bind) {
								if (!invertible(bind)) return refusal({ code: 'port-bound', message: 'A formula drives this lift.' });
								const dd = driveThroughValue(o, bind, v);
								return commit(D.setParamValue(obj(), dd.param, dd.value));
							}
							const p = D.partOf(obj(), item.key);
							return commit(D.setPose(obj(), item.key, [p.pos[0], v, p.pos[2]], p.rot, `Lift ${v.toFixed(3)} m`));
						},
					}),
			});
		}
	}
}

function drawMoveGizmo(o, item) {
	const origin = item.pos;
	const len = 70 * V.mpp;
	for (const [axis, dir, color] of [
		['x', [1, 0, 0], INK.x],
		['y', [0, 1, 0], INK.y],
		['z', [0, 0, 1], INK.z],
	]) {
		const tip = M.v3.add(origin, M.v3.scale(dir, len));
		const a = P(origin);
		const b = P(tip);
		if (!a || !b) continue;
		const bound = D.bindingFor(o, 'part', item.key, `position-${axis}`);
		strokePath([a, b], bound ? INK.relate : color, 2.2);
		arrowHead(a, b, bound ? INK.relate : color, 11);
		addHandle({
			x: b[0],
			y: b[1],
			r: 12,
			kind: 'gizmo',
			cursor: 'grab',
			hint: bound ? `${D.paramName(o, bound)} drives ${axis.toUpperCase()} · drag to change it` : `Move along ${axis.toUpperCase()}`,
			down: (e) => hooks.beginModal('move', e, { axis, viaHandle: true }),
		});
	}
}

function drawRotateGizmo(o, item) {
	const r = 60 * V.mpp;
	const pts = [];
	for (let i = 0; i <= 64; i += 1) {
		const t = (i / 64) * Math.PI * 2;
		pts.push(P([item.pos[0] + Math.cos(t) * r, item.pos[1], item.pos[2] + Math.sin(t) * r]));
	}
	strokePath(pts, INK.y, 2);
	const h = P([item.pos[0] + r, item.pos[1], item.pos[2]]);
	if (h) addHandle({ x: h[0], y: h[1], r: 11, kind: 'gizmo', cursor: 'grab', hint: 'Rotate about Y (yaw) · R then X/Z for pitch and roll', down: (e) => hooks.beginModal('rotate', e, { axis: 'y', viaHandle: true }) });
	if (h) {
		ctx.save();
		ctx.fillStyle = INK.y;
		ctx.beginPath();
		ctx.arc(h[0], h[1], 5, 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();
	}
}

function drawScaleGizmo(o, item, ref) {
	const b = bodyBox(item);
	const m = itemMatrix(item);
	const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
	for (const [axis, i, color] of [
		['x', 0, INK.x],
		['y', 1, INK.y],
		['z', 2, INK.z],
	]) {
		const face = [...c];
		face[i] = b.max[i];
		const out = [...face];
		out[i] += 28 * V.mpp;
		const p0 = P(M.transformPoint(m, face).slice(0, 3));
		const p1 = P(M.transformPoint(m, out).slice(0, 3));
		if (!p0 || !p1) continue;
		const bound = drivenBy(o, ref, `size-${axis}`);
		const col = bound ? INK.relate : color;
		strokePath([p0, p1], col, 2);
		ctx.save();
		ctx.fillStyle = col;
		ctx.fillRect(p1[0] - 5, p1[1] - 5, 10, 10);
		ctx.restore();
		addHandle({ x: p1[0], y: p1[1], r: 11, kind: 'gizmo', cursor: 'grab', hint: bound ? `${D.paramName(o, bound)} drives this ${D.PORT_WORDS[`size-${axis}`]}` : `Size ${D.PORT_WORDS[`size-${axis}`]} (proportional)`, down: (e) => hooks.beginModal('scale', e, { axis, viaHandle: true }) });
	}
}

// ---------------------------------------------------------------------------
// Drawing scope: the sheet, the drawing and every editable mark of it.

export function drawingSubject(o, ev) {
	const r = S.drawing.ref;
	if (r.kind === 'part') return ev.items.find((it) => it.key === r.id);
	const s = S.sel;
	if (s?.kind === 'member' && s.repeatId === r.repeatId) return ev.items.find((it) => it.ref.repeatId === r.repeatId && it.ref.index === s.index);
	return ev.items.find((it) => it.ref.repeatId === r.repeatId && !it.suppressed);
}

/** The form being edited: the held attempt, a live candidate or the accepted source. */
export function editForm() {
	if (S.held) return S.held.form;
	return D.formAt(obj(), S.drawing.ref);
}

function displayForm(item) {
	if (S.drag?.attempt) return S.drag.attempt;
	if (S.preview?.form) return S.preview.form;
	if (S.held) return { ...S.held.form, scale: item.form.scale };
	return item.form;
}

function drawDrawingScope(o, ev) {
	const item = drawingSubject(o, ev);
	if (!item) return;
	const accepted = item.form;
	const form = displayForm(item);
	const issues = S.drag?.attempt ? S.drag.issues : S.held && !S.held.valid ? S.held.issues : [];
	const refusedKeys = new Set(issues.flatMap((i) => i.keys));
	drawSheetFrame(item, form);

	if (form.gen === 'revolve') drawTurnAxis(item, form, true);
	if (issues.length && (S.held || S.drag?.attempt)) drawSheetLoop(item, accepted, { faint: true, dash: [3, 4], noEcho: true });

	const loopColor = issues.length ? INK.refuse : INK.graphite;
	if (form.gen === 'revolve') {
		const ring = G.ringOf(form.meridian).points;
		strokePath(ring.map(([u, v]) => P(worldPoint(item, form, u, v))), loopColor, 1.8, null, true, true);
		if (S.facing) strokePath(ring.map(([u, v]) => P(worldPoint(item, form, -u, v))), INK.soft, 1, [5, 4], false, true);
		drawSeam(o, item, form);
	} else {
		drawSheetLoop(item, form, { color: loopColor });
		if (S.make !== 'pierce') drawPushArrow(o, item, form, S.drawing.ref, true);
	}
	drawSpanDims(o, item, form);
	drawHoles(o, item, form, refusedKeys);
	drawSegmentsHandles(o, item, form);

	const anchors = form.gen === 'revolve' ? form.meridian : form.outline;
	const moving = S.drag?.moving || new Set();
	for (const a of anchors) {
		const p = P(worldPoint(item, form, a.u, a.v));
		const state = refusedKeys.has(a.key) ? 'refused' : S.drawing.anchors.has(a.key) ? 'selected' : moving.has(a.key) ? 'moving' : '';
		anchorMark(p, a.smooth, state);
		if (!p) continue;
		addHandle({
			x: p[0],
			y: p[1],
			r: 9,
			kind: 'anchor',
			key: a.key,
			cursor: 'move',
			hint: `Anchor ${a.key} · drag · double-click for ${a.smooth ? 'a corner' : 'a smooth curve'} · Delete removes`,
			down: (e) => startAnchorDrag(item, a.key, e),
			dbl: () => toggleSmooth(a.key),
		});
		if (S.reveal) chip(p[0] + 14, p[1] - 12, `k${a.key}`, { color: INK.soft });
	}
	for (const i of issues) {
		if (!i.at) continue;
		const p = P(worldPoint(item, form, i.at[0], i.at[1]));
		if (!p) continue;
		ctx.save();
		ctx.strokeStyle = INK.refuse;
		ctx.lineWidth = 2.4;
		ctx.beginPath();
		ctx.moveTo(p[0] - 7, p[1] - 7);
		ctx.lineTo(p[0] + 7, p[1] + 7);
		ctx.moveTo(p[0] + 7, p[1] - 7);
		ctx.lineTo(p[0] - 7, p[1] + 7);
		ctx.stroke();
		ctx.restore();
	}
}

function drawSheetFrame(item, form) {
	const box = ringBox(form);
	const pad = Math.max(0.04, 0.12 * Math.max(box.u1 - box.u0, box.v1 - box.v0));
	const u0 = (form.gen === 'revolve' ? Math.min(0, box.u0) : box.u0) - pad;
	const u1 = box.u1 + pad;
	const v0 = box.v0 - pad;
	const v1 = box.v1 + pad;
	const corners = [
		[u0, v0],
		[u1, v0],
		[u1, v1],
		[u0, v1],
	].map(([u, v]) => P(worldPoint(item, form, u, v)));
	if (corners.some((c) => !c)) return;
	ctx.save();
	ctx.fillStyle = 'rgba(244,241,231,.20)';
	ctx.beginPath();
	ctx.moveTo(corners[0][0], corners[0][1]);
	for (const c of corners.slice(1)) ctx.lineTo(c[0], c[1]);
	ctx.closePath();
	ctx.fill();
	ctx.restore();
	// Registration ticks at the four corners.
	const t = pad * 0.45;
	const tick = (u, v, du, dv) => {
		strokePath([P(worldPoint(item, form, u, v)), P(worldPoint(item, form, u + du, v))], INK.graphite, 1.3, null, false);
		strokePath([P(worldPoint(item, form, u, v)), P(worldPoint(item, form, u, v + dv))], INK.graphite, 1.3, null, false);
	};
	tick(u0, v0, t, t);
	tick(u1, v0, -t, t);
	tick(u1, v1, -t, -t);
	tick(u0, v1, t, -t);
	const label = form.gen === 'revolve' ? 'Meridian half-sheet' : form.plane === 'plan' ? 'Ground sheet' : 'Standing sheet';
	const p = corners[3];
	chip(p[0] + 4 + label.length * 3.4, p[1] - 12, label, { serif: true });
}

function drawSeam(o, item, form) {
	const box = ringBox(form);
	const r = box.u1 * 1.4;
	const pts = [];
	const f = { ...form };
	for (let i = 0; i <= 48; i += 1) {
		const th = (i / 48) * Math.PI * 2;
		pts.push(P(worldPoint(item, { ...f, seam: th }, r, box.v0)));
	}
	strokePath(pts, INK.faint, 1, [2, 4], false);
	const sp = P(worldPoint(item, form, r, box.v0));
	if (!sp) return;
	ctx.save();
	ctx.translate(sp[0], sp[1]);
	ctx.rotate(Math.PI / 4);
	ctx.fillStyle = INK.ivory;
	ctx.strokeStyle = INK.graphite;
	ctx.lineWidth = 1.4;
	ctx.fillRect(-4.5, -4.5, 9, 9);
	ctx.strokeRect(-4.5, -4.5, 9, 9);
	ctx.restore();
	chip(sp[0] + 34, sp[1] + 12, `seam ${Math.round(((form.seam || 0) * 180) / Math.PI)}°`, {});
	addHandle({
		x: sp[0],
		y: sp[1],
		r: 10,
		kind: 'seam',
		cursor: 'grab',
		hint: 'Seam · where the turned surface closes; drag around the base',
		down: () => {
			const base = editForm();
			const center = worldPoint(item, form, 0, box.v0);
			let last = null;
			return {
				move(ev) {
					const ray = screenRay(V, ev.offsetX, ev.offsetY);
					const hit = M.rayPlane(ray.origin, ray.dir, center, [0, 1, 0]) || center;
					let th = Math.atan2(hit[2] - center[2], hit[0] - center[0]);
					const step = snapStep(ev, Math.PI / 12);
					if (step) th = Math.round(th / step) * step;
					last = D.setDrawing(obj(), S.drawing.ref, { ...base, seam: th }, `Seam ${Math.round((th * 180) / Math.PI)}°`);
					S.preview = last.ok ? { obj: last.obj, form: { ...D.formAt(last.obj, S.drawing.ref), scale: item.form.scale } } : null;
					hooks.operation('Seam', `${Math.round((th * 180) / Math.PI)}°`, 'turning closes here; the shape is unchanged');
				},
				up() {
					hooks.operation(null);
					if (last && commit(last)) emit('seam');
				},
				cancel() {
					hooks.operation(null);
					S.preview = null;
				},
			};
		},
	});
}

function drawSpanDims(o, item, form) {
	const box = ringBox(form);
	const off = 26 * V.mpp / Math.max(0.2, Math.min(...form.scale.filter((s, i) => i !== 1 || form.plane !== 'plan')));
	const split = S.drawing.split;
	const su = split.u ?? (form.gen === 'revolve' ? null : (box.u0 + box.u1) / 2);
	const sv = split.v ?? (box.v0 + box.v1) / 2;
	const show = S.drag?.span || S.spanHover;
	if (form.gen === 'revolve') {
		const dia = 2 * box.u1;
		const d = dimension(worldPoint(item, form, 0, box.v1), worldPoint(item, form, box.u1, box.v1), worldDir(item, form, sheetFrame(form).v), off, `⌀ ${(dia * form.scale[0]).toFixed(3)}`, {});
		if (d) spanHandles(o, item, form, d, 'dia', dia);
		const h = dimension(worldPoint(item, form, box.u1, box.v0), worldPoint(item, form, box.u1, box.v1), worldDir(item, form, sheetFrame(form).u), off * 1.4, `H ${((box.v1 - box.v0) * form.scale[1]).toFixed(3)}`, {});
		if (h) spanHandles(o, item, form, h, 'v', box.v1 - box.v0, sv);
	} else {
		const du = dimension(worldPoint(item, form, box.u0, box.v0), worldPoint(item, form, box.u1, box.v0), M.v3.scale(worldDir(item, form, sheetFrame(form).v), -1), off, `${(box.u1 - box.u0).toFixed(3)}`, {});
		if (du) spanHandles(o, item, form, du, 'u', box.u1 - box.u0, su);
		const dv = dimension(worldPoint(item, form, box.u1, box.v0), worldPoint(item, form, box.u1, box.v1), worldDir(item, form, sheetFrame(form).u), off, `${(box.v1 - box.v0).toFixed(3)}`, {});
		if (dv) spanHandles(o, item, form, dv, 'v', box.v1 - box.v0, sv);
	}
	if (show && show !== 'dia') {
		const at = show === 'u' ? su : sv;
		const a = show === 'u' ? worldPoint(item, form, at, box.v0 - off) : worldPoint(item, form, box.u0 - off, at);
		const b = show === 'u' ? worldPoint(item, form, at, box.v1 + off) : worldPoint(item, form, box.u1 + off, at);
		strokePath([P(a), P(b)], INK.selDeep, 1, [6, 4], false);
		const anchors = form.gen === 'revolve' ? form.meridian : form.outline;
		for (const an of anchors) {
			const c = show === 'u' ? an.u : an.v;
			if (c > at + 1e-9) {
				const p = P(worldPoint(item, form, an.u, an.v));
				if (!p) continue;
				ctx.save();
				ctx.strokeStyle = INK.selDeep;
				ctx.lineWidth = 1.2;
				ctx.beginPath();
				ctx.arc(p[0], p[1], 9, 0, Math.PI * 2);
				ctx.stroke();
				ctx.restore();
			}
		}
		const pb = P(b);
		if (pb) chip(pb[0], pb[1] - 12, 'beyond this line slides', { color: INK.selDeep });
	}
}

/** Span edit: anchors beyond the split slide rigidly; holes move whole by their centre. */
export function slideSpan(form, axis, at, delta) {
	const f = D.clone(form);
	const key = axis === 'u' ? 'u' : 'v';
	const list = form.gen === 'revolve' ? f.meridian : f.outline;
	for (const a of list) if (a[key] > at + 1e-9) a[key] += delta;
	for (const h of f.holes || []) {
		const c = h.outline.reduce((s, a) => s + a[key], 0) / h.outline.length;
		if (c > at) for (const a of h.outline) a[key] += delta;
	}
	return f;
}

function radial(form, factor) {
	const f = D.clone(form);
	for (const a of f.meridian) a.u *= factor;
	return f;
}

function spanHandles(o, item, form, d, axis, span, at) {
	const label = axis === 'u' ? 'Width of the drawing' : axis === 'dia' ? 'Largest diameter' : form.gen === 'revolve' || form.plane === 'elevation' ? 'Height of the drawing' : 'Depth of the drawing';
	const hint = axis === 'dia' ? `${label} · click to type · scales every radius (keys kept)` : `${label} · drag the end or click to type · anchors beyond the split slide, keys kept`;
	rectHandle(d.rect, {
		kind: 'span',
		cursor: 'pointer',
		hint,
		enter: () => (S.spanHover = axis),
		leave: () => (S.spanHover = null),
		click: () =>
			hooks.editValue({
				x: d.mid[0],
				y: d.mid[1],
				value: span,
				label,
				apply: (v) => {
					const ok = applyDrawing(axis === 'dia' ? radial(editForm(), v / span) : slideSpan(editForm(), axis, at, v - span), `${label} ${v.toFixed(3)} m`);
					if (ok) emit('span-slid');
					return ok;
				},
			}),
	});
	if (axis === 'dia') return;
	addHandle({
		x: d.qb[0],
		y: d.qb[1],
		r: 9,
		kind: 'span-end',
		cursor: 'ew',
		hint: `${label} · drag to slide everything beyond the split`,
		enter: () => (S.spanHover = axis),
		leave: () => (S.spanHover = null),
		down: (e) => {
			const base = editForm();
			const uv0 = uvAt(item, form, e.offsetX, e.offsetY);
			if (!uv0) return null;
			const i = axis === 'u' ? 0 : 1;
			const drag = {
				span: axis,
				move(ev) {
					const uv = uvAt(item, form, ev.offsetX, ev.offsetY);
					if (!uv) return;
					let delta = uv[i] - uv0[i];
					const step = snapStep(ev, DRAW_STEP);
					delta = snapped(span + delta, step) - span;
					liveDrawing(drag, slideSpan(base, axis, at, delta), item);
					hooks.operation(label, `${(span + delta).toFixed(3)} m`, drag.issues?.length ? D.issueMessage(drag.issues[0]) : 'anchors beyond the split slide');
				},
				up() {
					hooks.operation(null);
					endDrawingDrag(drag, `${label}`);
					emit('span-slid');
				},
				cancel() {
					hooks.operation(null);
					cancelDrawingDrag(drag);
				},
			};
			return drag;
		},
	});
}

function drawHoles(o, item, form, refusedKeys) {
	for (const h of form.holes || []) {
		const u = h.outline.reduce((s, a) => s + a.u, 0) / h.outline.length;
		const v = h.outline.reduce((s, a) => s + a.v, 0) / h.outline.length;
		const p = P(worldPoint(item, form, u, v));
		if (!p) continue;
		const selected = S.drawing.hole === h.key;
		const refused = refusedKeys.has(h.key);
		ctx.save();
		ctx.fillStyle = refused ? '#ffe2bd' : selected ? INK.sel : 'rgba(244,241,231,.9)';
		ctx.strokeStyle = refused ? INK.refuse : INK.graphite;
		ctx.lineWidth = 1.3;
		ctx.beginPath();
		ctx.arc(p[0], p[1], 8, 0, Math.PI * 2);
		ctx.fill();
		ctx.stroke();
		ctx.beginPath();
		ctx.arc(p[0], p[1], 3, 0, Math.PI * 2);
		ctx.stroke();
		ctx.restore();
		if (refused) strokePath(h.outline.map((a) => P(worldPoint(item, form, a.u, a.v))), INK.refuse, 2.2, null, true, true);
		addHandle({
			x: p[0],
			y: p[1],
			r: 10,
			kind: 'hole',
			key: h.key,
			cursor: 'move',
			hint: `Hole ${h.key} · drag to move it whole · Delete removes`,
			down: (e) => startHoleDrag(item, h.key, e),
		});
		if (selected) drawHoleDims(o, item, form, h);
	}
}

function drawHoleDims(o, item, form, h) {
	const box = ringBox(form);
	const hu0 = Math.min(...h.outline.map((a) => a.u));
	const hu1 = Math.max(...h.outline.map((a) => a.u));
	const hv0 = Math.min(...h.outline.map((a) => a.v));
	const hv1 = Math.max(...h.outline.map((a) => a.v));
	const off = 14 * V.mpp;
	const vDir = worldDir(item, form, sheetFrame(form).v);
	const uDir = worldDir(item, form, sheetFrame(form).u);
	const specs = [
		{ a: [box.u0, (hv0 + hv1) / 2], b: [hu0, (hv0 + hv1) / 2], dir: vDir, off: 0, label: 'side', value: hu0 - box.u0, apply: (v) => moveHole(h.key, v - (hu0 - box.u0), 0) },
		{ a: [(hu0 + hu1) / 2, box.v0], b: [(hu0 + hu1) / 2, hv0], dir: uDir, off: 0, label: 'base', value: hv0 - box.v0, apply: (v) => moveHole(h.key, 0, v - (hv0 - box.v0)) },
		{ a: [hu0, hv1], b: [hu1, hv1], dir: vDir, label: 'w', value: hu1 - hu0, apply: (v) => resizeHole(h.key, 'u', hu0, v - (hu1 - hu0)) },
		{ a: [hu1, hv0], b: [hu1, hv1], dir: uDir, label: 'h', value: hv1 - hv0, apply: (v) => resizeHole(h.key, 'v', hv0, v - (hv1 - hv0)) },
	];
	for (const s of specs) {
		const d = dimension(worldPoint(item, form, s.a[0], s.a[1]), worldPoint(item, form, s.b[0], s.b[1]), s.dir, s.off ?? off, `${s.label} ${s.value.toFixed(3)}`, { color: INK.selDeep });
		if (d) rectHandle(d.rect, { kind: 'hole-dim', cursor: 'pointer', hint: `Hole ${s.label} · click to type`, click: () => hooks.editValue({ x: d.mid[0], y: d.mid[1], value: s.value, label: `Hole ${s.label}`, apply: (v) => { const ok = s.apply(v); if (ok) emit('hole-typed'); return ok; } }) });
	}
}

function moveHole(key, du, dv) {
	const f = D.clone(editForm());
	const h = f.holes.find((x) => x.key === key);
	for (const a of h.outline) {
		a.u += du;
		a.v += dv;
	}
	return applyDrawing(f, `Move hole ${key}`);
}

function resizeHole(key, axis, low, delta) {
	const f = D.clone(editForm());
	const h = f.holes.find((x) => x.key === key);
	const mid = low + (Math.max(...h.outline.map((a) => a[axis])) - low) / 2;
	for (const a of h.outline) if (a[axis] > mid) a[axis] += delta;
	return applyDrawing(f, `Resize hole ${key}`);
}

/** Commit a discrete drawing edit: accepted when valid, refused with its reason otherwise. */
export function applyDrawing(form, label) {
	const base = obj();
	if (S.held) {
		const issues = D.validateForm(form);
		if (!issues.length) return repairHeld(form);
		S.held = { ...S.held, form, issues };
		hooks.panels();
		hooks.render();
		return true;
	}
	const res = D.setDrawing(base, S.drawing.ref, form, label);
	if (!res.ok) {
		refusal(res);
		return false;
	}
	return commit(res);
}

function withFormObj(o, form) {
	const r = S.drawing.ref;
	const next = D.clone(o);
	if (r.kind === 'part') D.partOf(next, r.id).form = form;
	else D.repeatOf(next, r.repeatId).template.form = form;
	return next;
}

// Segment handles: press and drag to pull a new anchor out of a straight segment.
function drawSegmentsHandles(o, item, form) {
	const list = form.gen === 'revolve' ? form.meridian : form.outline;
	for (let i = 0; i < list.length; i += 1) {
		const a = list[i];
		const b = list[(i + 1) % list.length];
		if (a.smooth || b.smooth) continue;
		const mu = (a.u + b.u) / 2;
		const mv = (a.v + b.v) / 2;
		const p = P(worldPoint(item, form, mu, mv));
		if (!p) continue;
		const hovered = S.hoverHandle?.kind === 'segment' && S.hoverHandle.index === i;
		ctx.save();
		ctx.strokeStyle = hovered ? INK.graphite : INK.faint;
		ctx.lineWidth = 1.2;
		ctx.beginPath();
		ctx.moveTo(p[0] - 4, p[1]);
		ctx.lineTo(p[0] + 4, p[1]);
		ctx.moveTo(p[0], p[1] - 4);
		ctx.lineTo(p[0], p[1] + 4);
		ctx.stroke();
		ctx.restore();
		addHandle({
			x: p[0],
			y: p[1],
			r: 7,
			kind: 'segment',
			index: i,
			cursor: 'crosshair',
			hint: 'Pull a new anchor out of this edge (drag) · it must leave the line',
			down: (e) => startInsertDrag(item, i, e),
		});
	}
}

// ---------------------------------------------------------------------------
// Drawing gestures

function liveDrawing(drag, candidate, item) {
	const issues = D.validateForm(candidate);
	drag.candidate = candidate;
	drag.issues = issues;
	if (issues.length) {
		drag.attempt = { ...candidate, scale: item.form.scale };
	} else {
		drag.attempt = null;
		S.preview = { obj: withFormObj(obj(), candidate), form: { ...candidate, scale: item.form.scale } };
	}
	hooks.render();
}

function endDrawingDrag(drag, label) {
	S.preview = null;
	if (!drag.candidate) return;
	if (drag.issues?.length) {
		S.held = { ref: S.drawing.ref, form: drag.candidate, issues: drag.issues, valid: false, label };
		drag.attempt = null;
		emit('held', { code: drag.issues[0].code });
		hooks.panels();
		hooks.render();
		return;
	}
	if (S.held) return repairHeld(drag.candidate);
	commit(D.setDrawing(obj(), S.drawing.ref, drag.candidate, label));
}

/**
 * A held attempt becomes valid: the repair is accepted at that natural
 * completion, as one history entry that records the whole attempt. No second
 * Apply is asked for; Undo steps back over it like any other change.
 */
function repairHeld(form) {
	const h = S.held;
	const res = D.setDrawing(obj(), h.ref, form, `${h.label} (repaired)`);
	if (!res.ok) {
		S.held = { ...h, form, issues: [{ code: res.code, message: res.message }] };
		refusal(res);
		hooks.panels();
		hooks.render();
		return false;
	}
	const done = commit(res);
	if (done) {
		toast(`Repaired · “${h.label}” accepted as one change. ⌘Z steps back over it.`);
		emit('held-repaired');
		if (h.label.startsWith('Pierce')) emit('pierced');
	}
	return done;
}

function cancelDrawingDrag(drag) {
	drag.attempt = null;
	S.preview = null;
	guides.length = 0;
	hooks.render();
}

function alignGuides(item, form, keys, u, v, ignore) {
	const tol = (8 * V.mpp) / Math.max(0.05, form.scale[0]);
	const list = form.gen === 'revolve' ? form.meridian : form.outline;
	let su = u;
	let sv = v;
	const g = [];
	const others = list.filter((a) => !ignore.has(a.key));
	if (form.gen === 'revolve' && Math.abs(u) < tol) {
		su = 0;
	}
	for (const a of others) {
		if (Math.abs(a.u - u) < tol) {
			su = a.u;
			g.push([P(worldPoint(item, form, a.u, a.v)), null, 'u', a]);
			break;
		}
	}
	for (const a of others) {
		if (Math.abs(a.v - v) < tol) {
			sv = a.v;
			g.push([P(worldPoint(item, form, a.u, a.v)), null, 'v', a]);
			break;
		}
	}
	return { u: su, v: sv, guides: g };
}

function startAnchorDrag(item, key, e) {
	const sel = S.drawing.anchors;
	if (e.shiftKey) {
		if (sel.has(key)) sel.delete(key);
		else sel.add(key);
	} else if (!sel.has(key)) {
		sel.clear();
		sel.add(key);
	}
	S.drawing.hole = null;
	hooks.panels();
	const base = editForm();
	const list = base.gen === 'revolve' ? base.meridian : base.outline;
	const grabbed = list.find((a) => a.key === key);
	const uv0 = uvAt(item, item.form, e.offsetX, e.offsetY);
	if (!uv0 || !grabbed) return null;
	const keys = new Set(sel);
	const drag = {
		moving: keys,
		moved: false,
		move(ev) {
			const uv = uvAt(item, item.form, ev.offsetX, ev.offsetY);
			if (!uv) return;
			const step = snapStep(ev, DRAW_STEP);
			let tu = snapped(grabbed.u + uv[0] - uv0[0], step);
			let tv = snapped(grabbed.v + uv[1] - uv0[1], step);
			guides.length = 0;
			if (S.snap !== !!(ev.ctrlKey || ev.metaKey)) {
				const al = alignGuides(item, item.form, keys, tu, tv, keys);
				tu = al.u;
				tv = al.v;
				const here = P(worldPoint(item, item.form, tu, tv));
				for (const [p, , axis] of al.guides) if (p && here) guides.push([p, here]);
			}
			const du = tu - grabbed.u;
			const dv = tv - grabbed.v;
			if (Math.abs(du) + Math.abs(dv) > 1e-9) drag.moved = true;
			const f = D.clone(base);
			const l = f.gen === 'revolve' ? f.meridian : f.outline;
			for (const a of l) {
				if (keys.has(a.key)) {
					a.u += du;
					a.v += dv;
				}
			}
			liveDrawing(drag, f, item);
			const a = l.find((x) => x.key === key);
			hooks.operation(keys.size > 1 ? `Move ${keys.size} anchors` : `Anchor ${key}`, `${a.u.toFixed(3)}, ${a.v.toFixed(3)}`, drag.issues?.length ? D.issueMessage(drag.issues[0]) : 'U, V on the sheet · Ctrl inverts snapping · Shift is fine');
		},
		up() {
			guides.length = 0;
			hooks.operation(null);
			if (!drag.moved) {
				S.preview = null;
				hooks.render();
				return;
			}
			endDrawingDrag(drag, keys.size > 1 ? `Move ${keys.size} anchors` : `Move anchor ${key}`);
			emit('anchor-moved');
		},
		cancel() {
			guides.length = 0;
			hooks.operation(null);
			cancelDrawingDrag(drag);
		},
	};
	return drag;
}

function startHoleDrag(item, key, e) {
	S.drawing.hole = key;
	S.drawing.anchors.clear();
	hooks.panels();
	const base = editForm();
	const uv0 = uvAt(item, item.form, e.offsetX, e.offsetY);
	if (!uv0) return null;
	const drag = {
		moved: false,
		move(ev) {
			const uv = uvAt(item, item.form, ev.offsetX, ev.offsetY);
			if (!uv) return;
			const step = snapStep(ev, DRAW_STEP);
			const du = snapped(uv[0] - uv0[0], step);
			const dv = snapped(uv[1] - uv0[1], step);
			drag.moved = drag.moved || Math.abs(du) + Math.abs(dv) > 1e-9;
			const f = D.clone(base);
			for (const a of f.holes.find((h) => h.key === key).outline) {
				a.u += du;
				a.v += dv;
			}
			liveDrawing(drag, f, item);
			hooks.operation(`Hole ${key}`, `${du >= 0 ? '+' : ''}${du.toFixed(3)}, ${dv >= 0 ? '+' : ''}${dv.toFixed(3)}`, drag.issues?.length ? D.issueMessage(drag.issues[0]) : 'moves whole · keeps its keys');
		},
		up() {
			hooks.operation(null);
			if (!drag.moved) {
				S.preview = null;
				hooks.render();
				return;
			}
			endDrawingDrag(drag, `Move hole ${key}`);
			emit('hole-moved');
		},
		cancel() {
			hooks.operation(null);
			cancelDrawingDrag(drag);
		},
	};
	return drag;
}

function startInsertDrag(item, index, e) {
	const base = editForm();
	const list = base.gen === 'revolve' ? base.meridian : base.outline;
	const a = list[index];
	const b = list[(index + 1) % list.length];
	const key = base.nextKey;
	const drag = {
		moved: false,
		move(ev) {
			const uv = uvAt(item, item.form, ev.offsetX, ev.offsetY);
			if (!uv) return;
			const step = snapStep(ev, DRAW_STEP);
			const f = D.clone(base);
			const l = f.gen === 'revolve' ? f.meridian : f.outline;
			l.splice(index + 1, 0, { key, u: snapped(uv[0], step), v: snapped(uv[1], step), smooth: false });
			f.nextKey = key + 1;
			drag.moved = true;
			liveDrawing(drag, f, item);
			hooks.operation(`New anchor ${key}`, `${snapped(uv[0], step).toFixed(3)}, ${snapped(uv[1], step).toFixed(3)}`, drag.issues?.length ? D.issueMessage(drag.issues[0]) : `fresh key ${key} · next key ${key + 1}`);
		},
		up() {
			hooks.operation(null);
			if (!drag.moved) {
				const f = D.clone(base);
				const l = f.gen === 'revolve' ? f.meridian : f.outline;
				l.splice(index + 1, 0, { key, u: (a.u + b.u) / 2, v: (a.v + b.v) / 2, smooth: false });
				refusal({ code: 'collinear', message: 'A new anchor must leave the line: drag it out of the edge.' });
				return;
			}
			endDrawingDrag(drag, `Insert anchor ${key}`);
			S.drawing.anchors = new Set([key]);
			emit('anchor-inserted');
		},
		cancel() {
			hooks.operation(null);
			cancelDrawingDrag(drag);
		},
	};
	return drag;
}

export function toggleSmooth(key) {
	const f = D.clone(editForm());
	const list = f.gen === 'revolve' ? f.meridian : f.outline;
	const a = list.find((x) => x.key === key);
	if (!a) {
		refusal({ code: 'curved-hole', message: 'Holes are straight loops in this capability.' });
		return;
	}
	a.smooth = !a.smooth;
	applyDrawing(f, `${a.smooth ? 'Smooth' : 'Corner'} anchor ${key}`);
	emit('smooth-toggled');
}

export function deleteSelectionInDrawing() {
	const f = D.clone(editForm());
	if (S.drawing.hole) {
		f.holes = f.holes.filter((h) => h.key !== S.drawing.hole);
		const k = S.drawing.hole;
		S.drawing.hole = null;
		return applyDrawing(f, `Remove hole ${k}`);
	}
	const keys = S.drawing.anchors;
	if (!keys.size) return false;
	const list = f.gen === 'revolve' ? 'meridian' : 'outline';
	const remaining = f[list].filter((a) => !keys.has(a.key));
	if (remaining.length < 3) {
		refusal({ code: 'too-few-anchors', message: 'A drawing keeps at least three anchors.' });
		return false;
	}
	f[list] = remaining;
	const n = keys.size;
	S.drawing.anchors = new Set();
	const ok = applyDrawing(f, `Remove ${n > 1 ? `${n} anchors` : 'anchor'}`);
	if (ok) emit('anchor-removed');
	return ok;
}

export function nudgeAnchors(du, dv) {
	const keys = S.drawing.anchors;
	const f = D.clone(editForm());
	const list = f.gen === 'revolve' ? f.meridian : f.outline;
	let n = 0;
	for (const a of list) {
		if (keys.has(a.key)) {
			a.u += du;
			a.v += dv;
			n += 1;
		}
	}
	if (S.drawing.hole) {
		for (const a of f.holes.find((h) => h.key === S.drawing.hole).outline) {
			a.u += du;
			a.v += dv;
		}
		n += 1;
	}
	if (!n) return false;
	return applyDrawing(f, `Nudge ${n > 1 ? `${n} anchors` : 'anchor'}`);
}

// ---------------------------------------------------------------------------
// Pierce: press-drag-release on the open drawing to add a straight hole.

export function pierceHover(e) {
	const o = obj();
	const ev = evalOf(o);
	const item = drawingSubject(o, ev);
	if (!item || item.form.gen !== 'extrude') return (S.pierceHover = null);
	const uv = uvAt(item, item.form, e.offsetX, e.offsetY);
	S.pierceHover = uv ? { uv, item } : null;
}

function drawPierceHover(o, ev) {
	const { uv, item } = S.pierceHover;
	const step = S.snap ? DRAW_STEP : 0;
	const u = snapped(uv[0], step);
	const v = snapped(uv[1], step);
	const r = [
		[u - 0.04, v - 0.06],
		[u + 0.04, v - 0.06],
		[u + 0.04, v + 0.06],
		[u - 0.04, v + 0.06],
	];
	strokePath(r.map(([a, b]) => P(worldPoint(item, item.form, a, b))), INK.graphite, 1.2, [4, 3], true, true);
}

export function startPierce(e) {
	const o = obj();
	const ev = evalOf(o);
	const item = drawingSubject(o, ev);
	if (!item || item.form.gen !== 'extrude') {
		refusal({ code: 'revolve-unsupported-topology', message: 'Pierce works on pushed drawings; a turned meridian has no holes.' });
		return null;
	}
	const base = editForm();
	if ((base.holes || []).length >= 8) {
		refusal({ code: 'too-many-holes', message: 'A drawing can have at most 8 holes.' });
		return null;
	}
	const step = snapStep(e, DRAW_STEP);
	const uv0 = uvAt(item, item.form, e.offsetX, e.offsetY);
	if (!uv0) return null;
	const p0 = [snapped(uv0[0], step), snapped(uv0[1], step)];
	const holeKey = base.nextKey;
	const make = (p1) => {
		let u0 = Math.min(p0[0], p1[0]);
		let u1 = Math.max(p0[0], p1[0]);
		let v0 = Math.min(p0[1], p1[1]);
		let v1 = Math.max(p0[1], p1[1]);
		if (u1 - u0 < 0.004 && v1 - v0 < 0.004) {
			u0 = p0[0] - 0.04;
			u1 = p0[0] + 0.04;
			v0 = p0[1] - 0.06;
			v1 = p0[1] + 0.06;
		}
		const f = D.clone(base);
		f.holes = [...(f.holes || []), { key: holeKey, outline: [{ key: holeKey + 1, u: u0, v: v0, smooth: false }, { key: holeKey + 2, u: u1, v: v0, smooth: false }, { key: holeKey + 3, u: u1, v: v1, smooth: false }, { key: holeKey + 4, u: u0, v: v1, smooth: false }] }];
		f.nextKey = holeKey + 5;
		return f;
	};
	const drag = {
		move(ev) {
			const uv = uvAt(item, item.form, ev.offsetX, ev.offsetY);
			if (!uv) return;
			const s = snapStep(ev, DRAW_STEP);
			liveDrawing(drag, make([snapped(uv[0], s), snapped(uv[1], s)]), item);
			hooks.operation('Pierce', `hole ${holeKey}`, drag.issues?.length ? D.issueMessage(drag.issues[0]) : 'drag to size · release to cut');
		},
		up() {
			hooks.operation(null);
			if (!drag.candidate) liveDrawing(drag, make(p0), item);
			S.drawing.hole = holeKey;
			endDrawingDrag(drag, `Pierce hole ${holeKey}`);
			if (!S.held) emit('pierced');
		},
		cancel() {
			hooks.operation(null);
			cancelDrawingDrag(drag);
		},
	};
	return drag;
}

// ---------------------------------------------------------------------------
// Repeat rail: slots, spacing and count handles.

function drawRepeatRail(o, ev, rep, faint = false) {
	if (!rep) return;
	const items = ev.items.filter((it) => it.ref.repeatId === rep.id);
	if (!items.length) return;
	const ax = 'xyz'.indexOf(rep.axis);
	const dir = [0, 0, 0];
	dir[ax] = 1;
	const b = items[0].mesh.bounds;
	const below = [0, b.min[1] - 0.012, b.max[2] + 0.03];
	if (rep.axis === 'z') below[2] = 0;
	const at = (pos) => M.v3.add(pos, below);
	const first = at(items[0].pos);
	const lastPos = at(items[items.length - 1].pos);
	const spacing = items.length > 1 ? items[1].pos[ax] - items[0].pos[ax] : rep.spacing;
	const color = faint ? INK.soft : INK.graphite;
	strokePath([P(M.v3.sub(first, M.v3.scale(dir, spacing * 0.4))), P(M.v3.add(lastPos, M.v3.scale(dir, spacing * 0.4)))], color, 1.4);
	items.forEach((it, i) => {
		const p = P(at(it.pos));
		if (!p) return;
		const selected = S.sel?.kind === 'member' && S.sel.repeatId === rep.id && S.sel.index === i;
		ctx.save();
		ctx.lineWidth = 1.5;
		ctx.strokeStyle = color;
		ctx.fillStyle = it.suppressed ? 'rgba(244,241,231,.2)' : selected ? INK.sel : INK.ivory;
		ctx.beginPath();
		ctx.arc(p[0], p[1], 5.5, 0, Math.PI * 2);
		ctx.fill();
		if (it.suppressed) ctx.setLineDash([2, 2]);
		ctx.stroke();
		ctx.restore();
		if (!faint) {
			ctx.save();
			ctx.font = '10px SFMono-Regular,ui-monospace,monospace';
			ctx.fillStyle = it.suppressed ? INK.soft : INK.graphite;
			ctx.textAlign = 'center';
			ctx.fillText(String(i + 1), p[0], p[1] + 18);
			ctx.restore();
			addHandle({ x: p[0], y: p[1], r: 8, kind: 'slot', cursor: 'pointer', hint: `${rep.name} ${i + 1}${it.suppressed ? ' (hidden)' : ''} · click to select · double-click to ${it.suppressed ? 'show' : 'hide'}`, click: () => hooks.select({ kind: 'member', repeatId: rep.id, index: i }), dbl: () => hooks.setMemberHidden(rep.id, i, !it.suppressed) });
		}
	});
	if (faint) return;
	const countBind = D.bindingFor(o, 'repeat', rep.id, 'count');
	const spacingBind = D.bindingFor(o, 'repeat', rep.id, 'spacing');
	// Spacing handle at slot 2: dragging it sets the spacing.
	if (items.length > 1) {
		const p = P(at(items[1].pos));
		const d = dimension(at(items[0].pos), at(items[1].pos), [0, -1, 0], 0.03, `${spacing.toFixed(3)}`, { color: spacingBind ? INK.relate : INK.graphite, driven: !!spacingBind });
		if (p) {
			ctx.save();
			ctx.strokeStyle = spacingBind ? INK.relate : INK.graphite;
			ctx.lineWidth = 1.6;
			ctx.beginPath();
			ctx.arc(p[0], p[1], 9, 0, Math.PI * 2);
			ctx.stroke();
			ctx.restore();
			addHandle({ x: p[0], y: p[1], r: 10, kind: 'spacing', cursor: 'ew', hint: 'Spacing · drag slot 2', down: (e) => startRepeatDrag(o, rep, 'spacing', items, dir, e) });
		}
		if (d) rectHandle(d.rect, { kind: 'spacing-label', cursor: 'pointer', hint: 'Spacing · click to type', click: () => hooks.editValue({ x: d.mid[0], y: d.mid[1], value: spacing, label: 'Spacing', apply: (v) => commit(D.updateRepeat(obj(), rep.id, { spacing: v }, `Spacing ${v.toFixed(3)} m`)) }) });
	}
	const tipW = M.v3.add(lastPos, M.v3.scale(dir, spacing * 0.75));
	const tip = P(tipW);
	const from = P(lastPos);
	if (tip && from) {
		const col = countBind ? INK.relate : INK.graphite;
		strokePath([from, tip], col, 1.8);
		arrowHead(from, tip, col, 10);
		const r = chip(tip[0] + 22, tip[1], `×${rep.members.length}`, { color: col, stroke: countBind ? INK.relate : undefined, bold: true });
		if (countBind) knot(r.x - 3, tip[1]);
		addHandle({
			x: tip[0],
			y: tip[1],
			r: 12,
			kind: 'count',
			port: { scope: 'repeat', id: rep.id, port: 'count' },
			value: rep.members.length,
			cursor: 'ew',
			hint: countBind ? `${D.paramName(o, countBind)} drives the count · drag to change ${D.paramName(o, countBind)}` : 'Count · drag along the rail; new slots get fresh identities, removed slots retire',
			down: (e) => startRepeatDrag(o, rep, 'count', items, dir, e),
		});
	}
}

function startRepeatDrag(o, rep, which, items, dir, e) {
	const baseObj = obj();
	const origin = items[0].pos;
	const spacing = items.length > 1 ? items[1].pos['xyz'.indexOf(rep.axis)] - origin['xyz'.indexOf(rep.axis)] : rep.spacing;
	const countBind = D.bindingFor(o, 'repeat', rep.id, 'count');
	const spacingBind = D.bindingFor(o, 'repeat', rep.id, 'spacing');
	let last = null;
	const drag = {
		measure: which === 'count' && countBind ? countBind.expr.param : null,
		move(ev) {
			const t = lineParam(origin, dir, ev.offsetX, ev.offsetY);
			if (which === 'spacing') {
				const s = Math.max(0.001, snapped(t, snapStep(ev, DRAW_STEP)) || t);
				if (spacingBind) {
					last = invertible(spacingBind) ? (() => {
						const d = driveThroughValue(baseObj, spacingBind, s);
						return D.setParamValue(baseObj, d.param, d.value);
					})() : D.updateRepeat(baseObj, rep.id, { spacing: s });
				} else last = D.updateRepeat(baseObj, rep.id, { spacing: s }, `Spacing ${s.toFixed(3)} m`);
				hooks.operation('Spacing', `${s.toFixed(3)} m`, last.ok ? `${rep.members.length} slots` : last.message);
			} else {
				const n = M.clamp(Math.round(t / spacing) + 1, 1, 128);
				if (countBind) {
					const p = baseObj.params.find((q) => q.id === countBind.expr.param);
					last = D.setParamValue(baseObj, p.id, M.clamp(n, p.min, p.max));
				} else last = D.updateRepeat(baseObj, rep.id, { count: n }, `${rep.name} ×${n}`);
				const was = rep.members.length;
				const now = last.ok ? D.repeatOf(last.obj, rep.id).members.length : n;
				hooks.operation('Count', `×${now}`, last.ok ? (now > was ? `${now - was} new slot${now - was > 1 ? 's' : ''} get fresh identities on release` : now < was ? `${was - now} slot${was - now > 1 ? 's' : ''} retire on release` : 'unchanged') : last.message);
			}
			S.preview = last?.ok ? { obj: last.obj } : null;
		},
		up() {
			hooks.operation(null);
			S.preview = null;
			if (!last) return;
			if (last.ok && which === 'count') {
				const before = rep.members.length;
				const after = D.repeatOf(last.obj, rep.id).members.length;
				if (before === after) {
					hooks.render();
					return;
				}
			}
			commit(last);
			emit(which === 'count' ? 'count-changed' : 'spacing-changed');
		},
		cancel() {
			hooks.operation(null);
			S.preview = null;
		},
	};
	return drag;
}

// ---------------------------------------------------------------------------
// Relationships: violet strings from the Measures stick to what each measure drives.

export function bindingAnchor(o, ev, b) {
	const t = b.target;
	if (t.scope === 'part') {
		const it = ev.items.find((x) => x.key === t.id);
		if (!it) return null;
		const bb = it.mesh.bounds;
		const m = itemMatrix(it);
		if (t.port === 'size-y') return M.transformPoint(m, [bb.max[0], (bb.min[1] + bb.max[1]) / 2, bb.max[2]]).slice(0, 3);
		if (t.port === 'size-x') return M.transformPoint(m, [(bb.min[0] + bb.max[0]) / 2, bb.min[1], bb.max[2]]).slice(0, 3);
		if (t.port === 'size-z') return M.transformPoint(m, [bb.max[0], bb.min[1], (bb.min[2] + bb.max[2]) / 2]).slice(0, 3);
		return it.pos;
	}
	const items = ev.items.filter((x) => x.ref.repeatId === t.id);
	if (!items.length) return null;
	if (t.port === 'count') return items[items.length - 1].pos;
	return items[0].pos;
}

function drawStrings(o, ev, paramId, strength) {
	const x = S.stickX?.get(paramId);
	if (x === undefined) return;
	const start = [x, V.h + 4];
	for (const b of o.bindings) {
		const uses = b.expr.kind === 'integer' ? b.expr.param === paramId : b.expr.terms.some((t) => t.param === paramId);
		if (!uses) continue;
		const a = bindingAnchor(o, ev, b);
		const p = a && P(a);
		if (!p) continue;
		ctx.save();
		ctx.strokeStyle = INK.relate;
		ctx.globalAlpha = strength;
		ctx.lineWidth = 1.5;
		ctx.setLineDash([2, 4]);
		ctx.beginPath();
		ctx.moveTo(start[0], start[1]);
		ctx.bezierCurveTo(start[0], start[1] - 80, p[0], p[1] + 80, p[0], p[1]);
		ctx.stroke();
		ctx.restore();
		knot(p[0], p[1]);
	}
}

/** Above this many ties, Relate shows knots at tied ports and keeps strings for the measure in hand. */
const STRING_BUDGET = 12;

function drawAllRelations(o, ev) {
	if (o.bindings.length <= STRING_BUDGET) {
		for (const p of o.params) if (p.id !== S.measure && p.id !== S.measureHover) drawStrings(o, ev, p.id, 0.28);
		return;
	}
	// Crowded: every tied port wears a knot with its measure's initials. Knots
	// that fall together on screen merge and say how many ties they hold.
	const knots = [];
	for (const b of o.bindings) {
		const pid = b.expr.kind === 'integer' ? b.expr.param : b.expr.terms[0]?.param;
		if (pid === S.measure || pid === S.measureHover) continue;
		const a = bindingAnchor(o, ev, b);
		const q = a && P(a);
		if (!q) continue;
		const near = knots.find((k) => Math.hypot(k.x - q[0], k.y - q[1]) < 14);
		if (near) {
			near.n += 1;
			for (const t of b.expr.kind === 'integer' ? [b.expr.param] : b.expr.terms.map((t) => t.param)) near.ids.add(t);
			continue;
		}
		knots.push({ x: q[0], y: q[1], n: 1, ids: new Set(b.expr.kind === 'integer' ? [b.expr.param] : b.expr.terms.map((t) => t.param)) });
	}
	const initials = (id) => (o.params.find((p) => p.id === id)?.name || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2);
	for (const k of knots) {
		knot(k.x, k.y);
		const label = k.n > 1 ? `${[...k.ids].map(initials).join('·')} ×${k.n}` : initials([...k.ids][0]);
		ctx.save();
		ctx.font = '600 9px SFMono-Regular,ui-monospace,monospace';
		ctx.fillStyle = INK.relate;
		ctx.globalAlpha = 0.85;
		ctx.fillText(label, k.x + 6, k.y - 5);
		ctx.restore();
	}
}

function drawIdentities(o, ev) {
	for (const it of ev.items) {
		const bb = it.mesh.bounds;
		const top = M.transformPoint(itemMatrix(it), [(bb.min[0] + bb.max[0]) / 2, bb.max[1], (bb.min[2] + bb.max[2]) / 2]);
		const p = P(top.slice(0, 3));
		if (!p) continue;
		chip(p[0], p[1] - 12, it.key, { color: it.suppressed ? INK.soft : INK.graphite, fill: 'rgba(233,225,242,.94)', stroke: INK.relate });
	}
}

// ---------------------------------------------------------------------------
// Draft: a new outline, rectangle or round on the chosen sheet.

export function draftSheet() {
	if (S.sheet === 'standing') return { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1], plane: 'elevation', label: 'Standing sheet' };
	if (S.sheet === 'face' && S.faceSheet) return S.faceSheet;
	return { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0], plane: 'plan', label: 'Ground sheet' };
}

export function draftUV(e) {
	const sh = draftSheet();
	const ray = screenRay(V, e.offsetX, e.offsetY);
	let hit = M.rayPlane(ray.origin, ray.dir, sh.origin, sh.n) || M.rayPlane(ray.origin, ray.dir, sh.origin, M.v3.scale(sh.n, -1));
	if (!hit) return null;
	const rel = M.v3.sub(hit, sh.origin);
	const step = snapStep(e, 0.01);
	return [snapped(M.v3.dot(rel, sh.u), step), snapped(M.v3.dot(rel, sh.v), step)];
}

function sheetWorld(sh, u, v) {
	return M.v3.add(sh.origin, M.v3.add(M.v3.scale(sh.u, u), M.v3.scale(sh.v, v)));
}

function drawDraft() {
	const sh = draftSheet();
	const d = S.draft;
	const cur = S.draftCursor;
	// The sheet itself: a quiet framed field around the origin or cursor.
	const c = cur || [0, 0];
	const half = 0.6;
	const cu = Math.round(c[0] * 2) / 2;
	const cv = Math.round(c[1] * 2) / 2;
	const corners = [
		[cu - half, cv - half],
		[cu + half, cv - half],
		[cu + half, cv + half],
		[cu - half, cv + half],
	].map(([u, v]) => P(sheetWorld(sh, u, v)));
	if (!corners.some((x) => !x)) {
		ctx.save();
		ctx.fillStyle = sh.plane === 'plan' ? 'rgba(244,241,231,.12)' : 'rgba(244,241,231,.3)';
		ctx.beginPath();
		ctx.moveTo(corners[0][0], corners[0][1]);
		for (const k of corners.slice(1)) ctx.lineTo(k[0], k[1]);
		ctx.closePath();
		ctx.fill();
		ctx.restore();
		strokePath([...corners, corners[0]], INK.faint, 1, [3, 5], false);
		chip(corners[3][0] + 50, corners[3][1] - 10, sh.label, { serif: true });
	}
	if (cur) {
		const p = P(sheetWorld(sh, cur[0], cur[1]));
		if (p) {
			strokePath([[p[0] - 9, p[1]], [p[0] + 9, p[1]]], INK.graphite, 1, null, false);
			strokePath([[p[0], p[1] - 9], [p[0], p[1] + 9]], INK.graphite, 1, null, false);
		}
	}
	if (S.make === 'turn') {
		const a = P(sheetWorld(sh, 0, -0.05));
		const b = P(sheetWorld(sh, 0, 0.6));
		strokePath([a, b], INK.graphite, 1.2, [10, 3, 2, 3]);
		if (b) chip(b[0], b[1] - 10, 'turning axis · draw to its right', {});
	}
	if (!d) return;
	if (d.kind === 'outline') {
		const pts = d.points.map(([u, v]) => P(sheetWorld(sh, u, v)));
		if (cur) pts.push(P(sheetWorld(sh, cur[0], cur[1])));
		strokePath(pts, INK.graphite, 1.6);
		d.points.forEach(([u, v], i) => anchorMark(P(sheetWorld(sh, u, v)), false, i === 0 && d.points.length >= 3 ? 'selected' : ''));
		if (cur && d.points.length) {
			const l = d.points[d.points.length - 1];
			const len = Math.hypot(cur[0] - l[0], cur[1] - l[1]);
			const p = P(sheetWorld(sh, (cur[0] + l[0]) / 2, (cur[1] + l[1]) / 2));
			if (p && len > 0.001) chip(p[0], p[1] - 12, len.toFixed(3), {});
		}
	} else if (d.kind === 'rect' && cur) {
		const [u0, v0] = d.start;
		const r = [
			[u0, v0],
			[cur[0], v0],
			[cur[0], cur[1]],
			[u0, cur[1]],
		];
		strokePath(r.map(([u, v]) => P(sheetWorld(sh, u, v))), INK.graphite, 1.6, null, true, true);
		const p = P(sheetWorld(sh, (u0 + cur[0]) / 2, Math.min(v0, cur[1])));
		if (p) chip(p[0], p[1] + 14, `${Math.abs(cur[0] - u0).toFixed(3)} × ${Math.abs(cur[1] - v0).toFixed(3)}`, {});
	} else if (d.kind === 'round' && cur) {
		const r = Math.hypot(cur[0] - d.start[0], cur[1] - d.start[1]);
		const pts = [];
		for (let i = 0; i <= 48; i += 1) {
			const t = (i / 48) * Math.PI * 2;
			pts.push(P(sheetWorld(sh, d.start[0] + Math.cos(t) * r, d.start[1] + Math.sin(t) * r)));
		}
		strokePath(pts, INK.graphite, 1.6);
		const p = P(sheetWorld(sh, d.start[0], d.start[1]));
		if (p) chip(p[0], p[1], `r ${r.toFixed(3)}`, {});
	}
}

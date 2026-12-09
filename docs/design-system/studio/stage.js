// Object Studio specimen · the Stage: rendering, picking and the quiet overlay.
//
// Quiet Stage: an ordinary selection shows an outline only. Instruments appear
// by gesture or intention: a face arrow on the hovered face of the selection,
// the locked sheet while drawing, dimensions during a gesture, and optional
// overlays (Dimensions, Relationships, Construction, Grid) or a held peek (C).

import * as D from './model.js';
import * as G from './geometry.js';
import * as M from './math.js';
import { Renderer } from './renderer.js';
import { S, obj, viewMatrices, project, screenRay, stepTween, hooks, heldOn } from './state.js';

export let R = null;
export let V = null;
let marks = null;
let ctx = null;
let dirty = true;
export const requestRender = () => (dirty = true);

export function init() {
	R = new Renderer(document.getElementById('gl'));
	marks = document.getElementById('marks');
	ctx = marks.getContext('2d');
	const loop = (now) => {
		const moved = stepTween(now);
		if (dirty || moved || S.learnAnim) frame();
		requestAnimationFrame(loop);
	};
	requestAnimationFrame(loop);
	new ResizeObserver(() => requestRender()).observe(document.getElementById('stage'));
}

// ---------------------------------------------------------------------------
// Evaluation of what the Stage shows (accepted source, or a live preview)

export function shownObject() {
	return S.preview?.obj || obj();
}

export function currentItems() {
	if (S.workspace === 'world') return worldItems();
	const o = shownObject();
	const ev = D.evaluate(o);
	return ev.items;
}

function worldItems() {
	const items = [];
	for (const e of S.doc.world || []) {
		const o = S.doc.objects[e.objectId];
		if (!o) continue;
		const base = M.compose(e.pos, [0, e.yaw, 0]);
		for (const it of D.evaluate(o).items) items.push({ ...it, key: `${e.id}:${it.key}`, entId: e.id, model: M.multiply(base, it.model) });
	}
	return items;
}

/** Local sheet coordinates of a part to part-local 3D. */
export const sheetLocal = (part, u, v, w = 0) => (part.drawing.up ? [u, v, w] : [u, w, v]);
export function sheetWorld(model, part, u, v, w = 0) {
	return M.transformPoint(model, sheetLocal(part, u, v, w)).slice(0, 3);
}

// ---------------------------------------------------------------------------
// Picking: a CPU ray against evaluated meshes gives the face, not just the part.

export function hitTest(x, y, items = currentItems()) {
	if (!V) return null;
	const ray = screenRay(V, x, y);
	let best = null;
	for (const it of items) {
		if (!it.mesh) continue;
		const inv = M.invert(it.model);
		const h = G.raycast(it.mesh, it.model, inv, ray.origin, ray.dir);
		if (h && (!best || h.t < best.hit.t)) best = { item: it, hit: h };
	}
	if (best) best.face = classify(best.item, best.hit);
	return best;
}

export function classify(item, hit) {
	const n = hit.localNormal;
	const part = item.part;
	if (part.drawing.up) {
		if (n[1] > 0.9) return 'top';
		if (n[1] < -0.9) return 'bottom';
		return part.op.kind === 'turn' ? 'curved' : 'side';
	}
	if (n[1] > 0.9) return 'top';
	if (n[1] < -0.9) return 'bottom';
	if (Math.abs(n[1]) < 0.25) {
		if (Math.abs(n[0]) >= Math.abs(n[2])) return n[0] > 0 ? 'right' : 'left';
		return n[2] > 0 ? 'back' : 'front';
	}
	return 'edge';
}

export const FACE_PORT = { top: ['height', 'max'], right: ['width', 'max'], left: ['width', 'min'], back: ['depth', 'max'], front: ['depth', 'min'], curved: ['width', 'max'] };

/** Face centre (world) and outward normal (world) of a classified face. */
export function faceFrame(item, face, hit) {
	const b = item.mesh.bounds;
	const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
	let p;
	let n;
	if (face === 'top') (p = [c[0], b.max[1], c[2]]), (n = [0, 1, 0]);
	else if (face === 'bottom') (p = [c[0], b.min[1], c[2]]), (n = [0, -1, 0]);
	else if (face === 'right') (p = [b.max[0], c[1], c[2]]), (n = [1, 0, 0]);
	else if (face === 'left') (p = [b.min[0], c[1], c[2]]), (n = [-1, 0, 0]);
	else if (face === 'back') (p = [c[0], c[1], b.max[2]]), (n = [0, 0, 1]);
	else if (face === 'front') (p = [c[0], c[1], b.min[2]]), (n = [0, 0, -1]);
	else {
		const lp = hit ? hit.localPoint : [b.max[0], c[1], c[2]];
		const d = Math.hypot(lp[0], lp[2]) || 1;
		const r = Math.max(Math.abs(b.max[0]), Math.abs(b.min[0]));
		p = [(lp[0] / d) * r, lp[1], (lp[2] / d) * r];
		n = [lp[0] / d, 0, lp[2] / d];
	}
	const wp = M.transformPoint(item.model, p).slice(0, 3);
	const wn = M.v3.norm(M.transformDir(item.model, n));
	return { p: wp, n: wn };
}

/** Distance along a world line (origin, dir) nearest to the cursor ray. */
export function axisDrag(origin, dir, x, y) {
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

/** Cursor on a plane (point, normal) in world space. */
export function onPlane(x, y, p0, n) {
	const ray = screenRay(V, x, y);
	return M.rayPlane(ray.origin, ray.dir, p0, n);
}

// ---------------------------------------------------------------------------
// Frame

const finishOf = (id) => D.finishById(id);

function frame() {
	dirty = false;
	const stage = document.getElementById('stage');
	const w = stage.clientWidth;
	const h = stage.clientHeight;
	if (!w || !h) return;
	const dpr = Math.min(2, window.devicePixelRatio || 1);
	S.viewport = { w, h };
	R.resize(w, h, dpr);
	if (marks.width !== Math.round(w * dpr) || marks.height !== Math.round(h * dpr)) {
		marks.width = Math.round(w * dpr);
		marks.height = Math.round(h * dpr);
	}
	V = viewMatrices(w, h);
	const items = currentItems();
	const selKey = S.sel?.partId;
	const dependants = new Set(S.preview?.dependants || []);
	const frameItems = [];
	let pick = 1;
	for (const it of items) {
		if (!it.mesh) continue;
		const f = finishOf(it.part.finish);
		let flags = 0;
		if (S.workspace === 'world') {
			if (S.worldSel && it.entId === S.worldSel) flags |= 1;
			else if (S.hover?.item?.entId === it.entId) flags |= 2;
		} else {
			if (selKey && it.partId === selKey && !it.member) flags |= 1;
			else if (selKey && it.partId === selKey && S.repeatHud) flags |= 2;
			else if (dependants.has(it.partId)) flags |= 2;
			else if (S.hover && S.hover.item?.key === it.key && !S.drag) flags |= 2;
		}
		const held = S.workspace === 'studio' && heldOn(it.partId);
		frameItems.push({ mesh: it.mesh, model: it.model, color: f.color, rough: f.rough, metal: f.metal, pick: pick++, flags, ghost: !!it.ghost, refuse: !!held && held.kind === 'param' });
	}
	for (const g of S.ghosts || []) frameItems.push({ ...g, pick: pick++, ghost: true, flags: 0 });
	const b = items.reduce((acc, it) => {
		const ib = D.itemBounds(it);
		if (!ib) return acc;
		return { min: acc.min.map((v, k) => Math.min(v, ib.min[k])), max: acc.max.map((v, k) => Math.max(v, ib.max[k])) };
	}, { min: [-0.3, 0, -0.3], max: [0.3, 0.3, 0.3] });
	const focus = M.v3.scale(M.v3.add(b.min, b.max), 0.5);
	const radius = Math.max(0.3, M.v3.len(M.v3.sub(b.max, b.min)) / 2);
	R.render({ viewProj: V.viewProj, eye: V.eye, focus, radius, items: frameItems, ground: S.workspace === 'world' ? 'world' : S.context === 'none' ? null : 'mat', grid: S.overlays.grid ? 1 : 0, light: S.workspace === 'world' ? 'world' : S.light, edges: 1 });
	drawMarks(items, dpr);
	hooks.dview();
}

// ---------------------------------------------------------------------------
// Overlay

const INK = '#1f3026';
const SEL = '#e6c78d';
const RELATE = '#7d5fa8';
const REFUSE = '#c46d12';
const MEASURED = '#6f7a72';

function line(a, b, color, width = 1.2, dash = null) {
	if (!a || !b) return;
	ctx.save();
	ctx.strokeStyle = color;
	ctx.lineWidth = width;
	if (dash) ctx.setLineDash(dash);
	ctx.beginPath();
	ctx.moveTo(a[0], a[1]);
	ctx.lineTo(b[0], b[1]);
	ctx.stroke();
	ctx.restore();
}

function poly(pts, color, width = 1.2, dash = null, close = true, fill = null) {
	const p = pts.filter(Boolean);
	if (p.length < 2) return;
	ctx.save();
	ctx.strokeStyle = color;
	ctx.lineWidth = width;
	if (dash) ctx.setLineDash(dash);
	ctx.beginPath();
	ctx.moveTo(p[0][0], p[0][1]);
	for (const q of p.slice(1)) ctx.lineTo(q[0], q[1]);
	if (close) ctx.closePath();
	if (fill) {
		ctx.fillStyle = fill;
		ctx.fill();
	}
	ctx.stroke();
	ctx.restore();
}

function dot(p, r, fill, stroke = '#fff') {
	if (!p) return;
	ctx.beginPath();
	ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
	ctx.fillStyle = fill;
	ctx.fill();
	if (stroke) {
		ctx.strokeStyle = stroke;
		ctx.lineWidth = 1.2;
		ctx.stroke();
	}
}

export function label(p, text, opts = {}) {
	if (!p) return;
	ctx.save();
	ctx.font = `${opts.italic ? 'italic ' : ''}${opts.size || 11}px ${opts.mono === false ? 'Inter, Arial' : 'SFMono-Regular, ui-monospace, monospace'}`;
	const w = ctx.measureText(text).width + 10;
	const x = p[0] - (opts.align === 'left' ? 0 : w / 2) + (opts.dx || 0);
	const y = p[1] + (opts.dy || 0);
	ctx.fillStyle = opts.bg || '#f4f1e7ee';
	ctx.strokeStyle = opts.border || '#0000';
	ctx.beginPath();
	ctx.roundRect(x, y - 9, w, 18, 3);
	ctx.fill();
	if (opts.border) ctx.stroke();
	ctx.fillStyle = opts.color || INK;
	ctx.textBaseline = 'middle';
	ctx.fillText(text, x + 5, y);
	ctx.restore();
}

function arrow(p, n, color = SEL, len = 34) {
	const a = project(V, p);
	const b = project(V, M.v3.add(p, M.v3.scale(n, Math.max(0.01, V.mpp * len))));
	if (!a || !b) return null;
	let dx = b[0] - a[0];
	let dy = b[1] - a[1];
	const l = Math.hypot(dx, dy);
	if (l < 4) return null;
	dx = (dx / l) * len;
	dy = (dy / l) * len;
	const tip = [a[0] + dx, a[1] + dy];
	ctx.save();
	ctx.strokeStyle = '#1b2a21';
	ctx.lineWidth = 4.5;
	ctx.beginPath();
	ctx.moveTo(a[0], a[1]);
	ctx.lineTo(tip[0], tip[1]);
	ctx.stroke();
	ctx.strokeStyle = color;
	ctx.lineWidth = 2.2;
	ctx.stroke();
	const ux = dx / len;
	const uy = dy / len;
	ctx.beginPath();
	ctx.moveTo(tip[0] + ux * 9, tip[1] + uy * 9);
	ctx.lineTo(tip[0] - uy * 6, tip[1] + ux * 6);
	ctx.lineTo(tip[0] + uy * 6, tip[1] - ux * 6);
	ctx.closePath();
	ctx.fillStyle = color;
	ctx.fill();
	ctx.strokeStyle = '#1b2a21';
	ctx.lineWidth = 1;
	ctx.stroke();
	ctx.restore();
	return { from: a, tip: [tip[0] + ux * 4, tip[1] + uy * 4] };
}

/** World polyline of a loop on a part's sheet. */
export function loopScreen(model, part, anchors, closed = true, w = 0) {
	const pts = closed ? G.ringOf(anchors).points : G.pathOf(anchors).points;
	return pts.map((p) => project(V, sheetWorld(model, part, p[0], p[1], w)));
}

function drawMarks(items, dpr) {
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, V.w, V.h);
	if (S.workspace === 'world') return;
	const construction = S.overlays.construction || S.peek;
	const o = shownObject();
	if (construction) for (const it of items) if (!it.member) drawConstruction(it, o);
	if (S.overlays.relations || S.peek) drawRelations(items, o);
	if (S.overlays.dims || S.peek) for (const it of items) if (!it.member && (!S.sel || it.partId === S.sel.partId)) drawDims(it, o);
	for (const it of items) if (!it.member && it.part.op.kind === 'none') drawFlat(it);
	drawHeld(items);
	S.faceArrow = null;
	if (!S.drag && S.tool === 'select' && S.sel && S.hover?.item?.partId === S.sel.partId && !S.hover.item.member && FACE_PORT[S.hover.face] && !S.repeatHud) {
		const fr = faceFrame(S.hover.item, S.hover.face, S.hover.hit.hit || S.hover.hit);
		const a = arrow(fr.p, fr.n);
		if (a) S.faceArrow = { ...a, face: S.hover.face, item: S.hover.item, frame: fr };
	}
	S.repeatHandle = null;
	if (S.repeatHud && S.workspace === 'studio') drawRepeatHandle(items, o);
	if (S.tool === 'push' && S.hover?.item && !S.drag) {
		const it = S.hover.item;
		if (it.part.op.kind === 'none' || S.hover.face === 'top') {
			const fr = it.part.op.kind === 'none' ? flatFrame(it) : faceFrame(it, 'top');
			arrow(fr.p, fr.n, '#f4f1e7');
		}
	}
	if (S.tool === 'edges' && S.hover?.item && !S.drag) drawEdgeHover(S.hover);
	if (S.inPlace) drawInPlace(items);
	if (S.toolOverlay) S.toolOverlay(ctx, V, { line, poly, dot, label, arrow, project });
	if (S.learnOverlay) S.learnOverlay(ctx, V, { line, poly, dot, label, arrow, project });
	for (const m of S.measures) {
		const a = project(V, m.a);
		const b = project(V, m.b);
		line(a, b, MEASURED, 1.4, [5, 3]);
		dot(a, 3, MEASURED);
		dot(b, 3, MEASURED);
		if (a && b) label([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 12], `${D.fmtLen(M.v3.len(M.v3.sub(m.b, m.a)))} measured`, { italic: true, color: MEASURED });
	}
}

export function flatFrame(it) {
	const b = D.drawingBounds(it.part);
	const p = sheetWorld(it.model, it.part, (b.u0 + b.u1) / 2, (b.v0 + b.v1) / 2);
	const n = M.v3.norm(M.transformDir(it.model, it.part.drawing.up ? [0, 0, 1] : [0, 1, 0]));
	return { p, n };
}

function drawFlat(it) {
	// A flat drawing reads as a drawing: its outline in ink on the sheet.
	const l = it.part.drawing.loops[0];
	const sel = S.sel?.partId === it.partId;
	poly(loopScreen(it.model, it.part, l.anchors, l.closed, 0.001), sel ? '#8a6a2c' : INK, sel ? 2 : 1.4, null, l.closed, '#f4f1e744');
}

function drawConstruction(it, o) {
	const part = it.part;
	const loops = part.drawing.loops;
	const w = part.op.kind === 'push' ? 0 : 0.001;
	loops.forEach((l, i) => {
		poly(loopScreen(it.model, part, l.anchors, l.closed, w), i ? '#3d5a47' : '#2b4535', 1, [4, 3], l.closed);
		for (const a of l.anchors) dot(project(V, sheetWorld(it.model, part, a.u, a.v, w)), a.smooth ? 3 : 2.5, a.smooth ? '#fff' : '#2b4535', '#2b4535');
	});
	if (part.op.kind === 'push') {
		for (const f of part.op.features) poly(loopScreen(it.model, part, f.loop.anchors, true, part.op.extent), '#3d5a47', 1, [2, 3]);
	}
	if (part.op.kind === 'turn') {
		const b = D.drawingBounds(part);
		line(project(V, sheetWorld(it.model, part, 0, b.v0 - 0.03)), project(V, sheetWorld(it.model, part, 0, b.v1 + 0.03)), '#2b4535', 1, [8, 3, 2, 3]);
		const t = G.turnMeridian(part.drawing.loops[0].anchors, part.op);
		for (const seg of t.closure) line(project(V, sheetWorld(it.model, part, ...seg[0])), project(V, sheetWorld(it.model, part, ...seg[1])), '#2b4535', 1, [3, 3]);
	}
	const origin = project(V, M.transformPoint(it.model, [0, 0, 0]).slice(0, 3));
	if (origin) {
		const ax = (d, c) => line(origin, project(V, M.transformPoint(it.model, d).slice(0, 3)), c, 1.5);
		ax([0.04, 0, 0], '#d86157');
		ax(part.drawing.up ? [0, 0.04, 0] : [0, 0, 0.04], part.drawing.up ? '#71a957' : '#769fe2');
	}
	for (const r of o.repeats.filter((x) => x.partId === it.partId)) {
		const e = D.effectiveRepeat(o, r);
		const step = D.repeatSpacing(e) * (e.dir || 1);
		const ax = D.AXES.indexOf(e.axis);
		const p0 = [...it.part.pos];
		const p1 = [...it.part.pos];
		p1[ax] += step * (e.count - 1);
		line(project(V, p0), project(V, p1), RELATE, 1.2, [6, 4]);
	}
}

function drawRelations(items, o) {
	const seen = new Set();
	for (const it of items) {
		if (it.member || seen.has(it.partId)) continue;
		seen.add(it.partId);
		const ties = o.bindings.filter((b) => b.target.scope === 'part' && b.target.id === it.partId);
		const b = D.itemBounds(it);
		if (!b) continue;
		let k = 0;
		for (const t of ties) {
			const p = project(V, [b.max[0], b.max[1], (b.min[2] + b.max[2]) / 2]);
			label(p, `${D.portWords(t.target.port)} ${D.exprWords(o, t.expr)}`, { color: RELATE, border: '#c9b9e0', dx: 50, dy: k * 20, mono: false });
			k += 1;
		}
		if (it.part.link) {
			const sibs = items.filter((x) => !x.member && x.part.link === it.part.link && x.partId !== it.partId);
			for (const s of sibs) {
				const key = [it.partId, s.partId].sort().join();
				if (seen.has(key)) continue;
				seen.add(key);
				const a = D.itemBounds(s);
				line(project(V, M.v3.scale(M.v3.add(b.min, b.max), 0.5)), project(V, M.v3.scale(M.v3.add(a.min, a.max), 0.5)), RELATE, 1.2, [2, 4]);
			}
			label(project(V, [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2]), 'linked', { color: RELATE, dy: -14, mono: false, size: 10 });
		}
	}
	for (const r of o.repeats) {
		const it = items.find((x) => x.key === r.partId);
		if (!it) continue;
		const ties = o.bindings.filter((b) => b.target.scope === 'repeat' && b.target.id === r.id);
		const b = D.itemBounds(it);
		ties.forEach((t, i) => label(project(V, [b.min[0], b.min[1], b.max[2]]), `${D.portWords(t.target.port)} ${D.exprWords(o, t.expr)}`, { color: RELATE, border: '#c9b9e0', dy: 18 + i * 20, mono: false }));
	}
}

/** Dimensions of a part: driving in ink, tied in violet, measured in grey italic. */
export function drawDims(it, o = shownObject()) {
	const b = it.mesh?.bounds;
	if (!b) return;
	const part = it.part;
	const P = (x, y, z) => project(V, M.transformPoint(it.model, [x, y, z]).slice(0, 3));
	const dims = [];
	if (part.op.kind === 'turn') {
		dims.push({ port: 'width', a: P(b.min[0], b.min[1], b.max[2]), b: P(b.max[0], b.min[1], b.max[2]), v: b.max[0] - b.min[0], pre: 'Ø ' });
		dims.push({ port: 'height', a: P(b.max[0], b.min[1], 0), b: P(b.max[0], b.max[1], 0), v: b.max[1] - b.min[1] });
	} else if (!part.drawing.up) {
		dims.push({ port: 'width', a: P(b.min[0], b.min[1], b.max[2]), b: P(b.max[0], b.min[1], b.max[2]), v: b.max[0] - b.min[0] });
		dims.push({ port: 'depth', a: P(b.max[0], b.min[1], b.min[2]), b: P(b.max[0], b.min[1], b.max[2]), v: b.max[2] - b.min[2] });
		if (part.op.kind === 'push') dims.push({ port: 'height', a: P(b.min[0], b.min[1], b.max[2]), b: P(b.min[0], b.max[1], b.max[2]), v: b.max[1] - b.min[1] });
	}
	for (const d of dims) {
		if (!d.a || !d.b) continue;
		const tie = D.bindingFor(o, 'part', part.id, d.port);
		const color = tie ? RELATE : INK;
		line(d.a, d.b, color, 1);
		dot(d.a, 2, color, null);
		dot(d.b, 2, color, null);
		const mid = [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2];
		label(mid, `${d.pre || ''}${D.fmtLen(d.v)}${tie ? `  ${D.exprWords(o, tie.expr)}` : ''}`, { color, border: tie ? '#c9b9e0' : null });
	}
}

function drawHeld(items) {
	for (const [key, h] of Object.entries(S.held)) {
		if (h.kind !== 'part') continue;
		const host = h.hostId ? items.find((x) => x.key === h.hostId) : items.find((x) => x.key === key);
		if (!host) continue;
		const part = h.part;
		const model = host.model;
		const w = part.op.kind === 'push' ? part.op.extent + 0.0005 : 0.0008;
		part.drawing.loops.forEach((l) => poly(loopScreen(model, part, l.anchors, l.closed, w), REFUSE, 2, [6, 4], l.closed));
		if (part.op.kind === 'push') for (const f of part.op.features) poly(loopScreen(model, part, f.loop.anchors, true, w), REFUSE, 2, [6, 4]);
		const keys = new Set(h.issues.flatMap((i) => i.keys || []));
		for (const l of part.drawing.loops) for (const a of l.anchors) if (keys.has(a.key)) dot(project(V, sheetWorld(model, part, a.u, a.v, w)), 5, REFUSE);
		if (part.op.kind === 'turn') {
			const b = D.drawingBounds(part);
			line(project(V, sheetWorld(model, part, 0, b.v0 - 0.02)), project(V, sheetWorld(model, part, 0, b.v1 + 0.02)), REFUSE, 1, [8, 3, 2, 3]);
		}
		const at = h.issues[0]?.at;
		if (at) dot(project(V, sheetWorld(model, part, at[0], at[1], w)), 6, REFUSE);
	}
}

function drawEdgeHover(hv) {
	const it = hv.item;
	if (it.part.op.kind === 'turn') return;
	if (it.part.op.kind !== 'push') return;
	const top = hv.face !== 'bottom' && (hv.face === 'top' || hv.hit.localPoint[1] > it.part.op.extent / 2);
	const l = it.part.drawing.loops[0];
	poly(loopScreen(it.model, it.part, l.anchors, true, top ? it.part.op.extent : 0), SEL, 3);
}

function drawInPlace(items) {
	const it = items.find((x) => x.key === S.inPlace.partId);
	if (!it) return;
	const part = S.held[it.partId]?.part || it.part;
	const w = part.op.kind === 'push' ? part.op.extent + 0.0005 : 0.001;
	part.drawing.loops.forEach((l) => {
		poly(loopScreen(it.model, part, l.anchors, l.closed, w), '#2b4535', 1.2, null, l.closed);
		for (const a of l.anchors) {
			const p = project(V, sheetWorld(it.model, part, a.u, a.v, w));
			const hot = S.inPlace.hot && S.inPlace.hot.key === a.key && S.inPlace.hot.loop === l.key;
			if (a.smooth) dot(p, hot ? 6 : 4.5, '#fff', '#2b4535');
			else {
				if (!p) continue;
				ctx.fillStyle = hot ? SEL : '#2b4535';
				ctx.fillRect(p[0] - (hot ? 5 : 4), p[1] - (hot ? 5 : 4), hot ? 10 : 8, hot ? 10 : 8);
				ctx.strokeStyle = '#fff';
				ctx.strokeRect(p[0] - 4, p[1] - 4, 8, 8);
			}
		}
	});
	S.inPlace.model = it.model;
	S.inPlace.w = w;
}

// Repeat creation handle: drag the last member to set spacing (or the fit length).
function drawRepeatHandle(items, o) {
	const r = D.repeatOf(o, S.repeatHud.repeatId);
	if (!r) return;
	const e = D.effectiveRepeat(o, r);
	const src = items.find((i) => i.key === r.partId);
	const members = items.filter((i) => i.repeatId === r.id && i.member);
	const lastItem = members.sort((a, b) => (b.index || 0) - (a.index || 0))[0] || src;
	if (!src || !lastItem) return;
	const c = (it) => {
		const b = D.itemBounds(it);
		return [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2];
	};
	const a = c(src);
	const z = c(lastItem);
	const dir = [0, 0, 0];
	dir['xyz'.indexOf(e.axis)] = 1;
	const handle = lastItem === src ? M.v3.add(a, M.v3.scale(dir, 0.05)) : z;
	const pa = project(V, a);
	const ph = project(V, handle);
	if (!pa || !ph) return;
	line(pa, ph, '#b08a3e', 1.2, [4, 3]);
	dot(ph, 7, '#e6c78d', '#1f3026');
	label([ph[0] + 12, ph[1] - 12], e.mode === 'fit' ? `fit ${D.fmtLen(e.length)} · drag` : `every ${D.fmtLen(e.spacing)} · drag`, { mono: false, size: 10 });
	S.repeatHandle = { at: ph, origin: a, dir, repeatId: r.id };
}

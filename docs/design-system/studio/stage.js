// Object Studio specimen · the Stage: rendering, picking, shared spatial gizmos,
// marquee box select, direct tool acquisition, live Measure and scoped Construction Peek.

import * as D from './model.js';
import * as G from './geometry.js';
import * as M from './math.js';
import {
	AXES,
	AXIS_COLORS,
	INK as SINK,
	drawTransformHandles,
	drawTransformFeedback,
	drawInkDot,
} from '../shared-spatial.js';
import { elements, elementAtHit, resolveElement, sameElement } from './elements.js';
import { Renderer } from './renderer.js';
import {
	S,
	obj,
	viewMatrices,
	project,
	projectSpatial,
	screenVector,
	screenRay,
	stepTween,
	hooks,
	heldOn,
	isSelected,
	primarySel,
} from './state.js';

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
// Evaluation

export function shownObject() {
	return S.preview?.obj || obj();
}

export function currentItems() {
	if (S.workspace === 'world') return worldItems();
	return D.evaluate(shownObject()).items;
}

function worldItems() {
	const items = [];
	for (const e of S.doc.world || []) {
		const o = S.doc.objects[e.objectId];
		if (!o) continue;
		const base = M.compose(e.pos, [0, e.yaw, 0]);
		for (const it of D.evaluate(o).items) {
			items.push({ ...it, key: `${e.id}:${it.key}`, entId: e.id, model: M.multiply(base, it.model) });
		}
	}
	return items;
}

/** Local sheet coordinates (u, v, w) to entity-local 3D. */
export const sheetLocal = (drawing, u, v, w = 0) => (drawing?.standing ? [u, v, w] : [u, w, v]);
export function sheetWorld(model, drawing, u, v, w = 0) {
	return M.transformPoint(model, sheetLocal(drawing, u, v, w)).slice(0, 3);
}

// ---------------------------------------------------------------------------
// Picking (parts, standalone drawings, reference planes/axes, faces & rims)

export function hitTest(x, y, items = currentItems()) {
	if (!V) return null;
	const ray = screenRay(V, x, y);
	let best = null;
	for (const it of items) {
		if (!it.mesh) continue;
		const inv = M.invert(it.model);
		const h = G.raycast(it.mesh, it.model, inv, ray.origin, ray.dir);
		// Give standalone/hosted drawings slight raycast priority over coplanar host faces
		const effT = h ? h.t - (it.kind === 'drawing' ? 0.002 : 0) : Infinity;
		const bestT = best ? best.hit.t - (best.item.kind === 'drawing' ? 0.002 : 0) : Infinity;
		if (h && effT < bestT) best = { item: it, hit: h };
	}
	if (best) best.face = classify(best.item, best.hit);
	return best;
}

export function selectedElement(items = currentItems()) {
	const ref = S.sel.sub;
	const item = ref && items.find((it) => it.key === ref.itemKey);
	const element = resolveElement(item, ref);
	return element ? { item, element } : null;
}

function closestOnPath(x, y, path, closed) {
	const screen = path.map((p) => project(V, p));
	let best = null;
	for (let i = 0; i < (closed || path.length === 1 ? path.length : path.length - 1); i++) {
		const j = (i + 1) % path.length;
		const a = screen[i], b = screen[j];
		if (!a || !b) continue;
		const dx = b[0] - a[0], dy = b[1] - a[1];
		const t = M.clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
		const sp = [a[0] + dx * t, a[1] + dy * t];
		const distance = Math.hypot(x - sp[0], y - sp[1]);
		if (best && best.distance <= distance) continue;
		// Screen interpolation is perspective-correct only after weighting by depth.
		const depthA = M.v3.dot(M.v3.sub(path[i], V.eye), V.basis.forward);
		const depthB = M.v3.dot(M.v3.sub(path[j], V.eye), V.basis.forward);
		const localT = V.ortho ? t : (t * depthA) / ((1 - t) * depthB + t * depthA);
		const point = M.v3.add(path[i], M.v3.scale(M.v3.sub(path[j], path[i]), localT));
		best = { sp, distance, point };
	}
	return best;
}

export function precisionHit(x, y, filter, inScope, items = currentItems()) {
	if (!V) return null;
	if (filter === 'face') {
		const h = hitTest(x, y, items);
		if (!h || !inScope(h.item)) return null;
		const element = elementAtHit(h.item, h.hit, elements(h.item, filter));
		return element ? { ...h, face: element.face, element } : null;
	}
	let best = null;
	for (const item of items) {
		if (!inScope(item)) continue;
		for (const element of elements(item, filter)) {
			for (const path of element.paths) {
				const sample = closestOnPath(x, y, path, element.closed);
				if (!sample || sample.distance > (filter === 'anchor' ? 9 : 7) || (best && sample.distance >= best.distance)) continue;
				const occluder = hitTest(...sample.sp, items);
				const depth = occluder ? M.v3.dot(M.v3.sub(sample.point, occluder.hit.point), V.basis.forward) : 0;
				if (depth > Math.max(0.0012, V.mpp * 1.25)) continue;
				best = { item, element, face: element.face, distance: sample.distance };
			}
		}
	}
	return best;
}

export function classify(item, hit) {
	const n = item.drawing?.standing && D.genOp(item.part)?.kind === 'extrude'
		? [hit.localNormal[0], hit.localNormal[2], hit.localNormal[1]]
		: hit.localNormal;
	if (item.kind === 'drawing') return 'top';
	const gen = D.genOp(item.part);
	if (gen?.kind === 'revolve') {
		if (n[1] > 0.85) return 'top';
		if (n[1] < -0.85) return 'bottom';
		return 'curved';
	}
	if (n[1] > 0.88) return 'top';
	if (n[1] < -0.88) return 'bottom';
	if (Math.abs(n[1]) < 0.25) {
		if (Math.abs(n[0]) >= Math.abs(n[2])) return n[0] > 0 ? 'right' : 'left';
		return n[2] > 0 ? 'back' : 'front';
	}
	return 'edge';
}

export const FACE_PORT = {
	top: ['height', 'max'],
	right: ['width', 'max'],
	left: ['width', 'min'],
	back: ['depth', 'max'],
	front: ['depth', 'min'],
	curved: ['width', 'max'],
};

export function faceFrame(item, face, hit) {
	const standing = item.drawing?.standing && D.genOp(item.part)?.kind === 'extrude';
	const swap = (p) => standing ? [p[0], p[2], p[1]] : p;
	const b = { min: swap(item.mesh.bounds.min), max: swap(item.mesh.bounds.max) };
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
	const wp = M.transformPoint(item.model, swap(p)).slice(0, 3);
	const wn = M.v3.norm(M.transformDir(item.model, swap(n)));
	return { p: wp, n: wn };
}

export function flatFrame(it) {
	const b = D.drawingBoundsOf(it.drawing);
	const p = sheetWorld(it.model, it.drawing, (b.u0 + b.u1) / 2, (b.v0 + b.v1) / 2);
	const n = M.v3.norm(M.transformDir(it.model, it.drawing.standing ? [0, 0, 1] : [0, 1, 0]));
	return { p, n };
}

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

export function onPlane(x, y, p0, n) {
	const ray = screenRay(V, x, y);
	return M.rayPlane(ray.origin, ray.dir, p0, n);
}

/** Resolve selection pivot & local basis for shared G/R/S handles & modal transforms. */
export function selectionFrame(o = shownObject(), items = currentItems()) {
	const sel = S.sel.items;
	if (!sel.length) return null;
	const pivots = [];
	let activeBasis = AXES;
	let activePivot = null;
	for (const s of sel) {
		let wm = null;
		let b = null;
		if (s.kind === 'part') {
			const p = D.partOf(o, s.id);
			if (!p) continue;
			wm = D.entityWorldMatrix(o, p);
			const it = items.find((x) => x.key === s.id);
			b = it && D.itemBounds(it);
		} else if (s.kind === 'group') {
			const g = D.groupOf(o, s.id);
			if (!g) continue;
			wm = D.groupWorldMatrix(o, g.id);
			b = D.groupBounds(o, g.id);
		} else if (s.kind === 'drawing') {
			const d = D.drawingOf(o, s.id);
			if (!d) continue;
			wm = M.compose(d.pos, d.rot, d.scale);
			const it = items.find((x) => x.key === s.id);
			b = it && D.itemBounds(it);
		} else if (s.kind === 'ref') {
			const r = D.refOf(o, s.id);
			if (!r) continue;
			wm = M.compose(r.pos, r.rot);
		}
		if (!wm) continue;
		const orig = [wm[12], wm[13], wm[14]];
		const ctr = b ? [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2] : orig;
		pivots.push({ orig, ctr });
		activePivot = S.pivotMode === 'center' ? ctr : orig;
		activeBasis = M.basisOf(wm);
	}
	if (!pivots.length) return null;
	let pivot;
	if (S.pivotMode === 'active' || pivots.length === 1) pivot = activePivot;
	else {
		const pts = pivots.map((x) => (S.pivotMode === 'center' ? x.ctr : x.orig));
		pivot = pts.reduce((acc, q) => M.v3.add(acc, q), [0, 0, 0]).map((v) => v / pts.length);
	}
	const basis = S.orientation === 'Local' ? activeBasis : AXES;
	return { pivot, basis, localBasis: activeBasis };
}

// ---------------------------------------------------------------------------
// Frame Render

const finishOf = (id) => D.finishById(id);

function isItemSelected(it, o) {
	if (S.workspace === 'world') return S.worldSel && it.entId === S.worldSel;
	if (S.sel.sub?.itemKey === it.key) return false;
	if (it.kind === 'drawing') return isSelected('drawing', it.drawingId);
	if (it.member) return false;
	if (isSelected('part', it.partId)) return true;
	// Check ancestor groups
	let gid = it.part?.parentId;
	while (gid) {
		if (isSelected('group', gid)) return true;
		gid = D.groupOf(o, gid)?.parentId;
	}
	return false;
}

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
	const o = shownObject();
	const items = currentItems();
	const dependants = new Set(S.preview?.dependants || []);
	const frameItems = [];
	let pick = 1;
	for (const it of items) {
		if (!it.mesh) continue;
		const f = it.kind === 'part' ? finishOf(it.part.finish) : { color: [0.92, 0.89, 0.81], rough: 0.85, metal: 0 };
		let flags = 0;
		const sel = isItemSelected(it, o);
		if (sel) flags |= 1;
		else if (S.workspace === 'world' && S.hover?.item?.entId === it.entId) flags |= 2;
		else if (S.workspace === 'studio') {
			if (S.repeatHud && it.partId === S.repeatHud.partId) flags |= 2;
			else if (dependants.has(it.partId)) flags |= 2;
			else if (S.hover?.item?.key === it.key && !S.hover.element && !S.sel.sub && !S.drag && !S.modalOp) flags |= 2;
		}
		const held = S.workspace === 'studio' && it.kind === 'part' && heldOn(it.partId);
		frameItems.push({
			mesh: it.mesh,
			model: it.model,
			color: f.color,
			rough: f.rough,
			metal: f.metal,
			pick: pick++,
			flags,
			ghost: !!it.ghost,
			refuse: !!held && held.kind === 'param',
		});
	}
	for (const g of S.ghosts || []) frameItems.push({ ...g, pick: pick++, ghost: true, flags: 0 });
	const b = items.reduce(
		(acc, it) => {
			const ib = D.itemBounds(it);
			if (!ib) return acc;
			return { min: acc.min.map((v, k) => Math.min(v, ib.min[k])), max: acc.max.map((v, k) => Math.max(v, ib.max[k])) };
		},
		{ min: [-0.35, 0, -0.35], max: [0.35, 0.35, 0.35] },
	);
	const focus = M.v3.scale(M.v3.add(b.min, b.max), 0.5);
	const radius = Math.max(0.35, M.v3.len(M.v3.sub(b.max, b.min)) / 2);
	R.render({
		viewProj: V.viewProj,
		eye: V.eye,
		focus,
		radius,
		items: frameItems,
		ground: S.workspace === 'world' ? 'world' : S.context === 'none' ? null : 'mat',
		grid: S.overlays.grid ? 1 : 0,
		gridFrame: gridFrameForView(),
		light: S.workspace === 'world' ? 'world' : S.light,
		edges: 1,
	});
	drawMarks(items, o, dpr);
	hooks.compass();
	hooks.dview();
}

const GRID_PIGMENTS = {
	x: [0.79, 0.35, 0.3],
	y: [0.36, 0.58, 0.31],
	z: [0.34, 0.52, 0.77],
};

/**
 * One grid, oriented to the cardinal view that owns it:
 * Top/Bottom draw XZ, Front/Back draw XY, Left/Right draw YZ. Perspective keeps the ground.
 */
export function gridFrameForView() {
	const view = (S.cam.aligned || '').toLowerCase();
	if (!S.cam.ortho || !view) {
		return { model: M.identity(), axisX: GRID_PIGMENTS.x, axisZ: GRID_PIGMENTS.z };
	}
	if (view === 'front' || view === 'back') {
		return {
			model: M.axisAngle([1, 0, 0], Math.PI / 2),
			axisX: GRID_PIGMENTS.x,
			axisZ: GRID_PIGMENTS.y,
		};
	}
	if (view === 'left' || view === 'right') {
		return {
			model: M.axisAngle([0, 0, 1], Math.PI / 2),
			axisX: GRID_PIGMENTS.y,
			axisZ: GRID_PIGMENTS.z,
		};
	}
	return { model: M.identity(), axisX: GRID_PIGMENTS.x, axisZ: GRID_PIGMENTS.z };
}

// ---------------------------------------------------------------------------
// 2D Overlay

const INK = '#1f3026';
const SEL = '#e6c78d';
const RELATE = '#42634a';
const REFUSE = '#c46d12';
const MEASURED = '#4d5c52';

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

function worldLine(p0, p1, color, width = 1.2, dash = null) {
	const a = project(V, p0);
	const b = project(V, p1);
	if (a && b) line(a, b, color, width, dash);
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
	ctx.fillStyle = opts.bg || '#f4f1e7f2';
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

/** Bidirectional double-ended Stretch handle (distinct from Scale's square-ended gizmo). */
function stretchHandle(p, n, color = SEL, len = 26) {
	const a = project(V, p);
	const b = project(V, M.v3.add(p, M.v3.scale(n, Math.max(0.01, V.mpp * len))));
	if (!a || !b) return null;
	let dx = b[0] - a[0];
	let dy = b[1] - a[1];
	const l = Math.hypot(dx, dy);
	if (l < 4) return null;
	const ux = dx / l;
	const uy = dy / l;
	const tip = [a[0] + ux * len, a[1] + uy * len];
	const back = [a[0] - ux * 10, a[1] - uy * 10];
	ctx.save();
	ctx.strokeStyle = '#1b2a21';
	ctx.lineWidth = 4;
	ctx.beginPath();
	ctx.moveTo(back[0], back[1]);
	ctx.lineTo(tip[0], tip[1]);
	ctx.stroke();
	ctx.strokeStyle = color;
	ctx.lineWidth = 2;
	ctx.stroke();
	// Bidirectional chevron tips (never implies one-way push!)
	const chev = (pt, sign) => {
		ctx.beginPath();
		ctx.moveTo(pt[0] + ux * 6 * sign, pt[1] + uy * 6 * sign);
		ctx.lineTo(pt[0] - uy * 4.5, pt[1] + ux * 4.5);
		ctx.lineTo(pt[0] + uy * 4.5, pt[1] - ux * 4.5);
		ctx.closePath();
		ctx.fillStyle = color;
		ctx.fill();
		ctx.strokeStyle = '#1b2a21';
		ctx.lineWidth = 1;
		ctx.stroke();
	};
	chev(tip, 1);
	chev(back, -1);
	ctx.restore();
	return { from: back, tip: [tip[0] + ux * 5, tip[1] + uy * 5] };
}

export function loopScreen(model, drawing, anchors, closed = true, w = 0) {
	const pts = closed ? G.ringOf(anchors).points : G.pathOf(anchors).points;
	return pts.map((p) => project(V, sheetWorld(model, drawing, p[0], p[1], w)));
}

function drawMarks(items, o, dpr) {
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, V.w, V.h);
	if (S.workspace === 'world') return;

	// Independent Reference Planes & Axes
	if (S.overlays.refs || S.peek || S.tool === 'draw' || S.tool === 'turn') drawRefs(o);

	// Standalone drawings (2D curves & 3D spatial paths)
	for (const it of items) {
		if (it.kind === 'drawing') drawStandaloneDrawing(it);
	}

	// Scoped Construction Peek (C = selection + dependencies; Shift+C or overlay = all)
	const showConstruction = S.overlays.construction || !!S.peek;
	if (showConstruction) {
		const scoped = S.peek === 'scoped' && S.sel.items.length > 0;
		for (const it of items) {
			if (it.kind !== 'part' || it.member) continue;
			if (scoped && !isItemSelected(it, o)) continue;
			drawConstruction(it, o);
		}
	}
	if (S.overlays.relations || S.peek) drawRelations(items, o);
	if (S.overlays.dims || S.peek) {
		for (const it of items) {
			if (it.kind !== 'part' || it.member) continue;
			if (S.sel.items.length && !isItemSelected(it, o)) continue;
			drawDims(it, o);
		}
	}

	// Held attempt amber overlays & localized failure loci
	drawHeld(items, o);

	const selected = selectedElement(items);
	if (selected) drawElement(selected.element, true);
	if (S.tool === 'select' && !S.drag && S.hover?.element && !sameElement(S.sel.sub, S.hover.element.ref)) {
		drawElement(S.hover.element, false);
	}

	// Direct tool target acquisition previews (zero mandatory filter switching!)
	if (!S.drag && !S.modalOp && S.hover?.item) {
		if (S.tool === 'push' || S.tool === 'inset' || S.tool === 'shell') drawFaceHighlight(S.hover, S.tool);
		else if (S.tool === 'bevel') drawRimHighlight(S.hover);
	}

	// Region-preserving Face Stretch handle (Select tool on single selected part; distinct from Scale S)
	S.faceArrow = null;
	const pSel = primarySel();
	if (
		!S.drag &&
		!S.modalOp &&
		S.tool === 'select' &&
		S.sel.items.length === 1 &&
		pSel?.kind === 'part' &&
		!S.sel.sub && ['auto', 'body'].includes(S.selFilter) &&
		S.hover?.item?.partId === pSel.id &&
		!S.hover.item.member &&
		FACE_PORT[S.hover.face] &&
		!S.repeatHud &&
		!S.inPlace
	) {
		const fr = faceFrame(S.hover.item, S.hover.face, S.hover.hit);
		const a = stretchHandle(fr.p, fr.n);
		if (a) S.faceArrow = { ...a, face: S.hover.face, item: S.hover.item, frame: fr };
	}

	// Shared Spatial Transform Gizmos (Move / Rotate / Scale) & Pivot Dot
	const sf = selectionFrame(o, items);
	S.drawnHandles = [];
	if (sf && !S.draft && !S.inPlace && !S.sel.sub) {
		const pDot = projectSpatial(V, sf.pivot);
		if (pDot.depth > 0.05) drawInkDot(ctx, pDot, S.modalOp ? 3.2 : 2.6, SINK.champagne);
		if (['move', 'rotate', 'scale'].includes(S.tool) && !S.modalOp) {
			S.drawnHandles = drawTransformHandles(ctx, {
				tool: S.tool,
				pivotWorld: sf.pivot,
				basisAxes: sf.basis,
				projectFn: (pt) => projectSpatial(V, pt),
				screenVecFn: (vec, at) => screenVector(V, vec, at),
				viewBasis: V.basis,
				isPerspective: !V.ortho,
				width: V.w,
				height: V.h,
			});
		}
		if (S.modalOp) {
			drawTransformFeedback(ctx, {
				op: S.modalOp,
				pivotWorld: S.modalOp.pivot,
				getAxis: (idx, frame) => (frame === 'Local' ? S.modalOp.localBasis[idx] : AXES[idx]),
				projectFn: (pt) => projectSpatial(V, pt),
				screenVecFn: (vec, at) => screenVector(V, vec, at),
				worldLineFn: worldLine,
				width: V.w,
				height: V.h,
			});
		}
	}

	// Repeat handle
	S.repeatHandle = null;
	if (S.repeatHud) drawRepeatHandle(items, o);

	// In-place anchor + tangent handle editing
	if (S.inPlace) drawInPlace(items, o);

	// Active tool overlay (hover drawing plane preview, draft shapes, Turn axis, snap alignment guides)
	if (S.toolOverlay) S.toolOverlay(ctx, V, { line, worldLine, poly, dot, label, project });
	if (S.learnOverlay) S.learnOverlay(ctx, V, { line, poly, dot, label, project });

	// Marquee selection box
	if (S.marquee) {
		const { x0, y0, x1, y1 } = S.marquee;
		ctx.save();
		ctx.fillStyle = 'rgba(230, 199, 141, 0.16)';
		ctx.strokeStyle = '#1f3026';
		ctx.lineWidth = 1.2;
		ctx.setLineDash([4, 3]);
		ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
		ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
		ctx.restore();
	}

	// Continuous Live Measure (Point 1 → Cursor rubber-band + ΔX/ΔY/ΔZ) + Pinned Measures
	drawMeasures();
}

function drawRefs(o) {
	for (const r of o.refs || []) {
		const sel = isSelected('ref', r.id);
		if (r.kind === 'axis') {
			const p0 = M.v3.sub(r.pos, M.v3.scale(r.dir, r.length * 0.25));
			const p1 = M.v3.add(r.pos, M.v3.scale(r.dir, r.length));
			worldLine(p0, p1, sel ? SEL : '#2d4d38', sel ? 2.2 : 1.4, [10, 4, 2, 4]);
			label(project(V, p1), r.name, { mono: false, size: 10, color: sel ? '#7a5c1d' : '#2d4d38', dy: -12 });
		} else {
			const m = M.compose(r.pos, r.rot);
			const s = (r.size || 0.45) / 2;
			const corners = [[-s, 0, -s], [s, 0, -s], [s, 0, s], [-s, 0, s]].map((q) => project(V, M.transformPoint(m, q).slice(0, 3)));
			poly(corners, sel ? '#b89448' : '#55705a', sel ? 1.8 : 1, [6, 4], true, sel ? '#e6c78d24' : '#55705a12');
			const oPt = project(V, r.pos);
			dot(oPt, 3, sel ? SEL : '#55705a', '#1f3026');
			label(corners[1], r.name, { mono: false, size: 10, color: '#3b5241', dy: -10 });
		}
	}
}

function drawStandaloneDrawing(it) {
	const d = it.drawing;
	const sel = S.sel.sub?.itemKey !== it.key && isSelected('drawing', d.id);
	const col = sel ? '#b88f3d' : INK;
	if (d.spatial && d.pts3d?.length) {
		const pts = G.path3DOf(d.pts3d, false).map((q) => project(V, M.transformPoint(it.model, q).slice(0, 3)));
		poly(pts, col, sel ? 2.4 : 1.8, null, false);
		if (sel) for (const a of d.pts3d) dot(project(V, M.transformPoint(it.model, [a.x, a.y, a.z]).slice(0, 3)), a.smooth ? 4 : 3.2, a.smooth ? '#fff' : col, col);
		return;
	}
	for (const l of d.loops) {
		const pts = loopScreen(it.model, d, l.anchors, l.closed !== false, 0.001);
		poly(pts, col, sel ? 2.2 : 1.5, null, l.closed !== false, l.closed !== false ? '#f4f1e755' : null);
		if (sel) {
			for (const a of l.anchors) dot(project(V, sheetWorld(it.model, d, a.u, a.v, 0.001)), a.smooth ? 4 : 3, a.smooth ? '#fff' : SEL, INK);
		}
	}
}

function drawElement(element, selected) {
	const paths = element.paths.map((path) => path.map((p) => project(V, p)));
	const color = selected ? SEL : '#f4e1b4';
	if (element.ref.kind === 'anchor') {
		dot(paths[0][0], selected ? 4.5 : 3.5, color, INK);
		return;
	}
	if (element.ref.kind === 'face') {
		ctx.save();
		ctx.beginPath();
		for (const path of paths) {
			if (path.some((p) => !p)) continue;
			ctx.moveTo(path[0][0], path[0][1]);
			for (const p of path.slice(1)) ctx.lineTo(p[0], p[1]);
			ctx.closePath();
		}
		ctx.fillStyle = selected ? '#e6c78d44' : '#e6c78d24';
		ctx.fill('evenodd');
		ctx.restore();
	}
	for (const path of paths) poly(path, color, selected ? 2.2 : 1.5, null, element.closed);
}

/** Restrained acquisition highlight: one champagne contour and a quiet tint, no labels or badges. */
function drawFaceHighlight(hv, tool) {
	const it = hv.item;
	if (it.kind === 'drawing') {
		if (tool !== 'push' && tool !== 'inset') return;
		const l = it.drawing.loops[0];
		poly(loopScreen(it.model, it.drawing, l.anchors, l.closed !== false, 0.0015), SEL, 2, null, l.closed !== false, 'rgba(230, 199, 141, 0.26)');
		return;
	}
	const gen = D.genOp(it.part);
	if (tool === 'inset' && (gen?.kind !== 'extrude' || hv.face !== 'top')) return;
	if (tool === 'push' && gen?.kind !== 'extrude') return;
	if (tool === 'shell' && gen?.kind === 'extrude' && hv.face !== 'top' && hv.face !== 'bottom') return;
	if (gen?.kind === 'extrude' && (hv.face === 'top' || (tool === 'shell' && hv.face === 'bottom'))) {
		const l = it.drawing.loops[0];
		const top = hv.face === 'top';
		const y = top ? gen.extent : 0;
		poly(loopScreen(it.model, it.drawing, l.anchors, true, y), SEL, 2, null, true, 'rgba(230, 199, 141, 0.24)');
	} else if (gen?.kind === 'revolve' && tool === 'shell') {
		const b = it.mesh.bounds;
		const topR = Math.max(0.01, it.drawing.loops[0].anchors[it.drawing.loops[0].anchors.length - 1]?.u || 0.05);
		const ring = [];
		for (let i = 0; i < 36; i += 1) {
			const th = (i / 36) * Math.PI * 2;
			ring.push(project(V, M.transformPoint(it.model, [Math.cos(th) * topR, b.max[1], Math.sin(th) * topR]).slice(0, 3)));
		}
		poly(ring, SEL, 2, null, true, 'rgba(230, 199, 141, 0.24)');
	}
}

function drawRimHighlight(hv) {
	const it = hv.item;
	if (it.kind !== 'part') return;
	const gen = D.genOp(it.part);
	if (gen?.kind === 'extrude') {
		const wAxis = it.drawing.standing ? 2 : 1;
		const top = hv.face !== 'bottom' && (hv.face === 'top' || hv.hit.localPoint[wAxis] > gen.extent / 2);
		const l = it.drawing.loops[0];
		poly(loopScreen(it.model, it.drawing, l.anchors, true, top ? gen.extent : 0), SEL, 2.2);
	} else if (gen?.kind === 'revolve') {
		const rim = elements(it, 'edge')[0];
		if (rim) drawElement(rim, false);
	}
}

function drawConstruction(it, o) {
	const part = it.part;
	const d = it.drawing;
	if (!d) return;
	const gen = D.genOp(part);
	const w = 0.0005;
	d.loops.forEach((l, i) => {
		poly(loopScreen(it.model, d, l.anchors, l.closed !== false, w), i ? '#3d5a47' : '#2b4535', 1.1, [4, 3], l.closed !== false);
		for (const a of l.anchors) dot(project(V, sheetWorld(it.model, d, a.u, a.v, w)), a.smooth ? 3.2 : 2.5, a.smooth ? '#fff' : '#2b4535', '#2b4535');
	});
	if (gen?.kind === 'revolve') {
		const b = D.drawingBoundsOf(d);
		line(project(V, sheetWorld(it.model, d, 0, b.v0 - 0.03)), project(V, sheetWorld(it.model, d, 0, b.v1 + 0.03)), '#2b4535', 1.2, [8, 3, 2, 3]);
		const sh = D.findOp(part, 'shell');
		const ev = G.evaluateTurn(d.loops[0].anchors, { closed: d.loops[0].closed !== false, shell: sh });
		for (const seg of ev.closure) line(project(V, sheetWorld(it.model, d, seg[0][0], seg[0][1])), project(V, sheetWorld(it.model, d, seg[1][0], seg[1][1])), '#2b4535', 1, [3, 3]);
	}
	// Meaningful normalized local origin triad (anchored ON the part, never floating at [0,0,0]!)
	const origin = project(V, M.transformPoint(it.model, [0, 0, 0]).slice(0, 3));
	if (origin) {
		const ax = (dir, c) => line(origin, project(V, M.transformPoint(it.model, dir).slice(0, 3)), c, 1.6);
		ax([0.04, 0, 0], AXIS_COLORS[0]);
		ax([0, 0.04, 0], AXIS_COLORS[1]);
		ax([0, 0, 0.04], AXIS_COLORS[2]);
	}
	for (const r of o.repeats.filter((x) => x.partId === it.partId)) {
		const e = D.effectiveRepeat(o, r);
		const step = D.repeatSpacing(e) * (e.dir || 1);
		const ax = D.AXES.indexOf(e.axis);
		const p0 = [...it.part.pos];
		const p1 = [...it.part.pos];
		p1[ax] += step * (e.count - 1);
		worldLine(p0, p1, RELATE, 1.3, [6, 4]);
	}
}

function drawRelations(items, o) {
	const seen = new Set();
	for (const it of items) {
		if (it.kind !== 'part' || it.member || seen.has(it.partId)) continue;
		seen.add(it.partId);
		const ties = o.bindings.filter((b) => b.target.scope === 'part' && b.target.id === it.partId);
		const b = D.itemBounds(it);
		if (!b) continue;
		ties.forEach((t, k) => {
			const p = project(V, [b.max[0], b.max[1], (b.min[2] + b.max[2]) / 2]);
			label(p, `${D.portWords(t.target.port)} ${D.exprWords(o, t.expr)}`, { color: RELATE, border: '#b7c4a3', dx: 54, dy: k * 20, mono: false });
		});
		if (it.part.link) {
			const sibs = items.filter((x) => x.kind === 'part' && !x.member && x.part.link === it.part.link && x.partId !== it.partId);
			for (const s of sibs) {
				const key = [it.partId, s.partId].sort().join();
				if (seen.has(key)) continue;
				seen.add(key);
				const a = D.itemBounds(s);
				if (a) worldLine(M.v3.scale(M.v3.add(b.min, b.max), 0.5), M.v3.scale(M.v3.add(a.min, a.max), 0.5), RELATE, 1.2, [2, 4]);
			}
			label(project(V, [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2]), 'linked', { color: RELATE, dy: -16, mono: false, size: 10 });
		}
	}
}

export function drawDims(it, o = shownObject()) {
	const b = it.mesh?.bounds;
	if (!b) return;
	const part = it.part;
	const gen = D.genOp(part);
	const P = (x, y, z) => project(V, M.transformPoint(it.model, [x, y, z]).slice(0, 3));
	const dims = [];
	if (gen?.kind === 'revolve') {
		dims.push({ port: 'width', a: P(b.min[0], b.min[1], b.max[2]), b: P(b.max[0], b.min[1], b.max[2]), v: D.portValue(o, part, 'width'), pre: 'Ø ' });
		dims.push({ port: 'height', a: P(b.max[0], b.min[1], 0), b: P(b.max[0], b.max[1], 0), v: D.portValue(o, part, 'height') });
	} else {
		dims.push({ port: 'width', a: P(b.min[0], b.min[1], b.max[2]), b: P(b.max[0], b.min[1], b.max[2]), v: D.portValue(o, part, 'width') });
		dims.push({ port: 'depth', a: P(b.max[0], b.min[1], b.min[2]), b: P(b.max[0], b.min[1], b.max[2]), v: D.portValue(o, part, 'depth') });
		if (gen?.kind === 'extrude') dims.push({ port: 'height', a: P(b.min[0], b.min[1], b.max[2]), b: P(b.min[0], b.max[1], b.max[2]), v: D.portValue(o, part, 'height') });
	}
	for (const d of dims) {
		if (!d.a || !d.b) continue;
		const tie = D.bindingFor(o, 'part', part.id, d.port);
		const color = tie ? RELATE : INK;
		line(d.a, d.b, color, 1);
		dot(d.a, 2, color, null);
		dot(d.b, 2, color, null);
		const mid = [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2];
		label(mid, `${d.pre || ''}${D.fmtLen(d.v)}${tie ? `  ${D.exprWords(o, tie.expr)}` : ''}`, { color, border: tie ? '#b7c4a3' : null });
	}
}

function drawHeld(items, o) {
	for (const h of Object.values(S.held)) {
		const host = items.find((x) => x.kind === 'part' && x.key === h.partId);
		if (!host) continue;
		const d = h.drawing || host.drawing;
		const part = h.part || host.part;
		const gen = D.genOp(part);
		const w = gen?.kind === 'extrude' ? gen.extent + 0.0006 : 0.001;
		if (d) {
			d.loops.forEach((l) => poly(loopScreen(host.model, d, l.anchors, l.closed !== false, w), REFUSE, 2, [6, 4], l.closed !== false));
		}
		// Localized failure locus marker (exact pinch point, collision, or crossing anchor!)
		for (const issue of h.issues || []) {
			if (issue.at && d) {
				const wp = sheetWorld(host.model, d, issue.at[0], issue.at[1], w);
				const sp = project(V, wp);
				if (sp) {
					ctx.save();
					ctx.beginPath();
					ctx.arc(sp[0], sp[1], 9, 0, Math.PI * 2);
					ctx.fillStyle = 'rgba(196, 109, 18, 0.25)';
					ctx.fill();
					ctx.strokeStyle = REFUSE;
					ctx.lineWidth = 2;
					ctx.stroke();
					ctx.restore();
					dot(sp, 3.5, REFUSE, '#fff');
				}
			}
			for (const key of issue.keys || []) {
				const a = d?.loops.flatMap((l) => l.anchors).find((x) => x.key === key);
				if (a) dot(project(V, sheetWorld(host.model, d, a.u, a.v, w)), 5.5, REFUSE, '#fff');
			}
		}
	}
	void o;
}

function drawInPlace(items, o) {
	const it = items.find((x) => x.key === S.inPlace.id);
	if (!it) return;
	const d = S.inPlace.kind === 'part' ? (heldOn(it.partId)?.drawing || it.drawing) : it.drawing;
	const gen = it.kind === 'part' ? D.genOp(it.part) : null;
	const w = gen?.kind === 'extrude' ? gen.extent + 0.0006 : 0.001;
	for (const l of d.loops) {
		poly(loopScreen(it.model, d, l.anchors, l.closed !== false, w), '#2b4535', 1.4, null, l.closed !== false);
		for (const a of l.anchors) {
			const p = project(V, sheetWorld(it.model, d, a.u, a.v, w));
			const hot = S.inPlace.hot && S.inPlace.hot.key === a.key && S.inPlace.hot.loop === l.key;
			if (a.smooth) dot(p, hot ? 6 : 4.5, '#fff', '#2b4535');
			else if (p) {
				ctx.fillStyle = hot ? SEL : '#2b4535';
				ctx.fillRect(p[0] - (hot ? 5 : 4), p[1] - (hot ? 5 : 4), hot ? 10 : 8, hot ? 10 : 8);
				ctx.strokeStyle = '#fff';
				ctx.strokeRect(p[0] - 4, p[1] - 4, 8, 8);
			}
		}
	}
	S.inPlace.model = it.model;
	S.inPlace.w = w;
	S.inPlace.drawing = d;
	void o;
}

function drawRepeatHandle(items, o) {
	const r = D.repeatOf(o, S.repeatHud.repeatId);
	if (!r) return;
	const e = D.effectiveRepeat(o, r);
	const src = items.find((i) => i.key === r.partId);
	const members = items.filter((i) => i.repeatId === r.id && i.member);
	const lastItem = members.sort((a, b) => (b.index || 0) - (a.index || 0))[0] || src;
	if (!src || !lastItem) return;
	const topCenter = (it) => {
		const b = D.itemBounds(it);
		return [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2];
	};
	const a = topCenter(src);
	const z = topCenter(lastItem);
	const dir = [0, 0, 0];
	dir['xyz'.indexOf(e.axis)] = 1;
	const handle = lastItem === src ? M.v3.add(a, M.v3.scale(dir, 0.06)) : z;
	const pa = project(V, a);
	const ph = project(V, handle);
	if (!pa || !ph) return;
	line(pa, ph, '#b08a3e', 1.3, [4, 3]);
	dot(ph, 7, SEL, INK);
	label([ph[0] + 12, ph[1] - 12], e.mode === 'span' ? `span ${D.fmtLen(e.length)} · drag` : `every ${D.fmtLen(e.spacing)} · drag`, { mono: false, size: 10 });
	S.repeatHandle = { at: ph, origin: a, dir, repeatId: r.id };
}

function drawMeasures() {
	// Live rubber-band Measure preview between Point 1 and Cursor!
	if (S.tool === 'measure' && S.measureDraft) {
		const { a, cur, snapKind } = S.measureDraft;
		const pa = a ? project(V, a) : null;
		const pc = cur ? project(V, cur) : null;
		if (pc && !a) {
			dot(pc, 4.5, SEL, INK);
			if (snapKind) label([pc[0], pc[1] - 16], snapKind, { mono: false, size: 10 });
		}
		if (pa && pc) {
			const dx = cur[0] - a[0];
			const dy = cur[1] - a[1];
			const dz = cur[2] - a[2];
			const dist = Math.hypot(dx, dy, dz);
			// Faint XYZ component legs when non-axis-aligned
			const pX = [cur[0], a[1], a[2]];
			const pXY = [cur[0], cur[1], a[2]];
			if (Math.abs(dx) > 0.002 && (Math.abs(dy) > 0.002 || Math.abs(dz) > 0.002)) {
				worldLine(a, pX, AXIS_COLORS[0], 1, [3, 3]);
				worldLine(pX, pXY, AXIS_COLORS[1], 1, [3, 3]);
				worldLine(pXY, cur, AXIS_COLORS[2], 1, [3, 3]);
			}
			line(pa, pc, INK, 1.8, [6, 3]);
			dot(pa, 4.5, SEL, INK);
			dot(pc, 4.5, SEL, INK);
			const mid = [(pa[0] + pc[0]) / 2, (pa[1] + pc[1]) / 2 - 14];
			const comps = [Math.abs(dx) > 0.0005 ? `ΔX ${D.fmtLen(Math.abs(dx))}` : '', Math.abs(dy) > 0.0005 ? `ΔY ${D.fmtLen(Math.abs(dy))}` : '', Math.abs(dz) > 0.0005 ? `ΔZ ${D.fmtLen(Math.abs(dz))}` : ''].filter(Boolean).join(' · ');
			label(mid, `${D.fmtLen(dist)}${comps ? `  (${comps})` : ''}`, { color: INK, border: '#2d4d38' });
		}
	}
	for (const m of S.measures) {
		const a = project(V, m.a);
		const b = project(V, m.b);
		line(a, b, MEASURED, 1.4, [5, 3]);
		dot(a, 3.2, MEASURED, '#fff');
		dot(b, 3.2, MEASURED, '#fff');
		if (a && b) label([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 12], `${D.fmtLen(M.v3.len(M.v3.sub(m.b, m.a)))} measured`, { italic: true, color: MEASURED });
	}
}

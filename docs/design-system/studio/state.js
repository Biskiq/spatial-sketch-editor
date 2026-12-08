// Object Studio specimen · shared state, chronological history and Camera.

import * as D from './model.js';
import * as M from './math.js';

export const S = {
	doc: D.witnessDocument(),
	workspace: 'studio',
	objectId: 'obj-side-table',
	worldSel: 'ent-table',
	sel: null,
	hover: null,
	drawing: null,
	tool: 'select',
	make: null,
	sheet: 'ground',
	draft: null,
	reading: 2,
	context: 'mat',
	light: 'workshop',
	snap: true,
	held: null,
	preview: null,
	modal: null,
	drag: null,
	last: null,
	reveal: false,
	measure: null,
	measureHover: null,
	history: { entries: [], cursor: 0 },
	savedCursor: 0,
	savedVersion: 0,
	cam: { yaw: 0.72, pitch: 0.42, dist: 2.1, target: [0, 0.32, 0], ortho: false, fov: (34 * Math.PI) / 180 },
	camReturn: null,
	facing: false,
	tween: null,
	events: new Set(),
	viewport: { w: 800, h: 600 },
};

/** Late-bound hooks so modules can refresh each other without import cycles. */
export const hooks = { panels() {}, render() {}, journeys() {}, marks() {} };

export const READINGS = ['Look', 'Shape', 'Measure', 'Relate'];

export function obj(id = S.objectId) {
	return S.doc.objects[id];
}
export function shownObj() {
	return S.preview?.obj ?? obj();
}

const evCache = new WeakMap();
export function evalOf(o) {
	let ev = evCache.get(o);
	if (!ev) {
		ev = D.evaluate(o);
		evCache.set(o, ev);
	}
	return ev;
}

/**
 * The Reading dial sets a resting depth. An operation in hand lifts the depth
 * of its own subject for as long as it lasts, and the dial shows the lift and
 * names it. A lift never changes the resting reading, and choosing a reading
 * during a lift changes only the resting depth: the operation keeps its marks.
 */
export function lift() {
	if (S.tieDrag) return { level: 4, by: 'tying a measure' };
	if (S.measureDrag || S.drag?.measure) return { level: 4, by: 'the measure in hand' };
	if (S.modal) return { level: 3, by: { move: 'Move', rotate: 'Rotate', scale: 'Size', push: 'Push' }[S.modal.kind] || 'the gesture' };
	if (S.drag) return { level: 3, by: S.drag.label || 'the gesture' };
	if (S.drawing) return { level: 3, by: S.drawing.ref.kind === 'template' ? 'the open repeat drawing' : 'the open drawing' };
	return null;
}

export function effectiveReading() {
	return Math.max(S.reading, lift()?.level ?? 0);
}

// ---------------------------------------------------------------------------
// History: one entry per accepted operation, chronological across Studio and
// World, capped at 100 like the landed history. Held attempts never enter it.

function snapshot() {
	return { doc: D.clone(S.doc), objectId: S.objectId, workspace: S.workspace };
}

function restore(snap) {
	const moved = S.objectId !== snap.objectId || S.workspace !== snap.workspace;
	const from = S.workspace;
	S.doc = D.clone(snap.doc);
	S.objectId = snap.objectId;
	S.workspace = snap.workspace;
	// Undo or Redo that crosses objects or workspaces reframes what it lands on.
	if (moved) hooks.reframe?.(from);
	S.preview = null;
	S.held = null;
	validateSelection();
}

export function validateSelection() {
	const o = obj();
	if (!o) {
		S.sel = null;
		S.drawing = null;
		return;
	}
	const s = S.sel;
	if (s?.kind === 'part' && !D.partOf(o, s.id)) S.sel = null;
	if ((s?.kind === 'repeat' || s?.kind === 'member') && !D.repeatOf(o, s.repeatId)) S.sel = null;
	if (s?.kind === 'member' && D.repeatOf(o, s.repeatId)?.members.length <= s.index) S.sel = { kind: 'repeat', repeatId: s.repeatId };
	if (S.drawing) {
		const r = S.drawing.ref;
		if ((r.kind === 'part' && !D.partOf(o, r.id)) || (r.kind === 'template' && !D.repeatOf(o, r.repeatId))) S.drawing = null;
	}
	if (S.measure && !o.params.some((p) => p.id === S.measure)) S.measure = null;
}

/**
 * Accept a model result as one history entry. Refusals never mutate: they
 * report the landed code and plain reason and return false.
 */
export function commit(result, meta = {}) {
	if (!result.ok) {
		refusal(result);
		return false;
	}
	const before = snapshot();
	if (meta.newObject) S.doc.objects[result.obj.id] = result.obj;
	else S.doc.objects[meta.objectId || S.objectId] = result.obj;
	if (meta.apply) meta.apply(S.doc);
	const h = S.history;
	if (meta.replaceLast && h.cursor > 0) {
		h.entries[h.cursor - 1] = { ...h.entries[h.cursor - 1], label: result.label, after: snapshot() };
	} else {
		h.entries.splice(h.cursor);
		h.entries.push({ label: result.label, before, after: snapshot(), scope: S.workspace === 'world' ? 'World' : 'Studio', at: Date.now() });
		if (h.entries.length > 100) {
			h.entries.shift();
			S.savedCursor -= 1;
		}
		h.cursor = h.entries.length;
	}
	S.preview = null;
	S.held = null;
	S.last = meta.last || null;
	validateSelection();
	emit('commit', { label: result.label, result });
	// The open drawing is one editing context across many accepted changes.
	if (S.drawing && S.drawing.visitFrom !== undefined) emit(`visit-${h.cursor - S.drawing.visitFrom}`);
	hooks.panels();
	hooks.render();
	return true;
}

/** A World or lifecycle change that is not an object edit (still one entry). */
export function commitDoc(label, mutate) {
	const before = snapshot();
	mutate(S.doc);
	const h = S.history;
	h.entries.splice(h.cursor);
	h.entries.push({ label, before, after: snapshot(), scope: S.workspace === 'world' ? 'World' : 'Studio', at: Date.now() });
	h.cursor = h.entries.length;
	S.last = null;
	validateSelection();
	emit('commit', { label });
	hooks.panels();
	hooks.render();
}

export function undo() {
	if (S.held) {
		discardHeld();
		return;
	}
	const h = S.history;
	if (h.cursor === 0) {
		toast('Nothing to undo.');
		return;
	}
	const e = h.entries[h.cursor - 1];
	restore(e.before);
	h.cursor -= 1;
	S.last = null;
	toast(`Undid “${e.label}”`);
	emit('undo', { label: e.label });
	hooks.panels();
	hooks.render();
}

export function redo() {
	const h = S.history;
	if (h.cursor >= h.entries.length) {
		toast('Nothing to redo.');
		return;
	}
	const e = h.entries[h.cursor];
	restore(e.after);
	h.cursor += 1;
	toast(`Redid “${e.label}”`);
	emit('redo', { label: e.label });
	hooks.panels();
	hooks.render();
}

export function isDirty() {
	return S.history.cursor !== S.savedCursor;
}

export function discardHeld(silent = false) {
	if (!S.held) return;
	S.held = null;
	S.preview = null;
	if (!silent) toast('Held attempt discarded · the accepted drawing is unchanged.');
	emit('discard');
	hooks.panels();
	hooks.render();
}

// ---------------------------------------------------------------------------
// Feedback

let toastTimer = 0;
export function toast(message, kind = '') {
	const el = document.getElementById('toast');
	if (!el) return;
	el.textContent = message;
	el.className = `toast show ${kind}`;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => (el.className = 'toast'), kind === 'refused' ? 4200 : 2400);
}

export function refusal(result) {
	toast(`${result.message}`, 'refused');
	emit('refused', { code: result.code });
}

export function emit(name, data = {}) {
	S.events.add(name);
	if (data.code) S.events.add(`refused:${data.code}`);
	hooks.journeys(name, data);
}

// ---------------------------------------------------------------------------
// Selection helpers

export function selRef() {
	const s = S.sel;
	if (!s) return null;
	if (s.kind === 'part') return { kind: 'part', id: s.id };
	if (s.kind === 'member' || s.kind === 'repeat') return { kind: 'template', repeatId: s.repeatId };
	return null;
}

export function itemKeyOfSel(ev) {
	const s = S.sel;
	if (!s) return null;
	if (s.kind === 'part') return s.id;
	if (s.kind === 'member') return ev.items.find((it) => it.ref.repeatId === s.repeatId && it.ref.index === s.index)?.key ?? null;
	return null;
}

export function isSelectedItem(item) {
	const s = S.sel;
	if (!s) return false;
	if (s.kind === 'part') return item.key === s.id;
	if (s.kind === 'repeat') return item.ref.repeatId === s.repeatId;
	if (s.kind === 'member') return item.ref.repeatId === s.repeatId && item.ref.index === s.index;
	if (s.kind === 'object') return true;
	return false;
}

// ---------------------------------------------------------------------------
// Camera: one authority for this specimen's views, framing and the sheet-facing
// orthographic view. "Stand back" returns to the captured view.

export function camEye(c = S.cam) {
	return [
		c.target[0] + c.dist * Math.cos(c.pitch) * Math.sin(c.yaw),
		c.target[1] + c.dist * Math.sin(c.pitch),
		c.target[2] + c.dist * Math.cos(c.pitch) * Math.cos(c.yaw),
	];
}

export function viewMatrices(w = S.viewport.w, h = S.viewport.h, c = S.cam) {
	const eye = camEye(c);
	const up = [-Math.sin(c.pitch) * Math.sin(c.yaw), Math.cos(c.pitch), -Math.sin(c.pitch) * Math.cos(c.yaw)];
	const view = M.lookAt(eye, c.target, up);
	const aspect = w / Math.max(1, h);
	const halfH = c.dist * Math.tan(c.fov / 2);
	const lens = c.ortho ? M.ortho(-halfH * aspect, halfH * aspect, -halfH, halfH, -50, 50) : M.perspective(c.fov, aspect, 0.01, 60);
	// Lens shift: the framed target sits slightly below centre, clear of the
	// title, banners and compass that share the top of the Stage.
	const shift = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -0.1, 0, 1];
	const proj = M.multiply(shift, lens);
	const viewProj = M.multiply(proj, view);
	return { view, proj, viewProj, inv: M.invert(viewProj), eye, mpp: (2 * halfH) / h, w, h };
}

export function project(V, p) {
	const q = M.transformPoint(V.viewProj, p);
	if (q[3] <= 0) return null;
	return [(q[0] * 0.5 + 0.5) * V.w, (1 - (q[1] * 0.5 + 0.5)) * V.h, q[2]];
}

export function screenRay(V, x, y) {
	const nx = (x / V.w) * 2 - 1;
	const ny = 1 - (y / V.h) * 2;
	const a = M.transformPoint(V.inv, [nx, ny, -1]);
	const b = M.transformPoint(V.inv, [nx, ny, 1]);
	return { origin: a.slice(0, 3), dir: M.v3.norm(M.v3.sub(b.slice(0, 3), a.slice(0, 3))) };
}

export function tweenCam(to, ms = 380) {
	const from = { ...S.cam, target: [...S.cam.target] };
	let dy = to.yaw === undefined ? 0 : to.yaw - from.yaw;
	while (dy > Math.PI) dy -= Math.PI * 2;
	while (dy < -Math.PI) dy += Math.PI * 2;
	S.tween = { from, to: { ...from, ...to, yaw: from.yaw + dy }, t0: performance.now(), ms };
	if (to.ortho !== undefined) S.cam.ortho = to.ortho;
	hooks.render();
}

export function stepTween(now) {
	const t = S.tween;
	if (!t) return false;
	let k = Math.min(1, (now - t.t0) / t.ms);
	k = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
	S.cam.yaw = t.from.yaw + (t.to.yaw - t.from.yaw) * k;
	S.cam.pitch = t.from.pitch + (t.to.pitch - t.from.pitch) * k;
	S.cam.dist = t.from.dist + (t.to.dist - t.from.dist) * k;
	S.cam.target = M.v3.lerp(t.from.target, t.to.target, k);
	if (k >= 1) {
		S.tween = null;
		S.cam.ortho = t.to.ortho;
	}
	return true;
}

/** Frame a world-space box with a comfortable margin. */
export function frameBox(min, max, extra = {}) {
	const center = M.v3.scale(M.v3.add(min, max), 0.5);
	const radius = Math.max(0.08, M.v3.len(M.v3.sub(max, min)) / 2);
	const aspect = S.viewport.w / Math.max(1, S.viewport.h);
	const fit = radius / Math.tan(S.cam.fov / 2) / Math.min(1, aspect);
	tweenCam({ target: center, dist: fit * 1.5, ...extra });
}

// ---------------------------------------------------------------------------
// Snapping: visible persistent setting, Ctrl inverts, Shift is fine.

export function snapStep(e, base) {
	const on = S.snap !== !!(e && (e.ctrlKey || e.metaKey));
	if (!on) return 0;
	return e && e.shiftKey ? base / 5 : base;
}

export function snapped(x, step) {
	return step ? Math.round(x / step) * step : x;
}

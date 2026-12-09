// Object Studio specimen · shared state, chronological history, held attempts, Camera.

import * as D from './model.js';
import * as M from './math.js';

export const S = {
	doc: D.freshDocument(),
	objectId: null,
	workspace: 'studio',
	worldSel: null,
	sel: null, // { partId, repeatId?, member? }
	hover: null, // { partId, face, hit }
	tool: 'select',
	drawShape: 'rect',
	draft: null, // the open drawing session (locked sheet + strokes)
	held: {}, // key → { kind, partId, part?, paramId?, issues, seq, label }
	overlays: { dims: false, relations: false, construction: false, grid: true },
	peek: false,
	view: { mode: '3d', split: 0.52 },
	history: { entries: [], cursor: 0 },
	seq: 0,
	savedCursor: 0,
	cam: { yaw: 0.62, pitch: 0.5, dist: 1.6, target: [0, 0.12, 0], ortho: false, fov: (34 * Math.PI) / 180 },
	tween: null,
	viewport: { w: 800, h: 600 },
	light: 'workshop',
	context: 'mat',
	last: null, // Adjust last: { label, chips:[{label, run}] }
	gesture: null, // live gesture readout { text, at:[x,y], sub }
	measures: [], // session-only measured distances
	repeatHud: null,
	learn: null,
	events: new Set(),
};
S.objectId = S.doc.activeObject;

/** Late-bound hooks so modules refresh each other without import cycles. */
export const hooks = { panels() {}, render() {}, learn() {}, dview() {} };

export const obj = (id = S.objectId) => S.doc.objects[id];
export const selPart = () => (S.sel ? D.partOf(obj(), S.sel.partId) : null);

export function snapshot() {
	return structuredClone({ doc: S.doc });
}
function restore(s) {
	S.doc = structuredClone(s.doc);
	if (!S.doc.objects[S.objectId]) S.objectId = Object.keys(S.doc.objects)[0];
	validateSelection();
}

export function validateSelection() {
	const o = obj();
	if (S.sel && (!o || !D.partOf(o, S.sel.partId))) S.sel = null;
	for (const [k, h] of Object.entries(S.held)) if (h.partId && o && !D.partOf(o, h.partId)) delete S.held[k];
}

// ---------------------------------------------------------------------------
// Natural acceptance: a valid result is one history entry; an invalid result
// is held locally on its part; a refusal names its ties and changes nothing.

export function commit(result, meta = {}) {
	if (result.held) return hold(result, meta);
	if (!result.ok) {
		refusal(result);
		return false;
	}
	const before = snapshot();
	const objectId = meta.objectId || S.objectId;
	let label = result.label;
	const heldKey = meta.partId && S.held[meta.partId] ? meta.partId : null;
	if (heldKey) {
		label = `${label} (repaired)`;
		delete S.held[heldKey];
	}
	if (meta.paramHeld && S.held[meta.paramHeld]) delete S.held[meta.paramHeld];
	S.doc.objects[objectId] = result.obj;
	if (meta.apply) meta.apply(S.doc);
	const h = S.history;
	S.seq += 1;
	if (meta.replaceLast && h.cursor > 0 && h.entries[h.cursor - 1].open === meta.replaceLast) {
		const e = h.entries[h.cursor - 1];
		h.entries[h.cursor - 1] = { ...e, label, after: snapshot(), seq: S.seq };
	} else {
		h.entries.splice(h.cursor);
		h.entries.push({ label, before, after: snapshot(), seq: S.seq, open: meta.session || null, at: Date.now() });
		if (h.entries.length > 100) {
			h.entries.shift();
			S.savedCursor -= 1;
		}
		h.cursor = h.entries.length;
	}
	S.last = meta.last || null;
	validateSelection();
	emit('commit', { label });
	hooks.panels();
	hooks.render();
	return true;
}

/** Commit a document-level change (World, lifecycle) as one entry. */
export function commitDoc(label, mutate) {
	const before = snapshot();
	mutate(S.doc);
	const h = S.history;
	S.seq += 1;
	h.entries.splice(h.cursor);
	h.entries.push({ label, before, after: snapshot(), seq: S.seq, at: Date.now() });
	h.cursor = h.entries.length;
	S.last = null;
	validateSelection();
	emit('commit', { label });
	hooks.panels();
	hooks.render();
}

function hold(result, meta) {
	S.seq += 1;
	if (result.param) {
		const key = `param:${result.part.id}`;
		S.held[key] = { kind: 'param', partId: result.part.id, issues: result.issues, seq: S.seq, label: result.label, retry: meta.retry };
	} else {
		const partId = result.region || result.part.id;
		S.held[partId] = { kind: 'part', partId, hostId: result.region ? result.part.id : null, part: result.part, issues: result.issues, seq: S.seq, label: result.label, retry: meta.retry };
	}
	emit('held', { code: result.issues[0]?.code });
	hooks.panels();
	hooks.render();
	return false;
}

export function heldOn(partId) {
	return S.held[partId] || S.held[`param:${partId}`] || null;
}

export function discardHeld(key, silent = false) {
	if (!S.held[key]) return;
	delete S.held[key];
	if (!silent) toast('Held attempt discarded · the accepted source is unchanged.');
	emit('discard');
	hooks.panels();
	hooks.render();
}

function newestHeld() {
	let best = null;
	for (const [k, h] of Object.entries(S.held)) if (!best || h.seq > best[1].seq) best = [k, h];
	return best;
}

/** Undo discards the newest held attempt first when it is newer than history. */
export function undo() {
	const h = S.history;
	const top = h.cursor > 0 ? h.entries[h.cursor - 1].seq : 0;
	const nh = newestHeld();
	if (nh && nh[1].seq > top) {
		discardHeld(nh[0], true);
		toast('Undid the held attempt.');
		emit('undo-held');
		return;
	}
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

export const isDirty = () => S.history.cursor !== S.savedCursor;

/** Save writes accepted source only; held attempts stay in this session. */
export function save() {
	S.savedCursor = S.history.cursor;
	const n = Object.keys(S.held).length;
	toast(n ? `Saved accepted source · ${n} unfinished ${n === 1 ? 'change stays' : 'changes stay'} in this session.` : 'Saved.');
	emit('save', { held: n });
	hooks.panels();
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
	toastTimer = setTimeout(() => (el.className = 'toast'), kind === 'refused' ? 4600 : 2600);
}

export function refusal(result) {
	S.refused = { message: result.message, ties: result.ties || [], at: Date.now() };
	toast(result.message, 'refused');
	emit('refused', { code: result.code });
	hooks.panels();
}

export function emit(name, data = {}) {
	S.events.add(name);
	if (data.code) S.events.add(`${name}:${data.code}`);
	hooks.learn(name, data);
}

// ---------------------------------------------------------------------------
// Camera: one authority for this specimen's views and framing.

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
	const proj = c.ortho ? M.ortho(-halfH * aspect, halfH * aspect, -halfH, halfH, -50, 50) : M.perspective(c.fov, aspect, 0.01, 60);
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

export function frameBox(min, max, extra = {}) {
	const center = M.v3.scale(M.v3.add(min, max), 0.5);
	const radius = Math.max(0.12, M.v3.len(M.v3.sub(max, min)) / 2);
	const aspect = S.viewport.w / Math.max(1, S.viewport.h);
	const fit = radius / Math.tan(S.cam.fov / 2) / Math.min(1, aspect);
	tweenCam({ target: center, dist: fit * 1.35, ...extra });
}

// ---------------------------------------------------------------------------
// Snapping: Ctrl/⌘ inverts, Shift refines. Snapping never creates a tie.

export const snapOn = (e) => !(e && (e.ctrlKey || e.metaKey));
export function snapLen(x, e, step = 0.005) {
	if (!snapOn(e)) return x;
	const s = e && e.shiftKey ? step / 5 : step;
	return Math.round(x / s) * s;
}

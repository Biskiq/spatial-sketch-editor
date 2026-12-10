// Object Studio specimen · shared session state, chronological F4-style history,
// local held attempts (with honest rebase/discard), selection model and Camera.

import * as D from './model.js';
import * as M from './math.js';
import { resolveElement } from './elements.js';

export const S = {
	doc: D.freshDocument(),
	objectId: null,
	workspace: 'studio',
	worldSel: null,
	// Multi-level selection: items = [{ kind: 'part'|'group'|'drawing'|'ref', id, repeatId?, member? }]
	sel: { items: [], sub: null },
	scopeGroupId: null, // Drilled-in group scope (null = object root)
	selFilter: 'auto', // 'auto' | 'anchor' | 'edge' | 'face' | 'body'
	hover: null,
	tool: 'select', // 'select' | 'move' | 'rotate' | 'scale' | 'orbit' | 'pan' | 'draw' | 'push' | 'inset' | 'turn' | 'bevel' | 'shell' | 'measure'
	drawShape: 'rect', // 'line' | 'rect' | 'circle' | 'outline' (outline is the model kind of a Line/Curve)
	orientation: 'Global', // 'Global' | 'Local' | 'Plane'
	pivotMode: 'origin', // 'origin' | 'center' | 'active'
	snap: true,
	snapStep: 0.005, // 5 mm default
	draft: null,
	modalOp: null, // Active shared G/R/S modal transform
	lastTransform: null, // For Adjust Last Operation disclosure
	driverChooser: null, // For multi-term driven manipulation disambiguation
	marquee: null, // { x0, y0, x1, y1 }
	drawnHandles: [], // Shared transform gizmo hit targets
	held: {}, // key → { kind, partId, part?, drawing?, paramId?, attemptedValue?, issues, seq, label }
	overlays: { dims: false, relations: false, construction: false, grid: true, refs: true },
	peek: false, // false | 'scoped' | 'all'
	view: { mode: '3d', split: 0.52 },
	history: { entries: [], cursor: 0 },
	seq: 0,
	savedCursor: 0,
	cam: { yaw: 0.62, pitch: 0.48, dist: 1.55, target: [0, 0.12, 0], ortho: false, fov: (34 * Math.PI) / 180, aligned: '' },
	tween: null,
	viewport: { w: 800, h: 600 },
	light: 'workshop',
	context: 'mat',
	last: null, // Contextual Adjust chips for last modeling op
	measures: [], // Pinned session measurements
	measureDraft: null, // { a, cur, snapKind } live continuous Measure feedback
	repeatHud: null,
	expanded: new Set(), // Expanded Hierarchy rows (groups & part construction disclosure)
	inPlace: null,
	learn: null,
	events: new Set(),
};
S.objectId = S.doc.activeObject;

export const hooks = { panels() {}, render() {}, learn() {}, dview() {}, compass() {}, caption() {} };

export const obj = (id = S.objectId) => S.doc.objects[id];

export function primarySel() {
	return S.sel.items[S.sel.items.length - 1] || null;
}

export function primaryPart() {
	const p = primarySel();
	return p && p.kind === 'part' ? D.partOf(obj(), p.id) : null;
}

export function primaryDrawing() {
	const p = primarySel();
	if (!p) return null;
	if (p.kind === 'drawing') return D.drawingOf(obj(), p.id);
	if (p.kind === 'part') return D.partDrawing(obj(), D.partOf(obj(), p.id));
	return null;
}

export function isSelected(kind, id) {
	return S.sel.items.some((x) => x.kind === kind && x.id === id);
}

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
	if (!o) {
		S.sel = { items: [], sub: null };
		return;
	}
	S.sel.items = S.sel.items.filter((x) => {
		if (x.kind === 'part') return !!D.partOf(o, x.id);
		if (x.kind === 'group') return !!D.groupOf(o, x.id);
		if (x.kind === 'drawing') return !!D.drawingOf(o, x.id);
		if (x.kind === 'ref') return !!D.refOf(o, x.id);
		return false;
	});
	if (S.sel.sub && (!S.sel.items.length || !resolveElement(D.evaluate(o).items.find((it) => it.key === S.sel.sub.itemKey), S.sel.sub))) {
		S.sel.sub = null;
	}
	if (S.scopeGroupId && !D.groupOf(o, S.scopeGroupId)) S.scopeGroupId = null;
	for (const [k, h] of Object.entries(S.held)) {
		if (h.partId && !D.partOf(o, h.partId)) delete S.held[k];
	}
}

/** Revalidate held attempts when another part/param changes; discard stale attempts honestly. */
function revalidateHeld(changedPartId) {
	const o = obj();
	for (const [k, h] of Object.entries(S.held)) {
		if (h.partId === changedPartId) continue;
		const cur = h.partId ? D.partOf(o, h.partId) : null;
		if (!cur) {
			delete S.held[k];
			continue;
		}
		// If the accepted part changed via a linked group or parameter, drop stale held attempt with words
		if (h.baseFingerprint && JSON.stringify([cur.ops, D.partDrawing(o, cur)?.loops]) !== h.baseFingerprint) {
			delete S.held[k];
			toast(`Cleared held attempt on ${cur.name} because its accepted source changed.`);
		}
	}
}

// ---------------------------------------------------------------------------
// Natural acceptance & History

export function commit(result, meta = {}) {
	if (result.held) return hold(result, meta);
	if (result.ambiguous) {
		S.driverChooser = result;
		toast(result.message, 'refused');
		emit('driver-chooser');
		hooks.panels();
		hooks.render();
		return false;
	}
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
	if (meta.paramId && S.held[`param:${meta.paramId}`]) delete S.held[`param:${meta.paramId}`];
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
	S.last = meta.last !== undefined ? meta.last : null;
	if (!meta.keepTransform) S.lastTransform = null;
	S.driverChooser = null;
	revalidateHeld(meta.partId || null);
	validateSelection();
	emit('commit', { label });
	hooks.panels();
	hooks.render();
	return true;
}

export function commitDoc(label, mutate) {
	const before = snapshot();
	mutate(S.doc);
	const h = S.history;
	S.seq += 1;
	h.entries.splice(h.cursor);
	h.entries.push({ label, before, after: snapshot(), seq: S.seq, at: Date.now() });
	h.cursor = h.entries.length;
	S.last = null;
	S.lastTransform = null;
	validateSelection();
	emit('commit', { label });
	hooks.panels();
	hooks.render();
}

function hold(result, meta) {
	S.seq += 1;
	const o = obj();
	const cur = result.part ? D.partOf(o, result.part.id) : null;
	const fp = cur ? JSON.stringify([cur.ops, D.partDrawing(o, cur)?.loops]) : null;
	if (result.param) {
		const key = `param:${result.paramId || result.part.id}`;
		S.held[key] = {
			kind: 'param',
			partId: result.part.id,
			paramId: result.paramId,
			attemptedValue: result.attemptedValue,
			part: result.part,
			drawing: result.drawing,
			issues: result.issues,
			seq: S.seq,
			label: result.label,
			baseFingerprint: fp,
		};
	} else {
		const partId = result.part.id;
		S.held[partId] = {
			kind: 'part',
			partId,
			part: result.part,
			drawing: result.drawing,
			issues: result.issues,
			seq: S.seq,
			label: result.label,
			baseFingerprint: fp,
		};
	}
	emit('held', { code: result.issues[0]?.code });
	hooks.panels();
	hooks.render();
	return false;
}

export function heldOn(partId) {
	if (!partId) return null;
	if (S.held[partId]) return S.held[partId];
	return Object.values(S.held).find((h) => h.partId === partId) || null;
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
	S.lastTransform = null;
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

export function save() {
	S.savedCursor = S.history.cursor;
	const n = Object.keys(S.held).length;
	toast(n ? `Saved accepted source · ${n} held ${n === 1 ? 'attempt stays' : 'attempts stay'} in this session.` : 'Saved.');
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
	toastTimer = setTimeout(() => (el.className = 'toast'), kind === 'refused' ? 4600 : 2800);
}

export function clearToast() {
	const el = document.getElementById('toast');
	if (el) el.className = 'toast';
	clearTimeout(toastTimer);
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
// Camera (one authority; basis matches shared-spatial.js)

export function camBasis(c = S.cam) {
	const cp = Math.cos(c.pitch);
	const forward = [-cp * Math.sin(c.yaw), -Math.sin(c.pitch), -cp * Math.cos(c.yaw)];
	let right = M.v3.cross(forward, [0, 1, 0]);
	if (M.v3.len(right) < 1e-5) right = [Math.cos(c.yaw), 0, -Math.sin(c.yaw)];
	right = M.v3.norm(right);
	const up = M.v3.norm(M.v3.cross(right, forward));
	return { forward, right, up };
}

export function camEye(c = S.cam) {
	const b = camBasis(c);
	return M.v3.sub(c.target, M.v3.scale(b.forward, c.dist));
}

export function viewMatrices(w = S.viewport.w, h = S.viewport.h, c = S.cam) {
	const b = camBasis(c);
	const eye = M.v3.sub(c.target, M.v3.scale(b.forward, c.dist));
	const view = M.lookAt(eye, c.target, b.up);
	const aspect = w / Math.max(1, h);
	const halfH = c.dist * Math.tan(c.fov / 2);
	const proj = c.ortho ? M.ortho(-halfH * aspect, halfH * aspect, -halfH, halfH, -50, 50) : M.perspective(c.fov, aspect, 0.01, 80);
	const viewProj = M.multiply(proj, view);
	const factor = (h * 0.5) / Math.tan(c.fov / 2);
	return { view, proj, viewProj, inv: M.invert(viewProj), eye, basis: b, mpp: (2 * halfH) / h, factor, halfH, w, h, ortho: c.ortho };
}

export function project(V, p) {
	const q = M.transformPoint(V.viewProj, p);
	if (q[3] <= 0 && !V.ortho) return null;
	return [(q[0] * 0.5 + 0.5) * V.w, (1 - (q[1] * 0.5 + 0.5)) * V.h, q[2]];
}

/** Shared-spatial compatible projection returning { x, y, depth, factor }. */
export function projectSpatial(V, p) {
	const v = M.v3.sub(p, V.eye);
	const depth = M.v3.dot(v, V.basis.forward);
	const q = M.transformPoint(V.viewProj, p);
	if (!V.ortho && (q[3] <= 0 || depth <= 0.02)) return { x: 0, y: 0, depth: -1, factor: 1 };
	const x = (q[0] * 0.5 + 0.5) * V.w;
	const y = (1 - (q[1] * 0.5 + 0.5)) * V.h;
	const factor = V.ortho ? V.h / (2 * V.halfH) : V.factor / Math.max(depth, 0.05);
	return { x, y, depth: V.ortho ? Math.max(1, depth + 25) : depth, factor };
}

export function screenVector(V, vec, at) {
	const p = projectSpatial(V, at);
	const depthSlope = V.ortho ? 0 : M.v3.dot(vec, V.basis.forward) / Math.max(0.05, p.depth);
	return [
		M.v3.dot(vec, V.basis.right) * p.factor - (p.x - V.w / 2) * depthSlope,
		-M.v3.dot(vec, V.basis.up) * p.factor - (p.y - V.h / 2) * depthSlope,
	];
}

export function screenRay(V, x, y) {
	const nx = (x / V.w) * 2 - 1;
	const ny = 1 - (y / V.h) * 2;
	const a = M.transformPoint(V.inv, [nx, ny, -1]);
	const b = M.transformPoint(V.inv, [nx, ny, 1]);
	return { origin: a.slice(0, 3), dir: M.v3.norm(M.v3.sub(b.slice(0, 3), a.slice(0, 3))) };
}

export function tweenCam(to, ms = 320) {
	const from = { ...S.cam, target: [...S.cam.target] };
	let dy = to.yaw === undefined ? 0 : to.yaw - from.yaw;
	while (dy > Math.PI) dy -= Math.PI * 2;
	while (dy < -Math.PI) dy += Math.PI * 2;
	const next = { ...from, ...to, yaw: from.yaw + dy };
	if (to.aligned !== undefined) S.cam.aligned = to.aligned;
	if (to.ortho !== undefined) S.cam.ortho = to.ortho;
	if (ms <= 0 || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
		Object.assign(S.cam, next);
		S.tween = null;
	} else {
		S.tween = { from, to: next, t0: performance.now(), ms };
	}
	hooks.compass();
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
		S.cam.aligned = t.to.aligned;
	}
	hooks.compass();
	// The camera has moved, so the caption must be re-derived — never left at its pre-tween value.
	hooks.caption();
	return true;
}

export function frameBox(min, max, extra = {}) {
	const center = M.v3.scale(M.v3.add(min, max), 0.5);
	const radius = Math.max(0.14, M.v3.len(M.v3.sub(max, min)) / 2);
	const aspect = S.viewport.w / Math.max(1, S.viewport.h);
	const fit = radius / Math.tan(S.cam.fov / 2) / Math.min(1, aspect);
	tweenCam({ target: center, dist: fit * 1.4, ...extra });
}

// ---------------------------------------------------------------------------
// Snapping: Shift+Tab toggles persistent S.snap; Ctrl held temporarily inverts it.

export const snapOn = (e) => (e && e.ctrlKey ? !S.snap : S.snap);
export function snapLen(x, e, step = S.snapStep) {
	if (!snapOn(e)) return x;
	const s = e && e.shiftKey ? step / 10 : step;
	return Math.round(x / s) * s;
}

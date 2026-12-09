// Object Studio specimen · actions. The one path from a gesture, a Learn step or
// a Verify check to the source: every caller (Stage, Drawing View, Properties,
// Learn, Verify) goes through these functions, so tutorials execute the real
// operations rather than loading prebuilt results.

import * as D from './model.js';
import * as G from './geometry.js';
import * as M from './math.js';
import { S, commit, commitDoc, obj, toast, hooks, emit, snapshot } from './state.js';

let tokenSeq = 0;
const token = () => `t${++tokenSeq}`;

export function select(partId, extra = {}) {
	S.sel = partId ? { partId, ...extra } : null;
	emit('select', { partId });
	hooks.panels();
	hooks.render();
}

/** The part as the user is working on it: its held attempt if one exists. */
export function working(partId) {
	const h = S.held[partId];
	return h && h.part ? h.part : D.partOf(obj(), partId);
}

// ---------------------------------------------------------------------------
// Drawing · every shape records its own sheet (the part's pose).

/** sheet: { pos, rot, host:{partId, face}|null } ; shape: rect | circle | slot | outline */
export function drawShape(sheet, shape, name) {
	let anchors;
	let label;
	if (shape.kind === 'rect') {
		anchors = D.rectLoop(1, shape.u0, shape.v0, shape.u1, shape.v1);
		label = 'Draw rectangle';
	} else if (shape.kind === 'circle') {
		anchors = D.circleLoop(1, shape.cu, shape.cv, shape.r);
		label = 'Draw circle';
	} else if (shape.kind === 'slot') {
		anchors = D.slotLoop(1, shape.cu, shape.cv, shape.len, shape.w);
		label = 'Draw slot';
	} else {
		anchors = shape.pts.map((p, i) => D.A(i + 1, p[0], p[1], !!p[2]));
		anchors = G.canonicalize(anchors);
		label = 'Draw outline';
	}
	const part = D.newPart(name || 'Drawing', { pos: [...sheet.pos], rot: [...sheet.rot], loops: [{ key: 100, anchors }], host: sheet.host || null, finish: sheet.finish || 'oak' });
	const r = D.addPart(obj(), part, label);
	if (commit(r, { last: null })) select(part.id);
	emit('draw', { kind: shape.kind });
	return part.id;
}

/** Hosted region test: every point of the region inside the host's cap outline. */
export function regionInside(regionId) {
	const o = obj();
	const region = D.partOf(o, regionId);
	if (!region?.host) return false;
	const host = D.partOf(o, region.host.partId);
	if (!host || host.op.kind !== 'push' || region.host.face !== 'top') return false;
	const outer = G.ringOf(host.drawing.loops[0].anchors).points;
	const pts = G.ringOf(region.drawing.loops[0].anchors).points;
	return pts.every((p) => G.pointInRing(p, outer));
}

/**
 * Push/Pull. A flat drawing becomes a pushed part; a region inside a host's
 * cap joins (outward), recesses (inward) or cuts through (past the far face).
 * `interp` overrides the reading: 'join' | 'new' | 'recess' | 'through'.
 */
export function pushPull(partId, amount, interp = null, meta = {}) {
	const o = obj();
	const part = D.partOf(o, partId);
	if (!part) return false;
	if (part.op.kind === 'push') return commit(D.push(o, partId, Math.max(0.001, amount)), { partId, ...meta });
	if (part.op.kind !== 'none') return false;
	const hosted = regionInside(partId);
	const host = hosted ? D.partOf(o, part.host.partId) : null;
	let reading = interp;
	if (!reading) reading = !hosted ? 'new' : amount >= 0 ? 'join' : -amount >= host.op.extent - 1e-6 ? 'through' : 'recess';
	const tk = meta.replaceLast || token();
	const chips = (r) =>
		hosted
			? [
					{ label: 'Join', on: r === 'join', run: () => adjustLast(tk, () => pushPull(partId, Math.abs(amount), 'join', { replaceLast: tk })) },
					{ label: 'New part', on: r === 'new', run: () => adjustLast(tk, () => pushPull(partId, Math.abs(amount), 'new', { replaceLast: tk })) },
					{ label: 'Recess', on: r === 'recess', run: () => adjustLast(tk, () => pushPull(partId, -Math.min(Math.abs(amount), host.op.extent * 0.6), 'recess', { replaceLast: tk })) },
					{ label: 'Cut through', on: r === 'through', run: () => adjustLast(tk, () => pushPull(partId, -host.op.extent, 'through', { replaceLast: tk })) },
				]
			: [];
	const last = { label: 'Push/Pull', chips: chips(reading) };
	let r;
	if (reading === 'new') r = D.push(o, partId, Math.max(0.001, Math.abs(amount)), `Push ${D.fmtLen(Math.abs(amount))}${hosted ? ' · new part' : ''}`);
	else r = D.regionToFeature(o, partId, host.id, reading === 'join' ? 'boss' : reading, Math.abs(amount));
	const okd = commit(r, { partId, session: tk, replaceLast: meta.replaceLast, last });
	if (okd && reading !== 'new') select(host.id);
	if (okd) emit(`push-${reading}`);
	return okd;
}

/** Adjust last: re-run the last act from its starting point, replacing its entry. */
export function adjustLast(tk, run) {
	const h = S.history;
	const e = h.entries[h.cursor - 1];
	if (!e || e.open !== tk) {
		toast('Adjust last is only available until something else happens.');
		return false;
	}
	const keep = snapshot();
	S.doc = structuredClone(e.before.doc);
	const okd = run();
	if (!okd) S.doc = keep.doc;
	hooks.panels();
	hooks.render();
	return okd;
}

// ---------------------------------------------------------------------------
// Turn · axis first, then an open silhouette; closure is derived, never clamped.

export function turnSilhouette(axisPos, pts, name = 'Turned part', mode = 'solid', finish = 'clay', yaw = 0) {
	const anchors = pts.map((p, i) => D.A(i + 1, p[0], p[1], !!p[2]));
	const part = D.newPart(name, { pos: [...axisPos], rot: [0, yaw, 0], loops: [{ key: 100, closed: false, anchors }], up: true, finish });
	part.op = { kind: 'turn', mode, wall: 0.006, floor: 0.008 };
	const o = obj();
	const issues = D.validatePart(part);
	if (issues.length) {
		// Nothing is clamped or accepted: the silhouette stays a draft until it is valid.
		toast(`${D.issueWords(issues[0])}. Move the amber point back, or press ⌫ to remove it.`, 'refused');
		emit('turn-refused', { code: issues[0].code });
		return null;
	}
	if (commit(D.addPart(o, part, `Turn · ${D.modeWords(mode)}`), { last: turnChips(part.id) })) select(part.id);
	emit('turn');
	return part.id;
}

export function turnChips(partId) {
	return {
		label: 'Turn',
		chips: ['solid', 'vessel', 'custom'].map((m) => ({ label: D.modeWords(m), on: D.partOf(obj(), partId)?.op.mode === m, run: () => setTurnMode(partId, m) })),
	};
}

export function setTurnMode(partId, mode) {
	const okd = commit(D.turn(obj(), partId, mode), { partId, last: null });
	if (okd) {
		S.last = turnChips(partId);
		emit(`turn-${mode}`);
		hooks.panels();
	}
	return okd;
}

export function setWall(partId, patch, meta = {}) {
	const words = patch.wall !== undefined ? `Wall ${D.fmtLen(patch.wall)}` : `Floor ${D.fmtLen(patch.floor)}`;
	return commit(D.setTurnWall(obj(), partId, patch, words), { partId, ...meta });
}

// ---------------------------------------------------------------------------
// Anchors (in place or in the Drawing View) · edits stack on a held attempt.

function editLoops(partId, edit, label, meta = {}) {
	const base = working(partId);
	const drawing = structuredClone(base.drawing);
	edit(drawing);
	const o = obj();
	const accepted = D.partOf(o, partId);
	const r = D.setDrawing({ ...o, parts: o.parts.map((p) => (p.id === partId ? { ...accepted, op: base.op } : p)) }, partId, drawing, label);
	return commit(r, { partId, ...meta });
}

export function moveAnchor(partId, loopKey, key, u, v, meta = {}) {
	return editLoops(
		partId,
		(d) => {
			const a = d.loops.find((l) => l.key === loopKey).anchors.find((x) => x.key === key);
			a.u = u;
			a.v = v;
		},
		`Move anchor ${key}`,
		meta,
	);
}

export function moveLoop(partId, loopKey, du, dv, meta = {}) {
	return editLoops(partId, (d) => {
		for (const a of d.loops.find((l) => l.key === loopKey).anchors) {
			a.u += du;
			a.v += dv;
		}
	}, 'Move opening', meta);
}

export function insertAnchor(partId, loopKey, afterKey, u, v) {
	return editLoops(
		partId,
		(d) => {
			const l = d.loops.find((x) => x.key === loopKey);
			const i = l.anchors.findIndex((a) => a.key === afterKey);
			const key = d.nextKey++;
			l.anchors.splice(i + 1, 0, D.A(key, u, v));
		},
		'Add anchor',
	);
}

export function removeAnchor(partId, loopKey, key) {
	return editLoops(partId, (d) => {
		const l = d.loops.find((x) => x.key === loopKey);
		l.anchors = l.anchors.filter((a) => a.key !== key);
	}, `Remove anchor ${key}`);
}

export function toggleSmooth(partId, loopKey, key) {
	return editLoops(partId, (d) => {
		const a = d.loops.find((x) => x.key === loopKey).anchors.find((x) => x.key === key);
		a.smooth = !a.smooth;
	}, 'Toggle smooth anchor');
}

/** Extend an open silhouette with one more anchor (Turn, after the fact). */
export function extendSilhouette(partId, u, v) {
	return editLoops(partId, (d) => {
		const l = d.loops[0];
		l.anchors.push(D.A(d.nextKey++, u, v));
	}, 'Extend silhouette');
}

// ---------------------------------------------------------------------------
// Held attempts · explicit fixes; nothing is merged, clipped or changed silently.

export function fixHeld(key, fix) {
	const h = S.held[key];
	if (!h) return false;
	const part = structuredClone(h.part);
	const issue = h.issues[0];
	if (fix === 'centre') {
		for (const l of part.drawing.loops) for (const a of l.anchors) if (a.u < 0) a.u = 0;
	} else if (fix === 'merge') {
		const [, k2] = issue.keys;
		for (const l of part.drawing.loops) l.anchors = l.anchors.filter((a) => a.key !== k2);
	} else if (fix === 'fit-edge' || fix === 'fit-wall') {
		const prop = fix === 'fit-edge' ? (part.op.edge.top >= part.op.edge.bottom ? 'top' : 'bottom') : 'wall';
		const read = (p) => (fix === 'fit-edge' ? p.op.edge[prop] : p.op.wall);
		const write = (p, v) => (fix === 'fit-edge' ? (p.op.edge[prop] = v) : (p.op.wall = v));
		let lo = 0;
		let hi = read(part);
		for (let i = 0; i < 24; i += 1) {
			const mid = (lo + hi) / 2;
			write(part, mid);
			if (D.validatePart(part).length) hi = mid;
			else lo = mid;
		}
		write(part, Math.floor(lo * 2000) / 2000);
		h.label = fix === 'fit-edge' ? `${part.op.edge.kind === 'chamfer' ? 'Chamfer' : 'Round'} ${prop} edge ${D.fmtLen(read(part))}` : `Wall ${D.fmtLen(read(part))}`;
	}
	if (h.hostId) {
		const o = obj();
		const r = D.changePart(o, part, h.label);
		if (r.ok) r.obj.parts = r.obj.parts.filter((p) => p.id !== key);
		const okd = commit(r, { partId: key });
		if (okd) select(h.hostId);
		return okd;
	}
	return commit(D.changePart(obj(), part, `${h.label}`), { partId: key });
}

export const FIX_WORDS = {
	'crosses-centre-line': { fix: 'centre', label: 'Move onto centre line' },
	'revolve-negative-radius': { fix: 'centre', label: 'Move onto centre line' },
	'edge-too-short': { fix: 'merge', label: 'Merge these anchors' },
	'edge-too-large': { fix: 'fit-edge', label: 'Use the largest round that fits' },
	'wall-too-thick': { fix: 'fit-wall', label: 'Use the thickest wall that fits' },
};

// ---------------------------------------------------------------------------
// Edges · round or chamfer the rims of a pushed part.

export function setEdge(partId, edge, meta = {}) {
	const p = working(partId);
	const words = `${(edge.kind || p.op.edge.kind) === 'chamfer' ? 'Chamfer' : 'Round'} ${edge.top !== undefined ? 'top' : 'bottom'} edge ${D.fmtLen(edge.top ?? edge.bottom)}`;
	const o = obj();
	const r = D.setEdge({ ...o, parts: o.parts.map((x) => (x.id === partId ? p : x)) }, partId, edge, words);
	return commit(r, { partId, ...meta });
}

// ---------------------------------------------------------------------------
// Parts

export function movePart(partId, pos, meta = {}) {
	const p = D.partOf(obj(), partId);
	return commit(D.setPose(obj(), partId, pos, p.rot), { ...meta });
}

export function duplicate(partId, offset) {
	const r = D.duplicatePart(obj(), partId, offset || autoOffset(partId));
	if (commit(r)) {
		select(r.partId);
		emit('duplicate');
		return r.partId;
	}
	return null;
}

export function linkedCopy(partId, offset) {
	const r = D.linkedCopy(obj(), partId, offset || autoOffset(partId));
	if (commit(r)) {
		select(r.partId);
		emit('linked-copy');
		return r.partId;
	}
	return null;
}

function autoOffset(partId) {
	const ev = D.evaluate(obj());
	const it = ev.items.find((i) => i.key === partId);
	const b = it && D.itemBounds(it);
	return [b ? b.max[0] - b.min[0] + 0.04 : 0.1, 0, 0];
}

export function makeIndependent(partId) {
	const okd = commit(D.makeIndependent(obj(), partId));
	if (okd) emit('independent');
	return okd;
}

export function removePart(partId) {
	const okd = commit(D.removePart(obj(), partId));
	delete S.held[partId];
	if (okd) select(null);
	return okd;
}

export function setFinish(partId, finish) {
	const okd = commit(D.setFinish(obj(), partId, finish));
	if (okd) emit('finish', { finish });
	return okd;
}

export function rename(partId, name) {
	return commit(D.renamePart(obj(), partId, name));
}

// ---------------------------------------------------------------------------
// Repeats · creation is one session: every change replaces the open entry.

export function repeatStart(partId, axis, spacing, count = 2) {
	const tk = token();
	const r = D.createRepeat(obj(), partId, axis, spacing, count);
	if (!commit(r, { session: tk })) return null;
	S.repeatHud = { repeatId: r.repeatId, partId, token: tk };
	emit('repeat');
	hooks.panels();
	return r.repeatId;
}

export function repeatUpdate(repeatId, patch) {
	const hud = S.repeatHud && S.repeatHud.repeatId === repeatId ? S.repeatHud : null;
	const okd = commit(D.updateRepeat(obj(), repeatId, patch), hud ? { replaceLast: hud.token } : {});
	if (okd) emit('repeat-update', { patch });
	return okd;
}

/** Remove a whole repeat; its members return to the one source part. */
export function removeRepeat(repeatId) {
	if (S.repeatHud?.repeatId === repeatId) S.repeatHud = null;
	const okd = commit(D.removeRepeat(obj(), repeatId));
	if (okd) emit('repeat-removed');
	return okd;
}

export function repeatClose() {
	S.repeatHud = null;
	hooks.panels();
	hooks.render();
}

/** Typed depth of a recess or height of a join; an impossible value is held. */
export function commitFeature(partId, feature, value, meta = {}) {
	if (!feature || !(value > 0)) return false;
	const patch = feature.kind === 'recess' ? { depth: value } : { height: value };
	const words = `${feature.kind === 'recess' ? 'Recess' : 'Join'} ${D.fmtLen(value)}`;
	const o = obj();
	const p = working(partId);
	const r = D.setFeature({ ...o, parts: o.parts.map((x) => (x.id === partId ? p : x)) }, partId, feature.id, patch, words);
	return commit(r, { partId, ...meta });
}

/** Pattern of a hole or feature inside one part (a feature pattern). */
export function pattern(partId, target, count, step, meta = {}) {
	const o = obj();
	const r = target.hole !== undefined ? D.setHolePattern(o, partId, target.hole, count > 1 ? { count, step } : null, `Repeat opening ×${count}`) : D.setFeaturePattern(o, partId, target.feature, count > 1 ? { count, step } : null, `Repeat feature ×${count}`);
	const okd = commit(r, { partId, ...meta });
	if (okd) emit('pattern', { count });
	return okd;
}

// ---------------------------------------------------------------------------
// Values · values first, names on demand, `=` to reference.

export function nameValue(target, name) {
	const o = obj();
	let value;
	if (target.scope === 'repeat') value = D.effectiveRepeat(o, D.repeatOf(o, target.id))[target.port];
	else value = D.portValue(D.effectivePart(o, D.partOf(o, target.id)), target.port);
	const okd = commit(D.nameValue(o, target, name, value));
	if (okd) emit('name', { name });
	return okd;
}

export function setExpr(target, text) {
	const o = obj();
	const parsed = D.parseExpr(o, text, target.port === 'count');
	if (parsed.error) {
		toast(parsed.message, 'refused');
		emit('expr-refused', { code: parsed.error });
		return false;
	}
	const okd = commit(D.bind(o, target, parsed.expr));
	if (okd) emit('bind');
	return okd;
}

/** Set a port: direct, or through its single driver (every dependant follows). */
export function setPort(target, value, meta = {}) {
	const o = obj();
	const before = D.driversOf(o, target.scope, target.id, target.port);
	const r = D.setPortValue(o, target.scope, target.id, target.port, value);
	const okd = commit(r, { partId: target.scope === 'part' ? target.id : null, ...meta, retry: () => setPort(target, value) });
	if (okd && before.length) emit('driven', { param: before[0].param });
	return okd;
}

export function setParam(paramId, value, meta = {}) {
	const okd = commit(D.setParam(obj(), paramId, value), meta);
	if (okd) emit('param', { paramId });
	return okd;
}

export function unbind(tieId) {
	const okd = commit(D.unbind(obj(), tieId));
	if (okd) emit('unbind');
	return okd;
}

// ---------------------------------------------------------------------------
// Objects and World

export function newObject(name = 'Untitled object') {
	const o = D.emptyObject(name);
	S.doc.objects[o.id] = o;
	S.objectId = o.id;
	S.sel = null;
	S.held = {};
	hooks.panels();
	hooks.render();
	return o.id;
}

export function resetWorkspace(name = 'Untitled object') {
	S.doc = D.freshDocument();
	S.doc.objects[S.doc.activeObject].name = name;
	S.objectId = S.doc.activeObject;
	S.sel = null;
	S.held = {};
	S.history = { entries: [], cursor: 0 };
	S.savedCursor = 0;
	S.last = null;
	S.draft = null;
	S.repeatHud = null;
	S.measures = [];
	S.events.clear();
	S.workspace = 'studio';
	S.view.mode = '3d';
	hooks.panels();
	hooks.render();
}

/** Place the object in the World (a placement references the definition). */
export function placeInWorld(objectId, pos = [0, 0, 0], yaw = 0) {
	const id = D.freshId('ent');
	S.doc.world = S.doc.world || [];
	commitDoc('Place in World', (doc) => doc.world.push({ id, objectId, pos, yaw }));
	return id;
}

/** World duplicate: independent by default (a fresh definition), linked when asked. */
export function worldDuplicate(entId, linked) {
	const e = S.doc.world.find((x) => x.id === entId);
	const id = D.freshId('ent');
	commitDoc(linked ? 'Linked copy in World' : 'Duplicate in World', (doc) => {
		let objectId = e.objectId;
		if (!linked) {
			const src = doc.objects[e.objectId];
			const copy = structuredClone(src);
			copy.id = D.freshId('obj');
			copy.name = `${src.name} copy`;
			doc.objects[copy.id] = copy;
			objectId = copy.id;
		}
		// Beside the original along its own width, clear of it, never overlapping.
		const b = D.objectBounds(doc.objects[e.objectId]);
		const dx = b.max[0] - b.min[0] + 0.15;
		const yaw = e.yaw || 0;
		const step = [Math.cos(yaw) * dx, 0, -Math.sin(yaw) * dx];
		let pos = M.v3.add(e.pos, step);
		while (doc.world.some((w) => Math.hypot(w.pos[0] - pos[0], w.pos[2] - pos[2]) < dx * 0.5)) pos = M.v3.add(pos, step);
		doc.world.push({ id, objectId, pos, yaw });
	});
	emit(linked ? 'world-linked' : 'world-duplicate');
	return id;
}

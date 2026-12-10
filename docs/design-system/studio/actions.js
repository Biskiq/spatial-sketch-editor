// Object Studio specimen · canonical action layer.
// Every user gesture, inspector edit, context command and Verify check routes
// through here so source, validation, held attempts and Undo stay single-source.

import * as D from './model.js';
import * as G from './geometry.js';
import * as M from './math.js';
import { S, commit, commitDoc, obj, toast, hooks, emit, snapshot, heldOn, primarySel } from './state.js';

let tokenSeq = 0;
const token = () => `t${++tokenSeq}`;

// ---------------------------------------------------------------------------
// Selection & Group Scope

export function select(kind, id, extra = {}) {
	if (!kind || !id) {
		S.sel = { items: [], sub: null };
		S.lastTransform = null;
	} else {
		const prev = primarySel();
		if (!prev || prev.id !== id || prev.kind !== kind || extra.sub || S.sel.sub) S.lastTransform = null;
		S.sel = { items: [{ kind, id, ...extra }], sub: extra.sub || null };
	}
	emit('select', { kind, id });
	hooks.panels();
	hooks.render();
}

export function toggleSelect(kind, id, extra = {}) {
	const idx = S.sel.items.findIndex((x) => x.kind === kind && x.id === id);
	if (idx >= 0) S.sel.items.splice(idx, 1);
	else S.sel.items.push({ kind, id, ...extra });
	S.sel.sub = null;
	S.lastTransform = null;
	emit('select', { multi: S.sel.items.length });
	hooks.panels();
	hooks.render();
}

export function selectMany(items) {
	S.sel = { items: [...items], sub: null };
	S.lastTransform = null;
	emit('select', { multi: items.length });
	hooks.panels();
	hooks.render();
}

export function enterGroup(groupId) {
	S.scopeGroupId = groupId;
	S.expanded.add(groupId);
	S.sel = { items: [], sub: null };
	emit('enter-group', { groupId });
	hooks.panels();
	hooks.render();
}

export function exitGroup() {
	if (!S.scopeGroupId) return false;
	const g = D.groupOf(obj(), S.scopeGroupId);
	S.scopeGroupId = g?.parentId || null;
	if (g) S.sel = { items: [{ kind: 'group', id: g.id }], sub: null };
	hooks.panels();
	hooks.render();
	return true;
}

/** Return the working (held if any, else accepted) part + drawing pair. */
export function working(partId) {
	const o = obj();
	const h = heldOn(partId);
	if (h && h.part) return { part: h.part, drawing: h.drawing || D.partDrawing(o, h.part), held: h };
	const p = D.partOf(o, partId);
	return { part: p, drawing: D.partDrawing(o, p), held: null };
}

// ---------------------------------------------------------------------------
// Independent References (Reference Planes & Reference Axes)

export function addRefPlane({ name = 'Reference plane', pos = [0, 0, 0], rot = [0, 0, 0], size = 0.5 } = {}) {
	const ref = { id: D.freshId('ref'), kind: 'plane', name, pos: [...pos], rot: [...rot], size };
	if (commit(D.addRef(obj(), ref, `Add ${name}`))) select('ref', ref.id);
	return ref.id;
}

export function addRefAxis({ name = 'Centre line', pos = [0, 0, 0], dir = [0, 1, 0], length = 0.4 } = {}) {
	const ref = { id: D.freshId('ref'), kind: 'axis', name, pos: [...pos], rot: [0, 0, 0], dir: M.v3.norm(dir), length };
	if (commit(D.addRef(obj(), ref, `Add ${name}`))) select('ref', ref.id);
	return ref.id;
}

// ---------------------------------------------------------------------------
// Drawing · normalizes every new drawing's origin to its meaningful base-center!

export function drawShape(sheet, shape, name) {
	let anchors;
	let label;
	let closed = true;
	let centerUV = [0, 0];

	if (shape.kind === 'rect') {
		const cu = (shape.u0 + shape.u1) / 2;
		const cv = (shape.v0 + shape.v1) / 2;
		centerUV = [cu, cv];
		anchors = D.rectLoop(1, shape.u0 - cu, shape.v0 - cv, shape.u1 - cu, shape.v1 - cv);
		label = 'Draw rectangle';
	} else if (shape.kind === 'circle') {
		centerUV = [shape.cu, shape.cv];
		anchors = D.circleLoop(1, 0, 0, shape.r);
		label = 'Draw circle';
	} else if (shape.kind === 'slot') {
		centerUV = [shape.cu, shape.cv];
		anchors = D.slotLoop(1, 0, 0, shape.len, shape.w);
		label = 'Draw slot';
	} else {
		closed = shape.closed !== false;
		const us = shape.pts.map((p) => p[0]);
		const vs = shape.pts.map((p) => p[1]);
		centerUV = closed ? [(Math.min(...us) + Math.max(...us)) / 2, (Math.min(...vs) + Math.max(...vs)) / 2] : [shape.pts[0][0], shape.pts[0][1]];
		anchors = shape.pts.map((p, i) => D.A(i + 1, p[0] - centerUV[0], p[1] - centerUV[1], !!p[2]));
		if (closed && anchors.length >= 3) anchors = G.canonicalize(anchors);
		label = closed ? 'Draw outline' : 'Draw curve';
	}

	// Place drawing's local origin at the meaningful geometric center on the sheet!
	const sheetM = M.compose(sheet.pos, sheet.rot);
	const localCenter3 = sheet.standing ? [centerUV[0], centerUV[1], 0] : [centerUV[0], 0, centerUV[1]];
	const worldOrigin = M.transformPoint(sheetM, localCenter3).slice(0, 3);

	const drw = D.newDrawing(name || (shape.kind === 'rect' ? 'Rectangle' : shape.kind === 'circle' ? 'Circle' : 'Outline'), {
		pos: worldOrigin,
		rot: [...sheet.rot],
		standing: !!sheet.standing,
		host: sheet.host || null,
		standalone: true,
		loops: [{ key: 100, closed, anchors }],
	});
	if (commit(D.addDrawing(obj(), drw, label), { last: null })) select('drawing', drw.id);
	emit('draw', { kind: shape.kind });
	return drw.id;
}

export function drawSpatialPath(pts3d, name = 'Spatial curve') {
	if (pts3d.length < 2) return null;
	const origin = [...pts3d[0]];
	const local = pts3d.map((p, i) => ({ key: i + 1, x: p[0] - origin[0], y: p[1] - origin[1], z: p[2] - origin[2], smooth: !!p[3] }));
	const drw = D.newDrawing(name, { pos: origin, rot: [0, 0, 0], spatial: true, standalone: true, loops: [], pts3d: local });
	if (commit(D.addDrawing(obj(), drw, 'Draw spatial curve'), { last: null })) select('drawing', drw.id);
	emit('draw-3d');
	return drw.id;
}

export function regionInside(drawingId) {
	const o = obj();
	const drw = D.drawingOf(o, drawingId);
	if (!drw?.host || drw.standing || drw.spatial) return false;
	const host = D.partOf(o, drw.host.partId);
	if (!host || D.genOp(host)?.kind !== 'extrude' || drw.host.face !== 'top') return false;
	const hd = D.partDrawing(o, host);
	if (!hd) return false;
	const hmInv = M.invert(D.entityWorldMatrix(o, host));
	const toHost = M.multiply(hmInv, M.compose(drw.pos, drw.rot, drw.scale));
	const outer = G.ringOf(hd.loops[0].anchors).points;
	const pts = G.ringOf(drw.loops[0].anchors).points.map((p) => {
		const q = M.transformPoint(toHost, [p[0], 0, p[1]]);
		return [q[0], q[2]];
	});
	return pts.every((p) => G.pointInRing(p, outer));
}

// ---------------------------------------------------------------------------
// Push/Pull (Drawings OR Faces of Extruded Bodies)

export function pushPull(targetKind, targetId, amount, interp = null, meta = {}) {
	const o = obj();
	if (targetKind === 'part') {
		const p = D.partOf(o, targetId);
		if (!p) return false;
		const res = D.tiesOn(o, targetId, ['height']).length
			? D.setPortValue(o, 'part', targetId, 'height', Math.max(0.001, amount))
			: D.setExtrudeExtent(o, targetId, Math.max(0.001, amount));
		return commit(res, { partId: targetId, ...meta });
	}
	const drw = D.drawingOf(o, targetId);
	if (!drw) return false;
	const hosted = regionInside(targetId);
	const host = hosted ? D.partOf(o, drw.host.partId) : null;
	const hostH = host ? D.genOp(host).extent : 0;
	let reading = interp;
	if (!reading) reading = !hosted ? 'new' : amount >= 0 ? 'join' : -amount >= hostH - 1e-5 ? 'through' : 'recess';
	const tk = meta.replaceLast || token();
	const chips = (r) =>
		hosted
			? [
					{ label: 'Join', on: r === 'join', run: () => adjustLast(tk, () => pushPull('drawing', targetId, Math.abs(amount), 'join', { replaceLast: tk })) },
					{ label: 'New part', on: r === 'new', run: () => adjustLast(tk, () => pushPull('drawing', targetId, Math.abs(amount), 'new', { replaceLast: tk })) },
					{ label: 'Recess', on: r === 'recess', run: () => adjustLast(tk, () => pushPull('drawing', targetId, -Math.min(Math.abs(amount), hostH * 0.6), 'recess', { replaceLast: tk })) },
					{ label: 'Cut through', on: r === 'through', run: () => adjustLast(tk, () => pushPull('drawing', targetId, -hostH, 'through', { replaceLast: tk })) },
				]
			: [];
	const last = chips(reading).length ? { label: 'Push/Pull', chips: chips(reading) } : null;
	let r;
	if (reading === 'new') r = D.extrudeDrawing(o, targetId, Math.max(0.001, Math.abs(amount)), { finish: host?.finish || 'oak', name: drw.name });
	else r = D.regionToFeature(o, targetId, host.id, reading === 'join' ? 'boss' : reading, Math.abs(amount));
	const okd = commit(r, { partId: reading === 'new' ? r.partId : host?.id, session: tk, replaceLast: meta.replaceLast, last });
	if (okd) {
		select('part', reading === 'new' ? r.partId : host.id);
		emit(`push-${reading}`);
	}
	return okd;
}

export function adjustLast(tk, run) {
	const h = S.history;
	const e = h.entries[h.cursor - 1];
	if (!e || e.open !== tk) {
		toast('Adjust chips apply only while that operation is the latest change.');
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
// Inset, Universal Shell, Universal Bevel, Turn

export function insetRegionOf(partId) {
	return D.offsetRegionOf(obj(), partId);
}

/** Live, non-mutating inset preview: world-space boundary plus an honest reason when invalid. */
export function previewInset(partId, amount) {
	const o = obj();
	const b = D.insetBoundary(o, partId, amount);
	if (!b.ok) {
		// Keep the prospective (invalid) boundary visible so the preview does not vanish.
		let invalidRing = null;
		if (b.points) {
			const host = D.partOf(o, partId);
			const gen = D.genOp(host);
			const wm = D.entityWorldMatrix(o, host);
			invalidRing = b.points.map(([u, v]) => M.transformPoint(wm, [u, gen.extent + 0.0002, v]).slice(0, 3));
		}
		return { ok: false, message: b.message, ring: invalidRing };
	}
	const host = D.partOf(o, partId);
	const gen = D.genOp(host);
	const wm = D.entityWorldMatrix(o, host);
	const ring = b.points.map(([u, v]) => M.transformPoint(wm, [u, gen.extent + 0.0002, v]).slice(0, 3));
	return { ok: true, ring };
}

/** Accept an inset boundary as a selectable region; it recesses nothing by itself. */
export function applyInsetRegion(partId, amount, meta = {}) {
	const r = D.insetRegion(obj(), partId, amount);
	const okd = commit(r, { partId, ...meta });
	if (okd) {
		if (r.drawingId) select('drawing', r.drawingId);
		emit('inset');
	}
	return okd;
}

export function applyShell(partId, patch, meta = {}) {
	const base = working(partId);
	const o = obj();
	const useObj = base.held ? { ...o, parts: o.parts.map((x) => (x.id === partId ? base.part : x)) } : o;
	const okd = commit(D.setShell(useObj, partId, patch), { partId, ...meta });
	if (okd) emit('shell');
	return okd;
}

export function applyBevel(partId, patch, meta = {}) {
	const base = working(partId);
	const o = obj();
	const useObj = base.held ? { ...o, parts: o.parts.map((x) => (x.id === partId ? base.part : x)) } : o;
	const tk = meta.replaceLast || token();
	const currentBevel = D.findOp(base.part, 'bevel') || { style: 'round', top: 0, bottom: 0 };
	const nextStyle = patch?.style || currentBevel.style || 'round';
	const makeChips = (st) =>
		patch === null
			? null
			: {
					label: 'Bevel',
					chips: ['round', 'chamfer'].map((k) => ({
						label: k === 'round' ? 'Round' : 'Chamfer',
						on: k === st,
						run: () => adjustLast(tk, () => applyBevel(partId, { ...patch, style: k }, { replaceLast: tk })),
					})),
				};
	const okd = commit(D.setBevel(useObj, partId, patch), { partId, session: tk, replaceLast: meta.replaceLast, last: makeChips(nextStyle), ...meta });
	if (okd) emit('bevel');
	return okd;
}

export function removeOp(partId, opId) {
	return commit(D.removeOp(obj(), partId, opId), { partId });
}

export function turnSilhouette(axisPos, yaw, pts, opts = {}) {
	const res = D.revolveSilhouette(obj(), axisPos, yaw, pts, opts);
	if (!res.ok) {
		toast(`${res.message}`, 'refused');
		emit('turn-refused', { code: res.code });
		return null;
	}
	const tk = token();
	const makeChips = (shelled) => ({
		label: 'Turn',
		chips: [
			{ label: 'Solid', on: !shelled, run: () => adjustLast(tk, () => { const r2 = D.setShell(obj(), res.partId, null); return commit(r2, { partId: res.partId, replaceLast: tk, last: makeChips(false) }); }) },
			{ label: 'Hollow (Shell)', on: shelled, run: () => { const ok = applyShell(res.partId, { wall: 0.006, floor: 0.008 }, { last: makeChips(true) }); return ok; } },
		],
	});
	if (commit(res, { partId: res.partId, session: tk, last: makeChips(false) })) {
		select('part', res.partId);
		emit('turn');
		return res.partId;
	}
	return null;
}

export function turnDrawing(drawingId) {
	const res = D.revolveDrawing(obj(), drawingId);
	if (commit(res, { partId: res.partId })) {
		select('part', res.partId);
		emit('turn');
		return res.partId;
	}
	return null;
}

// ---------------------------------------------------------------------------
// Anchors & Tangent Handles (2D Drawing View & In-Place Editing)

function editDrawingTarget(kind, id, mutator, label) {
	const o = obj();
	const isPart = kind === 'part';
	const d = isPart ? working(id).drawing : D.drawingOf(o, id);
	if (!d) return false;
	const loops = D.clone(d.loops);
	let nextKey = d.nextKey || D.nextKeyOf(d);
	nextKey = mutator(loops, nextKey) ?? nextKey;
	return commit(D.setDrawingLoops(o, id, isPart, loops, nextKey, label), isPart ? { partId: id } : {});
}

export function moveAnchor(kind, id, loopKey, key, u, v) {
	return editDrawingTarget(
		kind,
		id,
		(loops) => {
			const a = loops.find((l) => l.key === loopKey)?.anchors.find((x) => x.key === key);
			if (a) (a.u = u), (a.v = v);
		},
		`Move anchor ${key}`,
	);
}

export function setAnchorHandle(kind, id, loopKey, key, which, vec, broken = false) {
	return editDrawingTarget(
		kind,
		id,
		(loops) => {
			const a = loops.find((l) => l.key === loopKey)?.anchors.find((x) => x.key === key);
			if (!a) return;
			a.smooth = true;
			a.broken = broken || a.broken;
			if (which === 'in') {
				a.hIn = [...vec];
				if (!broken) a.hOut = [-vec[0], -vec[1]];
			} else {
				a.hOut = [...vec];
				if (!broken) a.hIn = [-vec[0], -vec[1]];
			}
		},
		`Shape tangent ${key}`,
	);
}

export function insertAnchor(kind, id, loopKey, afterKey, u, v) {
	return editDrawingTarget(
		kind,
		id,
		(loops, nextKey) => {
			const l = loops.find((x) => x.key === loopKey);
			const i = l.anchors.findIndex((a) => a.key === afterKey);
			l.anchors.splice(i + 1, 0, D.A(nextKey, u, v, false));
			return nextKey + 1;
		},
		'Add anchor',
	);
}

export function removeAnchor(kind, id, loopKey, key) {
	return editDrawingTarget(
		kind,
		id,
		(loops) => {
			const l = loops.find((x) => x.key === loopKey);
			if (l) l.anchors = l.anchors.filter((a) => a.key !== key);
		},
		`Remove anchor ${key}`,
	);
}

export function toggleSmooth(kind, id, loopKey, key) {
	return editDrawingTarget(
		kind,
		id,
		(loops) => {
			const a = loops.find((x) => x.key === loopKey)?.anchors.find((x) => x.key === key);
			if (!a) return;
			a.smooth = !a.smooth;
			delete a.hIn;
			delete a.hOut;
			delete a.broken;
		},
		'Toggle smooth anchor',
	);
}

export function promoteDrawing(partId) {
	return commit(D.promoteDrawing(obj(), partId), { partId });
}

// ---------------------------------------------------------------------------
// Truthful Validated Held Fixes (never promises a fix that isn't verified!)

export function verifiedFixFor(key) {
	const h = S.held[key];
	if (!h || h.kind !== 'part' || !h.part) return null;
	const o = obj();
	const issue = h.issues[0];
	if (!issue) return null;
	const tmpObj = { ...o, parts: o.parts.map((p) => (p.id === h.part.id ? h.part : p)), drawings: o.drawings.map((d) => (h.drawing && d.id === h.drawing.id ? h.drawing : d)) };

	if (issue.code === 'crosses-centre-line') {
		const d = D.clone(h.drawing);
		for (const l of d.loops) for (const a of l.anchors) if (a.u < 0) a.u = 0;
		const testO = { ...tmpObj, drawings: tmpObj.drawings.map((x) => (x.id === d.id ? d : x)) };
		if (D.validatePart(testO, h.part).length === 0) return { label: 'Move onto centre line', run: () => commit(D.setDrawingLoops(o, h.part.id, true, d.loops, d.nextKey, 'Move onto centre line'), { partId: h.part.id }) };
		return null;
	}
	if (issue.code === 'edge-too-short' && issue.keys?.length === 2) {
		const d = D.clone(h.drawing);
		const [, k2] = issue.keys;
		// Only offer merge if k2 actually exists as an authored anchor!
		const exists = d.loops.some((l) => l.anchors.some((a) => a.key === k2));
		if (!exists) return null;
		for (const l of d.loops) l.anchors = l.anchors.filter((a) => a.key !== k2);
		const testO = { ...tmpObj, drawings: tmpObj.drawings.map((x) => (x.id === d.id ? d : x)) };
		if (D.validatePart(testO, h.part).length === 0) return { label: 'Merge close anchors', run: () => commit(D.setDrawingLoops(o, h.part.id, true, d.loops, d.nextKey, 'Merge anchors'), { partId: h.part.id }) };
		return null;
	}
	if (issue.code === 'shell-wall-too-thick') {
		const sh = D.findOp(h.part, 'shell');
		if (!sh) return null;
		const maxW = D.verifiedMaxParam(tmpObj, h.part, (p, v) => (D.findOp(p, 'shell').wall = v), sh.wall);
		if (maxW === null) return null;
		return { label: `Use max wall (${D.fmtLen(maxW)})`, run: () => applyShell(h.part.id, { wall: maxW }) };
	}
	if (issue.code === 'shell-floor-too-thick') {
		const sh = D.findOp(h.part, 'shell');
		if (!sh) return null;
		const maxF = D.verifiedMaxParam(tmpObj, h.part, (p, v) => (D.findOp(p, 'shell').floor = v), sh.floor);
		if (maxF === null) return null;
		return { label: `Use max floor (${D.fmtLen(maxF)})`, run: () => applyShell(h.part.id, { floor: maxF }) };
	}
	if (issue.code === 'bevel-too-large') {
		const be = D.findOp(h.part, 'bevel');
		if (!be) return null;
		const prop = (be.top || 0) >= (be.bottom || 0) ? 'top' : 'bottom';
		const maxR = D.verifiedMaxParam(tmpObj, h.part, (p, v) => (D.findOp(p, 'bevel')[prop] = v), be[prop]);
		if (maxR === null) return null;
		return { label: `Use max ${be.style === 'chamfer' ? 'chamfer' : 'round'} (${D.fmtLen(maxR)})`, run: () => applyBevel(h.part.id, { [prop]: maxR }) };
	}
	if (issue.code === 'recess-too-deep') {
		const gen = D.genOp(h.part);
		const maxD = Math.max(0.001, Math.floor((gen.extent - 0.0015) * 1000) / 1000);
		const feat = (h.part.ops || []).find((x) => x.id === issue.keys?.[0]);
		if (feat) return { label: `Use max depth (${D.fmtLen(maxD)})`, run: () => commitFeature(h.part.id, feat.id, maxD) };
	}
	return null;
}

// ---------------------------------------------------------------------------
// Transforms, Grouping, Parts, Library, Repeats, Values

export function commitTransforms(entries, label, lastTransform = null, meta = {}) {
	let cur = obj();
	for (const e of entries) {
		const r = D.setEntityTransform(cur, e.kind, e.id, e.patch, label);
		if (!r.ok) return commit(r);
		cur = r.obj;
	}
	const okd = commit({ ok: true, obj: cur, label }, { keepTransform: !!lastTransform, ...meta });
	if (okd && lastTransform) S.lastTransform = lastTransform;
	return okd;
}

export function groupSelection(name = 'Group') {
	if (S.sel.sub) { toast('Select the body before grouping it.'); return null; }
	const elig = S.sel.items.filter((x) => x.kind === 'part' || x.kind === 'group');
	const res = D.groupItems(obj(), elig, name);
	if (commit(res)) {
		S.expanded.add(res.groupId);
		select('group', res.groupId);
		emit('group');
		return res.groupId;
	}
	return null;
}

export function ungroupSelection() {
	const p = primarySel();
	if (!p || p.kind !== 'group') return false;
	const okd = commit(D.ungroup(obj(), p.id));
	if (okd) select(null, null);
	return okd;
}

export function reparentItem(kind, id, newParentId) {
	return commit(D.reparent(obj(), kind, id, newParentId));
}

export function duplicate(partId, offset) {
	const r = D.duplicatePart(obj(), partId, offset || autoOffset(partId));
	if (commit(r)) {
		select('part', r.partId);
		emit('duplicate');
		return r.partId;
	}
	return null;
}

export function linkedCopy(partId, offset) {
	const r = D.linkedCopy(obj(), partId, offset || autoOffset(partId));
	if (commit(r)) {
		select('part', r.partId);
		emit('linked-copy');
		return r.partId;
	}
	return null;
}

function autoOffset(partId) {
	const ev = D.evaluate(obj());
	const it = ev.items.find((i) => i.key === partId);
	const b = it && D.itemBounds(it);
	return [b ? b.max[0] - b.min[0] + 0.04 : 0.12, 0, 0];
}

export function makeIndependent(partId) {
	const okd = commit(D.makeIndependent(obj(), partId));
	if (okd) emit('independent');
	return okd;
}

export function deleteSelection() {
	if (S.sel.sub) { toast('Select the body or drawing to delete it.'); return false; }
	if (!S.sel.items.length) return false;
	let cur = obj();
	for (const item of S.sel.items) {
		let r;
		if (item.kind === 'part') r = D.removePart(cur, item.id);
		else if (item.kind === 'group') r = D.removeGroup(cur, item.id);
		else if (item.kind === 'drawing') r = D.removeDrawing(cur, item.id);
		else if (item.kind === 'ref') r = D.removeRef(cur, item.id);
		if (r && !r.ok) return commit(r);
		if (r) cur = r.obj;
	}
	const okd = commit({ ok: true, obj: cur, label: S.sel.items.length > 1 ? `Delete ${S.sel.items.length} items` : 'Delete' });
	if (okd) select(null, null);
	return okd;
}

export function setFinish(partId, finish) {
	const okd = commit(D.setFinish(obj(), partId, finish));
	if (okd) emit('finish', { finish });
	return okd;
}

export function rename(kind, id, name) {
	return commit(D.renameEntity(obj(), kind, id, name));
}

export function saveToLibrary(groupId = null) {
	const item = D.captureToLibrary(obj(), groupId);
	S.doc.library.push(item);
	toast(`Saved “${item.name}” to My Objects (detached reusable snapshot).`);
	emit('library-save');
	hooks.panels();
	return item.id;
}

export function insertFromLibrary(libId) {
	const item = S.doc.library.find((x) => x.id === libId);
	if (!item) return null;
	const r = D.insertLibraryCopy(obj(), item);
	if (commit(r)) {
		select('group', r.groupId);
		emit('library-insert');
		return r.groupId;
	}
	return null;
}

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

export function commitFeature(partId, featId, value) {
	return commit(D.setFeatureAmount(obj(), partId, featId, value), { partId });
}

export function pattern(partId, target, count, step) {
	const r = target.hole !== undefined
		? D.setHolePattern(obj(), partId, target.hole, count > 1 ? { count, step } : null, `Repeat opening ×${count}`)
		: D.setFeaturePattern(obj(), partId, target.feature, count > 1 ? { count, step } : null, `Repeat feature ×${count}`);
	const okd = commit(r, { partId });
	if (okd) emit('pattern', { count });
	return okd;
}

export function nameValue(target, name) {
	const o = obj();
	let value;
	if (target.scope === 'repeat') value = D.effectiveRepeat(o, D.repeatOf(o, target.id))[target.port];
	else value = D.portValue(D.effectiveObject(o), D.effectivePart(o, D.partOf(o, target.id)), target.port);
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
	return acceptExpression(D.bind(o, target, parsed.expr));
}

export function acceptParameter(result) {
	return commit(result);
}

export function acceptExpression(result) {
	const okd = commit(result);
	if (okd) emit('bind');
	return okd;
}

export function setPort(target, value, opts = {}) {
	const o = obj();
	const before = D.driversOf(o, target.scope, target.id, target.port);
	const r = D.setPortValue(o, target.scope, target.id, target.port, value, opts);
	const okd = commit(r, { partId: target.scope === 'part' ? target.id : null, paramId: opts.driverParamId || (before.length === 1 ? before[0].param : null) });
	if (okd && before.length) emit('driven');
	return okd;
}

export function chooseDriver(paramId) {
	const dc = S.driverChooser;
	if (!dc) return false;
	S.driverChooser = null;
	if (!paramId) {
		hooks.panels();
		return false;
	}
	return setPort(dc.target, dc.value, { driverParamId: paramId });
}

export function setParam(paramId, value) {
	const okd = commit(D.setParam(obj(), paramId, value), { paramId });
	if (okd) emit('param', { paramId });
	return okd;
}

export function unbind(tieId) {
	const okd = commit(D.unbind(obj(), tieId));
	if (okd) emit('unbind');
	return okd;
}

// ---------------------------------------------------------------------------
// Objects & World

export function newObject(name = 'Untitled object') {
	const o = D.emptyObject(name);
	S.doc.objects[o.id] = o;
	S.objectId = o.id;
	S.sel = { items: [], sub: null };
	S.scopeGroupId = null;
	S.held = {};
	hooks.panels();
	hooks.render();
	return o.id;
}

export function resetWorkspace(name = 'Untitled object') {
	S.doc = D.freshDocument();
	S.doc.objects[S.doc.activeObject].name = name;
	S.objectId = S.doc.activeObject;
	S.sel = { items: [], sub: null };
	S.scopeGroupId = null;
	S.held = {};
	S.history = { entries: [], cursor: 0 };
	S.savedCursor = 0;
	S.last = null;
	S.lastTransform = null;
	S.modalOp = null;
	S.driverChooser = null;
	S.draft = null;
	S.repeatHud = null;
	S.measures = [];
	S.measureDraft = null;
	S.inPlace = null;
	S.events.clear();
	S.workspace = 'studio';
	S.view.mode = '3d';
	S.tool = 'select';
	S.drawShape = 'rect';
	hooks.panels();
	hooks.render();
}

export function placeInWorld(objectId, pos = [0, 0, 0], yaw = 0) {
	const id = D.freshId('ent');
	S.doc.world = S.doc.world || [];
	commitDoc('Place in World', (doc) => doc.world.push({ id, objectId, pos, yaw }));
	return id;
}

export function worldDuplicate(entId, linked) {
	const e = S.doc.world.find((x) => x.id === entId);
	if (!e) return null;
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
		const b = D.objectBounds(doc.objects[e.objectId]);
		const dx = b.max[0] - b.min[0] + 0.16;
		const yaw = e.yaw || 0;
		const step = [Math.cos(yaw) * dx, 0, -Math.sin(yaw) * dx];
		let pos = M.v3.add(e.pos, step);
		while (doc.world.some((w) => Math.hypot(w.pos[0] - pos[0], w.pos[2] - pos[2]) < dx * 0.5)) pos = M.v3.add(pos, step);
		doc.world.push({ id, objectId, pos, yaw });
	});
	emit(linked ? 'world-linked' : 'world-duplicate');
	return id;
}

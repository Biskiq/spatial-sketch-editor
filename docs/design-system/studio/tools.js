// Object Studio specimen · Stage gestures for every tool.
//
// One gesture is one history entry. Live previews evaluate the same operation
// the release will commit; an invalid release is held on its part. Typing
// during a gesture sets the value exactly.

import * as D from './model.js';
import * as G from './geometry.js';
import * as M from './math.js';
import * as A from './actions.js';
import { S, obj, commit, toast, hooks, undo, redo, project, screenRay, snapLen, snapOn, frameBox, tweenCam, heldOn, emit } from './state.js';
import { V, requestRender, hitTest, FACE_PORT, faceFrame, flatFrame, axisDrag, onPlane, sheetWorld, currentItems } from './stage.js';

const marks = () => document.getElementById('marks');
const PX = 6;

export const TOOLS = [
	{ id: 'select', name: 'Select', key: 'V' },
	{ id: 'draw', name: 'Draw', key: 'D' },
	{ id: 'push', name: 'Push/Pull', key: 'P' },
	{ id: 'turn', name: 'Turn', key: 'T' },
	{ id: 'edges', name: 'Edges', key: 'E' },
	{ id: 'measure', name: 'Measure', key: 'M' },
];

export function setTool(id, opts = {}) {
	if (S.tool === id && !opts.force) return;
	endDraft();
	S.tool = id;
	S.inPlace = null;
	S.measureA = null;
	if (id === 'draw') S.draft = { kind: 'draw', sheet: null, pts: [], shape: opts.shape || S.drawShape };
	if (id === 'turn') {
		S.draft = { kind: 'turn', axis: null, pts: [] };
		toast('Turn · place the centre line on the mat.');
	}
	emit(`tool-${id}`);
	hooks.panels();
	requestRender();
}

export function endDraft() {
	S.draft = null;
	S.ghosts = null;
	S.preview = null;
	hideReadout();
	hooks.panels();
	requestRender();
}

// ---------------------------------------------------------------------------
// Readout and type-in

export function readout(x, y, html) {
	const el = document.getElementById('readout');
	el.hidden = false;
	el.innerHTML = html;
	el.style.left = `${x}px`;
	el.style.top = `${y}px`;
}
export function hideReadout() {
	const el = document.getElementById('readout');
	if (el) el.hidden = true;
}

let typed = null;
function openTypeIn(x, y, first, unit, apply) {
	const box = document.getElementById('type-in');
	const input = document.getElementById('type-input');
	box.hidden = false;
	box.style.left = `${x}px`;
	box.style.top = `${y}px`;
	document.getElementById('type-unit').textContent = unit;
	input.value = first;
	input.focus();
	typed = { apply, unit };
}
function closeTypeIn() {
	document.getElementById('type-in').hidden = true;
	typed = null;
	marks().focus();
}

// ---------------------------------------------------------------------------
// Pointer plumbing

let down = null;
let lastXY = [0, 0];

export function initTools() {
	S.toolOverlay = draftOverlay;
	const el = marks();
	el.addEventListener('pointerdown', onDown);
	el.addEventListener('pointermove', onMove);
	el.addEventListener('pointerup', onUp);
	el.addEventListener('pointercancel', () => {
		down = null;
		S.drag = null;
		S.preview = null;
		requestRender();
	});
	el.addEventListener('dblclick', onDbl);
	el.addEventListener('wheel', onWheel, { passive: false });
	el.addEventListener('contextmenu', (e) => e.preventDefault());
	window.addEventListener('keydown', onKey);
	window.addEventListener('keyup', (e) => {
		if (e.key === 'c' || e.key === 'C') {
			S.peek = false;
			requestRender();
			hooks.panels();
		}
	});
	const input = document.getElementById('type-input');
	input.addEventListener('keydown', (e) => {
		if (e.key === 'Enter' && typed) {
			const t = typed;
			const v = input.value;
			closeTypeIn();
			t.apply(v);
			e.preventDefault();
		} else if (e.key === 'Escape') {
			closeTypeIn();
			cancelDrag();
		}
		e.stopPropagation();
	});
}

const pos = (e) => {
	const r = marks().getBoundingClientRect();
	return [e.clientX - r.left, e.clientY - r.top];
};

function onWheel(e) {
	e.preventDefault();
	const k = Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
	S.cam.dist = M.clamp(S.cam.dist * k, 0.15, 30);
	requestRender();
}

function onDown(e) {
	marks().focus();
	const [x, y] = pos(e);
	marks().setPointerCapture(e.pointerId);
	down = { x, y, button: e.button, shift: e.shiftKey, alt: e.altKey, moved: false, t: performance.now() };
	if (e.button === 2 || e.button === 1) {
		down.cam = e.shiftKey || e.button === 1 ? 'pan' : 'orbit';
		return;
	}
	if (S.workspace === 'world') return worldDown(x, y, e);
	const handler = DOWN[S.tool];
	if (handler) handler(x, y, e);
}

function onMove(e) {
	const [x, y] = pos(e);
	S.cursorXY = [x, y];
	const dx = x - lastXY[0];
	const dy = y - lastXY[1];
	lastXY = [x, y];
	if (down && !down.moved && Math.hypot(x - down.x, y - down.y) > PX) down.moved = true;
	if (down?.cam) {
		cameraDrag(down.cam, dx, dy);
		return;
	}
	if (S.drag) {
		if (down && !down.moved) return;
		S.drag.move(x, y, e);
		requestRender();
		return;
	}
	if (down && down.moved && !down.cam && down.orbitable) {
		down.cam = down.shift ? 'pan' : 'orbit';
		cameraDrag(down.cam, dx, dy);
		return;
	}
	hover(x, y, e);
}

function onUp(e) {
	const [x, y] = pos(e);
	const d = down;
	down = null;
	if (d?.cam) return;
	if (S.drag) {
		const drag = S.drag;
		if (!d || !d.moved) {
			S.drag = null;
			S.preview = null;
			if (drag.click) drag.click(x, y, e);
			requestRender();
			return;
		}
		S.drag = null;
		drag.end(x, y, e);
		S.preview = null;
		hideReadout();
		requestRender();
		return;
	}
	if (d && !d.moved && d.click) d.click(x, y, e);
	else if (d && !d.moved && UPCLICK[S.tool]) UPCLICK[S.tool](x, y, e, d);
}

function cancelDrag() {
	S.drag = null;
	S.preview = null;
	hideReadout();
	requestRender();
}

function cameraDrag(kind, dx, dy) {
	if (kind === 'orbit') {
		S.cam.yaw -= dx * 0.006;
		S.cam.pitch = M.clamp(S.cam.pitch + dy * 0.005, -0.2, 1.45);
		S.cam.ortho = false;
	} else {
		const right = [Math.cos(S.cam.yaw), 0, -Math.sin(S.cam.yaw)];
		const up = [0, 1, 0];
		const k = V.mpp;
		S.cam.target = M.v3.add(S.cam.target, M.v3.add(M.v3.scale(right, -dx * k), M.v3.scale(up, dy * k)));
	}
	requestRender();
}

function hover(x, y) {
	const h = hitTest(x, y);
	const prev = S.hover?.item?.key + (S.hover?.face || '');
	S.hover = h ? { item: h.item, face: h.face, hit: h.hit } : null;
	const cur = S.hover?.item?.key + (S.hover?.face || '');
	const el = marks();
	let cursor = 'default';
	if (S.tool === 'select') {
		if (S.faceArrow && nearArrow(x, y)) cursor = 'grab';
		else if (S.inPlace && anchorAt(x, y)) cursor = 'grab';
		else if (h) cursor = 'pointer';
	} else if (S.tool === 'draw' || S.tool === 'turn' || S.tool === 'measure') cursor = 'crosshair';
	else if (S.tool === 'push' || S.tool === 'edges') cursor = h ? 'ns' : 'default';
	el.dataset.cursor = cursor;
	if (S.draft) draftHover(x, y);
	if (prev !== cur || S.tool === 'select' || S.inPlace) requestRender();
}

function startRepeatHandleDrag(hd) {
	S.drag = {
		move(mx, my, ev) {
			const r = D.repeatOf(obj(), hd.repeatId);
			if (!r) return;
			const e = D.effectiveRepeat(obj(), r);
			const t = Math.abs(axisDrag(hd.origin, hd.dir, mx, my));
			const patch = e.mode === 'fit' ? { length: Math.max(0.002, snapLen(t, ev)) } : { spacing: Math.max(0.002, snapLen(t / Math.max(1, e.count - 1), ev)) };
			A.repeatUpdate(hd.repeatId, patch);
			readout(mx, my, e.mode === 'fit' ? `<em>Fit</em> <b>${D.fmtLen(patch.length)}</b>` : `<em>Every</em> <b>${D.fmtLen(patch.spacing)}</b> <em>· snapping sets a value, never a tie</em>`);
		},
		end() {
			hideReadout();
		},
		click() {},
	};
}

function nearArrow(x, y) {
	const a = S.faceArrow;
	if (!a) return false;
	return G.pointSegmentDistance([x, y], a.from, a.tip) < 12;
}

// ---------------------------------------------------------------------------
// Select: click to select, drag to move (Alt-drag copies), face arrows size.

const DOWN = {
	select(x, y, e) {
		if (S.inPlace) {
			const a = anchorAt(x, y);
			if (a) return startAnchorDrag(a, x, y);
		}
		if (S.faceArrow && nearArrow(x, y)) return startSizeDrag(S.faceArrow, e);
		if (S.repeatHandle && Math.hypot(x - S.repeatHandle.at[0], y - S.repeatHandle.at[1]) < 14) return startRepeatHandleDrag(S.repeatHandle);
		const h = hitTest(x, y);
		if (!h) {
			down.orbitable = true;
			down.click = () => {
				if (S.repeatHud) A.repeatClose();
				S.inPlace = null;
				A.select(null);
			};
			return;
		}
		const pid = h.item.partId;
		if (S.sel?.partId !== pid || h.item.member) {
			down.click = () => {
				S.inPlace = S.inPlace?.partId === pid ? S.inPlace : null;
				A.select(pid, h.item.member ? { repeatId: h.item.repeatId, member: h.item.member } : {});
			};
		}
		startMoveDrag(h, x, y, e);
	},
	draw(x, y, e) {
		drawDown(x, y, e);
	},
	push(x, y, e) {
		const h = hitTest(x, y);
		if (!h) {
			down.orbitable = true;
			return;
		}
		startPushDrag(h, e);
	},
	turn(x, y, e) {
		turnDown(x, y, e);
	},
	edges(x, y, e) {
		const h = hitTest(x, y);
		if (!h) {
			down.orbitable = true;
			return;
		}
		if (h.item.part.op.kind === 'turn') {
			S.inPlace = { partId: h.item.partId };
			const a = anchorAt(x, y);
			if (a) down.click = () => A.toggleSmooth(a.partId, a.loop, a.key);
			requestRender();
			return;
		}
		if (h.item.part.op.kind !== 'push') {
			toast('Edges round the rims of a pushed part.');
			return;
		}
		startEdgeDrag(h, e);
	},
	measure(x, y) {
		const p = measurePoint(x, y);
		if (!p) {
			down.orbitable = true;
			return;
		}
		down.click = () => {
			if (!S.measureA) {
				S.measureA = p;
				toast('Measure · click the second point.');
			} else {
				S.measures.push({ a: S.measureA, b: p });
				S.measureA = null;
				emit('measure');
			}
			requestRender();
		};
	},
};
const UPCLICK = {};

function startMoveDrag(h, x, y, e) {
	const o = obj();
	const part = D.partOf(o, h.item.partId);
	if (h.item.member) return;
	const plane = [0, part.pos[1], 0];
	const start = onPlane(x, y, plane, [0, 1, 0]) || [0, 0, 0];
	const alt = e.altKey;
	let r = null;
	S.drag = {
		move(mx, my, ev) {
			const p = onPlane(mx, my, plane, [0, 1, 0]);
			if (!p) return;
			let d = M.v3.sub(p, start);
			d = [snapLen(d[0], ev), 0, snapLen(d[2], ev)];
			const guide = alignSnap(part, d, ev);
			if (guide) d = guide.d;
			S.guide = guide;
			r = alt ? D.duplicatePart(o, part.id, d) : D.setPose(o, part.id, M.v3.add(part.pos, d), part.rot);
			S.preview = r.ok ? { obj: r.obj } : null;
			readout(mx, my, `<em>${alt ? 'Copy' : 'Move'}</em> <b>${D.fmtLen(d[0])}, ${D.fmtLen(d[2])}</b>${guide ? ' <em>· aligned</em>' : ''}`);
		},
		end() {
			S.guide = null;
			if (!r) return;
			if (alt && r.ok) {
				if (commit(r)) {
					A.select(r.partId);
					emit('duplicate');
				}
			} else commit(r, { label: 'Move part' });
		},
	};
}

/** Align the moving part's bounds with another part's edges (value only). */
function alignSnap(part, d, ev) {
	if (!snapOn(ev)) return null;
	const items = D.evaluate(obj()).items;
	const me = items.find((i) => i.key === part.id);
	const mb = me && D.itemBounds(me);
	if (!mb) return null;
	const tol = V.mpp * 8;
	let best = null;
	for (const it of items) {
		if (it.partId === part.id) continue;
		const b = D.itemBounds(it);
		if (!b) continue;
		for (const k of [0, 2]) {
			for (const mine of [mb.min[k], mb.max[k]]) {
				for (const theirs of [b.min[k], b.max[k]]) {
					const gap = theirs - (mine + d[k]);
					if (Math.abs(gap) < tol && (!best || Math.abs(gap) < Math.abs(best.gap))) best = { k, gap, at: theirs };
				}
			}
		}
	}
	if (!best) return null;
	const nd = [...d];
	nd[best.k] += best.gap;
	return { d: nd, axis: best.k, at: best.at };
}

/** Face arrow: Stretch (side), Push (cap) or Scale (Shift). Driven when tied. */
function startSizeDrag(arrowInfo, e) {
	const o = obj();
	const it = arrowInfo.item;
	const part = D.partOf(o, it.partId);
	const eff = D.effectivePart(o, part);
	const [port, side] = FACE_PORT[arrowInfo.face];
	const fr = arrowInfo.frame;
	const scale = e.shiftKey;
	const startV = D.portValue(eff, port);
	const k = arrowInfo.face === 'curved' ? 2 : 1;
	const drivers = D.driversOf(o, 'part', part.id, port);
	if (scale) {
		const tied = ['width', 'depth', 'height'].filter((p) => D.bindingFor(o, 'part', part.id, p));
		if (tied.length && !(S.driveChoice && S.driveChoice.partId === part.id)) {
			S.chooser = { partId: part.id, ports: tied };
			hooks.panels();
			return;
		}
	}
	const words = scale ? 'Scale' : port === 'height' && part.op.kind === 'push' ? 'Push' : part.op.kind === 'none' && port === 'height' ? 'Push' : 'Stretch';
	let r = null;
	let value = startV;
	const t0 = axisDrag(fr.p, fr.n, down.x, down.y);
	const apply = (v, ev) => {
		value = v;
		if (scale) {
			const s = Math.max(0.05, v / startV);
			const choice = S.driveChoice?.partId === part.id ? S.driveChoice.port : null;
			if (choice) {
				const cv = D.portValue(eff, choice) * s;
				r = D.setPortValue(o, 'part', part.id, choice, cv);
				return `<em>Scale drives</em> <b>${D.portWords(choice)} ${D.fmtLen(cv)}</b>`;
			}
			r = D.changePart(o, D.scalePart(part, s), `Scale ×${s.toFixed(2)}`);
			return `<em>Scale</em> <b>×${s.toFixed(2)}</b>`;
		}
		if (drivers.length === 1) {
			r = D.setPortValue(o, 'part', part.id, port, v);
			const param = o.params.find((p) => p.id === drivers[0].param);
			const deps = D.dependantsOf(o, param.id).length;
			S.preview = r.ok ? { obj: r.obj, dependants: D.dependantsOf(o, param.id) } : null;
			return `<em>${D.portWords(port)}</em> <b>${D.fmtLen(v)}</b> <span class="drive">drives ${param.name} → ${D.fmtLen(r.ok ? D.paramValues(r.obj)[param.id] : NaN)} · ${deps} part${deps === 1 ? '' : 's'}</span>`;
		}
		if (port === 'height' && part.op.kind !== 'turn') r = D.push(o, part.id, Math.max(0.001, v));
		else r = D.changePart(o, D.applyPort(part, port, Math.max(0.002, v), side), `${words} ${D.portWords(port)} ${D.fmtLen(v)}`);
		return `<em>${words} · ${D.portWords(port)}</em> <b>${D.fmtLen(v)}</b>`;
	};
	S.drag = {
		move(x, y, ev) {
			const t = axisDrag(fr.p, fr.n, x, y) - t0;
			const v = snapLen(startV + t * k, ev);
			const html = apply(v, ev);
			if (!S.preview?.dependants) S.preview = r?.ok ? { obj: r.obj } : r?.held ? { obj: { ...o, parts: o.parts.map((p) => (p.id === part.id ? r.part : p)) } } : null;
			readout(x, y, html + (r && !r.ok ? ` <em style="color:#ffcf8a">· ${r.held ? `will be held: ${D.issueWords(r.issues[0])}` : 'refused'}</em>` : ''));
			S.typeTarget = (text) => {
				const tv = D.parseLen(text, D.unitOf(startV));
				if (tv === null) return;
				apply(tv);
				finish();
			};
		},
		end() {
			finish();
		},
	};
	const finish = () => {
		S.typeTarget = null;
		if (!r) return;
		const okd = commit(r, { partId: part.id, label: r.label });
		if (okd && drivers.length) emit('driven');
		if (okd) emit(scale ? 'scale' : words === 'Push' ? 'push-cap' : 'stretch');
		S.driveChoice = null;
		S.preview = null;
	};
}

// ---------------------------------------------------------------------------
// In-place anchors (double-click a part); the Drawing View edits the same source.

export function anchorAt(x, y) {
	if (!S.inPlace || !S.inPlace.model) return null;
	const part = A.working(S.inPlace.partId);
	let best = null;
	for (const l of part.drawing.loops) {
		for (const a of l.anchors) {
			const p = project(V, sheetWorld(S.inPlace.model, part, a.u, a.v, S.inPlace.w));
			if (!p) continue;
			const d = Math.hypot(p[0] - x, p[1] - y);
			if (d < 9 && (!best || d < best.d)) best = { d, partId: part.id, loop: l.key, key: a.key, a };
		}
	}
	if (S.inPlace.hot?.key !== best?.key) {
		S.inPlace.hot = best ? { key: best.key, loop: best.loop } : null;
		requestRender();
	}
	return best;
}

function sheetPlane(model, part, w) {
	const p0 = M.transformPoint(model, part.drawing.up ? [0, 0, w] : [0, w, 0]).slice(0, 3);
	const n = M.v3.norm(M.transformDir(model, part.drawing.up ? [0, 0, 1] : [0, 1, 0]));
	return { p0, n };
}
function toSheet(model, part, p) {
	const l = M.transformPoint(M.invert(model), p);
	return part.drawing.up ? [l[0], l[1]] : [l[0], l[2]];
}

function startAnchorDrag(a, x, y) {
	const model = S.inPlace.model;
	const base = A.working(a.partId);
	const pl = sheetPlane(model, base, S.inPlace.w);
	const o = obj();
	let uv = [a.a.u, a.a.v];
	S.drag = {
		move(mx, my, ev) {
			const p = onPlane(mx, my, pl.p0, pl.n);
			if (!p) return;
			uv = toSheet(model, base, p).map((c) => snapLen(c, ev, 0.001));
			const d = structuredClone(base.drawing);
			const t = d.loops.find((l) => l.key === a.loop).anchors.find((q) => q.key === a.key);
			t.u = uv[0];
			t.v = uv[1];
			const r = D.setDrawing(o, a.partId, d);
			S.preview = r.ok ? { obj: r.obj } : null;
			readout(mx, my, `<em>Anchor ${a.key}</em> <b>${D.fmtLen(uv[0])}, ${D.fmtLen(uv[1])}</b>${r.ok ? '' : ` <em style="color:#ffcf8a">· ${r.held ? `held: ${D.issueWords(r.issues[0])}` : r.message}</em>`}`);
		},
		end() {
			A.moveAnchor(a.partId, a.loop, a.key, uv[0], uv[1]);
		},
	};
}

function onDbl(e) {
	const [x, y] = pos(e);
	if (S.workspace === 'world') {
		const h = hitTest(x, y);
		if (h?.item.entId) openInStudio(h.item.entId);
		return;
	}
	if (S.tool === 'turn' && S.draft?.pts.length >= 2) return finishTurn();
	if (S.tool === 'draw' && S.draft?.shape === 'outline' && S.draft.pts.length >= 3) return finishOutline();
	if (S.tool !== 'select') return;
	if (S.inPlace) {
		const a = anchorAt(x, y);
		if (a) {
			A.toggleSmooth(a.partId, a.loop, a.key);
			return;
		}
		const seg = segmentAt(x, y);
		if (seg) {
			A.insertAnchor(seg.partId, seg.loop, seg.after, seg.uv[0], seg.uv[1]);
			return;
		}
	}
	const h = hitTest(x, y);
	if (h && !h.item.member) {
		A.select(h.item.partId);
		S.inPlace = { partId: h.item.partId };
		emit('in-place');
		toast('Editing the drawing in place · drag anchors, double-click an edge to add one, double-click an anchor to smooth it. Esc to finish.');
		requestRender();
	}
}

function segmentAt(x, y) {
	if (!S.inPlace?.model) return null;
	const part = A.working(S.inPlace.partId);
	for (const l of part.drawing.loops) {
		const n = l.anchors.length;
		for (let i = 0; i < (l.closed ? n : n - 1); i += 1) {
			const a = l.anchors[i];
			const b = l.anchors[(i + 1) % n];
			const pa = project(V, sheetWorld(S.inPlace.model, part, a.u, a.v, S.inPlace.w));
			const pb = project(V, sheetWorld(S.inPlace.model, part, b.u, b.v, S.inPlace.w));
			if (pa && pb && G.pointSegmentDistance([x, y], pa, pb) < 7) {
				const pl = sheetPlane(S.inPlace.model, part, S.inPlace.w);
				const p = onPlane(x, y, pl.p0, pl.n);
				return { partId: part.id, loop: l.key, after: a.key, uv: toSheet(S.inPlace.model, part, p) };
			}
		}
	}
	return null;
}

// ---------------------------------------------------------------------------
// Draw: the sheet locks on the first click for the whole drawing session.

export function inferSheet(x, y) {
	const h = hitTest(x, y);
	if (!h) return { pos: [0, 0, 0], rot: [0, 0, 0], host: null, where: 'the mat' };
	const part = h.item.part;
	if (h.item.member) return { refused: 'Draw on the repeated part itself, not one of its members.' };
	if (h.face === 'top' && part.op.kind === 'push' && !part.drawing.up) {
		const p = M.transformPoint(h.item.model, [0, part.op.extent, 0]).slice(0, 3);
		return { pos: p, rot: [...part.rot], host: { partId: part.id, face: 'top' }, where: `the top of ${part.name}`, finish: part.finish };
	}
	if (h.face === 'curved' || h.face === 'edge') return { refused: 'Drawing on curved faces needs projection · a future study, not simulated.' };
	const n = h.hit.normal;
	if (Math.abs(n[1]) > 0.9) return { pos: [...h.hit.point], rot: [0, 0, 0], host: null, where: `a level face of ${part.name}` };
	if (Math.abs(n[1]) < 0.02) {
		// Upright face: local y along the face normal (part rotation carries the sheet).
		const a = -Math.asin(M.clamp(n[0], -1, 1));
		const c = Math.atan2(n[2], n[1]);
		return { pos: h.hit.point.map((v) => Math.round(v * 1000) / 1000), rot: [c, 0, a], host: { partId: part.id, face: 'side' }, where: `the side of ${part.name}`, finish: part.finish };
	}
	return { refused: 'Leaning faces take a sheet through a part rotation · needs a production extension for face-attached sheets.' };
}

function sheetModel(sh) {
	const off = S.draft?.offset || 0;
	const m = M.compose(sh.pos, sh.rot);
	return off ? M.multiply(m, M.compose([0, off, 0], [0, 0, 0])) : m;
}

function sheetUV(x, y, sh) {
	const m = sheetModel(sh);
	const p0 = M.transformPoint(m, [0, 0, 0]).slice(0, 3);
	const n = M.v3.norm(M.transformDir(m, [0, 1, 0]));
	const p = onPlane(x, y, p0, n);
	if (!p) return null;
	const l = M.transformPoint(M.invert(m), p);
	return [l[0] - (S.draft.origin?.[0] || 0), l[2] - (S.draft.origin?.[1] || 0)];
}

const fakePart = { drawing: { up: false } };
export function sheetToWorld(u, v) {
	const d = S.draft;
	return sheetWorld(sheetModel(d.sheet), fakePart, u + (d.origin?.[0] || 0), v + (d.origin?.[1] || 0));
}

function snapUV(uv, ev) {
	const d = S.draft;
	let [u, v] = uv.map((c) => snapLen(c, ev));
	d.snapNote = null;
	if (!snapOn(ev)) return [u, v];
	const tol = V.mpp * 9;
	const targets = [];
	for (const p of d.pts) targets.push(p);
	if (d.sheet.host) {
		const host = D.partOf(obj(), d.sheet.host.partId);
		if (host && d.sheet.host.face === 'top') for (const a of host.drawing.loops[0].anchors) targets.push([a.u - (d.origin?.[0] || 0), a.v - (d.origin?.[1] || 0)]);
	}
	targets.push([-(d.origin?.[0] || 0), -(d.origin?.[1] || 0)]);
	for (const t of targets) {
		if (Math.hypot(uv[0] - t[0], uv[1] - t[1]) < tol) {
			d.snapNote = 'on anchor';
			return [t[0], t[1]];
		}
	}
	const last = d.pts[d.pts.length - 1];
	if (last) {
		if (Math.abs(uv[0] - last[0]) < tol) (u = last[0]), (d.snapNote = 'aligned');
		if (Math.abs(uv[1] - last[1]) < tol) (v = last[1]), (d.snapNote = 'aligned');
	}
	return [u, v];
}

function drawDown(x, y, e) {
	const d = S.draft;
	if (!d.sheet) {
		const sh = inferSheet(x, y);
		if (sh.refused) {
			toast(sh.refused, 'refused');
			emit('sheet-refused');
			return;
		}
		d.sheet = sh;
		emit('sheet-locked', { host: !!sh.host });
		hooks.panels();
	}
	if (d.reZero) {
		const uv = sheetUV(x, y, d.sheet);
		d.origin = [(d.origin?.[0] || 0) + snapLen(uv[0], e), (d.origin?.[1] || 0) + snapLen(uv[1], e)];
		d.reZero = false;
		toast('Origin moved · new strokes measure from here. Existing drawings are unchanged.');
		hooks.panels();
		requestRender();
		return;
	}
	const uv0 = sheetUV(x, y, d.sheet);
	if (!uv0) return;
	const uv = snapUV(uv0, e);
	if (d.shape === 'outline') {
		if (d.pts.length >= 3) {
			const f = project(V, sheetToWorld(...d.pts[0]));
			if (f && Math.hypot(f[0] - x, f[1] - y) < 10) return finishOutline();
		}
		d.pts.push(uv);
		requestRender();
		return;
	}
	if (!d.pts.length) {
		d.pts = [uv];
		down.click = () => {};
		S.drag = {
			move(mx, my, ev) {
				d.cursor = snapUV(sheetUV(mx, my, d.sheet) || d.cursor, ev);
				drawReadout(mx, my);
			},
			end() {
				finishShape();
			},
			click() {},
		};
		return;
	}
	d.cursor = uv;
	finishShape();
}

function drawReadout(x, y) {
	const d = S.draft;
	if (!d.pts.length || !d.cursor) return;
	const [a, c] = [d.pts[0], d.cursor];
	let html;
	if (d.shape === 'rect') html = `<em>Rectangle</em> <b>${D.fmtLen(Math.abs(c[0] - a[0]))} × ${D.fmtLen(Math.abs(c[1] - a[1]))}</b>`;
	else if (d.shape === 'circle') html = `<em>Circle</em> <b>Ø ${D.fmtLen(2 * Math.hypot(c[0] - a[0], c[1] - a[1]))}</b>`;
	else html = `<em>Edge</em> <b>${D.fmtLen(Math.hypot(c[0] - a[0], c[1] - a[1]))}</b>`;
	readout(x, y, html + (d.snapNote ? ` <em>· ${d.snapNote}</em>` : ''));
	S.typeTarget = (text) => {
		const nums = text.split(/[x×,\s]+/).filter(Boolean).map((t) => D.parseLen(t, 'mm'));
		if (nums.some((n) => n === null) || !nums.length) return;
		// Typed sizes follow the direction the pointer has already shown.
		const su = Math.sign((d.cursor?.[0] ?? a[0] + 1) - a[0]) || 1;
		const sv = Math.sign((d.cursor?.[1] ?? a[1] + 1) - a[1]) || 1;
		if (d.shape === 'rect') d.cursor = [a[0] + su * nums[0], a[1] + sv * (nums[1] ?? nums[0])];
		else if (d.shape === 'circle') d.cursor = [a[0] + nums[0] / 2, a[1]];
		finishShape();
	};
}

function draftHover(x, y) {
	const d = S.draft;
	if (d.kind === 'draw') {
		if (!d.sheet) {
			const sh = inferSheet(x, y);
			d.hoverSheet = sh.refused ? null : sh;
			d.hoverRefused = sh.refused || null;
			return;
		}
		const uv = sheetUV(x, y, d.sheet);
		if (uv) d.cursor = snapUV(uv, null);
		if (d.pts.length) drawReadout(x, y);
		else hideReadout();
	} else if (d.kind === 'turn') turnHover(x, y);
}

function finishShape() {
	const d = S.draft;
	S.drag = null;
	S.typeTarget = null;
	const [a, c] = [d.pts[0], d.cursor];
	d.pts = [];
	hideReadout();
	if (!a || !c) return;
	const o = d.origin || [0, 0];
	const sheet = { pos: M.transformPoint(sheetModel(d.sheet), [0, 0, 0]).slice(0, 3), rot: d.sheet.rot, host: d.sheet.host, finish: d.sheet.finish };
	if (d.shape === 'rect') {
		if (Math.abs(c[0] - a[0]) < 0.002 || Math.abs(c[1] - a[1]) < 0.002) return toast('Drag or click a second corner to draw a rectangle.');
		A.drawShape(sheet, { kind: 'rect', u0: a[0] + o[0], v0: a[1] + o[1], u1: c[0] + o[0], v1: c[1] + o[1] }, 'Rectangle');
	} else if (d.shape === 'circle') {
		const r = Math.hypot(c[0] - a[0], c[1] - a[1]);
		if (r < 0.002) return toast('Drag or click to set the radius.');
		A.drawShape(sheet, { kind: 'circle', cu: a[0] + o[0], cv: a[1] + o[1], r }, 'Circle');
	}
	requestRender();
}

function finishOutline() {
	const d = S.draft;
	if (d.pts.length < 3) return;
	const o = d.origin || [0, 0];
	const sheet = { pos: M.transformPoint(sheetModel(d.sheet), [0, 0, 0]).slice(0, 3), rot: d.sheet.rot, host: d.sheet.host, finish: d.sheet.finish };
	A.drawShape(sheet, { kind: 'outline', pts: d.pts.map((p) => [p[0] + o[0], p[1] + o[1]]) }, 'Outline');
	d.pts = [];
	requestRender();
}

// ---------------------------------------------------------------------------
// Push/Pull: regions and caps. Join, Recess, Cut through or New part.

function startPushDrag(h, e) {
	const o = obj();
	const it = h.item;
	const part = D.partOf(o, it.partId);
	if (it.member) return toast('Push the repeated part itself; members follow.');
	if (part.op.kind === 'turn') return toast('A turned part changes through its silhouette: double-click it, or open its drawing.');
	if (part.op.kind === 'push' && h.face !== 'top' && h.face !== 'bottom') {
		if (FACE_PORT[h.face]) return startSizeDrag({ item: it, face: h.face, frame: faceFrame(it, h.face) }, e);
		return;
	}
	const fr = part.op.kind === 'none' ? flatFrame(it) : faceFrame(it, 'top');
	const t0 = axisDrag(fr.p, fr.n, down.x, down.y);
	const start = part.op.kind === 'push' ? part.op.extent : 0;
	const hosted = part.op.kind === 'none' && A.regionInside(part.id);
	const host = hosted ? D.partOf(o, part.host.partId) : null;
	let amount = start;
	let r = null;
	const evalAt = (a) => {
		amount = a;
		if (part.op.kind === 'push') {
			r = D.tiesOn(o, part.id, ['height']).length ? D.setPortValue(o, 'part', part.id, 'height', Math.max(0.001, a)) : D.push(o, part.id, Math.max(0.001, a));
			return `<em>Push</em> <b>${D.fmtLen(Math.max(0.001, a))}</b>`;
		}
		if (!hosted) {
			r = D.push(o, part.id, Math.max(0.001, Math.abs(a)));
			return `<em>Push</em> <b>${D.fmtLen(Math.abs(a))}</b>`;
		}
		const through = -a >= host.op.extent - 1e-6;
		const reading = a >= 0 ? 'boss' : through ? 'through' : 'recess';
		r = D.regionToFeature(o, part.id, host.id, reading, Math.abs(a));
		return reading === 'boss' ? `<em>Join</em> <b>${D.fmtLen(a)}</b> <em>· drag inward to recess</em>` : reading === 'through' ? `<em>Cut through</em> <b>${host.name}</b> <em>· stays through if it thickens</em>` : `<em>Recess</em> <b>${D.fmtLen(-a)}</b>`;
	};
	S.drag = {
		move(x, y, ev) {
			let a = start + axisDrag(fr.p, fr.n, x, y) - t0;
			a = snapLen(a, ev, 0.001);
			if (hosted && a < 0 && Math.abs(-a - host.op.extent) < V.mpp * 10) a = -host.op.extent;
			if (hosted && a < -host.op.extent) a = -host.op.extent;
			const html = evalAt(a);
			S.preview = r?.ok ? { obj: r.obj } : null;
			readout(x, y, html + (r && !r.ok && r.held ? ` <em style="color:#ffcf8a">· will be held: ${D.issueWords(r.issues[0])}</em>` : ''));
			S.typeTarget = (text) => {
				const v = D.parseLen(text.replace(/^-/, ''), 'mm');
				if (v === null) return;
				const neg = text.trim().startsWith('-') || a < 0;
				S.drag = null;
				S.preview = null;
				hideReadout();
				A.pushPull(part.id, neg && hosted ? -v : v);
			};
		},
		end() {
			S.typeTarget = null;
			if (Math.abs(amount - start) < 1e-6) return;
			A.pushPull(part.id, amount);
		},
	};
}

// ---------------------------------------------------------------------------
// Edges: drag down from a rim to round it; chips switch Round / Chamfer.

function startEdgeDrag(h, e) {
	const o = obj();
	const part = A.working(h.item.partId);
	const top = h.face === 'top' || (h.face !== 'bottom' && h.hit.localPoint[1] > part.op.extent / 2);
	const fr = faceFrame(h.item, top ? 'top' : 'bottom');
	const t0 = axisDrag(fr.p, fr.n, down.x, down.y);
	const which = top ? 'top' : 'bottom';
	const start = part.op.edge[which] || 0;
	let rv = start;
	let r = null;
	S.drag = {
		move(x, y, ev) {
			rv = Math.max(0, snapLen(start - (axisDrag(fr.p, fr.n, x, y) - t0), ev, 0.001));
			r = D.setEdge({ ...o, parts: o.parts.map((p) => (p.id === part.id ? part : p)) }, part.id, { [which]: rv }, '');
			S.preview = r.ok ? { obj: r.obj } : null;
			readout(x, y, `<em>${part.op.edge.kind === 'chamfer' ? 'Chamfer' : 'Round'} ${which} edge</em> <b>${D.fmtLen(rv)}</b>${r.ok ? '' : ` <em style="color:#ffcf8a">· too large, will be held</em>`}`);
			S.typeTarget = (text) => {
				const v = D.parseLen(text, 'mm');
				if (v === null) return;
				rv = v;
				S.drag = null;
				S.preview = null;
				hideReadout();
				finish();
			};
		},
		end() {
			finish();
		},
	};
	const finish = () => {
		S.typeTarget = null;
		const tk = `edge${Date.now()}`;
		const chips = (kind) => ({
			label: 'Edges',
			chips: ['round', 'chamfer'].map((k) => ({ label: k === 'round' ? 'Round' : 'Chamfer', on: k === kind, run: () => A.adjustLast(tk, () => A.setEdge(part.id, { [which]: rv, kind: k }, { session: tk, replaceLast: tk, last: chips(k) })) })),
		});
		if (A.setEdge(part.id, { [which]: rv }, { session: tk, last: chips(part.op.edge.kind) })) emit('edge');
	};
}

// ---------------------------------------------------------------------------
// Turn: centre line first, then an open silhouette; closure is visible.

function turnPlane(d) {
	const n = [Math.sin(d.yaw), 0, Math.cos(d.yaw)];
	const u = [Math.cos(d.yaw), 0, -Math.sin(d.yaw)];
	return { n, u };
}
function turnUV(x, y, d, ev) {
	const { n, u } = turnPlane(d);
	const p = onPlane(x, y, d.axis, n);
	if (!p) return null;
	const rel = M.v3.sub(p, d.axis);
	let uv = [M.v3.dot(rel, u), rel[1]];
	uv = [snapLen(uv[0], ev, 0.001), Math.max(0, snapLen(uv[1], ev, 0.001))];
	d.onAxis = false;
	if (snapOn(ev) && Math.abs(uv[0]) < V.mpp * 10) {
		uv[0] = 0;
		d.onAxis = true;
	}
	return uv;
}

function turnDown(x, y, e) {
	const d = S.draft;
	if (!d.axis) {
		let p = onPlane(x, y, [0, 0, 0], [0, 1, 0]);
		if (!p) return;
		p = [snapLen(p[0], e), 0, snapLen(p[2], e)];
		const targets = [[0, 0, 0], ...D.evaluate(obj()).items.filter((i) => !i.member && i.mesh).map((i) => {
			const b = D.itemBounds(i);
			return [(b.min[0] + b.max[0]) / 2, 0, (b.min[2] + b.max[2]) / 2];
		})];
		for (const t of targets) {
			const s = project(V, t);
			if (s && Math.hypot(s[0] - x, s[1] - y) < 14) p = t;
		}
		return placeTurnAxis(p);
	}
	const uv = turnUV(x, y, d, e);
	if (!uv) return;
	const last = d.pts[d.pts.length - 1];
	if (last && Math.hypot(last[0] - uv[0], last[1] - uv[1]) < V.mpp * 6) return finishTurn();
	d.pending = uv;
	down.click = () => addTurnPoint(uv, false);
	S.drag = {
		move() {},
		end() {
			addTurnPoint(uv, true);
		},
		click() {
			addTurnPoint(uv, false);
		},
	};
}

/** Place the Turn centre line (the first act of a Turn session). */
export function placeTurnAxis(p, yaw = S.cam.yaw) {
	const d = S.draft;
	if (!d || d.kind !== 'turn') return;
	d.axis = p;
	d.yaw = yaw;
	emit('turn-axis');
	toast('Draw the silhouette from the base upward · click for a corner, drag for a curve, Enter or double-click to finish.');
	if (S.viewport.w > 900 && S.view.mode === '3d') hooks.setViewMode?.('split');
	hooks.panels();
	requestRender();
}

export function addTurnPoint(uv, smooth) {
	const d = S.draft;
	if (!d || d.kind !== 'turn') return;
	d.pts.push([uv[0], uv[1], smooth]);
	d.pending = null;
	emit('turn-point', { n: d.pts.length });
	updateTurnGhost();
	hooks.panels();
	requestRender();
}

function turnHover(x, y) {
	const d = S.draft;
	if (!d.axis) {
		d.cursor3 = onPlane(x, y, [0, 0, 0], [0, 1, 0]);
		requestRender();
		return;
	}
	d.cursor = turnUV(x, y, d, null);
	updateTurnGhost();
	if (d.cursor) readout(x, y, `<em>${d.onAxis ? 'On the centre line' : d.cursor[0] < 0 ? 'Across the centre line' : 'Radius'}</em> <b>${D.fmtLen(Math.abs(d.cursor[0]))}</b> <em>· height</em> <b>${D.fmtLen(d.cursor[1])}</b>`);
	requestRender();
}

function updateTurnGhost() {
	const d = S.draft;
	const pts = [...d.pts];
	if (d.cursor) pts.push([d.cursor[0], d.cursor[1], false]);
	S.ghosts = null;
	if (pts.length < 2 || pts.some((p) => p[0] < 0)) return;
	const anchors = pts.map((p, i) => D.A(i + 1, p[0], p[1], p[2]));
	const t = G.turnMeridian(anchors, { mode: 'solid' });
	if (t.issues.length || G.validateMeridian(t.meridian).filter((i) => i.code !== 'clockwise').length) return;
	const mesh = G.turnedMesh(t.meridian);
	const f = D.finishById('clay');
	S.ghosts = [{ mesh, model: M.compose(d.axis, [0, d.yaw, 0]), color: f.color, rough: f.rough, metal: 0 }];
}

export function finishTurn() {
	const d = S.draft;
	if (!d || d.pts.length < 2) return toast('A silhouette needs at least two points.');
	const id = A.turnSilhouette(d.axis, d.pts, 'Turned part', 'solid', 'clay', d.yaw);
	if (!id) return requestRender();
	S.draft = null;
	S.ghosts = null;
	hideReadout();
	setTool('select', { force: true });
	A.select(id);
}

// ---------------------------------------------------------------------------
// Measure (session-only, read-only distances)

function measurePoint(x, y) {
	const h = hitTest(x, y);
	if (h) {
		// Snap to the nearest mesh corner of the hit part within 10 px.
		const b = h.item.mesh.bounds;
		let best = h.hit.point;
		let bd = 10;
		for (let i = 0; i < 8; i += 1) {
			const c = M.transformPoint(h.item.model, [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]]).slice(0, 3);
			const s = project(V, c);
			if (s && Math.hypot(s[0] - x, s[1] - y) < bd) {
				bd = Math.hypot(s[0] - x, s[1] - y);
				best = c;
			}
		}
		return best;
	}
	return onPlane(x, y, [0, 0, 0], [0, 1, 0]);
}

// ---------------------------------------------------------------------------
// World: minimal placements.

function worldDown(x, y) {
	const h = hitTest(x, y);
	if (!h) {
		down.orbitable = true;
		down.click = () => {
			S.worldSel = null;
			hooks.panels();
			requestRender();
		};
		return;
	}
	down.click = () => {
		S.worldSel = h.item.entId;
		hooks.panels();
		requestRender();
	};
}

export function openInStudio(entId) {
	const e = S.doc.world.find((w) => w.id === entId);
	if (!e) return;
	S.objectId = e.objectId;
	S.workspace = 'studio';
	S.sel = null;
	emit('open-studio');
	hooks.panels();
	const b = D.objectBounds(obj());
	frameBox(b.min, b.max);
	requestRender();
}

// ---------------------------------------------------------------------------
// Keyboard

function onKey(e) {
	const t = e.target;
	if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
	const mod = e.metaKey || e.ctrlKey;
	if (mod && e.key.toLowerCase() === 'z') {
		e.preventDefault();
		if (e.shiftKey) redo();
		else undo();
		return;
	}
	if (mod && e.key.toLowerCase() === 'y') {
		e.preventDefault();
		redo();
		return;
	}
	if (mod && e.key.toLowerCase() === 'd') {
		e.preventDefault();
		if (S.workspace === 'world' && S.worldSel) A.worldDuplicate(S.worldSel, false);
		else if (S.sel) A.duplicate(S.sel.partId);
		return;
	}
	if (mod && e.key.toLowerCase() === 's') {
		e.preventDefault();
		hooks.save?.();
		return;
	}
	if (mod) return;
	// Typing during a gesture (or with a HUD open) sets the value exactly.
	if ((S.drag || S.draft) && S.typeTarget && /^[0-9.\-]$/.test(e.key)) {
		const fn = S.typeTarget;
		openTypeIn(lastXY[0], lastXY[1], e.key, 'mm', (text) => fn(text));
		e.preventDefault();
		return;
	}
	if (S.repeatHud && /^[0-9]$/.test(e.key)) {
		hooks.hudType?.(e.key);
		e.preventDefault();
		return;
	}
	const k = e.key;
	if (k === 'Escape') {
		if (S.drag) return cancelDrag();
		if (S.draft?.kind === 'turn' && S.draft.pts.length >= 2) return finishTurn();
		if (S.draft && (S.draft.pts?.length || 0) > 0) {
			S.draft.pts = [];
			hideReadout();
			requestRender();
			return;
		}
		if (S.draft) return setTool('select');
		if (S.repeatHud) return A.repeatClose();
		if (S.inPlace) {
			S.inPlace = null;
			requestRender();
			return;
		}
		if (S.measures.length) {
			S.measures = [];
			requestRender();
			return;
		}
		A.select(null);
		return;
	}
	if (k === 'Enter') {
		if (S.draft?.kind === 'turn') return finishTurn();
		if (S.draft?.shape === 'outline') return finishOutline();
	}
	if (k === 'Backspace' || k === 'Delete') {
		if (S.draft?.pts?.length) {
			S.draft.pts.pop();
			if (S.draft.kind === 'turn') updateTurnGhost();
			requestRender();
			e.preventDefault();
			return;
		}
		if (S.inPlace?.hot) {
			A.removeAnchor(S.inPlace.partId, S.inPlace.hot.loop, S.inPlace.hot.key);
			return;
		}
		if (S.sel) A.removePart(S.sel.partId);
		e.preventDefault();
		return;
	}
	if (k === 'c' || k === 'C') {
		if (!S.peek) {
			S.peek = true;
			emit('peek');
			requestRender();
			hooks.panels();
		}
		return;
	}
	if (k === 'f' || k === 'F') return hooks.frame?.();
	if (k === 'g' || k === 'G') return hooks.setViewMode?.(e.shiftKey ? 'max' : S.view.mode === 'split' ? '3d' : 'split');
	const tool = TOOLS.find((x) => x.key.toLowerCase() === k.toLowerCase());
	if (tool) return setTool(tool.id);
	if (k === 'r' && S.tool === 'draw') return setShape('rect');
	if (k === 'o' && S.tool === 'draw') return setShape('circle');
	if (k === 'l' && S.tool === 'draw') return setShape('outline');
	const step = e.shiftKey ? 0.2 : 0.06;
	if (k === 'ArrowLeft') S.cam.yaw += step;
	else if (k === 'ArrowRight') S.cam.yaw -= step;
	else if (k === 'ArrowUp') S.cam.pitch = M.clamp(S.cam.pitch + step, -0.2, 1.45);
	else if (k === 'ArrowDown') S.cam.pitch = M.clamp(S.cam.pitch - step, -0.2, 1.45);
	else return;
	e.preventDefault();
	requestRender();
}

export function setShape(shape) {
	S.drawShape = shape;
	if (S.tool !== 'draw') setTool('draw', { shape });
	else {
		S.draft.shape = shape;
		S.draft.pts = [];
	}
	hooks.panels();
	requestRender();
}

export { tweenCam, currentItems };

// ---------------------------------------------------------------------------
// Draft overlay: the locked sheet, strokes in progress, the Turn half-sheet.

function draftOverlay(ctx, V, h) {
	if (S.guide) {
		const it = D.evaluate(obj()).items;
		const at = S.guide.at;
		const a = S.guide.axis === 0 ? [at, 0.001, -2] : [-2, 0.001, at];
		const b = S.guide.axis === 0 ? [at, 0.001, 2] : [2, 0.001, at];
		h.line(h.project(V, a), h.project(V, b), '#7d5fa8', 1, [3, 3]);
		void it;
	}
	const d = S.draft;
	if (!d) return;
	if (d.kind === 'draw') return drawOverlay(ctx, V, h, d);
	if (d.kind === 'turn') return turnOverlay(ctx, V, h, d);
}

function drawOverlay(ctx, V, h, d) {
	if (!d.sheet) {
		if (d.hoverSheet && S.cursorXY) h.label([S.cursorXY[0], S.cursorXY[1] - 22], `Sheet · ${d.hoverSheet.where}`, { mono: false });
		else if (d.hoverRefused && S.cursorXY) h.label([S.cursorXY[0], S.cursorXY[1] - 22], 'No sheet here', { mono: false, color: '#c46d12' });
		return;
	}
	const o = d.origin || [0, 0];
	const host = d.sheet.host && D.partOf(obj(), d.sheet.host.partId);
	let ext = 0.3;
	if (host) {
		const b = D.drawingBounds(host);
		ext = Math.max(0.12, Math.abs(b.u0), Math.abs(b.u1), Math.abs(b.v0), Math.abs(b.v1)) + 0.05;
	}
	const P = (u, v) => h.project(V, sheetToWorld(u - o[0], v - o[1]));
	const step = ext > 0.6 ? 0.05 : 0.01;
	ctx.save();
	ctx.globalAlpha = 0.5;
	for (let g = -ext; g <= ext + 1e-9; g += step) {
		const major = Math.abs(Math.round(g / 0.05) * 0.05 - g) < 1e-9;
		h.line(P(g, -ext), P(g, ext), major ? '#5f7a66' : '#9fb09a', major ? 0.8 : 0.4);
		h.line(P(-ext, g), P(ext, g), major ? '#5f7a66' : '#9fb09a', major ? 0.8 : 0.4);
	}
	ctx.restore();
	h.poly([P(-ext, -ext), P(ext, -ext), P(ext, ext), P(-ext, ext)], '#2d4d38', 1.2, [6, 4]);
	const O = P(o[0], o[1]);
	h.line(O, P(o[0] + 0.05, o[1]), '#d86157', 2);
	h.line(O, P(o[0], o[1] + 0.05), '#769fe2', 2);
	h.dot(O, 3, '#1f3026');
	const S2 = (p) => h.project(V, sheetToWorld(p[0], p[1]));
	const c = d.cursor;
	if (d.shape === 'outline') {
		const pts = d.pts.map(S2);
		if (c) pts.push(S2(c));
		h.poly(pts, '#1f3026', 1.6, null, false);
		for (const p of d.pts) h.dot(S2(p), 3.5, '#1f3026');
		if (d.pts.length >= 3) h.dot(S2(d.pts[0]), 6, '#e6c78d', '#1f3026');
	} else if (d.pts.length && c) {
		const a = d.pts[0];
		if (d.shape === 'rect') h.poly([S2(a), S2([c[0], a[1]]), S2(c), S2([a[0], c[1]])], '#1f3026', 1.6);
		else {
			const r = Math.hypot(c[0] - a[0], c[1] - a[1]);
			const ring = [];
			for (let i = 0; i < 48; i += 1) ring.push(S2([a[0] + Math.cos((i / 48) * Math.PI * 2) * r, a[1] + Math.sin((i / 48) * Math.PI * 2) * r]));
			h.poly(ring, '#1f3026', 1.6);
			h.line(S2(a), S2(c), '#1f3026', 1, [3, 3]);
		}
	}
	if (c) h.dot(S2(c), 3, '#e6c78d', '#1f3026');
}

function turnOverlay(ctx, V, h, d) {
	if (!d.axis) {
		if (d.cursor3) h.line(h.project(V, d.cursor3), h.project(V, M.v3.add(d.cursor3, [0, 0.3, 0])), '#1f3026', 1.4, [10, 4, 2, 4]);
		return;
	}
	const { u } = turnPlane(d);
	const W = (uu, vv) => h.project(V, M.v3.add(M.v3.add(d.axis, M.v3.scale(u, uu)), [0, vv, 0]));
	const pts = [...d.pts];
	const all = d.cursor ? [...pts, [d.cursor[0], d.cursor[1]]] : pts;
	const umax = Math.max(0.15, ...all.map((p) => p[0] + 0.05));
	const vmax = Math.max(0.25, ...all.map((p) => p[1] + 0.05));
	ctx.save();
	ctx.globalAlpha = 0.45;
	for (let g = 0; g <= umax + 1e-9; g += 0.01) h.line(W(g, 0), W(g, vmax), '#9fb09a', Math.abs(Math.round(g / 0.05) * 0.05 - g) < 1e-9 ? 0.9 : 0.35);
	for (let g = 0; g <= vmax + 1e-9; g += 0.01) h.line(W(0, g), W(umax, g), '#9fb09a', Math.abs(Math.round(g / 0.05) * 0.05 - g) < 1e-9 ? 0.9 : 0.35);
	ctx.restore();
	h.poly([W(0, 0), W(umax, 0), W(umax, vmax), W(0, vmax)], '#2d4d38', 1.1, [6, 4]);
	h.line(W(0, -0.03), W(0, vmax + 0.05), '#1f3026', 1.8, [12, 4, 2, 4]);
	h.label(W(0, vmax + 0.06), 'centre line', { mono: false, size: 10 });
	for (let i = 1; i < all.length; i += 1) {
		const a = all[i - 1];
		const b = all[i];
		const bad = a[0] < 0 || b[0] < 0;
		h.line(W(a[0], a[1]), W(b[0], b[1]), bad ? '#c46d12' : '#1f3026', bad ? 2.4 : 1.8, i === all.length - 1 && d.cursor ? [5, 3] : null);
	}
	for (const p of pts) h.dot(W(p[0], p[1]), p[2] ? 4.5 : 3.5, p[0] < 0 ? '#c46d12' : p[2] ? '#fff' : '#1f3026', '#1f3026');
	if (all.length >= 1) {
		const f = all[0];
		const l = all[all.length - 1];
		if (f[0] > 0) h.line(W(0, f[1]), W(f[0], f[1]), '#2d4d38', 1.4, [3, 3]);
		if (l[0] > 0 && all.length >= 2) h.line(W(l[0], l[1]), W(0, l[1]), '#2d4d38', 1.4, [3, 3]);
		if (all.length >= 2) h.label(W(Math.max(f[0], l[0]) / 2, Math.min(f[1], l[1]) - 0.015), 'closes to the centre line', { mono: false, size: 10, color: '#2d4d38' });
	}
	if (d.cursor) h.dot(W(d.cursor[0], d.cursor[1]), 3, d.onAxis ? '#71a957' : '#e6c78d', '#1f3026');
}

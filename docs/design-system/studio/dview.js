// Object Studio specimen · Drawing View. A first-class 2D view of the selected
// part's drawing. It shares source, selection and Undo with the Stage: every
// edit goes through actions.js, and a drag previews live in 3D.

import * as D from './model.js';
import * as G from './geometry.js';
import * as M from './math.js';
import * as A from './actions.js';
import { S, obj, hooks, emit, toast, heldOn, undo, redo } from './state.js';
import { requestRender } from './stage.js';
import { addTurnPoint, finishTurn, setTool } from './tools.js';

const $ = (id) => document.getElementById(id);
let cv;
let g;
let view = null; // { s, ox, oy, partId } screen = (u*s+ox, ±v*s+oy)
let hot = null; // { loop, key } | { seg:{loop, afterKey, u, v} }
let drag = null;
let fitKey = '';

export function initDView() {
	cv = $('dcanvas');
	g = cv.getContext('2d');
	hooks.dview = render;
	cv.addEventListener('pointerdown', onDown);
	cv.addEventListener('pointermove', onMove);
	cv.addEventListener('pointerup', onUp);
	cv.addEventListener('dblclick', onDbl);
	cv.addEventListener('wheel', onWheel, { passive: false });
	cv.addEventListener('keydown', onKey);
	new ResizeObserver(() => render()).observe(cv);
}

/** What the Drawing View shows: the open Turn draft, else the selected part. */
function subject() {
	const d = S.draft;
	if (d?.kind === 'turn' && d.axis) return { draft: d };
	const id = S.sel?.partId;
	if (!id) return null;
	const accepted = D.partOf(obj(), id);
	if (!accepted) return null;
	const part = drag?.preview || A.working(id);
	return { part, accepted, held: heldOn(id) };
}

const up = (sub) => (sub.draft ? true : !!sub.part.drawing.up);
const X = (u) => u * view.s + view.ox;
const Y = (v, isUp) => (isUp ? -v : v) * view.s + view.oy;
const toUV = (x, y, isUp) => [(x - view.ox) / view.s, ((y - view.oy) / view.s) * (isUp ? -1 : 1)];

function fit(sub, w, h) {
	let u0, u1, v0, v1;
	if (sub.draft) {
		const pts = sub.draft.pts;
		u0 = -0.02;
		u1 = Math.max(0.16, ...pts.map((p) => p[0] + 0.03));
		v0 = -0.02;
		v1 = Math.max(0.26, ...pts.map((p) => p[1] + 0.03));
	} else {
		const b = D.drawingBounds(sub.part);
		const m = Math.max(0.02, (b.u1 - b.u0) * 0.12, (b.v1 - b.v0) * 0.12);
		[u0, u1, v0, v1] = [b.u0 - m, b.u1 + m, b.v0 - m, b.v1 + m];
		if (sub.part.drawing.up) u0 = Math.min(u0, -m);
	}
	const s = Math.min((w - 40) / (u1 - u0), (h - 40) / (v1 - v0));
	const isUp = up(sub);
	view = { s, ox: w / 2 - ((u0 + u1) / 2) * s, oy: h / 2 - (isUp ? -(v0 + v1) / 2 : (v0 + v1) / 2) * s };
}

export function render() {
	if (!cv) return;
	const panel = $('dview');
	head();
	if (panel.hidden) return;
	const r = cv.getBoundingClientRect();
	const dpr = window.devicePixelRatio || 1;
	if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) {
		cv.width = Math.round(r.width * dpr);
		cv.height = Math.round(r.height * dpr);
	}
	g.setTransform(dpr, 0, 0, dpr, 0, 0);
	g.clearRect(0, 0, r.width, r.height);
	const sub = subject();
	if (!sub) {
		view = null;
		g.fillStyle = '#6a776b';
		g.font = '13px system-ui';
		g.textAlign = 'center';
		g.fillText('Select a part to see its drawing.', r.width / 2, r.height / 2);
		g.textAlign = 'left';
		foot(null);
		return;
	}
	const key = sub.draft ? `draft` : `${sub.accepted.id}:${Math.round(r.width)}x${Math.round(r.height)}`;
	if (!view || fitKey !== key || view.auto) {
		if (!drag && (fitKey !== key || !view || view.auto)) {
			fit(sub, r.width, r.height);
			view.auto = !!sub.draft;
		}
		fitKey = key;
	}
	grid(r.width, r.height, up(sub));
	if (sub.draft) drawDraft(sub.draft);
	else drawPart(sub);
	foot(sub);
}

function grid(w, h, isUp) {
	const step = view.s * 0.01 < 6 ? (view.s * 0.05 < 6 ? 0.1 : 0.05) : 0.01;
	const [u0, va] = toUV(0, 0, isUp);
	const [u1, vb] = toUV(w, h, isUp);
	g.lineWidth = 1;
	for (let u = Math.floor(u0 / step) * step; u <= u1; u += step) {
		const major = Math.abs(Math.round(u / 0.05) * 0.05 - u) < 1e-6;
		g.strokeStyle = major ? '#d6dccd' : '#e8e8dc';
		g.beginPath();
		g.moveTo(X(u), 0);
		g.lineTo(X(u), h);
		g.stroke();
	}
	const [vlo, vhi] = [Math.min(va, vb), Math.max(va, vb)];
	for (let v = Math.floor(vlo / step) * step; v <= vhi; v += step) {
		const major = Math.abs(Math.round(v / 0.05) * 0.05 - v) < 1e-6;
		g.strokeStyle = major ? '#d6dccd' : '#e8e8dc';
		g.beginPath();
		g.moveTo(0, Y(v, isUp));
		g.lineTo(w, Y(v, isUp));
		g.stroke();
	}
	// origin axes
	g.lineWidth = 2;
	g.strokeStyle = '#d86157';
	line([X(0), Y(0, isUp)], [X(0.03), Y(0, isUp)]);
	g.strokeStyle = '#769fe2';
	line([X(0), Y(0, isUp)], [X(0), Y(0.03, isUp)]);
}

function line(a, b, dash = null) {
	g.setLineDash(dash || []);
	g.beginPath();
	g.moveTo(a[0], a[1]);
	g.lineTo(b[0], b[1]);
	g.stroke();
	g.setLineDash([]);
}
function path(pts, closed, isUp) {
	g.beginPath();
	pts.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1], isUp)) : g.moveTo(X(p[0]), Y(p[1], isUp))));
	if (closed) g.closePath();
}
function dot(u, v, isUp, r, fill, stroke = '#1f3026') {
	g.beginPath();
	g.arc(X(u), Y(v, isUp), r, 0, Math.PI * 2);
	g.fillStyle = fill;
	g.fill();
	g.lineWidth = 1.2;
	g.strokeStyle = stroke;
	g.stroke();
}
function text(s, x, y, color = '#40524a', size = 11) {
	g.font = `${size}px system-ui`;
	g.fillStyle = color;
	g.fillText(s, x, y);
}

function drawPart(sub) {
	const p = sub.part;
	const isUp = !!p.drawing.up;
	const bad = !!sub.held;
	const ink = bad ? '#c46d12' : '#1f3026';
	if (p.op.kind === 'turn') {
		g.strokeStyle = '#2d4d38';
		g.lineWidth = 1.4;
		const b = D.drawingBounds(p);
		line([X(0), Y(b.v0 - 0.03, true)], [X(0), Y(b.v1 + 0.03, true)], [12, 4, 2, 4]);
		text('centre line', X(0) + 4, Y(b.v1 + 0.03, true) + 12, '#2d4d38', 10);
		const t = G.turnMeridian(p.drawing.loops[0].anchors, p.op);
		if (t.closure) {
			g.strokeStyle = '#55705a';
			g.lineWidth = 1.2;
			for (const c of t.closure) line([X(c[0][0]), Y(c[0][1], true)], [X(c[1][0]), Y(c[1][1], true)], [3, 3]);
		}
		if (t.inner && p.op.mode === 'vessel') {
			g.strokeStyle = '#8a9a87';
			g.lineWidth = 1;
			path(t.inner, false, true);
			g.setLineDash([4, 3]);
			g.stroke();
			g.setLineDash([]);
			text(`inside · wall ${D.fmtLen(p.op.wall)}`, X(t.inner[Math.floor(t.inner.length / 2)][0]) + 6, Y(t.inner[Math.floor(t.inner.length / 2)][1], true), '#6a776b', 10);
		}
	}
	// The pushed outline's fill goes first, so recesses and joins read on top of it.
	const outer = p.drawing.loops[0];
	if (p.op.kind === 'push' && outer && outer.closed !== false) {
		path(G.ringOf(outer.anchors).points, true, isUp);
		g.fillStyle = '#e9e1cc';
		g.fill();
	}
	// features of a pushed part (recess / boss) on its top
	if (p.op.kind === 'push') {
		for (const f of p.op.features) {
			for (const ring of G.patternRings(G.ringOf(f.loop.anchors).points, f.pattern)) {
				path(ring, true, isUp);
				g.fillStyle = f.kind === 'recess' ? '#c9b99640' : '#a9c49a40';
				g.fill();
				g.strokeStyle = '#7d6b45';
				g.lineWidth = 1;
				g.setLineDash([4, 2]);
				g.stroke();
				g.setLineDash([]);
			}
			const c = G.ringOf(f.loop.anchors).points[0];
			text(`${f.kind === 'recess' ? 'recess' : 'join'} ${D.fmtLen(f.depth ?? f.height)}`, X(c[0]) + 4, Y(c[1], isUp) - 4, '#7d6b45', 10);
		}
	}
	for (const l of p.drawing.loops) {
		const isHole = l !== p.drawing.loops[0];
		const pts = l.closed === false ? G.pathOf(l.anchors).points : G.ringOf(l.anchors).points;
		if (l.pattern) {
			for (const ring of G.patternRings(pts, l.pattern).slice(1)) {
				path(ring, true, isUp);
				g.strokeStyle = '#8a9a87';
				g.lineWidth = 1;
				g.setLineDash([3, 3]);
				g.stroke();
				g.setLineDash([]);
			}
		}
		path(pts, l.closed !== false, isUp);
		if (isHole) {
			g.fillStyle = '#f6f3ea';
			g.fill();
		}
		g.strokeStyle = ink;
		g.lineWidth = 1.8;
		g.stroke();
		if (isHole) text(l.pattern ? `cut through ×${l.pattern.count}` : 'cut through', X(pts[0][0]) + 4, Y(pts[0][1], isUp) - 4, '#55655a', 10);
		for (const a of l.anchors) {
			const isHot = hot && hot.loop === l.key && hot.key === a.key;
			if (sub.held?.issues.some((i) => (i.keys || []).includes(a.key))) dot(a.u, a.v, isUp, 9, '#c46d1230', '#c46d12');
			dot(a.u, a.v, isUp, isHot ? 6 : a.smooth ? 4.5 : 4, a.smooth ? '#fff' : isHot ? '#e6c78d' : ink, ink);
		}
	}
	if (sub.held) {
		for (const issue of sub.held.issues) {
			const at = issue.at || issue.point;
			if (at) dot(at[0], at[1], isUp, 7, '#c46d1240', '#c46d12');
		}
	}
	if (hot?.seg) {
		dot(hot.seg.u, hot.seg.v, isUp, 3.5, '#e6c78d');
	}
	if (drag?.uv) {
		const [u, v] = drag.uv;
		g.font = '11px ui-monospace, monospace';
		g.fillStyle = '#1f3026';
		g.fillText(`${D.fmtLen(u)}, ${D.fmtLen(v)}`, X(u) + 10, Y(v, isUp) - 10);
	}
}

function drawDraft(d) {
	g.strokeStyle = '#1f3026';
	g.lineWidth = 1.6;
	line([X(0), Y(-0.02, true)], [X(0), Y(0.4, true)], [12, 4, 2, 4]);
	text('centre line', X(0) + 4, Y(0.4, true) + 12, '#2d4d38', 10);
	const pts = d.pts;
	for (let i = 1; i < pts.length; i += 1) {
		const bad = pts[i - 1][0] < 0 || pts[i][0] < 0;
		g.strokeStyle = bad ? '#c46d12' : '#1f3026';
		g.lineWidth = bad ? 2.4 : 1.8;
		line([X(pts[i - 1][0]), Y(pts[i - 1][1], true)], [X(pts[i][0]), Y(pts[i][1], true)]);
	}
	if (pts.length) {
		const f = pts[0];
		const l = pts[pts.length - 1];
		g.strokeStyle = '#2d4d38';
		g.lineWidth = 1.2;
		if (f[0] > 0) line([X(0), Y(f[1], true)], [X(f[0]), Y(f[1], true)], [3, 3]);
		if (l[0] > 0 && pts.length > 1) line([X(l[0]), Y(l[1], true)], [X(0), Y(l[1], true)], [3, 3]);
	}
	for (const p of pts) dot(p[0], p[1], true, p[2] ? 4.5 : 3.5, p[0] < 0 ? '#c46d12' : p[2] ? '#fff' : '#1f3026');
	if (d.dviewCursor) dot(d.dviewCursor[0], d.dviewCursor[1], true, 3, '#e6c78d');
}

function head() {
	const el = $('dview-head');
	const sub = subject();
	const name = sub?.draft ? 'Turn silhouette' : sub ? sub.accepted.name : 'Drawing View';
	const what = sub?.draft ? 'radius × height · drawn here or on the Stage' : sub ? (sub.part.drawing.up ? 'silhouette · radius × height' : sub.accepted.host ? `on ${D.partOf(obj(), sub.accepted.host.partId)?.name || 'a face'}` : 'plan · its own sheet') : '';
	el.innerHTML = `<b>${name}</b><small>${what}</small>${sub?.held ? '<small style="color:#a2470a">● held attempt shown</small>' : ''}<span class="grow"></span>
		<button type="button" data-dvm="split" aria-pressed="${S.view.mode === 'split'}">Split</button>
		<button type="button" data-dvm="max" aria-pressed="${S.view.mode === 'max'}">Drawing + 3D inset</button>
		<button type="button" id="dv-fit">Fit</button>
		<button type="button" id="dv-close" aria-label="Close Drawing View">✕</button>`;
	el.querySelectorAll('[data-dvm]').forEach((b) => (b.onclick = () => hooks.setViewMode(b.dataset.dvm)));
	$('dv-fit').onclick = () => {
		fitKey = '';
		render();
	};
	$('dv-close').onclick = () => hooks.setViewMode('3d');
}

function foot(sub) {
	const el = $('dview-foot');
	if (!sub) {
		el.innerHTML = '<span>Shares selection, source and Undo with the Stage.</span>';
		return;
	}
	if (sub.draft) {
		el.innerHTML = `<span>Click = corner · drag = curve · the centre line snaps</span><span>${sub.draft.pts.length} points</span><span><kbd>↵</kbd> finish · <kbd>⌫</kbd> last point</span>`;
		return;
	}
	const a = hot && !hot.seg ? sub.part.drawing.loops.find((l) => l.key === hot.loop)?.anchors.find((x) => x.key === hot.key) : null;
	el.innerHTML = a
		? `<span>Anchor ${a.key}${a.smooth ? ' · smooth' : ''}</span><label>${sub.part.drawing.up ? 'radius' : 'across'} <input id="dv-u" value="${D.fmtLen(a.u)}" size="7"></label><label>${sub.part.drawing.up ? 'height' : 'along'} <input id="dv-v" value="${D.fmtLen(a.v)}" size="7"></label><span>double-click toggles smooth · <kbd>⌫</kbd> removes</span>`
		: `<span>Drag an anchor · double-click a line to add one · double-click an anchor to smooth it</span><span>Shares selection, source and Undo with the Stage</span>`;
	if (a) {
		const set = (which) => (e) => {
			const v = D.parseLen(e.target.value, 'mm');
			if (v === null) return render();
			A.moveAnchor(sub.accepted.id, hot.loop, hot.key, which === 'u' ? v : a.u, which === 'v' ? v : a.v);
		};
		$('dv-u').onchange = set('u');
		$('dv-v').onchange = set('v');
	}
}

// ---------------------------------------------------------------------------
// Pointer

const xy = (e) => {
	const r = cv.getBoundingClientRect();
	return [e.clientX - r.left, e.clientY - r.top];
};

function pick(sub, x, y) {
	const isUp = !!sub.part.drawing.up;
	let best = null;
	let bd = 10;
	for (const l of sub.part.drawing.loops) {
		for (const a of l.anchors) {
			const d = Math.hypot(X(a.u) - x, Y(a.v, isUp) - y);
			if (d < bd) {
				bd = d;
				best = { loop: l.key, key: a.key };
			}
		}
	}
	if (best) return best;
	// segment hit (on straight chords between anchors)
	for (const l of sub.part.drawing.loops) {
		const n = l.anchors.length;
		const segs = l.closed === false ? n - 1 : n;
		for (let i = 0; i < segs; i += 1) {
			const a = l.anchors[i];
			const b = l.anchors[(i + 1) % n];
			const p = [X(a.u), Y(a.v, isUp)];
			const q = [X(b.u), Y(b.v, isUp)];
			const d = G.pointSegmentDistance([x, y], p, q);
			if (d < 7) {
				const uv = toUV(x, y, isUp);
				return { seg: { loop: l.key, afterKey: a.key, u: uv[0], v: uv[1] } };
			}
		}
	}
	return null;
}

const snap = (x, e) => (e.ctrlKey || e.metaKey ? x : Math.round(x / (e.shiftKey ? 0.001 : 0.005)) * (e.shiftKey ? 0.001 : 0.005));

function onDown(e) {
	cv.focus();
	const sub = subject();
	if (!sub || !view) return;
	const [x, y] = xy(e);
	if (sub.draft) {
		let [u, v] = toUV(x, y, true).map((c) => snap(c, e));
		if (Math.abs(X(u) - X(0)) < 10) u = 0;
		drag = { draftPoint: [u, v], x, y, moved: false };
		cv.setPointerCapture(e.pointerId);
		return;
	}
	const h = pick(sub, x, y);
	hot = h;
	if (h && !h.seg) {
		drag = { partId: sub.accepted.id, loop: h.loop, key: h.key, x, y, moved: false };
		cv.setPointerCapture(e.pointerId);
	} else if (!h) {
		drag = { pan: true, x, y, ox: view.ox, oy: view.oy };
		cv.setPointerCapture(e.pointerId);
	}
	render();
}

function onMove(e) {
	const sub = subject();
	if (!sub || !view) return;
	const [x, y] = xy(e);
	if (sub.draft) {
		if (drag?.draftPoint) drag.moved = drag.moved || Math.hypot(x - drag.x, y - drag.y) > 4;
		sub.draft.dviewCursor = toUV(x, y, true);
		render();
		return;
	}
	if (!drag) {
		const h = pick(sub, x, y);
		if (JSON.stringify(h) !== JSON.stringify(hot && !drag ? hot : null)) {
			hot = h;
			cv.style.cursor = h ? (h.seg ? 'copy' : 'grab') : 'default';
			render();
		}
		return;
	}
	if (drag.pan) {
		view.ox = drag.ox + (x - drag.x);
		view.oy = drag.oy + (y - drag.y);
		render();
		return;
	}
	if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 3) return;
	drag.moved = true;
	const isUp = !!sub.part.drawing.up;
	const uv = toUV(x, y, isUp).map((c) => snap(c, e));
	if (isUp && Math.abs(X(uv[0]) - X(0)) < 8) uv[0] = 0;
	drag.uv = uv;
	// Live preview in 3D: the edit applied to a copy of the source.
	const base = A.working(drag.partId);
	const preview = structuredClone(base);
	const a = preview.drawing.loops.find((l) => l.key === drag.loop).anchors.find((q) => q.key === drag.key);
	a.u = uv[0];
	a.v = uv[1];
	drag.preview = preview;
	const o = obj();
	const r = D.setDrawing({ ...o, parts: o.parts.map((p) => (p.id === drag.partId ? { ...p, op: base.op } : p)) }, drag.partId, preview.drawing);
	S.preview = r.ok ? { obj: r.obj } : null;
	requestRender();
	render();
}

function onUp(e) {
	const d = drag;
	drag = null;
	S.preview = null;
	if (!d) return;
	if (d.draftPoint) {
		addTurnPoint(d.draftPoint, d.moved);
		emit('dview-turn-point');
		render();
		return;
	}
	if (d.pan) return;
	if (d.moved && d.uv) {
		A.moveAnchor(d.partId, d.loop, d.key, d.uv[0], d.uv[1]);
		emit('dview-edit');
	}
	requestRender();
	render();
	void e;
}

function onDbl(e) {
	const sub = subject();
	if (!sub || sub.draft) {
		if (sub?.draft) finishTurn();
		return;
	}
	const [x, y] = xy(e);
	const h = pick(sub, x, y);
	if (!h) return;
	if (h.seg) {
		const loop = sub.part.drawing.loops.find((l) => l.key === h.seg.loop);
		if (loop.closed === false && sub.part.op.kind === 'turn' && false) return;
		A.insertAnchor(sub.accepted.id, h.seg.loop, h.seg.afterKey, snap(h.seg.u, e), snap(h.seg.v, e));
		emit('dview-insert');
	} else {
		A.toggleSmooth(sub.accepted.id, h.loop, h.key);
		emit('dview-smooth');
	}
	hot = null;
}

function onWheel(e) {
	if (!view) return;
	e.preventDefault();
	const [x, y] = xy(e);
	const k = Math.exp(-e.deltaY * 0.0015);
	view.ox = x - (x - view.ox) * k;
	view.oy = y - (y - view.oy) * k;
	view.s *= k;
	view.auto = false;
	render();
}

function onKey(e) {
	const sub = subject();
	const mod = e.metaKey || e.ctrlKey;
	if (mod && e.key.toLowerCase() === 'z') {
		e.preventDefault();
		e.stopPropagation();
		return e.shiftKey ? redo() : undo();
	}
	if (!sub) return;
	if (sub.draft) {
		if (e.key === 'Enter') finishTurn();
		else if (e.key === 'Escape') setTool('select');
		else if (e.key === 'Backspace') {
			sub.draft.pts.pop();
			hooks.panels();
		}
		e.stopPropagation();
		return;
	}
	if ((e.key === 'Backspace' || e.key === 'Delete') && hot && !hot.seg) {
		const loop = sub.part.drawing.loops.find((l) => l.key === hot.loop);
		if (loop.anchors.length <= (loop.closed === false ? 2 : 3)) {
			toast(`A ${loop.closed === false ? 'silhouette' : 'closed drawing'} needs at least ${loop.closed === false ? 2 : 3} anchors.`);
		} else A.removeAnchor(sub.accepted.id, hot.loop, hot.key);
		hot = null;
		e.preventDefault();
		e.stopPropagation();
	}
	if (e.key === 'Escape') {
		hot = null;
		render();
		e.stopPropagation();
	}
}

void M;

/** Page coordinates of a sheet point in the Drawing View (for Learn gestures). */
export function dviewPoint(u, v) {
	const sub = subject();
	if (!view || !sub || !cv) return null;
	const r = cv.getBoundingClientRect();
	return [r.left + X(u), r.top + Y(v, up(sub))];
}

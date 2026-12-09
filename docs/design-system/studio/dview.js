// Object Studio specimen · 2D Drawing View.
// First-class flat view of the selected part's drawing, standalone drawing, or
// active Turn draft. Supports on-curve smooth anchors with draggable cubic
// Bezier tangent handles (Alt breaks symmetry), live 3D sync and shared Undo.

import * as D from './model.js';
import * as G from './geometry.js';
import * as A from './actions.js';
import { S, obj, hooks, emit, toast, heldOn, undo, redo, primarySel } from './state.js';
import { requestRender } from './stage.js';
import { addTurnPoint, finishTurn, setTool } from './tools.js';

const $ = (id) => document.getElementById(id);
let cv;
let g;
let view = null;
let hot = null; // { loop, key } | { handle: 'in'|'out', loop, key } | { seg: { loop, afterKey, u, v } }
let selectedAnchor = null; // { loop, key } — reveals optional tangent handles!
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

function subject() {
	const d = S.draft;
	if (d?.kind === 'turn' && d.axis) return { draft: d };
	const sel = primarySel();
	if (!sel) return null;
	const o = obj();
	if (sel.kind === 'drawing') {
		const drw = drag?.previewDrawing || D.drawingOf(o, sel.id);
		return drw && !drw.spatial ? { kind: 'drawing', id: sel.id, drawing: drw, part: null, held: null } : null;
	}
	if (sel.kind === 'part') {
		const w = A.working(sel.id);
		if (!w.part || !w.drawing) return null;
		return {
			kind: 'part',
			id: sel.id,
			part: w.part,
			drawing: drag?.previewDrawing || w.drawing,
			held: w.held,
		};
	}
	return null;
}

const isUpOf = (sub) => (sub.draft ? true : !!sub.drawing?.standing);
const X = (u) => u * view.s + view.ox;
const Y = (v, up) => (up ? -v : v) * view.s + view.oy;
const toUV = (x, y, up) => [(x - view.ox) / view.s, ((y - view.oy) / view.s) * (up ? -1 : 1)];

function fit(sub, w, h) {
	let u0, u1, v0, v1;
	if (sub.draft) {
		const pts = sub.draft.pts;
		u0 = -0.02;
		u1 = Math.max(0.16, ...pts.map((p) => Math.abs(p[0]) + 0.03));
		v0 = -0.02;
		v1 = Math.max(0.26, ...pts.map((p) => p[1] + 0.03));
	} else {
		const b = D.drawingBoundsOf(sub.drawing);
		const m = Math.max(0.025, (b.u1 - b.u0) * 0.16, (b.v1 - b.v0) * 0.16);
		[u0, u1, v0, v1] = [b.u0 - m, b.u1 + m, b.v0 - m, b.v1 + m];
		if (sub.drawing.standing) u0 = Math.min(u0, -m);
	}
	const s = Math.min((w - 44) / Math.max(0.02, u1 - u0), (h - 44) / Math.max(0.02, v1 - v0));
	const up = isUpOf(sub);
	view = { s, ox: w / 2 - ((u0 + u1) / 2) * s, oy: h / 2 - (up ? -(v0 + v1) / 2 : (v0 + v1) / 2) * s };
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
		g.fillText('Select a part or drawing to edit its 2D curves.', r.width / 2, r.height / 2);
		g.textAlign = 'left';
		foot(null);
		return;
	}
	const key = sub.draft ? 'draft' : `${sub.id}:${Math.round(r.width)}x${Math.round(r.height)}`;
	if (!view || fitKey !== key || view.auto) {
		if (!drag) {
			fit(sub, r.width, r.height);
			view.auto = !!sub.draft;
		}
		fitKey = key;
	}
	grid(r.width, r.height, isUpOf(sub));
	if (sub.draft) drawDraft(sub.draft);
	else drawSubject(sub);
	foot(sub);
}

function grid(w, h, up) {
	const step = view.s * 0.01 < 7 ? (view.s * 0.05 < 7 ? 0.1 : 0.05) : 0.01;
	const [u0, va] = toUV(0, 0, up);
	const [u1, vb] = toUV(w, h, up);
	g.lineWidth = 1;
	for (let u = Math.floor(u0 / step) * step; u <= u1; u += step) {
		const major = Math.abs(Math.round(u / 0.05) * 0.05 - u) < 1e-6;
		g.strokeStyle = major ? '#cfd7c5' : '#e4e7db';
		g.beginPath();
		g.moveTo(X(u), 0);
		g.lineTo(X(u), h);
		g.stroke();
	}
	const [vlo, vhi] = [Math.min(va, vb), Math.max(va, vb)];
	for (let v = Math.floor(vlo / step) * step; v <= vhi; v += step) {
		const major = Math.abs(Math.round(v / 0.05) * 0.05 - v) < 1e-6;
		g.strokeStyle = major ? '#cfd7c5' : '#e4e7db';
		g.beginPath();
		g.moveTo(0, Y(v, up));
		g.lineTo(w, Y(v, up));
		g.stroke();
	}
	g.lineWidth = 2;
	g.strokeStyle = '#d86157';
	line([X(0), Y(0, up)], [X(0.03), Y(0, up)]);
	g.strokeStyle = up ? '#71a957' : '#769fe2';
	line([X(0), Y(0, up)], [X(0), Y(0.03, up)]);
}

function line(a, b, dash = null) {
	g.setLineDash(dash || []);
	g.beginPath();
	g.moveTo(a[0], a[1]);
	g.lineTo(b[0], b[1]);
	g.stroke();
	g.setLineDash([]);
}

function path(pts, closed, up) {
	if (!pts.length) return;
	g.beginPath();
	pts.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1], up)) : g.moveTo(X(p[0]), Y(p[1], up))));
	if (closed) g.closePath();
}

function dot(u, v, up, r, fill, stroke = '#1f3026') {
	g.beginPath();
	g.arc(X(u), Y(v, up), r, 0, Math.PI * 2);
	g.fillStyle = fill;
	g.fill();
	g.lineWidth = 1.3;
	g.strokeStyle = stroke;
	g.stroke();
}

function text(s, x, y, color = '#40524a', size = 10) {
	g.font = `${size}px system-ui`;
	g.fillStyle = color;
	g.fillText(s, x, y);
}

function drawSubject(sub) {
	const d = sub.drawing;
	const p = sub.part;
	const up = !!d.standing;
	const bad = !!sub.held;
	const ink = bad ? '#c46d12' : '#1f3026';
	const gen = p ? D.genOp(p) : null;
	const shell = p ? D.findOp(p, 'shell') : null;

	// Revolved silhouette axis, closure & Shell inner wall
	if (gen?.kind === 'revolve') {
		g.strokeStyle = '#2d4d38';
		g.lineWidth = 1.4;
		const b = D.drawingBoundsOf(d);
		line([X(0), Y(b.v0 - 0.03, true)], [X(0), Y(b.v1 + 0.03, true)], [12, 4, 2, 4]);
		text('centre line', X(0) + 5, Y(b.v1 + 0.03, true) + 10, '#2d4d38', 10);
		const ev = G.evaluateTurn(d.loops[0].anchors, { closed: d.loops[0].closed !== false, shell });
		if (ev.closure.length) {
			g.strokeStyle = '#55705a';
			g.lineWidth = 1.2;
			for (const c of ev.closure) line([X(c[0][0]), Y(c[0][1], true)], [X(c[1][0]), Y(c[1][1], true)], [3, 3]);
		}
		if (shell && ev.inner.length) {
			g.strokeStyle = bad ? '#c46d12' : '#6d8270';
			g.lineWidth = 1.2;
			path(ev.inner, false, true);
			g.setLineDash([4, 3]);
			g.stroke();
			g.setLineDash([]);
			const mp = ev.inner[Math.floor(ev.inner.length / 2)];
			if (mp) text(`shell wall ${D.fmtLen(shell.wall)}`, X(mp[0]) - 68, Y(mp[1], true) - 6, bad ? '#a2470a' : '#566859', 10);
		}
	}

	// Extruded body fill, Shell inner wall, Insets & Features
	const outer = d.loops[0];
	if (gen?.kind === 'extrude' && outer && outer.closed !== false) {
		const outerPts = G.ringOf(outer.anchors).points;
		path(outerPts, true, up);
		g.fillStyle = '#e7e0cb';
		g.fill();
		if (shell) {
			const cav = G.offsetRing(G.ccw(outerPts), -shell.wall).points;
			path(cav, true, up);
			g.fillStyle = '#f6f3ea';
			g.fill();
			g.strokeStyle = bad ? '#c46d12' : '#6d8270';
			g.lineWidth = 1.2;
			g.setLineDash([4, 3]);
			g.stroke();
			g.setLineDash([]);
		}
		for (const ins of (p.ops || []).filter((x) => x.kind === 'inset')) {
			const off = G.offsetRing(G.ccw(outerPts), -ins.amount).points;
			path(off, true, up);
			g.strokeStyle = '#7d6b45';
			g.lineWidth = 1.1;
			g.setLineDash([4, 2]);
			g.stroke();
			g.setLineDash([]);
		}
		for (const f of (p.ops || []).filter((x) => x.kind === 'feature')) {
			for (const ring of G.patternRings(G.ringOf(f.loop.anchors).points, f.pattern)) {
				path(ring, true, up);
				g.fillStyle = f.subkind === 'recess' ? '#c9b99640' : '#a9c49a40';
				g.fill();
				g.strokeStyle = '#7d6b45';
				g.lineWidth = 1;
				g.setLineDash([4, 2]);
				g.stroke();
				g.setLineDash([]);
			}
		}
	}

	// Authored loops, ON-CURVE anchors, and OPTIONAL TANGENT HANDLES!
	for (const l of d.loops) {
		const isHole = l !== d.loops[0];
		const pts = l.closed === false ? G.pathOf(l.anchors).points : G.ringOf(l.anchors).points;
		if (l.pattern) {
			for (const ring of G.patternRings(pts, l.pattern).slice(1)) {
				path(ring, true, up);
				g.strokeStyle = '#8a9a87';
				g.lineWidth = 1;
				g.setLineDash([3, 3]);
				g.stroke();
				g.setLineDash([]);
			}
		}
		path(pts, l.closed !== false, up);
		if (isHole) {
			g.fillStyle = '#f6f3ea';
			g.fill();
		}
		g.strokeStyle = ink;
		g.lineWidth = 1.9;
		g.stroke();

		// Draw optional cubic Bezier tangent handles for the selected smooth anchor!
		const effH = G.effectiveHandles(l.anchors, l.closed !== false);
		l.anchors.forEach((a, idx) => {
			const isSel = selectedAnchor && selectedAnchor.loop === l.key && selectedAnchor.key === a.key;
			const isHot = hot && !hot.seg && !hot.handle && hot.loop === l.key && hot.key === a.key;
			if ((isSel || a.hIn || a.hOut) && a.smooth) {
				const h = effH[idx];
				for (const [which, vec] of [['in', h.in], ['out', h.out]]) {
					if (!vec) continue;
					const hu = a.u + vec[0];
					const hv = a.v + vec[1];
					const hHot = hot?.handle === which && hot.loop === l.key && hot.key === a.key;
					g.strokeStyle = isSel ? '#7d5fa8' : '#7d5fa866';
					g.lineWidth = isSel ? 1.3 : 0.9;
					line([X(a.u), Y(a.v, up)], [X(hu), Y(hv, up)]);
					dot(hu, hv, up, hHot ? 5 : 3.5, hHot ? '#e6c78d' : '#fff', '#7d5fa8');
				}
			}
			if (sub.held?.issues.some((i) => (i.keys || []).includes(a.key))) dot(a.u, a.v, up, 9.5, '#c46d1230', '#c46d12');
			if (a.smooth) {
				dot(a.u, a.v, up, isSel || isHot ? 6 : 4.5, isSel ? '#e6c78d' : '#fff', ink);
			} else {
				const px = X(a.u);
				const py = Y(a.v, up);
				const s = isSel || isHot ? 5 : 4;
				g.fillStyle = isSel || isHot ? '#e6c78d' : ink;
				g.fillRect(px - s, py - s, s * 2, s * 2);
				g.strokeStyle = '#fff';
				g.lineWidth = 1.2;
				g.strokeRect(px - s, py - s, s * 2, s * 2);
			}
		});
	}

	// Localized amber failure locus
	if (sub.held) {
		for (const issue of sub.held.issues) {
			const at = issue.at;
			if (at) {
				dot(at[0], at[1], up, 10, '#c46d1228', '#c46d12');
				dot(at[0], at[1], up, 3.5, '#c46d12', '#fff');
			}
		}
	}
	if (hot?.seg) dot(hot.seg.u, hot.seg.v, up, 3.8, '#e6c78d');
	if (drag?.uv) {
		const [u, v] = drag.uv;
		g.font = '11px ui-monospace, monospace';
		g.fillStyle = '#1f3026';
		g.fillText(`${D.fmtLen(u)}, ${D.fmtLen(v)}`, X(u) + 10, Y(v, up) - 10);
	}
}

function drawDraft(d) {
	g.strokeStyle = '#1f3026';
	g.lineWidth = 1.6;
	line([X(0), Y(-0.02, true)], [X(0), Y(0.4, true)], [12, 4, 2, 4]);
	text('centre line', X(0) + 5, Y(0.4, true) + 10, '#2d4d38', 10);
	const pts = d.pts;
	if (pts.length >= 2) {
		const anchors = pts.map((q, i) => D.A(i + 1, q[0], q[1], !!q[2]));
		const curve = G.pathOf(anchors).points;
		path(curve, false, true);
		g.strokeStyle = '#1f3026';
		g.lineWidth = 1.9;
		g.stroke();
	}
	for (const p of pts) dot(p[0], p[1], true, p[2] ? 4.8 : 3.6, p[2] ? '#fff' : '#1f3026');
	if (d.dviewCursor) dot(d.dviewCursor[0], d.dviewCursor[1], true, 3.2, '#e6c78d');
}

function head() {
	const el = $('dview-head');
	const sub = subject();
	const name = sub?.draft ? 'Turn silhouette' : sub ? (sub.part?.name || sub.drawing?.name) : '2D Drawing View';
	const what = sub?.draft ? 'radius × height' : sub ? (sub.drawing.standing ? 'standing · radius × height' : 'plan · on-curve anchors') : '';
	el.innerHTML = `<b>${name}</b><small>${what}</small>${sub?.held ? '<small style="color:#a2470a">● held</small>' : ''}<span class="grow"></span>
		<button type="button" data-dvm="split" aria-pressed="${S.view.mode === 'split'}">Split</button>
		<button type="button" data-dvm="max" aria-pressed="${S.view.mode === 'max'}">Full 2D</button>
		<button type="button" id="dv-fit">Fit</button>
		<button type="button" id="dv-close" aria-label="Close 2D View">✕</button>`;
	el.querySelectorAll('[data-dvm]').forEach((b) => (b.onclick = () => hooks.setViewMode(b.dataset.dvm)));
	$('dv-fit').onclick = () => ((fitKey = ''), render());
	$('dv-close').onclick = () => hooks.setViewMode('3d');
}

function foot(sub) {
	const el = $('dview-foot');
	if (!sub) {
		el.innerHTML = '<span>Shares selection, source and Undo with the 3D Stage (V toggles).</span>';
		return;
	}
	if (sub.draft) {
		el.innerHTML = `<span>Click = corner · drag = on-curve smooth · <kbd>↵</kbd> finish · <kbd>⌫</kbd> undo point</span>`;
		return;
	}
	const ref = selectedAnchor || (hot && !hot.seg && !hot.handle ? hot : null);
	const a = ref ? sub.drawing.loops.find((l) => l.key === ref.loop)?.anchors.find((x) => x.key === ref.key) : null;
	el.innerHTML = a
		? `<span>Point ${a.key}${a.smooth ? ' · smooth (drag violet tangent handles; Alt breaks)' : ' · corner'}</span><label>${sub.drawing.standing ? 'R' : 'X'} <input id="dv-u" value="${D.fmtLen(a.u)}" size="7"></label><label>${sub.drawing.standing ? 'H' : 'Z'} <input id="dv-v" value="${D.fmtLen(a.v)}" size="7"></label><span>dbl-click toggles smooth · <kbd>⌫</kbd> deletes</span>`
		: `<span>Click an anchor for tangent handles · dbl-click edge to insert · dbl-click anchor to toggle smooth</span>`;
	if (a) {
		const set = (which) => (e) => {
			const v = D.parseLen(e.target.value, 'mm');
			if (v === null) return render();
			A.moveAnchor(sub.kind, sub.id, ref.loop, ref.key, which === 'u' ? v : a.u, which === 'v' ? v : a.v);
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
	const up = isUpOf(sub);
	// Check tangent handles of selected smooth anchors first!
	for (const l of sub.drawing.loops) {
		const effH = G.effectiveHandles(l.anchors, l.closed !== false);
		for (let i = 0; i < l.anchors.length; i += 1) {
			const a = l.anchors[i];
			const isSel = selectedAnchor && selectedAnchor.loop === l.key && selectedAnchor.key === a.key;
			if (!a.smooth || (!isSel && !a.hIn && !a.hOut)) continue;
			const h = effH[i];
			for (const [which, vec] of [['in', h.in], ['out', h.out]]) {
				if (!vec) continue;
				if (Math.hypot(X(a.u + vec[0]) - x, Y(a.v + vec[1], up) - y) < 9) {
					return { handle: which, loop: l.key, key: a.key };
				}
			}
		}
	}
	// Anchors
	let best = null;
	let bd = 10;
	for (const l of sub.drawing.loops) {
		for (const a of l.anchors) {
			const d = Math.hypot(X(a.u) - x, Y(a.v, up) - y);
			if (d < bd) (bd = d), (best = { loop: l.key, key: a.key });
		}
	}
	if (best) return best;
	// Segments
	for (const l of sub.drawing.loops) {
		const n = l.anchors.length;
		const segs = l.closed === false ? n - 1 : n;
		for (let i = 0; i < segs; i += 1) {
			const a = l.anchors[i];
			const b = l.anchors[(i + 1) % n];
			if (G.pointSegmentDistance([x, y], [X(a.u), Y(a.v, up)], [X(b.u), Y(b.v, up)]) < 8) {
				const uv = toUV(x, y, up);
				return { seg: { loop: l.key, afterKey: a.key, u: uv[0], v: uv[1] } };
			}
		}
	}
	return null;
}

const snap = (v, e) => {
	const eff = e.ctrlKey ? !S.snap : S.snap;
	if (!eff) return v;
	const step = e.shiftKey ? 0.001 : S.snapStep;
	return Math.round(v / step) * step;
};

function onDown(e) {
	cv.focus();
	const sub = subject();
	if (!sub || !view) return;
	const [x, y] = xy(e);
	if (sub.draft) {
		let [u, v] = toUV(x, y, true).map((c) => snap(c, e));
		if (Math.abs(X(u) - X(0)) < 10) u = 0;
		drag = { draftPoint: [u, v], x, y, moved: false };
		try { cv.setPointerCapture(e.pointerId); } catch {}
		return;
	}
	const h = pick(sub, x, y);
	hot = h;
	if (h?.handle) {
		selectedAnchor = { loop: h.loop, key: h.key };
		drag = { kind: sub.kind, id: sub.id, loop: h.loop, key: h.key, handle: h.handle, x, y, moved: false };
		try { cv.setPointerCapture(e.pointerId); } catch {}
	} else if (h && !h.seg) {
		selectedAnchor = { loop: h.loop, key: h.key };
		drag = { kind: sub.kind, id: sub.id, loop: h.loop, key: h.key, x, y, moved: false };
		try { cv.setPointerCapture(e.pointerId); } catch {}
	} else if (!h) {
		selectedAnchor = null;
		drag = { pan: true, x, y, ox: view.ox, oy: view.oy };
		try { cv.setPointerCapture(e.pointerId); } catch {}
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
		if (JSON.stringify(h) !== JSON.stringify(hot)) {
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
	const up = isUpOf(sub);
	const uv = toUV(x, y, up).map((c) => snap(c, e));
	if (up && !drag.handle && Math.abs(X(uv[0]) - X(0)) < 8) uv[0] = 0;
	const base = drag.kind === 'part' ? A.working(drag.id).drawing : D.drawingOf(obj(), drag.id);
	const preview = D.clone(base);
	const a = preview.loops.find((l) => l.key === drag.loop)?.anchors.find((q) => q.key === drag.key);
	if (!a) return;
	if (drag.handle) {
		const vec = [uv[0] - a.u, uv[1] - a.v];
		drag.handleVec = vec;
		drag.broken = e.altKey;
		a.smooth = true;
		if (drag.handle === 'in') {
			a.hIn = vec;
			if (!e.altKey) a.hOut = [-vec[0], -vec[1]];
		} else {
			a.hOut = vec;
			if (!e.altKey) a.hIn = [-vec[0], -vec[1]];
		}
	} else {
		drag.uv = uv;
		a.u = uv[0];
		a.v = uv[1];
	}
	drag.previewDrawing = preview;
	const r = D.setDrawingLoops(obj(), drag.id, drag.kind === 'part', preview.loops, preview.nextKey);
	S.preview = r.ok ? { obj: r.obj } : null;
	requestRender();
	render();
}

function onUp() {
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
	if (d.moved && d.handle && d.handleVec) {
		A.setAnchorHandle(d.kind, d.id, d.loop, d.key, d.handle, d.handleVec, d.broken);
		emit('dview-tangent');
	} else if (d.moved && d.uv) {
		A.moveAnchor(d.kind, d.id, d.loop, d.key, d.uv[0], d.uv[1]);
		emit('dview-edit');
	}
	requestRender();
	render();
}

function onDbl(e) {
	const sub = subject();
	if (!sub || sub.draft) {
		if (sub?.draft) finishTurn();
		return;
	}
	const [x, y] = xy(e);
	const h = pick(sub, x, y);
	if (!h || h.handle) return;
	if (h.seg) {
		A.insertAnchor(sub.kind, sub.id, h.seg.loop, h.seg.afterKey, snap(h.seg.u, e), snap(h.seg.v, e));
		emit('dview-insert');
	} else {
		A.toggleSmooth(sub.kind, sub.id, h.loop, h.key);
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
		else if (e.key === 'Backspace') (sub.draft.pts.pop(), hooks.panels());
		e.stopPropagation();
		return;
	}
	const ref = selectedAnchor || (hot && !hot.seg && !hot.handle ? hot : null);
	if ((e.key === 'Backspace' || e.key === 'Delete') && ref) {
		const loop = sub.drawing.loops.find((l) => l.key === ref.loop);
		const min = loop.closed === false ? 2 : 3;
		if (loop.anchors.length <= min) toast(`Needs at least ${min} anchors.`);
		else A.removeAnchor(sub.kind, sub.id, ref.loop, ref.key);
		selectedAnchor = null;
		hot = null;
		e.preventDefault();
		e.stopPropagation();
	}
	if (e.key === 'Escape') {
		selectedAnchor = null;
		hot = null;
		render();
		e.stopPropagation();
	}
}

export function dviewPoint(u, v) {
	const sub = subject();
	if (!view || !sub || !cv) return null;
	const r = cv.getBoundingClientRect();
	return [r.left + X(u), r.top + Y(v, isUpOf(sub))];
}

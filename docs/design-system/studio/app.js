// Object Studio specimen · entry: Stage rendering, pointer, keyboard and the
// modal transforms (G R S E) with typed values and Adjust Last Operation.

import * as M from './math.js';
import * as D from './model.js';
import * as A from './actions.js';
import { Renderer } from './renderer.js';
import { S, hooks, obj, shownObj, evalOf, commit, emit, toast, refusal, viewMatrices, project, screenRay, stepTween, snapStep, snapped, undo, redo, discardHeld, lift } from './state.js';
import { handles as liveHandlesRef, drawMarks, hitHandle, itemMatrix, drawingSubject, startPierce, pierceHover, draftUV, draftSheet, deleteSelectionInDrawing, nudgeAnchors } from './marks.js';
import { initPanels, renderStatus, drawCompass, showOperation, renderPanels } from './panels.js';
import { initJourneys } from './journeys.js';

const stage = document.getElementById('stage');
const glCanvas = document.getElementById('gl');
const marks = document.getElementById('marks');
const ctx = marks.getContext('2d');
let renderer = null;
try {
	renderer = new Renderer(glCanvas);
} catch (err) {
	stage.append(Object.assign(document.createElement('p'), { className: 'note', textContent: `This specimen needs WebGL2: ${err.message}`, style: 'position:absolute;inset:40% 20%;color:#1f3026' }));
}

let dirty = true;
let V = null;
let pickTable = [];
let pointer = { x: 0, y: 0 };
hooks.render = () => (dirty = true);
hooks.beginModal = (kind, e, opts) => beginModal(kind, e, opts);

// ---------------------------------------------------------------------------
// Sizing and the render loop

function resize() {
	const r = stage.getBoundingClientRect();
	const dpr = Math.min(2, window.devicePixelRatio || 1);
	S.viewport = { w: r.width, h: r.height };
	renderer?.resize(r.width, r.height, dpr);
	marks.width = Math.round(r.width * dpr);
	marks.height = Math.round(r.height * dpr);
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	dirty = true;
	renderPanels();
}
new ResizeObserver(resize).observe(stage);

function loop(now) {
	const moving = stepTween(now);
	if (moving || dirty) {
		dirty = false;
		draw();
	}
	requestAnimationFrame(loop);
}

function finishOf(id) {
	return D.finishById(id);
}

let liftKey = '';
function draw() {
	// The dial names a lift as soon as an operation begins or ends.
	const lk = JSON.stringify(lift());
	if (lk !== liftKey) {
		liftKey = lk;
		const lf = lift();
		if (lf && lf.level > S.reading) emit(`lifted:${lf.by}`);
		hooks.reading?.();
	}
	V = viewMatrices(S.viewport.w, S.viewport.h);
	S.view = V;
	pickTable = [];
	const items = [];
	let focus = [0, 0.3, 0];
	let radius = 0.8;
	if (S.workspace === 'world') {
		S.doc.world.forEach((place) => {
			const o = obj(place.objectId);
			const root = M.compose(place.pos, [0, place.yaw, 0]);
			const ev = evalOf(o);
			pickTable.push({ kind: 'placement', id: place.id });
			const pick = pickTable.length;
			for (const it of ev.items) {
				if (it.suppressed) continue;
				const f = finishOf(it.finish);
				items.push({ mesh: it.mesh, model: M.multiply(root, itemMatrix(it)), color: f.color, rough: f.rough, metal: f.metal, pick, flags: (S.worldSel === place.id ? 1 : 0) | (S.hoverPick === pick ? 2 : 0) });
			}
		});
		focus = [0.1, 0.3, 0];
		radius = 2;
	} else {
		const o = shownObj();
		if (o) {
			const ev = evalOf(o);
			const subject = S.drawing ? drawingSubject(o, ev) : null;
			const refuse = !!(S.held && !S.held.valid) || !!S.drag?.issues?.length;
			for (const it of ev.items) {
				const selected = isSel(it);
				const showGhost = it.suppressed && (S.sel?.repeatId === it.ref.repeatId || S.reveal);
				if (it.suppressed && !showGhost) continue;
				pickTable.push({ kind: 'item', item: it });
				const pick = pickTable.length;
				const f = finishOf(it.finish);
				const inDrawing = S.drawing && subject && (S.drawing.ref.kind === 'part' ? it.key === S.drawing.ref.id : it.ref.repeatId === S.drawing.ref.repeatId);
				items.push({
					mesh: it.mesh,
					model: itemMatrix(it),
					color: f.color,
					rough: f.rough,
					metal: f.metal,
					pick,
					ghost: showGhost || (S.drawing && !inDrawing),
					refuse: refuse && inDrawing,
					flags: (selected && !S.drawing ? 1 : 0) | (S.hoverPick === pick && !S.drawing ? 2 : 0) | (refuse && inDrawing ? 4 : 0),
				});
			}
			const b = A.objectBounds(o);
			focus = M.v3.scale(M.v3.add(b.min, b.max), 0.5);
			radius = Math.max(0.3, M.v3.len(M.v3.sub(b.max, b.min)) / 2);
			if (S.context === 'world') items.push(...contextItems(o));
		}
	}
	renderer?.render({ viewProj: V.viewProj, eye: V.eye, focus, radius, items, ground: S.workspace === 'world' || S.context === 'world' ? 'world' : 'mat', grid: S.workspace === 'world' ? 0 : 1, light: S.workspace === 'world' ? 'world' : S.light, edges: S.reading >= 2 || S.drawing ? 1 : 0.35 });
	ctx.save();
	drawMarks(ctx, V);
	ctx.restore();
	drawCompass(V);
}

/** World neighbours seen from the placement Studio was entered from, as quiet context. */
function contextItems(o) {
	const here = S.doc.world.find((w) => w.id === S.worldSel && w.objectId === o.id) || S.doc.world.find((w) => w.objectId === o.id);
	if (!here) return [];
	const inv = M.invert(M.compose(here.pos, [0, here.yaw, 0]));
	const out = [];
	for (const place of S.doc.world) {
		if (place.id === here.id) continue;
		const other = obj(place.objectId);
		const root = M.multiply(inv, M.compose(place.pos, [0, place.yaw, 0]));
		for (const it of evalOf(other).items) {
			if (it.suppressed) continue;
			const f = finishOf(it.finish);
			out.push({ mesh: it.mesh, model: M.multiply(root, itemMatrix(it)), color: f.color.map((c) => c * 0.85 + 0.12), rough: 0.9, metal: 0, pick: 0, ghost: true });
		}
	}
	return out;
}

function isSel(it) {
	const s = S.sel;
	if (!s) return false;
	if (s.kind === 'part') return it.key === s.id;
	if (s.kind === 'repeat') return it.ref.repeatId === s.repeatId;
	if (s.kind === 'member') return it.ref.repeatId === s.repeatId && it.ref.index === s.index;
	return false;
}

function pickAt(x, y) {
	if (!renderer) return null;
	if (dirty) draw();
	const id = renderer.pick(x, y);
	return id ? pickTable[id - 1] || null : null;
}

// ---------------------------------------------------------------------------
// Pointer

let press = null;
let orbit = null;

function local(e) {
	const r = marks.getBoundingClientRect();
	return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function withOffsets(e) {
	const p = local(e);
	return { offsetX: p.x, offsetY: p.y, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, button: e.button };
}

marks.addEventListener('contextmenu', (e) => e.preventDefault());

marks.addEventListener('pointerdown', (e) => {
	marks.focus({ preventScroll: true });
	const p = local(e);
	pointer = p;
	const ev = withOffsets(e);
	if (S.modal) {
		if (e.button === 0) confirmModal();
		else cancelModal();
		return;
	}
	if (e.button === 2) {
		if (S.drag) cancelDrag();
		else if (S.make) A.setMake(null);
		return;
	}
	if (e.button === 1 || (e.button === 0 && e.altKey)) {
		startOrbit(e, e.shiftKey || e.button === 1);
		return;
	}
	marks.setPointerCapture(e.pointerId);
	press = { x: p.x, y: p.y, moved: false, handle: null, target: null };

	if (S.workspace === 'studio' && S.make && S.make !== 'pierce') {
		draftDown(e, ev);
		return;
	}
	const hnd = hitHandle(p.x, p.y);
	if (hnd) {
		const reads = hnd.kind === 'slot' || hnd.kind === 'span' || hnd.kind === 'spacing-label';
		if (!reads && (hnd.down || hnd.click) && A.sharedBlocks()) {
			press = null;
			return;
		}
		if (hnd.down) {
			const ctl = hnd.down(ev);
			if (ctl) {
				S.drag = ctl;
				press.handle = hnd;
				marks.dataset.cursor = 'grabbing';
				hooks.render();
				return;
			}
			if (!hnd.click) {
				press = null;
				return;
			}
		}
		press.handle = hnd;
		return;
	}
	if (S.workspace === 'studio' && S.make === 'pierce' && S.drawing) {
		if (A.sharedBlocks()) return;
		const ctl = startPierce(ev);
		if (ctl) S.drag = ctl;
		return;
	}
	const hit = pickAt(p.x, p.y);
	press.target = hit;
	if (S.workspace === 'world') {
		if (hit) A.selectPlacement(hit.id);
		return;
	}
	if (hit?.kind === 'item') {
		const it = hit.item;
		if (S.drawing) {
			const subject = drawingSubject(obj(), evalOf(obj()));
			if (subject && (it.key === subject.key || it.ref.repeatId === S.drawing.ref.repeatId)) return;
		}
		const sel = it.ref.kind === 'part' ? { kind: 'part', id: it.key } : S.sel?.repeatId === it.ref.repeatId ? { kind: 'member', repeatId: it.ref.repeatId, index: it.ref.index } : { kind: 'repeat', repeatId: it.ref.repeatId };
		if (!A.select(sel)) {
			press = null;
			return;
		}
		if (it.ref.kind === 'part' && (S.tool === 'select' || S.tool === 'move')) press.bodyDrag = { item: it, base: obj() };
	}
});

marks.addEventListener('pointermove', (e) => {
	const p = local(e);
	pointer = p;
	const ev = withOffsets(e);
	if (orbit) return moveOrbit(e);
	if (S.modal) {
		updateModal(ev);
		return;
	}
	if (S.workspace === 'studio' && S.make && S.make !== 'pierce') {
		S.draftCursor = draftCursor(ev);
		if (press?.draftDrag) draftMove(ev);
		dirty = true;
		return;
	}
	if (press) {
		if (!press.moved && Math.hypot(p.x - press.x, p.y - press.y) > 4) {
			press.moved = true;
			if (!S.drag && !press.handle) {
				if (press.bodyDrag && !A.sharedBlocks()) S.drag = bodyDrag(press.bodyDrag, ev);
				else if (!press.bodyDrag) {
					startOrbit(e, e.shiftKey);
					press = null;
					return;
				}
			}
		}
		if (S.drag && press.moved) {
			S.drag.move(ev);
			dirty = true;
		}
		return;
	}
	if (S.drag) return;
	hover(p, ev);
});

marks.addEventListener('pointerup', (e) => {
	const p = local(e);
	if (orbit) return endOrbit(e);
	if (S.workspace === 'studio' && press?.draftDrag) {
		draftUp(withOffsets(e));
		press = null;
		return;
	}
	const pr = press;
	press = null;
	if (S.drag) {
		const d = S.drag;
		S.drag = null;
		if (pr?.moved || d.span === undefined) d.up(withOffsets(e));
		else d.up(withOffsets(e));
		marks.dataset.cursor = '';
		hooks.panels();
		dirty = true;
		if (pr && !pr.moved && pr.handle?.click) pr.handle.click();
		return;
	}
	if (!pr) return;
	if (!pr.moved && pr.handle?.click) {
		pr.handle.click();
		return;
	}
	if (!pr.moved && !pr.handle && !pr.target && S.workspace === 'studio') {
		if (S.drawing) {
			if (S.drawing.anchors.size || S.drawing.hole) {
				S.drawing.anchors.clear();
				S.drawing.hole = null;
				hooks.panels();
				dirty = true;
			}
		} else if (S.sel) A.select(null);
	}
	if (!pr.moved && !pr.target && S.workspace === 'world') A.selectPlacement(null);
	void p;
});

marks.addEventListener('pointercancel', () => {
	if (S.drag) cancelDrag();
	press = null;
	orbit = null;
});

marks.addEventListener('dblclick', (e) => {
	const p = local(e);
	const hnd = hitHandle(p.x, p.y);
	if (hnd?.dbl) {
		if (hnd.kind !== 'slot' && A.sharedBlocks()) return;
		hnd.dbl();
		return;
	}
	if (S.make) return;
	const hit = pickAt(p.x, p.y);
	if (S.workspace === 'world') {
		if (hit) A.stepIn();
		return;
	}
	if (hit?.kind === 'item' && !S.drawing) {
		const it = hit.item;
		A.openDrawing(it.ref.kind === 'part' ? { kind: 'part', id: it.key } : { kind: 'template', repeatId: it.ref.repeatId });
	} else if (!hit && S.drawing) A.closeDrawing();
});

marks.addEventListener(
	'wheel',
	(e) => {
		e.preventDefault();
		const k = Math.exp(M.clamp(e.deltaY, -120, 120) * 0.0016);
		S.cam.dist = M.clamp(S.cam.dist * k, 0.25, 14);
		dirty = true;
	},
	{ passive: false },
);

function hover(p, ev) {
	const hnd = hitHandle(p.x, p.y);
	const prev = S.hoverHandle;
	if (prev !== hnd) {
		prev?.leave?.();
		hnd?.enter?.();
		S.hoverHandle = hnd;
		dirty = true;
	}
	if (hnd) {
		marks.dataset.cursor = hnd.cursor || 'pointer';
		renderStatus(hnd.hint);
		if (S.hoverPick) {
			S.hoverPick = 0;
			dirty = true;
		}
		return;
	}
	if (S.make === 'pierce' && S.drawing) {
		pierceHover(ev);
		marks.dataset.cursor = 'crosshair';
		dirty = true;
		renderStatus(undefined);
		return;
	}
	const hit = pickAt(p.x, p.y);
	const id = hit ? pickTable.indexOf(hit) + 1 : 0;
	if (id !== S.hoverPick) {
		S.hoverPick = id;
		dirty = true;
	}
	marks.dataset.cursor = hit ? 'pointer' : '';
	if (hit?.kind === 'item') renderStatus(`${hit.item.name}${hit.item.suppressed ? ' (hidden slot)' : ''} · click to select · double-click to edit its ${hit.item.form.gen === 'revolve' ? 'meridian' : 'drawing'}${hit.item.ref.kind === 'part' ? ' · drag to move on the mat' : ''}`);
	else if (hit?.kind === 'placement') renderStatus(`${obj(S.doc.world.find((w) => w.id === hit.id).objectId).name} · click to select · double-click to edit in Studio`);
	else renderStatus(S.hint && S.hint.startsWith('Drag') ? '' : undefined);
	if (!hit) S.hint = '';
}

function startOrbit(e, pan) {
	marks.setPointerCapture(e.pointerId);
	orbit = { x: e.clientX, y: e.clientY, pan, cam: { ...S.cam, target: [...S.cam.target] } };
	marks.dataset.cursor = 'grabbing';
	S.tween = null;
}

function moveOrbit(e) {
	const dx = e.clientX - orbit.x;
	const dy = e.clientY - orbit.y;
	if (orbit.pan || e.shiftKey) {
		const right = [Math.cos(S.cam.yaw), 0, -Math.sin(S.cam.yaw)];
		const up = [-Math.sin(S.cam.pitch) * Math.sin(S.cam.yaw), Math.cos(S.cam.pitch), -Math.sin(S.cam.pitch) * Math.cos(S.cam.yaw)];
		const k = V ? V.mpp : 0.002;
		S.cam.target = M.v3.add(orbit.cam.target, M.v3.add(M.v3.scale(right, -dx * k), M.v3.scale(up, dy * k)));
	} else {
		S.cam.yaw = orbit.cam.yaw - dx * 0.0065;
		S.cam.pitch = M.clamp(orbit.cam.pitch + dy * 0.0055, -1.5, 1.5);
		if (S.cam.ortho && !S.facing && Math.hypot(dx, dy) > 6) S.cam.ortho = false;
		if (S.facing && Math.hypot(dx, dy) > 6) {
			S.facing = false;
			S.cam.ortho = false;
			hooks.panels();
		}
	}
	dirty = true;
}

function endOrbit() {
	orbit = null;
	marks.dataset.cursor = '';
	emit('orbit');
}

function cancelDrag() {
	const d = S.drag;
	S.drag = null;
	d?.cancel?.();
	S.preview = null;
	showOperation(null);
	emit('cancel');
	dirty = true;
	hooks.panels();
}

// ---------------------------------------------------------------------------
// Body drag: a part slides on the mat. The drag plane is horizontal at the
// height of the grabbed point (nearest point on the part's vertical axis), so
// the place under the pointer stays under the pointer.

function bodyDrag({ item, base }, e) {
	const grab = lineT(item.pos, [0, 1, 0], press.x, press.y);
	const y = item.pos[1] + Math.max(-2, Math.min(2, grab));
	const ray0 = screenRay(V, press.x, press.y);
	const h0 = M.rayPlane(ray0.origin, ray0.dir, [0, y, 0], [0, 1, 0]) || M.rayPlane(ray0.origin, ray0.dir, [0, y, 0], [0, -1, 0]);
	if (!h0) return null;
	const part = D.partOf(base, item.key);
	let last = null;
	return {
		move(ev) {
			const ray = screenRay(V, ev.offsetX, ev.offsetY);
			const hit = M.rayPlane(ray.origin, ray.dir, [0, y, 0], [0, 1, 0]) || M.rayPlane(ray.origin, ray.dir, [0, y, 0], [0, -1, 0]);
			if (!hit) return;
			const step = snapStep(ev, 0.01);
			const dx = snapped(hit[0] - h0[0], step);
			const dz = snapped(hit[2] - h0[2], step);
			last = D.setPose(base, item.key, [item.pos[0] + dx, item.pos[1], item.pos[2] + dz], part.rot, `Move ${part.name}`);
			S.preview = last.ok ? { obj: last.obj } : null;
			showOperation(`Move ${part.name}`, `${dx >= 0 ? '+' : ''}${dx.toFixed(3)}, ${dz >= 0 ? '+' : ''}${dz.toFixed(3)}`, 'X, Z on the mat · G for an axis · Ctrl inverts snapping', last.ok ? undefined : last.message);
		},
		up() {
			showOperation(null);
			S.preview = null;
			if (!last) return;
			if (commit(last)) emit('body-moved');
		},
		cancel() {
			showOperation(null);
			S.preview = null;
		},
	};
}

// ---------------------------------------------------------------------------
// Drafting a new drawing on a sheet

function draftCursor(ev) {
	const uv = draftUV(ev);
	if (!uv) return null;
	if (S.make === 'turn' && Math.abs(uv[0]) < 0.012) uv[0] = 0;
	if (S.make === 'turn' && uv[0] < 0) uv[0] = 0;
	return uv;
}

function draftDown(e, ev) {
	if (S.sheet === 'face' && !S.faceSheet) {
		captureFace(ev);
		press = null;
		return;
	}
	const uv = draftCursor(ev);
	if (!uv) return;
	if (S.make === 'outline' || S.make === 'turn') {
		if (!S.draft) S.draft = { kind: 'outline', points: [uv] };
		else {
			const first = S.draft.points[0];
			const close = projectSheet(first);
			const onFirst = Math.hypot(uv[0] - first[0], uv[1] - first[1]) < 0.0009 || (close && Math.hypot(close[0] - ev.offsetX, close[1] - ev.offsetY) < 14);
			if (S.draft.points.length >= 3 && onFirst) {
				A.finishDraft(S.draft.points, S.make === 'turn' ? 'turn' : 'outline');
			} else {
				const lastP = S.draft.points[S.draft.points.length - 1];
				if (Math.hypot(uv[0] - lastP[0], uv[1] - lastP[1]) > 0.0009) S.draft.points.push(uv);
			}
		}
		emit('draft-point');
		press = null;
	} else {
		S.draft = { kind: S.make, start: uv };
		press.draftDrag = true;
	}
	dirty = true;
}

function projectSheet(uv) {
	const sh = draftSheet();
	return project(V, M.v3.add(sh.origin, M.v3.add(M.v3.scale(sh.u, uv[0]), M.v3.scale(sh.v, uv[1]))));
}

function draftMove(ev) {
	S.draftCursor = draftCursor(ev);
	dirty = true;
}

function draftUp(ev) {
	const d = S.draft;
	const cur = draftCursor(ev) || S.draftCursor;
	if (!d || !cur) return;
	if (d.kind === 'rect') {
		const [u0, v0] = d.start;
		if (Math.abs(cur[0] - u0) < 0.005 || Math.abs(cur[1] - v0) < 0.005) {
			S.draft = null;
			toast('Drag to size the rectangle.');
			return;
		}
		A.finishDraft([[u0, v0], [cur[0], v0], [cur[0], cur[1]], [u0, cur[1]]], 'rect');
	} else if (d.kind === 'round') {
		const r = Math.hypot(cur[0] - d.start[0], cur[1] - d.start[1]);
		if (r < 0.005) {
			S.draft = null;
			toast('Drag out the radius.');
			return;
		}
		const pts = [];
		for (let i = 0; i < 8; i += 1) {
			const t = (i / 8) * Math.PI * 2;
			pts.push([d.start[0] + Math.cos(t) * r, d.start[1] + Math.sin(t) * r]);
		}
		A.finishDraft(pts, 'round');
	}
	dirty = true;
}

/** On a face: capture the sheet once from the face under the pointer (it does not stay linked). */
function captureFace(ev) {
	const hit = pickAt(ev.offsetX, ev.offsetY);
	if (hit?.kind !== 'item') {
		toast('Click a face of a part to capture the sheet there.');
		return;
	}
	const it = hit.item;
	// The face-sheet envelope: planar faces only. A turned surface is curved.
	if (it.form.gen === 'revolve') return refusal({ code: 'face-curved', message: `${it.name} is turned: its faces are curved, and a sheet needs a flat face. Use the Standing sheet beside its axis.` });
	const m = itemMatrix(it);
	const inv = M.invert(m);
	const ray = screenRay(V, ev.offsetX, ev.offsetY);
	const o = M.transformPoint(inv, ray.origin).slice(0, 3);
	const d = M.transformDir(inv, ray.dir);
	const b = it.mesh.bounds;
	let best = null;
	for (let i = 0; i < 3; i += 1) {
		for (const side of [0, 1]) {
			const plane = side ? b.max[i] : b.min[i];
			if (Math.abs(d[i]) < 1e-9) continue;
			const t = (plane - o[i]) / d[i];
			if (t <= 0) continue;
			const p = M.v3.add(o, M.v3.scale(d, t));
			const inside = [0, 1, 2].every((j) => j === i || (p[j] >= b.min[j] - 1e-6 && p[j] <= b.max[j] + 1e-6));
			if (inside && (!best || t < best.t)) best = { t, i, side, p };
		}
	}
	if (!best) return;
	const nLocal = [0, 0, 0];
	nLocal[best.i] = best.side ? 1 : -1;
	const centreLocal = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
	centreLocal[best.i] = best.side ? b.max[best.i] : b.min[best.i];
	const nW = M.v3.norm(M.transformDir(m, nLocal));
	const origin = M.transformPoint(m, centreLocal).slice(0, 3);
	// A level face resolves to a plan sheet; an upright face to an elevation
	// sheet turned by its exact yaw. A leaning face would need a full part
	// rotation, which the landed source admits for parts but not for an object
	// root, so the specimen states it rather than tilting the sheet.
	let sheet;
	if (Math.abs(nW[1]) > 0.985) sheet = { plane: 'plan', yaw: 0, u: [1, 0, 0], v: [0, 0, 1], n: [0, Math.sign(nW[1]), 0] };
	else if (Math.abs(nW[1]) > 0.02) return refusal({ code: 'face-leaning', message: `This face of ${it.name} leans. A sheet on it needs a full part rotation: production can admit that for a part, not for a whole object. Choose a level or upright face.` });
	else {
		const yaw = Math.atan2(nW[0], nW[2]);
		const R = M.compose([0, 0, 0], [0, yaw, 0]);
		sheet = { plane: 'elevation', yaw, u: M.transformDir(R, [1, 0, 0]), v: [0, 1, 0], n: M.transformDir(R, [0, 0, 1]) };
	}
	S.faceSheet = { ...sheet, origin, partOrigin: origin, label: `Face of ${it.name} (captured)` };
	toast(`Sheet captured on ${it.name}. Draw on it; the new part stays where it is if ${it.name} later moves.`);
	emit('face-captured');
	hooks.panels();
	dirty = true;
}

// ---------------------------------------------------------------------------
// Modal transforms: G (move), R (rotate), S (size), E (push)

function subjectRef() {
	if (S.drawing) return S.drawing.ref;
	const s = S.sel;
	if (s?.kind === 'part') return { kind: 'part', id: s.id };
	if (s?.kind === 'repeat' || s?.kind === 'member') return { kind: 'template', repeatId: s.repeatId };
	const o = obj();
	if (o?.kind === 'form') return { kind: 'part', id: o.parts[0].id };
	return null;
}

function beginModal(kind, e, opts = {}) {
	if (S.workspace !== 'studio' || !obj()) return;
	if (S.held) return A.heldBlocks();
	if (A.sharedBlocks()) return;
	const ref = subjectRef();
	if (!ref) return toast('Select a part first.');
	const o = obj();
	const ev = evalOf(o);
	const item = ref.kind === 'part' ? ev.items.find((it) => it.key === ref.id) : ev.items.find((it) => it.ref.repeatId === ref.repeatId && !it.suppressed);
	if ((kind === 'move' || kind === 'rotate') && ref.kind !== 'part') {
		refusal({ code: 'repeat-member', message: 'Repeat members follow their rail. Drag slot 2 for spacing, or release a member to move it by hand.' });
		return;
	}
	const form = D.formAt(o, ref);
	if (kind === 'push') {
		if (form.gen !== 'extrude') return toast('A turned form has no Push depth: drag its meridian instead.');
		const axis = form.plane === 'plan' ? 'y' : 'z';
		const b = ref.kind === 'part' ? D.bindingFor(o, 'part', ref.id, `size-${axis}`) : D.bindingFor(o, 'template', ref.repeatId, `size-${axis}`);
		if (b) return refusal({ code: 'port-bound', message: `${D.paramName(o, b)} drives this ${D.PORT_WORDS[`size-${axis}`]}. Untie it to push by hand, or change ${D.paramName(o, b)}.` });
	}
	const start = e && e.offsetX !== undefined ? { x: e.offsetX, y: e.offsetY } : { ...pointer };
	S.modal = { kind, ref, item, base: o, axis: opts.axis || (kind === 'rotate' ? 'y' : kind === 'push' ? null : null), typed: '', start, last: null, viaHandle: !!opts.viaHandle };
	if (opts.viaHandle) press = null;
	emit(`modal-${kind}`);
	updateModal({ offsetX: start.x, offsetY: start.y });
	hooks.panels();
}

function pivotScreen(m) {
	return project(V, m.item.pos) || [V.w / 2, V.h / 2];
}

function lineT(origin, dir, x, y) {
	const ray = screenRay(V, x, y);
	const w0 = M.v3.sub(origin, ray.origin);
	const a = M.v3.dot(dir, dir);
	const b = M.v3.dot(dir, ray.dir);
	const c = M.v3.dot(ray.dir, ray.dir);
	const d = M.v3.dot(dir, w0);
	const e = M.v3.dot(ray.dir, w0);
	const den = a * c - b * b;
	return Math.abs(den) < 1e-9 ? 0 : (b * e - c * d) / den;
}

const AX = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

function updateModal(ev) {
	const m = S.modal;
	if (!m) return;
	const x = ev.offsetX ?? pointer.x;
	const y = ev.offsetY ?? pointer.y;
	const typed = m.typed !== '' && m.typed !== '-' && m.typed !== '.' ? parseFloat(m.typed) : null;
	const o = m.base;
	const part = m.ref.kind === 'part' ? D.partOf(o, m.ref.id) : null;
	let res = null;
	let value = null;
	let unit = 'm';
	let detail = '';
	if (m.kind === 'move') {
		const pos0 = m.item.pos;
		let delta = [0, 0, 0];
		if (m.axis) {
			const i = 'xyz'.indexOf(m.axis);
			let t = typed;
			if (t === null) {
				t = lineT(pos0, AX[m.axis], x, y) - lineT(pos0, AX[m.axis], m.start.x, m.start.y);
				t = snapped(t, snapStep(ev, 0.005));
			}
			delta[i] = t;
			value = t;
			detail = `along ${m.axis.toUpperCase()}${typed !== null ? ' · typed' : ''}`;
		} else {
			const r0 = screenRay(V, m.start.x, m.start.y);
			const r1 = screenRay(V, x, y);
			const h0 = M.rayPlane(r0.origin, r0.dir, pos0, [0, 1, 0]) || M.rayPlane(r0.origin, r0.dir, pos0, [0, -1, 0]);
			const h1 = M.rayPlane(r1.origin, r1.dir, pos0, [0, 1, 0]) || M.rayPlane(r1.origin, r1.dir, pos0, [0, -1, 0]);
			if (h0 && h1) delta = [snapped(h1[0] - h0[0], snapStep(ev, 0.005)), 0, snapped(h1[2] - h0[2], snapStep(ev, 0.005))];
			value = Math.hypot(delta[0], delta[2]);
			detail = 'on the mat · X Y Z constrain';
		}
		res = D.setPose(o, m.ref.id, M.v3.add(pos0, delta), part.rot, `Move ${part.name}${m.axis ? ` ${m.axis.toUpperCase()} ${delta['xyz'.indexOf(m.axis)].toFixed(3)} m` : ''}`);
		m.delta = delta;
	} else if (m.kind === 'rotate') {
		const i = 'xyz'.indexOf(m.axis || 'y');
		const c = pivotScreen(m);
		let ang = typed !== null ? typed : (-(Math.atan2(y - c[1], x - c[0]) - Math.atan2(m.start.y - c[1], m.start.x - c[0])) * 180) / Math.PI;
		if (typed === null) {
			while (ang > 180) ang -= 360;
			while (ang < -180) ang += 360;
			const step = snapStep(ev, 15) ? (ev.shiftKey ? 5 : 15) : 0;
			ang = snapped(ang, step);
		}
		const rot = [...part.rot];
		rot[i] = part.rot[i] + (ang * Math.PI) / 180;
		res = D.setPose(o, m.ref.id, m.item.pos, rot, `Rotate ${part.name} ${(m.axis || 'y').toUpperCase()} ${ang.toFixed(1)}°`);
		value = ang;
		unit = '°';
		detail = `about ${(m.axis || 'y').toUpperCase()}${typed !== null ? ' · typed' : ' · 15° steps'}`;
	} else if (m.kind === 'scale') {
		const c = pivotScreen(m);
		let f = typed !== null ? typed : Math.hypot(x - c[0], y - c[1]) / Math.max(8, Math.hypot(m.start.x - c[0], m.start.y - c[1]));
		if (typed === null) f = snapped(f, snapStep(ev, 0.05) ? (ev.shiftKey ? 0.01 : 0.05) : 0) || f;
		f = Math.max(0.01, f);
		const b = m.item.mesh.bounds;
		const axes = m.axis ? [m.axis] : ['x', 'y', 'z'];
		res = { ok: true, obj: o };
		for (const a of axes) {
			const i = 'xyz'.indexOf(a);
			res = D.setSize(res.obj, m.ref, a, (b.max[i] - b.min[i]) * f);
			if (!res.ok) break;
		}
		if (res.ok) res.label = `Size ×${f.toFixed(2)}${m.axis ? ` ${m.axis.toUpperCase()}` : ''}`;
		value = f;
		unit = '×';
		detail = m.axis ? `${D.PORT_WORDS[`size-${m.axis}`]} only` : 'proportional · X Y Z for one axis';
	} else if (m.kind === 'push') {
		const form = D.formAt(o, m.ref);
		const si = form.plane === 'plan' ? 1 : 2;
		const depth0 = form.extent * form.scale[si];
		let depth = typed;
		if (depth === null) {
			const n = M.v3.norm(M.transformDir(itemMatrix(m.item), form.plane === 'plan' ? [0, 1, 0] : [0, 0, 1]));
			const t = lineT(m.item.pos, n, x, y) - lineT(m.item.pos, n, m.start.x, m.start.y);
			depth = snapped(depth0 + t, snapStep(ev, 0.005));
		}
		depth = Math.max(0.001, depth);
		res = D.setExtent(o, m.ref, depth / form.scale[si]);
		value = depth;
		detail = typed !== null ? 'typed depth' : 'drag or type a depth';
	}
	m.last = res;
	m.value = value;
	m.unit = unit;
	S.preview = res?.ok ? { obj: res.obj } : null;
	const title = { move: 'Move', rotate: 'Rotate', scale: 'Size', push: 'Push' }[m.kind];
	showOperation(title, m.typed !== '' ? `${m.typed}▏` : value === null ? '—' : unit === '°' ? `${value.toFixed(1)}°` : unit === '×' ? `×${value.toFixed(2)}` : `${value.toFixed(3)} m`, detail, res && !res.ok ? res.message : undefined);
	dirty = true;
}

function confirmModal() {
	const m = S.modal;
	if (!m) return;
	S.modal = null;
	S.preview = null;
	showOperation(null);
	const res = m.last;
	if (!res) return;
	if (!res.ok) {
		refusal(res);
		hooks.panels();
		return;
	}
	const base = m.base;
	const ref = m.ref;
	let last = null;
	if (m.kind === 'move' && m.axis) {
		const i = 'xyz'.indexOf(m.axis);
		const part = D.partOf(base, ref.id);
		last = { label: `Move ${m.axis.toUpperCase()}`, value: m.value, unit: 'm', redo: (v) => { const d = [0, 0, 0]; d[i] = v; return D.setPose(base, ref.id, M.v3.add(m.item.pos, d), part.rot, `Move ${part.name} ${m.axis.toUpperCase()} ${v.toFixed(3)} m`); } };
	} else if (m.kind === 'rotate') {
		const i = 'xyz'.indexOf(m.axis || 'y');
		const part = D.partOf(base, ref.id);
		last = { label: `Rotate ${(m.axis || 'y').toUpperCase()}`, value: m.value, unit: '°', redo: (v) => { const r = [...part.rot]; r[i] += (v * Math.PI) / 180; return D.setPose(base, ref.id, m.item.pos, r, `Rotate ${part.name} ${v.toFixed(1)}°`); } };
	} else if (m.kind === 'scale') {
		const b = m.item.mesh.bounds;
		const axes = m.axis ? [m.axis] : ['x', 'y', 'z'];
		last = { label: 'Size factor', value: m.value, unit: '×', redo: (f) => { let r = { ok: true, obj: base }; for (const a of axes) { const i = 'xyz'.indexOf(a); r = D.setSize(r.obj, ref, a, (b.max[i] - b.min[i]) * f); if (!r.ok) return r; } r.label = `Size ×${f.toFixed(2)}`; return r; } };
	} else if (m.kind === 'push') {
		const form = D.formAt(base, ref);
		const si = form.plane === 'plan' ? 1 : 2;
		last = { label: 'Push depth', value: m.value, unit: 'm', redo: (v) => D.setExtent(base, ref, v / form.scale[si]) };
	}
	if (commit(res, { last })) emit(m.kind === 'push' ? 'push' : `modal-${m.kind}-done`, { axis: m.axis });
}

function cancelModal() {
	if (!S.modal) return;
	S.modal = null;
	S.preview = null;
	showOperation(null);
	emit('cancel');
	hooks.panels();
	dirty = true;
}

function modalKey(e) {
	const m = S.modal;
	const k = e.key;
	if (k === 'Escape') return cancelModal();
	if (k === 'Enter') return confirmModal();
	if (/^[xyz]$/i.test(k) && m.kind !== 'push') {
		const a = k.toLowerCase();
		m.axis = m.axis === a && m.kind !== 'rotate' ? null : a;
		m.typed = '';
	} else if (/^[0-9]$/.test(k) || (k === '.' && !m.typed.includes('.')) || (k === '-' && m.typed === '')) {
		m.typed += k;
	} else if (k === 'Backspace') {
		m.typed = m.typed.slice(0, -1);
	} else return;
	e.preventDefault();
	updateModal({ offsetX: pointer.x, offsetY: pointer.y, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey });
}

// ---------------------------------------------------------------------------
// Keyboard

function typing(e) {
	const t = e.target;
	return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

document.addEventListener('keydown', (e) => {
	if (typing(e)) return;
	const mod = e.metaKey || e.ctrlKey;
	const k = e.key;
	if (mod && (k === 'z' || k === 'Z')) {
		e.preventDefault();
		if (S.modal) cancelModal();
		if (e.shiftKey) redo();
		else undo();
		return;
	}
	if (mod && (k === 'y' || k === 'Y')) {
		e.preventDefault();
		redo();
		return;
	}
	if (mod && (k === 's' || k === 'S')) {
		e.preventDefault();
		A.saveProject();
		return;
	}
	if (S.modal) return modalKey(e);
	const onStage = document.activeElement === marks || document.activeElement === document.body;
	if (k === 'Escape') {
		if (document.getElementById('intent')) return document.getElementById('intent').remove();
		if (S.drag) return cancelDrag();
		if (S.held) return discardHeld();
		if (S.draft) {
			S.draft = null;
			dirty = true;
			return;
		}
		if (S.facing && !S.make) return A.standBack();
		if (S.inspect) return A.returnToConstruction();
		return A.stepOut();
	}
	if (k === 'Enter' && (onStage || e.target.closest?.('.app') === null)) {
		if (S.held) return A.acceptHeld();
		if (S.draft?.points && S.draft.points.length >= 3) return A.finishDraft(S.draft.points, S.make === 'turn' ? 'turn' : 'outline');
		if (!onStage) return;
		e.preventDefault();
		return A.stepIn();
	}
	if (e.code?.startsWith('Numpad') || ['Home'].includes(k)) {
		const map = { Numpad1: 'front', Numpad3: 'right', Numpad7: 'top' };
		if (e.code === 'Numpad7' && e.shiftKey) {
			e.preventDefault();
			return S.facing ? A.standBack() : A.faceSheet();
		}
		if (map[e.code]) {
			e.preventDefault();
			return A.viewAxis(map[e.code], mod);
		}
		if (e.code === 'Numpad5') return A.toggleOrtho();
		if (e.code === 'NumpadDecimal') return A.frameSelection();
		if (k === 'Home') {
			e.preventDefault();
			return A.frameAll();
		}
	}
	if (!onStage && !['Delete', 'Backspace'].includes(k)) {
		if (e.target.closest?.('.inspector, .workbench, .topbar, .workspace, .journeys')) return;
	}
	if (e.altKey && /^Digit[1-4]$/.test(e.code)) {
		e.preventDefault();
		return A.setReading(Number(e.code.slice(5)));
	}
	if (k === 'Delete' || k === 'Backspace') {
		if (e.target.closest?.('.inspector, .workbench, .journeys') && document.activeElement !== marks) return;
		e.preventDefault();
		if (S.draft?.points) {
			S.draft.points.pop();
			if (!S.draft.points.length) S.draft = null;
			dirty = true;
			return;
		}
		if (S.drawing) {
			if (A.sharedBlocks()) return;
			return deleteSelectionInDrawing();
		}
		return A.removeSelected();
	}
	if (e.altKey || mod) return;
	if (k.startsWith('Arrow')) {
		const dx = k === 'ArrowRight' ? 1 : k === 'ArrowLeft' ? -1 : 0;
		const dy = k === 'ArrowUp' ? 1 : k === 'ArrowDown' ? -1 : 0;
		if (S.drawing && (S.drawing.anchors.size || S.drawing.hole)) {
			e.preventDefault();
			if (A.sharedBlocks()) return;
			const step = e.shiftKey ? 0.001 : 0.005;
			nudgeAnchors(dx * step, dy * step);
			emit('nudge');
			return;
		}
		if (onStage) {
			e.preventDefault();
			S.tween = null;
			S.cam.yaw -= dx * 0.09;
			S.cam.pitch = M.clamp(S.cam.pitch + dy * 0.07, -1.5, 1.5);
			dirty = true;
		}
		return;
	}
	if (S.workspace !== 'studio') return;
	const lower = k.toLowerCase();
	if (lower === 'g') return beginModal('move');
	if (lower === 'r') return beginModal('rotate');
	if (lower === 's') return beginModal('scale');
	if (lower === 'e') return beginModal('push');
	if (lower === 'q') return A.setTool('select');
	if (lower === 'f') return A.frameSelection();
	if (lower === 'd' && e.shiftKey) return A.duplicateSelected();
});

// ---------------------------------------------------------------------------
// Start

initPanels();
initJourneys();
resize();
requestAnimationFrame(loop);
const params = new URLSearchParams(location.search);
if (params.get('journey')) hooks.startJourney?.(params.get('journey'), params.get('step'));
if (location.hash === '#journeys') hooks.toggleJourneys?.(true);
const liveHandles = () => liveHandlesRef;
// Review/debug handle: state, actions and the live Stage handles in page coordinates.
window.__studio = {
	S,
	A,
	D,
	hooks,
	handles: (kind) => {
		const r = marks.getBoundingClientRect();
		return liveHandles()
			.filter((hd) => !kind || hd.kind === kind)
			.map((hd) => ({ kind: hd.kind, x: Math.round((hd.rect ? hd.rect.x + hd.rect.w / 2 : hd.x) + r.left), y: Math.round((hd.rect ? hd.rect.y + hd.rect.h / 2 : hd.y) + r.top), hint: hd.hint }));
	},
	toPage: (p) => {
		const q = V && project(V, p);
		const r = marks.getBoundingClientRect();
		return q ? [Math.round(q[0] + r.left), Math.round(q[1] + r.top)] : null;
	},
};

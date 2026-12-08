// Object Studio specimen · commands. Every user intent the panels, keys and
// journeys can express lands here, so one gesture and its keyboard or panel
// equivalent always do the same thing.

import * as G from './geometry.js';
import * as M from './math.js';
import * as D from './model.js';
import { S, hooks, obj, evalOf, commit, commitDoc, emit, toast, refusal, discardHeld, undo, redo, tweenCam, frameBox, validateSelection } from './state.js';
import { itemMatrix, sheetFrame, drawingSubject } from './marks.js';

// ---------------------------------------------------------------------------
// Guards

/** A held attempt blocks selection change and leaving; the banner pulses. */
export function heldBlocks(what = 'Repair or discard the held attempt first.') {
	if (!S.held) return false;
	const el = document.getElementById('held');
	el.classList.remove('pulse');
	void el.offsetWidth;
	el.classList.add('pulse');
	if (what) toast(what, 'refused');
	emit('held-blocked');
	return true;
}

/** Shared definitions refuse edits until this placement is made independent. */
export function sharedBlocks() {
	const o = obj();
	if (!o || o.uses <= 1) return false;
	refusal({ code: 'shared-definition', message: `${o.uses} placements share ${o.name}. Make this placement independent to edit it.` });
	const el = document.getElementById('shared-banner');
	if (el) {
		el.classList.remove('pulse');
		void el.offsetWidth;
		el.classList.add('pulse');
	}
	return true;
}

// ---------------------------------------------------------------------------
// Selection and scope

export function select(sel, opts = {}) {
	const same = JSON.stringify(sel) === JSON.stringify(S.sel);
	if (!same && heldBlocks()) return false;
	if (S.drawing && !opts.keepDrawing && !same) {
		const r = S.drawing.ref;
		const stays = sel && ((r.kind === 'part' && sel.kind === 'part' && sel.id === r.id) || (r.kind === 'template' && sel.repeatId === r.repeatId));
		if (!stays) closeDrawing(true);
	}
	S.sel = sel;
	// Choosing something on the Stage or in Parts dismisses the measure inspector.
	if (!same && sel) S.measure = null;
	emit('select', { sel });
	hooks.panels();
	hooks.render();
	return true;
}

export function selectMeasure(id) {
	S.measure = S.measure === id ? null : id;
	emit('measure-selected');
	hooks.panels();
	hooks.render();
}

export function openDrawing(ref) {
	if (heldBlocks()) return;
	const o = obj();
	if (!o || !D.formAt(o, ref)) return;
	// Opening a drawing is itself the way back from inspecting appearance.
	if (S.inspect) returnToConstruction(true);
	// The drawing is a focused editing context: it stays open across many accepted
	// gestures, each of which is its own transaction and its own Undo step.
	S.drawing = { ref, anchors: new Set(), hole: null, split: { u: null, v: null }, visitFrom: S.history.cursor };
	if (ref.kind === 'part') S.sel = { kind: 'part', id: ref.id };
	else if (S.sel?.repeatId !== ref.repeatId) S.sel = { kind: 'repeat', repeatId: ref.repeatId };
	S.make = null;
	S.tool = 'select';
	// Step in: frame the drawing's subject (a repeat frames its first member).
	const b = objectBounds(o, (it) => (ref.kind === 'part' ? it.key === ref.id : it.ref.repeatId === ref.repeatId && it.ref.index === 0));
	// Leave room around the subject for its dimensions, sheet label and seam.
	const pad = b.max.map((x, i) => (x - b.min[i]) * 0.12);
	frameBox(b.min.map((x, i) => x - pad[i]), b.max.map((x, i) => x + pad[i]));
	emit('drawing-open');
	hooks.panels();
	hooks.render();
}

export function closeDrawing(silent = false) {
	if (!S.drawing) return true;
	if (heldBlocks('Repair or discard the held attempt before leaving the drawing.')) return false;
	S.drawing = null;
	if (S.make === 'pierce') S.make = null;
	if (S.facing) standBack();
	if (!silent) emit('drawing-closed');
	hooks.panels();
	hooks.render();
	return true;
}

/** Enter steps in: World → object, object → first part, part → its drawing. */
export function stepIn() {
	if (S.workspace === 'world') {
		const p = S.doc.world.find((w) => w.id === S.worldSel);
		if (p) enterStudio(p.objectId, p.id);
		return;
	}
	const o = obj();
	if (!o) return;
	const s = S.sel;
	if (!s) {
		if (o.kind === 'form') return select({ kind: 'part', id: o.parts[0].id });
		return select(o.parts[0] ? { kind: 'part', id: o.parts[0].id } : { kind: 'repeat', repeatId: o.repeats[0].id });
	}
	if (S.drawing) return;
	if (s.kind === 'part') return openDrawing({ kind: 'part', id: s.id });
	if (s.kind === 'repeat' || s.kind === 'member') return openDrawing({ kind: 'template', repeatId: s.repeatId });
}

/** Esc steps out one scope after cancelling anything in progress. */
export function stepOut() {
	if (S.held) return discardHeld();
	if (S.make) return setMake(null);
	if (S.drawing) {
		if (S.drawing.anchors.size || S.drawing.hole) {
			S.drawing.anchors.clear();
			S.drawing.hole = null;
			hooks.panels();
			hooks.render();
			return;
		}
		return closeDrawing();
	}
	if (S.measure) {
		S.measure = null;
		hooks.panels();
		hooks.render();
		return;
	}
	if (S.sel) {
		if (S.sel.kind === 'member') return select({ kind: 'repeat', repeatId: S.sel.repeatId });
		return select(null);
	}
	toast('This is the object. Back to World is in the scope path, or in Leave or keep….');
}

// ---------------------------------------------------------------------------
// Workspaces and lifecycle

const WORLD_CAM = { yaw: 0.6, pitch: 0.5, dist: 4.4, target: [0.5, 0.35, 0.1], ortho: false, fov: (34 * Math.PI) / 180 };
let worldCam = { ...WORLD_CAM, target: [...WORLD_CAM.target] };

/** Specimen reset: back in World with the room framed. */
export function resetCameras() {
	worldCam = { ...WORLD_CAM, target: [...WORLD_CAM.target] };
	studioCam = null;
	S.tween = null;
	S.workspace = 'world';
	S.objectId = null;
	S.cam = { ...WORLD_CAM, target: [...WORLD_CAM.target] };
}
let studioCam = null;

hooks.reframe = (from) => {
	if (from === 'world') worldCam = { ...S.cam, target: [...S.cam.target] };
	if (S.workspace === 'world') return tweenCam({ ...worldCam, target: [...worldCam.target] });
	const o = obj();
	if (!o) return;
	const b = objectBounds(o);
	frameBox(b.min, b.max, { yaw: 0.72, pitch: 0.42, ortho: false });
};

export function objectBounds(o, only = null) {
	const ev = evalOf(o);
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (const it of ev.items) {
		if (it.suppressed || (only && !only(it))) continue;
		const m = itemMatrix(it);
		const b = it.mesh.bounds;
		for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) {
			const p = M.transformPoint(m, [x, y, z]);
			for (let i = 0; i < 3; i += 1) {
				min[i] = Math.min(min[i], p[i]);
				max[i] = Math.max(max[i], p[i]);
			}
		}
	}
	if (!Number.isFinite(min[0])) return { min: [-0.3, 0, -0.3], max: [0.3, 0.4, 0.3] };
	return { min, max };
}

export function enterStudio(objectId, placementId = null) {
	if (S.workspace === 'world') worldCam = { ...S.cam, target: [...S.cam.target] };
	S.workspace = 'studio';
	S.objectId = objectId;
	S.worldSel = placementId;
	S.sel = null;
	S.drawing = null;
	S.make = null;
	S.measure = null;
	S.preview = null;
	S.cam.ortho = false;
	S.facing = false;
	if (objectId) {
		const b = objectBounds(obj());
		S.cam.yaw = 0.72;
		S.cam.pitch = 0.42;
		frameBox(b.min, b.max, { yaw: 0.72, pitch: 0.42, ortho: false });
	} else {
		S.tween = null;
		S.cam = { ...S.cam, yaw: 0.6, pitch: 0.75, dist: 1.6, target: [0, 0, 0], ortho: false };
	}
	emit('to-studio');
	hooks.panels();
	hooks.render();
}

export function toWorld() {
	if (heldBlocks('Repair or discard the held attempt before going back to World.')) return;
	if (S.draft) S.draft = null;
	const o = obj();
	if (o && o.uses === 0) {
		// A new object is placed where Studio was entered from, as one World entry.
		const id = D.freshId('ent');
		commitDoc(`Place ${o.name} in World`, (doc) => doc.world.push({ id, objectId: o.id, pos: [0.1, 0, 0.9], yaw: 0 }));
		S.doc.objects[o.id].uses = 1;
		S.history.entries[S.history.cursor - 1].after.doc.objects[o.id].uses = 1;
		S.worldSel = id;
	}
	studioCam = { ...S.cam, target: [...S.cam.target] };
	S.workspace = 'world';
	S.drawing = null;
	S.make = null;
	S.sel = null;
	S.measure = null;
	S.facing = false;
	S.tween = null;
	S.cam = { ...worldCam, target: [...worldCam.target] };
	emit('to-world');
	hooks.panels();
	hooks.render();
}

export function selectPlacement(id) {
	S.worldSel = id;
	emit('world-select');
	hooks.panels();
	hooks.render();
}

export function newObject() {
	if (heldBlocks()) return;
	if (S.workspace === 'world') worldCam = { ...S.cam, target: [...S.cam.target] };
	S.workspace = 'studio';
	S.objectId = null;
	S.sel = null;
	S.drawing = null;
	S.measure = null;
	S.sheet = 'ground';
	S.make = 'outline';
	S.draft = null;
	S.tween = null;
	S.cam = { ...S.cam, yaw: 0.55, pitch: 0.82, dist: 1.5, target: [0, 0, 0], ortho: false };
	emit('new-object');
	hooks.panels();
	hooks.render();
}

export function saveProject() {
	if (heldBlocks('Repair or discard the held attempt before saving.')) return;
	S.savedCursor = S.history.cursor;
	toast(`Saved ${S.doc.project} · every accepted change is written; Undo still reaches back.`);
	emit('saved');
	hooks.panels();
}

export function saveSnapshot() {
	if (heldBlocks()) return;
	const o = obj();
	if (!o) return;
	const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
	S.doc.library.unshift({ id: D.freshId('lib'), name: o.name, saved: date, source: D.clone(o) });
	toast(`Snapshot of ${o.name} saved to My Objects · later edits here will not change it.`);
	emit('snapshot');
	hooks.panels();
}

/**
 * Place a copy follows the landed journey, which is three acts rather than one
 * transaction: Save the project, capture a snapshot into My Objects, then place
 * that snapshot in the chosen destination with fresh identities. The copy rests
 * on what is beneath its World point (support resolution); its yaw is kept.
 */
export function placeCopyInWorld() {
	if (heldBlocks()) return;
	const o = obj();
	if (!o) return;
	S.savedCursor = S.history.cursor;
	emit('saved');
	const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
	const snap = { id: D.freshId('lib'), name: o.name, saved: date, source: D.clone(o) };
	S.doc.library.unshift(snap);
	emit('snapshot');
	const { copy } = D.detachedCopy(snap.source, `${o.name} copy`);
	copy.uses = 1;
	const from = S.doc.world.find((w) => w.id === S.worldSel && w.objectId === o.id) || S.doc.world.find((w) => w.objectId === o.id);
	const id = D.freshId('ent');
	const pos = from ? [from.pos[0] + 0.6, 0, from.pos[2]] : [0.6, 0, 0.6];
	commitDoc(`Place copy of ${o.name}`, (doc) => {
		doc.objects[copy.id] = copy;
		doc.world.push({ id, objectId: copy.id, pos, yaw: from?.yaw || 0 });
	});
	toast(`Saved, captured in My Objects, and placed in ${S.doc.project} on the floor beside it · fresh identities; it will not follow later edits.`);
	emit('placed-copy');
	hooks.panels();
}

export function openLibraryCopy(libId) {
	if (heldBlocks()) return;
	const item = S.doc.library.find((l) => l.id === libId);
	if (!item) return;
	const { copy, remapped } = D.detachedCopy(item.source, item.name);
	commitDoc(`Open editable copy of ${item.name}`, (doc) => {
		doc.objects[copy.id] = copy;
	});
	enterStudio(copy.id, null);
	toast(`Editable copy of ${item.name} · ${remapped} identities remapped; the snapshot stays as it was.`);
	emit('library-open');
}

export function placeLibraryCopy(libId) {
	const item = S.doc.library.find((l) => l.id === libId);
	if (!item) return;
	const { copy } = D.detachedCopy(item.source, item.name);
	copy.uses = 1;
	const id = D.freshId('ent');
	commitDoc(`Place ${item.name} from My Objects`, (doc) => {
		doc.objects[copy.id] = copy;
		doc.world.push({ id, objectId: copy.id, pos: [-0.2, 0, 1.0], yaw: 0.2 });
	});
	S.worldSel = id;
	toast(`${item.name} placed in World as a detached copy.`);
	emit('library-placed');
	hooks.panels();
}

/** Shared definition: this placement gets its own detached copy (copy remap reused). */
export function makePlacementIndependent() {
	const o = obj();
	if (!o || o.uses <= 1) return;
	const place = S.doc.world.find((w) => w.id === S.worldSel && w.objectId === o.id) || S.doc.world.find((w) => w.objectId === o.id);
	const { copy, remap } = D.detachedCopy(o, `${o.name} (own)`);
	copy.uses = 1;
	commitDoc(`Make this ${o.name} independent`, (doc) => {
		doc.objects[copy.id] = copy;
		doc.objects[o.id].uses -= 1;
		doc.world.find((w) => w.id === place.id).objectId = copy.id;
	});
	// The history entry recorded the switch; Studio now edits the copy.
	S.objectId = copy.id;
	S.worldSel = place.id;
	// Selection, drawing and measure follow the copy's fresh identities.
	const follow = (r) => {
		if (!r) return r;
		const n = { ...r };
		if (n.id) n.id = remap.get(n.id) || n.id;
		if (n.repeatId) n.repeatId = remap.get(n.repeatId) || n.repeatId;
		return n;
	};
	S.sel = follow(S.sel);
	if (S.drawing) S.drawing.ref = follow(S.drawing.ref);
	if (S.measure) S.measure = remap.get(S.measure) || null;
	S.history.entries[S.history.cursor - 1].after.objectId = copy.id;
	toast(`This placement now has its own ${o.name}. The other placement keeps the shared definition.`);
	emit('independent');
	hooks.panels();
	hooks.render();
}

export function renameObject(name) {
	const o = obj();
	if (!o || name === o.name) return;
	commit(D.renameObject(o, name));
}

// ---------------------------------------------------------------------------
// Tools

export function setTool(t) {
	if (S.workspace !== 'studio') return;
	S.tool = t;
	if (t !== 'select' && S.make && S.make !== 'pierce') setMake(null);
	emit(`tool-${t}`);
	hooks.panels();
	hooks.render();
}

export function setMake(m) {
	if (m && heldBlocks()) return;
	if (m && m !== 'pierce' && S.drawing && !closeDrawing(true)) return;
	if (m === 'pierce' && !S.drawing) {
		const s = S.sel;
		const o = obj();
		const ref = s?.kind === 'part' ? { kind: 'part', id: s.id } : s?.repeatId ? { kind: 'template', repeatId: s.repeatId } : o?.kind === 'form' ? { kind: 'part', id: o.parts[0].id } : null;
		if (!ref) {
			toast('Choose a pushed part to pierce, or open its drawing.');
			return;
		}
		if (D.formAt(o, ref).gen !== 'extrude') {
			refusal({ code: 'revolve-unsupported-topology', message: 'Pierce works on pushed drawings; a turned meridian has no holes.' });
			return;
		}
		openDrawing(ref);
	}
	S.make = S.make === m ? null : m;
	S.draft = null;
	if (S.make === 'turn') S.sheet = 'standing';
	if (S.make && S.make !== 'pierce') S.tool = 'select';
	emit(S.make ? `make-${S.make}` : 'make-off');
	hooks.panels();
	hooks.render();
}

export function setSheet(sheet) {
	S.sheet = sheet;
	if (sheet !== 'face') S.faceSheet = null;
	if (sheet === 'face') toast('Click a face of a part: the sheet is captured there once (it does not stay linked).');
	S.draft = null;
	emit(`sheet-${sheet}`);
	hooks.panels();
	hooks.render();
}

// ---------------------------------------------------------------------------
// Drafts become source

function draftForm(points, kind) {
	const plane = draftPlane();
	if (kind === 'turn') {
		const meridian = points.map(([u, v], i) => ({ key: i + 1, u: Math.max(0, u), v, smooth: false }));
		let form = { gen: 'revolve', axis: 'y', seam: 0, meridian, nextKey: meridian.length + 1, scale: [1, 1, 1] };
		let issues = D.validateForm(form);
		if (issues[0]?.code === 'clockwise') {
			form = { ...form, meridian: [...meridian].reverse() };
			issues = D.validateForm(form);
		}
		return { form, issues };
	}
	const smooth = kind === 'round';
	const outline = points.map(([u, v], i) => ({ key: i + 1, u, v: plane === 'plan' ? v : v, smooth }));
	let form = { gen: 'extrude', plane, outline, holes: [], extent: plane === 'plan' ? 0.08 : 0.02, nextKey: outline.length + 1, scale: [1, 1, 1] };
	let issues = D.validateForm(form);
	if (issues[0]?.code === 'clockwise') {
		form = { ...form, outline: [...outline].reverse() };
		issues = D.validateForm(form);
	}
	return { form, issues };
}

function draftPlane() {
	if (S.sheet === 'standing') return 'elevation';
	if (S.sheet === 'face' && S.faceSheet) return S.faceSheet.plane;
	return 'plan';
}

/**
 * Close a draft: a new object's first form, or a new part in this object.
 * Invalid drafts stay open (a draft is not source yet) with the reason shown.
 */
export function finishDraft(points, kind) {
	let pts = points;
	if (S.sheet === 'face' && S.faceSheet?.flipU) pts = pts.map(([u, v]) => [-u, v]);
	const { form, issues } = draftForm(pts, kind);
	if (issues.length) {
		refusal({ code: issues[0].code, message: `${D.issueMessage(issues[0])} The draft stays open: adjust it or press Esc.` });
		return false;
	}
	const sh = S.sheet === 'face' && S.faceSheet ? S.faceSheet : null;
	const at = sh ? [...sh.partOrigin] : [0, 0, 0];
	const rot = sh ? [0, sh.yaw || 0, 0] : [0, 0, 0];
	const o = obj();
	S.draft = null;
	S.make = null;
	if (!o) {
		const name = kind === 'turn' ? 'Turned object' : 'Untitled object';
		const created = D.newFormObject(name, form);
		const ok = commit({ ok: true, obj: created, label: `Create ${name}` }, { newObject: true, objectId: created.id });
		if (!ok) return false;
		S.objectId = created.id;
		S.history.entries[S.history.cursor - 1].after.objectId = created.id;
		S.sel = { kind: 'part', id: created.parts[0].id };
		toast(kind === 'turn' ? 'Turned. Drag the meridian or the seam to refine.' : 'Drawn. Drag the Push arrow to give it depth, or press E and type.');
	} else {
		const res = D.addPart(o, 'drawn', at, form);
		if (!res.ok) return refusal(res);
		const p = res.obj.parts.find((x) => x.id === res.partId);
		p.rot = rot;
		if (!commit(res)) return false;
		S.sel = { kind: 'part', id: res.partId };
		if (res.promoted) emit('promoted');
	}
	emit(kind === 'turn' ? 'turned' : 'draft-closed');
	hooks.panels();
	hooks.render();
	return true;
}

// ---------------------------------------------------------------------------
// Parts, repeats and appearance

function selectedPartRef() {
	const s = S.sel;
	if (s?.kind === 'part') return { kind: 'part', id: s.id };
	if (s?.kind === 'repeat' || s?.kind === 'member') return { kind: 'template', repeatId: s.repeatId };
	return null;
}

export function addPart(seed) {
	if (heldBlocks() || sharedBlocks()) return;
	const o = obj();
	if (!o) return toast('Draw a first form: an object starts from a drawing.');
	const b = objectBounds(o);
	const at = [b.max[0] + 0.18, 0, (b.min[2] + b.max[2]) / 2];
	const res = D.addPart(o, seed, at);
	if (!res.ok) return refusal(res);
	if (commit(res)) {
		S.sel = { kind: 'part', id: res.partId };
		const nb = objectBounds(obj());
		frameBox(nb.min, nb.max);
		if (res.promoted) toast(`${o.name} is now an assembly: the form became its first part (fresh part identity). One Undo reverses both.`);
		emit('part-added', { promoted: !!res.promoted });
		hooks.panels();
		hooks.render();
	}
}

export function duplicateSelected() {
	if (sharedBlocks()) return;
	const s = S.sel;
	if (s?.kind !== 'part') return toast('Select a part to duplicate.');
	const res = D.duplicatePart(obj(), s.id, [0.08, 0, 0.08]);
	if (commit(res)) {
		S.sel = { kind: 'part', id: res.partId };
		emit('duplicate');
		hooks.panels();
	}
}

export function removeSelected() {
	if (sharedBlocks()) return;
	const s = S.sel;
	if (s?.kind === 'part') {
		if (commit(D.removePart(obj(), s.id))) emit('part-removed');
	} else if (s?.kind === 'repeat') {
		if (commit(D.removeRepeat(obj(), s.repeatId))) emit('repeat-removed');
	} else if (s?.kind === 'member') {
		setMemberHidden(s.repeatId, s.index, true);
	}
}

export function repeatSelected() {
	if (heldBlocks() || sharedBlocks()) return;
	const s = S.sel;
	const o = obj();
	if (s?.kind !== 'part') return toast('Select a part to repeat.');
	const part = D.partOf(o, s.id);
	const w = G.scaledBounds(part.form);
	const spacing = Math.round((w.max[0] - w.min[0] + 0.03) * 1000) / 1000;
	const res = D.createRepeat(o, s.id, 'x', spacing, 3);
	if (!res.ok) return refusal(res);
	if (commit(res)) {
		S.sel = { kind: 'repeat', repeatId: res.repeatId };
		emit('repeat-created');
		hooks.panels();
	}
}

export function setRepeat(repeatId, patch, label) {
	if (sharedBlocks()) return;
	const o = obj();
	const rep = D.repeatOf(o, repeatId);
	const cb = D.bindingFor(o, 'repeat', repeatId, 'count');
	if (patch.count !== undefined && cb) {
		const p = o.params.find((q) => q.id === cb.expr.param);
		return setParam(p.id, M.clamp(Math.round(patch.count), p.min, p.max));
	}
	if (commit(D.updateRepeat(o, repeatId, patch, label || `${rep.name} ${patch.count !== undefined ? `×${patch.count}` : patch.spacing !== undefined ? `spacing ${patch.spacing.toFixed(3)} m` : `along ${String(patch.axis).toUpperCase()}`}`))) {
		emit(patch.count !== undefined ? 'count-changed' : 'repeat-changed');
	}
}

export function setMemberHidden(repeatId, index, hidden) {
	if (sharedBlocks()) return;
	if (commit(D.setMemberSuppressed(obj(), repeatId, index, hidden))) emit(hidden ? 'member-hidden' : 'member-shown');
}

export function releaseMember(repeatId, index) {
	if (sharedBlocks()) return;
	const res = D.makeMemberIndependent(obj(), repeatId, index);
	if (commit(res)) {
		S.sel = { kind: 'part', id: res.partId };
		toast('Released as its own part (fresh identity). Its slot stays, hidden, so the rail keeps counting.');
		emit('member-released');
		hooks.panels();
	}
}

export function setFinish(finish) {
	if (sharedBlocks()) return;
	const ref = selectedPartRef() || (obj()?.kind === 'form' ? { kind: 'part', id: obj().parts[0].id } : null);
	if (!ref) return toast('Select a part to finish.');
	if (commit(D.setFinish(obj(), ref, finish))) emit('finish');
}

export function setPoseValue(partId, which, axis, value) {
	if (sharedBlocks()) return;
	const o = obj();
	const part = D.partOf(o, partId);
	const i = 'xyz'.indexOf(axis);
	const ev = evalOf(o);
	const item = ev.items.find((it) => it.key === partId);
	if (which === 'pos') {
		const b = D.bindingFor(o, 'part', partId, `position-${axis}`);
		if (b) return driveTarget(b, value);
		const pos = [...item.pos];
		pos[i] = value;
		return commit(D.setPose(o, partId, pos, part.rot, `Move ${part.name} ${axis.toUpperCase()} ${value.toFixed(3)} m`));
	}
	const rot = [...part.rot];
	rot[i] = (value * Math.PI) / 180;
	return commit(D.setPose(o, partId, item.pos, rot, `Rotate ${part.name} ${axis.toUpperCase()} ${value.toFixed(1)}°`));
}

export function setSizeValue(ref, axis, value) {
	if (sharedBlocks()) return;
	const o = obj();
	const b = ref.kind === 'part' ? D.bindingFor(o, 'part', ref.id, `size-${axis}`) : D.bindingFor(o, 'template', ref.repeatId, `size-${axis}`);
	if (b) return driveTarget(b, value);
	const res = D.setSize(o, ref, axis, value);
	if (commit(res, { last: res.ok ? { label: res.label, value, unit: 'm', redo: lastRedo((base, v) => D.setSize(base, ref, axis, v)) } : null })) emit('size');
}

/** A driven value typed or dragged drives its single measure (if the tie can be read backwards). */
export function driveTarget(b, value) {
	const o = obj();
	if (b.expr.kind === 'integer') return setParam(b.expr.param, Math.round(value));
	if (b.expr.terms.length !== 1) return refusal({ code: 'port-bound', message: `${D.paramName(o, b)} drive this through a formula. Change them on the Measures stick.` });
	const t = b.expr.terms[0];
	const p = o.params.find((q) => q.id === t.param);
	const v = (value - b.expr.c) / t.k;
	if (v < p.min - 1e-9 || v > p.max + 1e-9) return refusal({ code: 'parameter-out-of-range', message: `${p.name} stays between ${D.fmtValue(p, p.min)} and ${D.fmtValue(p, p.max)}.` });
	return setParam(p.id, v);
}

/** Adjust Last Operation reapplies the last accepted command to its own base. */
export function lastRedo(fn) {
	return (v) => fn(S.history.entries[S.history.cursor - 1]?.before.doc.objects[S.objectId] ?? obj(), v);
}

export function adjustLast(value) {
	const L = S.last;
	if (!L) return false;
	const res = L.redo(value);
	if (!res.ok) {
		refusal(res);
		return false;
	}
	const ok = commit(res, { replaceLast: true, last: { ...L, value } });
	if (ok) emit('adjust-last');
	return ok;
}

export function setExtentValue(ref, depth) {
	if (sharedBlocks()) return;
	const o = obj();
	const form = D.formAt(o, ref);
	const axis = form.plane === 'plan' ? 'y' : 'z';
	const b = ref.kind === 'part' ? D.bindingFor(o, 'part', ref.id, `size-${axis}`) : D.bindingFor(o, 'template', ref.repeatId, `size-${axis}`);
	const si = axis === 'y' ? 1 : 2;
	if (b) {
		refusal({ code: 'port-bound', message: `${D.paramName(o, b)} drives this ${D.PORT_WORDS[`size-${axis}`]}. Untie it to push by hand, or change ${D.paramName(o, b)}.` });
		return false;
	}
	const res = D.setExtent(o, ref, depth / form.scale[si]);
	const ok = commit(res, { last: res.ok ? { label: 'Push depth', value: depth, unit: 'm', redo: lastRedo((base, v) => D.setExtent(base, ref, v / form.scale[si])) } : null });
	if (ok) emit('push');
	return ok;
}

// ---------------------------------------------------------------------------
// Measures and ties

export function setParam(id, value) {
	if (sharedBlocks()) return false;
	const o = obj();
	const p = o.params.find((q) => q.id === id);
	const v = p.kind === 'integer' ? Math.round(value) : value;
	const res = D.setParamValue(o, id, v);
	const ok = commit(res);
	if (ok) {
		emit('param-changed', { id });
		emit(`param-changed:${p.name}`);
		if (p.kind === 'integer') emit('count-param-changed');
	}
	return ok;
}

export function setParamMeta(id, patch) {
	if (sharedBlocks()) return;
	const o = obj();
	const params = o.params.map((p) => (p.id === id ? { ...p, ...patch } : p));
	const p = params.find((q) => q.id === id);
	const label = patch.name ? `Rename measure to ${patch.name}` : `${p.name} range ${D.fmtValue(p, p.min)}–${D.fmtValue(p, p.max)}`;
	commit(D.updateParametric(o, params, o.bindings, label));
}

export function addMeasure(kind = 'length') {
	if (sharedBlocks()) return;
	const o = obj();
	if (!o) return;
	if (o.params.length >= D.LIMITS.params) return refusal({ code: 'invalid-parameters', message: 'An object can carry up to 16 measures.' });
	const id = D.freshId('prm');
	const n = o.params.length + 1;
	const p = kind === 'integer' ? { id, name: `Count ${n}`, kind, value: 3, min: 1, max: 12 } : { id, name: `Measure ${n}`, kind, value: 0.3, min: 0.05, max: 1.0 };
	if (commit(D.updateParametric(o, [...o.params, p], o.bindings, `Add measure ${p.name}`))) {
		S.measure = id;
		emit('measure-added');
		hooks.panels();
	}
}

/** Name this measure: a dimension becomes a measure at its current value and is tied to it. Nothing moves. */
export function nameMeasure(target, value, name) {
	if (sharedBlocks()) return;
	const o = obj();
	if (o.params.length >= D.LIMITS.params) return refusal({ code: 'invalid-parameters', message: 'An object can carry up to 16 measures.' });
	const id = D.freshId('prm');
	const count = target.port === 'count';
	const p = count
		? { id, name: name || 'Count', kind: 'integer', value: Math.round(value), min: 1, max: Math.max(12, Math.round(value) * 2) }
		: { id, name: name || defaultMeasureName(o, target), kind: 'length', value: Math.round(value * 1000) / 1000, min: Math.max(0.001, Math.round(value * 500) / 1000), max: Math.round(value * 2000) / 1000 };
	const binding = { id: D.freshId('bnd'), target, expr: count ? { kind: 'integer', param: id } : { kind: 'affine', c: value - p.value, terms: [{ param: id, k: 1 }] } };
	const res = D.updateParametric(o, [...o.params, p], [...o.bindings, binding], `Name ${p.name} from ${D.targetLabel(o, target)}`);
	if (commit(res)) {
		S.measure = id;
		toast(`${p.name} now drives ${D.targetLabel(o, target)}. Nothing moved.`);
		emit('measure-named');
		hooks.panels();
	}
}

function defaultMeasureName(o, t) {
	const port = D.PORT_WORDS[t.port];
	const part = t.scope === 'part' ? D.partOf(o, t.id)?.name : D.repeatOf(o, t.id)?.name;
	// "Leg 2" and "Shelf rail A" name the family ("Leg", "Shelf rail") so the measure can drive siblings too.
	return `${(part || 'Part').replace(/\s+(\d+|[A-Z])$/, '')} ${port}`.replace(/^./, (c) => c.toUpperCase());
}

/**
 * Tie a measure to a dimension with an explicit intent:
 * follow (keep today's difference: nothing moves), match (equal: the dimension moves),
 * formula (k × measure + c, typed).
 */
export function tieMeasure(paramId, target, currentValue, intent, formula) {
	if (sharedBlocks()) return;
	const o = obj();
	const p = o.params.find((q) => q.id === paramId);
	const existing = o.bindings.find((b) => b.target.scope === target.scope && b.target.id === target.id && b.target.port === target.port);
	let expr;
	if (p.kind === 'integer') {
		if (target.port !== 'count') return refusal({ code: 'invalid-bindings', message: `${p.name} is a count; tie it to a repeat count.` });
		expr = { kind: 'integer', param: paramId };
	} else {
		if (target.port === 'count') return refusal({ code: 'invalid-bindings', message: 'A repeat count follows a whole-number measure.' });
		if (intent === 'follow') expr = { kind: 'affine', c: currentValue - p.value, terms: [{ param: paramId, k: 1 }] };
		else if (intent === 'match') expr = { kind: 'affine', c: 0, terms: [{ param: paramId, k: 1 }] };
		else expr = { kind: 'affine', c: formula.c, terms: [{ param: paramId, k: formula.k }] };
	}
	const bindings = o.bindings.filter((b) => b !== existing);
	bindings.push({ id: existing?.id || D.freshId('bnd'), target, expr });
	const words = intent === 'follow' ? 'follows' : intent === 'match' ? 'matches' : 'follows a formula of';
	const res = D.updateParametric(o, o.params, bindings, `Tie ${D.targetLabel(o, target)} to ${p.name}`);
	if (commit(res)) {
		toast(`${D.targetLabel(o, target)} ${words} ${p.name}${existing ? ' (replaced its earlier tie)' : ''}.`);
		emit('tied', { intent });
	}
}

export function untie(bindingId) {
	if (sharedBlocks()) return;
	const o = obj();
	const b = o.bindings.find((x) => x.id === bindingId);
	if (!b) return;
	if (commit(D.makeBindingIndependent(o, bindingId))) {
		toast(`${D.targetLabel(o, b.target)} keeps its value and is placed by hand now.`);
		emit('untied');
	}
}

export function removeMeasure(paramId) {
	if (sharedBlocks()) return;
	let o = obj();
	const p = o.params.find((q) => q.id === paramId);
	for (const b of o.bindings.filter((x) => (x.expr.kind === 'integer' ? x.expr.param === paramId : x.expr.terms.some((t) => t.param === paramId)))) {
		const r = D.makeBindingIndependent(o, b.id);
		if (!r.ok) return refusal(r);
		o = r.obj;
	}
	const res = D.updateParametric(o, o.params.filter((q) => q.id !== paramId), o.bindings, `Remove measure ${p.name} (its uses keep their values)`);
	if (commit(res)) {
		S.measure = null;
		emit('measure-removed');
		hooks.panels();
	}
}

// ---------------------------------------------------------------------------
// Held attempts

export function acceptHeld() {
	// There is no Accept for a held attempt: a valid repair is accepted at the
	// release that makes it valid. Enter only says what still blocks it.
	const h = S.held;
	if (!h) return;
	toast(`Still held: ${D.issueMessage(h.issues[0])} Repair it, or Esc discards.`, 'refused');
	heldBlocks(null);
}

// ---------------------------------------------------------------------------
// Camera

export function viewAxis(code, opposite = false) {
	const views = {
		front: { yaw: 0, pitch: 0 },
		right: { yaw: Math.PI / 2, pitch: 0 },
		top: { yaw: 0, pitch: Math.PI / 2 - 0.0008 },
	};
	const v = { ...views[code] };
	if (opposite) {
		if (code === 'top') v.pitch = -v.pitch;
		else v.yaw += Math.PI;
	}
	tweenCam({ ...v, ortho: true });
	emit(`view-${code}`);
}

export function toggleOrtho() {
	S.cam.ortho = !S.cam.ortho;
	toast(S.cam.ortho ? 'Orthographic' : 'Perspective');
	hooks.panels();
	hooks.render();
}

export function frameSelection() {
	const o = obj();
	if (S.workspace === 'world') return frameWorld();
	if (!o) return;
	const ev = evalOf(o);
	const items = ev.items.filter((it) => {
		const s = S.sel;
		if (!s) return true;
		if (s.kind === 'part') return it.key === s.id;
		if (s.kind === 'repeat') return it.ref.repeatId === s.repeatId;
		if (s.kind === 'member') return it.ref.repeatId === s.repeatId && it.ref.index === s.index;
		return true;
	});
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (const it of items) {
		const m = itemMatrix(it);
		const b = it.mesh.bounds;
		for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) {
			const p = M.transformPoint(m, [x, y, z]);
			for (let i = 0; i < 3; i += 1) {
				min[i] = Math.min(min[i], p[i]);
				max[i] = Math.max(max[i], p[i]);
			}
		}
	}
	if (Number.isFinite(min[0])) frameBox(min, max);
	emit('frame');
}

export function frameAll() {
	if (S.workspace === 'world') return frameWorld();
	const o = obj();
	if (!o) return;
	const b = objectBounds(o);
	frameBox(b.min, b.max);
	emit('frame');
}

function frameWorld() {
	tweenCam({ target: [0.1, 0.3, 0], dist: 4.4 });
}

/** Face the sheet: Camera turns square to the open drawing, orthographic. Stand back returns. */
export function faceSheet() {
	if (!S.drawing) return toast('Open a drawing to face its sheet.');
	const o = obj();
	const ev = evalOf(o);
	const item = drawingSubject(o, ev);
	if (!item) return;
	const f = sheetFrame(item.form);
	const m = itemMatrix(item);
	const n = M.v3.norm(M.transformDir(m, f.n));
	const b = item.mesh.bounds;
	const c = M.transformPoint(m, [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]).slice(0, 3);
	if (!S.facing) S.camReturn = { ...S.cam, target: [...S.cam.target] };
	const radius = Math.max(0.1, M.v3.len(M.v3.sub(b.max, b.min)) / 2);
	const pitch = M.clamp(Math.asin(M.clamp(n[1], -1, 1)), -Math.PI / 2 + 0.0008, Math.PI / 2 - 0.0008);
	const yaw = Math.abs(n[1]) > 0.99 ? 0 : Math.atan2(n[0], n[2]);
	let target = c;
	if (item.form.gen === 'revolve') {
		// Centre on the half-sheet beside the axis rather than on the whole turned body.
		const mid = M.transformPoint(m, [b.max[0] / 2, (b.min[1] + b.max[1]) / 2, 0]).slice(0, 3);
		target = mid;
	}
	tweenCam({ yaw, pitch, target, dist: (radius / Math.tan(S.cam.fov / 2)) * 1.35, ortho: true });
	S.facing = true;
	emit('face');
	hooks.panels();
}

export function standBack() {
	if (!S.facing) return;
	const r = S.camReturn;
	S.facing = false;
	if (r) tweenCam({ yaw: r.yaw, pitch: r.pitch, dist: r.dist, target: r.target, ortho: false });
	else tweenCam({ ortho: false });
	emit('stand-back');
	hooks.panels();
}

// ---------------------------------------------------------------------------
// Readings and toggles

export function setReading(n) {
	S.reading = n;
	emit(`reading-${n}`);
	hooks.panels();
	hooks.render();
}

export function setStickMode(m) {
	S.stickMode = m === 'auto' ? null : m;
	S.openSheaf = null;
	emit(`stick-${m}`);
	hooks.panels();
}

export function setLeftView(v) {
	S.leftView = v;
	emit(`left-${v}`);
	hooks.panels();
}

/**
 * Return from a Recipe step to the construction it names: the drawing opens,
 * the measure is selected with its ties, the repeat shows its rail, or the
 * part is selected with its Finish in view. The resting reading is kept; the
 * construction lifts what it needs.
 */
export function returnTo(ret) {
	if (heldBlocks()) return;
	const o = obj();
	if (!o) return;
	if (S.inspect) returnToConstruction(true);
	if (ret.measure) {
		if (S.drawing) closeDrawing(true);
		S.sel = null;
		S.measure = ret.measure;
		emit('recipe-return:measure');
		hooks.panels();
		hooks.render();
		return;
	}
	if (ret.repeat) {
		select({ kind: 'repeat', repeatId: ret.repeat });
		emit('recipe-return:repeat');
		return;
	}
	if (ret.drawing) {
		if (ret.drawing.kind === 'part') S.sel = { kind: 'part', id: ret.drawing.id };
		openDrawing(ret.drawing);
		if (ret.pierce && S.drawing) setMake('pierce');
		emit(`recipe-return:${ret.pierce ? 'pierce' : 'drawing'}`);
		return;
	}
	if (ret.select) {
		const r = ret.select;
		select(r.kind === 'part' ? { kind: 'part', id: r.id } : { kind: 'repeat', repeatId: r.repeatId });
		S.focus = ret.appearance ? 'appearance' : null;
		emit(`recipe-return:${ret.appearance ? 'finish' : 'part'}`);
		hooks.panels();
	}
}

/**
 * Inspect appearance: Look reading, World light, the whole object framed. The
 * construction state is remembered so one step returns to it exactly.
 */
export function inspectAppearance() {
	if (heldBlocks()) return;
	if (S.inspect) return returnToConstruction();
	S.inspect = { reading: S.reading, light: S.light, drawing: S.drawing?.ref || null, sel: S.sel, cam: { ...S.cam, target: [...S.cam.target] } };
	if (S.drawing) closeDrawing(true);
	S.reading = 1;
	S.light = 'world';
	frameAll();
	emit('inspect');
	hooks.panels();
	hooks.render();
}

export function returnToConstruction(silent = false) {
	const back = S.inspect;
	if (!back) return;
	S.inspect = null;
	S.reading = back.reading;
	S.light = back.light;
	if (!silent) {
		if (back.sel && JSON.stringify(back.sel) !== JSON.stringify(S.sel)) select(back.sel);
		if (back.drawing) openDrawing(back.drawing);
		else tweenCam(back.cam);
	}
	emit('construction-return');
	hooks.panels();
	hooks.render();
}

export function setLight(l) {
	S.light = l;
	emit(`light-${l}`);
	hooks.panels();
	hooks.render();
}

export function setContext(c) {
	S.context = c;
	emit(`context-${c}`);
	hooks.panels();
	hooks.render();
}

export function toggleSnap() {
	S.snap = !S.snap;
	toast(S.snap ? 'Snapping on · 5 mm in drawings, 15° turns · hold Ctrl to invert' : 'Snapping off · hold Ctrl to snap');
	hooks.panels();
}

export function toggleReveal() {
	S.reveal = !S.reveal;
	if (S.reveal) emit('reveal');
	hooks.panels();
	hooks.render();
}

export { undo, redo, discardHeld, validateSelection };

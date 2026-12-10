// Object Studio specimen · unified pointer & keyboard interaction controller.
//
// Reuses ../shared-spatial.js for G/R/S modal transforms, X/Y/Z axis and
// Shift+X/Y/Z plane constraint cycling, gizmo picking, edge-on fallbacks and
// Adjust Last Operation. Adds empty-Stage marquee selection, direct tool
// acquisition (Draw, Push/Pull, Inset, Turn, Bevel, Shell, Measure), standing
// plane locks, 3D spatial paths and hands-free click-move-type-Enter precision.

import * as D from './model.js';
import * as G from './geometry.js';
import * as M from './math.js';
import * as A from './actions.js';
import { sheetPoint, toWorld } from './elements.js';
import {
	AXES,
	AXIS_NAMES,
	AXIS_COLORS,
	VIEW_ANGLES,
	VIEW_NAMES,
	viewTitle,
	exactNumber,
	cycleConstraint,
	solveModalMove,
	solveModalRotate,
	solveModalScale,
	hitTransformHandle,
} from '../shared-spatial.js';
import {
	S,
	obj,
	commit,
	toast,
	clearToast,
	hooks,
	undo,
	redo,
	project,
	projectSpatial,
	screenVector,
	screenRay,
	snapLen,
	snapOn,
	frameBox,
	tweenCam,
	emit,
	primarySel,
} from './state.js';
import { V, requestRender, hitTest, FACE_PORT, faceFrame, flatFrame, axisDrag, onPlane, sheetWorld, currentItems, selectionFrame, selectedElement, precisionHit } from './stage.js';

const marks = () => document.getElementById('marks');
const PX = 5;

export const SHARED_TOOLS = [
	{ id: 'select', name: 'Select', key: 'Q' },
	{ id: 'move', name: 'Move', key: 'G' },
	{ id: 'rotate', name: 'Rotate', key: 'R' },
	{ id: 'scale', name: 'Scale', key: 'S' },
];

// Foundational, frequently used instruments stay on the permanent rail.
export const STUDIO_TOOLS = [
	{ id: 'draw', name: 'Draw', key: 'D' },
	{ id: 'push', name: 'Push/Pull', key: 'P' },
	{ id: 'measure', name: 'Measure', key: 'M' },
];

// Specialised capabilities keep their shortcuts but live in menus, contextual commands and search.
export const SPECIAL_TOOLS = [
	{ id: 'inset', name: 'Inset', key: 'I' },
	{ id: 'turn', name: 'Turn', key: 'T' },
	{ id: 'bevel', name: 'Bevel / Edges', key: 'B' },
	{ id: 'shell', name: 'Shell', key: 'H' },
];

export const TOOLS = [...SHARED_TOOLS, ...STUDIO_TOOLS, ...SPECIAL_TOOLS, { id: 'orbit', name: 'Orbit', key: '' }, { id: 'pan', name: 'Pan', key: '' }];

/** Operations that adjust an eligible target immediately when one is selected (selection-first). */
const ADJUSTABLE = ['push', 'inset', 'bevel', 'shell'];

export function setTool(id, opts = {}) {
	if (S.modalOp) finishModal(false);
	if (S.tool === id && !opts.force && !S.sel.sub) return;
	if (S.drag) cancelDrag();
	if (S.sel.sub && ['move', 'rotate', 'scale'].includes(id)) return startModalTransform(id);
	if (S.sel.sub && ADJUSTABLE.includes(id) && opts.invoke !== false && !selectionTargetFor(id)) {
		toast(selectionTargetReason(id), 'refused');
		return;
	}
	endDraft();
	clearToast();
	S.tool = id;
	S.inPlace = null;
	if (S.hover?.element) S.hover = null;
	S.measureDraft = null;
	S.insetPreview = null;
	if (id === 'draw') S.draft = { kind: 'draw', sheet: null, pts: [], shape: opts.shape || S.drawShape, locked: false, origin: [0, 0], offset: 0, spatial: false, axisLock: null, pts3d: [], planeAxis: null };
	if (id === 'turn') {
		S.draft = { kind: 'turn', axis: null, pts: [] };
		toast('Turn · click the mat or an axis to place the centre line.');
	}
	if (ADJUSTABLE.includes(id) && opts.invoke !== false) {
		if (beginSelectionAdjust(id)) {
			emit(`tool-${id}`);
			hooks.panels();
			requestRender();
			return;
		}
		const why = selectionTargetReason(id);
		if (why) toast(why, 'refused');
	}
	emit(`tool-${id}`);
	hooks.panels();
	requestRender();
}

export function endDraft() {
	S.draft = null;
	S.ghosts = null;
	S.insetPreview = null;
	S.preview = null;
	S.typeTarget = null;
	hideReadout();
	hooks.panels();
	requestRender();
}

export function setShape(shape) {
	S.drawShape = shape;
	if (shape === 'inset') {
		setTool('inset');
		return;
	}
	if (S.tool !== 'draw') setTool('draw', { shape });
	else if (S.draft) {
		S.draft.shape = shape;
		S.draft.pts = [];
		S.draft.pts3d = [];
		S.draft.axisLock = null;
		S.draft.spatial = false;
		S.draft.planeAxis = null;
	}
	hooks.panels();
	requestRender();
}

// ---------------------------------------------------------------------------
// Selection-first invocation: an eligible selection starts its adjustment at once.

function shapeHitOf(item, face = 'top') {
	if (!item) return null;
	if (item.kind === 'drawing') return { item, face, hit: null };
	return { item, face, hit: { localPoint: [0, 0, 0], normal: [0, 1, 0], t: 0 } };
}

const FACE_WORDS = { top: 'top', bottom: 'bottom', side: 'side', curved: 'curved', edge: 'edge' };

/** The face under the pointer, when it belongs to `item`. Acquisition context, not a guess. */
function hoveredHitFor(item) {
	const hv = S.hover;
	if (!hv || !hv.item || !item || hv.item.key !== item.key) return null;
	return { item: hv.item, face: hv.face, hit: hv.hit };
}

/**
 * Face an operation would act on: what the pointer acquires when it is over the
 * selected body, otherwise the body's declared default (a top face). It is never
 * silently swapped for a face the creator did not indicate.
 */
function acquiredFaceFor(item, fallback = 'top') {
	return hoveredHitFor(item)?.face || fallback;
}

/** Whether a Shell adjustment may start on this acquired face. */
function shellFaceEligible(item, face) {
	if (!item || item.kind !== 'part') return false;
	const gen = D.genOp(item.part);
	if (gen?.kind === 'revolve') return true;
	if (gen?.kind !== 'extrude') return false;
	return face === 'top' || face === 'bottom';
}

/** Plain reason why `item` on `face` cannot take Inset. */
function insetRefusalReason(item, face) {
	const gen = D.genOp(item?.part);
	if (gen?.kind !== 'extrude') return 'Inset works on planar extruded bodies in this specimen — this body is turned.';
	if (face !== 'top') return `Inset works on the top face in this specimen — the ${FACE_WORDS[face] || 'acquired'} face is not supported.`;
	return '';
}

/** Plain reason why `item` on `face` cannot take Shell. */
function shellRefusalReason(item, face) {
	const gen = D.genOp(item?.part);
	if (gen?.kind === 'revolve') return item.drawing.loops[0].closed === false ? '' : 'Shell needs an open turned silhouette.';
	if (gen?.kind !== 'extrude') return 'Shell needs a planar or turned body in this specimen.';
	if (face !== 'top' && face !== 'bottom') return `Shell opens the top or bottom face in this specimen — the ${FACE_WORDS[face] || 'acquired'} face is not supported.`;
	return '';
}

/** Resolve the current selection to a target for `tool`, or null when it is not eligible. */
export function selectionTargetFor(tool) {
	const sel = primarySel();
	if (!sel) return null;
	if (S.sel.sub) {
		const selected = selectedElement();
		if (!selected) return null;
		const { item, element } = selected;
		const extrude = D.genOp(item.part)?.kind === 'extrude';
		if (tool === 'push' && (element.face === 'side' || (element.ref.kind === 'face' && element.face === 'top' && (extrude || item.kind === 'drawing')))) return { ...selected, face: element.face };
		if (tool === 'inset' && element.ref.kind === 'face' && element.face === 'top') {
			if (extrude) return { ...selected, face: 'top' };
			const host = item.drawing.offsetOf && currentItems().find((it) => it.key === item.drawing.offsetOf.partId);
			if (host) return shapeHitOf(host);
		}
		if (tool === 'shell' && (element.lip || (extrude && element.ref.kind === 'face' && ['top', 'bottom'].includes(element.face)))) return { ...selected, face: element.face };
		if (tool === 'bevel' && element.lip && element.ref.kind === 'edge') return { ...selected, face: 'top' };
		return null;
	}
	const o = obj();
	const items = currentItems();
	if (sel.kind === 'drawing') {
		const item = items.find((x) => x.key === sel.id);
		const drw = D.drawingOf(o, sel.id);
		if (!item || !drw) return null;
		if (tool === 'push') return shapeHitOf(item);
		if (tool === 'inset') {
			if (drw.offsetOf) {
				const host = items.find((x) => x.kind === 'part' && x.id === drw.offsetOf.partId);
				if (host) return shapeHitOf(host);
			}
			return drw.host ? shapeHitOf(item) : null;
		}
		return null;
	}
	if (sel.kind !== 'part') return null;
	const item = items.find((x) => x.key === sel.id);
	const part = D.partOf(o, sel.id);
	if (!item || !part) return null;
	if (tool === 'turn') return null;
	const gen = D.genOp(part);
	const hv = hoveredHitFor(item);
	const face = hv?.face || 'top';
	if (tool === 'push') {
		if (gen?.kind !== 'extrude') return null;
		return shapeHitOf(item);
	}
	if (tool === 'inset') {
		if (gen?.kind !== 'extrude' || face !== 'top') return null;
		return hv || shapeHitOf(item);
	}
	if (tool === 'shell') {
		if (gen?.kind === 'revolve') return shellRefusalReason(item, face) ? null : shapeHitOf(item);
		if (!shellFaceEligible(item, face)) return null;
		return hv || shapeHitOf(item, face);
	}
	if (tool === 'bevel') return hv || shapeHitOf(item);
	return null;
}

/**
 * Plain reason why the selected body cannot take `tool` on the face it acquired,
 * so an invocation explains instead of operating on a different face.
 */
export function selectionTargetReason(tool) {
	if (S.sel.sub) return `${TOOLS.find((t) => t.id === tool)?.name || 'This operation'} is unavailable for the selected element. Choose a supported face, rim or body.`;
	const sel = primarySel();
	if (!sel || sel.kind !== 'part') return '';
	const item = currentItems().find((x) => x.key === sel.id);
	if (!item || !item.part) return '';
	const hv = hoveredHitFor(item);
	if (!hv) return '';
	const gen = D.genOp(item.part);
	const face = hv.face;
	if (tool === 'inset') return insetRefusalReason(item, face);
	if (tool === 'shell') return shellRefusalReason(item, face);
	return '';
}

function beginSelectionAdjust(tool) {
	const h = selectionTargetFor(tool);
	if (!h) return false;
	const anchor = S.cursorXY ? { x: S.cursorXY[0], y: S.cursorXY[1] } : { x: V.w / 2, y: V.h / 2 };
	if (tool === 'push' && h.element && h.item.kind === 'part') return startElementAdjust('push', h, anchor);
	const e = { ctrlKey: false, shiftKey: false };
	const start = { push: startPushDrag, inset: startInsetDrag, bevel: startBevelDrag, shell: startShellDrag }[tool];
	if (!start) return false;
	start(h, e, anchor);
	if (!S.drag) return false;
	S.drag.armed = tool;
	S.drag.move(anchor.x, anchor.y, e);
	marks().dataset.cursor = 'ns';
	return true;
}

// ---------------------------------------------------------------------------
// Readout & inline type-in

export function readout(x, y, html) {
	const el = document.getElementById('readout');
	if (!el) return;
	el.hidden = false;
	el.innerHTML = html;
	el.style.left = `${M.clamp(x, 12, Math.max(12, S.viewport.w - 220))}px`;
	el.style.top = `${M.clamp(y, 44, Math.max(44, S.viewport.h - 24))}px`;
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
	box.style.left = `${M.clamp(x, 12, Math.max(12, S.viewport.w - 150))}px`;
	box.style.top = `${M.clamp(y, 24, Math.max(24, S.viewport.h - 44))}px`;
	document.getElementById('type-unit').textContent = unit;
	input.value = first;
	input.focus();
	typed = { apply, unit };
}
function closeTypeIn() {
	const box = document.getElementById('type-in');
	if (box) box.hidden = true;
	typed = null;
	marks()?.focus();
}

// ---------------------------------------------------------------------------
// Shared Camera View Alignment (matching shared-spatial.js & interaction.md)

export function alignView(viewName) {
	if (S.modalOp) finishModal(false);
	const ang = VIEW_ANGLES[viewName];
	if (!ang) return;
	tweenCam({ yaw: ang[0], pitch: ang[1], ortho: true, aligned: viewTitle(viewName) });
	hooks.panels();
}

export function oppositeView() {
	if (S.modalOp) finishModal(false);
	const cur = (S.cam.aligned || '').toLowerCase();
	const pair = VIEW_NAMES.find((n) => n.includes(cur));
	if (pair) {
		const next = pair.find((n) => n !== cur);
		alignView(next);
	} else {
		tweenCam({ yaw: S.cam.yaw + Math.PI, pitch: -S.cam.pitch, aligned: '' });
	}
}

export function zoomCamera(factor) {
	S.cam.dist = M.clamp(S.cam.dist * factor, 0.14, 40);
	requestRender();
}

export function frameSelection(all = false) {
	if (S.workspace === 'world') return tweenCam({ yaw: 0.7, pitch: 0.55, dist: 5.0, target: [0, 0.3, 0], aligned: '' });
	const o = obj();
	if (!all && S.sel.items.length) {
		const items = currentItems();
		let min = [Infinity, Infinity, Infinity];
		let max = [-Infinity, -Infinity, -Infinity];
		for (const s of S.sel.items) {
			let b = null;
			if (s.kind === 'group') b = D.groupBounds(o, s.id);
			else {
				const it = items.find((x) => x.key === s.id);
				b = it && D.itemBounds(it);
			}
			if (!b) continue;
			for (let k = 0; k < 3; k += 1) {
				min[k] = Math.min(min[k], b.min[k]);
				max[k] = Math.max(max[k], b.max[k]);
			}
		}
		if (Number.isFinite(min[0])) return frameBox(min, max);
	}
	const b = D.objectBounds(o);
	frameBox(b.min, b.max);
}

// ---------------------------------------------------------------------------
// Shared Modal G / R / S Transform Lifecycle (reusing shared-spatial.js!)

export function startModalTransform(type, pointer = null, constraint = null, dragging = false) {
	if (S.workspace !== 'studio') return false;
	if (S.sel.sub) return startElementAdjust(type, selectedElement(), pointer, dragging);
	if (!S.sel.items.length) {
		toast('Select a part, group, drawing or reference first.');
		return false;
	}
	const o = obj();
	const items = currentItems();
	const sf = selectionFrame(o, items);
	if (!sf) return false;
	// Capture start state for every selected entity
	const targets = S.sel.items
		.map((s) => {
			const ent = s.kind === 'part' ? D.partOf(o, s.id) : s.kind === 'group' ? D.groupOf(o, s.id) : s.kind === 'drawing' ? D.drawingOf(o, s.id) : D.refOf(o, s.id);
			if (!ent) return null;
			const parentM = ent.parentId ? D.groupWorldMatrix(o, ent.parentId) : M.identity();
			const parentInv = M.invert(parentM);
			const worldM = M.multiply(parentM, M.compose(ent.pos, ent.rot, ent.scale || [1, 1, 1]));
			return {
				kind: s.kind,
				id: s.id,
				name: ent.name,
				parentM,
				parentInv,
				beforePos: [...ent.pos],
				beforeRot: [...(ent.rot || [0, 0, 0])],
				beforeScale: [...(ent.scale || [1, 1, 1])],
				beforeWorldM: worldM,
			};
		})
		.filter(Boolean);
	if (!targets.length) return false;

	const startPt = pointer || (S.cursorXY ? { x: S.cursorXY[0], y: S.cursorXY[1] } : { x: V.w / 2 + 80, y: V.h / 2 });
	S.modalOp = {
		type,
		pivot: [...sf.pivot],
		localBasis: sf.localBasis,
		targets,
		start: { ...startPt },
		pointer: { ...startPt },
		physical: { ...startPt },
		awaitPointer: !pointer && !S.cursorXY,
		axis: constraint ? constraint.axis : null,
		plane: constraint ? !!constraint.plane : false,
		constraint: constraint !== null,
		frame: S.orientation,
		cycle: 0,
		numeric: '',
		display: { move: '0 mm', rotate: '0.0°', scale: '1.00×' }[type],
		dragging,
		ctrl: false,
		error: '',
		direction: null,
		axisMapping: null,
		axisFallback: false,
		rotationSample: null,
		recipe: null,
		entries: [],
	};
	marks().dataset.gesture = type;
	emit(`modal-${type}`);
	applyModal();
	hooks.panels();
	requestRender();
	return true;
}

function rotationRayOnStage(pt, pivotWorld, axis) {
	const ray = screenRay(V, pt.x, pt.y);
	const denom = M.v3.dot(ray.dir, axis);
	if (Math.abs(denom) < 0.12) return null;
	const t = M.v3.dot(M.v3.sub(pivotWorld, ray.origin), axis) / denom;
	if (t <= 0) return null;
	const hit = M.v3.add(ray.origin, M.v3.scale(ray.dir, t));
	const radial = M.v3.sub(hit, pivotWorld);
	return M.v3.len(radial) > 0.015 ? M.v3.norm(radial) : null;
}

function parseModalNumber(type, str) {
	if (!str) return null;
	if (type === 'move') return D.parseLen(str, 'mm');
	return exactNumber(str);
}

function computeEntriesForRecipe(op, recipe) {
	const entries = [];
	const piv = op.pivot;
	for (const t of op.targets) {
		if (op.type === 'move') {
			const deltaW = M.v3.scale(recipe.axis, recipe.amount);
			const newWorldPos = M.v3.add([t.beforeWorldM[12], t.beforeWorldM[13], t.beforeWorldM[14]], deltaW);
			const localPos = M.transformPoint(t.parentInv, newWorldPos).slice(0, 3);
			entries.push({ kind: t.kind, id: t.id, patch: { pos: localPos } });
		} else if (op.type === 'rotate') {
			const rad = (recipe.amount * Math.PI) / 180;
			const rotM = M.axisAngle(recipe.axis, rad);
			const toPiv = M.translation(M.v3.scale(piv, -1));
			const fromPiv = M.translation(piv);
			const newWorldM = M.multiply(fromPiv, M.multiply(rotM, M.multiply(toPiv, t.beforeWorldM)));
			const localM = M.multiply(t.parentInv, newWorldM);
			const trs = M.decomposeTRS(localM);
			entries.push({ kind: t.kind, id: t.id, patch: { pos: trs.pos, rot: trs.rot } });
		} else {
			// Scale (uniform, single-axis, or plane!)
			const s = recipe.amount;
			const affect = recipe.affect;
			const sc = [...t.beforeScale];
			for (const i of affect) sc[i] = M.clamp(sc[i] * s, G.LIMITS.minScale, G.LIMITS.maxScale);
			// If multi-selection around shared pivot, also scale offset from pivot!
			let newPos = t.beforePos;
			if (op.targets.length > 1) {
				const wp = [t.beforeWorldM[12], t.beforeWorldM[13], t.beforeWorldM[14]];
				const off = M.v3.sub(wp, piv);
				const scaledOff = [...off];
				for (const i of affect) scaledOff[i] *= s;
				newPos = M.transformPoint(t.parentInv, M.v3.add(piv, scaledOff)).slice(0, 3);
			}
			entries.push({ kind: t.kind, id: t.id, patch: { pos: newPos, scale: sc } });
		}
	}
	return entries;
}

export function applyModal() {
	const op = S.modalOp;
	if (!op) return;
	const dx = op.pointer.x - op.start.x;
	const dy = op.pointer.y - op.start.y;
	const effSnap = S.snap !== op.ctrl;
	const numeric = op.numeric === '' ? null : parseModalNumber(op.type, op.numeric);
	op.error = op.numeric !== '' && numeric === null ? 'Enter a complete number or clear it.' : '';
	if (op.error) {
		hooks.panels();
		requestRender();
		return;
	}
	const pivotScreen = projectSpatial(V, op.pivot);
	const units = V.ortho ? (2 * V.halfH) / V.h : Math.max(pivotScreen.depth, 0.05) / V.factor;
	const getAxis = (idx, frame) => (frame === 'Local' ? op.localBasis[idx] : AXES[idx]);
	const screenVecFn = (vec, at) => screenVector(V, vec, at);

	if (op.type === 'move') {
		const res = solveModalMove({
			op,
			pivot: op.pivot,
			dx,
			dy,
			units,
			viewBasis: V.basis,
			getAxis,
			screenVecFn,
			snap: effSnap,
			snapStep: S.snapStep,
			numeric,
		});
		op.error = res.error;
		op.recipe = { amount: res.amount, axis: res.axis };
		op.display = D.fmtLen(res.amount);
	} else if (op.type === 'rotate') {
		const res = solveModalRotate({
			op,
			pivotWorld: op.pivot,
			pivotScreen,
			startScreen: op.start,
			pointerScreen: op.pointer,
			dx,
			viewBasis: V.basis,
			getAxis,
			rotationRayFn: rotationRayOnStage,
			snap: effSnap,
			snapStep: 15,
			numeric,
		});
		op.error = res.error;
		op.recipe = { amount: res.angle, axis: res.axis };
		op.display = `${res.angle.toFixed(1)}°`;
	} else {
		const res = solveModalScale({
			op,
			pivotWorld: op.pivot,
			pivotScreen,
			startScreen: op.start,
			pointerScreen: op.pointer,
			dx,
			dy,
			units,
			getAxis,
			screenVecFn,
			snap: effSnap,
			snapStep: 0.1,
			numeric,
		});
		op.error = res.error;
		op.recipe = { amount: res.scale, affect: res.affect };
		op.display = `${res.scale.toFixed(2)}×`;
	}
	if (!op.error && op.recipe) {
		op.entries = computeEntriesForRecipe(op, op.recipe);
		let previewObj = obj();
		let failed = null;
		for (const e of op.entries) {
			const r = D.setEntityTransform(previewObj, e.kind, e.id, e.patch);
			if (!r.ok) {
				failed = r.message;
				break;
			}
			previewObj = r.obj;
		}
		if (failed) op.error = failed;
		else S.preview = { obj: previewObj };
	}
	hooks.panels();
	requestRender();
}

export function finishModal(accept) {
	const op = S.modalOp;
	if (!op) return;
	if (accept && op.error) return;
	S.modalOp = null;
	S.preview = null;
	marks().dataset.gesture = '';
	if (accept && op.entries.length && op.recipe) {
		const changed = op.type === 'scale' ? Math.abs(op.recipe.amount - 1) > 1e-6 : Math.abs(op.recipe.amount) > 1e-6;
		if (changed) {
			const lbl = `${op.type === 'move' ? 'Move' : op.type === 'rotate' ? 'Rotate' : 'Scale'} ${op.display}`;
			const context = modalDetailText(op);
			const lastTransform = {
				type: op.type,
				amount: op.recipe.amount,
				axis: op.recipe.axis,
				affect: op.recipe.affect,
				pivot: op.pivot,
				targets: op.targets,
				context,
				unit: op.type === 'move' ? 'mm' : op.type === 'rotate' ? '°' : '×',
				session: `tr${Date.now()}`,
			};
			A.commitTransforms(op.entries, lbl, lastTransform, { session: lastTransform.session });
		}
	}
	hooks.panels();
	requestRender();
}

export function reviseLastTransform(rawStr) {
	const lt = S.lastTransform;
	if (!lt || S.modalOp) return { error: 'No eligible transform to adjust.' };
	const val = lt.type === 'move' ? D.parseLen(rawStr, 'mm') : exactNumber(rawStr);
	if (val === null || (lt.type === 'scale' && val <= 0)) {
		return { error: lt.type === 'scale' ? 'Enter a positive multiplier.' : 'Enter a valid number.' };
	}
	const recipe = lt.type === 'scale' ? { amount: val, affect: lt.affect } : { amount: val, axis: lt.axis };
	const entries = computeEntriesForRecipe({ type: lt.type, pivot: lt.pivot, targets: lt.targets }, recipe);
	const display = lt.type === 'move' ? D.fmtLen(val) : lt.type === 'rotate' ? `${val.toFixed(1)}°` : `${val.toFixed(2)}×`;
	const nextLT = { ...lt, amount: val };
	const okd = A.commitTransforms(entries, `${lt.type === 'move' ? 'Move' : lt.type === 'rotate' ? 'Rotate' : 'Scale'} ${display}`, nextLT, { replaceLast: lt.session });
	return okd ? { ok: true } : { error: 'Could not apply value.' };
}

export function modalDetailText(op) {
	if (!op) return '';
	const base = op.constraint
		? `${op.frame} ${op.plane ? AXIS_NAMES.filter((_, i) => i !== op.axis).join('') + ' plane' : AXIS_NAMES[op.axis]}`
		: op.type === 'rotate'
			? 'View axis'
			: op.type === 'move'
				? 'View plane'
				: 'Uniform';
	const fb = op.axisFallback
		? ' · horizontal drag'
		: op.type === 'rotate' && op.rotationFallback
			? ` · ${op.rotationFallback}`
			: op.type === 'scale' && op.scaleReference?.fallback
				? ' · diagonal drag'
				: '';
	return base + fb;
}

// ---------------------------------------------------------------------------
// Pointer Plumbing

let down = null;
let lastXY = [0, 0];

export function initTools() {
	S.toolOverlay = draftOverlay;
	const el = marks();
	el.addEventListener('pointerdown', onDown);
	el.addEventListener('pointermove', onMove);
	el.addEventListener('pointerleave', () => {
		S.hover = null;
		el.dataset.cursor = 'default';
		requestRender();
	});
	el.addEventListener('pointerup', onUp);
	el.addEventListener('pointercancel', () => {
		if (S.modalOp) finishModal(false);
		down = null;
		cancelDrag();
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
		if (S.modalOp && (e.key === 'Shift' || e.key === 'Control')) {
			S.modalOp.ctrl = e.ctrlKey;
			applyModal();
		}
	});
	window.addEventListener('blur', () => {
		if (S.modalOp) finishModal(false);
		if (S.drag?.armed === 'element') cancelDrag();
		S.peek = false;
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
	if (S.modalOp) return;
	// Support trackpad horizontal/vertical pan if Shift held on wheel, otherwise zoom
	if (e.shiftKey && !e.ctrlKey) {
		cameraDrag('pan', -e.deltaX * 0.6, -e.deltaY * 0.6);
		return;
	}
	const k = Math.exp(e.deltaY * (e.ctrlKey ? 0.008 : 0.0014));
	zoomCamera(k);
}

function onDown(e) {
	marks().focus();
	const [x, y] = pos(e);
	S.cursorXY = [x, y];
	try { marks().setPointerCapture(e.pointerId); } catch {}

	// Active modal G/R/S transform: click accepts, right-click cancels
	if (S.modalOp) {
		if (e.button === 2) finishModal(false);
		else if (e.button === 0 && !S.modalOp.dragging) finishModal(true);
		return;
	}
	// Selection-first adjustment (invoked by key or menu): the first click accepts it.
	if (S.drag?.armed) {
		if (e.button === 2) return cancelDrag();
		if (e.button !== 0) return;
		const active = S.drag;
		cancelDrag();
		active.end(x, y, e);
		return;
	}

	down = { x, y, button: e.button, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, moved: false };
	// Reliable mouse & trackpad navigation alternatives: Middle-drag, Right-drag, Alt+Left-drag, or Orbit/Pan tool!
	if (e.button === 1 || e.button === 2 || (e.button === 0 && (S.tool === 'orbit' || S.tool === 'pan' || (e.altKey && S.tool !== 'select')))) {
		down.cam = S.tool === 'pan' || e.shiftKey ? 'pan' : 'orbit';
		marks().dataset.gesture = 'navigation';
		return;
	}
	if (e.button !== 0) return;
	if (S.workspace === 'world') return worldDown(x, y);

	// Shared Move / Rotate / Scale pointer tools: drag 3D handle or subject!
	if (['move', 'rotate', 'scale'].includes(S.tool)) {
		const hh = hitTransformHandle({ x, y }, S.drawnHandles);
		if (hh && S.sel.items.length) {
			startModalTransform(S.tool, { x, y }, hh, true);
			return;
		}
		const h = selectAt(x, y);
		if (h) {
			selectHit(h, e);
			startModalTransform(S.tool, { x, y }, null, true);
		} else {
			startMarquee(x, y, e);
		}
		return;
	}

	const handler = DOWN[S.tool];
	if (handler) handler(x, y, e);
}

function onMove(e) {
	const [x, y] = pos(e);
	S.cursorXY = [x, y];
	const dx = x - lastXY[0];
	const dy = y - lastXY[1];
	lastXY = [x, y];

	if (S.modalOp) {
		const op = S.modalOp;
		if (document.activeElement === document.getElementById('exact-value')) {
			op.reanchor = true;
			return;
		}
		if (op.reanchor) {
			op.physical = { x, y };
			op.reanchor = false;
			return;
		}
		if (op.awaitPointer) {
			op.start = { x, y };
			op.pointer = { x, y };
			op.physical = { x, y };
			op.awaitPointer = false;
			applyModal();
			return;
		}
		const fine = e.shiftKey ? 0.1 : 1;
		op.pointer = { x: op.pointer.x + (x - op.physical.x) * fine, y: op.pointer.y + (y - op.physical.y) * fine };
		op.physical = { x, y };
		op.ctrl = e.ctrlKey;
		applyModal();
		return;
	}

	if (down && !down.moved && Math.hypot(x - down.x, y - down.y) > PX) down.moved = true;
	if (down?.cam) {
		cameraDrag(down.cam, dx, dy);
		return;
	}
	if (S.marquee && down) {
		S.marquee.x1 = x;
		S.marquee.y1 = y;
		requestRender();
		return;
	}
	if (S.drag) {
		if (down && !down.moved) return;
		S.drag.move(x, y, e);
		requestRender();
		return;
	}
	hover(x, y, e);
}

function onUp(e) {
	const [x, y] = pos(e);
	const d = down;
	down = null;
	if (S.modalOp?.dragging) {
		finishModal(true);
		return;
	}
	if (d?.cam) {
		marks().dataset.gesture = '';
		// A right-press that did not orbit opens the contextual command menu.
		if (d.button === 2 && !d.moved) hooks.contextMenu?.(x, y);
		return;
	}
	if (S.marquee) {
		finishMarquee(e);
		return;
	}
	if (S.drag) {
		const drag = S.drag;
		if (!d || !d.moved) {
			cancelDrag();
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
}

function cancelDrag() {
	S.drag = null;
	S.preview = null;
	S.marquee = null;
	S.insetPreview = null;
	S.typeTarget = null;
	marks().dataset.cursor = 'default';
	hideReadout();
	requestRender();
}

export function cameraDrag(kind, dx, dy) {
	if (kind === 'orbit') {
		// A real orbit owns the camera again: stop any pending alignment tween and clear the caption.
		S.tween = null;
		S.cam.yaw -= dx * 0.007;
		S.cam.pitch = M.clamp(S.cam.pitch + dy * 0.006, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02);
		S.cam.aligned = '';
	} else {
		const k = V.mpp;
		S.cam.target = M.v3.add(S.cam.target, M.v3.add(M.v3.scale(V.basis.right, -dx * k), M.v3.scale(V.basis.up, dy * k)));
	}
	hooks.compass();
	requestRender();
}

function hover(x, y, e) {
	if (['move', 'rotate', 'scale'].includes(S.tool)) {
		const hh = hitTransformHandle({ x, y }, S.drawnHandles);
		if (hh) {
			marks().dataset.cursor = 'grab';
			return;
		}
	}
	const isSelect = S.workspace === 'studio' && ['select', 'move', 'rotate', 'scale'].includes(S.tool);
	const h = isSelect ? selectAt(x, y) : hitTest(x, y);
	S.hover = h;
	const el = marks();
	let cursor = 'default';
	if (S.tool === 'orbit' || S.tool === 'pan') cursor = 'grab';
	else if (S.tool === 'select') {
		if (S.faceArrow && nearArrow(x, y)) cursor = 'grab';
		else if (S.inPlace && anchorAt(x, y)) cursor = 'grab';
		else if (h) cursor = 'pointer';
	} else if (S.tool === 'draw' || S.tool === 'turn' || S.tool === 'measure') cursor = 'crosshair';
	else if (ADJUSTABLE.includes(S.tool)) cursor = canAcquire(S.tool, h) ? 'ns' : 'default';
	else if (['move', 'rotate', 'scale'].includes(S.tool)) cursor = h ? 'pointer' : 'default';
	el.dataset.cursor = cursor;
	if (S.draft) draftHover(x, y, e);
	if (S.tool === 'measure') measureHover(x, y, e);
	requestRender();
}

function nearArrow(x, y) {
	const a = S.faceArrow;
	if (!a) return false;
	return G.pointSegmentDistance([x, y], a.from, a.tip) < 12;
}

// ---------------------------------------------------------------------------
// Selection & Empty-Stage Marquee Box Select

/** Resolve which entity a click targets, respecting current drilled-in Group scope. */
function resolveHitTarget(h) {
	const it = h.item;
	if (it.kind === 'drawing') return { kind: 'drawing', id: it.drawingId };
	const o = obj();
	// Walk up parent groups to stop right beneath S.scopeGroupId
	let curKind = 'part';
	let curId = it.partId;
	let pid = it.part?.parentId || null;
	while (pid && pid !== S.scopeGroupId) {
		curKind = 'group';
		curId = pid;
		pid = D.groupOf(o, pid)?.parentId || null;
	}
	return { kind: curKind, id: curId, ...(it.member ? { repeatId: it.repeatId, member: it.member } : {}) };
}

export function setSelectionFilter(filter) {
	S.selFilter = filter;
	S.hover = null;
	S.faceArrow = null;
	marks().dataset.cursor = 'default';
	hooks.panels();
	requestRender();
}

const isPrecision = () => ['anchor', 'edge', 'face'].includes(S.selFilter);

function selectAt(x, y) {
	if (!isPrecision()) {
		const hit = hitTest(x, y);
		if (hit) return hit;
		const curve = precisionHit(x, y, 'edge', (it) => it.kind === 'drawing' && !it.mesh);
		return curve ? shapeHitOf(curve.item) : null;
	}
	return precisionHit(x, y, S.selFilter, (it) => {
		if (it.kind === 'drawing') {
			const host = D.partOf(obj(), it.drawing.host?.partId || it.drawing.offsetOf?.partId);
			return (host?.parentId || null) === S.scopeGroupId;
		}
		return !it.member && (it.part.parentId || null) === S.scopeGroupId;
	});
}

function canAcquire(tool, hit) {
	if (!hit || hit.item.member) return false;
	const { item, face } = hit;
	if (tool === 'push') return item.kind === 'drawing' || D.genOp(item.part)?.kind === 'extrude';
	if (tool === 'inset') return item.kind === 'drawing' ? !!item.drawing.offsetOf : !insetRefusalReason(item, face);
	if (tool === 'shell') return item.kind === 'part' && !shellRefusalReason(item, face);
	return item.kind === 'part';
}

function selectHit(h, e) {
	const tgt = resolveHitTarget(h);
	if (isPrecision() && h.element) return A.select(tgt.kind, tgt.id, { ...tgt, sub: h.element.ref });
	if (e.shiftKey) A.toggleSelect(tgt.kind, tgt.id, tgt);
	else A.select(tgt.kind, tgt.id, tgt);
}

function startMarquee(x, y, e) {
	if (isPrecision()) {
		down.click = () => A.select(null, null);
		return;
	}
	S.marquee = { x0: x, y0: y, x1: x, y1: y, additive: e.shiftKey };
	down.click = () => {
		S.marquee = null;
		if (S.repeatHud) A.repeatClose();
		S.inPlace = null;
		if (!e.shiftKey) A.select(null, null);
	};
}

function finishMarquee(e) {
	const mq = S.marquee;
	S.marquee = null;
	if (Math.hypot(mq.x1 - mq.x0, mq.y1 - mq.y0) < PX) {
		if (!e.shiftKey) {
			if (S.repeatHud) A.repeatClose();
			S.inPlace = null;
			A.select(null, null);
		}
		requestRender();
		return;
	}
	const minX = Math.min(mq.x0, mq.x1);
	const maxX = Math.max(mq.x0, mq.x1);
	const minY = Math.min(mq.y0, mq.y1);
	const maxY = Math.max(mq.y0, mq.y1);
	const found = [];
	const seen = new Set();
	for (const it of currentItems()) {
		if (it.member) continue;
		const b = D.itemBounds(it);
		if (!b) continue;
		const c = M.v3.scale(M.v3.add(b.min, b.max), 0.5);
		const p = project(V, c);
		if (p && p[0] >= minX && p[0] <= maxX && p[1] >= minY && p[1] <= maxY) {
			const tgt = resolveHitTarget({ item: it });
			const k = `${tgt.kind}:${tgt.id}`;
			if (!seen.has(k)) {
				seen.add(k);
				found.push(tgt);
			}
		}
	}
	if (mq.additive) {
		const merged = [...S.sel.items];
		for (const f of found) if (!merged.some((m) => m.kind === f.kind && m.id === f.id)) merged.push(f);
		A.selectMany(merged);
	} else {
		A.selectMany(found);
	}
	requestRender();
}

// ---------------------------------------------------------------------------
// Tool Pointer Handlers

const DOWN = {
	select(x, y, e) {
		if (isPrecision()) {
			const h = selectAt(x, y);
			down.click = () => h ? selectHit(h, e) : A.select(null, null);
			return;
		}
		if (S.inPlace) {
			const a = anchorAt(x, y);
			if (a) return startAnchorDrag(a);
		}
		if (S.faceArrow && nearArrow(x, y)) return startStretchDrag(S.faceArrow, e);
		if (S.repeatHandle && Math.hypot(x - S.repeatHandle.at[0], y - S.repeatHandle.at[1]) < 15) return startRepeatHandleDrag(S.repeatHandle);
		const h = selectAt(x, y);
		if (!h) {
			startMarquee(x, y, e);
			return;
		}
		const tgt = resolveHitTarget(h);
		const already = S.sel.items.some((s) => s.kind === tgt.kind && s.id === tgt.id);
		if (!already || S.sel.sub || e.shiftKey) {
			down.click = () => {
				S.inPlace = null;
				selectHit(h, e);
			};
		}
		if (tgt.kind === 'part' && !h.item.member && !S.sel.sub) startQuickMoveDrag(h, x, y, e);
	},
	draw(x, y, e) {
		drawDown(x, y, e);
	},
	push(x, y, e) {
		const h = hitTest(x, y);
		if (!h) return;
		startPushDrag(h, e);
	},
	inset(x, y, e) {
		const h = hitTest(x, y);
		if (!h) return toast('Inset needs a planar face or an existing region.');
		if (h.item.kind === 'drawing') {
			const drw = h.item.drawing;
			const host = drw.offsetOf ? currentItems().find((x) => x.kind === 'part' && x.id === drw.offsetOf.partId) : null;
			if (!host) return toast('Choose a face of an extruded body, or an inset region with a parent body.');
			return startInsetDrag(shapeHitOf(host), e);
		}
		if (h.item.kind !== 'part') {
			toast('Inset needs a planar face of an extruded body.');
			return;
		}
		const why = insetRefusalReason(h.item, h.face);
		if (why) { toast(why, 'refused'); return; }
		startInsetDrag(h, e);
	},
	turn(x, y, e) {
		turnDown(x, y, e);
	},
	bevel(x, y, e) {
		const h = hitTest(x, y);
		if (!h || h.item.kind !== 'part') {
			toast('Bevel acquires the rims of extruded or turned bodies.');
			return;
		}
		startBevelDrag(h, e);
	},
	shell(x, y, e) {
		const h = hitTest(x, y);
		if (!h || h.item.kind !== 'part') {
			toast('Shell hollows any extruded or turned body from its open face.');
			return;
		}
		const why = shellRefusalReason(h.item, h.face);
		if (why) { toast(why, 'refused'); return; }
		startShellDrag(h, e);
	},
	measure(x, y, e) {
		const { point, snapKind } = measureSnapPoint(x, y, e);
		if (!point) return;
		down.click = () => {
			if (!S.measureDraft?.a) {
				S.measureDraft = { a: point, cur: point, snapKind };
			} else {
				S.measures.push({ a: S.measureDraft.a, b: point });
				S.measureDraft = null;
				emit('measure');
				hooks.panels();
			}
			requestRender();
		};
	},
};

// Quick XZ drag in Select tool (with Alt-drag independent duplicate!). Full 3D Move is G!
function startQuickMoveDrag(h, x, y, e) {
	const o = obj();
	const part = D.partOf(o, h.item.partId);
	if (!part) return;
	const wm = D.entityWorldMatrix(o, part);
	const plane = [0, wm[13], 0];
	const start = onPlane(x, y, plane, [0, 1, 0]) || [0, 0, 0];
	const alt = e.altKey;
	let r = null;
	S.drag = {
		move(mx, my, ev) {
			const p = onPlane(mx, my, plane, [0, 1, 0]);
			if (!p) return;
			let d = M.v3.sub(p, start);
			d = [snapLen(d[0], ev), 0, snapLen(d[2], ev)];
			r = alt
				? D.duplicatePart(o, part.id, d)
				: D.setEntityTransform(o, 'part', part.id, { pos: M.v3.add(part.pos, d) }, 'Move part');
			S.preview = r.ok ? { obj: r.obj } : null;
			readout(mx, my, `<em>${alt ? 'Duplicate' : 'Move XZ'}</em> <b>${D.fmtLen(d[0])}, ${D.fmtLen(d[2])}</b> <em>· press G for 3D / Y</em>`);
		},
		end() {
			if (!r) return;
			if (alt && r.ok) {
				if (commit(r)) {
					A.select('part', r.partId);
					emit('duplicate');
				}
			} else commit(r);
		},
	};
}

// Region-preserving Face Stretch handle (Shift scales proportionally instead)
function startStretchDrag(arrowInfo, e, anchorArg) {
	const o = obj();
	const part = D.partOf(o, arrowInfo.item.partId);
	const eo = D.effectiveObject(o);
	const eff = D.partOf(eo, part.id);
	const [port, side] = FACE_PORT[arrowInfo.face];
	const fr = arrowInfo.frame;
	const scale = e.shiftKey;
	const startV = D.portValue(eo, eff, port);
	const k = arrowInfo.face === 'curved' ? 2 : 1;
	const anchor = anchorPoint(anchorArg);
	const t0 = axisDrag(fr.p, fr.n, anchor.x, anchor.y);
	let val = startV;
	let res = null;
	const evalVal = (v) => {
		val = Math.max(0.002, v);
		if (scale) {
			const s = Math.max(0.05, val / Math.max(0.002, startV));
			const ns = part.scale.map((c) => c * s);
			res = D.setEntityTransform(o, 'part', part.id, { scale: ns }, `Scale ×${s.toFixed(2)}`);
			return `<em>Scale</em> <b>×${s.toFixed(2)}</b>`;
		}
		res = D.setPortValue(o, 'part', part.id, port, val, { side });
		return `<em>Resize · ${D.portWords(port)}</em> <b>${D.fmtLen(val)}</b>`;
	};
	S.drag = {
		move(x, y, ev) {
			const t = axisDrag(fr.p, fr.n, x, y) - t0;
			const html = evalVal(snapLen(startV + t * k, ev));
			S.preview = res?.ok ? { obj: res.obj } : null;
			readout(x, y, html + (res && !res.ok && res.held ? ` <em style="color:#ffcf8a">· ${D.issueWords(res.issues[0])}</em>` : ''));
			S.typeTarget = (text) => {
				const tv = D.parseLen(text, D.unitOf(startV));
				if (tv === null) return;
				evalVal(tv);
				finish();
			};
		},
		end() {
			finish();
		},
	};
	const finish = () => {
		S.typeTarget = null;
		if (!res) return;
		commit(res, { partId: part.id });
		S.preview = null;
	};
}

function startRepeatHandleDrag(hd) {
	const o = obj();
	const r = D.effectiveRepeat(o, D.repeatOf(o, hd.repeatId));
	const port = r.mode === 'span' ? 'length' : 'spacing';
	let value = r[port];
	S.drag = {
		move(x, y, ev) {
			const span = Math.abs(axisDrag(hd.origin, hd.dir, x, y));
			const scale = port === 'length' ? 1 : Math.max(1, r.count - 1);
			value = Math.max(0.002, snapLen(span / scale, ev));
			const result = D.setPortValue(o, 'repeat', r.id, port, value);
			S.preview = result.ok ? { obj: result.obj } : null;
			readout(x, y, `<em>${D.portWords(port)}</em> <b>${D.fmtLen(value)}</b>`);
		},
		end() {
			if (value !== r[port]) A.setPort({ scope: 'repeat', id: r.id, port }, value);
		},
	};
}

// ---------------------------------------------------------------------------
// Drawing (Immediate hover plane preview, Standing XY/YZ via Shift+Z/X, 3D Spatial Path, Click-Move-Type-Enter!)

/**
 * The three cardinal construction planes at the world origin. The same table feeds
 * plane locks and empty-space inference, so the drawn plane always agrees with the
 * grid the view is showing.
 */
const CANONICAL_SHEETS = {
	y: { pos: [0, 0, 0], rot: [0, 0, 0], standing: false, host: null, where: 'Ground (XZ)', label: 'Ground XZ' },
	z: { pos: [0, 0, 0], rot: [0, 0, 0], standing: true, host: null, where: 'Front plane (XY)', label: 'Front XY' },
	x: { pos: [0, 0, 0], rot: [0, Math.PI / 2, 0], standing: true, host: null, where: 'Side plane (YZ)', label: 'Side YZ' },
};

const VIEW_SHEET_AXIS = { top: 'y', bottom: 'y', front: 'z', back: 'z', left: 'x', right: 'x' };

/** Plane the current cardinal view owns: Top/Bottom XZ, Front/Back XY, Left/Right YZ. Perspective keeps the ground. */
function cameraSheet() {
	const view = (S.cam.aligned || '').toLowerCase();
	const axis = S.cam.ortho && view ? VIEW_SHEET_AXIS[view] || 'y' : 'y';
	return { ...CANONICAL_SHEETS[axis], pos: [0, 0, 0] };
}

function sheetNormalOf(sh) {
	const m = M.compose(sh.pos, sh.rot);
	return M.v3.norm(M.transformDir(m, sh.standing ? [0, 0, 1] : [0, 1, 0]));
}

/** Two sheets describe the same plane: same normal direction and same position along it. */
function samePlane(a, b) {
	if (!a || !b) return false;
	const na = sheetNormalOf(a);
	const nb = sheetNormalOf(b);
	return M.v3.dot(na, nb) > 0.9999 && Math.abs(M.v3.dot(M.v3.sub(b.pos, a.pos), na)) < 1e-4;
}

/** Two sheets are the identical coordinate frame: same origin, orientation and standing flag. */
function sameFrame(a, b) {
	if (!a || !b) return false;
	if (!!a.standing !== !!b.standing) return false;
	const pa = a.pos || [0, 0, 0];
	const pb = b.pos || [0, 0, 0];
	const ra = a.rot || [0, 0, 0];
	const rb = b.rot || [0, 0, 0];
	for (let i = 0; i < 3; i += 1) {
		if (Math.abs(pa[i] - pb[i]) > 1e-9) return false;
		if (Math.abs(ra[i] - rb[i]) > 1e-9) return false;
	}
	return true;
}

export function inferSheet(x, y) {
	const h = hitTest(x, y);
	if (!h) return cameraSheet();
	if (h.item.kind === 'drawing') return { pos: [...h.item.drawing.pos], rot: [...h.item.drawing.rot], standing: !!h.item.drawing.standing, host: h.item.drawing.host, where: h.item.drawing.name };
	const part = h.item.part;
	if (h.item.member) return { refused: 'Draw on the source part, not a repeat member.' };
	const gen = D.genOp(part);
	if (h.face === 'top' && gen?.kind === 'extrude') {
		const wm = h.item.model;
		const p = M.transformPoint(wm, sheetPoint(h.item.drawing, 0, 0, gen.extent)).slice(0, 3);
		return { pos: p, rot: [...part.rot], standing: h.item.drawing.standing, host: { partId: part.id, face: 'top' }, where: `Top of ${part.name}`, finish: part.finish };
	}
	if (h.face === 'curved' || h.face === 'edge') return { refused: 'Drawing on curved faces requires surface projection (future study).' };
	const n = h.hit.normal;
	if (Math.abs(n[1]) > 0.9) return { pos: [h.hit.point[0], h.hit.point[1], h.hit.point[2]], rot: [0, 0, 0], standing: false, host: null, where: `Level face of ${part.name}` };
	if (Math.abs(n[1]) < 0.05) {
		const yaw = Math.atan2(n[0], n[2]);
		return { pos: [...h.hit.point], rot: [0, yaw, 0], standing: true, host: { partId: part.id, face: 'side' }, where: `Side of ${part.name}`, finish: part.finish };
	}
	return { refused: 'Place a Reference Plane to draw on an angled face.' };
}

function sheetModel(sh) {
	const off = S.draft?.offset || 0;
	const m = M.compose(sh.pos, sh.rot);
	const shift = sh.standing ? [0, 0, off] : [0, off, 0];
	return off ? M.multiply(m, M.translation(shift)) : m;
}

/** The plane's own world directions: u across, v up-or-depth, n its normal. */
function sheetBasis(sh) {
	const m = sheetModel(sh);
	return {
		u: M.v3.norm(M.transformDir(m, [1, 0, 0])),
		v: M.v3.norm(M.transformDir(m, sh.standing ? [0, 1, 0] : [0, 0, 1])),
		n: M.v3.norm(M.transformDir(m, sh.standing ? [0, 0, 1] : [0, 1, 0])),
	};
}

/**
 * Plane-local drawing coordinates. A nearly edge-on plane refuses instead of
 * projecting an enormous, unusable world distance from a tiny pointer move.
 */
function sheetUV(x, y, sh) {
	const { n } = sheetBasis(sh);
	const ray = screenRay(V, x, y);
	if (Math.abs(M.v3.dot(ray.dir, n)) < 0.14) {
		if (S.draft) S.draft.edgeOn = true;
		return null;
	}
	if (S.draft) S.draft.edgeOn = false;
	const m = sheetModel(sh);
	const p = M.rayPlane(ray.origin, ray.dir, [m[12], m[13], m[14]], n);
	if (!p) return null;
	const l = M.transformPoint(M.invert(m), p);
	const u = l[0] - (S.draft?.origin?.[0] || 0);
	const v = (sh.standing ? l[1] : l[2]) - (S.draft?.origin?.[1] || 0);
	return [u, v];
}

export function sheetToWorld(u, v, sh = S.draft?.sheet) {
	if (!sh) return [0, 0, 0];
	const o = S.draft?.origin || [0, 0];
	const pt = sh.standing ? [u + o[0], v + o[1], 0] : [u + o[0], 0, v + o[1]];
	return M.transformPoint(sheetModel(sh), pt).slice(0, 3);
}

function snapUV(uv, ev) {
	const d = S.draft;
	let [u, v] = uv.map((c) => snapLen(c, ev));
	d.snapNote = null;
	if (!snapOn(ev)) return [u, v];
	const tol = V.mpp * 9;
	const targets = [[-(d.origin?.[0] || 0), -(d.origin?.[1] || 0)], ...d.pts];
	for (const t of targets) {
		if (Math.hypot(uv[0] - t[0], uv[1] - t[1]) < tol) {
			d.snapNote = 'snap';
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

/**
 * Lock a construction plane. A constraint change is never a destructive reset: the
 * existing points are rebased when the new plane contains them, refused with a
 * reason when it does not, and a spatial drawing is left untouched.
 */
export function lockCardinalSheet(planeKey) {
	const d = S.draft;
	if (!d || d.kind !== 'draw') return;
	const k = { xz: 'y', xy: 'z', yz: 'x', y: 'y', z: 'z', x: 'x' }[planeKey] || 'y';
	const next = CANONICAL_SHEETS[k];
	if (d.spatial) {
		toast('This drawing already left its plane — Enter finishes it, Esc starts a new one.');
		return;
	}
	const identical = sameFrame(d.sheet, next);
	const world = d.sheet ? d.pts.map((p) => sheetToWorld(p[0], p[1], d.sheet)) : [];
	const n = sheetNormalOf(next);
	const offPlane = world.find((p) => Math.abs(M.v3.dot(M.v3.sub(p, next.pos), n)) > 1e-4);
	if (d.pts.length && !identical && offPlane) {
		toast(`Those points are not on ${next.label}. Finish this drawing (Enter), or Esc to start a new one.`, 'refused');
		return;
	}
	d.sheet = next;
	d.locked = true;
	if (!identical) {
		d.origin = [0, 0];
		d.offset = 0;
		d.planeAxis = null;
		if (world.length) {
			// Rebase the points into the new frame so their world positions are unchanged,
			// even when the two frames are coplanar but differently originated or oriented.
			const inv = M.invert(M.compose(next.pos, next.rot));
			d.pts = world.map((p, i) => {
				const l = M.transformPoint(inv, p);
				return [l[0], next.standing ? l[1] : l[2], !!d.pts[i][2]];
			});
			toast(`Drawing now on ${next.label} — points kept.`);
		}
	}
	emit('sheet-locked', { standing: d.sheet.standing });
	hooks.panels();
	requestRender();
}

function axisInPlane(sh, idx) {
	const { n } = sheetBasis(sh);
	return Math.abs(M.v3.dot(AXES[idx], n)) < 0.5;
}

/**
 * One predictable planar-to-spatial transition: pressing the axis that leaves the
 * locked plane raises the drawing into space from its existing points. Pressing an
 * in-plane axis simply constrains the next segment. Nothing happens by accident.
 */
export function drawAxisConstraint(idx) {
	const d = S.draft;
	if (!d || d.kind !== 'draw') return;
	if (d.spatial) {
		d.axisLock = idx;
		toast(`Spatial segment along ${AXIS_NAMES[idx]} · Enter finishes, Backspace removes the last point.`);
		hooks.panels();
		requestRender();
		return;
	}
	if (!d.sheet) {
		toast('Place the first point, or lock a plane with Shift+X / Y / Z.');
		return;
	}
	if (axisInPlane(d.sheet, idx)) {
		d.planeAxis = d.planeAxis === idx ? null : idx;
		toast(d.planeAxis === null ? 'Free within the plane.' : `Next segment follows ${AXIS_NAMES[idx]} in the plane.`);
		hooks.panels();
		requestRender();
		return;
	}
	releasePlane(idx);
}

/** Lift the current drawing off its plane along an out-of-plane axis. */
function releasePlane(idx) {
	const d = S.draft;
	if (!d.pts.length) {
		toast('Place a point on the plane first, then press the axis that leaves it.');
		return;
	}
	const world = d.pts.map((p) => sheetToWorld(p[0], p[1], d.sheet));
	d.pts3d = world.map((p, i) => [p[0], p[1], p[2], !!d.pts[i][2]]);
	d.pts = [];
	d.spatial = true;
	d.axisLock = idx;
	d.planeAxis = null;
	toast(`Leaving ${d.sheet.label || 'the plane'} along ${AXIS_NAMES[idx]} · X / Y / Z change axis · Enter finishes.`);
	hooks.panels();
	requestRender();
}

/** Constrain a plane point to the active in-plane axis through the previous point. */
function applyPlaneAxis(uv, sh) {
	const d = S.draft;
	if (d.planeAxis === null || d.planeAxis === undefined) return uv;
	const last = d.pts[d.pts.length - 1];
	if (!last) return uv;
	const dirWorld = AXES[d.planeAxis];
	const local = M.transformDir(M.invert(sheetModel(sh)), dirWorld);
	const dir = sh.standing ? [local[0], local[1]] : [local[0], local[2]];
	const len = Math.hypot(dir[0], dir[1]) || 1;
	const du = dir[0] / len;
	const dv = dir[1] / len;
	const t = (uv[0] - last[0]) * du + (uv[1] - last[1]) * dv;
	return [last[0] + du * t, last[1] + dv * t];
}

function drawDown(x, y, e) {
	const d = S.draft;
	// Spatial continuation: every further point follows the active world axis from the previous point.
	if (d.spatial) {
		const last = d.pts3d[d.pts3d.length - 1];
		if (!last) return;
		const idx = d.axisLock ?? 1;
		const dir = AXES[idx];
		const t = snapLen(axisDrag(last, dir, x, y), e, 0.001);
		if (Math.abs(t) < 1e-4) return;
		d.pts3d.push([last[0] + dir[0] * t, last[1] + dir[1] * t, last[2] + dir[2] * t, false]);
		hooks.panels();
		requestRender();
		return;
	}
	if (!d.sheet) {
		const sh = inferSheet(x, y);
		if (sh.refused) {
			toast(sh.refused, 'refused');
			return;
		}
		d.sheet = sh;
		d.locked = true;
		emit('sheet-locked', { host: !!sh.host, standing: !!sh.standing });
		hooks.panels();
	}
	if (d.reZero) {
		const uv = sheetUV(x, y, d.sheet);
		if (uv) d.origin = [(d.origin?.[0] || 0) + snapLen(uv[0], e), (d.origin?.[1] || 0) + snapLen(uv[1], e)];
		d.reZero = false;
		hooks.panels();
		requestRender();
		return;
	}
	const uv0 = sheetUV(x, y, d.sheet);
	if (!uv0) {
		if (d.edgeOn) toast('This plane is nearly edge-on. Orbit slightly, or lock another plane with Shift+X / Y / Z.', 'refused');
		return;
	}
	const uv = applyPlaneAxis(snapUV(uv0, e), d.sheet);
	if (d.shape === 'line') {
		if (d.pts.length >= 3) {
			const f = project(V, sheetToWorld(d.pts[0][0], d.pts[0][1]));
			if (f && Math.hypot(f[0] - x, f[1] - y) < 11) return finishOutline(true);
		}
		// Click = corner, drag = on-curve smooth point.
		down.click = () => {
			d.pts.push([uv[0], uv[1], false]);
			requestRender();
		};
		S.drag = {
			move() {},
			end() {
				d.pts.push([uv[0], uv[1], true]);
				requestRender();
			},
			click() {
				d.pts.push([uv[0], uv[1], false]);
				requestRender();
			},
		};
		return;
	}
	// Click-move-click with hands-free typing, or drag-release, for Rectangle & Circle.
	if (!d.pts.length) {
		d.pts = [uv];
		d.cursor = uv;
		down.click = () => {
			drawReadout(x, y);
		};
		S.drag = {
			move(mx, my, ev) {
				const raw = sheetUV(mx, my, d.sheet);
				d.cursor = raw ? applyPlaneAxis(snapUV(raw, ev), d.sheet) : d.cursor;
				drawReadout(mx, my);
			},
			end() {
				finishShape();
			},
			click() {
				drawReadout(x, y);
			},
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
	if (d.shape === 'rect') html = `<em>Rectangle</em> <b>${D.fmtLen(Math.abs(c[0] - a[0]))} × ${D.fmtLen(Math.abs(c[1] - a[1]))}</b> <em>· type W, D</em>`;
	else if (d.shape === 'circle') html = `<em>Circle</em> <b>Ø ${D.fmtLen(2 * Math.hypot(c[0] - a[0], c[1] - a[1]))}</b> <em>· type Ø</em>`;
	else html = `<em>Segment</em> <b>${D.fmtLen(Math.hypot(c[0] - a[0], c[1] - a[1]))}</b>`;
	readout(x, y, html + (d.snapNote ? ` <em>· ${d.snapNote}</em>` : ''));
	S.typeTarget = (text) => {
		const nums = text.split(/[x×,\s]+/).filter(Boolean).map((t) => D.parseLen(t, 'mm'));
		if (nums.some((n) => n === null) || !nums.length) return;
		const su = Math.sign((d.cursor?.[0] ?? a[0] + 1) - a[0]) || 1;
		const sv = Math.sign((d.cursor?.[1] ?? a[1] + 1) - a[1]) || 1;
		if (d.shape === 'rect') d.cursor = [a[0] + su * nums[0], a[1] + sv * (nums[1] ?? nums[0])];
		else if (d.shape === 'circle') d.cursor = [a[0] + nums[0] / 2, a[1]];
		finishShape();
	};
}

function draftHover(x, y, e) {
	const d = S.draft;
	if (d.kind === 'draw') {
		if (d.spatial) {
			const prev = d.pts3d[d.pts3d.length - 1];
			const idx = d.axisLock ?? 1;
			const dir = AXES[idx];
			const t = prev ? snapLen(axisDrag(prev, dir, x, y), e, 0.001) : 0;
			d.cursor3 = prev ? [prev[0] + dir[0] * t, prev[1] + dir[1] * t, prev[2] + dir[2] * t] : null;
			if (d.cursor3 && prev) {
				readout(x, y, `<em>Spatial · along ${AXIS_NAMES[idx]}</em> <b>${D.fmtLen(Math.abs(t))}</b> <em>· Enter finishes</em>`);
			}
			return;
		}
		if (!d.sheet) {
			const sh = inferSheet(x, y);
			d.hoverSheet = sh.refused ? null : sh;
			d.hoverRefused = sh.refused || null;
			return;
		}
		const uv = sheetUV(x, y, d.sheet);
		if (uv) d.cursor = applyPlaneAxis(snapUV(uv, e), d.sheet);
		if (d.pts.length) drawReadout(x, y);
		else if (d.edgeOn && S.cursorXY) hideReadout();
		else hideReadout();
	} else if (d.kind === 'turn') turnHover(x, y, e);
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
	const sm = sheetModel(d.sheet);
	const sheet = { pos: [sm[12], sm[13], sm[14]], rot: [...d.sheet.rot], standing: !!d.sheet.standing, host: d.sheet.host, finish: d.sheet.finish };
	if (d.shape === 'rect') {
		if (Math.abs(c[0] - a[0]) < 0.002 || Math.abs(c[1] - a[1]) < 0.002) return toast('Click or drag a second corner (or type W, D).');
		A.drawShape(sheet, { kind: 'rect', u0: a[0] + o[0], v0: a[1] + o[1], u1: c[0] + o[0], v1: c[1] + o[1] }, 'Rectangle');
	} else if (d.shape === 'circle') {
		const r = Math.hypot(c[0] - a[0], c[1] - a[1]);
		if (r < 0.002) return toast('Click or drag to set the diameter (or type Ø).');
		A.drawShape(sheet, { kind: 'circle', cu: a[0] + o[0], cv: a[1] + o[1], r }, 'Circle');
	}
	requestRender();
}

export function finishOutline(closed = true) {
	const d = S.draft;
	if (!d) return;
	if (d.spatial) {
		if ((d.pts3d?.length || 0) >= 2) A.drawSpatialPath(d.pts3d);
		d.pts3d = [];
		d.spatial = false;
		d.axisLock = null;
		d.sheet = null;
		d.locked = false;
		hideReadout();
		hooks.panels();
		requestRender();
		return;
	}
	const minPts = closed ? 3 : 2;
	if (d.pts.length < minPts) {
		toast(closed ? 'A closed outline needs at least three points.' : 'A curve needs at least two points.');
		return;
	}
	const o = d.origin || [0, 0];
	const sm = sheetModel(d.sheet);
	const sheet = { pos: [sm[12], sm[13], sm[14]], rot: [...d.sheet.rot], standing: !!d.sheet.standing, host: d.sheet.host, finish: d.sheet.finish };
	A.drawShape(sheet, { kind: 'outline', closed, pts: d.pts.map((p) => [p[0] + o[0], p[1] + o[1], !!p[2]]) }, closed ? 'Outline' : 'Curve');
	d.pts = [];
	d.planeAxis = null;
	hideReadout();
	requestRender();
}

// ---------------------------------------------------------------------------
// A local operation owns one semantic selection and previews the same source
// command that it will commit. Pointer and exact input never mutate accepted geometry.
function startElementAdjust(type, target, pointer = null, dragging = false) {
	if (!target) return false;
	const { item, element } = target;
	const o = obj();
	const kind = item.kind;
	const id = item.key;
	const d = item.drawing;
	const start = pointer || (S.cursorXY ? { x: S.cursorXY[0], y: S.cursorXY[1] } : { x: V.w / 2, y: V.h / 2 });
	const origin = element.paths[0][0];
	const spatial = !!element.spatialKeys;
	const planeAxis = d.standing ? [0, 0, 1] : [0, 1, 0];
	const inv = M.invert(item.model);
	const planeNormal = spatial ? V.basis.forward : M.v3.norm(d.standing ? [inv[2], inv[6], inv[10]] : [inv[1], inv[5], inv[9]]);
	const uv = (x, y) => {
		const p = onPlane(x, y, origin, planeNormal);
		return p ? M.transformPoint(inv, p).slice(0, 3) : null;
	};
	const startLocal = uv(start.x, start.y);
	const changeProfile = (change, label) => {
		const loops = D.clone(d.loops);
		const loop = loops.find((l) => l.key === element.loop);
		for (const a of loop.anchors) if ((element.keys || [element.lip.key]).includes(a.key)) change(a);
		return D.setDrawingLoops(o, id, kind === 'part', loops, d.nextKey, label);
	};
	let evaluate;
	let update;
	let format;
	let title;
	let value;
	if (type === 'scale' && element.lip) {
		const shell = D.findOp(item.part, 'shell');
		const wall = shell?.wall || 0;
		const radialScale = Math.max(M.v3.len(M.transformDir(item.model, [1, 0, 0])), M.v3.len(M.transformDir(item.model, [0, 0, 1])));
		const diameter = 2 * (element.lip.u - wall) * radialScale;
		const mpp = 1 / projectSpatial(V, origin).factor;
		value = diameter;
		title = shell ? 'Opening diameter' : 'Top diameter';
		format = D.fmtLen;
		update = (x, y, event) => snapLen(diameter + 2 * (x - start.x) * mpp * (event.shiftKey ? 0.1 : 1), event, 0.001);
		evaluate = (size) => {
			if (size < 0.001) return { ok: false, message: 'Diameter must be at least 1 mm.' };
			return changeProfile((a) => { a.u = wall + size / (2 * radialScale); }, `Resize ${shell ? 'opening' : 'top'} · ${D.fmtLen(size)}`);
		};
	} else if (type === 'push' && element.direction) {
		const dir = sheetPoint(d, ...element.direction);
		const worldDir = M.transformDir(item.model, dir);
		const scale = M.v3.len(worldDir);
		const axis = M.v3.norm(worldDir);
		const offset = axisDrag(origin, axis, start.x, start.y);
		value = 0;
		title = 'Offset side face';
		format = D.fmtLen;
		update = (x, y, ev) => snapLen(axisDrag(origin, axis, x, y) - offset, ev, 0.001);
		evaluate = (length) => changeProfile((a) => {
			a.u += (length / scale) * element.direction[0];
			a.v += (length / scale) * element.direction[1];
		}, `Offset side face · ${D.fmtLen(length)}`);
	} else if (type === 'push' && element.face === 'top') {
		const axis = planeNormal;
		const scale = M.v3.len(M.transformDir(item.model, planeAxis));
		const offset = axisDrag(origin, axis, start.x, start.y);
		const height = D.genOp(item.part).extent * scale;
		value = height;
		title = 'Extrusion extent';
		format = D.fmtLen;
		update = (x, y, ev) => snapLen(height + axisDrag(origin, axis, x, y) - offset, ev, 0.001);
		evaluate = (length) => D.setPortValue(o, 'part', id, 'height', (length / scale) * item.part.scale[d.standing ? 2 : 1]);
	} else if (type === 'move' && (element.keys || spatial) && element.ref.kind !== 'face') {
		if (!startLocal) {
			toast('Orbit to see the drawing plane before moving this element.', 'refused');
			return false;
		}
		title = `Move ${element.label.toLowerCase()}`;
		format = (delta) => delta.map(D.fmtLen).join(' · ');
		value = spatial ? [0, 0, 0] : [0, 0];
		update = (x, y, ev) => {
			const p = uv(x, y);
			if (!p) return value;
			const delta = M.v3.sub(p, startLocal);
			return (spatial ? delta : [delta[0], delta[d.standing ? 1 : 2]]).map((v) => snapLen(v, ev, 0.001));
		};
		evaluate = (delta) => {
			if (spatial) {
				const next = D.clone(o);
				const drawing = D.drawingOf(next, id);
				for (const a of drawing.pts3d) if (element.spatialKeys.includes(a.key)) [a.x, a.y, a.z] = M.v3.add([a.x, a.y, a.z], delta);
				return { ok: true, obj: next, label: title };
			}
			return changeProfile((a) => { a.u += delta[0]; a.v += delta[1]; }, title);
		};
	} else {
		toast(`${element.label} does not support this transform. Try G on an anchor or segment, S on a turned rim, or P on an extruded face.`, 'refused');
		return false;
	}
	let result = null;
	const initial = value;
	const finish = () => {
		S.typeTarget = null;
		if (result) commit(result, { partId: kind === 'part' ? id : null });
	};
	const exact = (raw) => {
		const length = D.parseLen(raw, 'mm');
		if (!Number.isFinite(length)) return toast('Enter a length in mm or m.', 'refused');
		cancelDrag();
		result = length === initial ? null : evaluate(length);
		finish();
	};
	S.drag = {
		armed: dragging ? null : 'element',
		move(x, y, event) {
			value = update(x, y, event);
			result = JSON.stringify(value) === JSON.stringify(initial) ? null : evaluate(value);
			S.preview = result?.ok ? { obj: result.obj } : null;
			const detail = result?.held ? D.issueWords(result.issues[0]) : result?.message;
			const safe = detail?.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
			readout(x, y, `<em>${title}</em> <b>${format(value)}</b>${safe ? ` <em>· ${safe}</em>` : ''}`);
		},
		end: finish,
	};
	if (typeof value === 'number') S.typeTarget = exact;
	readout(start.x, start.y, `<em>${title}</em> <b>${format(value)}</b>`);
	marks()?.focus();
	requestRender();
	return true;
}

// Push/Pull, Inset, Bevel, Shell (Direct Face/Edge/Region Acquisition!)

const anchorPoint = (anchor) => anchor || { x: down?.x ?? V.w / 2, y: down?.y ?? V.h / 2 };

function startPushDrag(h, e, anchorArg) {
	const o = obj();
	const anchor = anchorPoint(anchorArg);
	const it = h.item;
	if (it.member) return toast('Push the source part itself; repeat members follow.');
	if (it.kind === 'part') {
		const gen = D.genOp(it.part);
		if (gen?.kind !== 'extrude') return toast('Push/Pull acts on planar faces or drawings; edit a turned body via its silhouette (V) or Shell (H).');
		if (h.face !== 'top' && h.face !== 'bottom' && FACE_PORT[h.face]) return startStretchDrag({ item: it, face: h.face, frame: faceFrame(it, h.face) }, e, anchor);
		const fr = faceFrame(it, 'top');
		const t0 = axisDrag(fr.p, fr.n, anchor.x, anchor.y);
		const scale = it.part.scale[it.drawing.standing ? 2 : 1];
		const start = gen.extent * scale;
		let amt = start;
		S.drag = {
			move(x, y, ev) {
				amt = Math.max(0.001, snapLen(start + axisDrag(fr.p, fr.n, x, y) - t0, ev, 0.001));
				const r = D.setExtrudeExtent(o, it.partId, amt / scale);
				S.preview = r.ok ? { obj: r.obj } : null;
				readout(x, y, `<em>Push/Pull</em> <b>${D.fmtLen(amt)}</b>`);
				S.typeTarget = (text) => {
					const v = D.parseLen(text, 'mm');
					if (v === null) return;
					S.drag = null;
					S.preview = null;
					hideReadout();
					A.pushPull('part', it.partId, v / scale);
				};
			},
			end() {
				S.typeTarget = null;
				if (Math.abs(amt - start) > 1e-6) A.pushPull('part', it.partId, amt / scale);
			},
		};
		return;
	}
	// Drawing region Push/Pull!
	const drw = it.drawing;
	const fr = flatFrame(it);
	const t0 = axisDrag(fr.p, fr.n, anchor.x, anchor.y);
	const hosted = A.regionInside(drw.id);
	const host = hosted ? D.partOf(o, drw.host.partId) : null;
	const hostH = host ? D.genOp(host).extent : 0;
	let amount = 0;
	let r = null;
	const evalAt = (a) => {
		amount = a;
		if (!hosted) {
			r = D.extrudeDrawing(o, drw.id, Math.max(0.001, Math.abs(a)), { name: drw.name });
			return `<em>Push/Pull</em> <b>${D.fmtLen(Math.abs(a))}</b>`;
		}
		const through = -a >= hostH - 1e-5;
		const reading = a >= 0 ? 'boss' : through ? 'through' : 'recess';
		r = D.regionToFeature(o, drw.id, host.id, reading, Math.abs(a));
		return reading === 'boss'
			? `<em>Join</em> <b>${D.fmtLen(a)}</b> <em>· drag inward to recess</em>`
			: reading === 'through'
				? `<em>Cut through</em> <b>${host.name}</b>`
				: `<em>Recess</em> <b>${D.fmtLen(-a)}</b>`;
	};
	S.drag = {
		move(x, y, ev) {
			let a = snapLen(axisDrag(fr.p, fr.n, x, y) - t0, ev, 0.001);
			if (hosted && a < 0 && Math.abs(-a - hostH) < V.mpp * 10) a = -hostH;
			if (hosted && a < -hostH) a = -hostH;
			const html = evalAt(a);
			S.preview = r?.ok ? { obj: r.obj } : null;
			readout(x, y, html + (r && !r.ok && r.held ? ` <em style="color:#ffcf8a">· ${D.issueWords(r.issues[0])}</em>` : ''));
			S.typeTarget = (text) => {
				const v = D.parseLen(text.replace(/^-/, ''), 'mm');
				if (v === null) return;
				const neg = text.trim().startsWith('-') || a < 0;
				S.drag = null;
				S.preview = null;
				hideReadout();
				A.pushPull('drawing', drw.id, neg && hosted ? -v : v);
			};
		},
		end() {
			S.typeTarget = null;
			if (Math.abs(amount) > 1e-6) A.pushPull('drawing', drw.id, amount);
		},
	};
}

/**
 * Inset is a boundary-derived Draw method: it previews an inner boundary at a controlled
 * offset and accepts it as a selectable region. It never recesses the body on its own.
 * Dragging one way increases the offset, dragging back decreases it (never "distance from start").
 */
function startInsetDrag(h, e, anchorArg) {
	const anchor = anchorPoint(anchorArg);
	const it = h.item;
	if (it.kind !== 'part') return toast('Inset needs a planar face of an extruded body.');
	const part = it.part;
	if (D.genOp(part)?.kind !== 'extrude') return toast('Inset needs a planar face of an extruded body.');
	if (h.face && h.face !== 'top') return toast(`Inset works on the top face in this specimen — the ${FACE_WORDS[h.face] || 'acquired'} face is not supported.`, 'refused');
	const region = A.insetRegionOf(part.id);
	const startAmt = region?.offsetOf?.amount || 0;
	const x0 = anchor.x;
	let amt = startAmt;
	const preview0 = A.previewInset(part.id, startAmt);
	S.insetPreview = { item: it, amount: startAmt, ok: preview0.ok, note: preview0.ok ? '' : preview0.message, ring: preview0.ring };
	S.drag = {
		move(x, y, ev) {
			amt = Math.max(0, snapLen(startAmt + (x - x0) * V.mpp, ev, 0.001));
			const preview = A.previewInset(part.id, amt);
			S.insetPreview = { item: it, amount: amt, ok: preview.ok, note: preview.ok ? '' : preview.message, ring: preview.ring };
			S.preview = null;
			readout(x, y, `<em>Inset</em> <b>${D.fmtLen(amt)}</b> <em>· top face</em>${preview.ok ? '' : ` <em style="color:#ffcf8a">· ${preview.message}</em>`}`);
			S.typeTarget = (text) => {
				const v = D.parseLen(text, 'mm');
				if (v === null) return;
				S.drag = null;
				S.insetPreview = null;
				hideReadout();
				if (A.applyInsetRegion(part.id, v)) A.select('drawing', A.insetRegionOf(part.id)?.id);
			};
		},
		end() {
			S.typeTarget = null;
			S.insetPreview = null;
			if (amt > 0.0005 && A.applyInsetRegion(part.id, amt)) A.select('drawing', A.insetRegionOf(part.id)?.id);
		},
	};
}

function startBevelDrag(h, e, anchorArg) {
	const anchor = anchorPoint(anchorArg);
	const o = obj();
	const part = A.working(h.item.partId).part;
	const gen = D.genOp(part);
	const top = gen.kind === 'revolve' || h.face === 'top' || (h.face !== 'bottom' && h.hit.localPoint[h.item.drawing.standing ? 2 : 1] > gen.extent / 2);
	const which = top ? 'top' : 'bottom';
	const cur = D.findOp(part, 'bevel');
	const port = top ? 'bevelTop' : 'bevelBottom';
	const driven = D.bindingFor(o, 'part', part.id, port);
	const start = (driven ? D.portValue(o, h.item.part, port) : cur?.[which]) || 0;
	const plan = (value) => driven ? D.setPortValue(o, 'part', part.id, port, value) : D.setBevel(o, part.id, { [which]: value });
	const accept = (value) => driven ? A.setPort({ scope: 'part', id: part.id, port }, value) : A.applyBevel(part.id, { [which]: value });
	const fr = faceFrame(h.item, top ? 'top' : 'bottom');
	const t0 = axisDrag(fr.p, fr.n, anchor.x, anchor.y);
	// Compute soft limit tick once at drag start (only displayed when genuinely verified!)
	const maxFit = D.verifiedMaxParam(o, { ...part, ops: cur ? part.ops : [...part.ops, { id: 'tmp', kind: 'bevel', style: 'round', top: 0.2, bottom: 0 }] }, (p, v) => (D.findOp(p, 'bevel')[which] = v), 0.2);
	let rv = start;
	S.drag = {
		move(x, y, ev) {
			rv = Math.max(0, snapLen(start - (axisDrag(fr.p, fr.n, x, y) - t0), ev, 0.001));
			const r = plan(rv);
			S.preview = r.ok ? { obj: r.obj } : null;
			const lim = maxFit !== null ? ` <em>(max ${D.fmtLen(maxFit)})</em>` : '';
			readout(x, y, `<em>${(cur?.style || 'round') === 'chamfer' ? 'Chamfer' : 'Round'} ${which}</em> <b>${D.fmtLen(rv)}</b>${lim}${r.ok ? '' : ` <em style="color:#ffcf8a">· ${D.issueWords(r.issues[0])}</em>`}`);
			S.typeTarget = (text) => {
				const v = D.parseLen(text, 'mm');
				if (v === null) return;
				S.drag = null;
				S.preview = null;
				hideReadout();
				accept(v);
			};
		},
		end() {
			S.typeTarget = null;
			if (rv !== start) accept(rv);
		},
	};
}

function startShellDrag(h, e, anchorArg) {
	const anchor = anchorPoint(anchorArg);
	const o = obj();
	const part = A.working(h.item.partId).part;
	const why = shellRefusalReason(h.item, h.face);
	if (why) { toast(why, 'refused'); return; }
	const cur = D.findOp(part, 'shell');
	const driven = D.bindingFor(o, 'part', part.id, 'wall');
	const evaluated = D.findOp(h.item.part, 'shell');
	const start = evaluated?.wall || cur?.wall || 0.004;
	const floor = cur?.floor || 0.008;
	// The acquired face is the opening. Without one, keep the existing opening or default to the top.
	const gen = D.genOp(part);
	const opening = gen?.kind === 'revolve' ? 'top' : (h.face === 'bottom' ? 'bottom' : 'top');
	if (driven && opening !== G.shellOpening(cur)) {
		toast('Change the Shell opening in Properties before adjusting its driven wall.', 'refused');
		return;
	}
	const patch = (wall) => ({ wall, floor, openFaces: [opening] });
	const plan = (wall) => driven ? D.setPortValue(o, 'part', part.id, 'wall', wall) : D.setShell(o, part.id, patch(wall));
	const accept = (wall) => driven ? A.setPort({ scope: 'part', id: part.id, port: 'wall' }, wall) : A.applyShell(part.id, patch(wall));
	// Drag along the opening face normal, 1:1 with world distance, so the wall tracks the pointer.
	const fr = faceFrame(h.item, opening);
	const t0 = axisDrag(fr.p, fr.n, anchor.x, anchor.y);
	const maxFit = D.verifiedMaxParam(o, { ...part, ops: cur ? part.ops : [...part.ops, { id: 'tmp', kind: 'shell', openFaces: [opening], wall: 0.2, floor }] }, (p, v) => (D.findOp(p, 'shell').wall = v), 0.2);
	let wv = start;
	S.drag = {
		move(x, y, ev) {
			wv = Math.max(0.001, snapLen(start - (axisDrag(fr.p, fr.n, x, y) - t0), ev, 0.001));
			const r = plan(wv);
			S.preview = r.ok ? { obj: r.obj } : null;
			const lim = maxFit !== null ? ` <em>(max ${D.fmtLen(maxFit)})</em>` : '';
			readout(x, y, `<em>Shell wall</em> <b>${D.fmtLen(wv)}</b> · <em>opening the ${opening}</em>${lim}${r.ok ? '' : ` <em style="color:#ffcf8a">· ${D.issueWords(r.issues[0])}</em>`}`);
			S.typeTarget = (text) => {
				const v = D.parseLen(text, 'mm');
				if (v === null) return;
				S.drag = null;
				S.preview = null;
				hideReadout();
				accept(v);
			};
		},
		end() {
			S.typeTarget = null;
			if (wv !== start || !cur || G.shellOpening(cur) !== opening) accept(wv);
		},
	};
}

// ---------------------------------------------------------------------------
// Turn (No forced Split View! No prescribed top-down/bottom-up direction!)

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
	let uv = [snapLen(M.v3.dot(rel, u), ev, 0.001), Math.max(0, snapLen(rel[1], ev, 0.001))];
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
		const targets = [[0, 0, 0], ...(obj().refs || []).filter((r) => r.kind === 'axis').map((r) => r.pos)];
		for (const t of targets) {
			const s = project(V, t);
			if (s && Math.hypot(s[0] - x, s[1] - y) < 15) p = t;
		}
		return placeTurnAxis(p);
	}
	const uv = turnUV(x, y, d, e);
	if (!uv) return;
	const last = d.pts[d.pts.length - 1];
	if (last && Math.hypot(last[0] - uv[0], last[1] - uv[1]) < V.mpp * 6) return finishTurn();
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

export function placeTurnAxis(p, yaw = S.cam.yaw) {
	const d = S.draft;
	if (!d || d.kind !== 'turn') return;
	d.axis = p;
	d.yaw = yaw;
	emit('turn-axis');
	// NEVER force Split View! User can press V anytime if they want a 2D flat view.
	toast('Draw the silhouette (top-down or bottom-up) · click = corner, drag = smooth · Enter finishes · V toggles 2D View.');
	hooks.panels();
	requestRender();
}

export function addTurnPoint(uv, smooth) {
	const d = S.draft;
	if (!d || d.kind !== 'turn') return;
	d.pts.push([uv[0], uv[1], smooth]);
	emit('turn-point', { n: d.pts.length });
	updateTurnGhost();
	hooks.panels();
	requestRender();
}

function turnHover(x, y, e) {
	const d = S.draft;
	if (!d.axis) {
		d.cursor3 = onPlane(x, y, [0, 0, 0], [0, 1, 0]);
		requestRender();
		return;
	}
	d.cursor = turnUV(x, y, d, e);
	updateTurnGhost();
	if (d.cursor) {
		const side = d.pts.find((p) => Math.abs(p[0]) > 1e-4)?.[0] ?? 1;
		const crosses = d.pts.length > 0 && d.cursor[0] * side < -1e-4;
		readout(x, y, `<em>${d.onAxis ? 'On axis' : crosses ? 'Crosses axis' : 'Radius'}</em> <b>${D.fmtLen(Math.abs(d.cursor[0]))}</b> <em>· height</em> <b>${D.fmtLen(d.cursor[1])}</b>`);
	}
	requestRender();
}

function updateTurnGhost() {
	const d = S.draft;
	const pts = [...d.pts];
	// Include cursor only when clearly separated from last point so ghost never vanishes!
	const last = pts[pts.length - 1];
	if (d.cursor && (!last || Math.hypot(d.cursor[0] - last[0], d.cursor[1] - last[1]) > 0.002)) {
		pts.push([d.cursor[0], d.cursor[1], false]);
	}
	S.ghosts = null;
	if (pts.length < 2) return;
	const hasPos = pts.some((p) => p[0] > 1e-6);
	const hasNeg = pts.some((p) => p[0] < -1e-6);
	if (hasPos && hasNeg) return;
	const flip = hasNeg && !hasPos;
	const anchors = pts.map((p, i) => D.A(i + 1, flip ? -p[0] : p[0], p[1], !!p[2]));
	const ev = G.evaluateTurn(anchors, { closed: false });
	if (ev.issues.length || ev.meridian.length < 3) return;
	const mesh = G.turnedMesh(ev.meridian);
	if (!mesh) return;
	const f = D.finishById('clay');
	S.ghosts = [{ mesh, model: M.compose(d.axis, [0, d.yaw, 0]), color: f.color, rough: f.rough, metal: 0 }];
}

export function finishTurn() {
	const d = S.draft;
	if (!d || d.pts.length < 2) return toast('A silhouette needs at least two points.');
	const id = A.turnSilhouette(d.axis, d.yaw, d.pts, { name: 'Turned body', finish: 'clay' });
	if (!id) return requestRender();
	S.draft = null;
	S.ghosts = null;
	hideReadout();
	setTool('select', { force: true });
	A.select('part', id);
}

// ---------------------------------------------------------------------------
// Measure (Continuous Live Snap + Rubber-Band Distance + ΔX/ΔY/ΔZ)

function measureSnapPoint(x, y, e) {
	const h = hitTest(x, y);
	if (h && h.item.mesh) {
		const b = h.item.mesh.bounds;
		let best = h.hit.point;
		let snapKind = 'Surface';
		let bd = 12;
		const corners = [];
		for (let i = 0; i < 8; i += 1) {
			corners.push(M.transformPoint(h.item.model, [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]]).slice(0, 3));
		}
		for (const c of corners) {
			const s = project(V, c);
			if (s && Math.hypot(s[0] - x, s[1] - y) < bd) {
				bd = Math.hypot(s[0] - x, s[1] - y);
				best = c;
				snapKind = 'Corner';
			}
		}
		// Top center
		const tc = M.transformPoint(h.item.model, [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2]).slice(0, 3);
		const stc = project(V, tc);
		if (stc && Math.hypot(stc[0] - x, stc[1] - y) < bd) {
			best = tc;
			snapKind = 'Face center';
		}
		return { point: best, snapKind };
	}
	const p = onPlane(x, y, [0, 0, 0], [0, 1, 0]);
	if (!p) return { point: null, snapKind: '' };
	const snapped = [snapLen(p[0], e), 0, snapLen(p[2], e)];
	const isOrig = Math.hypot(snapped[0], snapped[2]) < 1e-4;
	return { point: snapped, snapKind: isOrig ? 'Origin' : 'Mat grid' };
}

function measureHover(x, y, e) {
	const { point, snapKind } = measureSnapPoint(x, y, e);
	if (!point) return;
	if (!S.measureDraft) S.measureDraft = { a: null, cur: point, snapKind };
	else {
		S.measureDraft.cur = point;
		S.measureDraft.snapKind = snapKind;
	}
}

// ---------------------------------------------------------------------------
// In-Place Anchors (Double-Click Group drills in; Double-Click Part enters anchor edit)

function anchorAt(x, y) {
	if (!S.inPlace?.model || !S.inPlace.drawing) return null;
	let best = null;
	for (const l of S.inPlace.drawing.loops) {
		for (const a of l.anchors) {
			const p = project(V, sheetWorld(S.inPlace.model, S.inPlace.drawing, a.u, a.v, S.inPlace.w));
			if (!p) continue;
			const d = Math.hypot(p[0] - x, p[1] - y);
			if (d < 9 && (!best || d < best.d)) best = { d, kind: S.inPlace.kind, id: S.inPlace.id, loop: l.key, key: a.key, a };
		}
	}
	S.inPlace.hot = best ? { key: best.key, loop: best.loop } : null;
	return best;
}

function startAnchorDrag(a) {
	const { model, w, drawing } = S.inPlace;
	const p0 = M.transformPoint(model, drawing.standing ? [0, 0, w] : [0, w, 0]).slice(0, 3);
	const n = M.v3.norm(M.transformDir(model, drawing.standing ? [0, 0, 1] : [0, 1, 0]));
	let uv = [a.a.u, a.a.v];
	S.drag = {
		move(mx, my, ev) {
			const p = onPlane(mx, my, p0, n);
			if (!p) return;
			const l = M.transformPoint(M.invert(model), p);
			uv = [snapLen(l[0], ev, 0.001), snapLen(drawing.standing ? l[1] : l[2], ev, 0.001)];
			readout(mx, my, `<em>Anchor ${a.key}</em> <b>${D.fmtLen(uv[0])}, ${D.fmtLen(uv[1])}</b>`);
		},
		end() {
			A.moveAnchor(a.kind, a.id, a.loop, a.key, uv[0], uv[1]);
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
	if (S.tool === 'draw' && S.draft?.spatial) return finishOutline(true);
	if (S.tool === 'draw' && (S.draft?.shape === 'line' || S.draft?.shape === 'outline')) return finishOutline(true);
	if (S.tool !== 'select') return;
	if (S.inPlace && !isPrecision()) {
		const a = anchorAt(x, y);
		if (a) return A.toggleSmooth(a.kind, a.id, a.loop, a.key);
	}
	const h = hitTest(x, y);
	if (!h || h.item.member) return;
	const tgt = resolveHitTarget(h);
	if (tgt.kind === 'group') {
		A.enterGroup(tgt.id);
		return;
	}
	if (isPrecision()) return;
	A.select(tgt.kind, tgt.id);
	S.inPlace = { kind: tgt.kind, id: tgt.id };
	toast('Editing drawing in place · drag anchors, double-click an anchor to toggle smooth, or press V for 2D Drawing View. Esc exits.');
	requestRender();
}

// ---------------------------------------------------------------------------
// World

function worldDown(x, y) {
	const h = hitTest(x, y);
	if (!h) {
		down.cam = down.shift ? 'pan' : 'orbit';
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
	S.sel = { items: [], sub: null };
	S.scopeGroupId = null;
	emit('open-studio');
	hooks.panels();
	frameSelection(true);
	requestRender();
}

// ---------------------------------------------------------------------------
// Unified Conflict-Free Keyboard Handler

function onKey(e) {
	if (e.isComposing) return;
	const t = e.target;
	if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) {
		if (t.id === 'exact-value' && S.modalOp && e.key === 'Enter') {
			e.preventDefault();
			finishModal(true);
		} else if (t.id === 'exact-value' && S.modalOp && e.key === 'Escape') {
			e.preventDefault();
			finishModal(false);
		}
		return;
	}
	const k = e.key;
	const kl = k.toLowerCase();
	const mod = e.metaKey || e.ctrlKey;

	// Shared shortcuts with Cmd/Ctrl
	if (mod && kl === 'z') {
		e.preventDefault();
		if (S.drag) cancelDrag();
		if (e.shiftKey) redo();
		else undo();
		return;
	}
	if (mod && kl === 'y') {
		e.preventDefault();
		redo();
		return;
	}
	if (mod && kl === 'a') {
		e.preventDefault();
		if (S.workspace === 'studio') {
			const o = obj();
			const all = [
				...(o.groups || []).filter((g) => (g.parentId || null) === (S.scopeGroupId || null)).map((g) => ({ kind: 'group', id: g.id })),
				...(o.parts || []).filter((p) => (p.parentId || null) === (S.scopeGroupId || null)).map((p) => ({ kind: 'part', id: p.id })),
			];
			A.selectMany(all);
		}
		return;
	}
	if (mod && kl === 'd') {
		e.preventDefault();
		if (S.workspace === 'world' && S.worldSel) A.worldDuplicate(S.worldSel, false);
		else {
			const p = primarySel();
			if (p?.kind === 'part' && !S.sel.sub) A.duplicate(p.id);
		}
		return;
	}
	if (mod && kl === 'g') {
		e.preventDefault();
		if (e.shiftKey) A.ungroupSelection();
		else A.groupSelection();
		return;
	}
	if (mod && kl === 's') {
		e.preventDefault();
		hooks.save?.();
		return;
	}
	if (mod && kl === 'k') {
		e.preventDefault();
		hooks.openSearch?.();
		return;
	}

	// Active Shared Modal Transform (G / R / S) owns X/Y/Z, Shift+X/Y/Z, digits, Enter, Esc!
	if (S.modalOp) {
		if (k === 'Shift' || k === 'Control') {
			S.modalOp.ctrl = e.ctrlKey;
			applyModal();
			return;
		}
		if (k === 'Escape') {
			e.preventDefault();
			finishModal(false);
			return;
		}
		if (k === 'Enter') {
			e.preventDefault();
			finishModal(true);
			return;
		}
		if (['x', 'y', 'z'].includes(kl) && !e.repeat) {
			if (cycleConstraint(S.modalOp, AXIS_NAMES.indexOf(kl.toUpperCase()), e.shiftKey, S.orientation)) {
				e.preventDefault();
				applyModal();
			}
			return;
		}
		if (k === 'Backspace' && S.modalOp.numeric !== '') {
			e.preventDefault();
			S.modalOp.numeric = S.modalOp.numeric.slice(0, -1);
			applyModal();
			return;
		}
		if (/^[0-9.+\-]$/.test(k)) {
			e.preventDefault();
			S.modalOp.numeric += k;
			applyModal();
			return;
		}
		return;
	}

	// Numpad Viewpoints (matching interaction.md verbatim!)
	if (!e.repeat) {
		if (e.code === 'Numpad1' && !e.metaKey && !e.altKey) return e.preventDefault(), alignView(e.ctrlKey ? 'back' : 'front');
		if (e.code === 'Numpad3' && !e.metaKey && !e.altKey) return e.preventDefault(), alignView(e.ctrlKey ? 'left' : 'right');
		if (e.code === 'Numpad7' && !e.metaKey && !e.altKey) return e.preventDefault(), alignView(e.ctrlKey ? 'bottom' : 'top');
		if (e.code === 'Numpad5') return e.preventDefault(), ((S.cam.ortho = !S.cam.ortho), hooks.panels(), requestRender());
		if (e.code === 'NumpadDecimal') return e.preventDefault(), frameSelection(false);
		if (e.code === 'Numpad9') return e.preventDefault(), oppositeView();
		if (k === 'Home') return e.preventDefault(), frameSelection(true);
	}

	if (mod) return;

	// Persistent Snap toggle (Shift+Tab, matching interaction.md!)
	if (e.shiftKey && k === 'Tab' && !e.repeat) {
		e.preventDefault();
		S.snap = !S.snap;
		toast(`Snap ${S.snap ? 'On' : 'Off'}`);
		hooks.panels();
		return;
	}

	// Draw: Shift+X/Y/Z locks the construction plane; X/Y/Z constrains in the plane or
	// intentionally lifts the drawing off it along the axis that leaves the plane.
	if (S.draft?.kind === 'draw' && ['x', 'y', 'z'].includes(kl) && !e.repeat) {
		e.preventDefault();
		const idx = AXIS_NAMES.indexOf(kl.toUpperCase());
		if (e.shiftKey) lockCardinalSheet(kl);
		else drawAxisConstraint(idx);
		return;
	}

	// Direct numeric type-in during Draw / Push / Inset / Bevel / Shell
	if ((S.drag || S.draft) && S.typeTarget && /^[0-9.\-]$/.test(k)) {
		const fn = S.typeTarget;
		openTypeIn(lastXY[0], lastXY[1], k, 'mm', (text) => fn(text));
		e.preventDefault();
		return;
	}
	if (S.repeatHud && /^[0-9]$/.test(k)) {
		hooks.hudType?.(k);
		e.preventDefault();
		return;
	}

	// Escape unwinds innermost transient state cleanly
	if (k === 'Escape') {
		if (S.drag) return cancelDrag();
		if (S.driverChooser) {
			S.driverChooser = null;
			hooks.panels();
			return;
		}
		// Escape cancels; it never commits a partially constructed object.
		if (S.draft && ((S.draft.pts?.length || 0) > 0 || (S.draft.pts3d?.length || 0) > 0 || S.draft.spatial)) {
			S.draft.pts = [];
			S.draft.pts3d = [];
			S.draft.spatial = false;
			S.draft.axisLock = null;
			S.draft.planeAxis = null;
			S.ghosts = null;
			if (S.draft.kind === 'turn') S.draft.axis = null;
			hideReadout();
			hooks.panels();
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
		if (S.measureDraft?.a) {
			S.measureDraft = null;
			requestRender();
			return;
		}
		if (S.measures.length) {
			S.measures = [];
			hooks.panels();
			requestRender();
			return;
		}
		if (S.sel.items.length) return A.select(null, null);
		if (S.scopeGroupId) return A.exitGroup();
		return;
	}

	if (k === 'Enter') {
		if (S.drag?.armed) {
			const active = S.drag;
			const [x, y] = S.cursorXY || lastXY;
			cancelDrag();
			e.preventDefault();
			return active.end(x, y, e);
		}
		if (S.draft?.kind === 'turn') return e.preventDefault(), finishTurn();
		if (S.draft?.kind === 'draw' && S.draft.spatial) return e.preventDefault(), finishOutline(true);
		if (S.draft?.kind === 'draw' && (S.draft.shape === 'line' || S.draft.shape === 'outline')) return e.preventDefault(), finishOutline(false);
	}

	if (k === 'Backspace' || k === 'Delete') {
		if (S.draft?.pts3d?.length) {
			S.draft.pts3d.pop();
			hooks.panels();
			requestRender();
			return e.preventDefault();
		}
		if (S.draft?.pts?.length) {
			S.draft.pts.pop();
			if (S.draft.kind === 'turn') updateTurnGhost();
			hooks.panels();
			requestRender();
			return e.preventDefault();
		}
		if (S.inPlace?.hot) return e.preventDefault(), A.removeAnchor(S.inPlace.kind, S.inPlace.id, S.inPlace.hot.loop, S.inPlace.hot.key);
		if (S.sel.sub) return e.preventDefault(), toast('Edit the element with its available operation. Select the body or drawing to delete it.');
		if (S.sel.items.length) return e.preventDefault(), A.deleteSelection();
		return;
	}

	// Construction Peek: hold C (scoped) / Shift+C (whole object)
	if (kl === 'c') {
		const mode = e.shiftKey ? 'all' : 'scoped';
		if (S.peek !== mode) {
			S.peek = mode;
			emit('peek');
			requestRender();
			hooks.panels();
		}
		return;
	}

	// Frame selected (F)
	if (kl === 'f' && !e.repeat) return frameSelection(false);

	// 2D Drawing View: V (Split) / Shift+V (Maximized with 3D inset) — zero collision with G!
	if (kl === 'v' && !e.repeat) return hooks.setViewMode?.(e.shiftKey ? 'max' : S.view.mode === 'split' ? '3d' : 'split');

	// Shared Modal G / R / S (or switches tool if nothing selected!)
	if (['g', 'r', 's'].includes(kl) && !e.repeat) {
		const map = { g: 'move', r: 'rotate', s: 'scale' };
		if (S.sel.items.length && !S.draft) {
			e.preventDefault();
			startModalTransform(map[kl]);
		} else {
			setTool(map[kl]);
		}
		return;
	}

	// Optional sub-element precision filter (1/2/3/4) or Draw shape sub-tools when in Draw
	if (['1', '2', '3', '4'].includes(k) && !e.repeat) {
		if (S.tool === 'draw') {
			setShape({ 1: 'line', 2: 'rect', 3: 'circle' }[k] || S.drawShape);
		} else {
			const fMap = { 1: 'anchor', 2: 'edge', 3: 'face', 4: 'body' };
			setSelectionFilter(S.selFilter === fMap[k] ? 'auto' : fMap[k]);
		}
		return;
	}

	// Select (Q) & Studio Construction Tools (D, P, I, T, B, H, M)
	if (!e.repeat) {
		const tool = TOOLS.find((x) => x.key && x.key.toLowerCase() === kl);
		if (tool) return setTool(tool.id);
	}

	// Incremental orbit via Arrow keys
	const step = e.shiftKey ? 0.2 : 0.06;
	if (k === 'ArrowLeft') (S.cam.yaw += step), (S.cam.aligned = '');
	else if (k === 'ArrowRight') (S.cam.yaw -= step), (S.cam.aligned = '');
	else if (k === 'ArrowUp') (S.cam.pitch = M.clamp(S.cam.pitch + step, -1.48, 1.48)), (S.cam.aligned = '');
	else if (k === 'ArrowDown') (S.cam.pitch = M.clamp(S.cam.pitch - step, -1.48, 1.48)), (S.cam.aligned = '');
	else return;
	e.preventDefault();
	hooks.compass();
	requestRender();
}

// ---------------------------------------------------------------------------
// Draft Overlay (IMMEDIATE hover drawing grid BEFORE click 1 + standing planes + 3D paths!)

const axisPigment = (vec) => AXIS_COLORS[[0, 1, 2].reduce((best, i) => (Math.abs(vec[i]) > Math.abs(vec[best]) ? i : best), 0)];

/**
 * A locked construction plane is communicated by its origin and two infinite axis
 * guides over the shared Stage grid — never by a small rectangular sheet that would
 * imply a finite drawing boundary.
 */
function drawPlaneGuide(h, sh, origin, isPreview) {
	const { u, v, n } = sheetBasis(sh);
	const sm = sheetModel(sh);
	const O = [sm[12], sm[13], sm[14]];
	const reach = Math.max(0.6, V.mpp * 300);
	const alpha = isPreview ? 0.5 : 0.85;
	void n;
	h.worldLine(M.v3.sub(O, M.v3.scale(u, reach)), M.v3.add(O, M.v3.scale(u, reach)), '#7d8f80', 1, [8, 6]);
	h.worldLine(M.v3.sub(O, M.v3.scale(v, reach)), M.v3.add(O, M.v3.scale(v, reach)), '#7d8f80', 1, [8, 6]);
	const O2 = h.project(V, O);
	if (!O2) return;
	const tip = (dir) => h.project(V, M.v3.add(O, M.v3.scale(dir, 0.09)));
	h.line(O2, tip(u), axisPigment(u), 2);
	h.line(O2, tip(v), axisPigment(v), 2);
	h.dot(O2, 3, alpha > 0.6 ? '#1f3026' : '#6c7d70');
	if (origin && (origin[0] || origin[1])) {
		const op = h.project(V, M.transformPoint(sm, sh.standing ? [origin[0], origin[1], 0] : [origin[0], 0, origin[1]]).slice(0, 3));
		if (op) h.dot(op, 2.4, '#1f3026');
	}
}

function draftOverlay(ctx, V, h) {
	const d = S.draft;
	// Inset preview stays visible for the whole adjustment and turns amber when invalid.
	if (S.insetPreview && S.insetPreview.ring?.length) {
		const tint = S.insetPreview.ok ? '#e6c78d' : '#c46d12';
		h.poly(S.insetPreview.ring.map((p) => h.project(V, p)), tint, 2, S.insetPreview.ok ? null : [5, 4], true, S.insetPreview.ok ? 'rgba(230, 199, 141, 0.22)' : 'rgba(196, 109, 18, 0.16)');
	}
	if (!d) return;
	if (d.kind === 'draw') {
		if (d.spatial) {
			const pts = [...(d.pts3d || [])];
			if (d.cursor3) pts.push([...d.cursor3, false]);
			if (pts.length >= 2) {
				const sp = pts.map((q) => h.project(V, q));
				h.poly(sp, '#1f3026', 2, null, false);
				for (const q of d.pts3d) h.dot(h.project(V, q), 4, '#1f3026');
			}
			if (d.cursor3) {
				h.dot(h.project(V, d.cursor3), 4, '#e6c78d', '#1f3026');
				if (d.pts3d.length) {
					const last = d.pts3d[d.pts3d.length - 1];
					const idx = d.axisLock ?? 1;
					const dir = AXES[idx];
					h.worldLine(M.v3.sub(last, M.v3.scale(dir, 1.2)), M.v3.add(last, M.v3.scale(dir, 1.2)), AXIS_COLORS[idx], 1.2, [5, 4]);
				}
			}
			return;
		}
		// Plane inference preview before the first click; a short name, no sheet rectangle.
		if (!d.sheet) {
			if (d.hoverSheet) {
				if (S.cursorXY) {
					const probe = { ...d.hoverSheet, pos: M.transformPoint(M.compose(d.hoverSheet.pos, d.hoverSheet.rot), [0, 0, 0]).slice(0, 3) };
					drawPlaneGuide(h, probe, null, true);
				}
				if (S.cursorXY) h.label([S.cursorXY[0], S.cursorXY[1] - 24], `Plane · ${d.hoverSheet.where}`, { mono: false, size: 10 });
			} else if (d.hoverRefused && S.cursorXY) {
				h.label([S.cursorXY[0], S.cursorXY[1] - 24], d.hoverRefused, { mono: false, color: '#c46d12', size: 10 });
			}
			return;
		}
		drawPlaneGuide(h, d.sheet, d.origin || [0, 0], false);
		const S2 = (p) => h.project(V, sheetToWorld(p[0], p[1]));
		const c = d.cursor;
		if (d.shape === 'line' || d.shape === 'outline') {
			const pts = d.pts.map(S2);
			if (c) pts.push(S2(c));
			h.poly(pts, '#1f3026', 1.8, null, false);
			for (const p of d.pts) h.dot(S2(p), p[2] ? 4.5 : 3.5, p[2] ? '#fff' : '#1f3026', '#1f3026');
			if (d.pts.length >= 3) h.dot(S2(d.pts[0]), 6.5, '#e6c78d', '#1f3026');
		} else if (d.pts.length && c) {
			const a = d.pts[0];
			if (d.shape === 'rect') h.poly([S2(a), S2([c[0], a[1]]), S2(c), S2([a[0], c[1]])], '#1f3026', 1.8, null, true, 'rgba(230,199,141,0.18)');
			else {
				const r = Math.hypot(c[0] - a[0], c[1] - a[1]);
				const ring = Array.from({ length: 48 }, (_, i) => S2([a[0] + Math.cos((i / 48) * Math.PI * 2) * r, a[1] + Math.sin((i / 48) * Math.PI * 2) * r]));
				h.poly(ring, '#1f3026', 1.8, null, true, 'rgba(230,199,141,0.18)');
				h.line(S2(a), S2(c), '#1f3026', 1, [3, 3]);
			}
		}
		if (c) h.dot(S2(c), 3.5, '#e6c78d', '#1f3026');
	} else if (d.kind === 'turn') {
		if (!d.axis) {
			if (d.cursor3) {
				h.worldLine(d.cursor3, M.v3.add(d.cursor3, [0, 0.32, 0]), '#1f3026', 1.6, [10, 4, 2, 4]);
				h.dot(h.project(V, d.cursor3), 4, '#e6c78d', '#1f3026');
			}
			return;
		}
		const { u } = turnPlane(d);
		const W = (uu, vv) => h.project(V, M.v3.add(M.v3.add(d.axis, M.v3.scale(u, uu)), [0, vv, 0]));
		const pts = [...d.pts];
		const all = d.cursor ? [...pts, [d.cursor[0], d.cursor[1]]] : pts;
		const side = pts.find((p) => Math.abs(p[0]) > 1e-4)?.[0] ?? 1;
		const sign = side >= 0 ? 1 : -1;
		const umax = Math.max(0.16, ...all.map((p) => Math.abs(p[0]) + 0.05));
		const vmax = Math.max(0.26, ...all.map((p) => p[1] + 0.05));
		ctx.save();
		ctx.globalAlpha = 0.42;
		for (let g = 0; g <= umax + 1e-9; g += 0.02) h.line(W(sign * g, 0), W(sign * g, vmax), '#859883', Math.abs(Math.round(g / 0.1) * 0.1 - g) < 1e-6 ? 0.9 : 0.4);
		for (let g = 0; g <= vmax + 1e-9; g += 0.02) h.line(W(0, g), W(sign * umax, g), '#859883', Math.abs(Math.round(g / 0.1) * 0.1 - g) < 1e-6 ? 0.9 : 0.4);
		ctx.restore();
		h.line(W(0, -0.02), W(0, vmax + 0.05), '#1f3026', 1.8, [12, 4, 2, 4]);
		h.label(W(0, vmax + 0.06), 'centre line', { mono: false, size: 10 });
		for (let i = 1; i < all.length; i += 1) {
			const a = all[i - 1];
			const b = all[i];
			const bad = a[0] * sign < -1e-5 || b[0] * sign < -1e-5;
			h.line(W(a[0], a[1]), W(b[0], b[1]), bad ? '#c46d12' : '#1f3026', bad ? 2.4 : 1.9, i === all.length - 1 && d.cursor ? [5, 3] : null);
		}
		for (const p of pts) h.dot(W(p[0], p[1]), p[2] ? 4.8 : 3.6, p[0] * sign < -1e-5 ? '#c46d12' : p[2] ? '#fff' : '#1f3026', '#1f3026');
		if (d.cursor) h.dot(W(d.cursor[0], d.cursor[1]), 3.5, d.onAxis ? AXIS_COLORS[1] : '#e6c78d', '#1f3026');
	}
}

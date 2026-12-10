// Object Studio specimen · command surfaces: Forest Atelier menus, Find command,
// shared + Studio tool rail, XYZ orientation compass, modal/last-op HUDs,
// 2-tab Hierarchy | Values inspector (permanent Recipe tab retired),
// contextual Properties (editable Width/Depth/Height, inline lineage,
// multi-driver chooser, truthful held attempts, universal Shell/Bevel/Inset),
// Repeat HUD (Spacing | Span), sheet bar, context bar and status.

import { closeExpression, driverChooser, expressionButton, parameterValue, wireDriverChooser, wireExpression } from './expressions.js';
import { shellOpening } from './geometry.js';
import * as D from './model.js';
import * as M from './math.js';
import * as A from './actions.js';
import { createOrientationCompass, viewTitle, VIEW_ANGLES } from '../shared-spatial.js';
import {
	S, obj, primarySel, primaryPart, primaryDrawing, isSelected,
	hooks, undo, redo, save, isDirty, project, frameBox, tweenCam,
	toast, emit, discardHeld, heldOn, camBasis,
} from './state.js';
import { V, requestRender, currentItems, selectedElement } from './stage.js';
import {
	SHARED_TOOLS, STUDIO_TOOLS, setTool, setShape, endDraft,
	openInStudio, finishTurn, finishOutline, alignView, oppositeView,
	zoomCamera, frameSelection, applyModal, finishModal,
	reviseLastTransform, modalDetailText, lockCardinalSheet, cameraDrag,
	selectionTargetFor, setSelectionFilter, startModalTransform,
} from './tools.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const rgb = (c) => `rgb(${c.map((x) => Math.round(Math.min(1, x) * 255)).join(',')})`;

let tab = 'hierarchy';
let compass = null;
let dragPayload = null;

const ICONS = {
	select: '<path d="M5.5 4l12 7.2-5.2 1.5L9.5 18.5z"/>',
	move: '<path d="M12 3.5v17M3.5 12h17M9.2 6.2L12 3.5l2.8 2.7M9.2 17.8L12 20.5l2.8-2.7M6.2 9.2L3.5 12l2.7 2.8M17.8 9.2L20.5 12l-2.7 2.8"/>',
	rotate: '<path d="M4.8 13.2a7.4 7.4 0 1 1 13.8-3.4M15.2 9.4l3.6 1.1 1.1-3.6"/>',
	scale: '<rect x="4" y="10.5" width="9" height="9" rx="1.2"/><path d="M13 10.5l6.5-6.5M14.5 4h5v5"/>',
	draw: '<path d="M4.5 19.5l3.6-.9 10.8-10.8-2.7-2.7L5.4 15.9z"/><path d="M13.6 7.7l2.7 2.7"/>',
	push: '<rect x="4.5" y="13.5" width="15" height="6" rx="1.2"/><path d="M12 11.5V3.5M9.2 6.2L12 3.5l2.8 2.7M9.2 9.2L12 11.5l2.8-2.3"/>',
	inset: '<rect x="4" y="4" width="16" height="16" rx="1.8"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
	turn: '<path d="M12 3v18" stroke-dasharray="2.5 2"/><path d="M12 5c3.8 0 5 2.8 3.2 5.8s-1 6.8 2 8.2"/><ellipse cx="12" cy="19" rx="6.2" ry="1.6"/>',
	bevel: '<path d="M4.5 19.5V10a5.5 5.5 0 0 1 5.5-5.5h9.5"/><path d="M4.5 19.5h15v-15" stroke-dasharray="2 2.2" opacity=".55"/>',
	shell: '<path d="M5 5.5h14v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-12z"/><path d="M8.5 5.5v9.8a.8.8 0 0 0 .8.8h5.4a.8.8 0 0 0 .8-.8V5.5"/>',
	measure: '<path d="M3.5 16.5l13-13 4 4-13 13z"/><path d="M7.5 12.5l2 2M10.5 9.5l1.5 1.5M13.5 6.5l2 2"/>',
	orbit: '<circle cx="12" cy="12" r="7.5"/><ellipse cx="12" cy="12" rx="7.5" ry="2.8"/><path d="M12 4.5v15"/>',
	pan: '<path d="M12 4.5v15M4.5 12h15"/><circle cx="12" cy="12" r="2"/>',
};

const TREE_ICONS = {
	group: '<svg viewBox="0 0 16 16"><path d="M2.5 5a1.5 1.5 0 0 1 1.5-1.5h2.6l1.3 1.4H12a1.5 1.5 0 0 1 1.5 1.5v5.1A1.5 1.5 0 0 1 12 13H4a1.5 1.5 0 0 1-1.5-1.5z"/></svg>',
	extrude: '<svg viewBox="0 0 16 16"><path d="M8 2.2l5.2 2.8v6L8 13.8 2.8 11V5z"/><path d="M8 7.8v6M8 7.8l5.2-2.8M8 7.8L2.8 5"/></svg>',
	revolve: '<svg viewBox="0 0 16 16"><path d="M8 2v12" stroke-dasharray="1.8 1.5" opacity=".55"/><path d="M5.2 3.2h5.6c-.8 2.4.8 4.4 1.2 6.8.2 1.4-.6 2.6-1.8 3H5.8c-1.2-.4-2-1.6-1.8-3 .4-2.4 2-4.4 1.2-6.8z"/></svg>',
	drawing: '<svg viewBox="0 0 16 16"><rect x="3" y="3" width="10" height="10" rx="1.2"/><circle cx="3" cy="3" r="1.1" fill="currentColor"/><circle cx="13" cy="13" r="1.1" fill="currentColor"/></svg>',
	spatial: '<svg viewBox="0 0 16 16"><path d="M3 12.5C5 6 7.5 10.5 10 5.5c1-2 2-2.5 3-2.5"/><circle cx="3" cy="12.5" r="1.2" fill="currentColor"/><circle cx="13" cy="3" r="1.2" fill="currentColor"/></svg>',
	plane: '<svg viewBox="0 0 16 16"><path d="M2.5 11.2L5.5 4.8h8l-3 6.4z"/></svg>',
	axis: '<svg viewBox="0 0 16 16"><path d="M8 2v12" stroke-dasharray="2.5 1.8"/><circle cx="8" cy="8" r="1.4" fill="currentColor"/></svg>',
	lib: '<svg viewBox="0 0 16 16"><path d="M8 2.2l5 3v5.6l-5 3-5-3V5.2z"/><circle cx="8" cy="8" r="1.6"/></svg>',
	measure: '<svg viewBox="0 0 16 16"><path d="M2.8 11.2l8.4-8.4 2 2-8.4 8.4z"/><path d="M6.2 7.8l1.2 1.2M8.8 5.2l1.2 1.2"/></svg>',
};

export function initUI() {
	hooks.panels = render;
	hooks.setViewMode = setViewMode;
	hooks.frame = () => frameSelection(true);
	hooks.save = save;
	hooks.hudType = hudType;
	hooks.openSearch = openSearch;
	hooks.contextMenu = openContextMenu;

	$('ws-world').onclick = () => setWorkspace('world');
	$('ws-studio').onclick = () => setWorkspace('studio');
	$('ws-experience').onclick = () => toast('Experience shares this Forest Atelier shell and Viewport Header (Camera-owned sequence authoring).');
	$('btn-undo').onclick = undo;
	$('btn-redo').onclick = redo;
	$('save-button').onclick = save;
	$('tab-hierarchy').onclick = () => ((tab = 'hierarchy'), render());
	$('tab-values').onclick = () => ((tab = 'values'), render());

	initCompassAndNav();
	initModalHUD();
	initCommandSearch();
	initRail();
	initViewportHeader();
	initDivider();

	document.addEventListener('click', (e) => {
		if (ctxMenu && !ctxMenu.contains(e.target)) closeContextMenu();
		for (const d of document.querySelectorAll('.menus details[open]')) {
			if (!d.contains(e.target)) d.open = false;
		}
		const pop = $('search-pop');
		const wrap = $('search-wrap');
		if (pop && !pop.hidden && wrap && !wrap.contains(e.target)) pop.hidden = true;
		const ovPop = $('vh-ov-pop');
		const ovWrap = $('vh-ov-wrap');
		if (ovPop && !ovPop.hidden && ovWrap && !ovWrap.contains(e.target)) ovPop.hidden = true;
	});
	window.addEventListener('resize', () => render());
	window.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') closeContextMenu();
	}, true);
	render();
}

function initCompassAndNav() {
	const canvas = $('orientation');
	if (canvas) {
		compass = createOrientationCompass(canvas, {
			getBasis: () => camBasis(),
			getState: () => ({ ortho: S.cam.ortho, aligned: S.cam.aligned || '' }),
			onAlign: (view) => alignView(view),
			onOrbit: (dx, dy) => {
				cameraDrag('orbit', dx, dy);
				updateViewCaption();
			},
		});
		hooks.compass = () => compass?.draw();
		hooks.caption = updateViewCaption;
	}
	$('zoom-in').onclick = () => zoomCamera(0.84);
	$('zoom-out').onclick = () => zoomCamera(1 / 0.84);
	$('projection').onclick = () => {
		S.cam.ortho = !S.cam.ortho;
		render();
		requestRender();
	};
	$('frame').onclick = () => frameSelection(false);
}

function initModalHUD() {
	const exact = $('exact-value');
	exact.addEventListener('input', () => {
		if (!S.modalOp) return;
		S.modalOp.numeric = exact.value;
		applyModal();
	});
	exact.addEventListener('keydown', (e) => {
		if (!S.modalOp) return;
		if (e.key === 'Enter') {
			e.preventDefault();
			e.stopPropagation();
			finishModal(true);
		} else if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			finishModal(false);
		}
	});
	const form = $('revise-operation');
	form.addEventListener('submit', (e) => {
		e.preventDefault();
		const res = reviseLastTransform($('last-value').value);
		const err = $('last-error');
		err.textContent = res.ok ? '' : res.error || 'Enter a valid number.';
	});
}

function initCommandSearch() {
	const trigger = $('search-trigger');
	const pop = $('search-pop');
	const input = $('command-query');
	trigger.onclick = () => openSearch();
	input.addEventListener('input', () => renderSearchResults(input.value));
	input.addEventListener('keydown', (e) => {
		e.stopPropagation();
		if (e.key === 'Escape') {
			pop.hidden = true;
			$('marks').focus();
		} else if (e.key === 'Enter') {
			const first = $('command-results').querySelector('button');
			if (first) first.click();
		}
	});
}

// ---------------------------------------------------------------------------
// Contextual commands (right-click). Complements the menus and search; it never
// replaces them. Right-drag still orbits — a right-press that does not move opens this.

let ctxMenu = null;

function closeContextMenu() {
	if (ctxMenu) {
		ctxMenu.remove();
		ctxMenu = null;
	}
}

function contextCommands(kind, id) {
	const o = obj();
	const part = kind === 'part' ? D.partOf(o, id) : null;
	const drw = kind === 'drawing' ? D.drawingOf(o, id) : null;
	const group = kind === 'group' ? D.groupOf(o, id) : null;
	const planar = part && D.genOp(part)?.kind === 'extrude';
	const items = [];
	if (part) {
		if (planar) items.push({ label: 'Push/Pull', key: 'P', run: () => setTool('push') }, { label: 'Inset', key: 'I', run: () => setTool('inset') });
		items.push({ label: 'Shell', key: 'H', run: () => setTool('shell') }, { label: 'Bevel', key: 'B', run: () => setTool('bevel') });
		items.push('-', { label: '2D Drawing View', key: 'V', run: () => setViewMode(S.view.mode === '3d' ? 'split' : '3d') });
		items.push({ label: 'Duplicate', key: '⌘D', run: () => A.duplicate(id) }, { label: 'Repeat…', run: () => A.repeatStart(id, 'x', Math.max(0.08, D.portValue(o, part, 'width') + 0.04), 3) });
		items.push('-', { label: 'Group', key: '⌘G', run: () => A.groupSelection() }, { label: 'Delete', key: 'Del', run: () => A.deleteSelection() });
	} else if (drw) {
		if (!drw.spatial) items.push({ label: 'Push/Pull', key: 'P', run: () => setTool('push') }, { label: drw.offsetOf ? 'Adjust offset' : 'Inset', key: 'I', run: () => setTool('inset') });
		if (!drw.spatial && !drw.standing) items.push({ label: 'Turn', key: 'T', run: () => A.turnDrawing(id) });
		items.push({ label: '2D Drawing View', key: 'V', run: () => setViewMode(S.view.mode === '3d' ? 'split' : '3d') });
		items.push('-', { label: 'Delete', key: 'Del', run: () => A.deleteSelection() });
	} else if (group) {
		items.push({ label: 'Open group', run: () => A.enterGroup(id) }, { label: 'Ungroup', key: '⇧⌘G', run: () => A.ungroupSelection() });
		items.push('-', { label: 'Save to My Objects', run: () => A.saveToLibrary(id) });
	} else {
		items.push({ label: 'Line / Curve', key: 'D', run: () => setShape('line') }, { label: 'Rectangle', key: 'D 2', run: () => setShape('rect') }, { label: 'Circle', key: 'D 3', run: () => setShape('circle') });
		items.push('-', { label: 'Frame all', key: 'Home', run: () => frameSelection(true) }, { label: 'Find command…', key: '⌘K', run: openSearch });
	}
	return items.filter(Boolean);
}

function openContextMenu(x, y) {
	closeContextMenu();
	if (S.workspace === 'world') return;
	const hit = S.hover?.item;
	let kind = null;
	let id = null;
	if (hit?.kind === 'part' && !hit.member) [kind, id] = ['part', hit.partId];
	else if (hit?.kind === 'drawing') [kind, id] = ['drawing', hit.drawingId];
	if (kind && id) A.select(kind, id);
	else {
		const prim = primarySel();
		if (prim) [kind, id] = [prim.kind, prim.id];
	}
	const items = contextCommands(kind, id);
	if (!items.length) return;
	const menu = document.createElement('div');
	menu.className = 'ctx-menu';
	menu.setAttribute('role', 'menu');
	menu.innerHTML = items
		.map((it, i) => (it === '-' ? '<div class="sep"></div>' : `<button type="button" role="menuitem" data-ctx="${i}"><span>${esc(it.label)}</span>${it.key ? `<kbd>${esc(it.key)}</kbd>` : ''}</button>`))
		.join('');
	const stage = $('stage').getBoundingClientRect();
	menu.style.left = `${M.clamp(x, 8, Math.max(8, stage.width - 214))}px`;
	menu.style.top = `${M.clamp(y, 8, Math.max(8, stage.height - 40 - items.length * 27))}px`;
	$('stage').appendChild(menu);
	ctxMenu = menu;
	menu.querySelectorAll('[data-ctx]').forEach((b) => {
		b.onclick = () => {
			const it = items[+b.dataset.ctx];
			closeContextMenu();
			it?.run?.();
			$('marks')?.focus();
		};
	});
}

function openSearch() {
	const pop = $('search-pop');
	const input = $('command-query');
	pop.hidden = false;
	input.value = '';
	renderSearchResults('');
	input.focus();
}

function allCommands() {
	const o = obj();
	const part = primaryPart();
	const hasSel = S.sel.items.length > 0;
	return [
		{ name: 'Select', key: 'Q', run: () => setTool('select') },
		{ name: 'Move', key: 'G', run: () => setTool('move') },
		{ name: 'Rotate', key: 'R', run: () => setTool('rotate') },
		{ name: 'Scale', key: 'S', run: () => setTool('scale') },
		{ name: 'Draw Line / Curve', key: 'D → 1', run: () => setShape('line') },
		{ name: 'Draw Rectangle', key: 'D → 2', run: () => setShape('rect') },
		{ name: 'Draw Circle', key: 'D → 3', run: () => setShape('circle') },
		{ name: 'Push/Pull', key: 'P', run: () => setTool('push') },
		{ name: 'Inset / Offset', key: 'I', run: () => setTool('inset') },
		{ name: 'Turn (revolve)', key: 'T', run: () => setTool('turn') },
		{ name: 'Bevel / Edges', key: 'B', run: () => setTool('bevel') },
		{ name: 'Shell (hollow)', key: 'H', run: () => setTool('shell') },
		{ name: 'Resize (region-preserving)', key: '', run: () => (S.sel.items.length ? toast('Hover a face of the selected part and drag the double-ended handle, or edit Width / Depth / Height in Properties.') : toast('Select a part first.')) },
		{ name: 'Measure', key: 'M', run: () => setTool('measure') },
		{ name: 'Add Reference Plane (Front XY)', key: '', run: () => A.addRefPlane({ name: 'Front XY', rot: [0, 0, 0] }) },
		{ name: 'Add Reference Plane (Side YZ)', key: '', run: () => A.addRefPlane({ name: 'Side YZ', rot: [0, Math.PI / 2, 0] }) },
		{ name: 'Add Reference Plane (Ground XZ)', key: '', run: () => A.addRefPlane({ name: 'Ground XZ', rot: [-Math.PI / 2, 0, 0] }) },
		{ name: 'Add Reference Axis', key: '', run: () => A.addRefAxis({ name: 'Centre line' }) },
		{ name: 'Group selection', key: '⌘G', disabled: S.sel.items.length < 1, run: () => A.groupSelection() },
		{ name: 'Ungroup', key: '⇧⌘G', disabled: primarySel()?.kind !== 'group', run: () => A.ungroupSelection() },
		{ name: 'Duplicate (Independent)', key: '⌘D', disabled: !part, run: () => part && A.duplicate(part.id) },
		{ name: 'Linked copy', key: '', disabled: !part, run: () => part && A.linkedCopy(part.id) },
		{ name: 'Repeat part', key: '', disabled: !part, run: () => part && A.repeatStart(part.id, 'x', Math.max(0.08, D.portValue(o, part, 'width') + 0.04), 3) },
		{ name: 'Save to My Objects', key: '', run: () => A.saveToLibrary(primarySel()?.kind === 'group' ? primarySel().id : null) },
		{ name: 'Delete selection', key: 'Del', disabled: !hasSel, run: () => A.deleteSelection() },
		{ name: 'Toggle 2D Drawing View', key: 'V', run: () => setViewMode(S.view.mode === 'split' ? '3d' : 'split') },
		{ name: 'Maximize 2D Drawing View', key: '⇧V', run: () => setViewMode(S.view.mode === 'max' ? '3d' : 'max') },
		{ name: 'Toggle Snap', key: '⇧Tab', run: () => ((S.snap = !S.snap), render()) },
		{ name: 'Frame Selected', key: 'F', run: () => frameSelection(false) },
		{ name: 'Frame All', key: 'Home', run: () => frameSelection(true) },
		{ name: 'Toggle Orthographic / Perspective', key: 'Num 5', run: () => ((S.cam.ortho = !S.cam.ortho), render(), requestRender()) },
		{ name: 'View: Front', key: 'Num 1', run: () => alignView('front') },
		{ name: 'View: Right', key: 'Num 3', run: () => alignView('right') },
		{ name: 'View: Top', key: 'Num 7', run: () => alignView('top') },
		{ name: 'View: Isometric', key: '', run: () => alignView('iso') },
		{ name: 'Undo', key: '⌘Z', disabled: S.history.cursor === 0, run: undo },
		{ name: 'Redo', key: '⇧⌘Z', disabled: S.history.cursor >= S.history.entries.length, run: redo },
		{ name: 'Save', key: '⌘S', run: save },
	];
}

function renderSearchResults(q) {
	const box = $('command-results');
	const norm = q.trim().toLowerCase();
	const items = allCommands().filter((c) => !c.disabled && (!norm || c.name.toLowerCase().includes(norm)));
	box.innerHTML = items.length
		? items.map((c, i) => `<button type="button" data-ci="${i}"><span>${esc(c.name)}</span>${c.key ? `<kbd>${esc(c.key)}</kbd>` : ''}</button>`).join('')
		: '<div class="empty">No matching commands.</div>';
	box.querySelectorAll('[data-ci]').forEach((b) => {
		b.onclick = () => {
			$('search-pop').hidden = true;
			items[+b.dataset.ci].run();
			$('marks').focus();
		};
	});
}

export function setWorkspace(ws) {
	if (S.workspace === ws) return;
	setTool('select', { force: true });
	S.workspace = ws;
	S.sel = { items: [], sub: null };
	if (ws === 'world') {
		S.view.mode = '3d';
		tweenCam({ yaw: 0.7, pitch: 0.55, dist: 5.2, target: [0, 0.3, 0], aligned: '' });
	} else frameAll();
	emit(`workspace-${ws}`);
	render();
	requestRender();
}

export function setViewMode(mode) {
	S.view.mode = mode;
	if (mode !== '3d' && !primaryDrawing() && !S.draft) {
		const o = obj();
		if (o.parts[0]) A.select('part', o.parts[0].id);
		else if (o.drawings[0]) A.select('drawing', o.drawings[0].id);
	}
	emit(`view-${mode}`);
	render();
	requestRender();
}

export function frameAll() {
	if (S.workspace === 'world') return tweenCam({ yaw: 0.7, pitch: 0.55, dist: 5.2, target: [0, 0.3, 0], aligned: '' });
	const b = D.objectBounds(obj());
	frameBox(b.min, b.max);
}

function initDivider() {
	const div = $('divider');
	let drag = false;
	div.addEventListener('pointerdown', (e) => {
		drag = true;
		try { div.setPointerCapture(e.pointerId); } catch {}
	});
	div.addEventListener('pointermove', (e) => {
		if (!drag) return;
		const r = $('center').getBoundingClientRect();
		S.view.split = M.clamp((e.clientX - r.left) / r.width, 0.25, 0.78);
		$('center').style.setProperty('--split', `${S.view.split * 100}%`);
		requestRender();
	});
	div.addEventListener('pointerup', () => (drag = false));
	div.addEventListener('keydown', (e) => {
		if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
			S.view.split = M.clamp(S.view.split + (e.key === 'ArrowLeft' ? -0.04 : 0.04), 0.25, 0.78);
			$('center').style.setProperty('--split', `${S.view.split * 100}%`);
			requestRender();
		}
	});
}

// ---------------------------------------------------------------------------
// Helpers

function placementsNote() {
	const n = (S.doc.world || []).filter((w) => w.objectId === S.objectId).length;
	if (n < 2) return n ? '<p class="note">Placed once in the World.</p>' : '';
	return `<p class="note" style="color:var(--relate)">Shared by ${n} placements in the World · every change here appears in all of them. Duplicate in the World for an independent object.</p>`;
}

/**
 * In-place field keys: Enter accepts the ordinary edit, Escape restores the value the
 * field held when it gained focus. No Apply / Cancel controls, no layout jump.
 */
function inlineKeys(inp) {
	inp.addEventListener('focus', () => {
		inp.dataset.orig = inp.value;
	});
	inp.addEventListener('keydown', (e) => {
		e.stopPropagation();
		if (e.key === 'Enter') {
			e.preventDefault();
			inp.blur();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			if (inp.dataset.orig !== undefined) inp.value = inp.dataset.orig;
			inp.blur();
			$('marks')?.focus();
		}
	});
}

export const LESSON_ITEMS = () => hooks.lessons?.() || [];

// ---------------------------------------------------------------------------
// Main render pass

export function render() {
	closeExpression();
	const o = obj();
	if (!o) return;
	$('ws-world').setAttribute('aria-selected', S.workspace === 'world');
	$('ws-studio').setAttribute('aria-selected', S.workspace === 'studio');
	$('center').dataset.mode = S.workspace === 'world' ? '3d' : S.view.mode;
	$('center').style.setProperty('--split', `${S.view.split * 100}%`);
	$('dview').hidden = S.workspace === 'world' || S.view.mode === '3d';
	$('inset-swap').hidden = S.view.mode !== 'max';
	$('inset-swap').onclick = () => setViewMode('3d');

	menus();
	rail();
	scope();
	saveState();
	stageHead();
	viewportHeader();
	modalHUD();
	heldChips();
	hud();
	updateViewCaption();
	inspector();
	status();
	compass?.draw();
	requestRender();
	hooks.dview();
}

// ---------------------------------------------------------------------------
// Forest Atelier top menus (File · Edit · Add · Select · View · Window · Help)

function menus() {
	const o = obj();
	const part = primaryPart();
	const sel = primarySel();
	const item = (label, run, opts = {}) => ({ label, run, ...opts });
	const hist = S.history.entries.slice(Math.max(0, S.history.cursor - 6), S.history.cursor).reverse();

	const groups = {
		File: [
			item('New empty object', () => { A.newObject(); toast('Started a new, empty object.'); }),
			item('Rename object…', () => {
				const n = prompt('Object name', o.name);
				if (n && n.trim()) { o.name = n.trim(); render(); }
			}),
			'-',
			item('Save', save, { key: '⌘S' }),
			item('Save to My Objects', () => A.saveToLibrary(sel?.kind === 'group' ? sel.id : null)),
			...(S.doc.library || []).map((l) => item(`Insert "${l.name}" from My Objects`, () => A.insertFromLibrary(l.id))),
			'-',
			item('Place in World', () => {
				A.placeInWorld(S.objectId, [+(Math.random() * 1.2 - 0.6).toFixed(2), 0, +(Math.random() * 1.2 - 0.6).toFixed(2)], 0);
				toast('Placed in World. Switch to World to see it.');
			}),
		],
		Edit: [
			item('Undo', undo, { key: '⌘Z', disabled: S.history.cursor === 0 }),
			item('Redo', redo, { key: '⇧⌘Z', disabled: S.history.cursor >= S.history.entries.length }),
			...(hist.length ? [{ group: 'Recent history' }, ...hist.map((e) => item(`· ${e.label}`, () => {}, { disabled: true }))] : []),
			'-',
			item('Move', () => setTool('move'), { key: 'G', disabled: !S.sel.items.length }),
			item('Rotate', () => setTool('rotate'), { key: 'R', disabled: !S.sel.items.length }),
			item('Scale', () => setTool('scale'), { key: 'S', disabled: !S.sel.items.length }),
			'-',
			item('Group selection', () => A.groupSelection(), { key: '⌘G', disabled: !S.sel.items.length }),
			item('Ungroup', () => A.ungroupSelection(), { key: '⇧⌘G', disabled: sel?.kind !== 'group' }),
			item('Delete', () => A.deleteSelection(), { key: 'Del', disabled: !S.sel.items.length }),
		],
		Add: [
			{ group: 'Draw' },
			item('Line / Curve', () => setShape('line'), { key: 'D 1' }),
			item('Rectangle', () => setShape('rect'), { key: 'D 2' }),
			item('Circle', () => setShape('circle'), { key: 'D 3' }),
			item('Inset / Offset', () => setTool('inset'), { key: 'I', disabled: !selectionTargetFor('inset') && !primaryPart() }),
			{ group: 'Generate' },
			item('Turn (revolve a silhouette)', () => setTool('turn'), { key: 'T' }),
			{ group: 'Refine' },
			item('Push/Pull', () => setTool('push'), { key: 'P' }),
			item('Bevel / Edges', () => setTool('bevel'), { key: 'B' }),
			item('Shell (hollow)', () => setTool('shell'), { key: 'H' }),
			{ group: 'Compose' },
			item('Duplicate (independent)', () => part && A.duplicate(part.id), { key: '⌘D', disabled: !part }),
			item('Linked copy', () => part && A.linkedCopy(part.id), { disabled: !part }),
			item('Repeat…', () => part && A.repeatStart(part.id, 'x', Math.max(0.08, D.portValue(o, part, 'width') + 0.04), 3), { disabled: !part }),
			item('Group selection', () => A.groupSelection(), { key: '⌘G', disabled: !S.sel.items.length }),
			'-',
			{ group: 'Construction references (advanced)' },
			item('Reference plane · Ground (XZ)', () => A.addRefPlane({ name: 'Ground plane', rot: [-Math.PI / 2, 0, 0] })),
			item('Reference plane · Front (XY)', () => A.addRefPlane({ name: 'Front XY', rot: [0, 0, 0] })),
			item('Reference plane · Side (YZ)', () => A.addRefPlane({ name: 'Side YZ', rot: [0, Math.PI / 2, 0] })),
			item('Reference axis (Centre line)', () => A.addRefAxis({ name: 'Centre line' })),
		],
		Select: [
			item('All in scope', () => {
				const all = o.parts.filter((p) => (p.parentId || null) === (S.scopeGroupId || null)).map((p) => ({ kind: 'part', id: p.id }));
				A.selectMany(all);
			}, { key: '⌘A' }),
			item('Clear selection', () => A.selectMany([])),
			'-',
			{ group: 'Precision Filter (optional)' },
			...[['auto', 'Auto (direct acquisition)', ''], ['anchor', 'Anchors / Points', '1'], ['edge', 'Edges / Rims', '2'], ['face', 'Faces', '3'], ['body', 'Bodies / Groups', '4']].map(
				([k, l, key]) => item(l, () => setSelectionFilter(k), { check: S.selFilter === k, key }),
			),
		],
		View: [
			item('3D Stage', () => setViewMode('3d'), { check: S.view.mode === '3d' }),
			item('Split · 3D + 2D Drawing View', () => setViewMode('split'), { key: 'V', check: S.view.mode === 'split' }),
			item('Maximized 2D Drawing View', () => setViewMode('max'), { key: '⇧V', check: S.view.mode === 'max' }),
			'-',
			item('Frame Selected', () => frameSelection(false), { key: 'F' }),
			item('Frame All', () => frameSelection(true), { key: 'Home' }),
			item('Orthographic projection', () => ((S.cam.ortho = !S.cam.ortho), render(), requestRender()), { key: 'Num 5', check: S.cam.ortho }),
			'-',
			{ group: 'Aligned Views' },
			item('Front (+Z)', () => alignView('front'), { key: 'Num 1', check: S.cam.aligned === 'front' }),
			item('Back (−Z)', () => alignView('back'), { key: '⌃Num 1', check: S.cam.aligned === 'back' }),
			item('Right (+X)', () => alignView('right'), { key: 'Num 3', check: S.cam.aligned === 'right' }),
			item('Left (−X)', () => alignView('left'), { key: '⌃Num 3', check: S.cam.aligned === 'left' }),
			item('Top (+Y)', () => alignView('top'), { key: 'Num 7', check: S.cam.aligned === 'top' }),
			item('Bottom (−Y)', () => alignView('bottom'), { key: '⌃Num 7', check: S.cam.aligned === 'bottom' }),
			item('Isometric', () => alignView('iso'), { check: S.cam.aligned === 'iso' }),
			item('Opposite view', () => oppositeView(), { key: 'Num 9' }),
			'-',
			{ group: 'Stage Overlays' },
			item('Snap to increments', () => ((S.snap = !S.snap), render()), { key: '⇧Tab', check: S.snap }),
			item('Workspace grid', () => ((S.overlays.grid = !S.overlays.grid), render()), { check: S.overlays.grid }),
			item('Reference planes & axes', () => ((S.overlays.refs = !S.overlays.refs), render()), { check: S.overlays.refs }),
			item('Selected dimensions', () => ((S.overlays.dims = !S.overlays.dims), render()), { check: S.overlays.dims }),
			item('Relations & ties', () => ((S.overlays.relations = !S.overlays.relations), render()), { check: S.overlays.relations }),
			item('All construction marks', () => ((S.overlays.construction = !S.overlays.construction), render()), { check: S.overlays.construction }),
			'-',
			item('Light · Workshop', () => ((S.light = 'workshop'), render()), { check: S.light === 'workshop' }),
			item('Light · Daylight', () => ((S.light = 'daylight'), render()), { check: S.light === 'daylight' }),
		],
		Window: [
			item('Hierarchy panel', () => ((tab = 'hierarchy'), render()), { check: tab === 'hierarchy' }),
			item('Values panel', () => ((tab = 'values'), render()), { check: tab === 'values' }),
			'-',
			item('Find command…', openSearch, { key: '⌘K' }),
		],
		Help: [
			item('Interaction guide', () => window.open('./interaction.md', '_blank')),
			item('Shared spatial instrument', () => window.open('../interaction.html', '_blank')),
			item('Studies of future construction', () => window.open('./studies.html', '_blank')),
			item('Run Verify checks', () => (location.search = '?verify')),
		],
	};

	const el = $('menus');
	const openName = [...el.querySelectorAll('details[open]')].map((d) => d.dataset.m);
	el.innerHTML = Object.entries(groups)
		.map(([name, items]) => {
			const rows = items
				.map((it, i) => {
					if (it === '-') return '<div class="sep"></div>';
					if (it.group) return `<div class="group">${esc(it.group)}</div>`;
					return `<button type="button" data-m="${name}" data-i="${i}" ${it.disabled ? 'disabled' : ''}><span class="check">${it.check ? '✓' : ''}</span>${esc(it.label)}${it.key ? `<kbd>${esc(it.key)}</kbd>` : ''}</button>`;
				})
				.join('');
			return `<details data-m="${name}" ${openName.includes(name) ? 'open' : ''}><summary>${name}</summary><div class="menu">${rows}</div></details>`;
		})
		.join('');
	el.querySelectorAll('button[data-m]').forEach((b) => {
		b.onclick = () => {
			const it = groups[b.dataset.m][+b.dataset.i];
			b.closest('details').open = false;
			it.run();
		};
	});
}

// ---------------------------------------------------------------------------
// Left Tool Rail: Shared (Q/G/R/S) | Studio (D/P/I/T/B/H/M) | Nav (Orbit/Pan)

function initRail() {
	const el = $('rail');
	const mk = (t, extraCls = '') =>
		`<button type="button" class="tool${extraCls}" id="tool-${t.id}" data-tool="${t.id}" title="${t.name}${t.key ? ` (${t.key})` : ''}" aria-pressed="false">
			<svg viewBox="0 0 24 24">${ICONS[t.id] || ''}</svg>${t.key ? `<kbd>${t.key}</kbd>` : ''}
		</button>`;
	const navTools = [
		{ id: 'orbit', name: 'Orbit camera (or Right-drag)', key: '' },
		{ id: 'pan', name: 'Pan camera (or Shift+Right-drag)', key: '' },
	];
	el.innerHTML =
		SHARED_TOOLS.map((t) => mk(t)).join('') +
		'<div class="rule studio-only"></div>' +
		STUDIO_TOOLS.map((t) => mk(t, ' studio-only')).join('') +
		'<div class="spacer"></div><div class="rule"></div>' +
		navTools.map((t) => mk(t)).join('');
	el.querySelectorAll('[data-tool]').forEach((b) => {
		b.onclick = () => {
			setTool(b.dataset.tool);
			$('marks')?.focus();
		};
	});
}

function rail() {
	const el = $('rail');
	const isWorld = S.workspace === 'world';
	el.querySelectorAll('.studio-only').forEach((n) => (n.hidden = isWorld));
	el.querySelectorAll('[data-tool]').forEach((b) => {
		const active = S.tool === b.dataset.tool;
		b.classList.toggle('active', active);
		b.setAttribute('aria-pressed', String(active));
	});
}

// ---------------------------------------------------------------------------
// Workspace bar scope breadcrumb & save status

function scope() {
	const o = obj();
	const el = $('scope-path');
	if (S.workspace === 'world') {
		el.innerHTML = `<button type="button" aria-current="true">Garden room</button><span class="sep">›</span><span style="color:#b7c8b5">${S.doc.world.length} placement${S.doc.world.length === 1 ? '' : 's'}</span>`;
		return;
	}
	const crumbs = [`<button type="button" id="crumb-world">Garden room</button>`, `<span class="sep">›</span>`, `<button type="button" id="crumb-root" ${!S.scopeGroupId ? 'aria-current="true"' : ''}>${esc(o.name)}</button>`];
	// Build ancestor group chain if drilled in
	const chain = [];
	let gId = S.scopeGroupId;
	while (gId) {
		const g = D.groupOf(o, gId);
		if (!g) break;
		chain.unshift(g);
		gId = g.parentId;
	}
	for (let i = 0; i < chain.length; i++) {
		const g = chain[i];
		const isCur = i === chain.length - 1;
		crumbs.push(`<span class="sep">›</span><button type="button" data-scope-g="${g.id}" ${isCur ? 'aria-current="true"' : ''}>${esc(g.name)}</button>`);
	}
	el.innerHTML = crumbs.join('');
	$('crumb-world').onclick = () => setWorkspace('world');
	$('crumb-root').onclick = () => {
		S.scopeGroupId = null;
		render();
		requestRender();
	};
	el.querySelectorAll('[data-scope-g]').forEach((b) => {
		b.onclick = () => {
			S.scopeGroupId = b.dataset.scopeG;
			render();
			requestRender();
		};
	});
}

function saveState() {
	const el = $('save-state');
	const heldN = Object.keys(S.held).length;
	el.className = 'save-state' + (isDirty() ? ' dirty' : '');
	el.innerHTML = (isDirty() ? 'Unsaved' : 'Saved') + (heldN ? `<span class="held-note">· ${heldN} held</span>` : '');
	const u = $('btn-undo');
	const r = $('btn-redo');
	if (u) {
		u.disabled = S.history.cursor === 0;
		const last = S.history.entries[S.history.cursor - 1];
		u.title = last ? `Undo ${last.label} (⌘Z)` : 'Undo (⌘Z)';
	}
	if (r) {
		r.disabled = S.history.cursor >= S.history.entries.length;
		const next = S.history.entries[S.history.cursor];
		r.title = next ? `Redo ${next.label} (⇧⌘Z)` : 'Redo (⇧⌘Z)';
	}
}

/** Only report an aligned view when the camera actually sits on it. */
function effectiveAligned() {
	const a = (S.cam.aligned || '').toLowerCase();
	const ang = VIEW_ANGLES[a];
	if (!a || !ang) return '';
	const norm = (x) => Math.atan2(Math.sin(x), Math.cos(x));
	return Math.abs(norm(S.cam.yaw - ang[0])) < 0.02 && Math.abs(S.cam.pitch - ang[1]) < 0.02 ? a : '';
}

function stageHead() {
	const o = obj();
	const el = $('stage-head');
	const projName = S.cam.ortho ? 'Orthographic' : 'Perspective';
	const aligned = effectiveAligned();
	const al = aligned ? `${viewTitle(aligned)} · ` : '';
	if (S.workspace === 'world') {
		el.innerHTML = `<small>World</small><strong>Garden room</strong><span class="view-sub" id="view-label">${esc(al + projName)}</span>`;
		return;
	}
	const sub = S.scopeGroupId ? `Inside ${D.groupOf(o, S.scopeGroupId)?.name || 'group'}` : 'Object Studio';
	el.innerHTML = `<small>${esc(sub)}</small><strong>${esc(o.name)}</strong><span class="view-sub" id="view-label">${esc(al + projName)}</span>`;
}

// ---------------------------------------------------------------------------
// Docked 3-Zone Viewport Header (replaces floating Context Bar, Sheet Bar & Bottom Pills!)
// Zone A (Left): Active Draft Plane / Precision Filter + Contextual Selection Actions
// Zone B (Center): Shared Transform Orientation, Pivot & Snap (World + Studio)
// Zone C (Right): 3D / Split / 2D View Modes, Construction Peek & Overlays Popover

function initViewportHeader() {
	// Zone B (Center) — stable DOM nodes, shared across World, Studio & Experience!
	const mid = $('vh-center');
	mid.innerHTML = `
		<select class="vh-select" id="vh-ori" title="Transform Orientation" aria-label="Transform Orientation">
			<option value="Global">Global</option>
			<option value="Local">Local</option>
		</select>
		<span class="vh-sep" aria-hidden="true"></span>
		<select class="vh-select" id="vh-piv" title="Transform Pivot" aria-label="Transform Pivot">
			<option value="origin">Origin</option>
			<option value="center">Center</option>
			<option value="active">Active</option>
		</select>
		<span class="vh-sep" aria-hidden="true"></span>
		<button type="button" class="vh-btn" id="vh-snap" aria-pressed="true" title="Toggle Snap (⇧Tab)">
			<svg viewBox="0 0 16 16"><path d="M4 3v5a4 4 0 0 0 8 0V3M4 6h2.5M9.5 6H12"/></svg><span>Snap</span>
		</button>
	`;
	$('vh-ori').onchange = (e) => { S.orientation = e.target.value; render(); $('marks')?.focus(); };
	$('vh-piv').onchange = (e) => { S.pivotMode = e.target.value; render(); $('marks')?.focus(); };
	$('vh-snap').onclick = () => { S.snap = !S.snap; render(); $('marks')?.focus(); };

	// Zone C (Right) — stable DOM nodes for View Modes, Peek & Overlays popover!
	const right = $('vh-right');
	right.innerHTML = `
		<div class="vh-seg" id="view-modes" role="group" aria-label="2D Drawing View">
			<button type="button" data-vm="3d" aria-pressed="true">3D</button>
			<button type="button" data-vm="split" aria-pressed="false" title="Split 2D Drawing View (V)">Split</button>
			<button type="button" data-vm="max" aria-pressed="false" title="Maximized 2D Drawing View (Shift+V)">2D</button>
		</div>
		<button type="button" class="vh-btn peek" id="vm-peek" aria-pressed="false" title="Hold C for scoped construction peek, Shift+C for all">Peek <kbd>C</kbd></button>
		<div class="vh-pop-wrap" id="vh-ov-wrap">
			<button type="button" class="vh-btn" id="vh-ov-btn" title="Viewport overlays & lighting">
				<svg viewBox="0 0 16 16"><circle cx="6.2" cy="8" r="4"/><circle cx="9.8" cy="8" r="4"/></svg><span class="vh-txt">Overlays</span>
			</button>
			<div class="vh-pop" id="vh-ov-pop" hidden></div>
		</div>
	`;
	right.querySelectorAll('[data-vm]').forEach((b) => (b.onclick = () => { setViewMode(b.dataset.vm); $('marks')?.focus(); }));
	const pk = $('vm-peek');
	pk.onpointerdown = () => { S.peek = 'scoped'; render(); requestRender(); };
	pk.onpointerup = pk.onpointerleave = () => { if (S.peek) { S.peek = false; render(); requestRender(); } };
	$('vh-ov-btn').onclick = (e) => {
		e.stopPropagation();
		const pop = $('vh-ov-pop');
		pop.hidden = !pop.hidden;
		if (!pop.hidden) renderOverlaysPopover();
	};
}

function renderOverlaysPopover() {
	const pop = $('vh-ov-pop');
	if (!pop) return;
	const items = [
		{ k: 'grid', label: 'Workspace grid', on: S.overlays.grid, run: () => (S.overlays.grid = !S.overlays.grid) },
		{ k: 'refs', label: 'Reference planes & axes', on: S.overlays.refs, run: () => (S.overlays.refs = !S.overlays.refs) },
		{ k: 'dims', label: 'Selected dimensions', on: S.overlays.dims, run: () => (S.overlays.dims = !S.overlays.dims) },
		{ k: 'rel', label: 'Relations & ties', on: S.overlays.relations, run: () => (S.overlays.relations = !S.overlays.relations) },
		{ k: 'con', label: 'All construction marks', on: S.overlays.construction, run: () => (S.overlays.construction = !S.overlays.construction) },
		'-',
		{ k: 'ws', label: 'Workshop light', on: S.light === 'workshop', run: () => (S.light = 'workshop') },
		{ k: 'dl', label: 'Daylight', on: S.light === 'daylight', run: () => (S.light = 'daylight') },
	];
	pop.innerHTML = items.map((it, i) => it === '-' ? '<div class="sep"></div>' : `<button type="button" data-ov="${i}"><span class="check">${it.on ? '✓' : ''}</span>${esc(it.label)}</button>`).join('');
	pop.querySelectorAll('[data-ov]').forEach((b) => {
		b.onclick = () => {
			items[+b.dataset.ov].run();
			renderOverlaysPopover();
			render();
		};
	});
}

function viewportHeader() {
	// Sync Zone B (Center)
	const ori = $('vh-ori');
	const piv = $('vh-piv');
	const snap = $('vh-snap');
	if (ori) ori.value = S.orientation;
	if (piv) piv.value = S.pivotMode;
	if (snap) snap.setAttribute('aria-pressed', String(S.snap));

	// Sync Zone C (Right)
	const vm = $('view-modes');
	const pk = $('vm-peek');
	if (vm) {
		vm.hidden = S.workspace === 'world';
		vm.querySelectorAll('[data-vm]').forEach((b) => b.setAttribute('aria-pressed', String(S.view.mode === b.dataset.vm)));
	}
	if (pk) {
		pk.hidden = S.workspace === 'world';
		pk.setAttribute('aria-pressed', String(!!S.peek));
	}

	// Render Zone A (Left): Active Draft Plane OR Contextual Selection Actions
	const left = $('vh-left');
	if (!left) return;

	if (S.workspace === 'world') {
		const w = S.doc.world.find((x) => x.id === S.worldSel);
		if (!w) {
			left.innerHTML = `<span class="vh-muted">World · select a placed object to edit or copy</span>`;
			return;
		}
		left.innerHTML = `
			<button type="button" class="vh-btn primary" id="cx-edit">Edit in Studio</button>
			<span class="vh-sep"></span>
			<button type="button" class="vh-btn" id="cx-dup">Duplicate</button>
			<button type="button" class="vh-btn" id="cx-link">Linked copy</button>
		`;
		$('cx-edit').onclick = () => openInStudio(w.id);
		$('cx-dup').onclick = () => A.worldDuplicate(w.id, false);
		$('cx-link').onclick = () => A.worldDuplicate(w.id, true);
		return;
	}

	// Active Draw or Turn controls (docked; nothing floats over the Stage)
	if (S.draft) {
		if (S.draft.kind === 'draw') {
			const d = S.draft;
			const shapes = [['line', 'Line'], ['rect', 'Rect'], ['circle', 'Circle']];
			left.innerHTML = `
				<div class="vh-seg" id="draw-flyout" role="group" aria-label="Draw method">
					${shapes.map(([k, l]) => `<button type="button" data-sh="${k}" title="${k === 'line' ? 'Line / Curve' : l}" aria-pressed="${d.shape === k || (d.shape === 'outline' && k === 'line')}">${l}</button>`).join('')}
				</div>
				<span class="vh-sep"></span>
				${d.spatial ? `
					<div class="vh-seg" role="group" aria-label="Spatial axis">
						${['X', 'Y', 'Z'].map((a, i) => `<button type="button" data-spax="${i}" aria-pressed="${(d.axisLock ?? 1) === i}">${a}</button>`).join('')}
					</div>
					<span class="vh-muted">Spatial · Enter finishes</span>
				` : `
					<div class="vh-seg" role="group" aria-label="Construction plane">
						<button type="button" id="sh-xz" aria-pressed="${d.locked && d.sheet?.label === 'Ground XZ'}" title="Ground XZ (Shift+Y)">XZ</button>
						<button type="button" id="sh-xy" aria-pressed="${d.locked && d.sheet?.label === 'Front XY'}" title="Front plane XY (Shift+Z)">XY</button>
						<button type="button" id="sh-yz" aria-pressed="${d.locked && d.sheet?.label === 'Side YZ'}" title="Side plane YZ (Shift+X)">YZ</button>
					</div>
					${d.sheet ? '' : '<span class="vh-muted">Plane inferred on hover</span>'}
					${d.planeAxis !== null && d.planeAxis !== undefined ? `<span class="vh-muted">along ${['X', 'Y', 'Z'][d.planeAxis]}</span>` : ''}
				`}
				${(d.pts.length >= 2 || (d.pts3d?.length || 0) >= 2) ? `<button type="button" class="vh-btn primary" id="sh-finish">Finish</button>` : ''}
				<button type="button" class="vh-btn" id="sh-done">Done</button>
			`;
			left.querySelectorAll('[data-sh]').forEach((b) => (b.onclick = () => { setShape(b.dataset.sh); $('marks')?.focus(); }));
			left.querySelectorAll('[data-spax]').forEach((b) => (b.onclick = () => { S.draft.axisLock = +b.dataset.spax; render(); requestRender(); $('marks')?.focus(); }));
			if ($('sh-xz')) $('sh-xz').onclick = () => { lockCardinalSheet('xz'); $('marks')?.focus(); };
			if ($('sh-xy')) $('sh-xy').onclick = () => { lockCardinalSheet('xy'); $('marks')?.focus(); };
			if ($('sh-yz')) $('sh-yz').onclick = () => { lockCardinalSheet('yz'); $('marks')?.focus(); };
			if ($('sh-finish')) $('sh-finish').onclick = () => finishOutline(!d.spatial);
			$('sh-done').onclick = () => setTool('select');
			return;
		}
		if (S.draft.kind === 'turn') {
			const d = S.draft;
			left.innerHTML = !d.axis
				? `<span class="vh-label">Turn</span><span class="vh-muted">Click mat or axis for centre line</span><button type="button" class="vh-btn" id="sh-cancel">Cancel</button>`
				: `<span class="vh-label">Turn silhouette</span><span class="vh-muted">${d.pts.length} pt${d.pts.length === 1 ? '' : 's'} · click sharp, drag smooth</span>
				   ${d.pts.length >= 2 ? `<button type="button" class="vh-btn primary" id="sh-turn-ok">Finish Turn</button>` : ''}
				   <button type="button" class="vh-btn" id="sh-cancel">Cancel</button>`;
			if ($('sh-turn-ok')) $('sh-turn-ok').onclick = () => finishTurn();
			$('sh-cancel').onclick = () => setTool('select');
			return;
		}
	}

	// Standard Studio Viewport Header Left: Compact Precision Filter Dropdown + Contextual Actions
	const filterOpts = [['auto', 'Auto'], ['anchor', 'Points (1)'], ['edge', 'Edges (2)'], ['face', 'Faces (3)'], ['body', 'Bodies (4)']];
	let ctxHtml = '';
	const o = obj();
	const prim = primarySel();
	if (S.sel.sub) {
		ctxHtml = ['push', 'inset', 'shell', 'bevel'].filter((id) => selectionTargetFor(id))
			.map((id) => `<button type="button" class="vh-btn" id="cx-${id}">${{ push: 'Push/Pull', inset: 'Inset', shell: 'Shell', bevel: 'Bevel' }[id]}</button>`).join('');
		if (ctxHtml) ctxHtml = '<span class="vh-sep"></span>' + ctxHtml;
	} else if (S.sel.items.length > 1) {
		ctxHtml = `
			<span class="vh-sep"></span>
			<button type="button" class="vh-btn primary" id="cx-group">Group <kbd>⌘G</kbd></button>
			<button type="button" class="vh-btn" id="cx-del">Delete</button>
		`;
	} else if (prim?.kind === 'group') {
		ctxHtml = `
			<span class="vh-sep"></span>
			<button type="button" class="vh-btn" id="cx-enter">Open group</button>
			<button type="button" class="vh-btn" id="cx-ungroup">Ungroup</button>
			<button type="button" class="vh-btn" id="cx-savelib">Save to My Objects</button>
		`;
	} else if (prim?.kind === 'drawing') {
		const drw = D.drawingOf(o, prim.id);
		const adjustable = !!selectionTargetFor('inset') && !!drw?.offsetOf;
		ctxHtml = `
			<span class="vh-sep"></span>
			<button type="button" class="vh-btn primary" id="cx-push">Push/Pull</button>
			${adjustable ? '<button type="button" class="vh-btn" id="cx-inset">Adjust offset</button>' : ''}
			<button type="button" class="vh-btn" id="cx-turn">Turn</button>
			<button type="button" class="vh-btn" id="cx-2d">2D View</button>
		`;
	} else if (prim?.kind === 'ref') {
		ctxHtml = `
			<span class="vh-sep"></span>
			<button type="button" class="vh-btn primary" id="cx-drawref">Draw on plane</button>
		`;
	} else if (prim?.kind === 'part') {
		const part = D.partOf(o, prim.id);
		if (part) {
			const hasShell = !!D.findOp(part, 'shell');
			const hasBevel = !!D.findOp(part, 'bevel');
			const planar = D.genOp(part)?.kind === 'extrude';
			ctxHtml = `
				<span class="vh-sep"></span>
				<button type="button" class="vh-btn" id="cx-2d" title="Toggle 2D Drawing View (V)">2D</button>
				${planar ? '<button type="button" class="vh-btn" id="cx-push">Push/Pull</button><button type="button" class="vh-btn" id="cx-inset">Inset</button>' : ''}
				<button type="button" class="vh-btn" id="cx-shell">${hasShell ? 'Shell' : '+ Shell'}</button>
				<button type="button" class="vh-btn" id="cx-bevel">${hasBevel ? 'Bevel' : '+ Bevel'}</button>
				<button type="button" class="vh-btn vh-secondary" id="cx-dup" title="Independent duplicate (⌘D)">Duplicate</button>
			`;
		}
	}

	left.innerHTML = `
		<select class="vh-select" id="scope-pills" title="Optional precision selection filter (1–4)" aria-label="Selection filter">
			${filterOpts.map(([k, l]) => `<option value="${k}" ${S.selFilter === k ? 'selected' : ''}>${l}</option>`).join('')}
		</select>
		${ctxHtml}
	`;

	$('scope-pills').onchange = (e) => { setSelectionFilter(e.target.value); $('marks')?.focus(); };
	if ($('cx-group')) $('cx-group').onclick = () => A.groupSelection();
	if ($('cx-del')) $('cx-del').onclick = () => A.deleteSelection();
	if ($('cx-enter')) $('cx-enter').onclick = () => A.enterGroup(prim.id);
	if ($('cx-ungroup')) $('cx-ungroup').onclick = () => A.ungroupSelection();
	if ($('cx-savelib')) $('cx-savelib').onclick = () => A.saveToLibrary(prim.id);
	// Contextual commands start the adjustment at once (selection-first).
	if ($('cx-push')) $('cx-push').onclick = () => setTool('push');
	if ($('cx-inset')) $('cx-inset').onclick = () => setTool('inset');
	if ($('cx-turn') && prim?.kind === 'drawing') $('cx-turn').onclick = () => A.turnDrawing(prim.id);
	if ($('cx-drawref')) $('cx-drawref').onclick = () => setTool('draw');
	if ($('cx-2d')) $('cx-2d').onclick = () => setViewMode(S.view.mode === '3d' ? 'split' : '3d');
	if ($('cx-shell')) $('cx-shell').onclick = () => setTool('shell');
	if ($('cx-bevel')) $('cx-bevel').onclick = () => setTool('bevel');
	if ($('cx-dup') && prim?.kind === 'part') $('cx-dup').onclick = () => A.duplicate(prim.id);
}

// ---------------------------------------------------------------------------
// Shared Forest Atelier Modal Operation HUD & Adjust Last Operation

function modalHUD() {
	const opEl = $('operation');
	const lastEl = $('last-operation');

	if (S.modalOp) {
		const op = S.modalOp;
		opEl.hidden = false;
		lastEl.hidden = true;
		const names = { move: 'Move', rotate: 'Rotate', scale: 'Scale' };
		const units = { move: 'mm', rotate: '°', scale: '×' };
		$('operation-name').textContent = names[op.type] || op.type;
		$('operation-unit').textContent = units[op.type] || '';
		const exact = $('exact-value');
		if (document.activeElement !== exact) {
			if (op.numeric) exact.value = op.numeric;
			else if (op.type === 'move') exact.value = String(Math.round((op.amount || 0) * 1000));
			else if (op.type === 'rotate') exact.value = String(Math.round(op.amount || 0));
			else exact.value = Number(op.amount || 1).toFixed(2);
		}
		$('operation-detail').textContent = modalDetailText(op);
		const err = $('operation-error');
		err.hidden = !op.error;
		err.textContent = op.error || '';
		return;
	}

	opEl.hidden = true;
	if (S.lastTransform && !S.draft && !S.repeatHud && !S.last) {
		lastEl.hidden = false;
		const lt = S.lastTransform;
		const units = { move: 'mm', rotate: '°', scale: '×' };
		const names = { move: 'Move', rotate: 'Rotate', scale: 'Scale' };
		$('last-context').textContent = `${names[lt.type]} · ${lt.context || ''}`;
		$('last-unit').textContent = units[lt.type] || '';
		const valIn = $('last-value');
		if (document.activeElement !== valIn) {
			valIn.value = lt.type === 'move' ? String(Math.round(lt.amount * 1000))
				: lt.type === 'rotate' ? String(Math.round(lt.amount))
				: Number(lt.amount).toFixed(2);
		}
	} else {
		lastEl.hidden = true;
	}
}

// ---------------------------------------------------------------------------
// Truthful Held Attempt Chips (only verified fixes offered!)

function heldChips() {
	const el = $('held-layer');
	el.innerHTML = '';
	if (S.workspace === 'world' || !V) return;
	const entries = Object.entries(S.held);
	if (!entries.length) return;
	const o = obj();
	const items = currentItems();
	for (const [key, h] of entries) {
		const iss = h.issues?.[0];
		if (!iss) continue;
		const detail = D.issueWords(iss);
		let wp = [0, 0.16, 0];
		const it = items.find((x) => x.kind === 'part' && x.id === h.partId);
		if (it) {
			const b = D.itemBounds(it);
			wp = [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2];
			if (iss.at && Array.isArray(iss.at)) {
				const p = D.partOf(o, h.partId);
				if (p) {
					const drw = D.partDrawing(o, p);
					const local = drw?.standing ? [iss.at[0], iss.at[1], 0] : [iss.at[0], 0, iss.at[1]];
					wp = M.transformPoint(D.entityWorldMatrix(o, p), local).slice(0, 3);
				}
			}
		}
		const sp = project(V, wp);
		if (!sp) continue;
		const verifiedFix = A.verifiedFixFor(key);
		const div = document.createElement('div');
		div.className = 'held-chip';
		div.style.left = `${M.clamp(sp[0], 165, S.viewport.w - 165)}px`;
		div.style.top = `${M.clamp(sp[1] - 14, 72, S.viewport.h - 110)}px`;
		div.innerHTML = `
			<b>${esc(h.label || 'Held change')}</b>
			<p>${esc(detail)}</p>
			<div class="row">
				${verifiedFix ? `<button type="button" class="primary" data-fix>${esc(verifiedFix.label)}</button>` : ''}
				<button type="button" data-keep>Keep previous</button>
			</div>
		`;
		if (verifiedFix) div.querySelector('[data-fix]').onclick = () => { verifiedFix.run(); $('marks')?.focus(); };
		div.querySelector('[data-keep]').onclick = () => { discardHeld(key); $('marks')?.focus(); };
		el.appendChild(div);
	}
}

// ---------------------------------------------------------------------------
// Repeat HUD (Spacing | Span + multi-term =)

function hud() {
	const el = $('hud');
	if (!S.repeatHud || S.workspace === 'world') {
		el.hidden = true;
		return;
	}
	const o = obj();
	const r = D.repeatOf(o, S.repeatHud.repeatId);
	if (!r) {
		S.repeatHud = null;
		el.hidden = true;
		return;
	}
	const eff = D.effectiveRepeat(o, r);
	const mode = r.mode || 'spacing';
	const port = mode === 'span' ? 'length' : 'spacing';
	const label = mode === 'span' ? 'Span' : 'Spacing';
	const target = { scope: 'repeat', id: r.id, port };
	const countTarget = { ...target, port: 'count' };
	const tie = D.bindingFor(o, 'repeat', r.id, port);
	const countTie = D.bindingFor(o, 'repeat', r.id, 'count');
	const val = eff[port];
	const driver = S.driverChooser?.target.id === r.id ? S.driverChooser : null;
	el.hidden = false;
	el.innerHTML = `
		<b>Repeat</b>
		<div class="seg" role="group" aria-label="Repeat axis">
			${['x', 'y', 'z'].map((ax) => `<button type="button" data-ax="${ax}" aria-pressed="${r.axis === ax}">${ax.toUpperCase()}</button>`).join('')}
		</div>
		<div class="count">
			<button type="button" id="hud-minus" aria-label="Fewer">−</button>
			<div class="repeat-field">
				<input id="hud-count" value="${eff.count}" aria-label="Count" inputmode="numeric">
				${expressionButton('Count', countTie)}
			</div>
			<button type="button" id="hud-plus" aria-label="More">+</button>
		</div>
		<div class="seg" role="group" aria-label="Distribution mode">
			<button type="button" data-mode="spacing" aria-pressed="${mode === 'spacing'}" ${mode === 'span' && tie ? 'disabled title="Unbind Span before changing distribution"' : ''}>Spacing</button>
			<button type="button" data-mode="span" aria-pressed="${mode === 'span'}" ${mode === 'spacing' && tie ? 'disabled title="Unbind Spacing before changing distribution"' : ''}>Span</button>
		</div>
		<div class="repeat-field">
			<input id="hud-val" value="${esc(D.fmtLen(val))}" aria-label="${label}">
			${expressionButton(label, tie)}
		</div>
		<button type="button" class="done" id="hud-done">Done</button>
		${driver ? driverChooser(driver) : ''}
	`;
	el.querySelectorAll('[data-ax]').forEach((b) => (b.onclick = () => A.repeatUpdate(r.id, { axis: b.dataset.ax })));
	el.querySelectorAll('[data-mode]').forEach((b) => {
		b.onclick = () => {
			const nextMode = b.dataset.mode;
			if (nextMode === 'span') {
				A.repeatUpdate(r.id, { mode: 'span', length: eff.spacing * Math.max(1, eff.count - 1) });
			} else {
				A.repeatUpdate(r.id, { mode: 'spacing', spacing: D.repeatSpacing(eff) });
			}
		};
	});
	$('hud-minus').disabled = eff.count <= 1;
	$('hud-plus').disabled = eff.count >= D.LIMITS.repeatCount;
	$('hud-minus').onclick = () => A.setPort(countTarget, eff.count - 1);
	$('hud-plus').onclick = () => A.setPort(countTarget, eff.count + 1);
	wireExpression($('hud-val'), o, target, label, render);
	wireExpression($('hud-count'), o, countTarget, 'Count', render);
	inlineKeys($('hud-val'));
	inlineKeys($('hud-count'));
	wireDriverChooser(el);
	$('hud-done').onclick = () => A.repeatClose();
}

function hudType(ch) {
	const el = $('hud-val');
	if (!el || $('hud').hidden) return;
	el.focus();
	el.value = ch;
}

function updateViewCaption() {
	const proj = $('projection');
	if (proj) proj.dataset.projection = S.cam.ortho ? 'orthographic' : 'perspective';
	const cap = $('view-label');
	if (!cap) return;
	const projName = S.cam.ortho ? 'Orthographic' : 'Perspective';
	const aligned = effectiveAligned();
	const al = aligned ? `${viewTitle(aligned)} · ` : '';
	const text = `${al}${projName}`;
	if (cap.textContent !== text) cap.textContent = text;
}

// ---------------------------------------------------------------------------
// Inspector: 2 tabs ONLY (Hierarchy | Values) + Contextual Properties

function inspector() {
	$('tab-hierarchy').setAttribute('aria-selected', tab === 'hierarchy');
	$('tab-values').setAttribute('aria-selected', tab === 'values');
	if (tab === 'hierarchy') renderHierarchy();
	else renderValues();
	renderProperties();
}

function renderHierarchy() {
	const o = obj();
	const el = $('tree');
	if (S.workspace === 'world') {
		el.innerHTML = `<div class="tree-section"><span>World placements (${S.doc.world.length})</span></div>` +
			S.doc.world.map((w) => {
				const ob = S.doc.objects[w.objectId];
				return `<div class="row" data-world="${w.id}" aria-selected="${S.worldSel === w.id}">
					<span class="sw" style="background:#8aa18a"></span>
					<span class="name">${esc(ob?.name || 'Object')}</span>
					<small>${w.pos.map((n) => n.toFixed(1)).join(', ')}</small>
				</div>`;
			}).join('');
		el.querySelectorAll('[data-world]').forEach((r) => {
			r.onclick = () => { S.worldSel = r.dataset.world; render(); requestRender(); };
			r.ondblclick = () => openInStudio(r.dataset.world);
		});
		return;
	}

	const html = [];
	const rootGroups = (o.groups || []).filter((g) => !g.parentId);
	const rootParts = (o.parts || []).filter((p) => !p.parentId);

	const renderPartRow = (p, depth) => {
		const sel = isSelected('part', p.id);
		const fin = D.finishById(p.finish);
		const expanded = S.expanded.has(`part:${p.id}`);
		const steps = D.constructionSteps(o, p);
		const held = heldOn(p.id);
		const rep = (o.repeats || []).find((r) => r.partId === p.id);
		const pad = 10 + depth * 14;
		const isRev = D.genOp(p)?.kind === 'revolve';
		html.push(`<div class="row" draggable="true" data-kind="part" data-id="${p.id}" style="padding-left:${pad}px" aria-selected="${sel}">
			<button type="button" class="twisty" data-exp="part:${p.id}" aria-label="Toggle construction steps">${expanded ? '▾' : '▸'}</button>
			<span class="ticon" aria-hidden="true">${isRev ? TREE_ICONS.revolve : TREE_ICONS.extrude}</span>
			<span class="sw" style="background:${rgb(fin.color)}"></span>
			<span class="name" data-rename-kind="part" data-rename-id="${p.id}" title="Double-click to rename">${esc(p.name)}</span>
			${p.link ? '<span class="link" title="Linked copy">∞</span>' : ''}
			${rep ? `<small>×${D.effectiveRepeat(o, rep).count}</small>` : ''}
			${held ? '<span class="heldmark" title="Held change">●</span>' : ''}
		</div>`);
		if (expanded) {
			for (const st of steps) {
				html.push(`<div class="row op-row" data-step-part="${p.id}" style="padding-left:${pad + 22}px">
					<span class="branch">└</span><span class="name">${esc(st.label)}</span><small>${esc(st.detail)}</small>
				</div>`);
			}
		}
	};

	const renderGroupRow = (g, depth) => {
		const sel = isSelected('group', g.id);
		const expanded = !S.expanded.has(`collapse:${g.id}`);
		const childGroups = (o.groups || []).filter((c) => c.parentId === g.id);
		const childParts = (o.parts || []).filter((p) => p.parentId === g.id);
		const pad = 10 + depth * 14;
		html.push(`<div class="row" draggable="true" data-kind="group" data-id="${g.id}" data-drop-group="${g.id}" style="padding-left:${pad}px" aria-selected="${sel}">
			<button type="button" class="twisty" data-col="collapse:${g.id}" aria-label="Toggle group">${expanded ? '▾' : '▸'}</button>
			<span class="ticon" aria-hidden="true">${TREE_ICONS.group}</span>
			<span class="name" data-rename-kind="group" data-rename-id="${g.id}" title="Double-click to rename">${esc(g.name)}</span>
			<small>${childGroups.length + childParts.length}</small>
		</div>`);
		if (expanded) {
			for (const cg of childGroups) renderGroupRow(cg, depth + 1);
			for (const cp of childParts) renderPartRow(cp, depth + 1);
		}
	};

	if (!rootGroups.length && !rootParts.length && !(o.drawings || []).some((d) => d.standalone) && !(o.refs || []).length) {
		html.push(`<div class="empty">Empty object. Press <b>D</b> to draw, then <b>P</b> to give it depth. <b>Shift+X / Y / Z</b> locks a plane; <b>X / Y / Z</b> constrains a direction or lifts a drawing into space.</div>`);
	} else {
		html.push(`<div class="tree-section" data-drop-root="1"><span>Parts &amp; Groups</span><small>${o.parts.length} part${o.parts.length === 1 ? '' : 's'}</small></div>`);
		for (const g of rootGroups) renderGroupRow(g, 0);
		for (const p of rootParts) renderPartRow(p, 0);
	}

	const standaloneDrawings = (o.drawings || []).filter((d) => d.standalone);
	if (standaloneDrawings.length) {
		html.push(`<div class="tree-section"><span>Drawings</span><small>${standaloneDrawings.length}</small></div>`);
		for (const d of standaloneDrawings) {
							html.push(`<div class="row" data-kind="drawing" data-id="${d.id}" aria-selected="${isSelected('drawing', d.id)}">
				<span class="ticon" aria-hidden="true">${d.spatial ? TREE_ICONS.spatial : TREE_ICONS.drawing}</span><span class="name" data-rename-kind="drawing" data-rename-id="${d.id}" title="Double-click to rename">${esc(d.name)}</span><small>${d.spatial ? 'Spatial' : d.offsetOf ? 'Inset region' : d.standing ? 'Standing' : '2D'}</small>
			</div>`);
		}
	}

	if ((o.refs || []).length) {
		html.push(`<div class="tree-section"><span>References</span><small>${o.refs.length}</small></div>`);
		for (const r of o.refs) {
							html.push(`<div class="row" data-kind="ref" data-id="${r.id}" aria-selected="${isSelected('ref', r.id)}">
				<span class="ticon" aria-hidden="true">${r.kind === 'axis' ? TREE_ICONS.axis : TREE_ICONS.plane}</span><span class="name" data-rename-kind="ref" data-rename-id="${r.id}" title="Double-click to rename">${esc(r.name)}</span><small>${r.kind}</small>
			</div>`);
		}
	}

	const lib = S.doc.library || [];
	html.push(`<div class="tree-section"><span>My Objects (${lib.length})</span><button type="button" id="lib-save">Save current</button></div>`);
	for (const item of lib) {
		html.push(`<div class="row" data-lib-id="${item.id}">
			<span class="ticon" aria-hidden="true">${TREE_ICONS.lib}</span><span class="name">${esc(item.name)}</span>
			<button type="button" data-lib-ins="${item.id}" style="border:1px solid #c6d0c0;background:#fff;border-radius:4px;font-size:10.5px;padding:1.5px 7px">Insert</button>
		</div>`);
	}

	el.innerHTML = html.join('');

	el.querySelectorAll('[data-exp]').forEach((b) => {
		b.onclick = (e) => {
			e.stopPropagation();
			const k = b.dataset.exp;
			if (S.expanded.has(k)) S.expanded.delete(k); else S.expanded.add(k);
			render();
		};
	});
	el.querySelectorAll('[data-col]').forEach((b) => {
		b.onclick = (e) => {
			e.stopPropagation();
			const k = b.dataset.col;
			if (S.expanded.has(k)) S.expanded.delete(k); else S.expanded.add(k);
			render();
		};
	});
	el.querySelectorAll('[data-kind]').forEach((row) => {
		row.onclick = (e) => {
			if (e.shiftKey) A.toggleSelect(row.dataset.kind, row.dataset.id);
			else A.select(row.dataset.kind, row.dataset.id);
		};
		if (row.dataset.kind === 'group') {
			row.ondblclick = () => A.enterGroup(row.dataset.id);
		}
		// HTML5 Drag & Drop Reparenting
		row.addEventListener('dragstart', (e) => {
			dragPayload = { kind: row.dataset.kind, id: row.dataset.id };
			e.dataTransfer.effectAllowed = 'move';
		});
	});
	el.querySelectorAll('[data-drop-group]').forEach((row) => {
		row.addEventListener('dragover', (e) => {
			if (!dragPayload || dragPayload.id === row.dataset.dropGroup) return;
			e.preventDefault();
			row.classList.add('drag-over');
		});
		row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
		row.addEventListener('drop', (e) => {
			e.preventDefault();
			row.classList.remove('drag-over');
			if (dragPayload && dragPayload.id !== row.dataset.dropGroup) {
				A.reparentItem(dragPayload.kind, dragPayload.id, row.dataset.dropGroup);
			}
			dragPayload = null;
		});
	});
	const dropRoot = el.querySelector('[data-drop-root]');
	if (dropRoot) {
		dropRoot.addEventListener('dragover', (e) => {
			if (!dragPayload) return;
			e.preventDefault();
			dropRoot.style.background = '#dce8d4';
		});
		dropRoot.addEventListener('dragleave', () => (dropRoot.style.background = ''));
		dropRoot.addEventListener('drop', (e) => {
			e.preventDefault();
			dropRoot.style.background = '';
			if (dragPayload) A.reparentItem(dragPayload.kind, dragPayload.id, null);
			dragPayload = null;
		});
	}
	el.querySelectorAll('[data-step-part]').forEach((r) => {
		r.onclick = () => A.select('part', r.dataset.stepPart);
	});
	el.querySelectorAll('[data-rename-kind]').forEach((sp) => {
		sp.addEventListener('dblclick', (e) => {
			e.stopPropagation();
			startRenameNode(sp);
		});
	});
	if ($('lib-save')) {
		$('lib-save').onclick = () => {
			const sel = primarySel();
			A.saveToLibrary(sel?.kind === 'group' ? sel.id : null);
		};
	}
	el.querySelectorAll('[data-lib-ins]').forEach((b) => {
		b.onclick = (e) => {
			e.stopPropagation();
			A.insertFromLibrary(b.dataset.libIns);
		};
	});
}

/** Double-click a Hierarchy name to rename it in place; Enter accepts, Escape restores. */
function startRenameNode(span) {
	const kind = span.dataset.renameKind;
	const id = span.dataset.renameId;
	const input = document.createElement('input');
	input.className = 'rename-input';
	input.value = span.textContent;
	input.setAttribute('aria-label', 'Name');
	span.replaceWith(input);
	input.focus();
	input.select();
	let done = false;
	const finish = (ok) => {
		if (done) return;
		done = true;
		const v = input.value.trim();
		if (ok && v && v !== span.textContent) A.rename(kind, id, v);
		else render();
	};
	input.addEventListener('keydown', (e) => {
		e.stopPropagation();
		if (e.key === 'Enter') {
			e.preventDefault();
			finish(true);
		} else if (e.key === 'Escape') {
			e.preventDefault();
			finish(false);
		}
	});
	input.addEventListener('blur', () => finish(true));
}

function renderValues() {
	const o = obj();
	const el = $('tree');
	const html = [];
	const params = o.params || [];
	html.push(`<div class="tree-section"><span>Parameters (${params.length})</span><button type="button" class="value-action" data-new-param>New</button></div>
		<form class="parameter-create" aria-label="New parameter" hidden>
			<label>Name<input name="name" required autocomplete="off"></label>
			<label>Type<select name="kind"><option value="length">Length</option><option value="count">Count</option></select></label>
			<label>Value<input name="value" required placeholder="mm"></label>
			<div><button type="submit" class="value-action">Create</button><button type="button" class="value-action" data-cancel-param>Cancel</button></div>
		</form>`);
	for (const p of params) {
		const deps = o.bindings.filter((b) => b.expr.kind === 'integer' ? b.expr.param === p.id : b.expr.terms.some((t) => t.param === p.id)).length;
		html.push(`<div class="param">
			<input data-param-name="${p.id}" value="${esc(p.name)}" aria-label="Rename ${esc(p.name)}" title="${esc(p.name)}">
			<input data-param="${p.id}" value="${esc(parameterValue(p))}" aria-label="${esc(p.name)} value">
			<small title="${deps} dependencies">${deps} used</small>
		</div>`);
	}

	const bindings = o.bindings || [];
	if (bindings.length) {
		html.push(`<div class="tree-section"><span>Expressions (${bindings.length})</span></div>`);
		for (const b of bindings) {
			const { scope, id, port } = b.target;
			const repeat = scope === 'repeat' ? D.repeatOf(o, id) : null;
			const part = D.partOf(o, repeat?.partId || id);
			const targetName = `${part?.name || o.name}${repeat ? ' · Repeat' : ''} · ${D.portWords(port)}`;
			html.push(`<div class="dependency">
				<span>${esc(targetName)}<small>${esc(D.exprWords(o, b.expr))}</small></span>
				<button type="button" class="value-action" data-unb="${b.id}" aria-label="Unbind ${esc(targetName)}" title="Keep the evaluated value">Unbind</button>
			</div>`);
		}
	}

	const ms = S.measures || [];
	html.push(`<div class="tree-section"><span>Measurements (${ms.length})</span>${ms.length ? '<button type="button" id="clr-m" style="border:0;background:transparent;font-size:10px;color:#6d7b6e">Clear</button>' : ''}</div>`);
	if (!ms.length) {
		html.push(`<div class="empty">Press <b>M</b> and click two points on the Stage to measure live distances with ΔX / ΔY / ΔZ.</div>`);
	} else {
		for (const m of ms) {
			const d = M.v3.len(M.v3.sub(m.b, m.a));
			const label = D.fmtLen(d);
			html.push(`<div class="row">
				<span class="ticon" aria-hidden="true">${TREE_ICONS.measure}</span><span class="name">${esc(label)}</span>
				<small>ΔY ${D.fmtLen(Math.abs(m.b[1] - m.a[1]))}</small>
				<button type="button" data-copy-m="${esc(label)}" style="border:1px solid #c6d0c0;background:#fff;border-radius:4px;font-size:10px;padding:1.5px 7px">Copy</button>
			</div>`);
		}
	}

	el.innerHTML = html.join('');
	const form = el.querySelector('.parameter-create');
	el.querySelector('[data-new-param]').onclick = () => { form.hidden = false; form.elements.name.focus(); };
	form.querySelector('[data-cancel-param]').onclick = () => { form.hidden = true; };
	form.elements.kind.onchange = () => { form.elements.value.placeholder = form.elements.kind.value === 'count' ? '1–128' : 'mm'; };
	form.onsubmit = (event) => {
		event.preventDefault();
		const { name, value, kind } = form.elements;
		const v = kind.value === 'count' ? Number(value.value) : D.parseLen(value.value, 'mm');
		const result = D.addParam(o, name.value.trim(), v, kind.value);
		if (!result.ok) return toast(result.message, 'refused');
		A.acceptParameter(result);
	};
	el.querySelectorAll('[data-param-name]').forEach((inp) => {
		inp.onchange = () => A.acceptParameter(D.renameParam(o, inp.dataset.paramName, inp.value.trim()));
		inlineKeys(inp);
	});
	el.querySelectorAll('[data-param]').forEach((inp) => {
		inp.onchange = () => {
			const param = params.find((p) => p.id === inp.dataset.param);
			const v = param.kind === 'count' ? Number(inp.value.trim()) : D.parseLen(inp.value, 'mm');
			if (Number.isFinite(v)) A.setParam(param.id, v);
			else render();
		};
		inlineKeys(inp);
	});
	el.querySelectorAll('[data-unb]').forEach((b) => (b.onclick = () => A.unbind(b.dataset.unb)));
	if ($('clr-m')) $('clr-m').onclick = () => ((S.measures = []), render(), requestRender());
	el.querySelectorAll('[data-copy-m]').forEach((b) => {
		b.onclick = () => {
			navigator.clipboard?.writeText(b.dataset.copyM).catch(() => {});
			toast(`Copied ${b.dataset.copyM}`);
		};
	});
}

// ---------------------------------------------------------------------------
// Contextual Properties Panel

function renderProperties() {
	const el = $('properties');
	const ctx = $('props-context');
	const o = obj();

	if (S.workspace === 'world') {
		const w = S.doc.world.find((x) => x.id === S.worldSel);
		ctx.textContent = w ? (S.doc.objects[w.objectId]?.name || 'Placement') : 'Garden room';
		if (!w) {
			el.innerHTML = `<p class="note">Click an object in the World to inspect or open it in Object Studio.</p>`;
			return;
		}
		el.innerHTML = `<div class="prop-group">
			<h3>World placement</h3>
			<p class="note">Double-click or press Edit in Studio to modify this object.</p>
			<div class="chips">
				<button type="button" id="pw-edit">Edit in Studio</button>
				<button type="button" id="pw-dup">Duplicate (independent)</button>
				<button type="button" id="pw-link">Linked copy</button>
			</div>
		</div>`;
		$('pw-edit').onclick = () => openInStudio(w.id);
		$('pw-dup').onclick = () => A.worldDuplicate(w.id, false);
		$('pw-link').onclick = () => A.worldDuplicate(w.id, true);
		return;
	}

	if (!S.sel.items.length) {
		ctx.textContent = o.name;
		const b = D.objectBounds(o);
		const sz = M.v3.sub(b.max, b.min);
		el.innerHTML = `
			<div class="prop-group">
				<h3>Object</h3>
				<div class="field"><label for="obj-name">Name</label><input id="obj-name" value="${esc(o.name)}"><span></span></div>
				<div class="field"><label>Contents</label><span class="measured">${o.parts.length} parts · ${(o.groups || []).length} groups</span><span></span></div>
				${o.parts.length ? `<div class="field"><label>Overall</label><span class="measured">${D.fmtLen(sz[0])} × ${D.fmtLen(sz[2])} × ${D.fmtLen(sz[1])}</span><span></span></div>` : ''}
				${placementsNote()}
			</div>
		`;
		const objName = $('obj-name');
		objName.onchange = (e) => { if (e.target.value.trim()) { o.name = e.target.value.trim(); render(); } };
		inlineKeys(objName);
		return;
	}

	const precision = S.sel.sub && selectedElement();
	if (precision) {
		const { element, item } = precision;
		ctx.textContent = item.part?.name || item.drawing.name;
		const move = (element.keys || element.spatialKeys) && element.ref.kind !== 'face';
		const commands = [
			...(move ? [['move', 'Move', 'G']] : []),
			...(element.lip ? [['scale', 'Resize diameter', 'S']] : []),
			...(selectionTargetFor('push') ? [['push', 'Push/Pull', 'P']] : []),
		];
		el.innerHTML = `<div class="prop-group">
			<h3>${esc(element.label)}</h3>
			<div class="chips">
				${commands.map(([id, label, key]) => `<button type="button" data-element-action="${id}">${label} <kbd>${key}</kbd></button>`).join('')}
				<button type="button" data-select-owner>Select ${item.kind === 'part' ? 'body' : 'drawing'}</button>
			</div>
		</div>${S.driverChooser?.target.id === item.key ? driverChooser(S.driverChooser) : ''}`;
		wireDriverChooser(el);
		el.querySelectorAll('[data-element-action]').forEach((button) => {
			button.onclick = () => button.dataset.elementAction === 'push' ? setTool('push') : startModalTransform(button.dataset.elementAction);
		});
		el.querySelector('[data-select-owner]').onclick = () => A.select(item.kind, item.key);
		return;
	}

	// Multi-selection
	if (S.sel.items.length > 1) {
		ctx.textContent = `${S.sel.items.length} selected`;
		el.innerHTML = `
			<div class="prop-group">
				<h3>Selection (${S.sel.items.length} items)</h3>
				<div class="chips">
					<button type="button" id="mp-group">Group (⌘G)</button>
					<button type="button" id="mp-del">Delete</button>
				</div>
			</div>
			<div class="prop-group">
				<h3>Shared Finish</h3>
				<div class="finishes">${D.FINISHES.map((f) => `<button type="button" data-mfin="${f.id}" title="${f.name}" style="background:${rgb(f.color)}"></button>`).join('')}</div>
			</div>
		`;
		$('mp-group').onclick = () => A.groupSelection();
		$('mp-del').onclick = () => A.deleteSelection();
		el.querySelectorAll('[data-mfin]').forEach((b) => {
			b.onclick = () => {
				for (const item of S.sel.items) if (item.kind === 'part') A.setFinish(item.id, b.dataset.mfin);
			};
		});
		return;
	}

	const prim = primarySel();
	if (prim.kind === 'group') return renderGroupProperties(el, ctx, o, D.groupOf(o, prim.id));
	if (prim.kind === 'drawing') return renderDrawingProperties(el, ctx, o, D.drawingOf(o, prim.id));
	if (prim.kind === 'ref') return renderRefProperties(el, ctx, o, D.refOf(o, prim.id));
	if (prim.kind === 'part') return renderPartProperties(el, ctx, o, D.partOf(o, prim.id));
}

function sharedSpatialControlsHtml() {
	return `
		<div class="field"><label>Orient</label>
			<div class="chips">
				<button type="button" data-ori="Global" aria-pressed="${S.orientation === 'Global'}">Global</button>
				<button type="button" data-ori="Local" aria-pressed="${S.orientation === 'Local'}">Local</button>
			</div><span></span>
		</div>
		<div class="field"><label>Pivot</label>
			<div class="chips">
				<button type="button" data-piv="origin" aria-pressed="${S.pivotMode === 'origin'}">Origin</button>
				<button type="button" data-piv="center" aria-pressed="${S.pivotMode === 'center'}">Center</button>
				<button type="button" data-piv="active" aria-pressed="${S.pivotMode === 'active'}">Active</button>
			</div><span></span>
		</div>
		<div class="field"><label>Snap</label>
			<div class="chips">
				<button type="button" data-snap-tog aria-pressed="${S.snap}">${S.snap ? 'On (5 mm)' : 'Off'} · ⇧Tab</button>
			</div><span></span>
		</div>
	`;
}

function wireSharedSpatialControls(el) {
	el.querySelectorAll('[data-ori]').forEach((b) => (b.onclick = () => ((S.orientation = b.dataset.ori), render())));
	el.querySelectorAll('[data-piv]').forEach((b) => (b.onclick = () => ((S.pivotMode = b.dataset.piv), render())));
	const st = el.querySelector('[data-snap-tog]');
	if (st) st.onclick = () => ((S.snap = !S.snap), render());
}

function renderGroupProperties(el, ctx, o, g) {
	if (!g) return;
	ctx.textContent = g.name;
	const deg = (r) => Math.round((r * 180) / Math.PI);
	el.innerHTML = `
		<div class="prop-group">
			<h3>Group</h3>
			<div class="field"><label for="g-name">Name</label><input id="g-name" value="${esc(g.name)}"><span></span></div>
			<div class="chips" style="margin-top:6px">
				<button type="button" id="g-enter">Open group</button>
				<button type="button" id="g-ungroup">Ungroup (⇧⌘G)</button>
				<button type="button" id="g-lib">Save to My Objects</button>
			</div>
		</div>
		<div class="prop-group">
			<h3>Transform <small>G / R / S</small></h3>
			<div class="vec3-row">${['X', 'Y', 'Z'].map((a, i) => `<label class="ax-${a.toLowerCase()}">${a}<input data-gp="${i}" value="${Math.round(g.pos[i] * 1000)}"></label>`).join('')}</div>
			<div class="vec3-row">${['RX', 'RY', 'RZ'].map((a, i) => `<label class="ax-${['x', 'y', 'z'][i]}">${a}<input data-gr="${i}" value="${deg(g.rot[i])}"></label>`).join('')}</div>
			<div class="vec3-row">${['SX', 'SY', 'SZ'].map((a, i) => `<label class="ax-${['x', 'y', 'z'][i]}">${a}<input data-gs="${i}" value="${(g.scale?.[i] ?? 1).toFixed(2)}"></label>`).join('')}</div>
		</div>
	`;
	$('g-name').onchange = (e) => A.rename('group', g.id, e.target.value);
	inlineKeys($('g-name'));
	$('g-enter').onclick = () => A.enterGroup(g.id);
	$('g-ungroup').onclick = () => A.ungroupSelection();
	$('g-lib').onclick = () => A.saveToLibrary(g.id);
	wireTransformVec3(el, 'group', g, 'gp', 'gr', 'gs');
}

function renderDrawingProperties(el, ctx, o, d) {
	if (!d) return;
	ctx.textContent = d.name;
	const derived = d.offsetOf ? D.partOf(o, d.offsetOf.partId) : null;
	const kindWord = d.spatial ? 'Spatial curve' : d.offsetOf ? 'Inset region' : d.standing ? 'Standing' : d.host ? 'Region on a face' : 'Plan';
	el.innerHTML = `
		<div class="prop-group">
			<h3>Drawing <small>${kindWord}</small></h3>
			<div class="field"><label for="d-name">Name</label><input id="d-name" value="${esc(d.name)}"><span></span></div>
			<div class="chips" style="margin-top:6px">
				${!d.spatial ? '<button type="button" id="d-push">Push/Pull</button><button type="button" id="d-inset">Inset</button><button type="button" id="d-turn">Turn</button><button type="button" id="d-2d">Open 2D View</button>' : ''}
				<button type="button" id="d-del">Delete</button>
			</div>
			${d.offsetOf ? `<div class="field"><label for="d-offset">Offset</label><input id="d-offset" value="${esc(D.fmtLen(d.offsetOf.amount))}"><span></span></div>
				<p class="note">Derived from ${esc(derived?.name || 'its parent body')} · dragging the offset rebuilds this region; the parent keeps its own shape.</p>` : ''}
			${d.spatial ? '<p class="note">Spatial curve · construction geometry for future Sweep &amp; Loft. Editable via G / R / S.</p>' : ''}
		</div>
	`;
	if ($('d-offset')) {
		const off = $('d-offset');
		off.onchange = () => {
			const v = D.parseLen(off.value, 'mm');
			if (Number.isFinite(v)) A.applyInsetRegion(d.offsetOf.partId, v);
			else render();
		};
		inlineKeys(off);
	}
	$('d-name').onchange = (e) => A.rename('drawing', d.id, e.target.value);
	inlineKeys($('d-name'));
	if ($('d-push')) $('d-push').onclick = () => setTool('push');
	if ($('d-inset')) $('d-inset').onclick = () => setTool('inset');
	if ($('d-turn')) $('d-turn').onclick = () => A.turnDrawing(d.id);
	if ($('d-2d')) $('d-2d').onclick = () => setViewMode('split');
	$('d-del').onclick = () => A.deleteSelection();
}

function renderRefProperties(el, ctx, o, r) {
	if (!r) return;
	ctx.textContent = r.name;
	el.innerHTML = `
		<div class="prop-group">
			<h3>Reference ${r.kind === 'axis' ? 'Axis' : 'Plane'}</h3>
			<div class="field"><label for="r-name">Name</label><input id="r-name" value="${esc(r.name)}"><span></span></div>
			<div class="chips" style="margin-top:6px">
				<button type="button" id="r-draw">Draw on plane</button>
				<button type="button" id="r-del">Delete</button>
			</div>
		</div>
	`;
	$('r-name').onchange = (e) => A.rename('ref', r.id, e.target.value);
	inlineKeys($('r-name'));
	$('r-draw').onclick = () => setTool('draw');
	$('r-del').onclick = () => A.deleteSelection();
}

// ---------------------------------------------------------------------------
// Part Properties (Editable Width/Depth/Height, Inline Lineage, Multi-Driver Chooser,
// Truthful Held Attempt inputs, Universal Shell/Bevel/Inset, Transform + Scale)

function renderPartProperties(el, ctx, o, part) {
	if (!part) return;
	const effObj = D.effectiveObject(o);
	const eff = D.partOf(effObj, part.id) || part;
	const drw = D.partDrawing(effObj, eff);
	const gen = D.genOp(eff);
	const insetRegion = gen?.kind === 'extrude' ? A.insetRegionOf(part.id) : null;
	const shell = D.findOp(eff, 'shell');
	const bevel = D.findOp(eff, 'bevel');
	const steps = D.constructionSteps(effObj, eff);
	const rep = (o.repeats || []).find((r) => r.partId === part.id);
	const heldEntries = Object.entries(S.held).filter(([, h]) => h.partId === part.id);
	const heldList = heldEntries.map(([key, h]) => ({ key, ...h }));

	ctx.textContent = part.name;

	const valField = (idAttr, label, port, currentVal, opts = {}) => {
		const tie = D.bindingFor(o, 'part', part.id, port);
		const isHeld = opts.heldAttempt !== undefined && Math.abs(opts.heldAttempt - currentVal) > 1e-6;
		const displayVal = isHeld ? opts.heldAttempt : currentVal;
		const exprLine = tie ? `<div class="expr-sub">${esc(D.exprWords(o, tie.expr))}</div>` : '';
		const heldLine = isHeld ? `<div class="held-sub">Held attempt · kept ${D.fmtLen(currentVal)}</div>` : '';
		const cue = opts.resizeCue ? '<span class="ext-cue" title="Feature-preserving Resize">↔</span>' : '';
		return `
			<div class="field">
				<label for="${idAttr}">${esc(label)}${cue}</label>
				<input id="${idAttr}" data-port="${port}" data-label="${esc(label)}" class="${isHeld ? 'held-input' : ''}" value="${esc(D.fmtLen(displayVal))}" autocomplete="off">
				${expressionButton(label, tie)}
				${exprLine}${heldLine}
			</div>
		`;
	};

	const driverHtml = S.driverChooser?.target.id === part.id ? driverChooser(S.driverChooser) : '';

	const lineageHtml = `<div class="lineage" aria-label="Construction steps">` + steps.map((st, idx) =>
		`${idx > 0 ? '<span class="arr">→</span>' : ''}<span class="pill" data-lin="${st.id}">${esc(st.label)}${st.removable ? `<button type="button" class="rm" data-rm-op="${st.id}" title="Remove ${esc(st.label)}">×</button>` : ''}</span>`,
	).join('') + `</div>`;

	const deg = (r) => Math.round((r * 180) / Math.PI);

	// Check held attempts for shell/bevel
	const heldShell = heldList.find((h) => h.part && D.findOp(h.part, 'shell'));
	const heldBevel = heldList.find((h) => h.part && D.findOp(h.part, 'bevel'));

	el.innerHTML = `
		<div class="prop-group">
			<h3>Part <small>${gen?.kind === 'revolve' ? 'Turned' : 'Extruded'}</small></h3>
			<div class="field"><label for="p-name">Name</label><input id="p-name" value="${esc(part.name)}"><span></span></div>
			${lineageHtml}
			${driverHtml}
		</div>

		<div class="prop-group">
			<h3>Drawing</h3>
			<button type="button" class="thumb" id="open-2d">
				<canvas id="thumb-canvas" width="136" height="100"></canvas>
				<span><b>${esc(drw?.name || 'Drawing')}</b>Edit anchors &amp; curves in 2D (V)</span>
			</button>
			${drw && !drw.standalone ? `<div class="chips" style="margin-top:5px"><button type="button" id="btn-promote">Share drawing</button></div>` : ''}
		</div>

		<div class="prop-group">
			<h3>Dimensions <small>Resize ↔ (not Scale)</small></h3>
			${gen?.kind === 'extrude' ? `
				${valField('fwidth', 'Width', 'width', D.portValue(effObj, eff, 'width'), { resizeCue: true })}
				${valField('fdepth', 'Depth', 'depth', D.portValue(effObj, eff, 'depth'), { resizeCue: true })}
				${valField('fheight', 'Height', 'height', D.portValue(effObj, eff, 'height'), { resizeCue: true })}
			` : `
				${valField('fwidth', 'Diameter', 'diameter', D.portValue(effObj, eff, 'diameter'), { resizeCue: true })}
				${valField('fheight', 'Height', 'height', D.portValue(effObj, eff, 'height'), { resizeCue: true })}
			`}
		</div>

		<div class="prop-group">
			<h3>Refinements <small>Ordered ops</small></h3>
			${gen?.kind === 'extrude' ? (insetRegion ? `
				<div class="field"><label for="finset">Inset offset</label><input id="finset" value="${esc(D.fmtLen(insetRegion.offsetOf.amount))}"><span></span></div>
				<div class="chips" style="margin:2px 0 6px"><button type="button" id="pick-inset">Select region</button></div>
			` : `<div class="chips" style="margin-bottom:6px"><button type="button" id="add-inset">Inset…</button></div>`) : ''}

			${shell ? `
				${valField('fwall', 'Shell wall', 'wall', shell.wall, { heldAttempt: heldShell ? D.findOp(heldShell.part, 'shell')?.wall : undefined })}
				${valField('ffloor', 'Shell floor', 'floor', shell.floor, { heldAttempt: heldShell ? D.findOp(heldShell.part, 'shell')?.floor : undefined })}
				<div class="chips" style="margin:4px 0 6px">
					${gen?.kind === 'extrude' ? `<button type="button" id="sh-otop" aria-pressed="${shellOpening(shell) === 'top'}">Open top</button>
					<button type="button" id="sh-obot" aria-pressed="${shellOpening(shell) === 'bottom'}">Open bottom</button>` : ''}
					<button type="button" data-rm-op="${shell.id}">Remove Shell</button>
				</div>
			` : `<div class="chips" style="margin-bottom:6px"><button type="button" id="add-shell">+ Shell (hollow)</button></div>`}

			${bevel ? `
				<div class="chips" style="margin-bottom:4px">
					<button type="button" id="bv-round" aria-pressed="${bevel.style !== 'chamfer'}">Round</button>
					<button type="button" id="bv-chamfer" aria-pressed="${bevel.style === 'chamfer'}">Chamfer</button>
					<button type="button" data-rm-op="${bevel.id}">Remove Bevel</button>
				</div>
				${valField('fbevel', 'Top edge', 'bevelTop', D.portValue(effObj, eff, 'bevelTop'), { heldAttempt: heldBevel ? D.findOp(heldBevel.part, 'bevel')?.top : undefined })}
				${gen?.kind === 'extrude' ? valField('fbevelb', 'Bottom edge', 'bevelBottom', bevel.bottom || 0, { heldAttempt: heldBevel ? D.findOp(heldBevel.part, 'bevel')?.bottom : undefined }) : ''}
			` : `<div class="chips"><button type="button" id="add-bevel">+ Bevel / Edges</button></div>`}
		</div>

		<div class="prop-group">
			<h3>Transform <small>G / R / S</small></h3>
			<div class="vec3-row">${['X', 'Y', 'Z'].map((a, i) => `<label class="ax-${a.toLowerCase()}">${a}<input data-pp="${i}" value="${Math.round((part.pos?.[i] || 0) * 1000)}"></label>`).join('')}</div>
			<div class="vec3-row">${['RX', 'RY', 'RZ'].map((a, i) => `<label class="ax-${['x', 'y', 'z'][i]}">${a}<input data-pr="${i}" value="${deg(part.rot?.[i] || 0)}"></label>`).join('')}</div>
			<div class="vec3-row">${['SX', 'SY', 'SZ'].map((a, i) => `<label class="ax-${['x', 'y', 'z'][i]}">${a}<input data-ps="${i}" value="${(part.scale?.[i] ?? 1).toFixed(2)}"></label>`).join('')}</div>
		</div>

		<div class="prop-group">
			<h3>Copies &amp; Repeat</h3>
			<div class="chips">
				<button type="button" id="p-dup">Duplicate</button>
				<button type="button" id="p-link">Linked copy</button>
				${part.link ? '<button type="button" id="p-indep">Make independent</button>' : ''}
				${!rep ? '<button type="button" id="p-rep">Repeat…</button>' : `<button type="button" id="p-rep-open">Edit Repeat (×${D.effectiveRepeat(o, rep).count})</button><button type="button" id="p-rep-rm">Remove Repeat</button>`}
			</div>
		</div>

		<div class="prop-group">
			<h3>Finish</h3>
			<div class="finishes">${D.FINISHES.map((f) => `<button type="button" data-fin="${f.id}" title="${f.name}" aria-pressed="${part.finish === f.id}" style="background:${rgb(f.color)}"></button>`).join('')}</div>
		</div>
	`;

	// Wire Part inputs
	$('p-name').onchange = (e) => A.rename('part', part.id, e.target.value);
	inlineKeys($('p-name'));
	$('open-2d').onclick = () => setViewMode(S.view.mode === '3d' ? 'split' : '3d');
	if ($('btn-promote')) $('btn-promote').onclick = () => A.promoteDrawing(part.id);

	// Draw 2D thumbnail
	drawThumbnail($('thumb-canvas'), drw);

	// Wire removable ops (both in lineage pills and refinements)
	el.querySelectorAll('[data-rm-op]').forEach((b) => {
		b.onclick = (e) => {
			e.stopPropagation();
			A.removeOp(part.id, b.dataset.rmOp);
		};
	});

	wireDriverChooser(el);
	el.querySelectorAll('input[data-port]').forEach((inp) => {
		wireExpression(inp, o, { scope: 'part', id: part.id, port: inp.dataset.port }, inp.dataset.label, render);
		inlineKeys(inp);
	});

	// Inset belongs to Draw: it starts its adjustment at once for the selected body.
	if ($('add-inset')) $('add-inset').onclick = () => setTool('inset');
	if ($('finset')) {
		$('finset').onchange = (e) => {
			const v = D.parseLen(e.target.value, 'mm');
			if (Number.isFinite(v)) A.applyInsetRegion(part.id, v);
			else render();
		};
		inlineKeys($('finset'));
	}
	if ($('pick-inset')) $('pick-inset').onclick = () => insetRegion && A.select('drawing', insetRegion.id);

	if ($('add-shell')) $('add-shell').onclick = () => A.applyShell(part.id, { wall: 0.008, floor: 0.012, openFaces: ['top'] });
	if ($('sh-otop')) $('sh-otop').onclick = () => A.applyShell(part.id, { openFaces: ['top'] });
	if ($('sh-obot')) $('sh-obot').onclick = () => A.applyShell(part.id, { openFaces: ['bottom'] });

	if ($('add-bevel')) $('add-bevel').onclick = () => {
		const h = D.portValue(effObj, eff, 'height') || 0.04;
		const safeR = Math.max(0.001, Math.min(0.006, shell ? shell.wall * 0.35 : 0.006, h * 0.25));
		A.applyBevel(part.id, { top: +safeR.toFixed(4), style: 'round' });
	};
	if ($('bv-round')) $('bv-round').onclick = () => A.applyBevel(part.id, { style: 'round' });
	if ($('bv-chamfer')) $('bv-chamfer').onclick = () => A.applyBevel(part.id, { style: 'chamfer' });

	// Transform
	wireTransformVec3(el, 'part', part, 'pp', 'pr', 'ps');

	// Copies & Repeat
	$('p-dup').onclick = () => A.duplicate(part.id);
	$('p-link').onclick = () => A.linkedCopy(part.id);
	if ($('p-indep')) $('p-indep').onclick = () => A.makeIndependent(part.id);
	if ($('p-rep')) $('p-rep').onclick = () => A.repeatStart(part.id, 'x', Math.max(0.08, D.portValue(effObj, eff, 'width') + 0.04), 3);
	if ($('p-rep-open')) $('p-rep-open').onclick = () => ((S.repeatHud = { repeatId: rep.id, partId: part.id, token: 'edit' }), render());
	if ($('p-rep-rm')) $('p-rep-rm').onclick = () => A.removeRepeat(rep.id);

	// Finishes
	el.querySelectorAll('[data-fin]').forEach((b) => (b.onclick = () => A.setFinish(part.id, b.dataset.fin)));
}

function wireTransformVec3(el, kind, ent, pAttr, rAttr, sAttr) {
	const applyVec = (field, idx, val) => {
		const next = [...(ent[field] || (field === 'scale' ? [1, 1, 1] : [0, 0, 0]))];
		next[idx] = val;
		A.commitTransforms([{ kind, id: ent.id, patch: { [field]: next } }], `Edit ${field}`);
	};
	el.querySelectorAll(`[data-${pAttr}]`).forEach((inp) => {
		inp.onchange = () => {
			const v = D.parseLen(inp.value, 'mm');
			if (Number.isFinite(v)) applyVec('pos', +inp.dataset[pAttr], v);
		};
		inlineKeys(inp);
	});
	el.querySelectorAll(`[data-${rAttr}]`).forEach((inp) => {
		inp.onchange = () => {
			const v = parseFloat(inp.value);
			if (Number.isFinite(v)) applyVec('rot', +inp.dataset[rAttr], (v * Math.PI) / 180);
		};
		inlineKeys(inp);
	});
	el.querySelectorAll(`[data-${sAttr}]`).forEach((inp) => {
		inp.onchange = () => {
			const v = parseFloat(inp.value);
			if (Number.isFinite(v) && Math.abs(v) > 1e-4) applyVec('scale', +inp.dataset[sAttr], v);
		};
		inlineKeys(inp);
	});
}

function drawThumbnail(canvas, drw) {
	if (!canvas || !drw || !drw.loops?.length) return;
	const ctx = canvas.getContext('2d');
	const w = canvas.width, h = canvas.height;
	ctx.clearRect(0, 0, w, h);
	const b = D.drawingBoundsOf(drw);
	const spanU = Math.max(0.02, b.u1 - b.u0);
	const spanV = Math.max(0.02, b.v1 - b.v0);
	const sc = Math.min((w - 20) / spanU, (h - 20) / spanV);
	const cu = (b.u0 + b.u1) / 2, cv = (b.v0 + b.v1) / 2;
	const toP = (u, v) => [w / 2 + (u - cu) * sc, h / 2 - (v - cv) * sc];
	ctx.strokeStyle = '#2d4d38';
	ctx.lineWidth = 2;
	ctx.fillStyle = 'rgba(45,77,56,0.12)';
	for (const lp of drw.loops) {
		if (!lp.anchors.length) continue;
		ctx.beginPath();
		lp.anchors.forEach((a, i) => {
			const [x, y] = toP(a.u, a.v);
			if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
		});
		if (lp.kind !== 'meridian') { ctx.closePath(); ctx.fill(); }
		ctx.stroke();
	}
}

// ---------------------------------------------------------------------------
// Bottom status bar (contextual hints + honest keymap cues)

function status() {
	const el = $('status');
	const hints = {
		select: 'Click to select · Drag empty Stage for marquee · Right-drag orbit · Shift+Right-drag pan · G Move · R Rotate · S Scale',
		move: 'Move · drag handles or press G, then X / Y / Z or Shift+X/Y/Z, type mm, Enter to accept',
		rotate: 'Rotate · drag rings or press R, then X / Y / Z, type degrees, Enter to accept',
		scale: 'Scale (distinct from Resize ↔) · drag squares or press S, then X / Y / Z or Shift+X/Y/Z',
		draw: 'Draw · hover a face or the mat to place the plane · Shift+X/Y/Z locks it · X/Y/Z constrains, or lifts into space · Enter finishes',
		push: 'Push/Pull · drag any region or top face directly · type an exact distance',
		inset: 'Inset · drag to set the offset, drag back to reduce it · click to accept the region · Esc cancels',
		turn: 'Turn · click mat or axis for centre line, plot silhouette (bottom-up or top-down), Enter to finish',
		bevel: 'Bevel / Edges · drag a top or bottom rim to round or chamfer it · click to accept · Esc cancels',
		shell: 'Shell · drag in from the opening face to set the wall · click to accept · Esc cancels',
		measure: 'Measure · click start point, move for live ΔX / ΔY / ΔZ feedback, click to pin',
		orbit: 'Orbit · drag anywhere to orbit camera',
		pan: 'Pan · drag anywhere to pan camera',
	};
	const selCount = S.sel.items.length;
	if (S.tool === 'select' && ['anchor', 'edge', 'face'].includes(S.selFilter)) {
		hints.select = 'Click to select an element · Properties shows available operations · Right-drag to orbit';
	}
	el.innerHTML = `
		<b>${esc(S.tool.toUpperCase())}</b>
		<span>${esc(hints[S.tool] || '')}</span>
		<span class="grow"></span>
		<span>${S.orientation} · ${S.snap ? 'Snap On' : 'Snap Off'} (⇧Tab)${selCount ? ` · ${selCount} sel` : ''} · Hold <b>C</b> Peek</span>
	`;
}

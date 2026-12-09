// Object Studio specimen · command surfaces: menus, tool rail, context bar,
// Parts / Recipe / Values, Properties, held chips, Repeat HUD, status.

import * as D from './model.js';
import * as M from './math.js';
import * as A from './actions.js';
import { S, obj, hooks, undo, redo, save, isDirty, project, frameBox, tweenCam, toast, emit, discardHeld, heldOn } from './state.js';
import { V, requestRender, currentItems } from './stage.js';
import { TOOLS, setTool, setShape, openInStudio, finishTurn } from './tools.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const rgb = (c) => `rgb(${c.map((x) => Math.round(Math.min(1, x) * 255)).join(',')})`;

let tab = 'parts';

const ICONS = {
	select: '<path d="M6 4l11 7-5 1.5L9.5 18z"/>',
	draw: '<path d="M4 20l3.5-1 11-11-2.5-2.5-11 11z"/><path d="M14 6.5l2.5 2.5"/>',
	push: '<rect x="5" y="12" width="14" height="7" rx="1"/><path d="M12 10V3M9 6l3-3 3 3"/>',
	turn: '<path d="M12 3v18" stroke-dasharray="3 2"/><path d="M12 5c4 0 5 3 3 6s-1 7 2 8"/><ellipse cx="12" cy="19" rx="6" ry="1.6"/>',
	edges: '<path d="M4 19V9a5 5 0 015-5h10"/><path d="M4 19h15V4" stroke-dasharray="2 2"/>',
	measure: '<path d="M3 16l13-13 5 5-13 13z"/><path d="M7 12l2 2M10 9l2 2M13 6l2 2"/>',
};

export function initUI() {
	hooks.panels = render;
	hooks.setViewMode = setViewMode;
	hooks.frame = frameAll;
	hooks.save = save;
	hooks.hudType = hudType;
	$('ws-world').onclick = () => setWorkspace('world');
	$('ws-studio').onclick = () => setWorkspace('studio');
	$('save-button').onclick = save;
	for (const t of ['parts', 'recipe', 'values']) $(`tab-${t}`).onclick = () => ((tab = t), render());
	initDivider();
	document.addEventListener('click', (e) => {
		for (const d of document.querySelectorAll('details[open]')) if (!d.contains(e.target)) d.open = false;
	});
	window.addEventListener('resize', () => render());
	render();
}

export function setWorkspace(ws) {
	if (S.workspace === ws) return;
	setTool('select', { force: true });
	S.workspace = ws;
	S.sel = null;
	if (ws === 'world') {
		S.view.mode = '3d';
		tweenCam({ yaw: 0.7, pitch: 0.55, dist: 5.2, target: [0, 0.3, 0] });
	} else frameAll();
	emit(`workspace-${ws}`);
	render();
	requestRender();
}

export function setViewMode(mode) {
	S.view.mode = mode;
	if (mode !== '3d' && !S.sel) {
		const p = obj().parts[0];
		if (p && !S.draft) A.select(p.id);
	}
	emit(`view-${mode}`);
	render();
	requestRender();
}

export function frameAll() {
	if (S.workspace === 'world') return tweenCam({ yaw: 0.7, pitch: 0.55, dist: 5.2, target: [0, 0.3, 0] });
	const b = D.objectBounds(obj());
	frameBox(b.min, b.max);
}

function initDivider() {
	const div = $('divider');
	let drag = false;
	div.addEventListener('pointerdown', (e) => {
		drag = true;
		div.setPointerCapture(e.pointerId);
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

/** How many World placements share this definition (T1: linked placements share it). */
function placementsNote() {
	const n = (S.doc.world || []).filter((w) => w.objectId === S.objectId).length;
	if (n < 2) return n ? '<p class="note">Placed once in the World.</p>' : '';
	return `<p class="note" style="color:var(--relate)">Shared by ${n} placements in the World · every change here appears in all of them. Duplicate in the World for an independent object.</p>`;
}

/** Inline form in Properties, in place of a browser prompt: Enter applies, Esc cancels. */
function inlineForm(anchor, fields, apply) {
	const row = anchor.closest('.field') || anchor.parentElement;
	const box = document.createElement('div');
	box.className = 'inline-form';
	box.innerHTML = fields.map((f) => `<label>${esc(f.label)}<input data-k="${f.key}" value="${esc(f.value)}"${f.wide ? ' class="wide"' : ''}></label>`).join('') + '<div class="row"><button type="button" class="primary" data-ok>Apply</button><button type="button" data-no>Cancel</button></div>';
	row.after(box);
	anchor.disabled = true;
	const inputs = [...box.querySelectorAll('input')];
	const done = (ok) => {
		const v = Object.fromEntries(inputs.map((i) => [i.dataset.k, i.value]));
		box.remove();
		anchor.disabled = false;
		if (ok) apply(v);
		render();
	};
	box.querySelector('[data-ok]').onclick = () => done(true);
	box.querySelector('[data-no]').onclick = () => done(false);
	inputs.forEach((i) => (i.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); }));
	inputs[0].focus();
	inputs[0].select();
}

export function render() {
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
	sheetBar();
	ctxBar();
	lastChips();
	heldChips();
	hud();
	nav();
	viewModes();
	inspector();
	status();
	requestRender();
	hooks.dview();
}

function menus() {
	const o = obj();
	const sel = S.sel && D.partOf(o, S.sel.partId);
	const item = (label, run, opts = {}) => ({ label, run, ...opts });
	const groups = {
		Object: [
			item('New object', () => {
				A.newObject();
				toast('A new, empty object.');
			}),
			item('Rename object…', () => {
				const n = prompt('Object name', o.name);
				if (n) {
					o.name = n;
					render();
				}
			}),
			'-',
			item('Place in World', () => {
				A.placeInWorld(S.objectId, [Math.random() * 1.2 - 0.6, 0, Math.random() * 1.2 - 0.6], 0);
				toast('Placed in the World. Switch to World to see it.');
			}),
			item('Save', save, { kbd: '⌘S' }),
		],
		Edit: [
			item('Undo', undo, { kbd: '⌘Z' }),
			item('Redo', redo, { kbd: '⇧⌘Z' }),
			'-',
			item('Duplicate', () => sel && A.duplicate(sel.id), { kbd: '⌘D', disabled: !sel }),
			item('Linked copy', () => sel && A.linkedCopy(sel.id), { disabled: !sel }),
			item('Repeat…', () => sel && startRepeat(sel.id), { disabled: !sel }),
			item('Make independent', () => sel && A.makeIndependent(sel.id), { disabled: !sel?.link }),
			'-',
			item('Delete', () => sel && A.removePart(sel.id), { kbd: '⌫', disabled: !sel }),
		],
		View: [
			{ group: 'Overlays' },
			item('Dimensions', () => toggleOverlay('dims'), { check: S.overlays.dims }),
			item('Relationships', () => toggleOverlay('relations'), { check: S.overlays.relations }),
			item('Construction', () => toggleOverlay('construction'), { check: S.overlays.construction, kbd: 'hold C' }),
			item('Grid', () => toggleOverlay('grid'), { check: S.overlays.grid }),
			{ group: 'Drawing View' },
			item('3D only', () => setViewMode('3d'), { check: S.view.mode === '3d' }),
			item('Split', () => setViewMode('split'), { check: S.view.mode === 'split', kbd: 'G' }),
			item('Drawing with 3D inset', () => setViewMode('max'), { check: S.view.mode === 'max', kbd: '⇧G' }),
			{ group: 'Stage' },
			item('Workshop light', () => ((S.light = 'workshop'), render()), { check: S.light === 'workshop' }),
			item('Daylight', () => ((S.light = 'world'), render()), { check: S.light === 'world' }),
			item('Drafting mat', () => ((S.context = S.context === 'mat' ? 'none' : 'mat'), render()), { check: S.context === 'mat' }),
			item('Frame object', frameAll, { kbd: 'F' }),
		],
		Learn: [
			...LESSON_ITEMS().map((l) => item(l.title, () => hooks.openLesson?.(l.id))),
			'-',
			item('Verify (acceptance checks)', () => (location.search = '?verify')),
			item('Studies of future construction', () => (location.href = './studies.html')),
		],
	};
	const nav = $('menus');
	const open = [...nav.querySelectorAll('details[open]')].map((d) => d.dataset.menu);
	nav.innerHTML = '';
	for (const [name, items] of Object.entries(groups)) {
		const d = document.createElement('details');
		d.dataset.menu = name;
		d.open = open.includes(name);
		d.innerHTML = `<summary>${name}</summary>`;
		const m = document.createElement('div');
		m.className = 'menu';
		for (const it of items) {
			if (it === '-') {
				m.insertAdjacentHTML('beforeend', '<div class="sep"></div>');
				continue;
			}
			if (it.group) {
				m.insertAdjacentHTML('beforeend', `<div class="group">${it.group}</div>`);
				continue;
			}
			const b = document.createElement('button');
			b.type = 'button';
			b.disabled = !!it.disabled;
			b.innerHTML = `${it.check !== undefined ? `<span class="check">${it.check ? '✓' : ''}</span>` : ''}<span>${esc(it.label)}</span>${it.kbd ? `<kbd>${it.kbd}</kbd>` : ''}`;
			b.onclick = () => {
				d.open = false;
				it.run();
			};
			m.append(b);
		}
		d.append(m);
		nav.append(d);
	}
}

export const LESSON_ITEMS = () => hooks.lessons?.() || [];

export function toggleOverlay(k) {
	S.overlays[k] = !S.overlays[k];
	emit(`overlay-${k}`);
	render();
}

function rail() {
	const el = $('rail');
	el.innerHTML = '';
	const world = S.workspace === 'world';
	for (const t of TOOLS) {
		if (world && t.id !== 'select' && t.id !== 'measure') continue;
		const b = document.createElement('button');
		b.type = 'button';
		b.className = `tool${S.tool === t.id ? ' active' : ''}`;
		b.id = `tool-${t.id}`;
		b.title = `${t.name} (${t.key})`;
		b.setAttribute('aria-label', t.name);
		b.setAttribute('aria-pressed', S.tool === t.id);
		b.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[t.id]}</svg><kbd>${t.key}</kbd>`;
		b.onclick = () => setTool(t.id);
		const wrap = document.createElement('div');
		wrap.style.position = 'relative';
		wrap.append(b);
		if (t.id === 'draw' && S.tool === 'draw') {
			const f = document.createElement('div');
			f.className = 'flyout';
			f.setAttribute('role', 'group');
			f.setAttribute('aria-label', 'Shape');
			for (const [id, name, k] of [['rect', 'Rectangle', 'R'], ['circle', 'Circle', 'O'], ['outline', 'Line / Outline', 'L']]) {
				const s = document.createElement('button');
				s.type = 'button';
				s.id = `shape-${id}`;
				s.setAttribute('aria-pressed', S.drawShape === id);
				s.innerHTML = `${name} <kbd>${k}</kbd>`;
				s.onclick = () => setShape(id);
				f.append(s);
			}
			wrap.append(f);
		}
		el.append(wrap);
		if (t.id === 'select' || t.id === 'turn') el.insertAdjacentHTML('beforeend', '<div class="rule"></div>');
	}
}

function scope() {
	const o = obj();
	const el = $('scope-path');
	el.innerHTML = '';
	const add = (label, current, run) => {
		const b = document.createElement('button');
		b.type = 'button';
		b.textContent = label;
		if (current) b.setAttribute('aria-current', 'true');
		if (run) b.onclick = run;
		el.append(b);
	};
	add(S.doc.project, S.workspace === 'world', () => setWorkspace('world'));
	if (S.workspace === 'studio') {
		el.insertAdjacentHTML('beforeend', '<span class="sep">›</span>');
		add(o.name, !S.sel, () => A.select(null));
		const p = S.sel && D.partOf(o, S.sel.partId);
		if (p) {
			el.insertAdjacentHTML('beforeend', '<span class="sep">›</span>');
			add(p.name, true);
		}
	}
}

function saveState() {
	const el = $('save-state');
	const n = Object.keys(S.held).length;
	el.className = `save-state${isDirty() ? ' dirty' : ''}`;
	el.innerHTML = `${isDirty() ? 'Unsaved changes' : 'Saved'}${n ? `<span class="held-note">· ${n} held</span>` : ''}`;
}

function stageHead() {
	const o = obj();
	const el = $('stage-head');
	if (S.workspace === 'world') {
		el.innerHTML = `<small>World</small><strong>${esc(S.doc.project)}</strong>`;
		return;
	}
	el.innerHTML = `<small>Studio</small><strong>${esc(o.name)}</strong>`;
}

function sheetBar() {
	const el = $('sheet-bar');
	const d = S.draft;
	if (!d || S.workspace === 'world') {
		el.hidden = true;
		return;
	}
	el.hidden = false;
	if (d.kind === 'turn') {
		el.innerHTML = d.axis
			? `<b>Turn</b><small>silhouette · ${d.pts.length} point${d.pts.length === 1 ? '' : 's'}</small><small>click = corner · drag = curve · the centre line snaps</small><button type="button" id="turn-finish" ${d.pts.length < 2 ? 'disabled' : ''}>Finish ↵</button><button type="button" id="sheet-done">Cancel</button>`
			: `<b>Turn</b><small>Place the centre line on the mat · it snaps to the origin and part centres</small><button type="button" id="sheet-done">Cancel</button>`;
		$('sheet-done').onclick = () => setTool('select');
		if ($('turn-finish')) $('turn-finish').onclick = () => finishTurn();
		return;
	}
	if (!d.sheet) {
		el.innerHTML = `<b>Draw</b><small>Click on the mat or a flat face · the sheet locks there for this drawing session</small><button type="button" id="sheet-done">Done</button>`;
		$('sheet-done').onclick = () => setTool('select');
		return;
	}
	el.innerHTML = `<b>Sheet</b><small>on ${esc(d.sheet.where)}</small><span class="sw" style="background:#d86157"></span><small>across</small><span class="sw" style="background:#769fe2"></span><small>along</small>
		<button type="button" id="sheet-origin" aria-pressed="${!!d.reZero}">Move origin</button>
		<label>Offset <input id="sheet-offset" value="${Math.round((d.offset || 0) * 1000)}" aria-label="Sheet offset in millimetres"> mm</label>
		<button type="button" id="sheet-new">New sheet</button><button type="button" id="sheet-done">Done</button>`;
	$('sheet-origin').onclick = () => {
		d.reZero = !d.reZero;
		toast(d.reZero ? 'Click where the origin should be · existing drawings stay where they are.' : 'Origin unchanged.');
		render();
	};
	$('sheet-offset').onchange = (e) => {
		const v = D.parseLen(e.target.value, 'mm');
		if (v !== null) d.offset = v;
		toast('New strokes go on the offset sheet · drawn shapes keep their own sheets.');
		requestRender();
	};
	$('sheet-new').onclick = () => {
		d.sheet = null;
		d.origin = null;
		d.offset = 0;
		render();
	};
	$('sheet-done').onclick = () => setTool('select');
}

// ---------------------------------------------------------------------------
// Context bar · a small set of next acts near the selection.

function selItem() {
	if (!S.sel) return null;
	return currentItems().find((i) => i.key === S.sel.partId);
}

function ctxBar() {
	const el = $('ctx');
	if (S.workspace === 'world') return worldCtx(el);
	const it = selItem();
	if (!it || S.draft || S.drag || S.repeatHud || S.tool !== 'select' || !V) {
		el.hidden = true;
		return;
	}
	const o = obj();
	const part = D.partOf(o, it.partId);
	const b = D.itemBounds(it);
	if (!b) {
		el.hidden = true;
		return;
	}
	const p = project(V, [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2]);
	if (!p) {
		el.hidden = true;
		return;
	}
	el.hidden = false;
	el.style.left = `${M.clamp(p[0], 160, V.w - 160)}px`;
	el.style.top = `${M.clamp(p[1] - 64, 46, V.h - 120)}px`;
	const f = D.finishById(part.finish);
	if (S.chooser && S.chooser.partId === part.id) {
		el.innerHTML = `<span style="color:#d9c8f2;padding:0 6px;font-size:11px">Scaling changes named values · drive</span>${S.chooser.ports.map((pt) => `<button type="button" data-port="${pt}">${D.portWords(pt)}</button>`).join('')}<button type="button" data-port="">Cancel</button>`;
		el.querySelectorAll('[data-port]').forEach((bt) => {
			bt.onclick = () => {
				S.driveChoice = bt.dataset.port ? { partId: part.id, port: bt.dataset.port } : null;
				S.chooser = null;
				if (S.driveChoice) toast(`Shift-drag again: the scale will drive ${D.portWords(bt.dataset.port)}.`);
				emit('driver-chosen');
				render();
			};
		});
		return;
	}
	el.innerHTML = `
		<button type="button" id="ctx-drawing">Drawing</button>
		${part.op.kind !== 'turn' ? '<button type="button" id="ctx-push">Push/Pull</button>' : ''}
		<span class="sep"></span>
		<details class="ctxmenu"><summary style="list-style:none"><button type="button" tabindex="-1" style="pointer-events:none">Copy ▾</button></summary><div class="menu">
			<button type="button" id="ctx-dup">Duplicate <kbd>⌘D</kbd></button>
			<button type="button" id="ctx-dup-alt">… or Alt-drag the part</button>
			<button type="button" id="ctx-link">Linked copy · shares its drawing and finish</button>
			${part.link ? '<button type="button" id="ctx-indep">Make independent</button>' : ''}
		</div></details>
		<button type="button" id="ctx-repeat">Repeat</button>
		<span class="sep"></span>
		<details class="ctxmenu"><summary style="list-style:none"><button type="button" tabindex="-1" style="pointer-events:none"><span class="sw" style="background:${rgb(f.color)}"></span>${esc(f.name)}</button></summary><div class="menu">${D.FINISHES.map((x) => `<button type="button" data-finish="${x.id}"><span class="sw" style="display:inline-block;width:12px;height:12px;border-radius:50%;background:${rgb(x.color)}"></span>${x.name}</button>`).join('')}</div></details>
		<button type="button" id="ctx-del" title="Delete" aria-label="Delete part">✕</button>`;
	el.style.maxWidth = `${Math.max(160, V.w - 16)}px`;
	const half = el.offsetWidth / 2 + 8;
	el.style.left = `${M.clamp(p[0], half, Math.max(half, V.w - half))}px`;
	$('ctx-drawing').onclick = () => {
		S.inPlace = null;
		setViewMode(S.viewport.w > 900 ? 'split' : 'max');
	};
	if ($('ctx-push')) $('ctx-push').onclick = () => setTool('push');
	$('ctx-dup').onclick = () => A.duplicate(part.id);
	$('ctx-dup-alt').onclick = () => toast('Hold Alt (Option) and drag the part to drop an independent copy.');
	$('ctx-link').onclick = () => A.linkedCopy(part.id);
	if ($('ctx-indep')) $('ctx-indep').onclick = () => A.makeIndependent(part.id);
	$('ctx-repeat').onclick = () => startRepeat(part.id);
	$('ctx-del').onclick = () => A.removePart(part.id);
	el.querySelectorAll('[data-finish]').forEach((bt) => (bt.onclick = () => A.setFinish(part.id, bt.dataset.finish)));
	el.querySelectorAll('details summary').forEach((s) => s.addEventListener('click', (e) => e.stopPropagation()));
}

function worldCtx(el) {
	const e = S.worldSel && S.doc.world.find((w) => w.id === S.worldSel);
	if (!e || !V) {
		el.hidden = true;
		return;
	}
	const p = project(V, M.v3.add(e.pos, [0, 0.9, 0]));
	if (!p) {
		el.hidden = true;
		return;
	}
	const sharing = S.doc.world.filter((w) => w.objectId === e.objectId).length;
	el.hidden = false;
	el.style.left = `${M.clamp(p[0], 160, V.w - 160)}px`;
	el.style.top = `${M.clamp(p[1] - 40, 46, V.h - 120)}px`;
	el.innerHTML = `<button type="button" id="w-open">Open in Studio</button><span class="sep"></span><button type="button" id="w-dup">Duplicate</button><button type="button" id="w-link">Linked copy</button>${sharing > 1 ? `<span style="color:#d9c8f2;padding:0 6px;font-size:11px">shares its object with ${sharing - 1} other</span>` : ''}`;
	$('w-open').onclick = () => openInStudio(e.id);
	$('w-dup').onclick = () => A.worldDuplicate(e.id, false);
	$('w-link').onclick = () => A.worldDuplicate(e.id, true);
}

function lastChips() {
	const el = $('last');
	const l = S.last;
	if (!l || !l.chips?.length || S.workspace === 'world') {
		el.hidden = true;
		return;
	}
	el.hidden = false;
	el.innerHTML = `<span>${esc(l.label)} · adjust</span>`;
	for (const c of l.chips) {
		const b = document.createElement('button');
		b.type = 'button';
		b.textContent = c.label;
		b.setAttribute('aria-pressed', !!c.on);
		b.onclick = c.run;
		el.append(b);
	}
}

function heldChips() {
	const layer = $('held-layer');
	layer.innerHTML = '';
	if (S.workspace === 'world' || !V) return;
	const items = currentItems();
	for (const [key, h] of Object.entries(S.held)) {
		const it = items.find((i) => i.key === (h.hostId || h.partId));
		const b = it && D.itemBounds(it);
		const p = b ? project(V, [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2]) : [V.w / 2, V.h / 2];
		if (!p) continue;
		const active = S.sel?.partId === (h.hostId || h.partId) || S.sel?.partId === h.partId;
		const issue = h.issues[0];
		const fix = issue && A.FIX_WORDS[issue.code];
		const div = document.createElement('div');
		div.className = `held-chip${active ? '' : ' mini'}`;
		const cw = Math.min(300, V.w - 24);
		div.style.maxWidth = `${cw}px`;
		div.style.left = `${M.clamp(p[0], cw / 2 + 8, Math.max(cw / 2 + 8, V.w - cw / 2 - 8))}px`;
		if (active) {
			// The selected part also carries the ctx bar: stack the card above it, or below near the top edge.
			const ctxTop = M.clamp(p[1] - 64, 46, V.h - 120);
			if (ctxTop > 120) div.style.top = `${ctxTop - 6}px`;
			else (div.style.top = `${ctxTop + 40}px`), (div.style.transform = 'translate(-50%, 0)');
		} else div.style.top = `${M.clamp(p[1] - 18, 70, V.h - 40)}px`;
		const name = D.partOf(obj(), h.partId)?.name || 'Part';
		div.innerHTML = `<b>${active ? `Held · ${esc(h.label)}` : `● held · ${esc(name)}`}</b><p>${esc(name)}: ${esc(D.issueWords(issue || { code: '' }))}. The accepted ${h.kind === 'param' ? 'value' : 'drawing'} is unchanged; repair it and it is accepted.</p><div class="row">${fix && h.kind === 'part' ? `<button type="button" class="primary" data-fix="${fix.fix}">${fix.label}</button>` : ''}<button type="button" data-discard>Discard</button></div>`;
		div.onclick = (e) => {
			if (!active) A.select(h.hostId || h.partId);
			e.stopPropagation();
		};
		const fb = div.querySelector('[data-fix]');
		if (fb) fb.onclick = (e) => (e.stopPropagation(), A.fixHeld(key, fb.dataset.fix));
		div.querySelector('[data-discard]').onclick = (e) => (e.stopPropagation(), discardHeld(key));
		layer.append(div);
	}
}

// ---------------------------------------------------------------------------
// Repeat HUD · count, direction, spacing or fit, discoverable while creating.

export function startRepeat(partId) {
	const o = obj();
	const existing = o.repeats.find((r) => r.partId === partId);
	if (existing) {
		S.repeatHud = { repeatId: existing.id, partId, token: null };
		render();
		return;
	}
	const it = D.evaluate(o).items.find((i) => i.key === partId);
	const b = D.itemBounds(it);
	const w = b.max[0] - b.min[0];
	const d = b.max[2] - b.min[2];
	const h = b.max[1] - b.min[1];
	const axis = h > Math.max(w, d) * 3 ? 'x' : w <= d ? 'x' : 'z';
	const size = axis === 'x' ? w : d;
	A.repeatStart(partId, axis, Math.round((size + 0.03) * 1000) / 1000, 2);
	toast('Repeat · type a count, drag the handle for spacing, or choose Fit. Done keeps it.');
}

function hudType(k) {
	const r = D.repeatOf(obj(), S.repeatHud.repeatId);
	if (!r) return;
	const now = performance.now();
	const typedCount = S.repeatHud.typedAt && now - S.repeatHud.typedAt < 900 ? Number(`${S.repeatHud.typed}${k}`) : Number(k);
	S.repeatHud.typed = String(typedCount);
	S.repeatHud.typedAt = now;
	if (typedCount >= 1) A.repeatUpdate(r.id, { count: Math.min(128, typedCount) });
}

function hud() {
	const el = $('hud');
	const h = S.repeatHud;
	const r = h && D.repeatOf(obj(), h.repeatId);
	if (!r || S.workspace === 'world') {
		el.hidden = true;
		if (h && !r) S.repeatHud = null;
		return;
	}
	const o = obj();
	const e = D.effectiveRepeat(o, r);
	const part = D.partOf(o, r.partId);
	const tie = (port) => D.bindingFor(o, 'repeat', r.id, port);
	el.hidden = false;
	const valuePort = e.mode === 'fit' ? 'length' : 'spacing';
	el.innerHTML = `<b>Repeat ${esc(part.name)}</b>
		<span class="count"><button type="button" id="hud-minus" aria-label="Fewer">−</button><output id="hud-count">×${e.count}</output><button type="button" id="hud-plus" aria-label="More">+</button></span>
		<span class="seg" role="group" aria-label="Direction">${['x', 'y', 'z'].map((a) => `<button type="button" data-axis="${a}" aria-pressed="${e.axis === a}">${a.toUpperCase()}</button>`).join('')}</span>
		<span class="seg" role="group" aria-label="Distribution"><button type="button" data-mode="spacing" aria-pressed="${e.mode === 'spacing'}">Spacing</button><button type="button" data-mode="fit" aria-pressed="${e.mode === 'fit'}">Fit</button></span>
		<label>${e.mode === 'fit' ? 'Fit' : 'Every'} <input id="hud-value" value="${tie(valuePort) ? esc(D.exprWords(o, tie(valuePort).expr)) : D.fmtLen(e[valuePort])}" aria-label="${valuePort}"></label>
		${tie(valuePort) ? '' : `<button type="button" class="tie" id="hud-tie" title="Snapping sets a value only. Tie it to keep it.">= tie…</button>`}
		<button type="button" class="done" id="hud-done">Done</button>`;
	$('hud-minus').onclick = () => A.repeatUpdate(r.id, { count: Math.max(1, e.count - 1) });
	$('hud-plus').onclick = () => A.repeatUpdate(r.id, { count: e.count + 1 });
	el.querySelectorAll('[data-axis]').forEach((b) => (b.onclick = () => A.repeatUpdate(r.id, { axis: b.dataset.axis })));
	el.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => A.repeatUpdate(r.id, { mode: b.dataset.mode })));
	$('hud-value').onchange = (ev) => {
		const t = ev.target.value.trim();
		if (t.startsWith('=')) A.setExpr({ scope: 'repeat', id: r.id, port: valuePort }, t);
		else {
			const v = D.parseLen(t, D.unitOf(e[valuePort]));
			if (v !== null) A.repeatUpdate(r.id, { [valuePort]: v });
		}
	};
	if ($('hud-tie')) $('hud-tie').onclick = () => {
		const inp = $('hud-value');
		inp.value = '= ';
		inp.focus();
		toast(o.params.length ? `Type = and a name, e.g. = ${o.params[0].name}` : 'Name a value first (Properties → Name…), then tie to it with =.');
	};
	$('hud-done').onclick = () => A.repeatClose();
}

// ---------------------------------------------------------------------------

function nav() {
	const el = $('nav');
	el.innerHTML = `<button type="button" id="nav-frame" title="Frame (F)" aria-label="Frame"><svg viewBox="0 0 24 24"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg></button>
		<button type="button" id="nav-top" title="Top view" aria-label="Top view">Top</button>
		<button type="button" id="nav-front" title="Front view" aria-label="Front view">Frt</button>
		<button type="button" id="nav-ortho" aria-pressed="${S.cam.ortho}" title="Parallel projection" aria-label="Parallel projection">∥</button>`;
	$('nav-frame').onclick = frameAll;
	$('nav-top').onclick = () => tweenCam({ yaw: 0, pitch: 1.45 });
	$('nav-front').onclick = () => tweenCam({ yaw: 0, pitch: 0.02 });
	$('nav-ortho').onclick = () => {
		S.cam.ortho = !S.cam.ortho;
		render();
	};
}

function viewModes() {
	const el = $('view-modes');
	if (S.workspace === 'world') {
		el.innerHTML = '';
		return;
	}
	el.innerHTML = `${[['3d', '3D'], ['split', 'Split'], ['max', 'Drawing']].map(([m, l]) => `<button type="button" data-vm="${m}" aria-pressed="${S.view.mode === m}">${l}</button>`).join('')}<button type="button" class="peek" id="vm-construction" aria-pressed="${S.overlays.construction || S.peek}" title="Construction overlay · hold C to peek">Construction</button>`;
	el.querySelectorAll('[data-vm]').forEach((b) => (b.onclick = () => setViewMode(b.dataset.vm)));
	$('vm-construction').onclick = () => toggleOverlay('construction');
}

// ---------------------------------------------------------------------------
// Inspector

function inspector() {
	for (const t of ['parts', 'recipe', 'values']) $(`tab-${t}`).setAttribute('aria-selected', tab === t);
	const tree = $('tree');
	const o = obj();
	if (S.workspace === 'world') {
		tree.innerHTML = (S.doc.world || []).length
			? S.doc.world.map((e) => `<div class="row" data-ent="${e.id}" aria-selected="${S.worldSel === e.id}"><span class="name">${esc(S.doc.objects[e.objectId]?.name || '?')}</span><small>${S.doc.world.filter((w) => w.objectId === e.objectId).length > 1 ? 'shared object' : ''}</small></div>`).join('')
			: '<div class="empty">Nothing placed yet. In Studio, use <b>Object → Place in World</b>.</div>';
		tree.querySelectorAll('[data-ent]').forEach((r) => {
			r.onclick = () => ((S.worldSel = r.dataset.ent), render());
			r.ondblclick = () => openInStudio(r.dataset.ent);
		});
		$('properties').innerHTML = '<p class="note">World is minimal in this specimen: placements, open in Studio, Duplicate (independent object) and Linked copy (shared object).</p>';
		$('props-context').textContent = '';
		return;
	}
	if (tab === 'parts') partsTab(tree, o);
	else if (tab === 'recipe') recipeTab(tree, o);
	else valuesTab(tree, o);
	properties(o);
}

function partsTab(tree, o) {
	if (!o.parts.length) {
		tree.innerHTML = `<div class="empty">An empty object. Choose <b>Draw</b> (D) and click the mat, or <b>Turn</b> (T) to start from a centre line. <b>Learn</b> walks through four objects.</div>`;
		return;
	}
	tree.innerHTML = '';
	for (const p of o.parts) {
		const f = D.finishById(p.finish);
		const kind = p.op.kind === 'push' ? `pushed ${D.fmtLen(p.op.extent)}` : p.op.kind === 'turn' ? `turned · ${D.modeWords(p.op.mode).toLowerCase()}` : 'drawing';
		const reps = o.repeats.filter((r) => r.partId === p.id);
		const row = document.createElement('div');
		row.className = 'row';
		row.setAttribute('role', 'treeitem');
		row.setAttribute('aria-selected', S.sel?.partId === p.id);
		row.innerHTML = `<span class="sw" style="background:${rgb(f.color)}"></span><span class="name">${esc(p.name)}</span>${p.link ? '<span class="link">linked</span>' : ''}${heldOn(p.id) ? '<span class="heldmark">● held</span>' : ''}<small>${kind}${reps.length ? ` · ×${D.effectiveRepeat(o, reps[0]).count}` : ''}</small>`;
		row.onclick = () => A.select(p.id);
		row.ondblclick = () => {
			A.select(p.id);
			setViewMode('split');
		};
		tree.append(row);
	}
}

function recipeTab(tree, o) {
	const p = S.sel && D.partOf(o, S.sel.partId);
	let html = '';
	if (p) {
		html += `<h4>${esc(p.name)} · recipe</h4><ol class="recipe">${D.recipe(o, p).map((s, i) => `<li data-step="${s.kind}"><i>${i + 1}</i><b>${s.label}</b><small>${esc(s.detail)}</small></li>`).join('')}</ol>`;
	} else html += '<div class="empty">Select a part to read its recipe: its drawing, its volume operation, its features, its repeat and its finish.</div>';
	const h = S.history;
	html += `<div class="history"><h4>History · ${h.cursor} of ${h.entries.length}</h4><ol class="recipe">${h.entries
		.map((e, i) => `<li style="${i >= h.cursor ? 'opacity:.45' : ''}"><i>${i + 1}</i><span>${esc(e.label)}</span></li>`)
		.reverse()
		.slice(0, 30)
		.join('')}</ol></div>`;
	tree.innerHTML = html;
	tree.querySelectorAll('[data-step]').forEach((li) => {
		li.onclick = () => {
			const k = li.dataset.step;
			if (k === 'drawing') setViewMode('split');
			else if (k === 'push' || k === 'feature' || k === 'hole') setTool('push');
			else if (k === 'turn') setViewMode('split');
			else if (k === 'edge') setTool('edges');
			else if (k === 'repeat') startRepeat(p.id);
			emit('recipe-step', { kind: k });
		};
	});
}

function valuesTab(tree, o) {
	let html = '<h4 style="margin:8px 12px 2px;font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:#7b887b">Named values · driving</h4>';
	if (!o.params.length) html += '<div class="empty">No named values. Values come first: name one only when it matters (Properties → <b>Name…</b>), then reference it with <b>=</b>.</div>';
	html += '<div style="padding:0 12px">';
	for (const p of o.params) {
		const deps = D.dependantsOf(o, p.id).length;
		html += `<div class="param"><b>${esc(p.name)}</b><input data-param="${p.id}" value="${p.kind === 'count' ? p.value : D.fmtLen(p.value)}" aria-label="${esc(p.name)}"><small>${deps} part${deps === 1 ? '' : 's'}</small></div>`;
	}
	html += '</div><h4 style="margin:10px 12px 2px;font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:#7b887b">Ties</h4><div style="padding:0 12px">';
	for (const b of o.bindings) {
		const tgt = b.target.scope === 'repeat' ? `${D.partOf(o, D.repeatOf(o, b.target.id)?.partId)?.name || '?'} repeat` : D.partOf(o, b.target.id)?.name;
		html += `<div class="tie">${esc(tgt)} · ${D.portWords(b.target.port)} ${esc(D.exprWords(o, b.expr))}<button type="button" class="unbind" data-unbind="${b.id}">Make independent</button></div>`;
	}
	if (!o.bindings.length) html += '<p class="note">Snapping never creates a tie. Ties are made only by Name… or =.</p>';
	html += '</div>';
	if (S.measures.length) html += `<h4 style="margin:10px 12px 2px;font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:#7b887b">Measured · this session</h4><div style="padding:0 12px">${S.measures.map((m) => `<div class="field"><label>Distance</label><span class="measured">${D.fmtLen(M.v3.len(M.v3.sub(m.b, m.a)))}</span></div>`).join('')}</div>`;
	tree.innerHTML = html;
	tree.querySelectorAll('[data-param]').forEach((inp) => {
		inp.onchange = () => {
			const p = o.params.find((x) => x.id === inp.dataset.param);
			const v = p.kind === 'count' ? parseInt(inp.value, 10) : D.parseLen(inp.value, D.unitOf(p.value));
			if (v !== null && !Number.isNaN(v)) A.setParam(p.id, v);
		};
	});
	tree.querySelectorAll('[data-unbind]').forEach((b) => (b.onclick = () => A.unbind(b.dataset.unbind)));
}

/** One value field: driving (editable), tied (violet, = expression) or measured. */
function field(o, label, target, value, opts = {}) {
	const tie = target && D.bindingFor(o, target.scope, target.id, target.port);
	const id = `f-${target ? `${target.port}` : label}`.replace(/\W/g, '');
	if (opts.measured && !tie) {
		return `<div class="field"><label>${label}</label><span class="measured" title="Measured from the drawing. Drag a face arrow to stretch, or name it to make it a driving value.">${opts.pre || ''}${D.fmtLen(value)}</span>${target ? `<button type="button" class="name-it" data-name='${JSON.stringify(target)}'>Name…</button>` : ''}</div>`;
	}
	const shown = tie ? `${opts.pre || ''}${D.fmtLen(value)}  ${D.exprWords(o, tie.expr)}` : opts.count ? String(value) : `${opts.pre || ''}${D.fmtLen(value)}`;
	return `<div class="field"><label for="${id}">${label}</label><input id="${id}" class="${tie ? 'bound' : ''}" value="${esc(shown)}" data-target='${JSON.stringify(target || {})}' data-count="${opts.count ? 1 : 0}" data-set="${opts.set || ''}">${tie ? `<button type="button" class="unbind" data-unbind="${tie.id}">Independent</button>` : target ? `<button type="button" class="name-it" data-name='${JSON.stringify(target)}'>Name…</button>` : ''}</div>`;
}

function properties(o) {
	const el = $('properties');
	const p = S.sel && D.partOf(o, S.sel.partId);
	if (!p) {
		$('props-context').textContent = o.name;
		el.innerHTML = `<div class="prop-group"><h3>${esc(o.name)}</h3><p class="note">${o.parts.length} part${o.parts.length === 1 ? '' : 's'} · ${o.params.length} named value${o.params.length === 1 ? '' : 's'} · ${o.repeats.length} repeat${o.repeats.length === 1 ? '' : 's'}</p>${placementsNote()}<p class="note">Select a part to see its drawing, values and finish.</p></div>`;
		return;
	}
	const eff = D.effectivePart(o, p);
	const T = (port) => ({ scope: 'part', id: p.id, port });
	$('props-context').textContent = p.name;
	let html = `<div class="prop-group"><h3><input id="p-name" value="${esc(p.name)}" aria-label="Part name" style="border:0;background:transparent;font:600 13px var(--sans);width:100%"></h3>`;
	if (p.link) {
		const n = o.parts.filter((x) => x.link === p.link).length;
		html += `<div class="tie">Linked with ${n - 1} other part${n === 2 ? '' : 's'} · drawing, volume and finish are shared<button type="button" class="unbind" id="p-indep">Make independent</button></div>`;
	}
	html += `<button type="button" class="thumb" id="p-thumb"><canvas id="thumb" width="144" height="108"></canvas><span><b>Drawing</b>${p.drawing.loops[0].anchors.length} anchors · ${p.drawing.loops.length > 1 ? `${p.drawing.loops.length - 1} opening${p.drawing.loops.length > 2 ? 's' : ''} · ` : ''}open the Drawing View</span></button></div>`;
	const held = heldOn(p.id);
	if (held) html += `<div class="prop-group"><h3 style="color:#7a3f05">Held attempt</h3><p class="note">${esc(D.issueWords(held.issues[0] || { code: '' }))}. It stays local to this part and does not block other work. Save writes accepted source only.</p></div>`;
	html += '<div class="prop-group"><h3>Size</h3>';
	if (p.op.kind === 'turn') {
		html += field(o, 'Diameter', T('width'), D.portValue(eff, 'width'), { measured: true, pre: 'Ø ' });
		html += field(o, 'Height', T('height'), D.portValue(eff, 'height'), { measured: true });
	} else {
		html += field(o, 'Width', T('width'), D.portValue(eff, 'width'), { measured: true });
		html += field(o, 'Depth', T('depth'), D.portValue(eff, 'depth'), { measured: true });
		if (p.op.kind === 'push') html += field(o, 'Height', T('height'), eff.op.extent);
	}
	html += `<p class="note">Measured values come from the drawing. Drag a face arrow to stretch (Shift scales), or name one to drive it.</p></div>`;
	html += '<div class="prop-group"><h3>Volume</h3>';
	if (p.op.kind === 'none') {
		html += `<p class="note">A flat drawing. Push it into a solid, or turn an open silhouette about a centre line.</p><div class="chips"><button type="button" id="p-push">Push/Pull…</button></div>`;
		if (p.host) html += `<p class="note">Drawn on ${esc(D.partOf(o, p.host.partId)?.name || 'a part')}. Push outward to join it, inward to recess it, or through it to cut.</p>`;
	} else if (p.op.kind === 'push') {
		const e = p.op.edge;
		html += `<div class="field"><label>Edges</label><span class="chips">${['round', 'chamfer'].map((k) => `<button type="button" data-edgekind="${k}" aria-pressed="${e.kind === k}">${k === 'round' ? 'Round' : 'Chamfer'}</button>`).join('')}</span><span></span></div>`;
		html += field(o, 'Top edge', null, e.top || 0, { set: 'edge-top' });
		html += field(o, 'Bottom edge', null, e.bottom || 0, { set: 'edge-bottom' });
		for (const f of p.op.features) html += field(o, f.kind === 'recess' ? 'Recess' : 'Join', null, f.depth ?? f.height, { set: `feat-${f.id}` }) + `<div class="field"><label></label><span class="note">${f.pattern ? `×${f.pattern.count} pattern` : 'single'}</span><button type="button" class="name-it" data-pattern-feat="${f.id}">Repeat…</button></div>`;
		for (const h of p.drawing.loops.slice(1)) html += `<div class="field"><label>Cut through</label><span class="note">${h.pattern ? `×${h.pattern.count} · every ${D.fmtLen(Math.hypot(...h.pattern.step))}` : 'one opening'} · stays through</span><button type="button" class="name-it" data-pattern-hole="${h.key}">Repeat…</button></div>`;
	} else if (p.op.kind === 'turn') {
		html += `<div class="chips" role="group" aria-label="Turn interpretation">${['solid', 'vessel', 'custom'].map((m) => `<button type="button" data-turnmode="${m}" aria-pressed="${p.op.mode === m}">${D.modeWords(m)}</button>`).join('')}</div>`;
		if (p.op.mode === 'vessel') html += field(o, 'Wall', null, p.op.wall, { set: 'wall' }) + field(o, 'Floor', null, p.op.floor, { set: 'floor' });
		if (p.op.mode === 'custom') html += '<p class="note ext">A closed, authored profile. A ring clear of the centre line needs a production extension and is not simulated.</p>';
		else html += '<p class="note">The silhouette closes to the centre line; closure is derived, never stored.</p>';
	}
	html += '</div>';
	html += '<div class="prop-group"><h3>Position</h3>';
	html += field(o, 'X', T('x'), eff.pos[0]) + field(o, 'Y', T('y'), eff.pos[1]) + field(o, 'Z', T('z'), eff.pos[2]);
	html += '</div>';
	const reps = o.repeats.filter((r) => r.partId === p.id);
	html += '<div class="prop-group"><h3>Copies</h3><div class="chips"><button type="button" id="p-dup">Duplicate</button><button type="button" id="p-link">Linked copy</button><button type="button" id="p-rep">Repeat…</button></div>';
	for (const r of reps) {
		const e = D.effectiveRepeat(o, r);
		const R = (port) => ({ scope: 'repeat', id: r.id, port });
		html += field(o, 'Count', R('count'), e.count, { count: true }) + field(o, e.mode === 'fit' ? 'Fit length' : 'Spacing', R(e.mode === 'fit' ? 'length' : 'spacing'), e.mode === 'fit' ? e.length : e.spacing);
		html += `<div class="field"><label></label><span class="note">along ${e.axis.toUpperCase()} · ${e.mode === 'fit' ? 'fit' : 'spacing'}</span><button type="button" class="unbind" data-rmrep="${r.id}">Remove</button></div>`;
	}
	html += '</div>';
	html += `<div class="prop-group"><h3>Finish <small>preview swatches</small></h3><div class="finishes">${D.FINISHES.map((f) => `<button type="button" data-finish="${f.id}" title="${f.name}" aria-label="${f.name}" aria-pressed="${p.finish === f.id}" style="background:${rgb(f.color)}"></button>`).join('')}</div></div>`;
	el.innerHTML = html;
	drawThumb(p);
	$('p-name').onchange = (e) => A.rename(p.id, e.target.value);
	if ($('p-indep')) $('p-indep').onclick = () => A.makeIndependent(p.id);
	$('p-thumb').onclick = () => setViewMode(S.viewport.w > 900 ? 'split' : 'max');
	if ($('p-push')) $('p-push').onclick = () => setTool('push');
	$('p-dup').onclick = () => A.duplicate(p.id);
	$('p-link').onclick = () => A.linkedCopy(p.id);
	$('p-rep').onclick = () => startRepeat(p.id);
	el.querySelectorAll('[data-finish]').forEach((b) => (b.onclick = () => A.setFinish(p.id, b.dataset.finish)));
	el.querySelectorAll('[data-turnmode]').forEach((b) => (b.onclick = () => A.setTurnMode(p.id, b.dataset.turnmode)));
	el.querySelectorAll('[data-edgekind]').forEach((b) => (b.onclick = () => A.setEdge(p.id, { kind: b.dataset.edgekind, top: p.op.edge.top })));
	el.querySelectorAll('[data-rmrep]').forEach((b) => (b.onclick = () => A.removeRepeat?.(b.dataset.rmrep)));
	el.querySelectorAll('[data-unbind]').forEach((b) => (b.onclick = () => A.unbind(b.dataset.unbind)));
	el.querySelectorAll('[data-name]').forEach((b) => {
		b.onclick = () => {
			const t = JSON.parse(b.dataset.name);
			inlineForm(b, [{ key: 'name', label: 'Name', value: D.portWords(t.port), wide: true }], (v) => v.name.trim() && A.nameValue(t, v.name.trim()));
		};
	});
	el.querySelectorAll('[data-pattern-feat],[data-pattern-hole]').forEach((b) => {
		b.onclick = () => {
			const target = b.dataset.patternFeat ? { feature: b.dataset.patternFeat } : { hole: Number(b.dataset.patternHole) };
			inlineForm(b, [
				{ key: 'n', label: 'How many', value: '4' },
				{ key: 'u', label: 'Step across', value: '30 mm' },
				{ key: 'v', label: 'Step along', value: '0 mm' },
			], (v) => {
				const n = parseInt(v.n, 10);
				const st = [D.parseLen(v.u, 'mm'), D.parseLen(v.v, 'mm')];
				if (!(n >= 1) || st.some((x) => x === null)) return toast('Type a count and two steps, for example 4, 30 mm, 0 mm.', 'refused');
				A.pattern(p.id, target, n, st);
			});
		};
	});
	el.querySelectorAll('input[data-target]').forEach((inp) => {
		inp.onfocus = () => inp.select();
		inp.onchange = () => {
			const t = JSON.parse(inp.dataset.target);
			const text = inp.value.trim();
			const set = inp.dataset.set;
			if (text.startsWith('=') && t.port) return A.setExpr(t, text);
			if (set) {
				const v = D.parseLen(text, 'mm');
				if (v === null) return render();
				if (set === 'edge-top') A.setEdge(p.id, { top: v });
				else if (set === 'edge-bottom') A.setEdge(p.id, { bottom: v });
				else if (set === 'wall') A.setWall(p.id, { wall: v });
				else if (set === 'floor') A.setWall(p.id, { floor: v });
				else if (set.startsWith('feat-')) {
					const f = p.op.features.find((x) => x.id === set.slice(5));
					A.commitFeature?.(p.id, f, v);
				}
				return;
			}
			const v = inp.dataset.count === '1' ? parseInt(text, 10) : D.parseLen(text.replace(/=.*$/, ''), D.unitOf(D.portValue(eff, t.port) || 0.5));
			if (v === null || Number.isNaN(v)) return render();
			A.setPort(t, v);
		};
	});
}

function drawThumb(p) {
	const c = $('thumb');
	if (!c) return;
	const g = c.getContext('2d');
	g.clearRect(0, 0, c.width, c.height);
	const b = D.drawingBounds(p);
	const pad = 12;
	const s = Math.min((c.width - pad * 2) / Math.max(1e-3, b.u1 - b.u0), (c.height - pad * 2) / Math.max(1e-3, b.v1 - b.v0));
	const X = (u) => pad + (u - b.u0) * s + (c.width - pad * 2 - (b.u1 - b.u0) * s) / 2;
	const Y = (v) => (p.drawing.up ? c.height - pad - (v - b.v0) * s - (c.height - pad * 2 - (b.v1 - b.v0) * s) / 2 : pad + (v - b.v0) * s + (c.height - pad * 2 - (b.v1 - b.v0) * s) / 2);
	g.lineWidth = 1.6;
	g.strokeStyle = '#1f3026';
	for (const l of p.drawing.loops) {
		const pts = l.closed ? ringPts(l.anchors) : pathPts(l.anchors);
		g.beginPath();
		pts.forEach((q, i) => (i ? g.lineTo(X(q[0]), Y(q[1])) : g.moveTo(X(q[0]), Y(q[1]))));
		if (l.closed) g.closePath();
		g.stroke();
	}
	if (p.op.kind === 'turn') {
		g.setLineDash([6, 3, 2, 3]);
		g.strokeStyle = '#55705a';
		g.beginPath();
		g.moveTo(X(0), 4);
		g.lineTo(X(0), c.height - 4);
		g.stroke();
		g.setLineDash([]);
	}
}

import { ringOf, pathOf } from './geometry.js';
const ringPts = (a) => ringOf(a).points;
const pathPts = (a) => pathOf(a).points;

function status() {
	const el = $('status');
	const hints = {
		select: 'Click a part · drag to move · Alt-drag copies · hover a face of the selection for its arrow (Shift scales) · double-click to edit its drawing in place',
		draw: S.draft?.sheet ? 'Draw on the locked sheet · R rectangle · O circle · L outline · type a size while drawing · Esc ends' : 'Click the mat or a flat face: the sheet locks there',
		push: 'Drag a drawing or a cap · outward joins, inward recesses, past the far face cuts through · type a value while dragging',
		turn: S.draft?.axis ? 'Click corners, drag curves · the centre line snaps · Enter finishes' : 'Click to place the centre line',
		edges: 'Drag down from a rim to round it · chips switch Round / Chamfer · on a turned part, click an anchor to smooth it',
		measure: 'Click two points · measured values are read-only · Esc clears',
	};
	el.innerHTML = `<b>${esc(TOOLS.find((t) => t.id === S.tool)?.name || '')}</b><span>${S.workspace === 'world' ? 'World · click a placement · double-click opens it in Studio' : hints[S.tool] || ''}</span><span class="grow"></span><span>Snap 5 mm · ⌘ inverts · ⇧ fine</span><span>History ${S.history.cursor}</span>`;
}

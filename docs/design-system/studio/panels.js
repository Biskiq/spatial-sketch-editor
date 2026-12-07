// Object Studio specimen · the shell around the Stage: menus, rail, scope path,
// lifecycle, Stage overlays, Make shelf, Measures stick, Parts and Properties.

import * as G from './geometry.js';
import * as M from './math.js';
import * as D from './model.js';
import * as A from './actions.js';
import { S, hooks, obj, shownObj, evalOf, isDirty, effectiveReading, READINGS, viewMatrices, project, emit, toast, refusal, discardHeld } from './state.js';
import { hitHandle, editForm, applyDrawing, toggleSmooth, deleteSelectionInDrawing } from './marks.js';

const $ = (id) => document.getElementById(id);

/** Tiny element builder: h('button', { onclick, class }, 'text', child…). */
export function h(tag, attrs = {}, ...children) {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs || {})) {
		if (v === undefined || v === null || v === false) continue;
		if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
		else if (k === 'class') el.className = v;
		else if (k === 'html') el.innerHTML = v;
		else if (v === true) el.setAttribute(k, '');
		else el.setAttribute(k, v);
	}
	for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
	return el;
}

const svg = (body, vb = '0 0 24 24') => `<svg viewBox="${vb}" aria-hidden="true">${body}</svg>`;
const cap = (level) => h('i', { class: `cap ${level}`, title: { landed: 'Landed capability, needs Studio wiring', bounded: 'Bounded improvement', future: 'Future: room is left for it' }[level], 'aria-label': { landed: 'landed', bounded: 'bounded improvement', future: 'future' }[level] });

export const ICONS = {
	select: svg('<path d="M6 3l12 9-6 1-3 6z"/>'),
	move: svg('<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>'),
	rotate: svg('<path d="M19 12a7 7 0 1 1-2.1-5"/><path d="M19 4v4h-4"/>'),
	scale: svg('<rect x="4" y="10" width="10" height="10"/><path d="M10 4h10v10M14 10l6-6"/>'),
	undo: svg('<path d="M9 7L4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 0 12"/>', '0 0 24 30'),
	redo: svg('<path d="M15 7l5 5-5 5"/><path d="M20 12H10a6 6 0 0 0 0 12"/>', '0 0 24 30'),
	frame: svg('<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><circle cx="12" cy="12" r="2.5"/>'),
	ortho: svg('<path d="M5 8l7-4 7 4v8l-7 4-7-4z"/><path d="M5 8l7 4 7-4M12 12v8"/>'),
	face: svg('<rect x="5" y="5" width="14" height="14"/><path d="M9 12h6M12 9v6"/>'),
	home: svg('<path d="M4 11l8-7 8 7"/><path d="M6 10v9h12v-9"/>'),
	outline: svg('<path d="M6 30L12 10L24 6L36 14L34 30Z" stroke-dasharray="0"/><rect x="4" y="28" width="4" height="4"/><rect x="10" y="8" width="4" height="4"/><rect x="22" y="4" width="4" height="4"/><rect x="34" y="12" width="4" height="4"/>', '0 0 42 36'),
	rect: svg('<rect x="7" y="8" width="26" height="20"/><path d="M33 28l5 4"/>', '0 0 42 36'),
	round: svg('<ellipse cx="20" cy="18" rx="13" ry="12"/><path d="M20 18h13"/>', '0 0 42 36'),
	turn: svg('<path d="M21 4v30" stroke-dasharray="3 2"/><path d="M21 6h7c-4 5 4 9 0 14 6 4 4 9-1 12h-6"/><path d="M21 6h-7c4 5-4 9 0 14-6 4-4 9 1 12h6" opacity=".35"/>', '0 0 42 36'),
	pierce: svg('<path d="M6 32V10q14-10 28 0v22z"/><rect x="12" y="14" width="5" height="12"/><rect x="24" y="14" width="5" height="12"/>', '0 0 42 36'),
	part: svg('<path d="M8 14l10-5 10 5v12l-10 5-10-5z"/><path d="M8 14l10 5 10-5M18 19v12"/><path d="M32 6v8M28 10h8"/>', '0 0 42 36'),
	repeat: svg('<rect x="5" y="10" width="5" height="16"/><rect x="14" y="10" width="5" height="16"/><rect x="23" y="10" width="5" height="16" stroke-dasharray="2 2"/><path d="M31 18h7M35 15l3 3-3 3"/>', '0 0 42 36'),
	sweep: svg('<path d="M6 28C14 28 14 8 26 8s10 8 10 8"/><circle cx="6" cy="28" r="3"/><circle cx="36" cy="16" r="3"/>', '0 0 42 36'),
	loft: svg('<ellipse cx="21" cy="28" rx="13" ry="4"/><rect x="14" y="5" width="14" height="6"/><path d="M8 28L14 8M34 28L28 8"/>', '0 0 42 36'),
	fitted: svg('<path d="M6 26h30M6 26V12h12v14M24 26V16h12v10"/><path d="M18 20h6" stroke-dasharray="2 2"/>', '0 0 42 36'),
	part3: svg('<path d="M3 6l5-3 5 3v6l-5 3-5-3z"/>', '0 0 16 16'),
	assembly: svg('<path d="M2 5l4-2 4 2v4l-4 2-4-2z"/><path d="M8 9l4-2 3 1.5v4L11 14l-3-1.5"/>', '0 0 16 16'),
	formGlyph: svg('<path d="M3 13V6l5-3 5 3v7z"/>', '0 0 16 16'),
	repGlyph: svg('<path d="M2 4v9M6 4v9M10 4v9M13 8.5h2"/>', '0 0 16 16'),
	tie: svg('<circle cx="8" cy="8" r="3"/><path d="M1 8h4M11 8h4" stroke-dasharray="1.5 1.5"/>', '0 0 16 16'),
};

// ---------------------------------------------------------------------------
// Entry

export function initPanels() {
	hooks.panels = renderPanels;
	hooks.operation = showOperation;
	hooks.editValue = editValue;
	hooks.select = (sel) => A.select(sel);
	hooks.setMemberHidden = (repeatId, index, hidden) => A.setMemberHidden(repeatId, index, hidden);
	$('ws-world').onclick = () => A.toWorld();
	$('ws-studio').onclick = () => {
		if (S.workspace === 'studio') return;
		const p = S.doc.world.find((w) => w.id === S.worldSel) || S.doc.world[0];
		A.enterStudio(p.objectId, p.id);
	};
	$('lifecycle-button').onclick = (e) => {
		e.stopPropagation();
		const pop = $('lifecycle-pop');
		pop.hidden = !pop.hidden;
		$('lifecycle-button').setAttribute('aria-expanded', String(!pop.hidden));
		if (!pop.hidden) renderLifecycle();
	};
	document.addEventListener('click', (e) => {
		const pop = $('lifecycle-pop');
		if (!pop.hidden && !pop.contains(e.target) && e.target !== $('lifecycle-button')) {
			pop.hidden = true;
			$('lifecycle-button').setAttribute('aria-expanded', 'false');
		}
		for (const d of document.querySelectorAll('.menus details[open]')) if (!d.contains(e.target)) d.open = false;
		const intent = $('intent');
		if (intent && !intent.contains(e.target)) intent.remove();
	});
	$('search-button').onclick = () => toast('Command search is the shell’s ⌘K palette; Studio commands join it with the names used here.');
	$('add-measure').onclick = () => A.addMeasure();
	$('dim-input').addEventListener('keydown', dimKey);
	$('dim-input').addEventListener('blur', () => closeEdit());
	renderMenus();
	renderPanels();
}

export function renderPanels() {
	renderWorkspace();
	renderRail();
	renderStageOverlays();
	renderMake();
	renderStick();
	renderTree();
	renderProperties();
	renderStatus();
	hooks.journeysPanel?.();
}

// ---------------------------------------------------------------------------
// Menus

function item(label, onClick, opts = {}) {
	return h(
		'button',
		{
			type: 'button',
			disabled: opts.disabled,
			title: opts.title,
			onclick: (e) => {
				e.currentTarget.closest('details').open = false;
				onClick();
			},
		},
		opts.cap ? cap(opts.cap) : null,
		h('span', {}, label),
		opts.kbd ? h('kbd', {}, opts.kbd) : null,
	);
}

function renderMenus() {
	const menus = $('menus');
	menus.replaceChildren();
	const menu = (name, build) => {
		const d = h('details', {}, h('summary', {}, name));
		d.addEventListener('toggle', () => {
			if (!d.open) return;
			for (const o of menus.querySelectorAll('details[open]')) if (o !== d) o.open = false;
			const m = h('div', { class: 'menu', role: 'menu' });
			build(m);
			d.querySelector('.menu')?.remove();
			d.append(m);
		});
		menus.append(d);
	};
	const sep = () => h('div', { class: 'sep' });
	const group = (t) => h('div', { class: 'group' }, t);
	menu('Object', (m) =>
		m.append(
			item('New object', () => A.newObject(), { cap: 'landed' }),
			sep(),
			item('Save project', () => A.saveProject(), { kbd: '⌘S', cap: 'landed' }),
			item('Save snapshot to My Objects', () => A.saveSnapshot(), { cap: 'landed', disabled: !obj() }),
			item('Place a copy in World', () => A.placeCopyInWorld(), { cap: 'landed', disabled: !obj() }),
			sep(),
			item('Back to World', () => A.toWorld(), { cap: 'landed', disabled: S.workspace === 'world' }),
		),
	);
	menu('Edit', (m) =>
		m.append(
			item(`Undo${S.history.cursor ? ` “${S.history.entries[S.history.cursor - 1].label}”` : ''}`, () => A.undo(), { kbd: '⌘Z', disabled: !S.history.cursor && !S.held }),
			item('Redo', () => A.redo(), { kbd: '⇧⌘Z', disabled: S.history.cursor >= S.history.entries.length }),
			sep(),
			item('Duplicate part', () => A.duplicateSelected(), { kbd: '⇧D', disabled: S.sel?.kind !== 'part' }),
			item('Delete', () => A.removeSelected(), { kbd: '⌫', disabled: !S.sel }),
			sep(),
			item('Make this placement independent', () => A.makePlacementIndependent(), { cap: 'bounded', disabled: !(obj()?.uses > 1) }),
		),
	);
	menu('Make', (m) =>
		m.append(
			group('Draw on a sheet'),
			item('Outline', () => A.setMake('outline'), { cap: 'landed' }),
			item('Rectangle', () => A.setMake('rect'), { cap: 'landed' }),
			item('Round', () => A.setMake('round'), { cap: 'landed' }),
			item('Turn a meridian', () => A.setMake('turn'), { cap: 'landed' }),
			item('Pierce a hole', () => A.setMake('pierce'), { cap: 'landed' }),
			group('Compose'),
			item('Add a block part', () => A.addPart('box'), { cap: obj()?.kind === 'form' ? 'bounded' : 'landed' }),
			item('Add a turned part', () => A.addPart('turned'), { cap: obj()?.kind === 'form' ? 'bounded' : 'landed' }),
			item('Repeat the selected part', () => A.repeatSelected(), { cap: 'landed' }),
			item('Add a measure', () => A.addMeasure(), { cap: 'landed' }),
			group('Room is left for'),
			item('Sweep along a path', () => {}, { cap: 'future', disabled: true }),
			item('Loft between sections', () => {}, { cap: 'future', disabled: true }),
			item('Fitted part', () => {}, { cap: 'future', disabled: true }),
			item('Linked definition', () => {}, { cap: 'future', disabled: true }),
			item('Solid combine, deform, sculpt', () => {}, { cap: 'future', disabled: true }),
		),
	);
	menu('View', (m) =>
		m.append(
			item('Front', () => A.viewAxis('front'), { kbd: 'Num 1' }),
			item('Right', () => A.viewAxis('right'), { kbd: 'Num 3' }),
			item('Top', () => A.viewAxis('top'), { kbd: 'Num 7' }),
			item('Perspective / orthographic', () => A.toggleOrtho(), { kbd: 'Num 5' }),
			sep(),
			item('Frame selection', () => A.frameSelection(), { kbd: 'F' }),
			item('Frame object', () => A.frameAll(), { kbd: 'Home' }),
			item('Face the sheet', () => A.faceSheet(), { kbd: '⇧ Num 7', disabled: !S.drawing, cap: 'bounded' }),
			sep(),
			...READINGS.map((r, i) => item(`Reading: ${r}`, () => A.setReading(i + 1), { kbd: `Alt ${i + 1}` })),
			item(`${S.reveal ? 'Hide' : 'Reveal'} identities`, () => A.toggleReveal(), { cap: 'bounded' }),
		),
	);
	menu('Insert', (m) => {
		m.append(group('From My Objects'));
		for (const l of S.doc.library) {
			m.append(item(`Place ${l.name} in World`, () => A.placeLibraryCopy(l.id), { cap: 'landed' }));
			m.append(item(`Open editable copy of ${l.name}`, () => A.openLibraryCopy(l.id), { cap: 'landed' }));
		}
	});
}

// ---------------------------------------------------------------------------
// Workspace strip, scope path and lifecycle

function renderWorkspace() {
	$('ws-world').setAttribute('aria-selected', String(S.workspace === 'world'));
	$('ws-studio').setAttribute('aria-selected', String(S.workspace === 'studio'));
	$('project-name').textContent = S.doc.project;
	const save = $('save-state');
	save.textContent = isDirty() ? `Unsaved · ${Math.abs(S.history.cursor - S.savedCursor)} change${Math.abs(S.history.cursor - S.savedCursor) === 1 ? '' : 's'}` : 'Saved';
	save.classList.toggle('dirty', isDirty());
	const path = $('scope-path');
	path.replaceChildren();
	const crumb = (label, onClick, current) => h('button', { type: 'button', 'aria-current': current ? 'true' : null, onclick: onClick }, label);
	const sep = () => h('span', { class: 'sep', 'aria-hidden': 'true' }, '›');
	path.append(crumb('World', () => A.toWorld(), S.workspace === 'world'));
	if (S.workspace === 'world') {
		const p = S.doc.world.find((w) => w.id === S.worldSel);
		if (p) path.append(sep(), crumb(obj(p.objectId).name, () => A.stepIn(), false), h('span', { class: 'chip' }, 'Enter to edit in Studio'));
		$('lifecycle-button').textContent = 'Leave or keep…';
		return;
	}
	const o = obj();
	if (!o) {
		path.append(sep(), crumb('New object', () => {}, true), h('span', { class: 'chip' }, 'Draw a first drawing'));
		return;
	}
	const s = S.sel;
	path.append(sep(), crumb(o.name, () => (A.closeDrawing() ? A.select(null) : null), !s && !S.drawing));
	if (s?.kind === 'part') path.append(sep(), crumb(D.partOf(o, s.id)?.name || 'Part', () => A.closeDrawing(), !S.drawing));
	if (s?.kind === 'repeat' || s?.kind === 'member') {
		const r = D.repeatOf(o, s.repeatId);
		path.append(sep(), crumb(`${r.name} ×${r.members.length}`, () => A.closeDrawing() && A.select({ kind: 'repeat', repeatId: r.id }), !S.drawing && s.kind === 'repeat'));
		if (s.kind === 'member') path.append(sep(), crumb(`${s.index + 1}`, () => A.closeDrawing(), !S.drawing));
	}
	if (S.drawing) path.append(sep(), crumb(D.formAt(o, S.drawing.ref)?.gen === 'revolve' ? 'Meridian' : 'Drawing', () => {}, true));
	if (S.held) path.append(h('span', { class: 'chip' }, 'Held attempt'));
	else if (S.make) path.append(h('span', { class: 'chip' }, { outline: 'Drawing an outline', rect: 'Drawing a rectangle', round: 'Drawing a round', turn: 'Turning', pierce: 'Piercing' }[S.make]));
	else if (o.uses > 1) path.append(h('span', { class: 'chip' }, `Shared ×${o.uses}`));
}

function renderLifecycle() {
	const pop = $('lifecycle-pop');
	pop.replaceChildren();
	const o = S.workspace === 'studio' ? obj() : null;
	const row = (level, title, line, fn, disabled) =>
		h(
			'button',
			{
				type: 'button',
				disabled,
				onclick: () => {
					pop.hidden = true;
					$('lifecycle-button').setAttribute('aria-expanded', 'false');
					fn();
				},
			},
			cap(level),
			h('b', {}, title),
			h('small', {}, line),
		);
	pop.append(h('h3', {}, o ? `Keep and leave · ${o.name}` : 'Keep and leave'));
	pop.append(row('landed', 'Save project', `Writes every accepted change in ${S.doc.project}. Undo still reaches back through this session.`, () => A.saveProject()));
	if (o) {
		pop.append(row('landed', 'Save snapshot to My Objects', `An immutable copy of ${o.name} joins My Objects. Later edits here do not change it.`, () => A.saveSnapshot()));
		pop.append(row('landed', 'Place a copy in World', 'A detached copy with fresh identities, beside this one. It will not follow later edits.', () => A.placeCopyInWorld()));
		pop.append(row('landed', 'Back to World', o.uses === 0 ? `${o.name} is placed where Studio was entered from, then World opens with it selected.` : 'World opens with this placement selected. Edits are already in the project; nothing is discarded.', () => A.toWorld()));
	}
	if (S.doc.library.length) {
		pop.append(h('div', { class: 'note' }, 'From My Objects'));
		for (const l of S.doc.library.slice(0, 3)) {
			pop.append(row('landed', `Open editable copy · ${l.name}`, `Snapshot of ${l.saved}. Opens a detached copy in Studio; the snapshot stays as saved.`, () => A.openLibraryCopy(l.id)));
		}
	}
	pop.append(h('div', { class: 'note' }, 'Leaving never discards. Accepted changes are already in the project; Save writes them. A held attempt must be accepted or discarded first.'));
}

// ---------------------------------------------------------------------------
// Rail

function renderRail() {
	const rail = $('rail');
	rail.replaceChildren();
	const studio = S.workspace === 'studio' && obj();
	const tool = (id, label, key) =>
		h('button', { type: 'button', class: `tool${S.tool === id && studio ? ' active' : ''}`, 'aria-pressed': String(S.tool === id), 'aria-label': `${label} (${key})`, title: `${label} · ${key}`, disabled: !studio, onclick: () => A.setTool(id), html: `${ICONS[id]}<kbd>${key}</kbd>` });
	rail.append(tool('select', 'Select', 'Q'), tool('move', 'Move', 'G'), tool('rotate', 'Rotate', 'R'), tool('scale', 'Size', 'S'));
	rail.append(h('span', { class: 'rule' }), h('span', { class: 'spacer' }));
	rail.append(
		h('button', { type: 'button', class: 'tool', title: 'Undo · ⌘Z', 'aria-label': 'Undo', onclick: () => A.undo(), html: ICONS.undo }),
		h('button', { type: 'button', class: 'tool', title: 'Redo · ⇧⌘Z', 'aria-label': 'Redo', onclick: () => A.redo(), html: ICONS.redo }),
	);
}

// ---------------------------------------------------------------------------
// Stage overlays

function renderStageOverlays() {
	const o = S.workspace === 'studio' ? obj() : null;
	const head = $('stage-head');
	head.replaceChildren();
	if (S.workspace === 'world') {
		const p = S.doc.world.find((w) => w.id === S.worldSel);
		head.append(h('small', {}, 'World · outside this study'), h('strong', {}, p ? obj(p.objectId).name : S.doc.project), h('em', {}, p ? 'Double-click or press Enter to edit it in Studio' : 'Choose a placement'));
	} else if (!o) {
		head.append(h('small', {}, 'Studio · new object'), h('strong', {}, 'Begin with a drawing'), h('em', {}, 'Click on the sheet to place anchors; click the first anchor to close.'));
	} else {
		const ev = evalOf(o);
		const nParts = o.parts.length;
		const nRep = o.repeats.length;
		const scope = S.drawing ? (D.formAt(o, S.drawing.ref).gen === 'revolve' ? 'Studio · meridian' : 'Studio · drawing') : S.sel ? `Studio · ${S.sel.kind === 'part' ? 'part' : S.sel.kind === 'member' ? 'repeat member' : 'repeat'}` : 'Studio · object';
		head.append(
			h('small', {}, scope),
			h('strong', {}, o.name),
			h('em', {}, o.kind === 'form' ? `Single ${o.parts[0].form.gen === 'revolve' ? 'turned' : 'pushed'} form` : `Assembly · ${nParts} part${nParts === 1 ? '' : 's'}${nRep ? `, ${nRep} repeat${nRep > 1 ? 's' : ''} (${ev.items.length - nParts} members)` : ''}${o.params.length ? ` · ${o.params.length} measures` : ''}`),
		);
	}
	renderNavTools();
	renderToggles();
	renderReading();
	renderSheetBar();
	renderHeld();
	renderShared();
	renderLast();
}

function renderNavTools() {
	const nav = $('nav-tools');
	nav.replaceChildren();
	const b = (icon, label, fn, pressed) => h('button', { type: 'button', title: label, 'aria-label': label, 'aria-pressed': pressed === undefined ? null : String(pressed), onclick: fn, html: ICONS[icon] });
	nav.append(b('frame', 'Frame selection · F', () => A.frameSelection()), b('ortho', 'Orthographic · Num 5', () => A.toggleOrtho(), S.cam.ortho), b('home', 'Frame object · Home', () => A.frameAll()));
	if (S.drawing) nav.append(b('face', S.facing ? 'Stand back · Esc or ⇧ Num 7' : 'Face the sheet · ⇧ Num 7', () => (S.facing ? A.standBack() : A.faceSheet()), S.facing));
}

function seg(label, options, current, fn, title) {
	return h(
		'div',
		{ class: 'seg', role: 'radiogroup', 'aria-label': label, title },
		h('span', {}, label),
		...options.map(([v, t]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(current === v), onclick: () => fn(v) }, t)),
	);
}

function renderToggles() {
	const t = $('stage-toggles');
	t.replaceChildren();
	if (S.workspace === 'world') return;
	t.append(
		seg('Light', [['workshop', 'Workshop'], ['world', 'World']], S.light, A.setLight, 'Workshop light is steady and neutral for judging form. World light previews the room’s light. Surface & Light owns both.'),
		seg('Context', [['mat', 'Mat'], ['world', 'World']], S.context, A.setContext, 'Mat isolates the object on a measured work mat. World shows its neighbours where it stands, as quiet context.'),
	);
}

function renderReading() {
	const r = $('reading');
	r.replaceChildren();
	if (S.workspace === 'world') return;
	const eff = effectiveReading();
	r.append(h('span', {}, 'Reading'));
	READINGS.forEach((name, i) => {
		const n = i + 1;
		r.append(
			h(
				'button',
				{
					type: 'button',
					role: 'radio',
					'aria-checked': String(S.reading === n),
					class: `${n <= eff ? 'lit' : ''} ${n > S.reading && n <= eff ? 'raised' : ''}`,
					title: ['Look: the object as it will be seen', 'Shape: drawings, Push and Turn marks', 'Measure: sizes and spans', 'Relate: measures, ties and repeats'][i] + (n > S.reading && n <= eff ? ' · raised by the current task' : ''),
					onclick: () => A.setReading(n),
				},
				h('i'),
				name,
			),
		);
	});
}

function renderSheetBar() {
	const bar = $('sheet-bar');
	bar.replaceChildren();
	const o = obj();
	if (S.workspace !== 'studio') return (bar.hidden = true);
	if (S.make && S.make !== 'pierce') {
		bar.hidden = false;
		const opt = (v, t, level) => h('button', { type: 'button', 'aria-pressed': String(S.sheet === v), onclick: () => A.setSheet(v), disabled: S.make === 'turn' && v !== 'standing' }, cap(level), ` ${t}`);
		const hint = { outline: 'Click anchors · click the first to close · Enter closes', rect: 'Press and drag a rectangle', round: 'Press at the centre, drag the radius', turn: 'Draw the half-profile beside the axis · start and end on the axis' }[S.make];
		bar.append(h('b', {}, 'Draw on'), opt('ground', 'Ground', 'landed'), opt('standing', 'Standing', 'landed'), opt('face', S.faceSheet ? 'On the face ✓' : 'On a face', 'bounded'), h('small', {}, hint), h('button', { type: 'button', onclick: () => A.setMake(null) }, 'Cancel · Esc'));
		return;
	}
	if (!S.drawing || !o) return (bar.hidden = true);
	bar.hidden = false;
	const form = editForm();
	const turned = form.gen === 'revolve';
	const anchors = turned ? form.meridian.length : form.outline.length;
	const sheet = turned ? 'Meridian half-sheet' : form.plane === 'plan' ? 'Ground sheet' : 'Standing sheet';
	const name = S.drawing.ref.kind === 'part' ? D.partOf(o, S.drawing.ref.id)?.name : `${D.repeatOf(o, S.drawing.ref.repeatId)?.name} (every member)`;
	bar.append(
		h('b', {}, sheet),
		h('small', {}, `${name} · ${anchors} anchors${form.holes?.length ? ` · ${form.holes.length} holes` : ''} · next key ${form.nextKey}`),
		...(S.make === 'pierce' ? [h('small', {}, '· Pierce: press and drag a hole')] : []),
		h('button', { type: 'button', 'aria-pressed': String(S.facing), onclick: () => (S.facing ? A.standBack() : A.faceSheet()) }, S.facing ? 'Stand back' : 'Face the sheet'),
		h('button', { type: 'button', onclick: () => A.closeDrawing() }, 'Done · Esc'),
	);
}

function renderHeld() {
	const el = $('held');
	el.replaceChildren();
	const hd = S.held;
	if (!hd) {
		el.hidden = true;
		return;
	}
	el.hidden = false;
	el.classList.toggle('valid', hd.valid);
	el.append(
		h('b', {}, hd.valid ? 'Held · now valid' : 'Held · not accepted'),
		h('p', {}, hd.valid ? 'Your fix makes the drawing valid. Accept records it as one change; Discard returns to the accepted drawing.' : `${D.issueMessage(hd.issues[0])} The accepted drawing (dashed) is unchanged. Keep adjusting, or discard the attempt (Esc · ⌘Z).`),
		h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', disabled: !hd.valid, onclick: () => A.acceptHeld() }, 'Accept'), h('button', { type: 'button', onclick: () => discardHeld() }, 'Discard')),
	);
}

function renderShared() {
	let el = $('shared-banner');
	const o = S.workspace === 'studio' ? obj() : null;
	if (!o || o.uses <= 1) {
		el?.remove();
		return;
	}
	if (!el) {
		el = h('div', { id: 'shared-banner', class: 'shared', role: 'status' });
		$('stage-stack').append(el);
	}
	el.replaceChildren(
		h('b', {}, `Shared by ${o.uses} placements`),
		h('p', {}, `All ${o.uses} placements use this one definition, so edits here are refused rather than silently changing the others.`),
		h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: () => A.makePlacementIndependent() }, cap('bounded'), ' Make this placement independent'), h('button', { type: 'button', disabled: true, title: 'Future: linked definitions' }, cap('future'), ' Edit all linked uses')),
	);
}

function renderLast() {
	const el = $('last-operation');
	const L = S.last;
	if (!L || S.modal || S.workspace !== 'studio') {
		el.hidden = true;
		return;
	}
	el.hidden = false;
	const open = el.open;
	el.replaceChildren();
	const input = h('input', { value: L.unit === '°' ? L.value.toFixed(1) : L.value.toFixed(3), 'aria-label': `${L.label} value` });
	const err = h('span', { class: 'err' });
	const form = h(
		'form',
		{
			onsubmit: (e) => {
				e.preventDefault();
				const v = parseValue(input.value, L.unit);
				if (v === null) return (err.textContent = 'Type a number.');
				if (!A.adjustLast(v)) err.textContent = 'Refused · the last change is as it was.';
			},
		},
		h('span', {}, L.label),
		input,
		h('span', {}, L.unit),
		h('button', { type: 'submit' }, 'Apply'),
		err,
	);
	el.append(h('summary', {}, cap('bounded'), ` Adjust last · ${L.label}`), form);
	el.open = open;
}

// ---------------------------------------------------------------------------
// Operation readout and exact values

export function showOperation(title, value, detail, err) {
	const el = $('operation');
	if (!title) {
		el.hidden = true;
		renderLast();
		return;
	}
	el.hidden = false;
	$('last-operation').hidden = true;
	el.replaceChildren(...[h('b', {}, title), value !== undefined ? h('span', { class: 'value' }, value) : null, detail ? h('span', { class: 'detail' }, detail) : null, err ? h('span', { class: 'err' }, err) : null].filter(Boolean));
}

export function parseValue(text, unit = 'm') {
	const t = String(text).trim().toLowerCase().replace(',', '.');
	const m = t.match(/^(-?\d*\.?\d+)\s*(mm|cm|m|°|deg)?$/);
	if (!m) return null;
	let v = parseFloat(m[1]);
	if (unit === 'm') {
		if (m[2] === 'mm') v /= 1000;
		else if (m[2] === 'cm') v /= 100;
	}
	return Number.isFinite(v) ? v : null;
}

let editing = null;
export function editValue(opts) {
	const box = $('dim-edit');
	const input = $('dim-input');
	editing = opts;
	box.hidden = false;
	box.classList.remove('refused');
	box.style.left = `${opts.x}px`;
	box.style.top = `${opts.y}px`;
	$('dim-unit').textContent = opts.unit || 'm';
	input.value = opts.unit === '' ? String(opts.value) : opts.value.toFixed(opts.unit === '°' ? 1 : 3);
	input.setAttribute('aria-label', `${opts.label}: exact value`);
	input.focus({ preventScroll: true });
	input.select();
	showOperation(opts.label, undefined, 'type a value · Enter applies · Esc cancels · mm, cm or m');
}

function closeEdit() {
	if (!editing) return;
	editing = null;
	$('dim-edit').hidden = true;
	showOperation(null);
}

function dimKey(e) {
	e.stopPropagation();
	if (e.key === 'Escape') {
		e.preventDefault();
		closeEdit();
		$('marks').focus({ preventScroll: true });
	}
	if (e.key === 'Enter') {
		e.preventDefault();
		const v = parseValue($('dim-input').value, editing?.unit || 'm');
		if (v === null) {
			$('dim-edit').classList.add('refused');
			return;
		}
		const opts = editing;
		const ok = opts.apply(v);
		if (ok === false) {
			$('dim-edit').classList.add('refused');
			return;
		}
		editing = null;
		$('dim-edit').hidden = true;
		showOperation(null);
		$('marks').focus({ preventScroll: true });
	}
}

// ---------------------------------------------------------------------------
// Make shelf

function renderMake() {
	const tiles = $('make-tiles');
	tiles.replaceChildren();
	const studio = S.workspace === 'studio';
	const o = obj();
	const tile = (id, label, level, fn, opts = {}) =>
		h('button', { type: 'button', class: 'tile', 'aria-pressed': opts.pressed === undefined ? String(S.make === id) : String(opts.pressed), disabled: !studio || opts.disabled, title: opts.title || label, onclick: fn }, cap(level), h('span', { html: ICONS[opts.icon || id] }), h('span', {}, label));
	const sep = () => h('span', { class: 'tile-sep', 'aria-hidden': 'true' });
	tiles.append(
		tile('outline', 'Outline', 'landed', () => A.setMake('outline'), { title: 'Draw an outline on a sheet, then Push it' }),
		tile('rect', 'Rectangle', 'landed', () => A.setMake('rect')),
		tile('round', 'Round', 'landed', () => A.setMake('round')),
		tile('turn', 'Turn', 'landed', () => A.setMake('turn'), { title: 'Draw a half-profile on a standing sheet and turn it about the axis' }),
		tile('pierce', 'Pierce', 'landed', () => A.setMake('pierce'), { disabled: !o, title: 'Press and drag a hole through a pushed drawing' }),
		sep(),
		tile('part', 'Part', o?.kind === 'form' ? 'bounded' : 'landed', () => A.addPart('box'), { pressed: false, disabled: !o, title: o?.kind === 'form' ? 'Add a part: the form becomes the first part of an assembly (one Undo)' : 'Add a block part' }),
		tile('repeat', 'Repeat', 'landed', () => A.repeatSelected(), { pressed: false, disabled: S.sel?.kind !== 'part', title: 'Repeat the selected part along a rail' }),
		sep(),
		tile('sweep', 'Sweep', 'future', () => {}, { pressed: false, disabled: true, title: 'Future: a drawing swept along a path' }),
		tile('loft', 'Loft', 'future', () => {}, { pressed: false, disabled: true, title: 'Future: a surface between sections' }),
	);
}

// ---------------------------------------------------------------------------
// Measures stick: lengths on a scale, counts on a rail, strings to what they drive.

let stickDrag = null;

let stickMeter = null;

function renderStick() {
	const body = $('stick');
	const hint = $('stick-hint');
	const o = S.workspace === 'studio' ? shownObj() : null;
	$('add-measure').disabled = !o;
	if (stickDrag) return;
	body.replaceChildren();
	S.stickX = new Map();
	if (!o) {
		hint.textContent = '';
		body.append(h('div', { class: 'stick-empty' }, S.workspace === 'world' ? 'Measures belong to an object. Edit an object in Studio to see them.' : 'Measures appear here once the object exists.'));
		return;
	}
	if (!o.params.length) {
		hint.textContent = 'Name a dimension to make it a measure';
		body.append(h('div', { class: 'stick-empty' }, 'No measures yet. Select a part and choose “Name this measure” beside any dimension: it becomes a measure at today’s value and nothing moves. Drag a measure onto another dimension to tie it.'));
		return;
	}
	hint.textContent = 'Drag a mark to change it · drag it up onto a dimension to tie';
	const rect = body.getBoundingClientRect();
	const W = Math.max(200, rect.width);
	const H = 92;
	const lengths = o.params.filter((p) => p.kind === 'length');
	const counts = o.params.filter((p) => p.kind === 'integer');
	const split = counts.length ? W * 0.72 : W - 10;
	const maxL = Math.max(0.5, ...lengths.map((p) => p.max));
	const scaleMax = Math.ceil(maxL * 10) / 10;
	const x0 = 12;
	const x1 = split - 16;
	const lx = (v) => x0 + (v / scaleMax) * (x1 - x0);
	const ns = 'http://www.w3.org/2000/svg';
	const s = document.createElementNS(ns, 'svg');
	s.setAttribute('viewBox', `0 0 ${W} ${H}`);
	s.setAttribute('role', 'group');
	s.setAttribute('aria-label', 'Measures');
	const el = (tag, attrs, parent = s) => {
		const e = document.createElementNS(ns, tag);
		for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
		parent.append(e);
		return e;
	};
	const baseY = 62;
	// Ruler numbers give way to a mark's "drives N" line, which says more.
	const axisLabels = [];
	const usesLabels = [];
	el('line', { x1: x0, x2: x1, y1: baseY, y2: baseY, stroke: '#1f3026', 'stroke-width': 1.4 });
	for (let v = 0; v <= scaleMax + 1e-9; v += 0.05) {
		const major = Math.abs(v * 10 - Math.round(v * 10)) < 1e-6;
		el('line', { x1: lx(v), x2: lx(v), y1: baseY, y2: baseY + (major ? 8 : 4), stroke: '#1f3026', 'stroke-width': 1 });
		if (major) axisLabels.push({ el: el('text', { x: lx(v), y: baseY + 19, 'text-anchor': 'middle', 'font-size': 9, fill: '#6d7b6e', 'font-family': 'ui-monospace,monospace' }), x: lx(v) - 8, w: 16, y: baseY + 19 });
		if (major) axisLabels.at(-1).el.textContent = v.toFixed(1);
	}
	el('text', { x: x1 + 4, y: baseY + 4, 'font-size': 9, fill: '#6d7b6e' }).textContent = 'm';
	const stage = $('stage').getBoundingClientRect();
	const toStage = (x) => rect.left + (x / W) * rect.width - stage.left;
	const markFor = (p, x, y, isCount, lane = 0, showUses = true, anchor = 'middle') => {
		const selected = S.measure === p.id;
		const g = el('g', { class: 'mark', tabindex: 0, role: 'slider', 'aria-label': p.name, 'aria-valuenow': p.value, 'aria-valuemin': p.min, 'aria-valuemax': p.max, 'aria-valuetext': D.fmtValue(p, p.value), transform: `translate(${x},${y})` });
		if (!isCount) el('line', { x1: lx(p.min) - x, x2: lx(p.max) - x, y1: 7, y2: 7, stroke: '#7d5fa8', 'stroke-width': selected ? 3 : 2, opacity: selected ? 0.55 : 0.22, 'stroke-linecap': 'round' }, g);
		if (lane > 0) el('line', { x1: 0, x2: 0, y1: -12, y2: -13 - lane * 18, stroke: '#7d5fa8', 'stroke-width': 1, 'stroke-dasharray': '2 2' }, g);
		el('path', { class: 'mark-head', d: isCount ? 'M-6,-6 h12 v12 h-12z' : 'M0,0 L-7,-11 L7,-11 Z', fill: selected ? '#7d5fa8' : '#e9e1f2', stroke: '#7d5fa8', 'stroke-width': 1.6 }, g);
		const label = el('text', { x: anchor === 'end' ? 8 : anchor === 'start' ? -8 : 0, y: isCount ? -12 : -16 - lane * 18, 'text-anchor': anchor, 'font-size': 11, fill: '#3d2c5e', 'font-weight': selected ? 700 : 500 }, g);
		label.textContent = `${p.name} ${p.kind === 'integer' ? p.value : p.value.toFixed(3)}`;
		const uses = o.bindings.filter((b) => (b.expr.kind === 'integer' ? b.expr.param === p.id : b.expr.terms.some((t) => t.param === p.id))).length;
		g.setAttribute('aria-description', uses ? `drives ${uses}` : 'unused');
		if (showUses) {
			el('text', { x: 0, y: 22, 'text-anchor': 'middle', 'font-size': 9, fill: '#7d5fa8' }, g).textContent = uses ? `drives ${uses}` : 'unused';
			usesLabels.push({ x: x - 20, w: 40, y: y + 22 });
		}
		g.addEventListener('pointerenter', () => {
			S.measureHover = p.id;
			emit('measure-hover');
			hooks.render();
		});
		g.addEventListener('pointerleave', () => {
			if (S.measureHover === p.id) S.measureHover = null;
			hooks.render();
		});
		g.addEventListener('pointerdown', (e) => startStickDrag(e, g, p, isCount, { lx, x0, x1, scaleMax, W, rect, countX: (n) => countX(n) }));
		g.addEventListener('keydown', (e) => stickKey(e, p));
		g.addEventListener('focus', () => {
			S.measureHover = p.id;
			hooks.render();
		});
		g.addEventListener('blur', () => {
			S.measureHover = null;
			hooks.render();
		});
		S.stickX.set(p.id, toStage(x));
		return g;
	};
	// Heads stay on the scale; labels of nearby lengths find room. Each label may
	// sit centred, hung left or hung right, in one of three lanes. A small bounded
	// search picks the layout with the lowest lanes and fewest hung labels where
	// no label covers another label or a leader, and no leader crosses a label.
	const sorted = [...lengths].sort((a, b) => a.value - b.value);
	const xs = sorted.map((p) => lx(p.value));
	const meter = (stickMeter ||= document.createElement('canvas').getContext('2d'));
	meter.font = `600 11px ${getComputedStyle(document.body).fontFamily}`;
	const ws = sorted.map((p) => meter.measureText(`${p.name} ${p.value.toFixed(3)}`).width + 8);
	const OPTIONS = [];
	for (const lane of [0, 1, 2]) for (const anchor of ['middle', 'end', 'start']) OPTIONS.push({ lane, anchor, cost: lane * 4 + (anchor === 'middle' ? 0 : 1) });
	const spanOf = (i, anchor) => {
		const x = xs[i];
		const w = ws[i];
		return anchor === 'middle' ? [x - w / 2, x + w / 2] : anchor === 'end' ? [x - w + 8, x + 8] : [x - 8, x + w - 8];
	};
	const placed = [];
	const fits = (i, o) => {
		const [a, b] = spanOf(i, o.anchor);
		if (a < 0 || b > split) return false;
		for (const q of placed) {
			if (q.lane === o.lane && !(b + 3 < q.a || a - 3 > q.b)) return false;
			if (q.lane > o.lane && q.x >= a - 2 && q.x <= b + 2) return false;
			if (o.lane > q.lane && xs[i] >= q.a - 2 && xs[i] <= q.b + 2) return false;
		}
		return true;
	};
	let best = { cost: Infinity, picks: null };
	let nodes = 0;
	const search = (i, cost, picks) => {
		if (cost >= best.cost || ++nodes > 20000) return;
		if (i === sorted.length) {
			best = { cost, picks: [...picks] };
			return;
		}
		for (const o of OPTIONS) {
			if (!fits(i, o)) continue;
			const [a, b] = spanOf(i, o.anchor);
			placed.push({ lane: o.lane, a, b, x: xs[i] });
			picks.push(o);
			search(i + 1, cost + o.cost, picks);
			picks.pop();
			placed.pop();
		}
	};
	search(0, 0, []);
	sorted.forEach((p, i) => {
		const pick = best.picks?.[i] || { lane: i % 3, anchor: 'middle' };
		const near = xs.some((q, j) => j !== i && Math.abs(q - xs[i]) < 48);
		markFor(p, xs[i], baseY - 1, false, pick.lane, !near, pick.anchor);
	});
	let countX = () => 0;
	if (counts.length) {
		const cx0 = split + 14;
		const cx1 = W - 14;
		const maxC = Math.max(...counts.map((p) => p.max));
		countX = (n) => cx0 + ((n - 1) / Math.max(1, maxC - 1)) * (cx1 - cx0);
		el('line', { x1: cx0, x2: cx1, y1: baseY, y2: baseY, stroke: '#1f3026', 'stroke-width': 1.4, 'stroke-dasharray': '1 5', 'stroke-linecap': 'round' });
		for (let n = 1; n <= maxC; n += 1) el('circle', { cx: countX(n), cy: baseY, r: 2.4, fill: '#1f3026' });
		axisLabels.push({ el: el('text', { x: cx0, y: baseY + 19, 'font-size': 9, fill: '#6d7b6e' }), x: cx0, w: 28, y: baseY + 19 });
		axisLabels.at(-1).el.textContent = 'count';
		counts.forEach((p, i) => markFor(p, countX(p.value), baseY - 12 - i * 26, true));
	}
	for (const a of axisLabels) {
		if (usesLabels.some((u) => a.x < u.x + u.w + 2 && a.x + a.w > u.x - 2 && Math.abs(a.y - u.y) < 11)) a.el.remove();
	}
	body.append(s);
}

function stickKey(e, p) {
	const step = p.kind === 'integer' ? 1 : e.shiftKey ? 0.001 : 0.005;
	let v = null;
	if (e.key === 'ArrowRight' || e.key === 'ArrowUp') v = p.value + step;
	if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') v = p.value - step;
	if (e.key === 'Enter') {
		e.preventDefault();
		A.selectMeasure(p.id);
		return;
	}
	if (v === null) return;
	e.preventDefault();
	e.stopPropagation();
	v = M.clamp(Math.round(v / step) * step, p.min, p.max);
	if (A.sharedBlocks()) return;
	A.setParam(p.id, v);
	requestAnimationFrame(() => document.querySelector(`.mark[aria-label="${p.name}"]`)?.focus());
}

function startStickDrag(e, g, p, isCount, geo) {
	e.preventDefault();
	e.stopPropagation();
	if (A.sharedBlocks()) return;
	if (S.held) return A.heldBlocks();
	const base = obj();
	g.setPointerCapture(e.pointerId);
	const y0 = e.clientY;
	const x0 = e.clientX;
	let last = null;
	let moved = false;
	stickDrag = { param: p.id };
	S.measure = p.id;
	const stage = $('stage').getBoundingClientRect();
	const move = (ev) => {
		const dy = y0 - ev.clientY;
		const sx = ((ev.clientX - geo.rect.left) / geo.rect.width) * geo.W;
		if (Math.abs(ev.clientX - x0) + Math.abs(dy) > 3) moved = true;
		if (dy > 28 && !isCount && ev.clientY < stage.bottom) {
			// Tie mode: the mark becomes a string the user carries onto a dimension.
			S.preview = null;
			last = null;
			S.tieDrag = { param: p.id, x: ev.clientX - stage.left, y: ev.clientY - stage.top, from: S.stickX.get(p.id) };
			showOperation(`Tie ${p.name}`, undefined, 'drop on a dimension of the selected part · Esc cancels');
			hooks.render();
			return;
		}
		if (isCount && dy > 28 && ev.clientY < stage.bottom) {
			S.tieDrag = { param: p.id, x: ev.clientX - stage.left, y: ev.clientY - stage.top, from: S.stickX.get(p.id) };
			showOperation(`Tie ${p.name}`, undefined, 'drop on a repeat count');
			hooks.render();
			return;
		}
		S.tieDrag = null;
		let v;
		if (isCount) {
			let best = p.min;
			for (let n = p.min; n <= p.max; n += 1) if (Math.abs(geo.countX(n) - sx) < Math.abs(geo.countX(best) - sx)) best = n;
			v = best;
		} else {
			v = ((sx - geo.lx(0)) / (geo.lx(geo.scaleMax) - geo.lx(0))) * geo.scaleMax;
			const step = (S.snap !== !!(ev.ctrlKey || ev.metaKey)) ? (ev.shiftKey ? 0.001 : 0.005) : 0;
			if (step) v = Math.round(v / step) * step;
			v = M.clamp(v, p.min, p.max);
		}
		last = D.setParamValue(base, p.id, v);
		S.preview = last.ok ? { obj: last.obj } : null;
		const nx = isCount ? geo.countX(v) : geo.lx(v);
		const tr = g.getAttribute('transform').match(/translate\(([^,]+),([^)]+)\)/);
		g.setAttribute('transform', `translate(${nx},${tr[2]})`);
		g.querySelector('text').textContent = `${p.name} ${D.fmtValue(p, v).replace(' m', '')}`;
		S.stickX.set(p.id, geo.rect.left + (nx / geo.W) * geo.rect.width - stage.left);
		showOperation(p.name, D.fmtValue(p, v), last.ok ? `range ${D.fmtValue(p, p.min)}–${D.fmtValue(p, p.max)} · one change on release` : undefined, last.ok ? undefined : last.message);
		hooks.render();
	};
	const up = (ev) => {
		g.removeEventListener('pointermove', move);
		g.removeEventListener('pointerup', up);
		g.removeEventListener('pointercancel', cancel);
		stickDrag = null;
		showOperation(null);
		const tie = S.tieDrag;
		S.tieDrag = null;
		S.preview = null;
		if (tie) {
			dropTie(p, ev);
			hooks.panels();
			hooks.render();
			return;
		}
		if (!moved) {
			A.selectMeasure(p.id);
			return;
		}
		if (last && last.ok && Math.abs(last.obj.params.find((q) => q.id === p.id).value - p.value) > 1e-12) {
			A.setParam(p.id, last.obj.params.find((q) => q.id === p.id).value);
		} else {
			if (last && !last.ok) refusal(last);
			hooks.panels();
			hooks.render();
		}
	};
	const cancel = () => {
		g.removeEventListener('pointermove', move);
		g.removeEventListener('pointerup', up);
		g.removeEventListener('pointercancel', cancel);
		stickDrag = null;
		S.tieDrag = null;
		S.preview = null;
		showOperation(null);
		hooks.panels();
		hooks.render();
	};
	g.addEventListener('pointermove', move);
	g.addEventListener('pointerup', up);
	g.addEventListener('pointercancel', cancel);
	hooks.render();
}

/** Drop a carried measure on a dimension: choose how it relates (intent is never guessed). */
function dropTie(p, ev) {
	const stage = $('stage').getBoundingClientRect();
	const x = ev.clientX - stage.left;
	const y = ev.clientY - stage.top;
	const hnd = hitHandle(x, y, (hd) => hd.port);
	if (!hnd) {
		toast(p.kind === 'integer' ? 'Drop a count on a repeat’s ×count handle.' : 'Drop the measure on a dimension of the selected part (select a part first).');
		return;
	}
	const o = obj();
	const t = hnd.port;
	if (p.kind === 'integer') {
		A.tieMeasure(p.id, t, hnd.value, 'match');
		return;
	}
	const target = { scope: t.scope, id: t.id, port: t.port };
	const current = hnd.value;
	const diff = current - p.value;
	const menu = h(
		'div',
		{ id: 'intent', class: 'intent', role: 'menu', style: `left:${x}px;top:${y}px` },
		h('b', {}, `${D.targetLabel(o, target)} and ${p.name}`),
		h('button', { type: 'button', role: 'menuitem', onclick: () => pick('follow') }, h('span', {}, 'Follow'), h('small', {}, `keeps today’s ${Math.abs(diff) < 0.0005 ? 'value' : `${diff > 0 ? '+' : '−'}${Math.abs(diff).toFixed(3)} m difference`} · nothing moves`)),
		h('button', { type: 'button', role: 'menuitem', onclick: () => pick('match') }, h('span', {}, 'Match exactly'), h('small', {}, `becomes ${p.value.toFixed(3)} m now${Math.abs(diff) > 0.0005 ? ' · it moves' : ''}`)),
		h('button', { type: 'button', role: 'menuitem', onclick: () => formula() }, h('span', {}, cap('bounded'), ' Formula…'), h('small', {}, `k × ${p.name} + c, still one measure`)),
		h('button', { type: 'button', role: 'menuitem', onclick: () => menu.remove() }, h('span', {}, 'Cancel'), h('small', {}, 'nothing is tied')),
	);
	const pick = (intent) => {
		menu.remove();
		A.tieMeasure(p.id, target, current, intent);
	};
	const formula = () => {
		menu.replaceChildren(
			h('b', {}, `${D.targetLabel(o, target)} =`),
			h(
				'form',
				{
					onsubmit: (e) => {
						e.preventDefault();
						const k = parseFloat(e.target.k.value);
						const c = parseValue(e.target.c.value);
						if (!Number.isFinite(k) || c === null) return;
						menu.remove();
						A.tieMeasure(p.id, target, current, 'formula', { k, c });
					},
				},
				h('input', { name: 'k', value: '1', 'aria-label': 'Multiplier', size: 4 }),
				` × ${p.name} + `,
				h('input', { name: 'c', value: diff.toFixed(3), 'aria-label': 'Offset in metres', size: 6 }),
				h('button', { type: 'submit' }, 'Tie'),
			),
		);
	};
	$('stage').append(menu);
	menu.querySelector('button').focus();
	emit('tie-dropped');
}

// ---------------------------------------------------------------------------
// Parts tree

function renderTree() {
	const tree = $('tree');
	tree.replaceChildren();
	if (S.workspace === 'world') {
		$('parts-count').textContent = `${S.doc.world.length} placements`;
		for (const w of S.doc.world) {
			const o = obj(w.objectId);
			tree.append(h('button', { type: 'button', role: 'treeitem', 'aria-selected': String(S.worldSel === w.id), onclick: () => A.selectPlacement(w.id), ondblclick: () => A.stepIn() }, h('span', { class: 'glyph', html: o.kind === 'form' ? ICONS.formGlyph : ICONS.assembly }), o.name, h('small', {}, o.uses > 1 ? `shared ×${o.uses}` : '')));
		}
		return;
	}
	const o = shownObj();
	if (!o) {
		$('parts-count').textContent = '';
		tree.append(h('div', { class: 'note' }, 'Nothing yet. The first closed drawing becomes the object.'));
		return;
	}
	const ev = evalOf(o);
	$('parts-count').textContent = o.kind === 'form' ? 'single form' : `${o.parts.length + ev.items.length - o.parts.length} items`;
	const s = S.sel;
	tree.append(h('button', { type: 'button', role: 'treeitem', 'aria-selected': String(!s), onclick: () => A.select(null) }, h('span', { class: 'glyph', html: o.kind === 'form' ? ICONS.formGlyph : ICONS.assembly }), o.name, h('small', {}, o.kind === 'form' ? 'form' : 'assembly')));
	const tied = (scope, id) => o.bindings.some((b) => b.target.id === id && (b.target.scope === scope || (scope === 'repeat' && b.target.scope === 'template')));
	for (const p of o.parts) {
		tree.append(
			h(
				'button',
				{ type: 'button', role: 'treeitem', class: 'child', 'aria-selected': String(s?.kind === 'part' && s.id === p.id), onclick: () => A.select({ kind: 'part', id: p.id }), ondblclick: () => A.openDrawing({ kind: 'part', id: p.id }) },
				h('span', { class: 'glyph', html: ICONS.part3, style: `color:${finishCss(p.finish)}` }),
				p.name,
				tied('part', p.id) ? h('span', { class: 'glyph tie', html: ICONS.tie, title: 'Driven by a measure' }) : null,
				h('small', {}, p.form.gen === 'revolve' ? 'turned' : p.form.holes?.length ? 'pierced' : 'pushed'),
			),
		);
	}
	for (const r of o.repeats) {
		const hidden = r.members.filter((m) => m.suppressed).length;
		tree.append(
			h(
				'button',
				{ type: 'button', role: 'treeitem', class: 'child', 'aria-selected': String(s?.kind === 'repeat' && s.repeatId === r.id), 'aria-expanded': String(s?.repeatId === r.id), onclick: () => A.select({ kind: 'repeat', repeatId: r.id }), ondblclick: () => A.openDrawing({ kind: 'template', repeatId: r.id }) },
				h('span', { class: 'glyph', html: ICONS.repGlyph }),
				`${r.name} ×${r.members.length}`,
				tied('repeat', r.id) ? h('span', { class: 'glyph tie', html: ICONS.tie, title: 'Driven by a measure' }) : null,
				h('small', {}, hidden ? `${hidden} hidden` : 'repeat'),
			),
		);
		if (s?.repeatId === r.id) {
			r.members.forEach((m, i) => {
				tree.append(
					h(
						'button',
						{ type: 'button', role: 'treeitem', class: `grandchild${m.suppressed ? ' hidden-member' : ''}`, 'aria-selected': String(s.kind === 'member' && s.index === i), onclick: () => A.select({ kind: 'member', repeatId: r.id, index: i }) },
						`${r.name} ${i + 1}`,
						h('small', {}, S.reveal ? m.id : m.suppressed ? 'hidden' : ''),
					),
				);
			});
		}
	}
}

function finishCss(id) {
	const c = D.finishById(id).color;
	return `rgb(${c.map((x) => Math.round(x * 255)).join(',')})`;
}

// ---------------------------------------------------------------------------
// Properties

function section(title, aside, ...children) {
	return h('div', { class: 'section' }, h('h3', {}, title, aside ? h('small', {}, aside) : null), ...children);
}

function numInput(value, opts) {
	const input = h('input', { value: opts.deg ? value.toFixed(1) : value.toFixed(3), 'aria-label': opts.label, class: opts.driven ? 'driven' : '', title: opts.title, disabled: opts.disabled, inputmode: 'decimal' });
	input.addEventListener('keydown', (e) => {
		e.stopPropagation();
		if (e.key === 'Enter') input.blur();
		if (e.key === 'Escape') {
			input.value = opts.deg ? value.toFixed(1) : value.toFixed(3);
			input.blur();
		}
	});
	input.addEventListener('change', () => {
		const v = parseValue(input.value, opts.deg ? '°' : 'm');
		if (v === null || Math.abs(v - value) < 1e-9) {
			input.value = opts.deg ? value.toFixed(1) : value.toFixed(3);
			return;
		}
		const ok = opts.apply(v);
		if (ok === false) input.classList.add('refused');
	});
	return input;
}

function renderProperties() {
	const props = $('properties');
	props.replaceChildren();
	const ctx = $('props-context');
	if (S.workspace === 'world') {
		ctx.textContent = 'placement';
		return worldProperties(props);
	}
	const o = shownObj();
	if (!o) {
		ctx.textContent = 'new object';
		props.append(
			h('div', { class: 'identity' }, h('div', {}, h('strong', {}, 'New object'), h('small', {}, 'Nothing is written until the first drawing closes'))),
			section('Begin', null, h('p', { class: 'note' }, 'Choose a sheet above the Stage, then draw. Ground drawings rise when pushed; Standing drawings push toward you; Turn draws a half-profile and turns it.'), h('div', { class: 'btns' }, h('button', { type: 'button', onclick: () => A.setMake('outline') }, 'Outline'), h('button', { type: 'button', onclick: () => A.setMake('rect') }, 'Rectangle'), h('button', { type: 'button', onclick: () => A.setMake('round') }, 'Round'), h('button', { type: 'button', onclick: () => A.setMake('turn') }, 'Turn'))),
		);
		return;
	}
	if (S.measure && o.params.some((p) => p.id === S.measure)) {
		ctx.textContent = 'measure';
		return measureProperties(props, o);
	}
	if (S.drawing) {
		ctx.textContent = 'drawing';
		return drawingProperties(props, o);
	}
	const s = S.sel;
	if (s?.kind === 'part') {
		ctx.textContent = 'part';
		return partProperties(props, o, s.id);
	}
	if (s?.kind === 'repeat' || s?.kind === 'member') {
		ctx.textContent = s.kind === 'member' ? 'repeat member' : 'repeat';
		return repeatProperties(props, o, s);
	}
	ctx.textContent = o.kind === 'form' ? 'object · single form' : 'object · assembly';
	objectProperties(props, o);
}

function worldProperties(props) {
	const p = S.doc.world.find((w) => w.id === S.worldSel);
	if (!p) return props.append(h('p', { class: 'note' }, 'Choose a placement in World.'));
	const o = obj(p.objectId);
	props.append(
		h('div', { class: 'identity' }, h('div', {}, h('strong', {}, o.name), h('small', {}, `Placement ${p.id} · definition ${o.id}`))),
		section('Placement', 'World owns this', h('div', { class: 'row three' }, h('span', {}, 'Position'), ...p.pos.map((x, i) => h('output', { class: `axis-${'xyz'[i]}` }, x.toFixed(3)))), h('div', { class: 'row' }, h('span', {}, 'Turn'), h('output', {}, `${((p.yaw * 180) / Math.PI).toFixed(1)}°`))),
		section('Definition', o.uses > 1 ? `shared by ${o.uses}` : null, h('p', { class: 'note' }, o.uses > 1 ? 'Both placements use one definition. Studio will refuse edits until you make this placement independent.' : 'Edits in Studio change this object wherever it is used.'), h('div', { class: 'btns' }, h('button', { type: 'button', onclick: () => A.stepIn() }, 'Edit in Studio · Enter'))),
		historySection(),
	);
}

function identity(o) {
	const input = h('input', { value: o.name, 'aria-label': 'Object name' });
	input.addEventListener('keydown', (e) => {
		e.stopPropagation();
		if (e.key === 'Enter') input.blur();
	});
	input.addEventListener('change', () => A.renameObject(input.value));
	return h('div', { class: 'identity' }, h('div', { style: 'flex:1' }, input, h('small', {}, `${o.kind === 'form' ? 'Single form' : 'Assembly'} · ${o.id}${o.uses > 1 ? ` · shared ×${o.uses}` : o.uses === 0 ? ' · not yet placed' : ''}`)));
}

function objectProperties(props, o) {
	const ev = evalOf(o);
	props.append(identity(o));
	if (o.kind === 'form') {
		const part = o.parts[0];
		props.append(formSection(o, { kind: 'part', id: part.id }, ev.items[0]));
		props.append(finishSection(part.finish));
		props.append(section('Compose', null, h('p', { class: 'note' }, 'Adding a part makes this an assembly: the form becomes its first part under a fresh part identity. One change, one Undo.'), h('div', { class: 'btns' }, h('button', { type: 'button', onclick: () => A.addPart('box') }, cap('bounded'), ' Add a part'))));
	} else {
		props.append(section('Recipe', 'how it is made', h('ul', { class: 'recipe' }, ...D.recipe(o).map((l) => h('li', { class: l.param ? 'param' : '' }, l.text)))));
	}
	props.append(lightSection());
	props.append(historySection());
}

function formSection(o, ref, item) {
	const form = item.form;
	const turned = form.gen === 'revolve';
	const b = item.mesh.bounds;
	const what = turned ? `Turned about ${form.axis.toUpperCase()} · ${form.meridian.length} anchors` : `Pushed ${form.plane === 'plan' ? 'Ground' : 'Standing'} drawing · ${form.outline.length} anchors${form.holes?.length ? ` · ${form.holes.length} holes` : ''}`;
	const thumb = drawingThumb(form, () => A.openDrawing(ref));
	const rows = [thumb, h('p', { class: 'note' }, what)];
	if (!turned) {
		const axis = form.plane === 'plan' ? 'y' : 'z';
		const bind = ref.kind === 'part' ? D.bindingFor(o, 'part', ref.id, `size-${axis}`) : D.bindingFor(o, 'template', ref.repeatId, `size-${axis}`);
		const depth = form.extent * form.scale[axis === 'y' ? 1 : 2];
		rows.push(h('div', { class: 'row' }, h('span', {}, 'Push depth'), numInput(depth, { label: 'Push depth', driven: !!bind, title: bind ? `${D.paramName(o, bind)} drives this` : 'Depth along the sheet normal · E', apply: (v) => A.setExtentValue(ref, v) }), bind ? knotButton(o, bind) : h('span', {}, 'm')));
	}
	rows.push(h('div', { class: 'btns' }, h('button', { type: 'button', onclick: () => A.openDrawing(ref) }, turned ? 'Edit meridian · Enter' : 'Edit drawing · Enter'), !turned ? h('button', { type: 'button', onclick: () => A.setMake('pierce') }, 'Pierce') : null));
	return section(turned ? 'Turned form' : 'Pushed form', `${(b.max[0] - b.min[0]).toFixed(3)} × ${(b.max[1] - b.min[1]).toFixed(3)} × ${(b.max[2] - b.min[2]).toFixed(3)}`, ...rows);
}

function drawingThumb(form, onClick) {
	const c = h('canvas', { class: 'drawing-thumb', width: 560, height: 208, title: 'Open the drawing', role: 'button', tabindex: 0, 'aria-label': 'Open the drawing' });
	c.addEventListener('click', onClick);
	c.addEventListener('keydown', (e) => {
		if (e.key === 'Enter') {
			e.stopPropagation();
			onClick();
		}
	});
	requestAnimationFrame(() => {
		const g = c.getContext('2d');
		const list = form.gen === 'revolve' ? form.meridian : form.outline;
		const ring = G.ringOf(list).points;
		const all = [...ring, ...(form.holes || []).flatMap((hh) => hh.outline.map((a) => [a.u, a.v]))];
		if (form.gen === 'revolve') for (const p of ring) all.push([-p[0], p[1]]);
		const us = all.map((p) => p[0]);
		const vs = all.map((p) => p[1]);
		const u0 = Math.min(...us);
		const u1 = Math.max(...us);
		const v0 = Math.min(...vs);
		const v1 = Math.max(...vs);
		const s = Math.min(500 / (u1 - u0 || 1), 170 / (v1 - v0 || 1));
		const flip = form.gen === 'revolve' || form.plane === 'elevation';
		const X = (u) => 280 + (u - (u0 + u1) / 2) * s;
		const Y = (v) => 104 + (flip ? -1 : 1) * (v - (v0 + v1) / 2) * s;
		g.lineWidth = 2;
		g.strokeStyle = '#1f3026';
		g.fillStyle = '#e8e4d7';
		const loop = (pts, fill) => {
			g.beginPath();
			pts.forEach(([u, v], i) => (i ? g.lineTo(X(u), Y(v)) : g.moveTo(X(u), Y(v))));
			g.closePath();
			if (fill) g.fill();
			g.stroke();
		};
		if (form.gen === 'revolve') {
			g.setLineDash([6, 5]);
			loop(ring.map(([u, v]) => [-u, v]), false);
			g.setLineDash([12, 4, 2, 4]);
			g.beginPath();
			g.moveTo(X(0), Y(v0) + 8 * (flip ? 1 : -1));
			g.lineTo(X(0), Y(v1) - 8 * (flip ? 1 : -1));
			g.stroke();
			g.setLineDash([]);
		}
		loop(ring, true);
		g.fillStyle = '#fbf9f3';
		for (const hh of form.holes || []) loop(hh.outline.map((a) => [a.u, a.v]), true);
		g.fillStyle = '#f4f1e7';
		for (const a of list) {
			g.beginPath();
			if (a.smooth) g.arc(X(a.u), Y(a.v), 5, 0, Math.PI * 2);
			else g.rect(X(a.u) - 4.5, Y(a.v) - 4.5, 9, 9);
			g.fill();
			g.stroke();
		}
	});
	return c;
}

function knotButton(o, b) {
	return h('button', { type: 'button', class: 'knot', title: `${D.affineWords(o, b.expr)} · click to read this measure`, onclick: () => A.selectMeasure(b.expr.kind === 'integer' ? b.expr.param : b.expr.terms[0].param) }, h('span', { html: ICONS.tie, class: 'glyph', style: 'width:12px;height:12px' }), D.paramName(o, b));
}

function nameButton(target, value) {
	return h('button', { type: 'button', class: 'knot', title: 'Name this measure: it becomes a measure at today’s value; nothing moves', onclick: () => A.nameMeasure(target, value) }, '+ name');
}

function partProperties(props, o, id) {
	const part = D.partOf(o, id);
	if (!part) return;
	const ev = evalOf(o);
	const item = ev.items.find((it) => it.key === id);
	const ref = { kind: 'part', id };
	props.append(h('div', { class: 'identity' }, h('div', {}, h('strong', {}, part.name), h('small', {}, `Part ${id}`))));
	const rows = [];
	const axisRow = (label, which) => {
		const cells = ['x', 'y', 'z'].map((axis, i) => {
			const port = which === 'pos' ? `position-${axis}` : null;
			const b = port ? D.bindingFor(o, 'part', id, port) : null;
			const value = which === 'pos' ? item.pos[i] : (part.rot[i] * 180) / Math.PI;
			return numInput(value, { label: `${label} ${axis.toUpperCase()}`, deg: which === 'rot', driven: !!b, title: b ? `${D.paramName(o, b)} drives this (${D.affineWords(o, b.expr)}) · typing drives ${D.paramName(o, b)}` : null, apply: (v) => A.setPoseValue(id, which, axis, v) });
		});
		return h('div', { class: 'row three' }, h('span', {}, label), ...cells);
	};
	rows.push(axisRow('Position', 'pos'), axisRow('Rotation °', 'rot'));
	const b = item.mesh.bounds;
	for (const [axis, i, word] of [
		['x', 0, 'Width'],
		['y', 1, 'Height'],
		['z', 2, 'Depth'],
	]) {
		const bind = D.bindingFor(o, 'part', id, `size-${axis}`);
		const size = b.max[i] - b.min[i];
		rows.push(h('div', { class: 'row' }, h('span', { class: `axis-${axis}` }, word), numInput(size, { label: `Size ${word}`, driven: !!bind, title: bind ? `${D.paramName(o, bind)} drives this` : 'Proportional Size: scales the drawing, keeps its keys', apply: (v) => A.setSizeValue(ref, axis, v) }), bind ? knotButton(o, bind) : nameButton({ scope: 'part', id, port: `size-${axis}` }, size)));
	}
	const liftBind = D.bindingFor(o, 'part', id, 'position-y');
	rows.push(h('div', { class: 'row' }, h('span', {}, 'Lift'), h('output', {}, item.pos[1].toFixed(3)), liftBind ? knotButton(o, liftBind) : nameButton({ scope: 'part', id, port: 'position-y' }, item.pos[1])));
	props.append(section('Placement and size', 'in the object', ...rows));
	props.append(formSection(o, ref, item));
	props.append(finishSection(part.finish));
	props.append(tiesSection(o, (t) => t.scope === 'part' && t.id === id));
	props.append(section('Part', null, h('div', { class: 'btns' }, h('button', { type: 'button', onclick: () => A.duplicateSelected() }, 'Duplicate · ⇧D'), h('button', { type: 'button', onclick: () => A.repeatSelected() }, 'Repeat…'), h('button', { type: 'button', onclick: () => A.removeSelected() }, 'Delete · ⌫'))));
}

function tiesSection(o, filter) {
	const ties = o.bindings.filter((b) => filter(b.target));
	if (!ties.length) return section('Ties', null, h('p', { class: 'note' }, 'Placed by hand. Name a dimension to make it a measure, or drag a measure from the stick onto one of its dimensions.'));
	return section(
		'Ties',
		`${ties.length}`,
		...ties.map((b) => h('div', { class: 'row' }, h('span', {}, D.PORT_WORDS[b.target.port]), h('output', { style: 'color:var(--relate);text-align:left' }, `= ${D.affineWords(o, b.expr)}`), h('button', { type: 'button', class: 'knot', onclick: () => A.untie(b.id), title: 'Make independent: keeps today’s value, removes the tie' }, 'Untie'))),
	);
}

function finishSection(current) {
	return section(
		'Finish',
		D.finishById(current).name,
		h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Finish' }, ...D.FINISHES.map((f) => h('button', { type: 'button', class: 'swatch', role: 'radio', 'aria-checked': String(f.id === current), 'aria-pressed': String(f.id === current), 'aria-label': f.name, title: `${f.name} · Surface & Light owns materials`, style: `background:${finishCss(f.id)}`, onclick: () => A.setFinish(f.id) }))),
		h('p', { class: 'note' }, 'A Finish names a material from Surface & Light. Studio assigns it per part; it does not author materials.'),
	);
}

function lightSection() {
	return section('Appearance', 'T2 owns light and material', h('p', { class: 'note' }, `Light: ${S.light === 'workshop' ? 'Workshop — steady, neutral, for judging form.' : 'World — the room’s sun and sky, for judging the object in place.'} Context: ${S.context === 'mat' ? 'Mat, measured and isolated.' : 'World neighbours, quiet.'}`));
}

function historySection() {
	const h0 = S.history;
	const from = Math.max(0, h0.entries.length - 7);
	const list = h('ol', { class: 'history', start: from + 1 });
	h0.entries.slice(from).forEach((e, i) => {
		const idx = from + i;
		list.append(h('li', { class: idx === h0.cursor - 1 ? 'current' : idx >= h0.cursor ? 'future' : '' }, e.label, h('small', {}, e.scope)));
	});
	if (!h0.entries.length) list.append(h('li', {}, 'No changes yet in this session.'));
	return section('History', `${h0.cursor} / ${h0.entries.length} · one entry per accepted change`, list, h('div', { class: 'btns' }, h('button', { type: 'button', disabled: !h0.cursor && !S.held, onclick: () => A.undo() }, 'Undo · ⌘Z'), h('button', { type: 'button', disabled: h0.cursor >= h0.entries.length, onclick: () => A.redo() }, 'Redo · ⇧⌘Z')));
}

function repeatProperties(props, o, s) {
	const r = D.repeatOf(o, s.repeatId);
	if (!r) return;
	const ev = evalOf(o);
	const items = ev.items.filter((it) => it.ref.repeatId === r.id);
	const countBind = D.bindingFor(o, 'repeat', r.id, 'count');
	const spacingBind = D.bindingFor(o, 'repeat', r.id, 'spacing');
	const liftBind = D.bindingFor(o, 'repeat', r.id, 'origin-y');
	props.append(h('div', { class: 'identity' }, h('div', {}, h('strong', {}, s.kind === 'member' ? `${r.name} ${s.index + 1}` : `${r.name} ×${r.members.length}`), h('small', {}, s.kind === 'member' ? `Member ${r.members[s.index].id} of ${r.id}` : `Repeat ${r.id}`))));
	const count = h('input', { value: String(r.members.length), 'aria-label': 'Count', class: countBind ? 'driven' : '', inputmode: 'numeric' });
	count.addEventListener('keydown', (e) => {
		e.stopPropagation();
		if (e.key === 'Enter') count.blur();
	});
	count.addEventListener('change', () => {
		const n = parseInt(count.value, 10);
		if (Number.isFinite(n) && n !== r.members.length) A.setRepeat(r.id, { count: n });
	});
	const spacing = spacingBind ? h('output', {}, (D.exprValue(spacingBind.expr, ev.values)).toFixed(3)) : numInput(r.spacing, { label: 'Spacing', apply: (v) => A.setRepeat(r.id, { spacing: v }) });
	props.append(
		section(
			'Rail',
			`along ${r.axis.toUpperCase()}`,
			h('div', { class: 'row' }, h('span', {}, 'Count'), count, countBind ? knotButton(o, countBind) : nameButton({ scope: 'repeat', id: r.id, port: 'count' }, r.members.length)),
			h('div', { class: 'row' }, h('span', {}, 'Spacing'), spacing, spacingBind ? knotButton(o, spacingBind) : nameButton({ scope: 'repeat', id: r.id, port: 'spacing' }, r.spacing)),
			h('div', { class: 'row' }, h('span', {}, 'Lift'), h('output', {}, items[0]?.pos[1].toFixed(3) ?? '—'), liftBind ? knotButton(o, liftBind) : h('span')),
			h('div', { class: 'row' }, h('span', {}, 'Axis'), h('div', { class: 'seg', style: 'background:#e4e9dc;color:#1f3026;justify-self:start' }, ...['x', 'y', 'z'].map((a) => h('button', { type: 'button', 'aria-pressed': String(r.axis === a), onclick: () => r.axis !== a && A.setRepeat(r.id, { axis: a }) }, a.toUpperCase()))), h('span')),
			h('p', { class: 'note' }, 'New slots get fresh identities. Lowering the count retires the last slots for good: raising it again mints new ones.'),
		),
	);
	const members = h('div', { class: 'members' });
	r.members.forEach((m, i) => {
		members.append(
			h(
				'button',
				{ type: 'button', class: m.suppressed ? 'hidden-member' : '', 'aria-pressed': String(s.kind === 'member' && s.index === i), title: `${m.id}${m.suppressed ? ' · hidden' : ''} · double-click to ${m.suppressed ? 'show' : 'hide'}`, onclick: () => A.select({ kind: 'member', repeatId: r.id, index: i }), ondblclick: () => A.setMemberHidden(r.id, i, !m.suppressed) },
				S.reveal ? m.id.replace(/^(member|m)-/, '') : String(i + 1),
			),
		);
	});
	const sel = s.kind === 'member' ? r.members[s.index] : null;
	props.append(
		section(
			'Members',
			`${r.members.filter((m) => m.suppressed).length} hidden`,
			members,
			h(
				'div',
				{ class: 'btns' },
				sel ? h('button', { type: 'button', onclick: () => A.setMemberHidden(r.id, s.index, !sel.suppressed) }, sel.suppressed ? 'Show slot' : 'Hide slot') : null,
				sel && !sel.suppressed ? h('button', { type: 'button', onclick: () => A.releaseMember(r.id, s.index) }, 'Release as own part') : null,
				h('button', { type: 'button', 'aria-pressed': String(S.reveal), onclick: () => A.toggleReveal() }, cap('bounded'), S.reveal ? ' Hide identities' : ' Reveal identities'),
			),
		),
	);
	props.append(formSection(o, { kind: 'template', repeatId: r.id }, items[0]));
	props.append(finishSection(r.template.finish));
	props.append(tiesSection(o, (t) => (t.scope === 'repeat' || t.scope === 'template') && t.id === r.id));
	props.append(section('Repeat', null, h('div', { class: 'btns' }, h('button', { type: 'button', onclick: () => A.select({ kind: 'repeat', repeatId: r.id }) || A.removeSelected() }, 'Remove repeat'))));
}

function drawingProperties(props, o) {
	const form = editForm();
	const turned = form.gen === 'revolve';
	const list = turned ? form.meridian : form.outline;
	const ref = S.drawing.ref;
	const name = ref.kind === 'part' ? D.partOf(o, ref.id)?.name : D.repeatOf(o, ref.repeatId)?.name;
	props.append(h('div', { class: 'identity' }, h('div', {}, h('strong', {}, `${turned ? 'Meridian' : 'Drawing'} · ${name}`), h('small', {}, `${list.length} anchors · keys are kept through every edit · next key ${form.nextKey}`))));
	const keys = [...S.drawing.anchors];
	if (keys.length === 1) {
		const a = list.find((x) => x.key === keys[0]);
		if (a) {
			const setUV = (axis, v) => {
				const f = D.clone(form);
				const l = turned ? f.meridian : f.outline;
				l.find((x) => x.key === a.key)[axis] = v;
				return applyDrawing(f, `Anchor ${a.key} ${axis.toUpperCase()} ${v.toFixed(3)} m`);
			};
			props.append(
				section(
					`Anchor ${a.key}`,
					a.smooth ? 'smooth' : 'corner',
					h('div', { class: 'row' }, h('span', {}, turned ? 'Radius (U)' : 'U'), numInput(a.u, { label: 'U', apply: (v) => setUV('u', v) }), h('span', {}, 'm')),
					h('div', { class: 'row' }, h('span', {}, turned ? 'Height (V)' : 'V'), numInput(a.v, { label: 'V', apply: (v) => setUV('v', v) }), h('span', {}, 'm')),
					h('div', { class: 'btns' }, h('button', { type: 'button', onclick: () => toggleSmooth(a.key) }, a.smooth ? 'Make corner' : 'Make smooth'), h('button', { type: 'button', onclick: () => deleteSelectionInDrawing() }, 'Remove anchor · ⌫')),
				),
			);
		}
	} else if (keys.length > 1) {
		props.append(section(`${keys.length} anchors`, 'move together', h('p', { class: 'note' }, 'Drag any of them, or nudge with the arrow keys (5 mm, Shift 1 mm). ⌫ removes them.')));
	} else if (S.drawing.hole) {
		const hole = form.holes.find((x) => x.key === S.drawing.hole);
		if (hole) props.append(section(`Hole ${hole.key}`, `${hole.outline.length} anchors`, h('p', { class: 'note' }, 'Drag its centre to move it whole. Its margins and size are typed on the Stage. ⌫ removes it.')));
	} else {
		props.append(section('Editing', null, h('p', { class: 'note' }, 'Drag anchors and edges. Pull a new anchor out of a straight edge. Double-click an anchor for a smooth curve. Span dimensions slide everything beyond the split line; Size (outside the drawing) scales proportionally.')));
	}
	const item = evalOf(o).items.find((it) => (ref.kind === 'part' ? it.key === ref.id : it.ref.repeatId === ref.repeatId));
	const sc = item?.form.scale || [1, 1, 1];
	if (sc.some((x) => Math.abs(x - 1) > 1e-6)) {
		props.append(section('Size', 'after the drawing', h('p', { class: 'note' }, `The drawing shows source values. Size then scales it ×${sc.map((x) => x.toFixed(2)).join(' × ')}${item && o.bindings.some((b) => (b.target.id === (ref.id || ref.repeatId)) && b.target.port.startsWith('size')) ? ', driven by a measure' : ''}.`)));
	}
	if (!turned) {
		const holes = form.holes || [];
		props.append(section('Holes', `${holes.length} of 8`, h('div', { class: 'members' }, ...holes.map((hh) => h('button', { type: 'button', 'aria-pressed': String(S.drawing.hole === hh.key), onclick: () => { S.drawing.hole = hh.key; S.drawing.anchors.clear(); hooks.panels(); hooks.render(); } }, String(hh.key)))), h('div', { class: 'btns' }, h('button', { type: 'button', 'aria-pressed': String(S.make === 'pierce'), onclick: () => A.setMake('pierce') }, S.make === 'pierce' ? 'Piercing · Esc stops' : 'Pierce a hole'))));
	} else {
		props.append(section('Turning', `about ${form.axis.toUpperCase()}`, h('div', { class: 'row' }, h('span', {}, 'Seam'), h('output', {}, `${Math.round(((form.seam || 0) * 180) / Math.PI)}°`), h('span')), h('p', { class: 'note' }, 'The meridian stays beside the axis; an anchor dragged across it is held, not accepted.')));
	}
	props.append(section('Sheet', null, h('div', { class: 'btns' }, h('button', { type: 'button', 'aria-pressed': String(S.facing), onclick: () => (S.facing ? A.standBack() : A.faceSheet()) }, S.facing ? 'Stand back' : 'Face the sheet · ⇧ Num 7'), h('button', { type: 'button', onclick: () => A.closeDrawing() }, 'Done · Esc'))));
}

function measureProperties(props, o) {
	const p = o.params.find((q) => q.id === S.measure);
	const uses = o.bindings.filter((b) => (b.expr.kind === 'integer' ? b.expr.param === p.id : b.expr.terms.some((t) => t.param === p.id)));
	const name = h('input', { value: p.name, 'aria-label': 'Measure name' });
	name.addEventListener('keydown', (e) => {
		e.stopPropagation();
		if (e.key === 'Enter') name.blur();
	});
	name.addEventListener('change', () => name.value.trim() && A.setParamMeta(p.id, { name: name.value.trim() }));
	props.append(h('div', { class: 'identity' }, h('div', { style: 'flex:1' }, name, h('small', {}, `${p.kind === 'integer' ? 'Whole-number measure' : 'Length measure'} · ${p.id}`))));
	const isInt = p.kind === 'integer';
	const valueInput = isInt ? (() => {
		const i = h('input', { value: String(p.value), 'aria-label': 'Value', inputmode: 'numeric' });
		i.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') i.blur(); });
		i.addEventListener('change', () => A.setParam(p.id, parseInt(i.value, 10)));
		return i;
	})() : numInput(p.value, { label: 'Value', apply: (v) => A.setParam(p.id, v) });
	const range = (key) => {
		if (isInt) {
			const i = h('input', { value: String(p[key]), 'aria-label': key, inputmode: 'numeric' });
			i.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') i.blur(); });
			i.addEventListener('change', () => A.setParamMeta(p.id, { [key]: parseInt(i.value, 10) }));
			return i;
		}
		return numInput(p[key], { label: key, apply: (v) => A.setParamMeta(p.id, { [key]: v }) });
	};
	props.append(section('Value', 'one accepted change per edit', h('div', { class: 'row' }, h('span', {}, 'Value'), valueInput, h('span', {}, isInt ? '' : 'm')), h('div', { class: 'row three' }, h('span', {}, 'Range'), range('min'), range('max'), h('span'))));
	props.append(
		section(
			'Drives',
			`${uses.length}`,
			...(uses.length
				? uses.map((b) => h('div', { class: 'row' }, h('span', { title: D.targetLabel(o, b.target) }, D.targetLabel(o, b.target)), h('output', { style: 'color:var(--relate);text-align:left' }, `= ${D.affineWords(o, b.expr)}`), h('button', { type: 'button', class: 'knot', onclick: () => A.untie(b.id) }, 'Untie')))
				: [h('p', { class: 'note' }, 'Not tied to anything yet. Drag its mark from the stick up onto a dimension of a selected part.')]),
		),
	);
	props.append(section('Recipe', null, h('ul', { class: 'recipe' }, ...D.recipe(o).filter((l) => l.param === p.id).map((l) => h('li', { class: 'param' }, l.text)))));
	props.append(section('Measure', null, h('div', { class: 'btns' }, h('button', { type: 'button', onclick: () => A.selectMeasure(p.id) }, 'Done'), h('button', { type: 'button', onclick: () => A.removeMeasure(p.id) }, 'Remove measure (uses keep values)'))));
}

// ---------------------------------------------------------------------------
// Status bar

export function renderStatus(hint) {
	const st = $('status');
	if (hint !== undefined) S.hint = hint;
	st.replaceChildren();
	const o = S.workspace === 'studio' ? obj() : null;
	const left = h('span', {}, h('b', {}, S.workspace === 'world' ? 'World' : 'Studio'), h('i'), S.hint || defaultHint());
	const right = h(
		'span',
		{},
		h('button', { type: 'button', onclick: () => A.toggleSnap(), title: 'Snapping · hold Ctrl to invert, Shift for fine steps' }, S.snap ? 'Snap 5 mm · 15°' : 'Snap off'),
		h('i'),
		'Units m',
		h('i'),
		`Undo ${S.history.cursor} · Redo ${S.history.entries.length - S.history.cursor}`,
		o ? h('i') : null,
		o ? `${o.name}${o.uses > 1 ? ' · shared' : ''}` : null,
	);
	st.append(left, right);
}

function defaultHint() {
	if (S.workspace === 'world') return 'Click a placement · Enter or double-click edits it in Studio';
	if (S.modal) return 'Move the pointer · X Y Z constrain · type a value · Enter or click accepts · Esc or right-click cancels';
	if (S.held) return 'Held attempt · keep adjusting, Accept when valid, Esc discards';
	if (S.make === 'pierce') return 'Press and drag on the drawing to cut a hole · Esc stops piercing';
	if (S.make) return 'Click to place anchors · Enter closes · Backspace removes the last · Esc cancels';
	if (S.drawing) return 'Drag anchors · pull edges · double-click for curves · arrows nudge · Esc leaves the drawing';
	if (S.sel) return 'Drag to move on the mat · G R S transform · E push · Enter edits the drawing · Esc steps out';
	return 'Click a part · drag the Stage to orbit, Shift-drag to pan, scroll to zoom · Enter steps in';
}

// ---------------------------------------------------------------------------
// View compass

export function drawCompass(V) {
	const c = $('compass');
	const dpr = window.devicePixelRatio || 1;
	if (c.width !== 104 * dpr) {
		c.width = 104 * dpr;
		c.height = 104 * dpr;
	}
	const g = c.getContext('2d');
	g.setTransform(dpr, 0, 0, dpr, 0, 0);
	g.clearRect(0, 0, 104, 104);
	g.fillStyle = '#162e2296';
	g.beginPath();
	g.arc(52, 52, 46, 0, Math.PI * 2);
	g.fill();
	const axes = [
		['X', [1, 0, 0], '#d86157', 'right'],
		['Y', [0, 1, 0], '#71a957', 'top'],
		['Z', [0, 0, 1], '#769fe2', 'front'],
	];
	const pts = [];
	for (const [n, d, col, view] of axes) {
		for (const sgn of [1, -1]) {
			const p = M.transformDir(V.view, d.map((x) => x * sgn));
			pts.push({ n, col, x: 52 + p[0] * 34, y: 52 - p[1] * 34, z: p[2], sgn, view });
		}
	}
	pts.sort((a, b) => a.z - b.z);
	for (const p of pts) {
		if (p.sgn > 0) {
			g.strokeStyle = p.col;
			g.lineWidth = 2;
			g.beginPath();
			g.moveTo(52, 52);
			g.lineTo(p.x, p.y);
			g.stroke();
		}
		g.fillStyle = p.sgn > 0 ? p.col : '#162e22';
		g.strokeStyle = p.col;
		g.lineWidth = 1.5;
		g.beginPath();
		g.arc(p.x, p.y, p.sgn > 0 ? 8 : 6, 0, Math.PI * 2);
		g.fill();
		g.stroke();
		if (p.sgn > 0) {
			g.fillStyle = '#162e22';
			g.font = 'bold 10px Inter, sans-serif';
			g.textAlign = 'center';
			g.textBaseline = 'middle';
			g.fillText(p.n, p.x, p.y + 0.5);
		}
	}
	c.onclick = (e) => {
		const r = c.getBoundingClientRect();
		const x = e.clientX - r.left;
		const y = e.clientY - r.top;
		let best = null;
		for (const p of pts) if (Math.hypot(p.x - x, p.y - y) < 11 && (!best || p.z > best.z)) best = p;
		if (best) A.viewAxis(best.view, best.sgn < 0);
	};
}

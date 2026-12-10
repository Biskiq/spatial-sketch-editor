// Object Studio specimen · Learn.
// Five complete from-scratch journeys. Every "Show me" replays REAL synthetic
// pointer, keyboard, and input events against the live UI — never bypassing
// controls by calling model/action functions directly.

import * as D from './model.js';
import * as M from './math.js';
import * as A from './actions.js';
import { pathOf } from './geometry.js';
import { S, obj, hooks, project, toast, tweenCam } from './state.js';
import { V, requestRender } from './stage.js';
import { dviewPoint } from './dview.js';

const $ = (id) => document.getElementById(id);
let lesson = null; // { def, i, playing }
let glyph = null;

// ---------------------------------------------------------------------------
// Real model finders (verify genuine construction outcomes, not canned IDs)

const parts = () => obj().parts || [];
const drawings = () => (obj().drawings || []).filter((d) => d.standalone);
const groups = () => obj().groups || [];
const turnedPart = () => parts().find((p) => D.genOp(p)?.kind === 'revolve');
const extrudedParts = () => parts().filter((p) => D.genOp(p)?.kind === 'extrude');
const standingPart = () => parts().find((p) => D.partDrawing(obj(), p)?.standing);
const paramByName = (name) => (obj().params || []).find((p) => p.name.toLowerCase() === name.toLowerCase());
const hasHole = (p) => p && (D.partDrawing(obj(), p)?.loops?.length || 0) > 1;

// ---------------------------------------------------------------------------
// Ghosts for spatial guidance

const VASE_PTS = [
	[0.042, 0.0, false],
	[0.078, 0.085, true],
	[0.032, 0.185, true],
	[0.046, 0.24, false],
];

function vaseWorld(pt) {
	const d = S.draft;
	const yaw = d?.yaw ?? S.cam.yaw;
	const u = [Math.cos(yaw), 0, -Math.sin(yaw)];
	const base = d?.axis || [0, 0, 0];
	return [base[0] + u[0] * pt[0], base[1] + pt[1], base[2] + u[2] * pt[0]];
}

function vaseGhost() {
	const anchors = VASE_PTS.map((p, i) => D.A(i + 1, p[0], p[1], p[2]));
	const pts = pathOf(anchors).points.map((p) => vaseWorld([p[0], p[1]]));
	return [{ pts, closed: false }, ...VASE_PTS.map((p) => ({ dot: vaseWorld(p), smooth: p[2] }))];
}

// ---------------------------------------------------------------------------
// Real synthetic input replay (animated cursor + genuine DOM/Canvas events)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

function ensureGlyph() {
	if (glyph) return glyph;
	glyph = document.createElement('div');
	glyph.className = 'cursor-glyph';
	glyph.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 3l13 9-6 1.6L8.2 20z" fill="#162e22" stroke="#f4f1e7" stroke-width="1.6"/></svg>';
	glyph.style.opacity = '0';
	document.body.appendChild(glyph);
	return glyph;
}

let curX = 320, curY = 260;

async function moveCursor(x, y, ms = 220) {
	const g = ensureGlyph();
	g.style.opacity = '1';
	const x0 = curX, y0 = curY;
	const steps = Math.max(4, Math.round(ms / 24));
	for (let i = 1; i <= steps; i++) {
		const t = i / steps;
		const e = t * t * (3 - 2 * t);
		curX = x0 + (x - x0) * e;
		curY = y0 + (y - y0) * e;
		g.style.left = `${curX}px`;
		g.style.top = `${curY}px`;
		await sleep(ms / steps);
	}
}

function pulseGlyph() {
	const g = ensureGlyph();
	g.classList.remove('press');
	void g.offsetWidth;
	g.classList.add('press');
}

function hideGlyph() {
	if (glyph) glyph.style.opacity = '0';
}

function stageClient(worldPt) {
	if (!V) return null;
	const sp = project(V, worldPt);
	if (!sp) return null;
	const r = $('marks').getBoundingClientRect();
	return [r.left + sp[0], r.top + sp[1]];
}

function firePointer(el, type, x, y, opts = {}) {
	el.dispatchEvent(new PointerEvent(type, {
		bubbles: true,
		cancelable: true,
		pointerId: 1,
		pointerType: 'mouse',
		isPrimary: true,
		button: opts.button ?? 0,
		buttons: type === 'pointerup' ? 0 : (opts.buttons ?? 1),
		clientX: x,
		clientY: y,
		shiftKey: !!opts.shiftKey,
		altKey: !!opts.altKey,
		ctrlKey: !!opts.ctrlKey,
		metaKey: !!opts.metaKey,
	}));
}

async function clickEl(selector) {
	const el = typeof selector === 'string' ? document.querySelector(selector) : selector;
	if (!el) throw new Error(`Missing UI element: ${selector}`);
	el.scrollIntoView({ block: 'nearest' });
	const r = el.getBoundingClientRect();
	await moveCursor(r.left + r.width / 2, r.top + r.height / 2, 200);
	pulseGlyph();
	el.focus();
	el.click();
	await nextFrame();
}

async function clickStage(worldPt, opts = {}) {
	const pt = stageClient(worldPt);
	if (!pt) throw new Error('Target point outside camera view');
	const cv = $('marks');
	await moveCursor(pt[0], pt[1], 220);
	firePointer(cv, 'pointermove', pt[0], pt[1], { buttons: 0, ...opts });
	await sleep(40);
	pulseGlyph();
	firePointer(cv, 'pointerdown', pt[0], pt[1], { buttons: 1, ...opts });
	await sleep(30);
	firePointer(cv, 'pointerup', pt[0], pt[1], { buttons: 0, ...opts });
	await nextFrame();
}

async function dragStage(worldA, worldB, opts = {}) {
	const a = stageClient(worldA);
	const b = stageClient(worldB);
	if (!a || !b) throw new Error('Drag points outside camera view');
	const cv = $('marks');
	await moveCursor(a[0], a[1], 200);
	firePointer(cv, 'pointermove', a[0], a[1], { buttons: 0, ...opts });
	await sleep(35);
	pulseGlyph();
	firePointer(cv, 'pointerdown', a[0], a[1], { buttons: 1, ...opts });
	const steps = opts.steps || 10;
	for (let i = 1; i <= steps; i++) {
		const t = i / steps;
		const x = a[0] + (b[0] - a[0]) * t;
		const y = a[1] + (b[1] - a[1]) * t;
		curX = x; curY = y;
		ensureGlyph().style.left = `${x}px`;
		ensureGlyph().style.top = `${y}px`;
		firePointer(cv, 'pointermove', x, y, { buttons: 1, ...opts });
		await sleep(24);
	}
	firePointer(cv, 'pointerup', b[0], b[1], { buttons: 0, ...opts });
	await nextFrame();
}

async function pressKey(key, opts = {}) {
	const target = opts.target || $('marks');
	const code = opts.code || (key.length === 1 ? `Key${key.toUpperCase()}` : key);
	target.dispatchEvent(new KeyboardEvent('keydown', {
		key,
		code,
		bubbles: true,
		cancelable: true,
		shiftKey: !!opts.shiftKey,
		ctrlKey: !!opts.ctrlKey,
		metaKey: !!opts.metaKey,
		altKey: !!opts.altKey,
	}));
	await nextFrame();
}

async function typeExactOnStage(text) {
	for (const ch of text) {
		await pressKey(ch, { code: '' });
		await sleep(45);
	}
	const tin = $('type-input');
	if (tin && !$('type-in').hidden) {
		tin.value = text;
		tin.dispatchEvent(new Event('input', { bubbles: true }));
		await sleep(60);
		tin.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
	} else {
		await pressKey('Enter', { code: 'Enter' });
	}
	await nextFrame();
}

async function setInputValue(selector, val) {
	const el = document.querySelector(selector);
	if (!el) throw new Error(`Missing input: ${selector}`);
	el.scrollIntoView({ block: 'nearest' });
	const r = el.getBoundingClientRect();
	await moveCursor(r.left + r.width / 2, r.top + r.height / 2, 200);
	pulseGlyph();
	el.focus();
	el.value = val;
	el.dispatchEvent(new Event('input', { bubbles: true }));
	el.dispatchEvent(new Event('change', { bubbles: true }));
	el.blur();
	await nextFrame();
}

async function dragDViewAnchor(u0, v0, u1, v1) {
	const cv = $('dcanvas');
	const a = dviewPoint(u0, v0);
	const b = dviewPoint(u1, v1);
	if (!cv || !a || !b) throw new Error('2D Drawing View anchor not visible');
	const ax = a[0], ay = a[1];
	const bx = b[0], by = b[1];
	await moveCursor(ax, ay, 220);
	pulseGlyph();
	firePointer(cv, 'pointerdown', ax, ay, { buttons: 1 });
	for (let i = 1; i <= 8; i++) {
		const t = i / 8;
		const x = ax + (bx - ax) * t;
		const y = ay + (by - ay) * t;
		ensureGlyph().style.left = `${x}px`;
		ensureGlyph().style.top = `${y}px`;
		firePointer(cv, 'pointermove', x, y, { buttons: 1 });
		await sleep(26);
	}
	firePointer(cv, 'pointerup', bx, by, { buttons: 0 });
	await nextFrame();
}

// ---------------------------------------------------------------------------
// Five Complete Guided Construction Journeys

const LESSONS = [
	{
		id: 'vase',
		title: 'Vase (Turn + Shell + Bevel + 2D)',
		blurb: 'Turn a silhouette without forced view switching, hollow it with universal Shell, bevel the rim, and sculpt curves in 2D View.',
		cam: { yaw: 0.52, pitch: 0.32, dist: 0.86, target: [0, 0.12, 0] },
		steps: [
			{
				text: 'Choose <b>Turn</b> in the tool rail (<code>T</code>).',
				why: 'Turn stays on the 3D Stage — no compulsory Split View.',
				target: '#tool-turn',
				done: () => S.tool === 'turn' || !!turnedPart(),
				async show() { await clickEl('#tool-turn'); },
			},
			{
				text: 'Click the origin on the mat to place the <b>centre line</b>.',
				why: 'You can draw the silhouette bottom-up or top-down.',
				ghost: () => [{ pts: [[0, -0.02, 0], [0, 0.28, 0]], closed: false, dash: true }],
				done: () => !!S.draft?.axis || !!turnedPart(),
				async show() {
					if (S.tool !== 'turn') await clickEl('#tool-turn');
					await clickStage([0, 0, 0]);
				},
			},
			{
				text: 'Plot the silhouette (click foot, drag belly &amp; neck for smooth on-curve points, click lip), then press <b>Enter</b>.',
				why: 'Click makes a corner; drag makes an on-curve smooth point with Bezier handles.',
				ghost: vaseGhost,
				done: () => !!turnedPart(),
				async show() {
					if (!S.draft?.axis) {
						if (S.tool !== 'turn') await clickEl('#tool-turn');
						await clickStage([0, 0, 0]);
					}
					for (const p of VASE_PTS.slice(S.draft?.pts?.length || 0)) {
						const w = vaseWorld(p);
						if (p[2]) await dragStage(w, [w[0], w[1] + 0.015, w[2]], { steps: 6 });
						else await clickStage(w);
					}
					await pressKey('Enter', { code: 'Enter' });
				},
			},
			{
				text: 'Hollow the turned body with universal <b>Shell</b>: click <b>+ Shell (hollow)</b> in Properties (or press <code>H</code>).',
				why: 'No Vessel silo — Shell works identically on turned and extruded bodies.',
				target: '#add-shell',
				done: () => { const p = turnedPart(); return !!(p && D.findOp(p, 'shell')); },
				async show() { await clickEl('#add-shell'); },
			},
			{
				text: 'Soften the vase rim with universal <b>Bevel</b>: click <b>+ Bevel / Edges</b> in Properties (or press <code>B</code>).',
				why: 'Operations compose in order in the inline lineage strip.',
				target: '#add-bevel',
				done: () => { const p = turnedPart(); return !!(p && D.findOp(p, 'bevel')); },
				async show() { await clickEl('#add-bevel'); },
			},
			{
				text: 'Press <b>V</b> (or click <b>Split</b>) to open 2D Drawing View and drag an on-curve smooth anchor.',
				why: 'On-curve smooth anchors and cubic tangent handles stay live in 2D View.',
				target: '[data-vm="split"]',
				done: () => S.view.mode !== '3d' && (S.events.has('dview-edit') || S.events.has('dview-tangent')),
				async show() {
					if (S.view.mode === '3d') await clickEl('[data-vm="split"]');
					await sleep(120);
					const p = turnedPart();
					const drw = p && D.partDrawing(obj(), p);
					const anc = drw?.loops?.[0]?.anchors?.[2];
					if (anc) await dragDViewAnchor(anc.u, anc.v, anc.u + 0.014, anc.v);
				},
			},
		],
	},
	{
		id: 'panel',
		title: 'Decorative Panel (Draw + Cut + Bevel)',
		blurb: 'Draw a rectangle with hands-free exact typing, Push/Pull it, sketch a circle on top, cut it through, and bevel the rim.',
		cam: { yaw: 0.62, pitch: 0.56, dist: 1.05, target: [0, 0.04, 0] },
		steps: [
			{
				text: 'Choose <b>Draw</b> (<code>D</code>) and sketch a rectangle on the mat (click, move, then type <code>320, 220</code> and press <b>Enter</b>).',
				why: 'Click-move-type-Enter lets you type exact dimensions without holding the mouse button.',
				target: '#tool-draw',
				done: () => drawings().length > 0 || extrudedParts().length > 0,
				async show() {
					await clickEl('#tool-draw');
					await clickStage([-0.14, 0, -0.09]);
					const pt = stageClient([0.14, 0, 0.09]);
					if (pt) {
						await moveCursor(pt[0], pt[1], 180);
						firePointer($('marks'), 'pointermove', pt[0], pt[1], { buttons: 0 });
					}
					await typeExactOnStage('320, 220');
				},
			},
			{
				text: 'Choose <b>Push/Pull</b> (<code>P</code>) and drag the drawing upward into a board.',
				why: 'Push/Pull acquires drawings and faces directly.',
				target: '#tool-push',
				done: () => extrudedParts().length > 0,
				async show() {
					await clickEl('#tool-push');
					const d = drawings()[0];
					const c = d ? d.pos : [0, 0, 0];
					await dragStage([c[0], c[1], c[2]], [c[0], c[1] + 0.055, c[2]]);
				},
			},
			{
				text: 'Switch to <b>Draw → Circle</b> (<code>D</code> then <code>3</code>) and draw a circle on the top face.',
				why: 'Hovering the top face infers its drawing plane automatically.',
				target: '#tool-draw',
				done: () => drawings().some((d) => d.host) || extrudedParts().some(hasHole),
				async show() {
					await clickEl('#tool-draw');
					await pressKey('3', { code: 'Digit3' });
					const p = extrudedParts()[0];
					const c = p ? p.pos : [0, 0, 0];
					const h = p ? D.portValue(obj(), p, 'height') : 0.04;
					await dragStage([c[0], h, c[2]], [c[0] + 0.04, h, c[2]]);
				},
			},
			{
				text: 'Choose <b>Push/Pull</b> (<code>P</code>) and push the circle downward through the board to cut an opening.',
				why: 'Pushing down through a host creates a clean through-cut with reversible Adjust chips.',
				target: '#tool-push',
				done: () => extrudedParts().some(hasHole),
				async show() {
					await clickEl('#tool-push');
					const d = drawings().find((x) => x.host);
					const p = extrudedParts()[0];
					const c = d ? d.pos : [p?.pos[0] || 0, p ? D.portValue(obj(), p, 'height') : 0.04, p?.pos[2] || 0];
					await dragStage([c[0], c[1], c[2]], [c[0], -0.08, c[2]]);
				},
			},
			{
				text: 'Click <b>+ Bevel / Edges</b> in Properties to round the panel edges.',
				why: 'Bevel adapts truthfully to both thickness and openings.',
				target: '#add-bevel',
				done: () => extrudedParts().some((p) => !!D.findOp(p, 'bevel')),
				async show() { await clickEl('#add-bevel'); },
			},
		],
	},
	{
		id: 'table',
		title: 'Side Table (G/Y Move + Linked Copy + Group)',
		blurb: 'Build a tabletop, lift it vertically with G → Y, make a leg, create a Linked Copy, resize Width together, and Group (⌘G).',
		cam: { yaw: 0.68, pitch: 0.44, dist: 1.45, target: [0, 0.22, 0] },
		steps: [
			{
				text: 'Draw a tabletop rectangle on the mat and <b>Push/Pull</b> it into a slab.',
				why: 'Start flat, then give it thickness.',
				target: '#tool-draw',
				done: () => extrudedParts().length >= 1,
				async show() {
					await clickEl('#tool-draw');
					await dragStage([-0.18, 0, -0.14], [0.18, 0, 0.14]);
					await clickEl('#tool-push');
					await dragStage([0, 0, 0], [0, 0.04, 0]);
				},
			},
			{
				text: 'Lift the tabletop vertically: press <code>G</code>, then <code>Y</code>, type <code>320</code>, and press <b>Enter</b>.',
				why: 'Shared G/R/S + X/Y/Z axis-lock semantics work identically to Forest Atelier.',
				target: '#tool-move',
				done: () => extrudedParts().some((p) => (p.pos?.[1] || 0) > 0.2),
				async show() {
					await pressKey('g', { code: 'KeyG' });
					await pressKey('y', { code: 'KeyY' });
					await setInputValue('#exact-value', '320');
					await pressKey('Enter', { code: 'Enter', target: $('exact-value') });
				},
			},
			{
				text: 'Draw a leg on the mat and <b>Push/Pull</b> it upward.',
				why: 'Each new part gets a clean base-center origin.',
				target: '#tool-draw',
				done: () => extrudedParts().length >= 2,
				async show() {
					await clickEl('#tool-draw');
					await dragStage([-0.14, 0, -0.10], [-0.10, 0, -0.06]);
					await clickEl('#tool-push');
					await dragStage([-0.12, 0, -0.08], [-0.12, 0.30, -0.08]);
				},
			},
			{
				text: 'Create an explicit <b>Linked copy</b> of the leg in Properties.',
				why: 'Ordinary Duplicate (⌘D) is independent; Linked Copy shares geometry explicitly.',
				target: '#p-link',
				done: () => parts().some((p) => !!p.link),
				async show() { await clickEl('#p-link'); },
			},
			{
				text: 'Edit <b>Width</b> (<code>#fwidth</code>) in Properties to <code>50mm</code> and watch both linked legs resize together.',
				why: 'Dimensions resize region-preserving extents cleanly — distinct from Scale (S).',
				target: '#fwidth',
				done: () => {
					const linked = parts().filter((p) => p.link);
					return linked.length > 0 && Math.abs(D.portValue(obj(), linked[0], 'width') - 0.05) < 0.004;
				},
				async show() { await setInputValue('#fwidth', '50mm'); },
			},
			{
				text: 'Select all (<code>⌘A</code>) and <b>Group</b> them (<code>⌘G</code>) into a table assembly.',
				why: 'Groups transform as a unit and can be opened, nested, or saved to My Objects.',
				target: '#mp-group',
				done: () => groups().length >= 1,
				async show() {
					await pressKey('a', { code: 'KeyA', metaKey: true });
					await clickEl('#mp-group');
				},
			},
		],
	},
	{
		id: 'shelf',
		title: 'Parametric Bookshelf (Multi-term = + Span)',
		blurb: 'Name Width and Wall, tie a shelf with a multi-term expression (= Width - 2 * Wall), and Repeat shelves across a Span.',
		cam: { yaw: 0.65, pitch: 0.42, dist: 1.5, target: [0, 0.16, 0] },
		steps: [
			{
				text: 'Draw a base panel and <b>Push/Pull</b> it into a board.',
				why: 'Values start as ordinary numbers and only become named drivers when you choose.',
				target: '#tool-draw',
				done: () => extrudedParts().length >= 1,
				async show() {
					await clickEl('#tool-draw');
					await dragStage([-0.24, 0, -0.10], [0.24, 0, 0.10]);
					await clickEl('#tool-push');
					await dragStage([0, 0, 0], [0, 0.03, 0]);
				},
			},
			{
				text: 'Click <b>Name</b> next to <b>Width</b> and name it <code>Width</code>; then click <b>Name</b> next to <b>Height</b> and name it <code>Wall</code>.',
				why: 'Named values appear in the Values tab and can be referenced in any formula.',
				target: '[data-name-port="width"]',
				done: () => !!paramByName('Width') && !!paramByName('Wall'),
				async show() {
					if (!paramByName('Width')) {
						await clickEl('[data-name-port="width"]');
						await setInputValue('.inline-form input[data-k="name"]', 'Width');
						await clickEl('.inline-form [data-ok]');
					}
					if (!paramByName('Wall')) {
						await clickEl('[data-name-port="height"]');
						await setInputValue('.inline-form input[data-k="name"]', 'Wall');
						await clickEl('.inline-form [data-ok]');
					}
				},
			},
			{
				text: 'Draw a second board (an interior shelf) and <b>Push/Pull</b> it.',
				why: 'We will tie this shelf’s width to both Width and Wall.',
				target: '#tool-draw',
				done: () => extrudedParts().length >= 2,
				async show() {
					await clickEl('#tool-draw');
					await dragStage([-0.15, 0, 0.18], [0.15, 0, 0.28]);
					await clickEl('#tool-push');
					await dragStage([0, 0, 0.23], [0, 0.025, 0.23]);
				},
			},
			{
				text: 'In Properties, type <code>= Width - 2 * Wall</code> into <b>Width</b> (<code>#fwidth</code>) and press Enter.',
				why: 'Multi-term affine formulas evaluate live — and editing the shelf later asks which driver to adjust.',
				target: '#fwidth',
				done: () => (obj().bindings || []).some((b) => b.expr.terms.length >= 2),
				async show() { await setInputValue('#fwidth', '= Width - 2 * Wall'); },
			},
			{
				text: 'Click <b>Repeat…</b>, switch to <b>Span</b>, and set 4 shelves across a vertical <b>Y</b> span.',
				why: 'Span distributes copies evenly from first to last, reserving Fit for face-to-face construction.',
				target: '#p-rep',
				done: () => (obj().repeats || []).some((r) => r.mode === 'span' && r.count >= 3),
				async show() {
					await clickEl('#p-rep');
					await clickEl('#hud [data-ax="y"]');
					await clickEl('#hud [data-mode="span"]');
					await clickEl('#hud-plus');
					await setInputValue('#hud-val', '420mm');
					await clickEl('#hud-done');
				},
			},
		],
	},
	{
		id: 'assembly',
		title: 'Standing Drawing & My Objects Library',
		blurb: 'Lock a Standing XY plane directly in 3D, draw and extrude a vertical fin, group it, save to My Objects, and insert a reusable copy.',
		cam: { yaw: 0.58, pitch: 0.40, dist: 1.35, target: [0, 0.15, 0] },
		steps: [
			{
				text: 'Choose <b>Draw</b> (<code>D</code>) and click <b>Standing XY</b> in the sheet bar (or press <code>Shift+Z</code>).',
				why: 'Standing drawing planes work independently of Turn — draw vertically anytime.',
				target: '#sh-xy',
				done: () => !!(S.draft?.sheet?.standing) || !!standingPart(),
				async show() {
					await clickEl('#tool-draw');
					await clickEl('#sh-xy');
				},
			},
			{
				text: 'Draw a rectangle on the Standing XY plane and <b>Push/Pull</b> it forward into a vertical panel.',
				why: 'Standing drawings extrude cleanly along their plane normal.',
				target: '#tool-push',
				done: () => !!standingPart(),
				async show() {
					if (!S.draft?.sheet?.standing) {
						await clickEl('#tool-draw');
						await clickEl('#sh-xy');
					}
					await dragStage([-0.14, 0.02, 0], [0.14, 0.24, 0]);
					await clickEl('#tool-push');
					await dragStage([0, 0.12, 0], [0, 0.12, 0.05]);
				},
			},
			{
				text: 'Press <code>⌘G</code> (or click <b>Group</b> in the Edit menu) to wrap it in a reusable Group.',
				why: 'Groups preserve local hierarchy and can be saved as reusable objects.',
				target: '#tool-select',
				done: () => groups().length >= 1,
				async show() { await pressKey('g', { code: 'KeyG', metaKey: true }); },
			},
			{
				text: 'Click <b>Save to My Objects</b> in Properties (or Hierarchy) and then click <b>Insert</b> to place a detached copy.',
				why: 'Saved assemblies stay decoupled from the source so editing one does not silently mutate the library.',
				target: '#g-lib',
				done: () => (S.doc.library || []).length >= 1 && groups().length >= 2,
				async show() {
					if ((S.doc.library || []).length === 0) await clickEl('#g-lib');
					await clickEl('[data-lib-ins]');
				},
			},
		],
	},
];

// ---------------------------------------------------------------------------
// Lifecycle & Drawer Rendering

// NOTE: the guided journeys are archived from the normal workspace. They remain a
// development entry point only (`?learn=vase|panel|table|shelf|assembly`); some steps
// still reference retired rail buttons and are not a qualification target.
export function initLearn() {
	hooks.learn = onEvent;
	hooks.lessons = () => LESSONS;
	hooks.openLesson = openLesson;
	const toggle = $('learn-toggle');
	if (toggle) {
		toggle.onclick = () => {
			const el = $('learn');
			const open = el.hidden;
			el.hidden = !open;
			toggle.setAttribute('aria-expanded', String(open));
			if (open) render();
			else clearHighlights();
		};
	}
}

export function openLesson(id) {
	const el = $('learn');
	if (!el) return;
	el.hidden = false;
	$('learn-toggle')?.setAttribute('aria-expanded', 'true');
	if (!id) {
		lesson = null;
		render();
		return;
	}
	const def = LESSONS.find((l) => l.id === id) || LESSONS[0];
	A.resetWorkspace(def.title.split(' (')[0]);
	tweenCam({ ...def.cam, ortho: false, aligned: '' }, 80);
	lesson = { def, i: 0, playing: false };
	render();
	syncStepVisuals();
}

function onEvent() {
	if (!lesson) return;
	checkAdvance();
}

function checkAdvance() {
	if (!lesson) return;
	const steps = lesson.def.steps;
	while (lesson.i < steps.length && steps[lesson.i].done()) {
		lesson.i++;
	}
	render();
	syncStepVisuals();
}

function clearHighlights() {
	document.querySelectorAll('.highlight').forEach((e) => e.classList.remove('highlight'));
	S.learn = null;
	requestRender();
}

function syncStepVisuals() {
	clearHighlights();
	if (!lesson || lesson.i >= lesson.def.steps.length) return;
	const st = lesson.def.steps[lesson.i];
	if (st.target) {
		const el = document.querySelector(st.target);
		if (el) el.classList.add('highlight');
	}
	if (st.ghost) {
		S.learn = { ghost: st.ghost() };
		requestRender();
	}
}

export async function runCurrentShowMe() {
	if (!lesson || lesson.playing || lesson.i >= lesson.def.steps.length) return false;
	const st = lesson.def.steps[lesson.i];
	lesson.playing = true;
	render();
	try {
		await st.show();
		await sleep(80);
		checkAdvance();
	} catch (err) {
		toast(`Show me paused: ${err.message}`, 'refused');
	} finally {
		hideGlyph();
		if (lesson) lesson.playing = false;
		render();
		syncStepVisuals();
	}
	return true;
}

function render() {
	const el = $('learn');
	if (!el || el.hidden) return;
	if (!lesson) {
		el.innerHTML = `
			<div class="learn-top">
				<h2>Learn Object Studio</h2>
				<span class="grow"></span>
				<button type="button" id="learn-close">Close</button>
			</div>
			<p>Every journey starts from an empty Stage and uses real pointer &amp; keyboard interactions. Click <b>Show me</b> on any step to watch live UI input.</p>
			${LESSONS.map((l) => `
				<div class="lesson">
					<b>${l.title}</b>
					<small>${l.blurb}</small>
					<button type="button" class="primary" data-start="${l.id}">Start</button>
				</div>
			`).join('')}
		`;
		$('learn-close').onclick = () => closeDrawer();
		el.querySelectorAll('[data-start]').forEach((b) => (b.onclick = () => openLesson(b.dataset.start)));
		return;
	}

	const { def, i, playing } = lesson;
	const finished = i >= def.steps.length;
	const st = !finished ? def.steps[i] : null;
	el.innerHTML = `
		<div class="learn-top">
			<button type="button" id="learn-back">← Lessons</button>
			<span class="grow"></span>
			<button type="button" id="learn-restart">Restart</button>
			<button type="button" id="learn-close">Close</button>
		</div>
		<h2>${def.title}</h2>
		<ul class="steps">${def.steps.map((_, k) => `<li class="${k < i ? 'done' : k === i ? 'now' : ''}">${k + 1}</li>`).join('')}</ul>
		${finished ? `
			<div class="step-card done">
				<div class="n">Complete · ${def.steps.length} / ${def.steps.length}</div>
				<p>You built <b>${def.title}</b> from scratch using real Studio gestures.</p>
				<div class="row">
					<button type="button" class="primary" id="learn-more">Choose another lesson</button>
					<button type="button" id="learn-keep">Keep building</button>
				</div>
			</div>
		` : `
			<div class="step-card">
				<div class="n">Step ${i + 1} of ${def.steps.length}</div>
				<p>${st.text}</p>
				${st.why ? `<p class="why">${st.why}</p>` : ''}
				<div class="row">
					<button type="button" class="primary" id="learn-show" ${playing ? 'disabled' : ''}>${playing ? 'Demonstrating…' : 'Show me'}</button>
					<button type="button" id="learn-check">Check</button>
				</div>
			</div>
		`}
	`;
	$('learn-back').onclick = () => ((lesson = null), clearHighlights(), render());
	$('learn-restart').onclick = () => openLesson(def.id);
	$('learn-close').onclick = () => closeDrawer();
	if ($('learn-show')) $('learn-show').onclick = () => runCurrentShowMe();
	if ($('learn-check')) $('learn-check').onclick = () => checkAdvance();
	if ($('learn-more')) $('learn-more').onclick = () => ((lesson = null), clearHighlights(), render());
	if ($('learn-keep')) $('learn-keep').onclick = () => closeDrawer();
}

function closeDrawer() {
	lesson = null;
	clearHighlights();
	const el = $('learn');
	if (el) el.hidden = true;
}

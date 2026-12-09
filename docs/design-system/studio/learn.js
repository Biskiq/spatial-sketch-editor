// Object Studio specimen · Learn. Four guided constructions that start from an
// empty workspace and use the real operations (actions.js): nothing is loaded
// prebuilt. Each step highlights where to act, shows ghost geometry, can be
// demonstrated with an animated gesture (Show me), and completes when the
// workspace actually satisfies it, whether the visitor or the demo did it.

import * as D from './model.js';
import * as M from './math.js';
import * as A from './actions.js';
import { S, obj, hooks, project, toast, frameBox } from './state.js';
import { V, requestRender } from './stage.js';
import { setTool, placeTurnAxis, addTurnPoint, finishTurn } from './tools.js';
import { dviewPoint } from './dview.js';

const $ = (id) => document.getElementById(id);
let lesson = null; // { def, i, playing }
let glyph = null;

// ---------------------------------------------------------------------------
// Finders: steps refer to parts by what they are, not by prebuilt ids, so a
// visitor's own construction is recognised as well as the demonstration's.

const parts = () => obj().parts;
const turned = () => parts().find((p) => p.op.kind === 'turn');
const flatOnMat = () => parts().find((p) => p.op.kind === 'none' && !p.host);
const pushedRoot = () => parts().find((p) => p.op.kind === 'push' && !p.host);
const hostedOn = (host) => host && parts().find((p) => p.host?.partId === host.id && p.op.kind === 'none');
const tall = () => parts().filter((p) => p.op.kind === 'push' && D.effectivePart(obj(), p).op.extent > 0.3);
const linkedGroup = () => {
	const counts = {};
	for (const p of parts()) if (p.link) counts[p.link] = (counts[p.link] || 0) + 1;
	const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
	return best ? parts().filter((p) => p.link === best[0]) : [];
};
const param = (name) => obj().params.find((p) => p.name.toLowerCase() === name.toLowerCase());
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const outlineSize = (p) => {
	const b = D.drawingBounds(p);
	return [b.u1 - b.u0, b.v1 - b.v0];
};

// ---------------------------------------------------------------------------
// Ghosts: world-space hints drawn on the Stage while a step is current.

const rectGhost = (y, u0, v0, u1, v1) => ({ pts: [[u0, y, v0], [u1, y, v0], [u1, y, v1], [u0, y, v1]], closed: true });
const circleGhost = (y, cu, cv, r) => ({ pts: Array.from({ length: 40 }, (_, i) => [cu + Math.cos((i / 40) * Math.PI * 2) * r, y, cv + Math.sin((i / 40) * Math.PI * 2) * r]), closed: true });

const VASE = [
	[0.04, 0, false],
	[0.075, 0.08, true],
	[0.03, 0.19, true],
	[0.042, 0.24, false],
];

function vaseGhost() {
	const d = S.draft;
	const yaw = d?.yaw ?? S.cam.yaw;
	const u = [Math.cos(yaw), 0, -Math.sin(yaw)];
	const W = (r, h) => [u[0] * r, h, u[2] * r];
	const anchors = VASE.map((p, i) => D.A(i + 1, p[0], p[1], p[2]));
	const pts = pathPoints(anchors).map((p) => W(p[0], p[1]));
	return [{ pts, closed: false }, ...VASE.map((p) => ({ dot: W(p[0], p[1]), smooth: p[2] }))];
}

import { pathOf } from './geometry.js';
const pathPoints = (anchors) => pathOf(anchors).points;

// ---------------------------------------------------------------------------
// The four lessons

const LESSONS = [
	{
		id: 'vase',
		title: 'Vase',
		blurb: 'Turn: a centre line, a silhouette, a vessel wall, a reshaped neck.',
		cam: { yaw: 0.5, pitch: 0.32, dist: 0.85, target: [0, 0.12, 0] },
		steps: [
			{
				text: 'Choose <b>Turn</b> in the tool rail (T).',
				why: 'Turn starts from a centre line, so the shape is round by construction.',
				target: '#tool-turn',
				done: () => S.tool === 'turn' || !!turned(),
				async show() {
					await clickEl('#tool-turn');
					setTool('turn');
				},
			},
			{
				text: 'Click the origin on the mat to place the <b>centre line</b>.',
				why: 'The centre line snaps to the origin and to part centres.',
				ghost: () => [{ pts: [[0, -0.02, 0], [0, 0.3, 0]], closed: false, dash: true }],
				stagePoint: () => [0, 0, 0],
				done: () => !!S.draft?.axis || !!turned(),
				async show() {
					if (S.tool !== 'turn') setTool('turn');
					await clickStage([0, 0, 0]);
					placeTurnAxis([0, 0, 0]);
				},
			},
			{
				text: 'Draw the silhouette from the foot up: <b>click</b> the foot, <b>drag</b> the belly and the neck so they curve, <b>click</b> the lip.',
				why: 'Click makes a corner; drag makes a smooth anchor. The dashed lines show how the silhouette closes to the centre line.',
				ghost: vaseGhost,
				done: () => (S.draft?.kind === 'turn' && S.draft.pts.length >= 4) || !!turned(),
				async show() {
					const d = S.draft;
					if (!d?.axis) return needEarlier();
					for (const p of VASE.slice(d.pts.length)) {
						const w = vaseWorld(p);
						if (p[2]) await dragStage(w, M.v3.add(w, [0, 0.012, 0]));
						else await clickStage(w);
						addTurnPoint([p[0], p[1]], p[2]);
					}
				},
			},
			{
				text: 'Press <b>Enter</b> (or <b>Finish</b> on the sheet bar) to turn it.',
				why: 'A Solid fills to the centre line. Nothing is clamped: a point across the line would be held, not moved.',
				target: '#turn-finish',
				done: () => !!turned(),
				async show() {
					await clickEl('#turn-finish');
					finishTurn();
				},
			},
			{
				text: 'Choose <b>Vessel</b> in the Adjust chips or Properties. Then set its wall to <b>6 mm</b>.',
				why: 'Vessel offsets an inside wall and a floor from the same silhouette.',
				target: '#last button:nth-of-type(2), [data-turnmode=vessel]',
				done: () => turned()?.op.mode === 'vessel',
				async show() {
					const p = turned();
					if (!p) return needEarlier();
					await clickEl('#last button:nth-of-type(2)') || (await clickEl('[data-turnmode=vessel]'));
					A.setTurnMode(p.id, 'vessel');
					if (!near(p.op.wall, 0.006, 1e-4)) A.setWall(p.id, { wall: 0.006 });
				},
			},
			{
				text: 'Open the <b>Drawing View</b> (G) and drag the neck anchor in to about <b>25 mm</b>.',
				why: 'The Drawing View edits the same source: the 3D view follows the drag, and one Undo reverts it.',
				target: '[data-vm=split]',
				done: () => {
					const p = turned();
					const a = p?.drawing.loops[0].anchors[2];
					return !!a && a.u < 0.028;
				},
				async show() {
					const p = turned();
					if (!p) return needEarlier();
					A.select(p.id);
					if (S.view.mode === '3d') {
						await clickEl('[data-vm=split]');
						hooks.setViewMode('split');
						await wait(350);
					}
					const a = p.drawing.loops[0].anchors[2];
					const from = dviewPoint(a.u, a.v);
					const to = dviewPoint(0.025, a.v);
					if (from && to) await dragPage(from, to);
					A.moveAnchor(p.id, p.drawing.loops[0].key, a.key, 0.025, a.v);
				},
			},
			{
				text: 'Give it a glaze: choose <b>Ivory</b> in Properties → Finish.',
				why: 'Finish is how the part looks; full materials arrive with the production material library.',
				target: '[data-finish=ivory]',
				done: () => turned()?.finish === 'ivory',
				async show() {
					const p = turned();
					if (!p) return needEarlier();
					A.select(p.id);
					await clickEl('.finishes [data-finish=ivory]');
					A.setFinish(p.id, 'ivory');
				},
			},
		],
		complete: 'A vessel from one silhouette: Recipe shows Drawing → Turn (Vessel, 6 mm wall) → Finish. Undo walks back through each step.',
	},
	{
		id: 'panel',
		title: 'Decorative panel',
		blurb: 'Push, a recess, a through cut repeated ×5, a rounded edge.',
		cam: { yaw: 0.55, pitch: 0.75, dist: 0.85, target: [0, 0.02, 0] },
		steps: [
			{
				text: 'Choose <b>Draw</b> (D); <b>Rectangle</b> is the default shape.',
				target: '#tool-draw',
				done: () => S.tool === 'draw' || parts().length > 0,
				async show() {
					await clickEl('#tool-draw');
					setTool('draw', { shape: 'rect' });
				},
			},
			{
				text: 'Click the mat to lock the sheet, then draw a <b>300 × 200 mm</b> rectangle centred on the origin. Type <b>300, 200</b> while drawing for exact sizes.',
				why: 'The sheet locks for the whole drawing session; it never shifts under the drawing.',
				ghost: () => [rectGhost(0, -0.15, -0.1, 0.15, 0.1)],
				done: () => !!flatOnMat() || !!pushedRoot(),
				async show() {
					await dragStage([-0.15, 0, -0.1], [0.15, 0, 0.1]);
					A.drawShape({ pos: [0, 0, 0], rot: [0, 0, 0], host: null, finish: 'oak' }, { kind: 'rect', u0: -0.15, v0: -0.1, u1: 0.15, v1: 0.1 }, 'Panel');
					setTool('select', { force: true });
				},
			},
			{
				text: 'Choose <b>Push/Pull</b> (P) and drag the rectangle up <b>24 mm</b>.',
				why: 'Outward from the mat makes a new solid. Type 24 during the drag for an exact value.',
				target: '#tool-push',
				ghost: () => (flatOnMat() ? [{ arrow: [[0, 0, 0], [0, 0.06, 0]] }] : []),
				done: () => !!pushedRoot(),
				async show() {
					const p = flatOnMat();
					if (!p) return needEarlier();
					await clickEl('#tool-push');
					setTool('push');
					await dragStage([0, 0, 0], [0, 0.024, 0]);
					A.pushPull(p.id, 0.024);
					setTool('select', { force: true });
				},
			},
			{
				text: 'With <b>Draw → Circle</b> (O), click the panel’s top and draw a <b>Ø 60 mm</b> circle on its left side.',
				why: 'Drawing on a face makes a region of that face; Push/Pull reads it next.',
				ghost: () => (pushedRoot() ? [circleGhost(0.024, -0.08, 0, 0.03)] : []),
				done: () => !!pushedRoot()?.op.features.length || parts().some((p) => p.host && p.op.kind === 'none'),
				async show() {
					const host = pushedRoot();
					if (!host) return needEarlier();
					await clickEl('#tool-draw');
					setTool('draw', { shape: 'circle' });
					await dragStage([-0.08, host.op.extent, 0], [-0.05, host.op.extent, 0]);
					A.drawShape({ pos: [0, host.op.extent, 0], rot: [0, 0, 0], host: { partId: host.id, face: 'top' }, finish: host.finish }, { kind: 'circle', cu: -0.08, cv: 0, r: 0.03 }, 'Circle');
					setTool('select', { force: true });
				},
			},
			{
				text: 'With <b>Push/Pull</b>, push the circle <b>down 8 mm</b>: it reads as a recess.',
				why: 'Inward makes a recess; past the far face cuts through. Adjust chips switch the reading afterwards.',
				ghost: () => [{ arrow: [[-0.08, 0.024, 0], [-0.08, 0.0, 0]] }],
				done: () => !!pushedRoot()?.op.features.some((f) => f.kind === 'recess'),
				async show() {
					const host = pushedRoot();
					const c = hostedOn(host);
					if (!c) return needEarlier();
					setTool('push');
					await dragStage([-0.08, host.op.extent, 0], [-0.08, host.op.extent - 0.008, 0]);
					A.pushPull(c.id, -0.008);
					setTool('select', { force: true });
				},
			},
			{
				text: 'Draw a <b>12 × 70 mm</b> rectangle on the top to the right, then push it <b>through</b> the panel.',
				why: 'A through cut keeps its through intent: thicken the panel later and it still goes through.',
				ghost: () => [rectGhost(0.024, 0.01, -0.035, 0.022, 0.035)],
				done: () => (pushedRoot()?.drawing.loops.length || 0) > 1,
				async show() {
					const host = pushedRoot();
					if (!host) return needEarlier();
					setTool('draw', { shape: 'rect' });
					await dragStage([0.01, host.op.extent, -0.035], [0.022, host.op.extent, 0.035]);
					const id = A.drawShape({ pos: [0, host.op.extent, 0], rot: [0, 0, 0], host: { partId: host.id, face: 'top' }, finish: host.finish }, { kind: 'rect', u0: 0.01, v0: -0.035, u1: 0.022, v1: 0.035 }, 'Slot');
					setTool('push');
					await dragStage([0.016, host.op.extent, 0], [0.016, -0.01, 0]);
					A.pushPull(id, -host.op.extent);
					setTool('select', { force: true });
				},
			},
			{
				text: 'Repeat the cut <b>×5</b>, every <b>22 mm</b> across: Properties → Cut through → <b>Repeat…</b>',
				why: 'A pattern inside one part: the five openings stay one feature with one count.',
				target: '[data-pattern-hole]',
				done: () => (pushedRoot()?.drawing.loops[1]?.pattern?.count || 0) >= 2,
				async show() {
					const host = pushedRoot();
					const hole = host?.drawing.loops[1];
					if (!hole) return needEarlier();
					A.select(host.id);
					await clickEl('[data-pattern-hole]');
					document.querySelector('[data-pattern-hole]')?.click();
					const form = document.querySelector('.inline-form');
					if (form) {
						const set = (k, v) => (form.querySelector(`[data-k="${k}"]`).value = v);
						set('n', '5');
						set('u', '22 mm');
						set('v', '0 mm');
						await clickEl('.inline-form [data-ok]');
						form.querySelector('[data-ok]').click();
					} else A.pattern(host.id, { hole: hole.key }, 5, [0.022, 0]);
				},
			},
			{
				text: 'Choose <b>Edges</b> (E) and drag down from the top rim to round it <b>4 mm</b>.',
				why: 'Edges round or chamfer the rims of a pushed part. Too large is held, never clipped.',
				target: '#tool-edges',
				done: () => (pushedRoot()?.op.edge.top || 0) > 0,
				async show() {
					const host = pushedRoot();
					if (!host) return needEarlier();
					await clickEl('#tool-edges');
					setTool('edges');
					await dragStage([0.15, host.op.extent, 0], [0.15, host.op.extent - 0.004, 0]);
					A.setEdge(host.id, { kind: 'round', top: 0.004 });
					setTool('select', { force: true });
				},
			},
			{
				text: 'Choose <b>Sage</b> in Properties → Finish.',
				target: '.finishes [data-finish=sage]',
				done: () => pushedRoot()?.finish === 'sage',
				async show() {
					const host = pushedRoot();
					if (!host) return needEarlier();
					A.select(host.id);
					await clickEl('.finishes [data-finish=sage]');
					A.setFinish(host.id, 'sage');
				},
			},
		],
		complete: 'One part, read in its Recipe: Drawing → Push 24 mm → Recess 8 mm → Cut through ×5 → Round top edge 4 mm → Finish.',
	},
	{
		id: 'table',
		title: 'Side table',
		blurb: 'Linked legs: change one and all four follow. A top drawn on the legs.',
		cam: { yaw: 0.65, pitch: 0.45, dist: 2.0, target: [0, 0.3, 0] },
		steps: [
			{
				text: 'Draw a <b>36 × 36 mm</b> square on the mat at the back-left corner (Draw → Rectangle).',
				ghost: () => [rectGhost(0, -0.218, -0.218, -0.182, -0.182)],
				done: () => parts().some((p) => p.op.kind !== 'turn'),
				async show() {
					await clickEl('#tool-draw');
					setTool('draw', { shape: 'rect' });
					await dragStage([-0.218, 0, -0.218], [-0.182, 0, -0.182]);
					A.drawShape({ pos: [-0.2, 0, -0.2], rot: [0, 0, 0], host: null, finish: 'oak' }, { kind: 'rect', u0: -0.018, v0: -0.018, u1: 0.018, v1: 0.018 }, 'Leg');
					setTool('select', { force: true });
				},
			},
			{
				text: 'Push it up <b>600 mm</b> (Push/Pull, type 600).',
				done: () => tall().length >= 1,
				async show() {
					const p = parts()[0];
					if (!p) return needEarlier();
					setTool('push');
					await dragStage([-0.2, 0, -0.2], [-0.2, 0.6, -0.2]);
					A.pushPull(p.id, 0.6);
					setTool('select', { force: true });
				},
			},
			{
				text: 'Make three <b>linked copies</b> (Copy ▾ → Linked copy) and move them to the other corners, <b>400 mm</b> apart.',
				why: 'A linked copy shares its drawing, volume and finish. Snapping places it; it never creates a tie.',
				target: '#ctx details',
				ghost: () => [rectGhost(0, 0.182, -0.218, 0.218, -0.182), rectGhost(0, -0.218, 0.182, -0.182, 0.218), rectGhost(0, 0.182, 0.182, 0.218, 0.218)],
				done: () => linkedGroup().length >= 4,
				async show() {
					const leg = tall()[0];
					if (!leg) return needEarlier();
					A.select(leg.id);
					for (const off of [[0.4, 0, 0], [0, 0, 0.4], [0.4, 0, 0.4]].slice(Math.max(0, linkedGroup().length - 1))) {
						await clickEl('#ctx details');
						A.linkedCopy(leg.id, off);
						A.select(leg.id);
						await wait(200);
					}
				},
			},
			{
				text: 'Draw the top on the legs: a <b>480 × 480 mm</b> rectangle starting on a leg top, then push it up <b>22 mm</b> as a <b>New part</b>.',
				why: 'A drawing larger than the face it starts on reads as a new part.',
				ghost: () => [rectGhost(0.6, -0.24, -0.24, 0.24, 0.24)],
				done: () => parts().some((p) => p.op.kind === 'push' && D.effectivePart(obj(), p).pos[1] >= 0.59),
				async show() {
					const leg = tall()[0];
					if (!leg) return needEarlier();
					setTool('draw', { shape: 'rect' });
					await dragStage([-0.24, 0.6, -0.24], [0.24, 0.6, 0.24]);
					const id = A.drawShape({ pos: [0, 0.6, 0], rot: [0, 0, 0], host: { partId: leg.id, face: 'top' }, finish: 'oak' }, { kind: 'rect', u0: -0.24, v0: -0.24, u1: 0.24, v1: 0.24 }, 'Top');
					setTool('push');
					await dragStage([0, 0.6, 0], [0, 0.622, 0]);
					A.pushPull(id, 0.022, 'new');
					setTool('select', { force: true });
				},
			},
			{
				text: 'Round the top’s edges <b>6 mm</b> (Edges, or Properties → Top edge).',
				done: () => parts().some((p) => p.op.kind === 'push' && p.pos[1] >= 0.59 && p.op.edge.top > 0),
				async show() {
					const top = parts().find((p) => p.op.kind === 'push' && p.pos[1] >= 0.59);
					if (!top) return needEarlier();
					setTool('edges');
					await dragStage([0.24, 0.622, 0], [0.24, 0.616, 0]);
					A.setEdge(top.id, { kind: 'round', top: 0.006 });
					setTool('select', { force: true });
				},
			},
			{
				text: 'Change one leg: set its <b>Width</b> to <b>45 mm</b> in Properties. Every linked leg follows.',
				why: 'Width is measured from the drawing; typing it stretches the drawing. The other legs share it.',
				target: '#fwidth',
				done: () => linkedGroup().length >= 4 && linkedGroup().every((p) => near(D.portValue(D.effectivePart(obj(), p), 'width'), 0.045, 0.002)),
				async show() {
					const leg = linkedGroup()[1];
					if (!leg) return needEarlier();
					A.select(leg.id);
					await clickEl('#fwidth');
					A.setPort({ scope: 'part', id: leg.id, port: 'width' }, 0.045);
				},
			},
			{
				text: 'Give the legs <b>Walnut</b>: one finish change, all four follow.',
				target: '.finishes [data-finish=walnut]',
				done: () => linkedGroup().length >= 4 && linkedGroup().every((p) => p.finish === 'walnut'),
				async show() {
					const leg = linkedGroup()[0];
					if (!leg) return needEarlier();
					A.select(leg.id);
					await clickEl('.finishes [data-finish=walnut]');
					A.setFinish(leg.id, 'walnut');
				},
			},
		],
		complete: 'Four linked legs and a top. Select a leg and choose Copy ▾ → Make independent to let one leg differ.',
	},
	{
		id: 'shelf',
		title: 'Parametric bookshelf',
		blurb: 'Values first, names on demand, = to tie. Drive Height and Width.',
		cam: { yaw: 0.45, pitch: 0.3, dist: 3.0, target: [0.4, 0.6, 0.14] },
		steps: [
			{
				text: 'Draw the side panel: an <b>18 × 280 mm</b> rectangle on the mat at the origin.',
				ghost: () => [rectGhost(0, 0, 0, 0.018, 0.28)],
				done: () => parts().length >= 1,
				async show() {
					setTool('draw', { shape: 'rect' });
					await dragStage([0, 0, 0], [0.018, 0, 0.28]);
					A.drawShape({ pos: [0, 0, 0], rot: [0, 0, 0], host: null, finish: 'oak' }, { kind: 'rect', u0: 0, v0: 0, u1: 0.018, v1: 0.28 }, 'Side');
					setTool('select', { force: true });
				},
			},
			{
				text: 'Push it up <b>1.2 m</b>.',
				done: () => tall().length >= 1,
				async show() {
					const p = parts()[0];
					if (!p) return needEarlier();
					setTool('push');
					await dragStage([0.009, 0, 0.14], [0.009, 1.2, 0.14]);
					A.pushPull(p.id, 1.2);
					setTool('select', { force: true });
				},
			},
			{
				text: 'Name its height: Properties → Height → <b>Name…</b> → “Height”.',
				why: 'Values come first. A name is given only when the value matters elsewhere.',
				target: '#fheight + .name-it, #fheight ~ .name-it',
				done: () => !!param('Height'),
				async show() {
					const p = tall()[0];
					if (!p) return needEarlier();
					A.select(p.id);
					await clickEl('#fheight ~ .name-it');
					A.nameValue({ scope: 'part', id: p.id, port: 'height' }, 'Height');
				},
			},
			{
				text: '<b>Duplicate</b> the side (⌘D) and move it <b>800 mm</b> along X. Then type <b>= Height</b> in the copy’s Height field.',
				why: 'A duplicate is independent: it copies values, not ties. = makes the tie explicitly.',
				done: () => obj().bindings.filter((b) => b.target.port === 'height').length >= 2,
				async show() {
					const side = tall()[0];
					if (!side || !param('Height')) return needEarlier();
					let copy = tall()[1];
					if (!copy) {
						A.select(side.id);
						await clickEl('#ctx details');
						const id = A.duplicate(side.id, [0.8, 0, 0]);
						copy = D.partOf(obj(), id);
					}
					A.select(copy.id);
					await clickEl('#fheight');
					A.setExpr({ scope: 'part', id: copy.id, port: 'height' }, '= Height');
				},
			},
			{
				text: 'Name the copy’s <b>X</b> position “Width”: it is the spacing between the sides.',
				target: '#fx ~ .name-it',
				done: () => !!param('Width'),
				async show() {
					const copy = tall()[1];
					if (!copy) return needEarlier();
					A.select(copy.id);
					await clickEl('#fx ~ .name-it');
					A.nameValue({ scope: 'part', id: copy.id, port: 'x' }, 'Width');
				},
			},
			{
				text: 'Draw a shelf between the sides (<b>782 × 280 mm</b>, from X 18 mm) and push it up <b>18 mm</b>.',
				ghost: () => [rectGhost(0, 0.018, 0, 0.8, 0.28)],
				done: () => parts().some((p) => p.op.kind === 'push' && near(D.effectivePart(obj(), p).op.extent, 0.018, 0.003)),
				async show() {
					setTool('draw', { shape: 'rect' });
					await dragStage([0.018, 0, 0], [0.8, 0, 0.28]);
					const id = A.drawShape({ pos: [0.018, 0, 0], rot: [0, 0, 0], host: null, finish: 'oak' }, { kind: 'rect', u0: 0, v0: 0, u1: 0.782, v1: 0.28 }, 'Shelf');
					setTool('push');
					await dragStage([0.4, 0, 0.14], [0.4, 0.018, 0.14]);
					A.pushPull(id, 0.018);
					setTool('select', { force: true });
				},
			},
			{
				text: 'Tie the shelf’s Width: type <b>= Width − 18 mm</b> in its Width field.',
				why: 'One name with a constant is supported here. Several names in one expression need production confirmation and are refused.',
				target: '#fwidth',
				done: () => obj().bindings.some((b) => b.target.port === 'width'),
				async show() {
					const shelf = shelfPart();
					if (!shelf || !param('Width')) return needEarlier();
					A.select(shelf.id);
					await clickEl('#fwidth');
					A.setExpr({ scope: 'part', id: shelf.id, port: 'width' }, '= Width - 18 mm');
				},
			},
			{
				text: '<b>Repeat</b> the shelf up the sides: direction <b>Y</b>, <b>Fit</b>, <b>×4</b>, and tie the fit length <b>= Height − 18 mm</b>.',
				why: 'Repeat keeps count and spacing as one persistent relationship; Fit spreads the members over a length.',
				target: '#ctx-repeat, #hud',
				done: () => obj().repeats.some((r) => D.effectiveRepeat(obj(), r).count >= 3 && D.bindingFor(obj(), 'repeat', r.id, 'length')),
				async show() {
					const shelf = shelfPart();
					if (!shelf || !param('Height')) return needEarlier();
					A.select(shelf.id);
					let r = obj().repeats.find((x) => x.partId === shelf.id);
					if (!r) {
						await clickEl('#ctx-repeat');
						A.repeatStart(shelf.id, 'y', 0.3, 2);
						r = obj().repeats.find((x) => x.partId === shelf.id);
					}
					await clickEl('[data-axis=y]');
					A.repeatUpdate(r.id, { axis: 'y' });
					await clickEl('[data-mode=fit]');
					A.repeatUpdate(r.id, { mode: 'fit', length: 1.182 });
					await clickEl('#hud-plus');
					A.repeatUpdate(r.id, { count: 4 });
					await clickEl('#hud-value');
					A.setExpr({ scope: 'repeat', id: r.id, port: 'length' }, '= Height - 18 mm');
					A.repeatClose();
				},
			},
			{
				text: 'Drive it: in <b>Values</b>, set <b>Height</b> to <b>1.6 m</b> and <b>Width</b> to <b>1.0 m</b>.',
				why: 'Every tied part and the repeat follow. Snapping never created any of these ties; you named and tied each one.',
				target: '#tab-values',
				done: () => near(param('Height')?.value || 0, 1.6, 0.01) && near(param('Width')?.value || 0, 1.0, 0.01),
				async show() {
					const h = param('Height');
					const w = param('Width');
					if (!h || !w) return needEarlier();
					await clickEl('#tab-values');
					$('tab-values').click();
					await wait(150);
					await clickEl(`[data-param="${h.id}"]`);
					A.setParam(h.id, 1.6);
					await clickEl(`[data-param="${w.id}"]`);
					A.setParam(w.id, 1.0);
					const b = D.objectBounds(obj());
					frameBox(b.min, b.max);
				},
			},
		],
		complete: 'A bookshelf driven by two names. Values shows Height and Width; Ties lists every reference and Make independent keeps a part’s current value.',
	},
];

function shelfPart() {
	return parts().find((p) => p.op.kind === 'push' && D.effectivePart(obj(), p).op.extent < 0.05 && !p.host);
}

function vaseWorld(p) {
	const d = S.draft;
	const yaw = d?.yaw ?? 0;
	const axis = d?.axis || [0, 0, 0];
	return [axis[0] + Math.cos(yaw) * p[0], axis[1] + p[1], axis[2] - Math.sin(yaw) * p[0]];
}

function needEarlier() {
	toast('This demonstration needs the earlier steps. Use Restart to begin the lesson again.', 'refused');
	throw new Error('needs-earlier');
}

// ---------------------------------------------------------------------------
// Gestures · an animated cursor glyph over real targets.

let fast = false;
const wait = (ms) => new Promise((r) => setTimeout(r, fast ? 0 : ms));
let glyphAt = null;

function ensureGlyph() {
	if (glyph) return glyph;
	glyph = document.createElement('div');
	glyph.className = 'cursor-glyph';
	glyph.innerHTML = '<svg viewBox="0 0 22 22" width="22" height="22"><path d="M3 2l14 9-6 1.6L8 19z" fill="#1f3026" stroke="#f4f1e7" stroke-width="1.4"/></svg>';
	glyph.style.opacity = '0';
	document.body.append(glyph);
	return glyph;
}

async function moveTo(pt, ms = 520) {
	if (fast) return;
	const g = ensureGlyph();
	g.style.opacity = '1';
	const from = glyphAt || [pt[0] - 80, pt[1] + 60];
	const t0 = performance.now();
	S.learnAnim = true;
	await new Promise((res) => {
		const step = (now) => {
			let k = Math.min(1, (now - t0) / ms);
			k = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
			const x = from[0] + (pt[0] - from[0]) * k;
			const y = from[1] + (pt[1] - from[1]) * k;
			g.style.left = `${x}px`;
			g.style.top = `${y}px`;
			if (k < 1) requestAnimationFrame(step);
			else res();
		};
		requestAnimationFrame(step);
	});
	glyphAt = pt;
}

async function press() {
	if (fast) return;
	const g = ensureGlyph();
	g.classList.remove('press');
	void g.offsetWidth;
	g.classList.add('press');
	await wait(220);
}

async function clickEl(sel) {
	const el = [...document.querySelectorAll(sel)].find((e) => e.offsetParent !== null);
	if (!el) return false;
	const r = el.getBoundingClientRect();
	await moveTo([r.left + r.width / 2, r.top + r.height / 2]);
	await press();
	return true;
}

function stagePage(p) {
	const canvas = $('marks');
	if (!V || !canvas) return null;
	const s = project(V, p);
	if (!s) return null;
	const r = canvas.getBoundingClientRect();
	return [r.left + s[0], r.top + s[1]];
}

async function clickStage(p) {
	const pt = stagePage(p);
	if (!pt) return;
	await moveTo(pt);
	await press();
}

async function dragPage(a, b) {
	await moveTo(a);
	await press();
	await moveTo(b, 700);
	await wait(120);
}

async function dragStage(a, b) {
	const pa = stagePage(a);
	const pb = stagePage(b);
	if (!pa || !pb) return;
	await dragPage(pa, pb);
}

function hideGlyph() {
	if (glyph) glyph.style.opacity = '0';
	glyphAt = null;
	S.learnAnim = false;
}

// ---------------------------------------------------------------------------
// Panel

export function lessons() {
	return LESSONS.map((l) => ({ id: l.id, title: l.title, blurb: l.blurb }));
}

export function initLearn() {
	hooks.learn = onEvent;
	hooks.lessons = lessons;
	hooks.openLesson = openLesson;
	$('learn-toggle').onclick = () => {
		const el = $('learn');
		if (!el.hidden) return closeLearn();
		el.hidden = false;
		$('learn-toggle').setAttribute('aria-expanded', 'true');
		renderPanel();
	};
	S.learnOverlay = overlay;
}

export function openLesson(id) {
	const def = LESSONS.find((l) => l.id === id);
	if (!def) return;
	A.resetWorkspace(def.title);
	setTool('select', { force: true });
	lesson = { def, i: 0, playing: false };
	$('learn').hidden = false;
	$('learn-toggle').setAttribute('aria-expanded', 'true');
	Object.assign(S.cam, def.cam, { target: [...def.cam.target] });
	requestRender();
	renderPanel();
}

function closeLearn() {
	lesson = null;
	clearHighlight();
	hideGlyph();
	$('learn').hidden = true;
	$('learn-toggle').setAttribute('aria-expanded', 'false');
	requestRender();
}

let pending = false;
function onEvent() {
	if (!lesson || pending) return;
	pending = true;
	queueMicrotask(() => {
		pending = false;
		if (!lesson) return;
		const step = lesson.def.steps[lesson.i];
		if (step && !lesson.playing) {
			try {
				if (step.done()) step._met = true;
			} catch {
				/* a finder may be momentarily undefined */
			}
		}
		renderPanel();
	});
}

function stepMet(step) {
	try {
		return step.done();
	} catch {
		return false;
	}
}

function renderPanel() {
	const el = $('learn');
	if (el.hidden) return;
	clearHighlight();
	if (!lesson) {
		el.innerHTML = `<div class="learn-top"><h2>Learn</h2><span class="grow"></span><button type="button" id="learn-close">Close</button></div>
			<p>Four objects built from an empty workspace with the real tools. Each step can be shown, then done by you.</p>
			${LESSONS.map((l) => `<div class="lesson"><b>${l.title}</b><small>${l.blurb}</small><button type="button" class="primary" data-lesson="${l.id}">Start</button></div>`).join('')}
			<p style="margin-top:8px">Acceptance checks for engineering live in <a href="?verify">Verify</a>.</p>`;
		el.querySelectorAll('[data-lesson]').forEach((b) => (b.onclick = () => openLesson(b.dataset.lesson)));
		$('learn-close').onclick = closeLearn;
		return;
	}
	const { def } = lesson;
	if (lesson.i >= def.steps.length) {
		if (!lesson.framed) {
			lesson.framed = true;
			hooks.frame?.();
		}
		el.innerHTML = `<div class="learn-top"><h2>${def.title}</h2><span class="grow"></span><button type="button" id="learn-all">All lessons</button></div>
			<div class="step-card done"><div class="n">Complete</div><p>${def.complete}</p><div class="row"><button type="button" id="learn-recipe">Read the Recipe</button><button type="button" id="learn-restart">Build it again</button></div></div>`;
		$('learn-all').onclick = () => ((lesson = null), renderPanel());
		$('learn-recipe').onclick = () => document.getElementById('tab-recipe').click();
		$('learn-restart').onclick = () => openLesson(def.id);
		return;
	}
	const step = def.steps[lesson.i];
	const met = stepMet(step);
	el.innerHTML = `<div class="learn-top"><h2>${def.title}</h2><span class="grow"></span><button type="button" id="learn-play" ${lesson.playing ? 'disabled' : ''}>Watch all</button><button type="button" id="learn-all">All lessons</button></div>
		<p>${def.blurb}</p>
		<ol class="steps">${def.steps.map((s, i) => `<li class="${i < lesson.i ? 'done' : i === lesson.i ? 'now' : ''}">${i + 1}</li>`).join('')}</ol>
		<div class="step-card${met ? ' done' : ''}"><div class="n">Step ${lesson.i + 1} of ${def.steps.length}${met ? ' · done' : ' · your turn'}</div><p>${step.text}</p>${step.why ? `<p class="why">${step.why}</p>` : ''}
		<div class="row"><button type="button" id="learn-show" ${lesson.playing || met ? 'disabled' : ''}>Show me</button><button type="button" class="primary" id="learn-next" ${met && !lesson.playing ? '' : 'disabled'}>${lesson.i === def.steps.length - 1 ? 'Finish' : 'Next'} →</button><span class="grow"></span><button type="button" id="learn-restart">Restart</button></div></div>`;
	$('learn-play').onclick = playAll;
	$('learn-all').onclick = () => ((lesson = null), renderPanel());
	$('learn-show').onclick = () => showStep();
	$('learn-next').onclick = () => {
		lesson.i += 1;
		renderPanel();
		requestRender();
	};
	$('learn-restart').onclick = () => openLesson(def.id);
	if (!met && step.target && !lesson.playing) {
		for (const sel of step.target.split(',')) {
			const t = [...document.querySelectorAll(sel.trim())].find((e) => e.offsetParent !== null);
			if (t) {
				t.classList.add('highlight');
				break;
			}
		}
	}
	requestRender();
}

function clearHighlight() {
	document.querySelectorAll('.highlight').forEach((e) => e.classList.remove('highlight'));
}

async function showStep() {
	const step = lesson.def.steps[lesson.i];
	lesson.playing = true;
	renderPanel();
	try {
		await step.show();
	} catch (err) {
		if (err.message !== 'needs-earlier') throw err;
	} finally {
		hideGlyph();
		if (lesson) {
			lesson.playing = false;
			renderPanel();
		}
	}
}

async function playAll() {
	if (!lesson) return;
	const def = lesson.def;
	lesson.playing = true;
	renderPanel();
	try {
		while (lesson && lesson.def === def && lesson.i < def.steps.length) {
			const step = def.steps[lesson.i];
			if (!stepMet(step)) await step.show();
			await wait(250);
			if (!stepMet(step)) break;
			lesson.i += 1;
			renderPanel();
		}
	} catch (err) {
		if (err.message !== 'needs-earlier') throw err;
	} finally {
		hideGlyph();
		if (lesson) {
			lesson.playing = false;
			renderPanel();
		}
	}
}

// ---------------------------------------------------------------------------
// Overlay: ghost geometry for the current step.

function overlay(ctx, V2, h) {
	if (!lesson || S.workspace !== 'studio') return;
	const step = lesson.def.steps[lesson.i];
	if (!step || stepMet(step)) return;
	let ghosts = [];
	try {
		ghosts = step.ghost ? step.ghost() : [];
	} catch {
		ghosts = [];
	}
	ctx.save();
	const t = performance.now() / 1000;
	ctx.globalAlpha = 0.55 + 0.3 * Math.sin(t * 3);
	S.learnAnim = true;
	for (const gh of ghosts) {
		if (gh.pts) {
			const pts = gh.pts.map((p) => h.project(V2, p));
			if (pts.some((p) => !p)) continue;
			h.poly(pts, '#b08a3e', 2, gh.dash ? [10, 4, 2, 4] : [6, 4], gh.closed);
		} else if (gh.dot) {
			const p = h.project(V2, gh.dot);
			if (p) h.dot(p, gh.smooth ? 5 : 4, gh.smooth ? '#fff' : '#b08a3e', '#b08a3e');
		} else if (gh.arrow) {
			h.arrow(gh.arrow[0], M.v3.norm(M.v3.sub(gh.arrow[1], gh.arrow[0])), '#b08a3e', 46);
		}
	}
	if (step.stagePoint) {
		const p = h.project(V2, step.stagePoint());
		if (p) {
			ctx.beginPath();
			ctx.arc(p[0], p[1], 8 + 4 * Math.sin(t * 4), 0, Math.PI * 2);
			ctx.strokeStyle = '#b08a3e';
			ctx.lineWidth = 2;
			ctx.stroke();
		}
	}
	ctx.restore();
}

/** Verify: build a lesson end to end through its demonstrations, without animation. */
export async function runLesson(id) {
	const def = LESSONS.find((l) => l.id === id);
	openLesson(id);
	fast = true;
	const failed = [];
	try {
		for (let i = 0; i < def.steps.length; i += 1) {
			lesson.i = i;
			const step = def.steps[i];
			if (!stepMet(step)) await step.show();
			if (!stepMet(step)) failed.push(i + 1);
		}
	} finally {
		fast = false;
		closeLearn();
	}
	return { failed, parts: obj().parts.length, entries: S.history.entries.length };
}

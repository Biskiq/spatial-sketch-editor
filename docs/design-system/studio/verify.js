// Object Studio specimen · Verify. Engineering acceptance checks, run on a fresh
// workspace through the same actions as the Stage and Learn. They are
// instruments for reviewers, not tutorials.

import * as D from './model.js';
import * as A from './actions.js';
import { S, obj, undo, redo, save, isDirty, commit } from './state.js';
import { runLesson } from './learn.js';

const $ = (id) => document.getElementById(id);

const sheet = (y = 0, host = null) => ({ pos: [0, y, 0], rot: [0, 0, 0], host, finish: 'oak' });
const panel = () => {
	const id = A.drawShape(sheet(), { kind: 'rect', u0: -0.15, v0: -0.1, u1: 0.15, v1: 0.1 }, 'Panel');
	A.pushPull(id, 0.024);
	return id;
};
const part = (id) => D.partOf(obj(), id);
const eff = (id) => D.effectivePart(obj(), part(id));
const size = (id, port) => D.portValue(eff(id), port);
const near = (a, b, t = 1e-6) => Math.abs(a - b) <= t;
const entries = () => S.history.entries.length;

const CHECKS = [
	{
		name: 'One accepted act is one history entry',
		run() {
			panel();
			return [entries() === 2, `${entries()} entries after Draw + Push`];
		},
	},
	{
		name: 'A too-large round is held locally; the accepted part is unchanged',
		run() {
			const id = panel();
			A.setEdge(id, { kind: 'round', top: 0.05 });
			const held = S.held[id];
			return [!!held && part(id).op.edge.top === 0 && entries() === 2, held ? `held: ${held.issues[0].code}` : 'not held'];
		},
	},
	{
		name: 'Held attempt survives selection, Save, duplication and other edits',
		run() {
			const id = panel();
			A.setEdge(id, { kind: 'round', top: 0.05 });
			A.select(null);
			save();
			const copy = A.duplicate(id);
			const other = A.drawShape(sheet(), { kind: 'circle', cu: 0.4, cv: 0, r: 0.03 }, 'Disc');
			A.pushPull(other, 0.01);
			return [!!S.held[id] && !S.held[copy] && part(copy).op.edge.top === 0, `held on original: ${!!S.held[id]} · copy accepted edge ${part(copy).op.edge.top}`];
		},
	},
	{
		name: 'Save writes accepted source only',
		run() {
			const id = panel();
			A.setEdge(id, { kind: 'round', top: 0.05 });
			save();
			const saved = S.history.entries[S.savedCursor - 1].after.doc.objects[S.objectId];
			return [!isDirty() && saved.parts.find((p) => p.id === id).op.edge.top === 0 && !!S.held[id], 'saved edge 0 · attempt still held'];
		},
	},
	{
		name: 'Undo discards the newest held attempt before history',
		run() {
			const id = panel();
			A.setEdge(id, { kind: 'round', top: 0.05 });
			undo();
			return [!S.held[id] && S.history.cursor === 2, `held cleared · cursor ${S.history.cursor}`];
		},
	},
	{
		name: 'Repairing a held attempt commits one “(repaired)” entry',
		run() {
			const id = panel();
			A.setEdge(id, { kind: 'round', top: 0.05 });
			A.fixHeld(id, 'fit-edge');
			const e = S.history.entries[S.history.cursor - 1];
			return [!S.held[id] && /repaired/.test(e.label) && part(id).op.edge.top > 0 && part(id).op.edge.top < 0.05, `${e.label} · ${D.fmtLen(part(id).op.edge.top)}`];
		},
	},
	{
		name: 'Collinear anchors are admitted and keep their identities',
		run() {
			const id = A.drawShape(sheet(), { kind: 'outline', pts: [[0, 0], [0.1, 0], [0.2, 0], [0.2, 0.1], [0, 0.1]] }, 'Collinear');
			const ok1 = A.pushPull(id, 0.02);
			const keys = part(id).drawing.loops[0].anchors.map((a) => a.key);
			return [ok1 && keys.length === 5, `anchors ${keys.join(',')}`];
		},
	},
	{
		name: 'A through cut keeps its through intent when the part thickens',
		run() {
			const id = panel();
			const slot = A.drawShape(sheet(0.024, { partId: id, face: 'top' }), { kind: 'rect', u0: 0.01, v0: -0.035, u1: 0.022, v1: 0.035 }, 'Slot');
			A.pushPull(slot, -0.024);
			A.pushPull(id, 0.05);
			const p = part(id);
			return [p.drawing.loops.length === 2 && near(p.op.extent, 0.05) && !!D.partMesh(D.effectivePart(obj(), p)), `openings ${p.drawing.loops.length - 1} at ${D.fmtLen(p.op.extent)}`];
		},
	},
	{
		name: 'Join, Recess and Cut through are one Push/Pull, switchable afterwards',
		run() {
			const id = panel();
			const c = A.drawShape(sheet(0.024, { partId: id, face: 'top' }), { kind: 'circle', cu: -0.08, cv: 0, r: 0.03 }, 'Circle');
			A.pushPull(c, -0.008);
			const recess = part(id).op.features.some((f) => f.kind === 'recess');
			const n = entries();
			S.last.chips.find((x) => x.label === 'Join').run();
			const boss = part(id).op.features.some((f) => f.kind === 'boss');
			return [recess && boss && entries() === n, `recess → join in place · entries ${n} → ${entries()}`];
		},
	},
	{
		name: 'Repeat mints and retires members inside one creation entry',
		run() {
			const id = panel();
			const n = entries();
			const r = A.repeatStart(id, 'x', 0.35, 2);
			A.repeatUpdate(r, { count: 5 });
			const five = D.evaluate(obj()).items.filter((i) => i.repeatId === r).length;
			A.repeatUpdate(r, { count: 3 });
			const three = D.evaluate(obj()).items.filter((i) => i.repeatId === r).length;
			A.repeatClose();
			return [five >= 4 && three >= 2 && five > three && entries() === n + 1, `members ${five} → ${three} · ${entries() - n} entry`];
		},
	},
	{
		name: 'A typed recess depth edits in place; one as deep as the part is held',
		run() {
			const id = panel();
			const c = A.drawShape(sheet(0.024, { partId: id, face: 'top' }), { kind: 'circle', cu: -0.08, cv: 0, r: 0.03 }, 'Circle');
			A.pushPull(c, -0.008);
			const f = part(id).op.features[0];
			A.commitFeature(id, f, 0.012);
			const typed = part(id).op.features[0].depth;
			A.commitFeature(id, part(id).op.features[0], 0.024);
			const held = S.held[id];
			return [near(typed, 0.012) && !!held && near(part(id).op.features[0].depth, 0.012), `depth ${D.fmtLen(typed)} · ${held ? `held: ${D.issueWords(held.issues[0])}` : 'not held'}`];
		},
	},
	{
		name: 'Remove repeat leaves the one source part',
		run() {
			const id = panel();
			const r = A.repeatStart(id, 'x', 0.35, 4);
			A.repeatClose();
			A.removeRepeat(r);
			const members = D.evaluate(obj()).items.filter((i) => i.repeatId === r).length;
			return [members === 0 && obj().repeats.length === 0 && !!part(id), `members ${members} · repeats ${obj().repeats.length}`];
		},
	},
	{
		name: 'Resize stretches and keeps an opening its size; Scale grows it',
		run() {
			const id = panel();
			const c = A.drawShape(sheet(0.024, { partId: id, face: 'top' }), { kind: 'rect', u0: 0.06, v0: -0.03, u1: 0.09, v1: 0.03 }, 'Slot');
			A.pushPull(c, -0.024);
			const hw = () => {
				const h = part(id).drawing.loops[1].anchors.map((a) => a.u);
				return Math.max(...h) - Math.min(...h);
			};
			const w0 = hw();
			A.setPort({ scope: 'part', id, port: 'width' }, 0.4);
			const stretched = hw();
			commit(D.changePart(obj(), D.scalePart(part(id), 1.5), 'Scale ×1.50'));
			const scaled = hw();
			return [near(w0, 0.03) && near(stretched, 0.03) && near(size(id, 'width'), 0.6) && near(scaled, 0.045), `opening ${D.fmtLen(w0)} → resize ${D.fmtLen(stretched)} → scale ${D.fmtLen(scaled)}`];
		},
	},
	{
		name: 'Snapping and moving never create a tie',
		run() {
			const id = panel();
			A.movePart(id, [0.05, 0, 0]);
			A.duplicate(id);
			return [obj().bindings.length === 0 && obj().params.length === 0, `${obj().bindings.length} ties`];
		},
	},
	{
		name: 'A duplicate is independent',
		run() {
			const id = panel();
			const copy = A.duplicate(id);
			A.setPort({ scope: 'part', id, port: 'width' }, 0.4);
			return [near(size(copy, 'width'), 0.3, 1e-4) && near(size(id, 'width'), 0.4, 1e-4), `original ${D.fmtLen(size(id, 'width'))} · copy ${D.fmtLen(size(copy, 'width'))}`];
		},
	},
	{
		name: 'A linked copy follows; Make independent stops it',
		run() {
			const id = panel();
			const copy = A.linkedCopy(id);
			A.setPort({ scope: 'part', id: copy, port: 'width' }, 0.4);
			const follows = near(size(id, 'width'), 0.4, 1e-4);
			A.makeIndependent(copy);
			A.setPort({ scope: 'part', id: copy, port: 'width' }, 0.2);
			return [follows && near(size(id, 'width'), 0.4, 1e-4) && near(size(copy, 'width'), 0.2, 1e-4), `followed ${follows} · after independent ${D.fmtLen(size(id, 'width'))} / ${D.fmtLen(size(copy, 'width'))}`];
		},
	},
	{
		name: 'Name on demand and = tie; a named value drives every dependant',
		run() {
			const id = panel();
			A.nameValue({ scope: 'part', id, port: 'height' }, 'Thickness');
			const copy = A.duplicate(id);
			A.setExpr({ scope: 'part', id: copy, port: 'height' }, '= Thickness');
			A.setParam(obj().params[0].id, 0.04);
			return [near(eff(id).op.extent, 0.04) && near(eff(copy).op.extent, 0.04), `both ${D.fmtLen(eff(copy).op.extent)}`];
		},
	},
	{
		name: 'Driven manipulation solves through a single driver',
		run() {
			const id = panel();
			A.nameValue({ scope: 'part', id, port: 'height' }, 'Thickness');
			const copy = A.duplicate(id);
			A.setExpr({ scope: 'part', id: copy, port: 'height' }, '= Thickness + 10 mm');
			A.setPort({ scope: 'part', id: copy, port: 'height' }, 0.05);
			return [near(obj().params[0].value, 0.04, 1e-6) && near(eff(id).op.extent, 0.04, 1e-6), `Thickness → ${D.fmtLen(obj().params[0].value)}`];
		},
	},
	{
		name: 'Several names in one expression are refused, not approximated',
		run() {
			const id = panel();
			A.nameValue({ scope: 'part', id, port: 'height' }, 'Thickness');
			A.nameValue({ scope: 'part', id, port: 'width' }, 'Span');
			const n = obj().bindings.length;
			const okd = A.setExpr({ scope: 'part', id, port: 'depth' }, '= Thickness + Span');
			return [!okd && obj().bindings.length === n, 'refused · ties unchanged'];
		},
	},
	{
		name: 'A refused edit names the tie that owns it',
		run() {
			const id = panel();
			A.nameValue({ scope: 'part', id, port: 'width' }, 'Span');
			const okd = A.moveAnchor(id, 100, 1, -0.2, -0.1);
			return [!okd && /Span/.test(S.refused?.message || ''), S.refused?.message || 'no refusal'];
		},
	},
	{
		name: 'Make independent keeps the evaluated value',
		run() {
			const id = panel();
			A.nameValue({ scope: 'part', id, port: 'height' }, 'Thickness');
			A.setParam(obj().params[0].id, 0.03);
			A.unbind(obj().bindings[0].id);
			return [obj().bindings.length === 0 && near(part(id).op.extent, 0.03), `extent ${D.fmtLen(part(id).op.extent)}`];
		},
	},
	{
		name: 'Turn: closure is derived; a point across the centre line is refused, not clamped',
		run() {
			const ok = A.turnSilhouette([0, 0, 0], [[0.04, 0], [0.07, 0.08, true], [0.03, 0.2]]);
			const bad = A.turnSilhouette([0.3, 0, 0], [[0.04, 0], [-0.02, 0.1], [0.03, 0.2]]);
			const p = part(ok);
			return [!!ok && bad === null && p.drawing.loops[0].closed === false && obj().parts.length === 1, `accepted 1 · refused across the line`];
		},
	},
	{
		name: 'Turn: dragging an anchor across the centre line is held, then repaired',
		run() {
			const id = A.turnSilhouette([0, 0, 0], [[0.04, 0], [0.07, 0.08, true], [0.03, 0.2]]);
			A.moveAnchor(id, 100, 2, -0.02, 0.08);
			const held = !!S.held[id];
			A.fixHeld(id, 'centre');
			return [held && !S.held[id] && part(id).drawing.loops[0].anchors[1].u === 0, 'held → moved onto centre line'];
		},
	},
	{
		name: 'Vessel wall too thick is held; the thickest fitting wall repairs it',
		run() {
			const id = A.turnSilhouette([0, 0, 0], [[0.04, 0], [0.07, 0.08, true], [0.03, 0.2]]);
			A.setTurnMode(id, 'vessel');
			A.setWall(id, { wall: 0.2 });
			const held = !!S.held[id];
			A.fixHeld(id, 'fit-wall');
			return [held && !S.held[id] && part(id).op.wall < 0.2 && part(id).op.wall > 0, `wall ${D.fmtLen(part(id).op.wall)}`];
		},
	},
	{
		name: 'Drawing View edits share source and Undo',
		run() {
			const id = panel();
			const before = part(id).drawing.loops[0].anchors[0].u;
			A.moveAnchor(id, 100, 1, -0.2, -0.1);
			const moved = part(id).drawing.loops[0].anchors[0].u;
			undo();
			const back = part(id).drawing.loops[0].anchors[0].u;
			redo();
			return [moved === -0.2 && back === before && part(id).drawing.loops[0].anchors[0].u === -0.2, `${before} → ${moved} → undo ${back}`];
		},
	},
	{
		name: 'World: Duplicate makes a new object; Linked copy shares it',
		run() {
			panel();
			const e = A.placeInWorld(S.objectId);
			A.worldDuplicate(e, false);
			A.worldDuplicate(e, true);
			const w = S.doc.world;
			return [w.length === 3 && w[1].objectId !== w[0].objectId && w[2].objectId === w[0].objectId, `${Object.keys(S.doc.objects).length} definitions for 3 placements`];
		},
	},
	...['vase', 'panel', 'table', 'shelf'].map((id) => ({
		name: `Learn · ${id} builds end to end with real operations`,
		async run() {
			const r = await runLesson(id);
			return [r.failed.length === 0, r.failed.length ? `steps not met: ${r.failed.join(', ')}` : `${r.parts} parts · ${r.entries} entries`];
		},
	})),
];

export function initVerify() {
	if (!new URLSearchParams(location.search).has('verify')) return;
	const el = $('verify');
	el.hidden = false;
	el.innerHTML = `<h2>Verify · acceptance checks</h2><p>Each check starts from an empty workspace and drives the same actions as the Stage. These are engineering instruments; Learn holds the tutorials.</p>
		<p><button type="button" id="verify-run">Run all</button> <a href="./index.html">Close</a> <span id="verify-sum"></span></p>
		<table><thead><tr><th>Check</th><th>Result</th><th>Detail</th></tr></thead><tbody id="verify-rows">${CHECKS.map((c, i) => `<tr><td>${c.name}</td><td id="vr-${i}">·</td><td id="vd-${i}"></td></tr>`).join('')}</tbody></table>`;
	$('verify-run').onclick = runAll;
	el.scrollIntoView({ block: 'start' });
}

export async function runAll() {
	let pass = 0;
	for (let i = 0; i < CHECKS.length; i += 1) {
		A.resetWorkspace('Verify');
		let res;
		try {
			res = await CHECKS[i].run();
		} catch (e) {
			res = [false, `threw: ${e.message}`];
		}
		if (res[0]) pass += 1;
		const r = $(`vr-${i}`);
		if (r) {
			r.textContent = res[0] ? 'pass' : 'fail';
			r.className = res[0] ? 'pass' : 'fail';
			$(`vd-${i}`).textContent = res[1];
		}
	}
	const sum = $('verify-sum');
	if (sum) sum.textContent = `${pass} of ${CHECKS.length} pass`;
	return { pass, total: CHECKS.length, results: CHECKS.map((c, i) => [c.name, $(`vr-${i}`)?.textContent, $(`vd-${i}`)?.textContent]) };
}

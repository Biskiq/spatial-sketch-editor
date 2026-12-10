// Object Studio specimen · model-level invariant suite (?verify).
// Retains deterministic checks for geometry, parametrics, hierarchy, and
// truthful refusal/repair invariants. Real-input browser gates run separately.

import * as D from './model.js';
import * as G from './geometry.js';
import * as M from './math.js';
import * as A from './actions.js';
import { elements, resolveElement } from './elements.js';
import { S, obj, undo, redo, save, isDirty, hooks } from './state.js';

const $ = (id) => document.getElementById(id);

function assert(cond, msg) {
	if (!cond) throw new Error(msg || 'Assertion failed');
}

function near(a, b, tol = 1e-4) {
	return Math.abs(a - b) <= tol;
}

const CHECKS = [
	{
		name: 'Normalized base-center origin on off-origin drawn shapes',
		run() {
			A.resetWorkspace('Origin test');
			const sheet = { pos: [0, 0, 0], rot: [0, 0, 0], standing: false, label: 'Ground (XZ)' };
			const did = A.drawShape(sheet, { kind: 'rect', u0: 0.3, v0: 0.2, u1: 0.5, v1: 0.4 }, 'Tile');
			assert(did, 'Drawing created');
			assert(A.pushPull('drawing', did, 0.06), 'Extruded');
			const p = obj().parts[0];
			assert(near(p.pos[0], 0.4, 1e-3) && near(p.pos[2], 0.3, 1e-3), `Expected normalized base-center ~[0.4,0,0.3], got ${p.pos}`);
			const b = D.drawingBounds(obj(), p);
			assert(near((b.u0 + b.u1) / 2, 0, 1e-3) && near((b.v0 + b.v1) / 2, 0, 1e-3), 'Drawing anchors centered around local origin');
		},
	},
	{
		name: 'Independent references, standing drawings, and 3D spatial paths',
		run() {
			A.resetWorkspace('Refs & Paths');
			assert(A.addRefPlane({ name: 'Standing XY', rot: [0, 0, 0] }), 'Added ref plane');
			assert(A.addRefAxis({ name: 'Axis A' }), 'Added ref axis');
			assert(obj().refs.length === 2, 'Two independent references');
			const stand = { pos: [0, 0, 0], rot: [0, 0, 0], standing: true, label: 'Standing (XY)' };
			const did = A.drawShape(stand, { kind: 'rect', u0: -0.1, v0: 0.02, u1: 0.1, v1: 0.22 }, 'Backrest');
			assert(A.pushPull('drawing', did, 0.03), 'Extruded standing drawing');
			assert(D.partDrawing(obj(), obj().parts[0]).standing === true, 'Standing flag preserved');
			const pid = A.drawSpatialPath([[0, 0, 0], [0.1, 0.1, 0], [0.1, 0.2, 0.1]], 'Wire');
			assert(pid && D.drawingOf(obj(), pid).spatial === true, '3D spatial path persisted');
		},
	},
	{
		name: 'On-curve smooth points & optional cubic Bezier tangent handles',
		run() {
			const anchors = [
				D.A(1, 0.04, 0.0, false),
				D.A(2, 0.08, 0.10, true),
				D.A(3, 0.03, 0.20, true, [-0.01, -0.02], [0.02, 0.03], true),
				D.A(4, 0.05, 0.25, false),
			];
			const handles = G.effectiveHandles(anchors, false);
			assert(handles[1].in && handles[1].out, 'Auto smooth point computes symmetric tangent handles');
			assert(near(handles[2].in[0], -0.01) && near(handles[2].out[0], 0.02), 'Explicit broken tangent handles preserved');
			const res = G.pathOf(anchors, 16);
			// Every anchor lies ON the sampled curve!
			for (const a of anchors) {
				const minDist = Math.min(...res.points.map((pt) => Math.hypot(pt[0] - a.u, pt[1] - a.v)));
				assert(minDist < 1e-4, `Anchor ${a.key} not on curve (dist ${minDist})`);
			}
		},
	},
	{
		name: 'Direction-agnostic Turn + Universal Shell + Universal Bevel (no Vessel silo)',
		run() {
			A.resetWorkspace('Vase');
			// Top-down silhouette order must work identically to bottom-up
			const topDown = [
				[0.045, 0.24, false],
				[0.032, 0.18, true],
				[0.075, 0.08, true],
				[0.042, 0.0, false],
			];
			const pid = A.turnSilhouette([0, 0, 0], 0, topDown, { name: 'Vase' });
			assert(pid, 'Top-down silhouette turned cleanly');
			assert(A.applyShell(pid, { wall: 0.008, floor: 0.012, openTop: true }), 'Universal Shell applied to turned body');
			assert(A.applyBevel(pid, { top: 0.003, style: 'round' }), 'Universal Bevel applied to shelled turned body');
			const mesh = D.partMesh(obj(), D.partOf(obj(), pid));
			assert(mesh && mesh.positions.length > 100, 'Turned + Shelled + Beveled mesh generated');
			const item = D.evaluate(obj()).items.find((it) => it.key === pid);
			const [rim] = elements(item, 'edge');
			assert(rim?.label === 'Opening rim' && rim.paths.length === 2, 'One rim carries the inner and outer boundary');
			assert(elements(item, 'face').length === 0, 'Shelled opening has no cap');
			assert(A.moveAnchor('part', pid, rim.loop, rim.lip.key, 0.05, rim.lip.v), 'Resize the source endpoint');
			const edited = D.evaluate(obj()).items.find((it) => it.key === pid);
			assert(near(resolveElement(edited, rim.ref)?.lip.u, 0.05), 'Rim identity survives the rebuild');
			assert(near(D.portValue(obj(), edited.part, 'diameter'), D.portValue(obj(), item.part, 'diameter')), 'Lower silhouette still sets overall diameter');
		},
	},
	{
		name: 'Universal Shell, Inset, and Bevel on Extruded Box + Ordered Construction Steps',
		run() {
			A.resetWorkspace('Box');
			const sheet = { pos: [0, 0, 0], rot: [0, 0, 0], standing: false, label: 'Ground (XZ)' };
			const did = A.drawShape(sheet, { kind: 'rect', u0: -0.1, v0: -0.08, u1: 0.1, v1: 0.08 }, 'Tray');
			assert(A.pushPull('drawing', did, 0.08), 'Extruded');
			const p = obj().parts[0];
			assert(A.applyShell(p.id, { wall: 0.01, floor: 0.012, openFaces: ['bottom'] }), 'Bottom cavity accepted');
			const bottomMesh = D.partMesh(obj(), D.partOf(obj(), p.id));
			const bottomHit = G.raycast(bottomMesh, M.identity(), M.identity(), [0, -1, 0], [0, 1, 0]);
			assert(near(bottomHit.localPoint[1], 0.068), 'Bottom ray enters the cavity and meets the retained floor');
			undo();
			assert(A.applyInsetRegion(p.id, 0.015), 'Inset region created');
			assert(A.applyShell(p.id, { wall: 0.01, floor: 0.012, openTop: true }), 'Universal Shell applied to extruded box');
			assert(A.applyBevel(p.id, { top: 0.004, style: 'chamfer' }), 'Universal Bevel applied to shelled box');
			const steps = D.constructionSteps(obj(), D.partOf(obj(), p.id));
			assert(steps.length === 4, `Expected 4 ordered construction steps, got ${steps.length}`);
			const mesh = D.partMesh(obj(), D.partOf(obj(), p.id));
			assert(mesh && mesh.positions.length > 60, 'Extruded + Inset + Shell + Bevel mesh generated');
		},
	},
	{
		name: 'Truthful Shell wall & floor limits + verified repairs (zero synthetic key leaks)',
		run() {
			A.resetWorkspace('Limits');
			const pid = A.turnSilhouette([0, 0, 0], 0, [
				[0.04, 0.0, false],
				[0.06, 0.10, true],
				[0.03, 0.18, true],
				[0.04, 0.22, false],
			]);
			assert(A.applyShell(pid, { wall: 0.008, floor: 0.012, openTop: true }), 'Valid shell');
			// Attempt excessive wall (> neck radius 30mm)
			const okBadWall = A.applyShell(pid, { wall: 0.045 });
			assert(!okBadWall, 'Excessive wall truthfully refused');
			const keys = Object.keys(S.held);
			assert(keys.length === 1, 'Held attempt recorded');
			const iss = S.held[keys[0]].issues[0];
			assert(iss.code === 'shell-wall-too-thick', `Expected domain issue shell-wall-too-thick, got ${iss.code}`);
			assert(!JSON.stringify(iss).includes('"i0"'), 'No synthetic derived anchor key leaked');
			assert(Array.isArray(iss.at) && iss.at.length === 2, 'Localized failure locus provided');
			const fix = A.verifiedFixFor(keys[0]);
			assert(fix && fix.run(), 'Verified wall repair succeeds cleanly');
			assert(Object.keys(S.held).length === 0, 'Held cleared after verified repair');
			// Attempt excessive floor (> height 220mm)
			assert(!A.applyShell(pid, { floor: 0.25 }), 'Excessive floor truthfully refused');
			const fk = Object.keys(S.held)[0];
			assert(S.held[fk].issues[0].code === 'shell-floor-too-thick', 'Exact floor issue reported');
			const floorFix = A.verifiedFixFor(fk);
			assert(floorFix && floorFix.run(), 'Verified floor repair succeeds cleanly');
		},
	},
	{
		name: 'Inset is a boundary-derived Draw region (no recess) and composes with Push/Pull',
		run() {
			A.resetWorkspace('Inset region');
			const sheet = { pos: [0, 0, 0], rot: [0, 0, 0], standing: false };
			const did = A.drawShape(sheet, { kind: 'rect', u0: -0.2, v0: -0.12, u1: 0.2, v1: 0.12 }, 'Board');
			assert(A.pushPull('drawing', did, 0.05), 'Extruded host board');
			const host = obj().parts[0];

			// Invalid offsets report a local reason and change nothing.
			const bad = A.previewInset(host.id, 0.4);
			assert(!bad.ok && typeof bad.message === 'string' && bad.message.length > 0, 'Too-large offset reports a local reason');
			assert(!obj().drawings.some((d) => d.offsetOf), 'No region created for an invalid offset');

			// Accepting an inset creates a selectable region, not a recess.
			assert(A.applyInsetRegion(host.id, 0.03), 'Inset accepted');
			const region = A.insetRegionOf(host.id);
			assert(region && region.offsetOf.amount > 0.029, 'Region keeps its editable offset relationship');
			assert(!(D.partOf(obj(), host.id).ops || []).some((op) => op.kind === 'inset'), 'Inset created no recess op');
			assert(D.drawingOf(obj(), region.id)?.standalone, 'Region is a selectable standalone drawing');
			assert(Math.abs(D.findOp(D.partOf(obj(), host.id), 'extrude').extent - 0.05) < 1e-6, 'Host extent unchanged by Inset');

			// Adjusting the offset rebuilds the same region (no duplicate drawings).
			const before = obj().drawings.length;
			assert(A.applyInsetRegion(host.id, 0.05), 'Offset adjusted');
			assert(A.insetRegionOf(host.id).offsetOf.amount > 0.049 && obj().drawings.length === before, 'Same region rebuilt at the new offset');

			// The derived region composes with Push/Pull exactly like a drawn region.
			assert(A.pushPull('drawing', region.id, 0.01), 'Region pulled out as added material');
			const boss = (D.partOf(obj(), host.id).ops || []).filter((op) => op.subkind === 'boss');
			assert(boss.length === 1, 'Pull created a joined boss feature');
			assert(!A.insetRegionOf(host.id), 'The consumed region leaves no stale drawing behind');
		},
	},
	{
		name: 'Derived region pushes inward and through a body like a drawn region',
		run() {
			A.resetWorkspace('Inset cut');
			const sheet = { pos: [0, 0, 0], rot: [0, 0, 0], standing: false };
			const did = A.drawShape(sheet, { kind: 'rect', u0: -0.2, v0: -0.12, u1: 0.2, v1: 0.12 }, 'Panel');
			assert(A.pushPull('drawing', did, 0.04), 'Extruded panel');
			const host = obj().parts[0];
			assert(A.applyInsetRegion(host.id, 0.03), 'Inset region accepted');
			const regionId = A.insetRegionOf(host.id).id;
			assert(A.pushPull('drawing', regionId, -0.015), 'Region pushed inward');
			assert((D.partOf(obj(), host.id).ops || []).some((op) => op.subkind === 'recess'), 'Recess created from the region');
			undo();
			assert(A.insetRegionOf(host.id), 'Undo restored the accepted region');
			assert(A.pushPull('drawing', A.insetRegionOf(host.id).id, -0.04), 'Region pushed through the body');
			const hd = D.partDrawing(obj(), D.partOf(obj(), host.id));
			assert(hd.loops.length === 2 && hd.loops[1].through, 'Through opening created from the region');
		},
	},
	{
		name: 'Multi-term affine expressions (= Width - 2 * Wall) & Explicit Multi-Driver Selection',
		run() {
			A.resetWorkspace('Shelf');
			const sheet = { pos: [0, 0, 0], rot: [0, 0, 0], standing: false };
			const d1 = A.drawShape(sheet, { kind: 'rect', u0: -0.25, v0: -0.1, u1: 0.25, v1: 0.1 }, 'Base');
			A.pushPull('drawing', d1, 0.02);
			const base = obj().parts[0];
			assert(A.nameValue({ scope: 'part', id: base.id, port: 'width' }, 'Width'), 'Named Width (500mm)');
			assert(A.nameValue({ scope: 'part', id: base.id, port: 'height' }, 'Wall'), 'Named Wall (20mm)');
			const d2 = A.drawShape(sheet, { kind: 'rect', u0: -0.15, v0: 0.2, u1: 0.15, v1: 0.3 }, 'Shelf');
			A.pushPull('drawing', d2, 0.02);
			const shelf = obj().parts[1];
			assert(A.setExpr({ scope: 'part', id: shelf.id, port: 'width' }, '= Width - 2 * Wall'), 'Multi-term affine tie accepted');
			const effShelf = D.effectivePart(obj(), D.partOf(obj(), shelf.id));
			assert(near(D.portValue(D.effectiveObject(obj()), effShelf, 'width'), 0.46, 1e-3), 'Evaluated to 460mm');
			// Editing shelf width directly is ambiguous between Width and Wall!
			const directOk = A.setPort({ scope: 'part', id: shelf.id, port: 'width' }, 0.56);
			assert(!directOk && S.driverChooser && S.driverChooser.drivers.length === 2, 'Ambiguous driven edit opens explicit driver chooser');
			const widthParam = obj().params.find((p) => p.name === 'Width');
			assert(A.chooseDriver(widthParam.id), 'Choosing Width driver solves cleanly');
			assert(near(obj().params.find((p) => p.name === 'Width').value, 0.60, 1e-3), 'Width updated to 600mm (600 - 40 = 560)');
			assert(A.acceptParameter(D.renameParam(obj(), widthParam.id, 'shelf_width')), 'Rename parameter');
			const binding = D.bindingFor(obj(), 'part', shelf.id, 'width');
			assert(D.exprWords(obj(), binding.expr).includes('shelf_width'), 'Expression resolves the same parameter ID after rename');
			assert(D.parseExpr(obj(), '= shelf_width +').error, 'Incomplete formula refuses');
			assert(A.unbind(binding.id), 'Unbind one expression');
			assert(near(D.portValue(obj(), D.partOf(obj(), shelf.id), 'width'), 0.56), 'Unbind retains the evaluated result');
			assert(D.bindingFor(obj(), 'part', base.id, 'width') && obj().params.some((p) => p.id === widthParam.id), 'Other relationships survive');
			undo();
			assert(D.bindingFor(obj(), 'part', shelf.id, 'width'), 'Undo restores the expression');
		},
	},
	{
		name: 'Resize (region-preserving extent) vs Scale (transform) distinction',
		run() {
			A.resetWorkspace('ResizeVsScale');
			const sheet = { pos: [0, 0, 0], rot: [0, 0, 0], standing: false };
			const did = A.drawShape(sheet, { kind: 'rect', u0: -0.1, v0: -0.1, u1: 0.1, v1: 0.1 }, 'Block');
			A.pushPull('drawing', did, 0.1);
			const p = obj().parts[0];
			// Resize width to 300mm -> scale stays [1,1,1]
			assert(A.setPort({ scope: 'part', id: p.id, port: 'width' }, 0.3), 'Resized width');
			let cur = D.partOf(obj(), p.id);
			assert(near(D.portValue(obj(), cur, 'width'), 0.3, 1e-3) && near(cur.scale[0], 1, 1e-4), 'Resize preserves unit scale');
			// Apply Scale X=1.5 -> scale becomes [1.5, 1, 1]
			assert(A.commitTransforms([{ kind: 'part', id: p.id, patch: { scale: [1.5, 1, 1] } }], 'Scale X'), 'Scaled X');
			cur = D.partOf(obj(), p.id);
			assert(near(cur.scale[0], 1.5, 1e-4), 'Scale transform stored distinctly');
		},
	},
	{
		name: 'Repeat Spacing vs Span mode identities',
		run() {
			A.resetWorkspace('Repeat');
			const sheet = { pos: [0, 0, 0], rot: [0, 0, 0], standing: false };
			const did = A.drawShape(sheet, { kind: 'rect', u0: -0.02, v0: -0.02, u1: 0.02, v1: 0.02 }, 'Slat');
			A.pushPull('drawing', did, 0.2);
			const p = obj().parts[0];
			const rid = A.repeatStart(p.id, 'x', 0.1, 4);
			assert(rid, 'Repeat started');
			assert(A.repeatUpdate(rid, { mode: 'span', span: 0.6, count: 4 }), 'Switched to Span');
			const r = D.effectiveRepeat(obj(), D.repeatOf(obj(), rid));
			assert(near(D.repeatSpacing(r), 0.2, 1e-4), '4 items over 600mm span = 200mm spacing');
			const target = { scope: 'repeat', id: rid, port: 'count' };
			assert(A.nameValue(target, 'slat_count'), 'Name Repeat Count');
			assert(A.setPort(target, 5), 'Solve the count driver');
			const expanded = D.evaluate(obj()).items.filter((it) => it.repeatId === rid);
			assert(expanded.length === 4 && expanded[0].member === r.members[0], 'Growing Count keeps existing identities and allocates a new member');
			assert(A.setPort(target, 3) && A.setPort(target, 5), 'Shrink and regrow Count');
			assert(D.evaluate(obj()).items.some((it) => it.key === expanded[3].key), 'Regrown members recover their keys');
		},
	},
	{
		name: 'Independent Duplicate vs Linked Copy & Make Independent',
		run() {
			A.resetWorkspace('Dup');
			const sheet = { pos: [0, 0, 0], rot: [0, 0, 0], standing: false };
			const did = A.drawShape(sheet, { kind: 'rect', u0: -0.05, v0: -0.05, u1: 0.05, v1: 0.05 }, 'Leg');
			A.pushPull('drawing', did, 0.3);
			const a = obj().parts[0];
			const dupId = A.duplicate(a.id);
			assert(dupId && !D.partOf(obj(), dupId).link, 'Ordinary duplicate is independent');
			const linkId = A.linkedCopy(a.id);
			assert(linkId && D.partOf(obj(), linkId).link && D.partOf(obj(), linkId).link === D.partOf(obj(), a.id).link, 'Explicit Linked Copy shares link group with source');
			// Resize linked copy -> source updates too
			assert(A.setPort({ scope: 'part', id: linkId, port: 'width' }, 0.16), 'Resized linked copy');
			assert(near(D.portValue(obj(), D.partOf(obj(), a.id), 'width'), 0.16, 1e-3), 'Source updated with linked copy');
			assert(near(D.portValue(obj(), D.partOf(obj(), dupId), 'width'), 0.10, 1e-3), 'Independent duplicate stayed 100mm');
			assert(A.makeIndependent(linkId), 'Detached linked copy');
			assert(!D.partOf(obj(), linkId).link, 'Link cleared');
		},
	},
	{
		name: 'Nested Groups, pose-preserving Reparenting, Ungroup, and My Objects Library',
		run() {
			A.resetWorkspace('Assembly');
			const sheet = { pos: [0, 0, 0], rot: [0, 0, 0], standing: false };
			const d1 = A.drawShape(sheet, { kind: 'rect', u0: -0.05, v0: -0.05, u1: 0.05, v1: 0.05 }, 'Part A');
			A.pushPull('drawing', d1, 0.1);
			const d2 = A.drawShape(sheet, { kind: 'rect', u0: 0.15, v0: -0.05, u1: 0.25, v1: 0.05 }, 'Part B');
			A.pushPull('drawing', d2, 0.1);
			const [p1, p2] = obj().parts;
			A.selectMany([{ kind: 'part', id: p1.id }, { kind: 'part', id: p2.id }]);
			const gid = A.groupSelection('Subassembly');
			assert(gid && obj().groups.length === 1, 'Grouped 2 parts');
			const beforeWorld = M.decomposeTRS(D.entityWorldMatrix(obj(), D.partOf(obj(), p2.id))).pos;
			assert(A.reparentItem('part', p2.id, null), 'Reparented Part B to root');
			const afterWorld = M.decomposeTRS(D.entityWorldMatrix(obj(), D.partOf(obj(), p2.id))).pos;
			assert(M.v3.len(M.v3.sub(beforeWorld, afterWorld)) < 1e-3, 'Reparenting preserved world pose');
			assert(A.saveToLibrary(gid), 'Saved group to My Objects');
			const insertedGid = A.insertFromLibrary(S.doc.library[0].id);
			assert(insertedGid && obj().groups.length === 2, 'Inserted detached group copy from My Objects');
			A.select('group', gid);
			assert(A.ungroupSelection(), 'Ungrouped cleanly');
			assert(obj().groups.length === 1, 'Original group removed after ungroup');
		},
	},
	{
		name: 'Shared Undo/Redo & Save dirty tracking',
		run() {
			A.resetWorkspace('Undo');
			save();
			assert(!isDirty(), 'Clean after save');
			const sheet = { pos: [0, 0, 0], rot: [0, 0, 0], standing: false };
			const did = A.drawShape(sheet, { kind: 'rect', u0: -0.05, v0: -0.05, u1: 0.05, v1: 0.05 }, 'Cube');
			A.pushPull('drawing', did, 0.1);
			assert(isDirty() && obj().parts.length === 1, 'Dirty with 1 part');
			undo();
			assert(obj().parts.length === 0, 'Undo reverted Push/Pull');
			redo();
			assert(obj().parts.length === 1, 'Redo restored Push/Pull');
		},
	},
];

export function initVerify() {
	if (!new URLSearchParams(location.search).has('verify')) return;
	const el = $('verify');
	el.hidden = false;
	const results = [];
	for (const c of CHECKS) {
		try {
			c.run();
			results.push({ name: c.name, ok: true });
		} catch (err) {
			results.push({ name: c.name, ok: false, err: err.message || String(err) });
		}
	}
	// Reset to clean empty workspace after running model tests
	A.resetWorkspace('Untitled object');
	hooks.panels();
	const passed = results.filter((r) => r.ok).length;
	el.innerHTML = `
		<h2 style="margin:0 0 6px;font:17px Georgia,serif">Model &amp; Invariant Verification · ${passed}/${results.length} passed</h2>
		<p style="margin:0 0 10px;font-size:12px;color:#526154">Model-level checks retain coverage of geometry, parametrics, hierarchy, and truthful refusals. Real-input browser gates run independently against live pointer &amp; keyboard events.</p>
		<ul style="list-style:none;padding:0;margin:0;display:grid;gap:4px;font-size:12px">
			${results.map((r) => `<li style="padding:4px 8px;border-radius:4px;background:${r.ok ? '#eaf3e7' : '#fbe7d4'};color:${r.ok ? '#1d3b2a' : '#7a3f05'}"><b>${r.ok ? '✓' : '✗'}</b> ${r.name}${r.err ? ` — <code>${r.err}</code>` : ''}</li>`).join('')}
		</ul>
	`;
	window.__VERIFY_RESULTS__ = { passed, total: results.length, results };
}

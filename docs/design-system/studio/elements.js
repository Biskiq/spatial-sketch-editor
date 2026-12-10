// Semantic geometry available to the specimen's precision selection. Paths are
// sampled for picking and ink; identities come from source keys and operations.
import * as D from './model.js';
import * as G from './geometry.js';
import * as M from './math.js';

export const sameElement = (a, b) => !!a && !!b && a.kind === b.kind && a.key === b.key && a.itemKey === b.itemKey;
export const toWorld = (it, p) => M.transformPoint(it.model, p).slice(0, 3);
export const sheetPoint = (d, u, v, w = 0) => d.standing ? [u, v, w] : [u, w, v];

function loopSegments(loop) {
	const { anchors } = loop;
	const closed = loop.closed !== false;
	const points = (closed ? G.ringOf : G.pathOf)(anchors).points;
	let start = 0;
	return anchors.slice(0, closed ? anchors.length : -1).map((a, i) => {
		const b = anchors[(i + 1) % anchors.length];
		let end = points.findIndex(([u, v], index) => index > start && u === b.u && v === b.v);
		if (end < 0) end = points.length;
		const path = points.slice(start, end + 1);
		if (end === points.length) path.push([b.u, b.v]);
		start = end;
		return { a, b, path, loop: loop.key };
	});
}

function ring(radius, height) {
	return Array.from({ length: G.TURN_STEPS }, (_, i) => {
		const t = i * 2 * Math.PI / G.TURN_STEPS;
		return [radius * Math.cos(t), height, radius * Math.sin(t)];
	});
}

export function elements(it, filter) {
	const d = it.drawing;
	if (!d || it.member) return [];
	const out = [];
	function add(kind, key, label, paths, details = {}) {
		out.push({ ref: { itemKey: it.key, kind, key }, label, paths: paths.map((p) => p.map((q) => toWorld(it, q))), ...details });
	}
	const gen = D.genOp(it.part);
	const shell = D.findOp(it.part, 'shell');
	const bevel = D.findOp(it.part, 'bevel');
	const outer = d.loops[0];
	if (gen?.kind === 'revolve') {
		if (!it.mesh || outer.closed !== false || filter === 'anchor') return out;
		const first = outer.anchors[0];
		const last = outer.anchors.at(-1);
		const lip = first.v > last.v ? first : last;
		if (lip.u <= 0) return out;
		const br = bevel?.top ?? bevel?.radius ?? 0;
		const outside = ring(lip.u - br, lip.v);
		if (filter === 'edge') {
			const paths = shell ? [outside, ring(lip.u - shell.wall + br, lip.v)] : [outside];
			add('edge', `lip:${gen.id}:${lip.key}`, shell ? 'Opening rim' : 'Upper rim', paths, { closed: true, lip, loop: outer.key, face: 'top' });
		}
		if (filter === 'face' && !shell) {
			add('face', `cap:${gen.id}:${lip.key}`, 'Top face', [outside], { closed: true, lip, loop: outer.key, face: 'top', plane: [1, lip.v] });
		}
		return out;
	}
	if (d.spatial) {
		const anchors = d.pts3d || [];
		if (filter === 'anchor') {
			for (const a of anchors) add('anchor', `point:${a.key}`, 'Spatial point', [[[a.x, a.y, a.z]]], { spatialKeys: [a.key] });
		}
		if (filter === 'edge') {
			const points = G.path3DOf(anchors, false);
			let start = 0;
			for (let i = 1; i < anchors.length; i++) {
				const a = anchors[i - 1], b = anchors[i];
				const end = points.findIndex(([x, y, z], j) => j > start && x === b.x && y === b.y && z === b.z);
				if (end < 0) break;
				add('edge', `segment:${a.key}:${b.key}`, 'Spatial segment', [points.slice(start, end + 1)], { spatialKeys: [a.key, b.key] });
				start = end;
			}
		}
		return out;
	}
	if (!outer || (it.kind === 'part' && (!it.mesh || gen?.kind !== 'extrude'))) return out;
	const wAxis = d.standing ? 2 : 1;
	const point = (u, v, w) => sheetPoint(d, u, v, w);
	const faceLoops = (w) => d.loops.map((loop) => G.ringOf(loop.anchors).points.map(([u, v]) => point(u, v, w)));
	if (it.kind === 'drawing') {
		if (filter === 'face' && it.mesh) add('face', `region:${outer.key}`, 'Drawing region', faceLoops(0), { closed: true, face: 'top', plane: [wAxis, 0, 0.00065] });
		if (d.offsetOf) return out; // Derived regions are edited through Offset, Push/Pull or Inset.
	}

	// This specimen resolves extruded features on plain profiles. Refined walls,
	// blends, and patterned openings need evaluated semantic region provenance.
	if (gen && (shell || bevel || it.part.ops.some((op) => op.kind === 'feature' || op.kind === 'inset') || d.loops.some((loop) => loop.pattern))) return out;
	const levels = gen ? [['top', gen.extent], ['bottom', 0]] : [['drawing', 0]];
	if (gen && filter === 'face') {
		for (const [face, w] of levels) add('face', `${gen.id}:${face}`, face === 'top' ? 'Top face' : 'Bottom face', faceLoops(w), { closed: true, face, plane: [wAxis, w] });
	}
	for (const loop of d.loops) {
		for (const [face, w] of levels) {
			if (filter === 'anchor') {
				for (const a of loop.anchors) {
					add('anchor', `${face}:${loop.key}:${a.key}`, 'Anchor', [[point(a.u, a.v, w)]], { loop: loop.key, keys: [a.key], w });
				}
			}
			if (filter === 'edge') {
				for (const seg of loopSegments(loop)) {
					add('edge', `${face}:${loop.key}:${seg.a.key}:${seg.b.key}`, gen ? 'Profile edge' : 'Drawing segment',
						[seg.path.map(([u, v]) => point(u, v, w))], { loop: loop.key, keys: [seg.a.key, seg.b.key], w });
				}
			}
		}
		if (gen && filter === 'face') {
			for (const { a, b, path } of loopSegments(loop)) {
				if (path.length !== 2) continue;
				const length = Math.hypot(b.u - a.u, b.v - a.v);
				if (length < 1e-9) continue;
				const sign = Math.sign(G.signedArea(loop.anchors.map(({ u, v }) => [u, v]))) * (loop === outer ? 1 : -1);
				const direction = [sign * (b.v - a.v) / length, sign * (a.u - b.u) / length];
				add('face', `${gen.id}:side:${loop.key}:${a.key}:${b.key}`, 'Side face',
					[[point(a.u, a.v, 0), point(b.u, b.v, 0), point(b.u, b.v, gen.extent), point(a.u, a.v, gen.extent)]],
					{ closed: true, face: 'side', direction, loop: loop.key, keys: [a.key, b.key], segment: [a, b] });
			}
		}
	}
	return out;
}

export function elementAtHit(it, hit, candidates) {
	const p = hit.localPoint;
	const n = hit.localNormal;
	return candidates.find((el) => {
		if (el.plane) {
			const [axis, level, tolerance = 0.0001] = el.plane;
			return Math.abs(p[axis] - level) < tolerance && Math.abs(n[axis]) > 0.999;
		}
		if (!el.segment) return false;
		const [a, b] = el.segment;
		const vAxis = it.drawing.standing ? 1 : 2;
		const depthAxis = it.drawing.standing ? 2 : 1;
		return Math.abs(n[depthAxis]) < 0.001
			&& G.pointSegmentDistance([p[0], p[vAxis]], [a.u, a.v], [b.u, b.v]) < 0.0001;
	}) || null;
}

export function resolveElement(item, ref) {
	return item && ref ? elements(item, ref.kind).find((candidate) => sameElement(candidate.ref, ref)) || null : null;
}

// Object Studio specimen · simulated source, evaluation and operations.
//
// The shapes mirror the landed object-definition source (parts with a local
// rigid pose and a native form, ≤16 parameters, ≤128 affine bindings to size,
// position and repeat ports, ≤16 linear repeats with member records) so the
// specimen's journeys are honest about what exists. Operations are pure: each
// returns a whole new object or a refusal with the landed refusal code. The
// specimen keeps its own chronological history; nothing here writes project data.

import * as G from './geometry.js';

export const FINISHES = [
	{ id: 'oak', name: 'Oiled oak', color: [0.71, 0.53, 0.34], rough: 0.62, metal: 0 },
	{ id: 'walnut', name: 'Walnut', color: [0.39, 0.26, 0.18], rough: 0.5, metal: 0 },
	{ id: 'ivory', name: 'Ivory lacquer', color: [0.9, 0.87, 0.8], rough: 0.32, metal: 0 },
	{ id: 'sage', name: 'Sage paint', color: [0.58, 0.65, 0.52], rough: 0.7, metal: 0 },
	{ id: 'clay', name: 'Terracotta', color: [0.7, 0.41, 0.28], rough: 0.8, metal: 0 },
	{ id: 'brass', name: 'Brushed brass', color: [0.78, 0.6, 0.35], rough: 0.36, metal: 1 },
	{ id: 'graphite', name: 'Graphite steel', color: [0.24, 0.27, 0.26], rough: 0.42, metal: 0.7 },
];
export const finishById = (id) => FINISHES.find((f) => f.id === id) || FINISHES[0];

export const LIMITS = { parts: 128, params: 16, bindings: 128, repeats: 16, repeatCount: 128, minSpacing: 0.001 };

let sequence = 0x5a0;
/** Fresh opaque identity, never derived from position, label or order. */
export function freshId(kind) {
	sequence += 13 + Math.floor(Math.random() * 7);
	return `${kind}-${sequence.toString(36)}`;
}

export const clone = (x) => structuredClone(x);
const A = (key, u, v, smooth = false) => ({ key, u, v, smooth });

// ---------------------------------------------------------------------------
// Witness objects

function rect(key0, u0, v0, u1, v1) {
	return [A(key0, u0, v0), A(key0 + 1, u1, v0), A(key0 + 2, u1, v1), A(key0 + 3, u0, v1)];
}

/**
 * A soft square: smooth anchors at the corners and straight anchors bowed 4 mm
 * out at each edge midpoint. Exactly straight midpoints would be refused: the
 * landed evaluator rejects any three collinear control anchors, smooth or not.
 */
function softSquare(w, d, bow) {
	return {
		outline: [
			A(1, 0, -d - bow), A(2, w, -d, true), A(3, w + bow, 0), A(4, w, d, true),
			A(5, 0, d + bow), A(6, -w, d, true), A(7, -w - bow, 0), A(8, -w, -d, true),
		],
		nextKey: 9,
	};
}

function pushedForm(plane, outline, extent, nextKey, holes = []) {
	return { gen: 'extrude', plane, outline, holes, extent, nextKey, scale: [1, 1, 1] };
}

function sideTable() {
	const top = softSquare(0.24, 0.24, 0.004);
	const leg = (x, z, n) => ({
		id: `part-leg-${n}`,
		name: `Leg ${n}`,
		pos: [x, 0, z],
		rot: [0, 0, 0],
		finish: 'walnut',
		form: pushedForm('plan', rect(1, -0.018, -0.018, 0.018, 0.018), 0.598, 5),
	});
	const rail = (z, n) => ({
		id: `part-rail-${n}`,
		name: `Shelf rail ${n}`,
		pos: [0, 0.17, z],
		rot: [0, 0, 0],
		finish: 'walnut',
		form: pushedForm('plan', rect(1, -0.182, -0.012, 0.182, 0.012), 0.03, 5),
	});
	const parts = [
		{ id: 'part-top', name: 'Top', pos: [0, 0.598, 0], rot: [0, 0, 0], finish: 'oak', form: pushedForm('plan', top.outline, 0.022, top.nextKey) },
		leg(-0.2, -0.2, 1),
		leg(0.2, -0.2, 2),
		leg(0.2, 0.2, 3),
		leg(-0.2, 0.2, 4),
		rail(-0.2, 'A'),
		rail(0.2, 'B'),
	];
	const members = ['m-slat-1', 'm-slat-2', 'm-slat-3', 'm-slat-4', 'm-slat-5', 'm-slat-6'].map((id) => ({ id, suppressed: false }));
	const repeats = [
		{
			id: 'rep-slats',
			name: 'Shelf slat',
			template: { rot: [0, 0, 0], finish: 'oak', form: pushedForm('plan', rect(1, -0.015, -0.212, 0.015, 0.212), 0.012, 5) },
			origin: [-0.15, 0.2, 0],
			axis: 'x',
			spacing: 0.06,
			members,
		},
	];
	const params = [
		{ id: 'prm-height', name: 'Height', kind: 'length', value: 0.62, min: 0.45, max: 0.8 },
		{ id: 'prm-shelf', name: 'Shelf height', kind: 'length', value: 0.2, min: 0.1, max: 0.34 },
		{ id: 'prm-slats', name: 'Slats', kind: 'integer', value: 6, min: 2, max: 10 },
	];
	const affine = (c, param, k = 1) => ({ kind: 'affine', c, terms: [{ param, k }] });
	const bindings = [
		{ id: 'bnd-top', target: { scope: 'part', id: 'part-top', port: 'position-y' }, expr: affine(-0.022, 'prm-height') },
		...[1, 2, 3, 4].map((n) => ({ id: `bnd-leg-${n}`, target: { scope: 'part', id: `part-leg-${n}`, port: 'size-y' }, expr: affine(-0.022, 'prm-height') })),
		{ id: 'bnd-rail-a', target: { scope: 'part', id: 'part-rail-A', port: 'position-y' }, expr: affine(-0.03, 'prm-shelf') },
		{ id: 'bnd-rail-b', target: { scope: 'part', id: 'part-rail-B', port: 'position-y' }, expr: affine(-0.03, 'prm-shelf') },
		{ id: 'bnd-slat-lift', target: { scope: 'repeat', id: 'rep-slats', port: 'origin-y' }, expr: affine(0, 'prm-shelf') },
		{ id: 'bnd-slat-count', target: { scope: 'repeat', id: 'rep-slats', port: 'count' }, expr: { kind: 'integer', param: 'prm-slats' } },
	];
	return { id: 'obj-side-table', name: 'Side table', kind: 'assembly', parts, repeats, params, bindings, uses: 1 };
}

/**
 * The stress witness: a crowded parametric object. Fourteen measures, three of
 * them counts, several within a few millimetres of each other, and thirty-one
 * affine ties across parts, repeat ports and repeat templates. It exists to
 * test the Measures stick, dimensions and relationship marks under load.
 */
function shelvingWall() {
	const board = (id, name, plane, outline, extent, pos, finish = 'ivory') => ({ id, name, pos, rot: [0, 0, 0], finish, form: pushedForm(plane, outline, extent, 5) });
	const parts = [
		board('part-side-l', 'Left side', 'plan', rect(1, -0.009, -0.16, 0.009, 0.16), 1.8, [-0.441, 0, 0]),
		board('part-side-r', 'Right side', 'plan', rect(1, -0.009, -0.16, 0.009, 0.16), 1.8, [0.441, 0, 0]),
		board('part-top-board', 'Top', 'plan', rect(1, -0.45, -0.16, 0.45, 0.16), 0.018, [0, 1.782, 0]),
		board('part-plinth', 'Plinth', 'plan', rect(1, -0.432, -0.009, 0.432, 0.009), 0.08, [0, 0, 0.13], 'graphite'),
		board('part-back', 'Back', 'elevation', rect(1, -0.432, 0.08, 0.432, 1.782), 0.006, [0, 0, -0.16], 'sage'),
	];
	const members = (prefix, n) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i + 1}`, suppressed: false }));
	const repeats = [
		{ id: 'rep-shelves', name: 'Shelf', template: { rot: [0, 0, 0], finish: 'ivory', form: pushedForm('plan', rect(1, -0.432, -0.15, 0.432, 0.15), 0.018, 5) }, origin: [0, 0.35, 0.005], axis: 'y', spacing: 0.33, members: members('m-shelf', 5) },
		{ id: 'rep-doors', name: 'Door', template: { rot: [0, 0, 0], finish: 'sage', form: pushedForm('elevation', rect(1, -0.218, 0.09, 0.218, 0.68), 0.018, 5) }, origin: [-0.22, 0, 0.17], axis: 'x', spacing: 0.44, members: members('m-door', 2) },
		{ id: 'rep-pulls', name: 'Pull', template: { rot: [0, 0, 0], finish: 'brass', form: pushedForm('elevation', rect(1, -0.06, -0.006, 0.06, 0.006), 0.02, 5) }, origin: [-0.22, 0.6, 0.188], axis: 'x', spacing: 0.44, members: members('m-pull', 2) },
	];
	const L = (id, name, value, min, max) => ({ id, name, kind: 'length', value, min, max });
	const N = (id, name, value, min, max) => ({ id, name, kind: 'integer', value, min, max });
	const params = [
		L('prm-h', 'Height', 1.8, 1.2, 2.2),
		L('prm-w', 'Width', 0.9, 0.6, 1.2),
		L('prm-d', 'Depth', 0.32, 0.25, 0.45),
		L('prm-sd', 'Shelf depth', 0.3, 0.2, 0.4),
		L('prm-sl', 'Shelf lift', 0.35, 0.2, 0.5),
		L('prm-sp', 'Shelf pitch', 0.33, 0.25, 0.45),
		L('prm-dw', 'Door width', 0.44, 0.3, 0.6),
		L('prm-pl', 'Plinth', 0.08, 0.05, 0.15),
		L('prm-b', 'Board', 0.018, 0.012, 0.03),
		L('prm-bk', 'Back', 0.006, 0.004, 0.012),
		L('prm-g', 'Gap', 0.004, 0.002, 0.01),
		N('prm-n', 'Shelves', 5, 2, 8),
		N('prm-nd', 'Doors', 2, 1, 3),
		N('prm-np', 'Pulls', 2, 1, 3),
	];
	const ax = (c, ...pairs) => ({ kind: 'affine', c, terms: pairs.map(([param, k]) => ({ param, k })) });
	const int = (param) => ({ kind: 'integer', param });
	let n = 0;
	const B = (scope, id, port, expr) => ({ id: `bnd-sw-${++n}`, target: { scope, id, port }, expr });
	const bindings = [
		B('part', 'part-side-l', 'size-y', ax(0, ['prm-h', 1])),
		B('part', 'part-side-l', 'size-z', ax(0, ['prm-d', 1])),
		B('part', 'part-side-l', 'size-x', ax(0, ['prm-b', 1])),
		B('part', 'part-side-l', 'position-x', ax(0, ['prm-w', -0.5], ['prm-b', 0.5])),
		B('part', 'part-side-r', 'size-y', ax(0, ['prm-h', 1])),
		B('part', 'part-side-r', 'size-z', ax(0, ['prm-d', 1])),
		B('part', 'part-side-r', 'size-x', ax(0, ['prm-b', 1])),
		B('part', 'part-side-r', 'position-x', ax(0, ['prm-w', 0.5], ['prm-b', -0.5])),
		B('part', 'part-top-board', 'position-y', ax(0, ['prm-h', 1], ['prm-b', -1])),
		B('part', 'part-top-board', 'size-x', ax(0, ['prm-w', 1])),
		B('part', 'part-top-board', 'size-z', ax(0, ['prm-d', 1])),
		B('part', 'part-top-board', 'size-y', ax(0, ['prm-b', 1])),
		B('part', 'part-plinth', 'size-y', ax(0, ['prm-pl', 1])),
		B('part', 'part-plinth', 'size-x', ax(0, ['prm-w', 1], ['prm-b', -2])),
		B('part', 'part-plinth', 'position-z', ax(-0.03, ['prm-d', 0.5])),
		B('part', 'part-back', 'size-z', ax(0, ['prm-bk', 1])),
		B('part', 'part-back', 'size-x', ax(0, ['prm-w', 1], ['prm-b', -2])),
		B('part', 'part-back', 'position-z', ax(0, ['prm-d', -0.5])),
		B('repeat', 'rep-shelves', 'count', int('prm-n')),
		B('repeat', 'rep-shelves', 'spacing', ax(0, ['prm-sp', 1])),
		B('repeat', 'rep-shelves', 'origin-y', ax(0, ['prm-sl', 1])),
		B('template', 'rep-shelves', 'size-z', ax(0, ['prm-sd', 1])),
		B('template', 'rep-shelves', 'size-y', ax(0, ['prm-b', 1])),
		B('template', 'rep-shelves', 'size-x', ax(0, ['prm-w', 1], ['prm-b', -2])),
		B('repeat', 'rep-doors', 'count', int('prm-nd')),
		B('repeat', 'rep-doors', 'spacing', ax(0, ['prm-dw', 1])),
		B('template', 'rep-doors', 'size-x', ax(0, ['prm-dw', 1], ['prm-g', -1])),
		B('repeat', 'rep-doors', 'origin-z', ax(0.01, ['prm-d', 0.5])),
		B('repeat', 'rep-pulls', 'count', int('prm-np')),
		B('repeat', 'rep-pulls', 'spacing', ax(0, ['prm-dw', 1])),
		B('repeat', 'rep-pulls', 'origin-z', ax(0.028, ['prm-d', 0.5])),
	];
	return { id: 'obj-shelves', name: 'Shelving wall', kind: 'assembly', parts, repeats, params, bindings, uses: 0 };
}

function piercedScreen() {
	const outline = [
		A(1, -0.3, 0), A(2, 0.3, 0), A(3, 0.3, 0.8), A(4, 0.24, 1.04, true), A(5, 0, 1.16, true), A(6, -0.24, 1.04, true), A(27, -0.3, 0.8),
	];
	const holes = [
		{ key: 7, outline: rect(8, -0.23, 0.14, -0.13, 0.74) },
		{ key: 12, outline: rect(13, -0.05, 0.14, 0.05, 0.74) },
		{ key: 17, outline: rect(18, 0.13, 0.14, 0.23, 0.74) },
		{ key: 22, outline: [A(23, 0, 0.82), A(24, 0.06, 0.9), A(25, 0, 0.98), A(26, -0.06, 0.9)] },
	];
	return {
		id: 'obj-screen',
		name: 'Pierced screen',
		kind: 'form',
		parts: [{ id: 'form-screen', name: 'Screen', pos: [0, 0, -0.012], rot: [0, 0, 0], finish: 'sage', form: pushedForm('elevation', outline, 0.024, 28, holes) }],
		repeats: [],
		params: [],
		bindings: [],
		uses: 1,
	};
}

function candlestick() {
	const meridian = [
		A(1, 0, 0), A(2, 0.07, 0), A(3, 0.07, 0.014), A(4, 0.046, 0.02, true), A(5, 0.02, 0.05), A(6, 0.036, 0.11, true),
		A(7, 0.016, 0.16), A(8, 0.016, 0.24), A(9, 0.034, 0.27), A(10, 0.034, 0.3), A(11, 0, 0.3),
	];
	return {
		id: 'obj-candle',
		name: 'Turned candlestick',
		kind: 'form',
		parts: [{ id: 'form-candle', name: 'Candlestick', pos: [0, 0, 0], rot: [0, 0, 0], finish: 'brass', form: { gen: 'revolve', axis: 'y', seam: 0, meridian, nextKey: 12, scale: [1, 1, 1] } }],
		repeats: [],
		params: [],
		bindings: [],
		uses: 2,
	};
}

function stool() {
	const disc = [];
	for (let i = 0; i < 8; i += 1) {
		const t = (i / 8) * Math.PI * 2;
		disc.push(A(i + 1, Math.cos(t) * 0.17, Math.sin(t) * 0.17, true));
	}
	const legMeridian = [A(1, 0, 0), A(2, 0.016, 0), A(3, 0.022, 0.12, true), A(4, 0.014, 0.3), A(5, 0.02, 0.4), A(6, 0, 0.4)];
	const leg = (n, x, z) => ({ id: `part-sleg-${n}`, name: `Turned leg ${n}`, pos: [x, 0, z], rot: [0, 0, 0], finish: 'oak', form: { gen: 'revolve', axis: 'y', seam: 0, meridian: legMeridian, nextKey: 7, scale: [1, 1, 1] } });
	return {
		id: 'obj-stool',
		name: 'Little stool',
		kind: 'assembly',
		parts: [
			{ id: 'part-seat', name: 'Seat', pos: [0, 0.4, 0], rot: [0, 0, 0], finish: 'oak', form: pushedForm('plan', disc, 0.03, 9) },
			leg(1, 0.1, 0.06),
			leg(2, -0.1, 0.06),
			leg(3, 0, -0.115),
		],
		repeats: [],
		params: [],
		bindings: [],
		uses: 0,
	};
}

export function witnessDocument() {
	const objects = [sideTable(), piercedScreen(), candlestick(), shelvingWall()];
	return {
		project: 'Garden room',
		objects: Object.fromEntries(objects.map((o) => [o.id, o])),
		world: [
			{ id: 'ent-table', objectId: 'obj-side-table', pos: [0.9, 0, 0.3], yaw: 0.35 },
			{ id: 'ent-screen', objectId: 'obj-screen', pos: [-0.7, 0, -0.5], yaw: 0.5 },
			{ id: 'ent-candle-1', objectId: 'obj-candle', pos: [0.98, 0.62, 0.22], yaw: 0 },
			{ id: 'ent-candle-2', objectId: 'obj-candle', pos: [0.8, 0.62, 0.42], yaw: 0 },
		],
		library: [
			{ id: 'lib-stool', name: 'Little stool', saved: '2 Dec', source: stool() },
		],
	};
}

// ---------------------------------------------------------------------------
// Evaluation

const meshCache = new Map();
function cachedMesh(form) {
	const key = JSON.stringify(form);
	let mesh = meshCache.get(key);
	if (!mesh) {
		mesh = G.formMesh(form);
		if (meshCache.size > 400) meshCache.clear();
		meshCache.set(key, mesh);
	}
	return mesh;
}

export const AXES = ['x', 'y', 'z'];
const axisIndex = (a) => AXES.indexOf(a);

export function paramValues(obj) {
	return Object.fromEntries(obj.params.map((p) => [p.id, p.value]));
}

export function exprValue(expr, values) {
	if (expr.kind === 'integer') return values[expr.param];
	return expr.terms.reduce((s, t) => s + t.k * values[t.param], expr.c);
}

export function bindingFor(obj, scope, id, port) {
	return obj.bindings.find((b) => b.target.scope === scope && b.target.id === id && b.target.port === port) || null;
}

function effectiveForm(form, targets) {
	if (!targets.some((t) => t !== undefined)) return { form };
	const base = G.unscaledBounds(form);
	const scale = [...form.scale];
	for (let i = 0; i < 3; i += 1) {
		if (targets[i] === undefined) continue;
		const t = targets[i];
		if (!(t >= 0.001 && t <= 100)) return { form, issue: { code: 'dimension-out-of-range', message: 'A bound dimension must be within [0.001, 100] m.' } };
		const dim = base.max[i] - base.min[i];
		if (!(dim > 0)) return { form, issue: { code: 'zero-base-dimension', message: 'Cannot size an axis with zero base extent.' } };
		scale[i] = t / dim;
	}
	return { form: { ...form, scale } };
}

/** Evaluate an object definition into placed items (parts and repeat members). */
export function evaluate(obj) {
	const values = paramValues(obj);
	const port = (scope, id, name) => {
		const b = bindingFor(obj, scope, id, name);
		return b ? exprValue(b.expr, values) : undefined;
	};
	const items = [];
	const issues = [];
	for (const part of obj.parts) {
		const pos = part.pos.map((x, i) => port('part', part.id, `position-${AXES[i]}`) ?? x);
		const eff = effectiveForm(part.form, AXES.map((a) => port('part', part.id, `size-${a}`)));
		if (eff.issue) issues.push({ ...eff.issue, ref: { kind: 'part', id: part.id } });
		const mesh = cachedMesh(eff.form);
		items.push({ key: part.id, ref: { kind: 'part', id: part.id }, name: part.name, pos, rot: part.rot, form: eff.form, source: part.form, finish: part.finish, mesh, suppressed: false });
	}
	for (const rep of obj.repeats) {
		const origin = rep.origin.map((x, i) => port('repeat', rep.id, `origin-${AXES[i]}`) ?? x);
		const spacing = port('repeat', rep.id, 'spacing') ?? rep.spacing;
		const count = port('repeat', rep.id, 'count');
		if (count !== undefined && count !== rep.members.length) {
			issues.push({ code: 'repeat-count-mismatch', message: `Bound count (${count}) disagrees with member records (${rep.members.length}).`, ref: { kind: 'repeat', id: rep.id } });
		}
		const eff = effectiveForm(rep.template.form, AXES.map((a) => port('template', rep.id, `size-${a}`)));
		const mesh = cachedMesh(eff.form);
		const ax = axisIndex(rep.axis);
		rep.members.forEach((m, i) => {
			const pos = [...origin];
			pos[ax] += spacing * i;
			items.push({
				key: m.id,
				ref: { kind: 'member', repeatId: rep.id, index: i, id: m.id },
				name: `${rep.name} ${i + 1}`,
				pos,
				rot: rep.template.rot,
				form: eff.form,
				source: rep.template.form,
				finish: rep.template.finish,
				mesh,
				suppressed: m.suppressed,
			});
		});
	}
	return { items, issues, values };
}

// ---------------------------------------------------------------------------
// Operations. Each returns { ok: true, obj, label } or { ok: false, code, message }.

const refuse = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });
const done = (obj, label, extra = {}) => ({ ok: true, obj, label, ...extra });

export const PORT_WORDS = {
	'size-x': 'width',
	'size-y': 'height',
	'size-z': 'depth',
	'position-x': 'X position',
	'position-y': 'lift',
	'position-z': 'Z position',
	'origin-x': 'start X',
	'origin-y': 'lift',
	'origin-z': 'start Z',
	spacing: 'spacing',
	count: 'count',
};

export function partOf(obj, id) {
	return obj.parts.find((p) => p.id === id) || null;
}
export function repeatOf(obj, id) {
	return obj.repeats.find((r) => r.id === id) || null;
}

function issueMessage(issue) {
	const m = {
		'self-intersecting': 'The outline crosses itself.',
		'edge-too-short': 'Two neighbouring anchors are closer than 1 mm.',
		collinear: 'Three neighbouring anchors lie on one line; move the middle anchor off it.',
		clockwise: 'The outline runs the wrong way round.',
		'out-of-range': 'An anchor is beyond ±50 m.',
		'too-few-anchors': 'A drawing needs at least three anchors.',
		'hole-outside': 'A hole leaves the outline.',
		'hole-touching': 'A hole comes within 1 mm of another edge.',
		'hole-nesting': 'A hole lies inside another hole.',
		'curved-hole': 'Holes are straight loops in this capability.',
		'too-many-holes': 'A drawing can have at most 8 holes.',
		'too-few-hole-anchors': 'A hole needs at least three anchors.',
		'too-many-vertices': 'The drawing exceeds 256 anchors including holes.',
		'revolve-negative-radius': 'A turned meridian cannot cross its axis.',
		'revolve-unsupported-topology': 'A turned meridian needs exactly one run along its axis.',
	};
	return m[issue.code] || issue.message || issue.code;
}
export { issueMessage };

/** Validate a form source as the landed evaluator would. */
export function validateForm(form) {
	const issues = form.gen === 'revolve' ? G.validateMeridian(form.meridian) : G.validateDrawing(form.outline, form.holes || []);
	if (issues.length) return issues;
	if (form.gen === 'extrude' && !(form.extent >= 0.001 && form.extent <= 100)) return [{ code: 'extent-out-of-range', keys: [] }];
	if (form.scale.some((s) => !(s >= 0.01 && s <= 100))) return [{ code: 'scale-out-of-range', keys: [] }];
	return [];
}

function withForm(obj, ref, form) {
	const next = clone(obj);
	if (ref.kind === 'part') partOf(next, ref.id).form = form;
	else repeatOf(next, ref.repeatId).template.form = form;
	return next;
}

export function formAt(obj, ref) {
	if (ref.kind === 'part') return partOf(obj, ref.id)?.form;
	return repeatOf(obj, ref.repeatId)?.template.form;
}

/** set-form-profile / set-form-meridian: replace the drawing, keys preserved. */
export function setDrawing(obj, ref, form, label) {
	const issues = validateForm(form);
	if (issues.length) return refuse(issues[0].code, issueMessage(issues[0]), { issues });
	return done(withForm(obj, ref, form), label);
}

/** Push depth (extent). Refused when the push axis's size is driven. */
export function setExtent(obj, ref, extent) {
	const form = formAt(obj, ref);
	const pushAxis = form.plane === 'plan' ? 'y' : 'z';
	const bound = ref.kind === 'part' ? bindingFor(obj, 'part', ref.id, `size-${pushAxis}`) : bindingFor(obj, 'template', ref.repeatId, `size-${pushAxis}`);
	// Studio's reach rule, not a domain refusal: the landed evaluator would accept
	// the new extent and the tie would absorb it, so the Push would change nothing.
	if (bound) return refuse('tie-owns-size', `${paramName(obj, bound)} owns this ${PORT_WORDS[`size-${pushAxis}`]}, so a Push would change nothing you could see. Change ${paramName(obj, bound)}, or untie it to push by hand.`, { binding: bound.id });
	if (!(extent >= 0.001 && extent <= 100)) return refuse('extent-out-of-range', 'Push depth must be within [0.001, 100] m.');
	return done(withForm(obj, ref, { ...form, extent }), `Push ${extent.toFixed(3)} m`);
}

export function paramName(obj, binding) {
	if (binding.expr.kind === 'integer') return obj.params.find((p) => p.id === binding.expr.param)?.name || 'A measure';
	return binding.expr.terms.map((t) => obj.params.find((p) => p.id === t.param)?.name).filter(Boolean).join(' + ') || 'A measure';
}

/** Size: proportional, one writer (form.scale). Refused on a driven axis. */
export function setSize(obj, ref, axis, size) {
	const scope = ref.kind === 'part' ? 'part' : 'template';
	const id = ref.kind === 'part' ? ref.id : ref.repeatId;
	const bound = bindingFor(obj, scope, id, `size-${axis}`);
	if (bound) return refuse('port-bound', `${paramName(obj, bound)} drives this ${PORT_WORDS[`size-${axis}`]}. Untie it, or change ${paramName(obj, bound)}.`, { binding: bound.id });
	const form = formAt(obj, ref);
	const base = G.unscaledBounds(form);
	const i = axisIndex(axis);
	const scale = [...form.scale];
	scale[i] = size / (base.max[i] - base.min[i]);
	if (!(scale[i] >= 0.01 && scale[i] <= 100)) return refuse('scale-out-of-range', 'Size must stay within 1%–10000% of the drawing.');
	return done(withForm(obj, ref, { ...form, scale }), `Size ${PORT_WORDS[`size-${axis}`]} ${size.toFixed(3)} m`);
}

/** Move/rotate a part. Refused only on the driven components that change. */
export function setPose(obj, partId, pos, rot, label = 'Move part') {
	const part = partOf(obj, partId);
	if (!part) return refuse('missing-component', 'That part no longer exists.');
	const evalPos = evaluate(obj).items.find((it) => it.key === partId).pos;
	for (let i = 0; i < 3; i += 1) {
		const b = bindingFor(obj, 'part', partId, `position-${AXES[i]}`);
		if (b && Math.abs(pos[i] - evalPos[i]) > 1e-9) {
			return refuse('port-bound', `${paramName(obj, b)} drives this part's ${PORT_WORDS[`position-${AXES[i]}`]}. Constrain to another axis, untie, or change ${paramName(obj, b)}.`, { binding: b.id });
		}
	}
	if (pos.some((x) => Math.abs(x) > 50)) return refuse('out-of-range', 'Parts stay within ±50 m of the object origin.');
	const next = clone(obj);
	const p = partOf(next, partId);
	p.pos = pos.map((x, i) => (bindingFor(obj, 'part', partId, `position-${AXES[i]}`) ? p.pos[i] : x));
	p.rot = rot;
	return done(next, label);
}

export function setFinish(obj, ref, finish) {
	const next = clone(obj);
	if (ref.kind === 'part') partOf(next, ref.id).finish = finish;
	else repeatOf(next, ref.repeatId).template.finish = finish;
	return done(next, `Finish ${finishById(finish).name}`);
}

export function renameObject(obj, name) {
	if (!name.trim()) return refuse('invalid-name', 'A name cannot be empty.');
	return done({ ...clone(obj), name: name.trim() }, `Rename to ${name.trim()}`);
}

const PART_SEEDS = {
	box: () => pushedForm('plan', rect(1, -0.1, -0.1, 0.1, 0.1), 0.2, 5),
	round: () => {
		const a = [];
		for (let i = 0; i < 8; i += 1) {
			const t = (i / 8) * Math.PI * 2;
			a.push(A(i + 1, Math.cos(t) * 0.1, Math.sin(t) * 0.1, true));
		}
		return pushedForm('plan', a, 0.2, 9);
	},
	turned: () => ({ gen: 'revolve', axis: 'y', seam: 0, meridian: [A(1, 0, 0), A(2, 0.08, 0), A(3, 0.05, 0.1, true), A(4, 0.07, 0.2), A(5, 0, 0.2)], nextKey: 6, scale: [1, 1, 1] }),
};

/**
 * Add a part. On a single form this is the compound "promote + add" proposal:
 * the root keeps its identity and pose, the existing form becomes the first
 * part under a fresh part ID, and one history entry records both.
 */
export function addPart(obj, seed, at, form) {
	if (obj.parts.length + obj.repeats.reduce((s, r) => s + r.members.length, 0) >= LIMITS.parts) return refuse('component-count', 'An object can contain up to 128 parts.');
	const next = clone(obj);
	let promoted = null;
	if (next.kind === 'form') {
		const first = next.parts[0];
		promoted = { from: first.id, to: freshId('part') };
		first.id = promoted.to;
		first.name = first.name || 'Part 1';
		next.kind = 'assembly';
	}
	const id = freshId('part');
	const count = next.parts.length + 1;
	const names = { box: 'Block', round: 'Round', turned: 'Turned part', drawn: 'Drawn part' };
	next.parts.push({ id, name: `${names[seed] || 'Part'} ${count}`, pos: at, rot: [0, 0, 0], finish: 'ivory', form: form || PART_SEEDS[seed]() });
	return done(next, promoted ? `Add part (promotes ${obj.name} to an assembly)` : `Add ${names[seed] || 'part'}`, { partId: id, promoted });
}

export function duplicatePart(obj, partId, offset) {
	const part = partOf(obj, partId);
	if (!part) return refuse('missing-component', 'That part no longer exists.');
	if (obj.kind === 'form') return refuse('single-form', 'Add a part first: a single form duplicates in World.');
	const next = clone(obj);
	const id = freshId('part');
	const copy = { ...clone(part), id, name: `${part.name} copy`, pos: part.pos.map((x, i) => x + offset[i]) };
	next.parts.push(copy);
	return done(next, `Duplicate ${part.name}`, { partId: id });
}

export function removePart(obj, partId) {
	if (obj.kind === 'form') return refuse('single-form', 'A single form is removed in World.');
	if (obj.parts.length + obj.repeats.length <= 1) return refuse('component-count', 'An assembly keeps at least one part.');
	const next = clone(obj);
	next.parts = next.parts.filter((p) => p.id !== partId);
	next.bindings = next.bindings.filter((b) => !(b.target.scope === 'part' && b.target.id === partId));
	return done(next, `Delete ${partOf(obj, partId).name}`);
}

/** update-parametric: replace measures and ties as one accepted operation. */
export function updateParametric(obj, params, bindings, label) {
	if (params.length > LIMITS.params) return refuse('invalid-parameters', 'An object can carry up to 16 measures.');
	if (bindings.length > LIMITS.bindings) return refuse('invalid-bindings', 'An object can carry up to 128 ties.');
	for (const p of params) {
		if (p.kind === 'integer' && !Number.isInteger(p.value)) return refuse('invalid-parameters', `${p.name} must be a whole number.`);
		if (p.value < p.min || p.value > p.max) return refuse('parameter-out-of-range', `${p.name} stays between ${fmtValue(p, p.min)} and ${fmtValue(p, p.max)}.`, { param: p.id });
	}
	const next = clone(obj);
	next.params = clone(params);
	next.bindings = clone(bindings);
	// Integer measures bound to a repeat count reconcile its member records.
	const values = paramValues(next);
	for (const b of next.bindings) {
		if (b.target.scope !== 'repeat' || b.target.port !== 'count') continue;
		const rep = repeatOf(next, b.target.id);
		const r = reconcile(rep, exprValue(b.expr, values));
		if (!r.ok) return r;
		rep.members = r.members;
	}
	const ev = evaluate(next);
	if (ev.issues.length) return refuse(ev.issues[0].code, ev.issues[0].message);
	for (const it of ev.items) {
		const issues = validateForm(it.form);
		if (issues.length) return refuse(issues[0].code, `${it.name}: ${issueMessage(issues[0])}`);
	}
	return done(next, label);
}

export function fmtValue(p, v) {
	return p.kind === 'integer' ? String(v) : `${v.toFixed(3)} m`;
}

export function setParamValue(obj, paramId, value) {
	const params = obj.params.map((p) => (p.id === paramId ? { ...p, value } : p));
	const p = params.find((q) => q.id === paramId);
	return updateParametric(obj, params, obj.bindings, `${p.name} ${fmtValue(p, value)}`);
}

/** make-binding-independent: the tie goes, its current value stays in source. */
export function makeBindingIndependent(obj, bindingId) {
	const b = obj.bindings.find((x) => x.id === bindingId);
	if (!b) return refuse('missing-binding', 'That tie no longer exists.');
	const ev = evaluate(obj);
	const next = clone(obj);
	next.bindings = next.bindings.filter((x) => x.id !== bindingId);
	const t = b.target;
	if (t.scope === 'part') {
		const part = partOf(next, t.id);
		const item = ev.items.find((it) => it.key === t.id);
		if (t.port.startsWith('position')) part.pos[axisIndex(t.port.slice(-1))] = item.pos[axisIndex(t.port.slice(-1))];
		else part.form.scale = item.form.scale;
	} else if (t.scope === 'template') {
		const rep = repeatOf(next, t.id);
		const item = ev.items.find((it) => it.ref.repeatId === t.id);
		rep.template.form.scale = item.form.scale;
	} else {
		const rep = repeatOf(next, t.id);
		if (t.port.startsWith('origin')) rep.origin[axisIndex(t.port.slice(-1))] = exprValue(b.expr, ev.values);
		else if (t.port === 'spacing') rep.spacing = exprValue(b.expr, ev.values);
	}
	return done(next, `Untie ${targetLabel(obj, t)}`);
}

export function targetLabel(obj, t) {
	if (t.scope === 'part') return `${partOf(obj, t.id)?.name ?? 'part'} ${PORT_WORDS[t.port]}`;
	if (t.scope === 'template') return `${repeatOf(obj, t.id)?.name ?? 'repeat'} ${PORT_WORDS[t.port]}`;
	return `${repeatOf(obj, t.id)?.name ?? 'repeat'} ${PORT_WORDS[t.port]}`;
}

function reconcile(rep, nextCount) {
	if (!Number.isInteger(nextCount) || nextCount < 1 || nextCount > LIMITS.repeatCount) return refuse('repeat-member-count', 'Repeat count must be a whole number from 1 to 128.');
	if (nextCount <= rep.members.length) return { ok: true, members: rep.members.slice(0, nextCount), retired: rep.members.slice(nextCount).map((m) => m.id), created: [] };
	const members = [...rep.members];
	const created = [];
	while (members.length < nextCount) {
		const id = freshId('member');
		members.push({ id, suppressed: false });
		created.push(id);
	}
	return { ok: true, members, retired: [], created };
}

export function createRepeat(obj, partId, axis, spacing, count) {
	const part = partOf(obj, partId);
	if (!part) return refuse('missing-component', 'Choose an existing part to repeat.');
	if (obj.kind === 'form') return refuse('single-form', 'Add a second part before repeating: repeats live in assemblies.');
	const ties = obj.bindings.filter((b) => b.target.scope === 'part' && b.target.id === partId);
	if (ties.length) {
		// Landed code: same refusal; the copy names the ties (bounded copy change).
		const words = ties.map((b) => `${paramName(obj, b)} → ${PORT_WORDS[b.target.port] || b.target.port}`).join(', ');
		return refuse('part-has-bindings', `${part.name} is tied (${words}). Untie it to repeat it, or repeat an untied part.`);
	}
	if (obj.repeats.length >= LIMITS.repeats) return refuse('repeat-limit', 'An object can carry up to 16 repeats.');
	const next = clone(obj);
	const id = freshId('repeat');
	const members = [{ id: part.id, suppressed: false }];
	for (let i = 1; i < count; i += 1) members.push({ id: freshId('member'), suppressed: false });
	next.parts = next.parts.filter((p) => p.id !== partId);
	next.repeats.push({ id, name: part.name, template: { rot: part.rot, finish: part.finish, form: part.form }, origin: part.pos, axis, spacing, members });
	return done(next, `Repeat ${part.name} ×${count}`, { repeatId: id });
}

export function updateRepeat(obj, repeatId, patch, label) {
	const rep = repeatOf(obj, repeatId);
	if (!rep) return refuse('missing-repeat', 'That repeat no longer exists.');
	if (patch.count !== undefined && patch.count !== rep.members.length) {
		const b = bindingFor(obj, 'repeat', repeatId, 'count');
		if (b) return refuse('port-bound', `${paramName(obj, b)} drives this count. Change ${paramName(obj, b)}, or untie it.`, { binding: b.id });
	}
	if (patch.spacing !== undefined) {
		const b = bindingFor(obj, 'repeat', repeatId, 'spacing');
		if (b && Math.abs(patch.spacing - rep.spacing) > 1e-12) return refuse('port-bound', `${paramName(obj, b)} drives this spacing.`, { binding: b.id });
		if (!(patch.spacing >= LIMITS.minSpacing)) return refuse('invalid-repeat-spacing', 'Repeat spacing must be at least 1 mm.');
	}
	const next = clone(obj);
	const r = repeatOf(next, repeatId);
	let created = [];
	let retired = [];
	if (patch.count !== undefined) {
		const rc = reconcile(r, patch.count);
		if (!rc.ok) return rc;
		r.members = rc.members;
		created = rc.created;
		retired = rc.retired;
	}
	if (patch.spacing !== undefined) r.spacing = patch.spacing;
	if (patch.axis !== undefined) r.axis = patch.axis;
	return done(next, label || `Repeat ${rep.name}`, { created, retired });
}

export function setMemberSuppressed(obj, repeatId, index, suppressed) {
	const next = clone(obj);
	const rep = repeatOf(next, repeatId);
	if (!rep || !rep.members[index]) return refuse('missing-component', 'That repeat member no longer exists.');
	if (rep.members[index].suppressed === suppressed) return refuse('no_op', 'Member suppression state is unchanged.');
	rep.members[index].suppressed = suppressed;
	return done(next, `${suppressed ? 'Hide' : 'Show'} ${rep.name} ${index + 1}`);
}

export function makeMemberIndependent(obj, repeatId, index) {
	const rep = repeatOf(obj, repeatId);
	const member = rep?.members[index];
	if (!member || member.suppressed) return refuse('missing-component', 'Choose an active repeat member to make independent.');
	const item = evaluate(obj).items.find((it) => it.key === member.id);
	const next = clone(obj);
	const r = repeatOf(next, repeatId);
	r.members[index] = { id: member.id, suppressed: true };
	const id = freshId('part');
	next.parts.push({ id, name: `${rep.name} ${index + 1} (own)`, pos: item.pos, rot: item.rot, finish: rep.template.finish, form: clone(item.form) });
	return done(next, `Make ${rep.name} ${index + 1} independent`, { partId: id });
}

export function removeRepeat(obj, repeatId) {
	const next = clone(obj);
	next.repeats = next.repeats.filter((r) => r.id !== repeatId);
	next.bindings = next.bindings.filter((b) => !((b.target.scope === 'repeat' || b.target.scope === 'template') && b.target.id === repeatId));
	return done(next, `Remove repeat ${repeatOf(obj, repeatId).name}`);
}

/** A new single form object from a first drawing. */
export function newFormObject(name, form) {
	return { id: freshId('obj'), name, kind: 'form', parts: [{ id: freshId('form'), name, pos: [0, 0, 0], rot: [0, 0, 0], finish: 'ivory', form }], repeats: [], params: [], bindings: [], uses: 0 };
}

/** Detached editable copy with a full identity remap (library → project). */
export function detachedCopy(source, name) {
	const remap = new Map();
	const fresh = (old, kind) => {
		if (!remap.has(old)) remap.set(old, freshId(kind));
		return remap.get(old);
	};
	const copy = clone(source);
	copy.id = freshId('obj');
	copy.name = name || source.name;
	copy.uses = 0;
	for (const p of copy.parts) p.id = fresh(p.id, 'part');
	for (const r of copy.repeats) {
		r.id = fresh(r.id, 'repeat');
		for (const m of r.members) m.id = fresh(m.id, 'member');
	}
	for (const p of copy.params) p.id = fresh(p.id, 'prm');
	for (const b of copy.bindings) {
		b.id = fresh(b.id, 'bnd');
		b.target.id = remap.get(b.target.id) || b.target.id;
		if (b.expr.kind === 'integer') b.expr.param = remap.get(b.expr.param);
		else for (const t of b.expr.terms) t.param = remap.get(t.param);
	}
	return { copy, remapped: remap.size + 1, remap };
}

// ---------------------------------------------------------------------------
// Reading the source back as sentences (the Recipe).

function affineWords(obj, expr) {
	if (expr.kind === 'integer') return obj.params.find((p) => p.id === expr.param)?.name;
	const terms = expr.terms.map((t) => {
		const n = obj.params.find((p) => p.id === t.param)?.name;
		if (t.k === 1) return n;
		if (t.k === -1) return `− ${n}`;
		return `${t.k}×${n}`;
	});
	let s = terms.join(' + ').replace('+ −', '−');
	if (Math.abs(expr.c) > 1e-9) s += ` ${expr.c < 0 ? '−' : '+'} ${Math.abs(expr.c).toFixed(3)}`;
	return s;
}
export { affineWords };

export function recipe(obj) {
	const lines = [];
	for (const p of obj.params) {
		const uses = obj.bindings.filter((b) => (b.expr.kind === 'integer' ? b.expr.param === p.id : b.expr.terms.some((t) => t.param === p.id)));
		const groups = new Map();
		for (const b of uses) {
			const raw = b.target.scope === 'part' ? partOf(obj, b.target.id)?.name : repeatOf(obj, b.target.id)?.name;
			const name = (raw || 'part').replace(/\s+(\d+|[A-Z])$/, '');
			const key = `${name}·${PORT_WORDS[b.target.port]}`;
			groups.set(key, (groups.get(key) || 0) + 1);
		}
		const phrases = [...groups.entries()].map(([k, n]) => {
			const [name, port] = k.split('·');
			return n > 1 ? `${port} of ${n} ${name.toLowerCase()}s` : `${name} ${port}`;
		});
		lines.push({ param: p.id, text: `${p.name} (${fmtValue(p, p.value)}) ${phrases.length ? `drives ${phrases.join(', ')}` : 'drives nothing yet'}.` });
	}
	for (const r of obj.repeats) {
		const hidden = r.members.filter((m) => m.suppressed).length;
		lines.push({ repeat: r.id, text: `${r.name}: ${r.members.length} along ${r.axis.toUpperCase()}, ${r.spacing.toFixed(3)} m apart${hidden ? `, ${hidden} hidden` : ''}.` });
	}
	const free = obj.parts.filter((p) => !obj.bindings.some((b) => b.target.scope === 'part' && b.target.id === p.id));
	if (obj.kind === 'assembly' && free.length) lines.push({ text: `${free.map((p) => p.name).join(', ')} ${free.length > 1 ? 'are' : 'is'} placed by hand.` });
	return lines;
}

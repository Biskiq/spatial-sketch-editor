// Forest Atelier · Shared Spatial Interaction Core
//
// Canonical Y-up navigation, XYZ orientation compass, modal G/R/S transform
// math (including edge-on axis/plane fallbacks and revolution unwrapping),
// constraint cycling, 3D gizmo handle rendering/picking and active operation
// spatial ink. Shared directly by ../interaction.html and ./studio/index.html.

export const AXES = [
	[1, 0, 0],
	[0, 1, 0],
	[0, 0, 1],
];
export const AXIS_NAMES = ['X', 'Y', 'Z'];
// Refined Forest Atelier mineral axis pigments (unmistakably R/G/B, harmonious with pine & vellum)
export const AXIS_COLORS = ['#c85a4c', '#5c9450', '#5785c4'];
export const VIEW_NAMES = [
	['left', 'right'],
	['bottom', 'top'],
	['back', 'front'],
];
export const VIEW_ANGLES = {
	front: [0, 0],
	back: [Math.PI, 0],
	left: [-Math.PI / 2, 0],
	right: [Math.PI / 2, 0],
	top: [0, Math.PI / 2],
	bottom: [0, -Math.PI / 2],
	iso: [Math.PI / 4, Math.atan(1 / Math.sqrt(2))],
};
export const viewTitle = (view) => (view === 'iso' ? 'Isometric' : view ? view[0].toUpperCase() + view.slice(1) : '');

export const INK = {
	champagne: '#E6C78D',
	ivory: '#f7f3e8',
	graphite: '#292b29',
	under: '#252622cc',
};

export const V = {
	add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
	sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
	mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
	dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
	cross: (a, b) => [
		a[1] * b[2] - a[2] * b[1],
		a[2] * b[0] - a[0] * b[2],
		a[0] * b[1] - a[1] * b[0],
	],
	norm: (a) => {
		const l = Math.hypot(a[0], a[1], a[2]);
		return l > 1e-8 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
	},
};

export function rotateVector(v, axis, radians) {
	const c = Math.cos(radians);
	const s = Math.sin(radians);
	return V.add(
		V.add(V.mul(v, c), V.mul(V.cross(axis, v), s)),
		V.mul(axis, V.dot(axis, v) * (1 - c)),
	);
}

export function exactNumber(value) {
	const s = String(value).trim();
	return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s) && Number.isFinite(Number(s))
		? Number(s)
		: null;
}

export function segmentDistance2D(p, a, b) {
	const x = b.x - a.x;
	const y = b.y - a.y;
	const t = Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.y - a.y) * y) / (x * x + y * y || 1)));
	return Math.hypot(p.x - a.x - t * x, p.y - a.y - t * y);
}

/**
 * Shared Blender/Biskiq axis/plane constraint cycle:
 * 1st press: constrain in active orientation
 * 2nd press (same axis/plane): alternate orientation (Global ↔ Local)
 * 3rd press: clear constraint
 */
export function cycleConstraint(op, axisIdx, isPlane, baseOrientation, altOrientation = null) {
	if (isPlane && op.type === 'rotate') return false;
	const alt = altOrientation || (baseOrientation === 'Global' ? 'Local' : 'Global');
	if (op.constraint && op.axis === axisIdx && op.plane === isPlane) {
		if (op.cycle === 0) {
			op.cycle = 1;
			op.frame = alt;
		} else {
			op.constraint = false;
			op.axis = null;
			op.plane = false;
			op.cycle = 0;
			op.frame = baseOrientation;
		}
	} else {
		op.axis = axisIdx;
		op.constraint = true;
		op.plane = isPlane;
		op.cycle = 0;
		op.frame = baseOrientation;
	}
	op.direction = null;
	op.axisMapping = null;
	return true;
}

/**
 * Compute scalar displacement along a 3D axis from pointer delta (dx, dy),
 * with bounded horizontal screen-space fallback when the axis is nearly view-aligned.
 */
export function computeAxisAmount(op, axisVec, pivot, dx, dy, units, screenVecFn) {
	const key = `${op.axis}:${op.frame}`;
	if (!op.axisMapping || op.axisMapping.key !== key) {
		const s = screenVecFn(axisVec, pivot);
		const length = Math.hypot(s[0], s[1]);
		const fallback = length * units < 0.5;
		op.axisMapping = { key, s, length, fallback };
	}
	const m = op.axisMapping;
	op.axisFallback = m.fallback;
	return m.fallback ? dx * units : (dx * m.s[0] + dy * m.s[1]) / (m.length * m.length);
}

/**
 * Solve a modal Move candidate (free view-plane, constrained axis, or constrained plane).
 * Returns { delta, amount, axis, error }.
 */
export function solveModalMove({ op, pivot, dx, dy, units, viewBasis, getAxis, screenVecFn, snap, snapStep = 0.005, numeric = null }) {
	const step = (v) => (snap ? Math.round(v / snapStep) * snapStep : v);
	op.axisFallback = false;
	if (op.constraint && !op.plane) {
		const axis = getAxis(op.axis, op.frame);
		const pointerAmount = computeAxisAmount(op, axis, pivot, dx, dy, units, screenVecFn);
		const amount = numeric !== null ? numeric : step(pointerAmount);
		return { delta: V.mul(axis, amount), amount, axis, error: '' };
	}
	let a = viewBasis.right;
	let b = viewBasis.up;
	let u = dx * units;
	let v = -dy * units;
	if (op.constraint && op.plane) {
		const idx = [0, 1, 2].filter((i) => i !== op.axis);
		a = getAxis(idx[0], op.frame);
		b = getAxis(idx[1], op.frame);
		const sa = screenVecFn(a, pivot);
		const sb = screenVecFn(b, pivot);
		const det = sa[0] * sb[1] - sa[1] * sb[0];
		if (Math.abs(det) * units * units < 0.15) {
			return { delta: [0, 0, 0], amount: 0, axis: a, error: 'Plane is edge-on. Choose an axis, or cancel and change the view.' };
		}
		u = (dx * sb[1] - dy * sb[0]) / det;
		v = (dy * sa[0] - dx * sa[1]) / det;
	}
	if (Math.hypot(u, v) > 1e-5 && (!op.direction || numeric === null)) {
		op.direction = V.norm(V.add(V.mul(a, u), V.mul(b, v)));
	}
	if (numeric !== null) {
		if (!op.direction && numeric !== 0) {
			return { delta: [0, 0, 0], amount: 0, axis: a, error: 'Move the pointer to set a direction, or choose an axis.' };
		}
		const axis = op.direction || a;
		return { delta: V.mul(axis, numeric), amount: numeric, axis, error: '' };
	}
	const delta = V.add(V.mul(a, step(u)), V.mul(b, step(v)));
	const amount = Math.hypot(delta[0], delta[1], delta[2]);
	return { delta, amount, axis: amount > 1e-8 ? V.norm(delta) : a, error: '' };
}

/**
 * Solve a modal Rotation candidate with continuous revolution unwrapping and
 * automatic 3D-plane ray → screen-angle → horizontal-linear fallback.
 */
export function solveModalRotate({ op, pivotWorld, pivotScreen, startScreen, pointerScreen, dx, viewBasis, getAxis, rotationRayFn, snap, snapStep = 15, numeric = null }) {
	const step = (v) => (snap ? Math.round(v / snapStep) * snapStep : v);
	const sx = startScreen.x - pivotScreen.x;
	const sy = startScreen.y - pivotScreen.y;
	const px = pointerScreen.x - pivotScreen.x;
	const py = pointerScreen.y - pivotScreen.y;
	const axis = op.constraint ? getAxis(op.axis, op.frame) : viewBasis.forward;
	const facing = V.dot(axis, viewBasis.forward);
	const sign = facing < 0 ? -1 : 1;
	const radial = Math.hypot(sx, sy) > 12;
	const from = radial ? rotationRayFn(startScreen, pivotWorld, axis) : null;
	const clearOfPivot = Math.hypot(px, py) > 8;
	const to = radial && clearOfPivot ? rotationRayFn(pointerScreen, pivotWorld, axis) : null;
	const mode = from && to ? 'ray' : radial && clearOfPivot && Math.abs(facing) >= 0.2 ? 'screen' : 'linear';
	const guideBasis = Math.abs(V.dot(axis, viewBasis.right)) > 0.85 ? viewBasis.up : viewBasis.right;
	const guideRadial = from || V.norm(V.sub(guideBasis, V.mul(axis, V.dot(guideBasis, axis))));
	const raw =
		mode === 'ray'
			? (Math.atan2(V.dot(axis, V.cross(from, to)), V.dot(from, to)) * 180) / Math.PI
			: mode === 'screen'
				? (((Math.atan2(py, px) - Math.atan2(sy, sx)) * 180) / Math.PI) * sign
				: dx * 0.6 * sign;
	const key = `${op.constraint ? `${op.axis}:${op.frame}` : 'view'}:${mode}`;
	if (!op.rotationSample) op.rotationSample = { key, last: raw, total: raw };
	else if (op.rotationSample.key !== key) {
		op.rotationSample.key = key;
		op.rotationSample.last = raw;
	} else {
		let delta = raw - op.rotationSample.last;
		if (mode !== 'linear') delta = (((delta + 540) % 360) + 360) % 360 - 180;
		op.rotationSample.total += delta;
		op.rotationSample.last = raw;
	}
	const angle = numeric !== null ? numeric : step(op.rotationSample.total);
	op.angle = angle;
	op.screenSign = sign;
	op.rotateAxis = axis;
	op.rotateRay = guideRadial;
	op.rotationFallback = mode === 'linear' ? 'horizontal drag' : mode === 'screen' ? 'screen-angle drag' : '';
	return { angle, axis, error: '' };
}

/**
 * Solve a modal Scale candidate (uniform, single-axis, or plane).
 */
export function solveModalScale({ op, pivotWorld, pivotScreen, startScreen, pointerScreen, dx, dy, units, getAxis, screenVecFn, snap, snapStep = 0.1, numeric = null }) {
	const step = (v) => (snap ? Math.round(v / snapStep) * snapStep : v);
	op.axisFallback = false;
	if (numeric !== null && numeric <= 0) {
		return { scale: 1, affect: [0, 1, 2], error: 'Scale must be greater than zero; enter a positive multiplier.' };
	}
	const startRadius = Math.hypot(startScreen.x - pivotScreen.x, startScreen.y - pivotScreen.y);
	const currentRadius = Math.hypot(pointerScreen.x - pivotScreen.x, pointerScreen.y - pivotScreen.y);
	let rawScale;
	if (op.constraint && !op.plane) {
		const axis = getAxis(op.axis, op.frame);
		rawScale = 1 + computeAxisAmount(op, axis, pivotWorld, dx, dy, units, screenVecFn);
	} else {
		rawScale = startRadius > 12 ? currentRadius / startRadius : 1 + (dx - dy) * 0.005;
	}
	const scale = numeric !== null ? numeric : Math.max(0.05, step(rawScale));
	op.scaleFactor = scale;
	op.scaleReference = {
		radius: op.constraint || startRadius <= 12 ? 44 : startRadius,
		fallback: startRadius <= 12 && (!op.constraint || op.plane),
	};
	const affect = op.constraint ? (op.plane ? [0, 1, 2].filter((i) => i !== op.axis) : [op.axis]) : [0, 1, 2];
	return { scale, affect, error: '' };
}

// ---------------------------------------------------------------------------
// Shared spatial ink helpers (gizmos, arcs, scale marks, contrast under-stroke)

export function inkPath(ctx, points, color, weight = 1) {
	ctx.beginPath();
	points.forEach((p, i) => {
		if (!p || p.depth <= 0.05) return;
		if (i && points[i - 1] && points[i - 1].depth > 0.05) ctx.lineTo(p.x, p.y);
		else ctx.moveTo(p.x, p.y);
	});
	ctx.lineJoin = 'round';
	ctx.lineCap = 'round';
	ctx.strokeStyle = INK.under;
	ctx.lineWidth = weight + 1.8;
	ctx.stroke();
	ctx.strokeStyle = color;
	ctx.lineWidth = weight;
	ctx.stroke();
}

export function projectedArc(projectFn, pivot, radial, normal, radius, start, sweep, segments) {
	return Array.from({ length: segments + 1 }, (_, i) =>
		projectFn(V.add(pivot, V.mul(rotateVector(radial, normal, start + (sweep * i) / segments), radius))),
	);
}

export function drawInkDot(ctx, p, radius, color) {
	if (!p || p.depth <= 0.05) return;
	ctx.beginPath();
	ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
	ctx.strokeStyle = INK.graphite;
	ctx.lineWidth = 1.6;
	ctx.stroke();
	ctx.fillStyle = color;
	ctx.fill();
}

/**
 * Draw idle Move / Rotate / Scale 3D handles about `pivotWorld` along `basisAxes` ([x,y,z] unit vectors).
 * Returns an array of pickable handle records for `hitTransformHandle`.
 */
export function drawTransformHandles(ctx, { tool, pivotWorld, basisAxes, projectFn, screenVecFn, viewBasis, isPerspective, width, height }) {
	const handles = [];
	if (!['move', 'rotate', 'scale'].includes(tool)) return handles;
	const p = projectFn(pivotWorld);
	if (!p || p.depth <= 0.05) return handles;
	const pixels = Math.min(64, Math.min(width, height) * 0.19);
	for (let i = 0; i < 3; i += 1) {
		const axis = basisAxes[i];
		if (tool === 'rotate') {
			const radial = basisAxes[(i + 1) % 3];
			const depthSlope = isPerspective
				? Math.hypot(V.dot(radial, viewBasis.forward), V.dot(V.cross(axis, radial), viewBasis.forward)) / Math.max(0.05, p.depth)
				: 0;
			const radius = pixels / (p.factor + pixels * depthSlope);
			const points = projectedArc(projectFn, pivotWorld, radial, axis, radius, 0, Math.PI * 2, 64);
			inkPath(ctx, points, AXIS_COLORS[i], 1.5);
			handles.push({ kind: 'ring', axis: i, points });
			continue;
		}
		const projectedLength = Math.hypot(...screenVecFn(axis, pivotWorld));
		if (projectedLength < p.factor * 0.35) continue;
		const depthSlope = isPerspective ? V.dot(axis, viewBasis.forward) / Math.max(0.05, p.depth) : 0;
		const denominator = projectedLength - pixels * depthSlope;
		if (denominator <= 0) continue;
		const end = projectFn(V.add(pivotWorld, V.mul(axis, pixels / denominator)));
		if (!end || end.depth <= 0.05) continue;
		const gap = 13 / pixels;
		const start = { ...p, x: p.x + (end.x - p.x) * gap, y: p.y + (end.y - p.y) * gap };
		inkPath(ctx, [start, end], AXIS_COLORS[i], 1.6);
		if (tool === 'scale') {
			ctx.fillStyle = AXIS_COLORS[i];
			ctx.strokeStyle = INK.graphite;
			ctx.lineWidth = 1.5;
			ctx.fillRect(end.x - 3.5, end.y - 3.5, 7, 7);
			ctx.strokeRect(end.x - 3.5, end.y - 3.5, 7, 7);
		} else {
			const angle = Math.atan2(end.y - p.y, end.x - p.x);
			const pt = (d, off) => ({ x: end.x + Math.cos(angle + off) * d, y: end.y + Math.sin(angle + off) * d });
			const tri = [pt(5, 0), pt(7, 2.55), pt(7, -2.55)];
			ctx.beginPath();
			ctx.moveTo(tri[0].x, tri[0].y);
			ctx.lineTo(tri[1].x, tri[1].y);
			ctx.lineTo(tri[2].x, tri[2].y);
			ctx.closePath();
			ctx.fillStyle = AXIS_COLORS[i];
			ctx.fill();
			ctx.strokeStyle = INK.graphite;
			ctx.lineWidth = 1.3;
			ctx.stroke();
		}
		handles.push({ kind: 'axis', axis: i, a: start, b: end, pivot: p });
	}
	// Plane handles for Move and Scale (small crisp corner squares between pairs of visible axes)
	if (tool === 'move' || tool === 'scale') {
		for (const [ex, a, b] of [[1, 0, 2], [2, 0, 1], [0, 1, 2]]) {
			const ha = handles.find((h) => h.kind === 'axis' && h.axis === a);
			const hb = handles.find((h) => h.kind === 'axis' && h.axis === b);
			if (!ha || !hb) continue;
			const f = 0.36;
			const da = { x: (ha.b.x - p.x) * f, y: (ha.b.y - p.y) * f };
			const db = { x: (hb.b.x - p.x) * f, y: (hb.b.y - p.y) * f };
			if (Math.abs(da.x * db.y - da.y * db.x) < 36) continue;
			const p1 = { x: p.x + da.x, y: p.y + da.y };
			const p2 = { x: p.x + da.x + db.x, y: p.y + da.y + db.y };
			const p3 = { x: p.x + db.x, y: p.y + db.y };
			ctx.save();
			ctx.beginPath();
			ctx.moveTo(p1.x, p1.y);
			ctx.lineTo(p2.x, p2.y);
			ctx.lineTo(p3.x, p3.y);
			ctx.fillStyle = `${AXIS_COLORS[ex]}30`;
			ctx.fill();
			ctx.strokeStyle = INK.under;
			ctx.lineWidth = 2.4;
			ctx.stroke();
			ctx.strokeStyle = AXIS_COLORS[ex];
			ctx.lineWidth = 1.2;
			ctx.stroke();
			ctx.restore();
			handles.push({ kind: 'plane', axis: ex, poly: [p, p1, p2, p3], center: { x: p.x + (da.x + db.x) * 0.55, y: p.y + (da.y + db.y) * 0.55 } });
		}
	}
	return handles;
}

export function hitTransformHandle(p, drawnHandles) {
	// Check plane handles first only if clearly inside their square
	for (const h of drawnHandles) {
		if (h.kind !== 'plane') continue;
		if (Math.hypot(p.x - h.center.x, p.y - h.center.y) < 9) return { axis: h.axis, plane: true };
	}
	let best = null;
	let nearest = 10;
	for (const h of drawnHandles) {
		if (h.kind === 'plane') continue;
		let dist = Infinity;
		if (h.kind === 'axis') {
			if (Math.hypot(p.x - h.pivot.x, p.y - h.pivot.y) > 10) dist = segmentDistance2D(p, h.a, h.b);
		} else if (h.kind === 'ring') {
			for (let i = 1; i < h.points.length; i += 1) {
				const a = h.points[i - 1];
				const b = h.points[i];
				if (a && b && a.depth > 0.05 && b.depth > 0.05) dist = Math.min(dist, segmentDistance2D(p, a, b));
			}
		}
		if (dist < nearest) {
			best = { axis: h.axis, plane: false };
			nearest = dist;
		}
	}
	return best;
}

/**
 * Draw active modal transform feedback (projected constraint axes/planes, rotation arc, scale signature).
 */
export function drawTransformFeedback(ctx, { op, pivotWorld, getAxis, projectFn, screenVecFn, worldLineFn, width, height }) {
	if (!op) return;
	const origin = projectFn(pivotWorld);
	if (!origin || origin.depth <= 0.05) return;
	if (op.constraint && op.type !== 'rotate' && !op.error) {
		const ids = op.plane ? [0, 1, 2].filter((i) => i !== op.axis) : [op.axis];
		for (const i of ids) {
			const axis = getAxis(i, op.frame);
			const length = Math.hypot(...screenVecFn(axis, pivotWorld));
			if (length < origin.factor * 0.14) continue;
			const dist = Math.min(8, (Math.min(width, height) * 0.36) / length);
			worldLineFn(V.sub(pivotWorld, V.mul(axis, dist)), V.add(pivotWorld, V.mul(axis, dist)), AXIS_COLORS[i], 1.2, [5, 4]);
		}
		if (op.plane && op.type === 'move') {
			const [a, b] = ids.map((i) => V.mul(getAxis(i, op.frame), 22 / origin.factor));
			const corners = [V.add(pivotWorld, a), V.add(pivotWorld, V.add(a, b)), V.add(pivotWorld, b)].map(projectFn);
			inkPath(ctx, corners, INK.ivory, 0.9);
		}
	}
	if (op.error) return;
	if (op.type === 'scale') {
		const factor = op.scaleFactor ?? 1;
		if (!Number.isFinite(factor)) return;
		const ref = op.scaleReference?.radius ?? 44;
		if (op.constraint && !op.plane) {
			const axis = getAxis(op.axis, op.frame);
			for (const sign of [-1, 1]) {
				const p = projectFn(V.add(pivotWorld, V.mul(axis, (sign * factor * ref) / origin.factor)));
				if (!p || p.depth <= 0.05) continue;
				const vx = p.x - origin.x;
				const vy = p.y - origin.y;
				const len = Math.hypot(vx, vy);
				if (len < 6) continue;
				const dx = (-vy / len) * 5;
				const dy = (vx / len) * 5;
				inkPath(ctx, [{ ...p, x: p.x - dx, y: p.y - dy }, { ...p, x: p.x + dx, y: p.y + dy }], AXIS_COLORS[op.axis], 1.2);
			}
		} else if (op.constraint && op.plane) {
			const axis = getAxis(op.axis, op.frame);
			const radial = getAxis((op.axis + 1) % 3, op.frame);
			for (let i = 0; i < 4; i += 1) {
				inkPath(ctx, projectedArc(projectFn, pivotWorld, radial, axis, (factor * ref) / origin.factor, Math.PI / 4 + (i * Math.PI) / 2 - 0.15, 0.3, 10), INK.ivory, 1);
			}
		} else {
			const r = ref * factor;
			if (Number.isFinite(r) && r >= 5) {
				for (let i = 0; i < 4; i += 1) {
					const angle = Math.PI / 4 + (i * Math.PI) / 2;
					const span = Math.min(0.25, 8 / r);
					const pts = Array.from({ length: 9 }, (_, j) => {
						const t = angle + span * (j / 4 - 1);
						return { ...origin, x: origin.x + Math.cos(t) * r, y: origin.y + Math.sin(t) * r };
					});
					inkPath(ctx, pts, INK.ivory, 1);
				}
			}
		}
	}
	if (op.type === 'rotate' && op.rotateRay && Math.abs(op.angle || 0) > 0.01) {
		const sweep = ((op.angle % 360) * Math.PI) / 180;
		const full = Math.abs(op.angle) >= 360;
		const visibleSweep = full ? Math.sign(op.angle) * Math.PI * 2 : sweep;
		const color = op.constraint ? AXIS_COLORS[op.axis] : INK.ivory;
		const ref = Math.min(66, Math.min(width, height) * 0.2) / origin.factor;
		const arc = projectedArc(projectFn, pivotWorld, op.rotateRay, op.rotateAxis, ref, 0, visibleSweep, Math.max(4, Math.ceil(Math.abs(visibleSweep) * 12)));
		inkPath(ctx, arc, color, 1.15);
		const end = projectedArc(projectFn, pivotWorld, op.rotateRay, op.rotateAxis, ref, sweep, 0, 1)[0];
		if (end && end.depth > 0.05) drawInkDot(ctx, end, 2.3, color);
	}
}

// ---------------------------------------------------------------------------
// Shared Forest Atelier Interactive XYZ Orientation Compass

const COMPASS_SIZE = 110;
const COMPASS_CENTER = COMPASS_SIZE / 2;
const COMPASS_HINT = 'Drag to orbit · select a signed axis to align';

/**
 * Mounts the shared interactive XYZ orientation compass on `canvas`.
 * adapter: {
 *   getBasis: () => { right, up, forward },
 *   getState: () => { aligned: string, ortho: boolean },
 *   onOrbit: (dx, dy) => void,
 *   onAlign: (viewName) => void,
 *   onBeforeInteract?: () => void,
 * }
 */
export function createOrientationCompass(canvas, adapter) {
	const octx = canvas.getContext('2d');
	let hits = [];
	let hovered = false;
	let hoverEnd = null;
	let drag = null;

	function hit(e) {
		const { left, top, width: edge } = canvas.getBoundingClientRect();
		if (!edge) return null;
		const x = ((e.clientX - left) * COMPASS_SIZE) / edge;
		const y = ((e.clientY - top) * COMPASS_SIZE) / edge;
		let closest = null;
		let best = Infinity;
		for (const end of hits) {
			const d = Math.hypot(x - end.x, y - end.y);
			if (d < best && d <= end.radius + 4) {
				closest = end;
				best = d;
			}
		}
		return closest;
	}

	function actionFor(end) {
		const st = adapter.getState();
		return st.ortho && st.aligned.toLowerCase() === end.view
			? VIEW_NAMES[end.axis][end.sign > 0 ? 0 : 1]
			: end.view;
	}

	function draw() {
		const rect = canvas.getBoundingClientRect();
		const density = window.devicePixelRatio || 1;
		const pixels = Math.round(rect.width * density);
		if (!pixels) return;
		if (canvas.width !== pixels || canvas.height !== pixels) {
			canvas.width = pixels;
			canvas.height = pixels;
		}
		octx.setTransform(pixels / COMPASS_SIZE, 0, 0, pixels / COMPASS_SIZE, 0, 0);
		octx.clearRect(0, 0, COMPASS_SIZE, COMPASS_SIZE);
		const { right, up, forward } = adapter.getBasis();
		const st = adapter.getState();
		const ends = AXES.flatMap((axis, i) =>
			[-1, 1].map((sign) => ({
				axis: i,
				sign,
				view: VIEW_NAMES[i][sign > 0 ? 1 : 0],
				depth: V.dot(axis, forward) * sign,
				x: COMPASS_CENTER + V.dot(axis, right) * sign * 33,
				y: COMPASS_CENTER - V.dot(axis, up) * sign * 33,
				radius: sign > 0 ? 8.5 : 7.5,
			})),
		).sort((a, b) => a.depth - b.depth);

		hits = [];
		for (const end of ends) {
			end.anchorX = end.x;
			end.anchorY = end.y;
			const clear = (x, y) => hits.every((p) => Math.hypot(x - p.x, y - p.y) >= end.radius + p.radius + 6);
			const radial = Math.atan2(end.y - COMPASS_CENTER, end.x - COMPASS_CENTER);
			for (let offset = 4; !clear(end.x, end.y) && offset <= 44; offset += 4) {
				for (const turn of [0, 1, -1, 2, -2, 3, -3, 4]) {
					const angle = radial + (turn * Math.PI) / 4;
					const x = end.anchorX + Math.cos(angle) * offset;
					const y = end.anchorY + Math.sin(angle) * offset;
					if (x < 11 || x > 99 || y < 11 || y > 99 || !clear(x, y)) continue;
					end.x = x;
					end.y = y;
					break;
				}
			}
			hits.push(end);
		}

		const stroke = (a, b, color, w, alpha = 1) => {
			octx.save();
			octx.globalAlpha = alpha;
			octx.beginPath();
			octx.moveTo(a.x, a.y);
			octx.lineTo(b.x, b.y);
			octx.strokeStyle = color;
			octx.lineWidth = w;
			octx.lineCap = 'round';
			octx.stroke();
			octx.restore();
		};
		const center = { x: COMPASS_CENTER, y: COMPASS_CENTER };
		// Forest Atelier astrolabe orbital disc & cardinal hairline ticks
		const dialR = 45.5;
		octx.save();
		octx.beginPath();
		octx.arc(center.x, center.y, dialR, 0, Math.PI * 2);
		octx.fillStyle = hovered || drag ? 'rgba(244, 241, 231, 0.80)' : 'rgba(244, 241, 231, 0.36)';
		octx.fill();
		octx.strokeStyle = hovered || drag ? 'rgba(22, 46, 34, 0.30)' : 'rgba(22, 46, 34, 0.14)';
		octx.lineWidth = 1;
		octx.stroke();
		for (let t = 0; t < 4; t += 1) {
			const ang = (t * Math.PI) / 2;
			octx.beginPath();
			octx.moveTo(center.x + Math.cos(ang) * (dialR - 2.5), center.y + Math.sin(ang) * (dialR - 2.5));
			octx.lineTo(center.x + Math.cos(ang) * (dialR + 0.5), center.y + Math.sin(ang) * (dialR + 0.5));
			octx.strokeStyle = 'rgba(22, 46, 34, 0.22)';
			octx.lineWidth = 1;
			octx.stroke();
		}
		octx.restore();

		// Depth-cued spokes (draw back-to-front)
		for (const end of ends) {
			const anchor = { x: end.anchorX, y: end.anchorY };
			const colour = AXIS_COLORS[end.axis];
			if (end.sign > 0) {
				stroke(center, anchor, 'rgba(244, 241, 231, 0.82)', 3.0);
				stroke(center, anchor, colour, 1.55);
			} else {
				stroke(center, anchor, colour, 1.0, 0.48);
			}
			if (end.x !== end.anchorX || end.y !== end.anchorY) {
				stroke(anchor, end, 'rgba(22, 46, 34, 0.35)', 1.2, 0.7);
			}
		}

		// Warm-brass center pivot hub
		octx.beginPath();
		octx.arc(center.x, center.y, 2.7, 0, Math.PI * 2);
		octx.fillStyle = '#bf9662';
		octx.fill();
		octx.strokeStyle = '#162e22';
		octx.lineWidth = 0.9;
		octx.stroke();

		// Axis endpoints (drawn back-to-front so foreground tips sit cleanly on top)
		for (const end of ends) {
			const current = st.aligned.toLowerCase() === end.view;
			const isHover = hoverEnd?.view === end.view;
			const colour = AXIS_COLORS[end.axis];
			if (current) {
				octx.beginPath();
				octx.arc(end.x, end.y, end.radius + 3.2, 0, Math.PI * 2);
				octx.strokeStyle = '#162e22';
				octx.lineWidth = 2.4;
				octx.stroke();
				octx.strokeStyle = '#e6c78d';
				octx.lineWidth = 1.3;
				octx.stroke();
			}
			octx.save();
			octx.beginPath();
			octx.arc(end.x, end.y, end.radius, 0, Math.PI * 2);
			if (end.sign > 0) {
				octx.shadowColor = 'rgba(22, 46, 34, 0.22)';
				octx.shadowBlur = 4;
				octx.shadowOffsetY = 1;
				octx.fillStyle = colour;
				octx.fill();
				octx.shadowColor = 'transparent';
				octx.strokeStyle = isHover ? '#e6c78d' : 'rgba(244, 241, 231, 0.9)';
				octx.lineWidth = isHover ? 1.5 : 1.1;
				octx.stroke();
			} else {
				octx.fillStyle = isHover || current ? '#162e22' : 'rgba(244, 241, 231, 0.88)';
				octx.fill();
				octx.strokeStyle = isHover || current ? '#e6c78d' : colour;
				octx.lineWidth = isHover || current ? 1.3 : 1.2;
				octx.stroke();
			}
			octx.fillStyle = end.sign > 0 ? '#f8f6ef' : isHover || current ? '#f4f1e7' : '#2a3d30';
			octx.font = `600 ${end.sign > 0 ? 9.5 : 7.8}px Inter, -apple-system, system-ui, sans-serif`;
			octx.textAlign = 'center';
			octx.textBaseline = 'middle';
			octx.fillText((end.sign < 0 ? '−' : '') + AXIS_NAMES[end.axis], end.x, end.y + 0.45);
			octx.restore();
		}
	}

	function updateHover(e) {
		hovered = !!e && e.pointerType !== 'touch' && canvas.matches(':hover');
		hoverEnd = hovered ? hit(e) : null;
		canvas.style.cursor = hoverEnd ? 'pointer' : 'grab';
		canvas.title = hoverEnd
			? `${hoverEnd.sign > 0 ? '+' : '−'}${AXIS_NAMES[hoverEnd.axis]} · Align ${viewTitle(actionFor(hoverEnd))}`
			: COMPASS_HINT;
		draw();
	}

	canvas.addEventListener('pointerdown', (e) => {
		if (e.button !== 0 || drag) return;
		adapter.onBeforeInteract?.();
		drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
		try { canvas.setPointerCapture(e.pointerId); } catch {}
		draw();
	});
	canvas.addEventListener('pointermove', (e) => {
		if (!drag) return updateHover(e);
		if (e.pointerId !== drag.id) return;
		const dx = e.clientX - drag.x;
		const dy = e.clientY - drag.y;
		if (!drag.moved && Math.hypot(dx, dy) < 4) return;
		drag.moved = true;
		drag.x = e.clientX;
		drag.y = e.clientY;
		hoverEnd = null;
		canvas.style.cursor = 'grabbing';
		adapter.onOrbit(dx, dy);
	});
	canvas.addEventListener('pointerenter', (e) => {
		if (!drag) updateHover(e);
	});
	canvas.addEventListener('pointerleave', () => {
		if (!drag) updateHover(null);
	});
	const endDrag = (e) => {
		if (!drag || e.pointerId !== drag.id) return;
		const g = drag;
		drag = null;
		if (e.type === 'pointerup' && !g.moved) {
			const end = hit(e);
			if (end) adapter.onAlign(actionFor(end));
		}
		updateHover(e.type === 'pointerup' && e.pointerType !== 'touch' ? e : null);
	};
	for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(ev, endDrag);
	new ResizeObserver(draw).observe(canvas);

	return { draw };
}

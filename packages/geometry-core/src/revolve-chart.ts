/**
 * S2 · the intrinsic chart of one evaluated full-turn revolve.
 *
 * A turned role is addressed by its **keyed meridian segment** and parameterized
 * by `(s, θ)`:
 *
 * - `s` is the meridian arclength **within the keyed segment**, from the start
 *   of that segment, in the authored meridian's own units. A keyed segment keeps
 *   its own `[0, L]` interval, so inserting or resizing a *different* segment
 *   does not shift this one's coordinates;
 * - `θ` is the authored angle about the turning axis, measured from the authored
 *   seam and periodic in `2π`. A radius change preserves `θ` exactly; the
 *   evaluated metres per radian are recomputed from the new radius.
 *
 * The evaluated metric at a point is `ds² + r² dθ²` for an arc-length meridian.
 * This reader reports it as measured on the evaluated triangle: `dPda` is
 * metres per authored meridian unit and `dPdb` is metres per radian. The affine
 * triangle's `|dPdb|` is the 64-step ring chord, which is short of the true
 * radius by `2·sin(Δθ/2)/Δθ` (≈ 4e-4); `radius` is the exact interpolated
 * evaluated radius, so a consumer that needs the metric radius reads `radius`.
 * At a pole the chart reports the surface limit exactly (`dPdb = 0`).
 *
 * Seam: the geometric `0 / 2π` edge is welded in the kernel. A triangle that
 * touches the closing edge unwraps its `θ` by `2π`, so the chart is one
 * continuous coordinate and the seam is an ordinary interior line. Render UV
 * seam vertices are duplicated with identical positions by the render adapter;
 * that duplication never creates a second surface role.
 *
 * Poles: an on-axis meridian point collapses its ring to one vertex. A pole
 * fan triangle is charted as a collapsed quad: `s` is linear in the barycentric
 * weights, while `θ` is the azimuth of the blended ring corners,
 * `θ = θA + (θB − θA)·wB/(wA + wB)`. The tangent frame comes from that exact
 * map, so `metresPerRadian` is the local radius rather than the ring chord, and
 * `locateRevolvePoint` inverts the same map. `θ` has no direction exactly at the
 * pole, which is reported as degenerate so azimuthal marks are invalidated
 * rather than interpolated.
 *
 * Every coordinate comes from kernel provenance (`vertexMeridian`,
 * `meridianArclength`, `vertexStep`). No key is ever recovered by rounding a
 * position.
 */
import { chartBarycentric, chartJacobian, type Chart2 } from './chart-geometry';
import { degenerateChartTriangle, validBarycentric } from './chart-validity';
import type { FormMesh, FormMeshRevolveMetadata } from './extrude';

export const REVOLVE_SURFACE_CHART_VERSION = 'geometry-core/revolve-chart/1';
export const REVOLVE_ANGLE_PERIOD = Math.PI * 2;

/** Radius at or below this many metres cannot carry an azimuthal direction. */
export const REVOLVE_POLE_RADIUS_EPSILON = 1e-9;

export type Vec3 = readonly [number, number, number];

export type RevolvePoleEnd = 'start' | 'end' | null;

export type RevolveSurfaceRole = {
	readonly kind: 'meridian';
	/** Index of the segment in the authored closed meridian. */
	readonly meridian: number;
	/** The keyed meridian segment: the outline edge key leaving its start point. */
	readonly segmentKey: number;
	/** Which end of this segment lies on the turning axis. */
	readonly pole: RevolvePoleEnd;
};

export type RevolveTriangleChart = {
	readonly triangle: number;
	readonly role: RevolveSurfaceRole;
	/** Stable across revisions: `meridian:<segmentKey>`. */
	readonly roleKey: string;
	readonly chart: 'meridian-angle';
	/** Ordered vertex ids `(a, b, c)` exactly as the index buffer lists them. */
	readonly vertices: readonly [number, number, number];
	/** `(s, θ)` per corner; `θ` unwrapped across the closing seam. */
	readonly intrinsic: readonly [Chart2, Chart2, Chart2];
	/** Per corner: this corner is a pole vertex, where `θ` has no direction. */
	readonly atPole: readonly [boolean, boolean, boolean];
	/** Segment-local meridian interval `[0, L]` in authored units. */
	readonly meridianInterval: readonly [number, number];
	/** `θ` interval covered by the triangle, unwrapped; reaches `2π` at the seam. */
	readonly angleInterval: readonly [number, number];
	/** True when this triangle touches the welded `0 / 2π` closing edge. */
	readonly seamCrossing: boolean;
};

export type RevolveChartRefusal = {
	readonly kind: 'refused';
	readonly code:
		| 'missing-provenance'
		| 'out-of-range'
		| 'degenerate'
		| 'bad-barycentric'
		| 'not-revolved';
	readonly message: string;
};

export type RevolveSurfacePoint = {
	readonly role: RevolveSurfaceRole;
	readonly roleKey: string;
	readonly chart: 'meridian-angle';
	readonly intrinsic: Chart2;
	/** Local evaluated metres. */
	readonly position: Vec3;
	/** Outward unit geometric normal of the evaluated triangle. */
	readonly normal: Vec3;
	/** ∂P/∂s: metres per authored meridian unit. Unit length for an arc-length meridian. */
	readonly dPda: Vec3;
	/** ∂P/∂θ: metres per radian. Its length is the local radius in metres. */
	readonly dPdb: Vec3;
	/** First fundamental form `[[g_ss, g_sθ], [g_sθ, g_θθ]]` in metres. */
	readonly metric: readonly [readonly [number, number], readonly [number, number]];
	/** The local radius in metres: `|∂P/∂θ|`. */
	readonly metresPerRadian: number;
	/** Interpolated evaluated radius in metres. */
	readonly radius: number;
	/** The point sits on the turning axis; azimuthal direction is meaningless. */
	readonly pole: boolean;
	/** `defined` everywhere except at a pole, where `θ` has no direction. */
	readonly azimuthal: 'defined' | 'degenerate';
	readonly parity: 1 | -1;
	readonly hints: RevolveConstructionHints;
};

export type RevolveConstructionHints = {
	/** Unit authored turning axis in the definition frame. */
	readonly turningAxis: Vec3;
	readonly meridian: {
		readonly key: number;
		/** Segment index in the authored meridian. */
		readonly index: number;
		/** Segment-local `s` interval in authored units. */
		readonly interval: readonly [number, number];
	};
	/** `θ` period in radians. */
	readonly anglePeriod: number;
	readonly defined: readonly ('turning' | 'meridian' | 'angle')[];
};

type RevolveProvenance = {
	readonly revolve: FormMeshRevolveMetadata;
	readonly count: number;
	readonly segmentKeys: Float64Array;
};

function provenanceOf(mesh: FormMesh): RevolveProvenance | null {
	const revolve = mesh.revolve;
	if (revolve === undefined) return null;
	const count = revolve.meridianPointCount;
	if (
		!Number.isInteger(count) ||
		count < 3 ||
		mesh.segmentKeys.length !== count ||
		revolve.vertexMeridian.length !== mesh.positions.length / 3 ||
		revolve.meridianRadius.length !== count ||
		revolve.meridianHeight.length !== count ||
		revolve.meridianArclength.length !== count + 1
	) {
		return null;
	}
	return { revolve, count, segmentKeys: mesh.segmentKeys };
}

/** Wrap an angle into `[0, 2π)`. Never rounds a position into a key. */
export function wrapRevolveAngle(angle: number): number {
	const period = REVOLVE_ANGLE_PERIOD;
	const wrapped = angle - Math.floor(angle / period) * period;
	// `Math.floor` can land exactly on the period for tiny negative inputs.
	return wrapped >= period ? 0 : wrapped;
}

/** The authored angle of one angular step, measured from the authored seam. */
export function revolveAngleOfStep(mesh: FormMesh, step: number): number {
	const revolve = mesh.revolve;
	if (revolve === undefined) return Number.NaN;
	if (!Number.isInteger(step) || step < 0 || step >= revolve.angularSteps) return Number.NaN;
	return wrapRevolveAngle(revolve.seam + (REVOLVE_ANGLE_PERIOD * step) / revolve.angularSteps);
}

/** Authored arclength of one keyed meridian segment, in source profile units. */
export function meridianSegmentLength(mesh: FormMesh, meridian: number): number {
	const revolve = mesh.revolve;
	if (revolve === undefined) return Number.NaN;
	const count = revolve.meridianPointCount;
	if (!Number.isInteger(meridian) || meridian < 0 || meridian >= count) return Number.NaN;
	return revolve.meridianArclength[meridian + 1]! - revolve.meridianArclength[meridian]!;
}

/** The chart of one evaluated revolved triangle, or a refusal. */
export function revolveTriangleChart(
	mesh: FormMesh,
	triangle: number,
): RevolveTriangleChart | RevolveChartRefusal {
	const provenance = provenanceOf(mesh);
	if (provenance === null) {
		return {
			kind: 'refused',
			code: mesh.revolve === undefined ? 'not-revolved' : 'missing-provenance',
			message:
				mesh.revolve === undefined
					? 'This mesh was not produced by the full-turn revolve evaluator.'
					: 'The revolved mesh carries no usable meridian provenance.',
		};
	}
	if (!Number.isInteger(triangle) || triangle < 0 || triangle * 3 >= mesh.indices.length) {
		return { kind: 'refused', code: 'out-of-range', message: `No triangle ${triangle}.` };
	}
	const { revolve, count, segmentKeys } = provenance;
	const region = mesh.regions[triangle]!;
	const meridian = region - 2;
	if (meridian < 0 || meridian >= count) {
		return {
			kind: 'refused',
			code: 'out-of-range',
			message: `Triangle ${triangle} names no revolved meridian segment.`,
		};
	}
	const vertices = [
		mesh.indices[triangle * 3]!,
		mesh.indices[triangle * 3 + 1]!,
		mesh.indices[triangle * 3 + 2]!,
	] as const;
	const end = (meridian + 1) % count;
	const length = meridianSegmentLength(mesh, meridian);
	const angles: number[] = [];
	const atPole: boolean[] = [];
	const intrinsic: Chart2[] = [];
	for (const [corner, vertex] of vertices.entries()) {
		const source = revolve.vertexMeridian[vertex]!;
		let s: number;
		if (source === meridian) s = 0;
		else if (source === end) s = length;
		else {
			return {
				kind: 'refused',
				code: 'missing-provenance',
				message: `Vertex ${vertex} was not emitted from meridian segment ${meridian}.`,
			};
		}
		const step = revolve.vertexStep[vertex]!;
		atPole[corner] = step < 0;
		angles[corner] = step < 0 ? Number.NaN : revolveAngleOfStep(mesh, step);
		intrinsic[corner] = [s, Number.NaN];
	}
	// Unwrap across the closing edge: every non-pole corner lands within one
	// angular step of the reference, so the seam is an ordinary interior line.
	const reference = angles.find((angle) => !Number.isNaN(angle));
	if (reference === undefined) {
		return {
			kind: 'refused',
			code: 'degenerate',
			message: `Triangle ${triangle} has no angular extent.`,
		};
	}
	const half = REVOLVE_ANGLE_PERIOD * 0.5;
	let low = Infinity;
	let high = -Infinity;
	for (const [corner, angle] of angles.entries()) {
		let unwrapped = angle;
		if (!Number.isNaN(angle)) {
			while (unwrapped - reference > half) unwrapped -= REVOLVE_ANGLE_PERIOD;
			while (reference - unwrapped > half) unwrapped += REVOLVE_ANGLE_PERIOD;
			low = Math.min(low, unwrapped);
			high = Math.max(high, unwrapped);
		}
		angles[corner] = unwrapped;
	}
	// A seam triangle always reaches the closing edge from below, so the chart
	// keeps one unwrapped domain whether the corner order lands on 0 or on 2π.
	const stepValues = vertices
		.map((vertex) => revolve.vertexStep[vertex]!)
		.filter((step) => step >= 0);
	const crossesSeam = stepValues.includes(0) && stepValues.includes(revolve.angularSteps - 1);
	if (crossesSeam && !(high > 1e-12)) {
		for (const [corner, angle] of angles.entries())
			if (!Number.isNaN(angle)) angles[corner] = angle + REVOLVE_ANGLE_PERIOD;
		low += REVOLVE_ANGLE_PERIOD;
		high += REVOLVE_ANGLE_PERIOD;
	}
	// A pole has no azimuth. Give it the interior mean of the ring corners so
	// the chart triangle keeps a positive area and a locate target, and report
	// the degeneracy separately.
	for (const [corner, angle] of angles.entries()) {
		if (Number.isNaN(angle)) angles[corner] = (low + high) * 0.5;
		intrinsic[corner] = [intrinsic[corner]![0], angles[corner]!];
	}
	const chart = intrinsic as unknown as [Chart2, Chart2, Chart2];
	if (degenerateChartTriangle(chart)) {
		return {
			kind: 'refused',
			code: 'degenerate',
			message: `Triangle ${triangle} is degenerate on the meridian-angle chart.`,
		};
	}
	const poleStart = revolve.meridianRadius[meridian]! <= REVOLVE_POLE_RADIUS_EPSILON;
	const poleEnd = revolve.meridianRadius[end]! <= REVOLVE_POLE_RADIUS_EPSILON;
	// The closing seam is an edge of the authored meridian, not the number 0:
	// a triangle is a seam triangle when its ring corners sit on step 0 and the
	// last step, whatever the authored seam angle is. Corner order cannot flip it.
	return {
		triangle,
		role: {
			kind: 'meridian',
			meridian,
			segmentKey: segmentKeys[meridian]!,
			pole: poleStart ? 'start' : poleEnd ? 'end' : null,
		},
		roleKey: `meridian:${segmentKeys[meridian]!}`,
		chart: 'meridian-angle',
		vertices,
		intrinsic: chart,
		atPole: atPole as unknown as [boolean, boolean, boolean],
		meridianInterval: [0, length],
		angleInterval: [low, high],
		seamCrossing: crossesSeam,
	};
}

function point(mesh: FormMesh, vertex: number): Vec3 {
	return [
		mesh.positions[vertex * 3]!,
		mesh.positions[vertex * 3 + 1]!,
		mesh.positions[vertex * 3 + 2]!,
	];
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lengthOf = (a: Vec3): number => Math.sqrt(dot(a, a));

/** The authored turning axis as a unit definition-frame vector. */
export function revolveTurningAxis(axis: 'x' | 'y' | 'z'): Vec3 {
	return axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
}

const normalize = (a: Vec3): Vec3 => {
	const length = lengthOf(a);
	return length > 0 ? [a[0] / length, a[1] / length, a[2] / length] : [0, 0, 0];
};

const radialOf = (point: Vec3, axis: Vec3): Vec3 => {
	const height = dot(point, axis);
	return [point[0] - axis[0] * height, point[1] - axis[1] * height, point[2] - axis[2] * height];
};

/**
 * The exact tangent frame of a pole fan triangle at one barycentric point.
 *
 * A fan triangle has one pole corner and two ring corners at the same meridian
 * s and at angles `θA`, `θB`. The surface there is a collapsed quad: `s` is
 * linear in the weights, `θ` is the azimuth of the blended ring corners, and the
 * point sits at the interpolated radius. Differentiating that map gives the
 * local radius as `|∂P/∂θ|` and the meridian derivative as `∂P/∂s`, instead of
 * the affine triangle's ring chord.
 */
function fanFrame(
	mesh: FormMesh,
	chart: RevolveTriangleChart,
	weights: readonly [number, number, number],
	p: readonly [Vec3, Vec3, Vec3],
): { intrinsic: Chart2; dPda: Vec3; dPdb: Vec3 } {
	const pole = chart.atPole.indexOf(true);
	const a = pole === 0 ? 1 : 0;
	const b = pole === 2 ? 1 : 2;
	const axis = revolveTurningAxis(mesh.revolve!.axis);
	const sPole = chart.intrinsic[pole]![0];
	const sA = chart.intrinsic[a]![0];
	const angleA = chart.intrinsic[a]![1];
	const angleB = chart.intrinsic[b]![1];
	const wP = weights[pole]!;
	const w = 1 - wP;
	const atPole = w <= 1e-12;
	const u = atPole ? 0 : weights[b]! / w;
	const delta = angleB - angleA;
	const angle = atPole ? (angleA + angleB) * 0.5 : angleA + delta * u;
	const s = wP * sPole + w * sA;
	const radialA = normalize(radialOf(p[a]!, axis));
	const radialB = normalize(radialOf(p[b]!, axis));
	// The blended ring point is the exact azimuth: no trigonometric round trip.
	const mixed: Vec3 = [
		radialA[0] * weights[a]! + radialB[0] * weights[b]!,
		radialA[1] * weights[a]! + radialB[1]! * weights[b]!,
		radialA[2] * weights[a]! + radialB[2]! * weights[b]!,
	];
	const mixedLength = lengthOf(mixed);
	const radial: Vec3 =
		mixedLength > 1e-12
			? [mixed[0] / mixedLength, mixed[1] / mixedLength, mixed[2] / mixedLength]
			: radialA;
	let tangential = normalize(cross(axis, radial));
	// Point the angular tangent toward increasing θ, from corner a to corner b.
	if (dot(tangential, sub(radialB, radialA)) < 0) {
		tangential = [-tangential[0], -tangential[1], -tangential[2]];
	}
	const ringRadius = mesh.revolve!.vertexRadius[chart.vertices[a]!]!;
	const radius = w * ringRadius;
	const segment = sPole - sA;
	const dh = (dot(p[pole]!, axis) - dot(p[a]!, axis)) / segment;
	const dr = (0 - ringRadius) / segment;
	return {
		intrinsic: [s, angle],
		dPda: [
			axis[0] * dh + radial[0] * dr,
			axis[1] * dh + radial[1] * dr,
			axis[2] * dh + radial[2] * dr,
		],
		dPdb: [tangential[0] * radius, tangential[1] * radius, tangential[2] * radius],
	};
}

/** Read one revolved hit: triangle plus barycentric weights of `(a, b, c)`. */
export function revolveSurfacePoint(
	mesh: FormMesh,
	triangle: number,
	barycentric: readonly [number, number, number],
): RevolveSurfacePoint | RevolveChartRefusal {
	if (!validBarycentric(barycentric)) {
		return {
			kind: 'refused',
			code: 'bad-barycentric',
			message: `Barycentric ${barycentric.join(',')} leaves triangle ${triangle}.`,
		};
	}
	const chart = revolveTriangleChart(mesh, triangle);
	if ('kind' in chart) return chart;
	const revolve = mesh.revolve!;
	const [wa, wb, wc] = barycentric;
	const p = chart.vertices.map((vertex) => point(mesh, vertex)) as unknown as [Vec3, Vec3, Vec3];
	const c = chart.intrinsic;
	const position: Vec3 = [
		wa * p[0][0] + wb * p[1][0] + wc * p[2][0],
		wa * p[0][1] + wb * p[1][1] + wc * p[2][1],
		wa * p[0][2] + wb * p[1][2] + wc * p[2][2],
	];
	const n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
	const nLength = lengthOf(n);
	if (!(nLength > 0)) {
		return { kind: 'refused', code: 'degenerate', message: `Triangle ${triangle} is degenerate.` };
	}
	const normal: Vec3 = [n[0] / nLength, n[1] / nLength, n[2] / nLength];
	const radius = chart.vertices.reduce(
		(total, vertex, corner) => total + barycentric[corner]! * revolve.vertexRadius[vertex]!,
		0,
	);
	// A fan triangle is a collapsed quad: its exact map gives the authored angle
	// and the local radius. An ordinary ring triangle keeps the affine chart.
	const pole = radius <= REVOLVE_POLE_RADIUS_EPSILON;
	let intrinsic: Chart2;
	let dPda: Vec3;
	let dPdb: Vec3;
	if (chart.atPole.some(Boolean)) {
		const fan = fanFrame(mesh, chart, barycentric, p);
		intrinsic = fan.intrinsic;
		dPda = fan.dPda;
		dPdb = pole ? [0, 0, 0] : fan.dPdb;
	} else {
		const jacobian = chartJacobian(p, c);
		if (jacobian === null) {
			return {
				kind: 'refused',
				code: 'degenerate',
				message: `Triangle ${triangle} is degenerate.`,
			};
		}
		intrinsic = [
			wa * c[0][0] + wb * c[1][0] + wc * c[2][0],
			wa * c[0][1] + wb * c[1][1] + wc * c[2][1],
		];
		dPda = jacobian.dPda;
		dPdb = pole ? [0, 0, 0] : jacobian.dPdb;
	}
	const dPdaLength = lengthOf(dPda);
	const dPdbLength = lengthOf(dPdb);
	const metric: readonly [readonly [number, number], readonly [number, number]] = [
		[dPdaLength * dPdaLength, dot(dPda, dPdb)],
		[dot(dPda, dPdb), dPdbLength * dPdbLength],
	];
	const parity = dot(cross(dPda, dPdb), normal) >= 0 ? 1 : -1;
	return {
		role: chart.role,
		roleKey: chart.roleKey,
		chart: 'meridian-angle',
		intrinsic,
		position,
		normal,
		dPda,
		dPdb,
		metric,
		metresPerRadian: dPdbLength,
		radius,
		pole,
		azimuthal: pole ? 'degenerate' : 'defined',
		parity,
		hints: {
			turningAxis: revolveTurningAxis(revolve.axis),
			meridian: {
				key: chart.role.segmentKey,
				index: chart.role.meridian,
				interval: chart.meridianInterval,
			},
			anglePeriod: REVOLVE_ANGLE_PERIOD,
			defined: pole ? ['turning', 'meridian'] : ['turning', 'meridian', 'angle'],
		},
	};
}

/**
 * Normalize a periodic angle into a triangle's unwrapped interval. A query at
 * `θ + 2πk` lands on the same physical ray, and the closing edge's `2π` copy is
 * reachable from an authored `0`.
 */
function intoInterval(angle: number, interval: readonly [number, number]): number {
	const period = REVOLVE_ANGLE_PERIOD;
	const base = wrapRevolveAngle(angle);
	let candidate = base;
	if (candidate < interval[0] - 1e-12) candidate += period;
	if (candidate > interval[1] + 1e-12) candidate -= period;
	return candidate;
}

/**
 * Locate `(s, θ)` on one role of an evaluated revolved mesh. The angular
 * coordinate is periodic, so a point authored at `θ` also answers at `θ + 2πk`.
 * A point exactly on a pole carries no azimuth and refuses.
 */
export function locateRevolvePoint(
	mesh: FormMesh,
	roleKey: string,
	intrinsic: Chart2,
	tolerance = 1e-9,
): { triangle: number; barycentric: [number, number, number] } | null {
	let best: { triangle: number; barycentric: [number, number, number]; slack: number } | null =
		null;
	for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
		const chart = revolveTriangleChart(mesh, triangle);
		if ('kind' in chart || chart.roleKey !== roleKey) continue;
		const angle = intoInterval(intrinsic[1], chart.angleInterval);
		let weights: [number, number, number] | null;
		if (chart.atPole.some(Boolean)) {
			// Invert the collapsed quad: s fixes wP, and θ fixes the ring split.
			const pole = chart.atPole.indexOf(true);
			const a = pole === 0 ? 1 : 0;
			const b = pole === 2 ? 1 : 2;
			const sPole = chart.intrinsic[pole]![0];
			const sRing = chart.intrinsic[a]![0];
			const wP = (intrinsic[0] - sRing) / (sPole - sRing);
			// Exactly at the pole there is no azimuth, so there is nothing to locate.
			if (wP >= 1 - 1e-12) continue;
			const delta = chart.intrinsic[b]![1] - chart.intrinsic[a]![1];
			const u = delta === 0 ? 0 : (angle - chart.intrinsic[a]![1]) / delta;
			const ring = 1 - wP;
			const candidate: [number, number, number] = [0, 0, 0];
			candidate[pole] = wP;
			candidate[a] = ring * (1 - u);
			candidate[b] = ring * u;
			weights = candidate;
		} else {
			weights = chartBarycentric(
				[intrinsic[0], angle],
				chart.intrinsic[0],
				chart.intrinsic[1],
				chart.intrinsic[2],
			);
		}
		if (weights === null) continue;
		const slack = Math.min(...weights);
		if (slack < -tolerance) continue;
		if (best === null || slack > best.slack) best = { triangle, barycentric: weights, slack };
	}
	return best === null ? null : { triangle: best.triangle, barycentric: best.barycentric };
}

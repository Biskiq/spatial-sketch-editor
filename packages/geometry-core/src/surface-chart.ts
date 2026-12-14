/**
 * S1 · the intrinsic surface chart of one evaluated extrusion.
 *
 * A hit on an evaluated `FormMesh` is a triangle and barycentric weights
 * `(a, b, c)` in the triangle's index order. This reader returns the authored
 * role it lies on and intrinsic metric coordinates that survive an accepted
 * revision of the same source:
 *
 * - **caps** (`region` 0 base, 1 top) read the authored profile plane `(u, v)`
 *   by the inverse authored scale;
 * - **sides** (`region` 2 + run) read `(s, h)`: the source parameter on the
 *   keyed outline segment, from `segmentParams` through each vertex's emitted
 *   `vertexPoint`, and the authored height `h` above the extrusion base.
 *
 * Keys are read from kernel provenance only. A position is never rounded into
 * a key; a vertex whose provenance does not match its triangle's edge refuses.
 *
 * S2 extends the same reader to a full-turn revolve: a turned role reads
 * `(s, θ)` from `revolve-chart.ts` — keyed meridian arclength and the periodic
 * authored angle. Callers see one chart entry point and one answer shape.
 */
import { chartBarycentric, chartJacobian, type Chart2 } from './chart-geometry';
import { degenerateChartTriangle, validBarycentric } from './chart-validity';
import type { FormMesh } from './extrude';
import {
	locateRevolvePoint,
	revolveSurfacePoint,
	revolveTriangleChart,
	type RevolvePoleEnd,
} from './revolve-chart';

export { chartJacobian } from './chart-geometry';

export const FORM_SURFACE_CHART_VERSION = 'geometry-core/form-chart/1';

export type Vec3 = readonly [number, number, number];

/** The authored frame the chart inverts: the same values the mesh was extruded with. */
export type FormChartFrame = {
	readonly plane: 'plan' | 'elevation';
	readonly extent: number;
	readonly scale: readonly [number, number, number];
};

export type FormSurfaceRole =
	| { readonly kind: 'cap'; readonly cap: 'base' | 'top' }
	| {
			readonly kind: 'side';
			readonly loop: number;
			readonly loopKind: 'outer' | 'hole';
			readonly loopKey: number;
			readonly segmentKey: number;
			readonly run: number;
	  }
	| {
			readonly kind: 'meridian';
			readonly meridian: number;
			readonly segmentKey: number;
			readonly pole: RevolvePoleEnd;
	  };

export type FormTriangleChart = {
	readonly triangle: number;
	readonly role: FormSurfaceRole;
	/**
	 * Stable across revisions: `cap:base`, `cap:top`, `side:<loopKey>:<segmentKey>`
	 * or `meridian:<segmentKey>`.
	 */
	readonly roleKey: string;
	readonly chart: 'profile-plane' | 'segment-height' | 'meridian-angle';
	/** Ordered vertex ids `(a, b, c)` exactly as the index buffer lists them. */
	readonly vertices: readonly [number, number, number];
	/** Intrinsic coordinates of `(a, b, c)`. */
	readonly intrinsic: readonly [Chart2, Chart2, Chart2];
	/** The keyed segment's parameter interval on this evaluated edge (sides only). */
	readonly segmentInterval?: readonly [number, number];
	/** A turned role's segment-local meridian interval in authored units. */
	readonly meridianInterval?: readonly [number, number];
	/** A turned role's unwrapped angular interval; it reaches `2π` at the seam. */
	readonly angleInterval?: readonly [number, number];
	readonly seamCrossing?: boolean;
	/** Per corner: the corner is a pole, where `θ` has no direction. */
	readonly atPole?: readonly [boolean, boolean, boolean];
};

export type FormSurfacePoint = {
	readonly role: FormSurfaceRole;
	readonly roleKey: string;
	readonly chart: FormTriangleChart['chart'];
	readonly intrinsic: Chart2;
	/** Local evaluated metres. */
	readonly position: Vec3;
	/** Outward unit geometric normal of the triangle (the mesh is closed and outward). */
	readonly normal: Vec3;
	/** ∂P/∂a and ∂P/∂b in local metres per intrinsic unit. */
	readonly dPda: Vec3;
	readonly dPdb: Vec3;
	/** Sign of `(∂P/∂a × ∂P/∂b) · normal`; discrete, never interpolated. */
	readonly parity: 1 | -1;
	readonly hints: FormConstructionHints;
	/** First fundamental form in metres; present for a turned role. */
	readonly metric?: readonly [readonly [number, number], readonly [number, number]];
	/** Metres per radian for a turned role; equals the local radius. */
	readonly metresPerRadian?: number;
	/** Interpolated evaluated radius in metres for a turned role. */
	readonly radius?: number;
	/** The point sits on the turning axis; its azimuth has no direction. */
	readonly pole?: boolean;
};

/** Which construction directions are defined at the point. */
export type FormConstructionHints = {
	readonly extrusionAxis?: Vec3;
	readonly segment?: { readonly key: number; readonly interval: readonly [number, number] };
	/** Unit authored turning axis of a revolved role. */
	readonly turningAxis?: Vec3;
	/** Keyed meridian segment of a revolved role. */
	readonly meridian?: {
		readonly key: number;
		readonly index: number;
		readonly interval: readonly [number, number];
	};
	/** `θ` period in radians for a revolved role. */
	readonly anglePeriod?: number;
	/** `degenerate` exactly where the point sits on the turning axis. */
	readonly azimuthal?: 'defined' | 'degenerate';
	readonly defined: readonly (
		| 'extrusion'
		| 'segment'
		| 'profile-plane'
		| 'turning'
		| 'meridian'
		| 'angle'
	)[];
};

export type FormChartRefusal = {
	readonly kind: 'refused';
	readonly code:
		| 'revolved'
		| 'missing-provenance'
		| 'out-of-range'
		| 'degenerate'
		| 'bad-barycentric';
	readonly message: string;
};

function turnedChart(
	mesh: FormMesh,
	triangle: number,
): FormTriangleChart | FormChartRefusal {
	const chart = revolveTriangleChart(mesh, triangle);
	if ('kind' in chart) {
		return {
			kind: 'refused',
			code: chart.code === 'not-revolved' ? 'missing-provenance' : chart.code,
			message: chart.message,
		};
	}
	return {
		triangle: chart.triangle,
		role: chart.role,
		roleKey: chart.roleKey,
		chart: chart.chart,
		vertices: chart.vertices,
		intrinsic: chart.intrinsic,
		meridianInterval: chart.meridianInterval,
		angleInterval: chart.angleInterval,
		seamCrossing: chart.seamCrossing,
		atPole: chart.atPole,
	};
}

/** Profile-plane scales and the extrusion axis scale for a frame. */
export function frameScales(frame: FormChartFrame): {
	readonly u: number;
	readonly v: number;
	readonly axis: number;
	readonly axisIndex: 1 | 2;
	readonly vIndex: 1 | 2;
} {
	const [sx, sy, sz] = frame.scale;
	return frame.plane === 'plan'
		? { u: sx, v: sz, axis: sy, axisIndex: 1, vIndex: 2 }
		: { u: sx, v: sy, axis: sz, axisIndex: 2, vIndex: 1 };
}

/** The keyed run and its combined edge endpoints for a side region. */
export function sideRun(
	mesh: FormMesh,
	run: number,
): { loop: number; start: number; end: number } | null {
	let cursor = 0;
	for (const [loop, meshLoop] of mesh.loops.entries()) {
		if (run < cursor + meshLoop.pointCount) {
			const segment = run - cursor;
			return {
				loop,
				start: meshLoop.pointStart + segment,
				end: meshLoop.pointStart + ((segment + 1) % meshLoop.pointCount),
			};
		}
		cursor += meshLoop.pointCount;
	}
	return null;
}

function point(mesh: FormMesh, vertex: number): Vec3 {
	return [
		mesh.positions[vertex * 3]!,
		mesh.positions[vertex * 3 + 1]!,
		mesh.positions[vertex * 3 + 2]!,
	];
}

/** The chart of one evaluated triangle, or a refusal. */
export function formTriangleChart(
	mesh: FormMesh,
	frame: FormChartFrame,
	triangle: number,
): FormTriangleChart | FormChartRefusal {
	if (mesh.revolve !== undefined) return turnedChart(mesh, triangle);
	if (mesh.vertexPoint === undefined || mesh.segmentParams.length !== mesh.segmentKeys.length * 2) {
		return {
			kind: 'refused',
			code: 'missing-provenance',
			message: 'The mesh carries no vertex provenance or segment parameters.',
		};
	}
	if (!Number.isInteger(triangle) || triangle < 0 || triangle * 3 >= mesh.indices.length) {
		return { kind: 'refused', code: 'out-of-range', message: `No triangle ${triangle}.` };
	}
	const vertices = [
		mesh.indices[triangle * 3]!,
		mesh.indices[triangle * 3 + 1]!,
		mesh.indices[triangle * 3 + 2]!,
	] as const;
	const region = mesh.regions[triangle]!;
	const scales = frameScales(frame);
	if (region === 0 || region === 1) {
		const intrinsic = vertices.map((vertex): Chart2 => {
			const p = point(mesh, vertex);
			return [p[0] / scales.u, p[scales.vIndex] / scales.v];
		}) as unknown as [Chart2, Chart2, Chart2];
		return {
			triangle,
			role: { kind: 'cap', cap: region === 0 ? 'base' : 'top' },
			roleKey: region === 0 ? 'cap:base' : 'cap:top',
			chart: 'profile-plane',
			vertices,
			intrinsic,
		};
	}
	const located = sideRun(mesh, region - 2);
	if (located === null) {
		return { kind: 'refused', code: 'out-of-range', message: `No side run ${region - 2}.` };
	}
	const loop = mesh.loops[located.loop]!;
	const key = mesh.segmentKeys[located.start]!;
	const s0 = mesh.segmentParams[located.start * 2]!;
	const s1 = mesh.segmentParams[located.start * 2 + 1]!;
	const intrinsic: Chart2[] = [];
	for (const vertex of vertices) {
		const source = mesh.vertexPoint[vertex];
		// A closing edge whose ends share a point cannot happen (three points at
		// least); the start test wins only for the start vertex id itself.
		const s = source === located.start ? s0 : source === located.end ? s1 : null;
		if (s === null) {
			return {
				kind: 'refused',
				code: 'missing-provenance',
				message: `Vertex ${vertex} was not emitted from side run ${region - 2}'s edge.`,
			};
		}
		intrinsic.push([s, point(mesh, vertex)[scales.axisIndex] / scales.axis]);
	}
	return {
		triangle,
		role: {
			kind: 'side',
			loop: located.loop,
			loopKind: loop.kind,
			loopKey: loop.key,
			segmentKey: key,
			run: region - 2,
		},
		roleKey: `side:${loop.key}:${key}`,
		chart: 'segment-height',
		vertices,
		intrinsic: intrinsic as unknown as [Chart2, Chart2, Chart2],
		segmentInterval: [s0, s1],
	};
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]] as Vec3;
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Read one built hit: triangle plus barycentric weights of `(a, b, c)`. */
export function formSurfacePoint(
	mesh: FormMesh,
	frame: FormChartFrame,
	triangle: number,
	barycentric: readonly [number, number, number],
): FormSurfacePoint | FormChartRefusal {
	if (!validBarycentric(barycentric)) {
		return {
			kind: 'refused',
			code: 'bad-barycentric',
			message: `Barycentric ${barycentric.join(',')} leaves triangle ${triangle}.`,
		};
	}
	if (mesh.revolve !== undefined) {
		const turned = revolveSurfacePoint(mesh, triangle, barycentric);
		if ('kind' in turned) {
			return {
				kind: 'refused',
				code: turned.code === 'not-revolved' ? 'missing-provenance' : turned.code,
				message: turned.message,
			};
		}
		return {
			role: turned.role,
			roleKey: turned.roleKey,
			chart: turned.chart,
			intrinsic: turned.intrinsic,
			position: turned.position,
			normal: turned.normal,
			dPda: turned.dPda,
			dPdb: turned.dPdb,
			parity: turned.parity,
			hints: turned.hints,
			metric: turned.metric,
			metresPerRadian: turned.metresPerRadian,
			radius: turned.radius,
			pole: turned.pole,
		};
	}
	const chart = formTriangleChart(mesh, frame, triangle);
	if ('kind' in chart) return chart;
	const [wa, wb, wc] = barycentric;
	const p = chart.vertices.map((vertex) => point(mesh, vertex)) as unknown as [Vec3, Vec3, Vec3];
	const c = chart.intrinsic;
	const position: Vec3 = [
		wa * p[0][0] + wb * p[1][0] + wc * p[2][0],
		wa * p[0][1] + wb * p[1][1] + wc * p[2][1],
		wa * p[0][2] + wb * p[1][2] + wc * p[2][2],
	];
	const n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
	const length = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
	const jacobian = chartJacobian(p, c);
	if (!(length > 0) || jacobian === null) {
		return { kind: 'refused', code: 'degenerate', message: `Triangle ${triangle} is degenerate.` };
	}
	const normal: Vec3 = [n[0] / length, n[1] / length, n[2] / length];
	const axis: Vec3 = frame.plane === 'plan' ? [0, 1, 0] : [0, 0, 1];
	const parity = dot(cross(jacobian.dPda, jacobian.dPdb), normal) >= 0 ? 1 : -1;
	return {
		role: chart.role,
		roleKey: chart.roleKey,
		chart: chart.chart,
		intrinsic: [
			wa * c[0][0] + wb * c[1][0] + wc * c[2][0],
			wa * c[0][1] + wb * c[1][1] + wc * c[2][1],
		],
		position,
		normal,
		dPda: jacobian.dPda,
		dPdb: jacobian.dPdb,
		parity,
		hints:
			chart.role.kind === 'side'
				? {
						extrusionAxis: axis,
						segment: { key: chart.role.segmentKey, interval: chart.segmentInterval! },
						defined: ['extrusion', 'segment'],
				  }
				: { extrusionAxis: axis, defined: ['extrusion', 'profile-plane'] },
	};
}

/**
 * Locate intrinsic coordinates on one role of an evaluated mesh: the triangle
 * and barycentric weights whose chart contains the point, within `tolerance`
 * in barycentric units. Null when the role does not cover it.
 */
export function locateFormPoint(
	mesh: FormMesh,
	frame: FormChartFrame,
	roleKey: string,
	intrinsic: Chart2,
	tolerance = 1e-9,
): { triangle: number; barycentric: [number, number, number] } | null {
	let best: { triangle: number; barycentric: [number, number, number]; slack: number } | null =
		null;
	if (mesh.revolve !== undefined) return locateRevolvePoint(mesh, roleKey, intrinsic, tolerance);
	for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
		const chart = formTriangleChart(mesh, frame, triangle);
		if ('kind' in chart || chart.roleKey !== roleKey) continue;
		if (degenerateChartTriangle(chart.intrinsic)) continue;
		const weights = chartBarycentric(intrinsic, ...chart.intrinsic);
		if (weights === null) continue;
		const slack = Math.min(...weights);
		if (slack < -tolerance) continue;
		if (best === null || slack > best.slack) best = { triangle, barycentric: weights, slack };
	}
	return best === null ? null : { triangle: best.triangle, barycentric: best.barycentric };
}

import { describe, expect, it } from 'vitest';
import {
	REVOLVE_ANGLE_PERIOD,
	REVOLVE_ANGULAR_STEPS,
	evaluateProfile,
	locateRevolvePoint,
	meridianSegmentLength,
	revolveProfile,
	revolveSurfacePoint,
	revolveSurfaceTransition,
	revolveTriangleChart,
	type FormMesh,
	type ProfileAnchor,
	type RevolveSurfacePoint,
	type RevolveTriangleChart,
} from '../src';

/* ------------------------------------------------------------------------- *
 * Fixtures and readers
 * ------------------------------------------------------------------------- */

/** Open cylinder socle: axis pole, one vertical rule, axis pole. */
const CYLINDER: readonly ProfileAnchor[] = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 0.5, v: 0, smooth: false },
	{ key: 3, u: 0.5, v: 1, smooth: false },
	{ key: 4, u: 0, v: 1, smooth: false },
];

/** The same keys with the rule extended: a coverage change, not a shape change. */
const CYLINDER_EXTENDED: readonly ProfileAnchor[] = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 0.5, v: 0, smooth: false },
	{ key: 3, u: 0.5, v: 1.2, smooth: false },
	{ key: 4, u: 0, v: 1.2, smooth: false },
];

/**
 * The cylinder with a fresh key inserted halfway up the rule. The insert bulges
 * the radius slightly because the kernel refuses three collinear anchors, so
 * segment 2 survives with its own shortened authored interval and key 9 is new.
 */
const CYLINDER_SPLIT: readonly ProfileAnchor[] = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 0.5, v: 0, smooth: false },
	{ key: 9, u: 0.54, v: 0.5, smooth: false },
	{ key: 3, u: 0.5, v: 1, smooth: false },
	{ key: 4, u: 0, v: 1, smooth: false },
];

/** Harvested turned ornament: two axis poles and four off-axis segments. */
const TURNED_ORNAMENT: readonly ProfileAnchor[] = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 0.3, v: 0, smooth: false },
	{ key: 3, u: 0.39, v: 0.22, smooth: false },
	{ key: 4, u: 0.24, v: 0.43, smooth: false },
	{ key: 5, u: 0.36, v: 0.78, smooth: false },
	{ key: 6, u: 0.25, v: 1.03, smooth: false },
	{ key: 7, u: 0, v: 1.24, smooth: false },
];

/** One angular sample step, in radians. */
const STEP_ANGLE = REVOLVE_ANGLE_PERIOD / REVOLVE_ANGULAR_STEPS;
/**
 * The affine chart's `|∂P/∂θ|` over one angular step is the chord between two
 * evaluated ring vertices divided by their angle: it converges to the radius
 * but is short by exactly this factor at 64 steps.
 */
const CHORD_FACTOR = (2 * Math.sin(STEP_ANGLE / 2)) / STEP_ANGLE;

function turned(
	anchors: readonly ProfileAnchor[],
	options: {
		readonly axis?: 'x' | 'y' | 'z';
		readonly seam?: number;
		readonly scale?: readonly [number, number, number];
	} = {},
): FormMesh {
	return revolveProfile({
		profile: evaluateProfile(anchors),
		axis: options.axis ?? 'y',
		seam: options.seam ?? 0,
		scale: options.scale ?? [1, 1, 1],
	});
}

function triangleCount(mesh: FormMesh): number {
	return mesh.indices.length / 3;
}

function chartOf(mesh: FormMesh, triangle: number): RevolveTriangleChart {
	const chart = revolveTriangleChart(mesh, triangle);
	if ('kind' in chart) {
		throw new Error(`Triangle ${triangle} refused: ${chart.code} — ${chart.message}`);
	}
	return chart;
}

function pointOf(
	mesh: FormMesh,
	triangle: number,
	weights: readonly [number, number, number],
): RevolveSurfacePoint {
	const point = revolveSurfacePoint(mesh, triangle, weights);
	if ('kind' in point) {
		throw new Error(`Triangle ${triangle} refused at point: ${point.code} — ${point.message}`);
	}
	return point;
}

/** Every charted triangle of `mesh`, in index order. */
function allCharts(mesh: FormMesh): RevolveTriangleChart[] {
	const charts: RevolveTriangleChart[] = [];
	for (let triangle = 0; triangle < triangleCount(mesh); triangle += 1) {
		charts.push(chartOf(mesh, triangle));
	}
	return charts;
}

/** A meridian segment is drawn when at least one of its ends is off the axis. */
function drawnSegments(anchors: readonly ProfileAnchor[]): number[] {
	const segments: number[] = [];
	for (let index = 0; index < anchors.length; index += 1) {
		const next = (index + 1) % anchors.length;
		const startOnAxis = Math.abs(anchors[index]!.u) <= 1e-9;
		const endOnAxis = Math.abs(anchors[next]!.u) <= 1e-9;
		if (startOnAxis && endOnAxis) continue;
		segments.push(index);
	}
	return segments;
}

/** Independent closed-meridian perimeter in authored units. */
function authoredPerimeter(anchors: readonly ProfileAnchor[]): number {
	let total = 0;
	for (let index = 0; index < anchors.length; index += 1) {
		const a = anchors[index]!;
		const b = anchors[(index + 1) % anchors.length]!;
		total += Math.hypot(b.u - a.u, b.v - a.v);
	}
	return total;
}

const MOD = (value: number): number => {
	const wrapped = value - Math.floor(value / REVOLVE_ANGLE_PERIOD) * REVOLVE_ANGLE_PERIOD;
	return wrapped >= REVOLVE_ANGLE_PERIOD ? 0 : wrapped;
};

/**
 * Per role: the authored angle of every non-pole angular step, taken modulo the
 * period so the closing edge's `2π` copy and the authored `0` agree.
 */
function anglesByRole(mesh: FormMesh): Map<string, Map<number, number>> {
	const byRole = new Map<string, Map<number, number>>();
	for (const chart of allCharts(mesh)) {
		let steps = byRole.get(chart.roleKey);
		if (steps === undefined) {
			steps = new Map();
			byRole.set(chart.roleKey, steps);
		}
		for (let corner = 0; corner < 3; corner += 1) {
			if (chart.atPole[corner]!) continue;
			const vertex = chart.vertices[corner];
			const step = mesh.revolve!.vertexStep[vertex]!;
			const angle = MOD(chart.intrinsic[corner]![1]);
			const seen = steps.get(step);
			if (seen === undefined) steps.set(step, angle);
			else expect(angle).toBeCloseTo(seen, 12);
		}
	}
	return byRole;
}

/**
 * The corner value of one role at one angular step on the segment's **start**
 * meridian (`s = 0`), read with a one-hot barycentric so no interpolation
 * bleeds in.
 */
function cornerAtStep(
	mesh: FormMesh,
	roleKey: string,
	step: number,
): { triangle: number; point: RevolveSurfacePoint } {
	for (let triangle = 0; triangle < triangleCount(mesh); triangle += 1) {
		const chart = chartOf(mesh, triangle);
		if (chart.roleKey !== roleKey) continue;
		const corner = [0, 1, 2].find((index) => {
			const vertex = chart.vertices[index]!;
			return chart.atPole[index] === false && mesh.revolve!.vertexStep[vertex] === step;
		});
		if (corner === undefined) continue;
		// A quad's first corner sits on the segment's start meridian.
		if (chart.intrinsic[corner]![0] !== 0) continue;
		const weights: [number, number, number] = [0, 0, 0];
		weights[corner] = 1;
		return { triangle, point: pointOf(mesh, triangle, weights) };
	}
	throw new Error(`No corner of ${roleKey} at step ${step} on its start meridian.`);
}

/*
 * Segment index → role key for the fixtures above. `segmentKeys[i]` is the edge
 * key leaving meridian point `i`, so `meridian:<key>` names the segment that
 * *starts* at that point.
 *
 * CYLINDER:  index 0 = (0,0)→(0.5,0) fan, key 1
 *            index 1 = (0.5,0)→(0.5,1) quad, key 2
 *            index 2 = (0.5,1)→(0,1) fan, key 3
 *            index 3 = (0,1)→(0,0) on-axis, omitted
 * The quad therefore charts as `meridian:2`, not `meridian:1`.
 */

/* ------------------------------------------------------------------------- *
 * 1 · Every triangle charts under its keyed meridian segment
 * ------------------------------------------------------------------------- */

describe('revolve chart · role identity', () => {
	it('charts every triangle of an ornament and names only drawn segment keys', () => {
		const mesh = turned(TURNED_ORNAMENT);
		const charts = allCharts(mesh);
		expect(charts.length).toBe(triangleCount(mesh));

		const drawn = drawnSegments(TURNED_ORNAMENT);
		expect(drawn).toEqual([0, 1, 2, 3, 4, 5]);

		const geometryKeys = new Set<number>();
		for (const chart of charts) {
			expect(chart.chart).toBe('meridian-angle');
			expect(chart.role.kind).toBe('meridian');
			expect(chart.roleKey).toBe(`meridian:${mesh.segmentKeys[chart.role.meridian]!}`);
			geometryKeys.add(chart.role.segmentKey);
		}
		expect([...geometryKeys].sort((a, b) => a - b)).toEqual(
			drawn.map((segment) => TURNED_ORNAMENT[segment]!.key),
		);
		expect([...new Set(charts.map((chart) => chart.roleKey))].sort()).toEqual([
			'meridian:1',
			'meridian:2',
			'meridian:3',
			'meridian:4',
			'meridian:5',
			'meridian:6',
		]);
	});

	it('never takes a role key from a triangle index, region or position', () => {
		const mesh = turned(CYLINDER);
		for (let triangle = 0; triangle < triangleCount(mesh); triangle += 1) {
			const chart = chartOf(mesh, triangle);
			const region = mesh.regions[triangle]!;
			expect(region).toBe(2 + chart.role.meridian);
			expect(chart.role.segmentKey).toBe(mesh.segmentKeys[chart.role.meridian]);
		}
		// A mesh that carries no revolved provenance is not charted at all.
		const stray = { ...mesh, revolve: undefined } as FormMesh;
		const refused = revolveTriangleChart(stray, 0);
		expect('kind' in refused && refused.code).toBe('not-revolved');
	});
});

/* ------------------------------------------------------------------------- *
 * 2 · Segment-local meridian arclength
 * ------------------------------------------------------------------------- */

describe('revolve chart · meridian coordinate', () => {
	it('gives each role exactly its own [0, L] segment interval', () => {
		const mesh = turned(TURNED_ORNAMENT);
		for (const chart of allCharts(mesh)) {
			const interval = chart.meridianInterval;
			expect(interval[0]).toBe(0);
			expect(interval[1]).toBeCloseTo(meridianSegmentLength(mesh, chart.role.meridian), 12);
			const values = [...new Set(chart.intrinsic.map((corner) => corner[0]))].sort(
				(a, b) => a - b,
			);
			expect(values).toEqual([0, interval[1]]);
		}
	});

	it('measures authored arclength that closes the whole meridian', () => {
		const mesh = turned(TURNED_ORNAMENT);
		const count = mesh.revolve!.meridianPointCount;
		expect(mesh.revolve!.meridianArclength.length).toBe(count + 1);

		let sum = 0;
		for (let index = 0; index < count; index += 1) {
			const length = meridianSegmentLength(mesh, index);
			expect(length).toBeGreaterThanOrEqual(0);
			sum += length;
		}
		const perimeter = authoredPerimeter(TURNED_ORNAMENT);
		expect(sum).toBeCloseTo(perimeter, 12);
		expect(mesh.revolve!.meridianArclength[count]).toBeCloseTo(perimeter, 12);

		// The omitted axis segment (anchor 7 → anchor 1) still has a length; it
		// simply has no surface role.
		expect(meridianSegmentLength(mesh, 6)).toBeCloseTo(1.24, 12);
	});

	it('keeps a keyed segment start at zero when a neighbour is inserted', () => {
		const base = turned(CYLINDER);
		const split = turned(CYLINDER_SPLIT);
		// Segment index 1 is the rule in both bodies. Its own interval starts at 0
		// even though a new segment now sits after it, and its length is its own.
		const inserted = Math.hypot(
			CYLINDER_SPLIT[2]!.u - CYLINDER_SPLIT[1]!.u,
			CYLINDER_SPLIT[2]!.v - CYLINDER_SPLIT[1]!.v,
		);
		expect(meridianSegmentLength(base, 1)).toBeCloseTo(1, 12);
		expect(meridianSegmentLength(split, 1)).toBeCloseTo(inserted, 12);
		expect(meridianSegmentLength(split, 2)).toBeCloseTo(inserted, 12);
		for (let triangle = 0; triangle < triangleCount(split); triangle += 1) {
			expect(chartOf(split, triangle).meridianInterval[0]).toBe(0);
		}
	});
});

/* ------------------------------------------------------------------------- *
 * 3 · The angular coordinate is the authored angle from the seam
 * ------------------------------------------------------------------------- */

describe('revolve chart · angular coordinate', () => {
	it('reads the authored step angle for a zero seam', () => {
		const mesh = turned(CYLINDER);
		expect(mesh.revolve!.seam).toBe(0);
		for (const chart of allCharts(mesh)) {
			for (let corner = 0; corner < 3; corner += 1) {
				if (chart.atPole[corner]!) continue;
				const vertex = chart.vertices[corner];
				const step = mesh.revolve!.vertexStep[vertex]!;
				const expected = (REVOLVE_ANGLE_PERIOD * step) / REVOLVE_ANGULAR_STEPS;
				expect(MOD(chart.intrinsic[corner]![1])).toBeCloseTo(MOD(expected), 12);
			}
		}
		const angles = anglesByRole(mesh);
		for (const steps of angles.values()) {
			expect(steps.get(0)).toBeCloseTo(0, 12);
			expect(steps.get(63)).toBeCloseTo((REVOLVE_ANGLE_PERIOD * 63) / 64, 12);
			expect(steps.size).toBe(REVOLVE_ANGULAR_STEPS);
		}
	});

	it('reads the authored seam exactly, wrapped into [0, 2π)', () => {
		const seam = 0.37;
		const mesh = turned(CYLINDER, { seam });
		const expectedStepZero = MOD(seam);
		let sawExactZero = false;
		for (const chart of allCharts(mesh)) {
			for (let corner = 0; corner < 3; corner += 1) {
				if (chart.atPole[corner]!) continue;
				const vertex = chart.vertices[corner];
				const step = mesh.revolve!.vertexStep[vertex]!;
				const expected = MOD(seam + (REVOLVE_ANGLE_PERIOD * step) / REVOLVE_ANGULAR_STEPS);
				expect(MOD(chart.intrinsic[corner]![1])).toBeCloseTo(expected, 12);
				if (step === 0 && chart.seamCrossing === false) {
					// A non-seam-crossing triangle reports the authored seam itself.
					expect(chart.intrinsic[corner]![1]).toBeCloseTo(expectedStepZero, 12);
					sawExactZero = true;
				}
			}
		}
		expect(sawExactZero).toBe(true);
		// Seam 2π is the same authored angle as seam 0.
		const wrapped = turned(CYLINDER, { seam: REVOLVE_ANGLE_PERIOD });
		expect(anglesByRole(wrapped).get('meridian:2')!.get(0)).toBeCloseTo(0, 12);
	});
});

/* ------------------------------------------------------------------------- *
 * 4 · Seam continuity
 * ------------------------------------------------------------------------- */

describe('revolve chart · seam', () => {
	it('unwraps the closing edge into one continuous chart', () => {
		const mesh = turned(CYLINDER);
		const crossing = allCharts(mesh).filter((chart) => chart.seamCrossing);
		expect(crossing.length).toBeGreaterThan(0);
		for (const chart of crossing) {
			expect(chart.angleInterval[1]).toBeCloseTo(REVOLVE_ANGLE_PERIOD, 12);
			const steps = [0, 1, 2].map(
				(corner) => mesh.revolve!.vertexStep[chart.vertices[corner]!]!,
			);
			expect(steps).toContain(REVOLVE_ANGULAR_STEPS - 1);
		}
		// Every non-crossing triangle stops below 2π.
		for (const chart of allCharts(mesh)) {
			if (chart.seamCrossing) continue;
			expect(chart.angleInterval[1]).toBeLessThan(REVOLVE_ANGLE_PERIOD - 1e-12);
		}
	});

	it('answers the same physical point at θ and θ + 2πk', () => {
		const mesh = turned(CYLINDER);
		const role = 'meridian:2';
		const s = 0.5;
		const angle = 1.1;
		const base = locateRevolvePoint(mesh, role, [s, angle]);
		expect(base).not.toBeNull();
		const shifted = locateRevolvePoint(mesh, role, [s, angle + REVOLVE_ANGLE_PERIOD]);
		expect(shifted).not.toBeNull();
		expect(shifted!.triangle).toBe(base!.triangle);
		for (let corner = 0; corner < 3; corner += 1) {
			expect(shifted!.barycentric[corner]).toBeCloseTo(base!.barycentric[corner], 12);
		}
		const a = pointOf(mesh, base!.triangle, base!.barycentric);
		const b = pointOf(mesh, shifted!.triangle, shifted!.barycentric);
		for (let axis = 0; axis < 3; axis += 1) {
			expect(b.position[axis]).toBeCloseTo(a.position[axis], 12);
		}
		expect(MOD(a.intrinsic[1])).toBeCloseTo(MOD(angle), 9);
	});

	it('joins the closing edge to the authored 0 ray within the chord tolerance', () => {
		const mesh = turned(CYLINDER);
		const role = 'meridian:2';
		const s = 0.5;
		const epsilon = 1e-6;
		const closing = locateRevolvePoint(mesh, role, [s, REVOLVE_ANGLE_PERIOD - epsilon]);
		const opening = locateRevolvePoint(mesh, role, [s, epsilon]);
		expect(closing).not.toBeNull();
		expect(opening).not.toBeNull();
		// The closing query lands on the seam-crossing triangle, the opening query
		// on the first triangle: one chart, not two surfaces.
		expect(chartOf(mesh, closing!.triangle).seamCrossing).toBe(true);
		expect(chartOf(mesh, opening!.triangle).seamCrossing).toBe(false);
		const a = pointOf(mesh, closing!.triangle, closing!.barycentric);
		const b = pointOf(mesh, opening!.triangle, opening!.barycentric);
		const distance = Math.hypot(
			a.position[0] - b.position[0],
			a.position[1] - b.position[1],
			a.position[2] - b.position[2],
		);
		// Bounded by the 64-step chord error, not by a second seam surface.
		expect(distance).toBeLessThan(0.5 * (1 - Math.cos(STEP_ANGLE / 2)));
	});

	it('keeps the emitted mesh welded: no duplicate across the closing edge', () => {
		for (const anchors of [CYLINDER, TURNED_ORNAMENT]) {
			const mesh = turned(anchors);
			const groups = new Map<string, number[]>();
			for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += 1) {
				const key = `${mesh.positions[vertex * 3]}:${mesh.positions[vertex * 3 + 1]}:${mesh.positions[vertex * 3 + 2]}`;
				const group = groups.get(key) ?? [];
				group.push(vertex);
				groups.set(key, group);
			}
			// A crease duplicates its ring so normals stay hard. That duplication is
			// the *only* reason two vertices may share a position: same meridian
			// point, same angular step, never the closing edge of another step.
			const revolve = mesh.revolve!;
			let creases = 0;
			for (const group of groups.values()) {
				if (group.length === 1) continue;
				creases += 1;
				const meridian = revolve.vertexMeridian[group[0]!]!;
				const step = revolve.vertexStep[group[0]!]!;
				expect(step).toBeGreaterThanOrEqual(0);
				for (const vertex of group) {
					expect(revolve.vertexMeridian[vertex]).toBe(meridian);
					expect(revolve.vertexStep[vertex]).toBe(step);
				}
			}
			const offAxis = anchors.filter((anchor) => Math.abs(anchor.u) > 1e-9).length;
			expect(creases).toBe(offAxis * REVOLVE_ANGULAR_STEPS);
			// No vertex is shared between the last step and step 0.
			for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += 1) {
				const step = revolve.vertexStep[vertex]!;
				if (step !== 0) continue;
				for (let other = 0; other < mesh.positions.length / 3; other += 1) {
					if (mesh.positions[other * 3] !== mesh.positions[vertex * 3]) continue;
					if (mesh.positions[other * 3 + 1] !== mesh.positions[vertex * 3 + 1]) continue;
					if (mesh.positions[other * 3 + 2] !== mesh.positions[vertex * 3 + 2]) continue;
					expect(revolve.vertexStep[other]).toBe(0);
				}
			}
		}
	});
});

/* ------------------------------------------------------------------------- *
 * 5 · Metric: ds² + r² dθ²
 * ------------------------------------------------------------------------- */

describe('revolve chart · metric', () => {
	it('reports an arc-length meridian and the chord-corrected metres per radian', () => {
		const mesh = turned(CYLINDER);
		const role = 'meridian:2';
		let checked = 0;
		for (let triangle = 0; triangle < triangleCount(mesh); triangle += 1) {
			const chart = chartOf(mesh, triangle);
			if (chart.roleKey !== role) continue;
			const weights: [number, number, number] = [0.2, 0.3, 0.5];
			const point = pointOf(mesh, triangle, weights);
			// An arc-length meridian has unit tangent in metres per authored unit.
			expect(Math.hypot(...point.dPda)).toBeCloseTo(1, 12);
			const metric = point.metric;
			expect(metric[0][1]).toBe(metric[1][0]);
			expect(metric[1][1]).toBe(point.metresPerRadian * point.metresPerRadian);
			expect(metric[0][0]).toBeCloseTo(1, 12);
			// The interpolated radius is exact; the affine chart's turn is the chord.
			expect(point.radius).toBeCloseTo(0.5, 12);
			expect(point.metresPerRadian).toBeCloseTo(0.5 * CHORD_FACTOR, 12);
			expect(metric[0][0] * metric[1][1] - metric[0][1] * metric[1][0]).toBeGreaterThan(0);
			expect(point.azimuthal).toBe('defined');
			expect(point.hints.defined).toContain('angle');
			// The quad starts at meridian point 2, whose edge key is 2.
			expect(point.hints.meridian.key).toBe(mesh.segmentKeys[1]);
			expect(point.hints.meridian.interval).toEqual(chart.meridianInterval);
			expect(point.hints.anglePeriod).toBe(REVOLVE_ANGLE_PERIOD);
			expect(point.hints.turningAxis).toEqual([0, 1, 0]);
			checked += 1;
		}
		expect(checked).toBeGreaterThan(0);
	});

	it('scales the turn with the authored radius and nothing else', () => {
		const mesh = turned(CYLINDER);
		const half = turned(CYLINDER, { scale: [0.5, 1, 0.5] });
		const role = 'meridian:2';
		const corner = cornerAtStep(mesh, role, 0).point;
		const smaller = cornerAtStep(half, role, 0).point;
		expect(corner.radius).toBeCloseTo(0.5, 12);
		expect(smaller.radius).toBeCloseTo(0.25, 12);
		// Uniform radial scale is an exact metric scale; the chord cancels.
		expect(smaller.metresPerRadian / corner.metresPerRadian).toBeCloseTo(0.5, 12);
		expect(smaller.metric[0][0]).toBeCloseTo(corner.metric[0][0], 12);
		// The meridian coordinate is authored, so it never moves.
		expect(smaller.intrinsic[0]).toBe(corner.intrinsic[0]);
		expect(smaller.hints.meridian.interval).toEqual(corner.hints.meridian.interval);
	});
});

/* ------------------------------------------------------------------------- *
 * 6 · A radius change preserves θ and recomputes metres per radian
 * ------------------------------------------------------------------------- */

describe('revolve chart · radius revision', () => {
	it('keeps every authored angle across a uniform radial scale', () => {
		const base = turned(CYLINDER);
		const scaled = turned(CYLINDER, { scale: [1.3, 1, 1.3] });
		const baseAngles = anglesByRole(base);
		const scaledAngles = anglesByRole(scaled);
		expect([...scaledAngles.keys()].sort()).toEqual([...baseAngles.keys()].sort());

		for (const [role, steps] of baseAngles) {
			const other = scaledAngles.get(role)!;
			expect(other.size).toBe(steps.size);
			for (const [step, angle] of steps) {
				expect(other.get(step)!).toBeCloseTo(angle, 12);
			}
		}
		// A uniform radial scale multiplies metres per radian by exactly 1.3.
		for (const step of [0, 16, 32, 48]) {
			const before = cornerAtStep(base, 'meridian:2', step).point;
			const after = cornerAtStep(scaled, 'meridian:2', step).point;
			expect(after.metresPerRadian / before.metresPerRadian).toBeCloseTo(1.3, 12);
		}
	});

	it('recomputes an anisotropic radial turn from the new ellipse, not a factor', () => {
		const base = turned(CYLINDER);
		const scaled = turned(CYLINDER, { scale: [1.3, 1, 1] });
		// θ is authored and survives unchanged on every corner.
		const baseAngles = anglesByRole(base);
		const scaledAngles = anglesByRole(scaled);
		for (const [role, steps] of baseAngles) {
			for (const [step, angle] of steps) {
				expect(scaledAngles.get(role)!.get(step)!).toBeCloseTo(angle, 12);
			}
		}
		// The turn's chord mixes both radial scales, so the ratio is exact but not
		// a constant: it is witnessable from the ellipse alone.
		const expectedRatio = (theta: number, sx: number, sz: number): number => {
			const dc = Math.cos(theta + STEP_ANGLE) - Math.cos(theta);
			const ds = Math.sin(theta + STEP_ANGLE) - Math.sin(theta);
			return Math.hypot(sx * dc, sz * ds) / Math.hypot(dc, ds);
		};
		for (const step of [0, 16]) {
			const before = cornerAtStep(base, 'meridian:2', step).point;
			const after = cornerAtStep(scaled, 'meridian:2', step).point;
			const theta = (REVOLVE_ANGLE_PERIOD * step) / REVOLVE_ANGULAR_STEPS;
			expect(after.metresPerRadian / before.metresPerRadian).toBeCloseTo(
				expectedRatio(theta, 1.3, 1),
				12,
			);
			expect(after.intrinsic[0]).toBe(before.intrinsic[0]);
		}
	});
});

/* ------------------------------------------------------------------------- *
 * 7 · Pole degeneracy
 * ------------------------------------------------------------------------- */

describe('revolve chart · pole', () => {
	it('names the axis end of the segment that meets it', () => {
		const mesh = turned(CYLINDER);
		const roles = new Map(allCharts(mesh).map((chart) => [chart.roleKey, chart.role] as const));
		expect(roles.get('meridian:1')!.pole).toBe('start');
		expect(roles.get('meridian:2')!.pole).toBeNull();
		expect(roles.get('meridian:3')!.pole).toBe('end');
	});

	it('flags exactly one pole corner on each fan triangle', () => {
		const mesh = turned(CYLINDER);
		let flagged = 0;
		for (let triangle = 0; triangle < triangleCount(mesh); triangle += 1) {
			const chart = chartOf(mesh, triangle);
			const corners = chart.atPole.filter(Boolean).length;
			if (chart.role.pole === null) {
				expect(corners).toBe(0);
				continue;
			}
			expect(corners).toBe(1);
			flagged += 1;
			const poleCorner = chart.atPole.indexOf(true);
			const weights: [number, number, number] = [0, 0, 0];
			weights[poleCorner] = 1;
			const point = pointOf(mesh, triangle, weights);
			expect(point.radius).toBe(0);
			// The pole sits on the authored axis at its own meridian height.
			const alongAxis = point.position[0] === 0 && point.position[2] === 0;
			expect(alongAxis).toBe(true);
			expect(point.position[1]).toBeCloseTo(
				mesh.revolve!.meridianHeight[chart.role.pole === 'start' ? chart.role.meridian : (chart.role.meridian + 1) % mesh.revolve!.meridianPointCount]!,
				12,
			);
		}
		expect(flagged).toBe(2 * REVOLVE_ANGULAR_STEPS);
	});
});

/* ------------------------------------------------------------------------- *
 * 8 · Revision relation: roles join by key only
 * ------------------------------------------------------------------------- */

describe('revolve chart · revision relation', () => {
	it('refuses a generator-kind change instead of pairing roles', () => {
		const turnedMesh = turned(CYLINDER);
		const extruded = { ...turnedMesh, revolve: undefined } as FormMesh;
		const transition = revolveSurfaceTransition(
			{ mesh: turnedMesh, contentId: 'turned' },
			{ mesh: extruded, contentId: 'extruded' },
		);
		expect(transition.pieces.length).toBe(3);
		for (const piece of transition.pieces) {
			expect(piece.class).toBe('ambiguous');
			expect(piece.mapEligible).toBe(false);
			expect(piece.reason).toBe('chart-refused');
		}
		expect(transition.toOld('meridian:2', [0.5, 0.4])).toBeNull();
	});

	it('names only the union of both bodies’ own keys', () => {
		const transition = revolveSurfaceTransition(
			{ mesh: turned(CYLINDER), contentId: 'a' },
			{ mesh: turned(CYLINDER_SPLIT), contentId: 'b' },
		);
		const expected = new Set<string>();
		for (const mesh of [turned(CYLINDER), turned(CYLINDER_SPLIT)]) {
			for (const chart of allCharts(mesh)) expected.add(chart.roleKey);
		}
		expect(new Set(transition.pieces.map((piece) => piece.roleKey))).toEqual(expected);
	});
});

/* ------------------------------------------------------------------------- *
 * BLOCKED · kernel defects pinned as known failures
 *
 * The correspondence layer in `revolve-transition.ts` cannot answer today. Two
 * independent defects, both precise and both reported to the S2 owner:
 *
 * 1. `weightsIn` computes `wa`/`wb` with the opposite winding from its own
 *    `area`, so every interior point is rejected (`wa < -tolerance`) and
 *    `rolePoint` returns null for *every* role. `chartBarycentric` in
 *    `chart-geometry.ts` is already correct and should be used instead.
 * 2. `SAMPLE_ANGLE = Math.PI * 0.37` is one fixed angle. A pole fan's chart
 *    pinches to a point at `s = 0`, so that angle leaves the fan for small `s`
 *    even with correct barycentrics. Sampling a sector mid-angle,
 *    `(k + 0.5) * 2π / 64`, is covered by every fan and quad at every `s`.
 *
 * Each test below states the required contract. Flip `it.fails` to `it` when
 * the owning fix lands; the pinned assertions are then the acceptance.
 * ------------------------------------------------------------------------- */

describe('revolve chart · correspondence contract', () => {
	it('treats every role of an unchanged turn as an isometry', () => {
		const rebuilt = revolveSurfaceTransition(
			{ mesh: turned(CYLINDER), contentId: 'again' },
			{ mesh: turned(CYLINDER), contentId: 'again-2' },
		);
		for (const piece of rebuilt.pieces) {
			expect(piece.class).toBe('isometry');
			expect(piece.physicallyUnchanged).toBe(true);
		}
		expect(rebuilt.touchedRoleKeys).toEqual([]);
		expect(rebuilt.oldBounds).toBeNull();
		expect(rebuilt.newBounds).toBeNull();
	});

	it('maps the quad role everywhere θ survives a radius change', () => {
		const changed = revolveSurfaceTransition(
			{ mesh: turned(CYLINDER), contentId: 'base' },
			{ mesh: turned(CYLINDER, { scale: [1.3, 1, 1.3] }), contentId: 'scaled' },
		);
		const rule = changed.pieces.find((piece) => piece.roleKey === 'meridian:2')!;
		expect(rule.class).toBe('deformation');
		expect(rule.mapEligible).toBe(true);
		expect(rule.inverseEligible).toBe(true);
		expect(rule.bijective).toBe(true);
		expect(rule.overlapAngle).toBeCloseTo(REVOLVE_ANGLE_PERIOD, 12);
		expect(rule.worstMetricError).toBeGreaterThan(0);
		expect(rule.physicallyUnchanged).toBe(false);
		expect(changed.touchedRoleKeys).toContain('meridian:2');
		const mapped = changed.toOld('meridian:2', [0.4, 1.1]);
		expect(mapped).not.toBeNull();
		expect(mapped![0]).toBeCloseTo(0.4, 12);
		expect(MOD(mapped![1])).toBeCloseTo(1.1, 12);
	});

	it('maps a fan everywhere except exactly at its pole s', () => {
		const transition = revolveSurfaceTransition(
			{ mesh: turned(CYLINDER), contentId: 'a' },
			{ mesh: turned(CYLINDER), contentId: 'b' },
		);
		const fan = transition.pieces.find((entry) => entry.roleKey === 'meridian:1')!;
		expect(fan.poleOverlap).toBe(true);
		expect(fan.mapEligible).toBe(true);
		expect(transition.toOld('meridian:1', [0, 0.4])).toBeNull();
		const inside = transition.toOld('meridian:1', [0.001, 0.4]);
		expect(inside).not.toBeNull();
		expect(inside![0]).toBeCloseTo(0.001, 12);
		expect(inside![1]).toBeCloseTo(0.4, 12);
	});

	it('keeps an extended key’s meridian coordinate and metric', () => {
		const transition = revolveSurfaceTransition(
			{ mesh: turned(CYLINDER), contentId: 'before' },
			{ mesh: turned(CYLINDER_EXTENDED), contentId: 'after' },
		);
		const rule = transition.pieces.find((piece) => piece.roleKey === 'meridian:2')!;
		expect(rule.class).toBe('isometry');
		expect(rule.mapEligible).toBe(true);
		expect(rule.overlapMeridian![0]).toBeCloseTo(0, 12);
		expect(rule.overlapMeridian![1]).toBeCloseTo(1, 12);
		expect(rule.oldArea).toBeCloseTo(REVOLVE_ANGLE_PERIOD, 9);
		expect(rule.newArea).toBeCloseTo(1.2 * REVOLVE_ANGLE_PERIOD, 9);
		expect(rule.physicallyUnchanged).toBe(false);
		// The extension adds coverage past the old end; nothing maps onto it.
		expect(transition.toOld('meridian:2', [0.5, 0.4])).not.toBeNull();
		expect(transition.toOld('meridian:2', [1.1, 0.4])).toBeNull();
	});

	it('reports a survivor and a birth when a new segment is inserted', () => {
		const after = turned(CYLINDER_SPLIT);
		const transition = revolveSurfaceTransition(
			{ mesh: turned(CYLINDER), contentId: 'before' },
			{ mesh: after, contentId: 'after' },
		);
		const byKey = new Map(transition.pieces.map((piece) => [piece.roleKey, piece]));
		const survivor = byKey.get('meridian:2')!;
		const shortened = meridianSegmentLength(after, 1);
		expect(survivor.mapEligible).toBe(true);
		expect(survivor.inverseEligible).toBe(true);
		expect(survivor.overlapMeridian![0]).toBeCloseTo(0, 12);
		expect(survivor.overlapMeridian![1]).toBeCloseTo(shortened, 12);
		expect(survivor.physicallyUnchanged).toBe(false);
		const born = byKey.get('meridian:9')!;
		expect(born.class).toBe('birth');
		expect(born.reason).toBe('new-key');
		expect(born.mapEligible).toBe(false);
		expect(transition.pieces.filter((piece) => piece.reason === 'retired-key')).toEqual([]);
		expect(transition.toOld('meridian:2', [0.25, 0.4])).not.toBeNull();
		expect(transition.toOld('meridian:2', [0.7, 0.4])).toBeNull();
		expect(transition.touchedRoleKeys).toContain('meridian:2');
	});

	it('marks the pole vertex as an isotropic limit with no azimuth', () => {
		const mesh = turned(CYLINDER);
		let checked = 0;
		for (let triangle = 0; triangle < triangleCount(mesh); triangle += 1) {
			const chart = chartOf(mesh, triangle);
			const poleCorner = chart.atPole.indexOf(true);
			if (poleCorner < 0) continue;
			checked += 1;
			const weights: [number, number, number] = [0, 0, 0];
			weights[poleCorner] = 1;
			const point = pointOf(mesh, triangle, weights);
			expect(point.pole).toBe(true);
			expect(point.azimuthal).toBe('degenerate');
			expect(point.hints.defined).toEqual(['turning', 'meridian']);
			expect(point.metresPerRadian).toBe(0);
			expect(point.metric[1][1]).toBe(0);
		}
		expect(checked).toBe(2 * REVOLVE_ANGULAR_STEPS);
	});
});

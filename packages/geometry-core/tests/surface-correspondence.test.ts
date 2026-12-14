/**
 * S1 · native Form surface correspondence.
 *
 * Exercises the kernel's source-parameter provenance and the role-keyed
 * transition on real extrusions: an extent increase at a fixed base, an
 * intentional scale, a moved smooth control, a moved and an added hole, a plane
 * change and corrupted provenance. Every bijective overlap is sampled at
 * interior points, edge limits and vertices on both meshes and round-tripped.
 */
import { describe, expect, it } from 'vitest';
import {
	evaluatePiercedProfile,
	evaluateProfile,
	extrudeProfile,
	formMeshDigest,
	formSurfacePoint,
	formSurfaceTransition,
	formTriangleChart,
	locateFormPoint,
	ringStrictlyContains,
	type Chart2,
	type FormChartFrame,
	type FormMesh,
	type ProfileAnchor,
	type ProfileHole,
} from '@portfolio/geometry-core';

const outline: ProfileAnchor[] = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 2, v: 0, smooth: false },
	{ key: 3, u: 2.4, v: 1, smooth: true },
	{ key: 4, u: 2, v: 2, smooth: false },
	{ key: 5, u: 0, v: 2, smooth: true },
];
const hole = (key: number, u: number, v: number, size = 0.4): ProfileHole => ({
	key,
	outline: [
		{ key: key * 10 + 1, u, v, smooth: false },
		{ key: key * 10 + 2, u: u + size, v, smooth: false },
		{ key: key * 10 + 3, u: u + size, v: v + size, smooth: false },
		{ key: key * 10 + 4, u, v: v + size, smooth: false },
	],
});

function form(
	anchors: readonly ProfileAnchor[],
	frame: FormChartFrame,
	holes: readonly ProfileHole[] = [],
): { mesh: FormMesh; frame: FormChartFrame; contentId: string } {
	const profile =
		holes.length === 0 ? evaluateProfile(anchors) : evaluatePiercedProfile({ outer: anchors, holes });
	const mesh = extrudeProfile({ profile, ...frame });
	return { mesh, frame, contentId: `${formMeshDigest(mesh)}|${JSON.stringify(frame)}` };
}

const PROBES: readonly (readonly [number, number, number])[] = [
	[1 / 3, 1 / 3, 1 / 3],
	[0.6, 0.3, 0.1],
	[0.5, 0.5, 0],
	[0, 0.5, 0.5],
	[1, 0, 0],
	[0, 0, 1],
];

type Sample = { roleKey: string; intrinsic: Chart2; position: readonly number[] };

function samples(evaluation: { mesh: FormMesh; frame: FormChartFrame }): Sample[] {
	const out: Sample[] = [];
	for (let triangle = 0; triangle < evaluation.mesh.indices.length / 3; triangle += 1) {
		for (const probe of PROBES) {
			const point = formSurfacePoint(evaluation.mesh, evaluation.frame, triangle, probe);
			if ('kind' in point) throw new Error(point.message);
			out.push({ roleKey: point.roleKey, intrinsic: point.intrinsic, position: point.position });
		}
	}
	return out;
}

function positionAt(
	evaluation: { mesh: FormMesh; frame: FormChartFrame },
	roleKey: string,
	intrinsic: Chart2,
) {
	const located = locateFormPoint(evaluation.mesh, evaluation.frame, roleKey, intrinsic, 1e-7);
	if (located === null) return null;
	const point = formSurfacePoint(
		evaluation.mesh,
		evaluation.frame,
		located.triangle,
		located.barycentric,
	);
	if ('kind' in point) throw new Error(point.message);
	return point;
}

const distance = (a: readonly number[], b: readonly number[]) =>
	Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

describe('S1 · Form kernel provenance', () => {
	it('emits source-parameter endpoints from the generating subdivision and keeps the digest', () => {
		const profile = evaluateProfile(outline);
		const count = profile.points.length / 2;
		expect(profile.pointEdgeParams).toHaveLength(count * 2);
		const byKey = new Map<number, [number, number][]>();
		for (let point = 0; point < count; point += 1) {
			const key = profile.pointEdgeKeys[point]!;
			const s0 = profile.pointEdgeParams[point * 2]!;
			const s1 = profile.pointEdgeParams[point * 2 + 1]!;
			expect(s1).toBeGreaterThan(s0);
			byKey.set(key, [...(byKey.get(key) ?? []), [s0, s1]]);
		}
		// Each keyed segment is covered exactly once from 0 to 1, in run order,
		// including the closing segment that ends on the first point.
		for (const [, intervals] of byKey) {
			expect(intervals[0]![0]).toBe(0);
			expect(intervals.at(-1)![1]).toBe(1);
			for (let i = 1; i < intervals.length; i += 1) expect(intervals[i]![0]).toBe(intervals[i - 1]![1]);
		}
		// A smooth half-piece is the quadratic's own parameter: anchor 3's curve
		// runs from the (2→3) midpoint through the control to the (3→4) midpoint.
		const [a, c, b] = [outline[1]!, outline[2]!, outline[3]!];
		const quad = (t: number) => {
			const s = 1 - t;
			const start = [(a.u + c.u) / 2, (a.v + c.v) / 2];
			const end = [(c.u + b.u) / 2, (c.v + b.v) / 2];
			return [s * s * start[0]! + 2 * t * s * c.u + t * t * end[0]!, s * s * start[1]! + 2 * t * s * c.v + t * t * end[1]!];
		};
		for (let point = 0; point < count; point += 1) {
			if (profile.pointEdgeKeys[point] !== 3) continue;
			const s0 = profile.pointEdgeParams[point * 2]!;
			const [u, v] = quad(s0 + 0.5);
			expect(Math.hypot(profile.points[point * 2]! - u!, profile.points[point * 2 + 1]! - v!)).toBeLessThan(1e-12);
		}
		const mesh = extrudeProfile({ profile, extent: 1, scale: [1, 1, 1], plane: 'plan' });
		const digest = formMeshDigest(mesh);
		const tampered = { ...mesh, segmentParams: mesh.segmentParams.map(() => 7), vertexPoint: mesh.vertexPoint!.map(() => 0) };
		expect(formMeshDigest(tampered)).toBe(digest);
	});

	it('keeps the closing edge phase: the closing side vertex reads s = 1, never 0', () => {
		const { mesh, frame } = form(outline, { plane: 'plan', extent: 1, scale: [1, 1, 1] });
		const outer = mesh.loops[0]!;
		const closingRun = outer.pointCount - 1;
		let checked = 0;
		for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
			if (mesh.regions[triangle] !== 2 + closingRun) continue;
			const chart = formTriangleChart(mesh, frame, triangle);
			if ('kind' in chart) throw new Error(chart.message);
			for (const [k, vertex] of chart.vertices.entries()) {
				const s = chart.intrinsic[k]![0];
				expect(s).toBe(mesh.vertexPoint![vertex] === 0 ? 1 : chart.segmentInterval![0]);
			}
			checked += 1;
		}
		expect(checked).toBe(2);
	});

	it('refuses corrupted provenance and revolved bodies instead of reading a position', () => {
		const { mesh, frame } = form(outline, { plane: 'plan', extent: 1, scale: [1, 1, 1] });
		const side = mesh.regions.findIndex((region) => region >= 2);
		const vertexPoint = mesh.vertexPoint!.slice();
		vertexPoint[mesh.indices[side * 3]!] = mesh.profilePointCount - 2;
		const corrupted = formTriangleChart({ ...mesh, vertexPoint }, frame, side);
		expect(corrupted).toMatchObject({ kind: 'refused', code: 'missing-provenance' });
		const { vertexPoint: _dropped, ...bare } = mesh;
		expect(formTriangleChart(bare, frame, side)).toMatchObject({ kind: 'refused', code: 'missing-provenance' });
		// S2 admits a real revolved chart; unusable revolve metadata refuses instead of
		// reading a position, and never falls back to the extrusion chart.
		expect(formTriangleChart({ ...mesh, revolve: {} as never }, frame, side)).toMatchObject({
			kind: 'refused',
			code: 'missing-provenance',
		});
	});
});

describe('S1 · Form transitions', () => {
	it('extends at a fixed base: the overlap is an isometry, the new band a birth', () => {
		const before = form(outline, { plane: 'plan', extent: 1, scale: [1, 1, 1] });
		const after = form(outline, { plane: 'plan', extent: 1.6, scale: [1, 1, 1] });
		const transition = formSurfaceTransition(before, after);
		expect(new Set(transition.pieces.map((piece) => piece.class))).toEqual(new Set(['isometry']));
		let mapped = 0;
		let births = 0;
		let worstMetric = 0;
		let worstPhase = 0;
		for (const sample of samples(after)) {
			const old = transition.toOld(sample.roleKey, sample.intrinsic);
			const isSideAbove = sample.roleKey.startsWith('side:') && sample.intrinsic[1] > 1 + 1e-9;
			if (isSideAbove) {
				expect(old).toBeNull();
				births += 1;
				continue;
			}
			expect(old).not.toBeNull();
			mapped += 1;
			const back = transition.toNew(sample.roleKey, old!);
			worstPhase = Math.max(worstPhase, Math.hypot(back![0] - sample.intrinsic[0], back![1] - sample.intrinsic[1]));
			const oldPoint = positionAt(before, sample.roleKey, old!);
			expect(oldPoint).not.toBeNull();
			// Base and sides are where they were; the top cap moved up by the extension.
			const lift = sample.roleKey === 'cap:top' ? 0.6 : 0;
			worstMetric = Math.max(
				worstMetric,
				distance(oldPoint!.position, [sample.position[0]!, sample.position[1]! - lift, sample.position[2]!]),
			);
		}
		expect(mapped).toBeGreaterThan(0);
		expect(births).toBeGreaterThan(0);
		expect(worstPhase).toBe(0);
		expect(worstMetric).toBeLessThan(1e-12);
	});

	it('scales intentionally through the inverse authored scale: a deformation with the expected area ratio', () => {
		const before = form(outline, { plane: 'plan', extent: 1, scale: [1, 1, 1] });
		const after = form(outline, { plane: 'plan', extent: 1, scale: [2, 1.5, 0.5] });
		const transition = formSurfaceTransition(before, after);
		expect(new Set(transition.pieces.map((piece) => piece.class))).toEqual(new Set(['deformation']));
		for (const sample of samples(after)) {
			const old = transition.toOld(sample.roleKey, sample.intrinsic);
			expect(old).toEqual(sample.intrinsic);
			if (sample.roleKey.startsWith('cap:')) {
				const now = positionAt(after, sample.roleKey, sample.intrinsic)!;
				const was = positionAt(before, sample.roleKey, old!)!;
				const area = (p: typeof now) => {
					const [a, b] = [p.dPda, p.dPdb];
					return Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
				};
				expect(area(now) / area(was)).toBeCloseTo(2 * 0.5, 12);
				// Normals stay outward through the positive scale.
				expect(Math.sign(now.normal[1])).toBe(Math.sign(was.normal[1]));
			}
		}
	});

	it('marks the segments next to a moved smooth control as deformation while keys survive', () => {
		const moved = outline.map((anchor) => (anchor.key === 3 ? { ...anchor, u: 2.7 } : anchor));
		const before = form(outline, { plane: 'plan', extent: 1, scale: [1, 1, 1] });
		const after = form(moved, { plane: 'plan', extent: 1, scale: [1, 1, 1] });
		const classes = Object.fromEntries(
			formSurfaceTransition(before, after).pieces.map((piece) => [piece.roleKey, piece.class]),
		);
		expect(classes['side:0:2']).toBe('deformation');
		expect(classes['side:0:3']).toBe('deformation');
		expect(classes['side:0:1']).toBe('isometry');
		expect(classes['side:0:4']).toBe('isometry');
		expect(classes['cap:base']).toBe('isometry');
	});

	it('transfers nothing into a moved or added hole and treats the vacated hole as a birth', () => {
		const before = form(outline, { plane: 'plan', extent: 1, scale: [1, 1, 1] }, [hole(7, 0.4, 0.4)]);
		const after = form(outline, { plane: 'plan', extent: 1, scale: [1, 1, 1] }, [hole(7, 1.1, 0.9), hole(8, 0.3, 1.3, 0.3)]);
		const transition = formSurfaceTransition(before, after);
		const newHoles = [
			[[1.1, 0.9], [1.5, 0.9], [1.5, 1.3], [1.1, 1.3]],
			[[0.3, 1.3], [0.6, 1.3], [0.6, 1.6], [0.3, 1.6]],
		] as Chart2[][];
		const oldHole = [[0.4, 0.4], [0.8, 0.4], [0.8, 0.8], [0.4, 0.8]] as Chart2[];
		let intoHole = 0;
		let vacated = 0;
		let checked = 0;
		for (const sample of samples(before).filter((s) => s.roleKey.startsWith('cap:'))) {
			const target = transition.toNew(sample.roleKey, sample.intrinsic);
			if (newHoles.some((ring) => ringStrictlyContains(ring, sample.intrinsic, 1e-9))) {
				if (target !== null) intoHole += 1;
				checked += 1;
			}
		}
		for (const sample of samples(after).filter((s) => s.roleKey.startsWith('cap:'))) {
			if (ringStrictlyContains(oldHole, sample.intrinsic, 1e-9)) {
				expect(transition.toOld(sample.roleKey, sample.intrinsic)).toBeNull();
				vacated += 1;
			}
		}
		expect(checked).toBeGreaterThan(0);
		expect(intoHole).toBe(0);
		expect(vacated).toBeGreaterThan(0);
		const pieces = Object.fromEntries(transition.pieces.map((piece) => [piece.roleKey, piece]));
		expect(pieces['cap:base']!.class).toBe('isometry');
		expect(pieces['cap:base']!.overlapArea).toBeLessThan(pieces['cap:base']!.newArea);
		expect(pieces['side:8:81']!.class).toBe('birth');
		// The moved hole keeps its keys; its sides moved rigidly: the metric
		// survives (isometry) but the surface did not stay put.
		expect(pieces['side:7:71']!.class).toBe('isometry');
		expect(pieces['side:7:71']!.physicallyUnchanged).toBe(false);
		expect(transition.touchedRoleKeys).toContain('side:7:71');
	});

	it('refuses a plane change as ambiguous with no map', () => {
		const before = form(outline, { plane: 'plan', extent: 1, scale: [1, 1, 1] });
		const after = form(outline, { plane: 'elevation', extent: 1, scale: [1, 1, 1] });
		const transition = formSurfaceTransition(before, after);
		expect(transition.pieces.every((piece) => piece.class === 'ambiguous')).toBe(true);
		expect(samples(after).every((s) => transition.toOld(s.roleKey, s.intrinsic) === null)).toBe(true);
	});
});

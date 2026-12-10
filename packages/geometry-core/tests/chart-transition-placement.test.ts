/**
 * S1 · surviving correspondence versus physical invariance, and cross-revision
 * orientation. An isometry says which points survived, not that the surface
 * stayed put; a reversed winding is a reversed side even when coverage and
 * metric are unchanged, while a rigid world rotation is not.
 */
import { describe, expect, it } from 'vitest';
import {
	chartDomainTransition,
	evaluatePiercedProfile,
	extrudeProfile,
	formMeshDigest,
	formSurfacePoint,
	formSurfaceTransition,
	type Chart2,
	type ChartDomain,
	type ChartTransition,
	type ChartTriangle,
	type FormChartFrame,
	type FormMesh,
	type ProfileAnchor,
	type ProfileHole,
} from '../src/index';

type W = readonly [number, number, number];
type Motion = (point: W) => W;
const square: ChartTriangle[] = [
	[
		[0, 0],
		[1, 0],
		[1, 1],
	],
	[
		[0, 0],
		[1, 1],
		[0, 1],
	],
];
const domain = (chart: ChartTriangle[], motion: Motion = (p) => p): ChartDomain => ({
	roleKey: 'face',
	chart,
	world: chart.map((t) => t.map(([u, v]) => motion([u, v, 0])) as unknown as readonly [W, W, W]),
});
const reverse = (chart: ChartTriangle[]): ChartTriangle[] => chart.map(([a, b, c]) => [a, c, b]);

function grid(): Chart2[] {
	const out: Chart2[] = [];
	for (let u = 0.05; u < 1; u += 0.1) for (let v = 0.05; v < 1; v += 0.1) out.push([u, v]);
	return out;
}
const mappedCount = (transition: ChartTransition) =>
	grid().filter((point) => transition.toOld('face', point) !== null).length +
	grid().filter((point) => transition.toNew('face', point) !== null).length;

describe('S1 · correspondence versus physical invariance', () => {
	it('keeps an unchanged control untouched: no invalidation, no bounds', () => {
		const transition = chartDomainTransition([domain(square)], [domain(square)]);
		expect(transition.pieces[0]).toMatchObject({ class: 'isometry', physicallyUnchanged: true, worstDisplacement: 0 });
		expect(transition.touchedRoleKeys).toEqual([]);
		expect(transition.oldBounds).toBeNull();
		expect(mappedCount(transition)).toBe(2 * grid().length);
	});

	it('reports a rigid translation as surviving correspondence that physically moved', () => {
		const lift: Motion = ([x, y, z]) => [x + 3, y, z + 0.75];
		const transition = chartDomainTransition([domain(square)], [domain(square, lift)]);
		const piece = transition.pieces[0]!;
		expect(piece).toMatchObject({ class: 'isometry', mapEligible: true, physicallyUnchanged: false });
		expect(piece.worstDisplacement).toBeGreaterThan(0.1);
		expect(transition.touchedRoleKeys).toEqual(['face']);
		expect(transition.oldBounds).toEqual({ min: [0, 0, 0], max: [1, 1, 0] });
		expect(transition.newBounds).toEqual({ min: [3, 0, 0.75], max: [4, 1, 0.75] });
		expect(mappedCount(transition)).toBe(2 * grid().length);
	});

	it('accepts a rigid world rotation, including a turn-over, as the same oriented side', () => {
		const quarter: Motion = ([x, y, z]) => [-y, x, z];
		const turnOver: Motion = ([x, y, z]) => [x, -y, -z];
		for (const motion of [quarter, turnOver]) {
			const transition = chartDomainTransition([domain(square)], [domain(square, motion)]);
			expect(transition.pieces[0]).toMatchObject({ class: 'isometry', mapEligible: true, physicallyUnchanged: false });
			expect(mappedCount(transition)).toBe(2 * grid().length);
		}
	});

	it('touches an equal-area change of covered domain even with zero displacement', () => {
		const half = (x: number): ChartTriangle[] => [
			[
				[x, 0],
				[x + 0.5, 0],
				[x + 0.5, 1],
			],
			[
				[x, 0],
				[x + 0.5, 1],
				[x, 1],
			],
		];
		const transition = chartDomainTransition([domain(half(0))], [domain(half(0.25))]);
		const piece = transition.pieces[0]!;
		expect(piece.oldArea).toBeCloseTo(piece.newArea, 12);
		expect(piece).toMatchObject({ class: 'isometry', mapEligible: true, physicallyUnchanged: false, worstDisplacement: 0 });
		expect(transition.touchedRoleKeys).toEqual(['face']);
	});
});

describe('S1 · cross-revision orientation', () => {
	it('refuses a successor that reverses every winding with the same coverage and metric', () => {
		const transition = chartDomainTransition([domain(square)], [domain(reverse(square))]);
		const piece = transition.pieces[0]!;
		expect(piece).toMatchObject({ class: 'ambiguous', reason: 'reversed-orientation', mapEligible: false });
		expect(piece.physicallyUnchanged).toBe(false);
		expect(transition.touchedRoleKeys).toEqual(['face']);
		expect(mappedCount(transition)).toBe(0);
		// Discriminating control: the same successor without the reversal maps everywhere.
		expect(mappedCount(chartDomainTransition([domain(square)], [domain(square)]))).toBe(2 * grid().length);
	});
});

const outline: ProfileAnchor[] = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 3, v: 0, smooth: false },
	{ key: 3, u: 3, v: 2, smooth: false },
	{ key: 4, u: 0, v: 2, smooth: false },
];
const hole = (u: number, v: number): ProfileHole => ({
	key: 7,
	outline: [
		{ key: 71, u, v, smooth: false },
		{ key: 72, u: u + 0.5, v, smooth: false },
		{ key: 73, u: u + 0.5, v: v + 0.5, smooth: false },
		{ key: 74, u, v: v + 0.5, smooth: false },
	],
});
function form(frame: FormChartFrame, holeAt: readonly [number, number]) {
	const profile = evaluatePiercedProfile({ outer: outline, holes: [hole(...holeAt)] });
	const mesh = extrudeProfile({ profile, ...frame });
	return { mesh, frame, contentId: `${formMeshDigest(mesh)}|${JSON.stringify(frame)}` };
}
const frame = (extent: number): FormChartFrame => ({ plane: 'plan', extent, scale: [1, 1, 1] });
const holeSides = (transition: ReturnType<typeof formSurfaceTransition>) =>
	transition.pieces.filter((piece) => piece.roleKey.startsWith('side:7:'));

describe('S1 · native Form physical change', () => {
	it('keeps an unchanged Form untouched', () => {
		const transition = formSurfaceTransition(form(frame(1), [1, 0.5]), form(frame(1), [1, 0.5]));
		expect(transition.touchedRoleKeys).toEqual([]);
		expect(transition.pieces.every((piece) => piece.physicallyUnchanged)).toBe(true);
		expect(transition.oldBounds).toBeNull();
	});

	it('moves a hole without changing its area: hole sides survive but are touched, as are both caps', () => {
		const before = form(frame(1), [1, 0.5]);
		const after = form(frame(1), [1.8, 1.2]);
		const transition = formSurfaceTransition(before, after);
		const sides = holeSides(transition);
		expect(sides.length).toBe(4);
		for (const piece of sides) {
			expect(piece).toMatchObject({ class: 'isometry', mapEligible: true, physicallyUnchanged: false });
			expect(piece.worstDisplacement).toBeGreaterThan(0.1);
		}
		const caps = transition.pieces.filter((piece) => piece.roleKey.startsWith('cap:'));
		for (const piece of caps) {
			expect(piece.oldArea).toBeCloseTo(piece.newArea, 9);
			expect(piece.physicallyUnchanged).toBe(false);
		}
		expect(transition.touchedRoleKeys).toEqual(expect.arrayContaining(['cap:base', 'cap:top', ...sides.map((p) => p.roleKey)]));
		// Outer sides are untouched.
		const outer = transition.pieces.filter((piece) => piece.roleKey.startsWith('side:0:'));
		expect(outer.every((piece) => piece.physicallyUnchanged)).toBe(true);
	});

	it('moves the top cap with the extrusion height: a surviving isometry that is touched', () => {
		const transition = formSurfaceTransition(form(frame(1), [1, 0.5]), form(frame(1.6), [1, 0.5]));
		const top = transition.pieces.find((piece) => piece.roleKey === 'cap:top')!;
		expect(top).toMatchObject({ class: 'isometry', mapEligible: true, physicallyUnchanged: false });
		expect(top.worstDisplacement).toBeGreaterThan(0.1);
		expect(transition.touchedRoleKeys).toContain('cap:top');
		expect(transition.touchedRoleKeys).not.toContain('cap:base');
		expect(transition.newBounds!.max).toEqual(expect.arrayContaining([1.6]));
	});

	it('refuses a Form whose every winding is reversed (same coverage and metric)', () => {
		const before = form(frame(1), [1, 0.5]);
		const indices = before.mesh.indices.slice();
		for (let t = 0; t < indices.length; t += 3) [indices[t + 1], indices[t + 2]] = [indices[t + 2]!, indices[t + 1]!];
		const reversed = { ...before, mesh: { ...before.mesh, indices } as FormMesh, contentId: 'reversed' };
		const charted = formSurfacePoint(reversed.mesh, reversed.frame, 0, [1 / 3, 1 / 3, 1 / 3]);
		const transition = formSurfaceTransition(before, reversed);
		if ('kind' in charted) {
			// The chart itself refuses the reversed winding: still no map.
			expect(transition.pieces.every((piece) => !piece.mapEligible)).toBe(true);
			return;
		}
		const caps = transition.pieces.filter((piece) => piece.roleKey.startsWith('cap:'));
		for (const piece of caps) expect(piece).toMatchObject({ class: 'ambiguous', mapEligible: false });
		expect(transition.pieces.every((piece) => !piece.mapEligible)).toBe(true);
	});
});

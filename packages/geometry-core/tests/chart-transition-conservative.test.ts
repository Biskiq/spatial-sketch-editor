/**
 * S1 · conservative chart-domain correspondence: positive overlap never
 * establishes a bijection on its own. Each case is a discriminating negative:
 * the same transition without the defect maps, with it nothing transfers.
 */
import { describe, expect, it } from 'vitest';
import {
	BARYCENTRIC_TOLERANCE,
	chartDomainDefect,
	chartDomainPoint,
	chartDomainTransition,
	validBarycentric,
	type Chart2,
	type ChartDomain,
	type ChartTransition,
	type ChartTriangle,
} from '../src/index';

type W = readonly [number, number, number];
const lift = (triangle: ChartTriangle, z = 0): readonly [W, W, W] =>
	triangle.map(([u, v]) => [u, v, z] as W) as unknown as readonly [W, W, W];

/** A unit square as two triangles sharing the diagonal (a compatible boundary). */
const square = (x = 0, y = 0, size = 1): ChartTriangle[] => [
	[
		[x, y],
		[x + size, y],
		[x + size, y + size],
	],
	[
		[x, y],
		[x + size, y + size],
		[x, y + size],
	],
];
const domain = (roleKey: string, chart: ChartTriangle[], world = chart.map((t) => lift(t))): ChartDomain => ({
	roleKey,
	chart,
	world,
});

function grid(step = 0.05): Chart2[] {
	const points: Chart2[] = [];
	for (let u = step / 2; u < 1; u += step) for (let v = step / 2; v < 1; v += step) points.push([u, v]);
	return points;
}

/** Every point either maps through a map-eligible piece or not at all. */
function eligibilityAgrees(transition: ChartTransition, roleKey: string): { mapped: number } {
	let mapped = 0;
	for (const point of grid()) {
		const old = transition.toOld(roleKey, point);
		const pieces = transition.pieces.filter((piece) => piece.roleKey === roleKey);
		if (old !== null) {
			mapped += 1;
			const piece = pieces.find((candidate) => candidate.sourceRoleKey === old.roleKey)!;
			expect(piece.mapEligible).toBe(true);
			expect(['isometry', 'deformation']).toContain(piece.class);
		}
	}
	for (const piece of transition.pieces) {
		expect(piece.mapEligible).toBe(piece.class === 'isometry' || piece.class === 'deformation');
		expect(piece.inverseEligible).toBe(piece.mapEligible);
		if (piece.class === 'ambiguous') expect(piece.bijective).toBe(false);
	}
	return { mapped };
}

describe('S1 · chart-domain validity', () => {
	it('accepts a shared edge and refuses interior double coverage, folds and collapse', () => {
		expect(chartDomainDefect(square(), square().map((t) => lift(t)))).toBeNull();
		const overlapping = [...square(), ...square(0.5, 0.5)];
		expect(chartDomainDefect(overlapping)).toBe('multiply-covered');
		const folded = [square()[0]!, [square()[1]![0], square()[1]![2], square()[1]![1]] as ChartTriangle];
		expect(chartDomainDefect(folded)).toBe('folded');
		// The chart collapses to a segment while the surface keeps area.
		const collapsed: ChartTriangle = [
			[0, 0],
			[1, 0],
			[2, 0],
		];
		expect(chartDomainDefect([collapsed], [[[0, 0, 0], [1, 0, 0], [0, 1, 0]]])).toBe('collapsed-chart');
		expect(chartDomainDefect([square()[0]!], [[[0, 0, 0], [1, 0, 0], [2, 0, 0]]])).toBe(
			'degenerate-surface',
		);
		// Degenerate on both sides: covers nothing and is ignored.
		expect(chartDomainDefect([...square(), collapsed], [...square().map((t) => lift(t)), [[0, 0, 0], [1, 0, 0], [2, 0, 0]]])).toBeNull();
		expect(chartDomainDefect([[[0, 0], [Number.NaN, 0], [0, 1]]])).toBe('nonfinite');
	});

	it('refuses extrapolated barycentrics within a declared tolerance', () => {
		expect(validBarycentric([2, -1, 0])).toBe(false);
		expect(validBarycentric([0.5, 0.5, 0.5])).toBe(false);
		expect(validBarycentric([1 + BARYCENTRIC_TOLERANCE / 2, -BARYCENTRIC_TOLERANCE / 2, 0])).toBe(true);
		expect(validBarycentric([Number.NaN, 0.5, 0.5])).toBe(false);
		expect(chartDomainPoint(domain('a', square()), 0, [2, -1, 0])).toBeNull();
		expect(chartDomainPoint(domain('a', square()), 0, [0.2, 0.3, 0.5])).not.toBeNull();
	});
});

describe('S1 · conservative transitions', () => {
	const control = () => chartDomainTransition([domain('a', square())], [domain('a', square())]);

	it('maps the valid control everywhere', () => {
		const transition = control();
		expect(transition.pieces[0]!.class).toBe('isometry');
		expect(eligibilityAgrees(transition, 'a').mapped).toBe(grid().length);
	});

	for (const [name, chart, world, reason] of [
		['multiply covered successor', [...square(), ...square(0.25, 0.25, 0.5)], undefined, 'successor-multiply-covered'],
		['folded successor', [square()[0]!, [square()[1]![0], square()[1]![2], square()[1]![1]] as ChartTriangle], undefined, 'successor-folded'],
		[
			'collapsed successor',
			[square()[0]!, [[0, 0], [0.5, 0.5], [1, 1]] as ChartTriangle],
			[lift(square()[0]!), [[0, 0, 0], [1, 1, 0], [0, 1, 0]] as unknown as readonly [W, W, W]],
			'successor-collapsed-chart',
		],
	] as const) {
		it(`refuses a ${name} with no transfer either way`, () => {
			const next = domain('a', [...chart], world ? [...world] : undefined);
			const transition = chartDomainTransition([domain('a', square())], [next]);
			expect(transition.pieces[0]!.class).toBe('ambiguous');
			expect(transition.pieces[0]!.reason).toBe(reason);
			expect(eligibilityAgrees(transition, 'a').mapped).toBe(0);
			for (const point of grid()) expect(transition.toNew('a', point)).toBeNull();
		});
	}

	it('refuses a nonfinite metric instead of admitting a deformation', () => {
		// A chart scaled to 1e-160 is valid in orientation but its Jacobian overflows.
		const tiny = square().map((t) => t.map(([u, v]) => [u * 1e-160, v * 1e-160]) as unknown as ChartTriangle);
		const transition = chartDomainTransition(
			[domain('a', tiny, square().map((t) => lift(t)))],
			[domain('a', tiny, square().map((t) => lift(t, 1)))],
		);
		expect(transition.pieces[0]!.class).toBe('ambiguous');
		expect(transition.pieces[0]!.reason).toBe('nonfinite-metric');
		expect(Number.isNaN(transition.pieces[0]!.worstMetricError)).toBe(true);
		expect(transition.pieces[0]!.mapEligible).toBe(false);
		expect(transition.toOld('a', [0.5e-160, 0.5e-160])).toBeNull();
	});

	it('refuses two sources claiming one target interior, but joins sources meeting at a seam', () => {
		const left = domain('l', [square()[0]!]);
		const right = domain('r', [square()[1]!]);
		const seam = chartDomainTransition([left, right], [domain('t', square())], new Map([
			['t', [{ roleKey: 'l', shift: [0, 0] }, { roleKey: 'r', shift: [0, 0] }]],
		]));
		expect(seam.pieces.map((piece) => piece.class)).toEqual(['isometry', 'isometry']);
		expect(eligibilityAgrees(seam, 't').mapped).toBeGreaterThan(0);
		const both = chartDomainTransition([domain('l', square()), domain('r', square())], [domain('t', square())], new Map([
			['t', [{ roleKey: 'l', shift: [0, 0] }, { roleKey: 'r', shift: [0, 0] }]],
		]));
		expect(both.pieces.map((piece) => piece.reason)).toEqual(['conflicting-sources', 'conflicting-sources']);
		expect(eligibilityAgrees(both, 't').mapped).toBe(0);
	});

	it('refuses two successors claiming one source interior', () => {
		const transition = chartDomainTransition([domain('s', square())], [domain('x', square()), domain('y', square())], new Map([
			['x', [{ roleKey: 's', shift: [0, 0] }]],
			['y', [{ roleKey: 's', shift: [0, 0] }]],
		]));
		expect(transition.pieces.map((piece) => piece.reason)).toEqual(['conflicting-successors', 'conflicting-successors']);
		for (const point of grid()) {
			expect(transition.toNew('s', point)).toBeNull();
			expect(transition.toOld('x', point)).toBeNull();
		}
	});

	it('reports accepted identities, touched roles and old/new world bounds', () => {
		const transition = chartDomainTransition(
			[domain('a', square())],
			[domain('a', square(0, 0, 2), square(0, 0, 2).map((t) => lift(t, 3)))],
			new Map(),
			{ previousIdentity: 'rev:1', nextIdentity: 'rev:2' },
		);
		expect([transition.from, transition.to]).toEqual(['rev:1', 'rev:2']);
		expect(transition.touchedRoleKeys).toEqual(['a']);
		expect(transition.oldBounds).toEqual({ min: [0, 0, 0], max: [1, 1, 0] });
		expect(transition.newBounds).toEqual({ min: [0, 0, 3], max: [2, 2, 3] });
		expect(transition.pieces[0]!.class).toBe('isometry');
	});
});

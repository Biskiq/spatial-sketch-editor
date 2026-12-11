/**
 * T2 P4 — assignment-local Align.
 *
 * The authored affine is `p ↦ A p + offsetMeters` with `A = scale·R(−angle)`
 * ahead of the Finish's own sampling. These tests pin that composition, its
 * inverse (the overlay's gestures), the lineage phase shift and the Scene
 * contract. Tile coordinates are compared modulo one tile: the renderer floors
 * tiles, so a whole-tile shift is the same pattern.
 */
import { describe, expect, it } from 'vitest';
import {
	alignmentPeriod,
	alignmentPlacing,
	composeMetricAlignment,
	finishAlignmentEligibility,
	sameAlignmentSampling,
	shiftMetricAlignment,
	type MetricAlignment,
} from '@portfolio/project-model/materials';
import {
	readSurfaceAlignment,
	surfaceAdmitsAlignment,
} from '@portfolio/project-model/scene';
import { ShapeReader } from '../src/strict-shape';
import { joinWallSurfaceLineage, splitWallSurfaceLineage } from '@portfolio/layout-core/plan';
import { transportSurfaceAlignment } from '../src/surface-lineage';
import type { Recipe } from '../src/materials/types';

type Sampling = {
	readonly repeat: readonly [number, number];
	readonly rotation: number;
	readonly offset: readonly [number, number];
};

/** The renderer's `sampleUv`, transcribed from the sampling graph. */
function sample(uv: readonly [number, number], s: Sampling): [number, number] {
	const cos = Math.cos(s.rotation);
	const sin = Math.sin(s.rotation);
	const x = uv[0] - 0.5;
	const y = uv[1] - 0.5;
	return [
		(x * cos + y * sin) * s.repeat[0] + 0.5 + s.offset[0],
		(-x * sin + y * cos) * s.repeat[1] + 0.5 + s.offset[1],
	];
}

const base: Sampling = { repeat: [2, 3], rotation: 0.7, offset: [0.25, 0.8] };

function phaseEqual(a: readonly number[], b: readonly number[], digits = 10): void {
	for (let i = 0; i < a.length; i += 1) {
		const diff = a[i]! - b[i]!;
		expect(Math.abs(diff - Math.round(diff))).toBeLessThan(10 ** -digits);
	}
}

/** The contract's order: map(A p + offsetMeters) before the base sampling. */
function target(uv: readonly [number, number], alignment: MetricAlignment): [number, number] {
	const cos = Math.cos(alignment.angle);
	const sin = Math.sin(alignment.angle);
	const scale = alignment.scale;
	// A = scale·R(−angle): R(−a) = [cos a, sin a; −sin a, cos a].
	const p: [number, number] = [
		scale * (uv[0] * cos + uv[1] * sin) + alignment.offsetMeters[0],
		scale * (-uv[0] * sin + uv[1] * cos) + alignment.offsetMeters[1],
	];
	return sample(p, base);
}

const at = (alignment: MetricAlignment) =>
	composeMetricAlignment({ repeat: base.repeat, rotation: base.rotation, offset: base.offset }, alignment);

describe('assignment-local composition', () => {
	it('equals map(A·p + offset) at three or more points', () => {
		const alignment: MetricAlignment = { scale: 1.7, angle: 0.35, offsetMeters: [1.2, -0.4] };
		const composed = at(alignment);
		for (const uv of [[0, 0], [1, 2], [3.2, 1.1], [-0.4, 2.5]] as const) {
			phaseEqual(sample(uv, composed), target(uv, alignment));
		}
	});

	it('leaves the base sampling exactly at identity', () => {
		const identity: MetricAlignment = { scale: 1, angle: 0, offsetMeters: [0, 0] };
		const composed = at(identity);
		expect(composed.repeat).toEqual([2, 3]);
		expect(composed.rotation).toBeCloseTo(base.rotation, 12);
		phaseEqual(composed.offset, base.offset, 12);
	});

	it('scales tile size inversely and adds the angle', () => {
		const composed = at({ scale: 2, angle: 0.3, offsetMeters: [0, 0] });
		expect(composed.repeat).toEqual([4, 6]);
		expect(composed.rotation).toBeCloseTo(1.0, 12);
	});

	it('inverts placement so a lattice point lands on its uv at three points', () => {
		for (const [scale, angle, lattice, uv] of [
			[1.5, 1.1, [3, 2], [1.25, 0.4]],
			[0.6, 0.2, [-2, 4], [0.1, 2.9]],
			[3, 5.4, [0, 0], [2.4, -1.3]]
		] as const) {
			const offsetMeters = alignmentPlacing(scale, angle, lattice, uv, base);
			const composed = at({ scale, angle, offsetMeters });
			phaseEqual(sample(uv, composed), lattice, 6);
		}
	});

	it('carries phase through a forward split by offset + A·d', () => {
		const before: MetricAlignment = { scale: 2, angle: 0.4, offsetMeters: [1.1, -0.6] };
		const shift: [number, number] = [2.75, 0];
		const after = shiftMetricAlignment(before, shift)!;
		expect(after.scale).toBe(before.scale);
		expect(after.angle).toBe(before.angle);
		const ax = Math.cos(-before.angle) * shift[0] - Math.sin(-before.angle) * shift[1];
		const ay = Math.sin(-before.angle) * shift[0] + Math.cos(-before.angle) * shift[1];
		expect(after.offsetMeters[0] - before.offsetMeters[0]).toBeCloseTo(before.scale * ax, 12);
		expect(after.offsetMeters[1] - before.offsetMeters[1]).toBeCloseTo(before.scale * ay, 12);
		const afterSampling = at(after);
		for (const p of [[0, 0], [1.4, 2.2], [4.1, -0.7]] as const) {
			// A point at new chainage p was at old chainage p + d.
			phaseEqual(sample(p, afterSampling), target([p[0] + shift[0], p[1] + shift[1]], before));
		}
	});

	it('matches the plan example: split 2.75 m at scale 2 adds 5.5 m of U phase', () => {
		const before: MetricAlignment = { scale: 2, angle: 0, offsetMeters: [0, 0] };
		const after = shiftMetricAlignment(before, [2.75, 0])!;
		expect(after.offsetMeters[0]).toBeCloseTo(5.5, 12);
	});

	it('reports lattice-period translations as the same rendered sampling', () => {
		const base = { repeat: [2, 3] as const, rotation: 0.7 };
		const a: MetricAlignment = { scale: 2, angle: 0.4, offsetMeters: [1.2, -0.4] };
		const period = alignmentPeriod(base);
		// A translation by one period vector renders as identity.
		const b: MetricAlignment = {
			...a,
			offsetMeters: [a.offsetMeters[0] + period.u[0], a.offsetMeters[1] + period.u[1]]
		};
		expect(sameAlignmentSampling(a, b, base)).toBe(true);
		// Half a period does not: this is the wrapped offset that must never
		// be used as a composition operand.
		const c: MetricAlignment = {
			...a,
			offsetMeters: [a.offsetMeters[0] + period.u[0] / 2, a.offsetMeters[1]]
		};
		expect(sameAlignmentSampling(a, c, base)).toBe(false);
		const identity: MetricAlignment = { scale: 1, angle: 0, offsetMeters: [0, 0] };
		expect(sameAlignmentSampling(identity, identity, base)).toBe(true);
		expect(sameAlignmentSampling(a, { ...a, scale: 1.5 }, base)).toBe(false);
	});
});

describe('Layout split lineage carries the chart shift', () => {
	it('marks the survivor and absorbed sources whose orientation reverses', () => {
		const lineage = joinWallSurfaceLineage({
			survivorWallId: 'survivor',
			absorbedWallId: 'absorbed',
			survivorForward: false,
			absorbedForward: true
		});
		const left = lineage.find((entry) => entry.to.kind === 'wall-side' && entry.to.side === 'left')!;
		expect(left.reversedSources).toEqual([
			{ kind: 'wall-side', wallId: 'survivor', side: 'right' }
		]);
	});

	it('witnesses each forward Join source from the joined Wall origin', () => {
		const lineage = joinWallSurfaceLineage({
			survivorWallId: 'survivor',
			absorbedWallId: 'absorbed',
			survivorForward: true,
			absorbedForward: true,
			survivorLengthMeters: 2.5
		});
		const left = lineage.find((entry) => entry.to.kind === 'wall-side' && entry.to.side === 'left')!;
		expect(left.chartShift).toBeUndefined();
		expect(left.sourceChartShifts).toEqual([
			{ source: { kind: 'wall-side', wallId: 'survivor', side: 'left' }, chartShift: [0, 0] },
			{ source: { kind: 'wall-side', wallId: 'absorbed', side: 'left' }, chartShift: [-2.5, 0] }
		]);

		// A reversed survivor is unsupported, but the forward absorbed source keeps
		// its own witness instead of losing it because another source reversed.
		const mixed = joinWallSurfaceLineage({
			survivorWallId: 'survivor',
			absorbedWallId: 'absorbed',
			survivorForward: false,
			absorbedForward: true,
			survivorLengthMeters: 2.5
		}).find((entry) => entry.to.kind === 'wall-side' && entry.to.side === 'left')!;
		expect(mixed.reversedSources).toEqual([
			{ kind: 'wall-side', wallId: 'survivor', side: 'right' }
		]);
		expect(mixed.sourceChartShifts).toEqual([
			{ source: { kind: 'wall-side', wallId: 'absorbed', side: 'left' }, chartShift: [-2.5, 0] }
		]);
	});

	it('witnesses the created side at the split distance and no survivor shift', () => {
		const lineage = splitWallSurfaceLineage('w', 'w:1', { splitDistanceMeters: 2.75 });
		const created = lineage.find((entry) => entry.to.kind === 'wall-side' && entry.to.wallId === 'w:1')!;
		expect(created.chartShift).toEqual([2.75, 0]);
		expect(lineage.some((entry) => entry.chartShift !== undefined && entry.to.kind === 'wall-side' && entry.to.wallId === 'w')).toBe(false);
	});

	it('transports an alignment and defers it when the witness is absent', () => {
		const alignment: MetricAlignment = { scale: 2, angle: 0, offsetMeters: [0, 0] };
		const witnessed = splitWallSurfaceLineage('w', 'w:1', { splitDistanceMeters: 2.75 }).find(
			(entry) => entry.to.kind === 'wall-side' && entry.to.wallId === 'w:1'
		)!;
		const kept = transportSurfaceAlignment(alignment, witnessed, witnessed.to, witnessed.from[0]!);
		expect(kept.kind).toBe('kept');
		if (kept.kind === 'kept') expect(kept.alignment.offsetMeters[0]).toBeCloseTo(5.5, 12);

		const unwitnessed = splitWallSurfaceLineage('w', 'w:1').find(
			(entry) => entry.to.kind === 'wall-side' && entry.to.wallId === 'w:1'
		)!;
		const missing = transportSurfaceAlignment(alignment, unwitnessed, unwitnessed.to, unwitnessed.from[0]!);
		expect(missing).toMatchObject({ kind: 'unwitnessed' });
	});

	it('transports a same-key datum change through its vertical chart witness', () => {
		const alignment: MetricAlignment = { scale: 2, angle: 0, offsetMeters: [1, 0] };
		const wall = { kind: 'wall-side' as const, wallId: 'w', side: 'left' as const };
		const carried = transportSurfaceAlignment(alignment, {
			to: wall,
			from: [wall],
			chartShift: [0, 2]
		}, wall, wall);
		expect(carried.kind).toBe('kept');
		if (carried.kind === 'kept') expect(carried.alignment.offsetMeters).toEqual([1, 4]);
	});

	it('reports a same-key datum change with no witness as unwitnessed', () => {
		const alignment: MetricAlignment = { scale: 2, angle: 0, offsetMeters: [1, 0] };
		const wall = { kind: 'wall-side' as const, wallId: 'w', side: 'left' as const };
		const carried = transportSurfaceAlignment(alignment, { to: wall, from: [wall] }, wall, wall);
		expect(carried).toMatchObject({ kind: 'unwitnessed' });
	});

	it('clears a reversed source rather than treating it as missing evidence', () => {
		const alignment: MetricAlignment = { scale: 2, angle: 0, offsetMeters: [1, 0] };
		const source = { kind: 'wall-side' as const, wallId: 'source', side: 'left' as const };
		const target = { kind: 'wall-side' as const, wallId: 'target', side: 'left' as const };
		const carried = transportSurfaceAlignment(
			alignment,
			{ to: target, from: [source], reversedSources: [source] },
			target,
			source
		);
		expect(carried).toMatchObject({ kind: 'cleared' });
	});

	it('keeps a horizontal floor on world phase without a Wall witness', () => {
		const alignment: MetricAlignment = { scale: 2, angle: 0.2, offsetMeters: [1, 2] };
		const floor = { kind: 'room-floor' as const, roomId: 'r' };
		const kept = transportSurfaceAlignment(
			alignment,
			{ to: floor, from: [{ kind: 'region-face', regionId: 'rg', face: 'top' }] },
			floor,
			{ kind: 'region-face', regionId: 'rg', face: 'top' }
		);
		expect(kept).toMatchObject({ kind: 'kept' });
		if (kept.kind === 'kept') expect(kept.alignment).toEqual(alignment);
	});
});

describe('Align mapped-role eligibility', () => {
	const chart = { kind: 'surface' as const, metric: { tileMeters: [1, 1] as const, rotation: 0, offset: [0, 0] as const } };
	const recipe = (maps: import('../src/materials').PbrSurfaceRecipe['maps']): Recipe => ({
		profile: 'pbr-metallic-roughness/v1',
		color: '#ffffff',
		roughness: 0.5,
		metalness: 0,
		occlusionStrength: 1,
		normalScale: 1,
		mapping: chart,
		maps
	});

	it('refuses a Finish with no enabled mapped role', () => {
		expect(finishAlignmentEligibility(recipe({}), undefined)).toMatchObject({
			kind: 'refused',
			code: 'no-mapped-role'
		});
	});

	it('refuses any enabled explicit-UV role instead of partially aligning the others', () => {
		const input = recipe({
			color: { image: 'sha256-x' },
			normal: {
				image: 'sha256-y',
				convention: '+Y',
				mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] }
			}
		});
		expect(finishAlignmentEligibility(input, undefined)).toMatchObject({
			kind: 'refused',
			code: 'uv-mapping'
		});
	});

	it('admits every enabled role that shares the surface chart', () => {
		const eligibility = finishAlignmentEligibility(
			recipe({ color: { image: 'sha256-x' }, roughness: { image: 'sha256-y', component: 'g', invert: false } }),
			undefined
		);
		expect(eligibility.kind).toBe('eligible');
		if (eligibility.kind === 'eligible') expect(eligibility.roles.map((entry) => entry.role)).toEqual(['color', 'roughness']);
	});
});

describe('Scene alignment contract', () => {
	const read = (raw: unknown) => {
		const reader = new ShapeReader();
		const result = readSurfaceAlignment(reader, raw, '$.alignment');
		return { result, issues: reader.issues };
	};

	it('accepts one canonical non-identity value and refuses identity', () => {
		expect(read({ scale: 2, angle: 0.4, offsetMeters: [1, -2] }).result).toMatchObject({
			kind: 'ok',
			value: { scale: 2, angle: 0.4, offsetMeters: [1, -2] }
		});
		const identity = read({ scale: 1, angle: 0, offsetMeters: [0, 0] });
		expect(identity.result.kind).toBe('invalid');
		expect(identity.issues[0]?.code).toBe('surface_alignment_not_normal');
	});

	it('refuses out-of-range scale, unnormalized angle and non-finite offsets', () => {
		expect(read({ scale: 0.05, angle: 0.4, offsetMeters: [0, 0] }).result.kind).toBe('invalid');
		expect(read({ scale: 2, angle: 7, offsetMeters: [0, 0] }).result.kind).toBe('invalid');
		expect(read({ scale: 2, angle: 0.4, offsetMeters: [Infinity, 0] }).result.kind).toBe('invalid');
		expect(read({ scale: 2, angle: 0.4, offsetMeters: [20_000, 0] }).result.kind).toBe('invalid');
	});

	it('admits only Wall sides, Room floors and Region tops', () => {
		expect(surfaceAdmitsAlignment({ kind: 'wall-side', wallId: 'w', side: 'left' })).toBe(true);
		expect(surfaceAdmitsAlignment({ kind: 'room-floor', roomId: 'r' })).toBe(true);
		expect(surfaceAdmitsAlignment({ kind: 'region-face', regionId: 'rg', face: 'top' })).toBe(true);
		expect(surfaceAdmitsAlignment({ kind: 'region-face', regionId: 'rg', face: 'underside' })).toBe(false);
		expect(surfaceAdmitsAlignment({ kind: 'room-lid', roomId: 'r' })).toBe(false);
	});
});

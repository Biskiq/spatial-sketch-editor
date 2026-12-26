import { describe, expect, it } from 'vitest';
import type { PackedEntry } from '$lib/render/gpu-view/scene-pack';
import { sumsReader } from '$lib/render/gpu-view/sums-reader';
import { SUM_ROWS, SUMS } from '$lib/render/gpu-view/wgsl/sums';
import { createBounceSums, type EyeBounce } from '$lib/render/transport/bounce-filter';

const entries = [
	{ path: 'wall', material: { id: 'paint' } },
	{ path: 'floor', material: { id: 'wood' } },
] as unknown as PackedEntry[];

/** Sums of `n` pixels with `samples` samples each, and a way to write rows of one. */
function sumsOf(n: number, samples: number) {
	const sums = new Float32Array(n * SUM_ROWS * 4);
	for (let i = 0; i < n; i++) sums[i * SUM_ROWS * 4 + 3] = samples;
	return {
		sums,
		row: (pixel: number, row: number, values: readonly number[]) =>
			sums.set(values, (pixel * SUM_ROWS + row) * 4),
	};
}

describe('sums of the GPU view', () => {
	it('says when caustic light came as one wavelength', () => {
		const labels = (banded: number, undecided: number) => {
			const { sums, row } = sumsOf(2, 2);
			row(1, 1, [0, 0, 0, undecided]);
			row(1, 4, [0, 1, 0, banded]);
			return sumsReader(entries, true)(Uint32Array.of(7, 8), sums, 2, new Set()).block.caustic!
				.labels;
		};
		expect(labels(1, 0)).toEqual(
			expect.arrayContaining(['dispersive-eye-suffix-banded', 'single-dual-projection']),
		);
		expect(labels(0, 0)).not.toContain('dispersive-eye-suffix-banded');
		// The CPU answers for this pixel, and says so itself.
		expect(labels(1, 1)).not.toContain('dispersive-eye-suffix-banded');
	});

	it('gives light, guides and bounces of a pixel as the CPU would', () => {
		const { sums, row } = sumsOf(1, 2);
		row(0, 0, [1, 2, 3, 2]);
		row(0, 1, [4, 5, 6, 0]);
		row(0, 2, [7, 8, 9, 0]);
		row(0, 3, [0.1, 0.2, 0.3, 0]);
		row(0, 4, [0, 2, 0, 0]);
		// The mirror part of the floor, met twice.
		const bounce: EyeBounce = {
			surface: 'floor|wood|specular',
			position: [1, 2, 3],
			normal: [0, 1, 0],
			weight: [0.5, 0.25, 0.75],
			eyeOrder: 0,
			breadth: 1,
			inverseReach: 0.25,
		};
		row(0, SUMS.head, [2, 4, 6, 4]);
		row(0, SUMS.head + 1, [0, 2, 0, 0.5]);
		row(0, SUMS.head + 2, [1, 0.5, 1.5, 2]);
		row(0, SUMS.head + 3, [10, 20, 30, 0]);
		const { block, undecided } = sumsReader(entries, true)(Uint32Array.of(77), sums, 2, new Set());

		expect(undecided).toEqual([]);
		expect([...block.pixels]).toEqual([77]);
		expect([...block.valid]).toEqual([2]);
		expect([...block.sum]).toEqual([1, 2, 3]);
		expect([...block.caustic!.sum]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
		expect([...block.guides]).toEqual([0.1, 0.2, 0.3, 0, 2, 0].map(Math.fround));

		const own = createBounceSums(1, 1);
		for (const light of [
			[4, 8, 12],
			[6, 12, 18],
		])
			own.add(
				0,
				{ ...bounce },
				light,
			);
		const want = own.layers();
		expect(block.bounce.sums).toEqual(want.sums);
		expect(block.bounce.names[block.bounce.surfaces[0]!]).toBe('floor|wood|specular');
	});

	it('leaves a pixel to the CPU that is undecided, not finite or short of samples', () => {
		const { sums, row } = sumsOf(4, 4);
		row(1, 1, [0, 0, 0, 1]);
		row(2, 0, [Number.NaN, 0, 0, 4]);
		row(3, 0, [0, 0, 0, 3]);
		const { block, undecided } = sumsReader(entries, false)(
			Uint32Array.of(5, 6, 7, 8),
			sums,
			4,
			new Set(),
		);
		expect([...block.pixels]).toEqual([5]);
		expect(undecided).toEqual([6, 7, 8]);
		expect(block.caustic).toBeNull();
	});

	it('keeps light that is not finite out of the average over neighbours', () => {
		const { sums, row } = sumsOf(2, 1);
		row(1, SUMS.head, [0, 0, 0, 1]);
		row(1, SUMS.head + 2, [Number.POSITIVE_INFINITY, 0, 0, 1]);
		const { undecided, written } = sumsReader(entries, false)(
			Uint32Array.of(5, 6),
			sums,
			1,
			new Set(),
		);
		expect(undecided).toEqual([6]);
		expect(written).toBe(true);
	});

	it('tells sums that no kernel has written from undecided ones', () => {
		const blank = new Float32Array(SUM_ROWS * 4);
		const { undecided, written } = sumsReader(entries, true)(Uint32Array.of(5), blank, 2, new Set());
		expect(undecided).toEqual([5]);
		expect(written).toBe(false);
	});

	it('keeps pixels apart that only caustic light brings in', () => {
		const { sums, row } = sumsOf(2, 1);
		for (const pixel of [0, 1]) row(pixel, SUMS.head, [0, 0, 0, 1]);
		const { block } = sumsReader(entries, false)(Uint32Array.of(8, 9), sums, 1, new Set([9]));
		const names = [...block.bounce.surfaces].map((surface) => block.bounce.names[surface]);
		expect(names).toEqual(['wall|paint|diffuse', '1#wall|paint|diffuse']);
	});
});

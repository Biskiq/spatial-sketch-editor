import { describe, expect, it } from 'vitest';
import {
	luminance,
	MORE_READINGS,
	PATCH_STREAMS,
	PATHS,
	READINGS,
} from '$lib/render/g4/caustic-closure';
import { linkPatches, readPatches, solvePatches, type PatchSweep } from '$lib/render/gpu-view/patch-paths';
import { PATCH_PATH, PATCH_ROWS } from '$lib/render/gpu-view/wgsl/patches';

type Path = {
	readonly light?: readonly number[];
	readonly state?: number;
	readonly cell?: number;
	/** What turns its radiance into exitance; zero where the path never got to its patch. */
	readonly scale?: number;
	/** Patch and weight of each link. */
	readonly links?: readonly (readonly [number, number])[];
};
const SCALE = 4;

/** Paths as a function of patch and number, handed on in parts that do not end with a patch. */
function sweepOf(path: (mode: 1 | 2, seed: number, patch: number, k: number) => Path) {
	const asked: { mode: number; seed: number; n: number }[] = [];
	const sweep: PatchSweep = async (mode, seed, list, read) => {
		asked.push({ mode, seed, n: list.length });
		for (let first = 0; first < list.length; first += 7) {
			const part = list.subarray(first, first + 7);
			const rows = new Float32Array(part.length * PATCH_ROWS * 4);
			part.forEach((word, i) => {
				const p = path(mode, seed, word & 0xfffff, (word >>> 20) & 63);
				const at = i * PATCH_ROWS * 4;
				rows.set([...(p.light ?? [0, 0, 0]), p.state ?? PATCH_PATH.good], at);
				rows.set([p.scale ?? SCALE, p.cell ?? -1, p.links?.length ?? 0, 0], at + 4);
				p.links?.forEach(([from, w], l) => rows.set([w, w, w, from], at + 8 + 4 * l));
			});
			read(first, part.length, rows);
		}
		return true;
	};
	return { sweep, asked };
}

describe('paths of the patches on the GPU', () => {
	it('averages the readings that land, with the daylight of their cells', async () => {
		const { sweep, asked } = sweepOf((_, __, patch, k) =>
			patch === 0
				? { light: [1, 2, 3], cell: k % 2 }
				: patch === 1
					? { state: k < 4 ? PATCH_PATH.covered : PATCH_PATH.good, light: [1, 1, 1] }
					: { state: PATCH_PATH.covered },
		);
		const read = (await readPatches(3, sweep, () => [10, 0, 0]))!;
		expect([...read.own]).toEqual([44, 8, 12, 4, 4, 4, 0, 0, 0]);
		expect([...read.exposed]).toEqual([1, 0.75, 0]);
		expect(asked).toEqual([{ mode: 1, seed: PATCH_STREAMS.read, n: 3 * READINGS }]);
	});

	it('reads an uneven patch anew, more often, and forgets the first readings', async () => {
		const { sweep, asked } = sweepOf((_, seed, patch, k) => ({
			light: patch === 1 && seed === PATCH_STREAMS.read ? [k ? 0 : 160, 0, 0] : [2, 2, 2],
		}));
		const read = (await readPatches(2, sweep, null))!;
		expect([...read.own]).toEqual([8, 8, 8, 8, 8, 8]);
		expect(asked[1]).toEqual({ mode: 1, seed: PATCH_STREAMS.more, n: MORE_READINGS });
	});

	it('names the patches that the CPU has to trace', async () => {
		const { sweep } = sweepOf((_, __, patch, k) => ({
			state: patch === 1 && k === 3 ? PATCH_PATH.undecided : PATCH_PATH.good,
		}));
		const read = (await readPatches(3, sweep, null))!;
		expect([...read.undecided]).toEqual([1]);
		expect([...(await linkPatches(3, sweep, read))!.undecided]).toEqual([1]);
	});

	it('links each patch to where its paths land, and skips covered ones', async () => {
		const { sweep, asked } = sweepOf((mode, _, patch, k) => {
			if (mode === 1) return patch === 1 ? { state: PATCH_PATH.covered } : { light: [1, 1, 1] };
			if (patch === 2) return { light: [3, 3, 3] };
			return k < 8 ? { state: PATCH_PATH.covered } : { links: k === 8 ? [[2, 1], [0, 0.5]] : [] };
		});
		const read = (await readPatches(3, sweep, null))!;
		const { found, undecided } = (await linkPatches(3, sweep, read))!;
		expect(asked.at(-1)!.n).toBe(2 * PATHS);
		expect(undecided.size).toBe(0);
		expect([...found.links]).toEqual([2, 0, 0]);
		expect([...found.from]).toEqual([2, 0]);
		// Eight of the sixteen paths landed.
		expect(found.weights[0]).toBeCloseTo(SCALE / 8 / Math.PI, 12);
		expect(found.weights[3]).toBeCloseTo((0.5 * SCALE) / 8 / Math.PI, 12);
		expect(luminance(found.more, 6)).toBeCloseTo(3 * SCALE, 12);
	});

	it('leaves to the CPU what no kernel has written', async () => {
		const sweep: PatchSweep = async (_, __, list, read) => {
			read(0, list.length, new Float32Array(list.length * PATCH_ROWS * 4));
			return true;
		};
		expect((await readPatches(2, sweep, null))!.undecided.size).toBe(2);
	});

	it('takes over how a patch scales when the CPU has traced it', async () => {
		const count = 40;
		// Every path of the first patch runs out of room on the GPU before it gets anywhere.
		const { sweep } = sweepOf((mode, _, patch) =>
			mode === 1 && patch === 0
				? { state: PATCH_PATH.undecided, scale: 0 }
				: mode === 1
					? { light: [1, 1, 1] }
					: { light: patch === 0 ? [1, 1, 1] : [0, 0, 0] },
		);
		const solved = await solvePatches({
			here: async () => true,
			targets: {
				count,
				areas: new Float64Array(count).fill(1),
				centres: new Float64Array(3 * count),
				normals: new Float64Array(3 * count),
				powers: new Float64Array(count),
				targetOf: () => -1,
				point: () => [0, 0, 0],
			},
			patches: {
				*read() {
					return {
						own: Float64Array.of(4, 4, 4),
						exposed: Float64Array.of(1),
						factors: Float64Array.of(SCALE),
					};
				},
			} as unknown as Parameters<typeof solvePatches>[0]['patches'],
			scene: {} as never,
			sweep,
			shown: null,
			aim: async () => true,
			due: () => false,
			pause: async () => true,
		});
		// Its own light, and what it met on the way.
		expect(solved!.exitance[0]).toBeCloseTo(4 + SCALE, 9);
		expect(solved!.exitance[3]).toBeCloseTo(SCALE, 9);
	});

	it('gives nothing once stopped', async () => {
		expect(await readPatches(2, async () => false, null)).toBeNull();
	});
});

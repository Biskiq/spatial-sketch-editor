/** The GPU's pictures and solves of a problem that the runner serves. */
import { createGpuView } from '$lib/render/gpu-view/tile-gpu';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { decode } from './codec';
import {
	openParity,
	SAMPLING,
	VIEW_NAMES,
	type ParityProblem,
	type Picture,
	type Solve,
} from './trace';

const MB = 2 ** 20;
const [text, bytes] = await Promise.all([
	fetch('/parity/problem.json').then((r) => r.text()),
	fetch('/parity/problem.bin').then((r) => r.arrayBuffer()),
]);
const gpu = createGpuView({
	capacity: createOpticalCapacity({ cpu: 1024 * MB, gpu: 256 * MB, unified: 1280 * MB }),
});
await gpu.warm();
const problem = decode(text, bytes) as ParityProblem;
Object.assign(window, {
	parity: async (solution: { exitance: number[]; powers: number[] }) => {
		const { trace, solve, ordinaryChanged, clock } = await openParity(
			problem,
			gpu,
			(input) => gpu.solve(input, clock, () => false),
			{
				exitance: Float64Array.from(solution.exitance),
				powers: Float64Array.from(solution.powers),
			},
		);
		const pictures: Picture[] = [];
		for (const view of VIEW_NAMES)
			for (let picture = 0; picture < SAMPLING.pictures; picture++)
				pictures.push(await trace(view, picture));
		const solves: Solve[] = [];
		for (let k = 0; k < SAMPLING.solves; k++) solves.push(await solve(k));
		const ordinary: Record<string, { pixels: number; changed: number }> = {};
		for (const view of VIEW_NAMES) ordinary[view] = await ordinaryChanged(view);
		return { pictures, solves, ordinary };
	},
});

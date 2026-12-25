/** The GPU's pictures and solves of a problem that the runner serves. */
import { createGpuView } from '$lib/render/gpu-view/tile-gpu';
import { solveCaustic } from '$lib/render/g4/caustic-closure';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { decode } from './codec';
import {
	openParity,
	SAMPLING,
	STILL_LIFE,
	VIEW_NAMES,
	type ParityProblem,
	type Picture,
	type Solve,
} from './trace';

const MB = 2 ** 20;
const load = async (name: string) => {
	const [text, bytes] = await Promise.all([
		fetch(`/parity/${name}.json`).then((r) => r.text()),
		fetch(`/parity/${name}.bin`).then((r) => r.arrayBuffer()),
	]);
	return decode(text, bytes) as ParityProblem;
};
const gpu = createGpuView({
	capacity: createOpticalCapacity({ cpu: 1024 * MB, gpu: 256 * MB, unified: 1280 * MB }),
});
await gpu.warm();
Object.assign(window, {
	/** The same picture by both tracers, from one solution of the light between the patches. */
	stillLife: async () => {
		const small = await load('still-life');
		const views = Object.keys(STILL_LIFE.views);
		let solution: Parameters<typeof openParity>[3] = null;
		const byCpu = await openParity(
			small,
			{ begin: async () => null, status: gpu.status },
			async ({ patches, targets, ctx }) => {
				const clock = { due: () => false, pause: async () => true };
				const solved = await solveCaustic({ patches, targets, scene: ctx.scene, ...clock });
				solution = solved;
				return solved;
			},
			null,
			STILL_LIFE,
		);
		const byGpu = await openParity(small, gpu, async () => null, solution, STILL_LIFE);
		const shoot = async ({ trace }: typeof byCpu) => {
			const pictures: Picture[] = [];
			for (const view of views)
				for (let picture = 0; picture < 4; picture++) pictures.push(await trace(view, picture));
			return pictures;
		};
		return { cpu: await shoot(byCpu), gpu: await shoot(byGpu) };
	},
	parity: async (solution: { exitance: number[]; powers: number[] }) => {
		const problem = await load('problem');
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

/** The GPU's pictures and solves of a problem that the runner serves. */
import { createGpuView } from '$lib/render/gpu-view/tile-gpu';
import { solveCaustic } from '$lib/render/g4/caustic-closure';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { openDevice, type GpuDevice, type ResidentPassTextures } from '$lib/render/gpu-view/device';
import { decode } from './codec';
import { readTexture } from './textures';
import {
	openParity,
	SAMPLING,
	MISTY_LIFE,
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
/** The same on a device that keeps the picture, as that of a Canvas does. */
const kept = new Map<string, ResidentPassTextures>();
let keeper: GpuDevice | null = null;
const resident = createGpuView({
	capacity: createOpticalCapacity({ cpu: 1024 * MB, gpu: 512 * MB, unified: 1536 * MB }),
	device: async () => {
		keeper = await openDevice();
		return (
			keeper &&
			Object.assign(keeper, {
				exportResidentPass: (key: string, textures: ResidentPassTextures) => kept.set(key, textures),
				// Nothing here holds a pass beyond the picture that it was read for.
				reclaimResidentPass: async (key: string) => (kept.delete(key), true),
				dropResidentPass: (key: string) => kept.delete(key),
			})
		);
	},
});
await resident.warm();
/** The same, but every fifth pixel is left to the CPU, whose sums then join the others. */
const leaving = (view: typeof gpu): Pick<typeof gpu, 'begin' | 'status' | 'run'> => {
	const left = (pixels: readonly number[]) => pixels.filter((pixel) => pixel % 5 === 0);
	const kept = (pixels: readonly number[]) => pixels.filter((pixel) => pixel % 5 !== 0);
	return {
		run: view.run,
		status: view.status,
		async begin(...asked) {
			const tile = await view.begin(...asked);
			const { resident: own } = tile ?? {};
			return (
				tile && {
					...tile,
					async trace(input) {
						const back = await tile.trace({ ...input, pixels: kept(input.pixels) });
						return back && [...back, ...left(input.pixels)];
					},
					...(own && {
						resident: {
							...own,
							async trace(input: Parameters<typeof own.trace>[0]) {
								const found = await own.trace({ ...input, pixels: kept(input.pixels) });
								return (
									found && { ...found, undecided: [...found.undecided, ...left(input.pixels)] }
								);
							},
						},
					}),
				}
			);
		},
	};
};
/** And one whose display fails at the end: the picture has to be made again from its first sample. */
const failing: Pick<typeof gpu, 'begin' | 'status' | 'run'> = {
	run: resident.run,
	status: resident.status,
	async begin(...asked) {
		const tile = await resident.begin(...asked);
		const { resident: own } = tile ?? {};
		return tile && own ? { ...tile, resident: { ...own, resolve: async () => 'lost' as const } } : tile;
	},
};
Object.assign(window, {
	/** The same picture by both tracers, from one solution of the light between the patches. */
	stillLife: async (name: 'still-life' | 'misty-life' | 'window-life') => {
		const small = await load(name);
		const sampling = name === 'still-life' ? STILL_LIFE : MISTY_LIFE;
		const views = Object.keys(sampling.views);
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
			sampling,
		);
		const byGpu = await openParity(small, gpu, async () => null, solution, sampling);
		const shoot = async ({ trace }: typeof byCpu) => {
			const pictures: Picture[] = [];
			for (const view of views)
				for (let picture = 0; picture < 4; picture++) pictures.push(await trace(view, picture));
			return pictures;
		};
		return { cpu: await shoot(byCpu), gpu: await shoot(byGpu) };
	},
	/**
	 * What the denoiser is given, from sums that were read and from sums that stayed: the light with its
	 * average over neighbours, colours and normals. Light is judged by the mean light of the picture.
	 */
	display: async (solution: { exitance: number[]; powers: number[] }) => {
		const light = {
			exitance: Float64Array.from(solution.exitance),
			powers: Float64Array.from(solution.powers),
		};
		const problem = await load('problem');
		const open = (tracer: Parameters<typeof openParity>[1]) =>
			openParity(problem, tracer, async () => null, light);
		const pairs = {
			stayed: [await open(gpu), await open(resident)],
			joined: [await open(leaving(gpu)), await open(leaving(resident))],
			failed: [await open(gpu), await open(failing)],
		} as const;
		const found = [];
		for (const view of VIEW_NAMES)
		for (const [kind, [read, other]] of Object.entries(pairs)) {
			const [a, b] = [await read.pass(view, 0), await other.pass(view, 0)];
			const textures = b.residentKey ? kept.get(b.residentKey) : undefined;
			if (!keeper || (kind === 'failed') !== !textures)
				throw new Error(`${kind}: ${b.labels.join(' ')}`);
			const [color, albedo, normal] = textures
				? [
						await readTexture(keeper, textures.color),
						await readTexture(keeper, textures.albedo),
						await readTexture(keeper, textures.normal),
					]
				: [b.radiance, null, null];
			let [size, off, most, sum, owned, guides] = [0, 0, 0, 0, 0, 0];
			for (let pixel = 0; pixel < a.width * a.height; pixel++) {
				if (a.radiance[4 * pixel + 3] !== color[4 * pixel + 3]) owned++;
				if (!(a.radiance[4 * pixel + 3]! > 0)) continue;
				for (let c = 0; c < 3; c++) {
					const [was, is] = [a.radiance[4 * pixel + c]!, color[4 * pixel + c]!];
					size += Math.abs(was);
					sum += is - was;
					off += Math.abs(is - was);
					most = Math.max(most, Math.abs(is - was));
					guides = Math.max(
						guides,
						Math.abs(a.guides[6 * pixel + c]! - (albedo?.[4 * pixel + c] ?? b.guides[6 * pixel + c]!)),
						Math.abs(
							a.guides[6 * pixel + 3 + c]! - (normal?.[4 * pixel + c] ?? b.guides[6 * pixel + 3 + c]!),
						),
					);
				}
			}
			const mean = size / (3 * a.width * a.height);
			found.push({ view: `${view}.${kind}`, owned, off: off / size, shift: Math.abs(sum) / size, most: most / mean, guides });
		}
		return found;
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

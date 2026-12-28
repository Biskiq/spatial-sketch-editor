/** One frozen World, its light and the views of it, traced by whichever tracer the caller has. */
import { PerspectiveCamera, Vector3 } from 'three';
import { joinClosure, type ClosurePart } from '$lib/render/diffuse/closure';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { PATCH_STREAMS, solvedCausticOf } from '$lib/render/g4/caustic-closure';
import { joinTraceShare, type TraceSharePart } from '$lib/render/g4/trace-share';
import type { GpuView } from '$lib/render/gpu-view/tile-gpu';
import { OpticalScene } from '$lib/render/optics/scene';
import type { SurfaceShading, Update } from '$lib/render/optics/types';
import { createTraceHost, type TraceOutcome } from '$lib/render/transport/host';

export type ParityProblem = {
	readonly update: Update;
	readonly closure: readonly ClosurePart[];
	readonly trace: readonly TraceSharePart[];
	readonly sources: DiffuseSources;
	readonly shading: [string, SurfaceShading][];
};

/** What is traced: each picture has random numbers of its own, the same for both tracers. */
export const SAMPLING = {
	views: {
		/** Glass, mirrors and brass from close by; wet floor and bounce light down the enfilade. */
		exhibits: { eye: [9.1, 1.38, 6.7], target: [6.2, 1, 4.35] },
		west: { eye: [1.2, 1.6, 7.6], target: [2.4, 1, 2.6] },
	},
	width: 240,
	height: 150,
	samples: 8,
	pictures: 8,
	/** Solutions of the light between the patches, each from random numbers of its own. */
	solves: 16,
	/** Edge of the blocks the pictures are compared by, in pixels. */
	block: 10,
} as const;
type Sampling = {
	readonly views: Readonly<
		Record<string, { readonly eye: readonly number[]; readonly target: readonly number[] }>
	>;
	readonly width: number;
	readonly height: number;
	readonly samples: number;
	readonly block: number;
};
/**
 * Two turned glass boxes on one floor, seen from above: lists of cells that share a surface. Small
 * enough for the page's CPU.
 */
export const STILL_LIFE = {
	views: { above: { eye: [0.2, 1.35, 1.1], target: [0, 0, 0] } },
	width: 120,
	height: 80,
	samples: 8,
	block: 10,
} as const satisfies Sampling;
/** The same boxes in fog and under clouds, with a frosted pane, a bulb and an area light. The CPU casts a hundred rays a way. */
export const MISTY_LIFE = {
	views: STILL_LIFE.views,
	width: 48,
	height: 32,
	samples: 4,
	block: 8,
} as const satisfies Sampling;
export type ViewName = keyof typeof SAMPLING.views;
export const VIEW_NAMES = Object.keys(SAMPLING.views) as ViewName[];
export const CHANNELS = ['ordinary', 'retainedQ', 'explicitU', 'combined'] as const;

export type Picture = {
	readonly view: string;
	readonly picture: number;
	/** Which pixels the tracer answers for, one digit each. */
	readonly owned: string;
	/** Mean light of each block, three values a block. */
	readonly blocks: Record<(typeof CHANNELS)[number], number[]>;
	readonly labels: string[];
};

/** The light between the patches, which every picture of either tracer reads. */
export type Solution = { readonly exitance: Float64Array; readonly powers: Float64Array };
/** One solve: exitance of each patch, three values a patch. */
export type Solve = { readonly solve: number; readonly exitance: number[]; readonly areas: number[] };
type SolveInput = Parameters<GpuView['solve']>[0];

const CLOCK = { due: () => false, pause: async () => true };
const STREAMS = { ...PATCH_STREAMS };

/** The host with its solve replaced: pictures of both tracers start from one `solution`. */
export async function openParity(
	problem: ParityProblem,
	tracer: Pick<GpuView, 'begin' | 'status'> & Partial<Pick<GpuView, 'run'>>,
	solver: (input: SolveInput) => ReturnType<GpuView['solve']>,
	solution: Solution | null,
	sampling: Sampling = SAMPLING,
) {
	const scene = new OpticalScene();
	const installed = scene.install(problem.update);
	if (installed.status !== 'installed') throw new Error(installed.reason);
	const epoch = scene.epoch();
	const closure = joinClosure(problem.closure);
	const caustic = joinTraceShare(problem.trace);
	if (!epoch || !closure || !caustic) throw new Error('The problem is incomplete.');
	const reflectance = JSON.stringify(problem.shading.map(([id, { rho }]) => [id, { rho }]));
	let input: SolveInput | null = null;
	const gpu = {
		...tracer,
		async solve(asked: SolveInput) {
			input = asked;
			if (!solution) return solver(asked);
			return solvedCausticOf(
				asked.targets,
				solution.exitance,
				solution.powers,
				asked.ctx.scene,
			);
		},
	} as unknown as GpuView;
	const host = createTraceHost(scene, () => ({ closure, reflectance }), { gpu });
	const shoot = async (view: string, picture: number, lit: typeof caustic | null) => {
		const { eye, target } = sampling.views[view]!;
		const { width, height, samples } = sampling;
		const camera = new PerspectiveCamera(58, width / height, 0.05, 100);
		camera.position.fromArray(eye);
		camera.lookAt(new Vector3().fromArray(target));
		camera.updateMatrixWorld(true);
		const outcome: TraceOutcome = await host.run(
			picture + 1,
			epoch,
			{
				view: {
					key: `parity:${view}:${picture}`,
					width,
					height,
					inverseProjection: camera.projectionMatrixInverse.elements.slice(),
					world: camera.matrixWorld.elements.slice(),
				},
				sources: problem.sources,
				shading: problem.shading,
				passes: [samples],
				...(lit ? { caustic: lit } : {}),
			},
			() => {},
		);
		if (outcome.status !== 'pass') throw new Error(`${outcome.status}: ${outcome.reason}`);
		return outcome.pass;
	};
	/**
	 * The ordinary light with and without caustic light, over the pixels that are drawn from both:
	 * matte ones are left to the raster picture when there is no caustic light to add.
	 */
	const ordinaryChanged = async (view: string) => {
		const alone = (await shoot(view, 0, null)).radiance.slice();
		const ordinary = (await shoot(view, 0, caustic)).g4!.channels.ordinary;
		let pixels = 0;
		let changed = 0;
		for (let i = 0; i < alone.length / 4; i++) {
			if (!(alone[4 * i + 3]! > 0)) continue;
			pixels++;
			if ([0, 1, 2].some((c) => Math.fround(ordinary[3 * i + c]!) !== alone[4 * i + c])) changed++;
		}
		return { pixels, changed };
	};
	const trace = async (view: string, picture: number): Promise<Picture> => {
		const { width, height, block } = sampling;
		const pass = await shoot(view, picture, caustic);
		const channels = pass.g4?.channels;
		if (!channels) throw new Error(`No caustic light: ${pass.labels.join(' ')}`);
		const across = width / block;
		const blocks = Object.fromEntries(
			CHANNELS.map((name) => {
				const out = new Array<number>(3 * across * (height / block)).fill(0);
				channels[name].forEach((value, i) => {
					const pixel = Math.floor(i / 3);
					const at = Math.floor(pixel / width / block) * across;
					out[3 * (at + Math.floor((pixel % width) / block)) + (i % 3)]! += value / block ** 2;
				});
				return [name, out];
			}),
		) as Picture['blocks'];
		let owned = '';
		for (let i = 3; i < pass.radiance.length; i += 4) owned += pass.radiance[i]! > 0 ? '1' : '0';
		return { view, picture, owned, blocks, labels: pass.labels };
	};
	/** A whole pass, whose picture may have stayed on the GPU. */
	const pass = (view: string, picture: number) => shoot(view, picture, caustic);
	await pass(Object.keys(sampling.views)[0]!, 0);
	if (!input) throw new Error('Nothing asked for the light between the patches.');
	const asked: SolveInput = input;
	const solve = async (k: number): Promise<Solve> => {
		for (const name of ['read', 'more', 'path'] as const)
			(PATCH_STREAMS as Record<string, number>)[name] = STREAMS[name] + 1000 * k;
		const solved = await solver(asked);
		Object.assign(PATCH_STREAMS, STREAMS);
		if (!solved) throw new Error('The patches were not solved.');
		return { solve: k, exitance: [...solved.exitance], areas: [...asked.targets.areas] };
	};
	return { trace, pass, solve, ordinaryChanged, clock: CLOCK };
}

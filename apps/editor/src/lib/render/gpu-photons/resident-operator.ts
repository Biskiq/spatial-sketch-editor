/**
 * G4 C1e · assembles and balances the D1 operator on the device, from rays that stay there. Only
 * parts of the exchange that did not settle come to the host, which balances them in 64 bits and
 * says what becomes of them (`diffuse/balance.ts`). The device never damps, joins or drops a part.
 */
import {
	type Balance,
	type BalanceComponent,
	balanceComponents,
	BALANCE_SWEEPS,
	type BalanceInput,
	balanceSteps,
	exchanged,
} from '../diffuse/balance';
import type { LinkSolution, LinkSolve, OwnLinks } from '../diffuse/resident-rays';
import { Pacer } from '../diffuse/pacer';
import { createPacer, type Pace } from '../gpu-view/batches';
import {
	COMPUTE,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
} from '../gpu-view/device';
import {
	BALANCE_ROWS,
	BLOCK,
	COUNT_DIGITS,
	EMIT_RUNS,
	FIND_LINKS,
	FIND_OFF,
	FREEZE_PARTS,
	GIVE_LINKS,
	GUARD_ROWS,
	LABEL_ROWS,
	MOVE_DIGITS,
	OPERATOR_UNIFORMS,
	PAIR_KEYS,
	PUT_LINKS,
	PUT_SCALES,
	SAME_ROWS,
	SCAN,
	SOLVE_ROWS,
	START_ROWS,
	SUM_LINKS,
	SUM_ROWS,
	TAKE_OFF,
} from './wgsl/resident-operator';

/**
 * A row settled once what it gives is this close to its budget, as a share of it. Sums of 32 bits
 * reach a few parts in ten million; the solve is to be right to one in a thousand.
 */
export const DEVICE_BALANCE_TOLERANCE = 2e-6;
/** How far the logarithm of a scale may have moved since the last look. */
const REST = 5e-6;
/**
 * Certified relative entry perturbation bound covering device balance tolerance, log-scale step,
 * and guard clamping relative to the exact FP64 balanced operator. Zero when all components were
 * balanced in FP64.
 */
export const DEVICE_BALANCE_SLACK = 2 * (DEVICE_BALANCE_TOLERANCE + Math.LN2 * REST) * 1.5;
/** The host balances parts of fewer rows than this: there it costs next to nothing. */
const FEW = 64;
/** A part of this many rows goes on from the scales of the device rather than from the start. */
const LARGE = 512;
/** Sweeps between two looks at whether its links still change, and by what share of the greatest. */
const MORE_SWEEPS = 30;
const STILL = 1e-7;
/** Links that go back to the device at a time. */
const PUT_MOST = 65_536;
/** What stands for a budget among links. */
const NO_LINK = 0xffffffff;
/** Steps between two looks at how far rows are off, and how many looks a part gets. */
const STEPS = 32;
const LOOKS = 5;
/** Rounds of names between two looks at whether one changed. */
const ROUNDS = 8;
/** Bits of a digit of the sort. */
const DIGIT = 4;
const SLOT = 256;

const FIND = FIND_OFF(DEVICE_BALANCE_TOLERANCE, REST, FEW);
const FREEZE = FREEZE_PARTS(DEVICE_BALANCE_TOLERANCE, REST);
const KERNELS = {
	emitRuns: [EMIT_RUNS, 'rrrrrrww'],
	pairKeys: [PAIR_KEYS, 'rw'],
	countDigits: [COUNT_DIGITS, 'rw'],
	moveDigits: [MOVE_DIGITS, 'rrw'],
	scanUp: [SCAN, 'w'],
	scanDown: [SCAN, 'w'],
	markLinks: [FIND_LINKS, 'rww'],
	listLinks: [FIND_LINKS, 'rww'],
	sumLinks: [SUM_LINKS, 'rrrrwwww'],
	sumRows: [SUM_ROWS, 'rrwww'],
	balanceRows: [BALANCE_ROWS, 'rrrrrwww'],
	countParts: [FIND, 'rrrrwwww'],
	countOff: [FIND, 'rrrrwwww'],
	markOff: [FIND, 'rrrrwwww'],
	loudRows: [FREEZE, 'wrrrrwrw'],
	stillRows: [FREEZE, 'wrrrrwrw'],
	sameRows: [SAME_ROWS, 'rrrrrrrw'],
	startRows: [START_ROWS, 'rrrwwwwr'],
	beginLabels: [LABEL_ROWS, 'rrrrrww'],
	labelRows: [LABEL_ROWS, 'rrrrrww'],
	takeOff: [TAKE_OFF, 'rrrrrrww'],
	giveLinks: [GIVE_LINKS, 'rrrw'],
	putLinks: [PUT_LINKS, 'rw'],
	putScales: [PUT_SCALES, 'rww'],
	holdRows: [GUARD_ROWS, 'rrrrwww'],
	guardRows: [GUARD_ROWS, 'rrrrwww'],
	weighRows: [SOLVE_ROWS, 'rrrwww'],
	limitRows: [SOLVE_ROWS, 'rrrwww'],
	stepRows: [SOLVE_ROWS, 'rrrwww'],
	peakRows: [SOLVE_ROWS, 'rrrwww'],
	lookRows: [SOLVE_ROWS, 'rrrwww'],
	boundStart: [SOLVE_ROWS, 'rrrwww'],
	boundRows: [SOLVE_ROWS, 'rrrwww'],
	boundLook: [SOLVE_ROWS, 'rrrwww'],
} as const;
type Name = keyof typeof KERNELS;
export type OperatorKernels = Record<
	Name,
	{ readonly pipeline: GpuPipeline; readonly layout: unknown }
>;

export async function openOperatorKernels(device: GpuDevice): Promise<OperatorKernels> {
	const modules = new Map<string, unknown>();
	const made = await Promise.all(
		Object.entries(KERNELS).map(async ([name, [code, bound]]) => {
			const layout = device.createBindGroupLayout({
				entries: ['uniform', ...bound].map((kind, binding) => ({
					binding,
					visibility: COMPUTE,
					buffer: {
						type: kind === 'r' ? 'read-only-storage' : kind === 'w' ? 'storage' : 'uniform',
					},
				})),
			});
			if (!modules.has(code)) modules.set(code, device.createShaderModule({ code }));
			const pipeline = await device.createComputePipelineAsync({
				layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
				compute: { module: modules.get(code), entryPoint: name },
			});
			return [name, { pipeline, layout }] as const;
		}),
	);
	return Object.fromEntries(made) as OperatorKernels;
}

/** Buffers of one piece of work. */
export type OperatorScope = {
	readonly objects: unknown[];
	make(sizes: readonly number[], usage?: number): Promise<GpuBuffer[]>;
	filled(...data: readonly (Uint32Array | Float32Array)[]): Promise<GpuBuffer[]>;
	read(from: GpuBuffer, bytes: number, at?: number): Promise<ArrayBuffer>;
};

type Step = {
	readonly name: Name;
	readonly bound: readonly GpuBuffer[];
	readonly groups: number;
	/** Links or pairs that it visits. */
	readonly units: number;
	readonly uniforms: Partial<Record<(typeof OPERATOR_UNIFORMS)[number], number>>;
};
const paces = new WeakMap<GpuDevice, Pace>();

/** Takes steps down, and sends them in pieces that let the page draw. */
function recorder(device: GpuDevice, kernels: OperatorKernels, own: OperatorScope) {
	const steps: Step[] = [];
	let pace = paces.get(device);
	if (!pace) paces.set(device, (pace = { units: 2_000_000 }));
	const pacer = createPacer(device, pace, () => {});
	return {
		add: (...step: [Name, readonly GpuBuffer[], number, number, Step['uniforms']]) => {
			const [name, bound, groups, units, uniforms] = step;
			if (groups > device.limits.maxComputeWorkgroupsPerDimension)
				throw new RangeError('operator-size');
			if (groups > 0) steps.push({ name, bound, groups, units, uniforms });
		},
		async send(checkpoint: () => Promise<void>) {
			while (steps.length) {
				await checkpoint();
				let units = 0;
				let count = 0;
				while (count < steps.length && (count === 0 || units + steps[count]!.units <= pace.units))
					units += steps[count++]!.units;
				const now = steps.splice(0, count);
				const words = new Uint32Array((SLOT / 4) * now.length);
				for (const [i, { uniforms }] of now.entries())
					for (const [key, value] of Object.entries(uniforms))
						words[(SLOT / 4) * i + OPERATOR_UNIFORMS.indexOf(key as never)] = value;
				const [uniform] = await own.make([words.byteLength], USAGE.uniform | USAGE.to);
				device.queue.writeBuffer(uniform!, 0, words);
				const encoder = device.createCommandEncoder();
				const pass = encoder.beginComputePass();
				for (const [i, { name, bound, groups }] of now.entries()) {
					const { pipeline, layout } = kernels[name];
					const group = device.createBindGroup({
						layout,
						entries: [
							{
								binding: 0,
								resource: {
									buffer: uniform!,
									offset: SLOT * i,
									size: 4 * OPERATOR_UNIFORMS.length,
								},
							},
							...bound.map((buffer, at) => ({ binding: at + 1, resource: { buffer } })),
						],
					});
					own.objects.push(group);
					pass.setPipeline(pipeline);
					pass.setBindGroup(0, group);
					pass.dispatchWorkgroups(groups);
				}
				pass.end();
				await pacer.submit(encoder.finish(), Math.max(1, units));
			}
		},
	};
}
type Recorder = ReturnType<typeof recorder>;

/** Where each level of a scan over so many elements begins, and how long it is. */
function levelsOf(count: number): { readonly at: number; readonly count: number }[] {
	const levels = [{ at: 0, count }];
	for (let last = levels[0]!; last.count > BLOCK; last = levels.at(-1)!)
		levels.push({ at: last.at + last.count, count: Math.ceil(last.count / BLOCK) });
	return levels;
}
const levelBytes = (count: number) =>
	4 * levelsOf(count).reduce((sum, level) => sum + level.count, 0);
function scan(to: Recorder, buffer: GpuBuffer, count: number) {
	const levels = levelsOf(count);
	for (let k = 0; k + 1 < levels.length; k++)
		to.add('scanUp', [buffer], levels[k + 1]!.count, levels[k]!.count, {
			count: levels[k]!.count,
			from: levels[k]!.at,
			to: levels[k + 1]!.at,
		});
	for (let k = levels.length - 1; k >= 0; k--)
		to.add('scanDown', [buffer], Math.ceil(levels[k]!.count / BLOCK), levels[k]!.count, {
			count: levels[k]!.count,
			from: levels[k]!.at,
			to: levels[k + 1]?.at ?? 0,
		});
}

export type LinksInput = {
	/** Each chunk's point and patch, then volumes of fog. */
	readonly list: Uint32Array;
	readonly chunks: number;
	readonly airs: number;
	/** The patch at each place. */
	readonly patchAt: Uint32Array;
	/** Area that one step of weight of each patch stands for. */
	readonly steps: Float32Array;
	/** Five words for each run that the host weighs: `ResidentRays.links`. */
	readonly dimmed: Uint32Array | null;
	/** No more runs than this. */
	readonly most: number;
	/** An assembly before this one, and for each patch the row that it was in it, or `NO_ROW`. */
	readonly before?: { readonly links: LinkBuffers; readonly rowOf: Uint32Array } | null;
	readonly held: {
		readonly points: GpuBuffer;
		readonly ways: GpuBuffer;
		readonly rays: GpuBuffer;
		readonly odds: GpuBuffer;
	};
};

/** `null` where the rays name a patch that is not there. */
export async function assembleLinks(
	device: GpuDevice,
	kernels: OperatorKernels,
	own: OperatorScope,
	/** For the links, which outlast this. */
	keep: OperatorScope,
	/** For what the next assembly may go by, which may go on its own; `null` to keep nothing. */
	spare: OperatorScope | null,
	/** For what is only needed for a while. */
	open: () => OperatorScope & { close(): void },
	input: LinksInput,
	checkpoint: () => Promise<void>,
): Promise<
	(Omit<OwnLinks, 'held'> & { readonly links: LinkBuffers; readonly keptRows: number }) | null
> {
	const { chunks, most, held, airs } = input;
	const n = input.steps.length;
	const bits = Math.max(1, Math.ceil(Math.log2(n)));
	if (bits > 16) return null;
	const to = recorder(device, kernels, own);
	const first = open();
	try {
		return await assemble();
	} finally {
		first.close();
	}
	async function assemble() {
		const send = () => to.send(checkpoint);
		const few = (count: number, by = 64) => Math.ceil(count / by);

		// What each patch saw, chunk by chunk.
		const [list, patchAt, steps] = await first.filled(input.list, input.patchAt, input.steps);
		const [used] = await own.filled(new Uint32Array(2));
		const [runs] = await first.make([16 * Math.max(1, most)]);
		const bound = [held.points, held.ways, list!, held.rays, held.odds, patchAt!, used!, runs!];
		for (let from = 0; from < chunks; from += 4096)
			to.add('emitRuns', bound, Math.min(4096, chunks - from), 64 * Math.min(4096, chunks - from), {
				bits,
				room: most,
				airs,
				air: 2 * chunks,
				spare0: input.dimmed ? 1 : 0,
				from,
			});
		await send();
		const [there, astray] = new Uint32Array(await own.read(used!, 8));
		const told = (input.dimmed?.length ?? 0) / 5;
		const count = there! + told;
		if (astray || count > most) return null;
		if (told) {
			const added = new Uint32Array(4 * told);
			for (let i = 0; i < told; i++) {
				const [from, to_, ...steps] = input.dimmed!.subarray(5 * i, 5 * i + 5);
				added.set([((from! << bits) | to_!) >>> 0, ...steps], 4 * i);
			}
			device.queue.writeBuffer(runs!, 16 * there!, added);
		}

		// Both directions of every pair side by side.
		const both = 2 * count;
		const blocks = Math.ceil(both / BLOCK);
		const [one, two, digits, marks, starts] = await first.make([
			8 * Math.max(1, both),
			8 * Math.max(1, both),
			Math.max(4, levelBytes(16 * blocks)),
			levelBytes(both + 1),
			4 * (both + 1),
		]);
		const [rows] = await keep.make([levelBytes(n + 1)]);
		to.add('pairKeys', [runs!, one!], few(count), count, { count, bits });
		let [from, into] = [one!, two!];
		for (let shift = 0; shift < 2 * bits; shift += DIGIT) {
			to.add('countDigits', [from, digits!], blocks, both, { count: both, shift });
			scan(to, digits!, 16 * blocks);
			to.add('moveDigits', [from, digits!, into], blocks, 8 * both, { count: both, shift });
			[from, into] = [into, from];
		}
		to.add('markLinks', [from, marks!, starts!], few(both + 1), both, { count: both });
		scan(to, marks!, both + 1);
		to.add('listLinks', [from, marks!, starts!], few(both + 1), both, { count: both });
		await send();
		const encoder = device.createCommandEncoder();
		const [last] = await own.make([4]);
		encoder.copyBufferToBuffer(marks!, 4 * both, last!, 0, 4);
		device.queue.submit([encoder.finish()]);
		const links = new Uint32Array(await own.read(last!, 4))[0]!;

		const [pairs, gives] = await keep.make([8 * Math.max(1, links), 16 * Math.max(1, links)]);
		const [seen, mean, budget, scaleA, scaleB, logs, off, stats] = await own.make([
			16 * Math.max(1, links),
			16 * Math.max(1, links),
			16 * n,
			16 * n,
			16 * n,
			32 * n,
			16 * n,
			8,
		]);
		to.add(
			'sumLinks',
			[from, runs!, starts!, steps!, pairs!, seen!, mean!, rows!],
			few(links),
			both,
			{ count: links, bits },
		);
		scan(to, rows!, n + 1);
		to.add('sumRows', [rows!, seen!, budget!, scaleA!, logs!], few(n), links, { patches: n });
		await send();
		first.close();

		// The parts that do not touch, each named by its first row.
		const patches = { patches: n };
		const [labelsA, labelsB, bad, sizes, past] = await own.make([
			16 * n,
			16 * n,
			4 * n,
			12 * n,
			16 * n,
		]);
		let [labels, renamed] = [labelsB!, labelsA!];
		const naming = (a: GpuBuffer, b: GpuBuffer) => [rows!, pairs!, mean!, budget!, a, b, stats!];
		to.add('beginLabels', naming(labels, renamed), few(n), n, patches);
		[labels, renamed] = [renamed, labels];
		for (let changed = 1; changed; ) {
			for (let k = 0; k < ROUNDS; k++) {
				if (k === ROUNDS - 1) {
					await send();
					device.queue.writeBuffer(stats!, 0, new Uint32Array(2));
				}
				to.add('labelRows', naming(labels, renamed), few(n), links, patches);
				[labels, renamed] = [renamed, labels];
			}
			await send();
			changed = new Uint32Array(await own.read(stats!, 8))[0]!;
		}
		const parts = new Uint32Array(await own.read(labels, 16 * n));
		const finding = [off!, logs!, labels, budget!, past!, stats!, sizes!, bad!];
		to.add('countParts', finding, few(n), n, patches);

		// Scales, until every row gives what it saw or no more comes of it. Parts that are as they
		// were keep the scales they came to then, which are those they would come to again.
		let [scale, next] = [scaleA!, scaleB!];
		let keptRows = 0;
		const before = input.before;
		if (before?.links.settled) {
			const { patches: m, count: l, rows: oldRows, pairs: oldPairs, settled } = before.links;
			const brief = open();
			const [words, old, changed] = await brief.make([
				4 * (n + m + 1 + 2 * l),
				16 * (l + 3 * m),
				16 * n + 4,
			]);
			device.queue.writeBuffer(words!, 0, before.rowOf);
			const copy = device.createCommandEncoder();
			copy.copyBufferToBuffer(oldRows, 0, words!, 4 * n, 4 * (m + 1));
			copy.copyBufferToBuffer(oldPairs, 0, words!, 4 * (n + m + 1), 8 * l);
			copy.copyBufferToBuffer(settled.mean, 0, old!, 0, 16 * l);
			copy.copyBufferToBuffer(settled.budget, 0, old!, 16 * l, 16 * m);
			copy.copyBufferToBuffer(settled.scale, 0, old!, 16 * (l + m), 16 * m);
			copy.copyBufferToBuffer(settled.off, 0, old!, 16 * (l + 2 * m), 16 * m);
			device.queue.submit([copy.finish()]);
			const sizes = { patches: n, count: m, room: l };
			const same = [rows!, pairs!, mean!, budget!, labels, words!, old!, changed!];
			to.add('sameRows', same, few(n), links, sizes);
			const starting = [labels, words!, old!, changed!, scale, next, off!, budget!];
			to.add('startRows', starting, few(n), n, sizes);
			await send();
			keptRows = new Uint32Array(await own.read(changed!, 4, 16 * n))[0]!;
			brief.close();
		}
		const [loud] = await own.make([16 * n]);
		let taken = 0;
		let left = Infinity;
		for (let look = 0; look < LOOKS && left; look++) {
			for (let k = 0; k < STEPS; k++) {
				to.add(
					'balanceRows',
					[rows!, pairs!, mean!, budget!, scale, next, logs!, off!],
					few(n),
					links,
					patches,
				);
				[scale, next] = [next, scale];
			}
			taken += STEPS;
			await send();
			device.queue.writeBuffer(stats!, 0, new Uint32Array(2));
			device.queue.writeBuffer(loud!, 0, new Uint32Array(4 * n));
			const still = [off!, logs!, labels, budget!, past!, loud!, next, scale];
			to.add('loudRows', still, few(n), n, patches);
			to.add('stillRows', still, few(n), n, patches);
			to.add('countOff', finding, few(n), n, { ...patches, spare0: 1 });
			await send();
			left = new Uint32Array(await own.read(stats!, 8))[0]!;
			if (left && look + 1 < LOOKS) {
				device.queue.writeBuffer(stats!, 0, new Uint32Array(2));
				to.add('countOff', finding, few(n), n, patches);
			}
		}
		// The scales that were judged, not those of the step that judged them.
		const judged = next;

		const [hold, given] = await own.make([16 * n, 48 * n]);
		to.add('giveLinks', [pairs!, mean!, judged, gives!], few(links), links, { count: links });
		const components: PartReport[] = [];
		to.add('markOff', finding, few(n), n, patches);
		await send();
		const scales = async () => new Float32Array(await own.read(logs!, 32 * n));
		let found = new Uint32Array(0);
		for (let room = 4096; ; ) {
			const brief = open();
			try {
				const [there] = await brief.make([16 * room]);
				device.queue.writeBuffer(used!, 0, new Uint32Array(2));
				const bounds = [rows!, pairs!, mean!, budget!, labels, bad!, used!, there!];
				to.add('takeOff', bounds, few(n), links, { patches: n, room });
				await send();
				const all = new Uint32Array(await own.read(used!, 8))[0]!;
				if (all > room) {
					room = all;
					continue;
				}
				if (all) found = new Uint32Array(await brief.read(there!, 16 * all));
				break;
			} finally {
				brief.close();
			}
		}
		const start = performance.now();
		const { put, refined } = await balanceOff(found, n, scales, components, checkpoint);
		const host = {
			rows: (found.length - put.length) / 4,
			links: put.length / 4,
			bytes: found.byteLength + put.byteLength,
			milliseconds: performance.now() - start,
		};
		for (let at = 0; at < put.length; at += 4 * PUT_MOST) {
			const brief = open();
			try {
				const some = put.subarray(at, at + 4 * PUT_MOST);
				const [changes] = await brief.filled(some);
				const count = some.length / 4;
				to.add('putLinks', [changes!, gives!], few(count, 256), count, { count });
				await send();
			} finally {
				brief.close();
			}
		}

		// What the next assembly compares with, and goes on from where nothing changed.
		// Includes FP64-refined components that settled on the host so unaffected parts are retained.
		let settled: LinkBuffers['settled'] = null;
		const room =
			spare && links
				? await spare.make([16 * links, 16 * n, 16 * n, 16 * n]).catch(() => null)
				: null;
		if (room) {
			const [meanKept, budgetKept, scaleKept, offKept] = room;
			const copy = device.createCommandEncoder();
			copy.copyBufferToBuffer(mean!, 0, meanKept!, 0, 16 * links);
			copy.copyBufferToBuffer(budget!, 0, budgetKept!, 0, 16 * n);
			copy.copyBufferToBuffer(judged, 0, scaleKept!, 0, 16 * n);
			copy.copyBufferToBuffer(off!, 0, offKept!, 0, 16 * n);
			device.queue.submit([copy.finish()]);
			if (refined.length) {
				const brief = open();
				try {
					const [changes] = await brief.filled(refined);
					const count = refined.length / 8;
					to.add('putScales', [changes!, scaleKept!, offKept!], few(count), count, { count });
					await send();
				} finally {
					brief.close();
				}
			}
			settled = { mean: meanKept!, budget: budgetKept!, scale: scaleKept!, off: offKept! };
		}

		const guard = [rows!, pairs!, budget!, seen!, gives!, hold!, given!];
		to.add('holdRows', guard, few(n), links, patches);
		to.add('guardRows', guard, few(n), links, patches);
		await send();
		const hostBalancedAll = host.links >= links && links > 0;
		const balanceSlack = hostBalancedAll ? 0 : DEVICE_BALANCE_SLACK;
		return {
			count: links,
			links: {
				patches: n,
				count: links,
				rows: rows!,
				pairs: pairs!,
				gives: gives!,
				settled,
				balanceSlack,
			},
			keptRows,
			rows: new Float32Array(await own.read(given!, 48 * n)),
			parts,
			steps: taken,
			off: left,
			host,
			components,
		};
	}
}

export type LinkBuffers = {
	readonly patches: number;
	readonly count: number;
	readonly rows: GpuBuffer;
	readonly pairs: GpuBuffer;
	readonly gives: GpuBuffer;
	/** What the next assembly may keep the scales of unchanged parts by. */
	readonly settled: {
		readonly mean: GpuBuffer;
		readonly budget: GpuBuffer;
		readonly scale: GpuBuffer;
		readonly off: GpuBuffer;
	} | null;
	/** Certified relative entry perturbation bound for device balance vs FP64 balance. */
	readonly balanceSlack?: number;
};
export const NO_ROW = 0xffffffff;
/** What a solve leaves for the next one of the same links. */
export type SolveMemory = {
	/** The vectors of `SOLVE_ROWS`. */
	readonly v: GpuBuffer;
	readonly stats: GpuBuffer;
	/** What the weight is for, how far one step shrinks an error, and the greatest weight. */
	weighed: { readonly passes: Float64Array; readonly q: number; readonly most: number } | null;
	/** The solution there, and which of the last two vectors has it. */
	last: { readonly x: Float64Array; readonly slot: number } | null;
};
export const SOLVE_VECTORS = 5;
/** Terms of the weight, as in `diffuse/solve.ts`. */
const TERMS = 64;
/** Steps between two looks at the residual, and how many a solve gets before the host takes over. */
const SOLVE_STEPS = 16;
const MOST_STEPS = 512;
/** What is left of the residual after so many steps where they no longer help. */
const STUCK = 0.95;
/** Steps of the bound by patch between two looks, and how many looks it gets. */
const BOUND_STEPS = 32;
const BOUND_LOOKS = 8;

const same = (a: Float64Array, b: Float64Array) =>
	a === b || (a.length === b.length && a.every((v, i) => Object.is(v, b[i])));

/**
 * Plain steps to the fixed point, which lose nothing to the order of rows. The proof is that of
 * `diffuse/solve.ts`: a residual weighed by w bounds the error, for any w that a step shrinks. Both
 * sides of it are rounded up by what sums of 32 bits can be off, so it holds for these links as
 * they are. It is settled only where the error of every patch, however dim and far from the
 * source, is proved to be within tolerance of its own light. `null` where no weight shrinks or a
 * number is none.
 */
export async function solveLinks(
	device: GpuDevice,
	kernels: OperatorKernels,
	own: OperatorScope,
	{ patches, count, rows, pairs, gives, balanceSlack = 0 }: LinkBuffers,
	memory: SolveMemory,
	{ passes, b, x0, grey, tolerance, checkpoint }: LinkSolve,
): Promise<LinkSolution | null> {
	const n = patches;
	const { v, stats } = memory;
	const to = recorder(device, kernels, own);
	const send = () => to.send(checkpoint);
	const [far] = await own.make([48 * n]);
	const bound = [rows, pairs, gives, v, stats, far!];
	const groups = Math.ceil(n / 64);
	const put = (slot: number, values: Float64Array | null) => {
		const four = new Float32Array(4 * n);
		if (values) for (let i = 0; i < n; i++) four.set(values.subarray(3 * i, 3 * i + 3), 4 * i);
		else four.fill(1);
		device.queue.writeBuffer(v, 16 * n * slot, four);
	};
	const bits = (value: number) => new Uint32Array(Float32Array.of(value).buffer)[0]!;
	const uniforms = {
		patches: n,
		room: bits(balanceSlack),
		spare1: grey ? 1 : 0,
		spare2: bits(tolerance),
	};
	const step = (name: Name, from = 0, into = 0) =>
		to.add(name, bound, groups, name === 'peakRows' ? n : count, {
			...uniforms,
			from: n * from,
			to: n * into,
		});
	const clear = () => device.queue.writeBuffer(stats, 0, new Uint32Array(8));
	/** Narrows the bound of each patch from the global one. The greatest of them, and patches over theirs. */
	async function byPatch(of: number, over: number) {
		let [from, into] = [1, 2];
		to.add('boundStart', bound, groups, n, { ...uniforms, spare0: bits(over), to: n * from });
		let [most, left] = [Infinity, n];
		for (let look = 0; look < BOUND_LOOKS && left; look++) {
			for (let k = 0; k < BOUND_STEPS; k++) {
				step('boundRows', from, into);
				[from, into] = [into, from];
			}
			device.queue.writeBuffer(stats, 24, new Uint32Array(2));
			step('boundLook', from, of);
			await send();
			const seen = await own.read(stats, 8, 24);
			const was = left;
			[most, left] = [new Float32Array(seen)[0]!, new Uint32Array(seen)[1]!];
			// No fewer rows over: what is left of the bound is residual, which more steps of this keep.
			if (left >= was) break;
		}
		return { most, left };
	}

	if (!memory.weighed || !same(memory.weighed.passes, passes)) {
		memory.weighed = memory.last = null;
		put(0, passes);
		put(2, null);
		put(3, null);
		clear();
		for (let k = 1; k < TERMS; k++) step('weighRows', k % 2 ? 3 : 4, k % 2 ? 4 : 3);
		step('limitRows');
		await send();
		const [q, most] = new Float32Array(await own.read(stats, 32)).subarray(4, 6);
		if (!(q! < 1) || !(most! < Infinity)) return null;
		memory.weighed = { passes, q: q!, most: most! };
	}
	const { q, most } = memory.weighed;
	put(1, b);
	let slot = memory.last?.slot ?? 3;
	if (!x0 || memory.last?.x !== x0) put(slot, x0 ?? b);
	memory.last = null;
	let peakOfB = 0;
	for (const value of b) peakOfB = Math.max(peakOfB, value);
	let before = Infinity;
	for (let steps = 0; ; ) {
		clear();
		step('peakRows', slot);
		step('lookRows', slot);
		await send();
		const seen = await own.read(stats, 32);
		const [weighed, residual, peak] = new Float32Array(seen);
		const loose = new Uint32Array(seen)[3]!;
		if (!(weighed! < Infinity && peak! < Infinity)) return null;
		const error = (most * weighed!) / (1 - q);
		let settled = error <= tolerance * Math.max(peak!, peakOfB, 1e-30) && !loose;
		// Rounding is all that is left to see: more steps say no more.
		const stuck = weighed! > STUCK * before;
		let proved = error;
		if (settled) {
			// Rounded up, so that the start is above the fixed point it narrows to.
			const by = await byPatch(slot, (weighed! / (1 - q)) * 1.00001);
			settled = by.left === 0;
			proved = Math.min(error, by.most);
		}
		before = weighed!;
		if (settled || stuck || steps >= MOST_STEPS) {
			// The light comes to the host once, when it is final: nothing has been sent since.
			const four = new Float32Array(await own.read(v, 16 * n, 16 * n * slot));
			const x = Float64Array.from(
				{ length: 3 * n },
				(_, k) => four[4 * Math.floor(k / 3) + (k % 3)]!,
			);
			memory.last = { x, slot };
			return { x, residual: residual!, bound: proved, q, steps, settled };
		}
		for (let k = 0; k < SOLVE_STEPS; k++) {
			const into = slot === 3 ? 4 : 3;
			step('stepRows', slot, into);
			slot = into;
		}
		steps += SOLVE_STEPS;
	}
}

type PartReport = BalanceComponent & { readonly channel: number };

/** Sweeps on until links no longer change; `null` where that proves nothing of the budgets. */
async function goOn(
	input: BalanceInput,
	scale: Float64Array,
	balanced: (input: BalanceInput) => Promise<Balance>,
): Promise<Balance | null> {
	const { rowPtr, col, mean, available, n } = input;
	let before: Float64Array | null = null;
	for (let sweeps = 0; sweeps < BALANCE_SWEEPS; sweeps += MORE_SWEEPS) {
		if (scale.some((s) => !(s > 0 && s < Infinity))) return null;
		const now = await balanced({ ...input, start: { scale, sweeps: MORE_SWEEPS } });
		const { components } = now.report;
		if (components.every(({ outcome }) => outcome === 'settled')) return now;
		if (now.power.some((power) => power !== 0)) return null;
		const gives = new Float64Array(mean.length);
		let [most, moved] = [0, 0];
		for (let i = 0; i < n; i++) {
			if (!(available[i]! > 0)) continue;
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) {
				gives[e] = mean[e]! * now.scale[i]! * now.scale[col[e]!]!;
				most = Math.max(most, gives[e]!);
				moved = Math.max(moved, before ? Math.abs(gives[e]! - before[e]!) : Infinity);
			}
		}
		if (moved < STILL * most)
			return components.every(({ outcome }) => outcome === 'settled' || outcome === 'infeasible')
				? now
				: null;
		before = gives;
		scale = now.scale.map((s) => s || 1);
	}
	return null;
}

/**
 * Balances parts in 64 bits, and says what each of their links then exchanges. Small ones begin as
 * the reference does. A large one goes on from the scales of the device: where it settles, or some
 * of its rows prove that it cannot, those are where the reference ends too. Without either it begins
 * anew and has every sweep.
 */
async function balanceOff(
	found: Uint32Array,
	n: number,
	logs: () => Promise<Float32Array>,
	components: PartReport[],
	checkpoint: () => Promise<void>,
): Promise<{ readonly put: Uint32Array<ArrayBuffer>; readonly refined: Uint32Array<ArrayBuffer> }> {
	const floats = new Float32Array(found.buffer, found.byteOffset, found.length);
	const out: number[] = [];
	const refinedByRow = new Map<number, { mask: number; scales: [number, number, number] }>();
	const bits = new Uint32Array(1);
	const float = new Float32Array(bits.buffer);
	const balanced = async (input: BalanceInput) => {
		const steps = balanceSteps(input, new Pacer());
		let step = steps.next();
		while (!step.done) {
			await checkpoint();
			step = steps.next();
		}
		return step.value;
	};
	for (let c = 0; c < 3; c++) {
		const available = new Float64Array(n);
		const own: number[] = [];
		for (let at = 0; at < found.length; at += 4) {
			if (found[at + 2]! >>> 24 !== c) continue;
			if (found[at] === NO_LINK) available[found[at + 1]!] = floats[at + 3]!;
			else own.push(at);
		}
		own.sort((a, b) => found[a]! - found[b]!);
		const rowPtr = new Int32Array(n + 1);
		for (const at of own) rowPtr[found[at + 1]! + 1]!++;
		for (let i = 0; i < n; i++) rowPtr[i + 1]! += rowPtr[i]!;
		const col = Int32Array.from(own, (at) => found[at + 2]! & 0xffffff);
		const mean = Float64Array.from(own, (at) => floats[at + 3]!);
		const { member, groups } = balanceComponents({ n, rowPtr, col, mean, available });
		for (const large of [false, true]) {
			const there = (i: number) => member[i]! >= 0 && groups[member[i]!]!.length >= LARGE === large;
			if (!groups.some((group) => group.length >= LARGE === large)) continue;
			const input = {
				n,
				rowPtr,
				col,
				mean,
				available: available.map((a, i) => (there(i) ? a : 0)),
			};
			let balance: Balance | null = null;
			if (large) {
				const by = await logs();
				const scale = Float64Array.from({ length: n }, (_, i) => 2 ** by[8 * i + 4 + c]!);
				balance = await goOn(input, scale, balanced);
			}
			balance ??= await balanced(input);
			const rowSum = new Float64Array(n);
			for (const [e, at] of own.entries()) {
				const [i, j] = [found[at + 1]!, col[e]!];
				if (!there(i)) continue;
				const ex = exchanged(balance, mean[e]!, Math.min(i, j), Math.max(i, j));
				rowSum[i]! += ex;
				float[0] = ex;
				out.push(found[at]!, c, bits[0]!, 0);
			}
			// Freeze FP64-refined components whose rows all converged with finite positive scales, so
			// unaffected components can be retained on the next edit with zero sweeps or host fallback.
			for (const group of groups) {
				if (group.length >= LARGE !== large) continue;
				let ok = true;
				for (const i of group) {
					const s = balance.scale[i]!;
					const avail = available[i]!;
					if (
						!(s > 0 && Number.isFinite(s)) ||
						balance.power[i] !== 0 ||
						Math.abs(rowSum[i]! - avail) > 1e-5 * avail
					) {
						ok = false;
						break;
					}
				}
				if (!ok) continue;
				for (const i of group) {
					let entry = refinedByRow.get(i);
					if (!entry) {
						entry = { mask: 0, scales: [0, 0, 0] };
						refinedByRow.set(i, entry);
					}
					entry.mask |= 1 << c;
					entry.scales[c] = balance.scale[i]!;
				}
			}
			for (const one of balance.report.components) components.push({ ...one, channel: c });
		}
	}
	const refined: number[] = [];
	for (const [row, { mask, scales }] of refinedByRow) {
		refined.push(row, mask, 0, 0);
		for (let c = 0; c < 3; c++) {
			float[0] = scales[c]!;
			refined.push(bits[0]!);
		}
		refined.push(0);
	}
	return { put: Uint32Array.from(out), refined: Uint32Array.from(refined) };
}

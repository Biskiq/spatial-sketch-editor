/**
 * G4 C1e · assembles and balances the D1 operator on the device, from rays that stay there. Only
 * parts of the exchange that did not settle come to the host, which balances them in 64 bits and
 * says what becomes of them (`diffuse/balance.ts`). The device never damps, joins or drops a part.
 */
import { folded, groupsOf } from '../gpu-view/folding';
import { type BalanceComponent, balanceSteps, exchanged } from '../diffuse/balance';
import { WEIGHT_STEP } from '../diffuse/exchange';
import type { LinkSolution, LinkSolve, OwnLinks } from '../diffuse/resident-rays';
import { Pacer } from '../diffuse/pacer';
import { createPacer, type Pace } from '../gpu-view/batches';
import {
	COMPUTE,
	MAP_READ,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
} from '../gpu-view/device';
import {
	BALANCE_ROWS,
	BLOCK,
	BOUND_SCALES,
	COMMON_LINKS,
	CLOSE_PARTS,
	COUNT_DIGITS,
	EMIT_RUNS,
	FIND_LINKS,
	FIND_OFF,
	FREEZE_PARTS,
	GIVE_FINE,
	GIVE_LINKS,
	GUARD_ROWS,
	HOLD_ROWS,
	KEEP_LINKS,
	LABEL_ROWS,
	MEND_ROWS,
	MOVE_DIGITS,
	OPERATOR_UNIFORMS,
	OPEN_ROWS,
	PAIR_KEYS,
	PUT_LINKS,
	SAME_ROWS,
	SCAN,
	SLOWEST_MEND,
	SOLVE_ROWS,
	START_ROWS,
	SUM_LINKS,
	SUM_ROWS,
	TAKE_OFF,
	TRY_FINE,
} from './wgsl/resident-operator';

/**
 * A row rests once what it gives is this close to its budget, as a share of it, and the logarithm of
 * its scale has moved no more than `REST` since the last look. That ends the steps and proves nothing:
 * what the scales are worth is for `BOUND_SCALES` to say.
 */
const DEVICE_BALANCE_TOLERANCE = 2e-6;
const REST = 5e-6;
/** The host balances parts of fewer rows than this: there it costs next to nothing. */
const FEW = 64;
/** Links that go back to the device at a time. */
const PUT_MOST = 65_536;
/** Steps between two looks at how far rows are off, and how many looks a part gets. */
const STEPS = 32;
const LOOKS = 5;
/** Corrections of the scales in two halves, Chebyshev steps towards each, and how often all that is done. */
const MENDS = 2;
const MEND_STEPS = 24;
const MEND_LOOKS = 2;
/** Steps towards the bound of the scales between two looks, and how many looks it gets. */
const BOUND_WALKS = 6;
const BOUND_WALK_LOOKS = 4;
/** The bits of a one: what kernels in two halves are not told while they are compiled. */
const ONE = 0x3f800000;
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
	sumRows: [SUM_ROWS, 'rrrwww'],
	balanceRows: [BALANCE_ROWS, 'rrrrrwww'],
	countParts: [FIND, 'rrrrwwww'],
	countOff: [FIND, 'rrrrwwww'],
	markOff: [FIND, 'rrrrwwww'],
	loudRows: [FREEZE, 'wrrrrwrw'],
	stillRows: [FREEZE, 'wrrrrwrw'],
	sameRows: [SAME_ROWS, 'rrrrrrrw'],
	startRows: [START_ROWS, 'rrww'],
	keepLinks: [KEEP_LINKS, 'rrrrrwww'],
	beginLabels: [LABEL_ROWS, 'rrrrrww'],
	labelRows: [LABEL_ROWS, 'rrrrrww'],
	takeOff: [TAKE_OFF, 'rrrrrrww'],
	giveLinks: [GIVE_LINKS, 'rrrw'],
	putLinks: [PUT_LINKS, 'rw'],
	openRows: [OPEN_ROWS, 'rrrrrww'],
	misfit: [MEND_ROWS, 'rrrrrww'],
	mendRows: [MEND_ROWS, 'rrrrrww'],
	mended: [MEND_ROWS, 'rrrrrww'],
	giveFine: [GIVE_FINE, 'rrrw'],
	tryFine: [TRY_FINE, 'rw'],
	commonLinks: [COMMON_LINKS, 'rrrrrw'],
	askBound: [BOUND_SCALES, 'rrrrrww'],
	walkOnce: [BOUND_SCALES, 'rrrrrww'],
	walkTwice: [BOUND_SCALES, 'rrrrrww'],
	unbound: [CLOSE_PARTS, 'rwwww'],
	closeRows: [CLOSE_PARTS, 'rwwww'],
	leaveRows: [CLOSE_PARTS, 'rwwww'],
	holdRows: [HOLD_ROWS, 'rrrrrww'],
	guardRows: [GUARD_ROWS, 'rrrrrww'],
	weighRows: [SOLVE_ROWS, 'rrrwwwr'],
	limitRows: [SOLVE_ROWS, 'rrrwwwr'],
	stepRows: [SOLVE_ROWS, 'rrrwwwr'],
	peakRows: [SOLVE_ROWS, 'rrrwwwr'],
	lookRows: [SOLVE_ROWS, 'rrrwwwr'],
	boundStart: [SOLVE_ROWS, 'rrrwwwr'],
	boundRows: [SOLVE_ROWS, 'rrrwwwr'],
	boundLook: [SOLVE_ROWS, 'rrrwwwr'],
} as const;
type Name = keyof typeof KERNELS;
export type OperatorKernels = {
	readonly [name in Name]: { readonly pipeline: GpuPipeline; readonly layout: unknown };
} & {
	/** Whether numbers in two halves are what they should be here. Where not, the host balances all. */
	readonly fine: boolean;
};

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
	const kernels = Object.fromEntries(made) as unknown as OperatorKernels;
	return { ...kernels, fine: await keepsHalves(device, kernels) };
}

/** Sums and products of numbers whose rounding 64 bits hold in full, against what the device makes of them. */
async function keepsHalves(device: GpuDevice, kernels: OperatorKernels): Promise<boolean> {
	const count = 64;
	const asked = new Float32Array(8 * count);
	let seed = 7;
	for (let k = 0; k < asked.length; k++) {
		seed = Number((BigInt(seed) * 48271n) % 2147483647n);
		// All 24 bits in use, and up to eight powers of two apart.
		if (k % 4 < 3) asked[k] = (1 + seed / 2 ** 31) * 2 ** (seed % 9) * (seed & 16 ? 1 : -1);
	}
	const size = 64 * count;
	const { storage, from, to, read, uniform } = USAGE;
	const buffers = [
		device.createBuffer({ size: 4 * OPERATOR_UNIFORMS.length, usage: uniform | to }),
		device.createBuffer({ size: asked.byteLength, usage: storage | to }),
		device.createBuffer({ size, usage: storage | from }),
		device.createBuffer({ size, usage: read | to }),
	] as const;
	try {
		const words = new Uint32Array(OPERATOR_UNIFORMS.length);
		words[OPERATOR_UNIFORMS.indexOf('count')] = count;
		words[OPERATOR_UNIFORMS.indexOf('spare2')] = ONE;
		device.queue.writeBuffer(buffers[0], 0, words);
		device.queue.writeBuffer(buffers[1], 0, asked);
		const { pipeline, layout } = kernels.tryFine;
		const entries = buffers
			.slice(0, 3)
			.map((buffer, binding) => ({ binding, resource: { buffer } }));
		const encoder = device.createCommandEncoder();
		const pass = encoder.beginComputePass();
		pass.setPipeline(pipeline);
		pass.setBindGroup(0, device.createBindGroup({ layout, entries }));
		pass.dispatchWorkgroups(...groupsOf(count, device));
		pass.end();
		encoder.copyBufferToBuffer(buffers[2], 0, buffers[3], 0, size);
		device.queue.submit([encoder.finish()]);
		await buffers[3].mapAsync(MAP_READ, 0, size);
		const told = new Float32Array(buffers[3].getMappedRange(0, size));
		for (let i = 0; i < count; i++)
			for (let c = 0; c < 3; c++) {
				const [a, b] = [asked[8 * i + c]!, asked[8 * i + 4 + c]!];
				const at = (k: number) => told[16 * i + 4 * k + c]! + told[16 * i + 4 * k + 4 + c]!;
				if (at(0) !== a + b || at(2) !== a * b) return false;
			}
		return true;
	} finally {
		for (const buffer of buffers) buffer.destroy();
	}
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
			if (groups > device.limits.maxComputeWorkgroupsPerDimension ** 2)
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
					pass.dispatchWorkgroups(...folded(groups, device));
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
	/** Area that each patch covers, and the share of it that a ray of weight one stands for. */
	readonly covered: Float64Array;
	readonly shares: Float64Array;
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
	const n = input.covered.length;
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
		const [list, patchAt] = await first.filled(input.list, input.patchAt);
		const [steps] = await own.filled(
			halves(Float64Array.from(input.covered, (area, i) => area * input.shares[i]! * WEIGHT_STEP)),
		);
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
				count: Math.min(4096, chunks - from),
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

		const [pairs, gives, room] = await keep.make([
			8 * Math.max(1, links),
			16 * Math.max(1, links),
			16 * n,
		]);
		const [counts, mean, budget, scaleA, scaleB, logs, off, stats] = await own.make([
			16 * Math.max(1, links),
			16 * Math.max(1, links),
			32 * n,
			16 * n,
			16 * n,
			32 * n,
			16 * n,
			8,
		]);
		to.add(
			'sumLinks',
			[from, runs!, starts!, steps!, pairs!, counts!, mean!, rows!],
			few(links),
			both,
			{ count: links, patches: n, bits, spare2: ONE },
		);
		scan(to, rows!, n + 1);
		const summing = [rows!, counts!, steps!, budget!, scaleA!, logs!];
		to.add('sumRows', summing, few(n), links, { patches: n, spare2: ONE });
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
		// were give over what they did then, which is what they would come to again.
		let [scale, next] = [scaleA!, scaleB!];
		let keptRows = 0;
		let openRows = n;
		const before = input.before;
		let words: GpuBuffer | null = null;
		if (before?.links.settled) {
			const { patches: m, count: l, rows: oldRows, pairs: oldPairs, settled } = before.links;
			[words] = (await own.make([4 * (n + m + 1 + 2 * l)])) as [GpuBuffer];
			const brief = open();
			const [old, changed] = await brief.make([16 * (l + m), 16 * n + 8]);
			device.queue.writeBuffer(words, 0, before.rowOf);
			const copy = device.createCommandEncoder();
			copy.copyBufferToBuffer(oldRows, 0, words, 4 * n, 4 * (m + 1));
			copy.copyBufferToBuffer(oldPairs, 0, words, 4 * (n + m + 1), 8 * l);
			copy.copyBufferToBuffer(settled.counts, 0, old!, 0, 16 * l);
			copy.copyBufferToBuffer(settled.budget, 0, old!, 16 * l, 16 * m);
			device.queue.submit([copy.finish()]);
			const sizes = { patches: n, count: m, room: l };
			const same = [rows!, pairs!, counts!, budget!, labels, words, old!, changed!];
			to.add('sameRows', same, few(n), links, sizes);
			to.add('startRows', [labels, budget!, changed!, off!], few(n), n, sizes);
			await send();
			const told = new Uint32Array(await own.read(changed!, 8, 16 * n));
			[keptRows, openRows] = [told[0]!, told[1]!];
			brief.close();
		}
		const [loud] = await own.make([16 * n]);
		let taken = 0;
		let left = Infinity;
		if (!openRows) left = 0;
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
		const proof = { walks: 0, bytes: 0, milliseconds: 0 };
		if (openRows) {
			to.add('markOff', finding, few(n), n, { ...patches, spare1: kernels.fine ? 0 : 1 });
			await send();
			const start = performance.now();
			if (kernels.fine) await boundScales();
			proof.milliseconds = performance.now() - start;
		}
		const components: PartReport[] = [];
		let found = new Uint32Array(0);
		for (let room = 4096; openRows; ) {
			const brief = open();
			try {
				const [there] = await brief.make([16 * room]);
				device.queue.writeBuffer(used!, 0, new Uint32Array(2));
				const bounds = [rows!, pairs!, counts!, budget!, labels, bad!, used!, there!];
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
		const { put, rows: rowsThere } = await balanceOff(found, input, components, checkpoint);
		const host = {
			rows: rowsThere,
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

		// What the next assembly compares with.
		let settled: LinkBuffers['settled'] = null;
		const kept = spare && links ? await spare.make([16 * links, 16 * n]).catch(() => null) : null;
		if (kept) {
			const [countsKept, budgetKept] = kept;
			const copy = device.createCommandEncoder();
			copy.copyBufferToBuffer(counts!, 0, countsKept!, 0, 16 * links);
			copy.copyBufferToBuffer(budget!, 0, budgetKept!, 0, 16 * n);
			device.queue.submit([copy.finish()]);
			settled = { counts: countsKept!, budget: budgetKept! };
		}

		const holding = [rows!, gives!, budget!, labels, bad!, hold!, room!];
		to.add('holdRows', holding, few(n), links, patches);
		if (words && keptRows) {
			const { gives: gave, room: had } = before!.links;
			const keeping = [rows!, words, gave, had, off!, gives!, hold!, room!];
			to.add('keepLinks', keeping, few(n), links, patches);
		}
		const guard = [rows!, pairs!, counts!, steps!, hold!, gives!, given!];
		to.add('guardRows', guard, few(n), links, patches);
		await send();
		return {
			count: links,
			links: {
				patches: n,
				count: links,
				rows: rows!,
				pairs: pairs!,
				gives: gives!,
				room: room!,
				settled,
			},
			keptRows,
			rows: new Float32Array(await own.read(given!, 48 * n)),
			parts,
			steps: taken,
			off: left,
			proof,
			host,
			components,
		};

		/** Brings the scales to the balance in full, proves how near they are, and leaves to the host parts without a proof. */
		async function boundScales() {
			const brief = open();
			try {
				const [work, fine, overlap] = await brief.make([80 * n, 32 * n, 16 * Math.max(1, links)]);
				const all = { patches: n, count: links, spare2: ONE };
				to.add('openRows', [budget!, labels, off!, bad!, judged, work!, fine!], few(n), n, all);
				const mending = [rows!, pairs!, mean!, budget!, gives!, fine!, work!];
				// Each link goes through those of both its rows.
				const met = links * Math.max(1, Math.ceil((2 * links) / n));
				const walking = [rows!, pairs!, gives!, budget!, overlap!, work!, stats!];
				let left = 1;
				for (let look = 0; look < MEND_LOOKS && left; look++) {
					for (let k = 0; k < MENDS; k++) mend(mending, all);
					to.add('giveFine', [pairs!, mean!, fine!, gives!], few(links), links, all);
					to.add('misfit', mending, few(n), links, { ...all, spare0: 1, to: 3 * n });
					to.add(
						'commonLinks',
						[rows!, pairs!, gives!, budget!, work!, overlap!],
						few(links),
						met,
						all,
					);
					to.add('askBound', walking, few(n), links, patches);
					let turn = { patches: n, from: 4 * n, to: 3 * n };
					let able = 1;
					for (let walks = 0; walks < BOUND_WALK_LOOKS && able && left; walks++) {
						for (let k = 0; k < BOUND_WALKS; k++) {
							if (k === BOUND_WALKS - 1) {
								await send();
								device.queue.writeBuffer(stats!, 0, new Uint32Array(2));
							}
							turn = { ...turn, from: turn.to, to: turn.from };
							to.add('walkOnce', walking, few(n), links, turn);
							to.add('walkTwice', walking, few(n), links, turn);
						}
						device.queue.writeBuffer(loud!, 0, new Uint32Array(n));
						const closing = [labels, work!, loud!, room!, stats!];
						to.add('unbound', closing, few(n), n, turn);
						to.add('closeRows', closing, few(n), n, turn);
						await send();
						proof.walks += BOUND_WALKS;
						proof.bytes += 8;
						[able, left] = new Uint32Array(await own.read(stats!, 8)) as unknown as [
							number,
							number,
						];
					}
				}
				to.add('leaveRows', [labels, work!, bad!, room!, stats!], few(n), n, patches);
				await send();
			} finally {
				brief.close();
			}
		}
		/** One correction of the scales: Chebyshev steps for rates between `SLOWEST_MEND` and 2. */
		function mend(mending: readonly GpuBuffer[], all: Step['uniforms']) {
			let [from, into] = [3 * n, 4 * n];
			to.add('misfit', mending, few(n), links, { ...all, to: from });
			const [middle, half] = [1 + SLOWEST_MEND / 2, 1 - SLOWEST_MEND / 2];
			let rho = half / middle;
			let [along, step] = [0, 1 / middle];
			for (let k = 0; k < MEND_STEPS; k++) {
				const by = { ...all, spare0: bitsOf(along), spare1: bitsOf(step) };
				to.add('mendRows', mending, few(n), links, { ...by, from, to: into });
				[from, into] = [into, from];
				const next = 1 / ((2 * middle) / half - rho);
				[along, step, rho] = [next * rho, (2 * next) / half, next];
			}
			to.add('mended', mending, few(n), n, { ...all, from });
		}
	}
}
/** Numbers as their nearest of 32 bits, and after all of them what those leave. */
function halves(values: Float64Array): Float32Array {
	const out = new Float32Array(2 * values.length);
	for (const [i, value] of values.entries()) {
		out[i] = value;
		out[values.length + i] = value - out[i]!;
	}
	return out;
}
const bitsOf = (value: number) => new Uint32Array(Float32Array.of(value).buffer)[0]!;

export type LinkBuffers = {
	readonly patches: number;
	readonly count: number;
	readonly rows: GpuBuffer;
	readonly pairs: GpuBuffer;
	readonly gives: GpuBuffer;
	/**
	 * Of each row and colour: the logarithm of what a link gives is within the sum of both its rows of
	 * that of the balance in 64 bits.
	 */
	readonly room: GpuBuffer;
	/** What the next assembly tells unchanged parts by. */
	readonly settled: { readonly counts: GpuBuffer; readonly budget: GpuBuffer } | null;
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
 * sides of it are rounded up by what sums of 32 bits can be off and by how far each link may be from
 * the balance in full, so it holds for the operator in 64 bits, not just for these links. It is settled only where the error of every patch, however dim and far from the
 * source, is proved to be within tolerance of its own light. `null` where no weight shrinks or a
 * number is none.
 */
export async function solveLinks(
	device: GpuDevice,
	kernels: OperatorKernels,
	own: OperatorScope,
	{ patches, count, rows, pairs, gives, room }: LinkBuffers,
	memory: SolveMemory,
	{ passes, b, x0, grey, tolerance, checkpoint }: LinkSolve,
): Promise<LinkSolution | null> {
	const n = patches;
	const { v, stats } = memory;
	const to = recorder(device, kernels, own);
	const send = () => to.send(checkpoint);
	const [far] = await own.make([48 * n]);
	const bound = [rows, pairs, gives, v, stats, far!, room];
	const groups = Math.ceil(n / 64);
	const put = (slot: number, values: Float64Array | null) => {
		const four = new Float32Array(4 * n);
		if (values) for (let i = 0; i < n; i++) four.set(values.subarray(3 * i, 3 * i + 3), 4 * i);
		else four.fill(1);
		device.queue.writeBuffer(v, 16 * n * slot, four);
	};
	const uniforms = {
		patches: n,
		spare1: grey ? 1 : 0,
		spare2: bitsOf(tolerance),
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
		to.add('boundStart', bound, groups, n, { ...uniforms, spare0: bitsOf(over), to: n * from });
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

/** The steps of a word pair of `TAKE_OFF`. */
const stepsOf = (found: Uint32Array, at: number) =>
	(found[at + 2]! >>> 18) * 2 ** 32 + found[at + 3]!;

/**
 * Balances parts in 64 bits, from the steps that their rays add up to and not from areas of 32, just
 * as `operatorSteps` does. So what each link then gives is that of the reference, held to the budgets
 * like it, and is off by no more than 32 bits hold.
 */
async function balanceOff(
	found: Uint32Array,
	{ covered, shares }: Pick<LinksInput, 'covered' | 'shares'>,
	components: PartReport[],
	checkpoint: () => Promise<void>,
): Promise<{ readonly put: Uint32Array<ArrayBuffer>; readonly rows: number }> {
	const n = covered.length;
	let there = 0;
	const bits = new Uint32Array(1);
	const float = new Float32Array(bits.buffer);
	const out: number[] = [];
	const channels = [0, 1, 2].map((c) => {
		const own: number[] = [];
		for (let at = 0; at < found.length; at += 4)
			if (((found[at + 2]! >>> 16) & 3) === c) own.push(at);
		return own.sort((a, b) => found[a]! - found[b]!);
	});
	let before: ({ readonly own: readonly number[] } & Awaited<ReturnType<typeof balanced>>) | null =
		null;
	for (const [c, own] of channels.entries()) {
		if (!own.length) continue;
		// Colours that see alike are balanced once.
		const alike =
			before?.own.length === own.length &&
			own.every((at, k) => {
				const then = before!.own[k]!;
				return found[at] === found[then] && stepsOf(found, at) === stepsOf(found, then);
			});
		if (!alike) before = { own, ...(await balanced(own)) };
		for (const [k, at] of own.entries()) out.push(found[at]!, c, before!.put[k]!, 0);
		there += before!.rows;
		for (const one of before!.components) components.push({ ...one, channel: c });
	}
	return { put: Uint32Array.from(out), rows: there };

	async function balanced(own: readonly number[]) {
		const saw = new Map<number, number>();
		const hits = new Float64Array(n);
		for (const at of own) {
			const steps = stepsOf(found, at);
			saw.set(found[at + 1]! * n + (found[at + 2]! & 0xffff), steps);
			hits[found[at + 1]!]! += steps * WEIGHT_STEP;
		}
		const area = (i: number, j: number) =>
			covered[i]! * ((saw.get(i * n + j) ?? 0) * WEIGHT_STEP) * shares[i]!;
		// A row that saw nothing is not among those that came, but counts until the first sweep has
		// taken it: those that link to it say so.
		const all = own.map((at) => [found[at + 1]!, found[at + 2]! & 0xffff] as const);
		for (const [i, j] of [...all]) if (!hits[j]) all.push([j, i]);
		all.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
		const rowPtr = new Int32Array(n + 1);
		for (const [i] of all) rowPtr[i + 1]!++;
		for (let i = 0; i < n; i++) rowPtr[i + 1]! += rowPtr[i]!;
		const col = Int32Array.from(all, ([, j]) => j);
		const mean = Float64Array.from(all, ([i, j]) => 0.5 * (area(i, j) + area(j, i)));
		const available = hits.map((sum, i) => covered[i]! * (sum * shares[i]!));
		const steps = balanceSteps({ n, rowPtr, col, mean, available }, new Pacer());
		let step = steps.next();
		while (!step.done) {
			await checkpoint();
			step = steps.next();
		}
		const { report, ...scales } = step.value;
		const hold = new Float64Array(n).fill(1);
		for (let i = 0; i < n; i++) {
			let sum = 0;
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++)
				sum += exchanged(scales, mean[e]!, i, col[e]!);
			if (sum > 0) hold[i] = available[i]! / sum;
		}
		const given = new Float64Array(n);
		const put: number[] = [];
		for (let i = 0; i < n; i++) {
			// Only rows that came have links to send back, which ascend as those that came do.
			if (!(hits[i]! > 0)) continue;
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) {
				const j = col[e]!;
				// In one order, so that both directions of a link round alike.
				const all = exchanged(scales, mean[e]!, Math.min(i, j), Math.max(i, j));
				const gone = all * Math.min(1, hold[i]!, hold[j]!);
				given[i]! += gone;
				float[0] = gone;
				put.push(bits[0]!);
			}
			const part = report.member[i]!;
			if (part >= 0) report.components[part]!.missing += available[i]! - given[i]!;
		}
		const rows = hits.reduce((sum, one) => sum + (one > 0 ? 1 : 0), 0);
		return { put, rows, components: report.components };
	}
}

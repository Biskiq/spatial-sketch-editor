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
import type { OwnLinks } from '../diffuse/resident-rays';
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
	GIVE_LINKS,
	GUARD_ROWS,
	LABEL_ROWS,
	MOVE_DIGITS,
	OPERATOR_UNIFORMS,
	PAIR_KEYS,
	PUT_LINKS,
	SCAN,
	SUM_LINKS,
	SUM_ROWS,
	TAKE_OFF,
} from './wgsl/resident-operator';

/**
 * A row settled once what it gives is this close to its budget, as a share of it. Sums of 32 bits
 * reach a few parts in ten million; the solve is to be right to one in a thousand.
 */
export const DEVICE_BALANCE_TOLERANCE = 5e-6;
/** How far the logarithm of a scale may have moved since the last look. */
const REST = 2e-5;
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
	beginLabels: [LABEL_ROWS, 'rrrrrww'],
	labelRows: [LABEL_ROWS, 'rrrrrww'],
	takeOff: [TAKE_OFF, 'rrrrrrww'],
	giveLinks: [GIVE_LINKS, 'rrrw'],
	putLinks: [PUT_LINKS, 'rw'],
	holdRows: [GUARD_ROWS, 'rrrrwww'],
	guardRows: [GUARD_ROWS, 'rrrrwww'],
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
	read(from: GpuBuffer, bytes: number): Promise<ArrayBuffer>;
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
	/** No more runs than this. */
	readonly most: number;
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
	/** For what is only needed for a while. */
	open: () => OperatorScope & { close(): void },
	input: LinksInput,
	checkpoint: () => Promise<void>,
): Promise<OwnLinks | null> {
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
	async function assemble(): Promise<OwnLinks | null> {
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
				from,
			});
		await send();
		const [count, astray] = new Uint32Array(await own.read(used!, 8));
		if (astray || count! > most) return null;

		// Both directions of every pair side by side.
		const both = 2 * count!;
		const blocks = Math.ceil(both / BLOCK);
		const [one, two, digits, marks, starts] = await first.make([
			8 * Math.max(1, both),
			8 * Math.max(1, both),
			Math.max(4, levelBytes(16 * blocks)),
			levelBytes(both + 1),
			4 * (both + 1),
		]);
		const [rows] = await own.make([levelBytes(n + 1)]);
		to.add('pairKeys', [runs!, one!], few(count!), count!, { count: count!, bits });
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

		const [pairs, seen, mean, budget, scaleA, scaleB, logs, off, stats] = await own.make([
			8 * Math.max(1, links),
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
		const finding = [off!, logs!, labels, budget!, past!, stats!, sizes!, bad!];
		to.add('countParts', finding, few(n), n, patches);

		// Scales, until every row gives what it saw or no more comes of it.
		let [scale, next] = [scaleA!, scaleB!];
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

		const [gives, hold, given] = await own.make([16 * Math.max(1, links), 16 * n, 48 * n]);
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
		const put = await balanceOff(found, n, scales, components, checkpoint);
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
		const guard = [rows!, pairs!, budget!, seen!, gives!, hold!, given!];
		to.add('holdRows', guard, few(n), links, patches);
		to.add('guardRows', guard, few(n), links, patches);
		await send();
		const [ends, gone, rowsGiven] = await Promise.all([
			own.read(pairs!, 8 * Math.max(1, links)),
			own.read(gives!, 16 * Math.max(1, links)),
			own.read(given!, 48 * n),
		]);
		return {
			count: links,
			ends: new Uint32Array(ends).subarray(0, 2 * links),
			gives: new Float32Array(gone).subarray(0, 4 * links),
			rows: new Float32Array(rowsGiven),
			steps: taken,
			off: left,
			host,
			components,
		};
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
): Promise<Uint32Array<ArrayBuffer>> {
	const floats = new Float32Array(found.buffer, found.byteOffset, found.length);
	const out: number[] = [];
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
			for (const [e, at] of own.entries()) {
				const [i, j] = [found[at + 1]!, col[e]!];
				if (!there(i)) continue;
				float[0] = exchanged(balance, mean[e]!, Math.min(i, j), Math.max(i, j));
				out.push(found[at]!, c, bits[0]!, 0);
			}
			for (const one of balance.report.components) components.push({ ...one, channel: c });
		}
	}
	return Uint32Array.from(out);
}

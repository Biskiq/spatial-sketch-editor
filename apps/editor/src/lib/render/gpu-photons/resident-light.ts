/**
 * G4 · the light of a solve from what was traced to what is shown, on the Canvas GPU.
 *
 * Photons, gathered samples and planar cohorts are kept as exact 64-bit integers, by replicate. Here
 * they become densities, are reconstructed, and end as one page of values for each source. Eye paths
 * and the diffuse solve read those pages. What comes back to the CPU are sums over many cells: flux,
 * the objectives of the plan, the noise of the field and what the reconstruction checked.
 *
 * A page has rows only for cells that have light. Those that an edit leaves alone stay in the rows of
 * the solve before, which both pages then share, and only the parts of the field whose light or whose
 * operator is another are reconstructed. Which these are is told by digests of the integers.
 */
import { groupsOf } from '../gpu-view/folding';
import { helmert } from '../g4/ws6-field-noise';
import { WS6_MASS_RELATIVE_TOLERANCE, WS6_PCG_RESIDUAL_GUARD } from '../g4/ws6-reconstruction';
import type { ResidentPhotonLight } from '../g4/solve-help';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import {
	hasRoom,
	MAP_READ,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
} from '../gpu-view/device';
import { createFaults, keepOpening } from '../gpu-view/faults';
import { letGo } from '../gpu-view/let-go';
import { diffPageDirectories, NO_PLACE, type ResidentPageDirectory } from '../g4/resident-pages';
import {
	ANEW,
	cellsThen,
	DIGEST,
	onlyParts,
	type PartLight,
	placesInParts,
	planField,
	SAME,
	sameParts,
	SECOND,
	type SomeParts,
	statesOf,
} from './kept-field';
import { createResidentFieldGpuOps, type ResidentFieldGpuOps } from './resident-field-gpu';
import {
	PART_WORDS,
	splitF64ToDf,
	type GpuNeumannLaneCheck,
	type GpuNeumannReconstructor,
	type PackedGpuNeumannOperator,
} from './resident-reconstruct-gpu';
import {
	DARK_POWER,
	LISTED,
	MOMENT_LANES,
	PAGE,
	POWER_WORDS,
	RESIDENT_LIGHT_WGSL,
} from './wgsl/resident-light';

const OWNER = 'gpu-resident-light';
const NONE = 0xffffffff;
/** The lane of a moment that is its power, and what says that a page has it already. */
const POWER = 3;
const POWER_IN_PAGE = 0xfffffffe;
/** Moments reconstructed at a time: all at once would double what a solve needs beside its pages. */
const LANES_TOGETHER = 20;
const ONE = 0x3f800000;
/** Kinds of light that draw apart from one another. */
const [PHOTONS, GATHERED, PLANAR, KINDS] = [0, 1, 2, 3];
const SLOT_WORDS = 6;
const RW = USAGE.storage | USAGE.from | USAGE.to;
/** Lanes of the field whose components are told of one by one: the light as it is added up. */
const TOLD = 3;
/** Lights before this one that it may go on from: there are those of ordinary and of all light, and an undo. */
const RECENT = 4;
/**
 * Lights that stay after everybody let go of them, as long as there is room. A World publishes a
 * first light and then the finished one, and the next first light goes on from the first.
 */
const STAYING = 2;
/** What it takes to reconstruct a light again. */
const REMAKE_MS = 1000;
/** With more cells than this to be solved anew, all of them go together: cutting them out saves nothing. */
const MOST_CUT = 3 / 4;
/** Digests are of different kinds of light, which must not pass for one another. */
const [OF_PHOTONS, OF_DIRECT, OF_REFLECTED, OF_PLANAR, OF_MOMENTS, OF_GATHERED, OF_SHOWN] = [
	0, 1, 2, 3, 4, 5, 6,
];

/** Integers of light in a buffer: `at` and the strides count values of two words. */
type Part = {
	readonly buffer: GpuBuffer;
	readonly at: number;
	readonly quantum: number;
	/** Samples of each replicate, or roots. */
	readonly counts: readonly number[];
	/** It is power on a cell, and not yet its density. */
	readonly power: boolean;
};
/** Immutable per-cell provenance for a gathered plane block. */
export type GatheredProvenance = {
	/** Returns the immutable `(originToken, slotIndex)` for `cell`, or `null` if unproved. */
	readonly cellOwner: (cell: number) => { readonly token: object; readonly slot: number } | null;
};
export type GatheredParts = {
	readonly direct: Part;
	/** Light that a mirror sent, which is always the receiver's own. */
	readonly reflected: Part | null;
	/** Of all replicates together; `counts` has one entry. */
	readonly moments: Part | null;
	/** Mean radiance that cells show, where `seen`; of all replicates together. */
	readonly shown: Part | null;
	/** Eye paths sample its direct light for themselves. */
	readonly seen: boolean;
	/** Optional immutable per-cell provenance for canonical reuse verification. */
	readonly provenance?: GatheredProvenance;
};

export type ResidentSourceLight = {
	readonly sourceId: string;
	readonly photons: readonly Pick<ResidentPhotonLight, 'kept' | 'settled' | 'rootsPerReplicate'>[];
	readonly gathered: GatheredParts | null;
	readonly planar: {
		/** `[replicate][cell][channel]`, two words each. */
		readonly words: Uint32Array;
		readonly quanta: ArrayLike<number>;
		readonly draws: number;
	} | null;
	/** Density of moments that the CPU made, `[cell][lane]`, for the cells that have some. */
	readonly extraMoments: { readonly cells: Uint32Array; readonly values: Float64Array } | null;
	readonly fieldOperator: PackedGpuNeumannOperator;
	readonly momentOperator: PackedGpuNeumannOperator;
};

/** Cells whose light is asked for together, of one channel. */
export type LightSlot = {
	readonly cells: ArrayLike<number>;
	readonly channel: number;
	/** Which objective it belongs to, for the largest mean, and what its sums are multiplied by. */
	readonly objective?: number;
	readonly perArea?: number;
};
/** Slots at the front whose sums come here whole. */
const TOTALS = 3;

export type SourceTallies = {
	/** `[slot][replicate]`: means over the roots or samples of each. Only the first three slots, unless asked. */
	readonly photons: Float64Array;
	readonly gathered: Float64Array | null;
	readonly planar: Float64Array | null;
	/** Variance of the mean of every slot, all three together: they draw apart from one another. */
	readonly variance: Float32Array;
	/** The largest mean of gathered light of each objective, times its `perArea`. */
	readonly gatheredScale: Float32Array;
};

/** Rows of solved light, `PAGE.stride` values each, which the pages of several Worlds may share. */
type Run = {
	readonly buffer: GpuBuffer;
	readonly rows: number;
	/** How many lights hold it. */
	readonly holders: number;
	hold(): void;
	/** A promise where that was the last one: of when its memory is free. */
	letGo(): Promise<unknown> | null;
};
/** Lightweight immutable provenance for a source's inputs (no retained GPU buffer references). */
type SourceProvenance = {
	readonly replicates: number;
	readonly cells: number;
	readonly photons: readonly {
		readonly cellOwner?: (cell: number) => { readonly runId: number; readonly slot: number };
		readonly rootsPerReplicate: number;
		readonly settledByCell: ReadonlyMap<number, readonly number[]> | null;
	}[];
	readonly gathered: {
		readonly directBuf: WeakRef<GpuBuffer>;
		readonly directAt: number;
		readonly reflectedBuf: WeakRef<GpuBuffer> | null;
		readonly reflectedAt: number;
		readonly momentsBuf: WeakRef<GpuBuffer> | null;
		readonly momentsAt: number;
		readonly shownBuf: WeakRef<GpuBuffer> | null;
		readonly shownAt: number;
		readonly seen: boolean;
		readonly provenance?: GatheredProvenance;
	} | null;
	readonly planar: {
		readonly words: Uint32Array;
		readonly quanta: readonly number[];
		readonly draws: number;
	} | null;
};
/** What a page came of, for the solve after it. */
type Origin = {
	readonly operators: readonly [field: PackedGpuNeumannOperator, moments: PackedGpuNeumannOperator];
	/** Light of the field, of the moments and that is shown as it is. */
	readonly lights: readonly [PartLight, PartLight, PartLight];
	/** Immutable provenance of each input family for canonical reuse confirmation. */
	readonly provenance: SourceProvenance;
	/** `[lane][component][PART_WORDS]` of the first lanes of the field. */
	readonly told: Float32Array;
	/** Power of the moments by component. */
	readonly powers: Uint32Array;
};
/** The solved light of one source, which nobody changes. */
export type LightPage = {
	readonly runs: readonly [first: Run | null, second: Run];
	/** Of each cell its row in the first run, with `SECOND` in the second; `NO_PLACE` for a dark one. */
	readonly places: Uint32Array;
	readonly placed: GpuBuffer;
	/** Of the three lanes of irradiance. */
	readonly checks: readonly GpuNeumannLaneCheck[];
	readonly origin: Origin;
};
/** Squares of the noise of all light that shares an operator, by component. */
type KeptNoise = {
	readonly operator: PackedGpuNeumannOperator;
	readonly sources: readonly (readonly [
		sourceId: string,
		light: PartLight,
		provenance: SourceProvenance,
	])[];
	readonly squares: Float64Array;
};
type Recent = {
	readonly light: ResidentLight;
	readonly names: readonly string[];
	readonly areasM2: ArrayLike<number>;
	readonly directory?: ResidentPageDirectory;
	readonly noises: readonly KeptNoise[];
	readonly failed?: () => boolean;
};
/** Cells by what a solve did for them, once for each source. */
export type LightWork = {
	/** Cells whose field, and whose moments, were reconstructed. */
	readonly field: number;
	readonly moments: number;
	/** Rows that stayed where they were, rows that were written, and cells without a row. */
	readonly kept: number;
	readonly written: number;
	readonly dark: number;
	/** Cells whose noise was reconstructed, once for each operator. */
	readonly noise: number;
};

export type ResidentLight = {
	readonly device: GpuDevice;
	readonly cells: number;
	readonly pages: ReadonlyMap<string, LightPage>;
	readonly tallies: ReadonlyMap<string, SourceTallies>;
	/** Irradiance of all sources at the gains of the solve, three values a cell. */
	readonly irradiance: GpuBuffer;
	/** Relative RMS noise of the field; `null` when it was not asked for. */
	readonly noise: number | null;
	readonly work: LightWork;
	readonly bytes: number;
	readonly gone: boolean;
	/** Nobody holds it but whoever asks. */
	readonly alone: boolean;
	hold(): void;
	/** A promise where that was the last one: of when its memory is free. */
	letGo(): Promise<unknown> | null;
	/** Writes the cells of a view into its buffer. */
	show(view: {
		readonly target: GpuBuffer;
		readonly cellsAt: number;
		readonly bandsAt: number;
		/** Of each cell its row or `NONE`, whether it is matte, and its code. */
		readonly cells: Uint32Array;
		readonly matte: Float32Array;
		readonly bandWorth: Float32Array;
		readonly gains: Readonly<Record<string, number>>;
		/** Whether `target` has been let go of meanwhile: nothing may name it after that. */
		readonly gone: () => boolean;
	}): Promise<boolean>;
	/** What sampled light has the cells show, of all sources: three values a cell; `null` once let go. */
	readonly shown: GpuBuffer | null;
	/** A few cells of every page, one after the other. */
	readCells(rows: readonly number[]): Promise<ReadonlyMap<string, Float32Array> | null>;
	/** Has the pages go along when this World leaves its Canvas: `read` finds them after that. */
	takeAlong(): void;
	/** The same pages under other gains, with sums of its own. It holds the pages until it is let go. */
	regained(gains: Readonly<Record<string, number>>): Promise<ResidentLight | null>;
	/** The same, brought to the CPU. */
	readShown(): Promise<Float32Array | null>;
	/** Light on every cell of all sources, for whoever checks what the GPU made of it: three values a cell. */
	readIrradiance(): Promise<Float32Array | null>;
	/** Brings a page to the CPU: only for what the CPU has to finish itself. */
	read(sourceId: string): Promise<Float32Array | null>;
};

export type ResidentLightSolver = {
	solve(input: {
		/** The name of each cell, by which the next World finds it. */
		readonly names: readonly string[];
		readonly areasM2: ArrayLike<number>;
		/** Optional unified immutable page directory shared with photons and gathers. */
		readonly directory?: ResidentPageDirectory;
		readonly replicates: number;
		/** Whether a channel of the light may be less than nothing. */
		readonly signed: readonly boolean[];
		readonly sources: readonly ResidentSourceLight[];
		readonly slots: readonly LightSlot[];
		/** Brings the sums of all slots, for somebody who studies them. */
		readonly whole?: boolean;
		readonly noise: boolean;
		readonly stopped: () => boolean;
		/**
		 * Whether the GPU has reported a fault since the light of `sources` was begun. It is asked again
		 * whenever a later solve could go on from this one, so it must outlive that light.
		 */
		readonly failed?: () => boolean;
	}): Promise<ResidentLight | { readonly refused: string } | null>;
	/** Lets go of the lights whose sources failed after all, and goes on from none of them. */
	dropFailed(): void;
	readonly status: () => {
		readonly mappedBytes: number;
		readonly mapCount: number;
		/** Of all solves so far. */
		readonly work: LightWork;
	};
	/** Lets go of the lights that nobody else holds. */
	clear(): void;
};

const KERNELS = [
	'digest',
	'pick',
	'carry',
	'raise',
	'tally',
	'spread',
	'findPeak',
	'fillPage',
	'squares',
	'squaresOfAll',
	'blend',
	'show',
] as const;
type Kernel = (typeof KERNELS)[number];

export async function createResidentLightSolver(
	device: GpuDevice,
	everywhere: ResidentFieldGpuOps,
	reconstructor: GpuNeumannReconstructor,
	capacity?: OpticalCapacity,
): Promise<ResidentLightSolver> {
	const module = device.createShaderModule({ code: RESIDENT_LIGHT_WGSL });
	const made = await Promise.all(
		KERNELS.map((entryPoint) =>
			device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }),
		),
	);
	const pipelines = Object.fromEntries(KERNELS.map((name, i) => [name, made[i]!])) as Record<
		Kernel,
		GpuPipeline
	>;
	let mapped = { mappedBytes: 0, mapCount: 0 };
	let worked: LightWork = { field: 0, moments: 0, kept: 0, written: 0, dark: 0, noise: 0 };
	let recent: Recent[] = [];
	const staying: {
		readonly id: string;
		readonly light: ResidentLight;
		readonly runs: readonly Run[];
	}[] = [];
	let serial = 0;
	/** Raised by each teardown: a solve that began before it must not have its light stay. */
	let cleared = 0;
	const clear = () => {
		cleared++;
		recent = [];
		while (staying.length) void dropStaying(staying[0]!);
	};
	void device.lost.then(clear);
	/** A fault may be reported only after a light was solved and kept. */
	const dropFailed = () => {
		const bad = new Set(recent.filter(({ failed }) => failed?.()).map(({ light }) => light));
		if (bad.size === 0) return;
		recent = recent.filter(({ light }) => !bad.has(light));
		for (const one of [...staying]) if (bad.has(one.light)) void dropStaying(one);
	};

	function dropStaying(one: (typeof staying)[number]): Promise<unknown> | null {
		const at = staying.indexOf(one);
		if (at < 0) return null;
		staying.splice(at, 1);
		capacity?.unregisterCache(one.id);
		return one.light.letGo();
	}
	/** Holds a new light until there are later ones, or something else has need of the room. */
	function stay(light: ResidentLight, runs: readonly Run[]) {
		light.hold();
		const one = { id: `${OWNER}:${++serial}`, light, runs };
		staying.push(one);
		const beside = light.bytes - runs.reduce((sum, { buffer }) => sum + buffer.size, 0);
		/** Rows go with the last light that holds them. */
		const freed = (gone: ReadonlySet<string>) => {
			const going = staying.filter((own) => own === one || (gone.has(own.id) && own.light.alone));
			return runs
				.filter((run) => going.filter((own) => own.runs.includes(run)).length === run.holders)
				.reduce((sum, { buffer }) => sum + buffer.size, beside);
		};
		capacity?.registerCache({
			id: one.id,
			owner: OWNER,
			bytes: { gpu: light.bytes, cpu: 0 },
			frees: (gone) => ({ gpu: freed(gone), cpu: 0 }),
			recomputeCostMs: REMAKE_MS,
			yields: true,
			isPinned: () => !light.alone,
			evict: () => dropStaying(one) ?? undefined,
		});
		while (staying.length > STAYING) void dropStaying(staying[0]!);
	}

	/** Buffers and groups of one piece of work, let go together. */
	function workshop() {
		const buffers: GpuBuffer[] = [];
		const objects: unknown[] = [];
		const leases: (CapacityLease | null)[] = [];
		return {
			buffers,
			/** `null` without the room for them. */
			async make(sizes: readonly number[], usage: number = RW): Promise<GpuBuffer[] | null> {
				const whole = sizes.map((size) => Math.max(16, 4 * Math.ceil(size / 4)));
				const gpu = whole.reduce((sum, size) => sum + size, 0);
				// What is read back is copied out of the buffer that it comes in.
				const cpu = usage & USAGE.read ? gpu : 0;
				const lease = capacity?.reserve(OWNER, { gpu, cpu }, 'job-scratch') ?? null;
				if (capacity && !lease) return null;
				leases.push(lease);
				const mine: GpuBuffer[] = [];
				const ok = await hasRoom(device, () => {
					for (const size of whole) {
						const label = usage & USAGE.read ? `${OWNER}:read` : OWNER;
						const buffer = device.createBuffer({ size, usage, label });
						mine.push(buffer);
						buffers.push(buffer);
					}
				});
				return ok ? mine : null;
			},
			/** One dispatch of `count` invocations with uniforms of its own. */
			run(
				kernel: Kernel,
				words: Uint32Array,
				bound: Readonly<Record<number, GpuBuffer>>,
				count: number,
			) {
				const uniform = device.createBuffer({
					size: Math.max(16, words.byteLength),
					usage: USAGE.uniform | USAGE.to,
				});
				buffers.push(uniform);
				device.queue.writeBuffer(uniform, 0, words);
				const pipeline = pipelines[kernel];
				const group = device.createBindGroup({
					layout: pipeline.getBindGroupLayout(0),
					entries: [
						{ binding: 0, resource: { buffer: uniform } },
						...Object.entries(bound).map(([binding, buffer]) => ({
							binding: Number(binding),
							resource: { buffer },
						})),
					],
				});
				objects.push(group);
				const enc = device.createCommandEncoder();
				const pass = enc.beginComputePass();
				pass.setPipeline(pipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(...groupsOf(count, device));
				pass.end();
				device.queue.submit([enc.finish()]);
			},
			clear(...cleared: GpuBuffer[]) {
				const enc = device.createCommandEncoder();
				for (const buffer of cleared) enc.clearBuffer(buffer, 0, buffer.size);
				device.queue.submit([enc.finish()]);
			},
			// Buffers are destroyed immediately; host staging mappings end here while GPU bytes stay until retirement.
			close: () => letGo(device, { buffers, objects, leases, hostGone: true }),
		};
	}
	type Workshop = ReturnType<typeof workshop>;

	/** The beginnings of buffers, one after the other. */
	async function readBytes(
		shop: Workshop,
		parts: readonly (readonly [GpuBuffer, number])[],
	): Promise<ArrayBuffer | null> {
		const bytes = parts.reduce((sum, [, size]) => sum + size, 0);
		const back = await shop.make([bytes], USAGE.read | USAGE.to);
		if (!back) return null;
		const enc = device.createCommandEncoder();
		let at = 0;
		for (const [from, size] of parts) {
			if (size) enc.copyBufferToBuffer(from, 0, back[0]!, at, size);
			at += size;
		}
		device.queue.submit([enc.finish()]);
		await back[0]!.mapAsync(MAP_READ, 0, bytes);
		const out = back[0]!.getMappedRange(0, bytes).slice(0);
		back[0]!.unmap();
		mapped = { ...mapped, mappedBytes: mapped.mappedBytes + bytes, mapCount: mapped.mapCount + 1 };
		return out;
	}
	const readPairs = async (shop: Workshop, from: GpuBuffer, count: number) => {
		const bytes = await readBytes(shop, [[from, 8 * count]]);
		return bytes && pairsOf(bytes, 0, count);
	};

	return {
		status: () => ({ ...mapped, work: worked }),
		clear,
		dropFailed,
		async solve({
			names,
			areasM2,
			directory,
			replicates,
			signed,
			sources,
			slots,
			whole = false,
			noise,
			stopped,
			failed,
		}) {
			const ops = everywhere.scope();
			const asOf = cleared;
			const cells = areasM2.length;
			if (cells === 0 || replicates > 8) return { refused: 'light-shape' };
			const operators = sources.flatMap((s) => [s.fieldOperator, s.momentOperator]);
			if (operators.some((op) => !op.allSeriesEligible || op.cellCount !== cells))
				return { refused: 'light-operator' };
			const shop = workshop();
			const pages = new Map<string, LightPage>();
			let pageLease: CapacityLease | null = null;
			/** What all pages take beside their rows. */
			const besideBytes = 2 * cells * 12 + sources.length * Math.max(16, 4 * cells);
			const work = { field: 0, moments: 0, kept: 0, written: 0, dark: 0, noise: 0 };
			// Nobody may let go of these while pages are made of them.
			dropFailed();
			recent = recent.filter(({ light }) => !light.gone);
			const earlier = recent.map((one) => ({
				...one,
				cellThen:
					directory && one.directory
						? diffPageDirectories(one.directory, directory).cellThen
						: cellsThen(one.names, names),
			}));
			for (const { light } of earlier) light.hold();
			const placedBuffers: GpuBuffer[] = [];
			const runs: Run[] = [];
			let irradiance: GpuBuffer | null = null;
			let shownOfAll: GpuBuffer | null = null;
			const dropPages = () => {
				const gone: (Promise<unknown> | null)[] = runs.map((run) => run.letGo());
				const buffers = [...placedBuffers];
				if (irradiance) buffers.push(irradiance);
				if (shownOfAll) buffers.push(shownOfAll);
				irradiance = shownOfAll = null;
				gone.push(letGo(device, { buffers, leases: [pageLease] }));
				return Promise.all(gone);
			};
			let settled = false;
			const refuse = (refused: string) => ({ refused });
			try {
				pageLease =
					capacity?.reserve(OWNER, { gpu: besideBytes, cpu: 0 }, 'committed-optical') ?? null;
				if (capacity && !pageLease) return refuse('light-budget');
				const areaRows = new Float32Array(4 * cells);
				for (let i = 0; i < cells; i++) {
					areaRows.set(splitF64ToDf(areasM2[i]!), 4 * i);
					areaRows.set(splitF64ToDf(1 / areasM2[i]!), 4 * i + 2);
				}
				const tallied = slots.length * replicates;
				/** Sums that come here, of each kind of light of each source. */
				const kept = (whole ? slots.length : Math.min(TOTALS, slots.length)) * replicates;
				const objectives = slots.reduce((n, { objective = -1 }) => Math.max(n, objective + 1), 0);
				const [variancesAt, scalesAt] = [
					8 * kept * KINDS * sources.length,
					8 * kept * KINDS * sources.length + 4 * slots.length * sources.length,
				];
				const digestWords = ({ fieldOperator, momentOperator }: ResidentSourceLight) =>
					DIGEST * (2 * fieldOperator.compCount + momentOperator.compCount);
				const scratch = await shop.make([
					4 * Math.max(0, ...sources.map(digestWords)),
					...sources.map(({ momentOperator }) => 4 * POWER_WORDS * momentOperator.compCount),
					areaRows.byteLength,
					Math.max(replicates * 6 * 4, LANES_TOGETHER * 8) * cells,
					cells * MOMENT_LANES * 2 * 4,
					6 * cells * 8,
					LANES_TOGETHER * cells * 8,
					16,
					8 * kept * KINDS * sources.length,
					4 * slots.length * sources.length,
					4 * objectives * sources.length,
				]);
				if (!scratch) return refuse('light-budget');
				const digests = scratch[0]!;
				const powersOf = scratch.slice(1, 1 + sources.length);
				const [areas, leaf, moment, fieldLanes, momentLanes, peak, sums, variances, scales] =
					scratch.slice(1 + sources.length) as [
						GpuBuffer,
						GpuBuffer,
						GpuBuffer,
						GpuBuffer,
						GpuBuffer,
						GpuBuffer,
						GpuBuffer,
						GpuBuffer,
						GpuBuffer,
					];
				device.queue.writeBuffer(areas, 0, areaRows);

				let slotBuffer: GpuBuffer | null = null;
				if (slots.length) {
					const lists = new Map<ArrayLike<number>, number>();
					let end = SLOT_WORDS * slots.length;
					for (const { cells: list } of slots)
						if (!lists.has(list)) {
							lists.set(list, end);
							end += list.length;
						}
					const words = new Uint32Array(end);
					const weights = new Float32Array(words.buffer);
					for (const [
						i,
						{ cells: list, channel, objective = NONE, perArea = 1 },
					] of slots.entries()) {
						words.set([lists.get(list)!, list.length, channel, objective], SLOT_WORDS * i);
						weights.set(splitF64ToDf(perArea), SLOT_WORDS * i + 4);
					}
					for (const [list, at] of lists) words.set(list, at);
					const room = await shop.make([words.byteLength, tallied * 8]);
					if (!room) return refuse('light-budget');
					slotBuffer = room[0]!;
					device.queue.writeBuffer(slotBuffer, 0, words);
				}
				const tallyOut = slotBuffer && shop.buffers.at(-1)!;

				/** Adds a part to lanes of densities. */
				const raise = (
					part: Part,
					shape: {
						readonly perReplicate: number;
						readonly perCell: number;
						readonly lane?: number;
						readonly lanes: number;
					},
					target: GpuBuffer,
					into: number,
					weightOf: (r: number) => number,
				) => {
					const words = new Uint32Array(28);
					words.set([
						cells,
						shape.lanes,
						2 * (part.at + (shape.lane ?? 0)),
						part.counts.length,
						shape.perReplicate,
						shape.perCell,
						into,
						part.power ? 1 : 0,
						ONE,
					]);
					const weights = new Float32Array(words.buffer, 48, 16);
					for (let r = 0; r < part.counts.length; r++)
						weights.set(splitF64ToDf(weightOf(r) / part.quantum), 2 * r);
					shop.run('raise', words, { 1: part.buffer, 2: areas, 3: target }, cells * shape.lanes);
				};
				const byReplicate = { perReplicate: 3 * cells, perCell: 3 } as const;
				const ofMoments = { perReplicate: 0, perCell: MOMENT_LANES } as const;
				const mean = (part: Part) => {
					const all = part.counts.length;
					return (r: number) => 1 / (all * part.counts[r]!);
				};
				/** Noise of the light that shares an operator, as contrasts of the replicates. */
				const contrasts = new Map<PackedGpuNeumannOperator, GpuBuffer>();
				const noiseLanes = 3 * (replicates - 1);
				const spread = async (
					operator: PackedGpuNeumannOperator,
					part: Part,
					lane?: number,
				): Promise<boolean> => {
					let into = contrasts.get(operator);
					if (!into) {
						const room = await shop.make([noiseLanes * cells * 8]);
						if (!room) return false;
						into = room[0]!;
						shop.clear(into);
						contrasts.set(operator, into);
					}
					for (let k = 0; k < replicates - 1; k++)
						raise(
							part,
							{ ...byReplicate, lanes: lane === undefined ? 3 : 1, lane: lane ?? 0 },
							into,
							3 * k + (lane ?? 0),
							(r) => helmert(k, r) / part.counts[r]!,
						);
					return true;
				};
				/** Adds up one kind of light of a source by slot; its parts are estimated together. */
				const tallyOf = (
					parts: readonly { readonly part: Part; readonly quanta?: ArrayLike<number> }[],
					s: number,
					kind: number,
				) => {
					if (!slotBuffer || !tallyOut) return;
					for (const [k, { part, quanta }] of parts.entries()) {
						const words = new Uint32Array(16);
						words.set([
							slots.length,
							replicates,
							2 * part.at,
							cells,
							part.power ? 0 : 1,
							ONE,
							k > 0 ? 1 : 0,
						]);
						const weights = new Float32Array(words.buffer, 32, 6);
						for (let c = 0; c < 3; c++)
							weights.set(
								splitF64ToDf(1 / ((quanta?.[c] ?? part.quantum) * part.counts[0]!)),
								2 * c,
							);
						const bound = { 1: part.buffer, 2: areas, 3: slotBuffer, 4: tallyOut };
						shop.run('tally', words, bound, tallied);
					}
					const words = Uint32Array.of(
						slots.length,
						replicates,
						s * slots.length,
						s * objectives,
						kind === GATHERED ? 1 : 0,
						ONE,
						0,
						0,
					);
					new Float32Array(words.buffer).set(
						[1 / replicates, 1 / (replicates * (replicates - 1))],
						6,
					);
					const bound = { 1: tallyOut, 2: variances, 3: slotBuffer, 5: scales };
					shop.run('spread', words, bound, slots.length);
					const enc = device.createCommandEncoder();
					const to = 8 * kept * (KINDS * s + kind);
					enc.copyBufferToBuffer(tallyOut, 0, sums, to, 8 * kept);
					device.queue.submit([enc.finish()]);
				};

				const madePages = await hasRoom(device, () => {
					for (const _ of sources)
						placedBuffers.push(device.createBuffer({ size: Math.max(16, 4 * cells), usage: RW }));
					irradiance = device.createBuffer({ size: cells * 12, usage: RW });
					shownOfAll = device.createBuffer({ size: cells * 12, usage: RW });
				});
				if (!madePages) return refuse('out-of-memory');
				shop.clear(sums, variances, scales, ...powersOf);

				const placeBuffers = new Map<PackedGpuNeumannOperator, GpuBuffer>();
				/** Adds light to digests that begin at the word `into`, by the parts of this operator. */
				const digest = async (
					part: Part,
					shape: {
						readonly perReplicate: number;
						readonly perCell: number;
						readonly lane?: number;
						readonly lanes: number;
					},
					kind: number,
					operator: PackedGpuNeumannOperator,
					into: number,
				): Promise<boolean> => {
					let where = placeBuffers.get(operator);
					if (!where) {
						const room = await shop.make([8 * cells]);
						if (!room) return false;
						where = room[0]!;
						device.queue.writeBuffer(where, 0, placesInParts(operator));
						placeBuffers.set(operator, where);
					}
					const words = Uint32Array.of(
						cells,
						shape.lanes,
						2 * (part.at + (shape.lane ?? 0)),
						part.counts.length,
						shape.perReplicate,
						shape.perCell,
						kind,
						into,
					);
					shop.run('digest', words, { 1: part.buffer, 4: where, 5: digests }, cells);
					return true;
				};
				/** Reconstructs the lanes of these parts alone; says why it did not. */
				const solveParts = async (
					operator: PackedGpuNeumannOperator,
					parts: Uint32Array,
					light: GpuBuffer,
					nonnegative: readonly boolean[],
					told = 0,
				) => {
					const lanes = nonnegative.length;
					const among = parts.reduce(
						(sum, p) => sum + operator.compCellStart[p + 1]! - operator.compCellStart[p]!,
						0,
					);
					const all = among > MOST_CUT * cells;
					const some: SomeParts = onlyParts(
						operator,
						all ? Uint32Array.from({ length: operator.compCount }, (_, p) => p) : parts,
					);
					const own = workshop();
					try {
						let input = light;
						if (!some.whole) {
							const room = await own.make([some.cells.byteLength, 8 * lanes * some.cells.length]);
							if (!room) return 'light-budget';
							const [index, picked] = room as [GpuBuffer, GpuBuffer];
							device.queue.writeBuffer(index, 0, some.cells);
							const words = Uint32Array.of(cells, lanes, some.cells.length, 0);
							const bound = { 1: light, 3: picked, 4: index };
							own.run('pick', words, bound, lanes * some.cells.length);
							input = picked;
						}
						const solved = await reconstructor.reconstructLanes({
							operator: some.operator,
							gpuLightDf: input,
							laneCount: lanes,
							nonnegative,
							readback: false,
							keepOnGpu: true,
							told,
						});
						if (!solved) return 'light-budget';
						const { gpuSolvedDf, gpuLease } = solved;
						const drop = () =>
							void letGo(device, { buffers: gpuSolvedDf ? [gpuSolvedDf] : [], leases: [gpuLease] });
						if (!solved.ok || !gpuSolvedDf) {
							drop();
							return `light-check:${solved.checks.find((c) => !c.ok)?.reason}`;
						}
						const asked = new Set(parts);
						/** The cells of the parts that were asked for: where each is, its row, and its part. */
						const listed = (places: Uint32Array | null) => {
							const place = placesInParts(operator);
							const out = new Uint32Array(LISTED * among);
							let n = 0;
							for (const [k, cell] of some.cells.entries()) {
								const part = place[2 * cell]!;
								if (asked.has(part))
									out.set([k, places ? places[cell]! - SECOND : 0, part], LISTED * n++);
							}
							return out;
						};
						return {
							lanes,
							count: among,
							stride: some.cells.length,
							buffer: gpuSolvedDf,
							some,
							told: solved.parts,
							listed,
							drop,
						};
					} finally {
						own.close();
					}
				};
				type Solved = Exclude<Awaited<ReturnType<typeof solveParts>>, string>;
				/** Rounds what was solved into rows, or only finds the most power of its cells. */
				const settle = async (
					{ lanes, count, stride, buffer, listed }: Omit<Solved, 'some' | 'told' | 'drop'>,
					to: {
						readonly page: GpuBuffer;
						readonly places: Uint32Array;
						readonly into: number;
					} | null,
					powerLane: number,
					powers: GpuBuffer,
				): Promise<boolean> => {
					if (!count) return true;
					const list = listed(to?.places ?? null);
					const room = await shop.make([list.byteLength]);
					if (!room) return false;
					device.queue.writeBuffer(room[0]!, 0, list);
					const words = Uint32Array.of(count, lanes, to?.into ?? 0, powerLane, 0, stride, 0, 0);
					new Float32Array(words.buffer).set([DARK_POWER], 4);
					const bound = { 1: buffer, 2: peak, 4: room[0]!, 5: powers };
					if (to) shop.run('fillPage', words, { ...bound, 3: to.page }, count);
					else shop.run('findPeak', words, bound, count);
					return true;
				};
				const newRun = async (rows: number): Promise<Run | null> => {
					const size = Math.max(16, rows * PAGE.stride * 4);
					const lease =
						capacity?.reserve(OWNER, { gpu: size, cpu: 0 }, 'committed-optical') ?? null;
					if (capacity && !lease) return null;
					let buffer: GpuBuffer | null = null;
					let ok = false;
					try {
						ok = await hasRoom(device, () => {
							buffer = device.createBuffer({ size, usage: RW });
						});
					} catch (err) {
						void letGo(device, { buffers: buffer ? [buffer] : [], leases: [lease] });
						throw err;
					}
					if (!ok || !buffer) {
						void letGo(device, { buffers: buffer ? [buffer] : [], leases: [lease] });
						return null;
					}
					const owned = buffer;
					let holders = 1;
					const run: Run = {
						buffer: owned,
						rows,
						get holders() {
							return holders;
						},
						hold: () => void holders++,
						letGo: () =>
							--holders === 0 ? letGo(device, { buffers: [owned], leases: [lease] }) : null,
					};
					return run;
				};
				const origins: {
					readonly origin: Origin;
					readonly anew: Uint32Array;
					readonly powers: GpuBuffer;
				}[] = [];

				for (const [s, source] of sources.entries()) {
					if (stopped()) return null;
					const { sourceId, gathered, planar, fieldOperator, momentOperator } = source;
					shop.clear(leaf, moment, fieldLanes, digests);
					const powers = powersOf[s]!;
					const momentsAt = DIGEST * fieldOperator.compCount;
					const shownAt = momentsAt + DIGEST * momentOperator.compCount;
					const bySample = { ...byReplicate, lanes: 3 } as const;
					const byMoment = { ...ofMoments, lanes: MOMENT_LANES } as const;
					const [first] = source.photons;
					if (!first) return refuse('light-without-photons');
					let roots = 0;
					for (const { kept, settled: more, rootsPerReplicate } of source.photons) {
						if (
							kept.device !== device ||
							kept.leafQ !== first.kept.leafQ ||
							kept.momentQ !== first.kept.momentQ
						)
							return refuse('light-quantum');
						roots += rootsPerReplicate;
						const added = await ops.unpackLight(kept, { leaf, moment });
						if (!added || !(await ops.sure())) return refuse('light-budget');
						if (more?.length && !(await ops.addSparseI64(leaf, replicates * cells * 3, more)))
							return refuse('light-budget');
					}
					const counts = new Array<number>(replicates).fill(roots);
					const photons: Part = {
						buffer: leaf,
						at: 0,
						quantum: first.kept.leafQ,
						counts,
						power: true,
					};
					raise(photons, { ...byReplicate, lanes: 3 }, fieldLanes, 0, mean(photons));
					tallyOf([{ part: photons }], s, PHOTONS);
					if (!(await digest(photons, bySample, OF_PHOTONS, fieldOperator, 0)))
						return refuse('light-budget');
					if (noise && !(await spread(fieldOperator, photons))) return refuse('light-budget');
					const taken: Part = {
						buffer: moment,
						at: 0,
						quantum: first.kept.momentQ,
						counts: [replicates * roots],
						power: true,
					};
					const power: Part = { ...taken, quantum: first.kept.leafQ };
					if (!(await digest(taken, byMoment, OF_MOMENTS, momentOperator, momentsAt)))
						return refuse('light-budget');
					if (gathered) {
						const { direct, reflected } = gathered;
						const parts = [direct, ...(reflected ? [reflected] : [])];
						tallyOf(
							parts.map((part) => ({ part })),
							s,
							GATHERED,
						);
						for (const part of parts) {
							raise(part, { ...byReplicate, lanes: 3 }, fieldLanes, 0, mean(part));
							if (noise && !(await spread(fieldOperator, part))) return refuse('light-budget');
						}
						if (gathered.seen)
							raise(direct, { ...byReplicate, lanes: 3 }, fieldLanes, 3, mean(direct));
						for (const [part, shape, kind, operator, into] of [
							[direct, bySample, OF_DIRECT, fieldOperator, 0],
							[reflected, bySample, OF_REFLECTED, fieldOperator, 0],
							[gathered.moments, byMoment, OF_GATHERED, momentOperator, momentsAt],
							[gathered.shown, bySample, OF_SHOWN, fieldOperator, shownAt],
						] as const)
							if (part && !(await digest(part, shape, kind, operator, into)))
								return refuse('light-budget');
					}
					if (planar) {
						if (planar.words.length !== replicates * cells * 6) return refuse('light-planar');
						// What the photons left there has been taken by now.
						device.queue.writeBuffer(leaf, 0, planar.words);
						const lanesOf = [0, 1, 2].map(
							(c): Part => ({
								buffer: leaf,
								at: 0,
								quantum: planar.quanta[c]!,
								counts: new Array<number>(replicates).fill(planar.draws),
								power: true,
							}),
						);
						if (!(await digest(lanesOf[0]!, bySample, OF_PLANAR, fieldOperator, 0)))
							return refuse('light-budget');
						for (const [c, part] of lanesOf.entries()) {
							raise(part, { ...byReplicate, lane: c, lanes: 1 }, fieldLanes, c, mean(part));
							if (noise && !(await spread(fieldOperator, part, c))) return refuse('light-budget');
						}
						tallyOf([{ part: lanesOf[0]!, quanta: planar.quanta }], s, PLANAR);
					}
					const words = digestWords(source);
					const read = await readBytes(shop, [[digests, 4 * words]]);
					if (stopped()) return null;
					if (!read) return refuse('light-budget');
					const digested = new Uint32Array(read);
					const weighs = (part: Part | null | undefined) =>
						part ? [part.quantum, part.counts, part.power] : null;
					const lights: Origin['lights'] = [
						{
							key: JSON.stringify([
								weighs(photons),
								weighs(gathered?.direct),
								weighs(gathered?.reflected),
								gathered?.seen ?? false,
								planar && [Array.from(planar.quanta), planar.draws],
							]),
							digests: digested.subarray(0, momentsAt),
							extra: null,
						},
						{
							key: JSON.stringify([weighs(taken), power.quantum, weighs(gathered?.moments)]),
							digests: digested.subarray(momentsAt, shownAt),
							extra: source.extraMoments?.cells.length
								? {
										...source.extraMoments,
										lanes: MOMENT_LANES,
										quantum: extraQuantum(source.extraMoments.values),
									}
								: null,
						},
						{
							key: JSON.stringify(weighs(gathered?.shown)),
							digests: digested.subarray(shownAt, words),
							extra: null,
						},
					];
					const buildSettledMap = (
						settled: Uint32Array | null,
					): ReadonlyMap<number, readonly number[]> | null => {
						if (!settled || settled.length === 0) return null;
						const map = new Map<number, number[]>();
						for (let k = 0; k < settled.length; k += 4) {
							const slot = settled[k]!;
							const cell = Math.floor(slot / 3) % cells;
							const rep = Math.floor(slot / (3 * cells));
							const ch = slot % 3;
							let list = map.get(cell);
							if (!list) map.set(cell, (list = []));
							list.push(rep, ch, settled[k + 1]!, settled[k + 2]!);
						}
						return map;
					};
					const provenanceNow: SourceProvenance = {
						replicates,
						cells,
						photons: source.photons.map(({ kept, settled, rootsPerReplicate }) => ({
							cellOwner: kept.cellOwner,
							rootsPerReplicate,
							settledByCell: buildSettledMap(settled),
						})),
						gathered: gathered
							? {
									directBuf: new WeakRef(gathered.direct.buffer),
									directAt: gathered.direct.at,
									reflectedBuf: gathered.reflected ? new WeakRef(gathered.reflected.buffer) : null,
									reflectedAt: gathered.reflected?.at ?? -1,
									momentsBuf: gathered.moments ? new WeakRef(gathered.moments.buffer) : null,
									momentsAt: gathered.moments?.at ?? -1,
									shownBuf: gathered.shown ? new WeakRef(gathered.shown.buffer) : null,
									shownAt: gathered.shown?.at ?? -1,
									seen: gathered.seen,
									provenance: gathered.provenance,
								}
							: null,
						planar: planar
							? { words: planar.words, quanta: Array.from(planar.quanta), draws: planar.draws }
							: null,
					};
					const sameGatheredCell = (
						a: SourceProvenance['gathered'],
						b: SourceProvenance['gathered'],
						kind: 0 | 1 | 2,
						i: number,
						old: number,
					): boolean => {
						if (!a && !b) return true;
						if (!a || !b) return false;
						if (a.seen !== b.seen) return false;
						// Direct provenance (`a.provenance`) authenticates direct/shown planes and
						// non-seen moments only. Whenever reflected data is present (kind===0 with
						// reflected, or kind===1 with seen===true), reflected must also match by
						// immutable buffer identity.
						const reflectedPresent = Boolean(a.reflectedBuf || b.reflectedBuf);
						const sameDirectProv = (() => {
							if (a.provenance && b.provenance) {
								const oa = a.provenance.cellOwner(i);
								const ob = b.provenance.cellOwner(old);
								if (oa && ob && oa.token === ob.token && oa.slot === ob.slot) return true;
							}
							if (old !== i) return false;
							const dA = a.directBuf.deref();
							const dB = b.directBuf.deref();
							return Boolean(dA && dA === dB && a.directAt === b.directAt);
						})();
						if (kind === 0) {
							if (!sameDirectProv) return false;
							if (!reflectedPresent) return true;
							if (old !== i) return false;
							const rA = a.reflectedBuf?.deref();
							const rB = b.reflectedBuf?.deref();
							return Boolean(rA && rA === rB && a.reflectedAt === b.reflectedAt);
						}
						if (kind === 1) {
							if (!a.momentsBuf && !b.momentsBuf) return true;
							if (!a.seen) return sameDirectProv;
							if (old !== i) return false;
							const mA = a.momentsBuf?.deref();
							const mB = b.momentsBuf?.deref();
							return Boolean(mA && mA === mB && a.momentsAt === b.momentsAt);
						}
						if (!a.shownBuf && !b.shownBuf) return true;
						return sameDirectProv;
					};
					const confirmPartProvenance = (
						operator: PackedGpuNeumannOperator,
						g: 0 | 1 | 2,
						nowP: SourceProvenance,
						prevP: SourceProvenance,
						cellThen: Uint32Array,
						partNow: number,
					): boolean => {
						if (nowP.replicates !== prevP.replicates) return false;
						const start = operator.compCellStart[partNow]!;
						const end = operator.compCellStart[partNow + 1]!;
						if (g === 0 || g === 1) {
							if (nowP.photons.length !== prevP.photons.length) return false;
							for (let m = 0; m < nowP.photons.length; m++) {
								if (nowP.photons[m]!.rootsPerReplicate !== prevP.photons[m]!.rootsPerReplicate)
									return false;
							}
						}
						if (g === 0 && Boolean(nowP.planar) !== Boolean(prevP.planar)) return false;
						if (
							g === 0 &&
							nowP.planar &&
							prevP.planar &&
							(nowP.planar.draws !== prevP.planar.draws ||
								nowP.planar.quanta.length !== prevP.planar.quanta.length ||
								nowP.planar.quanta.some((q, idx) => !Object.is(q, prevP.planar!.quanta[idx])))
						)
							return false;
						for (let k = start; k < end; k++) {
							const i = operator.compCellIdx[k]!;
							const old = cellThen[i]!;
							if (old === NO_PLACE) return false;
							if (g === 0 || g === 1) {
								for (let m = 0; m < nowP.photons.length; m++) {
									const pa = nowP.photons[m]!;
									const pb = prevP.photons[m]!;
									if (!pa.cellOwner || !pb.cellOwner) return false;
									const oa = pa.cellOwner(i);
									const ob = pb.cellOwner(old);
									if (!(oa.runId > 0) || oa.runId !== ob.runId || oa.slot !== ob.slot) return false;
									const sa = pa.settledByCell?.get(i);
									const sb = pb.settledByCell?.get(old);
									if (sa || sb) {
										if (!sa || !sb || sa.length !== sb.length) return false;
										for (let w = 0; w < sa.length; w++) if (sa[w] !== sb[w]) return false;
									}
								}
							}
							if (!sameGatheredCell(nowP.gathered, prevP.gathered, g, i, old)) return false;
							if (g === 0 && nowP.planar && prevP.planar) {
								const wa = nowP.planar.words;
								const wb = prevP.planar.words;
								for (let r = 0; r < nowP.replicates; r++) {
									const baseA = (r * nowP.cells + i) * 6;
									const baseB = (r * prevP.cells + old) * 6;
									for (let w = 0; w < 6; w++) if (wa[baseA + w] !== wb[baseB + w]) return false;
								}
							}
						}
						return true;
					};
					const shared = [fieldOperator, momentOperator, fieldOperator] as const;
					const parted = shared.map(placesInParts);
					/** What becomes of the parts of all three, if it goes on from this page. */
					const from = (one: (typeof earlier)[number] | null) => {
						const page = one?.light.pages.get(sourceId) ?? null;
						const same = shared.map((operator, g) => {
							if (!one || !page) return null;
							const then = page.origin.operators[g % 2]!;
							const own = sameParts(then, operator, one.cellThen).slice();
							for (let i = 0; i < cells; i++) {
								const old = one.cellThen[i]!;
								if (old === NO_PLACE || one.areasM2[old] !== areasM2[i])
									own[parted[g]![2 * i]!] = -1;
							}
							return own;
						});
						const states = shared.map((operator, g) =>
							statesOf(
								operator,
								lights[g]!,
								one && page
									? {
											operator: page.origin.operators[g % 2]!,
											light: page.origin.lights[g]!,
											same: same[g]!,
											cellThen: one.cellThen,
											confirm: (partNow) =>
												confirmPartProvenance(
													operator,
													g as 0 | 1 | 2,
													provenanceNow,
													page.origin.provenance,
													one.cellThen,
													partNow,
												),
										}
									: null,
							),
						);
						let alike = 0;
						for (let i = 0; page && i < cells; i++)
							if (states.every((own, g) => own[parted[g]![2 * i]!] === SAME)) alike++;
						return { one, page, same, states, alike };
					};
					let base = from(null);
					for (const one of earlier) {
						if (base.alike === cells) break;
						const found = from(one);
						if (found.page && found.alike >= base.alike) base = found;
					}
					const { states } = base;
					const anewOf = (g: number) =>
						Uint32Array.from(states[g]!.keys()).filter((p) => states[g]![p] === ANEW);

					/** Raises some lanes of the moments and reconstructs them. */
					const solveMoments = async (from: number) => {
						const parts = anewOf(1);
						const lanes = Math.min(LANES_TOGETHER, MOMENT_LANES - from);
						if (!parts.length) return null;
						shop.clear(momentLanes);
						if (from === 0) {
							raise(taken, { ...ofMoments, lanes: POWER }, momentLanes, 0, mean(taken));
							raise(
								power,
								{ ...ofMoments, lane: POWER, lanes: 1 },
								momentLanes,
								POWER,
								mean(power),
							);
						}
						const bands = Math.max(from, POWER + 1);
						raise(
							taken,
							{ ...ofMoments, lane: bands, lanes: from + lanes - bands },
							momentLanes,
							bands - from,
							mean(taken),
						);
						const all = { ...ofMoments, lane: from, lanes };
						if (gathered?.moments)
							raise(gathered.moments, all, momentLanes, 0, mean(gathered.moments));
						const extra = lights[1].extra;
						if (extra) {
							// What the CPU made of a few cells joins as integers of its own.
							// Nothing reads the replicates of this source any more.
							const own = await addExtra(shop, leaf, extra, from, lanes);
							if (!own) return 'light-budget';
							raise(own, { perReplicate: 0, perCell: lanes, lanes }, momentLanes, 0, mean(own));
						}
						return solveParts(
							momentOperator,
							parts,
							momentLanes,
							Array.from({ length: lanes }, (_, l) => from + l === POWER),
						);
					};
					const told = new Float32Array(TOLD * fieldOperator.compCount * PART_WORDS);
					const powerNow = new Uint32Array(POWER_WORDS * momentOperator.compCount);
					const keptPower = () => {
						let most = 0;
						for (const [p, state] of states[1]!.entries())
							if (state === SAME)
								for (let w = 0; w < POWER_WORDS; w++) {
									const at = POWER_WORDS * base.same[1]![p]! + w;
									powerNow[POWER_WORDS * p + w] = base.page!.origin.powers[at]!;
									if (w === 0) most = Math.max(most, base.page!.origin.powers[at]!);
								}
						return most;
					};
					let firstMoments = await solveMoments(0);
					if (typeof firstMoments === 'string') return refuse(firstMoments);
					if (stopped()) {
						firstMoments?.drop();
						return null;
					}
					// What counts as dark follows from the brightest cell of all: with another one, a part that
					// is as before may still have to be told anew.
					const mostKept = keptPower();
					if (mostKept > 0) {
						device.queue.writeBuffer(peak, 0, new Uint32Array(4));
						const told = !firstMoments || (await settle(firstMoments, null, POWER, powers));
						const brightest = told ? await readBytes(shop, [[peak, 4]]) : null;
						if (!brightest) {
							firstMoments?.drop();
							return refuse('light-budget');
						}
						const most = Math.max(mostKept, new Uint32Array(brightest)[0]!);
						const others = nowOtherwise(powerNow, most);
						const again = [...states[1]!.keys()].filter((p) => states[1]![p] === SAME && others(p));
						for (const p of again) {
							states[1]![p] = ANEW;
							powerNow.fill(0, POWER_WORDS * p, POWER_WORDS * (p + 1));
						}
						if (again.length) {
							firstMoments?.drop();
							firstMoments = await solveMoments(0);
							if (typeof firstMoments === 'string') return refuse(firstMoments);
						}
						shop.clear(powers);
					}

					const plan = planField(
						cells,
						(cell, g) => states[g]![parted[g]![2 * cell]!]!,
						states.length,
						base.page && {
							places: base.page.places,
							cellThen: base.one!.cellThen,
							rows: [base.page.runs[0]?.rows ?? 0, base.page.runs[1].rows],
						},
					);
					const { places } = plan;
					const stays = plan.from === null ? null : base.page!.runs[plan.from]!;
					const second = await newRun(plan.cells.length);
					if (!second) {
						firstMoments?.drop();
						return refuse('light-budget');
					}
					runs.push(second);
					if (stays) {
						stays.hold();
						runs.push(stays);
					}
					const page = second.buffer;
					const placed = placedBuffers[s]!;
					device.queue.writeBuffer(placed, 0, places);
					if (plan.carried.length) {
						const room = await shop.make([plan.carried.byteLength]);
						if (!room) {
							firstMoments?.drop();
							return refuse('light-budget');
						}
						device.queue.writeBuffer(room[0]!, 0, plan.carried);
						const count = plan.carried.length / LISTED;
						const [first, then] = base.page!.runs;
						const bound = { 1: then.buffer, 3: page, 4: room[0]!, 7: (first ?? then).buffer };
						shop.run('carry', Uint32Array.of(count, 0, 0, 0), bound, count);
					}
					device.queue.writeBuffer(peak, 0, Uint32Array.of(mostKept, 0, 0, 0));
					for (let from = 0; from < MOMENT_LANES; from += LANES_TOGETHER) {
						if (stopped()) {
							if (from === 0) firstMoments?.drop();
							return null;
						}
						const solved = from === 0 ? firstMoments : await solveMoments(from);
						if (typeof solved === 'string') return refuse(solved);
						if (!solved) break;
						if (stopped()) {
							solved.drop();
							return null;
						}
						const to = { page, places, into: PAGE.moments + from };
						const ok =
							(from > 0 || (await settle(solved, null, POWER, powers))) &&
							(await settle(solved, to, from === 0 ? POWER : POWER_IN_PAGE, powers));
						solved.drop();
						if (!ok) return refuse('light-budget');
						if (from === 0) work.moments += solved.count;
					}
					if (stopped()) return null;
					const fieldParts = anewOf(0);
					if (fieldParts.length) {
						const solved = await solveParts(
							fieldOperator,
							fieldParts,
							fieldLanes,
							Array.from({ length: gathered?.seen ? 6 : 3 }, (_, l) => !signed[l % 3]),
							TOLD,
						);
						if (typeof solved === 'string') return refuse(solved);
						const ok = await settle(solved, { page, places, into: PAGE.field }, NONE, powers);
						solved.drop();
						if (!ok) return refuse('light-budget');
						work.field += solved.count;
						const own = new Map(Array.from(solved.some.parts, (p, k) => [p, k]));
						const width = solved.some.parts.length * PART_WORDS;
						for (let l = 0; l < TOLD; l++)
							for (const p of fieldParts) {
								const at = l * width + own.get(p)! * PART_WORDS;
								told.set(
									solved.told!.subarray(at, at + PART_WORDS),
									(l * fieldOperator.compCount + p) * PART_WORDS,
								);
							}
					}
					for (const [p, state] of states[0]!.entries())
						for (let l = 0; state === SAME && l < TOLD; l++) {
							const { operators, told: then } = base.page!.origin;
							const at = (l * operators[0].compCount + base.same[0]![p]!) * PART_WORDS;
							told.set(
								then.subarray(at, at + PART_WORDS),
								(l * fieldOperator.compCount + p) * PART_WORDS,
							);
						}
					const checks = Array.from({ length: TOLD }, (_, l) =>
						checkOf(told, l, fieldOperator.compCount, !signed[l]),
					);
					const bad = checks.find((check) => !check.ok);
					if (bad) return refuse(`light-check:${bad.reason}`);
					// It is shown as it was gathered: nothing reconstructs it.
					const shownParts = new Set(anewOf(2));
					if (gathered?.shown && shownParts.size) {
						shop.clear(fieldLanes);
						raise(gathered.shown, bySample, fieldLanes, 0, mean(gathered.shown));
						const lit = [...parted[2]!.keys()].flatMap((k) =>
							k % 2 === 0 && shownParts.has(parted[2]![k]!) ? [k / 2] : [],
						);
						const listed = () => {
							const out = new Uint32Array(LISTED * lit.length);
							for (const [k, cell] of lit.entries())
								out.set([cell, places[cell]! - SECOND], LISTED * k);
							return out;
						};
						const all = { lanes: 3, count: lit.length, stride: cells, buffer: fieldLanes, listed };
						if (!(await settle(all, { page, places, into: PAGE.shown }, NONE, powers)))
							return refuse('light-budget');
					}
					work.kept += plan.kept;
					work.written += plan.cells.length;
					work.dark += plan.dark;
					const origin: Origin = {
						operators: [fieldOperator, momentOperator],
						lights,
						provenance: provenanceNow,
						told,
						powers: powerNow,
					};
					origins.push({ origin, anew: anewOf(1), powers });
					const made: LightPage = { runs: [stays, second], places, placed, checks, origin };
					pages.set(sourceId, made);
					if (s === 0) shop.clear(irradiance!, shownOfAll!);
					for (const [lane, all] of [
						[PAGE.field, irradiance!],
						[PAGE.shown, shownOfAll!],
					] as const) {
						const words = Uint32Array.of(cells, ONE, lane, 0);
						shop.run('blend', words, { ...boundPage(made), 2: all }, cells);
					}
				}

				const noises: KeptNoise[] = [];
				/** Squares of the parts whose noise is as it was, and the others. */
				function keptSquares(operator: PackedGpuNeumannOperator, mine: KeptNoise['sources']) {
					const squares = new Float64Array(operator.compCount);
					let anew: number[] | null = null;
					for (const one of [null, ...earlier]) {
						for (const then of one ? one.noises : [null]) {
							if (
								then &&
								(then.sources.length !== mine.length ||
									then.sources.some(([sourceId], k) => sourceId !== mine[k]![0]))
							)
								continue;
							const same = one && then && sameParts(then.operator, operator, one.cellThen).slice();
							const place = placesInParts(operator);
							for (let i = 0; one && same && i < cells; i++) {
								const old = one.cellThen[i]!;
								if (old === NO_PLACE || one.areasM2[old] !== areasM2[i]) same[place[2 * i]!] = -1;
							}
							const states = mine.map(([, light, nowP], k) =>
								statesOf(
									operator,
									light,
									one && then && same
										? {
												operator: then.operator,
												light: then.sources[k]![1],
												same,
												cellThen: one.cellThen,
												confirm: (partNow) => {
													const prevP = then.sources[k]![2];
													if (nowP.replicates !== prevP.replicates) return false;
													const start = operator.compCellStart[partNow]!;
													const end = operator.compCellStart[partNow + 1]!;
													if (nowP.photons.length !== prevP.photons.length) return false;
													for (let m = 0; m < nowP.photons.length; m++)
														if (
															nowP.photons[m]!.rootsPerReplicate !==
															prevP.photons[m]!.rootsPerReplicate
														)
															return false;
													if (Boolean(nowP.planar) !== Boolean(prevP.planar)) return false;
													if (
														nowP.planar &&
														prevP.planar &&
														(nowP.planar.draws !== prevP.planar.draws ||
															nowP.planar.quanta.length !== prevP.planar.quanta.length ||
															nowP.planar.quanta.some(
																(q, idx) => !Object.is(q, prevP.planar!.quanta[idx]),
															))
													)
														return false;
													for (let idx = start; idx < end; idx++) {
														const i = operator.compCellIdx[idx]!;
														const old = one.cellThen[i]!;
														if (old === NO_PLACE) return false;
														for (let m = 0; m < nowP.photons.length; m++) {
															const pa = nowP.photons[m]!;
															const pb = prevP.photons[m]!;
															if (!pa.cellOwner || !pb.cellOwner) return false;
															const oa = pa.cellOwner(i);
															const ob = pb.cellOwner(old);
															if (!(oa.runId > 0) || oa.runId !== ob.runId || oa.slot !== ob.slot)
																return false;
															const sa = pa.settledByCell?.get(i);
															const sb = pb.settledByCell?.get(old);
															if (sa || sb) {
																if (!sa || !sb || sa.length !== sb.length) return false;
																for (let w = 0; w < sa.length; w++)
																	if (sa[w] !== sb[w]) return false;
															}
														}
														if (Boolean(nowP.gathered) !== Boolean(prevP.gathered)) return false;
														if (nowP.gathered && prevP.gathered) {
															const ga = nowP.gathered;
															const gb = prevP.gathered;
															if (ga.seen !== gb.seen) return false;
															let directMatch = false;
															if (ga.provenance && gb.provenance) {
																const oa = ga.provenance.cellOwner(i);
																const ob = gb.provenance.cellOwner(old);
																if (oa && ob && oa.token === ob.token && oa.slot === ob.slot)
																	directMatch = true;
															}
															if (!directMatch) {
																if (old !== i) return false;
																const dA = ga.directBuf.deref();
																const dB = gb.directBuf.deref();
																if (!dA || dA !== dB || ga.directAt !== gb.directAt) return false;
															}
															if (ga.reflectedBuf || gb.reflectedBuf) {
																if (old !== i) return false;
																const rA = ga.reflectedBuf?.deref();
																const rB = gb.reflectedBuf?.deref();
																if (!rA || rA !== rB || ga.reflectedAt !== gb.reflectedAt)
																	return false;
															}
														}
														if (nowP.planar && prevP.planar) {
															const wa = nowP.planar.words;
															const wb = prevP.planar.words;
															for (let r = 0; r < nowP.replicates; r++) {
																const baseA = (r * nowP.cells + i) * 6;
																const baseB = (r * prevP.cells + old) * 6;
																for (let w = 0; w < 6; w++)
																	if (wa[baseA + w] !== wb[baseB + w]) return false;
															}
														}
													}
													return true;
												},
											}
										: null,
								),
							);
							const others: number[] = [];
							const found = new Float64Array(operator.compCount);
							for (let p = 0; p < operator.compCount; p++) {
								if (same && states.every((own) => own[p] === SAME))
									found[p] = then!.squares[same[p]!]!;
								else if (states.some((own) => own[p] !== 0)) others.push(p);
							}
							if (anew && others.length >= anew.length) continue;
							anew = others;
							squares.set(found);
						}
					}
					return { squares, anew: Uint32Array.from(anew ?? []) };
				}
				let relative: number | null = null;
				if (stopped()) return null;
				if (noise) {
					const out = await shop.make([24]);
					if (!out) return refuse('light-budget');
					let sum = 0;
					for (const [operator, light] of contrasts) {
						if (stopped()) return null;
						const mine = sources.flatMap(({ sourceId, fieldOperator }) => {
							if (fieldOperator !== operator) return [];
							const orig = pages.get(sourceId)!.origin;
							return [[sourceId, orig.lights[0], orig.provenance] as const];
						});
						const { squares, anew } = keptSquares(operator, mine);
						if (anew.length) {
							const solved = await solveParts(
								operator,
								anew,
								light,
								new Array<boolean>(noiseLanes).fill(false),
							);
							if (typeof solved === 'string') return refuse('light-noise');
							if (stopped()) {
								solved.drop();
								return null;
							}
							const found = await squaresOf(operator, anew, solved, areas);
							solved.drop();
							if (stopped()) return null;
							if (!found) return refuse('light-budget');
							for (const [k, p] of anew.entries()) squares[p] = found[k]!;
							work.noise += solved.count;
						}
						noises.push({ operator, sources: mine, squares });
						sum += squares.reduce((a, b) => a + b, 0);
					}
					if (stopped()) return null;
					const words = Uint32Array.of(cells, 3, ONE, 0);
					shop.run('squaresOfAll', words, { 2: areas, 3: out[0]!, 4: irradiance! }, 3);
					const signal = await readPairs(shop, out[0]!, 3);
					if (stopped()) return null;
					if (!signal) return refuse('light-budget');
					relative = Math.sqrt(
						sum / (replicates * (replicates - 1)) / signal.reduce((a, b) => a + b, 0),
					);
				}
				if (stopped()) return null;
				const powersAt = scalesAt + 4 * objectives * sources.length;
				const read = await readBytes(shop, [
					[sums, variancesAt],
					[variances, scalesAt - variancesAt],
					[scales, powersAt - scalesAt],
					...origins.map(
						({ origin, powers }) => [powers, 4 * origin.powers.length] as [GpuBuffer, number],
					),
				]);
				if (!read) return refuse('light-budget');
				let at = powersAt / 4;
				for (const { origin, anew } of origins) {
					const own = new Uint32Array(read, 4 * at, origin.powers.length);
					for (const p of anew)
						origin.powers.set(
							own.subarray(POWER_WORDS * p, POWER_WORDS * (p + 1)),
							POWER_WORDS * p,
						);
					at += origin.powers.length;
				}
				const tallies = new Map<string, SourceTallies>();
				for (const [s, { sourceId, gathered, planar }] of slots.length ? sources.entries() : []) {
					const of = (kind: number) => pairsOf(read, 8 * kept * (KINDS * s + kind), kept);
					tallies.set(sourceId, {
						photons: of(PHOTONS),
						gathered: gathered && of(GATHERED),
						planar: planar && of(PLANAR),
						variance: new Float32Array(read, variancesAt + 4 * slots.length * s, slots.length),
						gatheredScale: new Float32Array(read, scalesAt + 4 * objectives * s, objectives),
					});
				}
				if (stopped()) return null;
				// Rows of a light before may be in these pages, so its faults are theirs as well.
				if (failed?.() || earlier.some((one) => one.failed?.())) return refuse('gathered-failed');
				settled = true;
				const [all, seen] = [irradiance!, shownOfAll!];
				irradiance = shownOfAll = null;
				for (const name of Object.keys(work) as (keyof LightWork)[])
					worked = { ...worked, [name]: worked[name] + work[name] };
				const light = handOver({
					cells,
					pages,
					tallies,
					noise: relative,
					work,
					bytes: besideBytes + runs.reduce((sum, { buffer }) => sum + buffer.size, 0),
					irradiance: all,
					shown: seen,
					letGo: () => {
						[irradiance, shownOfAll] = [all, seen];
						return dropPages();
					},
				});
				if (cleared === asOf) {
					// All watches over one device hear the same from here on, so one of them is enough.
					const watch = failed ?? earlier.find((one) => one.failed)?.failed;
					recent = [
						{ light, names, areasM2, directory, noises, ...(watch ? { failed: watch } : {}) },
						...recent,
					].slice(0, RECENT);
					stay(light, runs);
				}
				return light;
			} finally {
				for (const { light } of earlier) light.letGo();
				shop.close();
				if (!settled) dropPages();
			}
		},
	};

	/** Area times square over all lanes, of each of these parts. */
	async function squaresOf(
		operator: PackedGpuNeumannOperator,
		parts: Uint32Array,
		solved: {
			readonly lanes: number;
			readonly count: number;
			readonly stride: number;
			readonly buffer: GpuBuffer;
			readonly some: SomeParts;
		},
		areas: GpuBuffer,
	): Promise<Float64Array | null> {
		const where = new Map(Array.from(solved.some.cells, (cell, k) => [cell, k]));
		const words = new Uint32Array(parts.length + 1 + 2 * solved.count);
		let n = 0;
		for (const [k, p] of parts.entries()) {
			words[k] = n;
			for (let c = operator.compCellStart[p]!; c < operator.compCellStart[p + 1]!; c++) {
				const cell = operator.compCellIdx[c]!;
				words.set([where.get(cell)!, cell], parts.length + 1 + 2 * n++);
			}
		}
		words[parts.length] = n;
		const own = workshop();
		try {
			const room = await own.make([words.byteLength, 8 * parts.length]);
			if (!room) return null;
			const [list, out] = room as [GpuBuffer, GpuBuffer];
			device.queue.writeBuffer(list, 0, words);
			own.run(
				'squares',
				Uint32Array.of(solved.stride, solved.lanes, ONE, parts.length),
				{ 1: solved.buffer, 2: areas, 3: out, 4: list },
				parts.length,
			);
			return await readPairs(own, out, parts.length);
		} finally {
			own.close();
		}
	}

	/** Pages and their sums, for whoever holds them; the last one lets go of them. */
	function handOver(parts: {
		readonly cells: number;
		readonly pages: ReadonlyMap<string, LightPage>;
		readonly tallies: ReadonlyMap<string, SourceTallies>;
		readonly noise: number | null;
		readonly work: LightWork;
		readonly bytes: number;
		readonly irradiance: GpuBuffer;
		readonly shown: GpuBuffer;
		readonly letGo: () => Promise<unknown>;
	}): ResidentLight {
		let holders = 1;
		let lost = false;
		void device.lost.then(() => {
			lost = true;
		});
		const { cells, pages, tallies, noise, work, bytes, irradiance, shown } = parts;
		const made: ResidentLight = {
			device,
			cells,
			pages,
			tallies,
			irradiance,
			noise,
			work,
			bytes,
			get gone() {
				return holders === 0 || lost;
			},
			get alone() {
				return holders === 1;
			},
			hold() {
				if (holders > 0) holders++;
			},
			letGo() {
				return holders > 0 && --holders === 0 ? parts.letGo() : null;
			},
			async show({ target, cellsAt, bandsAt, cells: of, matte, bandWorth, gains, gone }) {
				if (holders === 0 || lost) return false;
				holders++;
				const own = workshop();
				try {
					const room = await own.make([of.byteLength, matte.byteLength, bandWorth.byteLength]);
					// From here to the end nothing waits, so the target stays.
					if (!room || lost || gone()) return false;
					device.queue.writeBuffer(room[0]!, 0, of);
					device.queue.writeBuffer(room[1]!, 0, matte);
					device.queue.writeBuffer(room[2]!, 0, bandWorth);
					const count = of.length / 4;
					let first = 1;
					for (const [sourceId, page] of pages) {
						const words = new Uint32Array(8);
						words.set([count, 0, first, cellsAt, bandsAt]);
						new Float32Array(words.buffer).set([gains[sourceId] ?? 1], 1);
						const view = { 2: room[0]!, 3: room[1]!, 4: target, 5: room[2]! };
						const bound = { ...boundPage(page), ...view };
						own.run('show', words, bound, count);
						first = 0;
					}
					return true;
				} finally {
					own.close();
					made.letGo();
				}
			},
			get shown() {
				return holders === 0 ? null : shown;
			},
			async readCells(rows) {
				const row = PAGE.stride * 4;
				const each = rows.length * row;
				const all = await fetch(pages.size * each, (enc, back) => {
					for (const [p, { runs, places }] of [...pages.values()].entries())
						for (const [i, cell] of rows.entries()) {
							const place = places[cell]!;
							const [first, second] = runs;
							const [from, at] =
								place >= SECOND ? [second, place - SECOND] : [first ?? second, place];
							// A cell without a row has no light, as the new buffer has it.
							if (place !== NO_PLACE)
								enc.copyBufferToBuffer(from.buffer, at * row, back, p * each + i * row, row);
						}
				});
				return (
					all &&
					new Map(
						[...pages.keys()].map((id, p) => [
							id,
							all.subarray((p * each) / 4, ((p + 1) * each) / 4),
						]),
					)
				);
			},
			async regained(gains) {
				if (holders === 0 || lost) return null;
				holders++;
				const [own, sums] = [workshop(), workshop()];
				let settled = false;
				try {
					const room = await sums.make([12 * cells, 12 * cells]);
					if (!room) return null;
					const [ofField, ofShown] = room as [GpuBuffer, GpuBuffer];
					own.clear(ofField, ofShown);
					for (const [sourceId, page] of pages) {
						const gain = Float32Array.of(gains[sourceId] ?? 1);
						const bits = new Uint32Array(gain.buffer)[0]!;
						if (gain[0] === 0) continue;
						for (const [lane, all] of [
							[PAGE.field, ofField],
							[PAGE.shown, ofShown],
						] as const)
							own.run(
								'blend',
								Uint32Array.of(cells, bits, lane, 0),
								{ ...boundPage(page), 2: all },
								cells,
							);
					}
					settled = true;
					return handOver({
						...parts,
						irradiance: ofField,
						shown: ofShown,
						letGo: () => Promise.all([sums.close(), made.letGo()]),
					});
				} finally {
					own.close();
					if (!settled) {
						sums.close();
						made.letGo();
					}
				}
			},
			readShown: () => bring(shown, 12 * cells),
			readIrradiance: () => bring(irradiance, 12 * cells),
			async read(sourceId) {
				const page = pages.get(sourceId);
				if (!page) return null;
				const rowsOf = async (run: Run | null) => {
					if (!run?.rows) return new Float32Array();
					const size = run.rows * PAGE.stride * 4;
					const here = lost ? null : await bring(run.buffer, size).catch(() => null);
					if (here || !lost) return here;
					const taken = await device.takenAlong?.(run.buffer);
					return taken ? new Float32Array(taken, 0, size / 4) : null;
				};
				const [first, second] = [await rowsOf(page.runs[0]), await rowsOf(page.runs[1])];
				if (!first || !second) return null;
				const out = new Float32Array(cells * PAGE.stride);
				for (const [i, place] of page.places.entries()) {
					if (place === NO_PLACE) continue;
					const [from, row] = place >= SECOND ? [second, place - SECOND] : [first, place];
					out.set(from.subarray(row * PAGE.stride, (row + 1) * PAGE.stride), i * PAGE.stride);
				}
				return out;
			},
			takeAlong: () =>
				device.takeAlong?.(
					[...pages.values()].flatMap(({ runs }) =>
						runs.flatMap((run) => (run?.rows ? [run.buffer] : [])),
					),
				),
		};
		const bring = async (from: GpuBuffer | null, size: number) =>
			from && fetch(size, (enc, back) => enc.copyBufferToBuffer(from, 0, back, 0, size));
		const fetch = async (
			size: number,
			copy: (enc: ReturnType<GpuDevice['createCommandEncoder']>, back: GpuBuffer) => void,
		) => {
			if (holders === 0 || lost) return null;
			holders++;
			const own = workshop();
			try {
				const back = await own.make([size], USAGE.read | USAGE.to);
				if (!back) return null;
				const enc = device.createCommandEncoder();
				copy(enc, back[0]!);
				device.queue.submit([enc.finish()]);
				await back[0]!.mapAsync(MAP_READ, 0, size);
				const values = new Float32Array(back[0]!.getMappedRange(0, size)).slice();
				back[0]!.unmap();
				mapped = {
					...mapped,
					mappedBytes: mapped.mappedBytes + size,
					mapCount: mapped.mapCount + 1,
				};
				return values;
			} finally {
				own.close();
				made.letGo();
			}
		};
		return made;
	}

	/** Lanes `[from, from + lanes)` of a few cells as a part, in `field`. */
	async function addExtra(
		shop: Workshop,
		field: GpuBuffer,
		{
			cells: lit,
			values,
			quantum,
		}: {
			readonly cells: Uint32Array;
			readonly values: Float64Array;
			readonly quantum: number;
		},
		from: number,
		lanes: number,
	): Promise<Part | null> {
		const ops = everywhere.scope();
		const words = 2 * lanes;
		const rows = new Uint32Array(lit.length * words);
		for (let i = 0; i < lit.length * lanes; i++) {
			const value = values[MOMENT_LANES * Math.floor(i / lanes) + from + (i % lanes)]!;
			const whole = Math.round(value * quantum);
			const high = Math.floor(whole / 2 ** 32);
			rows[2 * i] = whole - high * 2 ** 32;
			rows[2 * i + 1] = high;
		}
		const room = await shop.make([lit.byteLength, rows.byteLength]);
		if (!room) return null;
		const [index, data] = room as [GpuBuffer, GpuBuffer];
		device.queue.writeBuffer(index, 0, lit);
		device.queue.writeBuffer(data, 0, rows);
		shop.clear(field);
		const added = await ops.unpackRows([{ field, index, data, count: lit.length, words }]);
		if (!added || !(await ops.sure())) return null;
		return { buffer: field, at: 0, quantum, counts: [1], power: false };
	}
}

/** What the kernels that read a page find it by. */
const boundPage = ({ runs: [first, second], placed }: LightPage) => ({
	1: second.buffer,
	6: placed,
	7: (first ?? second).buffer,
});

/** What numbers of the CPU are counted in, as exactly as they fit. */
function extraQuantum(values: Float64Array): number {
	let most = 0;
	for (const value of values) most = Math.max(most, Math.abs(value));
	return 2 ** (50 - Math.ceil(Math.log2(Math.max(most, 1e-30))));
}

/** Whether a part has cells that were dark and are no longer, or the reverse, with this as the most power. */
function nowOtherwise(powers: Uint32Array, most: number): (part: number) => boolean {
	const bits = new Uint32Array(1);
	const value = new Float32Array(bits.buffer);
	bits[0] = most;
	value[0] = Math.fround(DARK_POWER) * value[0]!;
	const limit = bits[0]!;
	// The GPU may take a number so small for nothing.
	if (value[0]! < 2 ** -126) return () => true;
	return (part) => {
		const [, dark, lit] = powers.subarray(POWER_WORDS * part, POWER_WORDS * (part + 1));
		return dark! > limit || (lit !== 0 && ~lit! >>> 0 <= limit);
	};
}

/** What the reconstruction found of a lane, from what it found of each part, whenever that was solved. */
function checkOf(
	told: Float32Array,
	lane: number,
	parts: number,
	nonnegative: boolean,
): GpuNeumannLaneCheck {
	let [residualInf, maxComponentMassDrift, minValue] = [0, 0, Number.POSITIVE_INFINITY];
	let [massBefore, massAfter, size] = [0, 0, 0];
	for (let p = 0; p < parts; p++) {
		const at = (lane * parts + p) * PART_WORDS;
		residualInf = Math.max(residualInf, told[at]!);
		maxComponentMassDrift = Math.max(maxComponentMassDrift, told[at + 1]!);
		massBefore += told[at + 2]! + told[at + 3]!;
		massAfter += told[at + 4]! + told[at + 5]!;
		size += told[at + 6]! + told[at + 7]!;
		minValue = Math.min(minValue, told[at + 8]!);
	}
	if (!Number.isFinite(minValue)) minValue = 0;
	const massRelativeError = Math.abs(massAfter - massBefore) / Math.max(1e-30, size);
	const reason = !Number.isFinite(residualInf + maxComponentMassDrift + massRelativeError)
		? 'non-finite'
		: residualInf > WS6_PCG_RESIDUAL_GUARD
			? `residual:${residualInf.toExponential(2)}`
			: Math.max(maxComponentMassDrift, massRelativeError) > WS6_MASS_RELATIVE_TOLERANCE
				? `mass:${massRelativeError.toExponential(2)}`
				: nonnegative && minValue < 0
					? `negative:${minValue.toExponential(2)}`
					: undefined;
	return {
		ok: reason === undefined,
		residualInf,
		massBefore,
		massAfter,
		massRelativeError,
		maxComponentMassDrift,
		minValue,
		...(reason ? { reason } : {}),
	};
}

/** Pairs of floats as numbers. */
function pairsOf(bytes: ArrayBuffer, at: number, count: number): Float64Array {
	const pairs = new Float32Array(bytes, at, 2 * count);
	return Float64Array.from({ length: count }, (_, i) => pairs[2 * i]! + pairs[2 * i + 1]!);
}

/** One solver for each device, made when it is first asked for. */
export function createLightSolverOpener(options: {
	readonly capacity?: OpticalCapacity;
	readonly device: () => Promise<GpuDevice | null>;
	readonly reconstructor: () => Promise<GpuNeumannReconstructor | null>;
}): () => Promise<ResidentLightSolver | null> {
	return keepOpening('gpu-light-solver', createFaults(), async (gone) => {
		const [device, reconstructor] = await Promise.all([options.device(), options.reconstructor()]);
		if (!device || reconstructor?.device !== device) return null;
		void device.lost.then(gone);
		const ops = await createResidentFieldGpuOps(device, options.capacity);
		return createResidentLightSolver(device, ops, reconstructor, options.capacity);
	}).get;
}

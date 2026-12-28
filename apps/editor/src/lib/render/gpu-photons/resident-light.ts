/**
 * G4 · the light of a solve from what was traced to what is shown, on the Canvas GPU.
 *
 * Photons, gathered samples and planar cohorts are kept as exact 64-bit integers, by replicate. Here
 * they become densities, are reconstructed, and end as one page of values for each source. Eye paths
 * and the diffuse solve read those pages. What comes back to the CPU are sums over many cells: flux,
 * the objectives of the plan, the noise of the field and what the reconstruction checked.
 */
import { helmert } from '../g4/ws6-field-noise';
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
import { createResidentFieldGpuOps, type ResidentFieldGpuOps } from './resident-field-gpu';
import {
	splitF64ToDf,
	type GpuNeumannLaneCheck,
	type GpuNeumannReconstructor,
	type PackedGpuNeumannOperator,
} from './resident-reconstruct-gpu';
import { DARK_POWER, MOMENT_LANES, PAGE, RESIDENT_LIGHT_WGSL } from './wgsl/resident-light';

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

/** The solved light of one source, which nobody changes. */
export type LightPage = {
	readonly buffer: GpuBuffer;
	readonly checks: readonly GpuNeumannLaneCheck[];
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
	readonly bytes: number;
	readonly gone: boolean;
	hold(): void;
	letGo(): void;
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
		readonly areasM2: ArrayLike<number>;
		readonly replicates: number;
		/** Whether a channel of the light may be less than nothing. */
		readonly signed: readonly boolean[];
		readonly sources: readonly ResidentSourceLight[];
		readonly slots: readonly LightSlot[];
		/** Brings the sums of all slots, for somebody who studies them. */
		readonly whole?: boolean;
		readonly noise: boolean;
		readonly stopped: () => boolean;
		/** Exact semantic key for retaining and reattaching this production field on Undo. */
		readonly cacheKey?: string;
	}): Promise<ResidentLight | { readonly refused: string } | null>;
	readonly status: () => {
		readonly mappedBytes: number;
		readonly mapCount: number;
		readonly retainedHits: number;
		readonly retainedEvictions: number;
	};
};

const KERNELS = [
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
	let mapped = { mappedBytes: 0, mapCount: 0, retainedHits: 0, retainedEvictions: 0 };
	let retainedSerial = 0;
	type RetainedEntry = {
		readonly key: string;
		readonly id: string;
		readonly light: ResidentLight;
		readonly keptPhotons: readonly (readonly unknown[])[];
		readonly gatheredBufs: readonly (readonly (GpuBuffer | null)[] | null)[];
		readonly hasPlanar: boolean;
		readonly hasExtra: boolean;
	};
	const MAX_RETAINED_LIGHTS = 2;
	const retained = new Map<string, RetainedEntry>();
	const dropRetained = (entry: RetainedEntry, evicted = false) => {
		if (retained.get(entry.key) !== entry) return;
		retained.delete(entry.key);
		if (evicted) mapped = { ...mapped, retainedEvictions: mapped.retainedEvictions + 1 };
		capacity?.unregisterCache(entry.id);
		entry.light.letGo();
	};
	void device.lost.then(() => {
		for (const entry of [...retained.values()]) dropRetained(entry);
	});
	const gatheredKeyOf = (g: GatheredParts | null) =>
		g
			? [
					g.direct.buffer,
					g.reflected?.buffer ?? null,
					g.moments?.buffer ?? null,
					g.shown?.buffer ?? null,
				]
			: null;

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
						const buffer = device.createBuffer({ size, usage });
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
				// Lanes of a large World can exceed 65,535 workgroups in X; fold into 2D (x, y).
				const groups = Math.ceil(count / 64);
				const maxWg = device.limits.maxComputeWorkgroupsPerDimension;
				const wgX = Math.min(groups, maxWg);
				const wgY = wgX > 0 ? Math.ceil(groups / wgX) : 0;
				pass.dispatchWorkgroups(wgX, wgY);
				pass.end();
				device.queue.submit([enc.finish()]);
			},
			clear(...cleared: GpuBuffer[]) {
				const enc = device.createCommandEncoder();
				for (const buffer of cleared) enc.clearBuffer(buffer, 0, buffer.size);
				device.queue.submit([enc.finish()]);
			},
			close: () => void letGo(device, { buffers, objects, leases }),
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
		status: () => mapped,
		async solve({
			areasM2,
			replicates,
			signed,
			sources,
			slots,
			whole = false,
			noise,
			stopped,
			cacheKey,
		}) {
			const hasPlanar = sources.some((s) => s.planar !== null);
			const hasExtra = sources.some((s) => Boolean(s.extraMoments?.cells.length));
			if (cacheKey && !hasPlanar && !hasExtra) {
				const hit = retained.get(cacheKey);
				if (
					hit &&
					!hit.light.gone &&
					!hit.hasPlanar &&
					!hit.hasExtra &&
					hit.keptPhotons.length === sources.length &&
					hit.keptPhotons.every(
						(arr, si) =>
							arr.length === sources[si]!.photons.length &&
							arr.every((k, pi) => k === sources[si]!.photons[pi]!.kept),
					) &&
					hit.gatheredBufs.every((g, si) => {
						const cur = gatheredKeyOf(sources[si]!.gathered);
						if (!g && !cur) return true;
						return Boolean(g && cur && g.every((b, bi) => b === cur[bi]));
					})
				) {
					retained.delete(cacheKey);
					retained.set(cacheKey, hit);
					capacity?.touchCache(hit.id);
					hit.light.hold();
					mapped = { ...mapped, retainedHits: mapped.retainedHits + 1 };
					return hit.light;
				}
			}
			const ops = everywhere.scope();
			const cells = areasM2.length;
			if (cells === 0 || replicates > 8) return { refused: 'light-shape' };
			const operators = sources.flatMap((s) => [s.fieldOperator, s.momentOperator]);
			if (operators.some((op) => !op.allSeriesEligible || op.cellCount !== cells))
				return { refused: 'light-operator' };
			const shop = workshop();
			const pages = new Map<string, LightPage>();
			let pageLease: CapacityLease | null = null;
			const pageBytes = cells * PAGE.stride * 4;
			const bytes = sources.length * pageBytes + 2 * cells * 12;
			let irradiance: GpuBuffer | null = null;
			let shownOfAll: GpuBuffer | null = null;
			const dropPages = () => {
				const buffers = [...pages.values()].map(({ buffer }) => buffer);
				if (irradiance) buffers.push(irradiance);
				if (shownOfAll) buffers.push(shownOfAll);
				irradiance = shownOfAll = null;
				void letGo(device, { buffers, leases: [pageLease] });
			};
			let settled = false;
			const refuse = (refused: string) => ({ refused });
			try {
				pageLease = capacity?.reserve(OWNER, { gpu: bytes, cpu: 0 }, 'committed-optical') ?? null;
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
				const scratch = await shop.make([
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
				const [areas, leaf, moment, fieldLanes, momentLanes, peak, sums, variances, scales] =
					scratch as [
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
					for (const { sourceId } of sources)
						pages.set(sourceId, {
							buffer: device.createBuffer({ size: pageBytes, usage: RW }),
							checks: [],
						});
					irradiance = device.createBuffer({ size: cells * 12, usage: RW });
					shownOfAll = device.createBuffer({ size: cells * 12, usage: RW });
				});
				if (!madePages) return refuse('out-of-memory');
				shop.clear(sums, variances, scales);

				for (const [s, source] of sources.entries()) {
					if (stopped()) return null;
					const { sourceId, gathered, planar, fieldOperator, momentOperator } = source;
					shop.clear(leaf, moment, fieldLanes, peak);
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
					if (noise && !(await spread(fieldOperator, photons))) return refuse('light-budget');
					const taken: Part = {
						buffer: moment,
						at: 0,
						quantum: first.kept.momentQ,
						counts: [replicates * roots],
						power: true,
					};
					const power: Part = { ...taken, quantum: first.kept.leafQ };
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
						for (const [c, part] of lanesOf.entries()) {
							raise(part, { ...byReplicate, lane: c, lanes: 1 }, fieldLanes, c, mean(part));
							if (noise && !(await spread(fieldOperator, part, c))) return refuse('light-budget');
						}
						tallyOf([{ part: lanesOf[0]!, quanta: planar.quanta }], s, PLANAR);
					}
					const page = pages.get(sourceId)!.buffer;
					const checks: GpuNeumannLaneCheck[] = [];
					/** Reconstructs lanes into the page; says why it did not. */
					const settle = async (
						operator: PackedGpuNeumannOperator,
						light: GpuBuffer,
						lanes: number,
						nonnegative: (lane: number) => boolean,
						into: number,
						powerLane: number,
					): Promise<string | null> => {
						const solved = await reconstructor.reconstructLanes({
							operator,
							gpuLightDf: light,
							laneCount: lanes,
							nonnegative: Array.from({ length: lanes }, (_, l) => nonnegative(l)),
							readback: false,
							keepOnGpu: true,
						});
						if (!solved) return 'light-budget';
						checks.push(...solved.checks);
						const { gpuSolvedDf, gpuLease } = solved;
						if (!solved.ok || !gpuSolvedDf)
							return `light-check:${solved.checks.find((c) => !c.ok)?.reason}`;
						const words = Uint32Array.of(cells, lanes, into, powerLane, 0, 0, 0, 0);
						new Float32Array(words.buffer).set([DARK_POWER], 4);
						if (powerLane === POWER)
							shop.run('findPeak', words, { 1: gpuSolvedDf, 2: peak }, cells);
						shop.run('fillPage', words, { 1: gpuSolvedDf, 2: peak, 3: page }, cells);
						void letGo(device, { buffers: [gpuSolvedDf], leases: [gpuLease] });
						return null;
					};
					const failed = await settle(
						fieldOperator,
						fieldLanes,
						gathered?.seen ? 6 : 3,
						(l) => !signed[l % 3],
						PAGE.field,
						NONE,
					);
					if (failed) return refuse(failed);
					for (let from = 0; from < MOMENT_LANES; from += LANES_TOGETHER) {
						const lanes = Math.min(LANES_TOGETHER, MOMENT_LANES - from);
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
						if (source.extraMoments?.cells.length) {
							// What the CPU made of a few cells joins as integers of its own.
							// Nothing reads the replicates of this source any more.
							const own = await addExtra(shop, leaf, source.extraMoments, from, lanes);
							if (!own) return refuse('light-budget');
							raise(own, { perReplicate: 0, perCell: lanes, lanes }, momentLanes, 0, mean(own));
						}
						const failed = await settle(
							momentOperator,
							momentLanes,
							lanes,
							(l) => from + l === POWER,
							PAGE.moments + from,
							from === 0 ? POWER : POWER_IN_PAGE,
						);
						if (failed) return refuse(failed);
					}
					// It is shown as it was gathered: nothing reconstructs it.
					shop.clear(fieldLanes);
					if (gathered?.shown)
						raise(
							gathered.shown,
							{ ...byReplicate, lanes: 3 },
							fieldLanes,
							0,
							mean(gathered.shown),
						);
					shop.run(
						'fillPage',
						Uint32Array.of(cells, 3, PAGE.shown, NONE, 0, 0, 0, 0),
						{ 1: fieldLanes, 2: peak, 3: page },
						cells,
					);
					pages.set(sourceId, { buffer: page, checks });
					if (s === 0) shop.clear(irradiance!, shownOfAll!);
					for (const [lane, all] of [
						[PAGE.field, irradiance!],
						[PAGE.shown, shownOfAll!],
					] as const) {
						const words = Uint32Array.of(cells, ONE, lane, 0);
						shop.run('blend', words, { 1: page, 2: all }, cells);
					}
				}

				let relative: number | null = null;
				if (noise) {
					const out = await shop.make([8 * noiseLanes, 24]);
					if (!out) return refuse('light-budget');
					let sum = 0;
					for (const [operator, light] of contrasts) {
						const solved = await reconstructor.reconstructLanes({
							operator,
							gpuLightDf: light,
							laneCount: noiseLanes,
							nonnegative: new Array<boolean>(noiseLanes).fill(false),
							readback: false,
							keepOnGpu: true,
						});
						if (!solved?.ok || !solved.gpuSolvedDf) return refuse('light-noise');
						const { gpuSolvedDf, gpuLease } = solved;
						const words = Uint32Array.of(cells, noiseLanes, ONE, 0);
						shop.run('squares', words, { 1: gpuSolvedDf, 2: areas, 3: out[0]! }, noiseLanes);
						const squares = await readPairs(shop, out[0]!, noiseLanes);
						void letGo(device, { buffers: [gpuSolvedDf], leases: [gpuLease] });
						if (!squares) return refuse('light-budget');
						sum += squares.reduce((a, b) => a + b, 0);
					}
					const words = Uint32Array.of(cells, 3, ONE, 0);
					shop.run('squaresOfAll', words, { 2: areas, 3: out[1]!, 4: irradiance! }, 3);
					const signal = await readPairs(shop, out[1]!, 3);
					if (!signal) return refuse('light-budget');
					relative = Math.sqrt(
						sum / (replicates * (replicates - 1)) / signal.reduce((a, b) => a + b, 0),
					);
				}
				const read = slots.length
					? await readBytes(shop, [
							[sums, variancesAt],
							[variances, scalesAt - variancesAt],
							[scales, 4 * objectives * sources.length],
						])
					: null;
				if (slots.length && !read) return refuse('light-budget');
				const tallies = new Map<string, SourceTallies>();
				for (const [s, { sourceId, gathered, planar }] of read ? sources.entries() : []) {
					const of = (kind: number) => pairsOf(read!, 8 * kept * (KINDS * s + kind), kept);
					tallies.set(sourceId, {
						photons: of(PHOTONS),
						gathered: gathered && of(GATHERED),
						planar: planar && of(PLANAR),
						variance: new Float32Array(read!, variancesAt + 4 * slots.length * s, slots.length),
						gatheredScale: new Float32Array(read!, scalesAt + 4 * objectives * s, objectives),
					});
				}
				if (stopped()) return null;
				settled = true;
				const [all, seen] = [irradiance!, shownOfAll!];
				irradiance = shownOfAll = null;
				const result = handOver({
					cells,
					pages,
					tallies,
					noise: relative,
					bytes,
					irradiance: all,
					shown: seen,
					letGo: () => {
						[irradiance, shownOfAll] = [all, seen];
						dropPages();
					},
				});
				if (cacheKey && !hasPlanar && !hasExtra && !result.gone) {
					const existing = retained.get(cacheKey);
					if (existing) dropRetained(existing);
					while (retained.size >= MAX_RETAINED_LIGHTS) {
						const oldest = retained.values().next().value;
						if (!oldest) break;
						dropRetained(oldest);
					}
					result.hold();
					const id = `gpu-resident-light-cache:${++retainedSerial}`;
					const entry: RetainedEntry = {
						key: cacheKey,
						id,
						light: result,
						keptPhotons: sources.map((s) => s.photons.map((p) => p.kept)),
						gatheredBufs: sources.map((s) => gatheredKeyOf(s.gathered)),
						hasPlanar,
						hasExtra,
					};
					retained.set(cacheKey, entry);
					capacity?.registerCache({
						id,
						owner: 'gpu-resident-light-cache',
						bytes: { gpu: 0, cpu: 0 },
						recomputeCostMs: 400,
						yields: true,
						isPinned: () => false,
						evict: () => dropRetained(entry, true),
					});
				}
				return result;
			} finally {
				shop.close();
				if (!settled) dropPages();
			}
		},
	};

	/** Pages and their sums, for whoever holds them; the last one lets go of them. */
	function handOver(parts: {
		readonly cells: number;
		readonly pages: ReadonlyMap<string, LightPage>;
		readonly tallies: ReadonlyMap<string, SourceTallies>;
		readonly noise: number | null;
		readonly bytes: number;
		readonly irradiance: GpuBuffer;
		readonly shown: GpuBuffer;
		readonly letGo: () => void;
	}): ResidentLight {
		let holders = 1;
		let lost = false;
		void device.lost.then(() => {
			lost = true;
		});
		const { cells, pages, tallies, noise, bytes, irradiance, shown } = parts;
		const made: ResidentLight = {
			device,
			cells,
			pages,
			tallies,
			irradiance,
			noise,
			bytes,
			get gone() {
				return holders === 0 || lost;
			},
			hold() {
				if (holders > 0) holders++;
			},
			letGo() {
				if (holders > 0 && --holders === 0) parts.letGo();
			},
			async show({ target, cellsAt, bandsAt, cells: of, matte, bandWorth, gains }) {
				if (holders === 0 || lost) return false;
				holders++;
				const own = workshop();
				try {
					const room = await own.make([of.byteLength, matte.byteLength, bandWorth.byteLength]);
					if (!room) return false;
					device.queue.writeBuffer(room[0]!, 0, of);
					device.queue.writeBuffer(room[1]!, 0, matte);
					device.queue.writeBuffer(room[2]!, 0, bandWorth);
					const count = of.length / 4;
					let first = 1;
					for (const [sourceId, { buffer }] of pages) {
						const words = new Uint32Array(8);
						words.set([count, 0, first, cellsAt, bandsAt]);
						new Float32Array(words.buffer).set([gains[sourceId] ?? 1], 1);
						const bound = { 1: buffer, 2: room[0]!, 3: room[1]!, 4: target, 5: room[2]! };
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
					for (const [p, { buffer }] of [...pages.values()].entries())
						for (const [i, at] of rows.entries())
							enc.copyBufferToBuffer(buffer, at * row, back, p * each + i * row, row);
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
					for (const [sourceId, { buffer }] of pages) {
						const gain = Float32Array.of(gains[sourceId] ?? 1);
						const bits = new Uint32Array(gain.buffer)[0]!;
						if (gain[0] === 0) continue;
						for (const [lane, all] of [
							[PAGE.field, ofField],
							[PAGE.shown, ofShown],
						] as const)
							own.run('blend', Uint32Array.of(cells, bits, lane, 0), { 1: buffer, 2: all }, cells);
					}
					settled = true;
					return handOver({
						...parts,
						irradiance: ofField,
						shown: ofShown,
						letGo() {
							sums.close();
							made.letGo();
						},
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
				const page = pages.get(sourceId)?.buffer;
				if (!page) return null;
				const here = lost ? null : await bring(page, cells * PAGE.stride * 4).catch(() => null);
				if (here || !lost) return here;
				const taken = await device.takenAlong?.(page);
				return taken ? new Float32Array(taken, 0, cells * PAGE.stride) : null;
			},
			takeAlong: () => device.takeAlong?.([...pages.values()].map(({ buffer }) => buffer)),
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
		{ cells: lit, values }: { readonly cells: Uint32Array; readonly values: Float64Array },
		from: number,
		lanes: number,
	): Promise<Part | null> {
		const ops = everywhere.scope();
		let most = 0;
		for (const value of values) most = Math.max(most, Math.abs(value));
		const quantum = 2 ** (50 - Math.ceil(Math.log2(Math.max(most, 1e-30))));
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

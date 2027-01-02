/**
 * WS8 · the samples of a view tile, traced on the GPU.
 *
 * The same paths as the CPU traces, by the same draws, so either can take over from the other. The
 * GPU gives back every pixel it cannot settle, and all pixels when it is gone. Its work is cut into
 * short submissions, so that the page can draw between them; how much goes into one follows from
 * how long the last ones took, whatever the machine.
 *
 * The world stays on the GPU between views, charged to the optical capacity as something that can
 * be made again, and leaves when others need the room.
 */
import type { CausticTraceRuntime } from '../g4/publication';
import type { CausticPatches, SolvedCaustic } from '../g4/caustic-closure';
import { daylightShown } from '../g4/received-daylight';
import { rowLookup } from '../g4/packed-views';
import { lateField } from '../g4/packed-field';
import { lateSolveIn } from '../g4/resident-solve';
import type { ReconstructedReceiverField } from '../g4/receiver-reconstruction';
import type { Rgb } from '../diffuse/types';
import type { UReceiverStoreIdentity } from '../g4/u-receiver-types';
import type { DiffuseSources } from '../diffuse/types';
import type { GuideTargets } from '../transport/broad-guide';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { yieldCooperative } from '../optics/yield';
import { flatSheets } from '../optics/flat-sheet';
import type { StackEntry, TraceContext } from '../transport/context';
import type { SurfaceShading } from '../optics/types';
import type { OwnershipBlock } from '../transport/ownership';
import type { BounceFilter } from '../transport/bounce-filter';
import type { TileBlock } from '../transport/tile-block';
import type { TraceView } from '../transport/view-rays';
import {
	BATCH,
	BATCHES,
	createPacer,
	openBatches,
	RUN,
	SUM_BYTES,
	UNIFORM_STRIDE,
	type Batches,
	type Pace,
	type Slot,
} from './batches';
import {
	COMPUTE,
	hasRoom,
	MAP_READ,
	openDevice,
	releaseGpuObject,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
	wasLeft,
} from './device';
import { createGpuFilter, type GpuFilter } from './filter-gpu';
import { letGo } from './let-go';
import { closeTables, holdTable, type SharedTable } from './shared-tables';
import {
	openResidentTileDisplay,
	type ResidentTileAccumulator,
	type ResolvedPass,
} from './resident-tile-gpu';
import { solvePatches, type PatchSweep } from './patch-paths';
import { createProbeSorter, type ProbeSorter } from './probe-classes';
import { createPatchLightSolver, type PatchLightSolver, type PatchTrace } from './patch-solve';
import { probesReader } from './probes-reader';
import { sumsReader } from './sums-reader';
import {
	aimListsOf,
	cameraMedia,
	packCausticLightSteps,
	packView,
	packWorldSteps,
	UNIFORM_BYTES,
	type AimLists,
	type PackedWorld,
} from './view-pack';
import { MOST_PATCHES, PATCH_ROWS } from './wgsl/patches';
import { PROBE_ROWS } from './wgsl/probes';
import { SUM_ROWS } from './wgsl/sums';
import { LISTS_PROGRAM, VIEW_PROGRAM } from './wgsl/program';

/** Patches that share a list at most, as a power of two: past this it says little about them. */
const MOST_SHARING = 4;
/**
 * Lists take no more than this while sharing can help: about six galleries with one for each patch.
 * In Worlds of sixteen, four patches to a list cost 2 % more noise and sixteen 4 %.
 */
const MOST_LIST_BYTES = 32 * 2 ** 20;
/** Lists that one submission makes at first. */
const FIRST_LISTS = 512;
/** Pixels whose sums are read at a time, about 10 ms of work. */
const READ = 4096;
const OWNER = 'gpu-view';

/** What a view reads. The same objects mean the same world. */
export type GpuWorldInput = {
	readonly ctx: TraceContext;
	readonly sources: DiffuseSources;
	readonly caustic: {
		readonly runtime: CausticTraceRuntime;
		readonly identity: UReceiverStoreIdentity | null;
		/** `null` as long as it is being solved. */
		readonly solved: SolvedCaustic | null;
	} | null;
};
type Clock = { readonly due: () => boolean; readonly pause: () => Promise<boolean> };
export type GpuTileInput = {
	readonly view: TraceView;
	readonly width: number;
	readonly height: number;
	readonly samples: number;
	readonly seed: number;
	/** 0 without caustic light. */
	readonly eyeSeed: number;
	readonly stack: readonly StackEntry[];
};
export type GpuTile = {
	/** Which pixels the tile owns, or `null` when the CPU has to say. */
	own(input: {
		readonly shading: ReadonlyMap<string, SurfaceShading>;
		readonly capped: boolean;
		readonly stopped: () => boolean;
	}): Promise<OwnershipBlock | null>;
	/** Adds samples `from … to` of the pixels and gives back those it could not; `null` when stopped. */
	trace(input: {
		readonly pixels: readonly number[];
		/** Pixels that only the caustic light brings in. */
		readonly only: ReadonlySet<number>;
		readonly from: number;
		readonly to: number;
		readonly stopped: () => boolean;
		readonly add: (block: TileBlock) => void;
	}): Promise<readonly number[] | null>;
	/** What `correctionSteps` of the filter gives, or `null` when the CPU has to work it out. */
	average(filter: BounceFilter): Promise<Float32Array | null>;
	/**
	 * Optional GPU-resident display path (zero `slot.result` bulk readbacks, zero `writeTexture` uploads).
	 * Present when the relayed Canvas device supports texture export and capacity permits.
	 */
	readonly resident?: {
		setAlpha(alpha: Float32Array, only: ReadonlySet<number>): void;
		trace(input: {
			readonly pixels: readonly number[];
			readonly from: number;
			readonly to: number;
			readonly stopped: () => boolean;
		}): Promise<{
			readonly undecided: readonly number[];
			readonly banded: boolean;
			readonly settled: number;
		} | null>;
		patch(block: TileBlock): Promise<boolean>;
		resolve(passKey: string, last: boolean, stopped: () => boolean): Promise<ResolvedPass>;
		selectUneven(pixels: readonly number[], share: number): Promise<number[]>;
	};
	/** Whether it can trace more. */
	live(): boolean;
	/** Nothing keeps its world on the GPU after this. */
	end(): void;
};
export type GpuViewStatus = {
	/** Why the last view was left to the CPU. */
	readonly refused: string | null;
	readonly packMs: number;
	readonly listsMs: number;
	readonly bytes: number;
	readonly submissions: number;
	readonly longestSubmissionMs: number;
	/** Samples the GPU gave back, and all it was asked for. */
	readonly returned: number;
	readonly asked: number;
};

type Kernels = {
	readonly device: GpuDevice;
	readonly view: Promise<{
		readonly pipeline: GpuPipeline;
		readonly probes: GpuPipeline;
		readonly paths: GpuPipeline;
		readonly layout: unknown;
	}>;
	readonly lists: Promise<GpuPipeline>;
	readonly filter: Promise<GpuFilter>;
	readonly patchLight: Promise<PatchLightSolver>;
	readonly sorter: Promise<ProbeSorter>;
	lost: boolean;
};
type World = {
	readonly device: GpuDevice;
	readonly key: readonly unknown[];
	/** The first is that of `table`, which others read too. */
	readonly buffers: readonly GpuBuffer[];
	/** Tables that are charged where they are held: geometry, materials, patches, and sources. */
	readonly tables: readonly SharedTable[];
	readonly sources: GpuBuffer;
	readonly packed: PackedWorld;
	readonly lease: CapacityLease | null;
	/** Lists that are made for ordinary and for caustic light. */
	readonly listed: [number, number];
	/** The caustic light it has, or the powers that its lists were made for. */
	lit: object | null;
	gone: boolean;
};

export type GpuView = ReturnType<typeof createGpuView>;

export function createGpuView(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
	readonly onMap?: (event: {
		readonly bytes: number;
		readonly pixels: number;
		readonly samples: number;
		readonly elapsedMs: number;
	}) => void;
}) {
	const { capacity, onMap } = options;
	let opening: Promise<Kernels | null> | null = null;
	let deviceUsed: GpuDevice | null = null;
	/** What went wrong on the device. It answers with zeros from then on, so it is not asked again. */
	let failure: string | null = null;
	let world: World | null = null;
	/** Most recently resolved resident display textures, kept alive for denoiser/overlay until replaced. */
	let retainedDisplay: ResidentTileAccumulator | null = null;
	/** Whether a tile reads the world now. */
	let busy = 0;
	/** Units of work that fill one submission: pixels times samples, and patches. */
	const paces: Record<'sample' | 'probe' | 'list' | 'path', Pace> = {
		sample: { units: BATCH / 8 },
		probe: { units: BATCH / 4 },
		list: { units: FIRST_LISTS },
		path: { units: BATCH / 8 },
	};
	let status: GpuViewStatus = {
		refused: null,
		packMs: 0,
		listsMs: 0,
		bytes: 0,
		submissions: 0,
		longestSubmissionMs: 0,
		returned: 0,
		asked: 0,
	};

	async function kernels(): Promise<Kernels | null> {
		if (!opening) {
			const own: Promise<Kernels | null> = (options.device ?? openDevice)()
				.then((device) => device && build(device))
				.catch(() => null);
			opening = own;
			// That there is no device for now is not kept: another may be named.
			void own.then((made) => {
				if (!made && opening === own) opening = null;
			});
		}
		const held = await opening;
		return held?.lost ? null : held;
	}
	function build(device: GpuDevice): Kernels {
		deviceUsed = device;
		const storage = (binding: number, type: string) => ({
			binding,
			visibility: COMPUTE,
			buffer: { type },
		});
		const layout = device.createBindGroupLayout({
			entries: [
				{
					binding: 0,
					visibility: COMPUTE,
					buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: UNIFORM_BYTES },
				},
				...[1, 2, 3, 4, 5, 6, 8].map((binding) => storage(binding, 'read-only-storage')),
				storage(7, 'storage'),
			],
		});
		const compile = (code: string, entryPoint: string, how: unknown) =>
			device.createComputePipelineAsync({
				layout: how,
				compute: { module: device.createShaderModule({ code }), entryPoint },
			});
		const made: Kernels = {
			device,
			view: Promise.all(
				['addSample', 'probePixel', 'tracePatch'].map((entryPoint) =>
					compile(
						VIEW_PROGRAM,
						entryPoint,
						device.createPipelineLayout({ bindGroupLayouts: [layout] }),
					),
				),
			).then(([pipeline, probes, paths]) => ({
				pipeline: pipeline!,
				probes: probes!,
				paths: paths!,
				layout,
			})),
			lists: compile(LISTS_PROGRAM, 'aimLists', 'auto'),
			filter: createGpuFilter(device, capacity),
			patchLight: createPatchLightSolver(device, capacity),
			sorter: createProbeSorter(device, capacity),
			lost: false,
		};
		// Whoever uses them finds out; until then nobody listens.
		made.view.catch(() => {});
		made.lists.catch(() => {});
		made.filter.catch(() => {});
		made.patchLight.catch(() => {});
		made.sorter.catch(() => {});
		void device.lost.then(() => {
			made.lost = true;
			drop();
			retainedDisplay?.dispose();
			retainedDisplay = null;
			// Whoever asks next asks for a device again.
			if (deviceUsed === device) opening = null;
		});
		device.addEventListener('uncapturederror', ({ error }) => fail(made, error.message));
		return made;
	}
	function fail(kernels: Kernels, reason: string): void {
		if (kernels.lost) return;
		kernels.lost = true;
		failure = `gpu-error: ${reason.slice(0, 200)}`;
		drop();
	}

	function drop(): void {
		if (!world) return;
		world.gone = true;
		const own = world.buffers.slice(3);
		void letGo(world.device, { buffers: own, leases: [world.lease] });
		for (const table of world.tables) table.release();
		capacity?.unregisterCache(OWNER);
		world = null;
		status = { ...status, bytes: 0 };
	}

	const onDone = (ms: number) => {
		status = {
			...status,
			submissions: status.submissions + 1,
			longestSubmissionMs: Math.max(status.longestSubmissionMs, ms),
		};
	};
	const pacerOf = (device: GpuDevice, pace: Pace) => createPacer(device, pace, onDone);

	/** The world on the GPU, made anew when anything it is made from has changed. */
	async function worldFor(
		{ ctx, sources, caustic }: GpuWorldInput,
		kernels: Kernels,
		{ due, pause }: Clock,
	): Promise<World | string | null> {
		const { device } = kernels;
		const key = [
			ctx.scene.epoch(),
			ctx.closure?.solution ?? null,
			sources.key,
			JSON.stringify([...ctx.shading]),
			caustic?.runtime.provider ?? null,
		];
		if (world && !world.gone && world.key.every((part, i) => part === key[i])) {
			capacity?.touchCache(OWNER);
			return world;
		}
		drop();
		const started = performance.now();
		const steps = packWorldSteps(
			ctx,
			sources,
			caustic && { runtime: caustic.runtime, identity: caustic.identity },
			[...flatSheets(ctx.scene)],
		);
		let step = steps.next();
		for (; !step.done; step = steps.next()) if (due() && !(await pause())) return null;
		const whole = step.value;
		if ('refused' in whole) return whole.refused;
		const parts = [whole.geometry, whole.materials, whole.patches, whole.patchLight];
		const own = parts.map((part) => part.byteLength);
		const most = device.limits.maxStorageBufferBindingSize;
		if (Math.max(...own, whole.sources.byteLength) > most) return 'buffer-size';
		// The geometry is that of all kernels. It, the materials with the lights and the patches are
		// tables, of which an edit sends only what it changed; only the light of the patches, which is
		// written in place, is a buffer of this World.
		const cpu = own[3]!;
		const reserve = ({ bytes }: AimLists) =>
			capacity?.reserve(OWNER, { gpu: cpu + bytes, cpu }, 'reproducible-cache') ?? null;
		let { lists } = whole;
		let lease: ReturnType<typeof reserve> = null;
		// A World that is too large for lists of every patch has neighbours share them.
		for (; ; lists = aimListsOf(whole.patchCount, whole.causticLists, lists.sharing + 1)) {
			const last = lists.sharing === MOST_SHARING;
			if (lists.bytes <= (last ? most : Math.min(most, MOST_LIST_BYTES))) {
				lease = reserve(lists);
				if (lease || !capacity) break;
			}
			if (last) return 'optical-budget';
		}
		const tables: SharedTable[] = [];
		for (const [kind, words] of [
			['geometry', whole.geometry],
			['materials', whole.materials],
			['view-patches', whole.patches],
			['view-sources', whole.sources],
		] as const) {
			const table = await holdTable(device, kind, words, capacity);
			if (typeof table === 'string') {
				lease?.release();
				for (const held of tables) held.release();
				return table;
			}
			tables.push(table);
		}
		const packed: PackedWorld = { ...whole, lists };
		const sizes = [...own, lists.bytes];
		const bytes = { gpu: cpu + lists.bytes, cpu };
		const buffers: GpuBuffer[] = [];
		const held: World = {
			device,
			key,
			buffers,
			tables,
			sources: tables[3]!.buffer,
			packed,
			lease,
			listed: [0, 0],
			lit: null,
			gone: false,
		};
		drop();
		world = held;
		const room = await hasRoom(device, () => {
			for (const [i, size] of sizes.entries())
				buffers.push(
					i < 3
						? tables[i]!.buffer
						: device.createBuffer({ size: Math.max(16, size), usage: USAGE.storage | USAGE.to }),
				);
		});
		if (held.gone) return null;
		if (!room) {
			if (!wasLeft(device)) capacity?.noteShortage();
			drop();
			return 'out-of-memory';
		}
		device.queue.writeBuffer(buffers[3]!, 0, parts[3]!);
		if (whole.resident) {
			const { late, ...view } = whole.resident;
			const shown =
				late.light.device === device &&
				(await late.light.show({ ...view, target: buffers[3]!, gone: () => held.gone }));
			if (held.gone) return null;
			if (!shown) {
				drop();
				return 'light-lost';
			}
		}
		const packMs = performance.now() - started;
		status = { ...status, packMs, listsMs: 0, bytes: bytes.gpu };
		capacity?.registerCache({
			id: OWNER,
			owner: OWNER,
			bytes,
			recomputeCostMs: 2 * packMs,
			isPinned: () => busy > 0,
			evict: drop,
		});
		return held;
	}

	/** Has the world's bounces aim at caustic light, and shows that light once it is solved. */
	async function light(
		held: World,
		{ device }: Kernels,
		lit: object,
		targets: Parameters<typeof packCausticLightSteps>[1],
		exitance: Float64Array | null,
		{ due, pause }: Clock,
	): Promise<boolean> {
		if (held.lit === lit) return true;
		held.lit = null;
		held.listed[1] = 0;
		const steps = packCausticLightSteps(held.packed, targets, exitance);
		let step = steps.next();
		for (; !step.done; step = steps.next()) if (due() && !(await pause())) return false;
		if (held.gone) return false;
		const { patchLight } = held.packed;
		for (const { at, count } of step.value)
			device.queue.writeBuffer(held.buffers[3]!, 4 * at, patchLight, at, count);
		held.lit = lit;
		return true;
	}

	/** Makes the lists of one kind of light that are still missing. */
	async function list(
		held: World,
		{ device, lists }: Kernels,
		kind: 0 | 1,
		{ due, pause }: Clock,
	): Promise<boolean> {
		const { packed, buffers, listed } = held;
		if (listed[kind] >= packed.lists.count) return !held.gone;
		const started = performance.now();
		const pipeline = await lists;
		const view = { key: '', width: 1, height: 1, inverseProjection: UNIT, world: UNIT };
		const words = new Uint32Array(packView(packed, { view, samples: 1, seed: 0, stack: [] }));
		const pace = paces.list;
		const pacer = pacerOf(device, pace);
		const listLayout = pipeline.getBindGroupLayout(0);
		const spent: GpuBuffer[] = [];
		const spentGroups: unknown[] = [];
		let sound = !held.gone;
		while (sound && listed[kind] < packed.lists.count) {
			const first = listed[kind];
			const count = Math.min(
				16 * Math.min(Math.ceil(pace.units / 16), device.limits.maxComputeWorkgroupsPerDimension),
				packed.lists.count - first,
			);
			words.set([first, count, kind], 41);
			const uniform = device.createBuffer({
				size: UNIFORM_BYTES,
				usage: USAGE.uniform | USAGE.to,
			});
			spent.push(uniform);
			device.queue.writeBuffer(uniform, 0, words);
			const encoder = device.createCommandEncoder();
			const pass = encoder.beginComputePass();
			pass.setPipeline(pipeline);
			const group = device.createBindGroup({
				layout: listLayout,
				entries: [uniform, ...buffers].map((buffer, i) => ({
					binding: i === 5 ? 6 : i,
					resource: { buffer },
				})),
			});
			spentGroups.push(group);
			pass.setBindGroup(0, group);
			pass.dispatchWorkgroups(Math.ceil(count / 16));
			pass.end();
			await pacer.submit(encoder.finish(), count);
			listed[kind] = first + count;
			sound = (!due() || (await pause())) && !held.gone;
		}
		await pacer.done();
		for (const group of spentGroups) releaseGpuObject(device, group);
		releaseGpuObject(device, listLayout);
		for (const uniform of spent) uniform.destroy();
		status = { ...status, listsMs: status.listsMs + performance.now() - started };
		return sound && !held.gone;
	}

	async function tileOf(
		held: World,
		ready: Kernels,
		{ pipeline, probes, layout }: Awaited<Kernels['view']>,
		input: GpuTileInput,
	): Promise<GpuTile | null> {
		const { device, filter } = ready;
		const { packed, buffers } = held;
		const { view, width, height, samples, seed, eyeSeed, stack } = input;
		const uniforms = new Uint32Array(
			packView(packed, {
				view: { ...view, width, height },
				samples,
				seed,
				eyeSeed,
				aimed: packed.patchCount > 0,
				stack,
			}),
		);
		// In use from here on, so that making room for the batches does not evict the world.
		busy++;
		const batches = await openBatches({
			device,
			layout,
			world: buffers,
			sources: held.sources,
			owner: OWNER,
			capacity,
			onDone,
		});
		if (!batches || held.gone) {
			batches?.close();
			busy--;
			return null;
		}
		const { slots } = batches;
		const { entries } = packed.scene;
		const read = sumsReader(entries, eyeSeed !== 0);
		let ended = false;
		// Open GPU-resident display accumulator when relayed texture export is available.
		const nextDisplay = await openResidentTileDisplay({
			device,
			width,
			height,
			caustic: eyeSeed !== 0,
			capacity,
			filter: await filter,
			entries,
		});
		if (nextDisplay) {
			if (ready.lost || held.gone) {
				nextDisplay.dispose();
				batches.close();
				busy--;
				return null;
			}
			retainedDisplay?.dispose();
			retainedDisplay = nextDisplay;
		}
		return {
			end() {
				if (ended) return;
				ended = true;
				busy--;
				batches.close();
				nextDisplay?.rest();
			},
			live: () => !ended && !held.gone && !ready.lost,
			...(nextDisplay
				? {
						resident: {
							setAlpha: (alpha: Float32Array, only: ReadonlySet<number>) =>
								nextDisplay.setAlpha(alpha, only),
							patch: (block: TileBlock) => nextDisplay.patchCpuBlock(block),
							resolve: (passKey: string, last: boolean, stopped: () => boolean) =>
								nextDisplay.resolve(passKey, last, stopped),
							selectUneven: (pixels: readonly number[], share: number) =>
								nextDisplay.selectUneven(pixels, share),
							async trace({ pixels, from, to, stopped }) {
								const left: number[] = [];
								let anyBanded = false;
								let totalSettled = 0;
								status = { ...status, asked: status.asked + pixels.length * (to - from) };
								const pace = paces.sample;
								const pacer = pacerOf(device, pace);
								const order = tiled(pixels, width);
								const maxChunk = Math.max(64, 64 * device.limits.maxComputeWorkgroupsPerDimension);
								let at = 0;
								for (let turn = 0; at < order.length; turn++) {
									const slot = slots[turn % BATCHES]!;
									if (stopped()) return null;
									if (held.gone) break;
									const chunk = Math.min(
										BATCH,
										maxChunk,
										Math.max(1024, Math.ceil(pace.units / 64) * 64),
									);
									const batch = order.subarray(at, at + chunk);
									const sample = new Uint32Array((RUN * UNIFORM_STRIDE) / 4);
									for (let s = from; s < to; s++) {
										const o = ((s - from) * UNIFORM_STRIDE) / 4;
										sample.set(uniforms, o);
										sample.set([0, batch.length, s], o + 41);
									}
									device.queue.writeBuffer(slot.list, 0, batch);
									device.queue.writeBuffer(slot.uniform, 0, sample);
									const size = batch.length * SUM_BYTES;
									for (let s = from; s < to && !held.gone; ) {
										const encoder = device.createCommandEncoder();
										if (s === from) encoder.clearBuffer(slot.sums, 0, size);
										const pass = encoder.beginComputePass();
										pass.setPipeline(pipeline);
										const until = Math.min(
											to,
											s + Math.max(1, Math.round(pace.units / batch.length)),
										);
										const units = (until - s) * batch.length;
										for (; s < until; s++) {
											pass.setBindGroup(0, slot.group, [(s - from) * UNIFORM_STRIDE]);
											pass.dispatchWorkgroups(Math.ceil(batch.length / 64));
										}
										pass.end();
										await pacer.submit(encoder.finish(), units);
										if (stopped()) return null;
									}
									if (held.gone) break;
									const acc = await nextDisplay.accumulateBatch({
										pixelsBuf: slot.list,
										sumsBuf: slot.sums,
										count: batch.length,
										samples: to - from,
									});
									if (!acc) return null;
									if (!acc.written) {
										fail(ready, 'a batch was not traced');
										break;
									}
									if (acc.banded) anyBanded = true;
									totalSettled += acc.settledCount;
									for (let k = 0; k < acc.undecided.length; k++) left.push(acc.undecided[k]!);
									at += batch.length;
								}
								if (stopped()) return null;
								await pacer.done();
								for (const pixel of order.subarray(at)) left.push(pixel);
								status = { ...status, returned: status.returned + left.length * (to - from) };
								return { undecided: left, banded: anyBanded, settled: totalSettled };
							},
						},
					}
				: {}),
			average: (layers) =>
				filter
					.then((held) => held.average(layers))
					.then(
						(averaged) => (ready.lost ? null : averaged),
						() => null,
					),
			async own({ shading, capped, stopped }) {
				const reader = probesReader(entries, shading, capped, eyeSeed !== 0);
				const total = width * height;
				const sweep = (keep?: Parameters<Batches['sweep']>[0]['keep']) =>
					batches.sweep({
						pipeline: probes,
						pace: paces.probe,
						total,
						rows: PROBE_ROWS,
						uniforms,
						words: (first, count) => [first, count],
						stopped: () => stopped() || held.gone,
						read: reader.add,
						...(keep ? { keep } : {}),
					});
				const sorter = await ready.sorter;
				const sorted = await sorter.sort({
					total,
					kinds: reader.kinds,
					from: reader.from,
					trace: sweep,
				});
				if (stopped() || held.gone) return null;
				if (sorted) {
					if (sorted.uncertain) return null;
					reader.addSorted(total, sorted);
					return reader.block();
				}
				const sound = await sweep();
				return sound && !reader.uncertain() ? reader.block() : null;
			},
			async trace({ pixels, only, from, to, stopped, add }) {
				const left: number[] = [];
				status = { ...status, asked: status.asked + pixels.length * (to - from) };
				const pace = paces.sample;
				const pacer = pacerOf(device, pace);
				const readings = slots.map(() => Promise.resolve());
				const order = tiled(pixels, width);
				/** Adds what the GPU has made of a batch; the rest of it, if any, is for the CPU. */
				const settle = async ({ result }: Slot, batch: Uint32Array, size: number) => {
					const tMap0 = onMap ? performance.now() : 0;
					const sums = await result
						.mapAsync(MAP_READ, 0, size)
						.then(() => {
							if (onMap)
								onMap({
									bytes: size,
									pixels: batch.length,
									samples: to - from,
									elapsedMs: performance.now() - tMap0,
								});
							return ended ? null : new Float32Array(result.getMappedRange(0, size));
						})
						.catch(() => null);
					let done = 0;
					while (sums && done < batch.length) {
						if (done) await yieldCooperative();
						if (stopped() || ended) return;
						// Its memory goes with the device.
						if (held.gone || sums.length === 0) break;
						const part = sums.subarray(done * SUM_ROWS * 4, (done + READ) * SUM_ROWS * 4);
						const some = batch.subarray(done, done + READ);
						const { block, undecided, written } = read(some, part, to - from, only);
						if (!written) {
							fail(ready, 'a batch was not traced');
							break;
						}
						add(block);
						for (const pixel of undecided) left.push(pixel);
						done += some.length;
					}
					if (sums && !ended) result.unmap();
					for (const pixel of batch.subarray(done)) left.push(pixel);
				};
				const maxChunk = Math.max(64, 64 * device.limits.maxComputeWorkgroupsPerDimension);
				let at = 0;
				for (let turn = 0; at < order.length; turn++) {
					const slot = slots[turn % BATCHES]!;
					await readings[turn % BATCHES];
					if (stopped()) return null;
					if (held.gone) break;
					const chunk = Math.min(BATCH, maxChunk, Math.max(1024, Math.ceil(pace.units / 64) * 64));
					const batch = order.subarray(at, at + chunk);
					const sample = new Uint32Array((RUN * UNIFORM_STRIDE) / 4);
					for (let s = from; s < to; s++) {
						const o = ((s - from) * UNIFORM_STRIDE) / 4;
						sample.set(uniforms, o);
						sample.set([0, batch.length, s], o + 41);
					}
					device.queue.writeBuffer(slot.list, 0, batch);
					device.queue.writeBuffer(slot.uniform, 0, sample);
					const size = batch.length * SUM_BYTES;
					for (let s = from; s < to && !held.gone; ) {
						const encoder = device.createCommandEncoder();
						if (s === from) encoder.clearBuffer(slot.sums, 0, size);
						const pass = encoder.beginComputePass();
						pass.setPipeline(pipeline);
						const until = Math.min(to, s + Math.max(1, Math.round(pace.units / batch.length)));
						const units = (until - s) * batch.length;
						for (; s < until; s++) {
							pass.setBindGroup(0, slot.group, [(s - from) * UNIFORM_STRIDE]);
							pass.dispatchWorkgroups(Math.ceil(batch.length / 64));
						}
						pass.end();
						if (s === to) encoder.copyBufferToBuffer(slot.sums, 0, slot.result, 0, size);
						await pacer.submit(encoder.finish(), units);
						if (stopped()) return null;
					}
					// It may have stopped halfway, and then says nothing.
					if (held.gone) break;
					readings[turn % BATCHES] = settle(slot, batch, size);
					at += batch.length;
				}
				await Promise.all(readings);
				if (stopped()) return null;
				for (const pixel of order.subarray(at)) left.push(pixel);
				status = { ...status, returned: status.returned + left.length * (to - from) };
				return left;
			},
		};
	}

	return {
		/** Samples of one `trace` at most. */
		run: RUN,
		/** Get the kernels ready, in the background. */
		async warm(): Promise<void> {
			const ready = await kernels();
			if (!ready) return;
			try {
				const { device } = ready;
				// A driver may put off some of its work until a program first runs, so run them on nothing.
				const usage = USAGE.uniform | USAGE.storage;
				const parts = Array.from({ length: 9 }, () =>
					device.createBuffer({ size: UNIFORM_STRIDE, usage }),
				);
				const { pipeline, probes, paths, layout } = await ready.view;
				const lists = await ready.lists;
				const entry = (binding: number) => ({
					binding,
					resource: { buffer: parts[binding]!, size: binding ? UNIFORM_STRIDE : UNIFORM_BYTES },
				});
				const encoder = device.createCommandEncoder();
				const pass = encoder.beginComputePass();
				pass.setPipeline(pipeline);
				const all = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(entry);
				const warmViewGroup = device.createBindGroup({ layout, entries: all });
				pass.setBindGroup(0, warmViewGroup, [0]);
				pass.dispatchWorkgroups(1);
				for (const other of [probes, paths]) {
					pass.setPipeline(other);
					pass.dispatchWorkgroups(1);
				}
				pass.setPipeline(lists);
				const some = [0, 1, 2, 3, 4, 6].map(entry);
				const warmListLayout = lists.getBindGroupLayout(0);
				const warmListGroup = device.createBindGroup({ layout: warmListLayout, entries: some });
				pass.setBindGroup(0, warmListGroup);
				pass.dispatchWorkgroups(1);
				pass.end();
				device.queue.submit([encoder.finish()]);
				releaseGpuObject(device, warmViewGroup);
				releaseGpuObject(device, warmListGroup);
				releaseGpuObject(device, warmListLayout);
				await device.queue.onSubmittedWorkDone();
				for (const part of parts) part.destroy();
			} catch {
				// A view finds out for itself what does not work.
			}
		},
		/** A tile the GPU traces, or `null` when the CPU has to. */
		async begin(input: GpuWorldInput, tile: GpuTileInput, clock: Clock): Promise<GpuTile | null> {
			const refuse = (refused: string) => {
				status = { ...status, refused };
				return null;
			};
			const ready = await kernels();
			if (!ready) return refuse(failure ?? 'no-webgpu');
			try {
				const held = await worldFor(input, ready, clock);
				if (held === null) return refuse('stopped');
				if (typeof held === 'string') return refuse(held);
				if (!cameraMedia(held.packed, tile.stack)) return refuse('camera-media');
				const { targets, solved } = input.ctx.closure
					? { targets: input.ctx.closure.targets?.(), solved: input.caustic?.solved }
					: {};
				if (solved && targets) {
					const lit = { ...targets, powers: solved.powers };
					if (!(await light(held, ready, solved, lit, solved.exitance, clock)))
						return refuse('stopped');
					if (!(await list(held, ready, 1, clock))) return refuse('stopped');
				}
				if (!(await list(held, ready, 0, clock))) return refuse('stopped');
				const view = await ready.view;
				if (held.gone) return refuse('evicted');
				status = { ...status, refused: null };
				return (await tileOf(held, ready, view, tile)) ?? refuse('optical-budget');
			} catch (error) {
				drop();
				return refuse(error instanceof Error ? error.message : 'gpu-view-failed');
			}
		},
		/**
		 * The caustic light of the patches, or `null` when it was stopped or the CPU has to solve it.
		 * It leaves the world ready for the view.
		 */
		async solve(
			input: GpuWorldInput & { readonly targets: GuideTargets; readonly patches: CausticPatches },
			clock: Clock,
			stopped: () => boolean,
		): Promise<SolvedCaustic | null> {
			const ready = await kernels();
			const { ctx, caustic, targets, patches } = input;
			if (!ready || !caustic || targets.count > MOST_PATCHES) return null;
			try {
				const held = await worldFor(input, ready, clock);
				if (held === null || typeof held === 'string') return null;
				const { paths, layout } = await ready.view;
				if (held.gone || held.packed.patchCount !== targets.count) return null;
				busy++;
				const batches = await openBatches({
					device: ready.device,
					layout,
					world: held.buffers,
					sources: held.sources,
					owner: OWNER,
					capacity,
					onDone,
				});
				try {
					if (!batches) return null;
					const view = { key: '', width: 1, height: 1, inverseProjection: UNIT, world: UNIT };
					const over = () => stopped() || held.gone;
					const sweepOf = (
						mode: 1 | 2,
						seed: number,
						paths_: Uint32Array,
						read: Parameters<PatchSweep>[3],
						keep?: Parameters<PatchTrace>[3],
					) =>
						batches.sweep({
							pipeline: paths,
							pace: paces.path,
							total: paths_.length,
							rows: PATCH_ROWS,
							uniforms: new Uint32Array(
								packView(held.packed, {
									view,
									samples: 1,
									seed,
									eyeSeed: seed,
									aimed: true,
									stack: [],
								}),
							),
							words: (_, count) => [0, count, mode],
							list: paths_,
							stopped: over,
							read,
							...(keep ? { keep } : {}),
						});
					const sweep: PatchSweep = (...asked) => sweepOf(...asked);
					const { cells } = held.packed;
					const aim = async (powers: Float64Array) =>
						(await light(held, ready, powers, { ...targets, powers }, null, clock)) &&
						(await list(held, ready, 1, clock));
					const { field } = caustic.runtime;
					const late = lateSolveIn(field);
					if (late?.light.shown) {
						// Its light is here, so the light that patches send on is summed here too.
						const solver = await ready.patchLight;
						const rowOf = rowLookup(field.cellIds);
						late.hold();
						try {
							const found = await solver.solve({
								targets,
								scene: ctx.scene,
								trace: (mode, seed, paths_, keep) => sweepOf(mode, seed, paths_, () => {}, keep),
								shown: field.daylight
									? {
											values: late.light.shown,
											rowOf: Uint32Array.from(cells, ({ cellId }) => rowOf(cellId)),
										}
									: null,
								aim,
								stopped: over,
							});
							if (found !== 'undecided') return found;
						} finally {
							late.letGo();
						}
					}
					const shown = await shownOf(field);
					return await solvePatches({
						targets,
						patches,
						scene: ctx.scene,
						sweep,
						here: async () => (await lateField(field)?.fill()) ?? true,
						shown: shown && ((cell) => shown(cells[cell]!.cellId)),
						aim,
						...clock,
					});
				} finally {
					batches?.close();
					busy--;
				}
			} catch {
				drop();
				return null;
			}
		},
		release: () => {
			retainedDisplay?.dispose();
			retainedDisplay = null;
			const device = world?.device ?? deviceUsed;
			drop();
			if (device) closeTables(device);
		},
		status: () => status,
	};
}

/** What daylight has the cells show, from the CPU or from where it was solved. */
async function shownOf(field: ReconstructedReceiverField) {
	const late = lateSolveIn(field);
	if (!late || !field.daylight) return daylightShown(field);
	const values = await late.light.readShown();
	if (!values) throw new Error('light-lost');
	const rowOf = rowLookup(field.cellIds);
	return (cellId: string): Rgb | null => {
		const at = 3 * rowOf(cellId);
		return at < 0 ? null : [values[at]!, values[at + 1]!, values[at + 2]!];
	};
}

const UNIT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Pixels in the order of small squares, whose paths run alike. */
export function tiled(pixels: readonly number[], width: number): Uint32Array {
	const squares = Math.ceil(width / 8);
	let last = 0;
	for (const pixel of pixels) if (pixel > last) last = pixel;
	const rows = (Math.floor(last / width) >> 3) + 1;
	/** One more than the pixel at each place, or 0. */
	const places = new Uint32Array(rows * squares * 64);
	for (const pixel of pixels) {
		const y = Math.floor(pixel / width);
		const x = pixel - y * width;
		places[((y >> 3) * squares + (x >> 3)) * 64 + (y & 7) * 8 + (x & 7)] = pixel + 1;
	}
	const order = new Uint32Array(pixels.length);
	let at = 0;
	for (const place of places) if (place) order[at++] = place - 1;
	return order;
}

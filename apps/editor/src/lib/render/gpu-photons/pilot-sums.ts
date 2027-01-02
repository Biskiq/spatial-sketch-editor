/**
 * G4 · the pilots of a plan, from the first root to the sums that the planner decides by.
 *
 * All lights go out together. What each root lit stays on the GPU, and the CPU reads what the plan
 * asks: evidence by caster and aim, then what a split of each cell would bring, then the spread of
 * every region that was lit. Roots that single precision cannot settle are traced on the CPU and join
 * the others. Where anything has no room, the whole answer is `null` and the CPU makes the pilots.
 */
import { groupsOf } from '../gpu-view/folding';
import { traceForwardRoot, validateForwardProducerBinding } from '../g4/forward-transport';
import type { ForwardTransportContext } from '../g4/forward-transport';
import type { ReceiverCell, ReceiverMesh } from '../g4/receiver-coverage';
import { WS6_MAX_SUPPORT_DEPTH } from '../g4/receiver-support-forest';
import type {
	PilotSession,
	PilotSummer,
	PilotTally,
	ResidentPhotonBeginInput,
} from '../g4/solve-help';
import type {
	Ws6PilotSpread,
	Ws6ValidationRegions,
	Ws6ValidationVarianceSummary,
} from '../g4/ws6-adaptive-mesh';
import type { SplitMoments, SplitSums } from '../g4/ws6-partition-choice';
import { ws6PilotDepositScores } from '../g4/ws6-pilots';
import { createPacer, UNIFORM_STRIDE, type Pace } from '../gpu-view/batches';
import {
	COMPUTE,
	hasRoom,
	MAP_READ,
	openDevice,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuEncoder,
	type GpuPipeline,
	wasLeft,
} from '../gpu-view/device';
import { createFaults, keepOpening } from '../gpu-view/faults';
import { letGo } from '../gpu-view/let-go';
import { holdTable, type SharedTable } from '../gpu-view/shared-tables';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { createSliceClock, runCooperativeSteps } from '../optics/cooperative';
import { askPaths } from './photon-pack';
import { packResidentWorldSteps } from './resident-photons';
import { above, exactCasterPilots, pilotTallyWords, readPilotTally } from './pilot-evidence';
import {
	createKeptPilots,
	pilotHostBytes,
	pilotLaunchName,
	type KeptPilots,
	type PilotSource,
} from './kept-pilots';
import { worldObjects } from '../g4/world-objects';
import {
	BOXED_REGION,
	LOST_CELL,
	NO_NODE,
	PILOT_AIM_WORDS,
	PILOT_BITS,
	PILOT_KEEP_PROGRAM,
	PILOT_HEAD_BASE,
	PILOT_HEAD_WORDS,
	PILOT_MOMENT_WORDS,
	PILOT_NODE_WORDS,
	PILOT_PACKED_WORDS,
	PILOT_PAIR_WORDS,
	PILOT_REGION_WORDS,
	PILOT_ROOT_WORDS,
	PILOT_ROW_WORDS,
	PILOT_SUM_PROGRAM,
	PILOT_SUM_UNIFORM_WORDS,
	PILOT_TRACE_PROGRAM,
	SPLIT_CELL,
} from './wgsl/pilot-sums';
import { RESIDENT_UNIFORM_WORDS } from './wgsl/resident-photons';

const OWNER = 'gpu-pilot-sums';
/** Roots of a light that its waves have together, and the rows kept for each: twice what a gallery leaves. */
const LIGHT_ROOTS = 32_768;
const ROWS_PER_ROOT = 1;
/** Roots of a light that may be left to the CPU in one wave. */
const MAX_UNDECIDED = 1024;
/** Cells and parts of cells that may have enough light to be split: room at first, and at most. */
const NODES = 4096;
const MAX_NODES = 65_536;
const KERNELS = [
	'tally',
	'addCells',
	'countRows',
	'makeNodes',
	'takeNodes',
	'addNodes',
	'packNodes',
	'settle',
	'placeRows',
	'addRegions',
	'packRegions',
] as const;
type Kernel = (typeof KERNELS)[number];

/** Bindings of every kernel but the uniforms, by their number in the program. */
const BOUND = {
	rows: 1,
	sums: 3,
	nodes: 4,
	made: 5,
	placeOf: 6,
	keyOf: 7,
	nodeOf: 8,
	cells: 9,
	settled: 10,
	tree: 11,
	lists: 12,
	boxes: 13,
	packed: 14,
} as const;
type Bound = Partial<Record<keyof typeof BOUND, GpuBuffer>>;

type Kernels = {
	readonly device: GpuDevice;
	readonly trace: GpuPipeline;
	readonly keep: GpuPipeline;
	readonly layout: unknown;
	readonly sums: Readonly<Record<Kernel, GpuPipeline>>;
};

export type PilotSumsStatus = {
	readonly refused: string | null;
	readonly roots: number;
	readonly rows: number;
	readonly nodes: number;
	readonly regions: number;
	readonly undecided: number;
	/** Roots taken over from an earlier solve, their rays, and the rays of all. */
	readonly keptRoots: number;
	readonly keptQueries: number;
	readonly queries: number;
	readonly mappedBytes: number;
	readonly submissions: number;
	readonly longestSubmissionMs: number;
};

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** What the packed World may take on this side before it is measured. */
const HOST_BYTES = 2 ** 23;
const HOST_LEAF_BYTES = 256;
/** Of what is handed out: a lit region with its four summaries, and a node with those of a light. */
const SPREAD_BYTES = 384;
const NODE_BYTES = 256;
/** Of the lists of the regions, by cell and region. */
const REGION_BYTES = 128;

/** Cells taken between two pauses. */
const STEP = 512;

type RegionTables = {
	/** Where each traced cell went: to a chosen one, to four parts, or nowhere. */
	readonly tree: Uint32Array;
	/** The regions of every chosen cell: where its own begin, then all of them. */
	readonly lists: Uint32Array;
	readonly boxes: Float32Array;
	/** Regions that are one cell and nothing else have the sums of the cell. */
	readonly alias: ReadonlyMap<number, readonly string[]>;
};

function* regionTablesSteps(
	traced: readonly ReceiverCell[],
	chosen: readonly ReceiverCell[],
	{ regions, ofLeaf, boxesOver }: Ws6ValidationRegions,
	mesh: ReceiverMesh,
): Generator<void, RegionTables, void> {
	const cellById = new Map(mesh.cells.map((cell) => [cell.cellId, cell]));
	yield;
	const chosenAt = new Map(chosen.map(({ cellId }, i) => [cellId, i]));
	const tree: number[] = new Array(traced.length).fill(LOST_CELL);
	yield;
	const place = (cell: ReceiverCell | undefined): number => {
		if (!cell) return LOST_CELL;
		if (cell.isLeaf) return chosenAt.get(cell.cellId) ?? LOST_CELL;
		const at = tree.length;
		tree.push(LOST_CELL, LOST_CELL, LOST_CELL, LOST_CELL);
		const { uMin, uMax, vMin, vMax } = cell.bounds;
		for (const id of cell.childCellIds) {
			const child = cellById.get(id);
			if (!child) continue;
			const { bounds: b } = child;
			const [u, v] = [b.uMin + b.uMax >= uMin + uMax, b.vMin + b.vMax >= vMin + vMax];
			tree[at + (u ? 1 : 0) + (v ? 2 : 0)] = place(child);
		}
		return (SPLIT_CELL | at) >>> 0;
	};
	for (const [i, { cellId }] of traced.entries()) {
		if (i % STEP === 0) yield;
		tree[i] = place(cellById.get(cellId));
	}
	yield;
	const regionAt = new Map(regions.map(({ regionId }, i) => [regionId, i]));
	yield;
	const starts = new Uint32Array(chosen.length + 1);
	const own: number[] = [];
	const alias = new Map<number, string[]>();
	for (const [i, cell] of chosen.entries()) {
		if (i % STEP === 0) yield;
		starts[i] = chosen.length + 1 + own.length;
		own.push(regions.length + i);
		for (const id of ofLeaf(cell)) {
			const region = regionAt.get(id)!;
			if (regions[region]!.leafIds.length > 1) own.push(region);
			else alias.set(i, [...(alias.get(i) ?? []), id]);
		}
		for (const { regionId } of boxesOver(cell.chartKey, cell.bounds))
			own.push((BOXED_REGION | regionAt.get(regionId)!) >>> 0);
	}
	starts[chosen.length] = chosen.length + 1 + own.length;
	yield;
	const lists = new Uint32Array(starts.length + own.length);
	lists.set(starts);
	lists.set(own, starts.length);
	const boxes = new Float32Array(4 * regions.length);
	for (const [i, { bounds: b }] of regions.entries())
		if (b) boxes.set([b.uMin, b.vMin, b.uMax, b.vMax], 4 * i);
	return { tree: Uint32Array.from(tree), lists, boxes, alias };
}

/** The sums of each region that was lit, as means and unbiased variances over all roots of its light. */
function* spreadSteps(input: {
	readonly packed: Uint32Array;
	readonly regions: Ws6ValidationRegions;
	readonly chosen: readonly ReceiverCell[];
	readonly alias: RegionTables['alias'];
	readonly lights: readonly {
		readonly sourceId: string;
		readonly roots: number;
	}[];
}): Generator<void, Ws6PilotSpread[], void> {
	const { packed, regions, chosen, alias, lights } = input;
	const floats = new Float32Array(packed.buffer, packed.byteOffset, packed.length);
	const found = lights.map(({ sourceId, roots }) => ({
		sourceId,
		roots,
		regions: new Map<string, readonly Ws6ValidationVarianceSummary[]>(),
		leaves: new Map<string, readonly Ws6ValidationVarianceSummary[]>(),
	}));
	for (let at = 0; at < packed.length; at += PILOT_PACKED_WORDS) {
		if ((at / PILOT_PACKED_WORDS) % STEP === 0) yield;
		const region = packed[at]!;
		const light = packed[at + 1]! >>> 24;
		const observedRoots = packed[at + 1]! & 0xffffff;
		const { roots } = lights[light]!;
		const unit = packed[at + 10]! | 0;
		const slots = [0, 1, 2, 3].map((slot): Ws6ValidationVarianceSummary => {
			const sum = floats[at + 2 + slot]! * 2 ** (unit - PILOT_BITS);
			const squares = floats[at + 6 + slot]! * 2 ** (2 * unit - PILOT_BITS);
			const variance = Math.max(0, squares - (sum * sum) / roots) / (roots - 1);
			return sum > 0
				? { roots, observedRoots, mean: sum / roots, variance, allZero: false }
				: { roots, observedRoots: 0, mean: 0, variance: 0, allZero: true };
		});
		const own = found[light]!;
		const leaf = region - regions.regions.length;
		if (leaf < 0) own.regions.set(regions.regions[region]!.regionId, slots);
		else {
			own.leaves.set(chosen[leaf]!.cellId, slots);
			for (const id of alias.get(leaf) ?? []) own.regions.set(id, slots);
		}
	}
	return found;
}

export function createGpuPilotSums(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
	/** Reads the rows back after every wave, to be checked. */
	readonly onRows?: (rows: Uint32Array, leafIds: readonly string[]) => void;
}): PilotSummer & { warm(): void; status(): PilotSumsStatus; release(): void } {
	const { capacity } = options;
	const kept = createKeptPilots(OWNER, capacity);
	const pace: Pace = { units: 4096 };
	const faults = createFaults();
	let status: PilotSumsStatus = {
		refused: null,
		roots: 0,
		rows: 0,
		nodes: 0,
		regions: 0,
		undecided: 0,
		keptRoots: 0,
		keptQueries: 0,
		queries: 0,
		mappedBytes: 0,
		submissions: 0,
		longestSubmissionMs: 0,
	};

	const opening = keepOpening('gpu-pilot-kernels', faults, async (gone) => {
		const device = await (options.device ?? openDevice)();
		return device && build(device, gone);
	});
	const kernels = () => opening.get();

	async function build(device: GpuDevice, gone: () => boolean): Promise<Kernels> {
		const visible = { visibility: COMPUTE };
		const layout = device.createBindGroupLayout({
			entries: [
				{
					...visible,
					binding: 0,
					buffer: {
						type: 'uniform',
						hasDynamicOffset: true,
						minBindingSize: 4 * RESIDENT_UNIFORM_WORDS,
					},
				},
				...[1, 2, 3, 4].map((binding) => ({
					...visible,
					binding,
					buffer: { type: 'read-only-storage' },
				})),
				...[5, 6, 7, 8].map((binding) => ({ ...visible, binding, buffer: { type: 'storage' } })),
			],
		});
		void device.lost.then(() => {
			if (!gone()) return;
			faults.note('gpu-lost');
			kept.release();
		});
		device.addEventListener('uncapturederror', ({ error }) => {
			faults.note(`gpu-pilot-error: ${error.message}`);
		});
		const module = device.createShaderModule({ code: PILOT_SUM_PROGRAM });
		const [trace, keep, ...sums] = await Promise.all([
			device.createComputePipelineAsync({
				layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
				compute: {
					module: device.createShaderModule({ code: PILOT_TRACE_PROGRAM }),
					entryPoint: 'tracePilots',
				},
			}),
			device.createComputePipelineAsync({
				layout: 'auto',
				compute: {
					module: device.createShaderModule({ code: PILOT_KEEP_PROGRAM }),
					entryPoint: 'keepRows',
				},
			}),
			...KERNELS.map((entryPoint) =>
				device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }),
			),
		]);
		return {
			device,
			trace: trace!,
			keep: keep!,
			layout,
			sums: Object.fromEntries(KERNELS.map((name, i) => [name, sums[i]!])) as Record<
				Kernel,
				GpuPipeline
			>,
		};
	}

	function pilots(
		input: Omit<ResidentPhotonBeginInput, 'replicates'>,
		replicates: number,
	): PilotSession {
		let done = false;
		const fault = faults.since();
		let busy = 0;
		const born = kept.life();
		const own = {
			buffers: [] as GpuBuffer[],
			shared: [] as SharedTable[],
			leases: [] as CapacityLease[],
		};
		const refuse = (refused: string) => {
			status = { ...status, refused };
			return null;
		};
		let device: GpuDevice | null = null;
		const free = () => {
			if (busy || !device) return;
			void letGo(device, {
				buffers: own.buffers.splice(0),
				leases: own.leases.splice(0),
				hostGone: true,
			});
			for (const table of own.shared.splice(0)) table.release();
			for (const source of sources.splice(0)) kept.done(source);
		};
		/** Earlier pilots that this session reads. */
		const sources: PilotSource[] = [];
		/** What stays on this side until the session ends, charged before it is made. */
		let host: CapacityLease | null = null;
		let hosted = 0;
		const hold = (bytes: number): boolean => {
			if (!capacity) return true;
			const wanted = { gpu: 0, cpu: hosted + bytes };
			const fits = host
				? host.resize(wanted)
				: (host = capacity.reserve(OWNER, wanted, 'job-scratch')) !== null;
			if (fits) hosted += bytes;
			else refuse('optical-budget');
			return fits;
		};
		let endWaits!: (came: false) => void;
		/** What the GPU owes an answer is not waited for once the session ends. */
		const ending = new Promise<false>((resolve) => (endWaits = resolve));
		/** Buffers that last as long as the session; `null` without room for them, or when it ends meanwhile. */
		async function make<Name extends string>(
			sizes: Readonly<Record<Name, number>>,
			usage: number = USAGE.storage | USAGE.from | USAGE.to,
			cpu = 0,
		): Promise<Record<Name, GpuBuffer> | null> {
			const all = Object.entries(sizes) as [Name, number][];
			const gpu = all.reduce((sum, [, size]) => sum + Math.max(16, size), 0);
			if (Math.max(...all.map(([, size]) => size)) > device!.limits.maxStorageBufferBindingSize)
				return refuse('buffer-size');
			const lease = capacity?.reserve(OWNER, { gpu, cpu }, 'job-scratch') ?? null;
			if (capacity && !lease) return refuse('optical-budget');
			if (lease) own.leases.push(lease);
			const made = {} as Record<Name, GpuBuffer>;
			const answer = hasRoom(device!, () => {
				for (const [name, size] of all) {
					made[name] = device!.createBuffer({
						size: Math.max(16, size),
						usage,
						label: `${OWNER}:${name}`,
					});
					own.buffers.push(made[name]);
				}
			}).catch(() => false);
			const room = await Promise.race([answer, ending]);
			if (done) return null;
			if (room) return made;
			if (!wasLeft(device!)) capacity?.noteShortage();
			return refuse('out-of-memory');
		}
		/** Lets go of what only one step needed, once that step is over. */
		const drop = (buffers: Readonly<Record<string, GpuBuffer>>, leases: number) => {
			const gone = new Set(Object.values(buffers));
			own.buffers = own.buffers.filter((buffer) => !gone.has(buffer));
			void letGo(device!, { buffers: gone, leases: own.leases.splice(leases), hostGone: true });
		};
		/** Copies parts of buffers to the CPU in one go; `null` also when the session ends meanwhile. */
		async function read(
			parts: readonly { readonly from: GpuBuffer; readonly at?: number; readonly bytes: number }[],
		): Promise<Uint32Array[] | null> {
			const total = parts.reduce((sum, { bytes }) => sum + bytes, 0);
			// The mapped bytes and their copy are there at once; the copy lives as long as its step.
			const lease = capacity?.reserve(OWNER, { gpu: total, cpu: 2 * total }, 'job-scratch') ?? null;
			if (capacity && !lease) return refuse('optical-budget');
			if (lease) own.leases.push(lease);
			const back = device!.createBuffer({
				size: Math.max(16, total),
				usage: USAGE.read | USAGE.to,
				label: `${OWNER}:read`,
			});
			try {
				const encoder = device!.createCommandEncoder();
				let at = 0;
				for (const { from, at: start = 0, bytes } of parts) {
					if (bytes) encoder.copyBufferToBuffer(from, start, back, at, bytes);
					at += bytes;
				}
				device!.queue.submit([encoder.finish()]);
				// Once the session ends nobody wants it, and a busy GPU may take long to get there.
				const came = back.mapAsync(MAP_READ, 0, Math.max(16, total)).then(() => true);
				if (!(await Promise.race([came, ending]))) {
					came.catch(() => {});
					return null;
				}
				const words = new Uint32Array(back.getMappedRange(0, Math.max(16, total))).slice();
				back.unmap();
				status = { ...status, mappedBytes: status.mappedBytes + total };
				at = 0;
				return parts.map(({ bytes }) => words.subarray(at / 4, (at += bytes) / 4));
			} finally {
				back.destroy();
			}
		}

		type World = Exclude<
			ReturnType<ReturnType<typeof packResidentWorldSteps>['next']>['value'],
			string | void
		>;
		type Lasting = Record<
			| 'geometry'
			| 'materials'
			| 'launch'
			| 'heads'
			| 'roots'
			| 'left'
			| 'rows'
			| 'cells'
			| 'placeOf',
			GpuBuffer
		>;
		type State = {
			readonly held: Kernels;
			readonly world: World;
			readonly made: Lasting;
			readonly lights: readonly string[];
			readonly aims: number;
			readonly headWords: number;
			readonly room: number;
			/** By place among the leaves, which are in the order of their names. */
			readonly leaves: readonly ReceiverCell[];
			readonly leafAt: ReadonlyMap<string, number>;
		};
		/**
		 * The packed World, and all that the steps of the session read. Both are dropped when it ends, also
		 * while the GPU is still asked for room: nothing that waits may hold them.
		 */
		let packedWorld: World | null = null;
		let standing: State | null = null;
		/** Settles once the World is packed or that was stopped. */
		let packing: Promise<unknown> = Promise.resolve();
		const opening = (async (): Promise<boolean> => {
			const held = await kernels();
			if (!held || done) return !!refuse(fault() ?? 'no-gpu');
			device = held.device;
			// The World is packed here, then again beside its receivers; measured once it is.
			if (!hold(HOST_BYTES + HOST_LEAF_BYTES * input.mesh.leafCount)) return false;
			const packed = runCooperativeSteps(
				packResidentWorldSteps(input),
				createSliceClock(),
				() => done,
			);
			const room = packed.then((made) => {
				if (!made || done) return null;
				const world = made.value;
				if (typeof world === 'string') return refuse(world);
				if (world.accepted.length !== input.contexts.length) return refuse('source');
				hosted = world.launch.byteLength + (32 + 64) * world.places.leafCount;
				const measured = host as CapacityLease | null;
				if (measured && !measured.commit({ gpu: 0, cpu: hosted })) return refuse('optical-budget');
				packedWorld = world;
				return null;
			});
			packing = room.catch(() => {});
			await room;
			return packedWorld !== null && (await openOnGpu(held));
		})().catch((error) => !!refuse(`gpu-pilots: ${String(error).slice(0, 200)}`));
		const opened = opening.then(() => {});
		/** Puts the packed World on the GPU. */
		async function openOnGpu(held: Kernels): Promise<boolean> {
			const lights = packedWorld!.accepted.map(({ source }) => source.sourceId);
			const aims =
				1 + Math.max(...packedWorld!.accepted.map((ctx) => ctx.launchGuide!.boxes.length));
			const headWords = PILOT_HEAD_WORDS + PILOT_AIM_WORDS * aims;
			const room = LIGHT_ROOTS * ROWS_PER_ROOT * lights.length;
			const common: GpuBuffer[] = [];
			for (const kind of ['geometry', 'materials'] as const) {
				const words = kind === 'geometry' ? packedWorld!.packed.geometry : packedWorld!.materials;
				const table = await holdTable(held.device, kind, words, capacity);
				if (typeof table === 'string') return !!refuse(table);
				if (done) {
					table.release();
					return false;
				}
				own.shared.push(table);
				common.push(table.buffer);
			}
			const buffers = await make({
				launch: packedWorld!.launch.byteLength,
				heads: 4 * (PILOT_HEAD_BASE + headWords * lights.length),
				roots: 4 * PILOT_ROOT_WORDS * room,
				left: 4 * (1 + MAX_UNDECIDED) * lights.length,
				rows: 4 * PILOT_ROW_WORDS * room,
				cells: 32 * packedWorld!.places.leafCount,
				placeOf: 4 * room,
			});
			if (!buffers || done) return false;
			const world = packedWorld!;
			const byId = new Map(input.mesh.cells.map((cell) => [cell.cellId, cell]));
			const leaves = world.places.leafIds.map((id) => byId.get(id)!);
			const made: Lasting = { ...buffers, geometry: common[0]!, materials: common[1]! };
			held.device.queue.writeBuffer(made.launch, 0, world.launch);
			const cells = new Float32Array(8 * leaves.length);
			for (const [i, { bounds, depth }] of leaves.entries())
				cells.set(
					[bounds.uMin, bounds.vMin, bounds.uMax, bounds.vMax, WS6_MAX_SUPPORT_DEPTH - depth],
					8 * i,
				);
			held.device.queue.writeBuffer(made.cells, 0, cells);
			standing = {
				held,
				world,
				made,
				lights,
				aims,
				headWords,
				room,
				leaves,
				leafAt: new Map(world.places.leafIds.map((id, i) => [id, i])),
			};
			return true;
		}

		let landed = 0;
		/** The rows themselves, once a sum was too near a threshold to tell. */
		let exact: Uint32Array | null = null;
		const objects = worldObjects(input.scene, input.contexts[0]!.shading);
		/** What was launched of each light, by wave. Emptied when a wave fails: then nothing is kept. */
		const launches = new Map<string, string[]>();
		let whole = false;
		let slotsPerWave = 0;
		/** Of each light, over its waves. */
		const work = new Map<string, Record<'keptRoots' | 'keptQueries' | 'queries', number>>();
		/** Launched roots of each light, idle ones included. */
		const launched = new Map<string, number>();
		const byCpu = new Map<string, Map<number, number[]>>();

		/** Runs kernels one after another; every step has its own uniforms and bindings. */
		function encode(
			{ held }: State,
			encoder: GpuEncoder,
			uniforms: GpuBuffer,
			objects: unknown[],
			steps: readonly {
				readonly kernel: Kernel;
				readonly over: number;
				readonly bound: Bound;
				readonly set: Partial<Record<'light' | 'level' | 'room' | 'items' | 'adding', number>>;
				/** Emptied before it runs. */
				readonly clear?: readonly (readonly [GpuBuffer, number])[];
			}[],
			common: {
				readonly leaves: number;
				readonly floorM?: number;
				readonly lights: number;
				readonly casters: number;
				readonly aims: number;
			},
			firstStep = 0,
		): void {
			for (const [i, { kernel, over, bound, set, clear }] of steps.entries()) {
				const words = new Uint32Array(PILOT_SUM_UNIFORM_WORDS);
				words.set([
					landed,
					common.lights,
					set.light ?? 0,
					common.leaves,
					replicates,
					common.casters,
					set.level ?? 0,
					set.room ?? 0,
				]);
				new Float32Array(words.buffer)[8] = common.floorM ?? 0;
				words[9] = set.items ?? 0;
				words[10] = common.aims;
				words[11] = set.adding ?? 0;
				const at = (firstStep + i) * UNIFORM_STRIDE;
				held.device.queue.writeBuffer(uniforms, at, words);
				for (const [buffer, bytes] of clear ?? []) encoder.clearBuffer(buffer, 0, bytes);
				if (over === 0) continue;
				const pipeline = held.sums[kernel];
				const group = held.device.createBindGroup({
					layout: pipeline.getBindGroupLayout(0),
					entries: [
						{
							binding: 0,
							resource: { buffer: uniforms, offset: at, size: 4 * PILOT_SUM_UNIFORM_WORDS },
						},
						...Object.entries(bound).map(([name, buffer]) => ({
							binding: BOUND[name as keyof typeof BOUND],
							resource: { buffer },
						})),
					],
				});
				objects.push(group);
				const pass = encoder.beginComputePass();
				pass.setPipeline(pipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(...groupsOf(over, held.device));
				pass.end();
			}
		}
		const commonOf = ({ leaves, lights, world, aims }: State, floorM = 0) => ({
			leaves: leaves.length,
			lights: lights.length,
			casters: world.packed.paths.length,
			aims,
			floorM,
		});

		/** Nothing is asked of the GPU any more: what may serve the next plan stays, and the rest goes. */
		let retiring = false;
		let retired = false;
		/** Settles once this side holds nothing for the session any more. The GPU may still be at it. */
		let emptied!: () => void;
		const empty = new Promise<void>((resolve) => (emptied = resolve));
		const retire = () => {
			if (busy || retired) return;
			retired = true;
			const state = standing;
			standing = null;
			packedWorld = null;
			// Keeping the pilots waits for the GPU, and is charged for the little that it needs meanwhile.
			const keeping = state && whole && !fault() ? keepThem(whatStays(state)) : null;
			// Nobody reads what came back any more.
			for (const lease of own.leases) lease.commit({ gpu: lease.bytes().gpu, cpu: 0 });
			void packing.then(() => {
				packedWorld = null;
				host?.release();
				host = null;
				emptied();
			});
			void opened
				.then(() => keeping)
				.catch(() => {})
				.then(free);
		};

		/** Runs one step of the session; `null` when it ended, failed or found no room. */
		async function during<T>(work: (state: State) => Promise<T | null>): Promise<T | null> {
			await Promise.race([opened, ending]);
			const state = standing;
			if (!state || done || retiring || fault()) return fault() ? refuse(fault()!) : null;
			busy++;
			try {
				const result = await work(state);
				if (fault()) return refuse(fault()!);
				return done ? null : result;
			} catch (error) {
				return refuse(`gpu-pilots: ${String(error).slice(0, 200)}`);
			} finally {
				busy--;
				if (done || retiring) retire();
			}
		}

		/** Traces what the GPU gave back, and writes its rows after the others. */
		function finishOnCpu(
			state: State,
			transport: ForwardTransportContext,
			light: number,
			left: readonly {
				readonly replicate: number;
				readonly ordinal: number;
				readonly aim: number;
			}[],
			rootsPerReplicate: number,
		): boolean {
			const { sourceId } = transport.source;
			let sum = byCpu.get(sourceId);
			if (!sum) byCpu.set(sourceId, (sum = new Map()));
			const { paths } = state.world.packed;
			for (const { replicate, ordinal, aim } of left) {
				const replicateId = `r${replicate}`;
				const binding = validateForwardProducerBinding(
					transport,
					replicateId,
					0,
					rootsPerReplicate,
				);
				if (!binding.ok) return false;
				const trace = traceForwardRoot(transport, replicateId, ordinal, binding);
				const counted = sum.get(aim) ?? [0, 0];
				sum.set(aim, [counted[0]! + 1, counted[1]! + trace.stats.queries]);
				const lit = (trace.closedRoot?.deposits ?? []).flatMap(({ leafId, address, payload }) => {
					const { ranking, channels } = ws6PilotDepositScores(payload);
					const leaf = state.leafAt.get(leafId);
					if (address.chart.kind !== 's1-chart' || leaf === undefined) return [];
					if (!(Number.isFinite(ranking) && ranking > 0)) return [];
					const noise =
						channels.reduce((all, value) => all + value * value, 0) /
						Math.max(1e-12, state.leaves[leaf]!.coveredAreaM2);
					return [{ leaf, ranking, channels, noise, at: [address.chart.u, address.chart.v] }];
				});
				if (lit.length === 0) continue;
				if (landed + lit.length > state.room || lit.length > 255) return false;
				const met = paths.indexOf(trace.firstCasterOccurrencePath ?? '');
				const words = new Uint32Array(PILOT_ROW_WORDS * lit.length);
				const floats = new Float32Array(words.buffer);
				for (const [place, { leaf, ranking, channels, noise, at }] of lit.entries()) {
					const row = PILOT_ROW_WORDS * place;
					const named = place | (lit.length << 8) | ((met < 0 ? 0xffff : met) << 16);
					words.set([leaf, replicate, named >>> 0, light], row);
					floats.set([at[0]!, at[1]!, ranking], row + 4);
					words[row + 7] = aim;
					floats.set([...channels.slice(0, 3), noise], row + 8);
				}
				state.held.device.queue.writeBuffer(state.made.rows, 4 * PILOT_ROW_WORDS * landed, words);
				landed += lit.length;
			}
			state.held.device.queue.writeBuffer(state.made.heads, 0, Uint32Array.of(landed));
			return true;
		}

		/** The sums of all nodes, when there is room for so many. */
		async function cellsWithin(state: State, floorM: number, room: number) {
			const { held, made, lights, leaves, world } = state;
			const [L, N] = [lights.length, leaves.length];
			// A World has more cells than a call has room for arguments.
			let widest = 0;
			for (const { bounds: b } of leaves)
				widest = Math.max(widest, b.uMax - b.uMin, b.vMax - b.vMin);
			const levels = Math.max(
				1,
				Math.min(WS6_MAX_SUPPORT_DEPTH, Math.floor(Math.log2(widest / (2 * floorM)) + 1e-6) + 1),
			);
			const keys = Math.max(N, 4 * room);
			const countBytes = 8 * L * keys;
			const momentValues = room * L * 2 * 5 * (PILOT_MOMENT_WORDS / 2);
			const leases = own.leases.length;
			const step = await make({
				light: 8 * N * replicates + 4 * N,
				lightRead: 4 * N * replicates,
				counts: countBytes,
				moments: 8 * momentValues + 4 * room * L,
				packed: 4 * PILOT_PAIR_WORDS * room * L,
				nodes: 4 * PILOT_NODE_WORDS * room,
				made: 16,
				keyOf: 4 * landed,
				nodeOf: 4 * keys,
			});
			const uniforms =
				step &&
				(await make({ uniforms: UNIFORM_STRIDE * (4 + 5 * levels) }, USAGE.uniform | USAGE.to));
			if (!uniforms) return null;
			const objects: unknown[] = [];
			try {
				const { rows, placeOf, cells } = made;
				const { counts, nodes, keyOf, nodeOf } = step;
				const encoder = held.device.createCommandEncoder();
				encode(
					state,
					encoder,
					uniforms.uniforms,
					objects,
					[
						...[0, 1].map((adding) => ({
							kernel: 'addCells' as const,
							over: landed,
							bound: { rows, sums: step.light },
							set: { adding },
						})),
						{
							kernel: 'settle',
							over: N * replicates,
							bound: { sums: step.light, settled: step.lightRead },
							set: { items: N * replicates },
						},
						...Array.from({ length: levels }, (_, level) => {
							const items = level === 0 ? N : 4 * room;
							return [
								{
									kernel: 'countRows' as const,
									over: landed,
									bound: { rows, sums: counts, nodes, placeOf, keyOf },
									set: { level },
									clear: [[counts, countBytes]] as const,
								},
								{
									kernel: 'makeNodes' as const,
									over: items,
									bound: { sums: counts, nodes, made: step.made, nodeOf, cells },
									set: { level, items, room },
								},
								{
									kernel: 'takeNodes' as const,
									over: landed,
									bound: { placeOf, keyOf, nodeOf },
									set: { level },
								},
								...[0, 1].map((adding) => ({
									kernel: 'addNodes' as const,
									over: landed,
									bound: { rows, sums: step.moments, nodes, placeOf },
									set: { level, room, adding },
								})),
							];
						}).flat(),
						{
							kernel: 'packNodes',
							over: room * L,
							bound: { sums: step.moments, made: step.made, packed: step.packed },
							set: { items: room * L },
						},
					],
					commonOf(state, floorM),
				);
				held.device.queue.submit([encoder.finish()]);
				const first = await read([
					{ from: step.made, bytes: 16 },
					{ from: step.lightRead, bytes: 4 * N * replicates },
					{ from: step.light, at: 8 * N * replicates, bytes: 4 * N },
				]);
				if (!first || done) return null;
				const [count, pairs] = first[0]! as unknown as [number, number];
				if (count > room) return 'room' as const;
				const second = await read([
					{ from: nodes, bytes: 4 * PILOT_NODE_WORDS * count },
					// No light at all still takes a read of something.
					{ from: step.packed, bytes: 4 * PILOT_PAIR_WORDS * Math.max(1, pairs) },
				]);
				if (!second || done) return null;
				status = { ...status, nodes: count };
				const floatsOf = (words: Uint32Array) =>
					new Float32Array(words.buffer, words.byteOffset, words.length);
				if (!hold(8 * N * replicates + NODE_BYTES * L * count)) return null;
				const [cellLight, cellPeaks] = [floatsOf(first[1]!), floatsOf(first[2]!)];
				const light = new Float64Array(N * replicates);
				for (let leaf = 0; leaf < N; leaf++)
					for (let r = 0; r < replicates; r++)
						light[r * N + leaf] =
							cellLight[leaf * replicates + r]! * 2 ** (above(cellPeaks[leaf]!) - PILOT_BITS);
				const [record, packed] = [second[0]!, second[1]!];
				const values = floatsOf(packed);
				/** Of each node and light where its sums are, after the first word. */
				const pairAt = new Uint32Array(L * count);
				for (let i = 0; i < pairs; i++)
					pairAt[packed[PILOT_PAIR_WORDS * i]!] = PILOT_PAIR_WORDS * i + 1;
				type Building = SplitMoments & { children: (SplitMoments | null)[] };
				const all: Building[] = [];
				const bases: SplitMoments[] = [];
				// A node comes after the one that it is a part of.
				for (let node = 0; node < count; node++) {
					const [leaf, parent, child] = record.subarray(PILOT_NODE_WORDS * node);
					const sources = lights.flatMap((id, place): SplitSums[] => {
						const pair = pairAt[node * L + place]!;
						if (pair === 0) return [];
						const sums = new Float64Array(10);
						const squares = new Float64Array(10);
						const unit = above(values[pair]!);
						for (let k = 0; k < 10; k++) {
							const at = pair + 1 + 2 * k;
							sums[k] = values[at]! * 2 ** (unit - PILOT_BITS);
							squares[k] = values[at + 1]! * 2 ** (2 * unit - PILOT_BITS);
						}
						return [{ roots: launched.get(id)! / 2, sums, squares }];
					});
					const over = parent === NO_NODE ? null : all[parent!]!;
					const cellId = over ? `${over.cellId}:q${child}` : world.places.leafIds[leaf!]!;
					const own: Building = { cellId, sources, children: [null, null, null, null] };
					all.push(own);
					if (over) over.children[child!] = own;
					else bases.push(own);
				}
				// Nodes come in the order of the GPU, which is of no account.
				bases.sort((a, b) => compare(a.cellId, b.cellId));
				const moments = new Map(bases.map((own) => [own.cellId, own]));
				return { moments, leafIds: world.places.leafIds, light };
			} finally {
				void letGo(held.device, { objects });
				drop({ ...step, ...uniforms }, leases);
			}
		}

		/** Copies the roots that may stay, with their rows under the names of now. */
		function takeOver(
			{ held, world, made, headWords, room, leafAt, leaves }: State,
			encoder: GpuEncoder,
			parts: readonly {
				readonly light: number;
				readonly count: number;
				readonly slot: number;
				readonly source: PilotSource | null;
				readonly before: number;
			}[],
			earlier: readonly KeptPilots[],
			maps: Readonly<Record<string, GpuBuffer>>,
			uniforms: GpuBuffer,
			temporary: unknown[],
		): void {
			const { queue } = held.device;
			for (const [i, { leafIds, paths }] of earlier.entries()) {
				const words = new Uint32Array(2 * leafIds.length + paths.length);
				const floats = new Float32Array(words.buffer);
				for (const [k, id] of leafIds.entries()) {
					const leaf = leafAt.get(id);
					words[2 * k] = leaf ?? NO_NODE;
					if (leaf !== undefined) floats[2 * k + 1] = Math.max(1e-12, leaves[leaf]!.coveredAreaM2);
				}
				for (const [k, path] of paths.entries()) {
					const now = world.packed.paths.indexOf(path);
					words[2 * leafIds.length + k] = now < 0 ? 0xffff : now;
				}
				queue.writeBuffer(maps[i]!, 0, words);
			}
			for (const [i, { light, count, slot, source, before }] of parts.entries()) {
				if (!source || count === 0) continue;
				const at = i * UNIFORM_STRIDE;
				const { rows, roots, leafIds } = source.kept;
				queue.writeBuffer(
					uniforms,
					at,
					Uint32Array.of(
						...source.changed,
						count,
						light,
						before,
						slot,
						PILOT_HEAD_BASE + headWords * light,
						room,
						leafIds.length,
						0,
						0,
						0,
					),
				);
				const buffers = [
					roots,
					rows,
					maps[earlier.indexOf(source.kept)]!,
					made.heads,
					made.roots,
					made.rows,
				];
				const group = held.device.createBindGroup({
					layout: held.keep.getBindGroupLayout(0),
					entries: [
						{ binding: 0, resource: { buffer: uniforms, offset: at, size: 48 } },
						...buffers.map((buffer, k) => ({ binding: k + 1, resource: { buffer } })),
					],
				});
				temporary.push(group);
				const pass = encoder.beginComputePass();
				pass.setPipeline(held.keep);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(...groupsOf(count, held.device));
				pass.end();
			}
		}

		/** Keeps the pilots for the plan after the next edit, in no more room than they fill. */
		const whatStays = ({ held, made, lights, world }: State) => ({
			held,
			made,
			lights,
			leafIds: world.places.leafIds,
			paths: world.packed.paths,
		});
		async function keepThem({
			held,
			made,
			lights,
			leafIds,
			paths,
		}: ReturnType<typeof whatStays>): Promise<void> {
			const ofLights = new Map(
				lights.map((id, place) => [id, { place, waves: launches.get(id) ?? [] }] as const),
			);
			if (born.ended || kept.holds(held.device, objects, ofLights, leafIds)) return;
			const waves = Math.max(...[...ofLights.values()].map((own) => own.waves.length));
			const perWave = slotsPerWave * lights.length;
			const sizes = [4 * PILOT_ROW_WORDS * landed, 4 * PILOT_ROOT_WORDS * waves * perWave].map(
				(size) => Math.max(16, size),
			) as [number, number];
			const bytes = sizes[0] + sizes[1];
			const names = { objects, lights: ofLights, leafIds, paths };
			const hostBytes = pilotHostBytes(names);
			const lease = kept.reserve({ gpu: bytes, cpu: hostBytes });
			if (lease === null) return;
			const buffers: GpuBuffer[] = [];
			const usage = USAGE.storage | USAGE.to;
			const copied = await hasRoom(held.device, () => {
				for (const size of sizes)
					buffers.push(held.device.createBuffer({ size, usage, label: `${OWNER}:kept` }));
			})
				.then((room) => {
					if (!room && !wasLeft(held.device)) capacity?.noteShortage();
					if (!room || fault() || born.ended) return false;
					const encoder = held.device.createCommandEncoder();
					for (const [i, from] of [made.rows, made.roots].entries())
						encoder.copyBufferToBuffer(from, 0, buffers[i]!, 0, sizes[i]!);
					held.device.queue.submit([encoder.finish()]);
					return true;
				})
				.catch(() => false);
			if (!copied) {
				void letGo(held.device, { buffers, leases: [lease] });
				return;
			}
			const [rows, roots] = [buffers[0]!, buffers[1]!];
			const { device } = held;
			kept.keep({ ...names, device, rows, roots, bytes, hostBytes }, lease ?? null, born);
		}

		return {
			trace: ({ transports, rootsPerReplicate, clock, stopped }) =>
				during(async (state) => {
					const { held, world, made, lights, aims, headWords, room } = state;
					const { queue } = held.device;
					const over = () => done || stopped() || fault() !== null;
					const places = new Map<string, readonly (readonly Uint32Array[])[]>();
					const parts: {
						readonly light: number;
						readonly replicate: number;
						readonly from: number;
						readonly count: number;
						/** Where what is kept of its roots begins. */
						readonly slot: number;
						/** The same of an earlier solve. */
						readonly source: PilotSource | null;
						readonly before: number;
					}[] = [];
					exact = null;
					whole = false;
					const slots = replicates * rootsPerReplicate;
					slotsPerWave = slots;
					const askBytes = 20 * transports.length * slots;
					const asked: Uint32Array[] = [];
					let asks = 0;
					const leases = own.leases.length;
					const asking = capacity?.reserve(OWNER, { gpu: 0, cpu: askBytes }, 'job-scratch') ?? null;
					if (capacity && !asking) return refuse('optical-budget');
					if (asking) own.leases.push(asking);
					clock.beginUnit('ws6-design-pilot');
					for (const transport of transports) {
						const { sourceId } = transport.source;
						const light = lights.indexOf(sourceId);
						const sourceRow = world.sourceRows.get(sourceId);
						if (light < 0 || sourceRow === undefined) return refuse('source');
						const own: Uint32Array[][] = [];
						const waves = launches.get(sourceId) ?? [];
						const wave = waves.length;
						const launch = pilotLaunchName(transport);
						launches.set(sourceId, [...waves, launch]);
						const source = kept.find({
							device: held.device,
							sourceId,
							wave,
							launch,
							objects,
							transport,
						});
						if (source) sources.push(source);
						for (let replicate = 0; replicate < replicates; replicate++) {
							if (!(await clock.checkpoint(over))) return null;
							const range = {
								sourceId,
								replicateId: `r${replicate}`,
								firstOrdinal: 0,
								count: rootsPerReplicate,
							};
							const built = askPaths(transport, range, sourceRow);
							const count = built.places.length;
							const slotOf = (all: number, place: number) =>
								((wave * all + place) * replicates + replicate) * rootsPerReplicate;
							parts.push({
								light,
								replicate,
								from: asks,
								count,
								slot: slotOf(lights.length, light),
								source,
								before: source ? slotOf(source.kept.lights.size, source.place) : 0,
							});
							asked.push(built.asked);
							own.push([built.places, built.asked]);
							asks += count;
						}
						places.set(sourceId, own);
					}
					clock.endUnit();
					const step = await make({ asked: 16 * asks });
					const uniforms =
						step &&
						(await make(
							{
								uniforms: UNIFORM_STRIDE * parts.length,
								sumUniforms: 2 * UNIFORM_STRIDE,
								keepUniforms: UNIFORM_STRIDE * parts.length,
							},
							USAGE.uniform | USAGE.to,
						));
					const casters = world.packed.paths.length;
					const tallyWords = pilotTallyWords(casters, replicates, aims);
					const sums = uniforms && (await make({ tally: 4 * tallyWords * lights.length }));
					const earlier = [
						...new Set(parts.flatMap(({ source }) => (source ? [source.kept] : []))),
					];
					const maps =
						sums &&
						(await make(
							Object.fromEntries(
								earlier.map(({ leafIds, paths }, i) => [i, 8 * leafIds.length + 4 * paths.length]),
							),
							USAGE.storage | USAGE.to,
							Math.max(
								0,
								...earlier.map(({ leafIds, paths }) => 8 * leafIds.length + 4 * paths.length),
							),
						));
					if (!sums || !maps || over()) return null;
					let at = 0;
					for (const words of asked) {
						queue.writeBuffer(step.asked, at, words);
						at += words.byteLength;
					}
					for (const [i, { light, replicate, from, count, slot }] of parts.entries()) {
						const words = world.uniforms.slice();
						words.set([0, count, replicate], 8);
						words.set([casters, MAX_UNDECIDED, light, 1 + MAX_UNDECIDED], 32);
						words.set([PILOT_HEAD_BASE + headWords * light, room, from, slot], 36);
						const floats = new Float32Array(words.buffer);
						floats.set([1, 1, 1, 1], 16);
						queue.writeBuffer(uniforms.uniforms, i * UNIFORM_STRIDE, words);
					}
					const group = held.device.createBindGroup({
						layout: held.layout,
						entries: [
							{
								binding: 0,
								resource: { buffer: uniforms.uniforms, size: 4 * RESIDENT_UNIFORM_WORDS },
							},
							...[
								made.geometry,
								made.materials,
								made.launch,
								step.asked,
								made.heads,
								made.roots,
								made.left,
								made.rows,
							].map((buffer, i) => ({ binding: i + 1, resource: { buffer } })),
						],
					});
					const temporary: unknown[] = [group];
					try {
						const pacer = createPacer(held.device, pace, (ms) => {
							status = {
								...status,
								submissions: status.submissions + 1,
								longestSubmissionMs: Math.max(status.longestSubmissionMs, ms),
							};
						});
						for (let i = 0; i < parts.length; ) {
							if (over()) return null;
							const encoder = held.device.createCommandEncoder();
							if (i === 0)
								encoder.clearBuffer(made.left, 0, 4 * (1 + MAX_UNDECIDED) * lights.length);
							if (i === 0)
								takeOver(state, encoder, parts, earlier, maps, uniforms.keepUniforms, temporary);
							const pass = encoder.beginComputePass();
							pass.setPipeline(held.trace);
							let units = 0;
							do {
								const { count } = parts[i]!;
								pass.setBindGroup(0, group, [i * UNIFORM_STRIDE]);
								if (count) pass.dispatchWorkgroups(...groupsOf(count, held.device));
								units += count;
								i++;
							} while (i < parts.length && units + parts[i]!.count <= pace.units);
							pass.end();
							await Promise.race([pacer.submit(encoder.finish(), Math.max(1, units)), ending]);
							if (done) return null;
						}
						const headBytes = 4 * (PILOT_HEAD_BASE + headWords * lights.length);
						const found = await read([
							{ from: made.heads, bytes: headBytes },
							{ from: made.left, bytes: 4 * (1 + MAX_UNDECIDED) * lights.length },
						]);
						if (!found || over()) return null;
						const [heads, left] = found as [Uint32Array, Uint32Array];
						landed = heads[0]!;
						if (landed > room) return refuse('rows');
						for (const transport of transports) {
							const { sourceId } = transport.source;
							const light = lights.indexOf(sourceId);
							const from = light * (1 + MAX_UNDECIDED);
							const count = left[from]!;
							if (count > MAX_UNDECIDED) return refuse('undecided');
							status = { ...status, undecided: status.undecided + count };
							const roots = Array.from(left.subarray(from + 1, from + 1 + count), (word) => {
								const [ordinals, asks] = places.get(sourceId)![word >>> 16]!;
								const i = word & 0xffff;
								return { replicate: word >>> 16, ordinal: ordinals![i]!, aim: asks![4 * i + 2]! };
							});
							// The order that they came in is that of the GPU, and of no account.
							roots.sort((a, b) => a.replicate - b.replicate || a.ordinal - b.ordinal);
							if (!finishOnCpu(state, transport, light, roots, rootsPerReplicate))
								return refuse('undecided');
							if (!(await clock.checkpoint(over))) return null;
						}
						const headOf = (light: number) => PILOT_HEAD_BASE + headWords * light;
						const encoder = held.device.createCommandEncoder();
						encode(
							state,
							encoder,
							uniforms.sumUniforms,
							temporary,
							[
								...[0, 1].map((adding) => ({
									kernel: 'tally' as const,
									over: landed,
									bound: { rows: made.rows, sums: sums.tally },
									set: { adding },
								})),
							],
							commonOf(state),
						);
						held.device.queue.submit([encoder.finish()]);
						const tallied = await read([
							{ from: sums.tally, bytes: 4 * tallyWords * lights.length },
						]);
						if (!tallied || over()) return null;
						if (options.onRows) {
							const all = await read([{ from: made.rows, bytes: 4 * PILOT_ROW_WORDS * landed }]);
							if (all) options.onRows(all[0]!, world.places.leafIds);
						}
						status = { ...status, refused: null, roots: status.roots + asks, rows: landed };
						whole = true;
						for (const { source } of transports)
							launched.set(
								source.sourceId,
								(launched.get(source.sourceId) ?? 0) + replicates * rootsPerReplicate,
							);
						return transports.map(({ source: { sourceId } }): PilotTally => {
							const light = lights.indexOf(sourceId);
							const { noise, casters } = readPilotTally({
								words: tallied[0]!,
								light,
								paths: world.packed.paths,
								replicates,
								aims,
							});
							const more = byCpu.get(sourceId);
							const found = noise.map((own, aim) => {
								const head = headOf(light) + PILOT_HEAD_WORDS + PILOT_AIM_WORDS * aim;
								const [roots, queries] = more?.get(aim) ?? [0, 0];
								return {
									roots: heads[head]! + roots!,
									queries: heads[head + 1]! + queries!,
									noise: own,
								};
							});
							const seen = work.get(sourceId);
							const now = {
								keptRoots: heads[headOf(light)]!,
								keptQueries: heads[headOf(light) + 1]!,
								queries: found.reduce((sum, { queries }) => sum + queries, 0),
							};
							work.set(sourceId, now);
							status = {
								...status,
								keptRoots: status.keptRoots + now.keptRoots - (seen?.keptRoots ?? 0),
								keptQueries: status.keptQueries + now.keptQueries - (seen?.keptQueries ?? 0),
								queries: status.queries + now.queries - (seen?.queries ?? 0),
							};
							return { aims: found, casters };
						});
					} finally {
						void letGo(held.device, { objects: temporary });
						drop({ ...step, ...uniforms, ...sums, ...maps }, leases);
					}
				}),

			exactly: (sourceId, caster) =>
				during(async ({ made, lights, world }) => {
					const place = world.packed.paths.indexOf(caster);
					const light = lights.indexOf(sourceId);
					if (light < 0) return null;
					if (!exact) {
						const bytes = 4 * PILOT_ROW_WORDS * landed;
						if (!hold(bytes)) return null;
						exact = (await read([{ from: made.rows, bytes }]))?.[0] ?? null;
						if (!exact) return null;
					}
					return exactCasterPilots({ rows: exact, light, caster: place, replicates });
				}),

			cells: (floorM) =>
				during(async (state) => {
					// Whatever does not fit is only counted, and what it holds is not: hence again with more room.
					for (let room = NODES; room <= MAX_NODES; room *= 4) {
						const found = await cellsWithin(state, floorM, room);
						if (found !== 'room') return found;
					}
					return refuse('nodes');
				}),

			spread: (regions, mesh) =>
				during(async (state) => {
					const { held, made, lights, leaves } = state;
					const chosen = mesh.cells
						.filter((cell) => cell.isLeaf)
						.sort((a, b) => compare(a.cellId, b.cellId));
					if (!hold(REGION_BYTES * (chosen.length + regions.regions.length))) return null;
					const tables = await runCooperativeSteps(
						regionTablesSteps(leaves, chosen, regions, mesh),
						createSliceClock(),
						() => done,
					);
					if (!tables) return null;
					const { tree, lists, boxes, alias } = tables.value;
					const G = regions.regions.length;
					const items = G + chosen.length;
					const sumBytes = 4 * PILOT_REGION_WORDS * items;
					/** Twice at most: the first time says how many there are. */
					for (let room = Math.max(1024, landed); ; ) {
						const leases = own.leases.length;
						const step = await make({
							tree: tree.byteLength,
							lists: lists.byteLength,
							boxes: boxes.byteLength,
							sums: sumBytes,
							packed: 4 * PILOT_PACKED_WORDS * room,
							made: 4 * (1 + lights.length),
						});
						const uniforms =
							step &&
							(await make(
								{ uniforms: UNIFORM_STRIDE * (1 + 3 * lights.length) },
								USAGE.uniform | USAGE.to,
							));
						if (!uniforms) return null;
						const objects: unknown[] = [];
						try {
							const { rows, placeOf, cells } = made;
							const { queue } = held.device;
							queue.writeBuffer(step.tree, 0, tree);
							queue.writeBuffer(step.lists, 0, lists);
							queue.writeBuffer(step.boxes, 0, boxes);
							const encoder = held.device.createCommandEncoder();
							encode(
								state,
								encoder,
								uniforms.uniforms,
								objects,
								[
									{
										kernel: 'placeRows',
										over: landed,
										bound: { rows, placeOf, cells, tree: step.tree },
										set: {},
									},
									...lights.flatMap((_, light) => [
										...[0, 1].map((adding) => ({
											kernel: 'addRegions' as const,
											over: landed,
											bound: {
												rows,
												sums: step.sums,
												placeOf,
												lists: step.lists,
												boxes: step.boxes,
											},
											set: { light, adding },
											clear: adding ? [] : ([[step.sums, sumBytes]] as const),
										})),
										{
											kernel: 'packRegions' as const,
											over: items,
											bound: { sums: step.sums, made: step.made, packed: step.packed },
											set: { light, items, room },
										},
									]),
								],
								commonOf(state),
							);
							queue.submit([encoder.finish()]);
							const counted = await read([{ from: step.made, bytes: 16 }]);
							if (!counted || done) return null;
							const count = counted[0]![0]!;
							if (count > room) {
								room = count;
								continue;
							}
							const found = await read([
								{ from: step.packed, bytes: 4 * PILOT_PACKED_WORDS * count },
							]);
							if (!found || done) return null;
							status = { ...status, regions: count };
							if (!hold(SPREAD_BYTES * count)) return null;
							const spread = await runCooperativeSteps(
								spreadSteps({
									packed: found[0]!,
									regions,
									chosen,
									alias,
									lights: lights.map((sourceId) => ({
										sourceId,
										roots: launched.get(sourceId)!,
									})),
								}),
								createSliceClock(),
								() => done,
							);
							if (spread) retiring = true;
							return spread && { channelCount: 3, spread: spread.value };
						} finally {
							void letGo(held.device, { objects });
							drop({ ...step, ...uniforms }, leases);
						}
					}
				}),

			end() {
				if (!done) {
					done = true;
					endWaits(false);
					retire();
				}
				return empty;
			},
		};
	}

	return {
		pilots,
		warm: () => void kernels(),
		status: () => status,
		release: () => kept.release(),
	};
}

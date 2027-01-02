/**
 * G4 C1e · display rays that stay on the device that cast them (`diffuse/resident-rays.ts`).
 *
 * Each kind of display has one store: a buffer with what every ray says. The generations of rays form
 * a tree, and the buffer holds one of them, the head. Between two neighbours stands an undo record of
 * each ray that they tell apart, so an edit costs its stale rays and not a copy, and an undo swaps
 * them back. Rays name patches by places that last for as long as the patch does: that patches are
 * counted anew after an edit changes no ray.
 */
import type { Vec3 } from '../atmosphere/types';
import { directionSet } from '../diffuse/directions';
import { castPoint, type PointRays } from '../diffuse/display-rays';
import type { CastWork, PatchSet } from '../diffuse/exchange';
import { hemisphereOf, type PointOccurrences } from '../diffuse/point-blocks';
import {
	bringsWays,
	OWN_WAYS,
	type HeldLinks,
	type OwnLinks,
	SHADOW_WAYS,
	RESIDENT_RAY_BYTES,
	type GatherAsked,
	type Gathered,
	type HostAnswer,
	type OwnRays,
	type RaySums,
	type ReadRays,
	type ResidentDisplay,
	type ResidentFollow,
	type ResidentRays,
} from '../diffuse/resident-rays';
import { samePatch, type Box } from '../diffuse/retention';
import { ESCAPE } from '../diffuse/types';
import { createPacer, type Pace } from '../gpu-view/batches';
import {
	COMPUTE,
	hasRoom,
	MAP_READ,
	openDevice,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
	wasLeft,
} from '../gpu-view/device';
import { createFaults, keepOpening } from '../gpu-view/faults';
import { letGo } from '../gpu-view/let-go';
import { holdTable, type SharedTable } from '../gpu-view/shared-tables';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { createSliceClock } from '../optics/cooperative';
import type { SkyRadianceMapData } from '../atmosphere/spectral/field';
import type { OpticalScene } from '../optics/scene';
import type { Fog } from '../weather/bounds';
import {
	assembleLinks,
	doubtLinks,
	type LinkBuffers,
	keepOperatorKernels,
	type OperatorKernels,
	SOLVE_VECTORS,
	solveLinks,
	type SolveMemory,
} from './resident-operator';
import {
	AIR_ROWS,
	CAST_AIMED,
	CAST_DISPLAY,
	COUNT_STALE_AIMED,
	TAKE_STALE_AIMED,
	CAST_EXCHANGE,
	CHUNK_RAYS,
	COLLECT_PENDING,
	COUNT_STALE,
	COUNT_STALE_EXCHANGE,
	DISPLAY_UNIFORM_WORDS,
	GATHER_COUNTS,
	GATHER_DISPLAY,
	GATHER_NORMALS,
	GATHER_WORDS,
	LOG_WORDS,
	PEEK_RAYS,
	POINT_WORDS,
	RAY,
	READ_RAYS,
	SHORT_NAMES,
	SKY_RAYS,
	TAKE_STALE,
	TAKE_STALE_EXCHANGE,
	TALLY_HEAD,
	TALLY_RAYS,
	TALLY_WORDS,
	WRITE_RAYS,
} from './wgsl/resident-display';
import { ALL_LIGHT, MET } from './wgsl/patch-rays';

const OWNER = 'gpu-display-rays';
/** Generations that are kept: what is shown, two that an undo may bring back, and one under way. */
const GENERATIONS = 5;
/** Room beyond what is asked, so that the next few points need no larger buffer. */
const SPARE = 1.25;
/** Rays that the host answers at a time, and between two looks at the clock. */
const PENDING_ROOM = 65_536;
const ANSWERS = 4096;
const STEP_RAYS = 32;
/** Rays whose ways the host works out between two looks at the clock. */
const WAYS_STEP = 2048;
/** Rows of a ray that brings its own way. */
const ownRows = (stride: number) => (stride === SHADOW_WAYS ? 1 : 2);
/** What one gather may leave before it is read. */
const GATHER_BYTES = 16 * 2 ** 20;
/** The length of a ray that ends nowhere. */
const ENDLESS = 1e30;
/** Answers of the host that are held at least before stale ones among them are worth a new store. */
const FEWEST_ODDS = 262_144;
/** What a store costs to cast again, for whoever decides what to give up. */
const RECAST_MS = 1500;

/** Exchanges kept, with the links that they share counted once: two looks of the solve on show and of the one before. */
const HELD_GROUPS = 4;
const LINKS_MS = 100;
/** How long to wait for buffers that were let go. */
const LEAVING_MS = 250;
/** Refusals that go away with less in the store. */
const LACKS_ROOM: ReadonlySet<string> = new Set(['optical-budget', 'out-of-memory']);

/** The words of `Uniforms`, in their order. */
const UNIFORMS = [
	'entries',
	'triangles',
	'normals',
	'spare',
	'first',
	'count',
	'room',
	'airs',
	'air',
	'spare1',
	'sky',
	'boxes',
] as const;
type Uniform = (typeof UNIFORMS)[number];

/** What the kernels read of a World and its patches. */
export type WorldTables = {
	readonly geometry: Uint32Array;
	readonly references: Uint32Array;
	readonly sheets: Float32Array;
	readonly sheetsKind: 'materials' | 'sheet-materials';
	readonly at: { readonly entries: number; readonly triangles: number; readonly normals: number };
	/** What the back of each entry is, by the names of `types.ts`. */
	readonly backs: readonly number[];
};

const KERNELS = {
	castPoints: { code: CAST_DISPLAY, entry: 'castPoints', bound: 'rrrrrrrw', points: true },
	castListed: { code: CAST_DISPLAY, entry: 'castListed', bound: 'rrrrrrrw', points: false },
	countStale: { code: COUNT_STALE, entry: 'judgePoints', bound: 'rrrrrww', points: true },
	takeStale: { code: TAKE_STALE, entry: 'judgePoints', bound: 'rrrrrwww', points: true },
	castOwn: { code: CAST_EXCHANGE, entry: 'castPoints', bound: 'rrrrrrrw', points: true },
	castOwnListed: { code: CAST_EXCHANGE, entry: 'castListed', bound: 'rrrrrrrw', points: false },
	countOwnStale: {
		code: COUNT_STALE_EXCHANGE,
		entry: 'judgePoints',
		bound: 'rrrrrww',
		points: true,
	},
	takeOwnStale: {
		code: TAKE_STALE_EXCHANGE,
		entry: 'judgePoints',
		bound: 'rrrrrwww',
		points: true,
	},
	castAimed: { code: CAST_AIMED, entry: 'castPoints', bound: 'rrrrrrrw', points: true },
	castAimedListed: { code: CAST_AIMED, entry: 'castListed', bound: 'rrrrrrrw', points: false },
	countAimedStale: {
		code: COUNT_STALE_AIMED,
		entry: 'judgePoints',
		bound: 'rrrrrww',
		points: true,
	},
	takeAimedStale: { code: TAKE_STALE_AIMED, entry: 'judgePoints', bound: 'rrrrrwww', points: true },
	tally: { code: TALLY_RAYS, entry: 'tallyRays', bound: 'rrrrwwww', points: true },
	sky: { code: SKY_RAYS, entry: 'skyOf', bound: 'rrrrrrw', points: true },
	collectPoints: { code: COLLECT_PENDING, entry: 'collectPoints', bound: 'rrwww', points: true },
	collectListed: { code: COLLECT_PENDING, entry: 'collectListed', bound: 'rrwww', points: false },
	put: { code: WRITE_RAYS, entry: 'put', bound: 'ww', points: false },
	swap: { code: WRITE_RAYS, entry: 'swap', bound: 'ww', points: false },
	peek: { code: PEEK_RAYS, entry: 'peek', bound: 'rrw', points: false },
	gather: { code: GATHER_DISPLAY, entry: 'gather', bound: 'rrrrrrrw', points: true },
	read: { code: READ_RAYS, entry: 'readRays', bound: 'rrrrwww', points: true },
} as const;
type KernelName = keyof typeof KERNELS;
type Kernels = {
	readonly device: GpuDevice;
	/** What the piece says that is sent next: all are sent in order. */
	readonly uniform: GpuBuffer;
	readonly all: Record<KernelName, { readonly pipeline: GpuPipeline; readonly layout: unknown }>;
};
/** The kernels for how the rays of a store say where they lead. */
const kernelsOf = (stride: number) =>
	stride === SHADOW_WAYS
		? ({
				cast: 'castAimed',
				listed: 'castAimedListed',
				count: 'countAimedStale',
				take: 'takeAimedStale',
			} as const)
		: bringsWays(stride)
			? ({
					cast: 'castOwn',
					listed: 'castOwnListed',
					count: 'countOwnStale',
					take: 'takeOwnStale',
				} as const)
			: ({
					cast: 'castPoints',
					listed: 'castListed',
					count: 'countStale',
					take: 'takeStale',
				} as const);

/** Where the rays of a point are. It is the point's for as long as a generation has the point. */
type Place = {
	readonly key: string;
	readonly id: number;
	readonly first: number;
	readonly count: number;
	readonly origin: Vec3;
	readonly indices: Uint16Array;
	/** Of rays that bring their own ways: how the host casts one now. */
	own: OwnRays | null;
	holders: number;
};
/** Where the light of each patch of a set is. */
type Seats = { readonly set: PatchSet; readonly of: Uint32Array };
type Undo = {
	readonly buffer: GpuBuffer;
	readonly count: number;
	readonly lease: CapacityLease | null;
};
type Generation = {
	readonly places: Map<string, Place>;
	/** Points none of whose rays were cast yet. */
	readonly uncast: Set<Place>;
	readonly seats: Seats;
	/** The generations that it was made from or that were made from it. */
	readonly beside: Map<Generation, Undo | null>;
	complete: boolean;
	gone: boolean;
	used: number;
	/** What rays added up to when last asked; a point whose rays changed since has none. */
	readonly sums: Map<Place, { readonly air: string; readonly sums: RaySums }>;
	readonly shown: ResidentRays;
};
/** Names in 16 bits, and what is left of light along rays that something tints. */
type Mirrored = { readonly met: Uint16Array; readonly tints: Map<number, Vec3> };
type Mirror = { of: Generation; readonly places: Map<Place, Mirrored>; bytes: number };
type Growing = { buffer: GpuBuffer; bytes: number; lease: CapacityLease | null };
type Tables = 'rays' | 'points' | 'ways' | 'odds';
type Store = {
	readonly id: string;
	readonly device: GpuDevice;
	readonly stride: number;
	readonly held: Map<Tables, Growing>;
	readonly generations: Set<Generation>;
	head: Generation | null;
	/** Rays and points handed out so far, and those that came back, by their number of rays. */
	rays: number;
	points: number;
	readonly free: Map<number, { readonly id: number; readonly first: number }[]>;
	readonly byId: Place[];
	/** First row of the directions above each surface. */
	readonly ways: Map<Uint16Array, number>;
	wayRows: number;
	readonly above: ReturnType<typeof hemisphereOf>;
	/** Light left of odd answers, three each, and their patches plus one. */
	readonly odds: { readonly left: number[]; readonly seat: number[] };
	/** What the host was last told that rays say, by place, and of which generation. */
	mirror: Mirror | null;
	/** Whether something went wrong here, or its room was needed: then all of it is gone. */
	dropped: boolean;
	fault: () => string | null;
};

export type ResidentDisplayStatus = {
	/** Why the last update or gather was left to the host, or `null`. */
	refused: string | null;
	/** Rays cast on the device, and those that it left to the host. */
	cast: number;
	pending: number;
	/** Rays judged after an edit, and found stale. */
	judged: number;
	stale: number;
	gatheredPoints: number;
	/** Bytes that came to the host, and that it sent. */
	readBytes: number;
	writtenBytes: number;
	/** Of those, the bytes of sums over exchange rays. */
	sumReadBytes: number;
	/** Of those, the bytes of whole rays, for a consumer that needs them on the host. */
	rayReadBytes: number;
	maps: number;
	/** Undo records swapped to go from one generation to another. */
	swapped: number;
	stores: number;
	generations: number;
	bytes: number;
	/** Stores that were lost: to a fault, with a device, or to make room; and why the last one was. */
	dropped: number;
	lastDrop: string | null;
};

/** Volumes of fog as the kernels read them. */
const airRows = (fog: Fog): number[] =>
	(fog ?? []).flatMap(({ center, halfSize, yaw, density }) => [
		...center,
		density,
		...halfSize,
		Math.cos(yaw),
		Math.sin(yaw),
		0,
		0,
		0,
	]);

/** A place that no patch has. */
const NOBODY = 0xffffffff;
const NO_INDICES = new Uint16Array(0);
/** Rays that one item of work has at most. */
const raysOf = ({ stride }: Store) =>
	bringsWays(stride) ? CHUNK_RAYS : directionSet(stride).direction.length;

class Refused extends Error {}

const bitsOf = (values: Float32Array) =>
	new Uint32Array(values.buffer, values.byteOffset, values.length);

export function createResidentDisplay(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
	readonly tables: (
		scene: OpticalScene,
		occurrences: PointOccurrences,
	) => Promise<WorldTables | string>;
}) {
	const { capacity } = options;
	const faults = createFaults();
	const stores = new Map<number, Store>();
	/** Links that are kept, and which are in use. */
	type Held = { readonly device: GpuDevice; close(): Promise<void>; bytes(): number };
	const held = new Set<Held>();
	let using: Held | null = null;
	/** Which links make up an exchange, that used last at the end. */
	const groups = new Map<object, Set<Held>>();
	const generationOf = new WeakMap<ResidentRays, { store: Store; own: Generation }>();
	const paces = new Map<KernelName, Pace>();
	const counts = {
		refused: null as string | null,
		cast: 0,
		pending: 0,
		judged: 0,
		stale: 0,
		gatheredPoints: 0,
		readBytes: 0,
		writtenBytes: 0,
		sumReadBytes: 0,
		rayReadBytes: 0,
		maps: 0,
		swapped: 0,
		dropped: 0,
		lastDrop: null as string | null,
	};
	let serial = 0;
	let clock = 0;
	let busy = 0;

	const opening = keepOpening<Kernels>('gpu-display', faults, async (gone) => {
		const device = await (options.device ?? openDevice)();
		if (!device) return null;
		void device.lost.then(() => {
			for (const store of [...stores.values()])
				if (store.device === device) void drop(store, 'gpu-lost');
			for (const links of [...held]) if (links.device === device) links.close();
			if (gone()) faults.note('gpu-lost');
		});
		device.addEventListener('uncapturederror', ({ error }) =>
			faults.note(`gpu-error: ${error.message}`),
		);
		const modules = new Map<string, unknown>();
		const made = await Promise.all(
			Object.entries(KERNELS).map(async ([name, { code, entry, bound }]) => {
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
					compute: { module: modules.get(code), entryPoint: entry },
				});
				return [name, { pipeline, layout }] as const;
			}),
		);
		const uniform = device.createBuffer({
			size: 4 * DISPLAY_UNIFORM_WORDS,
			usage: USAGE.uniform | USAGE.to,
			label: OWNER,
		});
		return { device, uniform, all: Object.fromEntries(made) as Kernels['all'] };
	});

	// ——— Room ———

	/** What was let go of and still counts, until the device is through with it. */
	const leaving = new Set<Promise<void>>();
	function release(...what: Parameters<typeof letGo>): Promise<void> {
		const gone = letGo(...what);
		leaving.add(gone);
		void gone.finally(() => leaving.delete(gone));
		return gone;
	}
	/** Room for so many bytes, once what is on its way out has left if need be. */
	async function leased(
		gpu: number,
		as: 'reproducible-cache' | 'job-scratch',
	): Promise<CapacityLease | null> {
		if (!capacity) return null;
		const ask = () =>
			as === 'job-scratch'
				? capacity.reserve(OWNER, { gpu, cpu: 0 }, as, 0, true)
				: capacity.reserve(OWNER, { gpu, cpu: 0 }, as, RECAST_MS, true);
		let lease = ask();
		const settled = capacity.settled();
		if (!lease && (leaving.size || settled)) {
			await Promise.race([
				Promise.all([...leaving, settled]),
				new Promise((done) => setTimeout(done, LEAVING_MS)),
			]);
			lease = ask();
		}
		if (!lease) throw new Refused('optical-budget');
		return lease;
	}

	// ——— Stores and their generations ———

	/** Lets go of a store, and tells when its room is free. */
	async function drop(store: Store, why: string): Promise<void> {
		if (store.dropped) return;
		counts.lastDrop = why;
		store.dropped = true;
		counts.dropped++;
		if (stores.get(store.stride) === store) stores.delete(store.stride);
		capacity?.unregisterCache(store.id);
		const buffers: GpuBuffer[] = [];
		const leases: (CapacityLease | null)[] = [];
		for (const { buffer, lease } of store.held.values()) {
			buffers.push(buffer);
			leases.push(lease);
		}
		for (const own of store.generations) {
			own.gone = true;
			for (const [other, undo] of own.beside) {
				other.beside.delete(own);
				if (undo) {
					buffers.push(undo.buffer);
					leases.push(undo.lease);
				}
			}
			own.beside.clear();
			own.places.clear();
			own.sums.clear();
		}
		store.held.clear();
		store.generations.clear();
		store.head = null;
		store.mirror = null;
		await release(store.device, { buffers, leases });
	}
	const bytesOf = (store: Store) => {
		let gpu = 0;
		for (const { bytes } of store.held.values()) gpu += bytes;
		for (const own of store.generations) {
			// Each record stands between two.
			for (const undo of own.beside.values()) gpu += undo ? undo.buffer.size / 2 : 0;
		}
		return { gpu, cpu: store.mirror?.bytes ?? 0 };
	};
	const settleBytes = (store: Store) => {
		if (!store.dropped) capacity?.resizeCache(store.id, bytesOf(store));
	};

	function openStore(device: GpuDevice, stride: number): Store {
		const store: Store = {
			id: `${OWNER}:${++serial}`,
			device,
			stride,
			held: new Map(),
			generations: new Set(),
			head: null,
			rays: 0,
			points: 0,
			free: new Map(),
			byId: [],
			ways: new Map(),
			wayRows: 0,
			above: bringsWays(stride) ? () => NO_INDICES : hemisphereOf(directionSet(stride)),
			odds: { left: [], seat: [] },
			mirror: null,
			dropped: false,
			fault: faults.since(),
		};
		stores.set(stride, store);
		capacity?.registerCache({
			id: store.id,
			owner: OWNER,
			bytes: { gpu: 0, cpu: 0 },
			recomputeCostMs: RECAST_MS,
			isPinned: () => busy > 0,
			evict: () => drop(store, 'made-room'),
		});
		return store;
	}

	/** A buffer of the store with at least so many bytes; what it held stays. */
	async function room(store: Store, name: Tables, bytes: number): Promise<GpuBuffer> {
		const { device } = store;
		const had = store.held.get(name);
		if (had && had.bytes >= bytes) return had.buffer;
		const most = device.limits.maxStorageBufferBindingSize;
		if (bytes > most) throw new Refused('buffer-size');
		const size = Math.min(most, 16 * Math.ceil((bytes * (had ? SPARE : 1.05)) / 16) + 256);
		const lease = await leased(size, 'reproducible-cache');
		const made = await scratch(store, [size], [lease]);
		if (had) {
			const encoder = device.createCommandEncoder();
			encoder.copyBufferToBuffer(had.buffer, 0, made[0]!, 0, had.bytes);
			device.queue.submit([encoder.finish()]);
			void release(device, { buffers: [had.buffer], leases: [had.lease] });
		}
		store.held.set(name, { buffer: made[0]!, bytes: size, lease });
		return made[0]!;
	}
	/** Buffers of these sizes. Without room for them the leases go too. */
	async function scratch(
		{ device }: Pick<Store, 'device'>,
		sizes: readonly number[],
		leases: readonly (CapacityLease | null)[] = [],
		usage: number = USAGE.storage | USAGE.from | USAGE.to,
	): Promise<GpuBuffer[]> {
		const made: GpuBuffer[] = [];
		const ok = await hasRoom(device, () => {
			for (const size of sizes)
				made.push(
					device.createBuffer({
						size: Math.max(16, 4 * Math.ceil(size / 4)),
						usage,
						label: usage & USAGE.read ? `${OWNER}:read` : OWNER,
					}),
				);
		}).catch(() => false);
		if (ok) return made;
		void release(device, { buffers: made, leases });
		if (!wasLeft(device)) capacity?.noteShortage();
		throw new Refused('out-of-memory');
	}
	const write = (
		store: Pick<Store, 'device'>,
		buffer: GpuBuffer,
		at: number,
		data: Uint32Array | Float32Array,
	) => {
		if (!data.length) return;
		store.device.queue.writeBuffer(buffer, at, data);
		counts.writtenBytes += data.byteLength;
	};

	/** Buffers of one piece of work, which all go when it is over. */
	function scope(
		store: Pick<Store, 'device' | 'fault'>,
		as: 'reproducible-cache' | 'job-scratch' = 'job-scratch',
	) {
		const buffers: GpuBuffer[] = [];
		const objects: unknown[] = [];
		const leases: (CapacityLease | null)[] = [];
		return {
			objects,
			async make(sizes: readonly number[], usage?: number): Promise<GpuBuffer[]> {
				const gpu = sizes.reduce((sum, size) => sum + size, 0);
				const lease = await leased(gpu, as);
				const made = await scratch(store, sizes, [lease], usage);
				leases.push(lease);
				buffers.push(...made);
				return made;
			},
			async filled(...data: readonly (Uint32Array | Float32Array)[]): Promise<GpuBuffer[]> {
				const made = await this.make(data.map(({ byteLength }) => byteLength));
				for (const [i, part] of data.entries()) write(store, made[i]!, 0, part);
				return made;
			},
			async read(from: GpuBuffer, bytes: number, at = 0): Promise<ArrayBuffer> {
				const [into] = await this.make([bytes], USAGE.read | USAGE.to);
				const encoder = store.device.createCommandEncoder();
				encoder.copyBufferToBuffer(from, at, into!, 0, bytes);
				store.device.queue.submit([encoder.finish()]);
				await into!.mapAsync(MAP_READ, 0, bytes);
				const copy = into!.getMappedRange(0, bytes).slice(0);
				into!.unmap();
				counts.readBytes += bytes;
				counts.maps++;
				const fault = store.fault();
				if (fault) throw new Refused(fault);
				return copy;
			},
			/** May be called more than once. */
			close: () =>
				release(store.device, {
					buffers: buffers.splice(0),
					objects: objects.splice(0),
					leases: leases.splice(0),
				}),
		};
	}
	type Scope = ReturnType<typeof scope>;

	/** Runs a kernel over `total` points or rays, in pieces that let the page draw. */
	async function run(
		{ device, uniform, all }: Kernels,
		own: Scope,
		name: KernelName,
		bound: readonly GpuBuffer[],
		input: {
			readonly total: number;
			readonly first?: number;
			/** Rays of one item, by which work is measured. */
			readonly each?: number;
			readonly uniforms?: Partial<Record<Uniform, number>>;
			readonly submitted?: (first: number, count: number) => void;
			readonly checkpoint?: () => Promise<void>;
		},
	): Promise<void> {
		const { total, each = 1 } = input;
		if (!total) return;
		const { pipeline, layout } = all[name];
		const group = device.createBindGroup({
			layout,
			entries: [uniform, ...bound].map((buffer, binding) => ({ binding, resource: { buffer } })),
		});
		own.objects.push(group);
		let pace = paces.get(name);
		if (!pace) paces.set(name, (pace = { units: 65_536 }));
		const pacer = createPacer(device, pace, () => {});
		const words = new Uint32Array(DISPLAY_UNIFORM_WORDS);
		for (const [key, value] of Object.entries(input.uniforms ?? {}))
			words[UNIFORMS.indexOf(key as Uniform)] = value;
		for (let done = 0; done < total; ) {
			await input.checkpoint?.();
			const groups = device.limits.maxComputeWorkgroupsPerDimension;
			const most = KERNELS[name].points ? groups : 64 * groups;
			const count = Math.min(total - done, most, Math.max(1, Math.floor(pace.units / each)));
			words[UNIFORMS.indexOf('first')] = (input.first ?? 0) + done;
			words[UNIFORMS.indexOf('count')] = count;
			device.queue.writeBuffer(uniform, 0, words);
			const encoder = device.createCommandEncoder();
			const pass = encoder.beginComputePass();
			pass.setPipeline(pipeline);
			pass.setBindGroup(0, group);
			pass.dispatchWorkgroups(KERNELS[name].points ? count : Math.ceil(count / 64));
			pass.end();
			const sent = pacer.submit(encoder.finish(), count * each);
			input.submitted?.(done, count);
			await sent;
			done += count;
		}
	}

	// ——— Generations ———

	function begin(store: Store, seats: Seats): Generation {
		const own: Generation = {
			places: new Map(),
			uncast: new Set(),
			seats,
			sums: new Map(),
			beside: new Map(),
			complete: false,
			gone: false,
			used: ++clock,
			shown: {
				get rays() {
					let rays = 0;
					for (const { count } of own.places.values()) rays += count;
					return rays;
				},
				get points() {
					return own.places.size;
				},
				complete: () => own.complete,
				has: (key) => own.places.has(key),
				gather: (asked) =>
					guarded(store, () =>
						gather(store, own, { ...asked, checkpoint: stopping(asked.checkpoint) }),
					),
				read: (keys) => guarded(store, () => read(store, own, keys)),
				sums: (keys, fog) => guarded(store, () => sums(store, own, keys, fog)),
				doubts: (asked) =>
					guarded(store, () =>
						doubts(store, own, { ...asked, checkpoint: stopping(asked.checkpoint) }),
					),
				sky: (keys, field, fog, checkpoint) =>
					guarded(store, () => sky(store, own, keys, field, fog, stopping(checkpoint))),
				links: (asked) =>
					guarded(store, () =>
						links(store, own, { ...asked, checkpoint: stopping(asked.checkpoint) }),
					),
			},
		};
		store.generations.add(own);
		generationOf.set(own.shown, { store, own });
		return own;
	}
	function leave(store: Store, place: Place): void {
		if (--place.holders > 0) return;
		const { id, first, count } = place;
		const free = store.free.get(count);
		if (free) free.push({ id, first });
		else store.free.set(count, [{ id, first }]);
	}
	function forget(store: Store, own: Generation): void {
		for (const [other, undo] of own.beside) {
			other.beside.delete(own);
			if (undo) void release(store.device, { buffers: [undo.buffer], leases: [undo.lease] });
		}
		own.beside.clear();
		// Nothing leads from it to the others any more.
		if (store.mirror?.of === own) store.mirror = null;
		for (const place of own.places.values()) leave(store, place);
		own.places.clear();
		own.sums.clear();
		own.uncast.clear();
		own.gone = true;
		store.generations.delete(own);
	}
	/** Forgets the generations that were used least, down to this many; tells whether one went. */
	function thin(store: Store, most: number, but: Generation | null = null): boolean {
		let went = false;
		while (store.generations.size > most) {
			let oldest: Generation | null = null;
			for (const own of store.generations)
				if (own !== store.head && own !== but && own.beside.size < 2)
					if (!oldest || own.used < oldest.used) oldest = own;
			if (!oldest) break;
			forget(store, oldest);
			went = true;
		}
		return went;
	}
	/** The generations to go through from one to another, without the first. */
	function wayTo(start: Generation, to: Generation): Generation[] {
		const from = new Map<Generation, Generation>();
		const queue = [start];
		for (const at of queue)
			for (const next of at.beside.keys())
				if (next !== start && !from.has(next)) {
					from.set(next, at);
					queue.push(next);
				}
		const way: Generation[] = [];
		for (let at = to; at !== start; at = from.get(at)!) {
			if (!from.has(at)) throw new Error('display-generations-apart');
			way.unshift(at);
		}
		return way;
	}
	/** Makes the buffer say what this generation does. */
	async function turnTo(kernels: Kernels, store: Store, to: Generation): Promise<void> {
		if (store.head === to) return;
		const way = wayTo(store.head!, to);
		const own = scope(store);
		try {
			for (const next of way) {
				const undo = store.head!.beside.get(next);
				if (undo) {
					const rays = store.held.get('rays')!.buffer;
					await run(kernels, own, 'swap', [rays, undo.buffer], { total: undo.count });
					counts.swapped += undo.count;
				}
				store.head = next;
			}
		} finally {
			own.close();
		}
	}

	/** Places for the light of the patches of a set; a patch that stays keeps its own. */
	function seatsFor(
		store: Store,
		set: PatchSet,
		before: { readonly seats: Seats; readonly reused: ReadonlySet<string> } | null,
	): Seats {
		if (before?.seats.set === set) return before.seats;
		const taken = new Set<number>();
		for (const own of new Set([...store.generations].map(({ seats }) => seats)))
			for (const seat of own.of) taken.add(seat);
		const of = new Uint32Array(set.patches.length);
		let next = 0;
		for (const [i, patch] of set.patches.entries()) {
			const was = before ? samePatch(before.seats.set, patch, before.reused) : undefined;
			if (was !== undefined) {
				of[i] = before!.seats.of[was]!;
				continue;
			}
			while (taken.has(next)) next++;
			of[i] = next++;
		}
		return { set, of };
	}
	const seatCount = ({ of }: Seats) => of.reduce((most, seat) => Math.max(most, seat + 1), 1);

	/** Tells the device of directions that points look along; those points name them. */
	async function directions(store: Store, fresh: readonly Place[]): Promise<void> {
		const known = store.wayRows;
		const added: Uint16Array[] = [];
		for (const { indices } of fresh)
			if (!store.ways.has(indices)) {
				store.ways.set(indices, store.wayRows);
				store.wayRows += indices.length;
				added.push(indices);
			}
		const ways = await room(store, 'ways', 16 * store.wayRows);
		const { direction } = directionSet(store.stride);
		const rows = new Float32Array(4 * (store.wayRows - known));
		let at = 0;
		for (const indices of added)
			for (const j of indices) {
				rows.set(direction[j]!, at);
				rows[at + 3] = j;
				at += 4;
			}
		write(store, ways, 16 * known, rows);
	}
	/** Gives points their places and tells the device of those that are new. */
	async function settle(
		store: Store,
		own: Generation,
		points: ResidentFollow['points'],
		ways_: ReadonlyMap<string, Float32Array>,
	): Promise<Place[]> {
		const lacking = () => {
			const free = new Map<number, number>();
			let rays = 0;
			for (const { key, hemisphere, own: brings } of points) {
				if (own.places.has(key)) continue;
				const length = brings?.count ?? store.above(hemisphere).length;
				const left = free.get(length) ?? store.free.get(length)?.length ?? 0;
				free.set(length, left - 1);
				if (left <= 0) rays += length;
			}
			return store.rays + rays;
		};
		const make = async () => {
			await room(store, 'rays', lacking() * RESIDENT_RAY_BYTES);
			if (bringsWays(store.stride))
				await room(store, 'ways', lacking() * 16 * ownRows(store.stride));
		};
		try {
			await make();
		} catch (error) {
			if (!(error instanceof Refused)) throw error;
			// Rays that only an undo would want make way for those that are wanted now.
			while (thin(store, store.generations.size - 1, own));
			await make();
		}
		const fresh: Place[] = [];
		for (const { key, origin, hemisphere, own: brings } of points) {
			if (own.places.has(key)) continue;
			const indices = store.above(hemisphere);
			const count = brings?.count ?? indices.length;
			const found = store.free.get(count)?.pop();
			const place: Place = {
				key,
				id: found?.id ?? store.points++,
				first: found?.first ?? store.rays,
				count,
				origin,
				indices,
				own: brings ?? null,
				holders: 1,
			};
			if (!found) store.rays += count;
			store.byId[place.id] = place;
			own.places.set(key, place);
			own.uncast.add(place);
			fresh.push(place);
		}
		if (store.rays >= 2 ** 32) throw new Refused('display-size');
		await room(store, 'odds', 16);
		if (bringsWays(store.stride)) {
			const each = ownRows(store.stride);
			const ways = await room(store, 'ways', 16 * each * store.rays);
			fresh.sort((a, b) => a.first - b.first);
			for (let from = 0; from < fresh.length; ) {
				let to = from + 1;
				let count = fresh[from]!.count;
				while (to < fresh.length && fresh[to]!.first === fresh[from]!.first + count)
					count += fresh[to++]!.count;
				const rows = new Float32Array(4 * each * count);
				for (let i = from; i < to; i++)
					rows.set(ways_.get(fresh[i]!.key)!, 4 * each * (fresh[i]!.first - fresh[from]!.first));
				write(store, ways, 16 * each * fresh[from]!.first, rows);
				from = to;
			}
		} else await directions(store, fresh);
		const table = await room(store, 'points', 4 * POINT_WORDS * store.points);
		fresh.sort((a, b) => a.id - b.id);
		for (let from = 0; from < fresh.length; ) {
			let to = from + 1;
			while (to < fresh.length && fresh[to]!.id === fresh[to - 1]!.id + 1) to++;
			const words = new Uint32Array(POINT_WORDS * (to - from));
			const floats = new Float32Array(words.buffer);
			for (let i = from; i < to; i++) {
				const { origin, first, count, indices } = fresh[i]!;
				floats.set(origin, POINT_WORDS * (i - from));
				words.set(
					[first, count, store.ways.get(indices) ?? ownRows(store.stride) * first],
					POINT_WORDS * (i - from) + 3,
				);
			}
			write(store, table, 4 * POINT_WORDS * fresh[from]!.id, words);
			from = to;
		}
		return fresh;
	}

	/** Takes down what the stale rays of these points said, and empties them. All or nothing. */
	async function takeStale(
		kernels: Kernels,
		store: Store,
		places: readonly Place[],
		seats: Seats,
		boxes: readonly Box[],
	): Promise<Undo | null> {
		if (!places.length) return null;
		const own = scope(store);
		try {
			// The device rounds to 32 bits: a ray too many is cast again and says the same.
			let far = 1;
			for (const { origin } of places)
				far = Math.max(far, Math.abs(origin[0]), Math.abs(origin[1]), Math.abs(origin[2]));
			for (const { min, max } of boxes)
				far = Math.max(far, ...min.map(Math.abs), ...max.map(Math.abs));
			const pad = 1e-5 + 2 ** -19 * far;
			// Rays may still name places that only the set before had.
			const most = Math.max(seatCount(seats), seatCount(store.head!.seats));
			const judged = new Uint32Array(8 * boxes.length + 4 * Math.ceil(most / 128));
			const floats = new Float32Array(judged.buffer);
			for (const [b, { min, max }] of boxes.entries())
				for (let k = 0; k < 3; k++) {
					floats[8 * b + k] = min[k]! - pad;
					floats[8 * b + 4 + k] = max[k]! + pad;
				}
			for (const seat of seats.of) judged[8 * boxes.length + (seat >> 5)]! |= 1 << (seat & 31);
			const [list, about, tally] = await own.filled(
				Uint32Array.from(places, ({ id }) => id),
				judged,
				Uint32Array.of(0),
			);
			const each = raysOf(store);
			const kernel = kernelsOf(store.stride);
			const held = (name: Tables) => store.held.get(name)!.buffer;
			const bound = [
				held('points'),
				held('ways'),
				list!,
				about!,
				held('odds'),
				held('rays'),
				tally!,
			];
			const uniforms = { boxes: boxes.length };
			// Cheap to judge: eight of them for one that is cast.
			const work = { total: places.length, each: Math.ceil((each * (1 + boxes.length)) / 8) };
			await run(kernels, own, kernel.count, bound, {
				...work,
				uniforms,
			});
			for (const { count } of places) counts.judged += count;
			const count = new Uint32Array(await own.read(tally!, 4))[0]!;
			if (!count) return null;
			counts.stale += count;
			const bytes = 4 * LOG_WORDS * count;
			if (bytes > store.device.limits.maxStorageBufferBindingSize) throw new Refused('buffer-size');
			const lease = await leased(bytes, 'reproducible-cache');
			const [buffer] = await scratch(store, [bytes], [lease]);
			write(store, tally!, 0, Uint32Array.of(0));
			await run(kernels, own, kernel.take, [...bound, buffer!], {
				...work,
				uniforms: { ...uniforms, room: count },
			});
			return { buffer: buffer!, count, lease };
		} finally {
			own.close();
		}
	}

	/** What a ray that the host cast says in two words. */
	function answerOf(
		store: Store,
		seats: Seats,
		{ target, distance, left }: HostAnswer,
	): readonly [number, number] {
		const [length] = bitsOf(Float32Array.of(Math.min(ENDLESS, distance)));
		if (target < 0 && target !== ESCAPE) return [RAY.dark | -target, length!];
		const seat = target < 0 ? 0 : seats.of[target]! + 1;
		if (!left) {
			if (seat) return [seat, length!];
			const { nothing } = MET;
			return [
				(nothing | (ALL_LIGHT << 10) | (ALL_LIGHT >>> 11)) >>> 0,
				((ALL_LIGHT << 21) | ALL_LIGHT) >>> 0,
			];
		}
		const { odds } = store;
		odds.left.push(...left);
		odds.seat.push(seat);
		return [RAY.odd + odds.seat.length - 1, length!];
	}

	/** Has the host cast what the device could not settle of these points, or of these records. */
	async function answerPending(
		kernels: Kernels,
		store: Store,
		own: Scope,
		seats: Seats,
		over: {
			readonly name: 'collectPoints' | 'collectListed';
			readonly list: GpuBuffer;
			readonly total: number;
			readonly each: number;
		},
		cast: {
			readonly scene: OpticalScene;
			readonly work: CastWork;
			readonly checkpoint: () => Promise<void>;
		},
	): Promise<void> {
		const { scene, work, checkpoint } = cast;
		if (!over.total) return;
		const byHost = (place: Place, k: number): HostAnswer => {
			if (place.own) return place.own.cast(k, work);
			const one: PointRays = {
				origin: place.origin,
				indices: place.indices.subarray(k, k + 1),
				target: new Int32Array(1),
				distance: new Float32Array(1),
				transmission: new Map(),
				direct: new Map(),
			};
			castPoint(scene, seats.set, directionSet(store.stride), one, 0, work);
			const left = one.transmission.get(0) as Vec3 | undefined;
			return { target: one.target[0]!, distance: one.distance[0]!, left: left ?? null };
		};
		const held = (name: Tables) => store.held.get(name)!.buffer;
		const [tally, found, answers] = await own.make([4, 8 * PENDING_ROOM, 4 * LOG_WORDS * ANSWERS]);
		for (;;) {
			write(store, tally!, 0, Uint32Array.of(0));
			await run(
				kernels,
				own,
				over.name,
				[held('points'), over.list, held('rays'), tally!, found!],
				{ total: over.total, each: Math.max(1, over.each >> 4), uniforms: { room: PENDING_ROOM } },
			);
			const all = new Uint32Array(await own.read(tally!, 4))[0]!;
			if (!all) return;
			const count = Math.min(all, PENDING_ROOM);
			const asked = new Uint32Array(await own.read(found!, 8 * count));
			for (let from = 0; from < count; from += ANSWERS) {
				const to = Math.min(count, from + ANSWERS);
				const known = store.odds.seat.length;
				const rows = new Uint32Array(LOG_WORDS * (to - from));
				for (let i = from; i < to; i++) {
					const [at, id] = [asked[2 * i]!, asked[2 * i + 1]!];
					const place = store.byId[id]!;
					const one = byHost(place, at - place.first);
					// The device counted it already.
					work.rays--;
					rows.set([at, id, ...answerOf(store, seats, one)], LOG_WORDS * (i - from));
					if (i % STEP_RAYS === STEP_RAYS - 1) await checkpoint();
				}
				const { left, seat } = store.odds;
				if (seat.length > known) {
					const table = await room(store, 'odds', 16 * seat.length);
					const added = new Uint32Array(4 * (seat.length - known));
					const floats = new Float32Array(added.buffer);
					for (let i = known; i < seat.length; i++) {
						for (let c = 0; c < 3; c++) floats[4 * (i - known) + c] = left[3 * i + c]!;
						added[4 * (i - known) + 3] = seat[i]!;
					}
					write(store, table, 16 * known, added);
				}
				write(store, answers!, 0, rows);
				await run(kernels, own, 'put', [held('rays'), answers!], { total: to - from });
				counts.pending += to - from;
			}
			if (all <= PENDING_ROOM) return;
		}
	}

	/** Casts rays that were found stale, and those of points that have none yet. */
	async function castAll(
		kernels: Kernels,
		store: Store,
		own: Generation,
		undo: Undo | null,
		uncast: readonly Place[],
		tables: WorldTables,
		scene: OpticalScene,
		{ work, checkpoint }: ResidentFollow,
	): Promise<void> {
		const { device } = store;
		const { seats } = own;
		const mine = scope(store);
		const shared: SharedTable[] = [];
		const each = raysOf(store);
		const kernel = kernelsOf(store.stride);
		try {
			if (undo || uncast.length) {
				for (const [kind, words] of [
					['geometry', tables.geometry],
					['patch-places', tables.references],
					[tables.sheetsKind, tables.sheets],
				] as const) {
					const table = await holdTable(device, kind, words, capacity);
					if (typeof table === 'string') throw new Refused(table);
					shared.push(table);
				}
				const names = new Uint32Array(seats.of.length + Math.max(1, tables.backs.length));
				for (const [i, seat] of seats.of.entries()) names[i] = seat + 1;
				for (const [i, back] of tables.backs.entries()) names[seats.of.length + i] = -back;
				const [naming, list] = await mine.filled(
					names,
					Uint32Array.from(uncast, ({ id }) => id),
				);
				const held = (name: Tables) => store.held.get(name)!.buffer;
				const bound = (what: GpuBuffer) => [
					shared[0]!.buffer,
					shared[1]!.buffer,
					shared[2]!.buffer,
					held('points'),
					held('ways'),
					what,
					naming!,
					held('rays'),
				];
				const uniforms = { ...tables.at, room: seats.of.length };
				const cast = { scene, work, checkpoint };
				const noted = (rays: number) => {
					counts.cast += rays;
					work.rays += rays;
				};
				if (undo) {
					await run(kernels, mine, kernel.listed, bound(undo.buffer), {
						total: undo.count,
						uniforms,
						checkpoint,
						submitted: (_, count) => noted(count),
					});
				}
				if (uncast.length)
					await run(kernels, mine, kernel.cast, bound(list!), {
						total: uncast.length,
						each,
						uniforms,
						checkpoint,
						submitted(first, count) {
							for (const place of uncast.slice(first, first + count)) {
								own.uncast.delete(place);
								noted(place.count);
							}
						},
					});
				if (undo)
					await answerPending(
						kernels,
						store,
						mine,
						seats,
						{ name: 'collectListed', list: undo.buffer, total: undo.count, each: 1 },
						cast,
					);
				await answerPending(
					kernels,
					store,
					mine,
					seats,
					{ name: 'collectPoints', list: list!, total: uncast.length, each },
					cast,
				);
			}
		} finally {
			mine.close();
			for (const table of shared) table.release();
		}
	}

	/** Which points an undo record tells apart: what the others add up to is what it was. */
	async function carrySums(
		kernels: Kernels,
		store: Store,
		from: Generation,
		to: Generation,
		undo: Undo | null,
	): Promise<void> {
		if (!from.sums.size) return;
		const changed = new Set<number>();
		if (undo) {
			const mine = scope(store);
			try {
				const rows = new Uint32Array(await mine.read(undo.buffer, 4 * LOG_WORDS * undo.count));
				for (let i = 1; i < rows.length; i += LOG_WORDS) changed.add(rows[i]!);
			} finally {
				mine.close();
			}
		}
		for (const [place, sums] of from.sums)
			if (!changed.has(place.id) && to.places.get(place.key) === place) to.sums.set(place, sums);
	}

	async function sums(
		store: Store,
		own: Generation,
		keys: readonly string[],
		fog: Fog,
	): ReturnType<ResidentRays['sums']> {
		const kernels = await opening.get();
		if (!kernels || own.gone || !own.complete) return null;
		if (keys.some((key) => !own.places.has(key))) return null;
		await turnTo(kernels, store, own);
		own.used = ++clock;
		const before = counts.readBytes;
		const air = JSON.stringify(fog ?? []);
		const places = keys.map((key) => own.places.get(key)!);
		const lacking = [...new Set(places)].filter((place) => own.sums.get(place)?.air !== air);
		const mine = scope(store);
		try {
			let rays = 0;
			for (const { count } of lacking) rays += count;
			if (lacking.length) {
				const listed = new Uint32Array(lacking.length + 4 * AIR_ROWS * (fog?.length ?? 0));
				for (const [i, { id }] of lacking.entries()) listed[i] = id;
				listed.set(bitsOf(Float32Array.from(airRows(fog))), lacking.length);
				const [list] = await mine.filled(listed);
				const [used, heads, found_] = await mine.make([
					8,
					4 * TALLY_HEAD * lacking.length,
					4 * TALLY_WORDS * rays,
				]);
				const held = (name: Tables) => store.held.get(name)!.buffer;
				let dimmed = new Uint32Array(0);
				let summed = 0;
				for (let most = Math.min(rays, PENDING_ROOM); ; ) {
					const [odd] = await mine.make([16 * most]);
					write(store, used!, 0, new Uint32Array(2));
					await run(
						kernels,
						mine,
						'tally',
						[held('points'), held('ways'), list!, held('rays'), used!, heads!, found_!, odd!],
						{
							total: lacking.length,
							each: CHUNK_RAYS / 4,
							uniforms: { room: most, sky: rays, air: lacking.length, airs: fog?.length ?? 0 },
						},
					);
					const [n, odds] = new Uint32Array(await mine.read(used!, 8));
					summed = n!;
					if (odds! > most) {
						most = odds!;
						continue;
					}
					if (odds) dimmed = new Uint32Array(await mine.read(odd!, 16 * odds));
					break;
				}
				const head = new Uint32Array(await mine.read(heads!, 4 * TALLY_HEAD * lacking.length));
				const rows = summed
					? new Uint32Array(await mine.read(found_!, 4 * TALLY_WORDS * summed))
					: new Uint32Array(0);
				const dims = new Map<number, { k: number; seat: number; left: Vec3; distance: number }[]>();
				for (let at = 0; at < dimmed.length; at += 4) {
					const [i, k, a, b] = dimmed.subarray(at, at + 4);
					const [name, left] = shortOf(store, a!, b!);
					let of = dims.get(i!);
					if (!of) dims.set(i!, (of = []));
					const open = a! >= MET.nothing;
					const [distance] = new Float32Array(Uint32Array.of(b!).buffer);
					of.push({
						k: k!,
						seat: open ? -1 : seatOf(store, a!, name),
						left: left!,
						distance: open ? Infinity : distance!,
					});
				}
				for (const [i, place] of lacking.entries()) {
					const at = TALLY_HEAD * i;
					const [first, packed, lost] = [head[at]!, head[at + 1]!, head[at + 2]!];
					const count = packed & 511;
					const seats = new Uint32Array(count);
					const hits = new Uint32Array(count);
					const through = fog?.length ? new Uint32Array(count) : hits;
					for (let e = 0; e < count; e++) {
						const from = TALLY_WORDS * (first + e);
						seats[e] = rows[from]!;
						hits[e] = rows[from + 1]!;
						if (through !== hits) through[e] = rows[from + 2]!;
					}
					const summed: RaySums = {
						accepted: (packed >>> 9) & 511,
						uncertain: (packed >>> 18) & 511,
						lost,
						seats,
						hits,
						through,
						open: head.slice(at + 3, at + 3 + Math.ceil(place.count / 32)),
						dimmed: (dims.get(i) ?? []).sort((a, b) => a.k - b.k),
					};
					own.sums.set(place, { air, sums: summed });
				}
			}
			const patchAt = new Int32Array(seatCount(own.seats)).fill(-1);
			for (const [i, seat] of own.seats.of.entries()) patchAt[seat] = i;
			return {
				of: new Map(places.map((place) => [place.key, own.sums.get(place)!.sums])),
				patchAt,
			};
		} finally {
			counts.sumReadBytes += counts.readBytes - before;
			mine.close();
		}
	}
	/** The place that an odd answer names, however many places there are; -1 for the open. */
	const seatOf = (store: Store, a: number, name: number) =>
		a >= RAY.odd && a < RAY.dark ? store.odds.seat[a - RAY.odd]! - 1 : name;

	async function follow(
		kernels: Kernels,
		store: Store,
		scene: OpticalScene,
		tables: WorldTables,
		asked: ResidentFollow,
	): ReturnType<ResidentDisplay['follow']> {
		const { points, set, reused, boxes, checkpoint, work } = asked;
		const { device } = store;
		const known = asked.previous ? generationOf.get(asked.previous.rays) : undefined;
		const before =
			known &&
			known.store === store &&
			!known.own.gone &&
			known.own.seats.set === asked.previous!.set
				? known.own
				: null;
		if (before) await turnTo(kernels, store, before);
		const still = before !== null && before.seats.set === set && boxes.length === 0;
		if (before) before.used = ++clock;
		let recast = 0;
		if (still && before.complete && points.every(({ key }) => before.places.has(key))) {
			asked.onStart(before.shown);
			let retained = 0;
			for (const { key } of points) retained += before.places.get(key)!.count;
			return { rays: before.shown, recast, retained };
		}
		// Worked out before anything changes: it takes a while, and may be stopped.
		const ways = new Map<string, Float32Array>();
		let worked = 0;
		for (const { key, own: brings } of points) {
			const place = before?.places.get(key);
			if (place) place.own = brings ?? null;
			else if (brings) {
				ways.set(key, brings.rows());
				worked += brings.count;
				if (worked >= WAYS_STEP) {
					worked = 0;
					await checkpoint();
				}
			}
		}
		if (asked.grow && still && before.complete) {
			const lacking = points.filter(({ key }) => !before.places.has(key));
			let added: Place[] = [];
			try {
				added = await settle(store, before, lacking, ways);
				await castAll(kernels, store, before, null, added, tables, scene, asked);
			} catch (error) {
				for (const { key } of lacking) {
					const place = before.places.get(key);
					if (!place) continue;
					before.places.delete(key);
					before.uncast.delete(place);
					leave(store, place);
				}
				throw error;
			}
			settleBytes(store);
			let retained = 0;
			for (const { key } of points) retained += before.places.get(key)!.count;
			for (const { count } of added) retained -= count;
			return { rays: before.shown, recast, retained };
		}
		const seats = seatsFor(store, set, before && { seats: before.seats, reused });
		const own = begin(store, seats);
		const wanted = new Set(points.map(({ key }) => key));
		const carried: Place[] = [];
		for (const [key, place] of before?.places ?? []) {
			// Points that nobody asks for stay until the update is done, where nothing else changed.
			if (!still && !wanted.has(key)) continue;
			place.holders++;
			own.places.set(key, place);
			if (before!.uncast.has(place)) own.uncast.add(place);
			else carried.push(place);
		}
		await settle(store, own, points, ways);
		const undo =
			still && before.complete ? null : await takeStale(kernels, store, carried, seats, boxes);
		// One that begins anew shares no ray with those that are there, so nothing tells them apart.
		if (store.head) {
			store.head.beside.set(own, undo);
			own.beside.set(store.head, undo);
		}
		store.head = own;
		if (before && bringsWays(store.stride)) await carrySums(kernels, store, before, own, undo);
		asked.onStart(own.shown);
		thin(store, GENERATIONS);
		settleBytes(store);

		const uncast = [...own.places.entries()].flatMap(([key, place]) =>
			own.uncast.has(place) && wanted.has(key) ? [place] : [],
		);
		recast = undo?.count ?? 0;
		await castAll(kernels, store, own, undo, uncast, tables, scene, asked);
		for (const [key, place] of [...own.places])
			if (!wanted.has(key)) {
				own.places.delete(key);
				own.uncast.delete(place);
				leave(store, place);
			}
		const fault = store.fault();
		if (fault) throw new Refused(fault);
		own.complete = true;
		settleBytes(store);
		let all = 0;
		for (const { count } of own.places.values()) all += count;
		let fresh = 0;
		for (const [key, { count }] of own.places) if (!before?.places.has(key)) fresh += count;
		return { rays: own.shown, recast, retained: all - fresh - recast };
	}

	async function gather(
		store: Store,
		own: Generation,
		{ points, sent, sky, fog, checkpoint }: GatherAsked,
	): Promise<Gathered[] | null> {
		const kernels = await opening.get();
		if (!kernels || own.gone || !own.complete) return null;
		await turnTo(kernels, store, own);
		own.used = ++clock;
		const ds = directionSet(store.stride);
		const each = ds.direction.length;
		const skies = new Map<string, number>();
		const seats = seatCount(own.seats);
		const skyRows: (readonly Vec3[] | null)[] = [];
		const rows: number[] = [];
		const firstOf = new Map<readonly Vec3[], number>();
		const items = new Uint32Array(GATHER_WORDS * points.length);
		/** First item of each piece that is read at once, and words that it leaves. */
		const pieces: { readonly from: number; to: number; words: number }[] = [];
		for (const [i, { key, normals }] of points.entries()) {
			const place = own.places.get(key);
			if (!place) return null;
			if (normals.length > GATHER_NORMALS) throw new Refused('display-normals');
			let first = firstOf.get(normals);
			if (first === undefined) {
				firstOf.set(normals, (first = rows.length / 4));
				for (const n of normals) rows.push(n[0], n[1], n[2], 0);
			}
			const seen = sky?.(place.origin) ?? null;
			let at = skies.get(seen?.name ?? '');
			if (at === undefined) {
				skies.set(seen?.name ?? '', (at = skyRows.length * each));
				skyRows.push(seen?.radiance() ?? null);
				await checkpoint();
			}
			const words = 3 * normals.length + GATHER_COUNTS;
			let piece = pieces.at(-1);
			if (!piece || 4 * (piece.words + words) > GATHER_BYTES)
				pieces.push((piece = { from: i, to: i, words: 0 }));
			items.set([place.id, (first << 8) | normals.length, piece.words, at], GATHER_WORDS * i);
			piece.words += words;
			piece.to = i + 1;
		}
		if (rows.length / 4 >= 2 ** 24) throw new Refused('display-normals');
		const light = new Float32Array(4 * (seats + skyRows.length * each));
		for (const [i, seat] of own.seats.of.entries()) {
			const at = 3 * i;
			if (!Number.isFinite(sent[at]!)) continue;
			light.set([sent[at]!, sent[at + 1]!, sent[at + 2]!, 1], 4 * seat);
		}
		for (const [s, radiance] of skyRows.entries())
			for (let j = 0; j < each; j++) {
				const at = 4 * (seats + s * each + j);
				if (radiance) light.set(radiance[j]!, at);
				light[at + 3] = ds.omega[j]!;
			}
		const air = rows.length / 4;
		rows.push(...airRows(fog));
		const mine = scope(store);
		try {
			const [list, lit, tables] = await mine.filled(items, light, Float32Array.from(rows));
			const [out] = await mine.make([4 * Math.max(4, ...pieces.map(({ words }) => words))]);
			const held = (name: Tables) => store.held.get(name)!.buffer;
			const bound = [
				held('points'),
				held('ways'),
				list!,
				lit!,
				tables!,
				held('odds'),
				held('rays'),
				out!,
			];
			const uniforms = { sky: seats, air, airs: fog?.length ?? 0 };
			const gathered: Gathered[] = [];
			for (const { from, to, words } of pieces) {
				await run(kernels, mine, 'gather', bound, {
					first: from,
					total: to - from,
					// Light and work of eight rays and all normals are about that of one that is cast.
					each: Math.ceil(each / 4),
					uniforms,
					checkpoint,
				});
				const floats = new Float32Array(await mine.read(out!, 4 * words));
				for (let i = from; i < to; i++) {
					let at = items[GATHER_WORDS * i + 2]!;
					const values = Float64Array.from(floats.subarray(at, at + 3 * points[i]!.normals.length));
					at += values.length;
					gathered.push({
						values,
						peak: floats[at]!,
						uncertain: floats[at + 1]!,
						lost: floats[at + 2]!,
						hits: floats[at + 3]!,
						unknown: floats[at + 4]!,
					});
				}
				await checkpoint();
			}
			counts.gatheredPoints += points.length;
			return gathered;
		} finally {
			mine.close();
		}
	}

	/** What two words of a ray say in short, and what is left of light if something tints it. */
	function shortOf(store: Store, a: number, b: number): readonly [number, Vec3 | null] {
		const { odds } = store;
		if (a >= MET.nothing) {
			const left: Vec3 = [
				((a >>> 10) & ALL_LIGHT) / ALL_LIGHT,
				(((a & 0x3ff) << 11) | (b >>> 21)) / ALL_LIGHT,
				(b & ALL_LIGHT) / ALL_LIGHT,
			];
			return [SHORT_NAMES | 1, left.every((share) => share === 1) ? null : left];
		}
		if (a >= RAY.pending || a === RAY.unfinished) return [SHORT_NAMES | 4, null];
		if (a >= RAY.dark) return [SHORT_NAMES | (a & 15), null];
		if (a < RAY.odd) return [a - 1, null];
		const odd = a - RAY.odd;
		const left: Vec3 = [odds.left[3 * odd]!, odds.left[3 * odd + 1]!, odds.left[3 * odd + 2]!];
		return [odds.seat[odd]! ? odds.seat[odd]! - 1 : SHORT_NAMES | 1, left];
	}
	/** Brings the mirror up to a generation by the rays that tell it from the one it is of. */
	async function mirrorChanged(
		kernels: Kernels,
		store: Store,
		mine: Scope,
		own: Generation,
	): Promise<void> {
		const { mirror } = store;
		if (!mirror || mirror.of === own) return;
		const undos: Undo[] = [];
		let at = mirror.of;
		for (const next of wayTo(at, own)) {
			const undo = at.beside.get(next);
			if (undo) undos.push(undo);
			at = next;
		}
		const count = undos.reduce((sum, undo) => sum + undo.count, 0);
		let kept = 0;
		for (const [place, { met }] of mirror.places)
			if (own.places.get(place.key) === place) kept += met.byteLength;
			else {
				mirror.places.delete(place);
				mirror.bytes -= met.byteLength;
			}
		// Not worth it when all that is kept is no more to read.
		if (4 * LOG_WORDS * count >= kept) {
			store.mirror = null;
			return;
		}
		if (count) {
			const [out] = await mine.make([4 * LOG_WORDS * count]);
			let room = 0;
			for (const undo of undos) {
				const bound = [undo.buffer, store.held.get('rays')!.buffer, out!];
				await run(kernels, mine, 'peek', bound, { total: undo.count, uniforms: { room } });
				room += undo.count;
			}
			const rows = new Uint32Array(await mine.read(out!, 4 * LOG_WORDS * count));
			for (let i = 0; i < rows.length; i += LOG_WORDS) {
				const [ray, id, a, b] = rows.subarray(i, i + LOG_WORDS);
				const place = store.byId[id!]!;
				// A record may be of a point that this generation has no more.
				const known = mirror.places.get(place);
				if (!known || ray! < place.first || ray! >= place.first + place.count) continue;
				const [name, left] = shortOf(store, a!, b!);
				known.met[ray! - place.first] = name;
				if (left) known.tints.set(ray! - place.first, left);
				else known.tints.delete(ray! - place.first);
			}
		}
		mirror.of = own;
	}
	/** Reads all rays of points that the mirror lacks. */
	async function mirrorPlaces(
		kernels: Kernels,
		store: Store,
		mine: Scope,
		mirror: Mirror,
		places: readonly Place[],
	): Promise<void> {
		if (!places.length) return;
		const list = new Uint32Array(2 * places.length);
		let words = 0;
		for (const [i, place] of places.entries()) {
			list.set([place.id, words], 2 * i);
			words += Math.ceil(place.count / 2);
		}
		const [asked] = await mine.filled(list);
		const [out, tally] = await mine.make([4 * words, 4]);
		let tinted = new Uint32Array(0);
		const held = (name: Tables) => store.held.get(name)!.buffer;
		for (let most = PENDING_ROOM; ; ) {
			const [found] = await mine.make([16 * most]);
			write(store, tally!, 0, Uint32Array.of(0));
			const bound = [held('points'), asked!, held('rays'), held('odds'), tally!, found!, out!];
			await run(kernels, mine, 'read', bound, {
				total: places.length,
				each: 64,
				uniforms: { room: most },
			});
			const count = new Uint32Array(await mine.read(tally!, 4))[0]!;
			if (count > most) {
				most = count;
				continue;
			}
			if (count) tinted = new Uint32Array(await mine.read(found!, 16 * count));
			break;
		}
		const met = new Uint16Array(await mine.read(out!, 4 * words));
		for (const [i, place] of places.entries()) {
			const from = 2 * list[2 * i + 1]!;
			const own = met.slice(from, from + place.count);
			mirror.places.set(place, { met: own, tints: new Map() });
			mirror.bytes += own.byteLength;
		}
		for (let at = 0; at < tinted.length; at += 4) {
			const [i, k, a, b] = tinted.subarray(at, at + 4);
			const [, left] = shortOf(store, a!, b!);
			if (left) mirror.places.get(places[i!]!)!.tints.set(k!, left);
		}
	}

	async function read(
		store: Store,
		own: Generation,
		keys: readonly string[],
	): Promise<ReadonlyMap<string, ReadRays> | null> {
		const kernels = await opening.get();
		if (!kernels || own.gone || !own.complete) return null;
		if (seatCount(own.seats) > SHORT_NAMES) throw new Refused('patch-count');
		if (keys.some((key) => !own.places.has(key))) return null;
		await turnTo(kernels, store, own);
		own.used = ++clock;
		const mine = scope(store);
		const before = counts.readBytes;
		try {
			await mirrorChanged(kernels, store, mine, own);
			const mirror: Mirror = store.mirror ?? { of: own, places: new Map(), bytes: 0 };
			store.mirror = mirror;
			const places = keys.map((key) => own.places.get(key)!);
			const lacking = [...new Set(places)].filter((place) => !mirror.places.has(place));
			await mirrorPlaces(kernels, store, mine, mirror, lacking);
			settleBytes(store);
			const patchAt = new Int32Array(seatCount(own.seats)).fill(-1);
			for (const [i, seat] of own.seats.of.entries()) patchAt[seat] = i;
			// The mirror may let go of them while others go on.
			const held = places.map((place) => mirror.places.get(place)!);
			const slices = createSliceClock();
			const rays = new Map<string, ReadRays>();
			for (const [i, { key, origin, indices }] of places.entries()) {
				if (slices.shouldYield()) await slices.checkpoint();
				const { met, tints } = held[i]!;
				const target = Int32Array.from(met, (name) =>
					name >= SHORT_NAMES ? -(name & 15) : patchAt[name]!,
				);
				const transmission = new Map([...tints].sort(([a], [b]) => a - b));
				rays.set(key, { origin, indices, target, transmission });
			}
			slices.endUnit();
			return rays;
		} finally {
			counts.rayReadBytes += counts.readBytes - before;
			mine.close();
		}
	}

	async function sky(
		store: Store,
		own: Generation,
		keys: readonly string[],
		field: SkyRadianceMapData,
		fog: Fog,
		checkpoint: () => Promise<void>,
	): Promise<Float32Array | null> {
		const kernels = await opening.get();
		if (!kernels || field.weather || own.gone || !own.complete || store.stride !== OWN_WAYS)
			return null;
		if (keys.some((key) => !own.places.has(key))) return null;
		if (!keys.length) return new Float32Array(0);
		await turnTo(kernels, store, own);
		own.used = ++clock;
		const { frame, width, height, data } = field;
		const texels = new Float32Array(4 * (3 + width * height));
		for (const [k, axis] of [frame.east, frame.up, frame.north].entries()) texels.set(axis, 4 * k);
		for (let k = 0; k < width * height; k++)
			for (let c = 0; c < 3; c++) texels[4 * (3 + k) + c] = data[3 * k + c]!;
		const list = new Uint32Array(keys.length + 4 * AIR_ROWS * (fog?.length ?? 0));
		for (const [i, key] of keys.entries()) list[i] = own.places.get(key)!.id;
		list.set(bitsOf(Float32Array.from(airRows(fog))), keys.length);
		const mine = scope(store);
		try {
			const [points, map] = await mine.filled(list, texels);
			const [light] = await mine.make([16 * keys.length]);
			const held = (name: Tables) => store.held.get(name)!.buffer;
			await run(
				kernels,
				mine,
				'sky',
				[held('points'), held('ways'), points!, held('rays'), held('odds'), map!, light!],
				{
					total: keys.length,
					each: CHUNK_RAYS / 4,
					uniforms: { room: width, sky: height, air: keys.length, airs: fog?.length ?? 0 },
					checkpoint,
				},
			);
			const read = new Float32Array(await mine.read(light!, 16 * keys.length));
			return read.filter((_, k) => k % 4 < 3);
		} finally {
			mine.close();
		}
	}

	const assembling = keepOperatorKernels(faults, async () => (await opening.get())?.device ?? null);
	/** What the kernels of the exchange go by for these rows; `null` where not all rays are there. */
	async function countable(
		store: Store,
		own: Generation,
		{ chunks, only }: Pick<Parameters<ResidentRays['links']>[0], 'chunks' | 'only'>,
		fog: Fog,
	) {
		const kernels = await opening.get();
		const operator = await assembling.get();
		if (!kernels || !operator || own.gone || !own.complete || store.stride !== OWN_WAYS)
			return null;
		if (chunks.some(({ key }) => !own.places.has(key))) return null;
		await turnTo(kernels, store, own);
		own.used = ++clock;
		const list = new Uint32Array(2 * chunks.length + 4 * AIR_ROWS * (fog?.length ?? 0));
		for (const [i, { key, patch }] of chunks.entries())
			list.set([own.places.get(key)!.id, patch], 2 * i);
		list.set(bitsOf(Float32Array.from(airRows(fog))), 2 * chunks.length);
		// A patch that is not among these is nobody's, and a ray that meets it ends the assembly.
		const patchAt = new Uint32Array(seatCount(own.seats)).fill(NOBODY);
		for (const [row, patch] of only.entries()) patchAt[own.seats.of[patch]!] = row;
		const table = (name: Tables) => store.held.get(name)!.buffer;
		const input = () => ({
			list,
			chunks: chunks.length,
			airs: fog?.length ?? 0,
			patchAt,
			held: {
				points: table('points'),
				ways: table('ways'),
				rays: table('rays'),
				odds: table('odds'),
			},
		});
		return { operator, input };
	}
	async function doubts(
		store: Store,
		own: Generation,
		{ covered, shares, most, checkpoint, ...asked }: Parameters<ResidentRays['doubts']>[0],
	): Promise<Float32Array | null> {
		const ready = await countable(store, own, asked, undefined);
		if (!ready) return null;
		const mine = scope(store);
		try {
			const input = { ...ready.input(), covered, shares, most, dimmed: null, grey: true };
			return await doubtLinks(store.device, ready.operator, mine, input, checkpoint);
		} catch (error) {
			// The rays are as sound as before: only this has no room.
			if (error instanceof Refused && LACKS_ROOM.has(error.message)) return null;
			throw error;
		} finally {
			mine.close();
		}
	}
	async function links(
		store: Store,
		own: Generation,
		asked: Parameters<ResidentRays['links']>[0],
	): Promise<Omit<OwnLinks, 'keptRows'> | null> {
		const { group, covered, shares, fog, dimmed, most, checkpoint } = asked;
		const ready = await countable(store, own, asked, fog);
		if (!ready) return null;
		const { operator, input } = ready;
		// Those of the group that this belongs to go last.
		for (const old of [...groups.keys()]) {
			if (groups.size < HELD_GROUPS || old === group) break;
			disband(old);
		}
		for (;;) {
			const mine = scope(store);
			const keep = scope(store, 'reproducible-cache');
			try {
				const made = await assembleLinks(
					store.device,
					operator,
					mine,
					keep,
					() => scope(store),
					{
						...input(),
						covered,
						shares,
						dimmed: dimmed ?? null,
						most,
					},
					checkpoint,
				);
				if (!made) {
					keep.close();
					return null;
				}
				const { links: buffers, ...rest } = made;
				return { ...rest, held: hold(store, operator, buffers, keep, group) };
			} catch (error) {
				keep.close();
				// The rays are as sound as before: only this has no room.
				if (!(error instanceof Refused && LACKS_ROOM.has(error.message))) throw error;
				const others = [...groups.keys()].filter((one) => one !== group);
				if (!others.length) return null;
				others.forEach(disband);
			} finally {
				mine.close();
			}
		}
	}

	/** Lets a group go, with all links that belong to no other. */
	function disband(group: object) {
		const own = groups.get(group);
		groups.delete(group);
		for (const links of own ?? [])
			if (links !== using && ![...groups.values()].some((all) => all.has(links))) links.close();
	}

	/** Keeps links on the device, for as long as others leave them room. */
	function hold(
		{ device, fault }: Store,
		kernels: OperatorKernels,
		buffers: LinkBuffers,
		keep: Scope,
		first: object,
	): HeldLinks {
		const { patches, count, rows, pairs, gives, room } = buffers;
		let memory: SolveMemory | null = null;
		let bytes = rows.size + pairs.size + gives.size + room.size;
		const id = `${OWNER}:${++serial}`;
		const own = {
			device,
			close() {
				if (!held.delete(own)) return Promise.resolve();
				capacity?.unregisterCache(id);
				for (const [group, all] of groups) if (all.delete(own) && !all.size) groups.delete(group);
				return keep.close();
			},
			bytes: () => bytes,
		};
		const join = (group: object) => {
			if (!held.has(own)) return;
			const all = groups.get(group) ?? new Set();
			groups.delete(group);
			groups.set(group, all.add(own));
			while (groups.size > HELD_GROUPS) disband(groups.keys().next().value!);
			capacity?.touchCache(id);
		};
		held.add(own);
		capacity?.registerCache({
			id,
			owner: OWNER,
			bytes: { gpu: bytes, cpu: 0 },
			recomputeCostMs: LINKS_MS,
			isPinned: () => using === own,
			evict: own.close,
		});
		join(first);
		const there = () => held.has(own) && !fault();
		const use = <T>(work: (mine: Scope) => Promise<T | null>) =>
			alone(
				() => null,
				async () => {
					if (!there()) return null;
					using = own;
					const mine = scope({ device, fault });
					try {
						return await work(mine);
					} catch (error) {
						if (fault()) own.close();
						throw error;
					} finally {
						using = null;
						mine.close();
					}
				},
			);
		return {
			there,
			join,
			rows: () =>
				use(async (mine) => {
					const [ends, area, off] = await Promise.all([
						mine.read(pairs, 8 * Math.max(1, count)),
						mine.read(gives, 16 * Math.max(1, count)),
						mine.read(room, 16 * patches),
					]);
					return {
						ends: new Uint32Array(ends).subarray(0, 2 * count),
						gives: new Float32Array(area).subarray(0, 4 * count),
						off: new Float32Array(off).subarray(0, 4 * patches),
					};
				}),
			solve: (asked) =>
				use(async (mine) => {
					if (!memory) {
						const sizes = [16 * SOLVE_VECTORS * patches, 32];
						const [v, stats] = await keep.make(sizes);
						memory = { v: v!, stats: stats!, weighed: null };
						bytes += v!.size + stats!.size;
						capacity?.resizeCache(id, { gpu: bytes, cpu: 0 });
					}
					return solveLinks(device, kernels, mine, buffers, memory, {
						...asked,
						checkpoint: stopping(asked.checkpoint),
					});
				}),
		};
	}

	// ——— One at a time ———

	/** What a checkpoint threw is the caller's; anything else ends the store. */
	class Stopped extends Error {
		constructor(readonly why: unknown) {
			super('stopped');
		}
	}
	const stopping = (checkpoint: () => Promise<void>) => async () => {
		try {
			await checkpoint();
		} catch (why) {
			throw new Stopped(why);
		}
	};
	let turn: Promise<unknown> = Promise.resolve();
	function alone<T>(store: () => Store | null, work: () => Promise<T | null>): Promise<T | null> {
		const mine = turn.then(async () => {
			busy++;
			try {
				counts.refused = null;
				return await work();
			} catch (error) {
				if (error instanceof Stopped) {
					const fault = store()?.fault();
					if (fault) void drop(store()!, fault);
					throw error.why;
				}
				counts.refused = error instanceof Refused ? error.message : String(error).slice(0, 200);
				const own = store();
				if (own) void drop(own, counts.refused);
				return null;
			} finally {
				busy--;
			}
		});
		turn = mine.catch(() => {});
		return mine;
	}
	function guarded<T>(store: Store, work: () => Promise<T | null>): Promise<T | null> {
		return alone(
			() => store,
			async () => (store.dropped || store.fault() ? null : work()),
		);
	}

	return {
		/** Compiles the kernels ahead of the first display. */
		warm: () => void opening.get(),
		status: (): ResidentDisplayStatus => {
			const all = [...stores.values()];
			return {
				...counts,
				stores: all.length,
				generations: all.reduce((sum, { generations }) => sum + generations.size, 0),
				bytes:
					all.reduce((sum, store) => sum + bytesOf(store).gpu, 0) +
					[...held].reduce((sum, links) => sum + links.bytes(), 0),
			};
		},
		/** For the updates of one scene. */
		of: (scene: OpticalScene): ResidentDisplay => ({
			follow(asked) {
				let used: Store | null = null;
				return alone(
					() => used,
					async () => {
						const kernels = await opening.get();
						if (!kernels) throw new Refused('no-gpu');
						const checkpoint = stopping(asked.checkpoint);
						await checkpoint();
						const tables = await options.tables(scene, asked.set.occurrences);
						if (typeof tables === 'string') throw new Refused(tables);
						await checkpoint();
						let store = stores.get(asked.stride) ?? null;
						if (store) {
							const { odds, fault, device } = store;
							// Answers of the host that no ray gives any more are only found by casting anew.
							const full = odds.seat.length > Math.max(FEWEST_ODDS, store.rays / 4);
							if (fault() || full || device !== kernels.device) {
								void drop(store, fault() ?? (full ? 'too-many-odds' : 'other-device'));
								store = null;
							}
						}
						const more = !!store;
						used = store ??= openStore(kernels.device, asked.stride);
						const now = { ...asked, checkpoint };
						try {
							return await follow(kernels, store, scene, tables, now);
						} catch (error) {
							const short = error instanceof Refused && LACKS_ROOM.has(error.message);
							if (!short || !more || asked.grow) throw error;
							// What was there makes way: casting all anew here is far cheaper than on the host.
							await drop(store, error.message);
							used = store = openStore(kernels.device, asked.stride);
							return follow(kernels, store, scene, tables, { ...now, previous: null });
						}
					},
				);
			},
		}),
	};
}

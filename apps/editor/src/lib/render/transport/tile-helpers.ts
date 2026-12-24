/**
 * G4 Stage 6b WS8 · the workers that help the optical scene worker: they gather light on receivers
 * while it traces photons, and trace view tiles with it.
 *
 * Each needs its own copy of the world, since workers here share no memory. A copy is charged to
 * the optical capacity before it is made and is the first thing to go when anything else needs the
 * room; without room there are fewer helpers, or none, and the work only takes longer.
 */
import type { DiffuseClosure } from '../diffuse/engine-types';
import type { SolvedCaustic } from '../g4/caustic-closure';
import type { GatherBlock, GatherSetup } from '../g4/gather-block';
import type { GatherHelper } from '../g4/gathered-light';
import type { CausticTraceRuntime } from '../g4/publication';
import { traceShareParts } from '../g4/trace-share';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { OpticalScene } from '../optics/scene';
import { yieldCooperative } from '../optics/yield';
import type { TileBlock } from './tile-block';
import type { TileHelper } from './tile-schedule';
import type { SharedTile, TileMessage, TileReply } from './tile-worker';

export type TileWorkerLike = {
	postMessage(message: TileMessage): void;
	terminate(): void;
	onmessage: ((event: { data: TileReply }) => void) | null;
	onerror: ((event: unknown) => void) | null;
};

/** The other fast cores of the floor machine, less one for the page and one for this worker. */
const HELPERS = 2;
/** Blocks sent ahead to each, so that it never waits for the next. */
const AHEAD = 2;
const GATHER_AHEAD = 4;
/** Helpers with nothing to do go away after this long. */
const IDLE_MS = 15_000;
/** What a copy grows by in use: guide places of both lights, and the tables of the shading. */
const WORKING_BYTES = 24 * 2 ** 20;
const OWNER = 'tile-helper';

/** What a tile's paths read. Two tiles with the same objects read the same world. */
export type TileWorld = {
	readonly scene: OpticalScene;
	readonly closure: DiffuseClosure | null;
	readonly caustic: CausticTraceRuntime | null;
	readonly solved: SolvedCaustic | null;
};

/** About the bytes of a message once it is copied. */
function plainBytes(value: unknown): number {
	if (typeof value === 'string') return 24 + value.length;
	if (typeof value !== 'object' || value === null) return 8;
	if (ArrayBuffer.isView(value)) return 64 + value.byteLength;
	let bytes = 32;
	if (value instanceof Map) for (const [k, v] of value) bytes += 16 + plainBytes(k) + plainBytes(v);
	else if (Array.isArray(value)) for (const v of value) bytes += plainBytes(v);
	else for (const v of Object.values(value)) bytes += plainBytes(v);
	return bytes;
}

type Helper = {
	readonly worker: TileWorkerLike;
	readonly leases: CapacityLease[];
	readonly cacheId: string;
	/** Most bytes sent of each kind of message, and all of them with what it needs to work. */
	readonly sizes: Map<string, number>;
	bytes: number;
	/** What it was sent. */
	epoch: object | null;
	closure: object | null;
	caustic: object | null;
	solved: object | null;
	/** The tile or the gathering it is set up for. */
	task: number;
	readonly waiting: Map<number, (block: never) => void>;
	gone: boolean;
};

export type TileHelpers = ReturnType<typeof createTileHelpers>;

export function createTileHelpers(options: {
	readonly spawn: () => TileWorkerLike;
	readonly capacity?: OpticalCapacity;
	readonly count?: number;
}) {
	const { spawn, capacity } = options;
	const count = options.count ?? HELPERS;
	let helpers: Helper[] = [];
	let serial = 0;
	let running = 0;
	let onReady: (() => void) | null = null;
	let idle: ReturnType<typeof setTimeout> | null = null;
	/** A worker that could not start will not start later either. */
	let broken = false;

	function drop(helper: Helper): void {
		if (helper.gone) return;
		helper.gone = true;
		helpers = helpers.filter((other) => other !== helper);
		helper.worker.terminate();
		capacity?.unregisterCache(helper.cacheId);
		for (const lease of helper.leases) if (!lease.released()) lease.release();
		for (const give of helper.waiting.values()) give(null as never);
		helper.waiting.clear();
	}

	function open(bytes: number): Helper | null {
		const cost = { gpu: 0, cpu: bytes };
		const lease = capacity?.reserve(OWNER, cost, 'reproducible-cache') ?? null;
		if (capacity && !lease) return null;
		let worker: TileWorkerLike;
		try {
			worker = spawn();
		} catch {
			broken = true;
			lease?.release();
			return null;
		}
		const helper: Helper = {
			worker,
			leases: lease ? [lease] : [],
			cacheId: `${OWNER}:${++serial}`,
			sizes: new Map(),
			bytes,
			epoch: null,
			closure: null,
			caustic: null,
			solved: null,
			task: 0,
			waiting: new Map(),
			gone: false,
		};
		worker.onerror = () => {
			broken = true;
			drop(helper);
		};
		worker.onmessage = ({ data }) => {
			if (data.kind === 'failed') drop(helper);
			else if (data.kind === 'ready') {
				helper.task = data.id;
				if (data.id === running) onReady?.();
			} else {
				const give = helper.waiting.get(data.id);
				helper.waiting.delete(data.id);
				give?.(data.block as never);
			}
		};
		register(helper);
		helpers.push(helper);
		return helper;
	}

	function register(helper: Helper): void {
		capacity?.registerCache({
			id: helper.cacheId,
			owner: OWNER,
			bytes: { gpu: 0, cpu: helper.bytes },
			recomputeCostMs: 0,
			yields: true,
			evict: () => drop(helper),
		});
	}

	/** Charge a message before it is sent; without room the helper goes. */
	function charge(helper: Helper, kind: string, bytes: number): void {
		const known = helper.sizes.get(kind) ?? 0;
		if (bytes <= known) return;
		helper.sizes.set(kind, bytes);
		const need = [...helper.sizes.values()].reduce((sum, n) => sum + n, WORKING_BYTES);
		const more = need - helper.bytes;
		if (more <= 0) return;
		const lease = capacity?.reserve(OWNER, { gpu: 0, cpu: more }, 'reproducible-cache') ?? null;
		if (helper.gone) lease?.release();
		else if (capacity && !lease) drop(helper);
		else {
			if (lease) helper.leases.push(lease);
			helper.bytes = need;
			register(helper);
		}
	}

	function* messages(world: TileWorld, has: Helper | null): Generator<TileMessage, void, void> {
		const { scene, closure, caustic, solved } = world;
		const epoch = scene.epoch();
		const fresh = has?.epoch !== epoch;
		if (fresh) yield { kind: 'scene', update: scene.whole()! };
		const newClosure = closure !== null && (fresh || has?.closure !== closure.solution);
		if (newClosure) for (const part of closure.parts!()) yield { kind: 'closure', part };
		const newCaustic = caustic !== null && (fresh || has?.caustic !== caustic);
		if (newCaustic)
			for (const part of traceShareParts(caustic.trace)) yield { kind: 'caustic', part };
		if (solved && (newClosure || newCaustic || has?.solved !== solved))
			yield { kind: 'solved', exitance: solved.exitance, powers: solved.powers };
	}

	async function prepare(id: number, world: TileWorld, last: TileMessage): Promise<void> {
		if (broken || (world.closure && !world.closure.parts)) return;
		if (helpers.length < count) {
			let bytes = WORKING_BYTES;
			for (const message of [...messages(world, null), last]) {
				bytes += plainBytes(message);
				await yieldCooperative();
				if (running !== id) return;
			}
			while (helpers.length < count && open(bytes));
		}
		for (const helper of [...helpers]) {
			const sent = new Map<string, number>();
			for (const message of messages(world, helper)) {
				const bytes = (sent.get(message.kind) ?? 0) + plainBytes(message);
				sent.set(message.kind, bytes);
				charge(helper, message.kind, bytes);
				if (helper.gone) break;
				helper.worker.postMessage(message);
				await yieldCooperative();
				// A helper that got only some of the parts is of no use to anyone.
				if (running !== id) return drop(helper);
				if (helper.gone) break;
			}
			if (helper.gone) continue;
			helper.epoch = world.scene.epoch();
			helper.closure = world.closure?.solution ?? null;
			helper.caustic = world.caustic;
			helper.solved = world.solved;
			charge(helper, last.kind, plainBytes(last));
			if (!helper.gone) helper.worker.postMessage(last);
		}
	}

	/** Get helpers ready for a task, in the background. They join in as they become ready. */
	function start(world: TileWorld, last: (id: number) => TileMessage, ready?: () => void) {
		const id = ++serial;
		running = id;
		onReady = ready ?? null;
		if (idle !== null) clearTimeout(idle);
		idle = null;
		void prepare(id, world, last(id)).catch(() => {
			broken = true;
			for (const helper of [...helpers]) drop(helper);
		});
		return {
			ready: () => helpers.filter((helper) => helper.task === id),
			end() {
				if (running !== id) return;
				running = 0;
				onReady = null;
				idle = setTimeout(release, IDLE_MS);
			},
		};
	}

	/** Post one block of work; `null` when the helper goes before it is done. */
	const ask = <T>(helper: Helper, message: (id: number) => TileMessage): Promise<T | null> =>
		new Promise((resolve) => {
			if (helper.gone) return resolve(null);
			const id = ++serial;
			helper.waiting.set(id, resolve);
			helper.worker.postMessage(message(id));
		});

	return {
		/** Trace a tile. */
		begin(world: TileWorld, tile: SharedTile) {
			const task = start(world, (id) => ({ kind: 'tile', id, tile }));
			return {
				ready: (): readonly TileHelper[] =>
					task.ready().map((helper) => ({
						get room() {
							return helper.gone ? 0 : AHEAD - helper.waiting.size;
						},
						trace: (pixels, from, to) =>
							ask<TileBlock>(helper, (id) => ({ kind: 'block', id, pixels, from, to })),
					})),
				end: task.end,
			};
		},
		/** Gather light on receivers; `onReady` is told of each helper that can start. */
		beginGather(scene: OpticalScene, setup: GatherSetup, onReady: () => void) {
			const world = { scene, closure: null, caustic: null, solved: null };
			const task = start(world, (id) => ({ kind: 'gather', id, setup }), onReady);
			return {
				ready: (): readonly GatherHelper[] =>
					task.ready().map((helper) => ({
						get room() {
							return helper.gone ? 0 : GATHER_AHEAD - helper.waiting.size;
						},
						gather: (request) =>
							ask<GatherBlock>(helper, (id) => ({ kind: 'gather-block', id, request })),
					})),
				end: task.end,
			};
		},
		release,
		count: () => helpers.length,
	};

	/** Let go of all helpers and what they hold. */
	function release(): void {
		running = 0;
		onReady = null;
		if (idle !== null) clearTimeout(idle);
		idle = null;
		for (const helper of [...helpers]) drop(helper);
	}
}

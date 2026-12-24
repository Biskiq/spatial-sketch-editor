/**
 * G4 Stage 6b WS8 · the workers that help trace view tiles.
 *
 * Each needs its own copy of the world, since workers here share no memory. A copy is charged to
 * the optical capacity before it is made and is the first thing to go when anything else needs the
 * room; without room there are fewer helpers, or none, and tiles only take longer.
 */
import type { DiffuseClosure } from '../diffuse/engine-types';
import type { SolvedCaustic } from '../g4/caustic-closure';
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
	readonly lease: CapacityLease | null;
	readonly cacheId: string;
	/** What it was sent. */
	epoch: object | null;
	closure: object | null;
	caustic: object | null;
	solved: object | null;
	/** The tile it is set up for. */
	tile: number;
	readonly waiting: Map<number, (block: TileBlock | null) => void>;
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
	let idle: ReturnType<typeof setTimeout> | null = null;
	/** A worker that could not start will not start later either. */
	let broken = false;

	function drop(helper: Helper): void {
		if (helper.gone) return;
		helper.gone = true;
		helpers = helpers.filter((other) => other !== helper);
		helper.worker.terminate();
		capacity?.unregisterCache(helper.cacheId);
		if (helper.lease && !helper.lease.released()) helper.lease.release();
		for (const give of helper.waiting.values()) give(null);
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
			lease,
			cacheId: `${OWNER}:${++serial}`,
			epoch: null,
			closure: null,
			caustic: null,
			solved: null,
			tile: 0,
			waiting: new Map(),
			gone: false,
		};
		worker.onerror = () => {
			broken = true;
			drop(helper);
		};
		worker.onmessage = ({ data }) => {
			if (data.kind === 'failed') drop(helper);
			else if (data.kind === 'ready') helper.tile = data.id;
			else {
				const give = helper.waiting.get(data.id);
				helper.waiting.delete(data.id);
				give?.(data.block);
			}
		};
		capacity?.registerCache({
			id: helper.cacheId,
			owner: OWNER,
			bytes: cost,
			recomputeCostMs: 0,
			yields: true,
			evict: () => drop(helper),
		});
		helpers.push(helper);
		return helper;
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

	async function prepare(id: number, world: TileWorld, tile: SharedTile): Promise<void> {
		if (broken || (world.closure && !world.closure.parts)) return;
		if (helpers.length < count) {
			let bytes = WORKING_BYTES;
			for (const message of messages(world, null)) {
				bytes += plainBytes(message);
				await yieldCooperative();
				if (running !== id) return;
			}
			while (helpers.length < count && open(bytes));
		}
		for (const helper of [...helpers]) {
			for (const message of messages(world, helper)) {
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
			helper.worker.postMessage({ kind: 'tile', id, tile });
		}
	}

	return {
		/** Get helpers ready for a tile, in the background. They join in as they become ready. */
		begin(world: TileWorld, tile: SharedTile) {
			const id = ++serial;
			running = id;
			if (idle !== null) clearTimeout(idle);
			idle = null;
			void prepare(id, world, tile).catch(() => {
				broken = true;
				for (const helper of [...helpers]) drop(helper);
			});
			return {
				ready: (): readonly TileHelper[] =>
					helpers
						.filter((helper) => helper.tile === id)
						.map((helper) => ({
							get room() {
								return helper.gone ? 0 : AHEAD - helper.waiting.size;
							},
							trace: (pixels, from, to) =>
								new Promise((resolve) => {
									if (helper.gone) return resolve(null);
									const block = ++serial;
									helper.waiting.set(block, resolve);
									helper.worker.postMessage({ kind: 'block', id: block, pixels, from, to });
								}),
						})),
				end() {
					if (running !== id) return;
					running = 0;
					idle = setTimeout(release, IDLE_MS);
				},
			};
		},
		release,
		count: () => helpers.length,
	};

	/** Let go of all helpers and what they hold. */
	function release(): void {
		running = 0;
		if (idle !== null) clearTimeout(idle);
		idle = null;
		for (const helper of [...helpers]) drop(helper);
	}
}

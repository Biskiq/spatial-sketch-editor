/**
 * G4 Stage 6b WS8 · the workers that help the optical scene worker: they gather light on receivers,
 * trace photons ahead of it, and trace view tiles with it.
 *
 * Each needs its own copy of the world, since workers here share no memory. A copy is charged to
 * the optical capacity before it is made and is the first thing to go when anything else needs the
 * room; without room there are fewer helpers, or none, and the work only takes longer.
 */
import type { RowBlock } from '../diffuse/row-blocks';
import type { ShadowBlock } from '../diffuse/shadow-blocks';
import type { DiffuseClosure } from '../diffuse/engine-types';
import type { PointBlock, PointHelp, PointOccurrences } from '../diffuse/point-blocks';
import type { PatchHelper, PatchPaths, PatchReadings, SolvedCaustic } from '../g4/caustic-closure';
import type { CausticBudget } from '../g4/caustic-producer';
import type { ForwardBlock, ForwardHelper } from '../g4/forward-blocks';
import type { GatherBlock, GatherRequest } from '../g4/gather-block';
import type { CausticTraceRuntime } from '../g4/publication';
import { KEPT_OPERATORS } from '../g4/shared-lanes';
import type { OrderedRootRange } from '../g4/measure-types';
import type { PlanarHelp } from '../g4/planar-ahead';
import type { PlanarBlock } from '../g4/planar-integrator';
import type { PhotonHelp, SolveHelp } from '../g4/solve-help';
import { traceShareParts } from '../g4/trace-share';
import type {
	AllocateCausticProductionPlanResult,
	CausticDesignSetup,
} from '../g4/ws6-caustic-continuation';
import type { Ws6PartitionRefinement } from '../g4/ws6-allocation';
import type {
	Ws6LaneExtensiveInput,
	Ws6LaneReconstructionResult,
	Ws6LaneShape,
} from '../g4/ws6-reconstruction';
import { PLANNING_AHEAD_BYTES } from '../g4/solve-help';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { OpticalScene } from '../optics/scene';
import { yieldCooperative } from '../optics/yield';
import type { OwnershipBlock } from './ownership';
import type { TileBlock } from './tile-block';
import type { TileHelper } from './tile-schedule';
import type { SharedTile, SharedView, TileMessage, TileReply, TileSkill } from './tile-worker';

export type TileWorkerLike = {
	postMessage(message: TileMessage): void;
	/** A promise tells when the GPU is done with its work. */
	terminate(): void | Promise<void>;
	onmessage: ((event: { data: TileReply }) => void) | null;
	onerror: ((event: unknown) => void) | null;
};

/** The other fast cores of the floor machine, less one for the page and one for this worker. */
const HELPERS = 2;
/** Blocks sent ahead to each, so that it never waits for the next. */
const AHEAD = 2;
const SOLVE_AHEAD = 4;
/** Helpers with nothing to do go away after this long. */
const IDLE_MS = 15_000;
/** What a copy grows by in use: guide places of both lights, and the tables of the shading. */
const WORKING_BYTES = 24 * 2 ** 20;
const OWNER = 'tile-helper';
/** What a helper may hold on the GPU while it plans: the World and the paths under way. */
const PLANNING_GPU_BYTES = PLANNING_AHEAD_BYTES / 2;
/**
 * Its receivers and the light of its pilots, about twice what one to four galleries took. It follows from
 * the World alone: a plan must not depend on what else happened to hold memory.
 */
const planningBytes = (scene: OpticalScene) => (128 + 1.5 * scene.occurrences.size) * 2 ** 20;
/**
 * What helpers may hold together of the 4 GB of JavaScript objects that a page shares with its workers,
 * on any machine. At work each comes to about as much as a plan, so a very large World has only one.
 */
const HELPER_OBJECT_BYTES = 800 * 2 ** 20;

/** What a tile's paths read. Two tiles with the same objects read the same world. */
export type TileWorld = {
	readonly scene: OpticalScene;
	readonly closure: DiffuseClosure | null;
	readonly caustic: CausticTraceRuntime | null;
	readonly solved: SolvedCaustic | null;
	/** D1's patches while it still solves their light. */
	readonly patches?: PointOccurrences;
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
	/** The task it is set up for, and what it can do for it. */
	task: number;
	readonly skills: Set<TileSkill>;
	/** The task it was last sent the patches for, and the one it casts display rays for besides. */
	pointsAsked: number;
	points: number;
	/** The task that it has the receivers of planar light for. */
	planar: number;
	/** Operators it still has, the newest last. */
	operators: readonly Ws6LaneShape[];
	/** The solve that has it, or 0. */
	held: number;
	/** Whether a world is on its way to it. */
	sending: boolean;
	readonly waiting: Map<number, (block: never) => void>;
	/** Hears of the cells of the plan it is at. */
	onPartition?: (partition: Ws6PartitionRefinement) => void;
	gone: boolean;
	/** Set when it went before the GPU was done with its work. */
	freed?: Promise<void>;
};

/** Settles rows of a view and traces from patches. */
export type ViewHelper = PatchHelper & {
	own(from: number, to: number): Promise<OwnershipBlock | null>;
};

export type TileHelpers = ReturnType<typeof createTileHelpers>;

/** Whoever will trace every block, but does not stand yet. */
const EXPECTED: ForwardHelper = { alone: true, room: 0, trace: () => Promise.resolve(null) };

export function createTileHelpers(options: {
	readonly spawn: () => TileWorkerLike;
	readonly capacity?: OpticalCapacity;
	/** Traces paths as well, ahead of the workers. */
	readonly photons?: PhotonHelp;
	readonly count?: number;
}) {
	const { spawn, capacity } = options;
	const count = options.count ?? HELPERS;
	/** Helpers that a World has room for, at least one. */
	const crewOf = (scene: OpticalScene) =>
		Math.max(1, Math.min(count, Math.floor(HELPER_OBJECT_BYTES / planningBytes(scene))));
	let helpers: Helper[] = [];
	let serial = 0;
	/** Every task that has not ended, and whom to tell when a helper can take more for it. */
	const running = new Map<number, (() => void) | undefined>();
	const runs = (id: number) => running.has(id);
	let idle: ReturnType<typeof setTimeout> | null = null;
	/** A worker that could not start will not start later either. */
	let broken = false;

	function drop(helper: Helper): void {
		if (helper.gone) return;
		helper.gone = true;
		helpers = helpers.filter((other) => other !== helper);
		helper.freed = helper.worker.terminate() ?? undefined;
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
			skills: new Set(),
			pointsAsked: 0,
			points: 0,
			planar: 0,
			operators: [],
			held: 0,
			sending: false,
			waiting: new Map(),
			gone: false,
		};
		worker.onerror = () => {
			broken = true;
			drop(helper);
		};
		worker.onmessage = ({ data }) => {
			if (data.kind === 'failed') drop(helper);
			else if (data.kind === 'ready' && data.skill === 'points') {
				if (helper.pointsAsked === data.id) helper.points = data.id;
			} else if (data.kind === 'ready') {
				if (helper.task !== data.id) helper.skills.clear();
				helper.task = data.id;
				helper.skills.add(data.skill);
				running.get(data.id)?.();
			} else if (data.kind === 'partition') {
				if (helper.waiting.has(data.id)) helper.onPartition?.(data.partition);
			} else {
				const give = helper.waiting.get(data.id);
				helper.waiting.delete(data.id);
				give?.(data.block as never);
				running.get(helper.task)?.();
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
		if (world.patches)
			for (const [path, entry] of world.patches)
				yield {
					kind: 'patches',
					path,
					entry: { ...entry, local: { ...entry.local, solid: null } },
				};
		const newClosure = closure !== null && (fresh || has?.closure !== closure.solution);
		if (newClosure) for (const part of closure.parts!()) yield { kind: 'closure', part };
		const newCaustic = caustic !== null && (fresh || has?.caustic !== caustic);
		if (newCaustic)
			for (const part of traceShareParts(caustic.trace)) yield { kind: 'caustic', part };
		if (solved && (newClosure || newCaustic || has?.solved !== solved))
			yield { kind: 'solved', exitance: solved.exitance, powers: solved.powers };
	}

	async function prepare(
		kind: 'tile' | 'solve' | 'points' | 'planar',
		id: number,
		most: number,
		world: TileWorld,
		last: TileMessage | null,
	): Promise<void> {
		if (broken || (world.closure && !world.closure.parts)) return;
		// Display rays need no more than the scene, so who works on a solve of it can cast them too.
		const usable = (helper: Helper) =>
			helper.held === (kind === 'solve' ? id : 0) ||
			((kind === 'points' || kind === 'planar') && helper.epoch === world.scene.epoch());
		const mine = () => helpers.filter(usable);
		const wanted = () => mine().length < most && helpers.length < crewOf(world.scene);
		if (wanted()) {
			let bytes = WORKING_BYTES;
			for (const message of [...messages(world, null), ...(last ? [last] : [])]) {
				bytes += plainBytes(message);
				await yieldCooperative();
				if (!runs(id)) return;
			}
			while (wanted()) {
				const helper = open(bytes);
				if (!helper) break;
				if (kind === 'solve') helper.held = id;
			}
		}
		for (const helper of mine()) {
			// A solve may have taken it meanwhile.
			if (helper.gone || !usable(helper)) continue;
			helper.sending = true;
			const sent = new Map<string, number>();
			for (const message of messages(world, helper)) {
				const bytes = (sent.get(message.kind) ?? 0) + plainBytes(message);
				sent.set(message.kind, bytes);
				charge(helper, message.kind, bytes);
				if (helper.gone) break;
				// Rays of an earlier task would now meet another scene.
				if (message.kind === 'scene' || message.kind === 'patches')
					helper.points = helper.pointsAsked = 0;
				if (message.kind === 'scene') helper.planar = 0;
				helper.worker.postMessage(message);
				await yieldCooperative();
				// A helper that got only some of the parts is of no use to anyone.
				if (!runs(id) && ((kind !== 'points' && kind !== 'planar') || helper.held === 0))
					return drop(helper);
				if (helper.gone) break;
			}
			helper.sending = false;
			if (helper.gone) continue;
			helper.epoch = world.scene.epoch();
			helper.closure = world.closure?.solution ?? null;
			helper.caustic = world.caustic;
			helper.solved = world.solved;
			if (!last) continue;
			charge(helper, last.kind, plainBytes(last));
			if (helper.gone) continue;
			if (last.kind === 'points') helper.pointsAsked = id;
			if (last.kind === 'planar-setup') helper.planar = id;
			helper.worker.postMessage(
				last.kind === 'points' ? { ...last, beside: helper.held !== 0 } : last,
			);
		}
	}

	/**
	 * Get helpers ready for a task, in the background. They join in as they become ready. A solve
	 * holds its helpers until it ends, so other tasks make do with the rest.
	 */
	function start(
		kind: 'tile' | 'solve' | 'points' | 'planar',
		most: number,
		world: TileWorld,
		last: ((id: number) => TileMessage) | null,
		room?: () => void,
	) {
		const id = ++serial;
		running.set(id, room);
		if (idle !== null) clearTimeout(idle);
		idle = null;
		// The World may have grown.
		for (const helper of helpers.filter(({ held }) => held === 0).reverse())
			if (helpers.length > crewOf(world.scene)) drop(helper);
		if (kind === 'solve')
			for (const helper of helpers.filter(({ held }) => held === 0).slice(0, most)) {
				// What a tile was sending it is not whole, so it is of no use to anyone.
				if (helper.sending) drop(helper);
				else helper.held = id;
			}
		const prepared = prepare(kind, id, most, world, last && last(id)).catch(() => {
			broken = true;
			for (const helper of [...helpers]) drop(helper);
		});
		return {
			id,
			ready: (skill: TileSkill) =>
				helpers.filter((helper) => helper.task === id && helper.skills.has(skill)),
			held: () => helpers.filter((helper) => helper.held === id),
			/** Those that can cast display rays for it. */
			casting: () => helpers.filter((helper) => helper.points === id),
			/** Settles once every helper there is has been sent the world. */
			prepared,
			end() {
				for (const helper of helpers) if (helper.held === id) helper.held = 0;
				if (!runs(id)) return;
				running.delete(id);
				if (running.size === 0) idle = setTimeout(release, IDLE_MS);
			},
		};
	}

	const keys = new WeakMap<Ws6LaneShape, number>();
	function keyOf(shape: Ws6LaneShape): number {
		const key = keys.get(shape) ?? ++serial;
		keys.set(shape, key);
		return key;
	}

	/** Post one block of work; `null` when the helper goes before it is done. */
	const ask = <T>(helper: Helper, message: (id: number) => TileMessage): Promise<T | null> =>
		new Promise((resolve) => {
			if (helper.gone) return resolve(null);
			const id = ++serial;
			helper.waiting.set(id, resolve);
			helper.worker.postMessage(message(id));
		});

	/** Sets memory aside for a plan and gets a helper ready for it; `null` without room. */
	function openPlanner(scene: OpticalScene) {
		// Without the GPU's part it plans alone.
		const cpu = planningBytes(scene);
		const room = options.photons ? [PLANNING_AHEAD_BYTES, PLANNING_GPU_BYTES, 0] : [0];
		let lease: CapacityLease | null = null;
		let gpuBytes = room[0]!;
		if (capacity) {
			for (gpuBytes of room)
				if ((lease = capacity.reserve(OWNER, { gpu: gpuBytes, cpu }, 'job-scratch'))) break;
			if (!lease) return null;
		}
		const world = { scene, closure: null, caustic: null, solved: null };
		return { task: start('solve', 1, world, null), lease, cpu, gpuBytes };
	}

	/** Gives back what was set aside for a plan: the GPU's part only when the GPU is done with it. */
	function giveBack(lease: CapacityLease | null, helpers: readonly Helper[]): void {
		const freed = helpers.flatMap(({ freed }) => freed ?? []);
		if (!lease) return;
		if (!freed.length) {
			lease.release();
			return;
		}
		lease.commit({ gpu: lease.bytes().gpu, cpu: 0 });
		void Promise.allSettled(freed).then(() => lease.release());
	}

	/** A planner that builds its receivers while the light it is to plan for is on the way. */
	let waiting: {
		/** The planner, for a design of this scene; it is given up when that is another one. */
		take(scene: OpticalScene): ReturnType<typeof openPlanner>;
		end(): void;
	} | null = null;

	return {
		/** Expect a design of this scene under this budget. */
		expectDesign(scene: OpticalScene, budget: CausticBudget): void {
			waiting?.end();
			const opened = openPlanner(scene);
			if (!opened) return;
			const { task, lease } = opened;
			const epoch = scene.epoch();
			let sent = false;
			const leave = () => {
				clearTimeout(limit);
				waiting = null;
			};
			const mine = {
				take(wanted: OpticalScene) {
					const gone = sent && task.held().length === 0;
					if (gone || wanted !== scene || scene.epoch() !== epoch) mine.end();
					else leave();
					return waiting === null && runs(task.id) ? opened : null;
				},
				end() {
					leave();
					// What it builds is for this World only, and only a stop gives its memory back.
					const held = task.held();
					for (const helper of held) drop(helper);
					giveBack(lease, held);
					task.end();
				},
			};
			waiting = mine;
			const limit = setTimeout(mine.end, IDLE_MS);
			void task.prepared.then(() => {
				sent = true;
				for (const helper of task.held())
					if (runs(task.id)) helper.worker.postMessage({ kind: 'receivers', budget });
			});
		},
		/** Trace a view: first what its tile needs to know, then the tile. */
		beginView(world: TileWorld, view: SharedView) {
			let task = start('tile', count, world, (id) => ({ kind: 'view', id, view }));
			let ended = false;
			/** Helpers that know where the paths of the patches aim. */
			const aimed = new Set<Helper>();
			return {
				viewers: (): readonly ViewHelper[] =>
					task.ready('view').map((helper) => ({
						get room() {
							return helper.gone ? 0 : AHEAD - helper.waiting.size;
						},
						own: (...rows) =>
							ask<OwnershipBlock>(helper, (id) => ({ kind: 'ownership-block', id, rows })),
						read: (...patches) =>
							ask<PatchReadings>(helper, (id) => ({ kind: 'patch-block', id, patches })),
						paths(from, to, aim) {
							if (!aimed.has(helper) && !helper.gone) {
								aimed.add(helper);
								helper.worker.postMessage({ kind: 'patch-aim', aim });
							}
							return ask<PatchPaths>(helper, (id) => ({
								kind: 'path-block',
								id,
								patches: [from, to],
							}));
						},
					})),
				/** All is known, and the tile may start. */
				open(solved: SolvedCaustic | null, tile: SharedTile) {
					const before = task;
					void before.prepared.then(() => {
						if (ended) return;
						task = start('tile', count, { ...world, solved }, (id) => ({ kind: 'tile', id, tile }));
						before.end();
					});
				},
				tracers: (): readonly TileHelper[] =>
					task.ready('tile').map((helper) => ({
						get room() {
							return helper.gone ? 0 : AHEAD - helper.waiting.size;
						},
						trace: (pixels, from, to) =>
							ask<TileBlock>(helper, (id) => ({ kind: 'block', id, pixels, from, to })),
					})),
				end() {
					ended = true;
					task.end();
				},
			};
		},
		beginSolve(scene, trace, onRoom) {
			const world = { scene, closure: null, caustic: null, solved: null };
			// To trace, a worker needs receivers of its own, which take it seconds and much memory. It makes
			// them only when the GPU leaves it paths, as it did in the last solve or does in this one.
			let called = !options.photons || !!options.photons.refused?.();
			const task = start(
				'solve',
				count,
				world,
				(id) => ({ kind: 'solve', id, trace: called ? trace : null }),
				onRoom,
			);
			const callTracers = () => {
				if (called || !trace) return;
				called = true;
				void task.prepared.then(() => {
					for (const helper of task.held()) {
						const message: TileMessage = { kind: 'solve', id: task.id, trace };
						charge(helper, message.kind, plainBytes(message));
						if (!helper.gone) helper.worker.postMessage(message);
					}
				});
			};
			let photons: ReturnType<PhotonHelp['begin']> | null = null;
			const gpuTracers = (): readonly ForwardHelper[] => {
				// Its place is held until the session says what it traces with.
				if (!photons) return options.photons && trace ? [EXPECTED] : [];
				const tracers = photons.helpers();
				if (!tracers.length) callTracers();
				return tracers.map((tracer) => ({
					alone: tracer.alone === true,
					get room() {
						return tracer.room;
					},
					async trace(range) {
						const block = await tracer.trace(range);
						if (!block) callTracers();
						return block;
					},
				}));
			};
			let gathering: ReturnType<PhotonHelp['gather']> | null = null;
			let resident: ReturnType<NonNullable<PhotonHelp['residentPhotons']>> | null = null;
			for (const helper of task.held()) helper.operators = [];
			const room = (helper: Helper) => (helper.gone ? 0 : SOLVE_AHEAD - helper.waiting.size);
			return {
				refused: () => options.photons?.refused?.() ?? null,
				gathersOnDevice: () => !!options.photons && !options.photons.refused?.(),
				gathered() {
					const planes = gathering?.kept?.() ?? null;
					// All of it is there: whatever else it was gathered with can go.
					if (planes) gathering?.end();
					return planes;
				},
				lightSolver: async () => (await options.photons?.lightSolver?.()) ?? null,
				gather(setup, { keep = false, samples } = {}) {
					gathering ??=
						options.photons?.gather({
							scene,
							setup,
							keep,
							...(samples ? { samples } : {}),
							onRoom,
						}) ?? null;
					void task.prepared.then(() => {
						for (const helper of task.held()) {
							const message: TileMessage = { kind: 'gather-setup', id: task.id, setup };
							charge(helper, message.kind, plainBytes(message));
							if (!helper.gone) helper.worker.postMessage(message);
						}
					});
				},
				gatherers: () => [
					...(gathering?.helpers() ?? []),
					...task.ready('gather').map((helper) => ({
						get room() {
							return room(helper);
						},
						gather: (request: GatherRequest) =>
							ask<GatherBlock>(helper, (id) => ({ kind: 'gather-block', id, request })),
					})),
				],
				trace(tracer, contexts) {
					// Asked again, it is for other sources: a session traces only those it began with.
					photons?.end();
					photons = options.photons?.begin({ scene, tracer, contexts, onRoom }) ?? null;
				},
				residentPhotons(input) {
					if (!options.photons?.residentPhotons) return null;
					resident ??= options.photons.residentPhotons({ scene, ...input });
					return resident;
				},
				tracers: () => [
					...gpuTracers(),
					...task.ready('trace').map((helper) => ({
						get room() {
							return room(helper);
						},
						trace: (range: OrderedRootRange) =>
							ask<ForwardBlock>(helper, (id) => ({ kind: 'photon-block', id, range })),
					})),
				],
				smoothers: () => [
					...(options.photons?.smoothers?.() ?? []),
					...task.ready('lanes').map((helper) => ({
						get room() {
							return helper.gone ? 0 : AHEAD - helper.waiting.size;
						},
						solve(shape: Ws6LaneShape, lane: Ws6LaneExtensiveInput) {
							if (!helper.operators.includes(shape)) {
								helper.operators = [...helper.operators, shape].slice(-KEPT_OPERATORS);
								charge(helper, 'operator', KEPT_OPERATORS * plainBytes(shape));
								if (!helper.gone)
									helper.worker.postMessage({ kind: 'operator', key: keyOf(shape), shape });
							}
							return ask<Ws6LaneReconstructionResult>(helper, (id) => ({
								kind: 'lane-block',
								id,
								key: keyOf(shape),
								lane,
							}));
						},
					})),
				],
				end() {
					photons?.end();
					gathering?.end();
					resident?.end();
					task.end();
				},
			};
		},
		/** Make planar light for a solve that may not have begun yet, also beside one that has. */
		beginPlanar(scene, setup, receivers) {
			const world = { scene, closure: null, caustic: null, solved: null };
			const task = start('planar', count, world, (id) => ({
				kind: 'planar-setup',
				id,
				setup,
				receivers,
			}));
			return {
				prepared: task.prepared,
				helpers: () =>
					helpers
						.filter((helper) => helper.planar === task.id)
						.map((helper) => ({
							get room() {
								return helper.gone ? 0 : AHEAD - helper.waiting.size;
							},
							draw: (request) =>
								ask<PlanarBlock>(helper, (id) => ({ kind: 'planar-block', id, request })),
						})),
				end() {
					// Its blocks hold memory until the helper has let go of them.
					for (const helper of helpers)
						if (helper.planar === task.id)
							helper.worker.postMessage({ kind: 'planar-stop', id: task.id });
					task.end();
				},
			};
		},
		/** Cast the display rays of an update of D1. */
		beginPoints(scene: OpticalScene): PointHelp {
			const world = { scene, closure: null, caustic: null, solved: null };
			let task = start('points', count, world, null);
			let opened: PointOccurrences | null = null;
			let ended = false;
			return {
				open(patches) {
					if (patches === opened) return;
					opened = patches;
					const holding = task;
					void holding.prepared.then(() => {
						if (ended) return;
						task = start('points', count, { ...world, patches }, (id) => ({
							kind: 'points',
							id,
							beside: false,
						}));
						holding.end();
					});
				},
				helpers: () =>
					task.casting().map((helper) => ({
						get room() {
							return helper.gone ? 0 : AHEAD - helper.waiting.size;
						},
						cast: (request) =>
							ask<PointBlock>(helper, (id) => ({ kind: 'point-block', id, request })),
						exchange: (request) =>
							ask<RowBlock>(helper, (id) => ({ kind: 'row-block', id, request })),
						shadows: (request) =>
							ask<ShadowBlock>(helper, (id) => ({ kind: 'shadow-block', id, request })),
					})),
				end() {
					ended = true;
					task.end();
				},
			};
		},
		/** Have one helper plan a solve; `null` when it cannot. */
		beginDesign(scene: OpticalScene, design: Omit<CausticDesignSetup, 'cpuBytes' | 'gpuBytes'>) {
			const opened = waiting?.take(scene) ?? openPlanner(scene);
			const none = Promise.resolve(null);
			if (!opened) return { result: none, partition: none, end() {} };
			const { task, lease, cpu, gpuBytes } = opened;
			/** The helper that plans now, and nobody else's while it does. */
			let planner: Helper | null = null;
			let ended = false;
			let settle!: (partition: Ws6PartitionRefinement | null) => void;
			const partition = new Promise<Ws6PartitionRefinement | null>((resolve) => (settle = resolve));
			const end = () => {
				settle(null); // Does nothing once it is known.
				if (ended) return;
				ended = true;
				// A plan cannot be called back, so its worker goes. Only then is the memory free, and no
				// later task can be given a helper that is still at this one.
				if (planner) drop(planner);
				giveBack(lease, planner ? [planner] : []);
				task.end();
			};
			const result = task.prepared.then(async () => {
				const [helper] = task.held();
				if (!helper || ended) return null;
				planner = helper;
				helper.onPartition = settle;
				const plan = await ask<AllocateCausticProductionPlanResult>(helper, (id) => ({
					kind: 'design',
					id,
					design: { ...design, cpuBytes: cpu, gpuBytes },
				}));
				// Planning fills its memory, which it gives back only by leaving. Its receivers are of use to
				// it only where the workers trace the paths.
				if (!options.photons) planner = null;
				return ended ? null : plan;
			});
			// The solve it plans may have to wait for its turn; the helper need not wait with it.
			void result.then(end, end);
			return { result, partition, end };
		},
		release,
		count: () => helpers.length,
	} satisfies SolveHelp & PlanarHelp & Record<string, unknown>;

	/** Let go of all helpers and what they hold. */
	function release(): void {
		waiting?.end();
		running.clear();
		if (idle !== null) clearTimeout(idle);
		idle = null;
		for (const helper of [...helpers]) drop(helper);
	}
}

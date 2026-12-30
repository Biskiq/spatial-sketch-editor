/**
 * G4 Stage 6b WS4a · receiver geometry reuse per geometry epoch.
 *
 * Receiver charts and patch bindings depend only on the accepted scene's
 * geometry epoch, its occurrence/mesh/transform/material structure, and the
 * receiver build budget. They do not depend on sources, shading, the caustic
 * transport route or a display-page replan. One bounded entry is retained per
 * optical scene and is replaced (released) when the geometry key changes; the
 * entry is never a second solver, scheduler or capacity authority.
 */
import { holdShared, type SharedCharge } from '../optics/shared-charge';
import { releaseCuts } from './kept-cuts';
import { coarsestCellM, type BaseCells } from './receiver-areas';
import type { ReceiverMesh } from './receiver-coverage';
import type { OpticalScene } from '../optics/scene';
import type { SliceClockStats } from '../optics/cooperative';
import type { OpticalCapacity } from '../optics/capacity';
import type { DependencyProof, ReceiverGeometryDependencies } from './lifecycle-dependencies';
import {
	bindReceiverGeometryDependencies,
	proveReceiverGeometryReuse,
	receiverGeometryKey,
} from './lifecycle-dependencies';
import type { buildV1ReceiverGeometry } from './receiver-v1-geometry';

export type BuiltReceiverGeometry = Extract<
	ReturnType<typeof buildV1ReceiverGeometry>,
	{ ok: true }
>;

export type ReceiverGeometryCacheStats = {
	readonly builds: number;
	readonly reuses: number;
	readonly invalidations: number;
	readonly releases: number;
	/** Modeled payload size of the single resident entry (not a ledger figure). */
	readonly residentBytesModeled: number;
	readonly residentKey: string | null;
	readonly lastProof: DependencyProof | null;
};

/** Typical bytes of one receiver cell with its links and support, before the mesh exists. */
export const RECEIVER_LEAF_BYTES = 1440;
/** Most of the cell limit the base may take; the rest is for refinement. */
const BASE_LEAF_SHARE = 0.5;

/**
 * Cells a base mesh may use under a job's cell limit. This one limit does not grow with memory: cells
 * are JavaScript objects, and those of a page and its workers share 4 GB on any machine. Past it the
 * page is lost, so a World whose coarsest cells are more is refused.
 */
export function baseLeafLimit(maxLeaves: number): number {
	return Math.floor(maxLeaves * BASE_LEAF_SHARE);
}

/** What a receiver mesh keeps in memory, as parts that several owners can share. */
export type ReceiverChargePart = { readonly object: object; readonly bytes: number };

const CHARGE_PARTS = new WeakMap<ReceiverMesh, readonly ReceiverChargePart[]>();

export function setReceiverChargeParts(
	mesh: ReceiverMesh,
	parts: readonly ReceiverChargePart[],
): void {
	CHARGE_PARTS.set(mesh, parts);
}

/** The parts of a mesh its session charged, or null for a mesh built without a ledger. */
export function receiverChargeParts(mesh: ReceiverMesh): readonly ReceiverChargePart[] | null {
	return CHARGE_PARTS.get(mesh) ?? null;
}

export type ReceiverGeometryAcquireResult = {
	readonly key: string;
	readonly dependencies: ReceiverGeometryDependencies;
	readonly built: BuiltReceiverGeometry;
	readonly cells: BaseCells;
	readonly coarsened: boolean;
	readonly reused: boolean;
	readonly proof: DependencyProof;
	/** What it cost to build these ahead, told to the first solve that uses them. */
	readonly slices?: SliceClockStats;
};

type CacheEntry = {
	key: string;
	dependencies: ReceiverGeometryDependencies;
	readonly built: BuiltReceiverGeometry;
	readonly cells: BaseCells;
	readonly castersKey: string;
	readonly coarsened: boolean;
	readonly modeledBytes: number;
	readonly capacity?: OpticalCapacity;
	lease: SharedCharge | null;
	readonly cacheId: string;
	readonly buildCostMs: number;
	/** Sessions that hold it: a look that began early overlaps the plan it belongs to. */
	pins: number;
	/** What building it ahead cost this thread, until a solve counts it. */
	slices?: SliceClockStats;
};

/** A build ahead of its solve: whether nobody wants it any more, or a solve waits for it. */
export type Arrival = { unwanted: boolean; awaited: boolean };

type CacheState = {
	entry: CacheEntry | null;
	/** Receivers that were built ahead of the solves that will ask for them, until they do. */
	ahead: CacheEntry[];
	/** Receivers of the Worlds that edits left, the last one at the end: an undo brings one back. */
	left: CacheEntry[];
	/** Those that are being built now. */
	arriving: (Arrival & { readonly key: string; readonly settled: Promise<void> }) | null;
	builds: number;
	reuses: number;
	invalidations: number;
	releases: number;
	lastProof: DependencyProof | null;
};

function takeSlices(entry: CacheEntry): { slices?: SliceClockStats } {
	const { slices } = entry;
	delete entry.slices;
	return slices ? { slices } : {};
}

/** An undo leaves a World as well, before it finds the one that it brings back. */
const LEFT_WORLDS = 2;

const caches = new WeakMap<OpticalScene, CacheState>();
let cacheSerial = 0;

function mix(hash: number, value: string): number {
	let h = hash >>> 0;
	for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193) >>> 0;
	return h;
}

/**
 * Exact occurrence/material structure digest: paths, mesh revisions, world
 * matrices, parity, material ids (which encode optical material content) and
 * unqualified markers, in sorted path order. Deterministic across renders.
 */
export function receiverGeometrySceneDigest(scene: OpticalScene): string {
	const paths = [...scene.occurrences.keys()].sort();
	let a = 0x811c9dc5;
	let b = 0x9e3779b9;
	const add = (value: string): void => {
		a = mix(a, value);
		b = mix(b, value);
		b = Math.imul(b ^ 0x85ebca6b, 0x01000193) >>> 0;
	};
	add(`occurrences:${paths.length}`);
	for (const path of paths) {
		const occurrence = scene.occurrences.get(path);
		if (!occurrence) continue;
		add(`path:${path}`);
		add(`mesh:${occurrence.record.mesh}`);
		add(`world:${occurrence.record.world.join(',')}`);
		add(`parity:${occurrence.parity}`);
		add(`materials:${occurrence.materials.map((material) => material?.id ?? '-').join('\u0001')}`);
	}
	add(`unqualified:${scene.unqualified.join('\u0001')}`);
	return `v1-geom:${paths.length}:${a.toString(16).padStart(8, '0')}${b
		.toString(16)
		.padStart(8, '0')}`;
}

/** Accounted payload bytes of one cached receiver geometry (calibrated mesh + wrapper). */
export function estimateReceiverGeometryBytes(built: BuiltReceiverGeometry): number {
	return built.accountedBytes;
}

function stateOf(scene: OpticalScene): CacheState {
	let state = caches.get(scene);
	if (!state) {
		state = {
			entry: null,
			ahead: [],
			left: [],
			arriving: null,
			builds: 0,
			reuses: 0,
			invalidations: 0,
			releases: 0,
			lastProof: null,
		};
		caches.set(scene, state);
	}
	return state;
}

function unregisterEntry(entry: CacheEntry | null): void {
	if (!entry) return;
	entry.capacity?.unregisterCache(entry.cacheId);
	if (entry.lease && !entry.lease.released()) {
		entry.lease.release();
	}
	entry.lease = null;
}

/** Those of a World that was left make way for any work. */
function registerEntry(state: CacheState, entry: CacheEntry, yields: boolean): void {
	entry.capacity?.registerCache({
		id: entry.cacheId,
		owner: 'g4-receiver-geometry-cache',
		bytes: { gpu: 0, cpu: entry.modeledBytes },
		recomputeCostMs: entry.buildCostMs,
		yields,
		// Dropping an entry that somebody else still reads would free nothing.
		isPinned: () => entry.pins > 0 || (entry.lease?.shared() ?? false),
		evict: () => {
			if (entry.lease && !entry.lease.released()) entry.lease.release();
			entry.lease = null;
			state.ahead = state.ahead.filter((other) => other !== entry);
			state.left = state.left.filter((other) => other !== entry);
			if (state.entry !== entry) return;
			state.entry = null;
			state.releases += 1;
		},
	});
}

/** Drops what was built ahead for another World, or all of it. */
function dropAhead(state: CacheState, epoch: string | null): void {
	const stale = state.ahead.filter((entry) => entry.dependencies.epoch !== epoch);
	state.ahead = state.ahead.filter((entry) => entry.dependencies.epoch === epoch);
	for (const entry of stale) unregisterEntry(entry);
	state.releases += stale.length;
}

/**
 * The cell limit only decides whether a build coarsens. A full-resolution entry that fits another
 * limit is the mesh that limit would build.
 */
const fitsLimit = (entry: CacheEntry, dependencies: ReceiverGeometryDependencies): boolean =>
	!entry.coarsened &&
	entry.dependencies.maxLeaves !== dependencies.maxLeaves &&
	entry.built.mesh.leafCount <= baseLeafLimit(dependencies.maxLeaves) &&
	entry.key === receiverGeometryKey({ ...dependencies, maxLeaves: entry.dependencies.maxLeaves });

/**
 * Receivers follow from the content of a World, which their digest names. An undo makes a World with the
 * content of an earlier one under a new epoch: its receivers are those that would be built, bit for bit.
 */
function takeBack(state: CacheState, dependencies: ReceiverGeometryDependencies): void {
	const found = state.left.find(
		({ dependencies: { sceneDigest, patchSizeM } }) =>
			sceneDigest === dependencies.sceneDigest && patchSizeM === dependencies.patchSizeM,
	);
	if (!found) return;
	const now = { ...found.dependencies, epoch: dependencies.epoch };
	state.left = state.left.filter((entry) => entry !== found);
	state.ahead.push(Object.assign(found, { key: receiverGeometryKey(now), dependencies: now }));
	registerEntry(state, found, false);
}

export function receiverGeometryCache(scene: OpticalScene, capacity?: OpticalCapacity) {
	const state = stateOf(scene);
	const isThere = (dependencies: ReceiverGeometryDependencies): boolean => {
		takeBack(state, dependencies);
		const key = receiverGeometryKey(dependencies);
		const there = [...state.ahead, ...(state.entry ? [state.entry] : [])];
		return there.some((entry) => entry.key === key || fitsLimit(entry, dependencies));
	};
	/** Lets go of the current entry before another takes its place. */
	const unregisterCurrent = (key?: string): void => {
		if (!state.entry) return;
		unregisterEntry(state.entry);
		if (state.entry.key === key) return;
		state.invalidations += 1;
		state.releases += 1;
	};
	return {
		/** Whether these receivers are kept, for whoever asks. */
		has: isThere,
		/** Runs a build ahead of its solve, one at a time; `build` stores what it made. */
		arrives(
			dependencies: ReceiverGeometryDependencies,
			build: (arrival: Readonly<Arrival>) => Promise<void>,
		): Promise<void> {
			const key = receiverGeometryKey(dependencies);
			if (isThere(dependencies)) return Promise.resolve();
			if (state.arriving) state.arriving.unwanted = true;
			let settle!: () => void;
			const mine = {
				key,
				unwanted: false,
				awaited: false,
				settled: new Promise<void>((resolve) => (settle = resolve)),
			};
			state.arriving = mine;
			return build(mine)
				.catch(() => {})
				.finally(() => {
					if (state.arriving === mine) state.arriving = null;
					settle();
				});
		},
		/** Waits for these receivers when they are being built. Others are given up if these have to be. */
		async awaited(dependencies: ReceiverGeometryDependencies): Promise<void> {
			const { arriving } = state;
			if (!arriving || isThere(dependencies)) return;
			if (arriving.key !== receiverGeometryKey(dependencies)) arriving.unwanted = true;
			else arriving.awaited = true;
			await arriving.settled;
		},
		/**
		 * Reuse only when a verified proof matches the retained geometry key. A
		 * different geometry epoch releases the old entry before the rebuild is
		 * attempted, so a refused build cannot leave stale geometry resident.
		 */
		lookup(
			dependencies: ReceiverGeometryDependencies,
			castersKey = '',
		): ReceiverGeometryAcquireResult | null {
			takeBack(state, dependencies);
			const key = receiverGeometryKey(dependencies);
			const ahead = state.ahead.find(
				(entry) => entry.key === key || fitsLimit(entry, dependencies),
			);
			if (ahead) {
				unregisterCurrent();
				state.ahead = state.ahead.filter((entry) => entry !== ahead);
				state.entry = ahead;
			}
			const entry = state.entry;
			if (!entry) return null;
			if (fitsLimit(entry, dependencies)) Object.assign(entry, { key, dependencies });
			const proof = proveReceiverGeometryReuse(entry, dependencies);
			// What casts, a matter of shading too, decides where a coarsened mesh keeps its fine cells.
			const elsewhere = entry.cells.coarser.length > 0 && entry.castersKey !== castersKey;
			if (entry.key !== key || proof.outcome !== 'reusable' || elsewhere) {
				unregisterEntry(entry);
				state.entry = null;
				state.invalidations += 1;
				state.releases += 1;
				state.lastProof = proof.proof;
				return null;
			}
			state.reuses += 1;
			state.lastProof = proof.proof;
			(capacity ?? entry.capacity)?.touchCache(entry.cacheId);
			return {
				key,
				dependencies,
				built: entry.built,
				cells: entry.cells,
				coarsened: entry.coarsened,
				reused: true,
				proof: proof.proof,
				...takeSlices(entry),
			};
		},
		/**
		 * Bind a fresh build to its requested-budget dependency proof and retain
		 * the resolved cells (coarsening under `maxLeaves` is part of the
		 * cached result, not part of the requested key).
		 */
		store(
			dependencies: ReceiverGeometryDependencies,
			built: BuiltReceiverGeometry,
			cells: BaseCells = { sizeM: dependencies.cellSizeM, coarser: [] },
			options: {
				readonly buildCostMs?: number;
				readonly castersKey?: string;
				/** Built before its solve asked, and to be kept beside the current ones until it does. */
				readonly ahead?: boolean;
				readonly slices?: SliceClockStats;
			} = {},
		): ReceiverGeometryAcquireResult {
			const key = receiverGeometryKey(dependencies);
			if (!options.ahead) unregisterCurrent(key);
			const coarsened = coarsestCellM(cells) > dependencies.cellSizeM * (1 + 1e-9);
			state.builds += 1;
			const modeledBytes = estimateReceiverGeometryBytes(built);
			const proof = bindReceiverGeometryDependencies(dependencies);
			state.lastProof = proof;
			let lease: SharedCharge | null = null;
			if (capacity) {
				// A session or a published picture may already hold, and have charged, this build.
				lease = holdShared(
					capacity,
					built,
					'g4-receiver-geometry-cache',
					modeledBytes,
					'reproducible-cache',
					options.buildCostMs ?? 100,
				);
				// Never retain an uncharged cache entry when the shared pool is full.
				if (!lease) {
					if (!options.ahead) state.entry = null;
					return { key, dependencies, built, cells, coarsened, reused: false, proof };
				}
			}
			const cacheId = `receiver-geometry:${++cacheSerial}`;
			const entry: CacheEntry = {
				key,
				dependencies,
				built,
				cells,
				castersKey: options.castersKey ?? '',
				coarsened,
				modeledBytes,
				...(capacity ? { capacity } : {}),
				lease,
				cacheId,
				buildCostMs: options.buildCostMs ?? 100,
				pins: 0,
				...(options.slices ? { slices: options.slices } : {}),
			};
			if (options.ahead) state.ahead.push(entry);
			else state.entry = entry;
			registerEntry(state, entry, false);
			return { key, dependencies, built, cells, coarsened, reused: false, proof };
		},
		/** Bytes currently charged to the shared ledger by this cached entry (0 if uncached/evicted). */
		chargedBytes(): number {
			const lease = state.entry?.lease;
			return lease?.bytes() ?? 0;
		},
		/** Pin the currently retained entry while a producer holds a reference. */
		pin(pinned: boolean): void {
			if (state.entry) state.entry.pins = Math.max(0, state.entry.pins + (pinned ? 1 : -1));
		},
		/** Release a stale-epoch entry before early admission exits. */
		invalidateStaleEpoch(epoch: string): void {
			dropAhead(state, epoch);
			const entry = state.entry;
			if (!entry || entry.dependencies.epoch === epoch) return;
			const proof = proveReceiverGeometryReuse(entry, { ...entry.dependencies, epoch });
			unregisterEntry(entry);
			state.entry = null;
			state.invalidations += 1;
			state.releases += 1;
			state.lastProof = proof.proof;
		},
		/**
		 * Lets go of these receivers when called, for whoever else keeps them and has to free their
		 * memory. It is made here so that it keeps nothing of the solve that asks for it.
		 */
		dropper(built: BuiltReceiverGeometry): () => void {
			return () => {
				if (state.entry?.built === built) this.release();
				for (const entry of state.left) if (entry.built === built) unregisterEntry(entry);
				state.left = state.left.filter((entry) => entry.built !== built);
			};
		},
		release(): void {
			dropAhead(state, null);
			if (!state.entry) return;
			unregisterEntry(state.entry);
			state.entry = null;
			state.releases += 1;
		},
		stats(): ReceiverGeometryCacheStats {
			return {
				builds: state.builds,
				reuses: state.reuses,
				invalidations: state.invalidations,
				releases: state.releases,
				residentBytesModeled: state.entry?.modeledBytes ?? 0,
				residentKey: state.entry?.key ?? null,
				lastProof: state.lastProof,
			};
		},
	};
}

export type ReceiverGeometryCache = ReturnType<typeof receiverGeometryCache>;

/**
 * Release the retained geometry entry for a scene. Called when a snapshot
 * commits (the OpticalScene is mutated in place), on host disposal and by
 * tests. Counters remain available for the next epoch's report.
 */
export function releaseReceiverGeometry(scene: OpticalScene): void {
	releaseCuts(scene);
	const state = caches.get(scene);
	if (state) releaseEntries(state);
}
function releaseEntries(state: CacheState): void {
	for (const entry of state.left) unregisterEntry(entry);
	state.left = [];
	if (state.arriving) state.arriving.unwanted = true;
	dropAhead(state, null);
	if (!state.entry) return;
	unregisterEntry(state.entry);
	state.entry = null;
	state.invalidations += 1;
	state.releases += 1;
	state.lastProof = null;
}

/**
 * The World was edited. Nothing of the old one is found any more, but its receivers are kept while there
 * is room, in case an undo brings it back. So are the cuts of its occurrences, for the next World.
 */
export function leaveReceiverGeometry(scene: OpticalScene): void {
	const state = caches.get(scene);
	if (!state) return;
	// Those that a solve used are worth more than those that were only built ahead.
	const kept = state.entry ?? state.ahead.at(-1) ?? null;
	const left = state.left;
	state.left = [];
	if (kept) {
		if (state.entry === kept) {
			state.entry = null;
			state.invalidations += 1;
			state.releases += 1;
			state.lastProof = null;
		} else state.ahead = state.ahead.filter((entry) => entry !== kept);
		kept.pins = 0;
		delete kept.slices;
	}
	releaseEntries(state);
	if (kept) {
		left.push(kept);
		registerEntry(state, kept, true);
	}
	while (left.length > LEFT_WORLDS) unregisterEntry(left.shift()!);
	state.left = left;
}

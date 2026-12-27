/**
 * G4 CP3B · Valid spatial pilot repair on the 64-bit world note grid.
 *
 * Pilot roots choose adaptive partition splits, caster evidence, and aimed path budgets.
 * Reusing a pilot across a geometric edit is valid ONLY when:
 *   1. The source's launch density `D(x)` (source radiometry, limits, pathBudget,
 *      launchGuide boxes & bounds, casterOccurrencePaths, gatheredSheets,
 *      ownedPlanarWords, spectral contract, and note grid) is **unchanged**. If a
 *      caster moves or its guide box changes, `pilotLaunchKey` changes and the source
 *      retraces fresh!
 *   2. Every ray segment of a cached root — **including miss rays** (`t = 1e6`) —
 *      is marked on the 64-bit `NoteGrid`, and `changedObjectsNote(old, new, grid)`
 *      covers the union of `old ∪ new` bounds of every modified, added, or removed
 *      occurrence (padded by `NEAR_M`).
 *   3. Any root whose 64-bit `note` intersects `changedMask`, has `ALWAYS`
 *      (`0xffffffff, 0xffffffff`), or deposited onto a receiver leaf that no longer
 *      exists is marked dirty and retraced fresh; every remaining root is mathematically
 *      guaranteed bitwise identical to a fresh trace in the new World.
 *
 * Bounded LRU of 2 worlds per `(sourceId, wave, replicateId, count)` charged to
 * `OpticalCapacity` (`reproducible-cache`) so Undo hits with 0 dirty roots.
 */
import type { Vec3 } from '../atmosphere/types';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { ForwardTransportContext } from './forward-transport';
import { ValueHasher } from './value-hasher';
import { worldObjects, type WorldObjects } from './world-objects';
import type { PilotRoot } from './ws6-pilots';

const NOTE_BITS = 6;
const NEAR_M = 1e-3;
export const NOTE_ALWAYS: readonly [number, number] = [0xffffffff, 0xffffffff];

export type SpatialNoteGrid = {
	readonly from: Vec3;
	readonly scale: Vec3;
	readonly cells: Vec3;
};

export type SpatialNote = readonly [number, number];

/** Build the same 64-cell spatial note grid as WGSL `mark(o, d, t)` and `photon-pack.ts`. */
export function spatialNoteGridOf(min: Vec3, max: Vec3): SpatialNoteGrid {
	const size = [0, 1, 2].map((c) => Math.max(1e-3, max[c]! - min[c]!));
	const cells = [1, 1, 1];
	for (let bit = 0; bit < NOTE_BITS; bit++) {
		const wide = [0, 1, 2].reduce((a, b) => (size[b]! / cells[b]! > size[a]! / cells[a]! ? b : a));
		cells[wide]! *= 2;
	}
	return {
		from: [min[0], min[1], min[2]],
		scale: [cells[0]! / size[0]!, cells[1]! / size[1]!, cells[2]! / size[2]!],
		cells: [cells[0]!, cells[1]!, cells[2]!],
	};
}

/** 64-bit mask of all grid cells touched by a padded world-space AABB `[min, max]`. */
export function spatialNoteOfBox(grid: SpatialNoteGrid, min: Vec3, max: Vec3): SpatialNote {
	const { from, scale, cells } = grid;
	const note: [number, number] = [0, 0];
	const cell = (c: number, at: number) =>
		Math.min(cells[c]! - 1, Math.max(0, Math.floor((at - from[c]!) * scale[c]!)));
	const lo0 = cell(0, min[0] - NEAR_M);
	const lo1 = cell(1, min[1] - NEAR_M);
	const lo2 = cell(2, min[2] - NEAR_M);
	const hi0 = cell(0, max[0] + NEAR_M);
	const hi1 = cell(1, max[1] + NEAR_M);
	const hi2 = cell(2, max[2] + NEAR_M);
	for (let z = lo2; z <= hi2; z++) {
		for (let y = lo1; y <= hi1; y++) {
			for (let x = lo0; x <= hi0; x++) {
				const bit = x + cells[0]! * (y + cells[1]! * z);
				note[bit >> 5]! |= 1 << (bit & 31);
			}
		}
	}
	return [note[0] >>> 0, note[1] >>> 0];
}

/**
 * Mark every grid cell traversed by ray segment `o + s * d` for `s ∈ [0, t]` into `note`
 * using the exact same conservative 3D slab/DDA logic as WGSL `mark(o, d, t)`.
 * Passing `t = 1e6` for misses guarantees a blocker moved into an old miss is caught!
 */
export function markRayInNoteGrid(
	grid: SpatialNoteGrid,
	origin: Vec3,
	direction: Vec3,
	distance: number,
	note: [number, number],
): void {
	const { from, scale, cells } = grid;
	const ox = (origin[0] - from[0]) * scale[0];
	const oy = (origin[1] - from[1]) * scale[1];
	const oz = (origin[2] - from[2]) * scale[2];
	const dx = direction[0] * scale[0];
	const dy = direction[1] * scale[1];
	const dz = direction[2] * scale[2];
	let tMin = 0;
	let tMax = distance;
	const clipAxis = (o: number, d: number, lim: number): boolean => {
		if (Math.abs(d) < 1e-12) return o >= -1e-4 && o <= lim + 1e-4;
		let a = (0 - o) / d;
		let b = (lim - o) / d;
		if (a > b) {
			const tmp = a;
			a = b;
			b = tmp;
		}
		if (a > tMin) tMin = a;
		if (b < tMax) tMax = b;
		return tMin <= tMax;
	};
	if (!clipAxis(ox, dx, cells[0]) || !clipAxis(oy, dy, cells[1]) || !clipAxis(oz, dz, cells[2])) {
		return;
	}
	const clampCell = (v: number, lim: number) => Math.min(lim - 1, Math.max(0, Math.floor(v)));
	const s0 = Math.max(0, tMin);
	const s1 = Math.min(distance, tMax);
	if (!(s1 >= s0)) return;
	let cx = clampCell(ox + s0 * dx, cells[0]);
	let cy = clampCell(oy + s0 * dy, cells[1]);
	let cz = clampCell(oz + s0 * dz, cells[2]);
	const ex = clampCell(ox + s1 * dx, cells[0]);
	const ey = clampCell(oy + s1 * dy, cells[1]);
	const ez = clampCell(oz + s1 * dz, cells[2]);
	const sx = dx > 0 ? 1 : dx < 0 ? -1 : 0;
	const sy = dy > 0 ? 1 : dy < 0 ? -1 : 0;
	const sz = dz > 0 ? 1 : dz < 0 ? -1 : 0;
	let nextX = sx !== 0 ? (cx + (sx > 0 ? 1 : 0) - ox) / dx : Infinity;
	let nextY = sy !== 0 ? (cy + (sy > 0 ? 1 : 0) - oy) / dy : Infinity;
	let nextZ = sz !== 0 ? (cz + (sz > 0 ? 1 : 0) - oz) / dz : Infinity;
	const stepX = sx !== 0 ? Math.abs(1 / dx) : Infinity;
	const stepY = sy !== 0 ? Math.abs(1 / dy) : Infinity;
	const stepZ = sz !== 0 ? Math.abs(1 / dz) : Infinity;

	const setCell = (x: number, y: number, z: number) => {
		const bit = x + cells[0]! * (y + cells[1]! * z);
		note[bit >> 5] = (note[bit >> 5]! | (1 << (bit & 31))) >>> 0;
	};
	for (let iter = 0; iter < 32; iter++) {
		setCell(cx, cy, cz);
		if (cx === ex && cy === ey && cz === ez) break;
		if (nextX <= nextY && nextX <= nextZ) {
			if (nextX > s1 + 1e-6) break;
			cx += sx;
			nextX += stepX;
		} else if (nextY <= nextZ) {
			if (nextY > s1 + 1e-6) break;
			cy += sy;
			nextY += stepY;
		} else {
			if (nextZ > s1 + 1e-6) break;
			cz += sz;
			nextZ += stepZ;
		}
		if (cx < 0 || cx >= cells[0] || cy < 0 || cy >= cells[1] || cz < 0 || cz >= cells[2]) break;
	}
	setCell(ex, ey, ez);
}

/** 64-bit union mask of all occurrences that changed, appeared, or disappeared between two Worlds. */
export function changedObjectsNote(
	before: WorldObjects,
	now: WorldObjects,
	grid: SpatialNoteGrid,
): SpatialNote {
	let lo = 0;
	let hi = 0;
	const mark = (a: WorldObjects, b: WorldObjects) => {
		for (const [path, { is, min, max }] of a) {
			if (b.get(path)?.is === is) continue;
			const [n0, n1] = spatialNoteOfBox(grid, min, max);
			lo = (lo | n0) >>> 0;
			hi = (hi | n1) >>> 0;
		}
	};
	mark(before, now);
	mark(now, before);
	return [lo, hi];
}

/**
 * Exact launch-density key `D(x)` for a pilot transport context.
 * Includes source radiometry, aperture, limits, `pathBudget`, `launchGuide` boxes & bounds,
 * `casterOccurrencePaths`, `gatheredSheets`, `ownedPlanarWords`, spectral contract, and grid.
 * Any caster move that shifts a guide box or changes `D(x)` produces a different key!
 */
export function pilotLaunchKeyOf(ctx: ForwardTransportContext, grid: SpatialNoteGrid): string {
	const hasher = new ValueHasher();
	const guide = ctx.launchGuide
		? {
				key: ctx.launchGuide.key,
				boxes: ctx.launchGuide.boxes.map((b) => ({
					path: b.occurrencePath,
					min: b.min,
					max: b.max,
				})),
			}
		: null;
	hasher.text(
		JSON.stringify([
			ctx.source.sourceId,
			ctx.source.kind,
			ctx.source.kind === 'distant'
				? [ctx.source.irradiance, ctx.source.cone, ctx.source.calibration]
				: ctx.source.kind === 'sky'
					? [
							ctx.source.field.kind,
							ctx.source.field.kind === 'uniform'
								? ctx.source.field.radiance
								: `${ctx.source.field.columns}x${ctx.source.field.rows}`,
						]
					: ctx.source.kind === 'point'
						? [
								ctx.source.light.position,
								ctx.source.light.intensity,
								ctx.source.light.range,
								ctx.source.light.decay,
							]
						: ctx.source.kind === 'rect' || ctx.source.kind === 'disc'
							? [ctx.source.radiance, ctx.source.emitter]
							: [],
			ctx.aperture,
			ctx.plan.getSpec().units,
			ctx.plan.getSpec().designEpoch,
			ctx.plan.getSpec().proposalEpoch,
			ctx.limits,
			ctx.pathBudget ?? null,
			guide,
			[...(ctx.casterOccurrencePaths ?? [])].sort(),
			[...(ctx.gatheredSheets ?? [])].sort(),
			[...(ctx.ownedPlanarWords ?? [])].map((w) => `${w.sheetPath ?? ''}\0${w.solidPath}`).sort(),
			ctx.spectral ?? null,
			grid,
		]),
	);
	return hasher.digest();
}

type RetainedPilotSnapshot = {
	readonly launchKey: string;
	readonly objects: WorldObjects;
	readonly grid: SpatialNoteGrid;
	readonly roots: readonly PilotRoot[];
	readonly notes: Uint32Array;
	readonly bytes: number;
};

export type PilotRepairPlan = {
	readonly cachedRoots: readonly PilotRoot[];
	readonly cachedNotes: Uint32Array;
	readonly dirtyIndices: Uint32Array;
	readonly unchangedCount: number;
	readonly dirtyCount: number;
	readonly exactUndoHit: boolean;
};

export type PilotRepairStats = {
	readonly lookups: number;
	readonly exactUndoHits: number;
	readonly partialRepairs: number;
	readonly launchInvalidations: number;
	readonly rootsReused: number;
	readonly rootsRetraced: number;
	readonly entries: number;
	readonly bytes: number;
};

export type PilotRepairCache = {
	plan(input: {
		readonly transport: ForwardTransportContext;
		readonly wave: number;
		readonly replicateId: string;
		readonly count: number;
		readonly validLeafIds: ReadonlySet<string>;
	}): PilotRepairPlan | null;
	store(input: {
		readonly transport: ForwardTransportContext;
		readonly wave: number;
		readonly replicateId: string;
		readonly count: number;
		readonly roots: readonly PilotRoot[];
		readonly notes: Uint32Array;
	}): void;
	stats(): PilotRepairStats;
	release(): void;
};

const OWNER = 'g4-pilot-repair';
const CACHE_ID = 'pilot-repair-cache';
const MAX_SNAPSHOTS_PER_SLOT = 2;
const RECOMPUTE_COST_MS = 3500;

function estimateSnapshotBytes(roots: readonly PilotRoot[], notes: Uint32Array): number {
	let depositCount = 0;
	for (let i = 0; i < roots.length; i++) {
		depositCount += roots[i]!.closedRoot?.deposits.length ?? 0;
	}
	return notes.byteLength + roots.length * 96 + depositCount * 160;
}

export function createPilotRepairCache(capacity?: OpticalCapacity): PilotRepairCache {
	const slots = new Map<string, RetainedPilotSnapshot[]>();
	let totalBytes = 0;
	let lease: CapacityLease | null = null;
	let charging = false;
	let lookups = 0;
	let exactUndoHits = 0;
	let partialRepairs = 0;
	let launchInvalidations = 0;
	let rootsReused = 0;
	let rootsRetraced = 0;

	const slotKey = (sourceId: string, wave: number, replicateId: string, count: number) =>
		`${sourceId}|w${wave}|${replicateId}|n${count}`;

	const release = () => {
		slots.clear();
		totalBytes = 0;
		if (!lease) return;
		capacity?.unregisterCache(CACHE_ID);
		lease.release();
		lease = null;
	};

	const syncCharge = (): boolean => {
		if (!capacity) return true;
		const wanted = { gpu: 0, cpu: Math.max(4096, totalBytes) };
		charging = true;
		const fits = lease
			? lease.resize(wanted)
			: (lease = capacity.reserve(OWNER, wanted, 'reproducible-cache', RECOMPUTE_COST_MS)) !== null;
		charging = false;
		if (!fits) return false;
		capacity.unregisterCache(CACHE_ID);
		capacity.registerCache({
			id: CACHE_ID,
			owner: OWNER,
			bytes: wanted,
			recomputeCostMs: RECOMPUTE_COST_MS,
			evict: release,
			isPinned: () => charging,
		});
		return true;
	};

	const countEntries = () => {
		let n = 0;
		for (const list of slots.values()) n += list.length;
		return n;
	};

	return {
		plan({ transport, wave, replicateId, count, validLeafIds }) {
			lookups++;
			const key = slotKey(transport.source.sourceId, wave, replicateId, count);
			const list = slots.get(key);
			if (!list || list.length === 0) return null;

			const grid = spatialNoteGridOf(transport.aperture.bounds.min, transport.aperture.bounds.max);
			const launchKey = pilotLaunchKeyOf(transport, grid);
			const currentObjects = worldObjects(transport.scene, transport.shading);

			let best: PilotRepairPlan | null = null;
			let sawMatchingLaunch = false;
			for (let si = 0; si < list.length; si++) {
				const snap = list[si]!;
				if (snap.launchKey !== launchKey) continue;
				sawMatchingLaunch = true;
				const [maskLo, maskHi] = changedObjectsNote(snap.objects, currentObjects, grid);
				const dirty: number[] = [];
				for (let i = 0; i < count; i++) {
					const nLo = snap.notes[2 * i]!;
					const nHi = snap.notes[2 * i + 1]!;
					const always = nLo === NOTE_ALWAYS[0] && nHi === NOTE_ALWAYS[1];
					let isDirty = always || (nLo & maskLo) !== 0 || (nHi & maskHi) !== 0;
					if (!isDirty) {
						const deposits = snap.roots[i]?.closedRoot?.deposits;
						if (deposits) {
							for (let d = 0; d < deposits.length; d++) {
								if (!validLeafIds.has(deposits[d]!.leafId)) {
									isDirty = true;
									break;
								}
							}
						}
					}
					if (isDirty) dirty.push(i);
				}
				const candidate: PilotRepairPlan = {
					cachedRoots: snap.roots,
					cachedNotes: snap.notes,
					dirtyIndices: Uint32Array.from(dirty),
					unchangedCount: count - dirty.length,
					dirtyCount: dirty.length,
					exactUndoHit: maskLo === 0 && maskHi === 0 && dirty.length === 0,
				};
				if (!best || candidate.dirtyCount < best.dirtyCount) {
					best = candidate;
					if (best.dirtyCount === 0) break;
				}
			}

			if (!sawMatchingLaunch) {
				launchInvalidations++;
				return null;
			}
			if (!best) return null;
			if (best.exactUndoHit) exactUndoHits++;
			else if (best.dirtyCount < count) partialRepairs++;
			rootsReused += best.unchangedCount;
			rootsRetraced += best.dirtyCount;
			return best;
		},

		store({ transport, wave, replicateId, count, roots, notes }) {
			if (roots.length !== count || notes.length < count * 2) return;
			const key = slotKey(transport.source.sourceId, wave, replicateId, count);
			const grid = spatialNoteGridOf(transport.aperture.bounds.min, transport.aperture.bounds.max);
			const launchKey = pilotLaunchKeyOf(transport, grid);
			const objects = worldObjects(transport.scene, transport.shading);
			const bytes = estimateSnapshotBytes(roots, notes);
			const snap: RetainedPilotSnapshot = {
				launchKey,
				objects,
				grid,
				roots: roots.slice(),
				notes: notes.slice(0, count * 2),
				bytes,
			};
			let list = slots.get(key);
			if (!list) {
				list = [];
				slots.set(key, list);
			}
			// Keep at most MAX_SNAPSHOTS_PER_SLOT (2 = current + prior for exact Undo)
			while (list.length >= MAX_SNAPSHOTS_PER_SLOT) {
				const dropped = list.pop()!;
				totalBytes -= dropped.bytes;
			}
			list.unshift(snap);
			totalBytes += bytes;
			if (!syncCharge()) {
				// Capacity refused: drop the just-added snapshot cleanly.
				list.shift();
				totalBytes -= bytes;
			}
		},

		stats: () => ({
			lookups,
			exactUndoHits,
			partialRepairs,
			launchInvalidations,
			rootsReused,
			rootsRetraced,
			entries: countEntries(),
			bytes: totalBytes,
		}),

		release,
	};
}

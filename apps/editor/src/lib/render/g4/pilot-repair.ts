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
 *      occurrence (padded by `nearOf`).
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
import { nearOf, reachOf, worldObjects, type WorldObjects } from './world-objects';
import type { PilotRoot } from './ws6-pilots';

const NOTE_BITS = 6;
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
	const near = nearOf(reachOf(grid, min, max));
	const lo0 = cell(0, min[0] - near);
	const lo1 = cell(1, min[1] - near);
	const lo2 = cell(2, min[2] - near);
	const hi0 = cell(0, max[0] + near);
	const hi1 = cell(1, max[1] + near);
	const hi2 = cell(2, max[2] + near);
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
 * using the exact same conservative 3D slab-intersection loop as WGSL `mark(o, d, t)`.
 * Passing `t = 1e6` for misses guarantees a blocker moved into an old miss is caught
 * across arbitrary aspect ratios (including 64 × 1 × 1 grids with no step cap).
 */
export function markRayInNoteGrid(
	grid: SpatialNoteGrid,
	origin: Vec3,
	direction: Vec3,
	distance: number,
	note: [number, number],
): void {
	const MARGIN = 2e-3;
	const { from, scale, cells } = grid;
	const ax = (origin[0] - from[0]) * scale[0];
	const ay = (origin[1] - from[1]) * scale[1];
	const az = (origin[2] - from[2]) * scale[2];
	const vx = direction[0] * scale[0];
	const vy = direction[1] * scale[1];
	const vz = direction[2] * scale[2];
	const safeInv = (v: number) => (Math.abs(v) > 1e-12 ? 1 / v : v < 0 ? -1e12 : 1e12);
	const invX = safeInv(vx);
	const invY = safeInv(vy);
	const invZ = safeInv(vz);
	const w0x = Math.min((-MARGIN - ax) * invX, (cells[0] + MARGIN - ax) * invX);
	const w1x = Math.max((-MARGIN - ax) * invX, (cells[0] + MARGIN - ax) * invX);
	const w0y = Math.min((-MARGIN - ay) * invY, (cells[1] + MARGIN - ay) * invY);
	const w1y = Math.max((-MARGIN - ay) * invY, (cells[1] + MARGIN - ay) * invY);
	const w0z = Math.min((-MARGIN - az) * invZ, (cells[2] + MARGIN - az) * invZ);
	const w1z = Math.max((-MARGIN - az) * invZ, (cells[2] + MARGIN - az) * invZ);
	const t0 = Math.max(0, w0x, w0y, w0z);
	const t1 = Math.min(distance, w1x, w1y, w1z);
	if (!(t0 <= t1 + MARGIN)) return;
	const px = ax + vx * t0;
	const py = ay + vy * t0;
	const pz = az + vz * t0;
	const qx = ax + vx * t1;
	const qy = ay + vy * t1;
	const qz = az + vz * t1;
	const clampCell = (v: number, lim: number) => Math.min(lim - 1, Math.max(0, Math.floor(v)));
	const loX = clampCell(Math.min(px, qx) - MARGIN, cells[0]);
	const loY = clampCell(Math.min(py, qy) - MARGIN, cells[1]);
	const loZ = clampCell(Math.min(pz, qz) - MARGIN, cells[2]);
	const hiX = clampCell(Math.max(px, qx) + MARGIN, cells[0]);
	const hiY = clampCell(Math.max(py, qy) + MARGIN, cells[1]);
	const hiZ = clampCell(Math.max(pz, qz) + MARGIN, cells[2]);
	for (let z = loZ; z <= hiZ; z++) {
		const nz0 = (z - MARGIN - az) * invZ;
		const nz1 = (z + 1 + MARGIN - az) * invZ;
		const nearZ = Math.min(nz0, nz1);
		const farZ = Math.max(nz0, nz1);
		for (let y = loY; y <= hiY; y++) {
			const ny0 = (y - MARGIN - ay) * invY;
			const ny1 = (y + 1 + MARGIN - ay) * invY;
			const nearY = Math.min(ny0, ny1);
			const farY = Math.max(ny0, ny1);
			const nearYZ = Math.max(nearY, nearZ);
			const farYZ = Math.min(farY, farZ);
			if (nearYZ > farYZ) continue;
			for (let x = loX; x <= hiX; x++) {
				const nx0 = (x - MARGIN - ax) * invX;
				const nx1 = (x + 1 + MARGIN - ax) * invX;
				const nearX = Math.min(nx0, nx1);
				const farX = Math.max(nx0, nx1);
				if (Math.max(nearX, nearYZ) > Math.min(farX, farYZ)) continue;
				const bit = x + cells[0]! * (y + cells[1]! * z);
				if (bit < 32) note[0] = (note[0]! | (1 << bit)) >>> 0;
				else note[1] = (note[1]! | (1 << (bit - 32))) >>> 0;
			}
		}
	}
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
 * Exact launch-density, physical, sampling, and independence key `D(x)` for a transport context.
 *
 * Includes complete source radiometry (including full tabulated `sky.field.rgb`/`power` digest),
 * aperture, `skyCasterGuide`, `rectEmitters`, `fog`, `weather`, `gathersReflected`,
 * `opaqueProposalMode`, `unitConversion`, `limits`, `pathBudget`, `launchGuide` boxes & bounds,
 * `casterOccurrencePaths`, `gatheredSheets`, `ownedPlanarWords`, spectral contract, `plan` units &
 * purpose, and note grid.
 *
 * Random-stream identity:
 * - When `ctx.pathBudget` is defined, both CPU (`forward-transport.ts:seedOf`) and GPU
 *   (`photon-pack.ts:askPaths`) derive every root's random stream solely from
 *   `(pathBudget.stream, sourceId, replicateId, launchGuide.boxes[box].occurrencePath, aim.index)`.
 *   Omitting transient world-epoch tags (`designEpoch` / `proposalEpoch`) while locking
 *   `pathBudget` + `purpose` preserves pilot/estimation independence AND enables valid partial
 *   repair across scene edits and Undo.
 * - When `ctx.pathBudget` is absent, roots draw from `createRootRandomStream(ctx.plan, ...)`, so
 *   `ctx.plan.planKey` (which locks `designEpoch`, `proposalEpoch`, `randomizationId`, and
 *   `snapshotKey`) is hashed in full.
 */
export function pilotLaunchKeyOf(ctx: ForwardTransportContext, grid: SpatialNoteGrid): string {
	const hasher = new ValueHasher();
	const spec = ctx.plan.getSpec();
	const source = ctx.source;
	let sourceDigest: unknown;
	if (source.kind === 'distant') {
		sourceDigest = [
			source.irradiance,
			source.irradiancePower ?? null,
			source.cone,
			source.calibration ?? null,
			source.cloud ?? null,
			source.storedGain,
		];
	} else if (source.kind === 'sky') {
		if (source.field.kind === 'uniform') {
			sourceDigest = [
				'uniform',
				source.field.radiance,
				source.field.radiancePower ?? null,
				source.storedGain,
			];
		} else {
			const skyHash = new ValueHasher();
			skyHash.number(source.field.columns);
			skyHash.number(source.field.rows);
			for (let i = 0; i < source.field.rgb.length; i++) skyHash.number(source.field.rgb[i]!);
			if (source.field.power) {
				skyHash.text('power');
				for (let i = 0; i < source.field.power.length; i++) skyHash.number(source.field.power[i]!);
			}
			sourceDigest = [
				'lat-long-grid',
				source.field.columns,
				source.field.rows,
				skyHash.digest(),
				source.storedGain,
			];
		}
	} else if (source.kind === 'point') {
		sourceDigest = [source.light, source.intensityPower ?? null, source.storedGain];
	} else if (source.kind === 'rect' || source.kind === 'disc') {
		sourceDigest = [
			source.radiance,
			source.radiancePower ?? null,
			source.emitter,
			source.shadow ?? null,
			source.storedGain,
		];
	} else {
		sourceDigest = source;
	}
	const guide = ctx.launchGuide
		? {
				pdfFamily: ctx.launchGuide.pdfFamily,
				mode: ctx.launchGuide.mode,
				boxes: ctx.launchGuide.boxes.map((b) => ({
					path: b.occurrencePath,
					min: b.min,
					max: b.max,
				})),
			}
		: null;
	hasher.text(
		JSON.stringify([
			source.sourceId,
			source.kind,
			sourceDigest,
			ctx.aperture,
			ctx.skyCasterGuide ?? null,
			ctx.rectEmitters ?? null,
			ctx.fog ?? null,
			ctx.weather ?? null,
			ctx.gathersReflected ?? false,
			ctx.opaqueProposalMode ?? null,
			ctx.unitConversion ?? null,
			spec.units,
			spec.purpose,
			spec.mediumKey,
			spec.spectrumKey,
			spec.baseGain,
			spec.spectralSampling ?? null,
			ctx.pathBudget ? ['budgeted', ctx.pathBudget] : ['plan', ctx.plan.planKey],
			ctx.limits ?? null,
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

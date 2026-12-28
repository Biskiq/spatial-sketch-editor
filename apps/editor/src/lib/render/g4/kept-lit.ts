/**
 * G4 · photons that light broad surfaces through flat sheets, kept for the next World.
 *
 * A photon follows from its draws, its sheet, its source, the air and what its two rays meet. Those
 * that kept clear of all that changed are taken over one by one; the others are traced again. Every
 * batch knows the World that it was traced in, so one that a stopped solve left out stays of use.
 *
 * Whoever reads a batch, or holds the one it made, has a loan of it. A batch is charged from before it
 * is traced until the last loan of it is closed, whether it was evicted or replaced meanwhile or not.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { OpticalScene } from '../optics/scene';
import { hashString128 } from './measure-stage';
import type { GatherSetup } from './gather-block';
import type { GatherSheets } from './receiver-gather';
import { litTrailBytes, type LitBefore, type LitPoints, type LitTrail } from './reflected-gather';
import { worldObjects } from './world-objects';

const OWNER = 'g4-lit-photons';
/** The time that one batch saves. */
const RECOMPUTE_MS = 20;
/** What a landed photon takes with its light and the place where it landed. */
const POINT_BYTES = 900;
/** What an object of a World takes beside its text: its entry and its box, here and among the changed. */
const OBJECT_BYTES = 400;

/**
 * How near to a ray something may change without being met by it, in metres. It stands for what the
 * query does to a ray in 64 bits: it starts up to a micrometre off its surface, again behind each
 * smooth sheet, and the boxes are padded by a few steps of their coordinates.
 */
const NEAR_M = 1e-3;
/** Beyond this a coordinate is too coarse for `NEAR_M`, and nothing is known to be clear. */
const FARTHEST_M = 2 ** 32;
/** A number kept in 32 bits is off by no more than this of itself, or by the least that there is. */
const [HALF_STEP, LEAST] = [2 ** -24, 2 ** -149];

type Box = { readonly min: readonly number[]; readonly max: readonly number[] };
type Objects = ReadonlyMap<string, Box & { readonly is: string }>;
type Traced = LitPoints & { readonly trail: LitTrail };

/** What a World is made of, for as long as the World is open or a batch of it stands. */
type Manifest = {
	readonly objects: Objects;
	readonly lease: CapacityLease | null;
	holders: number;
};
type Entry = Traced & {
	readonly id: string;
	readonly manifest: Manifest;
	readonly world: string;
	/** Which World made it, later ones after earlier ones. */
	readonly serial: number;
	readonly lease: CapacityLease | null;
	/** Whoever finds it, and every loan of it. */
	holders: number;
};

export type LitLoan = {
	/** What an earlier World left of the batch. Good until `keep` or `close`. */
	readonly before: LitBefore | null;
	/** Whether there is room for how the photons went. Without it nobody could take them over. */
	readonly trail: boolean;
	/** Leaves what was traced to later Worlds, if it can be. It stays charged until `close`. */
	keep(traced: LitPoints & { readonly trail: LitTrail | null; readonly kept: number }): void;
	/** Ends the loan: nobody reads the photons of the batch any more. */
	close(): void;
};
export type KeptLitWorld = {
	loan(source: number, batch: number, visit: number, count: number): LitLoan;
	/** No more batches are asked for. Loans go on. */
	close(): void;
};

/** Boxes of what is in one World and not alike in the other. */
function changedBoxes(a: Objects, b: Objects): Box[] {
	const out: Box[] = [];
	for (const [from, to] of [
		[a, b],
		[b, a],
	] as const)
		for (const [path, { is, min, max }] of from)
			if (to.get(path)?.is !== is) out.push({ min, max });
	return out;
}

/**
 * Whether a ray that was kept in 32 bits stayed out of every box in the 64 it was traced with.
 *
 * Along each axis the ray was at `at ± off + t (way ± turn)`. It met the box only if some `t` up to
 * where it ended satisfies both sides of all three axes, and each side is linear in `t`. So nothing is
 * divided by a small number and called parallel, and a ray that left the World is followed as far as
 * the box, where its turn counts most. What cannot be told is not clear.
 */
export function clearOf(boxes: readonly Box[]): LitBefore['clear'] {
	return (ways, origin, direction, far) => {
		// Its length came to one only in 64 bits, and so did the distance it went.
		const reach = far * (1 + 2 ** -20) + NEAR_M;
		if (!(reach > 0)) return false;
		for (const { min, max } of boxes) {
			let near = 0;
			let end = reach;
			/** Keeps to where `a + b t <= 0`. */
			const within = (a: number, b: number) => {
				if (b > 0) end = Math.min(end, -a / b);
				else if (b < 0) near = Math.max(near, -a / b);
				else if (a > 0) end = Number.NEGATIVE_INFINITY;
			};
			for (let c = 0; c < 3; c++) {
				const [at, way, low, high] = [ways[origin + c]!, ways[direction + c]!, min[c]!, max[c]!];
				const most = Math.max(Math.abs(at), Math.abs(low), Math.abs(high));
				if (!(most <= FARTHEST_M) || !(Math.abs(way) <= 2)) return false;
				const off = Math.abs(at) * HALF_STEP + LEAST + NEAR_M;
				const turn = Math.abs(way) * HALF_STEP + LEAST;
				within(at - off - high, way - turn);
				within(low - at - off, -way - turn);
			}
			// The quotients are rounded as well.
			if (near <= end + 2 ** -48 * Math.abs(end)) return false;
		}
		return true;
	};
}

export function createKeptLit(capacity?: OpticalCapacity) {
	const entries = new Map<string, Entry>();
	const counts = { traced: 0, kept: 0 };
	/** What is held here in all, by whomever. */
	let bytes = 0;
	let serial = 0;
	let releases = 0;

	const charged = (lease: CapacityLease | null) => lease?.bytes().cpu ?? 0;
	function letGo(lease: CapacityLease | null): void {
		bytes -= charged(lease);
		lease?.release();
	}
	function drop(manifest: Manifest): void {
		if (--manifest.holders === 0) letGo(manifest.lease);
	}
	function leave(entry: Entry): void {
		if (--entry.holders > 0) return;
		letGo(entry.lease);
		drop(entry.manifest);
	}
	/** Nobody finds it from now on. */
	function forget(slot: string, entry: Entry): void {
		if (entries.get(slot) !== entry) return;
		entries.delete(slot);
		capacity?.unregisterCache(entry.id);
		leave(entry);
	}
	function install(slot: string, entry: Entry): void {
		const old = entries.get(slot);
		if (old) forget(slot, old);
		entry.holders++;
		entries.set(slot, entry);
		capacity?.registerCache({
			id: entry.id,
			owner: OWNER,
			bytes: { gpu: 0, cpu: charged(entry.lease) },
			recomputeCostMs: RECOMPUTE_MS,
			// While it is lent, letting go of it would free nothing.
			isPinned: () => entry.holders > 1,
			frees: (gone) => {
				const { manifest, lease } = entry;
				let others = 0;
				for (const one of entries.values())
					if (one !== entry && one.manifest === manifest && gone.has(one.id)) others++;
				const last = manifest.holders === 1 + others;
				return { gpu: 0, cpu: charged(lease) + (last ? charged(manifest.lease) : 0) };
			},
			evict: () => forget(slot, entry),
		});
	}
	const reserve = (cpu: number) => {
		const lease = capacity?.reserve(OWNER, { gpu: 0, cpu }, 'reproducible-cache', RECOMPUTE_MS);
		bytes += charged(lease ?? null);
		return lease ?? null;
	};
	const resize = (lease: CapacityLease | null, cpu: number) => {
		bytes -= charged(lease);
		lease?.commit({ gpu: 0, cpu });
		bytes += charged(lease);
	};

	return {
		open(scene: OpticalScene, sheets: GatherSheets, setup: GatherSetup): KeptLitWorld {
			const born = releases;
			const own = ++serial;
			let open = true;
			/** Made when the first batch is asked for; `null` without room for it. */
			let made: { readonly manifest: Manifest; readonly world: string } | null | undefined;
			const make = () => {
				// The ids of materials are part of a landed photon, so here they are part of an object too.
				const objects: Objects = new Map(
					Array.from(worldObjects(scene, setup.surfaces), ([path, { is, min, max }]) => {
						const ids = scene.occurrences
							.get(path)!
							.materials.map((material) => material && [material.id, material.drawableId]);
						return [path, { is: `${is}|${JSON.stringify(ids)}`, min, max }];
					}),
				);
				let cpu = 0;
				for (const [path, { is }] of objects) cpu += 2 * (path.length + is.length) + OBJECT_BYTES;
				const lease = reserve(cpu);
				if (capacity && !lease) return null;
				const world = hashString128(
					JSON.stringify([
						sheets.groups,
						[...sheets.byPath.keys()].map((path) => [path, objects.get(path)?.is]),
						setup.air,
						setup.seed,
						scene.unqualified,
						scene.apertures,
					]),
				);
				return { manifest: { objects, lease, holders: 1 }, world };
			};
			const names = setup.sources.map((source) =>
				source.kind === 'distant' ? hashString128(JSON.stringify(source)) : '',
			);
			/** By the manifest that they were found against, which goes when its last batch does. */
			const clears = new WeakMap<Manifest, LitBefore['clear']>();
			return {
				loan(source, batch, visit, count) {
					// The index of a source names its draws.
					const slot = [source, batch, visit].join('|');
					if (open && made === undefined) made = make();
					const here = open ? made : null;
					const name = `${here?.world}|${names[source]}`;
					const found = here ? entries.get(slot) : undefined;
					let read = found?.world === name ? found : null;
					let before: LitBefore | null = null;
					if (read) {
						read.holders++;
						let clear = clears.get(read.manifest);
						if (!clear) {
							clear = clearOf(changedBoxes(read.manifest.objects, here!.manifest.objects));
							clears.set(read.manifest, clear);
						}
						before = { points: read.points, traced: read.traced, trail: read.trail, clear };
					}
					const most = POINT_BYTES * count;
					let lease = here ? reserve(most + litTrailBytes(count)) : null;
					const trail = here !== null && here !== undefined && (!capacity || lease !== null);
					// The solve needs the photons whether anybody may keep them or not.
					if (capacity && !lease) {
						lease = capacity.require(OWNER, { gpu: 0, cpu: most }, 'job-scratch');
						bytes += most;
					}
					if (trail) here!.manifest.holders++;
					let mine: Entry | null = null;
					let lent = true;
					const doneReading = () => {
						if (read) leave(read);
						read = null;
					};
					return {
						before,
						trail,
						keep({ points, traced, trail: went, kept }) {
							if (!lent || mine) return;
							counts.traced += traced - kept;
							counts.kept += kept;
							resize(lease, POINT_BYTES * points.length + (went ? litTrailBytes(traced) : 0));
							doneReading();
							if (!trail || !went) return;
							const { manifest } = here!;
							const id = `${OWNER}:${own}:${slot}:${counts.traced + counts.kept}`;
							mine = {
								points,
								traced,
								trail: went,
								id,
								manifest,
								world: name,
								serial: own,
								lease,
								holders: 1,
							};
							// What was let go of, or made for a later World, is not to be replaced by this.
							if (born === releases && !((entries.get(slot)?.serial ?? 0) > own))
								install(slot, mine);
						},
						close() {
							if (!lent) return;
							lent = false;
							doneReading();
							if (mine) return leave(mine);
							letGo(lease);
							if (trail) drop(here!.manifest);
						},
					};
				},
				close() {
					open = false;
					if (made) drop(made.manifest);
					made = null;
				},
			};
		},
		stats: () => ({ ...counts, bytes }),
		release(): void {
			releases++;
			for (const [slot, entry] of [...entries]) forget(slot, entry);
		},
	};
}

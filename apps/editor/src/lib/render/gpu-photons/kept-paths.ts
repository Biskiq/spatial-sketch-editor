/**
 * G4 WS10 · light paths that outlive the solve that traced them.
 *
 * Each path carries a note of the cells of a coarse grid that it came near. Whatever changes in the
 * World lies in boxes, and a path that came near none of these is the same path as before, to
 * the last bit. The others are traced again with the numbers they had, so a repaired solve
 * and a fresh one give the same light.
 */
import type { Box3 } from 'three';
import { blockBytes, repairable, type ForwardBlock } from '../g4/forward-blocks';
import type { ForwardTransportContext } from '../g4/forward-transport';
import { hashString128 } from '../g4/measure-stage';
import type { OrderedRootRange } from '../g4/measure-types';
import { ROOT, ROOT_WORDS } from '../g4/photon-records';
import { ValueHasher } from '../g4/value-hasher';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { OpticalScene } from '../optics/scene';
import type { SurfaceShading } from '../optics/types';
import { packLaunch, type NoteGrid } from './photon-pack';

type Vec3 = readonly [number, number, number];
type Note = readonly [number, number];
/** What a path can meet, object by object. */
type Objects = ReadonlyMap<string, { readonly is: string; readonly min: Vec3; readonly max: Vec3 }>;
type Kept = {
	/** Everything but the objects that its paths depend on. */
	readonly key: string;
	readonly objects: Objects;
	readonly block: ForwardBlock;
	readonly bytes: number;
};

const OWNER = 'g4-kept-paths';
const CACHE = 'kept-paths';
/** The time that they save: tracing and placing the paths of a gallery on the floor tier. */
const PATHS_COST_MS = 4000;
/** Room is asked for in pieces of this size. */
const CHUNK_BYTES = 8 * 2 ** 20;
/** Metres around a box that count as its own. */
const NEAR_M = 1e-3;

const ALL: Note = [0xffffffff, 0xffffffff];
const nameOf = ({ sourceId, replicateId, firstOrdinal, count }: OrderedRootRange) =>
	JSON.stringify([sourceId, replicateId, firstOrdinal, count]);

/** The cells of the grid that a box reaches. */
export function noteOfBox({ from, scale, cells }: NoteGrid, min: Vec3, max: Vec3): Note {
	const note: [number, number] = [0, 0];
	const cell = (c: number, at: number) =>
		Math.min(cells[c]! - 1, Math.max(0, Math.floor((at - from[c]!) * scale[c]!)));
	const lo = min.map((v, c) => cell(c, v - NEAR_M));
	const hi = max.map((v, c) => cell(c, v + NEAR_M));
	for (let z = lo[2]!; z <= hi[2]!; z++)
		for (let y = lo[1]!; y <= hi[1]!; y++)
			for (let x = lo[0]!; x <= hi[0]!; x++) {
				const bit = x + cells[0]! * (y + cells[1]! * z);
				note[bit >> 5]! |= 1 << (bit & 31);
			}
	return note;
}

function objectsOf(scene: OpticalScene, shading: ReadonlyMap<string, SurfaceShading>): Objects {
	const looks = new Map<object, string>();
	return new Map(
		Array.from(scene.occurrences, ([path, { record, materials, bounds }]) => {
			const surfaces = materials.map((material) => {
				if (!material) return '';
				const { id, drawableId, ...look } = material;
				if (!looks.has(material))
					looks.set(material, hashString128(JSON.stringify([look, shading.get(drawableId ?? id)])));
				return looks.get(material)!;
			});
			const { min, max }: Box3 = bounds;
			return [
				path,
				{
					is: [record.mesh, ...record.world, ...surfaces].join(),
					min: min.toArray(),
					max: max.toArray(),
				},
			];
		}),
	);
}

/** The cells where two Worlds differ. */
function changes(before: Objects, now: Objects, grid: NoteGrid): Note {
	let [low, high] = [0, 0];
	const add = (objects: Objects, others: Objects) => {
		for (const [path, { is, min, max }] of objects) {
			if (others.get(path)?.is === is) continue;
			const note = noteOfBox(grid, min, max);
			low |= note[0];
			high |= note[1];
		}
	};
	add(before, now);
	add(now, before);
	return [low, high];
}

/** All that the paths of a source follow from, besides the objects of the World. */
function keyOf(ctx: ForwardTransportContext, grid: NoteGrid): string {
	const { rows } = packLaunch([ctx], []);
	const hasher = new ValueHasher();
	hasher.uints(new Uint32Array(rows.buffer, rows.byteOffset, rows.length));
	hasher.text(
		JSON.stringify([
			ctx.limits,
			ctx.pathBudget,
			ctx.launchGuide!.boxes.map(({ occurrencePath }) => occurrencePath),
			[...(ctx.casterOccurrencePaths ?? [])].sort(),
			[...(ctx.gatheredSheets ?? [])].sort(),
			ctx.spectral,
			grid,
		]),
	);
	return hasher.digest();
}

/** Cells that lie alike share a name and a number after it, and which is which may change. */
function nameKnower(names: readonly string[]) {
	const known = new Set(names);
	return (name: string) => {
		if (!known.has(name)) return false;
		const cell = name.split(':', 1)[0]!;
		return !cell.includes('.') && !known.has(`${cell}.1`);
	};
}

export function createKeptPaths(capacity?: OpticalCapacity) {
	const kept = new Map<string, Kept>();
	let bytes = 0;
	let lease: CapacityLease | null = null;
	let charging = false;
	const release = () => {
		kept.clear();
		bytes = 0;
		if (!lease) return;
		capacity!.unregisterCache(CACHE);
		lease.release();
		lease = null;
	};
	const charged = () => ({ gpu: 0, cpu: CHUNK_BYTES * Math.ceil(bytes / CHUNK_BYTES) });
	/** Asks for room for what is held; false when there is none. */
	const charge = (): boolean => {
		if (!capacity) return true;
		const wanted = charged();
		if (lease?.bytes().cpu === wanted.cpu) return true;
		charging = true;
		const fits = lease
			? lease.resize(wanted)
			: (lease = capacity.reserve(OWNER, wanted, 'reproducible-cache', PATHS_COST_MS)) !== null;
		charging = false;
		if (!fits) return false;
		capacity.unregisterCache(CACHE);
		capacity.registerCache({
			id: CACHE,
			owner: OWNER,
			bytes: wanted,
			recomputeCostMs: PATHS_COST_MS,
			evict: release,
			// What asks for room must not lose what it asks it for.
			isPinned: () => charging,
		});
		return true;
	};
	const drop = (name: string) => {
		bytes -= kept.get(name)?.bytes ?? 0;
		kept.delete(name);
	};

	return {
		release,
		bytes: () => bytes,
		/** The paths of one solve. */
		open(input: {
			readonly scene: OpticalScene;
			readonly contexts: readonly ForwardTransportContext[];
			readonly grid: NoteGrid;
		}) {
			const { scene, contexts, grid } = input;
			const objects = objectsOf(scene, contexts[0]!.shading);
			const keys = new Map(contexts.map((ctx) => [ctx.source.sourceId, keyOf(ctx, grid)]));
			const { domain } = contexts[0]!;
			const isLeaf = nameKnower(domain.listLeafIds());
			const domains = new Set(domain.listDomainKeys());
			const notes = new Map<Objects, Note>();
			let room = true;
			return {
				/** An earlier block of these roots, and which of them have to be traced again. */
				find(range: OrderedRootRange): { block: ForwardBlock; stale: Uint8Array } | null {
					const entry = kept.get(nameOf(range));
					if (!entry || entry.key !== keys.get(range.sourceId)) return null;
					const { roots, prepared } = repairable(entry.block)!;
					let note = notes.get(entry.objects);
					if (!note) notes.set(entry.objects, (note = changes(entry.objects, objects, grid)));
					const stale = new Uint8Array(range.count);
					for (let i = 0; i < range.count; i++) {
						const at = i * ROOT_WORDS + ROOT.note;
						const [low, high] = [roots.words[at]!, roots.words[at + 1]!];
						const always = low === ALL[0] && high === ALL[1];
						if (always || low & note[0] || high & note[1]) stale[i] = 1;
					}
					for (const [light, knows] of [
						[prepared.leaves, isLeaf],
						[prepared.domains, (name: string) => domains.has(name)],
					] as const) {
						const gone = light.names.map((name) => !knows(name));
						if (!gone.includes(true)) continue;
						for (let i = 0, k = 0; i < range.count; i++)
							for (; k < light.ends[i]!; k++) if (gone[light.place[k]!]) stale[i] = 1;
					}
					return { block: entry.block, stale };
				},
				keep(range: OrderedRootRange, block: ForwardBlock): void {
					const name = nameOf(range);
					drop(name);
					if (!room || !repairable(block)) return;
					const size = blockBytes(block);
					kept.set(name, { key: keys.get(range.sourceId)!, objects, block, bytes: size });
					bytes += size;
					if (charge()) return;
					room = false;
					drop(name);
				},
			};
		},
	};
}

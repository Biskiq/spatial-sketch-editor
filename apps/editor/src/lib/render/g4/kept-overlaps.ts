/**
 * WS10 · which cells lie under which patches, kept while both stay the same.
 *
 * Light that falls on the cells is handed to the patches by the area they share. Neither a lamp nor the
 * sky changes these areas, so after such an edit they need no second look. After an edit that moves
 * something, the charts it left alone have the same cells and patches, and keep what was found there.
 */
import type { PatchSet } from '../diffuse/exchange';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { Polygon2 } from './chart-geometry';
import type { ReceiverChart, ReceiverMesh } from './receiver-coverage';
import type { V1PatchChartBinding } from './receiver-v1-geometry';

/** Shared areas of the patches (rows) and the pieces of cells (columns) of one support entry. */
export type Overlap = {
	readonly patchIds: readonly string[];
	readonly fragmentIds: readonly string[];
	readonly rowOffsets: ArrayLike<number>;
	readonly columnIndices: ArrayLike<number>;
	readonly areasM2: ArrayLike<number>;
	/** Largest gap between the area of a patch, or of a piece, and the sum of its shares. */
	readonly rowError: number;
	readonly columnError: number;
	/** The pieces of patches that it is about. */
	readonly patches: readonly { readonly patchId: string; readonly polygon: Polygon2 }[];
};

/** A patch on its chart. */
export type ChartPatch = {
	readonly binding: V1PatchChartBinding;
	readonly polygons: readonly Polygon2[];
};

/** The material under each cell of a chart, and the patches that say so. */
export type ChartMaterials = {
	readonly patches: readonly ChartPatch[];
	readonly materials: readonly string[];
};

export const samePolygons = (a: readonly Polygon2[], b: readonly Polygon2[]) =>
	a.length === b.length &&
	a.every(
		(polygon, i) =>
			polygon === b[i] ||
			(polygon.length === b[i]!.length &&
				polygon.every(([u, v], k) => u === b[i]![k]![0] && v === b[i]![k]![1])),
	);

const samePatches = (a: Overlap['patches'], b: Overlap['patches']) =>
	a.length === b.length &&
	a.every(({ patchId }, i) => patchId === b[i]!.patchId) &&
	samePolygons(
		a.map(({ polygon }) => polygon),
		b.map(({ polygon }) => polygon),
	);

/** Whether the same patches lie on a chart, by all that a cell is matched to them with. */
const sameChartPatches = (a: readonly ChartPatch[], b: readonly ChartPatch[]) =>
	a.length === b.length &&
	a.every((one, i) => {
		const [mine, other] = [one.binding, b[i]!.binding];
		return (
			mine === other ||
			(mine.patchKey === other.patchKey &&
				mine.material === other.material &&
				mine.path === other.path &&
				mine.side === other.side &&
				mine.component === other.component &&
				mine.barrierGroup === other.barrierGroup &&
				samePolygons(one.polygons, b[i]!.polygons))
		);
	});

/**
 * What one build of patch light finds and makes. Nobody else finds any of it before `keep`, and all that
 * it took from earlier Worlds stays charged until `close`, whatever becomes of them in the meantime.
 */
export type Overlaps = {
	overlapOf(entry: object, patches: Overlap['patches']): Overlap | undefined;
	addOverlap(entry: object, overlap: Overlap): void;
	materialsOf(chart: ReceiverChart, patches: readonly ChartPatch[]): readonly string[] | undefined;
	addMaterials(chart: ReceiverChart, materials: ChartMaterials): void;
	/** Leaves all of it to later builds, unless some of it had no room. For a build that is whole. */
	keep(): void;
	/** Ends the build. What was not kept is forgotten. */
	close(): void;
};

export type KeptOverlaps = {
	open(mesh: ReceiverMesh, set: PatchSet, bindings: readonly V1PatchChartBinding[]): Overlaps;
	/** `bytes` counts what several Worlds share once; `taken` and `made` count over all builds. */
	stats(): {
		readonly worlds: number;
		readonly bytes: number;
		readonly taken: number;
		readonly made: number;
	};
	release(): void;
};

const OWNER = 'g4-kept-overlaps';
/** The time that those of a World save on the floor tier, and what they take there. */
const COST_MS = 1000;
const WORLD_BYTES = 2 ** 23;
const ID_BYTES = 80;
/** A piece of a patch and its outline of three or four points. */
const PIECE_BYTES = 400;

const overlapBytes = ({ patchIds, fragmentIds, rowOffsets, columnIndices, areasM2 }: Overlap) =>
	PIECE_BYTES * patchIds.length +
	ID_BYTES * (patchIds.length + fragmentIds.length) +
	8 * (rowOffsets.length + columnIndices.length + areasM2.length);
const materialBytes = ({ patches, materials }: ChartMaterials) =>
	8 * materials.length +
	patches.reduce((sum, { polygons }) => sum + PIECE_BYTES * (1 + polygons.length), 0);

/** The present World and the one before the last edit, which an undo brings back. */
const WORLDS = 2;

/** By support entry and by chart. These may go before the areas do, so they are not held. */
type Found = {
	readonly overlaps: WeakMap<object, Overlap>;
	readonly materials: WeakMap<ReceiverChart, ChartMaterials>;
	/** Everything that it keeps alive. */
	readonly parts: Set<object>;
};
const nothing = (): Found => ({
	overlaps: new WeakMap(),
	materials: new WeakMap(),
	parts: new Set(),
});

type World = Found & {
	readonly id: string;
	readonly mesh: WeakRef<ReceiverMesh>;
	readonly bindings: WeakRef<readonly V1PatchChartBinding[]>;
	/** The bindings say where they lie, so their names tell sets apart. */
	readonly patches: readonly string[];
};

export function createKeptOverlaps(capacity: OpticalCapacity): KeptOverlaps {
	/** The latest used comes last. */
	let worlds: World[] = [];
	let serial = 0;
	let released = 0;
	const counts = { taken: 0, made: 0 };
	/** Whatever a World or a build holds: its bytes, and how many hold it. */
	const live = new Map<object, { readonly bytes: number; holders: number }>();
	let bytes = 0;
	/** Pays for all that is live, once. */
	let lease: CapacityLease | null = null;

	function pay(): void {
		if (bytes > 0) lease?.commit({ gpu: 0, cpu: bytes });
		else {
			lease?.release();
			lease = null;
		}
	}
	/** Makes room for more, and charges it. What saves less for its bytes goes for it. */
	function admit(more: number): boolean {
		const saves = (COST_MS * more) / WORLD_BYTES;
		const room = capacity.reserve(OWNER, { gpu: 0, cpu: more }, 'reproducible-cache', saves);
		if (!room) return false;
		if (lease) room.release();
		else lease = room;
		return true;
	}
	/** Another holder of a part; `false` without room for one that is new. */
	function hold(part: object, size: number): boolean {
		const known = live.get(part);
		if (known) {
			known.holders++;
			return true;
		}
		if (!admit(size)) return false;
		live.set(part, { bytes: size, holders: 1 });
		bytes += size;
		pay();
		return true;
	}
	function drop(parts: Iterable<object>): void {
		for (const part of parts) {
			const known = live.get(part)!;
			if (--known.holders > 0) continue;
			live.delete(part);
			bytes -= known.bytes;
		}
		pay();
	}
	const forget = (world: World) => {
		if (!worlds.includes(world)) return;
		worlds = worlds.filter((other) => other !== world);
		capacity.unregisterCache(world.id);
		drop(world.parts);
	};
	/** What the present World does not read makes way for any work. */
	const offer = (world: World, yields: boolean) =>
		capacity.registerCache({
			id: world.id,
			owner: OWNER,
			bytes: {
				gpu: 0,
				cpu: [...world.parts].reduce((sum, part) => sum + live.get(part)!.bytes, 0),
			},
			recomputeCostMs: COST_MS,
			yields,
			frees: (gone) => {
				const others = worlds.filter(({ id }) => id !== world.id && gone.has(id));
				let cpu = 0;
				for (const part of world.parts) {
					const { bytes: own, holders } = live.get(part)!;
					if (holders === 1 + others.filter(({ parts }) => parts.has(part)).length) cpu += own;
				}
				return { gpu: 0, cpu };
			},
			evict: () => forget(world),
		});

	return {
		open(mesh, set, bindings) {
			const same = worlds.find(
				(one) =>
					one.mesh.deref() === mesh &&
					one.bindings.deref() === bindings &&
					one.patches.length === set.patches.length &&
					one.patches.every((key, i) => key === set.patches[i]!.key),
			);
			if (same) worlds = [...worlds.filter((one) => one !== same), same];
			for (const one of worlds) offer(one, one !== same);
			const own = nothing();
			const born = released;
			let whole = true;
			let open = true;
			const add = (part: object, size: number): boolean => {
				if (!open || own.parts.has(part)) return open;
				if (!hold(part, size)) return (whole = false);
				own.parts.add(part);
				return true;
			};
			/** The latest of the Worlds that has it. */
			const earlier = <T>(find: (world: World) => T | undefined): T | undefined => {
				for (let i = worlds.length - 1; i >= 0; i--) {
					const found = find(worlds[i]!);
					if (found) return found;
				}
				return undefined;
			};
			return {
				overlapOf(entry, patches) {
					const found =
						own.overlaps.get(entry) ??
						earlier(({ overlaps }) => {
							const known = overlaps.get(entry);
							return known && samePatches(known.patches, patches) ? known : undefined;
						});
					if (!found) return undefined;
					counts.taken++;
					if (add(found, overlapBytes(found))) own.overlaps.set(entry, found);
					return found;
				},
				addOverlap(entry, overlap) {
					counts.made++;
					if (add(overlap, overlapBytes(overlap))) own.overlaps.set(entry, overlap);
				},
				materialsOf(chart, patches) {
					const found =
						own.materials.get(chart) ??
						earlier(({ materials }) => {
							const known = materials.get(chart);
							return known && sameChartPatches(known.patches, patches) ? known : undefined;
						});
					if (!found) return undefined;
					if (add(found, materialBytes(found))) own.materials.set(chart, found);
					return found.materials;
				},
				addMaterials(chart, materials) {
					if (add(materials, materialBytes(materials))) own.materials.set(chart, materials);
				},
				keep() {
					if (!open || !whole || born !== released) return;
					const patches = set.patches.map(({ key }) => key);
					if (!add(patches, ID_BYTES * patches.length)) return;
					const world: World = {
						...own,
						id: `${OWNER}:${serial++}`,
						mesh: new WeakRef(mesh),
						bindings: new WeakRef(bindings),
						patches,
					};
					// The build held them; now the World does.
					open = false;
					if (same) forget(same);
					worlds.push(world);
					offer(world, false);
					while (worlds.length > WORLDS) forget(worlds[0]!);
				},
				close() {
					if (!open) return;
					open = false;
					drop(own.parts);
				},
			};
		},
		stats: () => ({ worlds: worlds.length, bytes, ...counts }),
		release() {
			released++;
			for (const one of [...worlds]) forget(one);
		},
	};
}

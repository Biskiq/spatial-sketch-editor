/**
 * WS10 · which cells lie under which patches, kept while both stay the same.
 *
 * Light that falls on the cells is handed to the patches by the area they share. Neither a lamp nor the
 * sky changes these areas, so after such an edit they need no second look.
 */
import type { PatchSet } from '../diffuse/exchange';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { ReceiverMesh } from './receiver-coverage';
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
};

/** What two objects share; whoever finds nothing here adds it. */
export type Overlaps = {
	readonly entries: Map<object, Overlap>;
	/** The material under each leaf, in order of the ids. */
	materials: readonly string[] | null;
};

export type KeptOverlaps = {
	open(mesh: ReceiverMesh, set: PatchSet, bindings: readonly V1PatchChartBinding[]): Overlaps;
	/** Charge what was added. Without room it is forgotten. */
	keep(overlaps: Overlaps): void;
	release(): void;
};

const OWNER = 'g4-kept-overlaps';
/** The time that they save on the floor tier. */
const COST_MS = 1000;
const ID_BYTES = 80;

const bytesOf = ({ entries, materials }: Overlaps) => {
	let bytes = 8 * (materials?.length ?? 0);
	for (const { patchIds, fragmentIds, rowOffsets, columnIndices, areasM2 } of entries.values())
		bytes +=
			ID_BYTES * (patchIds.length + fragmentIds.length) +
			8 * (rowOffsets.length + columnIndices.length + areasM2.length);
	return bytes;
};

export function createKeptOverlaps(capacity: OpticalCapacity): KeptOverlaps {
	let held: {
		readonly mesh: WeakRef<ReceiverMesh>;
		/** The bindings say where they lie, so their names tell sets apart. */
		readonly patches: readonly string[];
		readonly bindings: WeakRef<readonly V1PatchChartBinding[]>;
		readonly overlaps: Overlaps;
	} | null = null;
	let lease: CapacityLease | null = null;
	const release = () => {
		held = null;
		if (!lease) return;
		capacity.unregisterCache(OWNER);
		lease.release();
		lease = null;
	};
	return {
		open(mesh, set, bindings) {
			if (
				held?.mesh.deref() === mesh &&
				held.bindings.deref() === bindings &&
				held.patches.length === set.patches.length &&
				held.patches.every((key, i) => key === set.patches[i]!.key)
			)
				return held.overlaps;
			release();
			const overlaps: Overlaps = { entries: new Map(), materials: null };
			held = {
				mesh: new WeakRef(mesh),
				patches: set.patches.map(({ key }) => key),
				bindings: new WeakRef(bindings),
				overlaps,
			};
			return overlaps;
		},
		keep(overlaps) {
			if (lease || held?.overlaps !== overlaps) return;
			const bytes = { gpu: 0, cpu: bytesOf(overlaps) };
			lease = capacity.reserve(OWNER, bytes, 'reproducible-cache', COST_MS);
			if (!lease) return release();
			capacity.registerCache({
				id: OWNER,
				owner: OWNER,
				bytes,
				recomputeCostMs: COST_MS,
				evict: release,
			});
		},
		release,
	};
}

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

/** What two objects share; whoever finds nothing here adds it. */
export type Overlaps = {
	readonly entries: Map<object, Overlap>;
	readonly materials: Map<ReceiverChart, ChartMaterials>;
	/** Those of earlier Worlds, for the charts that are the same. */
	before: readonly Overlaps[];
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

/** What is known of a support entry under these patches, of this World or an earlier one. */
export function overlapOf(
	{ entries, before }: Overlaps,
	entry: object,
	patches: Overlap['patches'],
): Overlap | undefined {
	const own = entries.get(entry);
	if (own) return own;
	const same = before
		.map((earlier) => earlier.entries.get(entry))
		.find((overlap) => overlap && samePatches(overlap.patches, patches));
	if (!same) return undefined;
	const now = { ...same, patches };
	entries.set(entry, now);
	return now;
}

/** The same for the materials of a chart. */
export function materialsOf(
	{ materials, before }: Overlaps,
	chart: ReceiverChart,
	patches: readonly ChartPatch[],
): readonly string[] | undefined {
	const own = materials.get(chart);
	if (own) return own.materials;
	const same = before
		.map((earlier) => earlier.materials.get(chart))
		.find((found) => found && sameChartPatches(found.patches, patches));
	if (same) materials.set(chart, { patches, materials: same.materials });
	return same?.materials;
}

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
/** A piece of a patch and its outline of three or four points. */
const PIECE_BYTES = 400;

const bytesOf = ({ entries, materials }: Overlaps) => {
	let bytes = 0;
	for (const own of materials.values()) bytes += 8 * (own.materials.length + own.patches.length);
	for (const { patchIds, fragmentIds, rowOffsets, columnIndices, areasM2 } of entries.values())
		bytes +=
			// Names are those of `patchIds`; the outlines are those of the bindings' targets.
			PIECE_BYTES * patchIds.length +
			ID_BYTES * (patchIds.length + fragmentIds.length) +
			8 * (rowOffsets.length + columnIndices.length + areasM2.length);
	return bytes;
};

/** The present World and the one before the last edit, which an undo brings back. */
const WORLDS = 2;

type Held = {
	readonly mesh: WeakRef<ReceiverMesh>;
	/** The bindings say where they lie, so their names tell sets apart. */
	readonly patches: readonly string[];
	readonly bindings: WeakRef<readonly V1PatchChartBinding[]>;
	readonly overlaps: Overlaps;
	readonly id: string;
	lease: CapacityLease | null;
};

export function createKeptOverlaps(capacity: OpticalCapacity): KeptOverlaps {
	/** The latest used comes last. */
	let held: Held[] = [];
	let serial = 0;
	const drop = (one: Held) => {
		held = held.filter((other) => other !== one);
		if (!one.lease) return;
		capacity.unregisterCache(one.id);
		one.lease.release();
		one.lease = null;
	};
	/** What the present World does not read makes way for any work. */
	const charge = (one: Held, yields: boolean) => {
		if (!one.lease) return;
		capacity.registerCache({
			id: one.id,
			owner: OWNER,
			bytes: one.lease.bytes(),
			recomputeCostMs: COST_MS,
			yields,
			evict: () => drop(one),
		});
	};
	return {
		open(mesh, set, bindings) {
			for (const one of held) if (!one.mesh.deref() || !one.bindings.deref()) drop(one);
			const found = held.find(
				(one) =>
					one.mesh.deref() === mesh &&
					one.bindings.deref() === bindings &&
					one.patches.length === set.patches.length &&
					one.patches.every((key, i) => key === set.patches[i]!.key),
			);
			for (const one of held) charge(one, one !== found);
			if (found) {
				held = [...held.filter((one) => one !== found), found];
				return found.overlaps;
			}
			const before = held.map((one) => Object.assign(one.overlaps, { before: [] })).reverse();
			while (held.length >= WORLDS) drop(held[0]!);
			const overlaps: Overlaps = { entries: new Map(), materials: new Map(), before };
			held.push({
				mesh: new WeakRef(mesh),
				patches: set.patches.map(({ key }) => key),
				bindings: new WeakRef(bindings),
				overlaps,
				id: `${OWNER}:${serial++}`,
				lease: null,
			});
			return overlaps;
		},
		keep(overlaps) {
			overlaps.before = [];
			const one = held.find((other) => other.overlaps === overlaps);
			if (!one || one.lease) return;
			const bytes = { gpu: 0, cpu: bytesOf(overlaps) };
			one.lease = capacity.reserve(OWNER, bytes, 'reproducible-cache', COST_MS);
			if (!one.lease) return drop(one);
			charge(one, false);
		},
		release() {
			for (const one of held) drop(one);
		},
	};
}

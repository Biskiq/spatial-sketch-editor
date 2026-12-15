/**
 * Byte ledger of one D1 update in the optical worker.
 *
 * `retained` is what the engine holds after the update: operator, solution,
 * exchange and shadow records, receiver rows and their compressed gather, every
 * retained display level's rays, and the patch geometry those records index
 * (current set plus any older set a display level still holds; shared patch
 * objects counted once). `peak` adds the previous epoch's retained state, which
 * stays alive until this update replaces it (old/new coexistence), and an upper
 * bound on this update's scratch vectors. `transfer` is the display product the
 * worker moves (not copies) to the main thread. Typed arrays are exact; JS object
 * overhead (keys, maps, small vectors) is the stated per-entry estimate.
 */
import type { DisplayLevel, DisplayProduct } from './display';
import type { PatchGeometry } from './patches';
import type { PatchSet } from './exchange';
import type { RayRow } from './exchange';
import type { ShadowRow } from './sources';
import { rowBytes, shadowBytes } from './retention';

/** Estimated JS overhead per patch (key/path strings, vectors, map entries). */
export const PATCH_OVERHEAD = 256;
/** Estimated JS overhead per display point (key string, origin, map entry). */
export const POINT_OVERHEAD = 96;
/** Scratch Float64 words per patch (solve, balance, source and gather vectors). */
const SCRATCH_PER_PATCH = 34;

export type MemoryLedger = {
	operator: number;
	solution: number;
	/** D2 hierarchy, compression cuts and cached factorizations. */
	multigrid: number;
	exchange: number;
	shadows: number;
	receivers: number;
	display: Partial<Record<DisplayLevel, number>>;
	geometry: number;
	/** D4 response/factor cache bytes (shared assemblies). */
	assembly: number;
	retained: number;
	scratch: number;
	previous: number;
	peak: number;
	transfer: number;
};

type Retained = {
	set: PatchSet;
	rows: readonly RayRow[];
	shadows: Map<string, ShadowRow[]>;
	receivers: Iterable<{ row: RayRow; shadows: Map<string, ShadowRow> }>;
	operator: { bytes: number };
	x: Float64Array;
	display: Map<
		DisplayLevel,
		{
			state: {
				points: Map<
					string,
					{
						indices: Int32Array;
						target: Int32Array;
						distance: Float32Array;
						transmission: Map<number, unknown>;
					}
				>;
				set: PatchSet | null;
			};
			set: PatchSet;
		}
	>;
};

function patchBytes(patch: PatchGeometry): number {
	return (
		patch.triangles.byteLength + patch.normals.byteLength + patch.faces.byteLength + PATCH_OVERHEAD
	);
}

/** Retained bytes of one engine state (gather compression passed separately). */
export function retainedBytes(
	state: Retained,
	gatherBytes = 0,
	multigridBytes = 0,
): Omit<MemoryLedger, 'scratch' | 'previous' | 'peak' | 'transfer'> {
	let exchange = 0;
	for (const row of state.rows) exchange += rowBytes(row);
	let shadows = 0;
	for (const list of state.shadows.values()) for (const row of list) shadows += shadowBytes(row);
	let receivers = gatherBytes;
	for (const g of state.receivers) {
		receivers += rowBytes(g.row);
		for (const s of g.shadows.values()) receivers += shadowBytes(s);
	}
	const patches = new Set<PatchGeometry>(state.set.patches);
	const display: MemoryLedger['display'] = {};
	for (const [level, kept] of state.display) {
		let bytes = 0;
		for (const rays of kept.state.points.values())
			bytes +=
				rays.indices.byteLength +
				rays.target.byteLength +
				rays.distance.byteLength +
				16 * rays.transmission.size +
				POINT_OVERHEAD;
		display[level] = bytes;
		for (const set of [kept.set, kept.state.set])
			if (set) for (const p of set.patches) patches.add(p);
	}
	let geometry = 0;
	for (const p of patches) geometry += patchBytes(p);
	const operator = state.operator.bytes;
	const solution = state.x.byteLength;
	const retained =
		operator +
		solution +
		multigridBytes +
		exchange +
		shadows +
		receivers +
		geometry +
		Object.values(display).reduce((a, b) => a + b, 0);
	return {
		operator,
		solution,
		multigrid: multigridBytes,
		exchange,
		shadows,
		receivers,
		display,
		geometry,
		assembly: 0,
		retained,
	};
}

export function memoryLedger(
	next: Retained,
	gatherBytes: number,
	previous: number,
	product: DisplayProduct | null,
	multigridBytes = 0,
): MemoryLedger {
	const held = retainedBytes(next, gatherBytes, multigridBytes);
	const n = next.set.patches.length;
	const points = product?.stats.points ?? 0;
	const scratch = 8 * (SCRATCH_PER_PATCH * n + (product?.components ? 12 : 3) * points);
	const transfer = product
		? product.irradiance.byteLength + (product.surface?.values.byteLength ?? 0)
		: 0;
	return {
		...held,
		scratch,
		previous,
		peak: previous + held.retained + scratch + transfer,
		transfer,
	};
}

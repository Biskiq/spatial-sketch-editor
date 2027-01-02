/**
 * Byte ledger of one D1 update in the optical worker.
 *
 * `retained` is what the engine holds after the update: operator, solution,
 * exchange and shadow records, receiver rows and their compressed gather, every
 * retained display level's rays and settled-direct samples, and the patch geometry those records index
 * (current set plus any older set a display level still holds; arrays shared by
 * patch objects counted once). `peak` adds the previous epoch's retained state
 * that the next does not share (records are copy-on-write across epochs), which
 * stays alive until this update replaces it (old/new coexistence), and an upper
 * bound on this update's scratch vectors. `transfer` is the display product the
 * worker moves (not copies) to the main thread. Typed arrays are exact; JS object
 * overhead (keys, maps, small vectors) is the stated per-entry estimate.
 */
import { drainSteps } from '../optics/cooperative';
import { keptArrays } from './kept-links';
import { keptWays } from './resident-exchange';
import type { RaySums } from './resident-rays';
import { type DirectRow, directBytes } from './direct';
import type { DisplayLevel, DisplayProduct, DisplayState } from './display';
import type { PatchGeometry } from './patches';
import type { PatchSet } from './exchange';
import type { RayRow } from './exchange';
import type { ShadowRow } from './sources';

/** Estimated JS overhead per patch (key/path strings, vectors, map entries). */
export const PATCH_OVERHEAD = 256;
/** Estimated JS overhead per display point (key string, origin, map entry). */
export const POINT_OVERHEAD = 96;
/** Scratch Float64 words per patch (solve, balance, source and gather vectors). */
const SCRATCH_PER_PATCH = 34;

/**
 * Calibrated physical/modeled ratio from WS5-inventory (docs/qa/g4-stage-6b/ws5-inventory):
 * Cabinet 3.31×, Hall 1.79×, Grand Hall 1.67×, Exhibition 1.71–1.73×.
 * Used for preflight envelopes and calibrated ledger charging while keeping
 * `retained` and `peak` unchanged for existing I2 comparisons.
 */
export const D1_PHYSICAL_AMPLIFICATION_DEFAULT = 2.0;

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
	/**
	 * Stage 3a D1-owned per-update caustic RHS/incident/readback buffers.
	 * Counted in `peak`, not `retained`: the engine does not keep them across updates.
	 */
	caustic: number;
	retained: number;
	scratch: number;
	previous: number;
	peak: number;
	transfer: number;
	/** Optional WS5 calibrated physical estimates (retained × amplification). */
	calibratedRetained?: number;
	calibratedPeak?: number;
};

/**
 * Reserve-before-dispatch preflight envelope for one D1 update (C10, R9).
 * Uses the previous known retained/peak when available, or a conservative
 * patch/point-based estimate scaled by `amplification`.
 */
export function preflightDiffuseEnvelope(input: {
	readonly previousRetainedBytes?: number;
	readonly previousPeakBytes?: number;
	readonly estimatedPatches?: number;
	readonly displayPoints?: number;
	readonly level?: DisplayLevel;
	readonly amplification?: number;
}): { readonly retainedBytes: number; readonly peakBytes: number } {
	const amp = Math.max(1, input.amplification ?? D1_PHYSICAL_AMPLIFICATION_DEFAULT);
	if (input.previousPeakBytes !== undefined && input.previousPeakBytes > 0) {
		const retained = Math.max(0, input.previousRetainedBytes ?? input.previousPeakBytes);
		const growth = input.level === 'fine' ? 1.25 : 1.0;
		return {
			retainedBytes: Math.ceil(retained * growth * amp),
			peakBytes: Math.ceil(Math.max(input.previousPeakBytes, retained) * growth * amp),
		};
	}
	const patches = Math.max(1, input.estimatedPatches ?? 256);
	const points = Math.max(0, input.displayPoints ?? 0);
	const levelBytes = input.level === 'fine' ? points * 256 : points * 96;
	const base = patches * (PATCH_OVERHEAD + 8 * SCRATCH_PER_PATCH + 512) + levelBytes;
	return {
		retainedBytes: Math.ceil(base * amp),
		peakBytes: Math.ceil(base * 1.5 * amp),
	};
}

type Retained = {
	set: PatchSet;
	rows: readonly RayRow[];
	exchange?: import('./resident-exchange').ResidentExchange | null;
	shadows: Map<string, ShadowRow[]>;
	lamps?: import('./resident-shadows').ResidentShadows | null;
	receivers: Iterable<{ row: RayRow; shadows: Map<string, ShadowRow> }>;
	operator: { bytes: number };
	x: Float64Array;
	matte: Float64Array;
	display: Map<
		DisplayLevel,
		{
			state: {
				points: Map<
					string,
					{
						indices: Uint16Array;
						target: Int16Array | Int32Array;
						distance: Float32Array;
						transmission: Map<number, unknown>;
						direct: Map<string, DirectRow>;
					}
				>;
				set: PatchSet | null;
				recorded?: DisplayState['recorded'];
				unfinished?: DisplayState['unfinished'];
				resident?: DisplayState['resident'];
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

type Category = 'exchange' | 'shadows' | 'receivers' | 'geometry' | 'operator' | 'solution';
type Held = Partial<Record<DisplayLevel, number>> & Record<Category, number>;

/** Two colours and their names. */
export const RECEIVED_BYTES = 96;
/** What rays on the device add up to: the host holds that, and a name for each chunk. */
export const sumsBytes = ({ seats, hits, through, open, dimmed }: RaySums) =>
	seats.byteLength +
	hits.byteLength +
	(through === hits ? 0 : through.byteLength) +
	open.byteLength +
	48 * dimmed.length +
	POINT_OVERHEAD;

/** Allocations between two pauses. */
const VISIT_STEP = 1024;

/**
 * Every retained allocation of a state once, by the object that owns its bytes:
 * a record array, a patch's triangle array (repainted copies share it), the
 * operator, the solution and one display point.
 */
function* visitHeld(
	state: Retained,
	tell: (key: object, bytes: number, category: Category | DisplayLevel) => void,
): Generator<void, void, void> {
	let since = 0;
	const visit: typeof tell = (key, bytes, category) => {
		since++;
		tell(key, bytes, category);
	};
	const due = () => since >= VISIT_STEP && ((since = 0), true);
	const ray = (row: RayRow, category: Category) => {
		for (const a of [
			row.target,
			row.distance,
			row.origin,
			row.direction,
			row.transmission,
			row.chord,
			row.chordSpectral,
			row.spectralChord,
			row.weight,
		])
			visit(a, a.byteLength, category);
	};
	const shadow = (row: ShadowRow, category: Category) => {
		for (const a of [row.start, row.end, row.value, row.uncertain])
			if (a) visit(a, a.byteLength, category);
		if (row.g4Owned) visit(row.g4Owned, row.g4Owned.byteLength, category);
		if (row.caster)
			visit(
				row.caster,
				row.caster.reduce((n, tag) => n + 2 * tag.length + 2, 0),
				category,
			);
	};
	for (const row of state.rows) {
		ray(row, 'exchange');
		if (due()) yield;
	}
	const summed = (sums: RaySums) => {
		visit(sums, sumsBytes(sums), 'exchange');
		const ways = keptWays(sums);
		if (ways) visit(ways, ways.byteLength, 'exchange');
	};
	for (const { chunks } of state.exchange?.rows ?? []) {
		for (const { sums } of chunks) summed(sums);
		if (due()) yield;
	}
	// Exchanges before this one, which an undo finds again, still name the sums that they are of.
	for (const kept of [...(state.exchange?.links ?? []), ...(state.exchange?.doubts ?? [])]) {
		for (const own of keptArrays(kept)) visit(own, own.byteLength, 'exchange');
		for (const chunks of kept.from.sums) {
			for (const sums of chunks) summed(sums);
			if (due()) yield;
		}
	}
	for (const list of state.shadows.values()) {
		for (const row of list) shadow(row, 'shadows');
		if (due()) yield;
	}
	for (const { received } of state.lamps?.lamps.values() ?? [])
		for (const one of received) {
			visit(one, RECEIVED_BYTES + sumsBytes(one.sums), 'shadows');
			if (due()) yield;
		}
	for (const g of state.receivers) {
		ray(g.row, 'receivers');
		for (const s of g.shadows.values()) shadow(s, 'receivers');
		if (due()) yield;
	}
	const patch = (p: PatchGeometry) => visit(p.triangles, patchBytes(p), 'geometry');
	for (const p of state.set.patches) {
		patch(p);
		if (due()) yield;
	}
	for (const [level, kept] of state.display) {
		for (const rays of [
			...kept.state.points.values(),
			...(kept.state.unfinished?.values() ?? []),
		]) {
			// Direction indices are shared by every point of one hemisphere.
			visit(rays.indices, rays.indices.byteLength, level);
			visit(
				rays.target,
				rays.target.byteLength +
					rays.distance.byteLength +
					16 * rays.transmission.size +
					POINT_OVERHEAD,
				level,
			);
			// Each light's direct row under its own key: a light-only edit shares
			// the targets copy-on-write while old and new direct rows coexist.
			for (const row of rays.direct.values()) visit(row, directBytes(row), level);
			if (due()) yield;
		}
		// The rays themselves are on the device, whose ledger has them; the host names their points.
		const { resident } = kept.state;
		if (resident) visit(resident.rays, POINT_OVERHEAD * resident.rays.points, level);
		for (const rows of resident?.direct.values() ?? [])
			for (const row of rows.values()) {
				visit(row, directBytes(row), level);
				if (due()) yield;
			}
		for (const recorded of kept.state.recorded?.points.values() ?? []) {
			visit(
				recorded,
				recorded.values.byteLength +
					recorded.direct.byteLength +
					(recorded.parts?.byteLength ?? 0) +
					POINT_OVERHEAD,
				level,
			);
			if (due()) yield;
		}
		for (const set of [kept.set, kept.state.set])
			for (const p of set?.patches ?? []) {
				patch(p);
				if (due()) yield;
			}
	}
	visit(state.operator, state.operator.bytes, 'operator');
	visit(state.x, state.x.byteLength, 'solution');
	visit(state.matte, state.matte.byteLength, 'solution');
}

/**
 * Retained bytes of one engine state (gather compression passed separately). `seen` receives
 * every allocation the state holds.
 */
function* retainedBytes(
	state: Retained,
	seen: Set<object>,
	gatherBytes: number,
	multigridBytes: number,
	causticBytes: number,
): Generator<void, Omit<MemoryLedger, 'scratch' | 'previous' | 'peak' | 'transfer'>, void> {
	const held: Held = {
		exchange: 0,
		shadows: 0,
		receivers: gatherBytes,
		geometry: 0,
		operator: 0,
		solution: 0,
	};
	const display: MemoryLedger['display'] = {};
	for (const level of state.display.keys()) display[level] = 0;
	yield* visitHeld(state, (key, bytes, category) => {
		if (seen.has(key)) return;
		seen.add(key);
		if (category === 'coarse' || category === 'fine')
			display[category] = display[category]! + bytes;
		else held[category] += bytes;
	});
	const { exchange, shadows, receivers, geometry, operator, solution } = held;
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
		caustic: causticBytes,
		retained,
	};
}

/** Bytes `prior` still holds outside `kept`, which learns of them (shared allocations are alive once). */
export const unsharedBytes = (...given: Parameters<typeof unsharedBytesSteps>): number =>
	drainSteps(unsharedBytesSteps(...given));

function* unsharedBytesSteps(prior: Retained, kept: Set<object>): Generator<void, number, void> {
	let unshared = 0;
	yield* visitHeld(prior, (key, bytes) => {
		if (kept.has(key)) return;
		kept.add(key);
		unshared += bytes;
	});
	return unshared;
}

export const memoryLedger = (...given: Parameters<typeof memoryLedgerSteps>): MemoryLedger =>
	drainSteps(memoryLedgerSteps(...given));

/** The same in small steps. Neither state may change until the last of them. */
export function* memoryLedgerSteps(
	next: Retained,
	gatherBytes: number,
	prior: { extras: number; state: Retained } | null,
	product: DisplayProduct | null,
	multigridBytes = 0,
	causticBytes = 0,
): Generator<void, MemoryLedger, void> {
	const kept = new Set<object>();
	const held = yield* retainedBytes(next, kept, gatherBytes, multigridBytes, causticBytes);
	const previous = prior ? prior.extras + (yield* unsharedBytesSteps(prior.state, kept)) : 0;
	const n = next.set.patches.length;
	const points = product?.stats.points ?? 0;
	const scratch = 8 * (SCRATCH_PER_PATCH * n + (product?.components ? 15 : 3) * points);
	const transfer = product
		? product.irradiance.byteLength + (product.surface?.values.byteLength ?? 0)
		: 0;
	const peak = previous + held.retained + held.caustic + scratch + transfer;
	return {
		...held,
		scratch,
		previous,
		peak,
		transfer,
		calibratedRetained: Math.ceil(held.retained * D1_PHYSICAL_AMPLIFICATION_DEFAULT),
		calibratedPeak: Math.ceil(peak * D1_PHYSICAL_AMPLIFICATION_DEFAULT),
	};
}

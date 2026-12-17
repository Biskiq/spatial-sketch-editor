/**
 * I2 fine-page residency for LF's surface field.
 *
 * Every admitted receiver keeps its coarse chart (`makeSurfaceDirectory`); this
 * planner only decides which **fine pages** occupy the field's fixed slots.
 * Priority combines projected need (screen footprint of the page's coarse
 * samples), the accepted edit footprint, radiometric variance of the parent's
 * published light, and age. A remote quota of slots is ranked without the view,
 * so an edited or high-variance region off camera still refines. The view
 * chooses residency and priority only: physical participation (V1 geometry,
 * D1's solve domain and sources) never reads this module.
 *
 * Slots carry a generation. A plan pins the pages it admits (in flight) until
 * `commit` installs them or `abort` returns them; visible resident pages are
 * pinned against remote demand; every other resident page is recomputable
 * detail evicted least-recently-used first. A product built for a plan
 * installs only while each of its pages still owns its slot generation.
 */
import type { Vec3 } from '../atmosphere/types';
import { MAX_FINE_SLOTS, type SurfaceTile } from './surface-layout';
import type { SurfaceTriangle } from './surface-meshes';

/** Default fine slots before any pressure (measured on the Grand Hall). */
export const DEFAULT_FINE_SLOTS = 64;
/** Share of slots ranked without the view. */
export const REMOTE_SHARE = 0.25;
/** Pixels per coarse sample spacing below which a page adds nothing visible. */
export const NEED_PIXELS = 6;

export type ResidencyView = {
	readonly position: Vec3;
	/** Column-major view-projection (Three's `Matrix4.elements`). */
	readonly viewProjection: ArrayLike<number>;
	/**
	 * Pixels per metre: at unit distance for a perspective projection
	 * (`P[5]·height/2`), everywhere for an orthographic one.
	 */
	readonly scale: number;
	readonly orthographic: boolean;
	/** Clip depth of the camera plane (`P[14]`): an orthographic tile below it is behind the camera. */
	readonly cameraDepth: number;
};

/** The residency view of a camera's matrices and viewport height. */
export function residencyView(
	position: Vec3,
	projection: ArrayLike<number>,
	viewProjection: ArrayLike<number>,
	height: number,
): ResidencyView {
	return {
		position,
		viewProjection: Array.from(viewProjection),
		scale: (Math.abs(projection[5]!) * height) / 2,
		orthographic: projection[11] === 0,
		cameraDepth: projection[14]!,
	};
}

const triangleKey = ({ a, b, c }: SurfaceTriangle) =>
	[...a, ...b, ...c].map((v) => Math.round(v * 1e4)).join(',');

/** Value identity of a revision's triangles, independent of object identity. */
export function triangleKeys(triangles: readonly SurfaceTriangle[]): Set<string> {
	return new Set(triangles.map(triangleKey));
}

/** Pad (m) of a page's bounds when testing a changed triangle against it. */
const FOOTPRINT_PAD = 0.05;

/**
 * The edit footprint between two geometry revisions: pages whose bounds meet a
 * triangle present in only one of them. It reads values, never mesh or plane
 * identity, so a hole moved inside one wall plane is an edit and a rebuilt but
 * identical mesh is not.
 */
export function editFootprint(
	previous: ReadonlySet<string> | null,
	triangles: readonly SurfaceTriangle[],
	tiles: readonly SurfaceTile[],
): Set<string> {
	const edited = new Set<string>();
	if (previous === null) return edited;
	const now = new Set<string>();
	const changed: SurfaceTriangle[] = [];
	for (const triangle of triangles) {
		const key = triangleKey(triangle);
		now.add(key);
		if (!previous.has(key)) changed.push(triangle);
	}
	const bounds: number[][] = changed.map(({ a, b, c }) =>
		[0, 1, 2].flatMap((k) => [Math.min(a[k]!, b[k]!, c[k]!), Math.max(a[k]!, b[k]!, c[k]!)]),
	);
	for (const key of previous) {
		if (now.has(key)) continue;
		const v = key.split(',').map((x) => Number(x) / 1e4);
		bounds.push(
			[0, 1, 2].flatMap((k) => [
				Math.min(v[k]!, v[k + 3]!, v[k + 6]!),
				Math.max(v[k]!, v[k + 3]!, v[k + 6]!),
			]),
		);
	}
	if (bounds.length === 0) return edited;
	for (const tile of tiles) {
		const { anchor, edgeU, edgeV } = tile.plane;
		const box = [0, 1, 2].flatMap((k) => {
			const values = [
				anchor[k]!,
				anchor[k]! + edgeU[k]!,
				anchor[k]! + edgeV[k]!,
				anchor[k]! + edgeU[k]! + edgeV[k]!,
			];
			return [Math.min(...values) - FOOTPRINT_PAD, Math.max(...values) + FOOTPRINT_PAD];
		});
		const meets = (b: number[]) =>
			[0, 1, 2].every((k) => b[2 * k]! <= box[2 * k + 1]! && b[2 * k + 1]! >= box[2 * k]!);
		if (bounds.some(meets)) edited.add(tile.key);
	}
	return edited;
}

export type ResidencyInput = {
	readonly tiles: readonly SurfaceTile[];
	readonly view: ResidencyView | null;
	/** Pages a changed triangle touches: the accepted edit footprint (`editFootprint`). */
	readonly edited: ReadonlySet<string>;
	/** Relative luminance variance of each parent's published coarse light. */
	readonly variance: ReadonlyMap<string, number>;
};

export type ResidencyPlan = {
	readonly generation: number;
	/** Page key → slot for every resident page in this plan. */
	readonly resident: ReadonlyMap<string, number>;
	/** Slot generations the product must still own to install. */
	readonly owners: ReadonlyMap<number, number>;
	readonly admitted: readonly string[];
	readonly evicted: readonly string[];
	readonly stats: {
		readonly slots: number;
		readonly desired: number;
		readonly visible: number;
		readonly remote: number;
		/** Desired pages with no free or evictable slot. */
		readonly refused: number;
		readonly pinned: number;
	};
};

type Slot = { key: string | null; generation: number; used: number; inFlight: boolean };

/** Projected pixel size of `metres` at `point`, or 0 outside the view frustum. */
export function projectedPixels(view: ResidencyView, point: Vec3, metres: number): number {
	const m = view.viewProjection;
	const [x, y, z] = point;
	const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
	if (w <= 1e-6) return 0;
	const cx = (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w;
	const cy = (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w;
	// A page whose centre is just outside still matters at the frame edge.
	if (Math.abs(cx) > 1.25 || Math.abs(cy) > 1.25) return 0;
	if (view.orthographic) {
		// w is 1: clip depth falls with view depth in either depth convention.
		const cz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
		return cz < view.cameraDepth ? 0 : metres * view.scale;
	}
	const dx = x - view.position[0];
	const dy = y - view.position[1];
	const dz = z - view.position[2];
	const distance = Math.max(1e-3, Math.hypot(dx, dy, dz));
	return (metres * view.scale) / distance;
}

function facing(tile: SurfaceTile, view: ResidencyView): boolean {
	const n = tile.plane.normal;
	const c = tile.center;
	return (
		n[0] * (view.position[0] - c[0]) +
			n[1] * (view.position[1] - c[1]) +
			n[2] * (view.position[2] - c[2]) >
		0
	);
}

export function createSurfaceResidency(initialSlots = DEFAULT_FINE_SLOTS) {
	let capacity = Math.max(0, Math.min(MAX_FINE_SLOTS, initialSlots));
	let slots: Slot[] = Array.from({ length: capacity }, () => ({
		key: null,
		generation: 0,
		used: 0,
		inFlight: false,
	}));
	let generation = 0;
	/** Slot generations come from one monotone stamp, so no reassignment repeats one. */
	let stamp = 0;
	let pending: ResidencyPlan | null = null;
	const counters = { plans: 0, commits: 0, aborts: 0, evictions: 0, halvings: 0, staleRefusals: 0 };

	function residentMap(): Map<string, number> {
		const map = new Map<string, number>();
		for (const [index, slot] of slots.entries()) if (slot.key !== null) map.set(slot.key, index);
		return map;
	}

	function owners(resident: ReadonlyMap<string, number>) {
		return new Map([...resident.values()].map((slot) => [slot, slots[slot]!.generation]));
	}

	function evict(slot: Slot) {
		slot.key = null;
		slot.inFlight = false;
		slot.generation = ++stamp;
		counters.evictions += 1;
	}

	return {
		plan(input: ResidencyInput): ResidencyPlan {
			generation += 1;
			counters.plans += 1;
			const { view } = input;
			const known = new Set(input.tiles.map(({ key }) => key));
			// Pages whose region left the directory are no longer reproducible.
			for (const slot of slots)
				if (slot.key !== null && !known.has(slot.key) && !slot.inFlight) evict(slot);
			const need = new Map<string, number>();
			const remote = new Map<string, number>();
			for (const tile of input.tiles) {
				const spacing = tile.parentSpacing;
				const pixels = view && facing(tile, view) ? projectedPixels(view, tile.center, spacing) : 0;
				if (pixels >= NEED_PIXELS) need.set(tile.key, pixels * Math.sqrt(tile.area));
				const score =
					(input.edited.has(tile.key) ? 2 : 0) + Math.min(1, input.variance.get(tile.parent) ?? 0);
				if (score > 0) remote.set(tile.key, score);
			}
			const remoteSlots = Math.floor(capacity * REMOTE_SHARE);
			// Ties keep directory order (a stable sort): keys carry object identity,
			// so ordering by key would make two preparations of one source differ.
			const ranked = (scores: Map<string, number>) =>
				[...scores].sort((a, b) => b[1] - a[1]).map(([key]) => key);
			const desired: string[] = [];
			const chosen = new Set<string>();
			const take = (keys: readonly string[], limit: number) => {
				for (const key of keys) {
					if (desired.length >= limit) break;
					if (chosen.has(key)) continue;
					chosen.add(key);
					desired.push(key);
				}
			};
			const visibleKeys = ranked(need);
			const remoteKeys = ranked(remote);
			take(visibleKeys, capacity - remoteSlots);
			take(remoteKeys, capacity);
			take(visibleKeys, capacity);
			const resident = residentMap();
			const admitted: string[] = [];
			const evicted: string[] = [];
			let refused = 0;
			for (const key of desired) {
				const held = resident.get(key);
				if (held !== undefined) {
					slots[held]!.used = generation;
					continue;
				}
				let index = slots.findIndex((slot) => slot.key === null && !slot.inFlight);
				if (index < 0) {
					// Evict an undesired page: off-view ones least-recently-used first, then
					// visible ones ranked below every desired page, so a rested view
					// converges on its desired set whatever its history.
					const cost = (slot: Slot) => [need.get(slot.key!) ?? -1, slot.used] as const;
					let oldest = -1;
					for (const [candidate, slot] of slots.entries()) {
						if (slot.inFlight || slot.key === null || chosen.has(slot.key)) continue;
						const [a, b] = [cost(slot), oldest < 0 ? null : cost(slots[oldest]!)];
						if (!b || a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])) oldest = candidate;
					}
					if (oldest < 0) {
						refused += 1;
						continue;
					}
					evicted.push(slots[oldest]!.key!);
					resident.delete(slots[oldest]!.key!);
					evict(slots[oldest]!);
					index = oldest;
				}
				const slot = slots[index]!;
				slot.key = key;
				slot.generation = ++stamp;
				slot.used = generation;
				slot.inFlight = true;
				resident.set(key, index);
				admitted.push(key);
			}
			const plan: ResidencyPlan = {
				generation,
				resident,
				owners: owners(resident),
				admitted,
				evicted,
				stats: {
					slots: capacity,
					desired: desired.length,
					visible: [...resident.keys()].filter((key) => need.has(key)).length,
					remote: [...resident.keys()].filter((key) => !need.has(key)).length,
					refused,
					pinned: slots.filter((slot) => slot.inFlight).length,
				},
			};
			pending = plan;
			return plan;
		},
		/** True while every page of `plan` still owns its slot generation. */
		current(plan: ResidencyPlan): boolean {
			for (const [slot, owner] of plan.owners) {
				if (slots[slot]?.generation !== owner) return false;
			}
			return true;
		},
		/** The plan's product installed: its pages are resident, unpinned detail. */
		commit(plan: ResidencyPlan): boolean {
			if (!this.current(plan)) {
				counters.staleRefusals += 1;
				return false;
			}
			for (const slot of plan.owners.keys()) slots[slot]!.inFlight = false;
			if (pending === plan) pending = null;
			counters.commits += 1;
			return true;
		},
		/** The plan's product was cancelled or refused: admitted pages return their slots. */
		abort(plan: ResidencyPlan) {
			const admitted = new Set(plan.admitted);
			for (const slot of slots) {
				if (slot.key !== null && slot.inFlight && admitted.has(slot.key)) evict(slot);
			}
			if (pending === plan) pending = null;
			counters.aborts += 1;
		},
		/**
		 * Pressure: halve optional resident detail. The most recently used pages
		 * keep a slot; the rest are evicted. Kept pages are re-slotted (the field
		 * shrinks with the capacity), so every slot generation advances and no
		 * product built for the old slots can install.
		 */
		halve(): number {
			const next = Math.floor(capacity / 2);
			const order = slots.filter((slot) => slot.key !== null).sort((a, b) => b.used - a.used); // Stable: ties keep slot (directory) order.
			for (const slot of order.slice(next)) evict(slot);
			slots = Array.from({ length: next }, (_, index) => {
				const kept = order[index];
				return {
					key: kept?.key ?? null,
					generation: ++stamp,
					used: kept?.used ?? 0,
					inFlight: false,
				};
			});
			pending = null;
			capacity = next;
			counters.halvings += 1;
			return capacity;
		},
		/** Recovery after pressure: empty slots return up to `target`; resident pages keep theirs. */
		restore(target = initialSlots) {
			const next = Math.max(capacity, Math.min(MAX_FINE_SLOTS, target));
			for (let index = capacity; index < next; index++)
				slots.push({ key: null, generation: ++stamp, used: 0, inFlight: false });
			capacity = next;
		},
		slots: () => capacity,
		resident: residentMap,
		pending: () => pending,
		stats: () => ({ ...counters, slots: capacity, resident: residentMap().size }),
	};
}

export type SurfaceResidency = ReturnType<typeof createSurfaceResidency>;

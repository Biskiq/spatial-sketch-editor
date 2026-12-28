/**
 * G4 · photons that light broad surfaces through flat sheets, kept for the next World.
 *
 * A photon follows from its draws, its sheet, its source, the air and what its two rays meet. Those
 * that kept clear of all that changed are taken over one by one; the others are traced again. Every
 * batch knows the World that it was traced in, so one that a stopped solve left out stays of use.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { OpticalScene } from '../optics/scene';
import { hashString128 } from './measure-stage';
import type { GatherSetup } from './gather-block';
import type { GatherSheets } from './receiver-gather';
import type { LitBefore, LitPoints, LitTrail } from './reflected-gather';
import { worldObjects } from './world-objects';

const OWNER = 'g4-lit-photons';
const RECOMPUTE_MS = 400;
/** How near to a ray something may change without being met by it, in metres. */
const NEAR_M = 1e-3;
/** What a landed photon takes with its light and the place where it landed. */
const POINT_BYTES = 900;

type Box = { readonly min: readonly number[]; readonly max: readonly number[] };
type Objects = ReadonlyMap<string, Box & { readonly is: string }>;
type Traced = LitPoints & { readonly trail: LitTrail };
type Entry = Traced & { readonly objects: Objects; readonly world: string };

export type KeptLitWorld = {
	before(source: number, batch: number, visit: number): LitBefore | null;
	keep(source: number, batch: number, visit: number, traced: Traced & { kept: number }): void;
};

/** Boxes of what is in one World and not alike in the other. */
function changedBoxes(a: Objects, b: Objects): Box[] {
	const out: Box[] = [];
	for (const [from, to] of [
		[a, b],
		[b, a],
	] as const)
		for (const [path, own] of from) if (to.get(path)?.is !== own.is) out.push(own);
	return out;
}

/** Whether a ray stays out of every box. */
export function clearOf(boxes: readonly Box[]): LitBefore['clear'] {
	return (ways, origin, direction, far) => {
		for (const { min, max } of boxes) {
			let near = 0;
			let end = far + NEAR_M;
			for (let c = 0; c < 3 && near <= end; c++) {
				const at = ways[origin + c]!;
				const way = ways[direction + c]!;
				const [low, high] = [min[c]! - NEAR_M - at, max[c]! + NEAR_M - at];
				if (Math.abs(way) < 1e-7) {
					if (low > 0 || high < 0) end = Number.NEGATIVE_INFINITY;
					continue;
				}
				near = Math.max(near, Math.min(low / way, high / way));
				end = Math.min(end, Math.max(low / way, high / way));
			}
			if (near <= end) return false;
		}
		return true;
	};
}

export function createKeptLit(capacity?: OpticalCapacity) {
	const entries = new Map<string, Entry>();
	const id = `${OWNER}:kept`;
	let lease: CapacityLease | null = null;
	const counts = { traced: 0, kept: 0 };

	const bytes = () => {
		let sum = 0;
		for (const { points, trail } of entries.values())
			sum +=
				POINT_BYTES * points.length +
				trail.marks.byteLength +
				trail.ways.byteLength +
				trail.pointOf.byteLength;
		return sum;
	};
	function release(): void {
		entries.clear();
		if (lease) capacity?.unregisterCache(id);
		lease?.release();
		lease = null;
	}
	/** Pays for what is kept now; without room for it nothing stays. */
	function charge(): void {
		if (!capacity) return;
		const cost = { gpu: 0, cpu: bytes() };
		if (lease) {
			if (!lease.resize(cost)) return release();
			capacity.resizeCache(id, cost);
			return;
		}
		lease = capacity.reserve(OWNER, cost, 'reproducible-cache', RECOMPUTE_MS);
		if (!lease) return void entries.clear();
		capacity.registerCache({
			id,
			owner: OWNER,
			bytes: cost,
			recomputeCostMs: RECOMPUTE_MS,
			evict: release,
		});
	}

	return {
		open(scene: OpticalScene, sheets: GatherSheets, setup: GatherSetup): KeptLitWorld {
			// The ids of materials are part of a landed photon, so here they are part of an object too.
			const objects: Objects = new Map(
				Array.from(worldObjects(scene, setup.surfaces), ([path, own]) => {
					const ids = scene.occurrences
						.get(path)!
						.materials.map((material) => material && [material.id, material.drawableId]);
					return [path, { ...own, is: `${own.is}|${JSON.stringify(ids)}` }];
				}),
			);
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
			const names = setup.sources.map((source) =>
				source.kind === 'distant' ? hashString128(JSON.stringify(source)) : '',
			);
			// The index of a source names its draws.
			const slotOf = (source: number, batch: number, visit: number) =>
				[source, batch, visit].join('|');
			const clears = new Map<Objects, LitBefore['clear']>();
			return {
				before(source, batch, visit) {
					const found = entries.get(slotOf(source, batch, visit));
					if (found?.world !== `${world}|${names[source]}`) return null;
					let clear = clears.get(found.objects);
					if (!clear) {
						clear = clearOf(changedBoxes(found.objects, objects));
						clears.set(found.objects, clear);
					}
					return { points: found.points, traced: found.traced, trail: found.trail, clear };
				},
				keep(source, batch, visit, { points, traced, trail, kept }) {
					counts.traced += traced - kept;
					counts.kept += kept;
					entries.set(slotOf(source, batch, visit), {
						points,
						traced,
						trail,
						objects,
						world: `${world}|${names[source]}`,
					});
					charge();
				},
			};
		},
		stats: () => ({ ...counts, bytes: lease?.bytes().cpu ?? 0 }),
		release,
	};
}

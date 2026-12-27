/**
 * G4 · the pilots of the last two Worlds, on the GPU, for the plan after an edit.
 *
 * What was launched must be the same to the last number, and a root is taken over only when no part
 * of its way, those into the open included, passed near anything that has changed. An edit undone
 * finds all of its roots again.
 */
import type { ForwardTransportContext } from '../g4/forward-transport';
import {
	changedObjectsNote,
	pilotLaunchKeyOf,
	spatialNoteGridOf,
	type SpatialNote,
} from '../g4/pilot-repair';
import type { WorldObjects } from '../g4/world-objects';
import type { GpuBuffer, GpuDevice } from '../gpu-view/device';
import { letGo } from '../gpu-view/let-go';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';

const WORLDS = 2;
const RECOMPUTE_MS = 300;

export type KeptPilots = {
	readonly device: GpuDevice;
	readonly objects: WorldObjects;
	/** Of each light its place then, and the name of what was launched in each wave. */
	readonly lights: ReadonlyMap<
		string,
		{ readonly place: number; readonly waves: readonly string[] }
	>;
	readonly leafIds: readonly string[];
	readonly paths: readonly string[];
	readonly rows: GpuBuffer;
	readonly roots: GpuBuffer;
	readonly bytes: number;
};
type Entry = KeptPilots & {
	readonly id: string;
	readonly lease: CapacityLease | null;
	readers: number;
};

export type PilotSource = {
	readonly kept: KeptPilots;
	readonly place: number;
	/** What has changed since, on the grid of the notes. */
	readonly changed: SpatialNote;
};

export const pilotLaunchName = (transport: ForwardTransportContext) =>
	pilotLaunchKeyOf(transport, gridOf(transport));
const gridOf = ({ aperture: { bounds } }: ForwardTransportContext) =>
	spatialNoteGridOf(bounds.min, bounds.max);

const bitsOf = ([lo, hi]: SpatialNote) => {
	let count = 0;
	for (let word of [lo, hi]) for (; word; word = (word & (word - 1)) >>> 0) count++;
	return count;
};

export function createKeptPilots(owner: string, capacity?: OpticalCapacity) {
	let entries: Entry[] = [];
	let made = 0;
	const forget = (entry: Entry) => {
		if (!entries.includes(entry)) return;
		entries = entries.filter((own) => own !== entry);
		capacity?.unregisterCache(entry.id);
		void letGo(entry.device, { buffers: [entry.rows, entry.roots], leases: [entry.lease] });
	};
	return {
		/** Those of a wave that were launched alike and passed the fewest changes. Held until `done`. */
		find(input: {
			readonly device: GpuDevice;
			readonly sourceId: string;
			readonly wave: number;
			readonly launch: string;
			readonly objects: WorldObjects;
			readonly transport: ForwardTransportContext;
		}): PilotSource | null {
			let best: { source: PilotSource; entry: Entry; passed: number } | null = null;
			for (const entry of entries) {
				const light = entry.lights.get(input.sourceId);
				if (entry.device !== input.device || light?.waves[input.wave] !== input.launch) continue;
				const changed = changedObjectsNote(entry.objects, input.objects, gridOf(input.transport));
				const passed = bitsOf(changed);
				if (best && best.passed <= passed) continue;
				best = { source: { kept: entry, place: light.place, changed }, entry, passed };
			}
			if (!best) return null;
			best.entry.readers++;
			return best.source;
		},
		done({ kept }: PilotSource): void {
			const entry = kept as Entry;
			entry.readers--;
		},
		/** Room for as much, or `null`. It is charged before it is made. */
		reserve: (bytes: number): CapacityLease | null | undefined =>
			capacity
				? capacity.reserve(owner, { gpu: bytes, cpu: 0 }, 'reproducible-cache', RECOMPUTE_MS)
				: undefined,
		keep(pilots: KeptPilots, lease: CapacityLease | null): void {
			const entry: Entry = { ...pilots, id: `${owner}:kept-${made++}`, lease, readers: 0 };
			entries.unshift(entry);
			capacity?.registerCache({
				id: entry.id,
				owner,
				bytes: { gpu: entry.bytes, cpu: 0 },
				recomputeCostMs: RECOMPUTE_MS,
				evict: () => forget(entry),
				isPinned: () => entry.readers > 0,
			});
			for (const old of entries.slice(WORLDS)) if (old.readers === 0) forget(old);
		},
		/** Whether these very pilots are kept already; they count as the latest then. */
		holds(
			objects: WorldObjects,
			lights: KeptPilots['lights'],
			leafIds: readonly string[],
		): boolean {
			const same = entries.find(
				(entry) =>
					entry.objects.size === objects.size &&
					[...objects].every(([path, { is }]) => entry.objects.get(path)?.is === is) &&
					entry.lights.size === lights.size &&
					[...lights].every(([id, { place, waves }]) => {
						const own = entry.lights.get(id);
						return own?.place === place && own.waves.join() === waves.join();
					}) &&
					entry.leafIds.length === leafIds.length &&
					entry.leafIds.every((id, i) => id === leafIds[i]),
			);
			if (same) entries = [same, ...entries.filter((entry) => entry !== same)];
			return !!same;
		},
		stats: () => ({
			worlds: entries.length,
			bytes: entries.reduce((sum, { bytes }) => sum + bytes, 0),
		}),
		release(): void {
			for (const entry of [...entries]) forget(entry);
		},
	};
}

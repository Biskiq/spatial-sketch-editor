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
import type { CapacityBytes, CapacityLease, OpticalCapacity } from '../optics/capacity';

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
	/** Of the two buffers, and of all that is beside them. */
	readonly bytes: number;
	readonly hostBytes: number;
};
type Entry = KeptPilots & {
	readonly id: string;
	readonly lease: CapacityLease | null;
	readers: number;
	/** No longer found. Its last reader lets go of it. */
	gone: boolean;
};
/** Everything kept from one opening of the cache to its release. */
export type PilotLife = { ended: boolean };

/** A string, its header and the reference to it. */
const stringBytes = (text: string) => 40 + text.length;
const sumOf = <T>(values: Iterable<T>, of: (value: T) => number) => {
	let sum = 0;
	for (const value of values) sum += of(value);
	return sum;
};
/** Of an object its name, what it is and its box, in a map. */
const OBJECT_BYTES = 200;

/** What is kept of pilots on this side. The strings may outlive all else that has them. */
export const pilotHostBytes = ({
	objects,
	lights,
	leafIds,
	paths,
}: Pick<KeptPilots, 'objects' | 'lights' | 'leafIds' | 'paths'>) =>
	sumOf(objects, ([path, { is }]) => OBJECT_BYTES + stringBytes(path) + stringBytes(is)) +
	sumOf(
		lights,
		([id, { waves }]) => OBJECT_BYTES + stringBytes(id) + sumOf(waves, stringBytes),
	) +
	sumOf(leafIds, stringBytes) +
	sumOf(paths, stringBytes);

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
	let life: PilotLife = { ended: false };
	const free = (entry: Entry) =>
		void letGo(entry.device, { buffers: [entry.rows, entry.roots], leases: [entry.lease] });
	/** Nobody finds it from now on. Whoever reads it goes on. */
	const forget = (entry: Entry) => {
		if (entry.gone) return;
		entry.gone = true;
		entries = entries.filter((own) => own !== entry);
		capacity?.unregisterCache(entry.id);
		if (entry.readers === 0) free(entry);
	};
	return {
		/** What a solve that begins now keeps its pilots under. */
		life: (): PilotLife => life,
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
			if (--entry.readers === 0 && entry.gone) free(entry);
		},
		/** Room for as much, or `null`. It is charged before it is made. */
		reserve: (bytes: CapacityBytes): CapacityLease | null | undefined =>
			capacity
				? capacity.reserve(owner, bytes, 'reproducible-cache', RECOMPUTE_MS)
				: undefined,
		/** Takes them over with their charge, unless all was let go of since their solve began. */
		keep(pilots: KeptPilots, lease: CapacityLease | null, born: PilotLife): void {
			const entry: Entry = {
				...pilots,
				id: `${owner}:kept-${made++}`,
				lease,
				readers: 0,
				gone: born.ended,
			};
			if (entry.gone) {
				free(entry);
				return;
			}
			entries.unshift(entry);
			capacity?.registerCache({
				id: entry.id,
				owner,
				bytes: { gpu: entry.bytes, cpu: entry.hostBytes },
				recomputeCostMs: RECOMPUTE_MS,
				evict: () => forget(entry),
				isPinned: () => entry.readers > 0,
			});
			for (const old of entries.slice(WORLDS)) forget(old);
		},
		/** Whether these very pilots are kept already; they count as the latest then. */
		holds(
			device: GpuDevice,
			objects: WorldObjects,
			lights: KeptPilots['lights'],
			leafIds: readonly string[],
		): boolean {
			const same = entries.find(
				(entry) =>
					entry.device === device &&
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
			hostBytes: entries.reduce((sum, { hostBytes }) => sum + hostBytes, 0),
		}),
		/** Also what is being kept just now is not taken any more. */
		release(): void {
			life.ended = true;
			life = { ended: false };
			for (const entry of [...entries]) forget(entry);
		},
	};
}

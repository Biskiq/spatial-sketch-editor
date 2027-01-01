/**
 * G4 Stage 6b WS8 · a solved world on its way from one view of the page to the next.
 *
 * Stage and Preview take turns. The view that stops leaves its worker here, with the scene it
 * accepted and what was solved for it; the view that starts takes it when its own capture has the
 * same content, surface by surface. Nothing is taken on trust: the epoch goes with the world, and
 * every product still has to prove its dependencies to its new owner.
 */
import type { CapacityBytes, OpticalCapacity } from './capacity';
import type { CaptureLease } from './capture';
import { drawableIdOf, nameDrawable } from './drawable-id';
import type { createBoundedWorkerClient } from './bounded-worker';
import type { Epoch, Install } from './types';

/** Occurrences by path: the material of each slot, by its name in the capture. */
export type Drawables = ReadonlyMap<string, readonly (string | null)[]>;
export type DrawnMaterials = ReadonlyMap<string, readonly { readonly uuid: string }[]>;

export type ShelvedWorld = {
	readonly worker: ReturnType<typeof createBoundedWorkerClient>;
	readonly epoch: Epoch;
	readonly lease: CaptureLease;
	readonly leased: { readonly snapshotId: string; readonly generation: number };
	readonly settled: Install;
	readonly tokenSerial: number;
	/** Which relay to the device its light was made through (`relay-recovery.ts`). */
	readonly relayAttempt: number;
	/** What the worker says it holds, and the part of it that is caustic light. */
	readonly held: CapacityBytes;
	readonly causticBytes: number;
	/** Finished products, by name; whoever left one knows what it is. */
	readonly products: ReadonlyMap<string, unknown>;
};

/** Long enough for the next view to build its scene; the memory is not held for more. */
const SHELF_LIFE_MS = 60_000;

/**
 * The surfaces of a new capture under their names in an older one, or `null` unless both have the
 * same occurrences and each name stands for exactly one other. Materials that light cannot tell apart
 * share a name.
 */
export function matchDrawables(
	older: Drawables,
	newer: Drawables,
	drawn: DrawnMaterials,
): Map<{ readonly uuid: string }, string> | null {
	if (older.size !== newer.size) return null;
	const names = new Map<{ readonly uuid: string }, string>();
	const olderOf = new Map<string, string>();
	const newerOf = new Map<string, string>();
	for (const [path, slots] of newer) {
		const before = older.get(path);
		const materials = drawn.get(path);
		if (!before || !materials || before.length !== slots.length) return null;
		for (let slot = 0; slot < slots.length; slot++) {
			const name = before[slot]!;
			const own = slots[slot]!;
			if ((name === null) !== (own === null)) return null;
			if (name === null) continue;
			if ((olderOf.get(own) ?? name) !== name || (newerOf.get(name) ?? own) !== own) return null;
			olderOf.set(own, name);
			newerOf.set(name, own);
			names.set(materials[slot]!, name);
		}
	}
	return names;
}

export type WorldShelf = ReturnType<typeof createWorldShelf>;

export function createWorldShelf(
	join?: () => { readonly capacity: OpticalCapacity; leave(): void },
) {
	let world: ShelvedWorld | null = null;
	let release = () => {};
	const clear = () => {
		release();
		release = () => {};
		const left = world;
		world = null;
		return left;
	};
	return {
		/** Leave a world for the next view; one that nobody took ends here. */
		put(next: ShelvedWorld): void {
			clear()?.worker.dispose();
			world = next;
			const share = join?.();
			const lease = share?.capacity.require('shelved-world', next.held, 'committed-optical');
			const timer = setTimeout(() => clear()?.worker.dispose(), SHELF_LIFE_MS);
			release = () => {
				clearTimeout(timer);
				lease?.release();
				share?.leave();
			};
		},
		/** The world that was left, if this capture shows the same one. Its materials take the names. */
		take(lease: CaptureLease, drawn: DrawnMaterials): ShelvedWorld | null {
			if (!world || world.lease.dependency !== lease.dependency) return null;
			const names = matchDrawables(world.lease.drawables, lease.drawables, drawn);
			if (!names) return null;
			for (const [material, name] of names)
				if (drawableIdOf(material) !== name) nameDrawable(material, name);
			return clear();
		},
		holds: () => world !== null,
	};
}

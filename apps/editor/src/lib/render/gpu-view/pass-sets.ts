/**
 * WS8 · where the passes of a view tile are written, while others may still read the ones before.
 *
 * The Canvas borrows the textures of a pass to clean and to show them, for as long as it likes. A set
 * is written again only when the Canvas says that nobody has it, and from then on its old pass has no
 * name to be borrowed by. A loan alone keeps a texture from being destroyed, not from being written.
 */
import type { GpuDevice, ResidentPassTextures } from './device';

/** Between two times of asking. A picture is cleaned in tens of milliseconds. */
const ASK_MS = 8;

export type PassSets = {
	/**
	 * A set that nobody reads, or `null` when all are being read. With `wait` it asks until one is free
	 * or `stopped`; a device that is gone rejects.
	 */
	take(wait: boolean, stopped: () => boolean): Promise<number | null>;
	/** The pass is written: the Canvas may borrow it by this name. */
	name(set: number, key: string): void;
	/** Nothing more can be borrowed; what is on loan stays as it is. */
	forget(): void;
};

export function openPassSets(
	device: Pick<GpuDevice, 'exportResidentPass' | 'reclaimResidentPass' | 'dropResidentPass'>,
	sets: readonly ResidentPassTextures[],
): PassSets {
	const names: (string | null)[] = sets.map(() => null);
	/** Longest written first. */
	const order = sets.map((_, set) => set);
	return {
		async take(wait, stopped) {
			for (;;) {
				for (const set of [...order]) {
					const own = names[set]!;
					// Without a name it was never lent.
					if (own !== null && !(await device.reclaimResidentPass!(own, sets[set]!))) continue;
					names[set] = null;
					return set;
				}
				if (!wait || stopped()) return null;
				await new Promise((resolve) => setTimeout(resolve, ASK_MS));
				if (stopped()) return null;
			}
		},
		name(set, key) {
			device.exportResidentPass!(key, sets[set]!);
			names[set] = key;
			order.splice(order.indexOf(set), 1);
			order.push(set);
		},
		forget() {
			for (const key of names.splice(0)) if (key !== null) device.dropResidentPass?.(key);
		},
	};
}

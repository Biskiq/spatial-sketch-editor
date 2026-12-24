/**
 * G4 Stage 6b WS8 · what the whole site shares: the fast cores, and one space of 4 GB for the
 * JavaScript of all pages and workers that a browser puts in one process.
 *
 * A full solve on the CPU fills more than half of that space, most of it with garbage that no worker
 * can see in another. Two at once ran out of it, and the browser ended the page. The browser's own
 * locks span workers and tabs, and end with whoever holds them.
 */
type Release = () => void;
export type LockManagerLike = {
	request(
		name: string,
		options: { ifAvailable?: boolean; signal?: AbortSignal },
		run: (lock: object | null) => Promise<void> | undefined,
	): Promise<unknown>;
};

function take(
	locks: LockManagerLike,
	name: string,
	options: { ifAvailable: true } | { signal: AbortSignal },
): Promise<Release | null> {
	return new Promise((resolve, reject) => {
		locks
			.request(name, options, (lock) => {
				if (!lock) return void resolve(null);
				return new Promise<void>((release) => resolve(release));
			})
			.catch(reject);
	});
}

/** Asks for room for one more helper: gives the way to return it, or null when all is taken. */
export type HelperPlace = () => Promise<Release | null>;

/** Without locks each world counts only its own helpers. */
export function helperPlaces(locks: LockManagerLike | undefined, count: number): HelperPlace {
	return async () => {
		if (!locks) return () => {};
		for (let k = 0; k < count; k++) {
			const release = await take(locks, `biskiq-optics-helper-${k}`, { ifAvailable: true });
			if (release) return release;
		}
		return null;
	};
}

/** Waits for the one full solve that may run, and rejects when the signal ends the wait. */
export type SolveTurn = (signal: AbortSignal) => Promise<Release>;

export function solveTurn(locks: LockManagerLike | undefined): SolveTurn {
	return async (signal) =>
		(locks && (await take(locks, 'biskiq-optics-solve', { signal }))) || (() => {});
}

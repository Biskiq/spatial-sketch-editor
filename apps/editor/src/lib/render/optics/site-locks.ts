/**
 * G4 Stage 6b WS8 · one full solve at a time for the whole site.
 *
 * All pages and workers that a browser puts in one process share about 4 GB for JavaScript objects. A
 * full solve on the CPU reserves more than half of it, most of that garbage which no worker can see
 * in another. Two at once ran out of it, and the browser ended the page. The browser's own locks span
 * workers and tabs, and end with whoever holds them.
 */
export type LockManagerLike = {
	request(
		name: string,
		options: { signal: AbortSignal },
		run: () => Promise<void>,
	): Promise<unknown>;
};

/** Waits for the turn and gives the way to end it. Rejects when the signal ends the wait. */
export type SolveTurn = (signal: AbortSignal) => Promise<() => void>;

export function solveTurn(locks: LockManagerLike | undefined): SolveTurn {
	return (signal) =>
		new Promise((resolve, reject) => {
			// Without locks there is nobody to ask.
			if (!locks) return resolve(() => {});
			locks
				.request('biskiq-optics-solve', { signal }, () => new Promise((end) => resolve(end)))
				.catch(reject);
		});
}

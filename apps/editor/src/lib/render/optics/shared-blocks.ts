/**
 * Work cut into blocks that anyone may compute, shared with whoever helps.
 *
 * The host computes blocks itself and gives others to its helpers. When none are left it computes
 * the ones still out as well and takes whichever copy is done first, so a helper that is slow, or
 * gone, never holds up the work.
 */
export type BlockHelper<B> = {
	/** It rounds in a way of its own, so it gets every block, and the host only what it gives back. */
	readonly alone?: boolean;
	/** How many more blocks it can take now. */
	readonly room: number;
	/** `null` when it cannot do it after all. */
	ask(block: number): Promise<B | null>;
};

/** Longest wait for others before looking again whether the work is stopped. */
const WAIT_MS = 16;

/** Lets work sleep until something happens, or for a moment. */
export function createWaker() {
	let wake: (() => void) | null = null;
	return {
		wake() {
			wake?.();
			wake = null;
		},
		wait: () =>
			new Promise<void>((resolve) => {
				wake = resolve;
				setTimeout(resolve, WAIT_MS);
			}),
	};
}

/**
 * Who takes the blocks, and who those that come back. A helper that is alone rounds in a way of its
 * own: it gets every block, so that a result does not depend on who had time for it.
 */
export function chooseHelpers<H extends { readonly alone?: boolean }>(
	helpers: readonly H[],
): { readonly alone: H | null; readonly first: readonly H[]; readonly rest: readonly H[] } {
	const alone = helpers.find((helper) => helper.alone) ?? null;
	return alone
		? { alone, first: [alone], rest: helpers.filter((helper) => helper !== alone) }
		: { alone, first: helpers, rest: helpers };
}

type SharedBlocks<B> = {
	readonly count: number;
	/** One block computed here, paused where it can be. */
	readonly steps: (block: number) => Generator<void, B, void>;
	readonly helpers: () => readonly BlockHelper<B>[];
	readonly finish: (block: number, result: B) => void;
	/** Told when a helper answers, and when nothing is left but to wait for one. */
	readonly answered?: () => void;
	readonly idle?: () => void;
};

/** Finishes every block once, in any order; false when stopped, with some unfinished. */
export async function shareBlocks<B>(
	input: SharedBlocks<B> & {
		/** Whether it is time to pause, asked at every step. */
		readonly due: () => boolean;
		/** Lets others run; false when the work is stopped. */
		readonly pause: () => Promise<boolean>;
	},
): Promise<boolean> {
	const waker = createWaker();
	let idle = false;
	const sharing = shareBlocksSteps({
		...input,
		answered: waker.wake,
		idle: () => {
			idle = true;
		},
	});
	try {
		while (!sharing.next().done) {
			if (idle) await waker.wait();
			else if (!input.due()) continue;
			idle = false;
			if (!(await input.pause())) return false;
		}
		return true;
	} finally {
		// Also when the pause throws: a helper that answers late is not heard, nor asked for more.
		sharing.return();
	}
}

/** The same for a caller with a clock of its own: helpers answer while it is paused. */
export function* shareBlocksSteps<B>(input: SharedBlocks<B>): Generator<void, void, void> {
	const { count, steps, helpers } = input;
	const done = new Uint8Array(count);
	/** Blocks that a helper gave back. */
	const returned: number[] = [];
	let next = 0;
	let left = count;
	let ended = false;
	const finish = (k: number, result: B) => {
		if (ended || done[k]) return;
		done[k] = 1;
		left--;
		input.finish(k, result);
	};
	const give = () => {
		if (ended) return;
		for (const helper of helpers())
			while (helper.room > 0 && next < count) {
				const k = next++;
				const take = (result: B | null) => {
					if (result) finish(k, result);
					else if (!done[k]) returned.push(k);
					give();
					input.answered?.();
				};
				void helper.ask(k).then(take, (error) => {
					take(null);
					throw error;
				});
			}
	};
	try {
		while (left > 0) {
			give();
			const alone = helpers().some((helper) => helper.alone);
			const k = returned.pop() ?? (alone ? -1 : next < count ? next++ : done.indexOf(0));
			if (k < 0) {
				input.idle?.();
				yield;
				continue;
			}
			const own = steps(k);
			while (!done[k]) {
				const step = own.next();
				if (step.done) finish(k, step.value);
				else yield;
			}
		}
	} finally {
		ended = true;
	}
}

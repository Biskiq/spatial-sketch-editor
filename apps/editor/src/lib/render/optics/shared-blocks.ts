/**
 * Work cut into blocks that anyone may compute, shared with whoever helps.
 *
 * The host computes blocks itself and gives others to its helpers. When none are left it computes
 * the ones still out as well and takes whichever copy is done first, so a helper that is slow, or
 * gone, never holds up the work.
 */
export type BlockHelper<B> = {
	/** How many more blocks it can take now. */
	readonly room: number;
	/** `null` when it cannot do it after all. */
	ask(block: number): Promise<B | null>;
};

/** Finishes every block once, in any order; false when stopped, with some unfinished. */
export async function shareBlocks<B>(input: {
	readonly count: number;
	/** One block computed here, paused where it can be. */
	readonly steps: (block: number) => Generator<void, B, void>;
	readonly helpers: () => readonly BlockHelper<B>[];
	/** Whether it is time to pause, asked at every step. */
	readonly due: () => boolean;
	/** Lets others run; false when the work is stopped. */
	readonly pause: () => Promise<boolean>;
	readonly finish: (block: number, result: B) => void;
}): Promise<boolean> {
	const { count, steps, helpers, due, pause } = input;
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
				void helper.ask(k).then((result) => {
					if (result) finish(k, result);
					else if (!done[k]) returned.push(k);
					give();
				});
			}
	};
	try {
		while (left > 0) {
			give();
			const k = returned.pop() ?? (next < count ? next++ : done.indexOf(0));
			const own = steps(k);
			for (let step = own.next(); ; step = own.next()) {
				if (step.done) {
					finish(k, step.value);
					break;
				}
				if (!due()) continue;
				if (!(await pause())) return false;
				if (done[k]) break;
			}
		}
		return true;
	} finally {
		ended = true;
	}
}

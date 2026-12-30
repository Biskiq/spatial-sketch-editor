/**
 * The longest step of cooperative work, without what the machine did meanwhile. Another process that
 * takes the core and a garbage collection fall on some step of one run and not on the same step of
 * all of them, and `make` must do the same steps every time. So each step counts by its quickest run.
 */
export function longestStepMs<T>(
	make: () => Generator<unknown, T, unknown>,
	runs = 5,
): { readonly value: T; readonly steps: number; readonly longestMs: number } {
	let value!: T;
	let quickest: number[] = [];
	for (let run = 0; run < runs; run++) {
		const took: number[] = [];
		const work = make();
		for (;;) {
			const from = performance.now();
			const step = work.next();
			took.push(performance.now() - from);
			if (!step.done) continue;
			value = step.value;
			break;
		}
		if (run > 0 && took.length !== quickest.length)
			throw new Error(`The work took ${took.length} steps, and ${quickest.length} before.`);
		quickest = run === 0 ? took : quickest.map((ms, i) => Math.min(ms, took[i]!));
	}
	return { value, steps: quickest.length, longestMs: quickest.reduce((a, b) => Math.max(a, b), 0) };
}

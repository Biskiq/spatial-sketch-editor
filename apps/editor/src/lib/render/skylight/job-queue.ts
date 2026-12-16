/** One cancellable job at a time; requests made while it runs coalesce into
 * one rerun. */
export function createJobQueue(
	run: (signal: AbortSignal) => Promise<void>,
	settled: (error: unknown, aborted: boolean) => void,
) {
	let job: AbortController | null = null;
	let requested = false;
	let running: Promise<void> | null = null;
	let requests = 0;
	let coalesced = 0;
	let starts = 0;
	let aborts = 0;
	async function drain(): Promise<void> {
		try {
			while (requested) {
				requested = false;
				const controller = new AbortController();
				job = controller;
				starts += 1;
				try {
					await run(controller.signal);
				} catch (error) {
					settled(error, controller.signal.aborted);
				} finally {
					job = null;
				}
			}
		} finally {
			running = null;
		}
	}
	return {
		request() {
			requests += 1;
			// One running job at a time; any arrival while it runs or while a
			// rerun is pending coalesces into the latest single rerun.
			if (requested || running !== null) coalesced += 1;
			requested = true;
			running ??= Promise.resolve().then(drain);
		},
		abort: () => {
			if (job !== null) aborts += 1;
			job?.abort();
		},
		busy: () => running !== null,
		settled: () => running,
		stats: () => ({ requests, coalesced, starts, aborts, busy: running !== null }),
	};
}

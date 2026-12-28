/**
 * G4 · what went wrong on a device, and for whom.
 *
 * An error that nobody caught may be of anybody's work, so all that was under way then has failed. It
 * says nothing of work that begins later: the next session starts with a clean slate.
 */
export type Faults = {
	note(message: string): void;
	/** Tells the latest fault since now, or `null`. */
	since(): () => string | null;
};

export function createFaults(): Faults {
	let count = 0;
	let last: string | null = null;
	return {
		note(message) {
			count++;
			last = message.slice(0, 220);
		},
		since() {
			const born = count;
			return () => (count === born ? null : last);
		},
	};
}

/** How often kernels are built anew after they were refused. A program that is wrong stays wrong. */
const TRIES = 3;

/** Kernels that are built once, and again after the device was lost or would not have them. */
export function keepOpening<T>(
	name: string,
	faults: Faults,
	build: () => Promise<T | null>,
): { get(): Promise<T | null>; forget(): void } {
	let opening: Promise<T | null> | null = null;
	let refused = 0;
	return {
		get() {
			if (opening) return opening;
			if (refused >= TRIES) {
				faults.note(`${name}: refused ${refused} times`);
				return Promise.resolve(null);
			}
			const own = build().catch((error) => {
				refused++;
				faults.note(`${name}: ${String(error)}`);
				if (opening === own) opening = null;
				return null;
			});
			opening = own;
			return own;
		},
		/** The device is gone. What it refused says nothing of the next. */
		forget() {
			opening = null;
			refused = 0;
		},
	};
}

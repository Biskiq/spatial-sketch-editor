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

/**
 * Kernels that are built once, and again after the device was lost or would not have them.
 *
 * `null` from `build` says that there is no device for now. Nothing is kept of it: whoever asks next
 * asks for a device again, once each time. Only kernels that a device refused count as tries.
 */
export function keepOpening<T>(
	name: string,
	faults: Faults,
	/**
	 * `gone` tells that the device of this very build is lost, and whether that is of the one that
	 * stands: a device that was given up before may be lost long after another took its place.
	 */
	build: (gone: () => boolean) => Promise<T | null>,
): { get(): Promise<T | null>; forget(): void } {
	let builds = 0;
	let standing: { readonly build: number; readonly kernels: Promise<T | null> } | null = null;
	/** The builds that were refused, of the devices that may still be there. */
	let refused: number[] = [];
	/** No build up to this one has a device any more. */
	let lost = 0;
	const lose = (upTo: number): boolean => {
		// What lost devices refused says nothing of the next.
		refused = refused.filter((build) => build > upTo);
		lost = Math.max(lost, upTo);
		if (standing && standing.build > upTo) return false;
		standing = null;
		return true;
	};
	return {
		get() {
			if (standing) return standing.kernels;
			if (refused.length >= TRIES) {
				faults.note(`${name}: refused ${refused.length} times`);
				return Promise.resolve(null);
			}
			const own = ++builds;
			const drop = () => {
				if (standing?.build === own) standing = null;
				return null;
			};
			const kernels = (async () => build(() => lose(own)))().then(
				// Kernels of a device that was lost while they were built are of no use.
				(made) => (made === null || own <= lost ? drop() : made),
				(error) => {
					// Neither is what it had against them.
					if (own > lost) {
						refused.push(own);
						faults.note(`${name}: ${String(error)}`);
					}
					return drop();
				},
			);
			standing = { build: own, kernels };
			return kernels;
		},
		/** Every device so far is gone. */
		forget: () => void lose(builds),
	};
}

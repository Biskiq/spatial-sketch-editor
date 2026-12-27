/**
 * G4 · what goes along when a World leaves its Canvas.
 *
 * Stage and Preview each draw with a device of their own, and that of a Canvas ends with it. Solved
 * light that is only there is copied once, while the World leaves, and nothing waits for it but the end
 * of that device.
 */
const HELD = new WeakMap<object, Promise<unknown>>();
/** A device is not kept from ending for longer, whatever became of the copy. */
const MOST_MS = 2000;

/** Whoever ends `device` waits for `until`. */
export function holdDevice(device: object, until: Promise<unknown>): void {
	HELD.set(device, Promise.all([HELD.get(device), until]));
}

/** Resolves when nobody needs `device` any longer. */
export async function deviceUnheld(device: object | null | undefined): Promise<void> {
	const held = device && HELD.get(device);
	if (!held) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise((resolve) => (timer = setTimeout(resolve, MOST_MS)));
	await Promise.race([held.catch(() => null), late]);
	clearTimeout(timer);
}

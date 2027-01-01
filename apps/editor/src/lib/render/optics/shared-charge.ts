/**
 * One capacity charge for an object that several owners keep alive.
 *
 * The receiver mesh of a job is read by its session, by the picture on screen and by
 * the picture that replaces it. Its memory exists once, so it is charged once, from
 * the first holder until the last.
 */
import type { CapacityResidencyClass, OpticalCapacity } from './capacity';

export type SharedCharge = {
	/** What the object costs, whoever holds it; 0 after this hold is released. */
	bytes(): number;
	/** True while somebody else holds the object too. */
	shared(): boolean;
	released(): boolean;
	release(): void;
};

type Charged = { holders: number; readonly bytes: number; readonly free: () => void };

const LEDGERS = new WeakMap<object, WeakMap<object, Charged>>();

/** Hold `object`, charging `cpu` bytes if nobody holds it yet; null when they do not fit. */
export function holdShared(
	capacity: OpticalCapacity,
	object: object,
	owner: string,
	cpu: number,
	residencyClass: CapacityResidencyClass,
	savesMs = 0,
): SharedCharge | null {
	let ledger = LEDGERS.get(capacity.ledgerIdentity);
	if (!ledger) LEDGERS.set(capacity.ledgerIdentity, (ledger = new WeakMap()));
	let charged = ledger.get(object);
	if (!charged) {
		const lease = capacity.reserve(owner, { gpu: 0, cpu }, residencyClass, savesMs);
		if (!lease) return null;
		charged = { holders: 0, bytes: cpu, free: () => lease.release() };
		ledger.set(object, charged);
	}
	const held = charged;
	held.holders += 1;
	let released = false;
	return {
		bytes: () => (released ? 0 : held.bytes),
		shared: () => !released && held.holders > 1,
		released: () => released,
		release() {
			if (released) return;
			released = true;
			held.holders -= 1;
			if (held.holders > 0) return;
			ledger.delete(object);
			held.free();
		},
	};
}

/** Hold several objects, or none of them. */
export function holdAllShared(
	capacity: OpticalCapacity,
	parts: readonly { readonly object: object; readonly bytes: number }[],
	owner: string,
	residencyClass: CapacityResidencyClass,
): SharedCharge[] | null {
	const holds: SharedCharge[] = [];
	for (const { object, bytes } of parts) {
		const hold = holdShared(capacity, object, owner, bytes, residencyClass);
		if (!hold) {
			for (const held of holds) held.release();
			return null;
		}
		holds.push(hold);
	}
	return holds;
}

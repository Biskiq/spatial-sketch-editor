/**
 * One optical budget for the whole page.
 *
 * Each canvas keeps its own ledger, since its leases end with its renderer. They all draw on the
 * same limits: what any of them holds is not there for the others.
 */
import { createOpticalCapacity, type CapacityLimits, type OpticalCapacity } from './capacity';

export function createAppCapacity(limits: CapacityLimits, evictionHalfLifeMs?: number) {
	const ledgers = new Set<OpticalCapacity>();
	return {
		/** A ledger that shares the limits until it leaves. */
		join(): { readonly capacity: OpticalCapacity; leave(): void } {
			const capacity: OpticalCapacity = createOpticalCapacity(limits, {
				...(evictionHalfLifeMs === undefined ? {} : { evictionHalfLifeMs }),
				others() {
					let gpu = 0;
					let cpu = 0;
					for (const other of ledgers) {
						if (other === capacity) continue;
						const held = other.held();
						gpu += held.gpu;
						cpu += held.cpu;
					}
					return { gpu, cpu };
				},
			});
			ledgers.add(capacity);
			return { capacity, leave: () => void ledgers.delete(capacity) };
		},
		ledgers: () => ledgers.size,
	};
}

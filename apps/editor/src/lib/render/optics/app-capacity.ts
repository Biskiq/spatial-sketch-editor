/**
 * One optical budget for the whole page.
 *
 * Each canvas keeps its own ledger, since its leases end with its renderer. They all draw on the
 * same limits: what any of them holds is not there for the others.
 *
 * An elastic budget follows what the work turns out to need. No browser says how much memory a
 * machine can spare, so the page finds out: there is twice as much room as was ever asked for, and
 * less for a while when the page answers late or an allocation fails. A job in a worker that asks for
 * more than that need not wait for the next one: it may double the room once by itself.
 */
import {
	createOpticalCapacity,
	type CapacityDemand,
	type CapacityLimits,
	type OpticalCapacity,
} from './capacity';
import { appLimits, OPTICAL_FLOOR_POLICY, readHostDeviceMemory } from './resource-policy';

/** Room at the start and for each byte that was asked for. */
const ROOM = 2;
/** How long room stays reduced after a strain; twice as long each time. */
const HOLD_MS = 60_000;
const LONGEST_HOLD_MS = 16 * HOLD_MS;

const times = (limits: CapacityLimits, factor: number): CapacityLimits => ({
	gpu: limits.gpu * factor,
	cpu: limits.cpu * factor,
	...(limits.unified === undefined ? {} : { unified: limits.unified * factor }),
	...(limits.peak === undefined ? {} : { peak: limits.peak * factor }),
});

export function createAppCapacity(
	base: CapacityLimits,
	options: {
		readonly evictionHalfLifeMs?: number;
		readonly elastic?: boolean;
		readonly now?: () => number;
	} = {},
) {
	const { evictionHalfLifeMs, elastic = false, now = () => performance.now() } = options;
	const ledgers = new Set<OpticalCapacity>();
	let factor = elastic ? ROOM : 1;
	let needed = 1;
	let most = Number.POSITIVE_INFINITY;
	let heldUntil = 0;
	let hold = HOLD_MS;

	/** What one of the ledgers asked for since it began, and whether the machine was strained. */
	function learn(demand: CapacityDemand, strained: boolean): void {
		if (!elastic) return;
		const at = now();
		const share = (bytes: number, of: number | undefined) => (of ? bytes / of : 0);
		needed = Math.max(
			needed,
			share(demand.gpu, base.gpu),
			share(demand.cpu, base.cpu),
			share(demand.unified, base.unified),
		);
		if (at >= heldUntil) {
			most = Number.POSITIVE_INFINITY;
			if (strained) {
				most = Math.max(1, factor / 2);
				heldUntil = at + hold;
				hold = Math.min(LONGEST_HOLD_MS, 2 * hold);
			}
		}
		const next = Math.min(most, Math.max(ROOM, ROOM * needed));
		if (next === factor) return;
		factor = next;
		for (const ledger of ledgers) ledger.setLimits(times(base, factor));
	}

	return {
		/** A ledger that shares the limits until it leaves. */
		join(): { readonly capacity: OpticalCapacity; leave(): void } {
			const capacity: OpticalCapacity = createOpticalCapacity(times(base, factor), {
				...(evictionHalfLifeMs === undefined ? {} : { evictionHalfLifeMs }),
				...(elastic
					? {
							ceiling: null,
							learn,
							// As far as `learn` would go for work that fills the room there is.
							reach: () => (now() >= heldUntil ? times(base, ROOM * factor) : null),
						}
					: {}),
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

let page: ReturnType<typeof createAppCapacity> | null = null;
/** The page's one optical budget, made when the first part of the page asks for it. */
export const pageCapacity = (): ReturnType<typeof createAppCapacity> =>
	(page ??= createAppCapacity(appLimits({ deviceMemory: readHostDeviceMemory() }), {
		evictionHalfLifeMs: OPTICAL_FLOOR_POLICY.evictionHalfLifeMs,
		elastic: (readHostDeviceMemory() ?? 0) >= 8,
	}));

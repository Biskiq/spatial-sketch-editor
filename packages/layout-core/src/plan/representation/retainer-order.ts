/** Retained-entry ordering and id insertion, shared by the Plan retainer. */
import type { PlanSubRef } from './types';

/**
 * Two placements of one source, in the order the fragment comparator declares.
 *
 * Within a source every fragment shares its kind and id, so the interval is the whole
 * remaining order — which is why a source's placements can be sorted once, when they are
 * derived, instead of on every evaluation.
 */
export function compareEntries(
	left: { readonly subRef: PlanSubRef | null },
	right: { readonly subRef: PlanSubRef | null },
): number {
	const leftStart = left.subRef?.kind === 'interval' ? left.subRef.start : 0;
	const rightStart = right.subRef?.kind === 'interval' ? right.subRef.start : 0;
	if (leftStart !== rightStart) return leftStart - rightStart;
	const leftEnd = left.subRef?.kind === 'interval' ? left.subRef.end : 0;
	const rightEnd = right.subRef?.kind === 'interval' ? right.subRef.end : 0;
	return leftEnd - rightEnd;
}

export function compareCodeUnits(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

/** The index `id` occupies in a sorted id list, by binary search (`ids` stays sorted). */
export function insertionPoint(ids: readonly string[], id: string): number {
	let low = 0;
	let high = ids.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (compareCodeUnits(ids[middle]!, id) < 0) low = middle + 1;
		else high = middle;
	}
	return low;
}

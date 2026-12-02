/**
 * `layout-level-reuse.ts` — when a Level's projection is unchanged content.
 *
 * A whole-Level reuse is sound only when the projection names the same authored
 * values: the compiler's output is a pure function of them. Identity alone is
 * too strict at the real acceptance seam, because admission validates and
 * normalizes the envelope, so the second admission's unchanged records are equal
 * values with different object identities. Content comparison is the key that
 * survives that normalization.
 *
 * The reference ledger is deliberately **not** part of the comparison. It is
 * copy-on-write, so adding or removing any record changes it, while nothing the
 * geometry compiler reads depends on it. Including it made every add or delete
 * recompile every Level.
 */
import type { LayoutLevelProjection } from '../wall/types';
import { sameAuthored } from './reuse';

/** Whether one Level's projection is the same authored content as `previous`. */
export function sameProjectionContent(
	previous: LayoutLevelProjection,
	next: LayoutLevelProjection,
): boolean {
	if (previous === next) return true;
	if (previous.units !== next.units || previous.formatVersion !== next.formatVersion) return false;
	return (
		sameRecords(previous.levels, next.levels) &&
		sameRecords(previous.junctions, next.junctions) &&
		sameRecords(previous.walls, next.walls) &&
		sameRecords(previous.rooms, next.rooms) &&
		sameRecords(previous.openings, next.openings) &&
		sameRecords(previous.objects, next.objects) &&
		sameRecords(previous.regions, next.regions)
	);
}

/** Element-wise content: a projection is the same when its records are equal. */
function sameRecords(previous: readonly unknown[], next: readonly unknown[]): boolean {
	if (previous === next) return true;
	if (previous.length !== next.length) return false;
	for (let index = 0; index < previous.length; index += 1) {
		if (!sameAuthored(previous[index], next[index])) return false;
	}
	return true;
}

/**
 * Whether a one-Level document still carries records of this Level.
 *
 * A planner candidate derived from the stored document shares the records its
 * edit did not replace, even when the projection as a whole moved (an added
 * Wall, a bent centreline). A foreign document that happens to reuse the Level
 * id shares none, so it cannot displace the project's store. Structural equality
 * is checked first; this is the cheaper answer once an edit moved the content.
 */
export function sharesLevelRecords(
	previous: LayoutLevelProjection,
	next: LayoutLevelProjection,
): boolean {
	const retained = new Set<object>();
	const remember = (records: readonly unknown[]): void => {
		for (const record of records) {
			if (typeof record === 'object' && record !== null) retained.add(record);
		}
	};
	remember(previous.levels);
	remember(previous.junctions);
	remember(previous.walls);
	remember(previous.rooms);
	remember(previous.openings);
	remember(previous.objects);
	remember(previous.regions);
	const shares = (records: readonly unknown[]): boolean =>
		records.some((record) => typeof record === 'object' && record !== null && retained.has(record));
	return (
		shares(next.levels) ||
		shares(next.junctions) ||
		shares(next.walls) ||
		shares(next.rooms) ||
		shares(next.openings) ||
		shares(next.objects) ||
		shares(next.regions)
	);
}

/**
 * ML6b — the plane a Region's edits stand on.
 *
 * A Region's floor-local `elevation` is measured from its own Level's datum,
 * never from the working datum: reading the working datum would move, turn,
 * resize or preview a raised Region by a whole storey (#460 §8.2). Every
 * gesture, mark, candidate and refusal tag in `region-gesture-session` reads
 * its base here. Both readers are total: a Region the accepted document no
 * longer carries stands where it would be created, on the working datum.
 */
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';

import { levelBaseY, type StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';

/** The domain half `levelBaseY` reads; aliased so this leaf imports no extra type. */
type SubjectDomain = Parameters<typeof levelBaseY>[0];

/** The world base of the Region at `region`'s own Level. */
export function regionBaseY(
	domain: SubjectDomain,
	region: { readonly levelId: string | undefined },
): number {
	return levelBaseY(domain, region.levelId);
}

/** The world base of the Region with `regionId`, or the working datum once it is gone. */
export function regionBaseOf(
	ctx: StageAdapterContext,
	document: LayoutDocumentWallFirst,
	regionId: string,
): number {
	const region = document.regions.find((candidate) => candidate.id === regionId);
	if (region === undefined) return levelBaseY(ctx.snapshot.domain, undefined);
	return regionBaseY(ctx.snapshot.domain, region);
}

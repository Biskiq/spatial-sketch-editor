/**
 * SP3 §11 · a Region edit that keeps the floor-backed Space following it
 * preserves that Space too, so a selected Space survives its floor's move,
 * turn or reshape instead of clearing for want of correspondence.
 */
import { spaceFollowingRegion } from '@portfolio/layout-core/room';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import type { CorrespondenceEntry } from '@portfolio/project-model/f4';
import type { SemanticReference } from '@portfolio/project-model/references';

export function followingSpacePreserved(
	before: LayoutDocumentWallFirst,
	after: LayoutDocumentWallFirst,
	subject: { readonly kind: string; readonly id: string },
	roomReference: (roomId: string) => SemanticReference,
): CorrespondenceEntry[] {
	if (subject.kind !== 'region') return [];
	const space = spaceFollowingRegion(before, subject.id);
	if (space === undefined || spaceFollowingRegion(after, subject.id)?.id !== space.id) return [];
	const reference = roomReference(space.id);
	return [{ relation: 'preserved', before: reference, after: reference }];
}

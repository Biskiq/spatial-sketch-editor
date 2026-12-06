import type { LayoutDocumentFields } from '../wall/types';

/** The first Level's datum; every world vertical value is measured from it. */
export function floorElevationOf(document: LayoutDocumentFields): number {
	const level = document.levels[0];
	if (level === undefined) throw new Error('A wall-first document needs one Level');
	return level.elevation;
}

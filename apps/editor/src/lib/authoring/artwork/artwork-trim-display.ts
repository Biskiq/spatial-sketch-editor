/**
 * The Crop and Straighten source preview's one sizing rule.
 *
 * The task shows the verified, EXIF-oriented original beneath its crop
 * boundary. A square 180 px edge is the budget; the long edge takes it and the
 * short edge follows the source's own displayed aspect, so a portrait stays
 * tall and narrow and a landscape stays wide and short. This is display only:
 * no persisted derivative and no second image authority.
 */
export const ARTWORK_TRIM_DISPLAY_EDGE = 180;
/** The transient canvas' long edge; the task never holds a full-size copy. */
export const ARTWORK_TRIM_SOURCE_EDGE = 512;

export function artworkTrimDisplayBox(aspect: number): { width: number; height: number } {
	const safe = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
	return safe >= 1
		? { width: ARTWORK_TRIM_DISPLAY_EDGE, height: ARTWORK_TRIM_DISPLAY_EDGE / safe }
		: { width: ARTWORK_TRIM_DISPLAY_EDGE * safe, height: ARTWORK_TRIM_DISPLAY_EDGE };
}

export function artworkTrimSourceScale(width: number, height: number): number {
	const edge = Math.max(width, height);
	return edge > ARTWORK_TRIM_SOURCE_EDGE ? ARTWORK_TRIM_SOURCE_EDGE / edge : 1;
}

/**
 * P9 review — the Crop and Straighten source keeps the displayed aspect.
 *
 * The task's 180 px box takes the long edge and the short edge follows the
 * oriented source, so portrait and landscape originals are neither squashed
 * nor cropped by the display. The transient canvas is separately bounded.
 */
import { describe, expect, it } from 'vitest';
import {
	ARTWORK_TRIM_DISPLAY_EDGE,
	ARTWORK_TRIM_SOURCE_EDGE,
	artworkTrimDisplayBox,
	artworkTrimSourceScale,
} from '$lib/authoring/artwork/artwork-trim-display';

describe('Crop and Straighten source display', () => {
	it('fills the box long edge for landscape and portrait sources', () => {
		expect(artworkTrimDisplayBox(2)).toEqual({
			width: ARTWORK_TRIM_DISPLAY_EDGE,
			height: ARTWORK_TRIM_DISPLAY_EDGE / 2,
		});
		expect(artworkTrimDisplayBox(0.5)).toEqual({
			width: ARTWORK_TRIM_DISPLAY_EDGE / 2,
			height: ARTWORK_TRIM_DISPLAY_EDGE,
		});
		const square = artworkTrimDisplayBox(1);
		expect(square).toEqual({
			width: ARTWORK_TRIM_DISPLAY_EDGE,
			height: ARTWORK_TRIM_DISPLAY_EDGE,
		});
	});

	it('preserves the actual aspect in both orientations', () => {
		for (const aspect of [0.25, 2 / 3, 1, 1.5, 3]) {
			const box = artworkTrimDisplayBox(aspect);
			expect(box.width / box.height).toBeCloseTo(aspect, 10);
			expect(Math.max(box.width, box.height)).toBe(ARTWORK_TRIM_DISPLAY_EDGE);
		}
	});

	it('bounds the transient display decode and never upscales it', () => {
		expect(artworkTrimSourceScale(4096, 2731)).toBeCloseTo(ARTWORK_TRIM_SOURCE_EDGE / 4096, 12);
		expect(artworkTrimSourceScale(130, 90)).toBe(1);
		expect(artworkTrimSourceScale(0.1, 0.1)).toBe(1);
	});
});

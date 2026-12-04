// @vitest-environment jsdom
/**
 * P9 — the Stage's exact source-alpha cache.
 *
 * Terminal readback failure is a typed result for that exact decoded source,
 * reported once so the Artwork's image lease can be retried. The cache keeps
 * its 32-tile bound and starts empty after a replacement source.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createArtworkAlphaCache } from '$lib/render/artwork/artwork-alpha';

type Readback = { alpha: number; fail: boolean; reads: number };

function image(width: number, height: number): HTMLImageElement {
	return { naturalWidth: width, naturalHeight: height } as HTMLImageElement;
}

function installCanvas(readback: Readback): void {
	const context = {
		clearRect: vi.fn(),
		drawImage: vi.fn(),
		getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => {
			readback.reads += 1;
			if (readback.fail) throw new Error('Readback unavailable');
			const data = new Uint8ClampedArray(width * height * 4);
			for (let i = 0; i < width * height; i += 1) data[i * 4 + 3] = readback.alpha;
			return { data };
		}),
	};
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
		(() => context) as unknown as typeof HTMLCanvasElement.prototype.getContext,
	);
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Artwork source alpha cache', () => {
	it('samples visible and clear pixels from original texels', () => {
		const readback = { alpha: 255, fail: false, reads: 0 };
		installCanvas(readback);
		const cache = createArtworkAlphaCache();
		const source = cache.source(image(130, 90));
		expect(source.hit(0.5, 0.5)).toBe('visible');
		readback.alpha = 0;
		expect(source.hit(0.5, 0.5)).toBe('visible');
		// A different tile reads the new value; recency is per tile.
		expect(source.hit(0.99, 0.99)).toBe('clear');
		expect(readback.reads).toBe(2);
		source.release();
		cache.dispose();
	});

	it('reports one terminal failure, then keeps the typed result without more reads', () => {
		const readback = { alpha: 255, fail: false, reads: 0 };
		installCanvas(readback);
		const cache = createArtworkAlphaCache();
		const onTerminal = vi.fn();
		const faulted = cache.source(image(130, 90), onTerminal);
		readback.fail = true;
		readback.reads = 0;
		expect(faulted.hit(0.5, 0.5)).toBe('picking-unavailable');
		expect(onTerminal).toHaveBeenCalledTimes(1);
		const afterFailure = readback.reads;
		expect(faulted.hit(0.25, 0.25)).toBe('picking-unavailable');
		expect(faulted.hit(0.75, 0.75)).toBe('picking-unavailable');
		expect(onTerminal).toHaveBeenCalledTimes(1);
		expect(readback.reads).toBe(afterFailure);

		// A replacement source is a new lease entry and samples again.
		readback.fail = false;
		expect(cache.source(image(130, 90), onTerminal).hit(0.5, 0.5)).toBe('visible');
		expect(onTerminal).toHaveBeenCalledTimes(1);
		faulted.release();
		cache.dispose();
	});

	it('retains only the 32 most recent tiles', () => {
		const readback = { alpha: 255, fail: false, reads: 0 };
		installCanvas(readback);
		const cache = createArtworkAlphaCache();
		const width = 64 * 40;
		const source = cache.source(image(width, 1));
		const read = (column: number) => source.hit((column * 64 + 0.5) / width, 0.5);
		for (let column = 0; column < 40; column += 1) expect(read(column)).toBe('visible');
		expect(readback.reads).toBe(40);
		// The eight oldest tiles were evicted, the 32 newest remain.
		for (let column = 8; column < 40; column += 1) read(column);
		expect(readback.reads).toBe(40);
		read(0);
		expect(readback.reads).toBe(41);
		source.release();
		cache.dispose();
	});
});

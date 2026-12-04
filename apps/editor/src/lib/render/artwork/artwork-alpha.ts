const EDGE = 64;
const MAX_TILES = 32;

type Tile = { alpha: Uint8Array; stride: number };
export type ArtworkAlphaResult = 'visible' | 'clear' | 'picking-unavailable';

export function sampleArtworkAlpha(
	width: number,
	height: number,
	u: number,
	v: number,
	read: (x: number, y: number) => number,
): number {
	const x = u * width - 0.5;
	const y = (1 - v) * height - 0.5;
	const left = Math.floor(x);
	const top = Math.floor(y);
	const dx = x - left;
	const dy = y - top;
	const clamp = (index: number, size: number) => Math.max(0, Math.min(index, size - 1));
	const x0 = clamp(left, width);
	const x1 = clamp(left + 1, width);
	const y0 = clamp(top, height);
	const y1 = clamp(top + 1, height);
	const upper = read(x0, y0) * (1 - dx) + read(x1, y0) * dx;
	const lower = read(x0, y1) * (1 - dx) + read(x1, y1) * dx;
	return (upper * (1 - dy) + lower * dy) / 255;
}

/**
 * Created for the Stage scope only. A source object represents one verified
 * image lease entry. `onTerminal` reports the exact source's first terminal
 * sampling failure, so the Artwork can offer its existing image recovery.
 */
export function createArtworkAlphaCache() {
	const tiles = new Map<string, Tile>();
	let canvas: HTMLCanvasElement | undefined;
	let nextSource = 0;

	return {
		source(image: HTMLImageElement, onTerminal?: () => void) {
			const prefix = `${nextSource++}:`;
			const width = image.naturalWidth;
			const height = image.naturalHeight;
			let unavailable = false;
			let released = false;
			function read(x: number, y: number): number {
				const left = Math.floor(x / EDGE) * EDGE;
				const top = Math.floor(y / EDGE) * EDGE;
				const key = `${prefix}${left}/${top}`;
				let tile = tiles.get(key);
				if (tile === undefined) {
					if (canvas === undefined) {
						canvas = document.createElement('canvas');
						canvas.width = canvas.height = EDGE;
					}
					const context = canvas.getContext('2d', { willReadFrequently: true });
					if (context === null) throw new Error('Artwork alpha readback is unavailable.');
					const stride = Math.min(EDGE, width - left);
					const rows = Math.min(EDGE, height - top);
					context.clearRect(0, 0, EDGE, EDGE);
					context.drawImage(image, left, top, stride, rows, 0, 0, stride, rows);
					const rgba = context.getImageData(0, 0, stride, rows).data;
					const alpha = new Uint8Array(stride * rows);
					for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[4 * i + 3];
					tile = { alpha, stride };
				}
				tiles.delete(key);
				tiles.set(key, tile);
				if (tiles.size > MAX_TILES) {
					const oldest = tiles.keys().next();
					if (!oldest.done) tiles.delete(oldest.value);
				}
				return tile.alpha[(y - top) * tile.stride + x - left];
			}
			return {
				hit(u: number, v: number): ArtworkAlphaResult {
					if (released || unavailable) return 'picking-unavailable';
					try {
						return sampleArtworkAlpha(width, height, u, v, read) >= 0.5 ? 'visible' : 'clear';
					} catch {
						if (!unavailable) onTerminal?.();
						unavailable = true;
						return 'picking-unavailable';
					}
				},
				release() {
					released = true;
					for (const key of tiles.keys()) if (key.startsWith(prefix)) tiles.delete(key);
				},
			};
		},
		dispose() {
			tiles.clear();
			if (canvas) canvas.width = canvas.height = 0;
			canvas = undefined;
		},
	};
}

/**
 * The Study's original Artwork, generated from arithmetic: no third-party pixels.
 * "Study in Ochre and Slate" is authored for this repository and released under
 * CC0-1.0, so the saved project never carries a probe, museum or borrowed image.
 * The encoder is deterministic (fixed zlib level, no metadata), so the digest is
 * a recipe pin that a reviewer can recompute.
 */
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

export const STUDY_ARTWORK_SIZE = { width: 480, height: 600 } as const;
/** `sha256-<hex>` of the exact PNG bytes. Update with the generator, never by hand. */
export const STUDY_ARTWORK_SHA256 =
	'sha256-4e1c0b84afd85f2180587660834400e837badbbbc2e6a057d9e04ff6498a6799';

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function concat(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

function uint32(value: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, value);
	return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
	const body = concat([new TextEncoder().encode(type), data]);
	return concat([uint32(data.length), body, uint32(crc32(body))]);
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const smooth = (edge0: number, edge1: number, x: number) => {
	const t = clamp01((x - edge0) / (edge1 - edge0));
	return t * t * (3 - 2 * t);
};

/** Ochre field, slate column, a pale disc and a thin terracotta horizon. */
function pixel(x: number, y: number): [number, number, number] {
	const u = x / STUDY_ARTWORK_SIZE.width;
	const v = y / STUDY_ARTWORK_SIZE.height;
	let rgb: [number, number, number] = [
		mix(205, 176, v),
		mix(150, 118, v),
		mix(62, 44, v),
	];
	const slate = smooth(0.52, 0.54, u) * (1 - smooth(0.82, 0.84, u));
	rgb = rgb.map((c, i) => mix(c, [58, 70, 84][i]! + 18 * v, slate)) as [number, number, number];
	const d = Math.hypot((u - 0.34) * 0.8, v - 0.36);
	const disc = 1 - smooth(0.14, 0.15, d);
	rgb = rgb.map((c, i) => mix(c, [238, 228, 205][i]!, disc)) as [number, number, number];
	const horizon = smooth(0.7, 0.702, v) * (1 - smooth(0.716, 0.718, v));
	rgb = rgb.map((c, i) => mix(c, [168, 78, 52][i]!, horizon)) as [number, number, number];
	return rgb.map((c) => Math.round(Math.min(255, Math.max(0, c)))) as [number, number, number];
}

export function studyArtworkPng(): Uint8Array {
	const { width, height } = STUDY_ARTWORK_SIZE;
	const raw = new Uint8Array((width * 3 + 1) * height);
	for (let y = 0; y < height; y++) {
		const row = y * (width * 3 + 1);
		raw[row] = 0;
		for (let x = 0; x < width; x++) {
			const [r, g, b] = pixel(x, y);
			raw[row + 1 + x * 3] = r;
			raw[row + 2 + x * 3] = g;
			raw[row + 3 + x * 3] = b;
		}
	}
	const header = new Uint8Array(13);
	const view = new DataView(header.buffer);
	view.setUint32(0, width);
	view.setUint32(4, height);
	header[8] = 8; // bit depth
	header[9] = 2; // truecolour RGB
	return concat([
		new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk('IHDR', header),
		chunk('IDAT', new Uint8Array(deflateSync(raw, { level: 9 }))),
		chunk('IEND', new Uint8Array(0)),
	]);
}

export function studyArtworkSha256(bytes: Uint8Array = studyArtworkPng()): string {
	return `sha256-${createHash('sha256').update(bytes).digest('hex')}`;
}

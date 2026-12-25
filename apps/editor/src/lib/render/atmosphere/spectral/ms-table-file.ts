/**
 * A solved directional table as bytes: what the app ships and what a browser keeps.
 *
 * The file names the table it holds in full (`directionalTableKey`: data version,
 * recipe, basis and grid). A reader asks for one table by that name and gets it
 * whole, or nothing: another name, a cut file or changed bytes are all "nothing",
 * and the table is solved instead.
 *
 * Little-endian: magic, checksum of everything after it, bytes of the header, the header as
 * JSON padded to 8 bytes, ground irradiance (f64), moments (f32).
 */

import type { SpectralMedium } from './medium';
import type { MsBandDiagnostics, MsBandSolution } from './ms-chords';
import type { MsGridOptions } from './ms-grid';
import { DIRECTIONAL_GRID, directionalTableKey } from './ms-recipe';

const MAGIC = 0x31_53_4d_45; // "EMS1"
const PREAMBLE = 12;

type Header = {
	readonly key: string;
	readonly diagnostics: readonly MsBandDiagnostics[];
};

/** FNV-1a over 32-bit words; the body is a whole number of them. */
function checksum(bytes: Uint8Array, from: number): number {
	const words = new Uint32Array(bytes.buffer, bytes.byteOffset + from, (bytes.length - from) / 4);
	let hash = 0x811c9dc5;
	for (let i = 0; i < words.length; i += 1) hash = Math.imul(hash ^ words[i]!, 0x01000193);
	return hash >>> 0;
}

function sizes(grid: Required<MsGridOptions>): { cosines: number; moments: number } {
	const terms = ((grid.degree + 1) * (grid.degree + 2)) / 2;
	return { cosines: grid.cosineCount, moments: grid.radiusCount * grid.cosineCount * terms };
}

export function encodeDirectionalTable(
	medium: SpectralMedium,
	blocks: readonly MsBandSolution[],
	options: MsGridOptions = {},
): Uint8Array {
	const size = sizes({ ...DIRECTIONAL_GRID, ...options });
	const bands = medium.rayleigh.length;
	const diagnostics: MsBandDiagnostics[] = [];
	for (const block of blocks)
		block.bands.forEach((band, b) => {
			diagnostics[band] = block.diagnostics[b]!;
		});
	for (let band = 0; band < bands; band += 1)
		if (diagnostics[band] === undefined) throw new Error(`directional table: band ${band} missing`);
	const header: Header = { key: directionalTableKey(medium, options), diagnostics };
	const text = new TextEncoder().encode(JSON.stringify(header));
	// The numbers start at a multiple of 8, whatever the length of the header.
	const start = Math.ceil((PREAMBLE + text.length) / 8) * 8;
	const groundBytes = bands * size.cosines * 8;
	const bytes = new Uint8Array(start + groundBytes + bands * size.moments * 4);
	bytes.fill(0x20, PREAMBLE, start);
	bytes.set(text, PREAMBLE);
	const ground = new Float64Array(bytes.buffer, start, bands * size.cosines);
	const moments = new Float32Array(bytes.buffer, start + groundBytes, bands * size.moments);
	for (const block of blocks)
		block.bands.forEach((band, b) => {
			ground.set(
				block.groundIrradiance.subarray(b * size.cosines, (b + 1) * size.cosines),
				band * size.cosines,
			);
			moments.set(
				block.moments.subarray(b * size.moments, (b + 1) * size.moments),
				band * size.moments,
			);
		});
	const view = new DataView(bytes.buffer);
	view.setUint32(0, MAGIC, true);
	view.setUint32(8, start - PREAMBLE, true);
	view.setUint32(4, checksum(bytes, 8), true);
	return bytes;
}

/** The table of `medium` in `data`, or `null` when `data` is not exactly that. */
export function decodeDirectionalTable(
	medium: SpectralMedium,
	data: ArrayBuffer,
	options: MsGridOptions = {},
): MsBandSolution | null {
	if (data.byteLength < PREAMBLE || data.byteLength % 4 !== 0) return null;
	const view = new DataView(data);
	if (view.getUint32(0, true) !== MAGIC) return null;
	const bytes = new Uint8Array(data);
	const size = sizes({ ...DIRECTIONAL_GRID, ...options });
	const bands = medium.rayleigh.length;
	const start = PREAMBLE + view.getUint32(8, true);
	const groundBytes = bands * size.cosines * 8;
	if (start % 8 !== 0 || data.byteLength !== start + groundBytes + bands * size.moments * 4)
		return null;
	if (view.getUint32(4, true) !== checksum(bytes, 8)) return null;
	let header: Header;
	try {
		header = JSON.parse(new TextDecoder().decode(bytes.subarray(PREAMBLE, start))) as Header;
	} catch {
		return null;
	}
	if (header.key !== directionalTableKey(medium, options)) return null;
	return {
		bands: Array.from({ length: bands }, (_, band) => band),
		moments: new Float32Array(data, start + groundBytes, bands * size.moments),
		groundIrradiance: new Float64Array(data, start, bands * size.cosines),
		diagnostics: header.diagnostics,
	};
}

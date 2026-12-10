/**
 * L0 · raw scene-linear evidence files.
 *
 * `*.f32` layout (little-endian, shared with `reference/l0_reference.py`):
 *
 *   bytes 0..7   ASCII magic `BQL0F32\0`
 *   bytes 8..11  uint32 header length H (a multiple of 4)
 *   bytes 12..   H bytes of UTF-8 JSON, space padded
 *   then         float32 values, row-major in `header.shape`
 *
 * The header states the quantity, units, frame and pipeline stage, so one row
 * (one receiver sample at one position and normal) can be read and interpreted
 * without reconstructing a camera pixel. Also: CSV timeseries and the separate
 * fixed display recipe that turns raw values into a beauty PNG.
 */
import { deflateSync } from 'node:zlib';

export const RAW_MAGIC = 'BQL0F32\0';
export const RAW_VERSION = 'l0-raw-f32@1';

export type RawHeader = {
	readonly version: typeof RAW_VERSION;
	/** Row-major dimensions; the last is the component count. */
	readonly shape: readonly number[];
	readonly components: readonly string[];
	readonly quantity: string;
	readonly units: string;
	readonly frame: string;
	readonly stage: string;
	readonly [key: string]: unknown;
};

export function encodeRaw(header: RawHeader, values: Float32Array): Uint8Array {
	const expected = header.shape.reduce((a, b) => a * b, 1);
	if (values.length !== expected) {
		throw new Error(`raw: ${values.length} values for shape ${header.shape.join('×')}`);
	}
	if (header.components.length !== header.shape.at(-1)) {
		throw new Error('raw: one component name per last-axis entry');
	}
	let json = JSON.stringify(header);
	while (Buffer.byteLength(json) % 4 !== 0) json += ' ';
	const head = Buffer.from(json, 'utf8');
	const out = new Uint8Array(12 + head.length + 4 * values.length);
	out.set(Buffer.from(RAW_MAGIC, 'latin1'), 0);
	const view = new DataView(out.buffer);
	view.setUint32(8, head.length, true);
	out.set(head, 12);
	for (let i = 0; i < values.length; i++) view.setFloat32(12 + head.length + 4 * i, values[i]!, true);
	return out;
}

export function decodeRaw(bytes: Uint8Array): { header: RawHeader; values: Float32Array } {
	if (Buffer.from(bytes.subarray(0, 8)).toString('latin1') !== RAW_MAGIC) throw new Error('raw: bad magic');
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const length = view.getUint32(8, true);
	const header = JSON.parse(Buffer.from(bytes.subarray(12, 12 + length)).toString('utf8')) as RawHeader;
	if (header.version !== RAW_VERSION) throw new Error(`raw: unsupported ${String(header.version)}`);
	const count = header.shape.reduce((a, b) => a * b, 1);
	const values = new Float32Array(count);
	for (let i = 0; i < count; i++) values[i] = view.getFloat32(12 + length + 4 * i, true);
	return { header, values };
}

/** One row of a raw array (e.g. one receiver sample) by its leading index. */
export function rawRow(decoded: { header: RawHeader; values: Float32Array }, index: number): Record<string, number> {
	const width = decoded.header.shape.at(-1)!;
	const out: Record<string, number> = {};
	for (const [k, name] of decoded.header.components.entries()) out[name] = decoded.values[index * width + k]!;
	return out;
}

export function csv(rows: readonly Record<string, string | number | boolean | null>[]): string {
	if (rows.length === 0) return '';
	const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
	const cell = (value: unknown) => {
		const text = value === null || value === undefined ? '' : String(value);
		return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
	};
	return [columns.join(','), ...rows.map((row) => columns.map((c) => cell(row[c])).join(','))].join('\n') + '\n';
}

/**
 * The fixed display recipe. It is presentation only and never feeds back into
 * a reading: raw values are scaled by `exposure`, clamped, and sRGB encoded.
 */
export const DISPLAY_RECIPE = {
	version: 'l0-display@1',
	exposure: 1 / Math.PI,
	clamp: [0, 1],
	transfer: 'srgb-oetf',
	note: 'Presentation only. Scene-linear values are in the raw files; this PNG is not a measurement.',
} as const;

function srgb(linear: number): number {
	const c = Math.min(1, Math.max(0, linear));
	return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	out.set(Buffer.from(type, 'latin1'), 4);
	out.set(data, 8);
	view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
	return out;
}

/** Encode `width × height` scene-linear RGB through the display recipe. */
export function beautyPng(width: number, height: number, rgb: Float32Array): Uint8Array {
	const raw = new Uint8Array(height * (1 + 3 * width));
	for (let y = 0; y < height; y++) {
		raw[y * (1 + 3 * width)] = 0;
		for (let x = 0; x < width; x++) {
			for (let k = 0; k < 3; k++) {
				const value = rgb[3 * (y * width + x) + k]! * DISPLAY_RECIPE.exposure;
				raw[y * (1 + 3 * width) + 1 + 3 * x + k] = Math.round(255 * srgb(value));
			}
		}
	}
	const ihdr = new Uint8Array(13);
	const view = new DataView(ihdr.buffer);
	view.setUint32(0, width);
	view.setUint32(4, height);
	ihdr.set([8, 2, 0, 0, 0], 8);
	const parts = [
		Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk('IHDR', ihdr),
		chunk('IDAT', new Uint8Array(deflateSync(raw, { level: 9 }))),
		chunk('IEND', new Uint8Array()),
	];
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

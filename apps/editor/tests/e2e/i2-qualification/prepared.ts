/**
 * I2 · the internal prepared working-light fixture.
 *
 * Writes the complete settled surface working light of a Hall (every coarse
 * chart and every resident page) with a header naming what it was prepared
 * from, and reads it back only where that header, its integrity and its
 * coverage match the live source exactly. Any refusal returns a reason and the
 * consumer realizes the light from the current source instead. Test-only: no
 * publishing reader, release API or delivery dependency exists.
 *
 * File: "BQPL" · u32 LE header length · UTF-8 JSON header · payload of
 * little-endian half floats (RGBA × SURFACE_NORMALS per sample), chart by chart
 * in coverage order. Nothing else is serialized: no worker job, scene graph,
 * history or device handle.
 */
import { createHash } from 'node:crypto';
import type { Mesh, Object3D } from 'three';
import { Matrix4, Vector3 } from 'three';
import { DIRECTION_COUNT } from '$lib/render/skylight/sampling';
import type { SurfaceLight, SurfaceVisibility } from '$lib/render/skylight/surface-field';
import { SURFACE_NORMALS, TILE_EDGE, type SurfaceChart, type SurfaceLayout } from '$lib/render/skylight/surface-layout';
import type { SurfaceGeometry } from '$lib/render/skylight/surface-meshes';

export const PREPARED_FORMAT = 'biskiq.i2.prepared-working-light';
export const PREPARED_VERSION = 1;
const MAGIC = 0x4c505142; // "BQPL" little-endian
const HALVES = 4 * SURFACE_NORMALS;
/** The declared deterministic producer and its build-relevant constants. */
export const PREPARED_RECIPE = `lf5-surface-field/directions=${DIRECTION_COUNT}/normals=${SURFACE_NORMALS}/tile=${TILE_EDGE}`;

export type Precision = 'cpu-f32-to-f16' | 'gpu-f16';

export type PreparedSignatures = {
	/** The immutable source closure: the canonical Save text of the envelope. */
	readonly closure: string;
	readonly geometry: string;
	readonly evaluator: string;
	readonly material: string;
	readonly sky: string;
	readonly light: string;
};

export type PreparedCoverage = {
	readonly key: string;
	readonly role: 'coarse' | 'page';
	readonly width: number;
	readonly height: number;
	/** First sample of this chart in the payload; strictly monotone. */
	readonly offset: number;
};

export type PreparedHeader = {
	readonly format: string;
	readonly version: number;
	readonly endian: 'little';
	readonly recipe: string;
	readonly precision: Precision;
	readonly source: PreparedSignatures;
	readonly paths: readonly string[];
	readonly units: { readonly quantity: 'incident-irradiance-rgb'; readonly exponent: number };
	readonly error: { readonly directions: number; readonly samples: number; readonly coarseLevel: number };
	readonly atlas: { readonly format: 'rgba16f'; readonly normals: number };
	readonly coverage: readonly PreparedCoverage[];
	readonly payload: { readonly bytes: number; readonly sha256: string };
};

export type PreparedCaps = { readonly headerBytes: number; readonly payloadBytes: number };
export const PREPARED_CAPS: PreparedCaps = { headerBytes: 1 << 20, payloadBytes: 64 << 20 };

export type PreparedRead =
	| { readonly kind: 'read'; readonly light: SurfaceLight; readonly allocated: number }
	| { readonly kind: 'refused'; readonly reason: string };

export const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

const round = (v: number) => (Math.abs(v) < 5e-5 ? 0 : Math.round(v * 1e4) / 1e4);

/** Occurrence-relative chart keys: stable names and the mesh's local frame, never a uuid or a world position. */
export function relativeKeys(snapshot: SurfaceGeometry, layout: SurfaceLayout): string[] {
	const byIndex = new Map<number, Object3D>();
	for (const [object, index] of snapshot.objects) byIndex.set(index, object);
	const keys: string[] = new Array(layout.charts.length);
	const used = new Map<string, number>();
	const meshes = layout.ranges.length / 2;
	for (let mesh = 0; mesh < meshes; mesh++) {
		const object = byIndex.get(mesh) as Mesh | undefined;
		const name = object ? object.name || object.parent?.name || 'unnamed' : 'unknown';
		const ordinal = used.get(name) ?? 0;
		used.set(name, ordinal + 1);
		const occurrence = ordinal === 0 ? name : `${name}#${ordinal}`;
		const inverse = new Matrix4().copy(object?.matrixWorld ?? new Matrix4()).invert();
		const first = layout.ranges[2 * mesh]!;
		for (let i = first; i < first + layout.ranges[2 * mesh + 1]!; i++) {
			const chart = layout.charts[i]!;
			const anchor = new Vector3(...chart.anchor).applyMatrix4(inverse);
			const normal = new Vector3(...chart.normal).transformDirection(inverse);
			const edge = (e: readonly number[]) =>
				new Vector3(chart.anchor[0] + e[0]!, chart.anchor[1] + e[1]!, chart.anchor[2] + e[2]!).applyMatrix4(inverse).sub(anchor);
			const tail = (chart.key ?? '').split('|').pop() ?? '';
			keys[i] = [
				occurrence,
				tail,
				...[anchor, normal, edge(chart.edgeU), edge(chart.edgeV)].flatMap((v) => v.toArray().map(round)),
				chart.width,
				chart.height,
			].join('|');
		}
	}
	return keys;
}

function roleOf(layout: SurfaceLayout, index: number): 'coarse' | 'page' {
	return layout.pages.some(({ chart }) => chart === index) ? 'page' : 'coarse';
}

export function writePrepared(input: {
	readonly snapshot: SurfaceGeometry;
	readonly visibility: SurfaceVisibility;
	readonly light: SurfaceLight;
	readonly source: PreparedSignatures;
	readonly precision: Precision;
	readonly paths?: readonly string[];
}): Uint8Array {
	const { visibility, light } = input;
	const keys = relativeKeys(input.snapshot, visibility);
	const coverage: PreparedCoverage[] = [];
	let samples = 0;
	for (const [index, chart] of visibility.charts.entries()) {
		coverage.push({ key: keys[index]!, role: roleOf(visibility, index), width: chart.width, height: chart.height, offset: samples });
		samples += chart.width * chart.height;
	}
	const payload = new Uint16Array(samples * HALVES);
	for (const [index, chart] of visibility.charts.entries()) {
		const from = chart.offset * HALVES;
		payload.set(light.values.subarray(from, from + chart.width * chart.height * HALVES), coverage[index]!.offset * HALVES);
	}
	const bytes = littleEndian(payload);
	const header: PreparedHeader = {
		format: PREPARED_FORMAT,
		version: PREPARED_VERSION,
		endian: 'little',
		recipe: PREPARED_RECIPE,
		precision: input.precision,
		source: input.source,
		paths: input.paths ?? ['sky-visibility'],
		units: { quantity: 'incident-irradiance-rgb', exponent: -Math.log2(light.decode) },
		error: { directions: DIRECTION_COUNT, samples, coarseLevel: visibility.coarseLevel },
		atlas: { format: 'rgba16f', normals: SURFACE_NORMALS },
		coverage,
		payload: { bytes: bytes.length, sha256: sha256(bytes) },
	};
	const text = new TextEncoder().encode(JSON.stringify(header));
	const file = new Uint8Array(8 + text.length + bytes.length);
	const view = new DataView(file.buffer);
	view.setUint32(0, MAGIC, true);
	view.setUint32(4, text.length, true);
	file.set(text, 8);
	file.set(bytes, 8 + text.length);
	return file;
}

function littleEndian(values: Uint16Array): Uint8Array {
	const out = new Uint8Array(values.length * 2);
	const view = new DataView(out.buffer);
	for (let i = 0; i < values.length; i++) view.setUint16(2 * i, values[i]!, true);
	return out;
}

const refuse = (reason: string): PreparedRead => ({ kind: 'refused', reason });

/**
 * Read a prepared file against the live source. Every check runs on the file's
 * own bytes before anything is allocated; the live light is allocated last, at
 * the live field's size, only once the file is admitted.
 */
export function readPrepared(
	file: Uint8Array,
	live: { readonly snapshot: SurfaceGeometry; readonly layout: SurfaceLayout; readonly source: PreparedSignatures; readonly precision: Precision },
	caps: PreparedCaps = PREPARED_CAPS,
): PreparedRead {
	if (file.length < 8) return refuse('truncated: no preamble');
	const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
	if (view.getUint32(0, true) !== MAGIC) return refuse('unsupported_format: magic');
	const headerLength = view.getUint32(4, true);
	if (headerLength > caps.headerBytes) return refuse('cap: header length');
	if (8 + headerLength > file.length) return refuse('truncated: header');
	let header: PreparedHeader;
	try {
		header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.subarray(8, 8 + headerLength)));
	} catch {
		return refuse('corrupt: header');
	}
	if (header?.format !== PREPARED_FORMAT || header.version !== PREPARED_VERSION) return refuse('unsupported_format_version');
	if (header.endian !== 'little' || header.atlas?.format !== 'rgba16f' || header.atlas.normals !== SURFACE_NORMALS)
		return refuse('unsupported_format: atlas');
	if (header.recipe !== PREPARED_RECIPE) return refuse('incompatible: recipe/build');
	if (header.precision !== live.precision) return refuse('incompatible: precision');
	if (!Number.isFinite(header.units?.exponent)) return refuse('corrupt: units');
	// Declared sizes and coverage first: offsets monotone and contiguous, lengths in range.
	const coverage = header.coverage;
	if (!Array.isArray(coverage)) return refuse('corrupt: coverage');
	let samples = 0;
	const keys = new Set<string>();
	for (const entry of coverage) {
		const { width, height, offset, key } = entry ?? {};
		if (!(Number.isInteger(width) && Number.isInteger(height) && width >= 2 && height >= 2 && width <= 4096 && height <= 4096))
			return refuse('corrupt: chart extent');
		if (offset !== samples) return refuse('corrupt: offsets not monotone');
		if (typeof key !== 'string' || keys.has(key)) return refuse('corrupt: chart key');
		keys.add(key);
		samples += width * height;
	}
	const declared = header.payload?.bytes;
	if (declared !== samples * HALVES * 2) return refuse('corrupt: declared payload length');
	if (declared > caps.payloadBytes) return refuse('cap: payload');
	if (8 + headerLength + declared !== file.length) return refuse(8 + headerLength + declared > file.length ? 'truncated: payload' : 'corrupt: trailing bytes');
	const payload = file.subarray(8 + headerLength);
	if (sha256(payload) !== header.payload.sha256) return refuse('integrity: payload hash');
	// Source identity: any signature differing means another source.
	for (const field of ['closure', 'geometry', 'evaluator', 'material', 'sky', 'light'] as const) {
		if (header.source?.[field] !== live.source[field]) return refuse(`stale: ${field}`);
	}
	// Explicit coverage: every live chart has exactly one prepared chart of the same extent.
	const liveKeys = relativeKeys(live.snapshot, live.layout);
	if (liveKeys.length !== coverage.length) return refuse('coverage: chart count');
	const byKey = new Map(coverage.map((entry) => [entry.key, entry]));
	const placements: [SurfaceChart, PreparedCoverage][] = [];
	for (const [index, chart] of live.layout.charts.entries()) {
		const entry = byKey.get(liveKeys[index]!);
		if (!entry || entry.width !== chart.width || entry.height !== chart.height) return refuse('coverage: chart mismatch');
		placements.push([chart, entry]);
	}
	const values = new Uint16Array(live.layout.samples * HALVES);
	const source = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
	for (const [chart, entry] of placements) {
		const to = chart.offset * HALVES;
		const from = entry.offset * HALVES;
		for (let i = 0; i < chart.width * chart.height * HALVES; i++) values[to + i] = source.getUint16(2 * (from + i), true);
	}
	return { kind: 'read', light: { values, decode: 2 ** -header.units.exponent }, allocated: values.byteLength };
}

/** Header of an admitted file, for evidence. */
export function preparedHeader(file: Uint8Array): PreparedHeader {
	const length = new DataView(file.buffer, file.byteOffset).getUint32(4, true);
	return JSON.parse(new TextDecoder().decode(file.subarray(8, 8 + length)));
}

/** Geometry signature: every triangle's positions and each mesh's charts, by value. */
export function geometrySignature(snapshot: SurfaceGeometry): string {
	const positions = new Float64Array(snapshot.triangles.length * 9);
	snapshot.triangles.forEach(({ a, b, c }, t) => positions.set([...a, ...b, ...c], 9 * t));
	return sha256(new Uint8Array(positions.buffer));
}

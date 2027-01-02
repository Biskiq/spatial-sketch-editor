/**
 * I2 · structured payloads across the bounded worker boundary.
 *
 * A payload is a plain structured value whose typed arrays travel as bytes
 * beside it. Encoding replaces every typed array by a reference into a view
 * table; the bytes either keep their original buffers (`reference`: transfer
 * without a copy, for install content and request inputs) or are packed into
 * pages no larger than the bounded page cap (`packed`: product replies). The
 * decoder validates every reference, type, alignment and bound before it
 * builds a single view, so a truncated or foreign page is refused whole.
 */

import { drainSteps } from './cooperative';

const VIEW_TYPES = {
	Float32Array,
	Float64Array,
	Uint8Array,
	Uint8ClampedArray,
	Uint16Array,
	Uint32Array,
	Int8Array,
	Int16Array,
	Int32Array,
} as const;

export type PayloadViewType = keyof typeof VIEW_TYPES;

/** One contiguous byte range of one payload buffer. */
export type PayloadPart = {
	readonly buffer: number;
	readonly byteOffset: number;
	readonly byteLength: number;
};

export type PayloadView = {
	readonly type: PayloadViewType;
	readonly length: number;
	/** One part, or consecutive parts when a packed view exceeds a page. */
	readonly parts: readonly PayloadPart[];
};

export type PayloadSchema = {
	readonly version: 1;
	/** The structured value with `{ $view: n }` in place of typed arrays. */
	readonly root: unknown;
	readonly views: readonly PayloadView[];
	/** Declared byte length of every buffer, checked before decoding. */
	readonly buffers: readonly number[];
};

export type EncodedPayload = {
	readonly schema: PayloadSchema;
	readonly buffers: readonly ArrayBuffer[];
};

type Typed = InstanceType<(typeof VIEW_TYPES)[PayloadViewType]>;

const VIEW_KEY = '$view';

function viewType(value: ArrayBufferView): PayloadViewType | null {
	for (const name of Object.keys(VIEW_TYPES) as PayloadViewType[])
		if (value instanceof VIEW_TYPES[name]) return name;
	return null;
}

function walk(value: unknown, onView: (view: Typed) => number, depth = 0): unknown {
	if (depth > 64) throw new Error('payload-too-deep');
	if (value === null || typeof value !== 'object') {
		if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint')
			throw new Error('payload-unsupported-value');
		return value;
	}
	if (ArrayBuffer.isView(value)) {
		if (viewType(value) === null) throw new Error('payload-unsupported-view');
		return { [VIEW_KEY]: onView(value as Typed) };
	}
	if (value instanceof ArrayBuffer) throw new Error('payload-bare-buffer');
	if (Array.isArray(value)) return value.map((entry) => walk(entry, onView, depth + 1));
	if (value instanceof Map)
		return {
			$map: [...value].map(([key, entry]) => [
				walk(key, onView, depth + 1),
				walk(entry, onView, depth + 1),
			]),
		};
	if (value instanceof Set)
		return { $set: [...value].map((entry) => walk(entry, onView, depth + 1)) };
	const out: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value)) {
		if (entry === undefined) continue;
		out[key] = walk(entry, onView, depth + 1);
	}
	return out;
}

/**
 * Zero-copy encoding: each distinct owned buffer is transferred once. A view
 * whose buffer the sender still uses (`owned` false) is copied into its own
 * fresh buffer instead, so transfer can never detach live sender state.
 */
export function encodeReferencePayload(
	value: unknown,
	owned: (buffer: ArrayBufferLike) => boolean = () => true,
): EncodedPayload {
	const buffers: ArrayBuffer[] = [];
	const index = new Map<ArrayBufferLike, number>();
	const views: PayloadView[] = [];
	const root = walk(value, (view) => {
		let buffer = owned(view.buffer) ? index.get(view.buffer) : undefined;
		let byteOffset = view.byteOffset;
		if (!owned(view.buffer)) {
			const copy = new Uint8Array(view.byteLength);
			copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
			buffer = buffers.length;
			buffers.push(copy.buffer);
			byteOffset = 0;
		} else if (buffer === undefined) {
			if (!(view.buffer instanceof ArrayBuffer)) throw new Error('payload-shared-buffer');
			buffer = buffers.length;
			buffers.push(view.buffer);
			index.set(view.buffer, buffer);
		}
		views.push({
			type: viewType(view)!,
			length: view.length,
			parts: [{ buffer, byteOffset, byteLength: view.byteLength }],
		});
		return views.length - 1;
	});
	return {
		schema: { version: 1, root, views, buffers: buffers.map((buffer) => buffer.byteLength) },
		buffers,
	};
}

/**
 * Packed encoding into pages of at most `pageBytes`. Views are 8-byte aligned
 * and never straddle a page unless one view alone exceeds a page, when it
 * occupies whole consecutive pages and is concatenated on decode.
 */
export function encodePackedPayload(value: unknown, pageBytes: number): EncodedPayload {
	if (!Number.isInteger(pageBytes) || pageBytes < 8 || pageBytes % 8 !== 0)
		throw new Error('payload-invalid-page-size');
	const sources: Typed[] = [];
	const root = walk(value, (view) => {
		sources.push(view);
		return sources.length - 1;
	});
	const pageSizes: number[] = [];
	const views: PayloadView[] = [];
	let used = pageBytes;
	for (const view of sources) {
		const bytes = view.byteLength;
		const parts: PayloadPart[] = [];
		if (bytes > pageBytes) {
			let remaining = bytes;
			while (remaining > 0) {
				const take = Math.min(pageBytes, remaining);
				pageSizes.push(take);
				parts.push({ buffer: pageSizes.length - 1, byteOffset: 0, byteLength: take });
				remaining -= take;
			}
			used = pageBytes;
		} else {
			const aligned = Math.ceil(used / 8) * 8;
			if (pageSizes.length === 0 || aligned + bytes > pageBytes) {
				pageSizes.push(0);
				used = 0;
			} else used = aligned;
			parts.push({ buffer: pageSizes.length - 1, byteOffset: used, byteLength: bytes });
			used += bytes;
			pageSizes[pageSizes.length - 1] = used;
		}
		views.push({ type: viewType(view)!, length: view.length, parts });
	}
	const pages = pageSizes.map((size) => new Uint8Array(size));
	sources.forEach((view, at) => {
		const source = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
		let offset = 0;
		for (const part of views[at]!.parts) {
			pages[part.buffer]!.set(source.subarray(offset, offset + part.byteLength), part.byteOffset);
			offset += part.byteLength;
		}
	});
	return {
		schema: { version: 1, root, views, buffers: pageSizes },
		buffers: pages.map((page) => page.buffer),
	};
}

function validSchema(schema: PayloadSchema, buffers: readonly ArrayBuffer[]): string | null {
	if (typeof schema !== 'object' || schema === null || schema.version !== 1)
		return 'payload-unsupported-version';
	if (!Array.isArray(schema.buffers) || !Array.isArray(schema.views)) return 'payload-invalid';
	if (schema.buffers.length !== buffers.length) return 'payload-buffer-count';
	for (let i = 0; i < buffers.length; i += 1)
		if (schema.buffers[i] !== buffers[i]!.byteLength) return 'payload-truncated';
	for (const view of schema.views) {
		if (
			typeof view !== 'object' ||
			view === null ||
			typeof view.type !== 'string' ||
			!Object.hasOwn(VIEW_TYPES, view.type)
		)
			return 'payload-invalid-view';
		const element = VIEW_TYPES[view.type as PayloadViewType].BYTES_PER_ELEMENT;
		if (!Number.isInteger(view.length) || view.length < 0) return 'payload-invalid-view';
		if (!Array.isArray(view.parts) || view.parts.length === 0) return 'payload-invalid-view';
		let total = 0;
		for (const part of view.parts) {
			const size = buffers[part.buffer]?.byteLength;
			if (
				size === undefined ||
				!Number.isInteger(part.byteOffset) ||
				!Number.isInteger(part.byteLength) ||
				part.byteOffset < 0 ||
				part.byteLength < 0 ||
				part.byteOffset + part.byteLength > size
			)
				return 'payload-out-of-bounds';
			total += part.byteLength;
		}
		if (total !== view.length * element) return 'payload-length-mismatch';
	}
	return null;
}

function rebuild(value: unknown, views: readonly Typed[], depth = 0): unknown {
	if (depth > 64) throw new Error('payload-too-deep');
	if (value === null || typeof value !== 'object') return value;
	if (Array.isArray(value)) return value.map((entry) => rebuild(entry, views, depth + 1));
	const record = value as Record<string, unknown>;
	if (VIEW_KEY in record) {
		const view = views[record[VIEW_KEY] as number];
		if (view === undefined) throw new Error('payload-invalid-reference');
		return view;
	}
	if ('$map' in record && Array.isArray(record.$map))
		return new Map(
			(record.$map as [unknown, unknown][]).map(([key, entry]) => [
				rebuild(key, views, depth + 1),
				rebuild(entry, views, depth + 1),
			]),
		);
	if ('$set' in record && Array.isArray(record.$set))
		return new Set((record.$set as unknown[]).map((entry) => rebuild(entry, views, depth + 1)));
	const out: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(record)) out[key] = rebuild(entry, views, depth + 1);
	return out;
}

/** Validate before any view is built; throws `payload-*` on any mismatch. */
export const decodePayload = <T>(schema: PayloadSchema, buffers: readonly ArrayBuffer[]): T =>
	drainSteps(decodePayloadSteps<T>(schema, buffers));

/** `decodePayload`, which may pause after every part that it copies. */
export function* decodePayloadSteps<T>(
	schema: PayloadSchema,
	buffers: readonly ArrayBuffer[],
): Generator<void, T, void> {
	const invalid = validSchema(schema, buffers);
	if (invalid !== null) throw new Error(invalid);
	const views: Typed[] = [];
	for (const view of schema.views) {
		const Type = VIEW_TYPES[view.type];
		if (view.parts.length === 1) {
			const part = view.parts[0]!;
			const buffer = buffers[part.buffer]!;
			if (part.byteOffset % Type.BYTES_PER_ELEMENT === 0)
				views.push(new Type(buffer, part.byteOffset, view.length));
			else {
				views.push(new Type(buffer.slice(part.byteOffset, part.byteOffset + part.byteLength)));
				yield;
			}
			continue;
		}
		const joined = new Uint8Array(view.length * Type.BYTES_PER_ELEMENT);
		let offset = 0;
		for (const part of view.parts) {
			joined.set(new Uint8Array(buffers[part.buffer]!, part.byteOffset, part.byteLength), offset);
			offset += part.byteLength;
			yield;
		}
		views.push(new Type(joined.buffer));
	}
	return rebuild(schema.root, views) as T;
}

export function payloadBytes(schema: PayloadSchema): number {
	return schema.buffers.reduce((sum, bytes) => sum + bytes, 0);
}

/**
 * G4 · owned byte payload contract for typed-array data.
 *
 * Freezing a plain object around a typed array never freezes the underlying
 * bytes. `OwnedBytePayload` therefore keeps a private byte copy in a module
 * WeakMap, freezes only the metadata wrapper, rejects forged wrappers and
 * borrowed views, and always returns fresh caller-owned copies on read.
 */
import {
	assertValid,
	issue,
	isNonNegativeInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export const OWNED_BYTE_PAYLOAD_CONTRACT = 'g4-owned-byte-payload/v1' as const;

export type BytePayloadFormat =
	| 'u8'
	| 'u8c'
	| 'i8'
	| 'u16'
	| 'i16'
	| 'u32'
	| 'i32'
	| 'f32'
	| 'f64'
	| 'bytes';

export const BYTE_PAYLOAD_FORMATS: readonly BytePayloadFormat[] = [
	'u8',
	'u8c',
	'i8',
	'u16',
	'i16',
	'u32',
	'i32',
	'f32',
	'f64',
	'bytes',
];

const BYTES_PER_ELEMENT: Readonly<Record<BytePayloadFormat, number>> = {
	u8: 1,
	u8c: 1,
	i8: 1,
	u16: 2,
	i16: 2,
	u32: 4,
	i32: 4,
	f32: 4,
	f64: 8,
	bytes: 1,
};

export type OwnedBytePayload = {
	readonly contract: typeof OWNED_BYTE_PAYLOAD_CONTRACT;
	readonly format: BytePayloadFormat;
	readonly byteLength: number;
	readonly elementCount: number;
};

type OwnedPayloadRecord = {
	readonly format: BytePayloadFormat;
	readonly bytes: Uint8Array;
	readonly elementCount: number;
};

/** Private ownership ledger: only wrappers minted by `createBytePayload` live here. */
const OWNED_PAYLOADS = new WeakMap<OwnedBytePayload, OwnedPayloadRecord>();

function isBufferLike(value: unknown): boolean {
	if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) return true;
	if (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) return true;
	return ArrayBuffer.isView(value);
}

function readSourceBytes(source: unknown): Uint8Array | null {
	if (typeof ArrayBuffer !== 'undefined' && source instanceof ArrayBuffer) {
		const bytes = new Uint8Array(source.byteLength);
		bytes.set(new Uint8Array(source));
		return bytes;
	}
	if (typeof SharedArrayBuffer !== 'undefined' && source instanceof SharedArrayBuffer) {
		const bytes = new Uint8Array(source.byteLength);
		bytes.set(new Uint8Array(source));
		return bytes;
	}
	if (ArrayBuffer.isView(source)) {
		const view = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
		const bytes = new Uint8Array(view.byteLength);
		bytes.set(view);
		return bytes;
	}
	return null;
}

/** Create a frozen wrapper owning a private copy of the source bytes. */
export function createBytePayload(format: BytePayloadFormat, source: unknown): OwnedBytePayload {
	if (!BYTE_PAYLOAD_FORMATS.includes(format))
		throw new Error(`Unknown byte payload format: ${String(format)}`);
	const bytes = readSourceBytes(source);
	if (!bytes) throw new Error('Byte payload source must be an ArrayBuffer or typed-array view.');
	const size = BYTES_PER_ELEMENT[format];
	if (bytes.byteLength % size !== 0)
		throw new Error(
			`Source byte length ${bytes.byteLength} is not a multiple of ${size} for ${format}.`,
		);
	const elementCount = bytes.byteLength / size;
	const wrapper: OwnedBytePayload = Object.freeze({
		contract: OWNED_BYTE_PAYLOAD_CONTRACT,
		format,
		byteLength: bytes.byteLength,
		elementCount,
	});
	OWNED_PAYLOADS.set(wrapper, { format, bytes, elementCount });
	return wrapper;
}

export function validateBytePayload(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (ArrayBuffer.isView(value) || isBufferLike(value)) {
		issues.push(
			issue(
				path,
				'borrowed-byte-payload',
				'Borrowed buffers and typed-array views are not owned frozen payloads; wrap them with createBytePayload.',
			),
		);
		return issues;
	}
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-byte-payload', 'An owned byte payload is required.'));
		return issues;
	}
	const record = OWNED_PAYLOADS.get(value as OwnedBytePayload);
	if (!record) {
		issues.push(
			issue(
				path,
				'unregistered-byte-payload',
				'Payload is not registered in the ownership ledger; plain or forged payloads are rejected.',
			),
		);
		return issues;
	}
	const payload = value as Record<string, unknown>;
	if (!Object.isFrozen(value))
		issues.push(issue(path, 'mutable-byte-payload', 'Owned byte payload wrapper must be frozen.'));
	if (payload.contract !== OWNED_BYTE_PAYLOAD_CONTRACT)
		issues.push(
			issue(`${path}.contract`, 'invalid-payload-contract', 'Invalid payload contract marker.'),
		);
	if (payload.format !== record.format)
		issues.push(
			issue(
				`${path}.format`,
				'payload-format-mismatch',
				'Payload format does not match ownership ledger.',
			),
		);
	if (!isNonNegativeInteger(payload.byteLength) || payload.byteLength !== record.bytes.byteLength)
		issues.push(
			issue(
				`${path}.byteLength`,
				'payload-length-mismatch',
				'Payload byte length does not match its owned bytes.',
			),
		);
	if (!isNonNegativeInteger(payload.elementCount) || payload.elementCount !== record.elementCount)
		issues.push(
			issue(
				`${path}.elementCount`,
				'payload-count-mismatch',
				'Payload element count does not match its owned bytes.',
			),
		);
	return issues;
}

export function readBytePayload(value: unknown, path = '$'): ValidationResult<OwnedBytePayload> {
	return resultOf<OwnedBytePayload>(validateBytePayload(value, path), value);
}

/** Return a fresh caller-owned copy; mutating it never alters the owned payload. */
export function copyBytes(payloadInput: unknown): Uint8Array {
	const payload = assertValid('OwnedBytePayload', readBytePayload(payloadInput));
	const record = OWNED_PAYLOADS.get(payload);
	if (!record) throw new Error('Owned byte payload ledger entry is missing.');
	const copy = new Uint8Array(record.bytes.byteLength);
	copy.set(record.bytes);
	return copy;
}

/** Reconstitute a fresh owned payload with newly copied bytes across a boundary. */
export function transferBytePayload(payloadInput: unknown): OwnedBytePayload {
	const payload = assertValid('OwnedBytePayload', readBytePayload(payloadInput));
	return createBytePayload(payload.format, copyBytes(payload));
}

/** True only when both frozen wrappers resolve to the same owned payload record. */
export function sameBytePayload(a: unknown, b: unknown): boolean {
	if (a === b) return validateBytePayload(a).length === 0;
	if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
	const left = OWNED_PAYLOADS.get(a as OwnedBytePayload);
	const right = OWNED_PAYLOADS.get(b as OwnedBytePayload);
	return Boolean(left && right && left === right);
}

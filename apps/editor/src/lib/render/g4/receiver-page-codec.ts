/**
 * G4 Stage 2c · packed physical page codecs for receiver fields.
 *
 * Pages are packed binary buffers with a fixed DataView header, a UTF-8 JSON
 * metadata section and a typed-array payload (Float32 or Float64). Nonnegative
 * and signed channels stay distinct: nonnegative channels reject negative
 * values, signed channels round-trip negative lobes without clamping and
 * preserve area-weighted L1 mass (`weightedAbsMass`). Non-finite inputs are
 * withheld instead of encoding NaN/Infinity into pages.
 */
import { freezeContract } from './contract';
import type { ReconstructedReceiverField } from './receiver-reconstruction';

export const RECEIVER_PAGE_MAGIC = 'G4RP';
export const RECEIVER_PAGE_VERSION = 1;
export const RECEIVER_PAGE_FIXED_HEADER_BYTES = 64;

export type PageCodecPrecision = 'float32' | 'float64';

export type ReceiverFieldPageHeader = {
	readonly contract: 'g4-receiver-page/v1';
	readonly pageIndex: number;
	readonly pageCount: number;
	readonly fieldGeneration: number;
	readonly fieldKey?: string;
	readonly dimension: number;
	readonly cellCount: number;
	readonly cellIds: readonly string[];
	readonly coveredAreasM2: readonly number[];
	readonly channelSignedness: readonly boolean[];
	readonly precision: PageCodecPrecision;
	readonly precisionBound: number;
	readonly weightedAbsMass: readonly number[];
	readonly minValue: readonly number[];
	readonly maxValue: readonly number[];
	readonly checksum: number;
	readonly payloadBytes: number;
};

export type ReceiverFieldPage = {
	readonly header: ReceiverFieldPageHeader;
	readonly bytes: Uint8Array;
};

export type EncodeReceiverPagesResult =
	| {
			readonly ok: true;
			readonly pages: readonly ReceiverFieldPage[];
			readonly precision: PageCodecPrecision;
			readonly precisionBound: number;
			readonly weightedAbsMass: readonly number[];
			readonly totalBytes: number;
			readonly cellCount: number;
			readonly dimension: number;
	  }
	| {
			readonly ok: false;
			readonly status?: 'withheld';
			readonly reason: string;
			readonly message: string;
			readonly cellId?: string;
			readonly channel?: number;
			readonly requiredBytes?: number;
	  };

export type DecodeReceiverPagesResult =
	| {
			readonly ok: true;
			readonly cellIds: readonly string[];
			readonly coveredAreasM2: readonly number[];
			readonly valuesByCell: Readonly<Record<string, readonly number[]>>;
			readonly dimension: number;
			readonly channelSignedness: readonly boolean[];
			readonly precision: PageCodecPrecision;
			readonly precisionBound: number;
			readonly weightedAbsMass: readonly number[];
			readonly fieldGeneration: number;
			readonly fieldKey?: string;
	  }
	| {
			readonly ok: false;
			readonly status?: 'withheld';
			readonly reason: string;
			readonly message: string;
			readonly cellId?: string;
			readonly channel?: number;
	  };

export type RoundTripComparison = {
	readonly ok: boolean;
	readonly maxAbsError: number;
	readonly maxRelativeError: number;
	readonly precisionBound: number;
	readonly withinPrecisionBound: boolean;
	readonly weightedAbsMassReference: readonly number[];
	readonly weightedAbsMassDecoded: readonly number[];
	readonly weightedAbsMassError: readonly number[];
	readonly weightedAbsMassRelativeError: readonly number[];
};

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const CHECKSUM_OFFSET = 36;

function fnv1aUpdate(hash: number, bytes: Uint8Array): number {
	for (let i = 0; i < bytes.length; i++) {
		hash ^= bytes[i]!;
		hash = Math.imul(hash, FNV_PRIME) >>> 0;
	}
	return hash >>> 0;
}

/** Hash the fixed header with checksum bytes zeroed, plus metadata bytes and payload. */
function computePageChecksum(
	bytes: Uint8Array,
	headerJsonLength: number,
	payloadLength: number,
): number {
	let hash = FNV_OFFSET;
	hash = fnv1aUpdate(hash, bytes.subarray(0, CHECKSUM_OFFSET));
	hash = fnv1aUpdate(hash, bytes.subarray(CHECKSUM_OFFSET + 4, RECEIVER_PAGE_FIXED_HEADER_BYTES));
	const metadataStart = RECEIVER_PAGE_FIXED_HEADER_BYTES;
	const metadataEnd = metadataStart + headerJsonLength;
	hash = fnv1aUpdate(hash, bytes.subarray(metadataStart, metadataEnd));
	hash = fnv1aUpdate(hash, bytes.subarray(metadataEnd, metadataEnd + payloadLength));
	return hash >>> 0;
}

function bytesPerValue(precision: PageCodecPrecision): number {
	return precision === 'float64' ? 8 : 4;
}

function quantize(value: number, precision: PageCodecPrecision): number {
	return precision === 'float64' ? value : Math.fround(value);
}

function writeFixedHeader(
	view: DataView,
	fields: {
		readonly pageIndex: number;
		readonly pageCount: number;
		readonly generation: number;
		readonly dimension: number;
		readonly cellCount: number;
		readonly precision: PageCodecPrecision;
		readonly headerJsonLength: number;
		readonly payloadLength: number;
		readonly checksum: number;
		readonly precisionBound: number;
	},
): void {
	for (let i = 0; i < 4; i++) view.setUint8(i, RECEIVER_PAGE_MAGIC.charCodeAt(i));
	view.setUint16(4, RECEIVER_PAGE_VERSION, true);
	const flags = (fields.precision === 'float64' ? 1 : 0) | 2;
	view.setUint16(6, flags, true);
	view.setUint32(8, fields.pageIndex, true);
	view.setUint32(12, fields.pageCount, true);
	view.setUint32(16, fields.generation, true);
	view.setUint16(20, fields.dimension, true);
	view.setUint16(22, fields.cellCount, true);
	view.setUint8(24, fields.precision === 'float64' ? 64 : 32);
	view.setUint8(25, 0);
	view.setUint32(28, fields.headerJsonLength, true);
	view.setUint32(32, fields.payloadLength, true);
	view.setUint32(36, fields.checksum, true);
	view.setFloat64(40, fields.precisionBound, true);
	for (let i = 48; i < RECEIVER_PAGE_FIXED_HEADER_BYTES; i++) view.setUint8(i, 0);
}

type PageMetadata = {
	readonly cellIds: readonly string[];
	readonly coveredAreasM2: readonly number[];
	readonly channelSignedness: readonly boolean[];
	readonly dimension: number;
	readonly fieldGeneration: number;
	readonly fieldKey?: string;
	readonly weightedAbsMass: readonly number[];
	readonly minValue: readonly number[];
	readonly maxValue: readonly number[];
	readonly valueCount: number;
};

function isFiniteNumberArray(value: unknown, length: number): value is readonly number[] {
	return (
		Array.isArray(value) &&
		value.length === length &&
		value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
	);
}

function isBooleanArray(value: unknown, length: number): value is readonly boolean[] {
	return (
		Array.isArray(value) &&
		value.length === length &&
		value.every((entry) => typeof entry === 'boolean')
	);
}

function isCellIdArray(value: unknown): value is readonly string[] {
	return (
		Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry.length > 0)
	);
}

function buildPage(input: {
	readonly cellIds: readonly string[];
	readonly coveredAreasM2: readonly number[];
	readonly values: readonly (readonly number[])[];
	readonly dimension: number;
	readonly channelSignedness: readonly boolean[];
	readonly precision: PageCodecPrecision;
	readonly fieldGeneration: number;
	readonly fieldKey?: string;
	readonly pageIndex: number;
	readonly pageCount: number;
}): { readonly page: ReceiverFieldPage; readonly precisionBound: number } {
	const { dimension, precision } = input;
	const valueCount = input.cellIds.length * dimension;
	const payloadLength = valueCount * bytesPerValue(precision);
	const payload = new Uint8Array(payloadLength);
	const view = new DataView(payload.buffer);
	const weightedAbsMass = new Array<number>(dimension).fill(0);
	const minValue = new Array<number>(dimension).fill(Number.POSITIVE_INFINITY);
	const maxValue = new Array<number>(dimension).fill(Number.NEGATIVE_INFINITY);
	let precisionBound = 0;
	for (let cellIndex = 0; cellIndex < input.cellIds.length; cellIndex++) {
		const values = input.values[cellIndex]!;
		const area = input.coveredAreasM2[cellIndex]!;
		for (let channel = 0; channel < dimension; channel++) {
			const value = values[channel]!;
			const quantized = quantize(value, precision);
			precisionBound = Math.max(precisionBound, Math.abs(value - quantized));
			weightedAbsMass[channel] = weightedAbsMass[channel]! + area * Math.abs(value);
			minValue[channel] = Math.min(minValue[channel]!, value);
			maxValue[channel] = Math.max(maxValue[channel]!, value);
			const offset = (cellIndex * dimension + channel) * bytesPerValue(precision);
			if (precision === 'float64') view.setFloat64(offset, quantized, true);
			else view.setFloat32(offset, quantized, true);
		}
	}
	const metadata: PageMetadata = {
		cellIds: [...input.cellIds],
		coveredAreasM2: [...input.coveredAreasM2],
		channelSignedness: [...input.channelSignedness],
		dimension,
		fieldGeneration: input.fieldGeneration,
		...(input.fieldKey !== undefined ? { fieldKey: input.fieldKey } : {}),
		weightedAbsMass,
		minValue,
		maxValue,
		valueCount,
	};
	const headerJson = new TextEncoder().encode(JSON.stringify(metadata));
	const totalBytes = RECEIVER_PAGE_FIXED_HEADER_BYTES + headerJson.length + payloadLength;
	const bytes = new Uint8Array(totalBytes);
	const headerView = new DataView(bytes.buffer);
	writeFixedHeader(headerView, {
		pageIndex: input.pageIndex,
		pageCount: input.pageCount,
		generation: input.fieldGeneration,
		dimension,
		cellCount: input.cellIds.length,
		precision,
		headerJsonLength: headerJson.length,
		payloadLength,
		checksum: 0,
		precisionBound,
	});
	bytes.set(headerJson, RECEIVER_PAGE_FIXED_HEADER_BYTES);
	bytes.set(payload, RECEIVER_PAGE_FIXED_HEADER_BYTES + headerJson.length);
	const checksum = computePageChecksum(bytes, headerJson.length, payloadLength);
	headerView.setUint32(CHECKSUM_OFFSET, checksum, true);
	const header: ReceiverFieldPageHeader = freezeContract({
		contract: 'g4-receiver-page/v1' as const,
		pageIndex: input.pageIndex,
		pageCount: input.pageCount,
		fieldGeneration: input.fieldGeneration,
		...(input.fieldKey !== undefined ? { fieldKey: input.fieldKey } : {}),
		dimension,
		cellCount: input.cellIds.length,
		cellIds: [...input.cellIds],
		coveredAreasM2: [...input.coveredAreasM2],
		channelSignedness: [...input.channelSignedness],
		precision,
		precisionBound,
		weightedAbsMass,
		minValue,
		maxValue,
		checksum,
		payloadBytes: payloadLength,
	});
	return { page: Object.freeze({ header, bytes }), precisionBound };
}

/** Encode dense receiver values into packed pages bounded by `maxPageBytes`. */
export function encodeReceiverValuesPages(input: {
	readonly cellIds: readonly string[];
	readonly coveredAreasM2: readonly number[];
	readonly valuesByCell: Readonly<Record<string, readonly number[]>>;
	readonly dimension: number;
	readonly channelSignedness: readonly boolean[];
	readonly maxPageBytes: number;
	readonly precision?: PageCodecPrecision;
	readonly fieldGeneration?: number;
	readonly fieldKey?: string;
}): EncodeReceiverPagesResult {
	const precision = input.precision ?? 'float32';
	if (precision !== 'float32' && precision !== 'float64')
		return {
			ok: false,
			reason: 'invalid-precision',
			message: 'Precision must be float32 or float64.',
		};
	const dimension = input.dimension;
	if (!Number.isInteger(dimension) || dimension <= 0)
		return { ok: false, reason: 'invalid-dimension', message: 'Dimension must be positive.' };
	if (dimension > 65535)
		return {
			ok: false,
			reason: 'dimension-overflow',
			message: 'Dimension exceeds the Uint16 page header limit.',
		};
	if (
		!Array.isArray(input.channelSignedness) ||
		input.channelSignedness.length !== dimension ||
		!input.channelSignedness.every((value) => typeof value === 'boolean')
	)
		return {
			ok: false,
			reason: 'invalid-signedness',
			message: 'channelSignedness must match the dimension.',
		};
	if (
		!Number.isFinite(input.maxPageBytes) ||
		input.maxPageBytes <= 0 ||
		input.maxPageBytes > 0xffffffff
	)
		return {
			ok: false,
			reason: 'invalid-page-budget',
			message: 'maxPageBytes must be positive, finite and fit in an unsigned 32-bit header field.',
		};
	const fieldGeneration = input.fieldGeneration ?? 0;
	if (!Number.isInteger(fieldGeneration) || fieldGeneration < 0 || fieldGeneration > 0xffffffff)
		return {
			ok: false,
			reason: 'invalid-generation',
			message: 'fieldGeneration must be an unsigned 32-bit integer.',
		};
	if (!Array.isArray(input.cellIds) || input.cellIds.length === 0)
		return { ok: false, reason: 'empty-field', message: 'Cannot encode an empty field.' };
	if (input.cellIds.length > 65535)
		return {
			ok: false,
			reason: 'cell-count-overflow',
			message: 'Cell count exceeds the Uint16 page header limit.',
		};
	if (input.cellIds.length !== input.coveredAreasM2.length)
		return {
			ok: false,
			reason: 'invalid-cell-metadata',
			message: 'Cell ids and covered areas must have the same length.',
		};
	const values: number[][] = [];
	const seenCellIds = new Set<string>();
	for (let index = 0; index < input.cellIds.length; index++) {
		const cellId = input.cellIds[index]!;
		if (typeof cellId !== 'string' || cellId.length === 0)
			return {
				ok: false,
				reason: 'invalid-cell-metadata',
				message: 'Cell ids must be non-empty strings.',
			};
		if (seenCellIds.has(cellId))
			return {
				ok: false,
				reason: 'duplicate-cell-id',
				message: `Duplicate cell id ${cellId}; page encoding withheld.`,
			};
		seenCellIds.add(cellId);
		const area = input.coveredAreasM2[index]!;
		if (!(area > 0) || !Number.isFinite(area))
			return {
				ok: false,
				reason: 'invalid-covered-area',
				message: `Cell ${cellId} has an invalid covered area.`,
			};
		const cellValues = input.valuesByCell[cellId];
		if (!Array.isArray(cellValues) || cellValues.length !== dimension)
			return {
				ok: false,
				reason: 'missing-cell-values',
				message: `Cell ${cellId} is missing values for dimension ${dimension}.`,
			};
		for (let channel = 0; channel < dimension; channel++) {
			const value = cellValues[channel]!;
			if (!Number.isFinite(value))
				return {
					ok: false,
					status: 'withheld',
					reason: 'nonfinite-field-value',
					message: `Cell ${cellId} channel ${channel} is non-finite; page encoding withheld.`,
					cellId,
					channel,
				};
			if (input.channelSignedness[channel] === false && value < 0)
				return {
					ok: false,
					status: 'withheld',
					reason: 'negative-nonnegative-channel',
					message: `Cell ${cellId} channel ${channel} is nonnegative but has value ${value}.`,
					cellId,
					channel,
				};
		}
		values.push([...cellValues]);
	}
	const pages: ReceiverFieldPage[] = [];
	let start = 0;
	let precisionBound = 0;
	const pageCountPlaceholder = 1;
	const buildRange = (startIndex: number, endIndex: number, pageIndex: number) =>
		buildPage({
			cellIds: input.cellIds.slice(startIndex, endIndex),
			coveredAreasM2: input.coveredAreasM2.slice(startIndex, endIndex),
			values: values.slice(startIndex, endIndex),
			dimension,
			channelSignedness: input.channelSignedness,
			precision,
			fieldGeneration,
			...(input.fieldKey !== undefined ? { fieldKey: input.fieldKey } : {}),
			pageIndex,
			pageCount: pageCountPlaceholder,
		});
	while (start < input.cellIds.length) {
		const single = buildRange(start, start + 1, pages.length);
		if (single.page.bytes.length > input.maxPageBytes)
			return {
				ok: false,
				reason: 'page-size-exceeded',
				message: `Single cell page needs ${single.page.bytes.length} bytes, exceeding ${input.maxPageBytes}.`,
				requiredBytes: single.page.bytes.length,
			};
		let bestEnd = start + 1;
		let best = single;
		let low = start + 2;
		let high = input.cellIds.length;
		while (low <= high) {
			const mid = Math.floor((low + high) / 2);
			const candidate = buildRange(start, mid, pages.length);
			if (candidate.page.bytes.length <= input.maxPageBytes) {
				best = candidate;
				bestEnd = mid;
				low = mid + 1;
			} else {
				high = mid - 1;
			}
		}
		pages.push(best.page);
		precisionBound = Math.max(precisionBound, best.precisionBound);
		start = bestEnd;
	}
	const pageCount = pages.length;
	const finalPages: ReceiverFieldPage[] = [];
	const weightedAbsMass = new Array<number>(dimension).fill(0);
	for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
		const page = pages[pageIndex]!;
		const rebuilt = buildPage({
			cellIds: page.header.cellIds,
			coveredAreasM2: page.header.coveredAreasM2,
			values: page.header.cellIds.map((cellId) => input.valuesByCell[cellId]!),
			dimension,
			channelSignedness: input.channelSignedness,
			precision,
			fieldGeneration,
			...(input.fieldKey !== undefined ? { fieldKey: input.fieldKey } : {}),
			pageIndex,
			pageCount,
		});
		finalPages.push(rebuilt.page);
		for (let channel = 0; channel < dimension; channel++)
			weightedAbsMass[channel] =
				weightedAbsMass[channel]! + rebuilt.page.header.weightedAbsMass[channel]!;
	}
	return Object.freeze({
		ok: true as const,
		pages: Object.freeze(finalPages),
		precision,
		precisionBound,
		weightedAbsMass: Object.freeze(weightedAbsMass),
		totalBytes: finalPages.reduce((sum, page) => sum + page.bytes.length, 0),
		cellCount: input.cellIds.length,
		dimension,
	});
}

/** Encode a reconstructed receiver field's combined values into packed pages. */
export function encodeReceiverFieldPages(input: {
	readonly field: ReconstructedReceiverField;
	readonly maxPageBytes: number;
	readonly precision?: PageCodecPrecision;
	readonly fieldKey?: string;
	readonly fieldGeneration?: number;
}): EncodeReceiverPagesResult {
	const cellIds = [...input.field.cellIds];
	const coveredAreasM2 = cellIds.map((cellId) => input.field.cells[cellId]!.coveredAreaM2);
	const valuesByCell: Record<string, readonly number[]> = {};
	for (const cellId of cellIds) valuesByCell[cellId] = input.field.cells[cellId]!.combinedValues;
	return encodeReceiverValuesPages({
		cellIds,
		coveredAreasM2,
		valuesByCell,
		dimension: input.field.dimension,
		channelSignedness: input.field.channelSignedness,
		maxPageBytes: input.maxPageBytes,
		...(input.precision ? { precision: input.precision } : {}),
		fieldGeneration: input.fieldGeneration ?? 0,
		...(input.fieldKey ? { fieldKey: input.fieldKey } : {}),
	});
}

/** Parse packed page buffers into headers and decode them. */
export function decodeReceiverPageBuffers(
	buffers: readonly (ArrayBuffer | Uint8Array)[],
): DecodeReceiverPagesResult {
	if (!Array.isArray(buffers) || buffers.length === 0)
		return { ok: false, reason: 'empty-pages', message: 'No pages to decode.' };
	const pages: ReceiverFieldPage[] = [];
	for (let index = 0; index < buffers.length; index++) {
		const input = buffers[index];
		if (!(input instanceof Uint8Array || input instanceof ArrayBuffer))
			return {
				ok: false,
				reason: 'invalid-page-buffer',
				message: `Page ${index} buffer must be an ArrayBuffer or Uint8Array.`,
			};
		const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
		if (bytes.byteLength < RECEIVER_PAGE_FIXED_HEADER_BYTES)
			return {
				ok: false,
				reason: 'truncated-page',
				message: `Page ${index} is shorter than the fixed header.`,
			};
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const headerJsonLength = view.getUint32(28, true);
		const payloadLength = view.getUint32(32, true);
		const checksum = view.getUint32(36, true);
		const precisionBound = view.getFloat64(40, true);
		const headerStart = RECEIVER_PAGE_FIXED_HEADER_BYTES;
		const payloadStart = headerStart + headerJsonLength;
		if (
			payloadStart > bytes.byteLength ||
			payloadLength > bytes.byteLength - payloadStart ||
			payloadStart + payloadLength !== bytes.byteLength
		)
			return {
				ok: false,
				reason: 'length-mismatch',
				message: `Page ${index} length is inconsistent.`,
			};
		let parsed: unknown;
		try {
			parsed = JSON.parse(new TextDecoder().decode(bytes.subarray(headerStart, payloadStart)));
		} catch {
			return {
				ok: false,
				reason: 'invalid-metadata',
				message: `Page ${index} metadata is invalid JSON.`,
			};
		}
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
			return {
				ok: false,
				reason: 'invalid-metadata',
				message: `Page ${index} metadata must be an object.`,
			};
		const metadata = parsed as Partial<PageMetadata>;
		const precision: PageCodecPrecision = view.getUint8(24) === 64 ? 'float64' : 'float32';
		const cellIds = Array.isArray(metadata.cellIds) ? (metadata.cellIds as readonly string[]) : [];
		const coveredAreasM2 = Array.isArray(metadata.coveredAreasM2)
			? (metadata.coveredAreasM2 as readonly number[])
			: [];
		const channelSignedness = Array.isArray(metadata.channelSignedness)
			? (metadata.channelSignedness as readonly boolean[])
			: [];
		const weightedAbsMass = Array.isArray(metadata.weightedAbsMass)
			? (metadata.weightedAbsMass as readonly number[])
			: [];
		const minValue = Array.isArray(metadata.minValue)
			? (metadata.minValue as readonly number[])
			: [];
		const maxValue = Array.isArray(metadata.maxValue)
			? (metadata.maxValue as readonly number[])
			: [];
		const header: ReceiverFieldPageHeader = freezeContract({
			contract: 'g4-receiver-page/v1' as const,
			pageIndex: view.getUint32(8, true),
			pageCount: view.getUint32(12, true),
			fieldGeneration: view.getUint32(16, true),
			...(typeof metadata.fieldKey === 'string' ? { fieldKey: metadata.fieldKey } : {}),
			dimension: view.getUint16(20, true),
			cellCount: view.getUint16(22, true),
			cellIds,
			coveredAreasM2,
			channelSignedness,
			precision,
			precisionBound,
			weightedAbsMass,
			minValue,
			maxValue,
			checksum,
			payloadBytes: payloadLength,
		});
		pages.push(Object.freeze({ header, bytes }));
	}
	return decodeReceiverFieldPages(pages);
}

/** Decode and validate packed pages, failing closed on corruption or non-finite values. */
export function decodeReceiverFieldPages(
	pages: readonly ReceiverFieldPage[],
): DecodeReceiverPagesResult {
	if (!Array.isArray(pages) || pages.length === 0)
		return { ok: false, reason: 'empty-pages', message: 'No pages to decode.' };
	const first = pages[0];
	if (!first || !(first.bytes instanceof Uint8Array))
		return {
			ok: false,
			reason: 'invalid-page',
			message: 'Page 0 is missing or has an invalid buffer.',
		};
	if (first.bytes.byteLength < RECEIVER_PAGE_FIXED_HEADER_BYTES)
		return {
			ok: false,
			reason: 'truncated-page',
			message: 'Page 0 is shorter than the fixed header.',
		};
	const headerView = new DataView(
		first.bytes.buffer,
		first.bytes.byteOffset,
		first.bytes.byteLength,
	);
	const magic = String.fromCharCode(
		headerView.getUint8(0),
		headerView.getUint8(1),
		headerView.getUint8(2),
		headerView.getUint8(3),
	);
	if (magic !== RECEIVER_PAGE_MAGIC)
		return { ok: false, reason: 'invalid-magic', message: 'Page magic does not match G4RP.' };
	const version = headerView.getUint16(4, true);
	if (version !== RECEIVER_PAGE_VERSION)
		return {
			ok: false,
			reason: 'unsupported-version',
			message: `Unsupported page version ${version}.`,
		};
	const pageCount = headerView.getUint32(12, true);
	if (pageCount !== pages.length)
		return {
			ok: false,
			reason: 'page-count-mismatch',
			message: `Header declares ${pageCount} pages but ${pages.length} were supplied.`,
		};
	const cellIds: string[] = [];
	const coveredAreasM2: number[] = [];
	const valuesByCell: Record<string, number[]> = {};
	const seenCellIds = new Set<string>();
	let dimension = 0;
	let generation = 0;
	let precision: PageCodecPrecision = 'float32';
	let weightedAbsMass: number[] = [];
	let channelSignedness: boolean[] | null = null;
	let fieldKey: string | undefined;
	let fieldKeyInitialized = false;
	let precisionBound = 0;
	for (let expectedIndex = 0; expectedIndex < pages.length; expectedIndex++) {
		const page = pages[expectedIndex];
		if (!page || !(page.bytes instanceof Uint8Array))
			return {
				ok: false,
				reason: 'invalid-page',
				message: `Page ${expectedIndex} is missing or has an invalid buffer.`,
			};
		const bytes = page.bytes;
		if (bytes.byteLength < RECEIVER_PAGE_FIXED_HEADER_BYTES)
			return {
				ok: false,
				reason: 'truncated-page',
				message: `Page ${expectedIndex} is shorter than the fixed header.`,
			};
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const pageMagic = String.fromCharCode(
			view.getUint8(0),
			view.getUint8(1),
			view.getUint8(2),
			view.getUint8(3),
		);
		if (pageMagic !== RECEIVER_PAGE_MAGIC)
			return {
				ok: false,
				reason: 'invalid-magic',
				message: `Page ${expectedIndex} magic is invalid.`,
			};
		if (view.getUint16(4, true) !== RECEIVER_PAGE_VERSION)
			return {
				ok: false,
				reason: 'unsupported-version',
				message: `Page ${expectedIndex} version is invalid.`,
			};
		const precisionByte = view.getUint8(24);
		if (precisionByte !== 32 && precisionByte !== 64)
			return {
				ok: false,
				reason: 'invalid-precision',
				message: `Page ${expectedIndex} precision byte must be 32 or 64.`,
			};
		const pagePrecision: PageCodecPrecision = precisionByte === 64 ? 'float64' : 'float32';
		const flags = view.getUint16(6, true);
		if (flags !== ((precisionByte === 64 ? 1 : 0) | 2) || view.getUint8(25) !== 0)
			return {
				ok: false,
				reason: 'invalid-header',
				message: `Page ${expectedIndex} header flags are invalid.`,
			};
		const pageIndex = view.getUint32(8, true);
		if (pageIndex !== expectedIndex)
			return {
				ok: false,
				reason: 'page-order-mismatch',
				message: `Expected page ${expectedIndex}, got ${pageIndex}.`,
			};
		if (view.getUint32(12, true) !== pageCount)
			return {
				ok: false,
				reason: 'page-count-mismatch',
				message: 'Page count disagrees across pages.',
			};
		const pageGeneration = view.getUint32(16, true);
		const pageDimension = view.getUint16(20, true);
		if (pageDimension === 0)
			return {
				ok: false,
				reason: 'invalid-dimension',
				message: `Page ${expectedIndex} dimension must be positive.`,
			};
		const headerCellCount = view.getUint16(22, true);
		if (headerCellCount === 0)
			return {
				ok: false,
				reason: 'invalid-cell-count',
				message: `Page ${expectedIndex} cell count must be positive.`,
			};
		if (expectedIndex === 0) {
			dimension = pageDimension;
			generation = pageGeneration;
			precision = pagePrecision;
			weightedAbsMass = new Array<number>(dimension).fill(0);
		} else {
			if (pageGeneration !== generation)
				return {
					ok: false,
					reason: 'generation-mismatch',
					message: 'Page generation disagrees across pages.',
				};
			if (pageDimension !== dimension)
				return {
					ok: false,
					reason: 'dimension-mismatch',
					message: 'Page dimension disagrees across pages.',
				};
			if (pagePrecision !== precision)
				return {
					ok: false,
					reason: 'precision-mismatch',
					message: 'Page precision disagrees across pages.',
				};
		}
		const headerJsonLength = view.getUint32(28, true);
		const payloadLength = view.getUint32(32, true);
		const checksum = view.getUint32(36, true);
		const pageBound = view.getFloat64(40, true);
		if (!Number.isFinite(pageBound) || pageBound < 0)
			return {
				ok: false,
				reason: 'invalid-precision-bound',
				message: `Page ${expectedIndex} precisionBound is invalid.`,
			};
		const headerJsonStart = RECEIVER_PAGE_FIXED_HEADER_BYTES;
		const payloadStart = headerJsonStart + headerJsonLength;
		if (
			payloadStart > bytes.length ||
			payloadLength > bytes.length - payloadStart ||
			payloadStart + payloadLength !== bytes.length
		)
			return {
				ok: false,
				reason: 'length-mismatch',
				message: `Page ${expectedIndex} length is inconsistent.`,
			};
		if (computePageChecksum(bytes, headerJsonLength, payloadLength) !== checksum)
			return {
				ok: false,
				reason: 'checksum-mismatch',
				message: `Page ${expectedIndex} checksum failed.`,
			};
		let parsed: unknown;
		try {
			parsed = JSON.parse(new TextDecoder().decode(bytes.subarray(headerJsonStart, payloadStart)));
		} catch {
			return {
				ok: false,
				reason: 'invalid-metadata',
				message: `Page ${expectedIndex} metadata is invalid JSON.`,
			};
		}
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
			return {
				ok: false,
				reason: 'invalid-metadata',
				message: `Page ${expectedIndex} metadata must be an object.`,
			};
		const metadata = parsed as Record<string, unknown>;
		if (
			metadata.dimension !== dimension ||
			metadata.fieldGeneration !== pageGeneration ||
			typeof metadata.valueCount !== 'number' ||
			!Number.isInteger(metadata.valueCount) ||
			metadata.valueCount <= 0
		)
			return {
				ok: false,
				reason: 'metadata-mismatch',
				message: `Page ${expectedIndex} metadata disagrees with header.`,
			};
		const cellCount = headerCellCount;
		if (!isCellIdArray(metadata.cellIds) || metadata.cellIds.length !== cellCount)
			return {
				ok: false,
				reason: 'metadata-mismatch',
				message: `Page ${expectedIndex} cellIds disagree with header cell count.`,
			};
		const pageCellIds = metadata.cellIds;
		if (
			!isFiniteNumberArray(metadata.coveredAreasM2, cellCount) ||
			metadata.coveredAreasM2.some((area) => !(area > 0))
		)
			return {
				ok: false,
				reason: 'metadata-mismatch',
				message: `Page ${expectedIndex} coveredAreasM2 is invalid.`,
			};
		const pageAreas = metadata.coveredAreasM2;
		if (!isBooleanArray(metadata.channelSignedness, dimension))
			return {
				ok: false,
				reason: 'metadata-mismatch',
				message: `Page ${expectedIndex} channelSignedness is invalid.`,
			};
		const pageSignedness = metadata.channelSignedness;
		if (channelSignedness === null) channelSignedness = [...pageSignedness];
		else if (
			channelSignedness.length !== pageSignedness.length ||
			channelSignedness.some((value, channel) => value !== pageSignedness[channel])
		)
			return {
				ok: false,
				reason: 'signedness-mismatch',
				message: 'Channel signedness disagrees across pages.',
			};
		if (metadata.fieldKey !== undefined && typeof metadata.fieldKey !== 'string')
			return {
				ok: false,
				reason: 'metadata-mismatch',
				message: `Page ${expectedIndex} fieldKey is invalid.`,
			};
		const pageFieldKey = metadata.fieldKey;
		if (!fieldKeyInitialized) {
			fieldKey = pageFieldKey;
			fieldKeyInitialized = true;
		} else if (pageFieldKey !== fieldKey)
			return {
				ok: false,
				reason: 'field-key-mismatch',
				message: 'Field key disagrees across pages.',
			};
		const rawMass = metadata.weightedAbsMass;
		const rawMin = metadata.minValue;
		const rawMax = metadata.maxValue;
		if (
			!isFiniteNumberArray(rawMass, dimension) ||
			rawMass.some((mass) => mass < 0) ||
			!isFiniteNumberArray(rawMin, dimension) ||
			!isFiniteNumberArray(rawMax, dimension) ||
			rawMin.some((value, channel) => value > rawMax[channel]!)
		)
			return {
				ok: false,
				reason: 'metadata-mismatch',
				message: `Page ${expectedIndex} summary arrays are invalid.`,
			};
		const declaredMass = rawMass;
		const declaredMin = rawMin;
		const declaredMax = rawMax;
		if (metadata.valueCount !== cellCount * dimension)
			return {
				ok: false,
				reason: 'metadata-mismatch',
				message: `Page ${expectedIndex} valueCount disagrees with cell metadata.`,
			};
		const expectedPayloadLength = metadata.valueCount * bytesPerValue(precision);
		if (payloadLength !== expectedPayloadLength)
			return {
				ok: false,
				reason: 'payload-length-mismatch',
				message: `Page ${expectedIndex} payload length does not match value count.`,
			};
		const payload = bytes.subarray(payloadStart, payloadStart + payloadLength);
		const payloadView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
		const pageMass = new Array<number>(dimension).fill(0);
		let pageAreaSum = 0;
		for (let cellIndex = 0; cellIndex < cellCount; cellIndex++) {
			const cellId = pageCellIds[cellIndex]!;
			if (seenCellIds.has(cellId))
				return {
					ok: false,
					reason: 'duplicate-cell-id',
					message: `Duplicate cell id ${cellId} across pages.`,
				};
			seenCellIds.add(cellId);
			const area = pageAreas[cellIndex]!;
			pageAreaSum += area;
			const values = new Array<number>(dimension);
			for (let channel = 0; channel < dimension; channel++) {
				const offset = (cellIndex * dimension + channel) * bytesPerValue(precision);
				const value =
					precision === 'float64'
						? payloadView.getFloat64(offset, true)
						: payloadView.getFloat32(offset, true);
				if (!Number.isFinite(value))
					return {
						ok: false,
						status: 'withheld',
						reason: 'nonfinite-page-value',
						message: `Decoded cell ${cellId} channel ${channel} is non-finite.`,
						cellId,
						channel,
					};
				if (pageSignedness[channel] === false && value < 0)
					return {
						ok: false,
						status: 'withheld',
						reason: 'negative-nonnegative-channel',
						message: `Decoded cell ${cellId} channel ${channel} is negative on a nonnegative channel.`,
						cellId,
						channel,
					};
				const valueTolerance = pageBound + 1e-12;
				if (
					value < declaredMin[channel]! - valueTolerance ||
					value > declaredMax[channel]! + valueTolerance
				)
					return {
						ok: false,
						reason: 'metadata-mismatch',
						message: `Decoded cell ${cellId} channel ${channel} lies outside declared min/max.`,
					};
				values[channel] = value;
				pageMass[channel] = pageMass[channel]! + area * Math.abs(value);
			}
			valuesByCell[cellId] = values;
			cellIds.push(cellId);
			coveredAreasM2.push(area);
		}
		for (let channel = 0; channel < dimension; channel++) {
			const massTolerance = pageBound * pageAreaSum + 1e-9 * Math.max(1, declaredMass[channel]!);
			if (Math.abs(declaredMass[channel]! - pageMass[channel]!) > massTolerance)
				return {
					ok: false,
					reason: 'metadata-mismatch',
					message: `Page ${expectedIndex} weightedAbsMass disagrees with payload.`,
				};
			weightedAbsMass[channel] = weightedAbsMass[channel]! + pageMass[channel]!;
		}
		precisionBound = Math.max(precisionBound, pageBound);
	}
	return freezeContract({
		ok: true as const,
		cellIds,
		coveredAreasM2,
		valuesByCell,
		dimension,
		channelSignedness: channelSignedness ?? new Array<boolean>(dimension).fill(false),
		precision,
		precisionBound,
		weightedAbsMass,
		fieldGeneration: generation,
		...(fieldKey !== undefined ? { fieldKey } : {}),
	});
}

/** Compare decoded values with a dense reference and check declared precision bounds. */
export function compareDecodedToReference(input: {
	readonly reference: {
		readonly cellIds: readonly string[];
		readonly coveredAreasM2: readonly number[];
		readonly valuesByCell: Readonly<Record<string, readonly number[]>>;
		readonly dimension: number;
	};
	readonly decoded: Extract<DecodeReceiverPagesResult, { readonly ok: true }>;
}): RoundTripComparison {
	const { reference, decoded } = input;
	const dimension = reference.dimension;
	const weightedAbsMassReference = new Array<number>(dimension).fill(0);
	const weightedAbsMassDecoded = new Array<number>(dimension).fill(0);
	let maxAbsError = 0;
	let maxRelativeError = 0;
	for (let index = 0; index < reference.cellIds.length; index++) {
		const cellId = reference.cellIds[index]!;
		const area = reference.coveredAreasM2[index]!;
		const refValues = reference.valuesByCell[cellId]!;
		const decValues = decoded.valuesByCell[cellId];
		if (!decValues) {
			maxAbsError = Number.POSITIVE_INFINITY;
			continue;
		}
		for (let channel = 0; channel < dimension; channel++) {
			const ref = refValues[channel]!;
			const dec = decValues[channel]!;
			const error = Math.abs(ref - dec);
			maxAbsError = Math.max(maxAbsError, error);
			maxRelativeError = Math.max(
				maxRelativeError,
				error / Math.max(1e-30, Math.abs(ref), Math.abs(dec)),
			);
			weightedAbsMassReference[channel] = weightedAbsMassReference[channel]! + area * Math.abs(ref);
			weightedAbsMassDecoded[channel] = weightedAbsMassDecoded[channel]! + area * Math.abs(dec);
		}
	}
	const weightedAbsMassError = weightedAbsMassReference.map((value, channel) =>
		Math.abs(value - weightedAbsMassDecoded[channel]!),
	);
	const weightedAbsMassRelativeError = weightedAbsMassReference.map(
		(value, channel) => weightedAbsMassError[channel]! / Math.max(1e-30, value),
	);
	const tolerance = decoded.precisionBound + 1e-12;
	return freezeContract({
		ok: maxAbsError <= tolerance,
		maxAbsError,
		maxRelativeError,
		precisionBound: decoded.precisionBound,
		withinPrecisionBound: maxAbsError <= tolerance,
		weightedAbsMassReference,
		weightedAbsMassDecoded,
		weightedAbsMassError,
		weightedAbsMassRelativeError,
	});
}

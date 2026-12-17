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

function fnv1a(bytes: Uint8Array): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < bytes.length; i++) {
		hash ^= bytes[i]!;
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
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
	const checksum = fnv1a(payload);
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
		checksum,
		precisionBound,
	});
	bytes.set(headerJson, RECEIVER_PAGE_FIXED_HEADER_BYTES);
	bytes.set(payload, RECEIVER_PAGE_FIXED_HEADER_BYTES + headerJson.length);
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
	const dimension = input.dimension;
	if (!Number.isInteger(dimension) || dimension <= 0)
		return { ok: false, reason: 'invalid-dimension', message: 'Dimension must be positive.' };
	if (input.channelSignedness.length !== dimension)
		return {
			ok: false,
			reason: 'invalid-signedness',
			message: 'channelSignedness must match the dimension.',
		};
	if (!Number.isFinite(input.maxPageBytes) || input.maxPageBytes <= 0)
		return {
			ok: false,
			reason: 'invalid-page-budget',
			message: 'maxPageBytes must be positive and finite.',
		};
	if (input.cellIds.length === 0)
		return { ok: false, reason: 'empty-field', message: 'Cannot encode an empty field.' };
	if (input.cellIds.length !== input.coveredAreasM2.length)
		return {
			ok: false,
			reason: 'invalid-cell-metadata',
			message: 'Cell ids and covered areas must have the same length.',
		};
	const values: number[][] = [];
	for (let index = 0; index < input.cellIds.length; index++) {
		const cellId = input.cellIds[index]!;
		const area = input.coveredAreasM2[index]!;
		if (!(area > 0) || !Number.isFinite(area))
			return {
				ok: false,
				reason: 'invalid-covered-area',
				message: `Cell ${cellId} has an invalid covered area.`,
			};
		const cellValues = input.valuesByCell[cellId];
		if (!cellValues || cellValues.length !== dimension)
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
	const fieldGeneration = input.fieldGeneration ?? 0;
	const pageCountPlaceholder = 1;
	while (start < input.cellIds.length) {
		let end = start + 1;
		let built = buildPage({
			cellIds: input.cellIds.slice(start, end),
			coveredAreasM2: input.coveredAreasM2.slice(start, end),
			values: values.slice(start, end),
			dimension,
			channelSignedness: input.channelSignedness,
			precision,
			fieldGeneration,
			...(input.fieldKey !== undefined ? { fieldKey: input.fieldKey } : {}),
			pageIndex: pages.length,
			pageCount: pageCountPlaceholder,
		});
		if (built.page.bytes.length > input.maxPageBytes)
			return {
				ok: false,
				reason: 'page-size-exceeded',
				message: `Single cell page needs ${built.page.bytes.length} bytes, exceeding ${input.maxPageBytes}.`,
				requiredBytes: built.page.bytes.length,
			};
		while (end < input.cellIds.length) {
			const candidate = buildPage({
				cellIds: input.cellIds.slice(start, end + 1),
				coveredAreasM2: input.coveredAreasM2.slice(start, end + 1),
				values: values.slice(start, end + 1),
				dimension,
				channelSignedness: input.channelSignedness,
				precision,
				fieldGeneration,
				...(input.fieldKey !== undefined ? { fieldKey: input.fieldKey } : {}),
				pageIndex: pages.length,
				pageCount: pageCountPlaceholder,
			});
			if (candidate.page.bytes.length > input.maxPageBytes) break;
			built = candidate;
			end += 1;
		}
		pages.push(built.page);
		precisionBound = Math.max(precisionBound, built.precisionBound);
		start = end;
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
	const pages: ReceiverFieldPage[] = [];
	for (let index = 0; index < buffers.length; index++) {
		const input = buffers[index]!;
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
		if (payloadStart + payloadLength !== bytes.byteLength)
			return {
				ok: false,
				reason: 'length-mismatch',
				message: `Page ${index} length is inconsistent.`,
			};
		let metadata: PageMetadata;
		try {
			metadata = JSON.parse(
				new TextDecoder().decode(bytes.subarray(headerStart, payloadStart)),
			) as PageMetadata;
		} catch {
			return {
				ok: false,
				reason: 'invalid-metadata',
				message: `Page ${index} metadata is invalid JSON.`,
			};
		}
		const precision: PageCodecPrecision = view.getUint8(24) === 64 ? 'float64' : 'float32';
		const header: ReceiverFieldPageHeader = freezeContract({
			contract: 'g4-receiver-page/v1' as const,
			pageIndex: view.getUint32(8, true),
			pageCount: view.getUint32(12, true),
			fieldGeneration: view.getUint32(16, true),
			...(metadata.fieldKey !== undefined ? { fieldKey: metadata.fieldKey } : {}),
			dimension: view.getUint16(20, true),
			cellCount: view.getUint16(22, true),
			cellIds: metadata.cellIds,
			coveredAreasM2: metadata.coveredAreasM2,
			channelSignedness: metadata.channelSignedness,
			precision,
			precisionBound,
			weightedAbsMass: metadata.weightedAbsMass,
			minValue: metadata.minValue,
			maxValue: metadata.maxValue,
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
	const first = pages[0]!;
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
	const precision: PageCodecPrecision = headerView.getUint8(24) === 64 ? 'float64' : 'float32';
	const generation = headerView.getUint32(16, true);
	const dimension = headerView.getUint16(20, true);
	const cellIds: string[] = [];
	const coveredAreasM2: number[] = [];
	const valuesByCell: Record<string, number[]> = {};
	const weightedAbsMass = new Array<number>(dimension).fill(0);
	let channelSignedness: boolean[] | null = null;
	let fieldKey: string | undefined;
	let precisionBound = 0;
	for (let expectedIndex = 0; expectedIndex < pages.length; expectedIndex++) {
		const page = pages[expectedIndex]!;
		const view = new DataView(page.bytes.buffer, page.bytes.byteOffset, page.bytes.byteLength);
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
		if (view.getUint32(16, true) !== generation)
			return {
				ok: false,
				reason: 'generation-mismatch',
				message: 'Page generation disagrees across pages.',
			};
		if (view.getUint16(20, true) !== dimension)
			return {
				ok: false,
				reason: 'dimension-mismatch',
				message: 'Page dimension disagrees across pages.',
			};
		const pagePrecision: PageCodecPrecision = view.getUint8(24) === 64 ? 'float64' : 'float32';
		if (pagePrecision !== precision)
			return {
				ok: false,
				reason: 'precision-mismatch',
				message: 'Page precision disagrees across pages.',
			};
		const headerJsonLength = view.getUint32(28, true);
		const payloadLength = view.getUint32(32, true);
		const checksum = view.getUint32(36, true);
		const pageBound = view.getFloat64(40, true);
		const headerJsonStart = RECEIVER_PAGE_FIXED_HEADER_BYTES;
		const payloadStart = headerJsonStart + headerJsonLength;
		if (payloadStart + payloadLength !== page.bytes.length)
			return {
				ok: false,
				reason: 'length-mismatch',
				message: `Page ${expectedIndex} length is inconsistent.`,
			};
		const headerJson = new TextDecoder().decode(page.bytes.subarray(headerJsonStart, payloadStart));
		let metadata: PageMetadata;
		try {
			metadata = JSON.parse(headerJson) as PageMetadata;
		} catch {
			return {
				ok: false,
				reason: 'invalid-metadata',
				message: `Page ${expectedIndex} metadata is invalid JSON.`,
			};
		}
		const payload = page.bytes.subarray(payloadStart);
		if (fnv1a(payload) !== checksum)
			return {
				ok: false,
				reason: 'checksum-mismatch',
				message: `Page ${expectedIndex} checksum failed.`,
			};
		if (
			metadata.dimension !== dimension ||
			metadata.valueCount !== metadata.cellIds.length * dimension
		)
			return {
				ok: false,
				reason: 'metadata-mismatch',
				message: `Page ${expectedIndex} metadata disagrees with header.`,
			};
		if (channelSignedness === null) channelSignedness = [...metadata.channelSignedness];
		else if (
			channelSignedness.length !== metadata.channelSignedness.length ||
			channelSignedness.some((value, index) => value !== metadata.channelSignedness[index])
		)
			return {
				ok: false,
				reason: 'signedness-mismatch',
				message: 'Channel signedness disagrees across pages.',
			};
		if (fieldKey === undefined && metadata.fieldKey !== undefined) fieldKey = metadata.fieldKey;
		else if (metadata.fieldKey !== fieldKey)
			return {
				ok: false,
				reason: 'field-key-mismatch',
				message: 'Field key disagrees across pages.',
			};
		precisionBound = Math.max(precisionBound, pageBound);
		const payloadView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
		for (let cellIndex = 0; cellIndex < metadata.cellIds.length; cellIndex++) {
			const cellId = metadata.cellIds[cellIndex]!;
			const area = metadata.coveredAreasM2[cellIndex]!;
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
				if (metadata.channelSignedness[channel] === false && value < 0)
					return {
						ok: false,
						status: 'withheld',
						reason: 'negative-nonnegative-channel',
						message: `Decoded cell ${cellId} channel ${channel} is negative on a nonnegative channel.`,
						cellId,
						channel,
					};
				values[channel] = value;
				weightedAbsMass[channel] = weightedAbsMass[channel]! + area * Math.abs(value);
			}
			valuesByCell[cellId] = values;
			cellIds.push(cellId);
			coveredAreasM2.push(area);
		}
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

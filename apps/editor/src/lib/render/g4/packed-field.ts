/**
 * G4 Stage 6b WS8 · packed storage of a reconstructed receiver field.
 *
 * As objects, a cell costs about 370 bytes per source: 160 MiB for six sources
 * on a 0.125 m exhibition. Here each source is one flat array of solved values,
 * and raw densities are kept only where light landed. `field.cells` stays
 * readable as records that are built on access.
 */
import { isHere, lateOf, packedRecord, rowLookup } from './packed-views';
import type {
	ReconstructedCellSource,
	ReconstructedReceiverCell,
	ReconstructedReceiverField,
} from './receiver-reconstruction';

/** Values of the rows that are not all zero; `rows` ascends. */
export type SparseRows = { readonly rows: Uint32Array; readonly values: Float64Array };

export type PackedSource = {
	readonly sourceId: string;
	readonly roots: number;
	readonly gainFactor: number;
	/** Solved base values, `dimension` numbers per row. */
	readonly values: Float64Array;
	readonly densities: SparseRows;
	readonly radii: Float64Array;
	readonly collapsed: SparseRows;
	readonly inherited: SparseRows;
};

export type PackedField = {
	readonly cellIds: readonly string[];
	readonly dimension: number;
	readonly areas: Float64Array;
	readonly combined: Float64Array;
	readonly sources: readonly PackedSource[];
};

const PACKED_FIELDS = new WeakMap<object, PackedField>();

export function sparseRows(
	count: number,
	width: number,
	at: (row: number, column: number) => number,
): SparseRows {
	const rows: number[] = [];
	const values: number[] = [];
	for (let row = 0; row < count; row++) {
		let lit = false;
		for (let c = 0; c < width && !lit; c++) lit = at(row, c) !== 0;
		if (!lit) continue;
		rows.push(row);
		for (let c = 0; c < width; c++) values.push(at(row, c));
	}
	return { rows: Uint32Array.from(rows), values: Float64Array.from(values) };
}

function readSparse({ rows, values }: SparseRows, row: number, width: number): number[] {
	let low = 0;
	let high = rows.length - 1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		if (rows[mid] === row) return Array.from(values.subarray(mid * width, (mid + 1) * width));
		if (rows[mid]! < row) low = mid + 1;
		else high = mid - 1;
	}
	return new Array<number>(width).fill(0);
}

/** The light of all sources in a cell. While it is on the GPU, that cell alone is asked for. */
function combinedAt(packed: PackedField, row: number): number[] {
	const { dimension: d, sources } = packed;
	const late = lateOf(packed);
	if (!late || late.filled) return Array.from(packed.combined.subarray(row * d, (row + 1) * d));
	const cell = late.cell(row);
	return Array.from({ length: d }, (_, c) =>
		sources.reduce(
			(sum, { sourceId, gainFactor }) => sum + gainFactor * cell.get(sourceId)![c]!,
			0,
		),
	);
}

/** The records of `packed`, built on access. */
export function packedCells(packed: PackedField): ReconstructedReceiverField['cells'] {
	// The values may still be on the GPU, so they are asked for only when a cell is read.
	const { cellIds, dimension: d, areas, sources } = packed;
	const sourceAt = (source: PackedSource, row: number): ReconstructedCellSource => ({
		sourceId: source.sourceId,
		valuesBase: Array.from(source.values.subarray(row * d, (row + 1) * d)),
		densityBase: readSparse(source.densities, row, d),
		roots: source.roots,
		gainFactor: source.gainFactor,
		bandwidthRadiusM: source.radii[row]!,
		supportAreaM2: Math.PI * source.radii[row]! * source.radii[row]!,
		collapsedFraction: readSparse(source.collapsed, row, 1)[0]!,
		inheritedCountFraction: readSparse(source.inherited, row, 1)[0]!,
	});
	const cellAt = (row: number): ReconstructedReceiverCell => ({
		cellId: cellIds[row]!,
		coveredAreaM2: areas[row]!,
		combinedValues: combinedAt(packed, row),
		// Most readers want only the combined value.
		get perSource() {
			return Object.fromEntries(sources.map((s) => [s.sourceId, sourceAt(s, row)]));
		},
	});
	const cells = packedRecord(cellIds, rowLookup(cellIds), cellAt, [packed]);
	PACKED_FIELDS.set(cells, packed);
	return cells;
}

/** The bandwidth of each cell, as `sources[id].bandwidthRadiusMByCell`. */
export function packedRadii(
	cellIds: readonly string[],
	radii: Float64Array,
): Readonly<Record<string, number>> {
	return packedRecord(cellIds, rowLookup(cellIds), (row) => radii[row]!, [radii]);
}

/** The packed storage behind a field; a field of plain records is packed on the spot. */
export function packedFieldOf(
	field: ReconstructedReceiverField,
): { readonly ok: true; readonly packed: PackedField } | { readonly ok: false; reason: string } {
	const known = PACKED_FIELDS.get(field.cells);
	if (known) return { ok: true, packed: known };
	const { cellIds, dimension: d } = field;
	const cells = cellIds.map((cellId) => field.cells[cellId]);
	if (cells.some((cell) => !cell)) return { ok: false, reason: 'missing-field-cell' };
	const sources: PackedSource[] = [];
	for (const sourceId of Object.keys(field.sources)) {
		const entries = cells.map((cell) => cell!.perSource[sourceId]);
		if (entries.some((entry) => !entry)) return { ok: false, reason: 'missing-per-source-channel' };
		if (entries.some((entry) => entry!.valuesBase.length !== d))
			return { ok: false, reason: 'channel-dimension-mismatch' };
		const n = entries.length;
		sources.push({
			sourceId,
			roots: entries[0]?.roots ?? field.sources[sourceId]!.roots,
			gainFactor: entries[0]?.gainFactor ?? field.sources[sourceId]!.gainFactor,
			values: Float64Array.from(entries.flatMap((entry) => entry!.valuesBase)),
			densities: sparseRows(n, d, (row, c) => entries[row]!.densityBase[c]!),
			radii: Float64Array.from(entries, (entry) => entry!.bandwidthRadiusM),
			collapsed: sparseRows(n, 1, (row) => entries[row]!.collapsedFraction),
			inherited: sparseRows(n, 1, (row) => entries[row]!.inheritedCountFraction),
		});
	}
	return {
		ok: true,
		packed: {
			cellIds,
			dimension: d,
			areas: Float64Array.from(cells, (cell) => cell!.coveredAreaM2),
			combined: Float64Array.from(cells.flatMap((cell) => cell!.combinedValues)),
			sources,
		},
	};
}

/** The light of a field that may still be on the GPU. */
export const lateField = (field: ReconstructedReceiverField | undefined) =>
	field && lateOf(PACKED_FIELDS.get(field.cells));

/** Reads one source's solved base value by position in `field.cellIds`, or null if it has none. */
export function sourceValueReader(
	field: ReconstructedReceiverField,
	sourceId: string,
): (row: number, channel: number) => number | undefined {
	const packed = PACKED_FIELDS.get(field.cells);
	if (packed) {
		const source = packed.sources.find((candidate) => candidate.sourceId === sourceId);
		return (row, channel) => source?.values[row * packed.dimension + channel];
	}
	return (row, channel) =>
		field.cells[field.cellIds[row]!]?.perSource[sourceId]?.valuesBase[channel];
}

/**
 * Most a packed field can hold: solved values, densities and radii per source, combined values and
 * areas, and two values per channel for each source that eye paths sample where they see it.
 */
export function fieldBoundBytes(
	leaves: number,
	dimension: number,
	sources: number,
	sampledWhereSeen = 0,
): number {
	return (
		8 * leaves * (sources * (2 * dimension + 1) + sampledWhereSeen * 2 * dimension + dimension + 1)
	);
}

const daylightBytes = ({ daylight }: ReconstructedReceiverField): number =>
	(daylight?.sources ?? []).reduce(
		(sum, { irradiance, shown }) => sum + irradiance.byteLength + shown.byteLength,
		0,
	);

/** Bytes of the numbers a field stores. */
export function fieldValueBytes(field: ReconstructedReceiverField): number {
	const packed = PACKED_FIELDS.get(field.cells);
	// What is on the GPU is charged there, and its copy here by whoever brings it.
	if (packed && !isHere(packed))
		return packed.sources.reduce(
			(sum, { radii }) => sum + radii.byteLength,
			packed.areas.byteLength,
		);
	if (packed)
		return packed.sources.reduce(
			(sum, { values, densities, radii }) =>
				sum +
				values.byteLength +
				densities.values.byteLength +
				densities.rows.byteLength +
				radii.byteLength,
			packed.combined.byteLength + packed.areas.byteLength + daylightBytes(field),
		);
	let values = 0;
	for (const id of field.cellIds) {
		const cell = field.cells[id]!;
		values += cell.combinedValues.length;
		for (const source of Object.values(cell.perSource))
			values += source.valuesBase.length + source.densityBase.length;
	}
	return values * 8;
}

type SourceSummary = ReconstructedReceiverField['sources'][string];

/** A field that can be posted to a worker: a view cannot be cloned, its storage can. */
export type PortableField =
	| ReconstructedReceiverField
	| (Omit<ReconstructedReceiverField, 'cellIds' | 'cells' | 'sources'> & {
			readonly packed: PackedField;
			readonly sources: Readonly<Record<string, Omit<SourceSummary, 'bandwidthRadiusMByCell'>>>;
	  });

/** `field` with its storage in place of its views; plain records pass through. */
export function portableField(field: ReconstructedReceiverField): PortableField {
	const packed = PACKED_FIELDS.get(field.cells);
	if (!packed) return field;
	const { cellIds: _ids, cells: _cells, sources, ...rest } = field;
	return {
		...rest,
		packed,
		sources: Object.fromEntries(
			Object.entries(sources).map(([id, { bandwidthRadiusMByCell: _radii, ...summary }]) => [
				id,
				summary,
			]),
		),
	};
}

/** The field `portableField` was given, over the storage that arrived. */
export function restoreField(portable: PortableField): ReconstructedReceiverField {
	if (!('packed' in portable)) return portable;
	const { packed, sources, ...rest } = portable;
	const radii = new Map(packed.sources.map((source) => [source.sourceId, source.radii]));
	return {
		...rest,
		cellIds: packed.cellIds,
		cells: packedCells(packed),
		sources: Object.fromEntries(
			Object.entries(sources).map(([id, summary]) => [
				id,
				{ ...summary, bandwidthRadiusMByCell: packedRadii(packed.cellIds, radii.get(id)!) },
			]),
		),
	};
}

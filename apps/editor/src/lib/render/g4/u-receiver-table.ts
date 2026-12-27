/**
 * G4 Stage 6b WS8 · exact sufficient statistics of incident U light.
 *
 * A receiver whose response factors as `c(λ)·a(ω_in)·b(ω_out)/π` needs one signed moment per
 * lit cell and source: `M_k = Σ Φ c(λ) a(ω_in) w_k(λ) / (π A N)`. The eye then reads
 * `b(ω_out)·M` for any exit direction. Nothing is approximated, and the size does not grow with
 * the number of paths. A row also keeps incident power. Every value of a row is linear in the
 * light, so rows of one response may be reconstructed like any other field.
 *
 * Sheen does not factor. Its rows are single deposits: incident direction, power, and the
 * spectral sum of each response term. The angular terms are evaluated at the eye.
 *
 * Only lit cell–source pairs have rows. Every other pair of a listed leaf is a sampled zero.
 */
import type { Rgb } from '../diffuse/types';
import { isPlainObject, issue, type ValidationIssue } from './contract';
import {
	resolveDiffuseKernel,
	responseDescriptorKey,
	supportsSeparableMoments,
	type DiffuseKernel,
	type Dir,
} from './response-eval';
import { isHere, lateOf, withLate } from './packed-views';
import type { DiffuseResponseFamily, ResponseDescriptor } from './response-types';
import {
	NODE_BAND,
	WAVELENGTH_BANDS,
	WAVELENGTH_NODES,
	bandProbability,
	nodeWavelength,
	wavelengthBand,
	wavelengthTables,
} from './wavelength-lanes';

/** Signed rgb moment, then incident power. */
export const U_MOMENT_STRIDE = 4;
/** Incident direction, power, then the rgb sums of the first and second response term. */
export const U_DEPOSIT_STRIDE = 10;
/** The signed rgb moment of each wavelength band. */
export const U_BAND_STRIDE = 3 * WAVELENGTH_BANDS;

/**
 * What a table keeps besides, when an eye path can reach a receiver through dispersive glass
 * and then carries one wavelength. Its rows match those of the table.
 */
export type UReceiverSpectrum = {
	/** Moment rows split by wavelength band; the bands of a row add up to its moment. */
	readonly bands: Float32Array;
	/** Lanes of each deposit: node of the first weight, how many, and the weights. */
	readonly laneCount: number;
	readonly laneNodes: Uint16Array;
	readonly laneSizes: Uint8Array;
	readonly laneWeights: Float32Array;
};

export type UReceiverTable = {
	readonly responses: readonly ResponseDescriptor[];
	readonly sourceIds: readonly string[];
	/** Source gain relative to the traced field; the light answers linearly. */
	readonly gains: readonly number[];
	/** Every U leaf, in ascending id order. */
	readonly leafIds: readonly string[];
	readonly leafResponse: Uint16Array;
	/** `leaf·sources + source` of each moment row, ascending. */
	readonly momentKeys: Uint32Array;
	readonly moments: Float64Array;
	/** `leaf·sources + source` of each deposit run, ascending, and where each run starts. */
	readonly depositKeys: Uint32Array;
	readonly depositStarts: Uint32Array;
	readonly deposits: Float64Array;
	/** Incident deposits folded into the rows. */
	readonly events: number;
	readonly spectrum?: UReceiverSpectrum;
};

export type UReceiverTableLeaf = {
	readonly index: number;
	readonly leafId: string;
	readonly response: ResponseDescriptor;
	readonly family: DiffuseResponseFamily;
	readonly side: 'front' | 'back';
	readonly lit: boolean;
};

export type UReceiverTableAnswer = {
	readonly rgb: Rgb;
	readonly incidentPower: number;
};

const ascending = (values: Uint32Array): boolean => {
	for (let i = 1; i < values.length; i++) if (values[i]! <= values[i - 1]!) return false;
	return true;
};

/** First index whose key is at least `key`. */
function lowerBound(keys: Uint32Array, key: number): number {
	let low = 0;
	let high = keys.length;
	while (low < high) {
		const mid = (low + high) >>> 1;
		if (keys[mid]! < key) low = mid + 1;
		else high = mid;
	}
	return low;
}

/** Shape, order and finiteness of a table; its responses are validated by the store. */
/** Tables whose rows passed, by their moments: a relit table is new gains over the same rows. */
const CHECKED_ROWS = new WeakMap<Float64Array, UReceiverTable>();

/** For the owner of a table that passed and that nobody writes again. */
export function keepCheckedRows(table: UReceiverTable): void {
	if (!isHere(table)) return;
	CHECKED_ROWS.set(table.moments, table);
}

function rowsChecked(table: UReceiverTable): boolean {
	if (!isHere(table)) return false;
	const checked = CHECKED_ROWS.get(table.moments);
	return (
		!!checked &&
		Object.keys(table).every((key) => key in checked || key === 'gains') &&
		(Object.keys(checked) as (keyof UReceiverTable)[]).every(
			(key) => key === 'gains' || table[key] === checked[key],
		)
	);
}

export function validateUReceiverTable(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const add = (at: string, code: string, message: string) =>
		issues.push(issue(`${path}${at}`, code, message));
	if (!isPlainObject(value)) {
		add('', 'invalid-u-table', 'U receiver table must be an object.');
		return issues;
	}
	const table = value as unknown as UReceiverTable;
	const sources = Array.isArray(table.sourceIds) ? table.sourceIds.length : 0;
	if (sources === 0 || new Set(table.sourceIds).size !== sources)
		add('.sourceIds', 'invalid-source-id', 'A U table needs distinct sources.');
	if (
		!Array.isArray(table.gains) ||
		table.gains.length !== sources ||
		!table.gains.every((gain) => Number.isFinite(gain) && gain >= 0)
	)
		add('.gains', 'invalid-source-gain', 'Each source needs one finite nonnegative gain.');
	if (issues.length === 0 && rowsChecked(table)) return issues;
	// Rows on the GPU were checked there, and are looked at again when they are brought here.
	if (!isHere(table)) return issues;
	if (
		!Array.isArray(table.leafIds) ||
		!(table.leafResponse instanceof Uint16Array) ||
		table.leafResponse.length !== table.leafIds.length ||
		!Array.isArray(table.responses) ||
		table.leafResponse.some((index) => index >= table.responses.length)
	) {
		add('.leafIds', 'invalid-u-table-leaves', 'Every leaf needs one listed response.');
		return issues;
	}
	for (let i = 1; i < table.leafIds.length; i++)
		if (!(table.leafIds[i - 1]! < table.leafIds[i]!)) {
			add('.leafIds', 'unordered-u-table-leaves', 'Leaf ids must ascend.');
			break;
		}
	const { momentKeys, moments, depositKeys, depositStarts, deposits } = table;
	if (
		!(momentKeys instanceof Uint32Array) ||
		!(moments instanceof Float64Array) ||
		!(depositKeys instanceof Uint32Array) ||
		!(depositStarts instanceof Uint32Array) ||
		!(deposits instanceof Float64Array) ||
		moments.length !== momentKeys.length * U_MOMENT_STRIDE ||
		depositStarts.length !== depositKeys.length + 1 ||
		depositStarts[depositKeys.length]! * U_DEPOSIT_STRIDE !== deposits.length ||
		!ascending(momentKeys) ||
		!ascending(depositKeys) ||
		(depositKeys.length > 0 && (depositStarts[0] !== 0 || !ascending(depositStarts)))
	) {
		add('.moments', 'invalid-u-table-rows', 'Rows must match their ascending keys.');
		return issues;
	}
	const pairs = table.leafIds.length * sources;
	const factors = table.responses.map(supportsSeparableMoments);
	const separable = (key: number) => factors[table.leafResponse[Math.floor(key / sources)]!]!;
	if (
		momentKeys.some((key) => key >= pairs || !separable(key)) ||
		depositKeys.some((key) => key >= pairs || separable(key))
	)
		add('.momentKeys', 'invalid-u-table-key', 'A row does not suit the response of its leaf.');
	const { spectrum } = table;
	if (spectrum !== undefined) {
		const rows = deposits.length / U_DEPOSIT_STRIDE;
		if (
			!isPlainObject(spectrum) ||
			!(spectrum.bands instanceof Float32Array) ||
			!(spectrum.laneNodes instanceof Uint16Array) ||
			!(spectrum.laneSizes instanceof Uint8Array) ||
			!(spectrum.laneWeights instanceof Float32Array) ||
			!(spectrum.laneCount > 0 && WAVELENGTH_NODES % spectrum.laneCount === 0) ||
			spectrum.bands.length !== momentKeys.length * U_BAND_STRIDE ||
			spectrum.laneNodes.length !== rows ||
			spectrum.laneSizes.length !== rows ||
			spectrum.laneWeights.length !== rows * spectrum.laneCount ||
			spectrum.laneSizes.some((size) => size !== 1 && size !== spectrum.laneCount) ||
			spectrum.laneNodes.some(
				(node, row) =>
					node >= WAVELENGTH_NODES / (spectrum.laneSizes[row] === 1 ? 1 : spectrum.laneCount),
			)
		)
			add('.spectrum', 'invalid-u-table-spectrum', 'Bands and lanes must match the rows.');
		else if (!spectrum.bands.every(Number.isFinite) || !spectrum.laneWeights.every(Number.isFinite))
			add('.spectrum', 'non-finite-u-table', 'Every table value must be finite.');
	}
	if (!moments.every(Number.isFinite) || !deposits.every(Number.isFinite))
		add('.moments', 'non-finite-u-table', 'Every table value must be finite.');
	return issues;
}

const KERNELS = new WeakMap<UReceiverTable, (DiffuseKernel & { readonly key: string })[]>();

function kernelOf(table: UReceiverTable, response: number) {
	let kernels = KERNELS.get(table);
	if (!kernels) KERNELS.set(table, (kernels = []));
	return (kernels[response] ??= {
		...resolveDiffuseKernel(table.responses[response]!),
		key: responseDescriptorKey(table.responses[response]!),
	});
}

/** The rows of a leaf and a source in a table whose light is on the GPU: its moments, then its bands. */
export type LateRows = (leaf: number, source: number) => Float32Array | null;
const LATE_ROWS = new WeakMap<UReceiverTable, LateRows>();
export function keepLateRows(table: UReceiverTable, rows: LateRows): UReceiverTable {
	LATE_ROWS.set(table, rows);
	return table;
}
const lateRowsOf = (table: UReceiverTable) => (isHere(table) ? undefined : LATE_ROWS.get(table));

export function findUReceiverTableLeaf(
	table: UReceiverTable,
	leafId: string,
): UReceiverTableLeaf | null {
	const late = lateRowsOf(table);
	let low = 0;
	let high = table.leafIds.length - 1;
	while (low <= high) {
		const mid = (low + high) >>> 1;
		const id = table.leafIds[mid]!;
		if (id === leafId) {
			const response = table.responses[table.leafResponse[mid]!]!;
			const first = mid * table.sourceIds.length;
			const end = first + table.sourceIds.length;
			const has = (keys: Uint32Array) => {
				const at = lowerBound(keys, first);
				return at < keys.length && keys[at]! < end;
			};
			return {
				index: mid,
				leafId,
				response,
				family: response.family,
				side: response.side,
				lit: late
					? table.sourceIds.some((_, source) => late(mid, source) !== null)
					: has(table.momentKeys) || has(table.depositKeys),
			};
		}
		if (id < leafId) low = mid + 1;
		else high = mid - 1;
	}
	return null;
}

export const uReceiverTableResponseKey = (table: UReceiverTable, leaf: number): string =>
	kernelOf(table, table.leafResponse[leaf]!).key;

function momentsOf(table: UReceiverTable, leaf: number, source: number, key: number) {
	const late = lateRowsOf(table);
	if (late) {
		const rows = late(leaf, source);
		return rows && { rows, at: 0 };
	}
	const moment = lowerBound(table.momentKeys, key);
	return table.momentKeys[moment] === key
		? { rows: table.moments, at: moment * U_MOMENT_STRIDE }
		: null;
}

/** Radiance one source sends from one leaf toward `wo`, with its incident power. */
export function evaluateUReceiverTable(
	table: UReceiverTable,
	leaf: number,
	source: number,
	wo: Dir,
): UReceiverTableAnswer {
	const key = leaf * table.sourceIds.length + source;
	const kernel = kernelOf(table, table.leafResponse[leaf]!);
	const gain = table.gains[source]!;
	const own = momentsOf(table, leaf, source, key);
	if (own) {
		const { rows, at } = own;
		const exit = wo[2] > 0 ? gain * kernel.material.exitFactor(wo) : 0;
		return {
			rgb: [exit * rows[at]!, exit * rows[at + 1]!, exit * rows[at + 2]!],
			incidentPower: gain * rows[at + 3]!,
		};
	}
	if (lateRowsOf(table)) return { rgb: [0, 0, 0], incidentPower: 0 };
	const rgb: Rgb = [0, 0, 0];
	let incidentPower = 0;
	const run = lowerBound(table.depositKeys, key);
	if (table.depositKeys[run] === key) {
		const rows = table.deposits;
		for (let row = table.depositStarts[run]!; row < table.depositStarts[run + 1]!; row++) {
			const at = row * U_DEPOSIT_STRIDE;
			const wi: Dir = [rows[at]!, rows[at + 1]!, rows[at + 2]!];
			incidentPower += gain * rows[at + 3]!;
			for (let t = 0; t < kernel.terms.length; t++) {
				const angular = gain * kernel.terms[t]!.angular(wi, wo);
				for (let c = 0; c < 3; c++) rgb[c] = rgb[c]! + angular * rows[at + 4 + t * 3 + c]!;
			}
		}
	}
	return { rgb, incidentPower };
}

/**
 * What an eye path that carries only `lambdaNm` adds per unit of its throughput, already
 * projected to RGB. Averaged over uniform wavelengths at a fixed throughput it equals
 * `evaluateUReceiverTable`. `null` when the table kept no spectrum.
 */
export function evaluateUReceiverTableAt(
	table: UReceiverTable,
	leaf: number,
	source: number,
	wo: Dir,
	lambdaNm: number,
): Rgb | null {
	const { spectrum } = table;
	if (!spectrum) return null;
	const key = leaf * table.sourceIds.length + source;
	const kernel = kernelOf(table, table.leafResponse[leaf]!);
	const band = wavelengthBand(lambdaNm);
	const gain = table.gains[source]! / bandProbability(band);
	const rgb: Rgb = [0, 0, 0];
	const late = lateRowsOf(table);
	if (late) {
		const rows = late(leaf, source);
		const exit = wo[2] > 0 ? gain * kernel.material.exitFactor(wo) : 0;
		for (let c = 0; rows && c < 3; c++) rgb[c] = exit * rows[U_MOMENT_STRIDE + band * 3 + c]!;
		return rgb;
	}
	const moment = lowerBound(table.momentKeys, key);
	if (table.momentKeys[moment] === key) {
		const at = moment * U_BAND_STRIDE + band * 3;
		const exit = wo[2] > 0 ? gain * kernel.material.exitFactor(wo) : 0;
		for (let c = 0; c < 3; c++) rgb[c] = exit * spectrum.bands[at + c]!;
		return rgb;
	}
	const run = lowerBound(table.depositKeys, key);
	if (table.depositKeys[run] !== key) return rgb;
	const { dual } = wavelengthTables();
	const stride = WAVELENGTH_NODES / spectrum.laneCount;
	for (let row = table.depositStarts[run]!; row < table.depositStarts[run + 1]!; row++) {
		const at = row * U_DEPOSIT_STRIDE;
		let angular: number[] | null = null;
		for (let j = 0; j < spectrum.laneSizes[row]!; j++) {
			const node = spectrum.laneNodes[row]! + j * stride;
			if (NODE_BAND[node] !== band) continue;
			const wi: Dir = [table.deposits[at]!, table.deposits[at + 1]!, table.deposits[at + 2]!];
			angular ??= kernel.terms.map((term) => term.angular(wi, wo));
			let response = 0;
			for (let t = 0; t < kernel.terms.length; t++)
				response += angular[t]! * kernel.terms[t]!.spectralFactor(nodeWavelength(node));
			const value = gain * response * spectrum.laneWeights[row * spectrum.laneCount + j]!;
			for (let c = 0; c < 3; c++) rgb[c] = rgb[c]! + value * dual[node * 3 + c]!;
		}
	}
	return rgb;
}

/** The same traced light under other source gains; `gains` is relative to the traced field. */
export function relightUReceiverTable(
	table: UReceiverTable,
	gains: Readonly<Record<string, number>>,
): UReceiverTable {
	const own = { gains: Object.freeze(table.sourceIds.map((id) => gains[id] ?? 0)) };
	const late = lateOf(table);
	if (!late || late.filled) return Object.freeze({ ...table, ...own });
	// Its rows are on the GPU: they are the same ones, and stay there.
	const { momentKeys: _, moments: __, ...plain } = Object.getOwnPropertyDescriptors(table);
	const relit = withLate(
		{
			...(Object.defineProperties({}, plain) as Omit<UReceiverTable, 'momentKeys' | 'moments'>),
			...own,
		},
		late,
		{ momentKeys: () => table.momentKeys, moments: () => table.moments },
	);
	const rows = LATE_ROWS.get(table);
	return rows ? keepLateRows(relit, rows) : relit;
}

export function uReceiverTableBytes(table: UReceiverTable): number {
	if (!isHere(table)) return table.leafResponse.byteLength;
	return (
		table.leafResponse.byteLength +
		table.momentKeys.byteLength +
		table.moments.byteLength +
		table.depositKeys.byteLength +
		table.depositStarts.byteLength +
		table.deposits.byteLength +
		(table.spectrum
			? table.spectrum.bands.byteLength +
				table.spectrum.laneNodes.byteLength +
				table.spectrum.laneSizes.byteLength +
				table.spectrum.laneWeights.byteLength
			: 0)
	);
}

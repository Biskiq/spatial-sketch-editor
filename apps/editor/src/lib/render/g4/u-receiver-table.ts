/**
 * G4 Stage 6b WS8 · exact sufficient statistics of incident U light.
 *
 * A receiver whose response factors as `c(λ)·a(ω_in)·b(ω_out)/π` needs one signed moment per
 * lit cell and source: `M_k = Σ Φ c(λ) a(ω_in) w_k(λ) / (π A N)`. The eye then reads
 * `b(ω_out)·M` for any exit direction. Nothing is approximated, and the size does not grow with
 * the number of paths. A row also keeps incident power and the covariance of the mean.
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
import type { DiffuseResponseFamily, ResponseDescriptor } from './response-types';

/** Signed rgb moment, incident power, then the covariance of the mean (rr rg rb gg gb bb). */
export const U_MOMENT_STRIDE = 10;
/** Incident direction, power, then the rgb sums of the first and second response term. */
export const U_DEPOSIT_STRIDE = 10;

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

export function findUReceiverTableLeaf(
	table: UReceiverTable,
	leafId: string,
): UReceiverTableLeaf | null {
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
				lit: has(table.momentKeys) || has(table.depositKeys),
			};
		}
		if (id < leafId) low = mid + 1;
		else high = mid - 1;
	}
	return null;
}

export const uReceiverTableResponseKey = (table: UReceiverTable, leaf: number): string =>
	kernelOf(table, table.leafResponse[leaf]!).key;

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
	const moment = lowerBound(table.momentKeys, key);
	if (table.momentKeys[moment] === key) {
		const at = moment * U_MOMENT_STRIDE;
		const exit = wo[2] > 0 ? gain * kernel.material.exitFactor(wo) : 0;
		return {
			rgb: [
				exit * table.moments[at]!,
				exit * table.moments[at + 1]!,
				exit * table.moments[at + 2]!,
			],
			incidentPower: gain * table.moments[at + 3]!,
		};
	}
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

/** The same traced light under other source gains; `gains` is relative to the traced field. */
export function relightUReceiverTable(
	table: UReceiverTable,
	gains: Readonly<Record<string, number>>,
): UReceiverTable {
	return Object.freeze({
		...table,
		gains: Object.freeze(table.sourceIds.map((id) => gains[id] ?? 0)),
	});
}

export function uReceiverTableBytes(table: UReceiverTable): number {
	return (
		table.leafResponse.byteLength +
		table.momentKeys.byteLength +
		table.moments.byteLength +
		table.depositKeys.byteLength +
		table.depositStarts.byteLength +
		table.deposits.byteLength
	);
}

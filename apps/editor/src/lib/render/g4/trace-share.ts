/**
 * G4 Stage 6b WS8 · a caustic publication for a worker that only follows eye paths.
 *
 * Such a worker reads the light of a cell and asks which cell a point is in. It needs no light by
 * source and no history of the cells, which is most of what a publication holds: in the gallery
 * 150 MB become 40. The parts are small enough to post one at a time.
 */
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import { portableField } from './packed-field';
import type { CausticTraceInput } from './publication';
import { prepareReceiverLookupSteps } from './q-receiver';
import type { Point2 } from './chart-geometry';
import type { ReceiverBounds, ReceiverCell, ReceiverMesh } from './receiver-coverage';
import { drainSteps } from '../optics/cooperative';

/** What all cells of one chart and one side have in common. */
type CellKind = Pick<
	ReceiverCell,
	'chartKey' | 'occurrencePath' | 'side' | 'component' | 'barrierGroup' | 'chart'
>;

export type PackedLeaves = {
	readonly ids: readonly string[];
	readonly kinds: readonly CellKind[];
	readonly kindOf: Uint16Array;
	/** Least and greatest u, then v, of each. */
	readonly bounds: Float64Array;
	/** The corners of those that fill their bounds, two bits each, or `OTHER`. */
	readonly corners: Uint8Array;
	/** The polygons of the rest, by row. */
	readonly polygons: ReadonlyMap<number, readonly Point2[]>;
};

/** Four equal corners: no polygon has them. */
const OTHER = 0;

function cornersOf({ polygon, bounds: b }: ReceiverCell): number {
	if (polygon.length !== 4) return OTHER;
	let code = 0;
	for (let i = 0; i < 4; i++) {
		const [u, v] = polygon[i]!;
		if ((u !== b.uMin && u !== b.uMax) || (v !== b.vMin && v !== b.vMax)) return OTHER;
		code |= ((u === b.uMax ? 1 : 0) | (v === b.vMax ? 2 : 0)) << (2 * i);
	}
	return code;
}

export function packLeaves(mesh: ReceiverMesh): PackedLeaves {
	const leaves = mesh.cells.filter((cell) => cell.isLeaf);
	const kinds: CellKind[] = [];
	const known = new Map<string, number>();
	const kindOf = new Uint16Array(leaves.length);
	const bounds = new Float64Array(leaves.length * 4);
	const corners = new Uint8Array(leaves.length);
	const polygons = new Map<number, readonly Point2[]>();
	leaves.forEach((cell, row) => {
		const { chartKey, occurrencePath, side, component, barrierGroup, chart } = cell;
		const key = JSON.stringify([chartKey, occurrencePath, side, component, barrierGroup, chart]);
		let kind = known.get(key);
		if (kind === undefined) {
			known.set(key, (kind = kinds.length));
			kinds.push({ chartKey, occurrencePath, side, component, barrierGroup, chart });
		}
		kindOf[row] = kind;
		const { uMin, uMax, vMin, vMax } = cell.bounds;
		bounds.set([uMin, uMax, vMin, vMax], row * 4);
		corners[row] = cornersOf(cell);
		if (corners[row] === OTHER) polygons.set(row, cell.polygon);
	});
	if (kinds.length > 0xffff) throw new RangeError('too many receiver charts');
	return { ids: leaves.map((cell) => cell.cellId), kinds, kindOf, bounds, corners, polygons };
}

/** A leaf over the packed arrays. Its polygon is made when something first asks for it. */
class PackedLeaf {
	readonly isLeaf = true;
	#polygon: readonly Point2[] | null = null;
	constructor(
		readonly cellId: string,
		readonly kind: CellKind,
		readonly bounds: ReceiverBounds,
		readonly corners: number,
	) {}
	get chartKey() {
		return this.kind.chartKey;
	}
	get occurrencePath() {
		return this.kind.occurrencePath;
	}
	get side() {
		return this.kind.side;
	}
	get component() {
		return this.kind.component;
	}
	get barrierGroup() {
		return this.kind.barrierGroup;
	}
	get chart() {
		return this.kind.chart;
	}
	get polygon(): readonly Point2[] {
		if (this.#polygon) return this.#polygon;
		const { uMin, uMax, vMin, vMax } = this.bounds;
		return (this.#polygon = [0, 2, 4, 6].map((shift) => {
			const corner = this.corners >> shift;
			return [corner & 1 ? uMax : uMin, corner & 2 ? vMax : vMin] as Point2;
		}));
	}
}

/** Only what lookups by point read; the areas and the history of the cells are not there. */
export function unpackLeaves(packed: PackedLeaves): ReceiverMesh {
	const { ids, kinds, kindOf, bounds, corners, polygons } = packed;
	const cells = ids.map((cellId, row) => {
		const [uMin, uMax, vMin, vMax] = bounds.subarray(row * 4, row * 4 + 4) as unknown as [
			number,
			number,
			number,
			number,
		];
		const kind = kinds[kindOf[row]!]!;
		const box = { uMin, uMax, vMin, vMax };
		const polygon = polygons.get(row);
		return polygon
			? { cellId, isLeaf: true, ...kind, bounds: box, polygon }
			: new PackedLeaf(cellId, kind, box, corners[row]!);
	});
	return { cells, leafIds: ids } as unknown as ReceiverMesh;
}

type Numbers = Float64Array | Float32Array | Uint32Array | Int32Array | Uint16Array | Uint8Array;

/** Larger arrays are sent ahead in pieces of this size: posting one whole takes too long at once. */
const PIECE_BYTES = 2 ** 21;
const PIECE_ROWS = 4096;

/** `value` with its large arrays taken out; yields their pieces. */
function* takeLarge(
	value: unknown,
	taken: { count: number },
): Generator<TraceSharePart, unknown, void> {
	if (typeof value !== 'object' || value === null) return value;
	if (ArrayBuffer.isView(value)) {
		if (value.byteLength <= PIECE_BYTES) return value;
		const all = value as Numbers;
		const array = taken.count++;
		const step = PIECE_BYTES / all.BYTES_PER_ELEMENT;
		for (let at = 0; at < all.length; at += step)
			yield {
				part: 'piece',
				array,
				length: all.length,
				at,
				values: all.slice(at, at + step),
			};
		return { ahead: array };
	}
	if (value instanceof Map) return value;
	if (Array.isArray(value)) {
		if (value.length > PIECE_ROWS) {
			const array = taken.count++;
			for (let at = 0; at < value.length; at += PIECE_ROWS)
				yield {
					part: 'piece',
					array,
					length: value.length,
					at,
					values: value.slice(at, at + PIECE_ROWS),
				};
			return { ahead: array };
		}
		// Rows are small; only a short list can hold large arrays.
		if (value.length > 64) return value;
		const list: unknown[] = [];
		for (const item of value) list.push(yield* takeLarge(item, taken));
		return list;
	}
	const copy: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value)) copy[key] = yield* takeLarge(item, taken);
	return copy;
}

/** Puts them back, in place. */
function putLarge(value: unknown, arrays: ReadonlyMap<number, Numbers | unknown[]>): unknown {
	if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) return value;
	if (value instanceof Map || (Array.isArray(value) && value.length > 64)) return value;
	if ('ahead' in value) return arrays.get(value.ahead as number);
	const holder = value as Record<string, unknown>;
	for (const key of Object.keys(holder)) holder[key] = putLarge(holder[key], arrays);
	return value;
}

export type TraceSharePart =
	| {
			readonly part: 'piece';
			readonly array: number;
			readonly length: number;
			readonly at: number;
			readonly values: Numbers | readonly unknown[];
	  }
	| { readonly part: 'leaves'; readonly leaves: PackedLeaves }
	| { readonly part: 'bindings'; readonly bindings: readonly V1PatchChartBinding[] }
	| { readonly part: 'store'; readonly uStore: CausticTraceInput['uStore'] }
	| {
			readonly part: 'light';
			readonly trace: Omit<CausticTraceInput, 'mesh' | 'bindings' | 'uStore'>;
	  };

const BINDINGS_A_PART = 256;

export function* traceShareParts(trace: CausticTraceInput): Generator<TraceSharePart, void, void> {
	const { mesh, bindings, uStore, ...rest } = trace;
	yield { part: 'leaves', leaves: packLeaves(mesh) };
	for (let at = 0; at < bindings.length; at += BINDINGS_A_PART)
		yield { part: 'bindings', bindings: bindings.slice(at, at + BINDINGS_A_PART) };
	const taken = { count: 0 };
	yield {
		part: 'store',
		uStore: (yield* takeLarge(uStore, taken)) as CausticTraceInput['uStore'],
	};
	const field = 'packed' in rest.field ? rest.field : portableField(rest.field);
	const none = new Float64Array();
	const empty = { rows: new Uint32Array(), values: none };
	const light = {
		...rest,
		field:
			'packed' in field
				? {
						...field,
						packed: {
							...field.packed,
							sources: field.packed.sources.map((source) => ({
								...source,
								values: none,
								densities: empty,
								radii: none,
								collapsed: empty,
								inherited: empty,
							})),
						},
					}
				: field,
	};
	yield {
		part: 'light',
		trace: (yield* takeLarge(light, taken)) as typeof light,
	};
}

/** The publication, less what `traceShareParts` left out. */
export function joinTraceShare(parts: readonly TraceSharePart[]): CausticTraceInput | null {
	let mesh: ReceiverMesh | null = null;
	const bindings: V1PatchChartBinding[] = [];
	const arrays = new Map<number, Numbers | unknown[]>();
	let uStore: CausticTraceInput['uStore'] = null;
	for (const part of parts) {
		if (part.part === 'piece') {
			const { array, length, at, values } = part;
			let all = arrays.get(array);
			if (!all) {
				all = Array.isArray(values)
					? []
					: new (values.constructor as new (length: number) => Numbers)(length);
				arrays.set(array, all);
			}
			if (Array.isArray(all)) all.push(...(values as readonly unknown[]));
			else all.set(values as Numbers, at);
		} else if (part.part === 'leaves') mesh = unpackLeaves(part.leaves);
		else if (part.part === 'bindings') bindings.push(...part.bindings);
		else if (part.part === 'store') uStore = putLarge(part.uStore, arrays) as typeof uStore;
		else if (mesh) {
			drainSteps(prepareReceiverLookupSteps(mesh, bindings));
			const light = putLarge(part.trace, arrays) as typeof part.trace;
			return { ...light, mesh, bindings, uStore };
		}
	}
	return null;
}

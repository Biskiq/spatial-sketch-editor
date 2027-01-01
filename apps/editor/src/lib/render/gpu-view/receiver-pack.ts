/**
 * WS8 · the stored caustic light as the GPU view reads it.
 *
 * Every patch is cut into cells, nearly always a plain grid, so a hit finds its cell from its patch
 * without a search; other patches have a grid of buckets. Those places are geometry. The light is apart from them: for each cell, what
 * all sources together leave there under their present gains.
 */
import type { ResidentLight } from '../gpu-photons/resident-light';
import { lateSolveIn, type LateSolve } from '../g4/resident-solve';
import type { ClosureState } from '../diffuse/closure';
import { triangulatePolygon } from '../g4/chart-geometry';
import { packedFieldOf } from '../g4/packed-field';
import { rowLookup } from '../g4/packed-views';
import type { CausticTraceRuntime } from '../g4/publication';
import { bindingDrawableId, chartTriangles } from '../g4/q-receiver';
import { daylightIrradiance } from '../g4/received-daylight';
import type { ReceiverCell } from '../g4/receiver-coverage';
import type { V1PatchChartBinding } from '../g4/receiver-v1-geometry';
import { diffuseResponseFamily } from '../g4/response-eval';
import { U_BAND_STRIDE, U_MOMENT_STRIDE } from '../g4/u-receiver-table';
import type { UReceiverStoreIdentity } from '../g4/u-receiver-types';
import { validateUReceiverIdentityMatch } from '../g4/u-receiver-validation';
import { WAVELENGTH_BANDS, bandProbability } from '../g4/wavelength-lanes';
import type { SurfaceShading } from '../optics/types';
import { NONE, type PackedScene } from './scene-pack';

/** Groups of four words that say where the cells of one patch are, and those of one list entry. */
export const PLACE_ROWS = 3;
/** Groups of four floats with the spectrum of one lit cell. */
export const BAND_ROWS = U_BAND_STRIDE / 4;
/** What a cell's fourth value says: nothing is known, or it is dark; from here on, its spectrum. */
export const CELL = { unknown: 0, known: 1, bands: 2 } as const;

/** Moments or cells between two pauses. */
const STEP = 4096;

export type CausticWorld = {
	readonly runtime: CausticTraceRuntime;
	readonly identity: UReceiverStoreIdentity | null;
};

export type PackedPlaces = {
	/** Of each patch, then of each receiver under glass; then the lists some of them name. */
	readonly records: Uint32Array;
	/** Entry, side, record and outline of each receiver under glass, which has no patch. */
	readonly under: Uint32Array;
	/**
	 * Where a point lies on the chart and how far off it (three rows), the box around the outline, how many triangles it
	 * has, and two rows for each. The outline of a receiver is counted in rows from its first one.
	 */
	readonly outlines: Uint32Array;
	/** The cells in the order the GPU numbers them, and the binding of each. */
	readonly cells: readonly ReceiverCell[];
	readonly bindingOfCell: Uint32Array;
};

/** Why the GPU cannot read this caustic light, or `null`. */
export function causticRefusal({ runtime, identity }: CausticWorld): string | null {
	const { uStore } = runtime;
	const table = uStore?.table;
	if (!uStore || !table || !identity) return 'no-receiver-table';
	if (uStore.entries.length || table.depositKeys.length) return 'receiver-events';
	if (runtime.dispersiveReplay) return 'dispersive-replay';
	if (
		runtime.field.status === 'provisional' ||
		runtime.trace.readback.causticStatus === 'provisional'
	)
		return 'provisional';
	const leaf = table.leafIds[0] ?? '';
	return validateUReceiverIdentityMatch(uStore.identity, { ...identity, leafId: leaf }, leaf);
}

export function* packPlacesSteps(
	scene: PackedScene,
	{ patches }: ClosureState,
	{ runtime }: CausticWorld,
): Generator<undefined, PackedPlaces | { readonly refused: string }, undefined> {
	const { mesh, bindings } = runtime.trace;
	const leaves = mesh.cells.filter(({ isLeaf }) => isLeaf);
	const charts = bindings.map((binding) => {
		const triangles = chartTriangles(binding);
		return { triangles, box: boundsOf(triangles) };
	});
	const mine = yield* leavesOf(leaves, bindings, charts);
	if (!mine) return { refused: 'stray-receiver-cell' };
	const patchAt = new Map(patches.map(({ key }, i) => [key, i]));
	const buried = bindings.filter(({ patchKey }) => !patchAt.has(patchKey)).length;
	const places = patches.length + buried;
	const records = new Uint32Array(places * PLACE_ROWS * 4).fill(NONE);
	const floats = new Float32Array(records.buffer);
	const lists: number[] = [];
	const under: number[] = [];
	const outlines: number[] = [];
	const cells: ReceiverCell[] = [];
	const bindingOfCell = new Uint32Array(leaves.length);
	let place = patches.length;
	let steps = 0;
	for (const [b, binding] of bindings.entries()) {
		if (cells.length >= steps) {
			steps = cells.length + STEP;
			yield;
		}
		const own = mine[b]!;
		if (own.length === 0) continue;
		const { box, triangles } = charts[b]!;
		const first = cells.length;
		bindingOfCell.fill(b, first, first + own.length);
		let at = patchAt.get(binding.patchKey);
		if (at === undefined) {
			at = place++;
			const entry = scene.entries.findIndex(
				(e) => e.path === binding.path && e.range === binding.range,
			);
			under.push(entry, binding.side, at, outlines.length / 4);
			const { origin, uAxis, vAxis, normal } = binding.frame;
			for (const axis of [uAxis, vAxis, normal])
				outlines.push(...bits([...axis, -axis.reduce((sum, v, k) => sum + v * origin[k]!, 0)]));
			outlines.push(
				...bits([box.uMin, box.vMin, box.uMax, box.vMax]),
				triangles.length / 6,
				0,
				0,
				0,
			);
			for (let t = 0; t < triangles.length; t += 6)
				outlines.push(...bits([...triangles.subarray(t, t + 6), 0, 0]));
		}
		const o = at * PLACE_ROWS * 4;
		const { origin, uAxis, vAxis } = binding.frame;
		const row = (offset: number, axis: readonly number[], least: number, step: number) => {
			let shift = -least;
			for (let k = 0; k < 3; k++) {
				floats[o + offset + k] = axis[k]! / step;
				shift -= origin[k]! * axis[k]!;
			}
			floats[o + offset + 3] = shift / step;
		};
		const grid = gridOf(own, box);
		if (grid) {
			row(0, uAxis, box.uMin, grid.du);
			row(4, vAxis, box.vMin, grid.dv);
			records.set([first, grid.nu, grid.nv, 0], o + 8);
			for (const cell of grid.cells) cells.push(cell);
			continue;
		}
		row(0, uAxis, 0, 1);
		row(4, vAxis, 0, 1);
		const start = (records.length + lists.length) / 4;
		const { nu, nv, words } = bucketsOf(own, first, start);
		records.set([start, nu, NONE, nv], o + 8);
		for (const word of words) lists.push(word);
		for (const cell of own) cells.push(cell);
	}
	const all = new Uint32Array(records.length + lists.length);
	all.set(records);
	all.set(lists, records.length);
	return {
		records: all,
		under: Uint32Array.from(under),
		outlines: Uint32Array.from(outlines),
		cells,
		bindingOfCell,
	};
}

type Chart = { readonly triangles: Float64Array; readonly box: Box };

/** The cells of each binding, in the order of the mesh; `null` when one belongs to none. */
function* leavesOf(
	leaves: readonly ReceiverCell[],
	bindings: readonly V1PatchChartBinding[],
	charts: readonly Chart[],
): Generator<undefined, ReceiverCell[][] | null, undefined> {
	const keyOf = (path: string, chart: string) => `${path}\n${chart}`;
	const sharing = new Map<string, number[]>();
	bindings.forEach(({ path, chartKey }, b) => {
		const key = keyOf(path, chartKey);
		const held = sharing.get(key);
		if (held) held.push(b);
		else sharing.set(key, [b]);
	});
	const out = bindings.map((): ReceiverCell[] => []);
	for (const [i, cell] of leaves.entries()) {
		if (i % STEP === 0) yield;
		const { uMin, uMax, vMin, vMax } = cell.bounds;
		const inBox = (b: number, u: number, v: number) => {
			const { box } = charts[b]!;
			return u >= box.uMin && u <= box.uMax && v >= box.vMin && v <= box.vMax;
		};
		const near = (sharing.get(keyOf(cell.occurrencePath, cell.chartKey)) ?? []).filter((b) =>
			inBox(b, (uMin + uMax) / 2, (vMin + vMax) / 2),
		);
		let owner = near[0];
		if (near.length > 1) {
			// The middle of its largest triangle is inside it, however it is cut.
			const [p, q, r] = triangulatePolygon(cell.polygon).sort((s, t) => areaOf(t) - areaOf(s))[0]!;
			const middle = [(p[0] + q[0] + r[0]) / 3, (p[1] + q[1] + r[1]) / 3] as const;
			owner = near.find((b) => covers(charts[b]!.triangles, middle)) ?? owner;
		}
		if (owner === undefined) return null;
		out[owner]!.push(cell);
	}
	return out;
}

type Point = readonly [number, number];
const turn = (a: Point, b: Point, c: Point) =>
	(b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const areaOf = ([a, b, c]: readonly [Point, Point, Point]) => Math.abs(turn(a, b, c));

function covers(chart: Float64Array, at: Point): boolean {
	for (let i = 0; i < chart.length; i += 6) {
		const [a, b, c] = [0, 2, 4].map((k): Point => [chart[i + k]!, chart[i + k + 1]!]) as [
			Point,
			Point,
			Point,
		];
		const sides = [turn(a, b, at), turn(b, c, at), turn(c, a, at)];
		if (sides.every((side) => side >= 0) || sides.every((side) => side <= 0)) return true;
	}
	return false;
}

/** Cells may reach this far, in metres, beyond a bucket and still be listed in it. */
const BUCKET_EDGE = 1e-5;

/**
 * Cells of any size and shape, found through a grid of buckets. Four words say where the grid lies
 * (corner, buckets a metre), then each bucket has two: how many triangles it lists and where, or 0
 * and the one cell that fills it. A triangle has its corners and its cell.
 */
function bucketsOf(cells: readonly ReceiverCell[], first: number, start: number) {
	const low = [Infinity, Infinity] as [number, number];
	const high = [-Infinity, -Infinity] as [number, number];
	const size = [0, 0] as [number, number];
	for (const { bounds: b } of cells) {
		low[0] = Math.min(low[0], b.uMin);
		low[1] = Math.min(low[1], b.vMin);
		high[0] = Math.max(high[0], b.uMax);
		high[1] = Math.max(high[1], b.vMax);
		size[0] = Math.max(size[0], b.uMax - b.uMin);
		size[1] = Math.max(size[1], b.vMax - b.vMin);
	}
	const count = (k: 0 | 1, step: number) =>
		Math.max(1, Math.ceil((high[k] - low[k]) / step - 1e-6));
	// As many buckets as cells at most, or as many as the largest cells ask for.
	let [du, dv] = size;
	while (count(0, du / 2) * count(1, dv / 2) <= cells.length) [du, dv] = [du / 2, dv / 2];
	const [nu, nv] = [count(0, du), count(1, dv)];
	const buckets = Array.from({ length: nu * nv }, (): number[] => []);
	const filled = new Int32Array(nu * nv).fill(-1);
	const triangles: number[] = [];
	cells.forEach(({ bounds: b, polygon }, i) => {
		const rectangle =
			polygon.length === 4 &&
			polygon.every(([u, v]) => (u === b.uMin || u === b.uMax) && (v === b.vMin || v === b.vMax));
		const range = (k: 0 | 1, from: number, to: number, step: number, n: number) => [
			Math.max(0, Math.floor((from - BUCKET_EDGE - low[k]) / step)),
			Math.min(n - 1, Math.floor((to + BUCKET_EDGE - low[k]) / step)),
		];
		const own: number[] = [];
		for (const [p, q, r] of triangulatePolygon(polygon)) {
			own.push(triangles.length / 8);
			triangles.push(...bits([p[0], p[1], q[0], q[1], r[0], r[1]]), first + i, 0);
		}
		const [i0, i1] = range(0, b.uMin, b.uMax, du, nu) as [number, number];
		const [j0, j1] = range(1, b.vMin, b.vMax, dv, nv) as [number, number];
		for (let y = j0; y <= j1; y++)
			for (let x = i0; x <= i1; x++) {
				const [u, v] = [low[0] + x * du, low[1] + y * dv];
				const fills =
					rectangle &&
					b.uMin <= u + BUCKET_EDGE / 10 &&
					b.uMax >= u + du - BUCKET_EDGE / 10 &&
					b.vMin <= v + BUCKET_EDGE / 10 &&
					b.vMax >= v + dv - BUCKET_EDGE / 10;
				if (fills) filled[y * nu + x] = first + i;
				buckets[y * nu + x]!.push(...own);
			}
	});
	const table: number[] = [...bits([low[0], low[1], 1 / du, 1 / dv])];
	const listed: number[] = [];
	const listsAt = start + 1 + Math.ceil(buckets.length / 2);
	buckets.forEach((held, k) => {
		if (filled[k]! >= 0) table.push(0, filled[k]!);
		else if (held.length === 0) table.push(0, NONE);
		else {
			table.push(held.length, listsAt + listed.length / 4);
			for (const t of held) for (let w = 0; w < 8; w++) listed.push(triangles[8 * t + w]!);
		}
	});
	while (table.length % 4) table.push(0);
	return { nu, nv, words: [...table, ...listed] };
}

function bits(values: number[]): Uint32Array {
	return new Uint32Array(Float32Array.from(values).buffer);
}

type Box = { uMin: number; uMax: number; vMin: number; vMax: number };
function boundsOf(chart: Float64Array): Box {
	const box = { uMin: Infinity, uMax: -Infinity, vMin: Infinity, vMax: -Infinity };
	for (let i = 0; i < chart.length; i += 2) {
		box.uMin = Math.min(box.uMin, chart[i]!);
		box.uMax = Math.max(box.uMax, chart[i]!);
		box.vMin = Math.min(box.vMin, chart[i + 1]!);
		box.vMax = Math.max(box.vMax, chart[i + 1]!);
	}
	return box;
}
/** The grid that a binding's cells make, with the cells in its order, `u` running first; or `null`. */
function gridOf(own: readonly ReceiverCell[], box: Box) {
	const { bounds } = own[0]!;
	const nu = Math.round((box.uMax - box.uMin) / (bounds.uMax - bounds.uMin));
	const nv = Math.round((box.vMax - box.vMin) / (bounds.vMax - bounds.vMin));
	if (nu * nv !== own.length) return null;
	const [du, dv] = [(box.uMax - box.uMin) / nu, (box.vMax - box.vMin) / nv];
	const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
	const cells = new Array<ReceiverCell>(own.length);
	for (const cell of own) {
		const { bounds: b, polygon } = cell;
		const i = Math.round((b.uMin - box.uMin) / du);
		const j = Math.round((b.vMin - box.vMin) / dv);
		const [u, v] = [box.uMin + i * du, box.vMin + j * dv];
		if (cells[j * nu + i] || polygon.length !== 4) return null;
		if (!near(b.uMin, u) || !near(b.uMax, u + du)) return null;
		if (!near(b.vMin, v) || !near(b.vMax, v + dv)) return null;
		for (const [x, y] of polygon)
			if ((x !== b.uMin && x !== b.uMax) || (y !== b.vMin && y !== b.vMax)) return null;
		cells[j * nu + i] = cell;
	}
	return { nu, nv, du, dv, cells };
}

/** What the solved light on the GPU needs to show itself in a view. */
export type ResidentView = Omit<Parameters<ResidentLight['show']>[0], 'target' | 'gone'> & {
	readonly late: LateSolve;
};

export type PackedCellLight = {
	/** Four per cell: its light, and what `CELL` says. */
	readonly cells: Float32Array;
	/** The spectra of the lit cells. */
	readonly bands: Float32Array;
	/** Light that the GPU has: it writes the two itself, where this leaves room for them. */
	readonly resident?: Omit<ResidentView, 'cellsAt' | 'bandsAt'>;
};

/** The part that a change of light or of gains replaces. */
export function* packCellLightSteps(
	{ cells, bindingOfCell }: PackedPlaces,
	{ runtime }: CausticWorld,
	shadings: ReadonlyMap<string, SurfaceShading>,
): Generator<undefined, PackedCellLight, undefined> {
	const { trace, uStore } = runtime;
	const table = uStore!.table!;
	const out = new Float32Array(cells.length * 4);
	const cellOf = rowLookup(cells.map(({ cellId }) => cellId));
	const cellOfLeaf = Int32Array.from(table.leafIds, cellOf);
	for (const cell of cellOfLeaf) if (cell >= 0) out[4 * cell + 3] = CELL.known;
	yield;
	const late = lateSolveIn(runtime.field);

	const sources = table.sourceIds.length;
	if (late) return yield* residentViewSteps(cells, bindingOfCell, runtime, shadings, late, out);
	const { spectrum, momentKeys, moments, gains } = table;
	const lit = new Set<number>();
	for (const key of momentKeys) lit.add(cellOfLeaf[Math.floor(key / sources)]!);
	lit.delete(-1);
	const bands = new Float32Array(spectrum ? lit.size * U_BAND_STRIDE : 0);
	if (spectrum)
		[...lit].forEach((cell, row) => {
			out[4 * cell + 3] = CELL.bands + row;
		});
	for (let row = 0; row < momentKeys.length; row++) {
		if (row % STEP === 0) yield;
		const cell = cellOfLeaf[Math.floor(momentKeys[row]! / sources)]!;
		const gain = gains[momentKeys[row]! % sources]!;
		if (cell < 0) continue;
		for (let c = 0; c < 3; c++) out[4 * cell + c]! += gain * moments[row * U_MOMENT_STRIDE + c]!;
		if (!spectrum) continue;
		const at = (out[4 * cell + 3]! - CELL.bands) * U_BAND_STRIDE;
		for (let band = 0; band < WAVELENGTH_BANDS; band++)
			for (let c = 0; c < 3; c++)
				bands[at + band * 3 + c]! +=
					(gain / bandProbability(band)) * spectrum.bands[row * U_BAND_STRIDE + band * 3 + c]!;
	}

	// An uncoupled matte surface reads the reconstructed field instead.
	const matte = trace.bindings.map((binding) => {
		const shading = shadings.get(bindingDrawableId(binding) ?? '');
		return shading !== undefined && diffuseResponseFamily(shading) === 'lambert-uncoupled';
	});
	if (matte.some(Boolean)) {
		const { field } = runtime;
		const packed = packedFieldOf(field);
		const rowOf = rowLookup(field.cellIds);
		const daylight = daylightIrradiance(field);
		const reflectance = new Map(trace.reflectance);
		for (const [cell, { cellId }] of cells.entries()) {
			if (cell % STEP === 0) yield;
			const b = bindingOfCell[cell]!;
			if (!matte[b] || !packed.ok) continue;
			const row = rowOf(cellId);
			const rho =
				trace.responseByCell?.[cellId] ?? reflectance.get(trace.bindings[b]!.material)?.rho;
			if (row < 0 || !rho) continue;
			const held = daylight?.(cellId);
			for (let c = 0; c < 3; c++)
				out[4 * cell + c] =
					(rho[c]! * (packed.packed.combined[row * 3 + c]! - (held?.[c] ?? 0))) / Math.PI;
			out[4 * cell + 3] ||= CELL.known;
		}
	}
	return { cells: out, bands };
}

/** Where the light of each cell is, and how its surface shows it: no light is read. */
function* residentViewSteps(
	cells: PackedPlaces['cells'],
	bindingOfCell: PackedPlaces['bindingOfCell'],
	{ trace, uStore, field }: CausticWorld['runtime'],
	shadings: ReadonlyMap<string, SurfaceShading>,
	late: LateSolve,
	/** Each cell of the view, and whether the table knows its leaf. */
	known: Float32Array,
): Generator<undefined, PackedCellLight, undefined> {
	const table = uStore!.table!;
	const rowOf = rowLookup(field.cellIds);
	const reflectance = new Map(trace.reflectance);
	const matteBinding = trace.bindings.map((binding) => {
		const shading = shadings.get(bindingDrawableId(binding) ?? '');
		return shading !== undefined && diffuseResponseFamily(shading) === 'lambert-uncoupled';
	});
	const of = new Uint32Array(4 * cells.length);
	const matte = new Float32Array(4 * cells.length);
	for (const [cell, { cellId }] of cells.entries()) {
		if (cell % STEP === 0) yield;
		const b = bindingOfCell[cell]!;
		const row = rowOf(cellId);
		const rho =
			matteBinding[b] &&
			(trace.responseByCell?.[cellId] ?? reflectance.get(trace.bindings[b]!.material)?.rho);
		let code = known[4 * cell + 3]!;
		if (code && table.spectrum) code = CELL.bands + cell;
		if (rho && row >= 0) {
			for (let c = 0; c < 3; c++) matte[4 * cell + c] = rho[c]! / Math.PI;
			code ||= CELL.known;
		}
		of.set([code && row >= 0 ? row : 0xffffffff, rho ? 1 : 0, code], 4 * cell);
	}
	return {
		cells: known,
		bands: new Float32Array(table.spectrum ? cells.length * U_BAND_STRIDE : 0),
		resident: {
			late,
			cells: of,
			matte,
			bandWorth: Float32Array.from({ length: WAVELENGTH_BANDS }, (_, b) => 1 / bandProbability(b)),
			gains: Object.fromEntries(table.sourceIds.map((id, s) => [id, table.gains[s]!])),
		},
	};
}

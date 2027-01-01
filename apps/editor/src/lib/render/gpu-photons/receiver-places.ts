/**
 * G4 · GPU receiver place table for resident photon accumulation.
 *
 * Maps `(entry, front, position)` directly to a canonical sorted `leafIdx` (`0..leafCount-1`)
 * on the GPU using the exact same coplanar chart frames, outlines, and O(1) grids / bucket
 * indices as `gpu-view/receiver-pack.ts`, without requiring a D1 `ClosureState`.
 */
import { triangulatePolygon } from '../g4/chart-geometry';
import { bulgeOf, FLAT_WITHIN_M } from '../g4/curved-charts';
import { chartTriangles } from '../g4/q-receiver';
import { leafPatchKeyOf, type ReceiverCell, type ReceiverMesh } from '../g4/receiver-coverage';
import type { V1PatchChartBinding } from '../g4/receiver-v1-geometry';
import { NONE, type PackedScene } from '../gpu-view/scene-pack';
import { Rows } from './photon-pack';

/** Vec4 rows per chart header in the packed places table. */
export const CHART_ROWS = 5;
/** Vec4 rows per cell-grid/bucket header (`cellOf`). */
export const PLACE_ROWS = 3;
/** Sentinel `matRow` marking a non-separable U-receiver leaf that must fall back to CPU replay. */
export const NON_SEPARABLE_U = 0xfffffffd;
/** Leaves processed between cooperative yields. */
const STEP = 4096;
const BUCKET_EDGE = 1e-5;

export type PackedReceiverPlaces = {
	/** Flat `vec4u`-aligned GPU buffer holding entry index, chart descriptors, outlines, grids/buckets, and `leafMap`. */
	readonly table: Uint32Array;
	/** Row offset of `entryIndex` (2 u32 words per `(entry, side)` slot: `[firstChartRow, chartCount]`). */
	readonly entryIndexRow: number;
	/** Row offset of `leafMap` (`leafMap[cellSlot] = sortedLeafIdx`). */
	readonly leafMapRow: number;
	/** Row offset of `leafMeta` (2 vec4 rows per sorted leaf: `[nx, ny, nz, area]`, `[matRow, charted, domainIdx, 0]`). */
	readonly leafMetaRow: number;
	/** Canonical sorted leaf IDs (`0..leafCount-1`). */
	readonly leafIds: readonly string[];
	/** Canonical sorted domain keys (`0..domainCount-1`). */
	readonly domainKeys: readonly string[];
	/** Domain index per sorted leaf (`0..domainCount-1`). */
	readonly leafDomainIndex: Uint32Array;
	/** True when every leaf has a valid separable U material or is Lambert/unindexed cleanly. */
	readonly leafCount: number;
};

/** Charts that are laid out between two pauses. */
const BINDING_STEP = 64;

type Point = readonly [number, number];
type Box = { uMin: number; uMax: number; vMin: number; vMax: number };

const turn = (a: Point, b: Point, c: Point) =>
	(b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const areaOf = ([a, b, c]: readonly [Point, Point, Point]) => Math.abs(turn(a, b, c));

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

function covers(chart: Float64Array, at: Point): boolean {
	for (let i = 0; i < chart.length; i += 6) {
		const a: Point = [chart[i]!, chart[i + 1]!];
		const b: Point = [chart[i + 2]!, chart[i + 3]!];
		const c: Point = [chart[i + 4]!, chart[i + 5]!];
		const s0 = turn(a, b, at);
		const s1 = turn(b, c, at);
		const s2 = turn(c, a, at);
		if ((s0 >= 0 && s1 >= 0 && s2 >= 0) || (s0 <= 0 && s1 <= 0 && s2 <= 0)) return true;
	}
	return false;
}

function bits(values: readonly number[]): Uint32Array {
	return new Uint32Array(Float32Array.from(values).buffer);
}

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

function bucketsOf(
	cells: readonly ReceiverCell[],
	sortedIndexOf: ReadonlyMap<string, number>,
	startRow: number,
) {
	const low: [number, number] = [Infinity, Infinity];
	const high: [number, number] = [-Infinity, -Infinity];
	const size: [number, number] = [0, 0];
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
	let [du, dv] = size;
	while (count(0, du / 2) * count(1, dv / 2) <= cells.length) [du, dv] = [du / 2, dv / 2];
	const [nu, nv] = [count(0, du), count(1, dv)];
	const buckets = Array.from({ length: nu * nv }, (): number[] => []);
	const filled = new Int32Array(nu * nv).fill(-1);
	const triangles: number[] = [];
	for (const { bounds: b, polygon, cellId } of cells) {
		const leafIdx = sortedIndexOf.get(cellId)!;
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
			triangles.push(...bits([p[0], p[1], q[0], q[1], r[0], r[1]]), leafIdx, 0);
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
				if (fills) filled[y * nu + x] = leafIdx;
				buckets[y * nu + x]!.push(...own);
			}
	}
	const table: number[] = [...bits([low[0], low[1], 1 / du, 1 / dv])];
	const listed: number[] = [];
	const listsAt = startRow + 1 + Math.ceil(buckets.length / 2);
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

/**
 * Pack all V1 receiver charts and leaves into one flat GPU lookup buffer keyed by `(entry, side)`.
 * Returns `null` if any leaf cannot be assigned to a binding.
 */
export function* packReceiverPlacesSteps(input: {
	readonly scene: PackedScene;
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly leafPatchKeys: Readonly<Record<string, string>>;
	/** Row of each material's response, by the id that bindings name it with, as the U collector does. */
	readonly uMatRowByMaterial?: ReadonlyMap<string, number>;
	/** Row offset where this table will be appended inside the shared `launch` buffer (default 0). */
	readonly baseRow?: number;
}): Generator<void, PackedReceiverPlaces | null, void> {
	const { scene, mesh, bindings, leafPatchKeys, uMatRowByMaterial, baseRow = 0 } = input;
	const leaves = mesh.cells
		.filter((c) => c.isLeaf)
		.sort((a, b) => (a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0));
	yield;
	const leafIds = leaves.map((c) => c.cellId);
	const sortedIndexOf = new Map(leafIds.map((id, i) => [id, i]));

	const domainKeys = [...new Set(leaves.map((c) => c.domainKey))].sort();
	const domainIndexOf = new Map(domainKeys.map((k, i) => [k, i]));
	const leafDomainIndex = new Uint32Array(leaves.length);
	for (let i = 0; i < leaves.length; i++) {
		leafDomainIndex[i] = domainIndexOf.get(leaves[i]!.domainKey)!;
	}

	// Group leaves by binding using `leafPatchKeyOf` (O(1) exact binding lookup) with fallback.
	const bindingIndexByPatch = new Map<string, number>();
	for (let b = 0; b < bindings.length; b++) bindingIndexByPatch.set(bindings[b]!.patchKey, b);

	yield;
	const charts: { triangles: Float64Array; box: Box }[] = [];
	for (const [b, binding] of bindings.entries()) {
		if (b % BINDING_STEP === BINDING_STEP - 1) yield;
		const triangles = chartTriangles(binding);
		charts.push({ triangles, box: boundsOf(triangles) });
	}
	const byKey = new Map<string, number[]>();
	bindings.forEach(({ path, chartKey }, b) => {
		const k = `${path}\n${chartKey}`;
		const arr = byKey.get(k);
		if (arr) arr.push(b);
		else byKey.set(k, [b]);
	});

	const ownByBinding = bindings.map((): ReceiverCell[] => []);
	const leafBinding = new Int32Array(leaves.length).fill(-1);
	for (let i = 0; i < leaves.length; i++) {
		if (i % STEP === STEP - 1) yield;
		const cell = leaves[i]!;
		const pk = leafPatchKeyOf(leafPatchKeys, cell);
		let owner = pk !== undefined ? bindingIndexByPatch.get(pk) : undefined;
		if (owner === undefined) {
			const { uMin, uMax, vMin, vMax } = cell.bounds;
			const cu = 0.5 * (uMin + uMax);
			const cv = 0.5 * (vMin + vMax);
			const near = (byKey.get(`${cell.occurrencePath}\n${cell.chartKey}`) ?? []).filter((b) => {
				const { box } = charts[b]!;
				return cu >= box.uMin && cu <= box.uMax && cv >= box.vMin && cv <= box.vMax;
			});
			owner = near[0];
			if (near.length > 1) {
				const [p, q, r] = triangulatePolygon(cell.polygon).sort(
					(s, t) => areaOf(t) - areaOf(s),
				)[0]!;
				const mid: Point = [(p[0] + q[0] + r[0]) / 3, (p[1] + q[1] + r[1]) / 3];
				owner = near.find((b) => covers(charts[b]!.triangles, mid)) ?? owner;
			}
		}
		if (owner === undefined) return null;
		ownByBinding[owner]!.push(cell);
		leafBinding[i] = owner;
	}

	// Group active bindings by `(entryIdx, side)` slot (`2 * entryIdx + side`).
	const entryByKey = new Map<string, number>();
	for (let idx = 0; idx < scene.entries.length; idx++) {
		const e = scene.entries[idx]!;
		entryByKey.set(`${e.path}\0${e.range}`, idx);
	}
	const slotCount = scene.entries.length * 2;
	const bindingsInSlot = Array.from({ length: slotCount }, (): number[] => []);
	for (let b = 0; b < bindings.length; b++) {
		if (ownByBinding[b]!.length === 0) continue;
		const binding = bindings[b]!;
		const entryIdx = entryByKey.get(`${binding.path}\0${binding.range}`);
		if (entryIdx === undefined) return null;
		const slot = 2 * entryIdx + binding.side;
		bindingsInSlot[slot]!.push(b);
	}
	// Sort charts inside each `(entry, side)` slot so `underDielectric` comes FIRST!
	for (const list of bindingsInSlot) {
		list.sort(
			(a, b) => (bindings[b]!.underDielectric ? 1 : 0) - (bindings[a]!.underDielectric ? 1 : 0),
		);
	}

	const rows = new Rows();
	// 1. Entry index table: 2 u32 words per `(entry, side)` slot -> 2 slots per vec4 row!
	const entryIndexRow = rows.add(Math.ceil(slotCount / 2));
	const gridLeafMap: number[] = [];

	for (let slot = 0; slot < slotCount; slot++) {
		const list = bindingsInSlot[slot]!;
		if (list.length === 0) continue;
		const firstChartRow = rows.add(list.length * CHART_ROWS);
		const idxRow = entryIndexRow + (slot >> 1);
		const idxOff = (slot & 1) * 2;
		rows.words(idxRow, [baseRow + firstChartRow, list.length], idxOff);

		for (let ci = 0; ci < list.length; ci++) {
			const b = list[ci]!;
			const binding = bindings[b]!;
			const own = ownByBinding[b]!;
			const { box, triangles } = charts[b]!;
			const { origin, uAxis, vAxis, normal } = binding.frame;

			// Outline triangles: 2 vec4 rows per triangle `[ax, ay, bx, by]`, `[cx, cy, bulge, 0]`,
			// then the three world corners of each when the chart is curved, which is when it bulges.
			const triCount = triangles.length / 6;
			const bulge = bulgeOf(binding.frame, binding.triangles);
			const curved = bulge > FLAT_WITHIN_M;
			const outlineTriRow = rows.add(triCount * (curved ? 5 : 2));
			for (let corner = 0; curved && corner < 3 * triCount; corner++)
				rows.floats(outlineTriRow + 2 * triCount + corner, [
					...binding.triangles.slice(3 * corner, 3 * corner + 3),
					0,
				]);
			for (let t = 0; t < triCount; t++) {
				const off = t * 6;
				rows.floats(outlineTriRow + 2 * t, [
					triangles[off]!,
					triangles[off + 1]!,
					triangles[off + 2]!,
					triangles[off + 3]!,
				]);
				rows.floats(outlineTriRow + 2 * t + 1, [
					triangles[off + 4]!,
					triangles[off + 5]!,
					curved ? bulge : 0,
					0,
				]);
			}

			// Cell lookup record (`PLACE_ROWS = 3`)
			const placeRow = rows.add(PLACE_ROWS);
			yield;
			const grid = gridOf(own, box);
			const writeAxis = (
				rowOffset: number,
				axis: readonly number[],
				least: number,
				step: number,
			) => {
				let shift = -least;
				for (let k = 0; k < 3; k++) shift -= origin[k]! * axis[k]!;
				rows.floats(placeRow + rowOffset, [
					axis[0]! / step,
					axis[1]! / step,
					axis[2]! / step,
					shift / step,
				]);
			};
			if (grid) {
				const firstMapIdx = gridLeafMap.length;
				for (const cell of grid.cells) gridLeafMap.push(sortedIndexOf.get(cell.cellId)!);
				writeAxis(0, uAxis, box.uMin, grid.du);
				writeAxis(1, vAxis, box.vMin, grid.dv);
				rows.words(placeRow + 2, [firstMapIdx, grid.nu, grid.nv, 0]);
			} else {
				writeAxis(0, uAxis, 0, 1);
				writeAxis(1, vAxis, 0, 1);
				const tempStart = rows.add(0);
				const { nu, nv, words } = bucketsOf(own, sortedIndexOf, baseRow + tempStart);
				const bucketRow = rows.add(words.length / 4);
				rows.words(bucketRow, words);
				rows.words(placeRow + 2, [baseRow + bucketRow, nu, NONE, nv]);
			}

			// Chart descriptor (`CHART_ROWS = 5`)
			const cRow = firstChartRow + ci * CHART_ROWS;
			const dotO = (a: readonly number[]) =>
				-(a[0]! * origin[0]! + a[1]! * origin[1]! + a[2]! * origin[2]!);
			rows.floats(cRow, [...uAxis, dotO(uAxis)]);
			rows.floats(cRow + 1, [...vAxis, dotO(vAxis)]);
			rows.floats(cRow + 2, [...normal, dotO(normal)]);
			rows.floats(cRow + 3, [box.uMin, box.vMin, box.uMax, box.vMax]);
			rows.words(cRow + 4, [
				baseRow + outlineTriRow,
				triCount,
				baseRow + placeRow,
				binding.underDielectric ? 1 : 0,
			]);
		}
	}

	// 2. Grid leafMap (`gridLeafMap` packed 4 u32 per vec4 row)
	const leafMapRow = rows.add(Math.max(1, Math.ceil(gridLeafMap.length / 4)));
	if (gridLeafMap.length > 0) rows.words(leafMapRow, gridLeafMap);

	// 3. Per-leaf metadata (2 vec4 rows per sorted leaf)
	const leafMetaRow = rows.add(Math.max(1, leaves.length * 2));
	for (let i = 0; i < leaves.length; i++) {
		if (i % STEP === STEP - 1) yield;
		const leaf = leaves[i]!;
		const binding = bindings[leafBinding[i]!]!;
		const n = binding.frame.normal;
		const matRow = uMatRowByMaterial?.get(binding.material) ?? NONE;
		rows.floats(leafMetaRow + 2 * i, [n[0]!, n[1]!, n[2]!, leaf.coveredAreaM2]);
		rows.words(leafMetaRow + 2 * i + 1, [
			matRow,
			leaf.chart.kind === 's1-chart' ? 1 : 0,
			leafDomainIndex[i]!,
			0,
		]);
	}

	const packedFloats = rows.pack();
	return {
		table: new Uint32Array(packedFloats.buffer, packedFloats.byteOffset, packedFloats.length),
		entryIndexRow: baseRow + entryIndexRow,
		leafMapRow: baseRow + leafMapRow,
		leafMetaRow: baseRow + leafMetaRow,
		leafIds,
		domainKeys,
		leafDomainIndex,
		leafCount: leaves.length,
	};
}

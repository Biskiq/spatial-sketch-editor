/**
 * WS6 · a small gather of its own for the plan: how much light receivers gather on each chart.
 *
 * Photons leave gathered sheets to the receivers, so the photon pilots do not see that light, and a
 * goal is a share of all light. A few cells of every chart take one sample each, from streams that
 * nothing drawn uses. What this says only chooses numbers of roots and samples.
 */
import { openGatherBlocks, packGatherCellsSteps, type GatherSetup } from './gather-block';
import type { GatheredSource, GatherSheets, ReceiverGatherContext } from './receiver-gather';
import type { ReceiverMesh } from './receiver-coverage';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import type { SurfaceShading } from '../optics/types';

/** Most cells of a chart that are asked. */
export const WS6_GATHER_PILOT_CELLS = 8;
/** A visit that no production request comes to. */
const PILOT_VISIT = 99;

export type Ws6GatherPilot = {
	readonly sourceIds: readonly string[];
	/** Of each chart the light on its area, `[source * 3 + channel]`, as its asked cells saw it. */
	readonly density: ReadonlyMap<string, Float64Array>;
};

export function* ws6GatherPilotSteps(input: {
	readonly ctx: ReceiverGatherContext;
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly leafPatchKeys: Readonly<Record<string, string>>;
	readonly sheets: GatherSheets;
	readonly sources: readonly GatheredSource[];
	readonly seed: number;
	readonly shadingByMaterialId: ReadonlyMap<string, SurfaceShading>;
}): Generator<void, Ws6GatherPilot, void> {
	const { scene, ...air } = input.ctx;
	const charts = new Map<string, ReceiverMesh['cells'][number][]>();
	for (const cell of input.mesh.cells) {
		if (!cell.isLeaf) continue;
		let own = charts.get(cell.chartKey);
		if (!own) charts.set(cell.chartKey, (own = []));
		own.push(cell);
	}
	yield;
	const chartKeys = [...charts.keys()].sort();
	const asked: ReceiverMesh['cells'][number][] = [];
	const chartOf: number[] = [];
	for (const [c, chartKey] of chartKeys.entries()) {
		const own = charts.get(chartKey)!.sort((a, b) => (a.cellId < b.cellId ? -1 : 1));
		const count = Math.min(WS6_GATHER_PILOT_CELLS, own.length);
		for (let k = 0; k < count; k++) {
			asked.push(own[Math.floor(((k + 0.5) * own.length) / count)]!);
			chartOf.push(c);
		}
	}
	const cells = yield* packGatherCellsSteps(input.mesh, asked, input.bindings, input.leafPatchKeys);
	const setup: GatherSetup = {
		cells,
		sources: input.sources,
		sheetCount: input.sheets.byPath.size,
		air,
		seed: input.seed,
		receivers: input.shadingByMaterialId,
		surfaces: new Map(),
	};
	const blocks = openGatherBlocks(scene, input.sheets, setup);
	const sums = chartKeys.map(() => new Float64Array(3 * input.sources.length));
	const taken = new Uint32Array(chartKeys.length);
	for (const chart of chartOf) taken[chart]! += 1;
	for (const source of input.sources.keys()) {
		if (!asked.length) break;
		const block = yield* blocks.steps({
			source,
			from: 0,
			to: asked.length,
			samples: 1,
			batches: 1,
			batch: null,
			visit: PILOT_VISIT,
		});
		for (const [i, chart] of chartOf.entries())
			for (let c = 0; c < 3; c++) sums[chart]![3 * source + c]! += block.sums[3 * i + c]!;
	}
	for (const [chart, own] of sums.entries())
		for (let i = 0; i < own.length; i++) own[i]! /= taken[chart]!;
	return {
		sourceIds: input.sources.map(({ sourceId }) => sourceId),
		density: new Map(chartKeys.map((key, c) => [key, sums[c]!] as const)),
	};
}

/** Share of a chart's sky light that a cell is held to, over the root of a patch and of the chart. */
const PATCH_SHARE = 0.01;
const CHART_SHARE = 0.03;
/** Of the chart's light a half: the floor is meant to be strict where the pilot saw much. */
const PILOT_TRUST = 0.5;
const PATCH_AREA_M2 = 0.25;

/**
 * What an adaptive gather holds each cell to, four numbers to a cell in the order of `leaves`: the
 * error of its light under a sky that the whole of its chart allows, by channel, and the relative
 * error that any light allows. Nothing here looks beyond the chart of the cell.
 */
export function ws6GatherGoals(
	leaves: readonly { readonly chartKey?: string; readonly coveredAreaM2: number }[],
	sky: Ws6GatherPilot,
): Float32Array {
	const areaOf = new Map<string, number>();
	for (const leaf of leaves)
		areaOf.set(leaf.chartKey!, (areaOf.get(leaf.chartKey!) ?? 0) + leaf.coveredAreaM2);
	const goals = new Float32Array(4 * leaves.length);
	for (const [i, leaf] of leaves.entries()) {
		const area = areaOf.get(leaf.chartKey!)!;
		const own = sky.density.get(leaf.chartKey!);
		for (let c = 0; c < 3; c++) {
			let density = 0;
			for (let at = c; own && at < own.length; at += 3) density += Math.abs(own[at]!);
			const flux = PILOT_TRUST * density * area;
			goals[4 * i + c] = Math.min(
				(PATCH_SHARE * flux) / Math.sqrt(Math.min(area, PATCH_AREA_M2)),
				(CHART_SHARE * flux) / Math.sqrt(area),
			);
		}
		goals[4 * i + 3] = CHART_SHARE * Math.sqrt(leaf.coveredAreaM2);
	}
	return goals;
}

/**
 * WS6 · a small gather of its own for the plan: how much light receivers gather on each chart.
 *
 * Photons leave gathered sheets to the receivers, so the photon pilots do not see that light, and a
 * goal is a share of all light. A few cells of every chart take one sample in each of some batches,
 * from streams that nothing drawn uses. What this says only chooses numbers of roots and samples.
 */
import {
	openGatherBlocks,
	packGatherCellsSteps,
	type GatherBlock,
	type GatherRequest,
	type GatherSetup,
} from './gather-block';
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
	/**
	 * The variance of one sample of that light on a cell, laid out as the density: of the light
	 * that comes straight, and of the light that reflected once. Zero from a pilot of one batch.
	 */
	readonly direct: ReadonlyMap<string, Float64Array>;
	readonly reflected: ReadonlyMap<string, Float64Array>;
};

export type Ws6GatherPilotInput = {
	readonly ctx: ReceiverGatherContext;
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly leafPatchKeys: Readonly<Record<string, string>>;
	readonly sheets: GatherSheets;
	readonly sources: readonly GatheredSource[];
	readonly seed: number;
	readonly shadingByMaterialId: ReadonlyMap<string, SurfaceShading>;
	/** Batches to measure the spread from; 1 asks for the light alone. */
	readonly batches?: number;
	/** The sources whose light off broad surfaces is asked too, and the surfaces it leaves. */
	readonly reflected?: {
		readonly sourceIds: ReadonlySet<string>;
		readonly surfaces: GatherSetup['surfaces'];
	};
};

/** A pilot before it is gathered: what to ask, and what to do with the answers. */
export type Ws6GatherPilotWork = {
	readonly setup: GatherSetup;
	readonly requests: readonly GatherRequest[];
	take(request: GatherRequest, block: Pick<GatherBlock, 'sums'>): void;
	finish(): Ws6GatherPilot;
};

export function* ws6GatherPilotWorkSteps(
	input: Ws6GatherPilotInput,
): Generator<void, Ws6GatherPilotWork, void> {
	const { scene, ...air } = input.ctx;
	const batches = Math.max(1, Math.floor(input.batches ?? 1));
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
		surfaces: input.reflected?.surfaces ?? new Map(),
	};
	const requests: GatherRequest[] = [];
	const whole = { from: 0, to: asked.length, samples: 1, visit: PILOT_VISIT };
	for (const [source, { sourceId }] of input.sources.entries()) {
		if (!asked.length) break;
		requests.push({ ...whole, source, batches, batch: null });
		if (input.reflected?.sourceIds.has(sourceId))
			for (let batch = 0; batch < batches; batch++)
				requests.push({ ...whole, source, batches, batch });
	}
	/** Of each path, source, asked cell, channel: the sum over batches and the sum of squares. */
	const size = 3 * input.sources.length * asked.length;
	const [sum, square] = [new Float64Array(2 * size), new Float64Array(2 * size)];
	return {
		setup,
		requests,
		take({ source, batch }, block) {
			const first = batch ?? 0;
			const count = batch === null ? batches : 1;
			for (let b = first; b < first + count; b++)
				for (let i = 0; i < asked.length; i++)
					for (let c = 0; c < 3; c++) {
						const value = block.sums[3 * ((b - first) * asked.length + i) + c]!;
						const at = (batch === null ? 0 : size) + 3 * (source * asked.length + i) + c;
						sum[at]! += value;
						square[at]! += value * value;
					}
		},
		finish() {
			const each = () => chartKeys.map(() => new Float64Array(3 * input.sources.length));
			const [density, direct, reflected] = [each(), each(), each()];
			const taken = new Uint32Array(chartKeys.length);
			for (const chart of chartOf) taken[chart]! += 1;
			for (const [path, spread] of [direct, reflected].entries())
				for (let source = 0; source < input.sources.length; source++)
					for (const [i, chart] of chartOf.entries())
						for (let c = 0; c < 3; c++) {
							const at = path * size + 3 * (source * asked.length + i) + c;
							const mean = sum[at]! / batches;
							const to = 3 * source + c;
							density[chart]![to]! += mean / taken[chart]!;
							if (batches > 1)
								spread[chart]![to]! +=
									Math.max(0, square[at]! - batches * mean * mean) / (batches - 1) / taken[chart]!;
						}
			const byChart = (own: Float64Array[]) =>
				new Map(chartKeys.map((key, c) => [key, own[c]!] as const));
			return {
				sourceIds: input.sources.map(({ sourceId }) => sourceId),
				density: byChart(density),
				direct: byChart(direct),
				reflected: byChart(reflected),
			};
		},
	};
}

/** A pilot gathered on this thread. */
export function* ws6GatherPilotSteps(
	input: Ws6GatherPilotInput,
): Generator<void, Ws6GatherPilot, void> {
	const work = yield* ws6GatherPilotWorkSteps(input);
	const blocks = openGatherBlocks(input.ctx.scene, input.sheets, work.setup);
	for (const request of work.requests) work.take(request, yield* blocks.steps(request));
	return work.finish();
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

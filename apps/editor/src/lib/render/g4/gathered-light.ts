/**
 * G4 Stage 6b WS8 · the light that receivers gather, held for one production session.
 *
 * Every cell takes the same number of samples of each source, in batches that are independent
 * of one another. More batches or longer ones refine the same mean. The sample count is fixed
 * before any light is seen, so nothing here can stop on a lucky value.
 */
import { tangentFrame } from '../emitters/sampling';
import type { GatheredDeposit } from './production-u-store';
import type { SurfaceShading } from '../optics/types';
import { toLocal } from '../transport/context';
import { matteRadiance, matteResponseOf } from './matte-response';
import { leafPatchKeyOf, type ReceiverMesh } from './receiver-coverage';
import {
	gatherCell,
	gatherStream,
	newGatherWork,
	prepareGatherCell,
	type GatherSheets,
	type GatherWork,
	type DistantSource,
	type GatheredSource,
	type ReceiverGatherContext,
} from './receiver-gather';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import { projectSpectralBundle } from './wavelength-lanes';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from './spectral-contract';

/** Independent batches a variance can be measured from. */
export const GATHER_BATCHES = 8;
/** Samples between two pauses, about 3 ms. */
const SAMPLE_STEP = 32;

export type GatheredField = {
	readonly source: GatheredSource;
	/** Samples every cell has taken. */
	readonly samplesPerCell: number;
	/** Mean basis irradiance, three values per cell. */
	readonly density: Float64Array;
	/**
	 * Mean radiance that light has cells show along their normal, three values per cell. Only for
	 * a source that eye paths sample themselves.
	 */
	readonly shown: Float64Array | null;
	/** Light on all receivers together, and the covariance of that estimate. */
	readonly flux: readonly [number, number, number];
	readonly covariance: number[][] | null;
};

export type GatheredLight = {
	readonly cellIds: readonly string[];
	readonly sourceIds: readonly string[];
	readonly bytes: number;
	readonly work: GatherWork;
	/** Take `samples` more on every cell, in each of the first `batches` batches. */
	gatherSteps(
		sourceId: string,
		batches: number,
		samples: number,
	): Generator<undefined, void, undefined>;
	read(sourceId: string): GatheredField | null;
};

/** Bytes held for `sources` gathered sources on `cells` cells. */
export const gatheredLightBytes = (cells: number, sources: number): number =>
	sources * (cells * 6 + GATHER_BATCHES * 3) * 8;

/**
 * Whether eye paths sample this source at the points they see. A sun patch has an edge much
 * sharper than a cell, and one sample of the sun is cheap and steady. The sky has neither: its
 * light changes slowly, and one direction says little about it.
 */
export const isSampledWhereSeen = (source: GatheredSource): source is DistantSource =>
	source.kind === 'distant';

export function createGatheredLight(input: {
	readonly ctx: ReceiverGatherContext;
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly leafPatchKeys: Readonly<Record<string, string>>;
	readonly sheets: GatherSheets;
	readonly sources: readonly GatheredSource[];
	/** Names the random streams of this run; runs with different seeds are independent. */
	readonly seed: number;
	readonly shadingByMaterialId: ReadonlyMap<string, SurfaceShading>;
	/** Told every sample of light that stays with the cells. */
	readonly onSample?: (deposit: GatheredDeposit) => void;
}): GatheredLight {
	const bindingByPatch = new Map(input.bindings.map((binding) => [binding.patchKey, binding]));
	const leaves = input.mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => (a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0));
	const cellIds = Object.freeze(leaves.map((leaf) => leaf.cellId));
	const held = new Map(
		input.sources.map((source, index) => [
			source.sourceId,
			{
				source,
				index,
				sums: new Float64Array(leaves.length * 3),
				shown: isSampledWhereSeen(source) ? new Float64Array(leaves.length * 3) : null,
				/** Light on all cells, summed over the samples of each batch. */
				batchFlux: new Float64Array(GATHER_BATCHES * 3),
				batchSamples: new Uint32Array(GATHER_BATCHES),
				visits: 0,
			},
		]),
	);
	const work = newGatherWork();
	return {
		cellIds,
		sourceIds: Object.freeze([...held.keys()]),
		bytes: gatheredLightBytes(leaves.length, held.size),
		work,
		*gatherSteps(sourceId, batches, samples) {
			const entry = held.get(sourceId)!;
			const { source, sums, shown, batchFlux, batchSamples } = entry;
			const visit = entry.visits++;
			let sinceYield = SAMPLE_STEP;
			for (let i = 0; i < leaves.length; i++) {
				const leaf = leaves[i]!;
				const binding = bindingByPatch.get(leafPatchKeyOf(input.leafPatchKeys, leaf) ?? '');
				if (!binding) continue;
				const cell = prepareGatherCell(leaf, binding);
				const shading = input.shadingByMaterialId.get(binding.material);
				const response = shown && shading ? matteResponseOf(shading) : null;
				const [t, u] = tangentFrame(cell.normal);
				for (let b = 0; b < batches; b++) {
					if (sinceYield >= SAMPLE_STEP) {
						sinceYield = 0;
						yield undefined;
					}
					const queries = work.queries;
					const random = gatherStream(input.seed, i, entry.index * GATHER_BATCHES + b, visit);
					gatherCell(
						input.ctx,
						input.sheets,
						source,
						cell,
						samples,
						random,
						work,
						(light, incomingDirection) => {
							const payload = light.payload(DEFAULT_SPECTRAL_BASIS.basisId, SPECTRAL_MEASURE_TAG);
							const basis = projectSpectralBundle(payload);
							for (let c = 0; c < 3; c++) {
								sums[i * 3 + c]! += basis[c]!;
								batchFlux[b * 3 + c]! += basis[c]! * leaf.coveredAreaM2;
							}
							if (!shown)
								input.onSample?.({
									leafId: leaf.cellId,
									sourceId,
									payload,
									incomingDirection,
									shadingNormal: cell.normal,
								});
							if (!shown || !response) return;
							const wi = toLocal(incomingDirection, t, u, cell.normal);
							const radiance = matteRadiance(response, payload, wi, [0, 0, 1]);
							for (let c = 0; c < 3; c++) shown[i * 3 + c]! += radiance[c]!;
						},
					);
					// A sample takes two ray queries at most, but a point behind a sheet draws the sun many times.
					sinceYield += Math.max(samples, (work.queries - queries) / 2);
				}
			}
			for (let b = 0; b < batches; b++) batchSamples[b]! += samples;
		},
		read(sourceId) {
			const entry = held.get(sourceId);
			if (!entry) return null;
			const { sums, shown, batchFlux, batchSamples } = entry;
			const samplesPerCell = batchSamples.reduce((sum, n) => sum + n, 0);
			if (samplesPerCell === 0) return null;
			const batches = batchSamples.filter((n) => n > 0).length;
			const mean = (b: number, c: number) => batchFlux[b * 3 + c]! / batchSamples[b]!;
			const flux: [number, number, number] = [0, 0, 0];
			for (let c = 0; c < 3; c++)
				for (let b = 0; b < batches; b++) flux[c]! += mean(b, c) / batches;
			const covariance =
				batches < 2
					? null
					: [0, 1, 2].map((c) =>
							[0, 1, 2].map((d) => {
								let sum = 0;
								for (let b = 0; b < batches; b++)
									sum += (mean(b, c) - flux[c]!) * (mean(b, d) - flux[d]!);
								return sum / (batches * (batches - 1));
							}),
						);
			return {
				source: entry.source,
				samplesPerCell,
				density: sums.map((v) => v / samplesPerCell),
				shown: shown?.map((v) => v / samplesPerCell) ?? null,
				flux,
				covariance,
			};
		},
	};
}

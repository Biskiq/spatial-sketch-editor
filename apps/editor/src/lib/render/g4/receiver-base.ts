/**
 * The receiver mesh that a caustic solve starts from: the finest cells that its limit allows.
 */
import type { SliceClock } from '../optics/cooperative';
import type { OpticalScene } from '../optics/scene';
import { encodeCanonicalTuple } from './contract';
import { cellSizeByArea, chooseBaseCells, type BaseCells, type CasterBox } from './receiver-areas';
import { baseLeafLimit } from './receiver-geometry-cache';
import {
	buildV1ReceiverGeometryCooperative,
	countReceiverCells,
	createV1GeometryPreparation,
	type V1ReceiverGeometryResult,
} from './receiver-v1-geometry';

type Built = Extract<V1ReceiverGeometryResult, { ok: true }>;

export type BaseReceivers =
	| { readonly ok: true; readonly built: Built; readonly cells: BaseCells }
	| { readonly ok: false; readonly reason: string };

export type BaseReceiverInput = {
	readonly scene: OpticalScene;
	readonly generation: string;
	readonly coverageRevision: string;
	readonly contactRevision: string;
	readonly patchSizeM: number;
	readonly budget: {
		readonly cellSizeM: number;
		readonly maxLeaves: number;
		readonly coarsenAbove?: number;
		readonly cellsByArea?: boolean;
	};
	/** The cells of a plan that was made on such a mesh. */
	readonly planned?: BaseCells;
	readonly casters: readonly CasterBox[];
	readonly pause: () => Promise<unknown>;
	readonly stopped: () => boolean;
};

export async function buildBaseReceivers(
	input: BaseReceiverInput,
	clock: SliceClock,
): Promise<BaseReceivers> {
	const { scene, patchSizeM, budget, stopped } = input;
	const preparation = createV1GeometryPreparation(scene, patchSizeM);
	const sizes: number[] = [];
	for (
		let size = input.planned?.sizeM ?? budget.cellSizeM;
		size <= patchSizeM * (1 + 1e-9);
		size *= 2
	)
		sizes.push(size);
	const attempt = (cells: BaseCells, most: number) =>
		buildV1ReceiverGeometryCooperative(
			{
				scene,
				partitionGeneration: `${input.generation}:${cells.sizeM}${
					cells.coarser.length > 0 ? `:${encodeCanonicalTuple(cells.coarser.flat())}` : ''
				}`,
				coverageRevision: input.coverageRevision,
				contactRevision: input.contactRevision,
				patchSizeM,
				cellSizeM: cells.sizeM,
				wholeOutward: true,
				...(cells.coarser.length > 0 ? { cellSizeAt: cellSizeByArea(cells) } : {}),
				maxLeaves: baseLeafLimit(Math.min(most, budget.maxLeaves)),
				preparation,
			},
			clock,
			stopped,
		);
	const done = (built: V1ReceiverGeometryResult, cells: BaseCells): BaseReceivers | null => {
		if (built.ok) return { ok: true, built, cells };
		return built.reason === 'receiver-leaf-budget-exceeded'
			? null
			: { ok: false, reason: built.reason };
	};

	if (input.planned || (budget.cellsByArea && budget.coarsenAbove === undefined)) {
		const finest = input.planned ?? { sizeM: budget.cellSizeM, coarser: [] };
		const first = done(await attempt(finest, budget.maxLeaves), finest);
		if (first) return first;
		await input.pause();
		const counts = await countReceiverCells(preparation, sizes, clock, stopped);
		if (!counts) return { ok: false, reason: 'cancelled' };
		const cells = chooseBaseCells(sizes, counts, input.casters, baseLeafLimit(budget.maxLeaves));
		return (
			(cells && done(await attempt(cells, budget.maxLeaves), cells)) ?? {
				ok: false,
				reason: 'receiver-leaf-budget-exceeded',
			}
		);
	}
	// First light has paths for so many cells and no more, so it stays coarse everywhere.
	for (const [i, sizeM] of sizes.entries()) {
		const cells = { sizeM, coarser: [] };
		// Cells as large as the patches are the fewest there can be: only the full limit refuses them.
		const most =
			i + 1 < sizes.length ? (budget.coarsenAbove ?? budget.maxLeaves) : budget.maxLeaves;
		const result = done(await attempt(cells, most), cells);
		if (result) return result;
		await input.pause();
		if (stopped()) return { ok: false, reason: 'cancelled' };
	}
	return { ok: false, reason: 'receiver-leaf-budget-exceeded' };
}

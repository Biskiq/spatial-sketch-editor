/**
 * G4 Stage 6b WS8 · lanes of a light field, reconstructed by whoever has time.
 *
 * Every lane is a solve of its own with the same operator, so helpers need only the operator once
 * and give the numbers this worker would.
 */
import { shareBlocksSteps } from '../optics/shared-blocks';
import {
	closeLane,
	isChanged,
	openLane,
	partOfShape,
	type KeptLane,
	type KeptLanes,
	type OpenLane,
} from './kept-lanes';
import {
	createWs6LaneSolver,
	ws6LaneShapeOf,
	type Ws6LaneExtensiveInput,
	type Ws6LaneReconstructionResult,
	type Ws6LaneShape,
	type Ws6NeumannOperator,
} from './ws6-reconstruction';

/**
 * Operators a helper keeps: those of the photons' and of the sky's light, for all cells and for
 * the glossy ones, whose lanes are solved at the same time.
 */
export const KEPT_OPERATORS = 4;

export type LaneHelper = {
	/** How many more lanes it can take now. */
	readonly room: number;
	/** `null` when it cannot do it after all. */
	solve(
		shape: Ws6LaneShape,
		lane: Ws6LaneExtensiveInput,
	): Promise<Ws6LaneReconstructionResult | null>;
};

const shapes = new WeakMap<Ws6NeumannOperator, Ws6LaneShape>();
function shapeOf(operator: Ws6NeumannOperator): Ws6LaneShape {
	const shape = shapes.get(operator) ?? ws6LaneShapeOf(operator);
	shapes.set(operator, shape);
	return shape;
}

/** Where lanes are kept from one solve to the next. */
export type LaneKeeping = {
	readonly kept: KeptLanes;
	/** Lanes of this name take the place of those kept under it. */
	readonly group: string;
	readonly slotOf: (lane: number) => string;
	/** Lanes that end in single precision need no more to be the same again. */
	readonly single?: (lane: number) => boolean;
};

type Lanes = {
	readonly count: number;
	readonly operatorOf: (lane: number) => Ws6NeumannOperator;
	/** Called again when a lane is tried twice. */
	readonly laneOf: (lane: number) => Ws6LaneExtensiveInput;
	readonly helpers?: (() => readonly LaneHelper[]) | undefined;
	readonly finish: (lane: number, result: Ws6LaneReconstructionResult) => void;
	readonly keep?: LaneKeeping | undefined;
};

/** Hands every lane's result to `finish` once, in any order. */
export function* reconstructLanesSteps(input: Lanes): Generator<void, void, void> {
	const { operatorOf, laneOf, keep } = input;
	if (keep) return yield* keepLanesSteps(input, keep);
	yield* solveLanesSteps({
		...input,
		shapeOf: (k) => shapeOf(operatorOf(k)),
		steps: (k) => operatorOf(k).reconstructLaneSteps(laneOf(k)),
	});
}

function* solveLanesSteps(
	input: Pick<Lanes, 'count' | 'laneOf' | 'helpers' | 'finish'> & {
		readonly shapeOf: (lane: number) => Ws6LaneShape;
		readonly steps: (lane: number) => Generator<void, Ws6LaneReconstructionResult, void>;
	},
): Generator<void, void, void> {
	yield* shareBlocksSteps({
		count: input.count,
		steps: input.steps,
		helpers: () =>
			(input.helpers?.() ?? []).map((helper) => ({
				get room() {
					return helper.room;
				},
				ask: (k) => helper.solve(input.shapeOf(k), input.laneOf(k)),
			})),
		finish: input.finish,
	});
}

/** Solves only the surfaces whose light or cells changed since the lanes were kept. */
function* keepLanesSteps(input: Lanes, keep: LaneKeeping): Generator<void, void, void> {
	const { count, operatorOf, laneOf } = input;
	const started = performance.now();
	const keeping = new Map<string, KeptLane>();
	const close = (k: number, opened: OpenLane, solved: Parameters<typeof closeLane>[2]) => {
		const { result, kept } = closeLane(
			shapeOf(operatorOf(k)),
			opened,
			solved,
			keep.single?.(k) ?? false,
		);
		if (kept) keeping.set(keep.slotOf(k), kept);
		input.finish(k, result);
	};
	const open: { readonly lane: number; readonly opened: OpenLane }[] = [];
	const wanted = new Map<Ws6NeumannOperator, Uint8Array>();
	for (let k = 0; k < count; k++) {
		yield;
		const operator = operatorOf(k);
		const shape = shapeOf(operator);
		const opened = openLane(shape, operator.cellIds, laneOf(k), keep.kept.get(keep.slotOf(k)));
		const marks = wanted.get(operator) ?? new Uint8Array(shape.components.length);
		wanted.set(operator, marks);
		let changed = false;
		for (let c = 0; c < marks.length; c++)
			if (isChanged(opened, c)) {
				marks[c] = 1;
				changed = true;
			}
		if (changed) open.push({ lane: k, opened });
		else close(k, opened, null);
	}
	const parts = new Map(
		[...wanted].map(([operator, marks]) => {
			const part = partOfShape(shapeOf(operator), marks);
			return [operator, { ...part, solver: createWs6LaneSolver(part.shape) }] as const;
		}),
	);
	const partOf = (at: number) => parts.get(operatorOf(open[at]!.lane))!;
	/** The light of the surfaces that changed in this lane; those of other lanes are dark. */
	const changedLight = (at: number) => {
		const { lane: k, opened } = open[at]!;
		const { extensiveSums, ...lane } = laneOf(k);
		const { shape, cells, surfaces } = partOf(at);
		const sums = new Float64Array(cells.length);
		for (const [s, { globalIndices }] of shape.components.entries())
			if (isChanged(opened, surfaces[s]!))
				for (const i of globalIndices) sums[i] = extensiveSums[cells[i]!]!;
		return { ...lane, extensiveSums: sums };
	};
	yield* solveLanesSteps({
		count: open.length,
		laneOf: changedLight,
		helpers: input.helpers,
		shapeOf: (at) => partOf(at).shape,
		steps: (at) => partOf(at).solver.reconstructLaneSteps(changedLight(at)),
		finish(at, result) {
			const { lane, opened } = open[at]!;
			close(lane, opened, { cells: partOf(at).cells, result });
		},
	});
	if (keeping.size === count) keep.kept.add(keeping, keep.group, performance.now() - started);
}

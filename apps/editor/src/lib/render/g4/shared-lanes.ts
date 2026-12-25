/**
 * G4 Stage 6b WS8 · lanes of a light field, reconstructed by whoever has time.
 *
 * Every lane is a solve of its own with the same operator, so helpers need only the operator once
 * and give the numbers this worker would.
 */
import { shareBlocksSteps } from '../optics/shared-blocks';
import {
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

/** Hands every lane's result to `finish` once, in any order. */
export function* reconstructLanesSteps(input: {
	readonly count: number;
	readonly operatorOf: (lane: number) => Ws6NeumannOperator;
	/** Called again when a lane is tried twice. */
	readonly laneOf: (lane: number) => Ws6LaneExtensiveInput;
	readonly helpers?: (() => readonly LaneHelper[]) | undefined;
	readonly finish: (lane: number, result: Ws6LaneReconstructionResult) => void;
}): Generator<void, void, void> {
	const { operatorOf, laneOf } = input;
	yield* shareBlocksSteps({
		count: input.count,
		steps: (k) => operatorOf(k).reconstructLaneSteps(laneOf(k)),
		helpers: () =>
			(input.helpers?.() ?? []).map((helper) => ({
				get room() {
					return helper.room;
				},
				ask: (k) => helper.solve(shapeOf(operatorOf(k)), laneOf(k)),
			})),
		finish: input.finish,
	});
}

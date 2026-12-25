/** G4 Stage 6b WS8 · a lane of light is the same whoever reconstructs it. */
import { expect, it } from 'vitest';
import { reconstructLanesSteps, type LaneHelper } from '$lib/render/g4/shared-lanes';
import {
	createWs6LaneSolver,
	createWs6NeumannOperator,
	type Ws6LaneReconstructionResult,
} from '$lib/render/g4/ws6-reconstruction';

const N = 12;

function floor(roots: number) {
	const id = (i: number, j: number) => `c${String(i * N + j).padStart(3, '0')}`;
	const cells = [];
	const subfaces = [];
	for (let i = 0; i < N; i++)
		for (let j = 0; j < N; j++) {
			cells.push({ cellId: id(i, j), areaM2: 0.01, nominalSideM: 0.1 });
			const face = { sharedEdgeLengthM: 0.1, centerToFaceA: 0.05, centerToFaceB: 0.05 };
			// Two rooms that share no light.
			if (i + 1 < N && i !== 6) subfaces.push({ cellA: id(i, j), cellB: id(i + 1, j), ...face });
			if (j + 1 < N) subfaces.push({ cellA: id(i, j), cellB: id(i, j + 1), ...face });
		}
	const made = createWs6NeumannOperator({ cells, subfaces, minimumCumulativeRoots: roots });
	if (!made.ok) throw new Error(made.message);
	return made.operator;
}

it('lanes of one operator are the same when they are solved in turns', () => {
	const operator = floor(4096);
	const lanes = [3, 5].map((every) => ({
		laneId: `lane-${every}`,
		extensiveSums: Float64Array.from({ length: N * N }, (_, i) => (i % every === 0 ? 1 : 0)),
		committedRoots: 8,
	}));
	const running = lanes.map((lane) => operator.reconstructLaneSteps(lane));
	const results: Ws6LaneReconstructionResult[] = [];
	while (results.filter(Boolean).length < lanes.length)
		running.forEach((steps, k) => {
			const step = steps.next();
			if (step.done && step.value) results[k] = step.value;
		});
	expect(results).toEqual(lanes.map((lane) => floor(4096).reconstructLane(lane)));
});

it('lanes are the same whoever reconstructs them', async () => {
	const operators = [floor(4096), floor(262144)];
	const lanes = Array.from({ length: 24 }, (_, k) => ({
		laneId: `lane-${k}`,
		extensiveSums: Float64Array.from({ length: N * N }, (_, i) =>
			(i * 7 + k * 13) % 11 === 0 ? 1 + ((i * k) % 5) : 0,
		),
		committedRoots: 8,
		nonnegative: true,
	}));
	const solve = async (helpers?: () => readonly LaneHelper[]) => {
		const results: Ws6LaneReconstructionResult[] = [];
		const steps = reconstructLanesSteps({
			count: lanes.length,
			operatorOf: (k) => operators[k % 2]!,
			laneOf: (k) => lanes[k]!,
			helpers,
			finish(k, result) {
				expect(results[k]).toBeUndefined();
				results[k] = result;
			},
		});
		while (!steps.next().done) await new Promise((resolve) => setTimeout(resolve));
		return results;
	};
	let out = 0;
	let asked = 0;
	const helper: LaneHelper = {
		get room() {
			return 2 - out;
		},
		async solve(shape, lane) {
			out++;
			const turn = ++asked;
			await new Promise((resolve) => setTimeout(resolve, turn % 3));
			out--;
			// Now and then it gives one back.
			return turn % 5 === 0
				? null
				: createWs6LaneSolver(structuredClone(shape)).reconstructLane(structuredClone(lane));
		},
	};
	const alone = await solve();
	expect(alone.every((lane) => lane.ok && lane.iterations > 0)).toBe(true);
	expect(await solve(() => [helper])).toEqual(alone);
	expect(asked).toBeGreaterThan(8);
});

/**
 * G4 Stage 6b WS8 · the receiver reconstruction, applied to moments of glossy receivers.
 *
 * A moment is linear in the light, so `ws6-neumann-1` applies to it as it does to irradiance,
 * with one condition: neighbours must share a response, because a moment already holds the
 * response of its own cell. Where a chart joins two responses the edge between them is closed.
 */
import type { UFieldSmoother } from './production-u-store';
import type { ReceiverMesh } from './receiver-coverage';
import { receiverFaces } from './receiver-links';
import {
	ws6NeumannOperatorFromMeshSteps,
	type Ws6NeumannOperator,
	type Ws6NeumannOperatorResult,
} from './ws6-reconstruction';

export function* createUFieldSmootherSteps(input: {
	readonly mesh: ReceiverMesh;
	/** The operator of the diffuse field on the same mesh. */
	readonly operator: Ws6NeumannOperator;
	readonly minimumCumulativeRoots: number;
	/** Which response a cell has; cells without moments share one group. */
	readonly responseOf: (cellId: string) => number;
}): Generator<
	void,
	| { readonly ok: true; readonly smoother: UFieldSmoother }
	| Exclude<Ws6NeumannOperatorResult, { readonly ok: true }>,
	void
> {
	const { mesh, responseOf } = input;
	let { operator } = input;
	const faces = receiverFaces(mesh);
	let mixed = false;
	for (let k = 0; k < faces.count && !mixed; k++) {
		if (k % 2048 === 2047) yield;
		const { cellA, cellB } = faces.at(k);
		mixed = responseOf(cellA) !== responseOf(cellB);
	}
	if (mixed) {
		const split = yield* ws6NeumannOperatorFromMeshSteps({
			mesh,
			minimumCumulativeRoots: input.minimumCumulativeRoots,
			topologyRevision: mesh.partitionGeneration,
			barrierRevision: 'u-response',
			barrierOf: responseOf,
		});
		if (!split.ok) return split;
		operator = split.operator;
	}
	const { cellIds, areasM2 } = operator;
	const sums = new Float64Array(cellIds.length);
	return {
		ok: true,
		smoother: {
			cellIds,
			*smooth(density, signed) {
				for (let i = 0; i < sums.length; i++) sums[i] = density[i]! * areasM2[i]!;
				const lane = yield* operator.reconstructLaneSteps({
					laneId: 'u-moment',
					extensiveSums: sums as unknown as readonly number[],
					committedRoots: 1,
					nonnegative: !signed,
				});
				if (!lane.ok) return false;
				density.set(lane.values);
				return true;
			},
		},
	};
}

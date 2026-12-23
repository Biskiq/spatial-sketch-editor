/**
 * G4 Stage 6b WS8 · the receiver reconstruction, applied to moments of glossy receivers.
 *
 * A moment is linear in the light, so `ws6-neumann-1` applies to it as it does to irradiance,
 * with one condition: neighbours must share a response, because a moment already holds the
 * response of its own cell. Where a chart joins two responses the edge between them is closed.
 */
import { WS6_BROAD_RADIUS_SCALE } from './receiver-bandwidth';
import type { UFieldSmoother } from './production-u-store';
import type { ReceiverMesh } from './receiver-coverage';
import { receiverFaces } from './receiver-links';
import { ws6OperatorOf, type Ws6FieldOperators } from './caustic-producer';
import {
	ws6NeumannOperatorFromMeshSteps,
	type Ws6NeumannOperatorResult,
} from './ws6-reconstruction';

export function* createUFieldSmootherSteps(input: {
	readonly mesh: ReceiverMesh;
	/** The operators of the diffuse field on the same mesh. */
	readonly operators: Ws6FieldOperators;
	readonly broadSources: ReadonlySet<string>;
	/** Which response a cell has; cells without moments share one group. */
	readonly responseOf: (cellId: string) => number;
}): Generator<
	void,
	| { readonly ok: true; readonly smoother: UFieldSmoother }
	| Exclude<Ws6NeumannOperatorResult, { readonly ok: true }>,
	void
> {
	const { mesh, responseOf } = input;
	let { base, broad } = input.operators;
	const faces = receiverFaces(mesh);
	let mixed = false;
	for (let k = 0; k < faces.count && !mixed; k++) {
		if (k % 2048 === 2047) yield;
		const { cellA, cellB } = faces.at(k);
		mixed = responseOf(cellA) !== responseOf(cellB);
	}
	if (mixed) {
		const split = (radiusScale: number) =>
			ws6NeumannOperatorFromMeshSteps({
				mesh,
				minimumCumulativeRoots: input.operators.minimumCumulativeRoots,
				topologyRevision: mesh.partitionGeneration,
				barrierRevision: 'u-response',
				barrierOf: responseOf,
				radiusScale,
			});
		const narrow = yield* split(1);
		if (!narrow.ok) return narrow;
		base = narrow.operator;
		if (broad) {
			const wide = yield* split(WS6_BROAD_RADIUS_SCALE);
			if (!wide.ok) return wide;
			broad = wide.operator;
		}
	}
	const { cellIds, areasM2 } = base;
	const sums = new Array<number>(cellIds.length).fill(0);
	return {
		ok: true,
		smoother: {
			cellIds,
			*smooth(sourceId, density, signed) {
				for (let i = 0; i < sums.length; i++) sums[i] = density[i]! * areasM2[i]!;
				const lane = yield* ws6OperatorOf(
					{ base, broad },
					input.broadSources,
					sourceId,
				).reconstructLaneSteps({
					laneId: 'u-moment',
					extensiveSums: sums,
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

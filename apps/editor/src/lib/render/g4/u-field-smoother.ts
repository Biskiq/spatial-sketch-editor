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
import type { KeptLanes } from './kept-lanes';
import { reconstructLanesSteps, type LaneHelper } from './shared-lanes';
import { ws6OperatorOf, type Ws6FieldOperators } from './caustic-producer';
import {
	widerWs6OperatorSteps,
	ws6NeumannOperatorFromMeshSteps,
	type Ws6KeptTopologies,
	type Ws6NeumannOperator,
	type Ws6NeumannOperatorResult,
} from './ws6-reconstruction';

export function* createUFieldSmootherSteps(input: {
	readonly mesh: ReceiverMesh;
	/** The operators of the diffuse field on the same mesh. */
	readonly operators: Ws6FieldOperators;
	readonly broadSources: ReadonlySet<string>;
	/** Which response a cell has; cells without moments share one group. */
	readonly responseOf: (cellId: string) => number;
	readonly topologies?: Ws6KeptTopologies;
	readonly helpers?: (() => readonly LaneHelper[]) | undefined;
	/** Light of surfaces that an edit left as they were. */
	readonly kept?: KeptLanes | undefined;
}): Generator<
	void,
	| {
			readonly ok: true;
			readonly smoother: UFieldSmoother;
			/** What the moments of a source are reconstructed with. */
			readonly operatorOf: (sourceId: string) => Ws6NeumannOperator;
	  }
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
		const split = yield* ws6NeumannOperatorFromMeshSteps({
			mesh,
			minimumCumulativeRoots: input.operators.minimumCumulativeRoots,
			topologyRevision: mesh.partitionGeneration,
			barrierRevision: 'u-response',
			barrierOf: responseOf,
			...(input.topologies ? { kept: input.topologies } : {}),
		});
		if (!split.ok) return split;
		base = split.operator;
		if (broad) broad = yield* widerWs6OperatorSteps(base, WS6_BROAD_RADIUS_SCALE);
	}
	const { cellIds, areasM2 } = base;
	// Operators split at a change of response are built at the fewest roots, and so wider.
	const bySource = mixed ? undefined : input.operators.bySource;
	const operatorOf = (sourceId: string) =>
		ws6OperatorOf({ base, broad, bySource }, input.broadSources, sourceId);
	return {
		ok: true,
		operatorOf,
		smoother: {
			cellIds,
			*smooth(lanes, take) {
				let ok = true;
				yield* reconstructLanesSteps({
					count: lanes.length,
					operatorOf: (k) => operatorOf(lanes[k]!.sourceId),
					laneOf: (k) => {
						const extensiveSums = lanes[k]!.density();
						for (let i = 0; i < extensiveSums.length; i++)
							extensiveSums[i] = extensiveSums[i]! * areasM2[i]!;
						return {
							laneId: 'u-moment',
							extensiveSums,
							committedRoots: 1,
							nonnegative: !lanes[k]!.signed,
						};
					},
					helpers: input.helpers,
					keep: input.kept && {
						kept: input.kept,
						group: `u-${lanes[0]?.name}`,
						slotOf: (k) => `u:${lanes[k]!.sourceId}:${lanes[k]!.name}`,
						single: (k) => lanes[k]!.single,
					},
					finish(k, lane) {
						ok &&= lane.ok;
						if (lane.ok) take(k, lane.values);
					},
				});
				return ok;
			},
		},
	};
}

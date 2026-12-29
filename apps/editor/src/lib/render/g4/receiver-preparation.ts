/**
 * G4 · the receivers of a World, built while its light is still on the way.
 *
 * Receivers depend on geometry alone. When a World is opened, its sky takes a second or two, in which
 * nothing else is asked of the workers. What they build then, the solve that follows finds in the
 * cache (`receiver-geometry-cache.ts`), or waits for. It is the very mesh that it would have built.
 */
import type { OpticalCapacity } from '../optics/capacity';
import { createSliceClock } from '../optics/cooperative';
import { yieldCooperative } from '../optics/yield';
import type { OpticalScene } from '../optics/scene';
import { epochKey } from '../optics/types';
import type { CausticBudget } from './caustic-producer';
import { chargeCuts } from './kept-cuts';
import { buildBaseReceivers } from './receiver-base';
import { prepareReceiverMeshSupportCooperative } from './receiver-coverage';
import {
	receiverGeometryCache,
	receiverGeometrySceneDigest,
	RECEIVER_LEAF_BYTES,
} from './receiver-geometry-cache';
import { worldKeyOf } from './world-objects';

/** The patches of D1, metres, where its options name no other size. */
export const DEFAULT_PATCH_M = 0.5;
const OWNER = 'g4-receiver-preparation';

type ReceiverBudget = Pick<
	CausticBudget,
	'cellSizeM' | 'maxLeaves' | 'coarsenAbove' | 'cellsByArea'
>;

/** What the receivers of a solve are named by, and depend on. */
export const receiverDependenciesOf = (
	scene: OpticalScene,
	epoch: string,
	patchSizeM: number,
	budget: ReceiverBudget,
) => ({
	epoch,
	sceneDigest: receiverGeometrySceneDigest(scene),
	patchSizeM,
	// The size asked for: a plan made on coarsened cells must find what its design built.
	cellSizeM: budget.cellSizeM,
	maxLeaves: budget.coarsenAbove ?? budget.maxLeaves,
});

/** Whether light certainly bends or bounces here. Metal is known only with the light. */
export const hasGlass = (scene: OpticalScene): boolean => {
	for (const { materials } of scene.occurrences.values())
		if (materials.some((material) => material && material.surface.kind !== 'opaque')) return true;
	return false;
};

/** Builds the receivers of a solve to come under this budget. It ends early when there is no room. */
export function prepareReceivers(input: {
	readonly scene: OpticalScene;
	readonly budget: ReceiverBudget;
	readonly capacity?: OpticalCapacity;
	/** How it makes way for others until a solve waits for it. */
	readonly behind?: () => Promise<void>;
	/** The solve looks paths up on this very mesh, and not only on a finer one made of it. */
	readonly looksUp: boolean;
}): Promise<void> {
	const { scene, budget, capacity, behind = yieldCooperative, looksUp } = input;
	const epoch = scene.epoch();
	if (!epoch) return Promise.resolve();
	const cache = receiverGeometryCache(scene, capacity);
	const world = worldKeyOf(scene);
	const dependencies = receiverDependenciesOf(scene, epochKey(epoch), DEFAULT_PATCH_M, budget);
	return cache.arrives(dependencies, async (arrival) => {
		const pause = () => (arrival.awaited ? yieldCooperative() : behind());
		const clock = createSliceClock({ yieldTask: pause });
		const stopped = () => arrival.unwanted || !scene.current(epoch);
		const most = Math.min(budget.maxLeaves, Math.max(64, scene.occurrences.size * 128));
		const cost = { gpu: 0, cpu: most * RECEIVER_LEAF_BYTES };
		const room = capacity?.reserve(OWNER, cost, 'job-scratch') ?? null;
		if (capacity && !room) return;
		try {
			const base = await buildBaseReceivers(
				{
					scene,
					generation: `g4-6a:${world}`,
					coverageRevision: `v1-cov:${world}`,
					contactRevision: `v1-contact:${world}`,
					patchSizeM: DEFAULT_PATCH_M,
					budget,
					casters: [],
					pause,
					stopped,
				},
				clock,
			);
			chargeCuts(scene, capacity);
			// Which areas may be coarser is for the casters to say, and they are not known yet.
			if (!base.ok || base.cells.coarser.length > 0 || stopped()) return;
			if (looksUp) await prepareReceiverMeshSupportCooperative(base.built.mesh, clock, stopped);
			if (!stopped() && !cache.has(dependencies))
				cache.store(dependencies, base.built, base.cells, { ahead: true, slices: clock.finish() });
		} finally {
			room?.release();
		}
	});
}

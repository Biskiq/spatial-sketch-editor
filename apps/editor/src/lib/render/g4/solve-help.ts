/** G4 Stage 6b WS8 · what a production session asks of the workers that help it. */
import type { OpticalScene } from '../optics/scene';
import type { ForwardHelper } from './forward-blocks';
import type { GatherSetup } from './gather-block';
import type { GatherHelper } from './gathered-light';
import type { LaneHelper } from './shared-lanes';
import type { ForwardTracerSetup } from './ws6-caustic-continuation';

export type SolveHelp = {
	/**
	 * Get helpers ready for one session, in the background. `onRoom` is told whenever one of them
	 * can take more work. With `trace` they trace its photons; what the receivers gather may follow
	 * once the session knows it.
	 */
	beginSolve(
		scene: OpticalScene,
		trace: ForwardTracerSetup | null,
		onRoom: () => void,
	): {
		gather(setup: GatherSetup): void;
		gatherers(): readonly GatherHelper[];
		tracers(): readonly ForwardHelper[];
		smoothers(): readonly LaneHelper[];
		end(): void;
	};
};

/** G4 · which arm solves the light. It is on its own so that the view can ask without loading the solver. */
export type G4ExecutionMode = 'incumbent' | 'resident-stochastic' | 'resident-integrated';

/** Resolve active G4 execution mode (matched-control switch for incumbent vs resident comparisons). */
export function resolveG4ExecutionMode(): G4ExecutionMode {
	const raw = (globalThis as { __biskiqG4Mode?: string }).__biskiqG4Mode;
	if (raw === 'incumbent' || raw === 'resident-stochastic' || raw === 'resident-integrated') {
		return raw;
	}
	return 'resident-integrated';
}

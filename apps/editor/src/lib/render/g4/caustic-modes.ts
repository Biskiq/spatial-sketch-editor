/**
 * G4 Stage 6a · production caustic mode registry.
 *
 * One frozen table states which qualified G4 mechanism the production worker
 * runs, which stay conditional on a guard or a workload-specific
 * qualification, and which stay experimental. The producer reads only
 * `selectCausticModes`; nothing here enables a law the forward producer or a
 * guard refuses. Mathematical correctness, sampling efficiency, measured
 * computational efficiency and production readiness are recorded separately.
 */
import { freezeContract } from './contract';

export type CausticModeDisposition = 'active' | 'conditional' | 'experimental' | 'rejected';

export type CausticModeEntry = {
	readonly id: string;
	readonly disposition: CausticModeDisposition;
	/** The guard or qualification an entry needs before it may run; null when active. */
	readonly condition: string | null;
	readonly correctness: string;
	readonly samplingEfficiency: string;
	readonly computationalEfficiency: string;
	readonly productionReadiness: string;
	readonly evidence: readonly string[];
};

export const CAUSTIC_MODE_REGISTRY_VERSION = 'g4-caustic-modes/1' as const;

export const CAUSTIC_MODES = freezeContract({
	samplingIid: {
		id: 'sampling-iid',
		disposition: 'active',
		condition: null,
		correctness: 'Unbiased per-root streams; Stage 2a/2c energy ledgers and replay.',
		samplingEfficiency: 'Baseline.',
		computationalEfficiency: 'Baseline; the only law the V1 forward producer executes.',
		productionReadiness: 'Runs in the scene worker under token cancellation.',
		evidence: ['g4-programme Stage 2a', 'docs/qa/g4-stage-6a'],
	},
	samplingOwenRqmc: {
		id: 'sampling-owen-rqmc',
		disposition: 'experimental',
		condition:
			'Workload-specific paired wall-time qualification on the V1 forward producer, which refuses non-IID laws today.',
		correctness: 'Qualified in Stage 5a/5c (unbiased scrambled prefix).',
		samplingEfficiency: 'Better error per root (5c: 2.95x root reduction at matched MSE).',
		computationalEfficiency:
			'Confirmed regression: +1.901 ms equal-root, +1.350 ms matched-MSE on the analytic rough sphere (5c H5).',
		productionReadiness:
			'Not executable: `deriveForwardProducerRecipe` refuses `rqmc-prefix`; activating it would add an unqualified producer law.',
		evidence: ['docs/qa/g4-stage-5c', 'forward-transport.ts unsupported-sampling-law'],
	},
	reconstructionNeumann: {
		id: 'reconstruction-neumann',
		disposition: 'active',
		condition: null,
		correctness:
			'Matrix-free conservative operator; laws verified per graph before use (conservation, positivity, symmetry).',
		samplingEfficiency:
			'Selected U2 method (5c); fixed full-cell bandwidth over-smooths once variance is low.',
		computationalEfficiency: 'Matrix-free CG/Neumann over graph adjacency; no dense operator.',
		productionReadiness: 'Runs in the worker; identity fallback when laws fail.',
		evidence: ['docs/qa/g4-stage-5c U2', 'g4-programme Stage 2b'],
	},
	reconstructionIdentity: {
		id: 'reconstruction-identity',
		disposition: 'active',
		condition:
			'Fallback when the Neumann operator fails its law check or its patch-level estimator-disagreement guard.',
		correctness: 'Exact per-cell raw density; conservative by construction.',
		samplingEfficiency: 'Highest variance; no bias.',
		computationalEfficiency: 'Trivial.',
		productionReadiness: 'Always available.',
		evidence: ['g4-programme Stage 2b'],
	},
	reconstructionSinkhorn1hop: {
		id: 'reconstruction-sinkhorn-1hop',
		disposition: 'conditional',
		condition:
			'Retained comparator: best MSE at N=1024 in 5c, but its wall-time saving versus Neumann was inconclusive (-0.790 ms).',
		correctness: 'Qualified symmetric Sinkhorn laws.',
		samplingEfficiency: 'Best overall at N=1024 (MSE 3.985e-3).',
		computationalEfficiency: 'Inconclusive versus Neumann.',
		productionReadiness: 'Not selected; no adoption without positive paired 95% savings.',
		evidence: ['docs/qa/g4-stage-5c H5'],
	},
	correlationSplitting: {
		id: 'correlation-aware-splitting',
		disposition: 'conditional',
		condition:
			'Corrected conditional variance guard: rho_cond=0.9377 -> K=1 (off); only rho_cond near 0 justifies K=3 (0.806x).',
		correctness: 'Corrected 5c conditional variance model.',
		samplingEfficiency: 'Workload-dependent; none on the correlated production witness.',
		computationalEfficiency: 'Not measured on production scenes.',
		productionReadiness:
			'No production splitting producer; never unconditional. K=1 is the production setting.',
		evidence: ['docs/qa/g4-stage-5c splitting guard'],
	},
	adaptiveExchangeU6: {
		id: 'adaptive-exchange-u6',
		disposition: 'conditional',
		condition: 'Stage 5b U6 qualification stays conditional; no new evidence in 6a.',
		correctness: 'Qualified in 5b under its operating conditions.',
		samplingEfficiency: 'Conditional.',
		computationalEfficiency: 'Not measured on production scenes.',
		productionReadiness: 'Not wired into the production D1 request.',
		evidence: ['g4-programme Stage 5b'],
	},
	learnedGuides: {
		id: 'learned-guides',
		disposition: 'experimental',
		condition: 'Stage 4 guide laws are qualification-only producers.',
		correctness: 'Qualified in Stage 4 fixtures.',
		samplingEfficiency: 'Fixture-dependent.',
		computationalEfficiency: 'Not measured on production scenes.',
		productionReadiness: 'Not in runtime paths.',
		evidence: ['g4-programme Stage 4c'],
	},
	dielectricCasters: {
		id: 'dielectric-casters',
		disposition: 'active',
		condition: null,
		correctness:
			'WS1 partition: D1 owns straight paths as definite G4-owned zeros and guarded chord exchange/display gather; G4 owns reflected/refracted transport, A8 rough-sheet transmission and sky through casters (V1 admission). W5a/W5b production/D1 witnesses pass and W6a validates the independent rough-sheet reference; full Stage 6b acceptance remains WS7.',
		samplingEfficiency:
			'Unchanged IID forward transport; per-caster admission does not change root accounting.',
		computationalEfficiency: 'Absorbed in the existing G4 worker capacity; WS5 owns cost policy.',
		productionReadiness:
			'Active on the production path: per-caster admission with labelled preview-approx-transmission fallback for pending/refused casters; D1 never switches owners on runtime job state. Mounted WebGPU qualification publishes the dielectric-scene caustic product; full-scene G4 composition still withholds coupled-dielectric receivers because no production U receiver store exists (WS8), so no full-scene acceptance claim is made.',
		evidence: [
			'docs/qa/g4-stage-6b/ws1-evidence.md',
			'docs/plans/t2-light-and-form/g4-stage-6b-adjudication.md A1–A8',
		],
	},
	assembliesD4: {
		id: 'assemblies-d4',
		disposition: 'conditional',
		condition:
			'Production keeps `assemblies: off`; automatic activation needs a separate adoption decision.',
		correctness: 'D4 certificate.',
		samplingEfficiency: 'Correlates internal-row errors (D4 handoff).',
		computationalEfficiency: 'Not adopted.',
		productionReadiness: 'Off.',
		evidence: ['g4-programme D4 handoff'],
	},
} as const satisfies Record<string, CausticModeEntry>);

export type CausticModeSelection = {
	readonly registry: typeof CAUSTIC_MODE_REGISTRY_VERSION;
	readonly samplingLaw: 'iid';
	readonly reconstruction: 'neumann-diffusion';
	readonly reconstructionFallback: 'identity';
	readonly splittingFactor: 1;
	readonly adaptiveExchange: false;
	readonly guides: false;
	readonly dielectricCasters: true;
	readonly key: string;
};

/**
 * The production selection. Every non-active entry resolves to its safe
 * setting; the key enters the producer's dependency signature, so a future
 * change of disposition invalidates every cached product.
 */
export function selectCausticModes(): CausticModeSelection {
	const selection = {
		registry: CAUSTIC_MODE_REGISTRY_VERSION,
		samplingLaw: 'iid',
		reconstruction: 'neumann-diffusion',
		reconstructionFallback: 'identity',
		splittingFactor: 1,
		adaptiveExchange: false,
		guides: false,
		dielectricCasters: true,
	} as const;
	return freezeContract({ ...selection, key: JSON.stringify(selection) });
}

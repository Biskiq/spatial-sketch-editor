/**
 * G4 · bounded interactive feasibility experiments for Stages 2c and 3c.
 *
 * These are finite, predeclared acceptance experiments for the interactive
 * slice: they do not revive the suspended comprehensive benchmarking
 * programme, do not add scheduled CI performance gates, and do not make
 * wall-clock thresholds correctness requirements. Each experiment names a
 * small deterministic scene, viewport, sample/query cap, explicit stop point
 * and observable behavioural outcome.
 */
import {
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	isPositiveInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type FeasibilityStage = '2c' | '3c';

export type ExperimentDomain = 'webgpu' | 'webgl2';

export type ExperimentStopPoint =
	| 'after-pilot-chunk'
	| 'after-split'
	| 'after-rebin'
	| 'after-solve'
	| 'after-transfer'
	| 'before-install'
	| 'after-install';

export type ExperimentAssertion =
	| 'first-pass-valid'
	| 'progressive-complete-publication'
	| 'cancel-retains-prior-valid-generation'
	| 'chunk-invariance'
	| 'rollback-and-release'
	| 'pixel-replacement-visible'
	| 'captures-shadows-artwork-marks-protected'
	| 'exclusive-vs-duplicate-negative-control'
	| 'no-worker-retry-after-cancel';

export type FeasibilityExperiment = {
	readonly id: string;
	readonly stage: FeasibilityStage;
	readonly capability: string;
	readonly sceneKey: string;
	readonly seed: number;
	readonly viewport: { readonly width: number; readonly height: number };
	readonly domains: readonly ExperimentDomain[];
	readonly caps: {
		readonly maxRoots: number;
		readonly maxChunks: number;
		readonly maxQueries: number;
		readonly maxPasses: number;
		readonly maxSeconds: number;
		readonly maxMemoryMiB: number;
	};
	readonly stopPoint: ExperimentStopPoint;
	readonly assertions: readonly ExperimentAssertion[];
	readonly notAComprehensiveBenchmark: true;
};

export type FeasibilityManifest = {
	readonly manifestVersion: 1;
	readonly manifestKey: string;
	readonly experiments: readonly FeasibilityExperiment[];
	readonly policy: {
		readonly scheduledCiGate: false;
		readonly wallClockThresholdIsCorrectnessGate: false;
		readonly suspendedComprehensiveBenchmark: true;
		readonly deterministicSmallScene: true;
		readonly boundedInteractiveSlice: true;
	};
};

export const STAGE_2C_EXPERIMENTS: readonly FeasibilityExperiment[] = [
	{
		id: '2c-progressive-publication',
		stage: '2c',
		capability: 'progressive complete publication, first-pass validity and settled stats',
		sceneKey: 'g4-fixture-small-two-source-room',
		seed: 12345,
		viewport: { width: 160, height: 90 },
		domains: ['webgpu', 'webgl2'],
		caps: {
			maxRoots: 512,
			maxChunks: 4,
			maxQueries: 8,
			maxPasses: 3,
			maxSeconds: 20,
			maxMemoryMiB: 32,
		},
		stopPoint: 'after-install',
		assertions: ['first-pass-valid', 'progressive-complete-publication'],
		notAComprehensiveBenchmark: true,
	},
	{
		id: '2c-cancel-at-pilot',
		stage: '2c',
		capability: 'bounded cancellation after one pilot chunk preserves the prior valid generation',
		sceneKey: 'g4-fixture-small-two-source-room',
		seed: 12345,
		viewport: { width: 160, height: 90 },
		domains: ['webgpu', 'webgl2'],
		caps: {
			maxRoots: 512,
			maxChunks: 4,
			maxQueries: 8,
			maxPasses: 3,
			maxSeconds: 20,
			maxMemoryMiB: 32,
		},
		stopPoint: 'after-pilot-chunk',
		assertions: [
			'cancel-retains-prior-valid-generation',
			'no-worker-retry-after-cancel',
			'rollback-and-release',
		],
		notAComprehensiveBenchmark: true,
	},
	{
		id: '2c-cancel-at-split',
		stage: '2c',
		capability: 'bounded cancellation at a split boundary preserves the prior valid generation',
		sceneKey: 'g4-fixture-small-two-source-room',
		seed: 12345,
		viewport: { width: 160, height: 90 },
		domains: ['webgpu', 'webgl2'],
		caps: {
			maxRoots: 512,
			maxChunks: 4,
			maxQueries: 8,
			maxPasses: 3,
			maxSeconds: 20,
			maxMemoryMiB: 32,
		},
		stopPoint: 'after-split',
		assertions: [
			'cancel-retains-prior-valid-generation',
			'no-worker-retry-after-cancel',
			'rollback-and-release',
		],
		notAComprehensiveBenchmark: true,
	},
	{
		id: '2c-cancel-across-chunks-solve-transfer',
		stage: '2c',
		capability: 'bounded cancellation during chunked solve, transfer and before install',
		sceneKey: 'g4-fixture-small-two-source-room',
		seed: 12345,
		viewport: { width: 160, height: 90 },
		domains: ['webgpu'],
		caps: {
			maxRoots: 512,
			maxChunks: 4,
			maxQueries: 8,
			maxPasses: 3,
			maxSeconds: 20,
			maxMemoryMiB: 32,
		},
		stopPoint: 'after-solve',
		assertions: [
			'cancel-retains-prior-valid-generation',
			'chunk-invariance',
			'rollback-and-release',
		],
		notAComprehensiveBenchmark: true,
	},
	{
		id: '2c-cancel-at-rebin',
		stage: '2c',
		capability:
			'bounded cancellation at rebin preserves the prior valid generation and chunk invariance',
		sceneKey: 'g4-fixture-small-two-source-room',
		seed: 12345,
		viewport: { width: 160, height: 90 },
		domains: ['webgpu', 'webgl2'],
		caps: {
			maxRoots: 512,
			maxChunks: 4,
			maxQueries: 8,
			maxPasses: 3,
			maxSeconds: 20,
			maxMemoryMiB: 32,
		},
		stopPoint: 'after-rebin',
		assertions: [
			'cancel-retains-prior-valid-generation',
			'chunk-invariance',
			'rollback-and-release',
		],
		notAComprehensiveBenchmark: true,
	},
	{
		id: '2c-cancel-at-transfer',
		stage: '2c',
		capability: 'bounded cancellation during transfer never installs a partial result',
		sceneKey: 'g4-fixture-small-two-source-room',
		seed: 12345,
		viewport: { width: 160, height: 90 },
		domains: ['webgpu'],
		caps: {
			maxRoots: 512,
			maxChunks: 4,
			maxQueries: 8,
			maxPasses: 3,
			maxSeconds: 20,
			maxMemoryMiB: 32,
		},
		stopPoint: 'after-transfer',
		assertions: [
			'cancel-retains-prior-valid-generation',
			'no-worker-retry-after-cancel',
			'rollback-and-release',
		],
		notAComprehensiveBenchmark: true,
	},
	{
		id: '2c-cancel-before-install',
		stage: '2c',
		capability: 'cancelled result never installs and releases its lease',
		sceneKey: 'g4-fixture-small-two-source-room',
		seed: 12345,
		viewport: { width: 160, height: 90 },
		domains: ['webgpu', 'webgl2'],
		caps: {
			maxRoots: 512,
			maxChunks: 4,
			maxQueries: 8,
			maxPasses: 3,
			maxSeconds: 20,
			maxMemoryMiB: 32,
		},
		stopPoint: 'before-install',
		assertions: ['cancel-retains-prior-valid-generation', 'rollback-and-release'],
		notAComprehensiveBenchmark: true,
	},
];

export const STAGE_3C_EXPERIMENTS: readonly FeasibilityExperiment[] = [
	{
		id: '3c-vertical-slice-webgpu',
		stage: '3c',
		capability:
			'vertical Stage/Preview slice: primary, pane, indirect view, remote bounce and real pixel replacement',
		sceneKey: 'g4-fixture-vertical-slice-pane',
		seed: 67890,
		viewport: { width: 160, height: 90 },
		domains: ['webgpu'],
		caps: {
			maxRoots: 512,
			maxChunks: 4,
			maxQueries: 8,
			maxPasses: 3,
			maxSeconds: 25,
			maxMemoryMiB: 32,
		},
		stopPoint: 'after-install',
		assertions: [
			'pixel-replacement-visible',
			'progressive-complete-publication',
			'captures-shadows-artwork-marks-protected',
			'exclusive-vs-duplicate-negative-control',
		],
		notAComprehensiveBenchmark: true,
	},
	{
		id: '3c-vertical-slice-webgl2',
		stage: '3c',
		capability:
			'forced WebGL2 vertical slice parity including detached Preview and edit replacement',
		sceneKey: 'g4-fixture-vertical-slice-pane',
		seed: 67890,
		viewport: { width: 160, height: 90 },
		domains: ['webgl2'],
		caps: {
			maxRoots: 512,
			maxChunks: 4,
			maxQueries: 8,
			maxPasses: 3,
			maxSeconds: 25,
			maxMemoryMiB: 32,
		},
		stopPoint: 'after-install',
		assertions: [
			'pixel-replacement-visible',
			'chunk-invariance',
			'captures-shadows-artwork-marks-protected',
			'exclusive-vs-duplicate-negative-control',
		],
		notAComprehensiveBenchmark: true,
	},
	{
		id: '3c-exclusive-vs-duplicate-control',
		stage: '3c',
		capability: 'exclusive replacement versus duplicate ordinary+caustic negative control',
		sceneKey: 'g4-fixture-vertical-slice-pane',
		seed: 67890,
		viewport: { width: 160, height: 90 },
		domains: ['webgpu', 'webgl2'],
		caps: {
			maxRoots: 512,
			maxChunks: 4,
			maxQueries: 8,
			maxPasses: 3,
			maxSeconds: 25,
			maxMemoryMiB: 32,
		},
		stopPoint: 'after-install',
		assertions: ['exclusive-vs-duplicate-negative-control', 'pixel-replacement-visible'],
		notAComprehensiveBenchmark: true,
	},
	{
		id: '3c-edit-and-cancel',
		stage: '3c',
		capability: 'in-place edit and cancellation keep the prior accepted pixel generation valid',
		sceneKey: 'g4-fixture-vertical-slice-pane',
		seed: 67890,
		viewport: { width: 160, height: 90 },
		domains: ['webgpu', 'webgl2'],
		caps: {
			maxRoots: 512,
			maxChunks: 4,
			maxQueries: 8,
			maxPasses: 3,
			maxSeconds: 25,
			maxMemoryMiB: 32,
		},
		stopPoint: 'after-rebin',
		assertions: [
			'cancel-retains-prior-valid-generation',
			'pixel-replacement-visible',
			'captures-shadows-artwork-marks-protected',
		],
		notAComprehensiveBenchmark: true,
	},
];

function validateExperiment(value: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'invalid-experiment', 'Feasibility experiment must be an object.'));
		return;
	}
	const e = value as Record<string, unknown>;
	if (!isNonEmptyString(e.id))
		issues.push(issue(`${path}.id`, 'invalid-experiment-id', 'Experiment id is required.'));
	if (e.stage !== '2c' && e.stage !== '3c')
		issues.push(issue(`${path}.stage`, 'invalid-stage', 'Stage must be 2c or 3c.'));
	if (!isNonEmptyString(e.capability))
		issues.push(issue(`${path}.capability`, 'missing-capability', 'Capability is required.'));
	if (!isNonEmptyString(e.sceneKey))
		issues.push(issue(`${path}.sceneKey`, 'missing-scene', 'Scene key is required.'));
	if (!isNonNegativeInteger(e.seed))
		issues.push(issue(`${path}.seed`, 'invalid-seed', 'Seed must be a nonnegative integer.'));
	const viewport = e.viewport as Record<string, unknown> | undefined;
	if (typeof viewport !== 'object' || viewport === null) {
		issues.push(issue(`${path}.viewport`, 'missing-viewport', 'Viewport is required.'));
	} else {
		for (const key of ['width', 'height'] as const)
			if (!isPositiveInteger(viewport[key]) || (viewport[key] as number) > 320)
				issues.push(
					issue(
						`${path}.viewport.${key}`,
						'viewport-out-of-bound',
						'Feasibility viewport must be small and positive (≤320).',
					),
				);
	}
	if (
		!Array.isArray(e.domains) ||
		e.domains.length === 0 ||
		!e.domains.every((d) => d === 'webgpu' || d === 'webgl2')
	)
		issues.push(
			issue(`${path}.domains`, 'invalid-domains', 'Domains must be webgpu and/or webgl2.'),
		);
	else if (new Set(e.domains).size !== e.domains.length)
		issues.push(issue(`${path}.domains`, 'duplicate-domain', 'Domains must be unique.'));
	const caps = e.caps as Record<string, unknown> | undefined;
	if (typeof caps !== 'object' || caps === null) {
		issues.push(issue(`${path}.caps`, 'missing-caps', 'Bounded caps are required.'));
	} else {
		const capLimits: Record<string, number> = {
			maxRoots: 2048,
			maxChunks: 16,
			maxQueries: 32,
			maxPasses: 8,
			maxSeconds: 60,
			maxMemoryMiB: 64,
		};
		for (const key of Object.keys(capLimits) as (keyof typeof capLimits)[]) {
			if (!isPositiveInteger(caps[key]) || (caps[key] as number) > capLimits[key])
				issues.push(
					issue(
						`${path}.caps.${key}`,
						'cap-out-of-bound',
						`${key} must be positive and at most ${capLimits[key]}.`,
					),
				);
		}
	}
	if (
		![
			'after-pilot-chunk',
			'after-split',
			'after-rebin',
			'after-solve',
			'after-transfer',
			'before-install',
			'after-install',
		].includes(String(e.stopPoint))
	)
		issues.push(issue(`${path}.stopPoint`, 'unknown-stop-point', 'Unknown experiment stop point.'));
	if (
		!Array.isArray(e.assertions) ||
		e.assertions.length === 0 ||
		!e.assertions.every(isNonEmptyString)
	)
		issues.push(
			issue(
				`${path}.assertions`,
				'missing-assertions',
				'At least one behavioural assertion is required.',
			),
		);
	if (e.notAComprehensiveBenchmark !== true)
		issues.push(
			issue(
				`${path}.notAComprehensiveBenchmark`,
				'benchmark-claim',
				'Feasibility experiment must explicitly not claim comprehensive benchmarking.',
			),
		);
}

export function validateFeasibilityManifest(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-feasibility-manifest', 'A feasibility manifest is required.'));
		return issues;
	}
	const m = value as Record<string, unknown>;
	if (m.manifestVersion !== 1)
		issues.push(
			issue(
				`${path}.manifestVersion`,
				'unsupported-manifest-version',
				'Unsupported feasibility manifest version.',
			),
		);
	if (!isNonEmptyString(m.manifestKey))
		issues.push(issue(`${path}.manifestKey`, 'invalid-manifest-key', 'Manifest key is required.'));
	if (!Array.isArray(m.experiments) || m.experiments.length === 0)
		issues.push(
			issue(`${path}.experiments`, 'missing-experiments', 'At least one experiment is required.'),
		);
	else {
		const ids = new Set<string>();
		m.experiments.forEach((experiment, index) => {
			const base = `${path}.experiments[${index}]`;
			validateExperiment(experiment, base, issues);
			const e = experiment as Record<string, unknown>;
			if (typeof e.id === 'string') {
				if (ids.has(e.id))
					issues.push(
						issue(`${base}.id`, 'duplicate-experiment-id', 'Experiment ids must be unique.'),
					);
				ids.add(e.id);
			}
		});
		for (const stage of ['2c', '3c'] as const)
			if (!m.experiments.some((e) => (e as Record<string, unknown>).stage === stage))
				issues.push(
					issue(
						`${path}.experiments`,
						'missing-stage',
						`Stage ${stage} needs at least one bounded experiment.`,
					),
				);
	}
	const policy = m.policy as Record<string, unknown> | undefined;
	if (typeof policy !== 'object' || policy === null) {
		issues.push(
			issue(
				`${path}.policy`,
				'missing-benchmark-policy',
				'Feasibility boundary policy is required.',
			),
		);
	} else {
		if (policy.scheduledCiGate !== false)
			issues.push(
				issue(
					`${path}.policy.scheduledCiGate`,
					'scheduled-perf-gate',
					'Feasibility experiments are not scheduled CI performance gates.',
				),
			);
		if (policy.wallClockThresholdIsCorrectnessGate !== false)
			issues.push(
				issue(
					`${path}.policy.wallClockThresholdIsCorrectnessGate`,
					'wall-clock-gate',
					'Wall-clock thresholds stay out of correctness lanes.',
				),
			);
		if (policy.suspendedComprehensiveBenchmark !== true)
			issues.push(
				issue(
					`${path}.policy.suspendedComprehensiveBenchmark`,
					'benchmark-misstatement',
					'The comprehensive benchmarking programme remains suspended.',
				),
			);
		if (policy.deterministicSmallScene !== true || policy.boundedInteractiveSlice !== true)
			issues.push(
				issue(
					`${path}.policy`,
					'unbounded-experiment',
					'Experiments must be deterministic, small and bounded.',
				),
			);
	}
	return issues;
}

export function createFeasibilityManifest(): FeasibilityManifest {
	const experiments = [...STAGE_2C_EXPERIMENTS, ...STAGE_3C_EXPERIMENTS];
	return {
		manifestVersion: 1,
		manifestKey: 'g4-feasibility-manifest/v1:stages-2c-3c',
		experiments,
		policy: {
			scheduledCiGate: false,
			wallClockThresholdIsCorrectnessGate: false,
			suspendedComprehensiveBenchmark: true,
			deterministicSmallScene: true,
			boundedInteractiveSlice: true,
		},
	};
}

export function readFeasibilityManifest(
	value: unknown,
	path = '$',
): ValidationResult<FeasibilityManifest> {
	return resultOf<FeasibilityManifest>(validateFeasibilityManifest(value, path), value);
}

/** Enumerate the small, bounded experiment capability list for stage 2c or 3c. */
export function experimentsForStage(stage: FeasibilityStage): readonly FeasibilityExperiment[] {
	return createFeasibilityManifest().experiments.filter((experiment) => experiment.stage === stage);
}

export function experimentById(id: string): FeasibilityExperiment | null {
	return createFeasibilityManifest().experiments.find((experiment) => experiment.id === id) ?? null;
}

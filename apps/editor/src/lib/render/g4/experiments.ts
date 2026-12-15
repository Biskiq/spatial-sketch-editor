/**
 * G4 · bounded interactive feasibility manifest and validation.
 *
 * Public entry point. Experiment definitions, measurement declarations and
 * types live in `experiment-definitions.ts`.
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
import {
	FEASIBILITY_CAP_KEYS,
	FEASIBILITY_MEASUREMENT_KINDS,
	STAGE_2C_EXPERIMENTS,
	STAGE_3C_EXPERIMENTS,
	type FeasibilityCapKey,
	type FeasibilityExperiment,
	type FeasibilityManifest,
	type FeasibilityMeasurementKind,
	type FeasibilityStage,
} from './experiment-definitions';

export {
	STAGE_2C_EXPERIMENTS,
	STAGE_3C_EXPERIMENTS,
	type ExperimentAssertion,
	type ExperimentDomain,
	type ExperimentStopPoint,
	type FeasibilityCapKey,
	type FeasibilityExperiment,
	type FeasibilityExperimentBase,
	type FeasibilityManifest,
	type FeasibilityMeasurement,
	type FeasibilityMeasurementKind,
	type FeasibilityStage,
} from './experiment-definitions';

function validateMeasurement(value: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'invalid-measurement', 'A feasibility measurement must be an object.'));
		return;
	}
	const m = value as Record<string, unknown>;
	if (!FEASIBILITY_MEASUREMENT_KINDS.includes(m.kind as FeasibilityMeasurementKind))
		issues.push(
			issue(`${path}.kind`, 'unknown-measurement-kind', 'Unknown feasibility measurement kind.'),
		);
	for (const key of ['startMarker', 'endMarker'] as const)
		if (!isNonEmptyString(m[key]))
			issues.push(issue(`${path}.${key}`, 'missing-measurement-marker', `${key} is required.`));
	if (!FEASIBILITY_CAP_KEYS.includes(m.capKey as FeasibilityCapKey))
		issues.push(
			issue(
				`${path}.capKey`,
				'invalid-measurement-cap',
				'Measurement must name a bounded cap key.',
			),
		);
	if (m.correctnessGate !== false)
		issues.push(
			issue(
				`${path}.correctnessGate`,
				'correctness-gate-claim',
				'Feasibility measurements are not correctness/performance gates.',
			),
		);
	if (m.performanceGate !== undefined || m.wallClockThresholdMs !== undefined)
		issues.push(
			issue(
				path,
				'performance-gate-claim',
				'Feasibility measurements cannot declare performance gates.',
			),
		);
}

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
	if (!Array.isArray(e.measurements) || e.measurements.length === 0)
		issues.push(
			issue(
				`${path}.measurements`,
				'missing-measurements',
				'At least one bounded feasibility measurement is required.',
			),
		);
	else
		e.measurements.forEach((entry, index) => {
			validateMeasurement(entry, `${path}.measurements[${index}]`, issues);
		});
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
		for (const kind of FEASIBILITY_MEASUREMENT_KINDS) {
			const represented = m.experiments.some((raw) => {
				const measurements = (raw as Record<string, unknown>).measurements;
				return (
					Array.isArray(measurements) &&
					measurements.some((meas) => (meas as Record<string, unknown>).kind === kind)
				);
			});
			if (!represented)
				issues.push(
					issue(
						`${path}.experiments`,
						'missing-measurement-kind',
						`Manifest must measure ${kind}.`,
					),
				);
		}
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

/**
 * G4 · bounded Stage 2c/3c feasibility experiment definitions.
 *
 * Finite, predeclared acceptance experiments for the interactive slice. They
 * do not revive the suspended comprehensive benchmarking programme, add
 * scheduled CI performance gates or make wall-clock thresholds correctness
 * requirements. Each experiment names a small deterministic scene, viewport,
 * sample/query cap, explicit stop point, observable behavioural outcome and
 * bounded measurement declarations.
 */
export type FeasibilityStage = '2c' | '3c';

export type ExperimentDomain = 'webgpu' | 'webgl2';

export type FeasibilityCapKey =
	| 'maxRoots'
	| 'maxChunks'
	| 'maxQueries'
	| 'maxPasses'
	| 'maxSeconds'
	| 'maxMemoryMiB';

export type FeasibilityMeasurementKind =
	| 'first-useful-illumination'
	| 'accepted-edit-recovery'
	| 'settling'
	| 'concurrent-d1-g3-contention';

export type FeasibilityMeasurement = {
	readonly kind: FeasibilityMeasurementKind;
	readonly startMarker: string;
	readonly endMarker: string;
	readonly capKey: FeasibilityCapKey;
	/** Measurements are bounded observations, never mandatory performance gates. */
	readonly correctnessGate: false;
};

export const FEASIBILITY_MEASUREMENT_KINDS: readonly FeasibilityMeasurementKind[] = [
	'first-useful-illumination',
	'accepted-edit-recovery',
	'settling',
	'concurrent-d1-g3-contention',
];
export const FEASIBILITY_CAP_KEYS: readonly FeasibilityCapKey[] = [
	'maxRoots',
	'maxChunks',
	'maxQueries',
	'maxPasses',
	'maxSeconds',
	'maxMemoryMiB',
];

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
	readonly measurements: readonly FeasibilityMeasurement[];
	readonly notAComprehensiveBenchmark: true;
};

export type FeasibilityExperimentBase = Omit<FeasibilityExperiment, 'measurements'>;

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

const STAGE_2C_BASE: readonly FeasibilityExperimentBase[] = [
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

const STAGE_3C_BASE: readonly FeasibilityExperimentBase[] = [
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

function measurement(
	kind: FeasibilityMeasurementKind,
	startMarker: string,
	endMarker: string,
	capKey: FeasibilityCapKey,
): FeasibilityMeasurement {
	return { kind, startMarker, endMarker, capKey, correctnessGate: false };
}

const MEASUREMENTS_BY_EXPERIMENT: Readonly<Record<string, readonly FeasibilityMeasurement[]>> = {
	'2c-progressive-publication': [
		measurement(
			'first-useful-illumination',
			'first-pass-admitted',
			'first-useful-pixel-visible',
			'maxChunks',
		),
		measurement('settling', 'first-pass-visible', 'settled-stats-installed', 'maxPasses'),
	],
	'2c-cancel-at-pilot': [
		measurement(
			'accepted-edit-recovery',
			'cancel-requested',
			'prior-accepted-generation-retained',
			'maxSeconds',
		),
	],
	'2c-cancel-at-split': [
		measurement(
			'accepted-edit-recovery',
			'cancel-requested',
			'prior-accepted-generation-retained',
			'maxSeconds',
		),
	],
	'2c-cancel-across-chunks-solve-transfer': [
		measurement(
			'concurrent-d1-g3-contention',
			'd1-g3-work-active',
			'cancel-and-release-observed',
			'maxSeconds',
		),
	],
	'2c-cancel-at-rebin': [
		measurement(
			'concurrent-d1-g3-contention',
			'd1-g3-work-active',
			'cancel-at-rebin-observed',
			'maxQueries',
		),
	],
	'2c-cancel-at-transfer': [
		measurement(
			'accepted-edit-recovery',
			'cancel-requested',
			'prior-accepted-generation-retained',
			'maxChunks',
		),
	],
	'2c-cancel-before-install': [
		measurement(
			'accepted-edit-recovery',
			'cancel-requested',
			'prior-accepted-generation-retained',
			'maxQueries',
		),
	],
	'3c-vertical-slice-webgpu': [
		measurement(
			'first-useful-illumination',
			'first-pass-admitted',
			'first-useful-pixel-visible',
			'maxChunks',
		),
		measurement('settling', 'first-pass-visible', 'settled-stats-installed', 'maxPasses'),
	],
	'3c-vertical-slice-webgl2': [
		measurement(
			'concurrent-d1-g3-contention',
			'd1-g3-work-active',
			'slice-installed-under-contention',
			'maxSeconds',
		),
	],
	'3c-exclusive-vs-duplicate-control': [
		measurement('settling', 'exclusive-installed', 'negative-control-settled', 'maxQueries'),
	],
	'3c-edit-and-cancel': [
		measurement(
			'accepted-edit-recovery',
			'edit-submitted',
			'prior-accepted-pixels-retained',
			'maxQueries',
		),
		measurement(
			'concurrent-d1-g3-contention',
			'edit-in-flight',
			'cancel-and-recovery-observed',
			'maxSeconds',
		),
	],
};

function attachMeasurements(
	experiments: readonly FeasibilityExperimentBase[],
): readonly FeasibilityExperiment[] {
	return experiments.map((experiment) => ({
		...experiment,
		measurements: MEASUREMENTS_BY_EXPERIMENT[experiment.id] ?? [],
	}));
}

export const STAGE_2C_EXPERIMENTS: readonly FeasibilityExperiment[] =
	attachMeasurements(STAGE_2C_BASE);
export const STAGE_3C_EXPERIMENTS: readonly FeasibilityExperiment[] =
	attachMeasurements(STAGE_3C_BASE);

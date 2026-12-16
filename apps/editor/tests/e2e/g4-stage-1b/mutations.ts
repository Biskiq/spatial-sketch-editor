/**
 * G4 Stage 1b · Discriminating mutation controls (16 mutants across W1–W8).
 *
 * Each mutant injects a single mathematical, physical, structural or lifecycle
 * defect into a cloned candidate observation payload and runs the exact same
 * independent Python 3 FP64 reference (`reference/g4_stage1b_reference.py`).
 * A comparator is only accepted if every mutant is killed with its expected
 * failing check ID (zero survivors).
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CandidateObservations } from './candidate';
import { evaluateStage1bScene, STAGE1B_SCENES } from './manifests';

export const MUTATION_SUITE_VERSION = 'g4-stage-1b-mutations@2';

export type Stage1bMutationCategory = 'observation-payload' | 'geometry-export';

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };

export type MutationControl = {
	readonly id: string;
	readonly witness: string;
	readonly category: 'observation-payload';
	readonly description: string;
	readonly expectedFailedCheck: string;
	readonly mutate: (cand: Mutable<CandidateObservations>) => void;
};

export const STAGE1B_MUTATIONS: readonly MutationControl[] = [
	{
		id: 'W1-M01',
		witness: 'W1',
		category: 'observation-payload',
		description: 'Use max-coordinate bounding radius instead of half-diagonal enclosing sphere',
		expectedFailedCheck: 'W1.enclosing_sphere.bounds',
		mutate: (c) => {
			c.w1.enclosingSphereRadius = c.w1.maxCoordRadius;
		},
	},
	{
		id: 'W1-M02',
		witness: 'W1',
		category: 'observation-payload',
		description: 'Drop 1/eta^2 distinction between radiance and importance dielectric transmission',
		expectedFailedCheck: 'W1.dielectric.radiance_vs_importance_eta2',
		mutate: (c) => {
			c.w1.dielectric.radianceOverImportanceRatio = 1.0;
		},
	},
	{
		id: 'W1-M03',
		witness: 'W1',
		category: 'observation-payload',
		description: 'Fail to invert normal when rect emitter winding u<->v is swapped',
		expectedFailedCheck: 'W1.A1.rect_winding_reversal',
		mutate: (c) => {
			c.w1.emissions.rectWindingDot = 1.0;
		},
	},
	{
		id: 'W1-M04',
		witness: 'W1',
		category: 'observation-payload',
		description: 'Double-count terminal emission (duplicated proxy/output) breaking exclusive ledger balance',
		expectedFailedCheck: 'W1.H7.sensor_vs_exclusive_ledger',
		mutate: (c) => {
			c.w1.ledgers.exclusiveDiffW = 100.0;
		},
	},
	{
		id: 'W2-M05',
		witness: 'W2',
		category: 'observation-payload',
		description: 'Use unweighted cell averaging instead of area-weighted diffusion on (1,3,2,4)',
		expectedFailedCheck: 'W2.irregular_area_conservation_and_halfplane',
		mutate: (c) => {
			c.w2.irregularDiffusion = [0.5, 0.25, 0.25, 0.0];
		},
	},
	{
		id: 'W2-M06',
		witness: 'W2',
		category: 'observation-payload',
		description: 'Divide raw measure by hit count instead of total completed roots N_i',
		expectedFailedCheck: 'W2.exact_rational_measure_and_jackknife',
		mutate: (c) => {
			c.w2.measure.eCombined = c.w2.measure.eCombined * (4 / 3);
		},
	},
	{
		id: 'W3-M07',
		witness: 'W3',
		category: 'observation-payload',
		description: 'Gate U in reverse cut, dropping SUQ from owned caustic words',
		expectedFailedCheck: 'W3.F6.sentinel_words',
		mutate: (c) => {
			c.w3.sentinels['SUQ'] = { tBreaks: [], tPreserves: [] };
		},
	},
	{
		id: 'W3-M08',
		witness: 'W3',
		category: 'observation-payload',
		description: 'Ignore exchange-breaking sheet T in reverse cut on SQTQ',
		expectedFailedCheck: 'W3.F6.sentinel_words',
		mutate: (c) => {
			c.w3.sentinels['SQTQ'] = { tBreaks: [['Q', 3]], tPreserves: [['Q', 3]] };
		},
	},
	{
		id: 'W3-M09',
		witness: 'W3',
		category: 'observation-payload',
		description: 'Drop specular label probability p_S in label-after-direction continuation',
		expectedFailedCheck: 'W3.A9.mixed_continuation_and_linear_system',
		mutate: (c) => {
			c.w3.mixedContinuationFactor = (0.42 * 0.8) / 0.5;
		},
	},
	{
		id: 'W3-M10',
		witness: 'W3',
		category: 'observation-payload',
		description: 'Duplicate Q scoring on SQQ (both Q positions claim ownership)',
		expectedFailedCheck: 'W3.F6.sentinel_words',
		mutate: (c) => {
			c.w3.sentinels['SQQ'] = {
				tBreaks: [
					['Q', 1],
					['Q', 2],
				],
				tPreserves: [
					['Q', 1],
					['Q', 2],
				],
			};
		},
	},
	{
		id: 'W4-M11',
		witness: 'W4',
		category: 'observation-payload',
		description: 'Substitute green-target integral vector for photometric CIE Y vector (E3)',
		expectedFailedCheck: 'W4.E3.independent_xyz_dual_and_photometric_y',
		mutate: (c) => {
			c.w4.photometricVector = [0.017065, 1.00048, -0.017544];
		},
	},
	{
		id: 'W4-M12',
		witness: 'W4',
		category: 'observation-payload',
		description: 'Invert Cauchy dispersion sign so red deviates more than violet (E7)',
		expectedFailedCheck: 'W4.E7.cauchy_prism_dispersion_order',
		mutate: (c) => {
			c.w4.prismDeviationRad = [...c.w4.prismDeviationRad].reverse();
		},
	},
	{
		id: 'W4-M13',
		witness: 'W4',
		category: 'observation-payload',
		description: 'Clamp negative dual projection weights to zero (biases spectral projection)',
		expectedFailedCheck: 'W4.E3.independent_xyz_dual_and_photometric_y',
		mutate: (c) => {
			c.w4.projectionSamples = c.w4.projectionSamples.map((s) => ({
				lambdaNm: s.lambdaNm,
				w: [Math.max(0, s.w[0]), Math.max(0, s.w[1]), Math.max(0, s.w[2])],
			}));
		},
	},
	{
		id: 'W5-M14',
		witness: 'W5',
		category: 'observation-payload',
		description: 'Mint IID covariance on single-replicate RQMC draws instead of withholding',
		expectedFailedCheck: 'W5.H6_H8.proposal_epoch_and_rqmc_withholding',
		mutate: (c) => {
			c.w5.rqmcIidCovarianceWithheld = false;
		},
	},
	{
		id: 'W6-M15',
		witness: 'W6',
		category: 'observation-payload',
		description: 'Apply diffuse albedo rho twice in two-patch radiosity RHS',
		expectedFailedCheck: 'W6.converged_two_patch_radiosity',
		mutate: (c) => {
			c.w6.twoPatchRadiosity = [
				c.w6.twoPatchRadiosity[0] * 0.8,
				c.w6.twoPatchRadiosity[1] * 0.6,
			];
		},
	},
	{
		id: 'W6-M19',
		witness: 'W6',
		category: 'observation-payload',
		description: 'Violate area-weighted exchange reciprocity (A_0*F_01=0.6 != A_1*F_10=1.2) on two-patch solve',
		expectedFailedCheck: 'W6.converged_two_patch_radiosity',
		mutate: (c) => {
			c.w6.twoPatchFormFactors = [
				[0, 0.6],
				[0.4, 0],
			];
			c.w6.reciprocityResidual = Math.abs(
				c.w6.twoPatchAreas[0] * 0.6 - c.w6.twoPatchAreas[1] * 0.4,
			);
		},
	},
	{
		id: 'W8-M16',
		witness: 'W8',
		category: 'observation-payload',
		description: 'Grant snapshot currency from ABA content-digest equality after Undo',
		expectedFailedCheck: 'W8.I3.l0_study_aba_currency_separation',
		mutate: (c) => {
			for (const entry of c.w8.abaTrace) {
				if (entry.sameCurrencyAsEarlierMatch === false) {
					entry.sameCurrencyAsEarlierMatch = true;
				}
			}
		},
	},
];

export type MutationRunReport = {
	readonly version: typeof MUTATION_SUITE_VERSION;
	readonly totalMutants: number;
	readonly killedMutants: number;
	readonly survivingMutants: number;
	readonly allKilled: boolean;
	readonly taxonomy: {
		readonly observationPayload: { readonly total: number; readonly killed: number };
		readonly geometryExport: { readonly total: number; readonly killed: number };
		readonly runtimeSource: {
			readonly countInStage1bPackage: 0;
			readonly coordinatorStage1aPackageCount: 12;
			readonly coordinatorCustody: true;
			readonly note: string;
		};
	};
	readonly results: readonly {
		readonly id: string;
		readonly witness: string;
		readonly category: Stage1bMutationCategory;
		readonly description: string;
		readonly expectedFailedCheck: string;
		readonly killed: boolean;
		readonly failedCheckIds: readonly string[];
	}[];
};

export async function runMutationControls(options: {
	readonly workDir: string;
	readonly referenceScript: string;
	readonly baseline: CandidateObservations;
	readonly pythonBin?: string;
}): Promise<MutationRunReport> {
	const python = options.pythonBin ?? process.env.L0_PYTHON ?? 'python3';
	const mutDir = path.join(options.workDir, 'mutations');
	mkdirSync(mutDir, { recursive: true });
	const results: MutationRunReport['results'][number][] = [];

	for (const mut of STAGE1B_MUTATIONS) {
		const cloned = JSON.parse(JSON.stringify(options.baseline)) as Mutable<CandidateObservations>;
		mut.mutate(cloned);
		const mutCandPath = path.join(mutDir, `${mut.id}.candidate.json`);
		const mutReportPath = path.join(mutDir, `${mut.id}.report.json`);
		writeFileSync(mutCandPath, JSON.stringify(cloned, null, 2), 'utf8');

		let exitCode = 0;
		try {
			execFileSync(
				python,
				[
					'-I',
					'-B',
					options.referenceScript,
					'--work-dir',
					options.workDir,
					'--candidate',
					mutCandPath,
					'--out',
					mutReportPath,
				],
				{ stdio: 'pipe' },
			);
		} catch (err: unknown) {
			const e = err as { status?: number };
			exitCode = e.status ?? 1;
		}
		const rep = JSON.parse(readFileSync(mutReportPath, 'utf8')) as {
			readonly allPassed: boolean;
			readonly failedCheckIds: readonly string[];
		};
		const killed =
			exitCode !== 0 &&
			!rep.allPassed &&
			rep.failedCheckIds.includes(mut.expectedFailedCheck);
		results.push({
			id: mut.id,
			witness: mut.witness,
			category: mut.category,
			description: mut.description,
			expectedFailedCheck: mut.expectedFailedCheck,
			killed,
			failedCheckIds: rep.failedCheckIds,
		});
	}

	// L0 world-geometry mutation controls (real corrupted L0 exports fed to the same Python reference)
	const sealedSpec = STAGE1B_SCENES.find((s) => s.id === 'sealed-room')!;
	const l0Mutants: readonly {
		readonly id: string;
		readonly witness: string;
		readonly description: string;
		readonly exportFault: 'units-centimetres' | 'drop-lid';
		readonly expectedFailedCheck: string;
	}[] = [
		{
			id: 'L0-M17',
			witness: 'W1',
			description: 'Export sealed-room triangles in centimetres instead of metres (unit fault)',
			exportFault: 'units-centimetres',
			expectedFailedCheck: 'L0.audit.sealed-room',
		},
		{
			id: 'L0-M18',
			witness: 'W1',
			description: 'Drop sealed-room top lid triangles while keeping bounds intact (corrupted physics)',
			exportFault: 'drop-lid',
			expectedFailedCheck: 'W1.v1_exhaustive.sealed_room_closure',
		},
	];

	for (const l0Mut of l0Mutants) {
		const subDir = path.join(mutDir, l0Mut.id);
		mkdirSync(subDir, { recursive: true });
		for (const sid of ['furnace-plane', 'sealed-room', 'partition-plane', 'lf1-study']) {
			copyFileSync(path.join(options.workDir, `${sid}.world.json`), path.join(subDir, `${sid}.world.json`));
			copyFileSync(path.join(options.workDir, `${sid}.world.f32`), path.join(subDir, `${sid}.world.f32`));
		}
		const faulted = await evaluateStage1bScene(sealedSpec, {
			runId: `g4-stage-1b-mut-${l0Mut.id}`,
			exportFault: l0Mut.exportFault,
		});
		writeFileSync(
			path.join(subDir, 'sealed-room.world.json'),
			JSON.stringify(faulted.exported, null, 2),
			'utf8',
		);
		writeFileSync(path.join(subDir, 'sealed-room.world.f32'), faulted.trianglesBytes);
		const mutCandPath = path.join(subDir, 'candidate-observations.json');
		const mutReportPath = path.join(subDir, 'report.json');
		writeFileSync(mutCandPath, JSON.stringify(options.baseline, null, 2), 'utf8');

		let exitCode = 0;
		try {
			execFileSync(
				python,
				[
					'-I',
					'-B',
					options.referenceScript,
					'--work-dir',
					subDir,
					'--candidate',
					mutCandPath,
					'--out',
					mutReportPath,
				],
				{ stdio: 'pipe' },
			);
		} catch (err: unknown) {
			const e = err as { status?: number };
			exitCode = e.status ?? 1;
		}
		const rep = JSON.parse(readFileSync(mutReportPath, 'utf8')) as {
			readonly allPassed: boolean;
			readonly failedCheckIds: readonly string[];
		};
		const killed =
			exitCode !== 0 &&
			!rep.allPassed &&
			rep.failedCheckIds.includes(l0Mut.expectedFailedCheck);
		results.push({
			id: l0Mut.id,
			witness: l0Mut.witness,
			category: 'geometry-export',
			description: l0Mut.description,
			expectedFailedCheck: l0Mut.expectedFailedCheck,
			killed,
			failedCheckIds: rep.failedCheckIds,
		});
	}

	const obsResults = results.filter((r) => r.category === 'observation-payload');
	const geoResults = results.filter((r) => r.category === 'geometry-export');
	const killedMutants = results.filter((r) => r.killed).length;
	return {
		version: MUTATION_SUITE_VERSION,
		totalMutants: results.length,
		killedMutants,
		survivingMutants: results.length - killedMutants,
		allKilled: killedMutants === results.length,
		taxonomy: {
			observationPayload: {
				total: obsResults.length,
				killed: obsResults.filter((r) => r.killed).length,
			},
			geometryExport: {
				total: geoResults.length,
				killed: geoResults.filter((r) => r.killed).length,
			},
			runtimeSource: {
				countInStage1bPackage: 0,
				coordinatorStage1aPackageCount: 12,
				coordinatorCustody: true,
				note: 'Actual runtime source mutations against the 32 retained Stage 1a modules remain in the separately held coordinator acceptance package (12/12 killed on 91a759909); Stage 1b does not recreate or substitute for that gate.',
			},
		},
		results,
	};
}

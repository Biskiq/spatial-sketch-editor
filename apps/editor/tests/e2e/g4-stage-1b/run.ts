/**
 * G4 Stage 1b · Reproducible end-to-end independent qualification runner.
 *
 * Usage (from repository root):
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-1b/run.ts
 *
 * Writes transient binary `.f32` sidecars into `out/stage-1b/` (gitignored)
 * and committed reproducible JSON evidence into `evidence/`.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectCandidateObservations } from './candidate';
import { buildAllStage1bManifests } from './manifests';
import { runMutationControls } from './mutations';

const here = path.dirname(fileURLToPath(import.meta.url));
const workDir = path.join(here, 'out', 'stage-1b');
const evidenceDir = path.join(here, 'evidence');
const referenceScript = path.join(here, 'reference', 'g4_stage1b_reference.py');
const python = process.env.L0_PYTHON ?? 'python3';

async function main() {
	mkdirSync(workDir, { recursive: true });
	mkdirSync(evidenceDir, { recursive: true });

	console.log('[Stage 1b] 1/4 Evaluating L0 F2 scene manifests through production pipeline...');
	const { summary, scenes } = await buildAllStage1bManifests(workDir);

	console.log('[Stage 1b] 2/4 Collecting candidate observations across W1–W8...');
	const candidate = collectCandidateObservations(scenes);
	const candPath = path.join(workDir, 'candidate-observations.json');
	writeFileSync(candPath, `${JSON.stringify(candidate, null, 2)}\n`, 'utf8');

	console.log('[Stage 1b] 3/4 Running independent Python 3 FP64 physical reference...');
	const refReportPath = path.join(workDir, 'reference-comparison.json');
	execFileSync(
		python,
		['-I', '-B', referenceScript, '--work-dir', workDir, '--out', refReportPath],
		{ stdio: 'inherit' },
	);
	const refReport = JSON.parse(readFileSync(refReportPath, 'utf8')) as {
		readonly totalChecks: number;
		readonly passedChecks: number;
		readonly failedCheckIds: readonly string[];
		readonly allPassed: boolean;
	};

	console.log('[Stage 1b] 4/4 Running 19 discriminating mutation controls (17 observation-payload + 2 geometry-export)...');
	const mutationReport = await runMutationControls({
		workDir,
		referenceScript,
		baseline: candidate,
		pythonBin: python,
	});
	const mutReportPath = path.join(workDir, 'mutation-evidence.json');
	writeFileSync(mutReportPath, `${JSON.stringify(mutationReport, null, 2)}\n`, 'utf8');

	// Copy committed JSON evidence (never binary .f32 sidecars)
	copyFileSync(path.join(workDir, 'l0-manifests.json'), path.join(evidenceDir, 'l0-manifests.json'));
	copyFileSync(candPath, path.join(evidenceDir, 'candidate-observations.json'));
	copyFileSync(refReportPath, path.join(evidenceDir, 'reference-comparison.json'));
	copyFileSync(mutReportPath, path.join(evidenceDir, 'mutation-evidence.json'));

	console.log(
		`[Stage 1b] Complete: ${summary.scenes.length} L0 manifests, ` +
			`${refReport.passedChecks}/${refReport.totalChecks} independent FP64 checks passed, ` +
			`${mutationReport.killedMutants}/${mutationReport.totalMutants} mutants killed.`,
	);
	if (!refReport.allPassed || !mutationReport.allKilled) {
		console.error('[Stage 1b] FAILED:', {
			failedChecks: refReport.failedCheckIds,
			survivingMutants: mutationReport.survivingMutants,
		});
		process.exit(1);
	}
}

await main();

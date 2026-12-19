/**
 * Reproducible CLI entry point for G4 Stage 6b · WS6-measure evidence.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b-ws6-measure/run.ts
 *
 * Writes `docs/qa/g4-stage-6b/ws6-measure/ws6-measure-evidence.json` and prints
 * a concise summary of the principal quantitative findings.
 */
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runWs6MeasureSuite } from '../../lib/render/g4/ws6-measure/experiments';

const outDir = resolve(process.cwd(), process.argv[2] ?? 'docs/qa/g4-stage-6b/ws6-measure');
const fast = process.argv.includes('--fast');

let baselineCommit = '0d4d4131233710d855c3378c96b05e7e2f9232ab';
try {
	baselineCommit = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
} catch {
	// Keep pinned default if git is unavailable
}

const t0 = performance.now();
const report = await runWs6MeasureSuite({
	fast,
	baselineCommit,
	onProgress: (stage) => {
		const dt = ((performance.now() - t0) / 1000).toFixed(1);
		console.error(`[ws6-measure +${dt}s] ${stage}`);
	},
});
const elapsedS = ((performance.now() - t0) / 1000).toFixed(2);

mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, 'ws6-measure-evidence.json');
writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log(`WS6-measure (${report.mode}) completed in ${elapsedS}s -> ${outFile}`);
console.log(
	JSON.stringify(
		{
			mode: report.mode,
			baselineCommit: report.baselineCommit,
			parityMaxAbsDiff: report.calibration.parityWithProduceCausticMaxAbsDiff,
			calibrationUpdates: report.calibration.mUpdates,
			footprintFluxCoverage95: report.calibration.strata.footprintFluxStoreSe.empiricalCoverage95,
			footprintFluxSdToSe: report.calibration.strata.footprintFluxStoreSe.sdToRmsSeRatio,
			footprintFluxAD_A2: report.calibration.strata.footprintFluxStoreSe.andersonDarling.statisticA2,
			perUpdateFluxPassRate: report.calibration.perUpdateFootprintFluxGatePassRate,
			b16FootprintSeRatio: report.calibration.b16CorrelationFactor.footprintTrueToNaiveSeRatio,
			rL1Ratio: report.calibration.l1VarianceDiagnostic.ratioR_L1,
		},
		null,
		2,
	),
);

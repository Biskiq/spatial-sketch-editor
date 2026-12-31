#!/usr/bin/env node
/**
 * CLI runner for G4 independent FP64 mathematical & physical correctness witnesses.
 *
 *   node tools/qualification/witnesses/run.mjs [--only=<substr,...>] [--tier=production-adapter|illustrative-oracle] [--json]
 */
import { runAllWitnesses } from './physics-witnesses.mjs';

const flags = Object.fromEntries(
	process.argv
		.slice(2)
		.filter((a) => a.startsWith('--'))
		.map((a) => {
			const [k, ...v] = a.slice(2).split('=');
			return [k, v.length ? v.join('=') : true];
		}),
);
const only =
	typeof flags.only === 'string'
		? flags.only
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean)
		: null;
const tier = typeof flags.tier === 'string' ? flags.tier : null;
const report = runAllWitnesses({ only, tier });

if (flags.json) {
	console.log(JSON.stringify(report, null, 2));
} else {
	console.log(
		`G4 Independent Witnesses · ${report.passed}/${report.total} passed (${report.productionAdapters} production-adapter, ${report.illustrativeOracles} illustrative-oracle) in ${report.elapsedMs} ms`,
	);
	for (const r of report.results) {
		console.log(
			`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.id.padEnd(28)} [${r.tier.padEnd(19)}] (${r.elapsedMs.toFixed(1)} ms)  [${r.checkpoints.join(', ')}]`,
		);
	}
}
process.exitCode = report.failed > 0 || report.total === 0 ? 1 : 0;

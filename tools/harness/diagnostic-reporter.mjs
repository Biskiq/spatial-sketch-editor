/**
 * Per-file collection diagnostics for the evidence manifest.
 *
 * Vitest's JSON report starts its file window after the module has been
 * imported, so on its own it cannot separate collection from execution. The
 * reporter API exposes the module diagnostic, which is the only measured split
 * of environment, prepare, collect, setup and test time.
 */
import { writeFileSync } from 'node:fs';

export default class HarnessDiagnosticReporter {
	constructor() {
		this.entries = {};
	}

	onTestModuleEnd(testModule) {
		const diagnostic = testModule.diagnostic?.();
		if (!diagnostic) return;
		this.entries[testModule.moduleId] = {
			environmentSetupMs: diagnostic.environmentSetupDuration,
			prepareMs: diagnostic.prepareDuration,
			collectMs: diagnostic.collectDuration,
			setupMs: diagnostic.setupDuration,
			moduleDurationMs: diagnostic.duration,
		};
	}

	onTestRunEnd() {
		const output = process.env.HARNESS_DIAGNOSTICS_OUT;
		if (output) writeFileSync(output, JSON.stringify(this.entries));
	}
}

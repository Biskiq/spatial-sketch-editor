/**
 * The merge-gate contract, in one place.
 *
 * The workflow, the artifact producer, the evidence checker and the report
 * engine all read this list, so a suite cannot be required by one and invented
 * by another. Adding a suite here makes it required: a run that misses its
 * manifest is rejected instead of reading green.
 *
 * The editor Vitest population is split into three disjoint lanes by filename
 * and CI runs those lanes instead of `npm test` plus the lanes again. Every
 * `*.arch.test.ts` and `*.heavy.test.ts` belongs to its lane and everything else
 * is fast, so a relocated suite is collected without a registry edit. `npm test`
 * stays the complete local suite and is never narrowed. Running the full suite
 * in the matrix as well would execute every arch and heavy test a second time
 * without adding coverage.
 *
 * `kind` decides how completion is proven:
 *
 *  command exits 0; no artifact beyond the recorded exit code
 *  vitest a real Vitest JSON report plus a case manifest
 *  tap node:test TAP totals (the DB-backed API contract), zero skips
 *
 * `group` lets homogeneous short suites share one checkout and install. The
 * group still runs each suite through `run-suite.mjs` and the evidence checker
 * still requires every suite's own manifest, so grouping removes setup cost
 * without weakening the contract.
 */

export const SUITES = [
	{
		name: 'npm run check',
		kind: 'command',
		script: 'check',
		slug: 'check',
		group: 'editor and package checks',
		groupSlug: 'checks',
	},
	{
		name: 'npm run test:arch',
		kind: 'vitest',
		args: ['npx', 'vitest', 'run', '--mode', 'arch'],
		slug: 'test-arch',
		lane: 'arch',
	},
	{
		name: 'npm run test:fast',
		kind: 'vitest',
		args: ['npx', 'vitest', 'run', '--mode', 'fast'],
		slug: 'test-fast',
		lane: 'fast',
	},
	{
		name: 'npm run test:heavy',
		kind: 'vitest',
		args: ['npx', 'vitest', 'run', '--mode', 'heavy'],
		slug: 'test-heavy',
		lane: 'heavy',
	},
	{
		name: 'npm run test:cohort',
		kind: 'vitest',
		args: ['npx', 'vitest', 'run', '--config', 'apps/editor/vitest.cohort.config.ts'],
		// The audit must not benefit from shared isolation: it runs the same
		// files with isolation on, so a shared-mode pass is never its only
		// evidence.
		auditArgs: ['npx', 'vitest', 'run', '--config', 'apps/editor/vitest.cohort-isolated.config.ts'],
		slug: 'test-cohort',
		lane: 'cohort',
	},
	{ name: 'npm run build', kind: 'command', script: 'build', slug: 'build' },
	{
		name: 'npm run check:api',
		kind: 'command',
		script: 'check:api',
		slug: 'check-api',
		group: 'editor and package checks',
		groupSlug: 'checks',
	},
	{
		name: 'npm run test:api',
		kind: 'tap',
		script: 'test:api',
		slug: 'test-api',
		needsDb: true,
	},
	{
		name: 'npm run check:camera-core',
		kind: 'command',
		script: 'check:camera-core',
		slug: 'check-camera-core',
		group: 'editor and package checks',
		groupSlug: 'checks',
	},
	{
		name: 'npm run check:layout-core',
		kind: 'command',
		script: 'check:layout-core',
		slug: 'check-layout-core',
		group: 'editor and package checks',
		groupSlug: 'checks',
	},
	{
		name: 'npm run check:geometry-core',
		kind: 'command',
		script: 'check:geometry-core',
		slug: 'check-geometry-core',
		group: 'editor and package checks',
		groupSlug: 'checks',
	},
	{
		name: 'npm run check:project-model',
		kind: 'command',
		script: 'check:project-model',
		slug: 'check-project-model',
		group: 'editor and package checks',
		groupSlug: 'checks',
	},
	// Standalone producers run with the static job rather than in the matrix.
	// Postsubmit certifies every obligation, so a suite that no job executed
	// could never complete its accounting. They keep their own manifest and
	// exact case list; the static job uploads them beside the lint result.
	{
		name: 'npm run test:tooling',
		kind: 'vitest',
		args: ['npx', 'vitest', 'run', '--config', 'apps/editor/vitest.tooling.config.ts'],
		slug: 'test-tooling',
		lane: 'tooling',
		standalone: true,
	},
	{
		name: 'docs-check',
		kind: 'command',
		script: 'check:docs',
		slug: 'docs-check',
		lane: 'docs',
		standalone: true,
	},
];

/** Every suite the gate and the report can require. */
export const REQUIRED_SUITES = SUITES.map((suite) => suite.name);

export function requiredSuites(profile, { heavy = false, api = false } = {}) {
	if (profile === 'full') return REQUIRED_SUITES;
	if (profile === 'minimal') return [];
	if (profile === 'lean') {
		return REQUIRED_SUITES.filter((name) => {
			if (name === 'npm run test:heavy') return heavy;
			if (name === 'npm run test:api') return api;
			return true;
		});
	}
	throw new Error(`unknown verification profile: ${profile}`);
}

export const VITEST_SUITES = SUITES.filter((suite) => suite.kind === 'vitest').map(
	(suite) => suite.name,
);

export const TAP_SUITES = SUITES.filter((suite) => suite.kind === 'tap').map((suite) => suite.name);

export const COMMAND_SUITES = SUITES.filter((suite) => suite.kind === 'command').map(
	(suite) => suite.name,
);

/** How a production provenance record's command must start. */
export function expectedCommand(suite) {
	if (suite.kind === 'vitest') return suite.args.join(' ');
	return `npm run ${suite.script}`;
}

/** @param {string} name */
export function suiteFor(name) {
	const suite = SUITES.find((entry) => entry.name === name);
	if (!suite) throw new Error(`${name} is not part of the merge-gate contract`);
	return suite;
}

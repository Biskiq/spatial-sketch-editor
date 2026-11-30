// Inner-loop lane: the full suite minus the arch and heavy lanes.
//
// Membership is the filename suffix alone: `*.arch.test.ts` and
// `*.heavy.test.ts` belong to their lanes, everything else is fast.
import { configDefaults, defineConfig } from 'vitest/config';

import { ISOLATION_COHORT } from './tests/helpers/isolation-cohort';
import { ALL_TESTS_INCLUDE, svelteTestSetup } from './vitest.shared';

export default defineConfig({
	...svelteTestSetup,
	test: {
		include: ALL_TESTS_INCLUDE,
		setupFiles: ['./tests/helpers/editor-cwd.ts'],
		// The audited shared-isolation files run in their own cohort lane, so
		// every file still executes exactly once.
		exclude: [
			...configDefaults.exclude,
			'tests/**/*.arch.test.ts',
			'tests/**/*.heavy.test.ts',
			...ISOLATION_COHORT
		],
		environment: 'node'
	}
});

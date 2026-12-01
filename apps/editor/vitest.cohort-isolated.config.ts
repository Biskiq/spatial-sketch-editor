// The audit's isolated cohort lane.
//
// The cohort exists to save module-graph setup, which is exactly the
// optimization the daily audit must not benefit from. The audit runs the same
// files with isolation on, so a shared-mode pass can never be the only evidence
// that the cohort is sound.
import { defineConfig } from 'vitest/config';

import { ISOLATION_COHORT } from './tests/helpers/isolation-cohort';
import { svelteTestSetup } from './vitest.shared';

export default defineConfig({
	...svelteTestSetup,
	root: import.meta.dirname,
	test: {
		name: 'editor-cohort-audit',
		include: [...ISOLATION_COHORT],
		setupFiles: ['./tests/helpers/editor-cwd.ts'],
		environment: 'node',
		isolate: true,
		pool: 'forks',
		sequence: { shuffle: false }
	}
});

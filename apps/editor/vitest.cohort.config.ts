// Shared-isolation cohort: the audited pure Node files that pass with one
// module graph. `singleFork` is what makes `isolate: false` save the module
// graph rather than merely the per-file environment; the shuffle seed is
// explicit so a run is reproducible and the evidence names it.
import { defineConfig } from 'vitest/config';

import { ISOLATION_COHORT } from './tests/helpers/isolation-cohort';
import { svelteTestSetup } from './vitest.shared';

export default defineConfig({
	...svelteTestSetup,
	root: import.meta.dirname,
	test: {
		name: 'editor-cohort',
		include: [...ISOLATION_COHORT],
		setupFiles: ['./tests/helpers/editor-cwd.ts'],
		environment: 'node',
		isolate: false,
		pool: 'forks',
		poolOptions: { forks: { singleFork: true } },
		sequence: {
			shuffle: true,
			seed: Number(process.env.VITEST_SEED) || 1
		}
	}
});

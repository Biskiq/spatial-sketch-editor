// Tooling lane: documentation references and repository tooling tests.
//
// These files prove repository tooling, not the editor runtime, so they run
// outside `test:fast`, `test:arch` and `test:heavy`. The static CI job runs
// them after lint on ready pull requests, merge groups and dispatches.
//
// The include pattern is repository-relative and the setup file is absolute so
// the same config works from the workspace script (`cwd` is `apps/editor`) and
// from the repository root.
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

import { LANE_TEST_TIMEOUT_MS } from '../../tools/ci/test-budgets.mjs';
import { svelteTestSetup } from './vitest.shared';

export default defineConfig({
	...svelteTestSetup,
	test: {
		include: ['**/tooling-tests/**/*.test.ts'],
		setupFiles: [fileURLToPath(new URL('./tests/helpers/editor-cwd.ts', import.meta.url))],
		environment: 'node',
		testTimeout: LANE_TEST_TIMEOUT_MS
	}
});

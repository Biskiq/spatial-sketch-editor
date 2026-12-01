// Tooling lane: documentation references and performance-tooling tests.
//
// These files prove repository tooling, not the editor runtime, so they run
// outside `test:fast`, `test:arch` and `test:heavy`. The static CI job runs
// them with the lint step.
//
// The include pattern is repository-relative and the setup file is absolute so
// the same config works from the workspace script (`cwd` is `apps/editor`) and
// from the merge gate (`cwd` is the repository root). The suite must produce
// one manifest from either entry point.
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

import { svelteTestSetup } from './vitest.shared';

export default defineConfig({
	...svelteTestSetup,
	test: {
		include: ['**/tooling-tests/**/*.test.ts'],
		setupFiles: [fileURLToPath(new URL('./tests/helpers/editor-cwd.ts', import.meta.url))],
		environment: 'node'
	}
});

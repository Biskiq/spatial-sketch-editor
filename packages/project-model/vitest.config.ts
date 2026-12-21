import { defineConfig } from 'vitest/config';

import { LANE_TEST_TIMEOUT_MS } from '../../tools/ci/test-budgets.mjs';

export default defineConfig({
	test: {
		include: ['tests/**/*.test.ts'],
		environment: 'node',
		passWithNoTests: true,
		testTimeout: LANE_TEST_TIMEOUT_MS
	}
});

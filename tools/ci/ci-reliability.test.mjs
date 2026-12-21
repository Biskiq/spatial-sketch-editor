import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { LANE_TEST_TIMEOUT_MS } from './test-budgets.mjs';

const CONFIGS = [
	'vitest.config.ts',
	'apps/editor/vitest.config.ts',
	'apps/editor/vitest.fast.config.ts',
	'apps/editor/vitest.arch.config.ts',
	'apps/editor/vitest.heavy.config.ts',
	'apps/editor/vitest.tooling.config.ts',
	'packages/camera-core/vitest.config.ts',
	'packages/geometry-core/vitest.config.ts',
	'packages/layout-core/vitest.config.ts',
	'packages/project-model/vitest.config.ts',
];

test('the shared lane budget keeps CI margin above the 5 s Vitest default', () => {
	assert.equal(Number.isInteger(LANE_TEST_TIMEOUT_MS), true);
	assert.ok(
		LANE_TEST_TIMEOUT_MS >= 30_000,
		`lane budget ${LANE_TEST_TIMEOUT_MS} ms is below the 30 s CI margin`,
	);
});

test('every Vitest project applies the shared lane test budget', () => {
	for (const file of CONFIGS) {
		const configPath = fileURLToPath(new URL(`../../${file}`, import.meta.url));
		const source = readFileSync(configPath, 'utf8');
		const importPath = /from ['"]([^'"]*test-budgets\.mjs)['"]/.exec(source)?.[1];
		assert.ok(importPath, `${file} must import the shared test budget`);
		assert.equal(
			existsSync(resolve(dirname(configPath), importPath)),
			true,
			`${file} must resolve its shared budget import (${importPath})`,
		);
		assert.match(
			source,
			/testTimeout:\s*LANE_TEST_TIMEOUT_MS\b/,
			`${file} must set testTimeout to LANE_TEST_TIMEOUT_MS`,
		);
		assert.doesNotMatch(source, /retry:\s*[1-9]/, `${file} must not add test retries`);
	}
});

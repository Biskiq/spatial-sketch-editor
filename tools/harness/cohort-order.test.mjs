/**
 * Negative control for the shared-isolation admission rule.
 *
 * A planted pair of test files shares a module. Each asserts the state is
 * pristine before touching it, so whichever order a shuffled shared run picks,
 * the second file fails. Under isolation each file gets its own module graph and
 * both pass. This is what "a planted order-dependent test fails in shuffled
 * shared mode" means: the cohort cannot hide order dependence behind a fixed
 * declaration order.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const VITEST = join(process.cwd(), 'node_modules/vitest/vitest.mjs');

function project() {
	// Inside the repository and gitignored, so the planted files resolve the
	// repository's vitest module exactly as the real suites do.
	mkdirSync(join(process.cwd(), '.harness'), { recursive: true });
	const root = mkdtempSync(join(process.cwd(), '.harness', 'cohort-order-'));
	writeFileSync(join(root, 'shared.ts'), 'export const state = { touched: false };\n');
	writeFileSync(
		join(root, 'a.test.ts'),
		"import { expect, it } from 'vitest';\nimport { state } from './shared';\nit('a sees a pristine module', () => { expect(state.touched).toBe(false); state.touched = true; });\n",
	);
	writeFileSync(
		join(root, 'b.test.ts'),
		"import { expect, it } from 'vitest';\nimport { state } from './shared';\nit('b sees a pristine module', () => { expect(state.touched).toBe(false); state.touched = true; });\n",
	);
	const config = (isolate) => ({
		test: {
			root,
			include: ['*.test.ts'],
			environment: 'node',
			isolate,
			pool: 'forks',
			poolOptions: { forks: { singleFork: true } },
			sequence: { shuffle: true, seed: 7 },
		},
	});
	writeFileSync(
		join(root, 'vitest.shared.config.ts'),
		`export default ${JSON.stringify(config(false))};\n`,
	);
	writeFileSync(
		join(root, 'vitest.isolated.config.ts'),
		`export default ${JSON.stringify(config(true))};\n`,
	);
	return root;
}

function run(root, config) {
	return spawnSync(process.execPath, [VITEST, 'run', '--config', join(root, config)], {
		encoding: 'utf8',
		env: { ...process.env, CI: '1' },
	});
}

test('an order-dependent pair fails shared and passes isolated', () => {
	const root = project();
	try {
		const shared = run(root, 'vitest.shared.config.ts');
		assert.notEqual(shared.status, 0, 'the shared run must expose the order dependence');
		assert.match(
			`${shared.stdout}${shared.stderr}`,
			/a sees a pristine module|b sees a pristine module/,
		);
		const isolated = run(root, 'vitest.isolated.config.ts');
		assert.equal(isolated.status, 0, `${isolated.stdout}${isolated.stderr}`);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

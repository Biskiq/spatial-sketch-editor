import assert from 'node:assert/strict';
import test from 'node:test';

import { classify } from './classify.mjs';

const DOCS_ONLY = { docs_only: true, run_editor: false, run_api: false, run_heavy: false };
const FULL = { docs_only: false, run_editor: true, run_api: true, run_heavy: true };

test('non-runtime allowlist includes docs, prototypes, agents and config-only files', () => {
	assert.deepEqual(
		classify([
			'docs/plans/lean-engineering/README.md',
			'broad-research/repository-context-evidence.md',
			'prototypes/p3-vellum/README.md',
			'.agents/skills/browser-hygiene/SKILL.md',
			'.claude/settings.json',
			'.git-blame-ignore-revs',
			'README.md',
			'AGENTS.md',
			'apps/api/AGENTS.md',
		]),
		DOCS_ONLY,
	);
	assert.deepEqual(classify(['docs/removed-plan.md']), DOCS_ONLY);
});

test('isolated prototype changes route to the documentation check', () => {
	for (const path of [
		'prototypes/appearance-ux/shared/measure.js',
		'prototypes/p3-vellum/src/App.tsx',
		'prototypes/native-form-lab/tests/model.test.ts',
	]) {
		assert.deepEqual(classify([path]), DOCS_ONLY, path);
	}
	assert.deepEqual(
		classify(['prototypes/appearance-ux/shared/measure.js', 'prototypes/p3-vellum/README.md']),
		DOCS_ONLY,
	);
});

test('editor heavy owners run editor and heavy but not API', () => {
	for (const path of [
		'apps/editor/src/lib/layout/a.ts',
		'apps/editor/src/lib/content/a.ts',
		'apps/editor/src/lib/render/a.ts',
		'apps/editor/tests/lib/render/diffuse/x.heavy.test.ts',
		'apps/editor/tests/helpers/foo.ts',
		'apps/editor/tests/kit/foo.ts',
		'apps/editor/package.json',
		'apps/editor/vitest.fast.config.ts',
	]) {
		assert.deepEqual(
			classify([path]),
			{ docs_only: false, run_editor: true, run_api: false, run_heavy: true },
			path,
		);
	}
});

test('package heavy owners and fail-closed paths run every lane', () => {
	for (const path of [
		'packages/layout-core/src/a.ts',
		'packages/camera-core/src/a.ts',
		'packages/geometry-core/src/a.ts',
		'packages/project-model/src/a.ts',
		'package.json',
		'package-lock.json',
		'tsconfig.json',
		'vitest.config.ts',
		'biome.json',
		'.github/workflows/ci.yml',
		'tools/ci/classify.mjs',
		'unknown.txt',
	]) {
		assert.deepEqual(classify([path]), FULL, path);
	}
});

test('confined authoring, routes, experience, platform and visitor paths skip heavy', () => {
	for (const path of [
		'apps/editor/src/lib/authoring/a.ts',
		'apps/editor/src/routes/+page.svelte',
		'apps/editor/src/lib/experience/a.ts',
		'apps/editor/src/lib/platform/a.ts',
		'apps/editor/src/lib/visitor/a.ts',
	]) {
		assert.deepEqual(
			classify([path]),
			{ docs_only: false, run_editor: true, run_api: false, run_heavy: false },
			path,
		);
	}
});

test('confined non-heavy unit tests skip heavy', () => {
	for (const path of [
		'apps/editor/tests/lib/authoring/a.test.ts',
		'apps/editor/tests/lib/experience/a.test.ts',
		'apps/editor/tests/lib/platform/a.test.ts',
		'apps/editor/tests/lib/visitor/a.test.ts',
	]) {
		assert.deepEqual(
			classify([path]),
			{ docs_only: false, run_editor: true, run_api: false, run_heavy: false },
			path,
		);
	}
});

test('heavy tests under confined prefixes still run heavy', () => {
	for (const path of [
		'apps/editor/tests/lib/authoring/a.heavy.test.ts',
		'apps/editor/tests/lib/experience/a.heavy.test.ts',
		'apps/editor/tests/lib/platform/a.heavy.test.ts',
		'apps/editor/tests/lib/visitor/a.heavy.test.ts',
	]) {
		assert.deepEqual(
			classify([path]),
			{ docs_only: false, run_editor: true, run_api: false, run_heavy: true },
			path,
		);
	}
});

test('API paths route only the API lane and skip heavy', () => {
	assert.deepEqual(classify(['apps/api/src/a.ts']), {
		docs_only: false,
		run_editor: false,
		run_api: true,
		run_heavy: false,
	});
});

test('packages route both editor and API lanes', () => {
	assert.deepEqual(classify(['packages/tsconfig/base.json']), FULL);
});

test('mixed documentation and code is not docs-only', () => {
	assert.deepEqual(classify(['docs/a.md', 'apps/editor/src/lib/authoring/a.ts']), {
		docs_only: false,
		run_editor: true,
		run_api: false,
		run_heavy: false,
	});
});

test('an empty delta fails closed', () => {
	assert.deepEqual(classify([]), FULL);
});

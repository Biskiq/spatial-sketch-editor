import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { overlayVerifier, verifierDelta } from './overlay.mjs';
import { commit, scratchRepository } from './scratch.mjs';

test('base policy detects and overlays changed, deleted and added verifier files', (t) => {
	const repo = scratchRepository();
	t.after(repo.remove);
	const { root, head } = repo;
	const base = commit(root, { 'tools/remove-me.txt': 'base only\n' }, 'base verifier fixture');
	const originalPackage = readFileSync(join(root, 'package.json'), 'utf8');
	const candidate = commit(
		root,
		{
			'tools/remove-me.txt': null,
			'tools/added.txt': 'candidate verifier only\n',
			'package.json': JSON.stringify({ name: 'candidate' }),
			'src/value.ts': 'export const value = 2;\n',
		},
		'change the verifier and application',
	);
	assert.equal(verifierDelta(root, base, candidate), true);
	overlayVerifier(root, base, candidate);
	assert.equal(head(), candidate);
	assert.equal(readFileSync(join(root, 'package.json'), 'utf8'), originalPackage);
	assert.equal(readFileSync(join(root, 'tools/remove-me.txt'), 'utf8'), 'base only\n');
	assert.equal(existsSync(join(root, 'tools/added.txt')), false);
	assert.match(readFileSync(join(root, 'src/value.ts'), 'utf8'), /value = 2/);
});

test('a lockfile or toolchain change dispatches audit without marking application code as verifier tooling', (t) => {
	const repo = scratchRepository();
	t.after(repo.remove);
	const { root, head } = repo;
	const base = head();
	const app = commit(root, { 'src/value.ts': 'export const value = 2;\n' }, 'application');
	const lock = commit(root, { 'package-lock.json': '{}\n' }, 'lockfile');
	const toolchain = commit(root, { '.node-version': '22\n' }, 'toolchain');
	assert.equal(verifierDelta(root, base, app, { audit: true }), false);
	assert.equal(verifierDelta(root, app, lock), false);
	assert.equal(verifierDelta(root, app, lock, { audit: true }), true);
	assert.equal(verifierDelta(root, lock, toolchain, { audit: true }), true);
});

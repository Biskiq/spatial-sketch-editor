/** Use the base's verifier paths over the candidate's application and tests. */
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { matchesAny } from './canonical.mjs';
import { committedManifest } from './manifest.mjs';
import { changedPaths } from './planner.mjs';
import { committedEntries } from './snapshot.mjs';

const LOCK_OR_TOOLCHAIN =
	/(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|\.npmrc|\.node-version|\.nvmrc|\.tool-versions)$/;

export function verifierDelta(root, base, head, { audit = false } = {}) {
	const basePaths = committedManifest(root, base).verifierPaths;
	const paths = audit ? [...basePaths, ...committedManifest(root, head).verifierPaths] : basePaths;
	return changedPaths(root, base, head).some(({ path, from }) =>
		[path, from].some(
			(name) => name && (matchesAny(name, paths) || (audit && LOCK_OR_TOOLCHAIN.test(name))),
		),
	);
}

export function overlayVerifier(root, base, head) {
	const patterns = committedManifest(root, base).verifierPaths;
	const { entries } = committedEntries(root, base);
	const basePaths = new Set(
		entries.map(({ path }) => path).filter((path) => matchesAny(path, patterns)),
	);
	for (const { path } of committedEntries(root, head).entries) {
		if (!basePaths.has(path) && matchesAny(path, patterns))
			rmSync(join(root, path), { force: true });
	}
	const paths = [...basePaths];
	if (paths.length) {
		execFileSync(
			'git',
			[
				'--literal-pathspecs',
				'restore',
				'--source',
				base,
				'--worktree',
				'--pathspec-from-file=-',
				'--pathspec-file-nul',
			],
			{
				cwd: root,
				input: `${paths.join('\0')}\0`,
				stdio: ['pipe', 'inherit', 'inherit'],
			},
		);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [, , command, base, head] = process.argv;
	if (command === 'apply') overlayVerifier(process.cwd(), base, head);
	else if (command === 'detect' || command === 'audit') {
		console.log(
			verifierDelta(process.cwd(), base, head, { audit: command === 'audit' }) ? '1' : '0',
		);
	} else throw new Error('usage: overlay.mjs detect|apply|audit BASE HEAD');
}

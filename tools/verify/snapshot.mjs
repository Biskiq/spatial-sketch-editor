/**
 * Snapshot, verifier and computation identities.
 *
 * An obligation answers what must be proven. A computation answers which
 * execution produced a result. A certification answers whether a candidate may
 * land. This module builds the computation side only; it never decides an
 * obligation and never publishes a status.
 *
 * The exact candidate tree is the input root. A projected tree removes the
 * documentation class for obligations that declare `readsDocs: false`; the
 * projection is verifier code and is proven by the deletion check, not assumed.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	DOCS_PROJECTION,
	SCHEMA_VERSION,
	canonicalJson,
	digest,
	isDocsPath,
	matchesAny,
} from './canonical.mjs';

const SHA = /^[0-9a-f]{40}$/;

export class SnapshotError extends Error {
	constructor(message) {
		super(message);
		this.name = 'SnapshotError';
	}
}

function git(root, ...args) {
	try {
		return execFileSync('git', args, {
			cwd: root,
			encoding: 'utf8',
			maxBuffer: 64 * 1024 * 1024,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
	} catch (error) {
		const detail = `${error.stderr ?? ''}`.trim() || error.message;
		throw new SnapshotError(`git ${args.join(' ')} failed: ${detail}`);
	}
}

export function resolveRevision(root, revision = 'HEAD') {
	const value = git(root, 'rev-parse', '--verify', `${revision}^{commit}`).trim();
	if (!SHA.test(value)) throw new SnapshotError(`unresolvable revision ${revision}`);
	return value;
}

function parseEntries(output) {
	const entries = [];
	for (const record of output.split('\0')) {
		if (record === '') continue;
		const tab = record.indexOf('\t');
		if (tab < 0) throw new SnapshotError('git ls-tree emitted a record without a path');
		const [mode, type, blob] = record.slice(0, tab).split(' ');
		const path = record.slice(tab + 1);
		if (type !== 'blob') {
			throw new SnapshotError(`unsupported ${type} entry ${path}; a tree snapshot cannot bound it`);
		}
		entries.push({ path, mode, blob });
	}
	return entries.sort((a, b) => a.path.localeCompare(b.path));
}

/** Tracked entries of one commit, from git objects rather than the working tree. */
export function committedEntries(root, revision = 'HEAD') {
	const resolved = resolveRevision(root, revision);
	const entries = parseEntries(git(root, 'ls-tree', '-r', '-z', '--full-tree', resolved));
	return { revision: resolved, entries };
}

/**
 * Tracked and untracked working-tree entries for local planning.
 *
 * Local results are never trusted receipts, so a content hash is sufficient
 * here. It is deliberately not comparable to a committed tree digest.
 */
export function worktreeEntries(root) {
	const tracked = git(root, 'ls-files', '-z', '-s').split('\0').filter(Boolean);
	const entries = [];
	const seen = new Set();
	for (const record of tracked) {
		const tab = record.indexOf('\t');
		const [mode, , _blob] = record.slice(0, tab).split(' ');
		const path = record.slice(tab + 1);
		let content;
		try {
			content = readFileSync(join(root, path));
		} catch {
			// A tracked file deleted in the working tree contributes no entry.
			continue;
		}
		entries.push({
			path,
			mode,
			blob: createHash('sha256').update(content).digest('hex'),
		});
		seen.add(path);
	}
	for (const path of git(root, 'ls-files', '-z', '--others', '--exclude-standard')
		.split('\0')
		.filter(Boolean)) {
		if (seen.has(path)) continue;
		let content;
		try {
			content = readFileSync(join(root, path));
		} catch {
			continue;
		}
		entries.push({
			path,
			mode: '100644',
			blob: createHash('sha256').update(content).digest('hex'),
		});
	}
	return entries.sort((a, b) => a.path.localeCompare(b.path));
}

export function treeDigest(entries) {
	return digest(entries.map((entry) => [entry.path, entry.mode, entry.blob]));
}

export function projectedEntries(entries) {
	return entries.filter((entry) => !isDocsPath(entry.path));
}

export function projectedTreeDigest(entries) {
	return treeDigest(projectedEntries(entries));
}

export function inputRoot({ entries, projection = null }) {
	if (projection === null) return { kind: 'tree', digest: treeDigest(entries) };
	return {
		kind: 'projected-tree',
		digest: projectedTreeDigest(entries),
		projection,
	};
}

export function snapshotAt(root, { revision = 'HEAD', worktree = false } = {}) {
	const base = worktree
		? { revision: resolveRevision(root, revision), entries: worktreeEntries(root) }
		: committedEntries(root, revision);
	return {
		schemaVersion: SCHEMA_VERSION,
		kind: 'snapshot',
		repository: repositoryName(root),
		revision: base.revision,
		head: base.revision,
		...inputRoot({ entries: base.entries }),
		tree: inputRoot({ entries: base.entries }),
		projected: {
			projection: DOCS_PROJECTION,
			digest: projectedTreeDigest(base.entries),
		},
		entries: base.entries,
	};
}

export function repositoryName(root) {
	try {
		const remote = git(root, 'config', '--get', 'remote.origin.url').trim();
		const match = /github\.com[:/](?<owner>[^/]+)\/(?<repo>[^/.]+)(?:\.git)?$/.exec(remote);
		return match ? `${match.groups.owner}/${match.groups.repo}` : 'local/repository';
	} catch {
		return 'local/repository';
	}
}

export function fileBlob(entries, path) {
	return entries.find((entry) => entry.path === path)?.blob ?? null;
}

export function manifestFromEntries(entries, path = 'tools/verify/obligations.json') {
	const blob = fileBlob(entries, path);
	if (!blob) throw new SnapshotError(`${path} is absent from the snapshot`);
	// The manifest content is part of the verifier digest, so the digest is
	// computed over the committed blob, not over a working-tree parse.
	return digest({ path, blob });
}

/**
 * The verifier digest: the workflow blob, the harness tree, the engine tree and
 * the obligation manifest, under one policy epoch. Recomputed from git objects
 * at the producing head, never copied from a receipt.
 */
export function verifierDigest({
	entries,
	manifest,
	workflowPath = '.github/workflows/merge-gate.yml',
}) {
	const verifierPaths = manifest.verifierPaths ?? [];
	const selected = entries
		.filter((entry) => entry.path === workflowPath || matchesAny(entry.path, verifierPaths))
		.map((entry) => [entry.path, entry.blob]);
	const manifestPath = manifest.path ?? 'tools/verify/obligations.json';
	// A local, not-yet-committed manifest is hashed from its bytes so `verify
	// plan` works before the first commit. A committed manifest is always taken
	// from the tree; the local digest is never used for admission.
	const manifestBlob = fileBlob(entries, manifestPath) ?? manifest.workingBlob ?? null;
	if (manifestBlob === null) throw new SnapshotError(`${manifestPath} is absent from the snapshot`);
	return {
		schemaVersion: SCHEMA_VERSION,
		kind: 'verifier',
		policyEpoch: manifest.policyEpoch,
		manifestDigest: digest({ path: manifestPath, blob: manifestBlob }),
		digest: digest({
			schemaVersion: SCHEMA_VERSION,
			policyEpoch: manifest.policyEpoch,
			manifest: { path: manifestPath, blob: manifestBlob },
			files: selected,
		}),
	};
}

export function verifierAt(
	root,
	{ revision = 'HEAD', manifestPath = 'tools/verify/obligations.json' } = {},
) {
	const { revision: resolved, entries } = committedEntries(root, revision);
	const manifest = JSON.parse(
		execFileSync('git', ['show', `${resolved}:${manifestPath}`], {
			cwd: root,
			encoding: 'utf8',
			maxBuffer: 32 * 1024 * 1024,
		}),
	);
	manifest.path = manifestPath;
	return { revision: resolved, entries, manifest, verifier: verifierDigest({ entries, manifest }) };
}

/**
 * The configuration inputs of a lane: the Vitest/TypeScript config blobs and the
 * isolation class the lane runs under. Discovery and execution must bind the
 * same configuration, or a config change would silently reuse a stale answer.
 */
export const CONFIG_PATHS = [
	'vitest.config.ts',
	'apps/editor/vitest.config.ts',
	'apps/editor/vitest.fast.config.ts',
	'apps/editor/vitest.arch.config.ts',
	'apps/editor/vitest.heavy.config.ts',
	'apps/editor/vitest.cohort.config.ts',
	'apps/editor/vitest.cohort-isolated.config.ts',
	'apps/editor/vitest.tooling.config.ts',
	'apps/editor/vitest.shared.ts',
	'packages/camera-core/vitest.config.ts',
	'packages/geometry-core/vitest.config.ts',
	'packages/layout-core/vitest.config.ts',
	'packages/project-model/vitest.config.ts',
];

export function configurationDigest(entries) {
	return digest(
		entries
			.filter((entry) => CONFIG_PATHS.includes(entry.path))
			.map((entry) => [entry.path, entry.blob]),
	);
}

/**
 * The isolation class of a lane, without the configuration blobs.
 *
 * Discovery binds this separately from the tree because it decides how cases
 * are registered: the shared cohort is a single shuffled fork, the DB lane is a
 * service, and the rest are isolated forks in the editor's working directory.
 */
export function isolationClass(lane, env = process.env) {
	if (lane === 'cohort') {
		return {
			pool: 'forks',
			isolate: false,
			singleFork: true,
			shuffleSeed: Number(env.VITEST_SEED) || 1,
		};
	}
	if (lane === 'tap') return { postgres: '16', freshService: true };
	if (lane === 'tooling') return { pool: 'forks', isolate: true };
	if (lane === 'fast' || lane === 'arch' || lane === 'heavy') {
		return { pool: 'forks', isolate: true, setup: 'editor-cwd' };
	}
	return {};
}

export function toolchain(entries, root) {
	const lockfile = fileBlob(entries, 'package-lock.json');
	let vitest = null;
	// Read the resolved version from the lockfile, not from an install: the
	// admitting gate job is install-free, and both sides must derive the same
	// toolchain without trusting a receipt.
	try {
		const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
		vitest = lock.packages?.['node_modules/vitest']?.version ?? null;
	} catch {
		// A tree without a lockfile cannot claim a toolchain; the ledger stays null.
	}
	return {
		node: process.version,
		// npm's own version does not change test execution; the lockfile does.
		npm: null,
		lockfile,
		vitest,
	};
}

export function runnerInfo(env = process.env) {
	const platform = env.RUNNER_OS ?? process.platform;
	const arch = env.RUNNER_ARCH ?? process.arch;
	return {
		os: platform.toLowerCase(),
		arch: arch.toLowerCase(),
		image: env.RUNNER_IMAGE ?? env.ImageOS ?? null,
	};
}

const ALLOWED_ENVIRONMENT = ['CI', 'NODE_ENV', 'TZ', 'VITEST_SEED'];

export function environmentGroup(env = process.env) {
	const value = {};
	for (const key of ALLOWED_ENVIRONMENT) if (env[key] !== undefined) value[key] = env[key];
	return value;
}

/**
 * One computation identity.
 *
 * `partition` is null when the result is an aggregate whose membership is
 * proven exactly; shard placement is scheduling, not a semantic input. It is
 * non-null where results depend on the partition (the shared-isolation cohort,
 * whose shuffle seed and module graph are semantic).
 */
export function computationIdentity({
	inputRoot: root,
	command,
	cwd = '.',
	environment = {},
	toolchain: tools,
	runner,
	executor,
	isolation,
	partition = null,
	declaredInputs = null,
}) {
	const value = {
		schemaVersion: SCHEMA_VERSION,
		kind: 'computation',
		inputRoot: root,
		command,
		cwd,
		environment,
		toolchain: tools,
		runner,
		executor,
		isolation,
		partition,
		declaredInputs,
	};
	return { ...value, id: digest(value) };
}

export function certificationIdentity({
	purpose,
	headSha,
	baseSha,
	planDigest,
	verifier,
	policyEpoch,
	obligations,
}) {
	const value = {
		schemaVersion: SCHEMA_VERSION,
		kind: 'certification',
		purpose,
		headSha,
		baseSha,
		planDigest,
		verifierDigest: verifier.digest,
		policyEpoch,
		obligations,
	};
	return { ...value, id: digest(value) };
}

export function receiptDigest(receipt) {
	const { receiptDigest: _ignored, ...rest } = receipt;
	return digest(rest);
}

/** A stable key family for quarantine: one computation, all attempts. */
export function keyFamily(computationId) {
	return digest({ kind: 'computation-family', computationId });
}

export function assertSha(value, label) {
	if (typeof value !== 'string' || !SHA.test(value)) {
		throw new SnapshotError(`${label} is not a full commit SHA`);
	}
	return value;
}

export { canonicalJson };

/**
 * Docker cleanup for one local stack.
 *
 * The runner is injectable so the failure paths are unit-tested without Docker.
 * A nonzero exit is always reported: reset callers keep the persisted state so
 * cleanup can be retried instead of losing the only recovery record.
 */
import { spawnSync } from 'node:child_process';

function defaultDocker(args, { encoding = null } = {}) {
	return spawnSync('docker', args, {
		encoding: encoding ?? undefined,
		stdio: encoding ? ['ignore', 'pipe', 'pipe'] : 'inherit',
	});
}

function failure(label, result) {
	const stderr =
		typeof result?.stderr === 'string' ? result.stderr.trim() : String(result?.stderr ?? '').trim();
	return new Error(
		`${label} failed with exit ${String(result?.status)}${stderr ? `: ${stderr}` : ''}`,
	);
}

function checked(exec, args, label, options) {
	const result = exec(args, options);
	if (result?.error) throw new Error(`${label} could not run: ${result.error.message}`);
	if (result?.status !== 0) throw failure(label, result);
	return result;
}

function containerIds(stack, exec, all) {
	const listed = checked(
		exec,
		['ps', ...(all ? ['-aq'] : ['-q']), '--filter', `label=com.docker.compose.project=${stack}`],
		'docker ps',
		{ encoding: 'utf8' },
	);
	return String(listed.stdout ?? '')
		.split(/\s+/)
		.filter(Boolean);
}

/** Remove every container, running or stopped; named volumes are untouched. */
export function removeProjectContainers(stack, exec = defaultDocker) {
	const ids = containerIds(stack, exec, true);
	if (ids.length === 0) return 0;
	checked(exec, ['rm', '-f', ...ids], 'docker rm');
	return ids.length;
}

/**
 * Remove the two project-scoped volumes. Listing first keeps a missing volume
 * idempotent while still surfacing a real daemon or in-use failure.
 */
export function removeProjectVolumes(stack, exec = defaultDocker) {
	const listed = checked(exec, ['volume', 'ls', '-q'], 'docker volume ls', { encoding: 'utf8' });
	const existing = new Set(
		String(listed.stdout ?? '')
			.split(/\s+/)
			.filter(Boolean),
	);
	const names = [`${stack}_pgdata`, `${stack}_s3data`].filter((name) => existing.has(name));
	if (names.length === 0) return;
	checked(exec, ['volume', 'rm', ...names], 'docker volume rm');
}

const LOCAL_STACK = /^biskiq-dev-[0-9a-f]{8}$/;
const LOCAL_VOLUME = /^(biskiq-dev-[0-9a-f]{8})_(?:pgdata|s3data)$/;

function lines(result) {
	return String(result.stdout ?? '')
		.split(/\s+/)
		.filter(Boolean);
}

/**
 * Every per-worktree stack Docker still holds, found by its containers or its
 * volumes, so a stack whose containers were already removed is still listed.
 */
export function listLocalStacks(exec = defaultDocker) {
	const stacks = new Set();
	const projects = checked(
		exec,
		['ps', '-a', '--format', '{{.Label "com.docker.compose.project"}}'],
		'docker ps',
		{ encoding: 'utf8' },
	);
	for (const name of lines(projects)) if (LOCAL_STACK.test(name)) stacks.add(name);
	const volumes = checked(exec, ['volume', 'ls', '-q'], 'docker volume ls', { encoding: 'utf8' });
	for (const name of lines(volumes)) {
		const match = LOCAL_VOLUME.exec(name);
		if (match) stacks.add(match[1]);
	}
	return [...stacks].sort();
}

/** Stacks whose worktree is no longer registered with Git. */
export function orphanStacks(stacks, liveStacks) {
	const live = new Set(liveStacks);
	return stacks.filter((stack) => !live.has(stack));
}

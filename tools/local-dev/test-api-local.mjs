#!/usr/bin/env node
/**
 * Run the API contract suite against the PostgreSQL owned by `dev:local`.
 *
 * Reads the worktree-local `.local/dev-stack.json` state, checks that the
 * database port accepts TCP connections (port reachability, not a Postgres
 * query check), and runs the API tests with the loopback stack environment.
 * It never reads `.env` or a deployed value. Extra arguments are focused API
 * test file paths, run through `vite-node` after one API build.
 */
import { spawnSync } from 'node:child_process';
import { createConnection } from 'node:net';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildStackEnv, loadExistingState } from './stack.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

export function portOpen(port, host = '127.0.0.1') {
	return new Promise((resolveOpen) => {
		const socket = createConnection({ host, port });
		let settled = false;
		const finish = (open) => {
			if (settled) return;
			settled = true;
			socket.destroy();
			resolveOpen(open);
		};
		socket.setTimeout(2_000);
		socket.once('connect', () => finish(true));
		socket.once('timeout', () => finish(false));
		socket.once('error', () => finish(false));
	});
}

function focusedFile(arg, repoRoot, apiDir) {
	if (arg.startsWith('-')) {
		throw new Error(`test:api:local accepts test file paths, not options: ${arg}`);
	}
	const candidate = resolve(repoRoot, arg);
	const inside = relative(apiDir, candidate);
	return inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)
		? inside
		: arg;
}

/**
 * Plan commands without spawning anything. No arguments keep the full
 * `npm run test:api` path. File arguments build the API once and run each file
 * in its own `vite-node` process from `apps/api`, because vite-node executes
 * only one entry file per invocation. Both `tests/<file>.test.mjs` and
 * root-relative `apps/api/tests/<file>.test.mjs` paths work.
 */
export function apiTestJobs(extraArgs = [], repoRoot = REPO_ROOT) {
	const root = resolve(repoRoot);
	const apiDir = resolve(root, 'apps/api');
	const viteNode = resolve(root, 'node_modules/vite-node/vite-node.mjs');
	if (extraArgs.length === 0) {
		return [{ command: NPM, args: ['run', 'test:api'], cwd: root }];
	}
	const files = extraArgs.map((arg) => focusedFile(arg, root, apiDir));
	return [
		{ command: NPM, args: ['run', 'build', '-w', '@biskiq/api'], cwd: root },
		...files.map((file) => ({
			command: process.execPath,
			args: [viteNode, file],
			cwd: apiDir,
		})),
	];
}

async function main() {
	const state = await loadExistingState(REPO_ROOT);
	if (!state) {
		throw new Error(
			'No local stack state (.local/dev-stack.json). Run npm run dev:local first to start its PostgreSQL.',
		);
	}
	if (!(await portOpen(state.ports.db))) {
		throw new Error(
			`Local PostgreSQL port is not open on 127.0.0.1:${state.ports.db}. Run npm run dev:local first.`,
		);
	}
	const jobs = apiTestJobs(process.argv.slice(2));
	const env = buildStackEnv(state);
	for (const job of jobs) {
		const result = spawnSync(job.command, job.args, {
			cwd: job.cwd,
			env,
			stdio: 'inherit',
		});
		if (result.error) {
			throw new Error(`local API test command could not run: ${result.error.message}`);
		}
		if (result.status !== 0) {
			process.exitCode = result.status ?? 1;
			return;
		}
	}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	try {
		await main();
	} catch (error) {
		console.error(
			`[local test] ${error instanceof Error ? error.message : 'local API test failed'}`,
		);
		process.exitCode = 1;
	}
}

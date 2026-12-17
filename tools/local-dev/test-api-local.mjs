#!/usr/bin/env node
/**
 * Run the API contract suite against the PostgreSQL owned by `dev:local`.
 *
 * Reads the worktree-local `.local/dev-stack.json` state, checks that the
 * database port accepts connections, and runs `npm run test:api` with the
 * loopback stack environment. It never reads `.env` or a deployed value.
 */
import { spawnSync } from 'node:child_process';
import { createConnection } from 'node:net';
import { resolve } from 'node:path';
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

async function main() {
	const state = await loadExistingState(REPO_ROOT);
	if (!state) {
		throw new Error(
			'No local stack state (.local/dev-stack.json). Run npm run dev:local first to start its PostgreSQL.',
		);
	}
	if (!(await portOpen(state.ports.db))) {
		throw new Error(
			`Local PostgreSQL is not reachable on 127.0.0.1:${state.ports.db}. Run npm run dev:local first.`,
		);
	}
	const result = spawnSync(NPM, ['run', 'test:api'], {
		cwd: REPO_ROOT,
		env: buildStackEnv(state),
		stdio: 'inherit',
	});
	if (result.error) throw new Error(`npm run test:api could not run: ${result.error.message}`);
	if (result.status !== 0) process.exitCode = result.status ?? 1;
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

#!/usr/bin/env node
/**
 * Thin Vitest wrapper on local admission.
 *
 * Requests one machine slot, passes the granted count to Vitest as
 * `--maxWorkers`, and releases the slot when the run ends. This replaces the
 * informal "one Vitest group at a time" convention with enforced admission.
 *
 *   npm run test:admitted -- run --mode fast
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';

import { acquire, ensureService, release } from './client.mjs';

const args = process.argv.slice(2);
if (args.length === 0) {
	console.error('test:admitted: pass Vitest arguments, for example: run --mode fast');
	process.exit(2);
}

const modeIndex = args.indexOf('--mode');
const mode = modeIndex >= 0 ? args[modeIndex + 1] : null;
const requestClass =
	mode === 'heavy' ? 'db' : mode === 'fast' || mode === 'arch' ? 'mounted' : 'mounted';
const requestedCpus = Math.max(1, Number(process.env.BISKIQ_ADMISSION_REQUEST_CPUS) || 4);

const socketPath = await ensureService();
const grant = await acquire(socketPath, {
	class: requestClass,
	cpus: requestedCpus,
	worktree: process.cwd(),
	weight: 1,
});
console.log(`test:admitted: ${grant.id} grants ${grant.cpus} workers (${grant.memoryMiB} MiB)`);

const child = spawn(
	process.execPath,
	[join(process.cwd(), 'node_modules/vitest/vitest.mjs'), ...args, `--maxWorkers=${grant.cpus}`],
	{ stdio: 'inherit' },
);

let released = false;
const finish = async () => {
	if (released) return;
	released = true;
	await release(socketPath, grant.id);
};
for (const signal of ['SIGINT', 'SIGTERM']) {
	process.once(signal, () => {
		child.kill(signal);
		void finish().finally(() => process.exit(130));
	});
}
const code = await new Promise((resolve) =>
	child.once('exit', (value, signal) => resolve(value ?? (signal ? 1 : 0))),
);
await finish();
process.exit(code);

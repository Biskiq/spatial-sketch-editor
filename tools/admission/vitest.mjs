#!/usr/bin/env node
/**
 * Thin Vitest wrapper on local admission.
 *
 * Requests one machine slot, passes the granted count to Vitest as
 * `--maxWorkers`, and releases the slot when the run ends. This replaces the
 * informal "one Vitest group at a time" convention with enforced admission.
 *
 * Cancellation is ordered: the signal is forwarded to Vitest, the lease is
 * released only after the child (and its pool) has exited, and a child that
 * ignores the signal is killed after a grace period. Capacity never becomes
 * available while the workers it paid for are still alive.
 *
 *   npm run test:admitted -- run --mode fast
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { acquire, attach, ensureService, release, request } from './client.mjs';
import { CLASS_MEMORY_MIB, processStartToken } from './service.mjs';

export function requestShape(args, status, env = process.env) {
	const modeIndex = args.indexOf('--mode');
	const mode = modeIndex >= 0 ? args[modeIndex + 1] : null;
	const className = mode === 'heavy' ? 'db' : 'mounted';
	const perWorker = CLASS_MEMORY_MIB[className];
	const requested = Math.max(1, Number(env.BISKIQ_ADMISSION_REQUEST_CPUS) || 4);
	const byMemory = Math.max(1, Math.floor(status.capacity.memoryMiB / perWorker));
	const cpus = Math.max(1, Math.min(requested, status.capacity.cpus, byMemory));
	return { className, cpus };
}

export async function runAdmitted(args, deps = {}) {
	if (args.length === 0) throw new Error('pass Vitest arguments, for example: run --mode fast');
	const ensure = deps.ensureService ?? ensureService;
	const acquireFn = deps.acquire ?? acquire;
	const releaseFn = deps.release ?? release;
	const requestFn = deps.request ?? request;
	const signals = deps.signals ?? process;
	const graceMs = deps.graceMs ?? 10_000;
	const spawnChild =
		deps.spawnChild ??
		((cpus) =>
			spawn(
				process.execPath,
				[join(process.cwd(), 'node_modules/vitest/vitest.mjs'), ...args, `--maxWorkers=${cpus}`],
				{ stdio: 'inherit' },
			));

	const socketPath = await ensure();
	const status = await requestFn(socketPath, { op: 'status' });
	const shape = requestShape(args, status);
	const grant = await acquireFn(socketPath, {
		class: shape.className,
		cpus: shape.cpus,
		worktree: process.cwd(),
		weight: 1,
	});
	console.log(
		`test:admitted: ${grant.id} grants ${grant.cpus} workers (${grant.memoryMiB} MiB, ${shape.className})`,
	);

	const child = spawnChild(grant.cpus);
	let released = false;
	const finish = async () => {
		if (released) return;
		released = true;
		try {
			await releaseFn(socketPath, grant.id);
		} catch {
			// The socket close below is the second release path.
		}
		grant.socket?.destroy();
	};
	const exited = new Promise((resolve) => {
		child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
		child.once('error', () => resolve(1));
	});

	// From here the lease belongs to the worker, not to this wrapper. If the
	// wrapper is killed without running its handlers, the service keeps the
	// capacity until the worker actually exits instead of handing it to a
	// second job while the first is still running.
	if (child.pid) {
		try {
			const attached = await (deps.attach ?? attach)(socketPath, {
				id: grant.id,
				pid: child.pid,
				startToken: processStartToken(child.pid),
			});
			if (attached.op !== 'attached') throw new Error(`admission: ${attached.op}`);
		} catch (error) {
			try {
				child.kill('SIGKILL');
			} catch {
				// Already gone.
			}
			await exited;
			await finish();
			throw error;
		}
	}

	let stopping = false;
	const stop = async (signal) => {
		if (stopping) return;
		stopping = true;
		try {
			child.kill(signal);
		} catch {
			// The child is already gone; the exit promise settles.
		}
		// Keep this timer referenced: while a stuck child is alive it must hold
		// the process open until the forced kill and the release complete.
		const force = setTimeout(() => {
			try {
				child.kill('SIGKILL');
			} catch {
				// Already exited.
			}
		}, graceMs);
		await exited;
		clearTimeout(force);
		await finish();
	};

	const handlers = new Map();
	for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
		const handler = () => void stop(signal);
		handlers.set(signal, handler);
		signals.once(signal, handler);
	}
	const code = await exited;
	for (const [signal, handler] of handlers) signals.removeListener(signal, handler);
	await finish();
	return stopping ? 130 : code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	runAdmitted(process.argv.slice(2)).then(
		(code) => process.exit(code),
		(error) => {
			console.error(`test:admitted: ${error.message}`);
			process.exit(2);
		},
	);
}

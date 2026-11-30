#!/usr/bin/env node
/**
 * Per-user verification admission.
 *
 * Independent worktrees (agents, editors, local stacks) contend for one
 * machine's CPU and memory. This service holds the machine's budget — never a
 * shared checkout — and hands out slots over an owner-only Unix socket. A
 * wrapper passes the granted slot count to Vitest as `--maxWorkers`; a request
 * that does not fit waits in a weighted fair queue instead of overcommitting.
 *
 * Capacity: max(1, logical cores - 2) CPU slots, with max(3 GiB, 25% of RAM)
 * reserved for interactive work. Estimates: 1 GiB per pure worker, 2 GiB for a
 * mounted/compiler run, 3 GiB for a DB or build run.
 */
import { createServer } from 'node:net';
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MIB = 1024 * 1024;
export const CLASS_MEMORY_MIB = {
	pure: 1024,
	mounted: 2048,
	compiler: 2048,
	db: 3072,
	build: 3072,
};

export function defaultSocketPath(uid = process.getuid?.() ?? 'user') {
	return join(tmpdir(), `biskiq-admission-${uid}`, 'admission.sock');
}

export function capacity(env = process.env) {
	const cpus = Number(env.BISKIQ_ADMISSION_CPUS) || Math.max(1, availableParallelism() - 2);
	const memoryMiB =
		Number(env.BISKIQ_ADMISSION_MEMORY_MIB) || Math.floor(Math.max(3 * 1024, totalmem() / MIB / 4));
	return { cpus, memoryMiB };
}

function prepareSocket(path) {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	if (existsSync(path)) rmSync(path, { force: true });
}

export function createAdmissionService(options = {}) {
	const socketPath = options.socketPath ?? defaultSocketPath();
	const limits = options.capacity ?? capacity();
	const idleMs = options.idleMs ?? Number(process.env.BISKIQ_ADMISSION_IDLE_MS ?? 30_000);
	const now = options.now ?? (() => Date.now());
	const state = {
		leases: new Map(),
		waiters: [],
		usedCpu: 0,
		usedMemoryMiB: 0,
		nextId: 1,
		idleTimer: null,
	};

	function status() {
		return {
			op: 'status',
			capacity: limits,
			used: { cpus: state.usedCpu, memoryMiB: state.usedMemoryMiB },
			leases: state.leases.size,
			queued: state.waiters.length,
		};
	}

	function fits(cpus, memoryMiB) {
		return (
			state.usedCpu + cpus <= limits.cpus && state.usedMemoryMiB + memoryMiB <= limits.memoryMiB
		);
	}

	function release(id) {
		const lease = state.leases.get(id);
		if (!lease) return;
		state.leases.delete(id);
		state.usedCpu -= lease.cpus;
		state.usedMemoryMiB -= lease.memoryMiB;
		pump();
	}

	function grant(waiter) {
		const lease = {
			id: `lease-${state.nextId++}`,
			cpus: waiter.cpus,
			memoryMiB: waiter.memoryMiB,
			worktree: waiter.worktree,
		};
		state.leases.set(lease.id, lease);
		state.usedCpu += lease.cpus;
		state.usedMemoryMiB += lease.memoryMiB;
		waiter.socket.write(`${JSON.stringify({ op: 'granted', ...lease })}\n`);
	}

	function pump() {
		if (state.waiters.length === 0) {
			scheduleIdle();
			return;
		}
		clearIdle();
		// Weighted fair queue with aging: the longest wait relative to the
		// worktree's weight is considered first, and every waiter that fits is
		// granted. A large request cannot starve behind an endless small stream.
		const ordered = [...state.waiters].sort((a, b) => {
			const score = (waiter) => (now() - waiter.since) / (waiter.weight || 1);
			return score(b) - score(a);
		});
		for (const waiter of ordered) {
			if (!fits(waiter.cpus, waiter.memoryMiB)) continue;
			state.waiters = state.waiters.filter((candidate) => candidate !== waiter);
			grant(waiter);
		}
		scheduleIdle();
	}

	function scheduleIdle() {
		if (state.leases.size > 0 || state.waiters.length > 0 || state.idleTimer) return;
		state.idleTimer = setTimeout(() => {
			server.close();
			rmSync(socketPath, { force: true });
			options.onIdle?.();
		}, idleMs);
		state.idleTimer.unref?.();
	}

	function clearIdle() {
		if (!state.idleTimer) return;
		clearTimeout(state.idleTimer);
		state.idleTimer = null;
	}

	const server = createServer((socket) => {
		let buffer = '';
		socket.setEncoding('utf8');
		const send = (value) => socket.write(`${JSON.stringify(value)}\n`);
		socket.on('close', () => {
			// A client that disappears while queued must not leave a phantom
			// waiter that would later be granted capacity nobody holds.
			const dropped = state.waiters.some((waiter) => waiter.socket === socket);
			if (!dropped) return;
			state.waiters = state.waiters.filter((waiter) => waiter.socket !== socket);
			pump();
		});
		socket.on('data', (chunk) => {
			buffer += chunk;
			let index = buffer.indexOf('\n');
			while (index >= 0) {
				const line = buffer.slice(0, index);
				buffer = buffer.slice(index + 1);
				index = buffer.indexOf('\n');
				if (line.trim() === '') continue;
				let request;
				try {
					request = JSON.parse(line);
				} catch {
					send({ op: 'error', message: 'unreadable request' });
					continue;
				}
				clearIdle();
				if (request.op === 'status') {
					send(status());
				} else if (request.op === 'release') {
					release(request.id);
					send({ op: 'released', id: request.id });
				} else if (request.op === 'acquire') {
					const memoryMiB =
						Number(request.memoryMiB) ||
						CLASS_MEMORY_MIB[request.class] ||
						CLASS_MEMORY_MIB.mounted;
					const cpus = Math.max(1, Math.floor(Number(request.cpus) || 1));
					if (cpus > limits.cpus || memoryMiB > limits.memoryMiB) {
						send({
							op: 'refused',
							reason: 'request exceeds the machine budget',
							capacity: limits,
							requested: { cpus, memoryMiB },
						});
						continue;
					}
					const waiter = {
						cpus,
						memoryMiB,
						worktree: request.worktree ?? null,
						weight: Number(request.weight) > 0 ? Number(request.weight) : 1,
						since: now(),
						socket,
					};
					if (fits(cpus, memoryMiB)) grant(waiter);
					else {
						state.waiters.push(waiter);
						send({ op: 'queued', capacity: limits, ahead: state.waiters.length - 1 });
					}
					scheduleIdle();
				} else {
					send({ op: 'error', message: `unknown operation ${String(request.op)}` });
				}
			}
		});
		socket.on('error', () => socket.destroy());
	});

	return {
		socketPath,
		limits,
		state,
		status,
		listen() {
			prepareSocket(socketPath);
			return new Promise((resolve, reject) => {
				server.once('error', reject);
				server.listen(socketPath, () => {
					chmodSync(socketPath, 0o600);
					resolve(socketPath);
				});
			});
		},
		close() {
			clearIdle();
			for (const waiter of state.waiters.splice(0)) waiter.socket.destroy();
			return new Promise((resolve) => server.close(() => resolve()));
		},
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const service = createAdmissionService({ socketPath: process.env.BISKIQ_ADMISSION_SOCKET });
	service.listen().then((socketPath) => {
		console.log(
			`admission: listening on ${socketPath} (${service.limits.cpus} cpu, ${service.limits.memoryMiB} MiB)`,
		);
	});
}

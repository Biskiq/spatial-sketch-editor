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
 * Capacity: max(1, logical cores - 2) CPU slots. Interactive work keeps
 * max(3 GiB, 25% of RAM), so the admission budget is the remainder. Estimates
 * are per worker: 1 GiB pure, 2 GiB mounted/compiler; DB and build runs include
 * their children at 3 GiB per worker.
 *
 * A lease lives as long as the connection that acquired it. A client that dies
 * closes its socket and the capacity is recovered; there is no lease that can
 * leak after its owner has gone.
 */
import { chmodSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { connect, createServer } from 'node:net';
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

/** The admission budget, after the interactive reserve, not a quarter of RAM. */
export function capacity(env = process.env, system = {}) {
	const cpus =
		Number(env.BISKIQ_ADMISSION_CPUS) ||
		Math.max(1, (system.availableParallelism ?? availableParallelism)() - 2);
	const totalMiB = Math.floor((system.totalmem ?? totalmem)() / MIB);
	const reserveMiB = Math.floor(Math.max(3 * 1024, totalMiB * 0.25));
	const configured = Number(env.BISKIQ_ADMISSION_MEMORY_MIB);
	const memoryMiB = Number.isFinite(configured)
		? Math.max(0, Math.floor(configured))
		: Math.max(0, totalMiB - reserveMiB);
	return { cpus, memoryMiB, reserveMiB, totalMiB };
}

export function estimateMemoryMiB({ className = 'mounted', cpus = 1 } = {}) {
	const perWorker = CLASS_MEMORY_MIB[className] ?? CLASS_MEMORY_MIB.mounted;
	return perWorker * Math.max(1, Math.floor(Number(cpus) || 1));
}

function socketIsLive(path, timeoutMs = 250) {
	return new Promise((resolve) => {
		const socket = connect(path);
		let settled = false;
		const done = (live) => {
			if (settled) return;
			settled = true;
			socket.destroy();
			resolve(live);
		};
		socket.once('connect', () => done(true));
		socket.once('error', () => done(false));
		const timer = setTimeout(() => done(false), timeoutMs);
		timer.unref?.();
	});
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
	let socketIno = null;
	let closing = false;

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
		if (lease.socket && !lease.socket.destroyed) {
			try {
				lease.socket.write(`${JSON.stringify({ op: 'released', id })}\n`);
				lease.socket.end();
			} catch {
				// The peer is already gone; the close handler released the lease.
			}
		}
		pump();
	}

	function grant(waiter) {
		const lease = {
			id: `lease-${state.nextId++}`,
			cpus: waiter.cpus,
			memoryMiB: waiter.memoryMiB,
			worktree: waiter.worktree,
			socket: waiter.socket,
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

	function unlinkOwnSocket() {
		if (socketIno === null) return;
		try {
			if (existsSync(socketPath) && statSync(socketPath).ino === socketIno) {
				rmSync(socketPath, { force: true });
			}
		} catch {
			// Another instance owns the path now.
		}
	}

	function scheduleIdle() {
		if (state.leases.size > 0 || state.waiters.length > 0 || state.idleTimer) return;
		state.idleTimer = setTimeout(() => {
			state.idleTimer = null;
			server.close(() => {
				unlinkOwnSocket();
				options.onIdle?.();
			});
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
			// The connection owns its lease. Closing it — a client crash, a
			// killed wrapper, an interrupted tool call — recovers the capacity.
			const lease = [...state.leases.values()].find((candidate) => candidate.socket === socket);
			if (lease) release(lease.id);
			const dropped = state.waiters.some((candidate) => candidate.socket === socket);
			if (dropped) {
				state.waiters = state.waiters.filter((waiter) => waiter.socket !== socket);
				pump();
			}
			scheduleIdle();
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
					const className = Object.hasOwn(CLASS_MEMORY_MIB, request.class)
						? request.class
						: 'mounted';
					const cpus = Math.max(1, Math.floor(Number(request.cpus) || 1));
					const memoryMiB = estimateMemoryMiB({ className, cpus });
					if (cpus > limits.cpus || memoryMiB > limits.memoryMiB) {
						send({
							op: 'refused',
							reason: 'request exceeds the machine budget',
							capacity: limits,
							requested: { cpus, memoryMiB, class: className },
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
				scheduleIdle();
			}
		});
		socket.on('error', () => socket.destroy());
	});

	function listenOnce() {
		return new Promise((resolve, reject) => {
			const onError = (error) => {
				server.removeListener('listening', onListening);
				reject(error);
			};
			const onListening = () => {
				server.removeListener('error', onError);
				resolve();
			};
			server.once('error', onError);
			server.once('listening', onListening);
			server.listen(socketPath);
		});
	}

	return {
		socketPath,
		limits,
		state,
		status,
		async listen() {
			mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
			if (existsSync(socketPath)) {
				if (await socketIsLive(socketPath)) {
					const error = new Error(`admission: another service is listening at ${socketPath}`);
					error.code = 'EADDRINUSE';
					throw error;
				}
				rmSync(socketPath, { force: true });
			}
			try {
				await listenOnce();
			} catch (error) {
				if (error.code !== 'EADDRINUSE') throw error;
				// A racing instance bound between the probe and our listen. If it
				// answers, it owns the path; otherwise this is a stale socket.
				if (await socketIsLive(socketPath)) throw error;
				rmSync(socketPath, { force: true });
				await listenOnce();
			}
			chmodSync(socketPath, 0o600);
			socketIno = statSync(socketPath).ino;
			return socketPath;
		},
		close() {
			closing = true;
			clearIdle();
			for (const waiter of state.waiters.splice(0)) waiter.socket.destroy();
			for (const lease of state.leases.values()) {
				if (lease.socket && !lease.socket.destroyed) lease.socket.destroy();
			}
			state.leases.clear();
			state.usedCpu = 0;
			state.usedMemoryMiB = 0;
			return new Promise((resolve) => {
				if (!server.listening) {
					unlinkOwnSocket();
					resolve();
					return;
				}
				server.close(() => {
					unlinkOwnSocket();
					resolve();
				});
			});
		},
		get closing() {
			return closing;
		},
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const service = createAdmissionService({ socketPath: process.env.BISKIQ_ADMISSION_SOCKET });
	service.listen().then(
		(socketPath) => {
			console.log(
				`admission: listening on ${socketPath} (${service.limits.cpus} cpu, ${service.limits.memoryMiB} MiB)`,
			);
		},
		(error) => {
			if (error.code === 'EADDRINUSE') {
				console.log(`admission: already listening at ${service.socketPath}`);
				return;
			}
			console.error(`admission: ${error.message}`);
			process.exitCode = 1;
		},
	);
}

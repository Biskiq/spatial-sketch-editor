/**
 * Admission controls.
 *
 * The service is started with a tiny, explicit budget so each assertion is
 * about the scheduler, not the host's size. The startup controls use a real
 * detached service because the race is in process startup, not in the in-process
 * scheduler.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { acquire, attach, ensureService, release, request } from './client.mjs';
import {
	capacity,
	createAdmissionService,
	estimateMemoryMiB,
	processStartToken,
} from './service.mjs';
import { requestShape, runAdmitted } from './vitest.mjs';

const MIB = 1024 * 1024;

function serviceFixture(options = {}) {
	const directory = mkdtempSync(join(tmpdir(), 'biskiq-admission-test-'));
	const service = createAdmissionService({
		socketPath: join(directory, 'admission.sock'),
		capacity: { cpus: 2, memoryMiB: 1024 },
		idleMs: 60_000,
		...options,
	});
	return { directory, service };
}

function waitFor(predicate, timeoutMs = 3000) {
	return new Promise((resolve, reject) => {
		const started = Date.now();
		const tick = async () => {
			if (await predicate()) return resolve();
			if (Date.now() - started > timeoutMs) return reject(new Error('timed out'));
			setTimeout(tick, 25);
		};
		void tick();
	});
}

test('more requests than the CPU reserve queue instead of overcommitting', async (t) => {
	const { directory, service } = serviceFixture({ capacity: { cpus: 2, memoryMiB: 4096 } });
	await service.listen();
	t.after(async () => {
		await service.close();
		rmSync(directory, { recursive: true, force: true });
	});

	let active = 0;
	let peak = 0;
	const completed = [];
	const run = async (name) => {
		const grant = await acquire(service.socketPath, { class: 'pure', cpus: 1, worktree: name });
		active += 1;
		peak = Math.max(peak, active);
		const status = await request(service.socketPath, { op: 'status' });
		assert.ok(status.used.cpus <= status.capacity.cpus, 'granted CPU exceeds capacity');
		await new Promise((resolve) => setTimeout(resolve, 60));
		active -= 1;
		completed.push(name);
		await release(service.socketPath, grant.id);
		grant.socket.destroy();
	};

	await Promise.all(Array.from({ length: 5 }, (_, index) => run(`worktree-${index}`)));
	assert.equal(completed.length, 5, 'every request must eventually run');
	assert.ok(peak <= 2, `peak concurrency ${peak} exceeded the 2-slot budget`);
	assert.ok(peak >= 2, `peak concurrency ${peak} never used the budget`);
});

test('a request beyond the machine budget is refused, never queued forever', async (t) => {
	const { directory, service } = serviceFixture();
	await service.listen();
	t.after(async () => {
		await service.close();
		rmSync(directory, { recursive: true, force: true });
	});

	await assert.rejects(
		() => acquire(service.socketPath, { class: 'db', cpus: 1 }),
		/admission: request exceeds the machine budget/,
	);
	const status = await request(service.socketPath, { op: 'status' });
	assert.equal(status.leases, 0);
	assert.equal(status.queued, 0);
});

test('memory is reserved, not only CPU: a second 1 GiB grant waits for the first', async (t) => {
	const { directory, service } = serviceFixture({ capacity: { cpus: 8, memoryMiB: 1024 } });
	await service.listen();
	t.after(async () => {
		await service.close();
		rmSync(directory, { recursive: true, force: true });
	});

	const first = await acquire(service.socketPath, { class: 'pure' });
	const second = acquire(service.socketPath, { class: 'pure' });
	await new Promise((resolve) => setTimeout(resolve, 50));
	const before = await request(service.socketPath, { op: 'status' });
	assert.equal(before.leases, 1);
	assert.equal(before.queued, 1);
	await release(service.socketPath, first.id);
	first.socket.destroy();
	const granted = await second;
	assert.ok(granted.id);
	await release(service.socketPath, granted.id);
	granted.socket.destroy();
});

test('the budget is total memory minus the interactive reserve, not a quarter of RAM', () => {
	const budget = capacity(
		{},
		{
			availableParallelism: () => 8,
			totalmem: () => 16 * 1024 * MIB,
		},
	);
	assert.equal(budget.cpus, 6);
	assert.equal(budget.reserveMiB, 4096);
	assert.equal(budget.memoryMiB, 12 * 1024);
	// A small machine keeps the 3 GiB floor rather than the 25% share.
	const small = capacity({}, { availableParallelism: () => 4, totalmem: () => 4 * 1024 * MIB });
	assert.equal(small.reserveMiB, 3072);
	assert.equal(small.memoryMiB, 1024);
	assert.equal(estimateMemoryMiB({ className: 'pure', cpus: 3 }), 3 * 1024);
	assert.equal(estimateMemoryMiB({ className: 'mounted', cpus: 2 }), 4 * 1024);
});

test('the granted worker count is bounded by the memory estimate', () => {
	const status = { capacity: { cpus: 8, memoryMiB: 4 * 1024 } };
	const shape = requestShape(['run', '--mode', 'heavy'], status, {
		BISKIQ_ADMISSION_REQUEST_CPUS: '4',
	});
	assert.equal(shape.className, 'db');
	assert.equal(shape.cpus, 1);
	const mounted = requestShape(['run', '--mode', 'fast'], status, {
		BISKIQ_ADMISSION_REQUEST_CPUS: '4',
	});
	assert.equal(mounted.cpus, 2);
});

test('a dead client releases its lease instead of leaking capacity', async (t) => {
	const { directory, service } = serviceFixture({ capacity: { cpus: 2, memoryMiB: 4096 } });
	await service.listen();
	t.after(async () => {
		await service.close();
		rmSync(directory, { recursive: true, force: true });
	});

	const grant = await acquire(service.socketPath, { class: 'pure', cpus: 1 });
	let status = await request(service.socketPath, { op: 'status' });
	assert.equal(status.leases, 1);
	grant.socket.destroy();
	await waitFor(async () => {
		status = await request(service.socketPath, { op: 'status' });
		return status.leases === 0;
	});
	assert.equal(status.used.cpus, 0);
	const next = await acquire(service.socketPath, { class: 'pure', cpus: 1 });
	await release(service.socketPath, next.id);
	next.socket.destroy();
});

test('first use creates a missing socket parent directory', async (t) => {
	// Keep the path short: macOS caps a Unix socket at 104 bytes.
	const directory = mkdtempSync(join(tmpdir(), 'bq-fresh-'));
	const parent = join(directory, 'new');
	const socketPath = join(parent, 'a.sock');
	const previous = process.env.BISKIQ_ADMISSION_IDLE_MS;
	process.env.BISKIQ_ADMISSION_IDLE_MS = '300';
	t.after(() => {
		if (previous === undefined) delete process.env.BISKIQ_ADMISSION_IDLE_MS;
		else process.env.BISKIQ_ADMISSION_IDLE_MS = previous;
		rmSync(directory, { recursive: true, force: true, maxRetries: 2 });
	});

	assert.equal(existsSync(parent), false);
	const resolved = await ensureService({ socketPath, deadlineMs: 8000 });
	assert.equal(resolved, socketPath);
	assert.equal(existsSync(parent), true, 'the socket parent must exist after startup');
	const status = await request(socketPath, { op: 'status' });
	assert.ok(status.capacity.cpus >= 1);
	await waitFor(() => !existsSync(socketPath), 6000);
});

test('concurrent clients start exactly one service from a fresh socket', async (t) => {
	const directory = mkdtempSync(join(tmpdir(), 'biskiq-admission-start-'));
	const socketPath = join(directory, 'admission.sock');
	const previous = process.env.BISKIQ_ADMISSION_IDLE_MS;
	process.env.BISKIQ_ADMISSION_IDLE_MS = '400';
	t.after(() => {
		if (previous === undefined) delete process.env.BISKIQ_ADMISSION_IDLE_MS;
		else process.env.BISKIQ_ADMISSION_IDLE_MS = previous;
		rmSync(directory, { recursive: true, force: true, maxRetries: 2 });
	});

	const resolved = await Promise.all(
		Array.from({ length: 4 }, () => ensureService({ socketPath, deadlineMs: 8000 })),
	);
	assert.deepEqual(new Set(resolved), new Set([socketPath]));
	const status = await request(socketPath, { op: 'status' });
	assert.ok(status.capacity.cpus >= 1);
	// No lease remains, so the idle service exits and unlinks its own socket.
	await waitFor(() => !existsSync(socketPath), 6000);
});

test('a live lock is not evicted even after the startup budget', async (t) => {
	const directory = mkdtempSync(join(tmpdir(), 'biskiq-admission-live-lock-'));
	const socketPath = join(directory, 'admission.sock');
	const lockPath = `${socketPath}.lock`;
	t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 2 }));

	mkdirSync(lockPath);
	writeFileSync(
		join(lockPath, 'owner.json'),
		JSON.stringify({ pid: process.pid, at: Date.now() - 60_000 }),
	);
	await assert.rejects(
		() => ensureService({ socketPath, deadlineMs: 300 }),
		/admission: the service did not start/,
	);
	assert.equal(existsSync(lockPath), true, 'a live lock must survive the waiter');
});

test('a stale lock and a stale socket are recovered', async (t) => {
	const directory = mkdtempSync(join(tmpdir(), 'biskiq-admission-stale-'));
	const socketPath = join(directory, 'admission.sock');
	const lockPath = `${socketPath}.lock`;
	const previous = process.env.BISKIQ_ADMISSION_IDLE_MS;
	process.env.BISKIQ_ADMISSION_IDLE_MS = '300';
	t.after(() => {
		if (previous === undefined) delete process.env.BISKIQ_ADMISSION_IDLE_MS;
		else process.env.BISKIQ_ADMISSION_IDLE_MS = previous;
		rmSync(directory, { recursive: true, force: true, maxRetries: 2 });
	});

	mkdirSync(lockPath);
	writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({ pid: 999_999, at: Date.now() }));
	writeFileSync(socketPath, 'not a socket');
	const resolved = await ensureService({ socketPath, deadlineMs: 8000 });
	assert.equal(resolved, socketPath);
	const status = await request(socketPath, { op: 'status' });
	assert.ok(status.capacity.cpus >= 1);
	assert.equal(existsSync(lockPath), false);
	await waitFor(() => !existsSync(socketPath), 6000);
});

function fakeChild({ ignoreTerm = false } = {}) {
	const child = new EventEmitter();
	child.kill = (signal) => {
		child.killed = signal;
		if (signal === 'SIGKILL' || !ignoreTerm) {
			setTimeout(() => child.emit('exit', null, signal), 10);
		}
	};
	return child;
}

function runFixture({ child, order, attach: attachFn }) {
	const signals = new EventEmitter();
	const deps = {
		ensureService: async () => '/tmp/fake-admission.sock',
		request: async () => ({ capacity: { cpus: 4, memoryMiB: 8192 } }),
		acquire: async () => ({
			id: 'lease-test',
			cpus: 2,
			memoryMiB: 4096,
			socket: { destroy: () => order.push('socket-closed') },
		}),
		release: async () => {
			order.push('release');
		},
		...(attachFn
			? {
					attach: async (...args) => {
						order.push('attached');
						return attachFn(...args);
					},
				}
			: {}),
		spawnChild: () => child,
		signals,
		graceMs: 20,
	};
	return { deps, signals };
}

test('a normal run attaches the worker, then releases only after the child exits', async () => {
	const order = [];
	const child = fakeChild();
	child.pid = 4242;
	child.on('exit', () => order.push('exit'));
	const { deps } = runFixture({ child, order, attach: async () => ({ op: 'attached' }) });
	setTimeout(() => child.emit('exit', 0), 10);
	const code = await runAdmitted(['run', '--mode', 'fast'], deps);
	assert.equal(code, 0);
	assert.ok(order.indexOf('attached') < order.indexOf('exit'));
	assert.ok(order.indexOf('release') > order.indexOf('exit'));
});

test('a killed wrapper leaves its worker holding capacity until the worker exits', async (t) => {
	const { directory, service } = serviceFixture({ capacity: { cpus: 1, memoryMiB: 4096 } });
	await service.listen();
	const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore' });
	t.after(async () => {
		if (child.exitCode === null) child.kill('SIGKILL');
		await service.close();
		rmSync(directory, { recursive: true, force: true });
	});
	const token = await waitFor(() => Promise.resolve(Boolean(processStartToken(child.pid)))).then(
		() => processStartToken(child.pid),
	);
	const grant = await acquire(service.socketPath, { class: 'pure', cpus: 1 });
	assert.deepEqual(
		await attach(service.socketPath, { id: grant.id, pid: child.pid, startToken: token }),
		{ op: 'attached', id: grant.id },
	);
	// The wrapper died: only the lease socket closes. The worker is still alive.
	grant.socket.destroy();
	await waitFor(async () => {
		const status = await request(service.socketPath, { op: 'status' });
		return status.leases === 1 && status.orphaned === 1;
	});
	const pending = acquire(service.socketPath, { class: 'pure', cpus: 1 });
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.equal((await request(service.socketPath, { op: 'status' })).queued, 1);
	child.kill('SIGKILL');
	await once(child, 'exit');
	const next = await pending;
	assert.ok(next.id);
	await release(service.socketPath, next.id);
	next.socket.destroy();
});

test('a reused pid with a different start token does not hold capacity', async (t) => {
	const { directory, service } = serviceFixture({ capacity: { cpus: 1, memoryMiB: 4096 } });
	await service.listen();
	const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore' });
	t.after(async () => {
		if (child.exitCode === null) child.kill('SIGKILL');
		await service.close();
		rmSync(directory, { recursive: true, force: true });
	});
	const grant = await acquire(service.socketPath, { class: 'pure', cpus: 1 });
	await attach(service.socketPath, {
		id: grant.id,
		pid: child.pid,
		startToken: 'ps:not-the-worker-that-held-this-lease',
	});
	grant.socket.destroy();
	await waitFor(async () => {
		const status = await request(service.socketPath, { op: 'status' });
		return status.leases === 0;
	});
});

test('a service restart recovers a live orphan from its journal', async (t) => {
	const directory = mkdtempSync(join(tmpdir(), 'biskiq-admission-journal-'));
	const socketPath = join(directory, 'admission.sock');
	const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore' });
	const first = createAdmissionService({
		socketPath,
		capacity: { cpus: 1, memoryMiB: 4096 },
		idleMs: 60_000,
	});
	await first.listen();
	const token = await waitFor(() => Promise.resolve(Boolean(processStartToken(child.pid)))).then(
		() => processStartToken(child.pid),
	);
	const grant = await acquire(socketPath, { class: 'pure', cpus: 1 });
	await attach(socketPath, { id: grant.id, pid: child.pid, startToken: token });
	await first.close();
	const second = createAdmissionService({
		socketPath,
		capacity: { cpus: 1, memoryMiB: 4096 },
		idleMs: 60_000,
	});
	await second.listen();
	t.after(async () => {
		if (child.exitCode === null) child.kill('SIGKILL');
		await second.close();
		rmSync(directory, { recursive: true, force: true });
	});
	const recovered = await request(socketPath, { op: 'status' });
	assert.equal(recovered.leases, 1);
	assert.equal(recovered.orphaned, 1);
	const pending = acquire(socketPath, { class: 'pure', cpus: 1 });
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.equal((await request(socketPath, { op: 'status' })).queued, 1);
	child.kill('SIGKILL');
	await once(child, 'exit');
	const next = await pending;
	assert.ok(next.id);
	await release(socketPath, next.id);
	next.socket.destroy();
});

test('cancellation waits for the child, then releases; a stuck child is killed', async () => {
	const order = [];
	const child = fakeChild({ ignoreTerm: true });
	child.on('exit', () => order.push('exit'));
	const { deps, signals } = runFixture({ child, order });
	const running = runAdmitted(['run', '--mode', 'fast'], deps);
	await new Promise((resolve) => setTimeout(resolve, 0));
	signals.emit('SIGTERM');
	const code = await running;
	assert.equal(code, 130);
	assert.equal(child.killed, 'SIGKILL');
	assert.ok(order.indexOf('release') > order.indexOf('exit'));
});

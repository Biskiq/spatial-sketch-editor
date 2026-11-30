/**
 * Admission negative control: more concurrent requests than the reserve allows
 * must queue, never overcommit. The service is started with a tiny, explicit
 * budget so the assertion is about the scheduler, not about the host's size.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { acquire, ensureService, release, request } from './client.mjs';
import { createAdmissionService } from './service.mjs';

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

test('more requests than the CPU reserve queue instead of overcommitting', async (t) => {
	// Memory is ample here so the assertion isolates the CPU budget.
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
	const granted = await second;
	assert.ok(granted.id);
	await release(service.socketPath, granted.id);
});

test('the detached client finds or starts the service on the same socket', async (t) => {
	const directory = mkdtempSync(join(tmpdir(), 'biskiq-admission-client-'));
	const socketPath = join(directory, 'admission.sock');
	t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 2 }));
	const resolved = await ensureService({ socketPath });
	assert.equal(resolved, socketPath);
	const status = await request(socketPath, { op: 'status' });
	assert.ok(status.capacity.cpus >= 1);
});

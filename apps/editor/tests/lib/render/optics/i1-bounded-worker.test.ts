import { describe, expect, it, vi } from 'vitest';
import {
	transferListOfRequest,
	type BoundedWorkerRequest,
	type BoundedWorkerResponse,
	type InstallSnapshot,
	type ProductToken,
	type RequestProduct,
} from '$lib/render/optics/bounded-protocol';
import {
	createBoundedWorkerClient,
	type BoundedWorkerLike,
} from '$lib/render/optics/bounded-worker';

const EPOCH = { project: 'p1', source: 1, assets: 2, acceptance: 3 };

class FakeWorker implements BoundedWorkerLike {
	onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
	onerror: ((event: { message?: string }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	posted: { message: BoundedWorkerRequest; transfer?: Transferable[] }[] = [];
	terminated = 0;
	postMessage(message: unknown, transfer?: Transferable[]): void {
		this.posted.push({ message: message as BoundedWorkerRequest, transfer });
	}
	terminate(): void {
		this.terminated += 1;
	}
	deliver(message: BoundedWorkerResponse): void {
		this.onmessage?.({ data: message } as MessageEvent<unknown>);
	}
	crash(): void {
		this.onerror?.({ message: 'boom' });
	}
}

function makeSnapshot(requestId = 1, hash = 'manifest-a'): InstallSnapshot {
	return {
		family: 'install-snapshot',
		requestId,
		epoch: EPOCH,
		acceptedRevision: 'rev-1',
		dependencySignature: 'dep',
		snapshotId: `snap-${hash}`,
		manifest: {
			version: 'v1',
			hash,
			geometryHash: 'g1',
			coverageHash: 'c1',
			textureHash: 't1',
			byteLength: 16,
		},
		changed: [
			{
				name: 'geometry',
				bytes: new ArrayBuffer(16),
				byteLength: 16,
			},
		],
		released: ['old-handle'],
	};
}

function makeToken(id = 7): ProductToken {
	return {
		id,
		project: 'p1',
		epoch: EPOCH,
		acceptedRevision: 'rev-1',
		dependencySignature: 'dep',
		producer: 'diffuse-d1',
		producerVersion: 'd1/1',
		purpose: 'coarse',
		deviceGeneration: 1,
	};
}

function makeProductRequest(token: ProductToken, snapshotId = 'snap-manifest-a'): RequestProduct {
	return {
		family: 'request-product',
		token,
		snapshotId,
		recipe: {
			name: 'd1',
			version: 'v1',
			sourceMask: ['sky'],
			pathMask: ['direct'],
			pageRange: [0, 2],
			resolution: 32,
			seedRange: [0, 16],
		},
	};
}

function productReply(
	token: ProductToken,
	overrides: Partial<Extract<BoundedWorkerResponse, { family: 'product' }>> = {},
): Extract<BoundedWorkerResponse, { family: 'product' }> {
	return {
		family: 'product',
		token,
		tokenId: token.id,
		snapshotId: 'snap-manifest-a',
		epoch: EPOCH,
		page: {
			kind: 'page',
			page: 0,
			resolution: 32,
			achievedError: 0.01,
			achievedSupport: ['direct'],
			sampleCount: 64,
			varianceCount: 64,
			byteLength: 8,
			lease: 'lease-0',
			bytes: new ArrayBuffer(8),
			final: true,
		},
		...overrides,
	};
}

async function install(client: ReturnType<typeof createBoundedWorkerClient>, workers: FakeWorker[], snapshot = makeSnapshot()) {
	const promise = client.installSnapshot(snapshot);
	const worker = workers[workers.length - 1]!;
	const posted = worker.posted[worker.posted.length - 1]!;
	worker.deliver({
		family: 'install-snapshot-ack',
		requestId: snapshot.requestId,
		epoch: snapshot.epoch,
		snapshotId: snapshot.snapshotId,
		manifestHash: snapshot.manifest.hash,
		ok: true,
		released: [],
	});
	expect((posted.message as InstallSnapshot).snapshotId).toBe(snapshot.snapshotId);
	return promise;
}

describe('I1 bounded worker protocol client', () => {
	it('uses transferable buffers and four bounded message families', async () => {
		const workers: FakeWorker[] = [];
		const client = createBoundedWorkerClient({
			createWorker: () => {
				const worker = new FakeWorker();
				workers.push(worker);
				return worker;
			},
		});
		const snapshot = makeSnapshot();
		expect(transferListOfRequest(snapshot)).toEqual([snapshot.changed[0]!.bytes]);
		const ack = await install(client, workers, snapshot);
		expect(ack.ok).toBe(true);
		const worker = workers[0]!;
		expect(worker.posted[0]!.transfer).toEqual([snapshot.changed[0]!.bytes]);
		expect(worker.posted[0]!.message.family).toBe('install-snapshot');

		const token = makeToken();
		const onHeader = vi.fn();
		const onPage = vi.fn();
		const request = client.requestProduct(makeProductRequest(token), { onHeader, onPage });
		expect(worker.posted.at(-1)!.message).toMatchObject({
			family: 'request-product',
			token,
			snapshotId: 'snap-manifest-a',
		});
		worker.deliver(
			productReply(token, {
				header: {
					kind: 'coarse',
					resolution: 32,
					support: ['direct'],
					sampleCount: 64,
					varianceCount: 64,
					byteLength: 8,
					lease: 'header-lease',
				},
				page: undefined,
			}),
		);
		worker.deliver(productReply(token));
		await request.promise;
		expect(onHeader).toHaveBeenCalledTimes(1);
		expect(onPage).toHaveBeenCalledWith(expect.objectContaining({ page: 0, final: true }));
		client.release(['header-lease', 'lease-0']);
		expect(worker.posted.at(-1)!.message).toEqual({
			family: 'release',
			handles: ['header-lease', 'lease-0'],
		});
		expect(client.stats()).toMatchObject({ snapshotInstalls: 1, releasedLeases: 3 });
		client.dispose();
	});

	it('cancels without publication and returns unused leases', async () => {
		const workers: FakeWorker[] = [];
		const client = createBoundedWorkerClient({
			createWorker: () => {
				const worker = new FakeWorker();
				workers.push(worker);
				return worker;
			},
		});
		await install(client, workers);
		const worker = workers[0]!;
		const token = makeToken(8);
		const onPage = vi.fn();
		const request = client.requestProduct(makeProductRequest(token), { onPage });
		worker.deliver(
			productReply(token, {
				header: {
					kind: 'coarse',
					resolution: 32,
					support: [],
					sampleCount: 1,
					varianceCount: 1,
					byteLength: 0,
					lease: 'partial-header',
				},
				page: undefined,
			}),
		);
		request.cancel();
		await expect(request.promise).rejects.toThrow('cancelled');
		expect(onPage).not.toHaveBeenCalled();
		expect(worker.posted.some((entry) => entry.message.family === 'cancel')).toBe(true);
		expect(worker.posted.some((entry) => entry.message.family === 'release')).toBe(true);
		expect(client.stats().cancelled).toBe(1);
		client.dispose();
	});

	it('refuses replies with a stale token or snapshot and releases their leases', async () => {
		const workers: FakeWorker[] = [];
		const client = createBoundedWorkerClient({
			createWorker: () => {
				const worker = new FakeWorker();
				workers.push(worker);
				return worker;
			},
		});
		await install(client, workers);
		const worker = workers[0]!;
		const token = makeToken(9);
		const request = client.requestProduct(makeProductRequest(token), { onPage: vi.fn() });
		const staleToken = { ...token, id: 99 };
		worker.deliver(productReply(staleToken, { tokenId: token.id }));
		await expect(request.promise).rejects.toThrow('superseded-worker-reply');
		expect(worker.posted.some((entry) => entry.message.family === 'release')).toBe(true);
		expect(client.stats().supersededReplies).toBe(1);

		const second = client.requestProduct(makeProductRequest(makeToken(10)), { onPage: vi.fn() });
		worker.deliver(productReply(makeToken(10), { snapshotId: 'snap-other' }));
		await expect(second.promise).rejects.toThrow('superseded-worker-reply');
		client.dispose();
	});

	it('retires handles on crash, restarts once from the current manifest, then falls back passively', async () => {
		const workers: FakeWorker[] = [];
		const retired = vi.fn();
		const passive = vi.fn();
		let restoreSerial = 100;
		const client = createBoundedWorkerClient({
			createWorker: () => {
				const worker = new FakeWorker();
				workers.push(worker);
				return worker;
			},
			restoreManifest: (previous) => ({
				...makeSnapshot(++restoreSerial, previous.manifest.hash),
				snapshotId: previous.snapshotId,
				changed: [{ name: 'geometry', bytes: new ArrayBuffer(16), byteLength: 16 }],
			}),
			onHandlesRetired: retired,
			onPassiveFallback: passive,
		});
		await install(client, workers);
		const worker = workers[0]!;
		const token = makeToken(11);
		const request = client.requestProduct(makeProductRequest(token), { onPage: vi.fn() });
		worker.deliver(
			productReply(token, {
				page: {
					kind: 'page',
					page: 0,
					resolution: 32,
					achievedError: 0,
					achievedSupport: [],
					sampleCount: 1,
					varianceCount: 1,
					byteLength: 8,
					lease: 'live-lease',
					bytes: new ArrayBuffer(8),
					final: false,
				},
			}),
		);
		worker.crash();
		expect(worker.terminated).toBe(1);
		expect(retired).toHaveBeenCalledWith(['live-lease']);
		await expect(request.promise).rejects.toThrow('worker-error');
		expect(workers).toHaveLength(2);
		const second = workers[1]!;
		const restorePost = second.posted.find((entry) => entry.message.family === 'install-snapshot');
		expect(restorePost).toBeDefined();
		const restored = restorePost!.message as InstallSnapshot;
		second.deliver({
			family: 'install-snapshot-ack',
			requestId: restored.requestId,
			epoch: restored.epoch,
			snapshotId: restored.snapshotId,
			manifestHash: restored.manifest.hash,
			ok: true,
			released: [],
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(client.stats().restarts).toBe(1);

		// Repeated failure: passive fallback, no restart loop.
		second.crash();
		expect(workers).toHaveLength(2);
		expect(client.stats().passiveFallback).toBe(true);
		expect(passive).toHaveBeenCalledTimes(1);
		const blocked = client.requestProduct(makeProductRequest(makeToken(12)), { onPage: vi.fn() });
		await expect(blocked.promise).rejects.toThrow('worker-passive-fallback');

		// Explicit Retry clears passive fallback and allows a new realm.
		client.retry();
		expect(client.stats().passiveFallback).toBe(false);

		// A changed manifest key installs into a fresh realm and permits one
		// restart for the new manifest before becoming passive again.
		const changed = makeSnapshot(200, 'manifest-b');
		const installed = client.installSnapshot(changed);
		expect(workers).toHaveLength(3);
		const third = workers[2]!;
		third.deliver({
			family: 'install-snapshot-ack',
			requestId: changed.requestId,
			epoch: changed.epoch,
			snapshotId: changed.snapshotId,
			manifestHash: changed.manifest.hash,
			ok: true,
			released: [],
		});
		await expect(installed).resolves.toMatchObject({ ok: true });
		expect(client.stats().passiveFallback).toBe(false);

		third.crash();
		expect(workers).toHaveLength(4);
		expect(client.stats().passiveFallback).toBe(false);
		workers[3]!.crash();
		expect(client.stats().passiveFallback).toBe(true);
		client.retry();
		expect(client.stats().passiveFallback).toBe(false);
		client.dispose();
	});
});

import { describe, expect, it, vi } from 'vitest';
import {
	parseBoundedHandle,
	type BoundedWorkerRequest,
	type BoundedWorkerResponse,
	type InstallSnapshot,
	type InstallSnapshotAck,
	type InstallSnapshotInput,
	type ProductPage,
	type ProductResponse,
	type ProductToken,
} from '$lib/render/optics/bounded-protocol';
import {
	createBoundedWorkerClient,
	type BoundedWorkerLike,
} from '$lib/render/optics/bounded-worker';
import {
	createBoundedWorkerHost,
	type BoundedProductContext,
	type BoundedWorkerHost,
	type BoundedWorkerHostOptions,
} from '$lib/render/optics/bounded-worker-host';
import type { RequestProductInput } from '$lib/render/optics/bounded-worker';

const EPOCH = { project: 'p1', source: 1, assets: 2, acceptance: 3 };
const DEVICE = 7;

class ManualWorker implements BoundedWorkerLike {
	onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
	onerror: ((event: { message?: string }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	posted: { message: BoundedWorkerRequest; transfer: Transferable[] | undefined }[] = [];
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

	lastRequest(): BoundedWorkerRequest {
		const posted = this.posted.at(-1);
		if (posted === undefined) throw new Error('no worker request posted');
		return posted.message;
	}

	releases(): string[] {
		return this.posted
			.filter((entry) => entry.message.family === 'release')
			.flatMap((entry) => (entry.message as Extract<BoundedWorkerRequest, { family: 'release' }>).handles);
	}
}

/** Worker-like endpoint connected to an actual executable host implementation. */
class ConnectedHostWorker implements BoundedWorkerLike {
	onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
	onerror: ((event: { message?: string }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	posted: { message: BoundedWorkerRequest; transfer: Transferable[] | undefined }[] = [];
	terminated = 0;
	readonly host: BoundedWorkerHost;

	constructor(options: BoundedWorkerHostOptions = {}) {
		this.host = createBoundedWorkerHost(options);
	}

	postMessage(message: unknown, transfer?: Transferable[]): void {
		const request = message as BoundedWorkerRequest;
		this.posted.push({ message: request, transfer });
		queueMicrotask(() => {
			void this.host.receive(request, (response, responseTransfer = []) => {
				this.onmessage?.({ data: response } as MessageEvent<unknown>);
			});
		});
	}

	terminate(): void {
		this.terminated += 1;
	}

	releases(): string[] {
		return this.posted
			.filter((entry) => entry.message.family === 'release')
			.flatMap((entry) => (entry.message as Extract<BoundedWorkerRequest, { family: 'release' }>).handles);
	}
}

/** Holds worker replies until `deliver()`: replies already in flight when the client acts. */
class HeldRepliesWorker extends ConnectedHostWorker {
	hold = false;
	held: unknown[] = [];
	override postMessage(message: unknown, transfer?: Transferable[]): void {
		const request = message as BoundedWorkerRequest;
		this.posted.push({ message: request, transfer });
		queueMicrotask(() => {
			void this.host.receive(request, (response) => {
				if (this.hold) this.held.push(response);
				else this.onmessage?.({ data: response } as MessageEvent<unknown>);
			});
		});
	}
	deliver(): void {
		this.hold = false;
		for (const data of this.held.splice(0)) this.onmessage?.({ data } as MessageEvent<unknown>);
	}
}

async function flush(): Promise<void> {
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function makeSnapshot(
	requestId: number,
	hash = 'manifest-a',
	overrides: Partial<InstallSnapshotInput> = {},
): InstallSnapshotInput {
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
			geometryHash: `geom-${hash}`,
			coverageHash: `cov-${hash}`,
			textureHash: `tex-${hash}`,
			byteLength: 16,
		},
		changed: [
			{
				name: 'geometry',
				bytes: new ArrayBuffer(16),
				byteLength: 16,
			},
		],
		released: [],
		...overrides,
	};
}

function makeToken(id = 1, overrides: Partial<ProductToken> = {}): ProductToken {
	return {
		id,
		project: 'p1',
		epoch: EPOCH,
		acceptedRevision: 'rev-1',
		dependencySignature: 'dep',
		producer: 'diffuse-d1',
		producerVersion: 'd1/1',
		purpose: 'coarse',
		deviceGeneration: DEVICE,
		...overrides,
	};
}

function makeProductRequest(
	token: ProductToken,
	snapshotId = 'snap-manifest-a',
	overrides: Partial<RequestProductInput['recipe']> = {},
): RequestProductInput {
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
			...overrides,
		},
	};
}

function ackFor(
	posted: InstallSnapshot,
	overrides: Partial<InstallSnapshotAck> = {},
): InstallSnapshotAck {
	return {
		family: 'install-snapshot-ack',
		requestId: posted.requestId,
		realm: posted.realm,
		deviceGeneration: posted.deviceGeneration,
		epoch: posted.epoch,
		acceptedRevision: posted.acceptedRevision,
		dependencySignature: posted.dependencySignature,
		snapshotId: posted.snapshotId,
		manifestHash: posted.manifest.hash,
		ok: true,
		released: [],
		...overrides,
	};
}

function pageReply(
	token: ProductToken,
	snapshotId: string,
	realm: number,
	lease = 'lease-raw',
	overrides: Partial<ProductResponse> = {},
): ProductResponse {
	return {
		family: 'product',
		token,
		tokenId: token.id,
		realm,
		deviceGeneration: DEVICE,
		snapshotId,
		epoch: token.epoch,
		page: {
			kind: 'page',
			page: 0,
			resolution: 32,
			achievedError: 0.01,
			achievedSupport: ['direct'],
			sampleCount: 64,
			varianceCount: 64,
			byteLength: 8,
			lease,
			bytes: new ArrayBuffer(8),
			final: true,
		},
		...overrides,
	};
}

async function installCreating(
	client: ReturnType<typeof createBoundedWorkerClient>,
	workers: ManualWorker[],
	snapshot: InstallSnapshotInput,
): Promise<{ worker: ManualWorker; ack: InstallSnapshotAck }> {
	const promise = client.installSnapshot(snapshot);
	const worker = workers.at(-1);
	if (worker === undefined) throw new Error('install did not create a worker');
	const posted = worker.lastRequest() as InstallSnapshot;
	expect(posted.family).toBe('install-snapshot');
	expect(posted.realm).toBeGreaterThan(0);
	expect(posted.deviceGeneration).toBe(DEVICE);
	worker.deliver(ackFor(posted));
	return { worker, ack: await promise };
}

describe('I1 bounded worker client and executable host boundary', () => {
	it('runs the four bounded families through a real host, scopes handles and retires after the last consumer', async () => {
		let hostCalls = 0;
		const worker = new ConnectedHostWorker({
			integrateSnapshot: ({ changed }) => {
				hostCalls += 1;
				expect(changed.has('geometry')).toBe(true);
			},
			requestProduct: (context) => {
				expect(
					context.emitHeader({
						kind: 'coarse',
						resolution: 32,
						support: ['direct'],
						sampleCount: 64,
						varianceCount: 64,
						byteLength: 8,
					}),
				).toBe(true);
				const bytes = new ArrayBuffer(16);
				expect(
					context.emitPage({
						kind: 'page',
						page: 0,
						resolution: 32,
						achievedError: 0.01,
						achievedSupport: ['direct'],
						sampleCount: 64,
						varianceCount: 64,
						byteLength: bytes.byteLength,
						bytes,
						final: true,
					}),
				).toBe(true);
			},
		});
		const client = createBoundedWorkerClient({
			createWorker: () => worker,
			deviceGeneration: () => DEVICE,
		});
		const snapshot = makeSnapshot(1);
		const installed = client.installSnapshot(snapshot);
		const installPost = worker.posted[0]!;
		expect(installPost.transfer).toEqual([snapshot.changed[0]!.bytes]);
		await expect(installed).resolves.toMatchObject({ ok: true, realm: 1, deviceGeneration: DEVICE });
		expect(hostCalls).toBe(1);
		expect(client.manifest()?.manifest.hash).toBe('manifest-a');
		expect(client.snapshotId()).toBe('snap-manifest-a');

		const token = makeToken(10);
		let headerLease: string | null = null;
		let pageLease: string | null = null;
		let pageFinal = false;
		const request = client.requestProduct(makeProductRequest(token), {
			onHeader(header) {
				headerLease = header.lease;
			},
			onPage(page) {
				pageLease = page.lease;
				pageFinal = page.final;
			},
		});
		await request.promise;
		expect(headerLease).not.toBeNull();
		expect(pageLease).not.toBeNull();
		expect(pageFinal).toBe(true);
		const parsed = parseBoundedHandle(headerLease!);
		expect(parsed).toMatchObject({
			realm: 1,
			deviceGeneration: DEVICE,
			snapshotGeneration: 1,
			snapshotId: 'snap-manifest-a',
		});
		expect(worker.host.stats()).toMatchObject({
			snapshotId: 'snap-manifest-a',
			snapshotGeneration: 1,
			activeRequests: 0,
			liveLeases: 2,
		});
		expect(client.stats()).toMatchObject({ liveHandles: 2, activeRequests: 0 });

		client.release([headerLease!, pageLease!], token.id);
		await flush();
		expect(client.stats()).toMatchObject({
			liveHandles: 0,
			releasedLeases: 2,
			retiredHandles: 2,
		});
		expect(worker.host.stats()).toMatchObject({ liveLeases: 0, releasedLeases: 2 });
		const releases = worker.posted.filter((entry) => entry.message.family === 'release');
		expect(releases).toHaveLength(1);
		expect((releases[0]!.message as Extract<BoundedWorkerRequest, { family: 'release' }>).realm).toBe(1);
		expect(
			(releases[0]!.message as Extract<BoundedWorkerRequest, { family: 'release' }>).handles,
		).toEqual([parsed!.raw, parseBoundedHandle(pageLease!)!.raw]);
		client.dispose();
		worker.host.dispose();
	});

	it('keeps previous snapshot authority until a complete matching ack and rejects mismatched acknowledgements', async () => {
		const workers: ManualWorker[] = [];
		const client = createBoundedWorkerClient({
			createWorker: () => {
				const worker = new ManualWorker();
				workers.push(worker);
				return worker;
			},
			deviceGeneration: () => DEVICE,
		});
		const snapshotA = makeSnapshot(1, 'manifest-a');
		const first = client.installSnapshot(snapshotA);
		const worker = workers[0]!;
		const postedA = worker.lastRequest() as InstallSnapshot;
		expect(client.manifest()).toBeNull();
		expect(client.snapshotId()).toBeNull();
		expect(client.stats().pendingInstalls).toBe(1);
		// Requests cannot target an unacknowledged snapshot.
		await expect(
			client.requestProduct(makeProductRequest(makeToken(2)), { onPage: () => {} }).promise,
		).rejects.toThrow('snapshot-not-acknowledged');
		expect(worker.posted.filter((entry) => entry.message.family === 'request-product')).toHaveLength(0);
		worker.deliver(ackFor(postedA));
		await expect(first).resolves.toMatchObject({ ok: true });
		expect(client.manifest()?.manifest.hash).toBe('manifest-a');
		expect(client.snapshotId()).toBe('snap-manifest-a');
		expect(client.stats()).toMatchObject({ snapshotGeneration: 1, acceptedRealm: 1, restarts: 0 });

		const mismatches: Partial<InstallSnapshotAck>[] = [
			{ epoch: { project: 'p1', source: 1, acceptance: 3 } as never },
			{ epoch: { ...EPOCH, assets: 99 } },
			{ acceptedRevision: 'rev-wrong' },
			{ dependencySignature: 'dep-wrong' },
			{ snapshotId: 'snap-wrong' },
			{ manifestHash: 'hash-wrong' },
			{ realm: 99 },
			{ deviceGeneration: DEVICE + 1 },
			{ released: 'not-a-list' as never },
			{ ok: 'yes' as never },
		];
		let requestId = 2;
		for (const override of mismatches) {
			const snapshot = makeSnapshot(requestId++, 'manifest-b');
			const pending = client.installSnapshot(snapshot);
			const posted = worker.lastRequest() as InstallSnapshot;
			expect(client.manifest()?.manifest.hash).toBe('manifest-a');
			expect(client.snapshotId()).toBe('snap-manifest-a');
			worker.deliver(ackFor(posted, override));
			await expect(pending).rejects.toThrow('mismatched-install-ack');
			expect(client.manifest()?.manifest.hash).toBe('manifest-a');
			expect(client.snapshotId()).toBe('snap-manifest-a');
			expect(client.stats().pendingInstalls).toBe(0);
		}
		expect(client.stats().rejectedAcks).toBe(mismatches.length);

		// A fully matching negative acknowledgement is a refusal, not authority.
		const refusedSnapshot = makeSnapshot(requestId++, 'manifest-b');
		const refused = client.installSnapshot(refusedSnapshot);
		const refusedPosted = worker.lastRequest() as InstallSnapshot;
		worker.deliver(ackFor(refusedPosted, { ok: false, reason: 'manifest-mismatch' }));
		await expect(refused).resolves.toMatchObject({ ok: false, reason: 'manifest-mismatch' });
		expect(client.manifest()?.manifest.hash).toBe('manifest-a');

		const snapshotB = makeSnapshot(requestId++, 'manifest-b');
		const pendingB = client.installSnapshot(snapshotB);
		const postedB = worker.lastRequest() as InstallSnapshot;
		// While install is pending, old and new requests wait; old authority is retained.
		await expect(
			client.requestProduct(makeProductRequest(makeToken(3)), { onPage: () => {} }).promise,
		).rejects.toThrow('snapshot-install-pending');
		await expect(
			client.requestProduct(makeProductRequest(makeToken(4), 'snap-manifest-b'), {
				onPage: () => {},
			}).promise,
		).rejects.toThrow('snapshot-install-pending');
		worker.deliver(ackFor(postedB));
		await expect(pendingB).resolves.toMatchObject({ ok: true });
		expect(client.manifest()?.manifest.hash).toBe('manifest-b');
		expect(client.snapshotId()).toBe('snap-manifest-b');
		expect(client.stats().snapshotGeneration).toBe(2);

		// Complete token identity is enforced before any worker request is posted.
		await expect(
			client.requestProduct(
				makeProductRequest(makeToken(5, { epoch: { ...EPOCH, acceptance: 99 } }), 'snap-manifest-b'),
				{ onPage: () => {} },
			).promise,
		).rejects.toThrow('epoch-mismatch');
		await expect(
			client.requestProduct(
				makeProductRequest(makeToken(6, { deviceGeneration: DEVICE + 1 }), 'snap-manifest-b'),
				{ onPage: () => {} },
			).promise,
		).rejects.toThrow('generation-mismatch');
		await expect(
			client.requestProduct(makeProductRequest(makeToken(7), 'snap-manifest-a'), {
				onPage: () => {},
			}).promise,
		).rejects.toThrow('snapshot-mismatch');
		expect(worker.posted.filter((entry) => entry.message.family === 'request-product')).toHaveLength(0);
		client.dispose();
	});

	it('isolates stale realm callbacks and restores the authoritative manifest once on a fresh realm', async () => {
		const workers: ManualWorker[] = [];
		let restoreCalls = 0;
		const retired: string[][] = [];
		const passive = vi.fn();
		const client = createBoundedWorkerClient({
			createWorker: () => {
				const worker = new ManualWorker();
				workers.push(worker);
				return worker;
			},
			restoreManifest: (previous) => {
				restoreCalls += 1;
				return makeSnapshot(100 + restoreCalls, previous.manifest.hash, {
					snapshotId: previous.snapshotId,
					changed: [
						{ name: 'geometry', bytes: new ArrayBuffer(16), byteLength: 16 },
					],
				});
			},
			onHandlesRetired: (handles) => retired.push([...handles]),
			onPassiveFallback: passive,
			deviceGeneration: () => DEVICE,
		});
		const { worker: worker1 } = await installCreating(client, workers, makeSnapshot(1, 'manifest-a'));
		const oldHandler = worker1.onmessage!;
		const token = makeToken(20);
		const pending = client.requestProduct(makeProductRequest(token), { onPage: () => {} });
		worker1.deliver(
			pageReply(token, 'snap-manifest-a', 1, 'old-live', {
				page: {
					kind: 'page',
					page: 0,
					resolution: 32,
					achievedError: 0.01,
					achievedSupport: ['direct'],
					sampleCount: 32,
					varianceCount: 32,
					byteLength: 8,
					lease: 'old-live',
					bytes: new ArrayBuffer(8),
					final: false,
				},
			}),
		);
		expect(client.stats().liveHandles).toBe(1);
		worker1.crash();
		await expect(pending.promise).rejects.toThrow('worker-error');
		expect(worker1.terminated).toBe(1);
		expect(retired).toHaveLength(1);
		expect(workers).toHaveLength(2);
		const worker2 = workers[1]!;
		const restorePost = worker2.lastRequest() as InstallSnapshot;
		expect(restorePost.family).toBe('install-snapshot');
		expect(restorePost.realm).toBe(2);
		expect(restorePost.snapshotId).toBe('snap-manifest-a');
		expect(restorePost.changed[0]!.bytes.byteLength).toBe(16);
		expect(client.stats()).toMatchObject({
			restarts: 1,
			pendingInstalls: 1,
			acceptedRealm: 1,
			snapshotGeneration: 1,
			liveHandles: 0,
		});
		await expect(
			client.requestProduct(makeProductRequest(makeToken(21)), { onPage: () => {} }).promise,
		).rejects.toThrow('snapshot-install-pending');

		// A saved callback from the dead realm must not acknowledge the restore or
		// touch current pending state.
		const staleRepliesBefore = client.stats().staleRealmReplies;
		oldHandler({
			data: ackFor({
				...(restorePost as InstallSnapshot),
				realm: restorePost.realm,
				deviceGeneration: DEVICE,
			}),
		} as MessageEvent<unknown>);
		expect(client.stats().staleRealmReplies).toBeGreaterThan(staleRepliesBefore);
		expect(client.stats()).toMatchObject({
			pendingInstalls: 1,
			acceptedRealm: 1,
			snapshotGeneration: 1,
		});

		worker2.deliver(ackFor(restorePost));
		await flush();
		expect(client.manifest()?.manifest.hash).toBe('manifest-a');
		expect(client.stats()).toMatchObject({
			restarts: 1,
			pendingInstalls: 0,
			acceptedRealm: 2,
			snapshotGeneration: 2,
		});
		const token3 = makeToken(23);
		let lease: string | null = null;
		const fresh = client.requestProduct(makeProductRequest(token3), {
			onPage(page) {
				lease = page.lease;
			},
		});
		worker2.deliver(pageReply(token3, 'snap-manifest-a', 2, 'new-live-2'));
		await expect(fresh.promise).resolves.toBeUndefined();
		expect(parseBoundedHandle(lease!)).toMatchObject({ realm: 2, snapshotGeneration: 2 });
		client.release([lease!], token3.id);
		await flush();

		// Second failure in the same episode: passive fallback, no restart loop.
		worker2.crash();
		await flush();
		expect(client.stats().passiveFallback).toBe(true);
		expect(workers).toHaveLength(2);
		expect(passive).toHaveBeenCalledTimes(1);
		await expect(
			client.requestProduct(makeProductRequest(makeToken(24), 'snap-manifest-a'), {
				onPage: () => {},
			}).promise,
		).rejects.toThrow('worker-passive-fallback');

		// A changed manifest key clears passive fallback and allows one fresh restart.
		const snapshotB = makeSnapshot(200, 'manifest-b');
		const installedB = client.installSnapshot(snapshotB);
		expect(workers).toHaveLength(3);
		const worker3 = workers[2]!;
		const postedB = worker3.lastRequest() as InstallSnapshot;
		worker3.deliver(ackFor(postedB));
		await expect(installedB).resolves.toMatchObject({ ok: true });
		expect(client.stats()).toMatchObject({ passiveFallback: false, snapshotGeneration: 3 });
		worker3.crash();
		await flush();
		expect(workers).toHaveLength(4);
		const worker4 = workers[3]!;
		const restoreB = worker4.lastRequest() as InstallSnapshot;
		expect(restoreB.manifest.hash).toBe('manifest-b');
		expect(client.stats().passiveFallback).toBe(false);
		worker4.crash();
		await flush();
		expect(client.stats().passiveFallback).toBe(true);
		expect(workers).toHaveLength(4);

		// Explicit retry starts a fresh realm from the authoritative manifest.
		client.retry();
		expect(workers).toHaveLength(5);
		const worker5 = workers[4]!;
		const retryRestore = worker5.lastRequest() as InstallSnapshot;
		worker5.deliver(ackFor(retryRestore));
		await flush();
		expect(client.stats()).toMatchObject({
			passiveFallback: false,
			restarts: 0,
			acceptedRealm: 5,
		});
		client.dispose();

		// If fresh restore buffers cannot be supplied, failure goes passive without a loop.
		const noRestoreWorkers: ManualWorker[] = [];
		const noRestoreActive = vi.fn();
		const noRestore = createBoundedWorkerClient({
			createWorker: () => {
				const worker = new ManualWorker();
				noRestoreWorkers.push(worker);
				return worker;
			},
			onPassiveFallback: noRestoreActive,
			deviceGeneration: () => DEVICE,
		});
		const { worker: firstWorker } = await installCreating(
			noRestore,
			noRestoreWorkers,
			makeSnapshot(1, 'manifest-a'),
		);
		firstWorker.crash();
		await flush();
		expect(noRestore.stats().passiveFallback).toBe(true);
		expect(noRestoreWorkers).toHaveLength(1);
		expect(noRestoreActive).toHaveBeenCalledTimes(1);
		const changed = noRestore.installSnapshot(makeSnapshot(2, 'manifest-b'));
		expect(noRestoreWorkers).toHaveLength(2);
		const secondWorker = noRestoreWorkers[1]!;
		secondWorker.deliver(ackFor(secondWorker.lastRequest() as InstallSnapshot));
		await expect(changed).resolves.toMatchObject({ ok: true });
		expect(noRestore.stats().passiveFallback).toBe(false);
		noRestore.dispose();
	});

	it('scopes handles by generation, retires superseded handles on last release, and does not leak raw release across snapshots', async () => {
		const workers: ManualWorker[] = [];
		const client = createBoundedWorkerClient({
			createWorker: () => {
				const worker = new ManualWorker();
				workers.push(worker);
				return worker;
			},
			deviceGeneration: () => DEVICE,
		});
		const { worker } = await installCreating(client, workers, makeSnapshot(1, 'manifest-a'));
		const tokenA = makeToken(30);
		let leaseA: string | null = null;
		const reqA = client.requestProduct(makeProductRequest(tokenA), {
			onPage(page) {
				leaseA = page.lease;
			},
		});
		worker.deliver(pageReply(tokenA, 'snap-manifest-a', 1, 'lease-same'));
		await reqA.promise;
		const handleA = leaseA!;
		expect(client.stats().liveHandles).toBe(1);

		// Snapshot B replaces A only after its acknowledgement.
		const installB = client.installSnapshot(makeSnapshot(2, 'manifest-b'));
		const postedB = worker.lastRequest() as InstallSnapshot;
		expect(client.manifest()?.manifest.hash).toBe('manifest-a');
		worker.deliver(ackFor(postedB));
		await expect(installB).resolves.toMatchObject({ ok: true });
		expect(client.manifest()?.manifest.hash).toBe('manifest-b');
		expect(client.stats().liveHandles).toBe(1); // held by its still-live consumer

		const tokenB = makeToken(31);
		let leaseB: string | null = null;
		const reqB = client.requestProduct(makeProductRequest(tokenB, 'snap-manifest-b'), {
			onPage(page) {
				leaseB = page.lease;
			},
		});
		worker.deliver(pageReply(tokenB, 'snap-manifest-b', 1, 'lease-same'));
		await reqB.promise;
		const handleB = leaseB!;
		expect(handleB).not.toBe(handleA);
		expect(parseBoundedHandle(handleA)).toMatchObject({ snapshotGeneration: 1, snapshotId: 'snap-manifest-a' });
		expect(parseBoundedHandle(handleB)).toMatchObject({ snapshotGeneration: 2, snapshotId: 'snap-manifest-b' });
		expect(client.stats().liveHandles).toBe(2);

		client.release([handleA], tokenA.id);
		expect(client.stats().liveHandles).toBe(1);
		expect(worker.releases()).toHaveLength(0);
		client.release([handleA], tokenA.id); // stale double release is safe/no-op
		client.release([handleB], tokenB.id);
		expect(client.stats().liveHandles).toBe(0);
		expect(worker.releases()).toEqual(['lease-same']);
		expect(worker.releases().filter((raw) => raw === 'lease-same')).toHaveLength(1);

		// Two tokens sharing one current lease: Release is sent only after the last consumer.
		const tokenC = makeToken(32);
		const tokenD = makeToken(33);
		let leaseC: string | null = null;
		let leaseD: string | null = null;
		const reqC = client.requestProduct(makeProductRequest(tokenC, 'snap-manifest-b'), {
			onPage(page) {
				leaseC = page.lease;
			},
		});
		worker.deliver(pageReply(tokenC, 'snap-manifest-b', 1, 'shared'));
		await reqC.promise;
		const reqD = client.requestProduct(makeProductRequest(tokenD, 'snap-manifest-b'), {
			onPage(page) {
				leaseD = page.lease;
			},
		});
		worker.deliver(pageReply(tokenD, 'snap-manifest-b', 1, 'shared'));
		await reqD.promise;
		expect(leaseC).toBe(leaseD);
		const releasesBefore = worker.releases().length;
		client.release([leaseC!], tokenC.id);
		expect(client.stats().liveHandles).toBe(1);
		expect(worker.releases()).toHaveLength(releasesBefore);
		client.release([leaseD!], tokenD.id);
		expect(client.stats().liveHandles).toBe(0);
		expect(worker.releases().slice(releasesBefore)).toEqual(['shared']);
		expect(client.stats().retiredHandles).toBe(3);
		client.dispose();
	});

	it('cancels an active durable request, aborts its signal, suppresses late pages and returns unused leases', async () => {
		let context: BoundedProductContext | null = null;
		let releaseHandler!: () => void;
		let aborted = false;
		const worker = new ConnectedHostWorker({
			requestProduct: (ctx) => {
				context = ctx;
				ctx.signal.addEventListener('abort', () => {
					aborted = true;
				});
				ctx.emitHeader({
					kind: 'coarse',
					resolution: 32,
					support: ['direct'],
					sampleCount: 1,
					varianceCount: 1,
					byteLength: 0,
				});
				ctx.emitPage({
					kind: 'page',
					page: 0,
					resolution: 32,
					achievedError: 0.1,
					achievedSupport: ['direct'],
					sampleCount: 1,
					varianceCount: 1,
					byteLength: 8,
					bytes: new ArrayBuffer(8),
					final: false,
				});
				return new Promise<void>((resolve) => {
					releaseHandler = resolve;
				});
			},
		});
		const client = createBoundedWorkerClient({
			createWorker: () => worker,
			deviceGeneration: () => DEVICE,
		});
		await client.installSnapshot(makeSnapshot(1));
		await flush();
		const token = makeToken(40);
		const onPage = vi.fn();
		const request = client.requestProduct(makeProductRequest(token), { onPage });
		await flush();
		expect(context).not.toBeNull();
		expect(onPage).toHaveBeenCalledTimes(1);
		expect(worker.host.stats()).toMatchObject({ activeRequests: 1, liveLeases: 2 });
		expect(client.stats().liveHandles).toBe(2);
		let rejected: unknown = null;
		request.promise.catch((error) => {
			rejected = error;
		});
		request.cancel();
		await flush();
		expect(aborted).toBe(true);
		// The producer still runs: the consumer keeps its slot until settlement proof.
		expect(rejected).toBeNull();
		expect(client.stats()).toMatchObject({ cancellingRequests: 1 });
		expect(
			context!.emitPage({
				kind: 'page',
				page: 1,
				resolution: 32,
				achievedError: 0.1,
				achievedSupport: ['direct'],
				sampleCount: 1,
				varianceCount: 1,
				byteLength: 8,
				bytes: new ArrayBuffer(8),
				final: true,
			}),
		).toBe(false);
		expect(onPage).toHaveBeenCalledTimes(1);
		releaseHandler();
		await flush();
		expect(String(rejected)).toContain('cancelled');
		expect(client.stats()).toMatchObject({ activeRequests: 0, liveHandles: 0, cancelled: 1 });
		expect(worker.host.stats()).toMatchObject({
			activeRequests: 0,
			liveLeases: 0,
			cancelled: 1,
		});
		expect(onPage).toHaveBeenCalledTimes(1);
		client.dispose();
		worker.host.dispose();
	});

	it('replaces a snapshot only after integration/ack, supersedes old products and keeps host allocator bounded', async () => {
		let releaseIntegration!: () => void;
		let integrationStarted = false;
		const worker = new ConnectedHostWorker({
			integrateSnapshot: ({ snapshot }) => {
				if (snapshot.manifest.hash === 'manifest-b') {
					integrationStarted = true;
					return new Promise<void>((resolve) => {
						releaseIntegration = resolve;
					});
				}
			},
			requestProduct: (context) => {
				if (context.token.id === 42) {
					context.emitHeader({
						kind: 'coarse',
						resolution: 32,
						support: ['direct'],
						sampleCount: 1,
						varianceCount: 1,
						byteLength: 0,
					});
					return new Promise<void>(() => {});
				}
				context.emitHeader({
					kind: 'coarse',
					resolution: 32,
					support: ['direct'],
					sampleCount: 8,
					varianceCount: 8,
					byteLength: 0,
				});
				context.emitPage({
					kind: 'page',
					page: 0,
					resolution: 32,
					achievedError: 0.01,
					achievedSupport: ['direct'],
					sampleCount: 8,
					varianceCount: 8,
					byteLength: 8,
					bytes: new ArrayBuffer(8),
					final: true,
				});
			},
		});
		const client = createBoundedWorkerClient({
			createWorker: () => worker,
			deviceGeneration: () => DEVICE,
		});
		await client.installSnapshot(makeSnapshot(1, 'manifest-a'));
		await flush();
		const tokenA = makeToken(41);
		let oldLease: string | null = null;
		let oldHeaderLease: string | null = null;
		const requestA = client.requestProduct(makeProductRequest(tokenA), {
			onHeader(header) {
				oldHeaderLease = header.lease;
			},
			onPage(page) {
				oldLease = page.lease;
			},
		});
		await requestA.promise;
		const rawOld = parseBoundedHandle(oldLease!)!.raw;

		const tokenLong = makeToken(42);
		const longRequest = client.requestProduct(makeProductRequest(tokenLong), {
			onPage: () => {},
		});
		await flush();
		expect(worker.host.stats()).toMatchObject({ activeRequests: 1, liveLeases: 3 });

		const installB = client.installSnapshot(makeSnapshot(2, 'manifest-b'));
		await flush();
		expect(integrationStarted).toBe(true);
		expect(client.manifest()?.manifest.hash).toBe('manifest-a');
		expect(client.snapshotId()).toBe('snap-manifest-a');
		expect(client.stats().pendingInstalls).toBe(1);
		const supersededExpectation = expect(longRequest.promise).rejects.toThrow('snapshot-superseded');
		releaseIntegration();
		await expect(installB).resolves.toMatchObject({ ok: true });
		await supersededExpectation;
		await flush();
		expect(client.manifest()?.manifest.hash).toBe('manifest-b');
		expect(client.snapshotId()).toBe('snap-manifest-b');
		expect(client.stats()).toMatchObject({
			pendingInstalls: 0,
			activeRequests: 0,
			liveHandles: 2,
			snapshotGeneration: 2,
		});
		expect(worker.host.stats()).toMatchObject({
			snapshotId: 'snap-manifest-b',
			snapshotGeneration: 2,
			activeRequests: 0,
			liveLeases: 0,
		});
		// Releasing the old consumer retires locally; it never sends its raw handle
		// as a Release against the new snapshot.
		client.release([oldHeaderLease!, oldLease!], tokenA.id);
		await flush();
		expect(client.stats().liveHandles).toBe(0);
		expect(worker.releases()).not.toContain(rawOld);
		client.dispose();
		worker.host.dispose();
	});

	it('refuses bad host snapshots and requests without replacing the accepted manifest', async () => {
		const worker = new ConnectedHostWorker({
			integrateSnapshot: ({ snapshot }) => snapshot.manifest.hash !== 'manifest-bad',
			requestProduct: (context) => {
				const bytes = new ArrayBuffer(8);
				expect(
					context.emitPage({
						kind: 'page',
						page: 0,
						resolution: 64,
						achievedError: 0.01,
						achievedSupport: ['direct'],
						sampleCount: 1,
						varianceCount: 1,
						byteLength: bytes.byteLength,
						bytes,
						final: false,
					}),
				).toBe(false);
				context.emitPage({
					kind: 'page',
					page: 0,
					resolution: 32,
					achievedError: 0.01,
					achievedSupport: ['direct'],
					sampleCount: 1,
					varianceCount: 1,
					byteLength: bytes.byteLength,
					bytes,
					final: true,
				});
			},
		});
		const client = createBoundedWorkerClient({
			createWorker: () => worker,
			deviceGeneration: () => DEVICE,
		});
		await client.installSnapshot(makeSnapshot(1, 'manifest-a'));
		await flush();
		const refused = client.installSnapshot(makeSnapshot(2, 'manifest-bad'));
		await expect(refused).resolves.toMatchObject({ ok: false, reason: 'manifest-mismatch' });
		expect(client.manifest()?.manifest.hash).toBe('manifest-a');
		expect(worker.host.stats()).toMatchObject({
			snapshotId: 'snap-manifest-a',
			snapshotGeneration: 1,
			rejectedInstalls: 1,
		});
		// Oversized page emission is refused by the host.
		const token = makeToken(50);
		const pages: ProductPage[] = [];
		const request = client.requestProduct(makeProductRequest(token), {
			onPage: (page) => pages.push(page),
		});
		await request.promise;
		expect(pages).toHaveLength(1);
		expect(pages[0]!.final).toBe(true);
		client.dispose();
		worker.host.dispose();
	});

	it('releases every lease when the work completes before Cancel arrives (pages in flight)', async () => {
		const page = (index: number, final: boolean) => ({
			kind: 'page' as const,
			page: index,
			resolution: 32,
			achievedError: 0.1,
			achievedSupport: ['direct' as const],
			sampleCount: 1,
			varianceCount: 1,
			byteLength: 8,
			bytes: new ArrayBuffer(8),
			final,
		});
		const worker = new HeldRepliesWorker({
			requestProduct: async (ctx) => {
				ctx.emitPage(page(0, false));
				ctx.emitPage(page(1, true));
			},
		});
		const client = createBoundedWorkerClient({ createWorker: () => worker, deviceGeneration: () => DEVICE });
		await client.installSnapshot(makeSnapshot(1));
		await flush();
		worker.hold = true;
		const onPage = vi.fn();
		const request = client.requestProduct(makeProductRequest(makeToken(41)), { onPage });
		const outcome = request.promise.then(
			() => 'resolved',
			(error) => String(error),
		);
		await flush();
		// Both pages, the last final, are already in flight when the consumer cancels.
		expect(worker.held).toHaveLength(2);
		request.cancel();
		worker.deliver();
		await flush();
		expect(await outcome).toContain('cancelled');
		expect(onPage).not.toHaveBeenCalled();
		expect(client.stats()).toMatchObject({ activeRequests: 0, liveHandles: 0 });
		expect(worker.host.stats()).toMatchObject({ activeRequests: 0, liveLeases: 0 });
		client.dispose();
		worker.host.dispose();
	});

	it('bounds retained handle/request state across repeated install, product, cancel and failure cycles', async () => {
		let seen = 0;
		const worker = new ConnectedHostWorker({
			requestProduct: (context) => {
				seen += 1;
				context.emitHeader({
					kind: 'coarse',
					resolution: 32,
					support: ['direct'],
					sampleCount: 1,
					varianceCount: 1,
					byteLength: 0,
				});
				const bytes = new ArrayBuffer(32);
				if (context.token.id > 90) {
					context.emitPage({
						kind: 'page',
						page: 0,
						resolution: 32,
						achievedError: 0.01,
						achievedSupport: ['direct'],
						sampleCount: 1,
						varianceCount: 1,
						byteLength: bytes.byteLength,
						bytes,
						final: false,
					});
					return;
				}
				context.emitPage({
					kind: 'page',
					page: 0,
					resolution: 32,
					achievedError: 0.01,
					achievedSupport: ['direct'],
					sampleCount: 1,
					varianceCount: 1,
					byteLength: bytes.byteLength,
					bytes,
					final: true,
				});
			},
		});
		const client = createBoundedWorkerClient({
			createWorker: () => worker,
			deviceGeneration: () => DEVICE,
		});
		await client.installSnapshot(makeSnapshot(1));
		await flush();
		for (let cycle = 0; cycle < 80; cycle += 1) {
			const token = makeToken(cycle + 1);
			let leases: string[] = [];
			const request = client.requestProduct(makeProductRequest(token), {
				onHeader(header) {
					leases.push(header.lease);
				},
				onPage(page) {
					leases.push(page.lease);
				},
			});
			await request.promise;
			expect(client.stats().liveHandles).toBeLessThanOrEqual(2);
			client.release(leases, token.id);
			leases = [];
			if (cycle % 16 === 0) await flush();
		}
		await flush();
		expect(client.stats()).toMatchObject({ liveHandles: 0, activeRequests: 0 });
		expect(worker.host.stats()).toMatchObject({ liveLeases: 0, activeRequests: 0 });
		expect(client.stats().retiredHandles).toBeGreaterThanOrEqual(160);
		for (let cycle = 0; cycle < 30; cycle += 1) {
			const token = makeToken(100 + cycle);
			const request = client.requestProduct(makeProductRequest(token), { onPage: () => {} });
			await flush();
			const expectation = expect(request.promise).rejects.toThrow('cancelled');
			request.cancel();
			await expectation;
			if (cycle % 10 === 0) await flush();
		}
		await flush();
		expect(seen).toBe(110);
		expect(client.stats()).toMatchObject({
			liveHandles: 0,
			activeRequests: 0,
			cancelled: 30,
		});
		expect(worker.host.stats()).toMatchObject({
			liveLeases: 0,
			activeRequests: 0,
			cancelled: 30,
		});
		expect(client.stats().retiredHandles).toBeGreaterThanOrEqual(220);
		client.dispose();
		worker.host.dispose();
	});

	it('invalidates handles and manifest authority when the renderer generation changes', async () => {
		const workers: ManualWorker[] = [];
		let generation = DEVICE;
		const client = createBoundedWorkerClient({
			createWorker: () => {
				const worker = new ManualWorker();
				workers.push(worker);
				return worker;
			},
			deviceGeneration: () => generation,
		});
		const { worker: worker1 } = await installCreating(client, workers, makeSnapshot(1));
		const token = makeToken(60);
		let lease: string | null = null;
		const request = client.requestProduct(makeProductRequest(token), {
			onPage(page) {
				lease = page.lease;
			},
		});
		worker1.deliver(pageReply(token, 'snap-manifest-a', 1, 'device-lease'));
		await request.promise;
		expect(client.stats().liveHandles).toBe(1);
		generation = DEVICE + 1;
		client.setDeviceGeneration(generation);
		expect(worker1.terminated).toBe(1);
		expect(client.stats()).toMatchObject({
			deviceGeneration: generation,
			liveHandles: 0,
			activeRequests: 0,
			manifestHash: null,
			snapshotId: null,
		});
		expect(client.manifest()).toBeNull();
		// The old handle belongs to the old device generation and is now inert.
		client.release([lease!], token.id);
		expect(client.stats().liveHandles).toBe(0);
		await expect(
			client.requestProduct(makeProductRequest(makeToken(61), 'snap-manifest-a'), {
				onPage: () => {},
			}).promise,
		).rejects.toThrow('snapshot-not-acknowledged');
		const installed = client.installSnapshot(makeSnapshot(2));
		const worker2 = workers[1]!;
		const posted = worker2.lastRequest() as InstallSnapshot;
		expect(posted.realm).toBe(2);
		expect(posted.deviceGeneration).toBe(generation);
		worker2.deliver(ackFor(posted));
		await expect(installed).resolves.toMatchObject({ ok: true, deviceGeneration: generation });
		const token2 = makeToken(62, { deviceGeneration: generation });
		let lease2: string | null = null;
		const request2 = client.requestProduct(makeProductRequest(token2), {
			onPage(page) {
				lease2 = page.lease;
			},
		});
		worker2.deliver(
			{
				...pageReply(token2, 'snap-manifest-a', 2, 'device-lease-2'),
				deviceGeneration: generation,
			},
		);
		await request2.promise;
		expect(parseBoundedHandle(lease2!)).toMatchObject({ realm: 2, deviceGeneration: generation });
		client.release([lease2!], token2.id);
		expect(client.stats().liveHandles).toBe(0);
		client.dispose();
	});

});

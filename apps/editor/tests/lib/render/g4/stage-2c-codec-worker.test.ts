import { describe, expect, it } from 'vitest';
import { admitClosedRootHistory } from '$lib/render/g4/incident-history';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { acceptedSnapshotKey } from '$lib/render/g4/snapshot';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createReceiverMeshFromDomain } from '$lib/render/g4/receiver-coverage';
import {
	compareDecodedToReference,
	decodeReceiverPageBuffers,
	encodeReceiverValuesPages,
} from '$lib/render/g4/receiver-page-codec';
import {
	createG4ReceiverWorkerClient,
	createG4ReceiverWorkerHost,
} from '$lib/render/g4/receiver-worker-delivery';
import type { BoundedWorkerLike } from '$lib/render/optics/bounded-worker';
import type { BoundedWorkerHost } from '$lib/render/optics/bounded-worker-host';
import type {
	BoundedWorkerRequest,
	InstallSnapshotInput,
	ProductToken,
} from '$lib/render/optics/bounded-protocol';
import {
	HALL_TRIAL_CEILINGS,
	makeClosedRoot,
	makeSamplingPlan,
	makeSnapshot,
	makeWorkedExampleDomain,
	scalarPowerBasis,
} from './g4-fixtures';

const EPOCH = { project: 'p1', source: 1, assets: 2, acceptance: 3 };
const DEVICE = 7;

class HostWorker implements BoundedWorkerLike {
	onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
	onerror: ((event: { message?: string }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	terminated = 0;
	constructor(
		readonly host: BoundedWorkerHost,
		readonly dispose: () => void,
	) {}
	postMessage(message: unknown): void {
		const request = message as BoundedWorkerRequest;
		queueMicrotask(() => {
			void this.host.receive(request, (response) => {
				this.onmessage?.({ data: response } as MessageEvent<unknown>);
			});
		});
	}
	terminate(): void {
		this.terminated += 1;
		this.dispose();
	}
}

async function flush(): Promise<void> {
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function makeWorkerFixture() {
	const snapshot = makeSnapshot();
	const domain = makeWorkedExampleDomain(snapshot);
	const meshResult = createReceiverMeshFromDomain(domain);
	if (!meshResult.ok) throw new Error(meshResult.message);
	const mesh = meshResult.mesh;
	const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
	const capacity = createOpticalCapacity();
	const layout = scalarPowerBasis();
	const plan = makeSamplingPlan(snapshot, { sourceId: 'A', baseGain: 3 });
	const closedRoots = [];
	for (let ordinal = 0; ordinal < 4; ordinal++) {
		const raw = makeClosedRoot({
			plan,
			ordinal,
			events: [
				{ eventId: `e-${ordinal}-a`, u: 0.25, v: 0.5, power: 1 + ordinal },
				{ eventId: `e-${ordinal}-b`, u: 1.5, v: 0.5, power: 0.5 + ordinal },
			],
		});
		const admitted = admitClosedRootHistory(raw, plan, domain);
		if (!admitted.ok) throw new Error(JSON.stringify(admitted.issues));
		closedRoots.push(admitted.value);
	}
	return { snapshot, domain, mesh, ownership, capacity, layout, plan, closedRoots };
}

function installInput(fixture: ReturnType<typeof makeWorkerFixture>): InstallSnapshotInput {
	return {
		family: 'install-snapshot',
		requestId: 1,
		epoch: EPOCH,
		acceptedRevision: 'rev-1',
		dependencySignature: 'dep',
		snapshotId: 'snap-g4',
		snapshotKey: acceptedSnapshotKey(fixture.snapshot),
		partitionGeneration: fixture.mesh.partitionGeneration,
		manifest: {
			version: 'v1',
			hash: 'h1',
			geometryHash: 'g1',
			coverageHash: 'c1',
			textureHash: 't1',
			byteLength: 16,
		},
		changed: [{ name: 'geometry', bytes: new ArrayBuffer(16), byteLength: 16 }],
		released: [],
	};
}

function tokenFor(fixture: ReturnType<typeof makeWorkerFixture>): Omit<ProductToken, 'id' | 'deviceGeneration'> {
	return {
		project: 'p1',
		epoch: EPOCH,
		acceptedRevision: 'rev-1',
		dependencySignature: 'dep',
		snapshotKey: acceptedSnapshotKey(fixture.snapshot),
		partitionGeneration: fixture.mesh.partitionGeneration,
		producer: 'g4',
		producerVersion: '2c/1',
		purpose: 'coarse',
	};
}

function makeWorkerHarness(
	fixture: ReturnType<typeof makeWorkerFixture>,
	options: { readonly yieldBetweenRoots?: boolean } = {},
) {
	const hosts: ReturnType<typeof createG4ReceiverWorkerHost>[] = [];
	const workers: HostWorker[] = [];
	const client = createG4ReceiverWorkerClient({
		createWorker: () => {
			const created = createG4ReceiverWorkerHost({
				capacity: fixture.capacity,
				ownership: fixture.ownership,
				snapshot: fixture.snapshot,
				mesh: fixture.mesh,
				layout: fixture.layout,
				sourceUnits: fixture.snapshot.units.source,
				sources: [{ sourceId: 'A', baseGain: 3, roots: 4 }],
				method: 'neumann-diffusion',
				chunks: [
					{
						sourceId: 'A',
						replicateId: 'rep-0',
						firstOrdinal: 0,
						roots: fixture.closedRoots.slice(0, 2),
					},
					{
						sourceId: 'A',
						replicateId: 'rep-0',
						firstOrdinal: 2,
						roots: fixture.closedRoots.slice(2, 4),
					},
				],
				maxPageBytes: 4096,
				yieldBetweenRoots: options.yieldBetweenRoots ?? false,
				sessionOptions: { maxEventCount: 16, maxRootScoreEntries: 64 },
			});
			hosts.push(created);
			const worker = new HostWorker(created.host, () => created.dispose());
			workers.push(worker);
			return worker;
		},
		deviceGeneration: () => DEVICE,
		restoreManifest: (previous) => ({
			...previous,
			requestId: previous.requestId + 1,
			changed: previous.changed.map((entry) => ({
				...entry,
				bytes: new ArrayBuffer(entry.byteLength),
			})),
		}),
	});
	return { client, hosts, workers };
}

describe('Stage 2c packed page codecs', () => {
	it('round-trips nonnegative and signed dipole fields within declared precision bounds', () => {
		const nonnegative = encodeReceiverValuesPages({
			cellIds: ['c1', 'c2', 'c3'],
			coveredAreasM2: [1, 2, 0.5],
			valuesByCell: { c1: [1.5], c2: [2.25], c3: [0.75] },
			dimension: 1,
			channelSignedness: [false],
			maxPageBytes: 512,
			precision: 'float32',
			fieldGeneration: 3,
			fieldKey: 'nonnegative',
		});
		expect(nonnegative.ok).toBe(true);
		if (!nonnegative.ok) return;
		const decodedNonnegative = decodeReceiverPageBuffers(nonnegative.pages.map((page) => page.bytes));
		expect(decodedNonnegative.ok).toBe(true);
		if (!decodedNonnegative.ok) return;
		const comparisonNonnegative = compareDecodedToReference({
			reference: {
				cellIds: ['c1', 'c2', 'c3'],
				coveredAreasM2: [1, 2, 0.5],
				valuesByCell: { c1: [1.5], c2: [2.25], c3: [0.75] },
				dimension: 1,
			},
			decoded: decodedNonnegative,
		});
		expect(comparisonNonnegative.ok).toBe(true);
		expect(comparisonNonnegative.withinPrecisionBound).toBe(true);
		expect(comparisonNonnegative.weightedAbsMassDecoded[0]).toBeCloseTo(
			comparisonNonnegative.weightedAbsMassReference[0]!,
			5,
		);

		const dipole = encodeReceiverValuesPages({
			cellIds: ['neg', 'pos'],
			coveredAreasM2: [1, 2],
			valuesByCell: { neg: [-2], pos: [2] },
			dimension: 1,
			channelSignedness: [true],
			maxPageBytes: 512,
			precision: 'float32',
			fieldGeneration: 4,
			fieldKey: 'dipole',
		});
		expect(dipole.ok).toBe(true);
		if (!dipole.ok) return;
		const decodedDipole = decodeReceiverPageBuffers(dipole.pages.map((page) => page.bytes));
		expect(decodedDipole.ok).toBe(true);
		if (!decodedDipole.ok) return;
		expect(decodedDipole.valuesByCell.neg![0]).toBeLessThan(0);
		expect(decodedDipole.valuesByCell.pos![0]).toBeGreaterThan(0);
		const comparisonDipole = compareDecodedToReference({
			reference: {
				cellIds: ['neg', 'pos'],
				coveredAreasM2: [1, 2],
				valuesByCell: { neg: [-2], pos: [2] },
				dimension: 1,
			},
			decoded: decodedDipole,
		});
		expect(comparisonDipole.ok).toBe(true);
		expect(comparisonDipole.weightedAbsMassReference[0]).toBeCloseTo(6, 12);
		expect(comparisonDipole.weightedAbsMassDecoded[0]).toBeCloseTo(6, 5);
		expect(comparisonDipole.weightedAbsMassRelativeError[0]).toBeLessThan(1e-6);
	});

	it('withholds NaN/Infinity and negative nonnegative channels, splits pages, and rejects corrupt checksums', () => {
		const nan = encodeReceiverValuesPages({
			cellIds: ['c1'],
			coveredAreasM2: [1],
			valuesByCell: { c1: [Number.NaN] },
			dimension: 1,
			channelSignedness: [true],
			maxPageBytes: 512,
		});
		expect(nan).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'nonfinite-field-value',
		});
		const infinite = encodeReceiverValuesPages({
			cellIds: ['c1'],
			coveredAreasM2: [1],
			valuesByCell: { c1: [Number.POSITIVE_INFINITY] },
			dimension: 1,
			channelSignedness: [true],
			maxPageBytes: 512,
		});
		expect(infinite).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'nonfinite-field-value',
		});
		const negative = encodeReceiverValuesPages({
			cellIds: ['c1'],
			coveredAreasM2: [1],
			valuesByCell: { c1: [-1] },
			dimension: 1,
			channelSignedness: [false],
			maxPageBytes: 512,
		});
		expect(negative).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'negative-nonnegative-channel',
		});
		const manyIds = Array.from({ length: 10 }, (_, index) => `cell-${index}`);
		const many = encodeReceiverValuesPages({
			cellIds: manyIds,
			coveredAreasM2: manyIds.map(() => 1),
			valuesByCell: Object.fromEntries(manyIds.map((id, index) => [id, [index + 1]])),
			dimension: 1,
			channelSignedness: [false],
			maxPageBytes: 300,
			precision: 'float64',
		});
		expect(many.ok).toBe(true);
		if (!many.ok) return;
		expect(many.pages.length).toBeGreaterThan(1);
		for (const page of many.pages) expect(page.bytes.length).toBeLessThanOrEqual(300);
		const decoded = decodeReceiverPageBuffers(many.pages.map((page) => page.bytes));
		expect(decoded.ok).toBe(true);
		if (!decoded.ok) return;
		expect(decoded.valuesByCell['cell-9']![0]).toBeCloseTo(10, 12);
		const corrupt = many.pages.map((page) => new Uint8Array(page.bytes));
		corrupt[0]![corrupt[0]!.length - 1] = corrupt[0]![corrupt[0]!.length - 1]! ^ 0xff;
		const rejected = decodeReceiverPageBuffers(corrupt);
		expect(rejected).toMatchObject({ ok: false, reason: 'checksum-mismatch' });
	});
});

describe('Stage 2c bounded worker delivery, cancellation and crash recovery', () => {
	it('publishes packed milestones through the four-family host, enforces identity, and releases leases', async () => {
		const fixture = makeWorkerFixture();
		const { client, hosts } = makeWorkerHarness(fixture);
		const ack = await client.installSnapshot(installInput(fixture));
		expect(ack).toMatchObject({
			ok: true,
			snapshotKey: acceptedSnapshotKey(fixture.snapshot),
			partitionGeneration: fixture.mesh.partitionGeneration,
		});
		const first = client.requestMilestone({
			snapshotId: 'snap-g4',
			token: tokenFor(fixture),
		});
		const firstResult = await first.promise;
		expect(firstResult.header.kind).toBe('coarse');
		expect(firstResult.pages.length).toBeGreaterThan(0);
		expect(firstResult.decoded.ok).toBe(true);
		if (!firstResult.decoded.ok) return;
		expect(firstResult.decoded.cellIds.length).toBe(
			fixture.mesh.cells.filter((cell) => cell.isLeaf).length,
		);
		const host = hosts[0]!;
		const session = host.getSession()!;
		const current = session.readCurrent();
		expect(current.ok).toBe(true);
		if (current.ok) {
			const comparison = compareDecodedToReference({
				reference: {
					cellIds: current.field.cellIds,
					coveredAreasM2: current.field.cellIds.map(
						(cellId) => current.field.cells[cellId]!.coveredAreaM2,
					),
					valuesByCell: Object.fromEntries(
						current.field.cellIds.map((cellId) => [
							cellId,
							current.field.cells[cellId]!.combinedValues,
						]),
					),
					dimension: current.field.dimension,
				},
				decoded: firstResult.decoded,
			});
			expect(comparison.ok).toBe(true);
		}
		client.release(firstResult.leases);
		expect(client.stats().liveHandles).toBe(0);

		const second = client.requestMilestone({
			snapshotId: 'snap-g4',
			token: tokenFor(fixture),
		});
		const secondResult = await second.promise;
		expect(secondResult.decoded.ok).toBe(true);
		if (secondResult.decoded.ok) {
			expect(secondResult.decoded.valuesByCell).not.toEqual(firstResult.decoded.valuesByCell);
		}
		client.release(secondResult.leases);
		expect(host.getChunksProcessed()).toBe(2);
		expect(host.getSession()!.getStatus().currentGeneration?.generation).toBe(2);

		const wrongKey = client.requestMilestone({
			snapshotId: 'snap-g4',
			token: { ...tokenFor(fixture), snapshotKey: 'wrong-key' },
		});
		await expect(wrongKey.promise).rejects.toThrow('snapshot-key-mismatch');
		const wrongPartition = client.requestMilestone({
			snapshotId: 'snap-g4',
			token: { ...tokenFor(fixture), partitionGeneration: 'wrong-partition' },
		});
		await expect(wrongPartition.promise).rejects.toThrow('partition-generation-mismatch');
		client.dispose();
	});

	it('cancels a mid-chunk worker request without corrupting the prior generation and recovers after a crash', async () => {
		const fixture = makeWorkerFixture();
		const { client, hosts } = makeWorkerHarness(fixture, { yieldBetweenRoots: true });
		const ack = await client.installSnapshot(installInput(fixture));
		expect(ack.ok).toBe(true);
		const first = client.requestMilestone({
			snapshotId: 'snap-g4',
			token: tokenFor(fixture),
		});
		const firstResult = await first.promise;
		client.release(firstResult.leases);
		const host = hosts[0]!;
		const session = host.getSession()!;
		const usedAfterPublish = fixture.capacity.stats().used.cpu;
		const generationAfterPublish = session.getStatus().currentGeneration?.generation;
		expect(generationAfterPublish).toBe(1);

		const cancelled = client.requestMilestone({
			snapshotId: 'snap-g4',
			token: tokenFor(fixture),
		});
		cancelled.cancel();
		await expect(cancelled.promise).rejects.toThrow('cancelled');
		await flush();
		expect(session.getStatus().activeChunk).toBeNull();
		expect(session.getStatus().currentGeneration?.generation).toBe(1);
		expect(fixture.capacity.stats().used.cpu).toBe(usedAfterPublish);
		const stillCurrent = session.readCurrent();
		expect(stillCurrent.ok).toBe(true);
		if (stillCurrent.ok) expect(stillCurrent.generation).toBe(1);

		// Crash the worker realm: all handles retire and a replacement worker recovers.
		client._failRealmForTest('boom');
		await flush();
		expect(client.stats().liveHandles).toBe(0);
		expect(client.stats().restarts).toBeGreaterThanOrEqual(1);
		expect(hosts.length).toBeGreaterThanOrEqual(2);
		const recovered = client.requestMilestone({
			snapshotId: 'snap-g4',
			token: tokenFor(fixture),
		});
		const recoveredResult = await recovered.promise;
		expect(recoveredResult.decoded.ok).toBe(true);
		client.release(recoveredResult.leases);
		expect(client.stats().liveHandles).toBe(0);
		client.dispose();
	});
});

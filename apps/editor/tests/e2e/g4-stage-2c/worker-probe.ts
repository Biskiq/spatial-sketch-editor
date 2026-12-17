/**
 * G4 Stage 2c isolated worker probe.
 *
 * Runs in its own OS process (spawned by `run.ts`) so heap high-water and
 * latency are not shared with the test runner. It drives the progressive
 * receiver session and the bounded worker host/client over real admitted
 * closed roots and prints one JSON report line.
 */
import { performance } from 'node:perf_hooks';
import { admitClosedRootHistory, type ClosedRootRecord } from '$lib/render/g4/incident-history';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { acceptedSnapshotKey } from '$lib/render/g4/snapshot';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createReceiverMeshFromDomain } from '$lib/render/g4/receiver-coverage';
import { createDefaultBandwidthPlan } from '$lib/render/g4/receiver-bandwidth';
import {
	createProgressiveReceiverSession,
	estimateProgressiveSessionBytes,
} from '$lib/render/g4/receiver-progressive';
import {
	createG4ReceiverWorkerClient,
	createG4ReceiverWorkerHost,
} from '$lib/render/g4/receiver-worker-delivery';
import type { BoundedWorkerLike } from '$lib/render/optics/bounded-worker';
import type { BoundedWorkerHost } from '$lib/render/optics/bounded-worker-host';
import type { BoundedWorkerRequest } from '$lib/render/optics/bounded-protocol';
import {
	HALL_TRIAL_CEILINGS,
	makeClosedRoot,
	makeSamplingPlan,
	makeSnapshot,
	makeWorkedExampleDomain,
	scalarPowerBasis,
} from '../../lib/render/g4/g4-fixtures';

const EPOCH = { project: 'p1', source: 1, assets: 2, acceptance: 3 };
const DEVICE = 7;

class ProbeWorker implements BoundedWorkerLike {
	onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
	onerror: ((event: { message?: string }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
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
		this.dispose();
	}
}

async function main() {
	const snapshot = makeSnapshot();
	const domain = makeWorkedExampleDomain(snapshot);
	const meshResult = createReceiverMeshFromDomain(domain);
	if (!meshResult.ok) throw new Error(meshResult.message);
	const mesh = meshResult.mesh;
	const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
	const capacity = createOpticalCapacity();
	const layout = scalarPowerBasis();
	const plan = makeSamplingPlan(snapshot, { sourceId: 'A', baseGain: 3 });
	const closedRoots: ClosedRootRecord[] = [];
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
	const bandwidthPlan = createDefaultBandwidthPlan(mesh, {
		mode: 'feature-half',
		nRef: 4,
		floorRadiusM: 0.1,
		ceilingRadiusM: 4,
	});
	const heapBefore = process.memoryUsage().heapUsed;
	let heapPeak = heapBefore;
	const sampleHeap = () => {
		heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
	};
	const estimate = estimateProgressiveSessionBytes({
		mesh,
		dimension: 1,
		sourceCount: 1,
		plannedRootsTotal: 4,
		maxEventCount: 16,
		maxRootScoreEntries: 64,
	});
	const created = createProgressiveReceiverSession({
		mesh,
		layout,
		sourceUnits: snapshot.units.source,
		sources: [{ sourceId: 'A', baseGain: 3, roots: 4 }],
		method: 'neumann-diffusion',
		bandwidthPlan,
		ownership,
		snapshot,
		capacity,
		maxEventCount: 16,
		maxRootScoreEntries: 64,
	});
	if (!created.ok) throw new Error(created.message);
	const session = created.session;
	sampleHeap();
	const chunkLatenciesMs: number[] = [];
	const publishLatenciesMs: number[] = [];
	let typedArrayBytes = 0;
	let ledgerBytes = 0;
	let swapPeakBytes = 0;
	let coexistenceBytes = 0;
	for (let chunk = 0; chunk < 2; chunk++) {
		const chunkStart = performance.now();
		const began = session.beginChunk({
			sourceId: 'A',
			replicateId: 'rep-0',
			firstOrdinal: chunk * 2,
			count: 2,
		});
		if (!began.ok) throw new Error(began.message);
		for (const root of closedRoots.slice(chunk * 2, chunk * 2 + 2)) {
			const added = session.addRoot(root);
			if (!added.ok) throw new Error(added.message);
			sampleHeap();
		}
		const settled = session.settleChunk();
		if (!settled.ok) throw new Error(settled.message);
		chunkLatenciesMs.push(performance.now() - chunkStart);
		const publishStart = performance.now();
		const published = session.publishMilestone();
		if (!published.ok) throw new Error(published.message);
		publishLatenciesMs.push(performance.now() - publishStart);
		swapPeakBytes = Math.max(swapPeakBytes, published.swapPeakBytes);
		coexistenceBytes = Math.max(coexistenceBytes, published.coexistenceBytes);
		const status = session.getStatus();
		typedArrayBytes = Math.max(typedArrayBytes, status.typedArrayBytes);
		ledgerBytes = Math.max(ledgerBytes, status.ledgerBytes);
		sampleHeap();
	}
	// Mid-chunk cancellation waste: stage one root, cancel, settle.
	const cancelCreated = createProgressiveReceiverSession({
		mesh,
		layout,
		sourceUnits: snapshot.units.source,
		sources: [{ sourceId: 'A', baseGain: 3, roots: 4 }],
		method: 'neumann-diffusion',
		bandwidthPlan,
		ownership,
		snapshot,
		capacity,
		maxEventCount: 16,
		maxRootScoreEntries: 64,
	});
	if (!cancelCreated.ok) throw new Error(cancelCreated.message);
	const cancelSession = cancelCreated.session;
	const baselineTyped = cancelSession.getStatus().typedArrayBytes;
	const cancelBegin = cancelSession.beginChunk({
		sourceId: 'A',
		replicateId: 'rep-0',
		firstOrdinal: 0,
		count: 2,
	});
	if (!cancelBegin.ok) throw new Error(cancelBegin.message);
	const stagedRoot = cancelSession.addRoot(closedRoots[0]!);
	if (!stagedRoot.ok) throw new Error(stagedRoot.message);
	const stagedTyped = cancelSession.getStatus().typedArrayBytes;
	cancelSession.cancelChunk();
	const cancelled = cancelSession.settleChunk();
	if (!cancelled.ok || cancelled.status !== 'cancelled') throw new Error('cancel failed');
	const afterCancelTyped = cancelSession.getStatus().typedArrayBytes;
	const cancellationWasteBytes = Math.max(0, stagedTyped - baselineTyped);
	const cancellationReleasedBytes = Math.max(0, stagedTyped - afterCancelTyped);
	sampleHeap();
	const cancelReleased = cancelSession.release();
	if (!cancelReleased.ok) throw new Error('cancel session release failed');
	const sessionReleased = session.release();
	if (!sessionReleased.ok) throw new Error('session release failed');
	const sessionStatus = session.getStatus();

	// Bounded worker host/client delivery in the same isolated process.
	const hosts: ReturnType<typeof createG4ReceiverWorkerHost>[] = [];
	const client = createG4ReceiverWorkerClient({
		createWorker: () => {
			const host = createG4ReceiverWorkerHost({
				capacity,
				ownership,
				snapshot,
				mesh,
				layout,
				sourceUnits: snapshot.units.source,
				sources: [{ sourceId: 'A', baseGain: 3, roots: 4 }],
				method: 'neumann-diffusion',
				bandwidthPlan,
				chunks: [
					{
						sourceId: 'A',
						replicateId: 'rep-0',
						firstOrdinal: 0,
						roots: closedRoots.slice(0, 2),
					},
					{
						sourceId: 'A',
						replicateId: 'rep-0',
						firstOrdinal: 2,
						roots: closedRoots.slice(2, 4),
					},
				],
				maxPageBytes: 4096,
				yieldBetweenRoots: false,
				sessionOptions: { maxEventCount: 16, maxRootScoreEntries: 64 },
			});
			hosts.push(host);
			return new ProbeWorker(host.host, () => host.dispose());
		},
		deviceGeneration: () => DEVICE,
	});
	const installStart = performance.now();
	const ack = await client.installSnapshot({
		family: 'install-snapshot',
		requestId: 1,
		epoch: EPOCH,
		acceptedRevision: 'rev-1',
		dependencySignature: 'dep',
		snapshotId: 'snap-g4',
		snapshotKey: acceptedSnapshotKey(snapshot),
		partitionGeneration: mesh.partitionGeneration,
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
	});
	const installLatencyMs = performance.now() - installStart;
	if (!ack.ok) throw new Error(ack.reason ?? 'install failed');
	const token = {
		project: 'p1',
		epoch: EPOCH,
		acceptedRevision: 'rev-1',
		dependencySignature: 'dep',
		snapshotKey: acceptedSnapshotKey(snapshot),
		partitionGeneration: mesh.partitionGeneration,
		producer: 'g4',
		producerVersion: '2c/1',
		purpose: 'coarse',
	};
	const workerLatenciesMs: number[] = [];
	let workerPageBytes = 0;
	let workerPages = 0;
	for (let index = 0; index < 2; index++) {
		const start = performance.now();
		const request = client.requestMilestone({ snapshotId: 'snap-g4', token });
		const result = await request.promise;
		workerLatenciesMs.push(performance.now() - start);
		if (!result.decoded.ok) throw new Error(result.decoded.reason);
		workerPageBytes += result.pages.reduce((sum, page) => sum + page.bytes.byteLength, 0);
		workerPages += result.pages.length;
		client.release(result.leases);
		sampleHeap();
	}
	const liveHandlesAfterRelease = client.stats().liveHandles;
	client.dispose();
	const heapHighWaterBytes = Math.max(0, heapPeak - heapBefore);
	const report = {
		contract: 'g4-stage-2c-worker-probe/v1',
		isolatedProcess: true,
		pid: process.pid,
		heapBeforeBytes: heapBefore,
		heapPeakBytes: heapPeak,
		heapHighWaterBytes,
		session: {
			estimateCpuBytes: estimate.cpu,
			typedArrayBytes,
			ledgerBytes,
			ledgerMinusTypedArrayBytes: ledgerBytes - typedArrayBytes,
			swapPeakBytes,
			coexistenceBytes,
			chunkLatenciesMs,
			publishLatenciesMs,
			cancellationWasteBytes,
			cancellationReleasedBytes,
			releasedTypedArrayBytes: sessionStatus.typedArrayBytes,
		},
		worker: {
			installLatencyMs,
			milestoneLatenciesMs: workerLatenciesMs,
			pages: workerPages,
			pageBytes: workerPageBytes,
			liveHandlesAfterRelease,
			chunksProcessed: hosts[0]?.getChunksProcessed() ?? 0,
		},
		capacity: {
			usedAfterRelease: capacity.stats().used,
			peak: capacity.stats().peak,
		},
	};
	console.log(`G4_STAGE_2C_PROBE ${JSON.stringify(report)}`);
}

void main().catch((error) => {
	console.error(error instanceof Error ? error.stack ?? error.message : String(error));
	process.exitCode = 1;
});

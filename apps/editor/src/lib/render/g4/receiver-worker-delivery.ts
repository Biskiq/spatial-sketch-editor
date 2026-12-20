/**
 * G4 Stage 2c · four-family bounded worker delivery for progressive receiver
 * milestones (I1/I2).
 *
 * G4 jobs use the existing bounded protocol (`InstallSnapshot`,
 * `RequestProduct`, `Cancel`, `Release`) and the shared capacity/ownership
 * ledger. Full identity checks (`snapshotKey`, `partitionGeneration`, `realm`,
 * `deviceGeneration`) drop stale or superseded replies. Packed receiver pages
 * travel as bounded page bytes; cancellation drops non-final progress and
 * leaves the prior published generation valid.
 */
import {
	OPTICAL_CPU_TRIAL_BYTES,
	OPTICAL_GPU_TRIAL_BYTES,
	type CapacityLease,
	type OpticalCapacity,
} from '../optics/capacity';
import {
	createBoundedWorkerHost,
	type BoundedProductContext,
	type BoundedWorkerHost,
} from '../optics/bounded-worker-host';
import type { AllocationPlan } from './allocation';
import {
	createBoundedWorkerClient,
	type BoundedWorkerClientOptions,
	type BoundedWorkerLike,
} from '../optics/bounded-worker';
import type {
	BoundedHandle,
	InstallSnapshotAck,
	InstallSnapshotInput,
	ProductHeader,
	ProductPage,
	ProductRecipe,
	ProductToken,
} from '../optics/bounded-protocol';
import type { BasisLayout } from './basis-layout';
import { freezeContract } from './contract';
import type { ClosedRootRecord } from './incident-history';
import {
	admitResidentHoldingInternal,
	type OwnershipLedger,
	type ResidentHoldingHandle,
} from './ownership';
import { acceptedSnapshotKey, type AcceptedSnapshot } from './snapshot';
import type { SourceUnits } from './units';
import type { BandwidthPlan } from './receiver-bandwidth';
import type { ReceiverMesh } from './receiver-coverage';
import {
	createProgressiveReceiverSession,
	type ProgressiveSession,
	type ProgressiveSessionOptions,
	type ProgressiveSourceConfig,
} from './receiver-progressive';
import {
	decodeReceiverPageBuffers,
	encodeReceiverFieldPages,
	type DecodeReceiverPagesResult,
	type PageCodecPrecision,
} from './receiver-page-codec';
import type { ReconstructedReceiverField, ReconstructionMethod } from './receiver-reconstruction';

export const G4_RECEIVER_RECIPE_NAME = 'g4-receiver-progressive';
export const G4_RECEIVER_RECIPE_VERSION = '1';

export type G4WorkerChunk = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly firstOrdinal: number;
	readonly roots: readonly ClosedRootRecord[];
};

export type G4WorkerProgressEvent =
	| { readonly type: 'chunk-start'; readonly chunkIndex: number; readonly roots: number }
	| { readonly type: 'root'; readonly chunkIndex: number; readonly ordinal: number }
	| { readonly type: 'cancelled'; readonly chunkIndex: number; readonly received: number }
	| {
			readonly type: 'published';
			readonly chunkIndex: number;
			readonly generation: number;
			readonly milestoneId: string;
			readonly totalBytes: number;
			readonly pages: number;
	  }
	| { readonly type: 'pages-emitted'; readonly chunkIndex: number; readonly pages: number };

export type G4ReceiverWorkerHostOptions = {
	readonly capacity: OpticalCapacity;
	readonly ownership: OwnershipLedger;
	readonly snapshot: AcceptedSnapshot;
	readonly mesh: ReceiverMesh;
	readonly layout: BasisLayout;
	readonly sourceUnits: SourceUnits;
	readonly sources: readonly ProgressiveSourceConfig[];
	readonly method: ReconstructionMethod;
	readonly bandwidthPlan?: BandwidthPlan;
	readonly chunks: readonly G4WorkerChunk[];
	readonly maxPageBytes?: number;
	readonly precision?: PageCodecPrecision;
	readonly yieldBetweenRoots?: boolean;
	readonly expectedSnapshotKey?: string;
	readonly expectedPartitionGeneration?: string;
	readonly onProgress?: (event: G4WorkerProgressEvent) => void;
	readonly sessionOptions?: Partial<
		Pick<
			ProgressiveSessionOptions,
			| 'functional'
			| 'channelSignedness'
			| 'spectralDualMap'
			| 'unitConversion'
			| 'expectedSpectrumKey'
			| 'maxEventCount'
			| 'maxRootScoreEntries'
			| 'neumann'
			| 'sinkhorn'
			| 'capacityOwner'
			| 'wrapperBytes'
		>
	>;
};

export type G4ReceiverWorkerHost = {
	readonly host: BoundedWorkerHost;
	getSession(): ProgressiveSession | null;
	getChunksProcessed(): number;
	dispose(): void;
};

import { yieldCooperative } from '../optics/yield';

const yieldTask = yieldCooperative;

type PageTransferAccounting = {
	readonly tokenId: number;
	readonly lease: CapacityLease;
	readonly handle: ResidentHoldingHandle;
	readonly bytes: number;
	liveLeases: number;
	requestDone: boolean;
	closed: boolean;
};

/** Conservative upper bound for encoded page buffers plus transferred copies. */
function estimatePageTransferBytes(
	field: ReconstructedReceiverField,
	precision: PageCodecPrecision,
	fieldKey: string,
): number {
	const bytesPerValue = precision === 'float64' ? 8 : 4;
	const dimension = Math.max(1, field.dimension);
	const cellCount = field.cellIds.length;
	const payloadBytes = cellCount * dimension * bytesPerValue;
	let cellIdBytes = 0;
	for (const cellId of field.cellIds) cellIdBytes += cellId.length * 6 + 3;
	const fieldKeyBytes = fieldKey.length * 6 + 2;
	const pageOverhead = 64 + 256 + fieldKeyBytes + dimension * (6 + 3 * 32);
	const encodedUpperBound = payloadBytes + cellIdBytes + cellCount * (33 + pageOverhead);
	return Math.max(1, encodedUpperBound * 2);
}

function makePageAccountPlan(planId: string, bytes: number, generationKey: string): AllocationPlan {
	const entryId = `${planId}-entry`;
	return freezeContract({
		planVersion: 2 as const,
		planId,
		phases: [
			{ name: 'stage', active: true, entryIds: [entryId] },
			{ name: 'commit', active: true, entryIds: [entryId] },
		],
		entries: [
			freezeContract({
				id: entryId,
				domain: 'cpu' as const,
				category: 'scratch' as const,
				kind: 'independent' as const,
				bytes,
				generationKey,
				generationState: 'incoming' as const,
				provenance: 'g4-worker-page-transfer',
				live: true,
			}),
		],
		ceilings: { cpu: OPTICAL_CPU_TRIAL_BYTES, gpu: OPTICAL_GPU_TRIAL_BYTES },
		headroomBytes: 0,
		sharedHeadroomOwner: 'g4-ledger',
		streaming: true,
	});
}

export function createG4ReceiverWorkerHost(
	options: G4ReceiverWorkerHostOptions,
): G4ReceiverWorkerHost {
	const expectedSnapshotKey = options.expectedSnapshotKey ?? acceptedSnapshotKey(options.snapshot);
	const expectedPartitionGeneration =
		options.expectedPartitionGeneration ?? options.mesh.partitionGeneration;
	let session: ProgressiveSession | null = null;
	let chunksProcessed = 0;
	const maxPageBytes = options.maxPageBytes ?? 8 * 1024 * 1024;
	const pageAccounting = new Map<number, PageTransferAccounting>();
	const closePageAccounting = (accounting: PageTransferAccounting) => {
		if (accounting.closed) return;
		accounting.closed = true;
		pageAccounting.delete(accounting.tokenId);
		if (options.ownership.isResidentLive(accounting.handle))
			options.ownership.releaseResident(accounting.handle);
		else if (!accounting.lease.released()) accounting.lease.release();
	};

	const host = createBoundedWorkerHost({
		onLeaseAllocated(lease) {
			const accounting = pageAccounting.get(lease.tokenId);
			if (accounting) accounting.liveLeases += 1;
		},
		onLeaseReleased(lease) {
			const accounting = pageAccounting.get(lease.tokenId);
			if (!accounting) return;
			accounting.liveLeases = Math.max(0, accounting.liveLeases - 1);
			if (accounting.liveLeases === 0 && accounting.requestDone) closePageAccounting(accounting);
		},
		async integrateSnapshot({ snapshot }) {
			if (snapshot.snapshotKey !== expectedSnapshotKey) throw new Error('snapshot-key-mismatch');
			if (snapshot.partitionGeneration !== expectedPartitionGeneration)
				throw new Error('partition-generation-mismatch');
			const created = createProgressiveReceiverSession({
				mesh: options.mesh,
				layout: options.layout,
				sourceUnits: options.sourceUnits,
				sources: options.sources,
				method: options.method,
				...(options.bandwidthPlan ? { bandwidthPlan: options.bandwidthPlan } : {}),
				ownership: options.ownership,
				snapshot: options.snapshot,
				capacity: options.capacity,
				...(options.sessionOptions ?? {}),
			});
			if (!created.ok) throw new Error(created.reason);
			const previous = session;
			session = created.session;
			chunksProcessed = 0;
			if (previous) previous.release();
			return {
				detail: {
					sessionId: created.session.sessionId,
					estimateBytes: created.session.estimate.cpu,
				},
			};
		},
		async requestProduct(context: BoundedProductContext) {
			if (context.recipe.name !== G4_RECEIVER_RECIPE_NAME) throw new Error('unsupported-recipe');
			if (session === null) throw new Error('snapshot-not-installed');
			const chunkIndex = chunksProcessed;
			const chunk = options.chunks[chunkIndex];
			if (!chunk) throw new Error('no-chunks-remaining');
			const activeSession = session;
			const begin = activeSession.beginChunk({
				sourceId: chunk.sourceId,
				replicateId: chunk.replicateId,
				firstOrdinal: chunk.firstOrdinal,
				count: chunk.roots.length,
			});
			if (!begin.ok) throw new Error(begin.reason);
			options.onProgress?.({
				type: 'chunk-start',
				chunkIndex,
				roots: chunk.roots.length,
			});
			const abortChunk = () => {
				const received = activeSession.getStatus().activeChunk?.received ?? 0;
				activeSession.cancelChunk();
				const settled = activeSession.settleChunk();
				options.onProgress?.({ type: 'cancelled', chunkIndex, received });
				return settled;
			};
			for (const root of chunk.roots) {
				if (context.signal.aborted) {
					abortChunk();
					return;
				}
				const added = activeSession.addRoot(root);
				if (!added.ok) {
					abortChunk();
					throw new Error(added.reason);
				}
				options.onProgress?.({
					type: 'root',
					chunkIndex,
					ordinal: root.draw.ordinal,
				});
				if (options.yieldBetweenRoots !== false) await yieldTask();
			}
			if (context.signal.aborted) {
				abortChunk();
				return;
			}
			const settled = activeSession.settleChunk();
			if (!settled.ok) throw new Error(settled.reason);
			if (settled.status === 'cancelled') return;
			if (context.signal.aborted) {
				// The chunk already committed; keep the host cursor aligned with session state.
				chunksProcessed += 1;
				return;
			}
			const milestoneId = `milestone-${chunkIndex + 1}`;
			const published = activeSession.publishMilestone({ milestoneId });
			if (!published.ok) throw new Error(published.reason);
			chunksProcessed += 1;
			if (context.signal.aborted) return;
			const precision: PageCodecPrecision = options.precision ?? 'float32';
			const pageTransferBytes = estimatePageTransferBytes(published.field, precision, milestoneId);
			const pageOwner = `${options.sessionOptions?.capacityOwner ?? 'g4-receiver-progressive'}:page-transfer`;
			const pageLease = options.capacity.reserve(pageOwner, {
				cpu: pageTransferBytes,
				gpu: 0,
			});
			if (!pageLease) throw new Error('allocation-refused');
			const pageId = `g4-worker-pages-${context.token.id}`;
			const pageAdmission = admitResidentHoldingInternal(
				options.ownership,
				options.snapshot,
				'retained-generation',
				makePageAccountPlan(`plan-${pageId}`, pageTransferBytes, pageId),
				{
					token: { owner: pageOwner, tokenId: context.token.id },
					onRelease: () => {
						if (!pageLease.released()) pageLease.release();
					},
				},
			);
			if (!pageAdmission.ok) {
				pageLease.release();
				throw new Error('allocation-refused');
			}
			if (pageAccounting.has(context.token.id)) {
				if (options.ownership.isResidentLive(pageAdmission.handle))
					options.ownership.releaseResident(pageAdmission.handle);
				else if (!pageLease.released()) pageLease.release();
				throw new Error('duplicate-page-accounting');
			}
			const accounting: PageTransferAccounting = {
				tokenId: context.token.id,
				lease: pageLease,
				handle: pageAdmission.handle,
				bytes: pageTransferBytes,
				liveLeases: 0,
				requestDone: false,
				closed: false,
			};
			pageAccounting.set(context.token.id, accounting);
			try {
				const encoded = encodeReceiverFieldPages({
					field: published.field,
					maxPageBytes,
					precision,
					fieldKey: milestoneId,
					fieldGeneration: published.generation,
				});
				if (!encoded.ok) throw new Error(encoded.reason);
				if (context.signal.aborted) return;
				const totalRoots = Object.values(published.rootsBySource).reduce(
					(sum, roots) => sum + roots,
					0,
				);
				options.onProgress?.({
					type: 'published',
					chunkIndex,
					generation: published.generation,
					milestoneId,
					totalBytes: encoded.totalBytes,
					pages: encoded.pages.length,
				});
				if (context.signal.aborted) return;
				const headerOk = context.emitHeader({
					kind: 'coarse',
					resolution: 1,
					support: [milestoneId],
					sampleCount: totalRoots,
					varianceCount: 0,
					byteLength: Math.min(encoded.totalBytes, maxPageBytes),
				});
				if (!headerOk) return;
				for (let pageIndex = 0; pageIndex < encoded.pages.length; pageIndex++) {
					if (context.signal.aborted) return;
					const page = encoded.pages[pageIndex]!;
					const bytes = page.bytes.buffer.slice(
						page.bytes.byteOffset,
						page.bytes.byteOffset + page.bytes.byteLength,
					) as ArrayBuffer;
					const emitted = context.emitPage({
						kind: 'page',
						page: pageIndex,
						resolution: 1,
						achievedError: null,
						achievedSupport: [milestoneId],
						sampleCount: totalRoots,
						varianceCount: 0,
						byteLength: bytes.byteLength,
						bytes,
						final: pageIndex === encoded.pages.length - 1,
					});
					if (!emitted) return;
				}
				options.onProgress?.({
					type: 'pages-emitted',
					chunkIndex,
					pages: encoded.pages.length,
				});
			} finally {
				accounting.requestDone = true;
				if (accounting.liveLeases === 0) closePageAccounting(accounting);
			}
		},
	});

	return {
		host,
		getSession: () => session,
		getChunksProcessed: () => chunksProcessed,
		dispose() {
			host.dispose();
			for (const accounting of [...pageAccounting.values()]) closePageAccounting(accounting);
			if (session) {
				session.release();
				session = null;
			}
		},
	};
}

export type G4ProductTokenInput = Omit<ProductToken, 'id' | 'deviceGeneration'> & {
	readonly id?: number;
	readonly deviceGeneration?: number;
};

export type G4MilestoneRequest = {
	readonly snapshotId: string;
	readonly token: G4ProductTokenInput;
	readonly recipe?: Partial<ProductRecipe>;
	readonly onHeader?: (header: ProductHeader) => void;
	readonly onPage?: (page: ProductPage) => void;
};

export type G4MilestoneResult = {
	readonly header: ProductHeader;
	readonly pages: readonly ProductPage[];
	readonly leases: readonly BoundedHandle[];
	readonly decoded: DecodeReceiverPagesResult;
};

export type G4ReceiverWorkerClient = {
	installSnapshot(input: InstallSnapshotInput): Promise<InstallSnapshotAck>;
	requestMilestone(input: G4MilestoneRequest): {
		readonly promise: Promise<G4MilestoneResult>;
		readonly cancel: () => void;
	};
	release(handles: readonly BoundedHandle[]): void;
	retry(): void;
	setDeviceGeneration(generation: number): void;
	dispose(): void;
	stats(): ReturnType<ReturnType<typeof createBoundedWorkerClient>['stats']>;
	_failRealmForTest(reason?: string): void;
};

export function createG4ReceiverWorkerClient(
	options: BoundedWorkerClientOptions,
): G4ReceiverWorkerClient {
	const client = createBoundedWorkerClient(options);
	return {
		installSnapshot: (input) => client.installSnapshot(input),
		requestMilestone(input) {
			const token: ProductToken = {
				...input.token,
				id: input.token.id ?? client.nextRequestId(),
				deviceGeneration: input.token.deviceGeneration ?? client.stats().deviceGeneration,
			};
			const recipe: ProductRecipe = {
				name: G4_RECEIVER_RECIPE_NAME,
				version: G4_RECEIVER_RECIPE_VERSION,
				sourceMask: [],
				pathMask: [],
				pageRange: [0, 1024],
				resolution: 1,
				seedRange: [0, 0],
				...(input.recipe ?? {}),
			};
			let header: ProductHeader | null = null;
			const pages: ProductPage[] = [];
			const leases: BoundedHandle[] = [];
			const request = client.requestProduct(
				{ family: 'request-product', snapshotId: input.snapshotId, token, recipe },
				{
					onHeader: (received) => {
						header = received;
						leases.push(received.lease);
						input.onHeader?.(received);
					},
					onPage: (page) => {
						pages.push(page);
						leases.push(page.lease);
						input.onPage?.(page);
					},
				},
			);
			const promise = request.promise.then(() => {
				if (header === null) throw new Error('missing-product-header');
				const decoded = decodeReceiverPageBuffers(pages.map((page) => page.bytes));
				return Object.freeze({
					header,
					pages: Object.freeze(pages),
					leases: Object.freeze(leases),
					decoded,
				});
			});
			return { promise, cancel: request.cancel };
		},
		release: (handles) => client.release(handles),
		retry: () => client.retry(),
		setDeviceGeneration: (generation) => client.setDeviceGeneration(generation),
		dispose: () => client.dispose(),
		stats: () => client.stats(),
		_failRealmForTest: (reason) => client._failRealmForTest(reason),
	};
}

export type { BoundedWorkerLike };

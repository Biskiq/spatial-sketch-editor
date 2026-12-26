/**
 * G4 Stage 3a · resident caustic RHS and packed-page staging under the single
 * shared capacity/ownership authority.
 *
 * Admission reserves capacity and registers a retained-generation resident
 * holding before any typed-array buffer is allocated. External
 * `ownership.releaseResident(handle)` synchronously clears every backing buffer
 * and subsequent reads fail closed (`store-released`/`snapshot-released`).
 */
import type { DiffuseCausticIdentity } from '../diffuse/engine-types';
import {
	OPTICAL_CPU_TRIAL_BYTES,
	OPTICAL_GPU_TRIAL_BYTES,
	type CapacityLease,
	type OpticalCapacity,
} from '../optics/capacity';
import type { AllocationCeilings, AllocationPlan } from './allocation';
import type { CausticQOnlyRhsSuccess, CausticRhsProvenance } from './caustic-rhs';
import { freezeContract } from './contract';
import {
	admitResidentHoldingInternal,
	type OwnershipLedger,
	type ResidentHoldingHandle,
} from './ownership';
import type { DecodeReceiverPagesResult } from './receiver-page-codec';
import { decodeReceiverPageBuffers } from './receiver-page-codec';
import { acceptedSnapshotKey, type AcceptedSnapshot } from './snapshot';

export type CausticReleaseReason = 'store-released' | 'snapshot-released';

export type CausticResidentStatus = {
	readonly released: boolean;
	readonly releaseReason: CausticReleaseReason | null;
	readonly reservedBytes: number;
	readonly typedArrayBytes: number;
	readonly ledgerBytes: number;
	readonly capacity: ReturnType<OpticalCapacity['stats']>;
	readonly ownership: ReturnType<OwnershipLedger['getStatus']>;
};

function makeResidentPlan(
	planId: string,
	bytes: number,
	generationKey: string,
	provenance: string,
	ceilings: AllocationCeilings = { cpu: OPTICAL_CPU_TRIAL_BYTES, gpu: OPTICAL_GPU_TRIAL_BYTES },
): AllocationPlan {
	const entryId = `${planId}-entry`;
	return freezeContract({
		planVersion: 2 as const,
		planId,
		phases: [
			{ name: 'resident', active: true, entryIds: [entryId] },
			{ name: 'd1-coexistence', active: true, entryIds: [entryId] },
		],
		entries: [
			freezeContract({
				id: entryId,
				domain: 'cpu' as const,
				category: 'retained-generation' as const,
				kind: 'independent' as const,
				bytes,
				generationKey,
				generationState: 'incoming' as const,
				provenance,
				live: true,
			}),
		],
		ceilings,
		headroomBytes: 0,
		sharedHeadroomOwner: 'g4-ledger',
		streaming: true,
	});
}

export function estimateCausticRhsResidentBytes(input: {
	readonly patchCount: number;
	readonly overlapMapBytes?: number;
	readonly decodedStagingBytes?: number;
	readonly d1CoexistenceBytes?: number;
	readonly includeDiagnostics?: boolean;
}): number {
	const n = Math.max(1, input.patchCount);
	const rhs = 3 * n * 8;
	const incident = 3 * n * 8;
	const diagnostics = input.includeDiagnostics === false ? 0 : 2 * 3 * n * 8;
	const metadata = n * 64;
	return (
		rhs +
		incident +
		diagnostics +
		metadata +
		Math.max(0, input.overlapMapBytes ?? 0) +
		Math.max(0, input.decodedStagingBytes ?? 0) +
		Math.max(0, input.d1CoexistenceBytes ?? 0)
	);
}

export type CausticRhsResidentOptions = {
	readonly capacity: OpticalCapacity;
	readonly ownership: OwnershipLedger;
	readonly snapshot: AcceptedSnapshot;
	readonly result: CausticQOnlyRhsSuccess;
	readonly capacityOwner?: string;
	/** What the session may hold at once; the accumulators of a kept prefix count too. */
	readonly ceilings?: AllocationCeilings;
	readonly planId?: string;
	readonly overlapMapBytes?: number;
	readonly decodedStagingBytes?: number;
	readonly d1CoexistenceBytes?: number;
};

export type CausticRhsRead = {
	readonly ok: true;
	readonly rhs: Float64Array;
	readonly incident: Float64Array;
	readonly naiveProduct: Float64Array;
	readonly restrictionDifference: Float64Array;
	readonly patchKeys: readonly string[];
	readonly status: 'qualified' | 'provisional';
	readonly identity: DiffuseCausticIdentity;
	readonly provenance: CausticRhsProvenance;
};

export type CausticRhsReadFailure = {
	readonly ok: false;
	readonly reason: CausticReleaseReason;
};

export type CausticRhsResident = {
	readonly contract: 'g4-caustic-rhs-resident/v1';
	readonly handle: ResidentHoldingHandle;
	readonly reservedBytes: number;
	getRhs(): CausticRhsRead | CausticRhsReadFailure;
	isLive(): { readonly live: boolean; readonly reason?: CausticReleaseReason };
	getStatus(): CausticResidentStatus;
	release(): { readonly ok: boolean; readonly status?: string; readonly reason?: string };
};

export type CausticRhsResidentAdmission =
	| {
			readonly ok: true;
			readonly resident: CausticRhsResident;
			readonly admission: unknown;
	  }
	| {
			readonly ok: false;
			readonly reason: 'allocation-refused';
			readonly message: string;
			readonly requiredBytes: number;
			readonly refusal?: unknown;
	  };

export function createCausticRhsResident(
	options: CausticRhsResidentOptions,
): CausticRhsResidentAdmission {
	const result = options.result;
	const n = result.patchKeys.length;
	const requiredBytes = estimateCausticRhsResidentBytes({
		patchCount: n,
		...(options.overlapMapBytes !== undefined ? { overlapMapBytes: options.overlapMapBytes } : {}),
		...(options.decodedStagingBytes !== undefined
			? { decodedStagingBytes: options.decodedStagingBytes }
			: {}),
		...(options.d1CoexistenceBytes !== undefined
			? { d1CoexistenceBytes: options.d1CoexistenceBytes }
			: {}),
	});
	const owner = options.capacityOwner ?? 'g4-stage3a-caustic-rhs';
	const lease: CapacityLease | null = options.capacity.reserve(owner, {
		cpu: requiredBytes,
		gpu: 0,
	});
	if (!lease)
		return {
			ok: false,
			reason: 'allocation-refused',
			message: `Caustic RHS requires ${requiredBytes} CPU bytes; capacity is full.`,
			requiredBytes,
		};
	let released = false;
	let releaseReason: CausticReleaseReason | null = null;
	let rhs: Float64Array | null = null;
	let incident: Float64Array | null = null;
	let naiveProduct: Float64Array | null = null;
	let restrictionDifference: Float64Array | null = null;
	const snapshotKey = acceptedSnapshotKey(options.snapshot);
	const clear = () => {
		if (rhs) rhs.fill(0);
		if (incident) incident.fill(0);
		if (naiveProduct) naiveProduct.fill(0);
		if (restrictionDifference) restrictionDifference.fill(0);
		rhs = null;
		incident = null;
		naiveProduct = null;
		restrictionDifference = null;
	};
	const planId = options.planId ?? `plan-caustic-rhs-${result.identity.snapshotKey.slice(0, 12)}`;
	const plan = makeResidentPlan(
		planId,
		requiredBytes,
		`${snapshotKey}:${result.identity.partitionGeneration}:${result.identity.basisKey}`,
		'g4-stage3a-caustic-rhs',
		options.ceilings,
	);
	const admitted = admitResidentHoldingInternal(
		options.ownership,
		options.snapshot,
		'retained-generation',
		plan,
		{
			token: { owner, tokenId: `caustic-rhs-${planId}` },
			releaseOnSnapshotAdvance: true,
			onRelease: (reason) => {
				if (!released) {
					released = true;
					releaseReason = releaseReason ?? reason ?? 'store-released';
					clear();
				}
				if (!lease.released()) lease.release();
			},
		},
	);
	if (!admitted.ok) {
		lease.release();
		return {
			ok: false,
			reason: 'allocation-refused',
			message: admitted.message,
			requiredBytes,
			refusal: admitted.refusal,
		};
	}
	// Allocation happens only after both capacity and ownership admission succeed.
	rhs = Float64Array.from(result.rhs);
	incident = Float64Array.from(result.incident);
	naiveProduct = Float64Array.from(result.naiveProduct);
	restrictionDifference = Float64Array.from(result.restrictionDifference);
	const handle = admitted.handle;

	const liveState = (): CausticReleaseReason | null => {
		if (released) return releaseReason ?? 'store-released';
		if (!options.ownership.isResidentLive(handle)) {
			released = true;
			releaseReason = releaseReason ?? 'store-released';
			clear();
			if (!lease.released()) lease.release();
			return releaseReason;
		}
		if (
			!options.ownership.isCurrentSnapshot(options.snapshot) ||
			snapshotKey !== acceptedSnapshotKey(options.snapshot)
		) {
			released = true;
			releaseReason = 'snapshot-released';
			clear();
			if (!lease.released()) lease.release();
			if (options.ownership.isResidentLive(handle)) options.ownership.releaseResident(handle);
			return 'snapshot-released';
		}
		return null;
	};

	const resident: CausticRhsResident = {
		contract: 'g4-caustic-rhs-resident/v1',
		handle,
		reservedBytes: requiredBytes,
		getRhs() {
			const reason = liveState();
			if (reason) return { ok: false, reason };
			if (!rhs || !incident || !naiveProduct || !restrictionDifference)
				return { ok: false, reason: 'store-released' };
			return {
				ok: true,
				rhs,
				incident,
				naiveProduct,
				restrictionDifference,
				patchKeys: result.patchKeys,
				status: result.status,
				identity: result.identity,
				provenance: result.provenance,
			};
		},
		isLive() {
			const reason = liveState();
			return reason ? { live: false, reason } : { live: true };
		},
		getStatus() {
			liveState();
			const typedArrayBytes =
				(rhs?.byteLength ?? 0) +
				(incident?.byteLength ?? 0) +
				(naiveProduct?.byteLength ?? 0) +
				(restrictionDifference?.byteLength ?? 0);
			return {
				released,
				releaseReason,
				reservedBytes: requiredBytes,
				typedArrayBytes,
				ledgerBytes: released ? 0 : lease.bytes().cpu + lease.bytes().gpu,
				capacity: options.capacity.stats(),
				ownership: options.ownership.getStatus(),
			};
		},
		release() {
			const result = options.ownership.releaseResident(handle);
			if (result.ok && result.status === 'released') {
				released = true;
				releaseReason = releaseReason ?? 'store-released';
				clear();
			}
			return result;
		},
	};
	return { ok: true, resident, admission: admitted.admission };
}

export type CausticPageStagingOptions = {
	readonly capacity: OpticalCapacity;
	readonly ownership: OwnershipLedger;
	readonly snapshot: AcceptedSnapshot;
	readonly pages: readonly (ArrayBuffer | Uint8Array)[];
	readonly capacityOwner?: string;
	readonly planId?: string;
	readonly decodedStagingBytes?: number;
};

export type CausticPageStaging = {
	readonly contract: 'g4-caustic-page-staging/v1';
	readonly handle: ResidentHoldingHandle;
	readonly reservedBytes: number;
	getPages(): { readonly ok: true; readonly pages: readonly Uint8Array[] } | CausticRhsReadFailure;
	decode(): DecodeReceiverPagesResult | CausticRhsReadFailure;
	isLive(): { readonly live: boolean; readonly reason?: CausticReleaseReason };
	getStatus(): CausticResidentStatus;
	release(): { readonly ok: boolean; readonly status?: string; readonly reason?: string };
};

export type CausticPageStagingAdmission =
	| { readonly ok: true; readonly staging: CausticPageStaging; readonly admission: unknown }
	| {
			readonly ok: false;
			readonly reason: 'allocation-refused';
			readonly message: string;
			readonly requiredBytes: number;
			readonly refusal?: unknown;
	  };

export function createCausticPageStaging(
	options: CausticPageStagingOptions,
): CausticPageStagingAdmission {
	const pageBytes = options.pages.reduce((sum, page) => sum + page.byteLength, 0);
	const requiredBytes = pageBytes + Math.max(0, options.decodedStagingBytes ?? pageBytes) + 256;
	const owner = options.capacityOwner ?? 'g4-stage3a-caustic-pages';
	const lease = options.capacity.reserve(owner, { cpu: requiredBytes, gpu: 0 });
	if (!lease)
		return {
			ok: false,
			reason: 'allocation-refused',
			message: `Caustic page staging requires ${requiredBytes} CPU bytes; capacity is full.`,
			requiredBytes,
		};
	let released = false;
	let releaseReason: CausticReleaseReason | null = null;
	let pages: Uint8Array[] | null = null;
	const snapshotKey = acceptedSnapshotKey(options.snapshot);
	const clear = () => {
		if (pages) for (const page of pages) page.fill(0);
		pages = null;
	};
	const planId = options.planId ?? 'plan-caustic-pages';
	const plan = makeResidentPlan(
		planId,
		requiredBytes,
		`${snapshotKey}:caustic-pages`,
		'g4-stage3a-caustic-pages',
	);
	const admitted = admitResidentHoldingInternal(
		options.ownership,
		options.snapshot,
		'retained-generation',
		plan,
		{
			token: { owner, tokenId: `caustic-pages-${planId}` },
			releaseOnSnapshotAdvance: true,
			onRelease: (reason) => {
				if (!released) {
					released = true;
					releaseReason = releaseReason ?? reason ?? 'store-released';
					clear();
				}
				if (!lease.released()) lease.release();
			},
		},
	);
	if (!admitted.ok) {
		lease.release();
		return {
			ok: false,
			reason: 'allocation-refused',
			message: admitted.message,
			requiredBytes,
			refusal: admitted.refusal,
		};
	}
	pages = options.pages.map((page) =>
		page instanceof Uint8Array ? Uint8Array.from(page) : new Uint8Array(page.slice(0)),
	);
	const handle = admitted.handle;
	const liveState = (): CausticReleaseReason | null => {
		if (released) return releaseReason ?? 'store-released';
		if (!options.ownership.isResidentLive(handle)) {
			released = true;
			releaseReason = releaseReason ?? 'store-released';
			clear();
			if (!lease.released()) lease.release();
			return releaseReason;
		}
		if (
			!options.ownership.isCurrentSnapshot(options.snapshot) ||
			snapshotKey !== acceptedSnapshotKey(options.snapshot)
		) {
			released = true;
			releaseReason = 'snapshot-released';
			clear();
			if (!lease.released()) lease.release();
			if (options.ownership.isResidentLive(handle)) options.ownership.releaseResident(handle);
			return 'snapshot-released';
		}
		return null;
	};
	const staging: CausticPageStaging = {
		contract: 'g4-caustic-page-staging/v1',
		handle,
		reservedBytes: requiredBytes,
		getPages() {
			const reason = liveState();
			if (reason) return { ok: false, reason };
			if (!pages) return { ok: false, reason: 'store-released' };
			return { ok: true, pages };
		},
		decode() {
			const read = staging.getPages();
			if (!read.ok) return read;
			return decodeReceiverPageBuffers(read.pages);
		},
		isLive() {
			const reason = liveState();
			return reason ? { live: false, reason } : { live: true };
		},
		getStatus() {
			liveState();
			const typedArrayBytes = pages?.reduce((sum, page) => sum + page.byteLength, 0) ?? 0;
			return {
				released,
				releaseReason,
				reservedBytes: requiredBytes,
				typedArrayBytes,
				ledgerBytes: released ? 0 : lease.bytes().cpu + lease.bytes().gpu,
				capacity: options.capacity.stats(),
				ownership: options.ownership.getStatus(),
			};
		},
		release() {
			const result = options.ownership.releaseResident(handle);
			if (result.ok && result.status === 'released') {
				released = true;
				releaseReason = releaseReason ?? 'store-released';
				clear();
			}
			return result;
		},
	};
	return { ok: true, staging, admission: admitted.admission };
}

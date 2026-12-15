/**
 * G4 · allocation contract types, policy ceilings and checked arithmetic.
 */
export const MIB = 1024 * 1024;
export const CPU_MEMORY_CEILING_BYTES = 128 * MIB;
export const GPU_MEMORY_CEILING_BYTES = 64 * MIB;

export type AllocationDomain = 'cpu' | 'gpu';

export type AllocationCategory =
	| 'source-strata'
	| 'field-blocks'
	| 'retained-scores'
	| 'response'
	| 'u-store'
	| 'operator-factors'
	| 'operator-solutions'
	| 'reconstruction'
	| 'publication'
	| 'replay'
	| 'ordinary';

export type AllocationKind = 'shared' | 'independent' | 'transfer';

export type GenerationState = 'current' | 'incoming' | 'retained';

export type AllocationEntry = {
	readonly id: string;
	readonly domain: AllocationDomain;
	readonly category: AllocationCategory;
	readonly kind: AllocationKind;
	readonly bytes: number;
	/** Required for shared allocations; domain + sharedKey + generationKey identifies physical sharing. */
	readonly sharedKey?: string;
	/** Required for transfers; names the live source entry in the same phase. */
	readonly transferOf?: string;
	readonly generationKey: string;
	/** Retained generations stay live and counted until explicitly released. */
	readonly generationState: GenerationState;
	readonly provenance: string;
	readonly live: boolean;
};

/** Collision-safe physical identity for legitimate shared-allocation deduplication. */
export function sharedAllocationIdentity(
	domain: AllocationDomain,
	sharedKey: string | undefined,
	generationKey: string,
): string {
	return JSON.stringify([domain, sharedKey, generationKey]);
}

export type AllocationPhase = {
	readonly name: string;
	readonly active: boolean;
	/** All live entries charged during this phase; entries may appear in several phases. */
	readonly entryIds: readonly string[];
};

export type AllocationPlan = {
	readonly planVersion: 2;
	readonly planId: string;
	readonly phases: readonly AllocationPhase[];
	readonly entries: readonly AllocationEntry[];
	readonly ceilings: Readonly<Record<AllocationDomain, number>>;
	/** Headroom reserved before testing any component; shared by all plans in the frame. */
	readonly headroomBytes: number;
	readonly sharedHeadroomOwner: string;
	readonly streaming: boolean;
};

export type SafeProductResult =
	| { readonly ok: true; readonly value: number }
	| { readonly ok: false; readonly reason: 'unsafe-integer' | 'negative-operand' };

/** Checked multiplication of nonnegative safe integers before any allocation. */
export function safeMul(a: number, b: number): SafeProductResult {
	if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0)
		return { ok: false, reason: 'negative-operand' };
	if (a === 0 || b === 0) return { ok: true, value: 0 };
	if (a > Math.floor(Number.MAX_SAFE_INTEGER / b)) return { ok: false, reason: 'unsafe-integer' };
	return { ok: true, value: a * b };
}

/** Checked sum of a list of nonnegative safe integers before allocation. */
export function safeSum(values: readonly number[]): SafeProductResult {
	let total = 0;
	for (const value of values) {
		if (!Number.isSafeInteger(value) || value < 0) return { ok: false, reason: 'negative-operand' };
		if (total > Number.MAX_SAFE_INTEGER - value) return { ok: false, reason: 'unsafe-integer' };
		total += value;
	}
	return { ok: true, value: total };
}

export function effectiveCeiling(domain: AllocationDomain, headroomBytes: number): number {
	const base = domain === 'cpu' ? CPU_MEMORY_CEILING_BYTES : GPU_MEMORY_CEILING_BYTES;
	return Math.max(0, base - headroomBytes);
}

export type AllocationBreakdown = {
	/** Charge for shared allocations deduped once across the frame for this phase/domain. */
	readonly sharedBytes: number;
	/** Charge for independent allocations, per plan occurrence. */
	readonly independentBytes: number;
	/** Charge for transfer entries while source and destination are both live. */
	readonly transferBytes: number;
	/** Informational subset of the total: charged bytes in retained generations. */
	readonly retainedBytes: number;
};

export type AllocationRefusal = {
	readonly ok: false;
	readonly domain: AllocationDomain;
	readonly phase: string;
	readonly category: AllocationCategory;
	readonly requiredBytes: number;
	readonly availableBytes: number;
	readonly offendingEntryId: string;
	readonly offendingPlanId: string;
	readonly reason: string;
};

export type AllocationPhaseSummary = {
	readonly name: string;
	readonly active: boolean;
	readonly totals: Readonly<Record<AllocationDomain, number>>;
	readonly breakdown: Readonly<Record<AllocationDomain, AllocationBreakdown>>;
};

export type AllocationFrameSummary = {
	readonly ok: true;
	readonly framePeakBytes: Readonly<Record<AllocationDomain, number>>;
	readonly peakBytes: Readonly<Record<AllocationDomain, number>>;
	readonly ceilings: Readonly<Record<AllocationDomain, number>>;
	readonly breakdown: Readonly<Record<AllocationDomain, AllocationBreakdown>>;
	readonly phases: readonly AllocationPhaseSummary[];
	readonly planIds: readonly string[];
};

export type AllocationPlanSummary = {
	readonly ok: true;
	readonly peakBytes: Readonly<Record<AllocationDomain, number>>;
	readonly ceilings: Readonly<Record<AllocationDomain, number>>;
	readonly phase: string;
	readonly breakdown: Readonly<Record<AllocationDomain, AllocationBreakdown>>;
	readonly planId: string;
};

export type AllocationPlanResult = AllocationPlanSummary | AllocationRefusal;
export type AllocationFrameResult = AllocationFrameSummary | AllocationRefusal;

export function emptyBreakdown(): AllocationBreakdown {
	return { sharedBytes: 0, independentBytes: 0, transferBytes: 0, retainedBytes: 0 };
}

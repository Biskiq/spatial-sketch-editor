/**
 * G4 · allocation contracts, checked arithmetic and simultaneous frame policy.
 *
 * Public entry point. Types, ceilings and checked arithmetic live in
 * `allocation-types.ts`, plan validation in `allocation-validation.ts`, and
 * simultaneous admission in `allocation-admission.ts`.
 *
 * Plans list every live entry in each phase (incumbents, shared buffers,
 * independent allocations, transfers and retained generations) instead of
 * charging a static incumbent total separately. Simultaneous admission combines
 * overlapping plans: shared allocations with the same domain + sharedKey +
 * generationKey and consistent declaration are charged once; independent
 * allocations are charged per plan occurrence;
 * transfer entries require their source live in the same phase and are charged
 * alongside the source while both generations overlap; retained generations
 * listed live are charged and reported as a subset breakdown. Ceilings are CPU
 * 128 MiB and GPU 64 MiB minus configured shared headroom. This module is a
 * pre-allocation contract, not a competing production allocation authority.
 */
export {
	CPU_MEMORY_CEILING_BYTES,
	GPU_MEMORY_CEILING_BYTES,
	MIB,
	effectiveCeiling,
	safeMul,
	safeSum,
	type AllocationBreakdown,
	type AllocationCategory,
	type AllocationDomain,
	type AllocationEntry,
	type AllocationFrameResult,
	type AllocationFrameSummary,
	type AllocationKind,
	type AllocationPhase,
	type AllocationPhaseSummary,
	type AllocationPlan,
	type AllocationPlanResult,
	type AllocationPlanSummary,
	type AllocationRefusal,
	type GenerationState,
	type SafeProductResult,
} from './allocation-types';
export {
	readAllocationPlan,
	validateAllocationPlan,
	validateSharedHeadroom,
} from './allocation-validation';
export {
	ALLOCATION_FIXTURE_CONSTANTS,
	admitSimultaneousAllocation,
	evaluateAllocationPlan,
} from './allocation-admission';

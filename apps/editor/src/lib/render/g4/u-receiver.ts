/**
 * G4 · minimum explicit U receiver contract for Stage 3b.
 *
 * Public entry point for the Stage 3b U receiver contract. Types and the
 * minimum obligations live in `u-receiver-types.ts`; query/store validation,
 * decision and evaluation live in `u-receiver-eval.ts`. Every contract name
 * remains importable from this module.
 */
export {
	U_RECEIVER_CONTRACT_NAME,
	U_RECEIVER_CONTRACT_VERSION,
	U_RESPONSE_FAMILIES,
	U_RECEIVER_MIN_STAGE_3B,
} from './u-receiver-types';
export type {
	UChartPoint,
	UContributionTag,
	UExactEvent,
	UIncidentPayload,
	UMeasure,
	UNormalizationStage,
	UReceiverContribution,
	UReceiverDecision,
	UReceiverQuery,
	UReceiverResult,
	UReceiverStore,
	UReceiverSupport,
	UReceiverSupportRegion,
	UReceiverUnsupportedReason,
	UResponseFamily,
	UResponseKernel,
	UResponseOutput,
} from './u-receiver-types';
export {
	createUReceiverQuery,
	uIncidentIsPositive,
	uIncidentIsZero,
	describeUOutput,
	evaluateUReceiver,
	readUReceiverQuery,
	readUReceiverStore,
	uReceiverSupport,
	validateUReceiverQuery,
	validateUReceiverStore,
} from './u-receiver-eval';

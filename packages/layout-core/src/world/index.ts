export { createDynamicBvh, expandPlanBox, isRegularPlanBox, mergePlanBoxes } from './bvh';

export type { BvhMaintenanceOptions, BvhQueryOptions, DynamicBvh } from './bvh';

export { createPlanBoxIndex } from './plan-box-index';

export type { PlanBox, PlanBoxIndex } from './plan-box-index';

export {
	createPlanRetainer,
	eligiblePlanFragments,
	evaluateLayoutPlan,
	openingAttemptSymbolSource,
	openingPlanSymbol,
	PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS,
	PLAN_MEMBERSHIP_REASONS,
	PLAN_SOURCE_KINDS,
	PLAN_STREAMS,
	PLAN_SUB_REF_KINDS,
	planBodyInReading,
	planBodyReading,
	planDependsOnTarget,
	planFragmentOf,
	planMembershipOf,
	planTargetsLiveView,
} from '../plan/plan-representation';

export type {
	OpeningPlanSymbol,
	OpeningPlanSymbolSegment,
	OpeningPlanSymbolSource,
	PlanBodyReading,
	PlanEvaluation,
	PlanEvaluationResult,
	PlanFragment,
	PlanFragmentGeometry,
	PlanIssue,
	PlanLevelBelow,
	PlanMembershipReason,
	PlanParameters,
	PlanRetainer,
	PlanSourceContext,
	PlanSourceKind,
	PlanSourceMembership,
	PlanSourceRef,
	PlanStream,
	PlanStreams,
	PlanSubRef,
	PlanTiers,
} from '../plan/plan-representation';

export {
	LAYOUT_SECTION_REPRESENTATION,
	SECTION_FRAGMENT_ROLES,
	SECTION_MEMBERSHIP_REASONS,
	evaluateLayoutSection,
} from '../plan/section-representation';

export type {
	SectionEvaluation,
	SectionEvaluationResult,
	SectionFragment,
	SectionFragmentGeometry,
	SectionFragmentRole,
	SectionMembershipReason,
	SectionParameters,
	SectionSourceContext,
	SectionSourceMembership,
	SectionStreams,
	SectionVec2,
} from '../plan/section-representation';

export { routeCrossesWall } from './route-wall-read';

export type { RouteWallRead, RouteWallReadInput } from './route-wall-read';

export {
	areEquivalentLayoutClones,
	consumePreparedCowCandidate,
	cowCreateObject,
	cowDeleteObject,
	cowMoveJunctions,
	cowMoveRigidWall,
	cowSetWallCenterline,
	cowSetWallScalar,
	cowUpdateObject,
	cowUpdateOpening,
	getCowDocumentDelta,
	linkClonedCowCandidate,
	recordPreparedCowCandidate,
	registerCowDocumentDelta,
} from './cow';
export {
	deriveIndexedWallRole,
	ensureLayoutWorldIndex,
	exceedsLayoutWallSpan,
	exceedsLayoutWallSpanAfterJunctionMove,
	lookupIncidentWallsOrdered,
	lookupIndexedJunction,
	lookupIndexedObject,
	lookupIndexedOpening,
	lookupIndexedWall,
	peekLayoutWorldIndex,
} from './lookups';
export {
	verifyOpeningUpdateDelta,
	verifyScalarOrObjectDelta,
	verifySweptBoundsGeometryDelta,
} from './verify';

export type { CowDocumentDelta, IndexedOpeningEntry } from './cow';
export type { DocumentWorldIndex } from './index-types';

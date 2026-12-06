export {
	buildClosedWallCircleCenterline,
	buildClosedWallCircleCenterlineFromRay,
	CLOSED_WALL_CIRCLE_ACCURACY,
	createClosedWallCircleDocument,
	isClosedWall,
} from './closed-wall';

export type {
	ClosedWallCircleAccuracy,
	ClosedWallCircleConstruction,
	ClosedWallCircleDocumentResult,
	ClosedWallCircleRejection,
} from './closed-wall';

export {
	joinSeamFailure,
	JUNCTION_SEAM_EPSILON,
	JUNCTION_SEAM_MESSAGES,
	JUNCTION_SEAM_PARALLEL_TOLERANCE,
	junctionOutwardRay,
	junctionSeamFailure,
	junctionSeamFailureOf,
	junctionSeamFailureOfCompiled,
	wallEndsSeamFailure,
} from './junction-clearance';

export type {
	JunctionSeamCode,
	JunctionSeamFailure,
	JunctionSeamInput,
} from './junction-clearance';

export {
	coincidentJunctionPairs,
	coincidesAsJunction,
	JUNCTION_COINCIDENCE_EPSILON,
} from './junction-identity';

export {
	junctionLevel,
	junctionSpaceReferences,
	layoutJunctionOwnership,
	roomLevelOf,
	roomLevels,
} from './junction-ownership';

export type {
	LayoutJunctionOwnership,
	LayoutJunctionSpaceReference,
} from './junction-ownership';

export {
	compiledJunctionId,
	endpointSolidBands,
	isFoldPair,
	isTangentContinuation,
	JUNCTION_BAND_EPSILON,
	JUNCTION_DET_EPSILON,
	JUNCTION_MITER_LIMIT,
	JUNCTION_PROBE_TOLERANCE,
	JUNCTION_SECTOR_SNAP,
	JUNCTION_SURFACE_PROBE,
	legEndBoundary,
	legJoinsByWall,
	legSolidInBand,
	negateVec2,
	outwardTangent,
	resolveJunctionGeometry,
	resolveLegPairCorner,
	resolveSharedCornerSide,
	tangentAnchorsAllowContinuation,
} from './junction-resolution';

export type { CompiledWallEnds, CornerSideResolution } from './junction-resolution';

export {
	squareWallFaceCorner,
	wallFaceCornerFromJoin,
	wallFaceCornerSidePoint,
	wallFaceEndOpen,
	wallFaceSampleAt,
	wallFaceStationPoint,
} from './face-station';
export type {
	WallFaceCorner,
	WallFaceCornerSide,
	WallFaceSample,
} from './face-station';

export {
	OPENING_SET_EPSILON,
	validateWallFirstOpeningSet,
	validateWallFirstOpeningSubset,
	wallFirstOpeningSetIsValid,
	wallFirstWallIndex,
	wallFirstWallLength,
	wallFirstWallSpan,
} from './opening-set';

export type { OpeningSetIssue, OpeningSetIssueCode, WallFirstWallIndex } from './opening-set';

export {
	cloneWallCenterline,
	cloneWallCubicSpan,
	cloneWallCurveKnot,
	createWallSamplingDerivation,
	isCanonicalWallSampling,
	nextWallCurveKnotId,
	orientedWallChainKnotsAndSpans,
	projectPointToWallCenterline,
	translateWallCenterline,
	wallCenterlineCarriesPoint,
	wallCenterlineCubics,
	wallCenterlinePoints,
	wallCenterlineSamples,
	wallCenterlineSegment,
	wallCubicChain,
} from './centerline';

export type {
	WallCenterlineSegment,
	WallCenterlineTraversal,
	WallSamplingCallObservation,
	WallSamplingDerivation,
	WallSamplingObserver,
	WallSamplingOptions,
} from './centerline';

export {
	createCapturedWallChainAllocator,
	measureWallArc,
	MIN_WALL_ARC_RISE,
	planWallChain,
	planWallSegment,
	WALL_CHAIN_DEFAULTS,
} from './wall-chain';

export type {
	WallArcMeasures,
	WallChainArc,
	WallChainIdAllocator,
	WallChainPlan,
	WallChainPlanOptions,
	WallChainRejection,
	WallChainRejectionCode,
	WallEndpointHostSnap,
	WallEndpointJunctionSnap,
} from './wall-chain';

export { detectUnsupportedChainConnections } from './chain-policy';

export type {
	WallChainPolicyInput,
	WallChainPolicyRejection,
	WallChainPolicyRejectionCode,
} from './chain-policy';

export {
	deleteWallCurveKnot,
	insertWallCurveKnot,
	moveWallCurveKnot,
	resolveWallCurveSplit,
	resolveWallCurveSplitAtKnot,
	subdivideWallCubicSpan,
	WALL_CURVE_SPLIT_MAX_BISECTIONS,
	WALL_CURVE_SPLIT_PARAMETER_TOLERANCE,
	wallCurveChainCubics,
	wallCurveChainLength,
	wallCurveChainPoints,
	wallCurveChainSatisfiesInvariant,
	wallCurveKnotArcDistance,
	wallCurveKnotDistanceAt,
} from './curve-algebra';

export type {
	ResolvedWallSplit,
	ResolvedWallSplitResult,
	WallCurveChain,
	WallCurveEditRejection,
	WallCurveFragment,
	WallSplitRejection,
	WallSplitResolution,
} from './curve-algebra';

export {
	buildDevelopedWallMesh,
	createWallDevelopmentBuffers,
	createWallDevelopmentSheetBuffers,
	developmentDisplaySamples,
	developmentFaceFrame,
	developmentInversePoint,
	developmentOpeningFragments,
	developmentOpeningIdentity,
	developmentOpeningTopAt,
	developmentOverlap,
	developmentPointAtSheetFromBuffers,
	developmentPointAtStation,
	developmentPointAtStationFromBuffers,
	developmentSheetCoordinate,
	developmentSheetToStation,
	developmentStationDistanceFromAnchor,
	evaluateWallDevelopment,
	evaluateWallDevelopmentSheet,
	isWallDevelopmentRefusal,
	mapAttributedVertices,
	orderedDevelopmentSamples,
	prepareWallDevelopment,
	spanForStation,
	validateDevelopedMesh,
	validateWallDevelopment,
	WALL_DEVELOPMENT_STATION_TOLERANCE,
	WALL_DEVELOPMENT_TOLERANCE,
	wallDevelopmentFaceLengths,
} from './development';

export type {
	WallDevelopment,
	WallDevelopmentBuffers,
	WallDevelopmentDisplaySample,
	WallDevelopmentFace,
	WallDevelopmentFaceFrame,
	WallDevelopmentInversePoint,
	WallDevelopmentIssue,
	WallDevelopmentIssueCode,
	WallDevelopmentMesh,
	WallDevelopmentMeshHole,
	WallDevelopmentMeshOptions,
	WallDevelopmentMeshTriangle,
	WallDevelopmentMeshVertex,
	WallDevelopmentOpening,
	WallDevelopmentOpeningBand,
	WallDevelopmentOpeningFragment,
	WallDevelopmentOpeningInput,
	WallDevelopmentPoint,
	WallDevelopmentRefusal,
	WallDevelopmentSheetBuffers,
	WallDevelopmentSourceSpan,
} from './development';

export { planDissolveJunction } from './dissolve';

export type {
	DissolvePlan,
	DissolveRejection,
	DissolveSpecificRejection,
	DissolveSpecificRejectionCode,
} from './dissolve';

export {
	createEmptyWallFirstLayoutDocument,
	parseWallFirstLayoutDocumentJson,
	serializeWallFirstLayoutDocument,
	validateWallFirstLayoutDocument,
	wallFirstCanonicalFormatVersionIssue,
} from './codec';

export type { WallFirstLayoutValidationResult } from './codec';

export {
	createWallFirstArchitectureVerdictScope,
	LAYOUT_ARCHITECTURAL_PRESETS,
	layoutArchitecturalPreset,
	layoutPresetPlacement,
	MAX_WALL_CURVE_KNOTS,
	planAddWallVertex,
	planBendWallCurveKnot,
	planCommitLayoutObjectPreset,
	planConvertWallToCurve,
	planConvertWallToLine,
	planDeleteLayoutObject,
	planDeleteWallCurveKnot,
	planExactJunctionMove,
	planExactLayoutObjectTransform,
	planExactRectangleDimensions,
	planExactWallAngle,
	planExactWallHeight,
	planExactWallLength,
	planExactWallThickness,
	planInsertWallCurveKnot,
	planMoveWallCurveKnot,
	planRigidWallMove,
	planSetWallTop,
	planSpaceOpenSideEndSlide,
	planSpaceOpenSideOffset,
	planWallSubdivision,
	preflightWallFirstArchitectureCandidate,
	prepareWallBend,
	proposeWallCurveShape,
	proposeWallFirstArchitectureGeometry,
	proposeWallKnotRemoval,
	readWallFirstDragProposal,
	resolveProposedCurveChain,
	resolveRectangle,
	wallFirstArchitectureAffectedExtent,
} from '../precision';

export {
	detectWallCurveTopologyCrossings,
	validateClosedWallContacts,
	validateWallFirstTopology,
} from '../topology';

export type {
	FixedWallEndpoint,
	LayoutArchitecturalPreset,
	LayoutArchitecturalPresetId,
	LayoutObjectTransformPatch,
	PrecisionOperation,
	PrecisionPlan,
	PrecisionRejection,
	RectangleResizeOptions,
	RectangleResolution,
	ResolvedRectangle,
	SpaceOpenSideSlidePlan,
	WallAngleIntent,
	WallBendIntent,
	WallCurveProposeIntent,
	WallFirstAcceptanceCompile,
	WallFirstArchitectureAffectedExtent,
	WallFirstArchitectureCandidatePair,
	WallFirstArchitecturePreflightFailure,
	WallFirstArchitectureProposalIntent,
	WallFirstArchitectureProposalWall,
	WallFirstArchitectureVerdictScope,
	WallFirstArchitectureVerdictScopeStats,
	WallLengthIntent,
	WallMoveIntent,
} from '../precision';

export type {
	WallCurveTopologyCrossing,
	WallCurveTopologyCrossingSubject,
	WallFirstTopologyOptions,
} from '../topology';

export type {
	LayoutDerivedWallRole,
	LayoutDocument,
	LayoutDocumentFields,
	LayoutDocumentWallFirst,
	LayoutFormatVersion,
	LayoutLevel,
	LayoutLevelProjection,
	LayoutIdentityFamily,
	LayoutIdentityLedger,
	LayoutJunction,
	LayoutObject,
	LayoutRegion,
	LayoutRegionForm,
	LayoutRoomRound,
	LayoutVoid,
	LayoutVoidContour,
	LayoutVoidEdgeId,
	LayoutSpaceOverhead,
	LayoutSpaceVirtualEdge,
	LayoutWall,
	LayoutWallCenterline,
	LayoutWallCubicSpan,
	LayoutWallCurveKnot,
	LayoutWallFirstRoom,
	LayoutWallOpening,
	LayoutWallTop,
	WallTopProfile,
	WallTopProfilePoint,
	LayoutWallFirstRoom as NodingRoom,
	OrientedWallRef,
} from './types';

export {
	CLOSED_WALL_LEVEL_ONLY_CODE,
	compiledWallEndTop,
	compiledWallTopAt,
	compiledWallTopKnots,
	compiledWallTopPeak,
	compiledWallTopProfile,
	compiledWallTopRange,
	mergeWallTops,
	normalizeWallTop,
	reverseWallTop,
	sliceWallTop,
	wallIsClosed,
	wallTopAt,
	wallTopBreakpoints,
	wallTopIssues,
	wallTopIsLevel,
	wallTopMaxRise,
	wallTopRange,
	wallTopRiseAt,
	wallTopShapeIssues,
	wallTopSourceIssues,
	WALL_TOP_APEX_INVALID_CODE,
	WALL_TOP_APEX_OUTSIDE_CODE,
	WALL_TOP_NOT_JOINABLE_CODE,
	WALL_TOP_SPLIT_DEGENERATE_CODE,
	WALL_TOP_PROFILE_UNSUPPORTED_CODE,
	WALL_TOP_RISE_INVALID_CODE,
	WALL_TOP_STATION_EPSILON,
} from './wall-top';

export type { WallTopBreakpoint, WallTopIssue, WallTopJoinPart, WallTopSlice } from './wall-top';

export { wallEndReachPoint } from './end-reach';

export {
	CLOSED_WALL_CIRCLE_KNOT_COUNT,
	CLOSED_WALL_CIRCLE_SPAN_COUNT,
	KNOWN_LAYOUT_FORMAT_VERSIONS,
	LAYOUT_IDENTITY_FAMILIES,
	LAYOUT_VOID_EDGE_IDS,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
} from './types';

export { wallBase } from './base';

export {
	findRoomCeilingChange,
	resolveWallBirthHeight,
	resolveWallBirthHeightAtHorizon,
	ROOM_CEILING_CHANGED_CODE,
	roomCeilingHeight,
	uniqueIncidentWallHeight,
	uniqueIncidentWallHeightAtBase,
	validateWallFirstWallHeights,
	validateWallHeight,
	WALL_AUTHORING_DEFAULT_HEIGHT,
	WALL_HEIGHT_EPSILON,
} from './heights';

export type { RoomCeilingChange, WallHeightIssue, WallHeightIssueCode } from './heights';

export { planWallCrossing, planWallSplit, planWallSplitAtPoint } from './noding';

export type {
	NodingIdAllocator,
	NodingPlan,
	NodingPlanSuccess,
	NodingRejection,
	WallSplitOptions,
} from './noding';

export {
	minPolylineDistance,
	offsetCurveSamples,
	polylineSegmentDistance,
	polylineSelfClearance,
	WALL_CLEARANCE_INSUFFICIENT_CODE,
	WALL_OFFSET_FOLD_CODE,
	WALL_OFFSET_FOLD_MESSAGE,
	WALL_OFFSET_OVERLAP_CODE,
	WALL_OFFSET_OVERLAP_MESSAGE,
	wallOffsetClearanceFailure,
	wallPairClearanceOverlap,
} from './offset-clearance';

export type { WallOffsetClearanceFailure } from './offset-clearance';

export {
	planCenterWallFirstOpening,
	planCreateWallFirstOpening,
	planDeleteWallFirstOpening,
	planMoveWallFirstOpening,
	planUpdateWallFirstOpening,
	WALL_OPENING_DEFAULTS,
	wallFirstCenterOffset,
	wallFirstOffsetFromEndDistance,
	wallFirstOffsetFromStartDistance,
	wallFirstOpeningClearances,
	wallFirstOpeningMetrics,
} from './openings';

export type {
	WallFirstOpeningIntent,
	WallFirstOpeningMetrics,
	WallOpeningOperation,
	WallOpeningPatch,
	WallOpeningPlan,
	WallOpeningRejection,
	WallOpeningRejectionCode,
} from './openings';

export { independentWallOverlaps, LAYOUT_WALL_OVERLAP_EPSILON } from './overlap';

export type {
	LayoutIndependentWallOverlap,
	LayoutWallOverlapObservation,
	LayoutWallOverlapStretch,
} from './overlap';

export { validateWallFirstPortalRelations, wallFirstAdjacentRooms } from './portals';

export type { WallFirstPortalIssue, WallFirstPortalIssueCode } from './portals';

export { deriveLayoutWallRole, deriveLayoutWallRoles, layoutWallRoomMemberships } from './role';

export {
	classifyWallIntersection,
	sampledWallExtentsOverlap,
	sampledWallsCross,
	sampledWallSelfIntersects,
} from './topology';

export type {
	SampledTopologyWall,
	TopologySegment,
	WallIntersection,
	WallIntersectionKind,
} from './topology';

export {
	closedChainWalls,
	createAuthoringRoomAllocator,
	planDeleteWall,
	planDeleteWalls,
	planFirstEnclosureCreation,
	planOpeningMetadataUpdate,
	planRemoveRoom,
	planRemoveSpace,
	planRoomMetadataUpdate,
	planWallMetadataUpdate,
	roomExclusiveBoundaryWallIds,
	validateAndCompile,
} from './topology-ops';

export type {
	OptionalNamePatch,
	RoomMetadataPatch,
	WallFirstOpPlan,
	WallFirstOpRejection,
	WallFirstOpRejectionCode,
} from './topology-ops';

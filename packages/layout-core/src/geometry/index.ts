export type { LayoutVec2 } from './coordinates';
export type { SurfaceVoid } from './surface-stage/types';

export {
	compileLayoutVoid,
	compiledLayoutVoids,
	layoutVoidEdgeIds,
	layoutVoidRing,
	layoutVoidWorldSpan,
	LAYOUT_VOID_RING_EDGE_IDS,
	normalizeVoidRotation,
	voidsTargetingRegion,
	VOID_SPAN_MARGIN_METERS,
} from './voids';

export {
	canonicalBoundaryCycleKey,
	extractBoundaryCandidateFaces,
	faceArea,
	ON_RING_TOLERANCE,
	pointStrictlyInsidePolygon,
	polygonIntersectionArea,
	polygonsShareInteriorArea,
} from './face-extraction';

export type {
	DerivedCandidateFace,
	FaceExtractionResult,
	TopologyDiagnostic,
} from './face-extraction';

export {
	activeLayoutCompileSession,
	createLayoutCompileSession,
	withLayoutCompileSession,
} from './session';
export {
	compileLayoutGeometrySource,
	compileWallFirstLayoutGeometry,
	compileWallFirstLayoutGeometryFresh,
} from './compiler';

export type { LayoutCompileSession, LayoutGeometryCompileOptions } from './session';
export {
	activeLayoutDocumentCompileSession,
	compileLayoutDocument,
	compileLayoutDocumentFreshly,
	compileLevelThroughBoundSession,
	createLayoutDocumentCompileSession,
	layoutDocumentGenerationOf,
	layoutDocumentResultOf,
	sameWallSampling,
	withLayoutDocumentCompileSession,
} from './level-compile';
export type {
	CompiledLayoutDocument,
	CompiledLayoutLevel,
	LayoutDocumentCompileSession,
	LayoutDocumentCompileStats,
} from './level-compile';

export {
	autoBezierAnchorPoints,
	compileAutoBezierAnchors,
	cubicBezierArcLength,
	cubicBezierArcLengthAt,
	cubicBezierArcLengthBetween,
	cubicBezierDerivative,
	cubicBezierPoint,
	CURVE_ARC_LENGTH_MAX_DEPTH,
	CURVE_ARC_LENGTH_TOLERANCE,
	CURVE_ENDPOINT_EPSILON,
	CURVE_FLATNESS_TOLERANCE,
	CURVE_MAX_SAMPLE_SPAN,
	CURVE_SELF_INTERSECTION_TOLERANCE,
	deriveChainSpans,
	deriveCubicSpanControls,
	LAYOUT_AUTO_BEZIER_ALPHA,
	LayoutGeometrySamplingError,
	legacyBezierToAutoBezier,
	MAX_CURVE_SAMPLES_PER_SEGMENT,
	nextInteriorAnchorId,
	OPENING_CENTER_EPSILON,
	openingCenterFrame,
	openingCenterPolyline,
	pointAlongSamples,
	pointAtDistance,
	projectPointToSampledSegment,
	sampledIsClosed,
	sampledPolylineIntersects,
	sampledPolylineSelfIntersects,
	samplePolylineInRange,
	sampleSegment,
	segmentLength,
	segmentPointAt,
	segmentTangentAt,
	segmentVertexPoints,
	spansToCubics,
} from './curve';

export type {
	AutoBezierSegment,
	CubicBezierShape,
	CubicChainSegment,
	CubicSpanControls,
	CurveDistanceResult,
	CurvedSampleableSegment,
	CurveSample,
	LegacyBezierSegment,
	OpeningCenterMode,
	OpeningHostSamples,
	SampleableSegment,
	SampledSegment,
} from './curve';

export {
	diffCompiledWalls,
	indexedCompiledWall,
	indexedCompiledWallQueries,
	readPassiveCompiledGeometry,
	recordPassiveCompiledGeometry,
	sealCompiledLayoutSnapshot,
} from './delta';

export {
	exceedsLayoutDimension,
	LAYOUT_DIMENSION_LIMIT_MESSAGE,
	layoutDimensionIssueMessage,
	layoutDimensionLimitIssues,
	layoutWallSpanMeters,
	MAX_LAYOUT_DIMENSION_METERS,
} from './limits';

export {
	convexHull,
	describeLayoutObject,
	findHitLayoutObject,
	pointInPolygon,
	rotateXyz,
	sphereRenderScale,
	transformedObjectSamples,
	transformObjectPoint,
} from './objects';

export type { LayoutObjectAabb, LayoutObjectDescriptor } from './objects';

export {
	ARCH_PROFILE_EPSILON,
	archProfileTopAt,
	buildArchProfile,
	LAYOUT_GEOMETRY_EPSILON,
	lineLength,
	offsetInsideOpeningIntervals,
	openingIntervals,
	samplesInDistanceRange,
	splitSampledWallAroundOpenings,
	splitWallAroundOpenings,
	wallPolylinesAroundOpenings,
} from './openings';

export type {
	ArchProfile,
	ArchProfileIssue,
	ArchProfileResult,
	WallOpeningInterval,
} from './openings';

export {
	bounds2,
	compiledQueryGeometry,
	createQueryGeometryBuilder,
	findPolygonContaining,
	overheadRegionsOverSpace,
	overheadSourcesOf,
	polygonBounds2,
	projectPointToSpans,
	regionsOverSpace,
	resolveLayoutRoomInterior,
	spaceAtPoint,
} from './queries';

export type {
	LayoutRoomInteriorRef,
	LayoutRoomInteriorResolution,
	OverheadScope,
	OverheadSource,
	OverheadSourceKey,
	QueryGeometryBuilder,
	QueryProjection,
	ResolvedInteriorWallSide,
} from './queries';

export {
	beginLayoutCompile,
	createLayoutCompileReuse,
	finishLayoutCompile,
	noQueryRecords,
	pruneLayoutCompileReuse,
	sameAuthored,
} from './reuse';

export type {
	LayoutCompileReuse,
	LayoutCompileStats,
	MutableStats,
	PrunableLayoutCollections,
	RetainedCompiledFloor,
	RetainedDocumentAabb,
	RetainedJunction,
	RetainedObject,
	RetainedQueryRecords,
	RetainedRoom,
	RetainedRoomSource,
	RetainedWall,
} from './reuse';

export { certifyBodyClearance } from './surface-stage/mount-clearance';
export { certifyMountFootprint } from './surface-stage/mount-coverage';
export {
	MOUNT_CERTIFICATION,
	mountSideTangent,
	mountSurfaceFacets,
	mountUp,
	overheadHostFacets,
	overheadMountFrame,
	projectMountFacet,
	wallSideFacetSurface,
	wallSideMountFrame,
} from './surface-stage/mount';

export type {
	MountBody,
	MountClearanceRefusalCode,
	MountClearanceVerdict,
	MountContact,
} from './surface-stage/mount-clearance';
export type {
	MountCoverageRefusalCode,
	MountCoverageVerdict,
} from './surface-stage/mount-coverage';
export type {
	MountBasis,
	MountFacet,
	MountFootprint,
	MountFrame,
	MountFrameResolution,
	MountProjection,
	MountVec3,
	MountWallSide,
	OverheadHostFacet,
	OverheadHostFacetsResult,
} from './surface-stage/mount';

export type {
	ArchProfileKind,
	CompiledArchProfile,
	CompiledCornerSide,
	CompiledCurveSample,
	CompiledEndCorner,
	CompiledEndpointBand,
	CompiledFloor,
	CompiledIdentity,
	CompiledJunction,
	CompiledJunctionBand,
	CompiledJunctionInterface,
	CompiledJunctionLeg,
	CompiledJunctionNeighbor,
	CompiledJunctionResolution,
	CompiledJunctionSurface,
	CompiledLayoutGeometry,
	CompiledLayoutGeometryResult,
	CompiledLayoutObject,
	CompiledLayoutQueryGeometry,
	CompiledLegJoin,
	CompiledLegJoinKind,
	CompiledOpening,
	CompiledOpeningCenter,
	CompiledPhysicalWall,
	CompiledQueryAabb,
	CompiledQueryPoint,
	CompiledQueryPolygon,
	CompiledQuerySpan,
	CompiledRegion,
	CompiledRoom,
	CompiledSolidSpan,
	CompiledSpaceEdge,
	CompiledWall,
	CompiledWallSection,
	CompilerBoundarySource,
	CompilerFloorEntry,
	CompilerFloorSource,
	CompilerOpening,
	CompilerRoomShell,
	CompilerRoomSource,
	CompilerSource,
	LayoutBounds2,
	LayoutBounds3,
	LayoutGeometryIssue,
	LayoutObjectKind,
} from './types';

export { geometryId } from './types';

export {
	floorDatumMap,
	floorDatumOf,
	lowestFloorDatum,
	physicalGroundDatum,
	subjectBaseReader,
	subjectBaseY,
} from './subject-base';

export type { SubjectBase, SubjectBaseFloors, SubjectBaseReader } from './subject-base';

export {
	hasBlockingLayoutIssues,
	isFiniteSegment,
	prepareLayoutRoomSegments,
	validatePreparedLayoutRoomGeometry,
} from './validation';

export type { CompilerRoomValidationSource, PreparedLayoutRoomGeometry } from './validation';

export type { DraftPath, DraftSegment, LayoutInteriorAnchor } from './path';

export { orientXZ } from './robust-orientation';

export { ringOverlapArea } from './surface-stage/contact-area';
export { carrierMaterialArea, ownedFloorArea } from './surface-stage/areas';

export type {
	CarrierMaterial,
	CarrierEdge,
	PhysicalSurface,
	SurfacePiece,
	SurfaceEvaluation,
	SurfaceOwner,
	HorizontalSurfaceRef,
	RoomCover,
} from './surface-stage/types';

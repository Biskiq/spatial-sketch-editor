/**
 * `@portfolio/geometry-core` — the runtime-safe native-form kernel.
 *
 * It carries no Scene, Layout or Camera meaning, imports no renderer, DOM or
 * Svelte module, and depends on exactly `robust-predicates` (Unlicense) and
 * `earcut` (ISC). Inputs are plain numbers and arrays; output is a deterministic
 * closed mesh with regions, bounds, footprint and contact.
 */
export {
	GEOMETRY_CORE_EVALUATOR_VERSION,
	PROFILE_LIMITS,
	canonicalizeWinding,
	evaluateProfile,
	validateProfile,
	type EvaluatedProfile,
	type ProfileAnchor,
	type ProfileBounds,
	type ProfileIssue,
	type ProfileIssueCode,
} from './profile';
export {
	HOLE_LIMITS,
	canonicalizeHoleWinding,
	evaluatePiercedProfile,
	type EvaluatedHole,
	type EvaluatedLoop,
	type ProfileHole,
} from './profile-holes';
export {
	extrudeProfile,
	type ExtrudeFormInput,
	type FormBounds,
	type FormMesh,
	type FormMeshLoop,
	type FormMeshRevolveMetadata,
} from './extrude';
export {
	REVOLVE_ANGULAR_STEPS,
	REVOLVE_MAX_TRIANGLES,
	REVOLVE_UNIT_CIRCLE_TABLE,
	revolveProfile,
	type RevolveAxis,
	type RevolveFormInput,
} from './revolve';
export { formMeshDigest } from './digest';
export {
	FORM_SURFACE_CHART_VERSION,
	chartJacobian,
	formSurfacePoint,
	formTriangleChart,
	frameScales,
	locateFormPoint,
	type FormChartFrame,
	type FormChartRefusal,
	type FormConstructionHints,
	type FormSurfacePoint,
	type FormSurfaceRole,
	type FormTriangleChart,
} from './surface-chart';
export {
	formSurfaceTransition,
	type FormEvaluation,
	type FormTransition,
	type FormTransitionPiece,
	type TransitionClass,
} from './surface-transition';
export {
	chartBarycentric,
	clipConvex,
	polygonArea,
	ringContains,
	ringStrictlyContains,
	triangleSetOverlap,
	type Chart2,
} from './chart-geometry';
export { GeometryCoreError } from './errors';
export {
	chartDomainPoint,
	chartDomainTransition,
	locateChartTriangle,
	measureRelation,
	triangleMetric,
	type RelationMeasure,
	METRIC_TOLERANCE,
	type ChartDomain,
	type ChartTransitionOptions,
	type WorldBounds,
	type ChartDomainPoint,
	type ChartSource,
	type ChartTransition,
	type ChartTransitionPiece,
	type ChartTriangle,
} from './chart-transition';
export {
	BARYCENTRIC_TOLERANCE,
	CHART_DEGENERATE_RELATIVE,
	CHART_OVERLAP_RELATIVE,
	chartDomainDefect,
	chartOrientation,
	degenerateChartTriangle,
	interiorOverlap,
	overlappingPairs,
	validBarycentric,
	type ChartDomainDefect,
} from './chart-validity';
export {
	COVERAGE_TOLERANCE,
	PLACEMENT_TOLERANCE,
	pairDisplacement,
	placementUnchanged,
} from './chart-placement';

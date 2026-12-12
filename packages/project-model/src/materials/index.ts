/**
 * `@portfolio/project-model/materials` — the portable
 * `pbr-metallic-roughness/v1` contract.
 *
 * Runtime-safe by construction: no Three, Svelte, DOM or editor import. The
 * editor, API and visitor can each read a recipe, resolve sparse overrides,
 * bind a target or qualify a delivery from this subpath.
 */
export { saturation, wetDiffuse, wetBsdf, type Wettable } from './wet';
export {
	MATERIAL_CAPABILITY,
	MATERIAL_MAP_ROLES,
	MATERIAL_NEUTRAL_BASE_ID,
	MATERIAL_PROFILE,
	SCALAR_COMPONENTS,
	type BindingTarget,
	type BoundFinish,
	type BoundInputs,
	type CatalogueBaseRef,
	type Colour,
	type FieldProvenance,
	type Finish,
	type FinishBase,
	type FinishBinding,
	type FinishColor,
	type FinishOverrides,
	type FinishProvenance,
	type FinishResolution,
	type Hash,
	type LocalImage,
	type MapRole,
	type Mapping,
	type Maps,
	type MaterialBaseRef,
	type MaterialNeutralBaseId,
	type MaterialProfile,
	type MaterialRuntimeIndex,
	type Metric,
	type Normal,
	type NormalConvention,
	type OverrideMaps,
	type PaletteSlot,
	type Recipe,
	type ResolvedColour,
	type ResolvedImage,
	type ResolvedMaps,
	type ResolvedNormal,
	type ResolvedScalar,
	type SamplingEntry,
	type Scalar,
	type ScalarComponent,
	type ScalarField,
	type SurfaceMapping,
	type TargetDraw,
	type TargetFacts,
	type TargetAnalysis,
	type TargetAnalysisRequest,
	type TargetMapping,
	type TargetMetricBasis,
	type UvMapping,
	type ValueSource,
	boundInputsFamily,
	boundInputsMaps,
	type CutoutBoundInputs,
	type CutoutRecipe,
	type GlowBoundInputs,
	type GlowRecipe,
	type OpaqueBoundInputs,
	type OpaqueRecipe,
	type PbrBoundSurface,
	type PbrSurfaceRecipe,
	type SolidWoodBoundInputs,
	type CraftSurfaceBoundInputs,
	type PbrRecipe,
	type ProceduralRecipe,
	isPbrRecipe,
	isProceduralRecipe,
	type ThinPaneRecipe,
} from './types';

export {
	ADMITTED_MATERIAL_PROFILES,
	MATERIAL_CUTOUT_PROFILE,
	MATERIAL_FAMILIES,
	MATERIAL_GLOW_PROFILE,
	MATERIAL_SOLID_WOOD_CAPABILITY,
	MATERIAL_SOLID_WOOD_PROFILE,
	MATERIAL_CRAFT_SURFACE_CAPABILITY,
	MATERIAL_CRAFT_SURFACE_PROFILE,
	familyBindsMaterialFrame,
	MATERIAL_THIN_PANE_PROFILE,
	THIN_PANE_ADMITTED,
	expectedMaterialLockCapability,
	familyAdmitsRepresentation,
	familyMapRoles,
	familyReadsMaps,
	familyRequiredMapRoles,
	isAdmittedMaterialProfile,
	materialFamily,
	materialFamilyCapability,
	recipeDigests,
	recipeMapBindings,
	recipeProfileOf,
	type MaterialFamily,
} from './family';

export {
	DEFAULT_SOLID_WOOD_RECIPE,
	SOLID_WOOD_RECIPE_KEYS,
	SOLID_WOOD_TANGENT_MODES,
	basisDeterminant,
	isSolidWoodRecipe,
	readSolidWoodRecipe,
	solidWoodRepresentativeSummary,
	type LinearRgb,
	type SolidWoodDistortion,
	type SolidWoodRecipe,
	type SolidWoodStockFrame,
	type SolidWoodTangentField,
	type SolidWoodTangentMode,
	type SolidWoodVariation,
} from './solid-wood';
export {
	CRAFT_ANISOTROPY_LIMIT,
	CRAFT_CLOTH_GAP_SHADE,
	CRAFT_CLOTH_IOR,
	CRAFT_COAT_IOR,
	CRAFT_COVERAGE_MIN,
	CRAFT_IOR_MAX,
	CRAFT_IOR_MIN,
	CRAFT_PITCH_MAX_METERS,
	CRAFT_PITCH_MIN_METERS,
	CRAFT_SHEEN_ROUGHNESS_MIN,
	CRAFT_SURFACE_RECIPE_KEYS,
	CRAFT_SURFACE_SPECIMENS,
	DEFAULT_CRAFT_SURFACE_RECIPE,
	clothAreaFractions,
	clothMeanColor,
	craftSurfaceRepresentativeSummary,
	isCraftSurfaceRecipe,
	applyCraftSurfaceOverrides,
	proceduralRecipeSummary,
	readCraftSurfaceRecipe,
	type CraftSurfaceRecipe,
	type CraftSubstrate,
	type CraftCoat,
	type CraftSheen,
} from './craft-surface';
export {
	craftBsdfPdf,
	evaluateCraftBsdf,
	sampleCraftBsdf,
	type CraftBaseComponent,
	type CraftBsdf,
	type CraftBsdfSample,
	type CraftSpecLobe,
} from './craft-bsdf';
export {
	CRAFT_TIMBER_IOR,
	clothGapColor,
	evaluateCraftPoint,
	toShadingFrame,
	weaveCrossAxis,
	type CraftEvalInput,
	type CraftEvalResult,
} from './craft-eval';
export {
	SHADING_VIEW_EPSILON,
	craftPointPdf,
	craftPointResponse,
	craftShadingFrame,
	sampleCraftPoint,
	type CraftPointSample,
} from './craft-transport';
export { filteredYarn, weaveWeights, type WeaveWeights } from './craft-weave';
export {
	CRAFT_ROUGHNESS_FLOOR,
	charlieD,
	charlieSheen,
	dielectricF0,
	fresnelConductor,
	fresnelDielectric,
	fresnelSchlick,
	ggxAlpha,
	neubeltV,
} from './craft-microfacet';
export {
	SOLID_WOOD_NOISE_DERIVATIVE_VARIANCE,
	SOLID_WOOD_PORE_RELIEF,
	SOLID_WOOD_RING_DERIVATIVE_MIN_WIDTH,
	SOLID_WOOD_RING_RELIEF,
	applySolidWoodOverrides,
	clampedTangentSlope,
	filteredRingDerivative,
	filteredRingPulse,
	octaveAttenuation,
	ringDerivativeMeanSquare,
	ringPulsePoint,
	slopeCovarianceTrace,
	srgbHexToLinearRgb,
	valueNoise3DGrad,
} from './solid-wood-noise';

export {
	MATERIAL_FRAME_AXES,
	isDefaultMaterialFrame,
	readMaterialFrameBinding,
	resolveMaterialFrame,
	type ConstructionFrameHints,
	type MaterialFrameAxis,
	type MaterialFrameBinding,
	type MaterialFrameOrientationStatus,
	type MaterialFrameReadResult,
	type ResolvedMaterialFrame,
} from './material-frame';

export {
	SOLID_WOOD_EVALUATOR_VERSION,
	SOLID_WOOD_FOOTPRINT_POLICY,
	SOLID_WOOD_ROUGHNESS_MAX,
	SOLID_WOOD_ROUGHNESS_MIN,
	SOLID_WOOD_SLOPE_MAX,
	deriveSolidWoodVariation,
	evaluateSolidWoodPoint,
	evaluateSolidWoodTangent,
	fnv1a32,
	fmix32,
	resolveSolidWoodSeedKey,
	type SolidWoodBevelInput,
	type SolidWoodBevelShape,
	type SolidWoodEvalInput,
	type SolidWoodEvalResult,
	type SolidWoodTangentEval,
	type SolidWoodVariationState,
} from './solid-wood-eval';

export {
	bakeSolidWoodMipChain,
	downsampleSlopeMomentLevel,
	solidWoodBakeKey,
	type BakeSolidWoodPatchInput,
	type SolidWoodBakeIdentity,
	SOLID_WOOD_MIP_POLICY,
	type SolidWoodBakedMipChain,
	type SolidWoodMipLevel,
} from './solid-wood-bake';

export {
	alignPoint,
	alignmentPeriod,
	alignmentPlacing,
	alignmentShiftVector,
	alignVector,
	composeMetricAlignment,
	sameAlignmentSampling,
	isIdentityMetricAlignment,
	METRIC_ALIGNMENT_OFFSET_LIMIT_METERS,
	METRIC_ALIGNMENT_SCALE_MAX,
	METRIC_ALIGNMENT_SCALE_MIN,
	normalizeAlignmentMeter,
	sameMetricAlignment,
	shiftMetricAlignment,
	unalignPoint,
	wrapAlignmentAngle,
	wrapUnit,
	type MetricAlignment,
} from './alignment';

export {
	finishAlignmentEligibility,
	type FinishAlignmentEligibility,
} from './alignment-eligibility';

export {
	MATERIAL_ISSUE_CODES,
	compareMaterialIssues,
	dedupeMaterialIssues,
	sortMaterialIssues,
	type MaterialIssue,
	type MaterialIssueCode,
} from './issues';

export {
	isColourLiteral,
	isHash,
	normalizeOffset,
	normalizeRotation,
	readRecipe,
	type FinishReadResult,
	type OverridesReadResult,
	type RecipeReadResult,
} from './read';

export {
	finishIdentityKey,
	finishTextureBindings,
	isPristineFinish,
	pruneOverrides,
	readFinish,
	readOverrides,
} from './read-finish';

export {
	readMaterialDefinition,
	recipeImageDigests,
	type MaterialDefinition,
	type MaterialDefinitionReadResult,
	type MaterialResourceImage,
} from './definition';

export {
	EMPTY_MATERIAL_PROOF,
	buildMaterialDigestProof,
	verifyMaterialDigest,
	type MaterialDigestProof,
	type MaterialDigestProofEntry,
	type MaterialProofResult,
} from './proof';

export {
	materialDeliveryContribution,
	type MaterialDeliveryContribution,
	type MaterialDeliveryImagePin,
	type MaterialDeliveryInput,
	type MaterialDeliveryMappingRequirement,
	type MaterialDeliverySubject,
	type MaterialDeliveryUse,
} from './delivery';

export {
	NEUTRAL_RECIPE,
	NEUTRAL_RECIPE_HASH,
	canonicalRecipeBytes,
	canonicalRecipeJson,
	mappingOfBinding,
	materialMetricRepeat,
	readRecipeWithHash,
	recipeHash,
} from './recipe';

export {
	CATALOGUE_BASE_IDS,
	CATALOGUE_MATERIAL_IDS,
	LEGACY_MATERIAL_IDS,
	SHIPPED_MATERIAL_IMAGES,
	catalogueMaterial,
	catalogueMaterials,
	catalogueRecipe,
	catalogueRenderFacts,
	isCatalogueMaterialId,
	isLegacyMaterialId,
	shippedImage,
	shippedImageByHash,
	type CatalogueImage,
	type CatalogueMaterial,
	type CatalogueMaterialId,
	type LegacyMaterialId,
	type CatalogueRenderFacts,
} from './catalogue';

export {
	createImageIndex,
	materialImageIndex,
	mergeImageIndexes,
	resolveFinish,
	shippedImageIndex,
	type ImageIndex,
	type ResolveBase,
} from './resolve';

export {
	FINISH_SAMPLING_PLAN_VERSION,
	finishSamplingPlan,
	finishSamplingPlanKey,
	rgba8MipChainBytes,
	type FinishPlanOrigin,
	type FinishSamplingPlan,
	type FinishSamplingPlanEntry,
} from './plan';

export {
	intersectTargetAvailability,
	summarizeDrawGeometry,
	targetHasDraws,
	type AvailabilityIntersection,
	type DrawGeometry,
} from './target';

export {
	bindFinish,
	qualifyAcrossTargets,
	type AcrossTargetsQualification,
	type TargetQualification,
} from './bind';

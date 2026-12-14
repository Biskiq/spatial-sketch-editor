export {
	evaluateSceneForm,
	sceneFormContactMinY,
} from '../form';

export {
	applySurfaceLineage,
	newlyRetiredSurfaceReferenceKeys,
	retiredSurfaceReferenceKeys,
	surfaceLineageConsequence,
} from '../surface-lineage';

export type {
	SurfaceLineageReport,
	SurfaceLineageResult,
} from '../surface-lineage';

export {
	ARTWORK_DUPLICATE,
	ARTWORK_IMPORT,
	ARTWORK_PLACE,
	ARTWORK_REPLACE,
	ARTWORK_TRANSFORM,
	ARTWORK_TRIM,
	createArtworkPlanners,
} from './artwork-planners';

export {
	coatColourLabel,
	coatColourOf,
	coatKeepsRelief,
	coatMaterialLabel,
	coatRecipe,
	coatSourceOf,
	MODEL_OWN_COAT_REFUSAL,
	planColourCoats,
	sameCoatRecipe,
	UNASSIGNED_SURFACE_COAT_BASE,
} from './finish/colour-coat';

export type {
	CoatAssignment,
	CoatRecipe,
	CoatRefusal,
	CoatSource,
	CoatTarget,
	ColourCoatPlan,
} from './finish/colour-coat';

export {
	analysisRequestOf,
	analysisSubjectOf,
	entityUserKey,
	envelopeImageIndex,
	finishIdIsReferenced,
	finishUsersWithLifecycle,
	inspectFinish,
	isFinishTarget,
	qualifyFinishUsers,
	resolveEnvelopeFinish,
	surfaceUserKey,
} from './finish/inspect';

export type {
	FinishInspection,
	FinishOperation,
	FinishUserKey,
	InspectedFinishUser,
} from './finish/inspect';

export {
	applyFinishEdit,
	baseMaterialIdOf,
	catalogueBaseOf,
	colorMapOf,
	curatedIdOf,
	effectiveColorOf,
	fallbackFinishLabel,
	findIdenticalFinish,
	FINISH_MODEL_OWN,
	finishEditIsNoop,
	finishKeyOfRef,
	finishKeyOfSurface,
	finishOf,
	finishRefOfKey,
	followerSlotOf,
	isFinishPaintable,
	isPristineInstance,
	literalColorOf,
	literalizePaletteFollowers,
	materialBaseOf,
	materialInstanceById,
	metalReading,
	nextFinishName,
	nextPaletteName,
	PALETTE_ID_MAX_LENGTH,
	PALETTE_NAME_MAX_LENGTH,
	paletteFollowers,
	paletteHasRoom,
	projectIdOf,
	surfaceFinishFor,
	usersOfFinish,
} from './finish/model';

export { FINISH_PREVIEW_INSTANCE_ID, withFinishInstancePreview } from './finish/preview';
export type { FinishInstancePreview, SurfaceAlignmentPreview } from './finish/preview';

export type {
	FinishEntity,
	FinishKey,
	FinishScene,
	FinishTargetKind,
	FinishUser,
	MetalReading,
	SceneFinishEdit,
	SceneFinishRef,
} from './finish/model';

export {
	applyFinishPatch,
	baseRecipeOf,
	FINISH_PATCH_FACTOR_FIELDS,
	FINISH_PATCH_FIELDS,
} from './finish/patch';

export type {
	FinishPatchEdit,
	FinishPatchFactorField,
	FinishPatchField,
	FinishPatchMapField,
	FinishPatchProblem,
	FinishPatchResult,
} from './finish/patch';

export {
	createFinishPlanners,
	FINISH_NAME_MAX_LENGTH,
	SCENE_COLOUR_COAT,
	SCENE_FINISH_ASSIGN,
	SCENE_FINISH_EDIT,
	SCENE_FINISH_FROM_IMAGE,
	SCENE_FINISH_PATCH,
	SCENE_FINISH_REGISTER,
	SCENE_FINISH_REMOVE,
	SCENE_FINISH_RENAME,
	SCENE_MATERIAL_FRAME_SET,
	SCENE_PALETTE_ADOPT,
	SCENE_PALETTE_SLOT_ADD,
	SCENE_PALETTE_SLOT_REMOVE,
	SCENE_PALETTE_SLOT_RENAME,
	SCENE_PALETTE_SLOT_SET,
	SCENE_SURFACE_ALIGN,
	SCENE_SURFACE_FINISH_ASSIGN,
} from './finish';

export type {
	FinishAssignDerive,
	FinishPlanDiagnostic,
	FinishPlannerOptions,
} from './finish';

export {
	baseTileMeters,
	colourModeEdits,
	DEFAULT_SHEEN_TARGETS,
	defaultColourMode,
	editsToward,
	finishColourLabel,
	finishColourMode,
	finishHasColourImage,
	finishMaterialLabel,
	finishSheenReading,
	finishSheenScan,
	finishSheenTargets,
	generatedFinishName,
	isGeneratedFinishName,
	SHEEN_STEP_LABELS,
	SHEEN_STEP_TOLERANCE,
	sheenStepEdits,
	swapEdits,
	swapOverrides,
	uniqueFinishName,
} from './finish/treatment';

export type {
	FinishColourMode,
	FinishNameContext,
	FinishSheenReading,
	FinishSheenScan,
	FinishSheenStep,
	FinishSource,
	FinishTreatmentFacts,
	SheenStepId,
	SheenTargets,
} from './finish/treatment';

export {
	frameDirectionFromWorld,
	frameDirectionToWorld,
	framePointFromWorld,
	framePointToWorld,
	frameYawFromWorld,
	frameYawToWorld,
	isFinitePlacementFrame,
} from './frame';

export {
	readSceneOperationAllocation,
	readSceneOperationPayload,
	readSceneOperationSubject,
	sceneEntityTargetProblem,
} from './intent-payload';

export type {
	SceneOperationPayload,
	SceneOperationSubject,
} from './intent-payload';

export {
	buildLightEntity,
	planCreateLight,
	planDuplicateLight,
	planUpdateLight,
} from './light-operations';

export { profiledIntensityForFlux, profiledPointFlux } from './light-shaped';

export type {
	LightUpdate,
	SceneLightKind,
	SceneLightSpec,
} from './light-operations';

export {
	CREATE_LIGHT_RIG,
	groupMemberEligible,
	planCreateLightRig,
	planGroupCreate,
	planGroupErase,
	planGroupRename,
	planGroupUngroup,
	SCENE_GROUP_CREATE,
	SCENE_GROUP_DUPLICATE,
	SCENE_GROUP_ERASE,
	SCENE_GROUP_OPERATION_KINDS,
	SCENE_GROUP_RENAME,
	SCENE_GROUP_TRANSFORM,
	SCENE_GROUP_UNGROUP,
} from './group-operations';

export { planGroupDuplicate, planGroupTransform } from './group-motion';

export {
	admittedModelContact,
	canonicalGroupTemplate,
	canonicalGroupTemplateBytes,
	canonicalGroupTemplateJson,
	GROUP_TEMPLATE_MAX_MEMBERS,
	GROUP_TEMPLATE_MIN_MEMBERS,
	GROUP_TEMPLATE_NAME_MAX_LENGTH,
	readGroupTemplate,
} from './group-template';

export { groupTemplateFromCluster } from './group-template-extract';
export type { GroupTemplateExtraction } from './group-template-extract';

export type {
	GroupTemplate,
	GroupTemplateIssue,
	GroupTemplateMember,
	GroupTemplateReadResult,
} from './group-template';

export { groupTemplateMemberContact } from './group-template-contact';

export { prepareGroupCopyCandidate } from './group-copy';

export {
	qualifySceneFixtureMount,
	shiftWallFixtureMount,
} from './fixture-mount';

export type {
	SceneFixtureMountDuplicate,
	SceneFixtureMountQualification,
	SceneFixtureMountRefusalCode,
	SceneFixtureMountRevisions,
	SceneFixtureMountSupport,
	SceneFixtureMountWitness,
} from './fixture-mount';

export type {
	SceneGroupCopyCandidate,
	SceneGroupCopyCorrespondence,
	SceneGroupCopyOrigin,
	SceneGroupCopyResult,
} from './group-copy';

export type { SceneGroupMotion } from './group-motion';

export type {
	SceneGroupCorrespondence,
	SceneGroupMemberContact,
	SceneGroupOperationCandidate,
	SceneGroupOperationKind,
	SceneGroupOperationResult,
	SceneGroupSupportEvidence,
} from './group-operations';

export {
	canonicalDefinitionMetadata,
	definitionMetadataContentId,
} from './metadata-identity';

export type { DefinitionMetadataFacts } from './metadata-identity';

export {
	grantShippedAssetResources,
	shippedAssetGrantRefusal,
	shippedAssetLockEntry,
	shippedModelResourceEntry,
	SHIPPED_ASSET_LOCK_DOMAIN,
	withShippedAssetGrant,
} from './shipped-asset-resource';

export type {
	ShippedAssetGrant,
	ShippedAssetGrantRefusal,
	ShippedAssetGrantResult,
	ShippedAssetResourceEntry,
} from './shipped-asset-resource';

export {
	approvedModelResources,
	CREATOR_MODEL_RECIPE,
	creatorModelDefinition,
	creatorModelDefinitionKey,
	creatorModelLockEntry,
	creatorModelResourceEntry,
	creatorModelResourcePayload,
	withCreatorModelResource,
} from './model-resource';

export type {
	CreatorModelResourceEntry,
	CreatorModelResourcePayload,
} from './model-resource';

export {
	DUPLICATE_OFFSET_METERS,
	finalizePlacedEntity,
	floorTransformSupport,
	FORM_GENERATOR_SCOPE_FIELD,
	FORM_NEXT_KEY_SCOPE_FIELD,
	FORM_SCALE_SCOPE_FIELD,
	planFormHoleRevision,
	planCreateForm,
	planDeleteOne,
	planDuplicateOne,
	planMoveHorizontal,
	planPlaceFormCopy,
	planPlaceOnFloor,
	planResizeOnFloor,
	planSetFormProfile,
	planRevolveMeridianRevision,
	planSetFormRevolve,
	planSetFormSize,
	planSetLift,
	planSetName,
	planSetYaw,
	SCENE_LIFT_LIMIT_METERS,
	SCENE_NAME_LIMIT,
	SCENE_OPERATION_KINDS,
	sceneEntityLift,
	YAW_SCOPE_FIELD,
} from './operations';

export type {
	FloorTransformSupport,
	SceneOperationCandidate,
	SceneOperationContext,
	SceneOperationCorrespondence,
	SceneOperationKind,
	SceneOperationRefusal,
	SceneOperationRefusalCode,
	SceneOperationResult,
	SceneOperationSupportEvidence,
} from './operations';

export {
	hexToLab,
	nearestSlot,
	planPaletteAdoption,
} from './palette-adoption';

export type {
	PaletteAdoptionPlan,
	PaletteAdoptionRow,
} from './palette-adoption';

export { preparePlaceObjectCandidate } from './place-object';

export type {
	PlacementSupportEvidence,
	PlaceObjectCandidate,
	PlaceObjectInput,
	PlaceObjectRefusalCode,
	PlaceObjectResult,
	PlaceObjectSupportInput,
	PlaceObjectWorldPose,
} from './place-object';

export { createScenePlanners } from './planners';

export type { ScenePlannerOptions } from './planners';

export {
	checkSceneRecordScope,
	finalizeSceneCandidate,
	sameSceneValues,
} from './record-scope';

export type {
	SceneCandidateFinalization,
	SceneRecordScope,
} from './record-scope';

export {
	levelDatumMovement,
	planArchitecturalMovement,
	rootContactOf,
	type ArchitecturalMovement,
	type ArchitecturalMovementHost,
	type ArchitecturalMovementPlan,
	type ArchitecturalMovementStay,
	type ArchitecturalMovementWarning,
	type ArchitecturalStayReason,
	type ArchitecturalSupportRef,
	type MovementBounds,
	type PlanArchitecturalMovementInput,
	type RootContact,
} from './architectural-movement';

export {
	countSceneRootsOnFloorRegion,
	sceneRootContactMinY,
} from './region-contact';

export {
	eulerXyzFromMatrix,
	eulerXyzToMatrix,
	multiplyRotationMatrices,
	rigidPivot,
	rigidMovePosition,
	rigidOriginPosition,
	rigidTurnPosition,
	rigidTurnRotation,
	rigidYawAdd,
	rotationForwardVector,
	turnPointAboutPivot,
	yawMatrix,
} from '../scene-rigid';

export type { RotationMatrix } from '../scene-rigid';

export {
	resolveSceneOverheadSupport,
	resolveSceneOverheadSupportOnGeometry,
	resolveSceneSupport,
	resolveSceneSupportAtOrBelow,
	resolveSceneSupportAtOrBelowOnGeometry,
	resolveSceneSupportOnGeometry,
	sceneSupportGenerationId,
	selectSceneSupport,
} from './support';

export type {
	SceneOverheadSupportResolution,
	SceneSupportChoice,
	SceneSupportResolution,
	SceneSupportSelection,
} from './support';

export {
	FINISH_TEXTURE_MIMES,
	finishTextureResource,
	finishTextureUri,
	isFinishTexturePin,
	sameFinishTexturePin,
	withFinishTextureResource,
} from './texture-resource';

export type {
	FinishTextureMime,
	FinishTexturePin,
} from './texture-resource';

export type {
	LocalInputFrame,
	ModelObjectCreationDefaults,
	NativeObjectCreationDefaults,
	NormalizedPlacementDefinition,
	ObjectContactProvenance,
	ObjectCreationDefaults,
	ObjectDefinitionAdmission,
	ObjectDefinitionOperation,
	ObjectDefinitionExclusion,
	PlacementSurface,
	RenderNormalizationIdentity,
} from './types';

export { createObjectDefinitionPlanner, EDIT_OBJECT_DEFINITION } from './object-definition-planner';
export {
	createObjectDefinitionParametricPlanner,
	EDIT_OBJECT_PARAMETRIC,
} from './object-definition-parametric-planner';
export {
	createObjectDefinitionCopyPlanner,
	PLACE_OBJECT_DEFINITION_COPY,
} from './object-definition-copy-planner';
export {
	allObjectDefinitionMemberIds,
	bindingTargetKey,
	componentForm,
	evaluateObjectDefinition,
	MAX_EXPANDED_DEFINITION_TRIANGLES,
	MAX_LEAF_TRIANGLES,
	MAX_OBJECT_BINDINGS,
	MAX_OBJECT_COMPONENTS,
	MAX_OBJECT_PARAMETERS,
	MAX_OBJECT_REPEATS,
	MAX_REPEAT_COUNT,
	MIN_REPEAT_SPACING_METERS,
	normalizeObjectDefinition,
	OBJECT_DEFINITION_CAPABILITY,
	OBJECT_DEFINITION_KIND,
	objectDefinitionBounds,
	objectDefinitionOf,
	remapObjectDefinition,
	remapObjectDefinitionComponents,
} from '../object-definition';
export type {
	EvaluatedObjectDefinition,
	EvaluatedObjectFailure,
	EvaluatedObjectPart,
	ObjectAffineTerm,
	ObjectBinding,
	ObjectBindingExpression,
	ObjectBindingTarget,
	ObjectComponent,
	ObjectComponentPort,
	ObjectComponentRemap,
	ObjectDefinition,
	ObjectDefinitionEvaluation,
	ObjectDefinitionRemap,
	ObjectIdRemap,
	ObjectIntegerExpression,
	ObjectIntegerParameter,
	ObjectLengthExpression,
	ObjectLengthParameter,
	ObjectLinearRepeat,
	ObjectParameter,
	ObjectRepeatAxis,
	ObjectRepeatMember,
	ObjectRepeatPort,
	ObjectRepeatTemplatePort,
	SceneAssemblyEntity,
} from '../object-definition';
export {
	OBJECT_DEFINITION_CORRESPONDENCE_VERSION,
	objectDefinitionRevisionRelation,
	objectMemberUses,
	resolveAuthoredMemberTargets,
} from '../object-definition-correspondence';
export { objectDefinitionContentKey } from '../object-definition-content';
export type {
	AuthoredMemberResolution,
	AuthoredMemberResolutionOptions,
	AuthoredMemberTarget,
	AuthoredTargetCardinality,
	ObjectDefinitionIgnoredReplacement,
	ObjectDefinitionReplacement,
	ObjectDefinitionReplacementRefusal,
	ObjectDefinitionRevisionOptions,
	ObjectDefinitionRevisionRelation,
	ObjectMemberFrame,
	ObjectMemberOutcome,
	ObjectMemberPath,
	ObjectMemberRelation,
	ObjectMemberUse,
	ObjectRepeatRelation,
} from '../object-definition-correspondence';

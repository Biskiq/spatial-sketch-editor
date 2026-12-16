import type { ArtworkTrim } from '../artwork-trim';
import type { ArtworkFrame } from '../artwork-frame';
import type { LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import type { SceneSurfaceAlignment } from './surface-alignment';
import type { SceneExposureHold, SceneGeographicSky } from './geographic-contracts';
import type { SceneSky, SceneTreatment } from './sky-contracts';
import type { SceneAreaLightFields, SceneLightProfile } from './light-sources';
export { SCENE_SKY_PRESETS, SCENE_TREATMENTS } from './sky-contracts';
export type { SceneSky, SceneSkyPreset, SceneTreatment } from './sky-contracts';
export {
	SCENE_PRESENTATION_BOUNCE_GAIN_MAX,
	SCENE_PRESENTATION_EDGE_MAX,
	SCENE_PRESENTATION_EDGE_MIN,
	SCENE_PRESENTATION_KINDS,
	SCENE_PRESENTATION_MARK_METERS_MAX,
	SCENE_PRESENTATION_MARK_METERS_MIN,
	SCENE_PRESENTATION_PALETTES,
	SCENE_PRESENTATION_SEED_MAX,
	SCENE_PRESENTATION_TONE_MAX,
	SCENE_PRESENTATION_TONE_MIN,
} from './presentation-contracts';
export type {
	ScenePresentation,
	ScenePresentationBounce,
	ScenePresentationKind,
	ScenePresentationPalette,
} from './presentation-contracts';
export type { SceneSurfaceAlignment } from './surface-alignment';

export type Vec3 = [number, number, number];

export type AssetId = string;

export type MaterialId =
	| 'wood-oak-veneer'
	| 'wood-walnut-veneer'
	| 'wood-oak-planks'
	| 'wood-herringbone-parquet'
	| 'stone-travertine'
	| 'stone-terrazzo'
	| 'masonry-brick-red'
	| 'plaster-painted'
	| 'concrete-smooth'
	| 'concrete-polished'
	| 'tile-ceramic-white'
	| 'metal-stainless-satin'
	| 'metal-brass-satin'
	| 'metal-copper-satin'
	| 'metal-gold-satin'
	| 'metal-stainless-brushed'
	| 'metal-aluminium-brushed'
	| 'textile-linen'
	| 'textile-carpet-loop'
	| 'leather-cognac'
	| 'synthetic-plastic-matte'
	/** Legacy placeholder bases (pre-S8 F): resolvable, not creator-facing. */
	| 'plaster-warm'
	| 'wood-walnut'
	| 'brass-aged'
	| 'marble-light'
	| 'velvet-dark'
	| 'paper-aged'
	/**
	 * The frozen technical, untextured catalogue base. A resource-backed Finish
	 * names it as its catalogue fallback while its material definition supplies
	 * the authored signals.
	 */
	| 'pbr-neutral-v1';

/** Surface Finish assignments: every canonical Layout surface identity. */
export type SceneSurfaceRef = LayoutSurfaceRef;

export type SceneSurfaceFinish = {
	readonly surface: SceneSurfaceRef;
	readonly finish: { readonly materialId: MaterialId } | { readonly materialInstanceId: string };
	/**
	 * Assignment-local Align, absent for identity. One certified surface's
	 * sampling of the shared Finish; the Finish itself is unchanged.
	 */
	readonly alignment?: SceneSurfaceAlignment;
	/** Optional 3D material frame binding for craft families (C1). */
	readonly materialFrame?: import('../materials/material-frame').MaterialFrameBinding;
};

export type SceneObjectFallback =
	| 'piano'
	| 'chair'
	| 'sofa'
	| 'table'
	| 'chandelier'
	| 'desk'
	| 'lamp'
	| 'frame'
	| 'books'
	| 'clock'
	| 'rug'
	/** A creator model's approved footprint box; never a catalogue object shape. */
	| 'generic';

export type CameraConnectionDirection = 'forward' | 'reverse';

export type CameraEasing =
	| 'linear'
	| 'smoothstep'
	| 'smootherstep'
	| 'ease-in'
	| 'ease-out'
	| 'ease-in-out';

export const CAMERA_FOV = { min: 10, max: 120, default: 54 } as const;

export const CAMERA_EASING: readonly CameraEasing[] = [
	'linear',
	'smoothstep',
	'smootherstep',
	'ease-in',
	'ease-out',
	'ease-in-out',
] as const;

export type NavigationNodeData = {
	id: string;
	label: string;
	position: Vec3;
	cameraTarget: Vec3;
	fov: number;
	connectedNodeIds: string[];
};

export type RuntimeCameraViewKeyframe = {
	id: string;
	progress: number;
	cameraTarget: Vec3;
	fov: number;
	holdSeconds?: number;
	easing?: CameraEasing;
};

export type RuntimeCameraFramingEnvelope = {
	enterStart: number;
	enterEnd: number;
	exitStart: number;
	exitEnd: number;
};

export type RuntimeConnectionViewTracks = Record<
	CameraConnectionDirection,
	RuntimeCameraViewKeyframe[]
> & {
	framingEnvelope?: Partial<Record<CameraConnectionDirection, RuntimeCameraFramingEnvelope>>;
};

export type RuntimePathAnchor = { id: string; position: Vec3 };

export type RuntimePositionPath =
	| { kind: 'rounded-polyline'; anchors: RuntimePathAnchor[] }
	| { kind: 'auto-bezier'; anchors: RuntimePathAnchor[] };

export type SceneConnectionTiming = {
	durationSeconds?: number;
	easing?: CameraEasing;
};

export type SceneViewKeyframeTiming = {
	holdSeconds?: number;
	easing?: CameraEasing;
};

export type RuntimeConnection = {
	id: string;
	fromNodeId: string;
	toNodeId: string;
	positionPath: RuntimePositionPath;
	viewTracks?: RuntimeConnectionViewTracks;
	targetWaypoints?: Vec3[];
	clearance: number;
	timing?: {
		forward?: SceneConnectionTiming;
		reverse?: SceneConnectionTiming;
	};
};

export type NavigationGraph = {
	navigationNodes: readonly NavigationNodeData[];
	connections: readonly RuntimeConnection[];
	nodeById: ReadonlyMap<string, NavigationNodeData>;
};
/** Runtime / editor projection of a model entity (no kind/name). */
export type SceneObjectPlacement = {
	id: string;
	assetId: AssetId;
	fallback: SceneObjectFallback;
	position: Vec3;
	rotation: Vec3;
	scale?: number;
};

export type SceneObjectCluster = {
	id: string;
	name: string;
	memberIds: string[];
};

export type SceneTextureAsset = {
	id: string;
	name: string;
	uri: string;
};
/**
 * A finish colour: a lowercase `#rrggbb` literal or a follower of one palette
 * slot. A follower moves when its slot's colour changes; a literal never moves.
 */
export type SceneColor = string | { readonly slot: string };

/**
 * A project Finish: a named look over one catalogue base or one immutable
 * material definition, plus sparse role-typed overrides.
 *
 * Scene 12 stores the portable v1 Finish grammar directly. Display names remain
 * outside recipe identity.
 */
export type SceneMaterialInstance = import('../materials/types').Finish;

/** The most palette slots one World may carry. */
export const SCENE_PALETTE_MAX_SLOTS = 8 as const;

/**
 * One ordered palette slot. The `id` is the follower's stable reference and is
 * never shown or changed; `name` is the creator-facing label and may repeat.
 */
export type ScenePaletteSlot = {
	readonly id: string;
	readonly name: string;
	readonly color: string;
};
export {
	SCENE_GEOGRAPHIC_SKY_KIND,
	SCENE_GEOGRAPHIC_UTC_MIN,
	SCENE_GEOGRAPHIC_UTC_MAX,
	SCENE_GEOGRAPHIC_OFFSET_MINUTES_MIN,
	SCENE_GEOGRAPHIC_OFFSET_MINUTES_MAX,
	SCENE_GEOGRAPHIC_ATMOSPHERE_BOUNDS,
	SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE,
	SCENE_ARTISTIC_MEDIUM_SCALE_MAX,
	SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO,
	SCENE_EXPOSURE_BASELINE_EV_MIN,
	SCENE_EXPOSURE_BASELINE_EV_MAX,
} from './geographic-contracts';
export type {
	SceneSkyTriple,
	SceneGeographicSite,
	SceneGeographicInstant,
	SceneGeographicAtmosphere,
	SceneGeographicGround,
	SceneArtisticSky,
	SceneGeographicSky,
	SceneExposureHold,
} from './geographic-contracts';

/** Every Sky source a World may author: a stylized preset or one geographic site. */
export type SceneSkySource = SceneSky | SceneGeographicSky;

/** The one named display response a World may select besides Calibrated. */
export const SCENE_REPRODUCTION_KINDS = ['spatial-v1'] as const;

export type SceneReproductionKind = (typeof SCENE_REPRODUCTION_KINDS)[number];

/** Display exposure compensation bounds, in stops, inclusive. */
export const SCENE_REPRODUCTION_EV_MIN = -12 as const;
export const SCENE_REPRODUCTION_EV_MAX = 12 as const;

/**
 * Opt-in highlight reproduction. Absence is **Calibrated**, never a tag.
 *
 * It pins the display response only (the shoulder and the exposure compensation
 * applied at presentation). It never selects, admits or qualifies an optical
 * producer, and no optical product key may contain `exposureEV`.
 */
export type SceneReproduction = {
	readonly kind: SceneReproductionKind;
	/** Finite stops in [-12, 12]; distinct from the Sky source `exposure`. */
	readonly exposureEV: number;
};
/** Authored world presentation: the Sky, Treatment, display response, meter hold and expressive presentation. */
export type SceneEnvironment = {
	readonly sky?: SceneSkySource;
	readonly treatment?: SceneTreatment;
	readonly reproduction?: SceneReproduction;
	readonly exposureHold?: SceneExposureHold;
	/** Absence is Physical. Presentation only; never an optical product input. */
	readonly presentation?: import('./presentation-contracts').ScenePresentation;
};

export type ScenePrimitiveKind = 'box' | 'plane' | 'cylinder' | 'sphere';

export type SceneLightKind = 'point' | 'spot' | 'area';

export type SceneEntityTransform = {
	position: Vec3;
	rotation: Vec3;
	scale?: number;
};

export type SceneEntityBase = SceneEntityTransform & {
	id: string;
	name: string;
};

export type SceneRenderableEntityBase = SceneEntityBase & {
	materialInstanceId?: string;
	/** Optional 3D material frame binding for craft families (C1). */
	materialFrame?: import('../materials/material-frame').MaterialFrameBinding;
};

export type SceneModelEntity = SceneRenderableEntityBase & {
	kind: 'model';
	assetId: AssetId;
	fallback: SceneObjectFallback;
	/**
	 * The optional linked Glow referent: one Point emitter in the same group.
	 *
	 * It is project-Scene truth only. Standalone world-local Scene 1, a group
	 * template member and every other consumer keep their current grammar; the
	 * private project-Scene projection admits it after the unit's own version
	 * check. Absence means unlinked, and a dangling or cross-group referent is a
	 * structural refusal at admission.
	 */
	fixtureGlow?: SceneFixtureGlowLink;
};

/** One model's linked Glow referent: an exact Point light entity id. */
export type SceneFixtureGlowLink = {
	readonly emitterId: string;
};

export type SceneBoxDimensions = {
	width: number;
	height: number;
	depth: number;
};

export type ScenePlaneDimensions = {
	width: number;
	height: number;
};

export type SceneCylinderDimensions = {
	radius: number;
	height: number;
};

export type SceneSphereDimensions = {
	radius: number;
};

export type ScenePrimitiveDimensions =
	| SceneBoxDimensions
	| ScenePlaneDimensions
	| SceneCylinderDimensions
	| SceneSphereDimensions;

export type ScenePrimitiveEntity =
	| (SceneRenderableEntityBase & {
			kind: 'primitive';
			primitive: 'box';
			dimensions: SceneBoxDimensions;
			materialId: MaterialId;
			castShadow: boolean;
			receiveShadow: boolean;
	  })
	| (SceneRenderableEntityBase & {
			kind: 'primitive';
			primitive: 'plane';
			dimensions: ScenePlaneDimensions;
			materialId: MaterialId;
			castShadow: boolean;
			receiveShadow: boolean;
	  })
	| (SceneRenderableEntityBase & {
			kind: 'primitive';
			primitive: 'cylinder';
			dimensions: SceneCylinderDimensions;
			materialId: MaterialId;
			castShadow: boolean;
			receiveShadow: boolean;
	  })
	| (SceneRenderableEntityBase & {
			kind: 'primitive';
			primitive: 'sphere';
			dimensions: SceneSphereDimensions;
			materialId: MaterialId;
			castShadow: boolean;
			receiveShadow: boolean;
	  });

export type SceneFormPlane = 'plan' | 'elevation';

export type SceneRevolveAxis = 'x' | 'y' | 'z';

/** One keyed outline anchor, in the form's local profile plane. */
export type SceneFormAnchor = {
	key: number;
	u: number;
	v: number;
	smooth: boolean;
};

/**
 * One authored inner loop: a straight closed polygon with its own stable
 * identity. Hole keys and their anchor keys come from the same monotonic
 * `nextKey` allocator as the outer outline; nothing is derived from position or
 * label.
 */
export type SceneFormHole = {
	key: number;
	outline: SceneFormAnchor[];
};

export type SceneExtrudeGenerator = {
	kind: 'extrude';
	plane: SceneFormPlane;
	outline: SceneFormAnchor[];
	extent: number;
	holes: SceneFormHole[];
};

export type SceneRevolveGenerator = {
	kind: 'revolve';
	axis: SceneRevolveAxis;
	seam: number;
	outline: SceneFormAnchor[];
};

/**
 * The authored source of one native form. `scale` is per-axis source scale
 * about the local origin, `nextKey` is the monotonic key allocator for the
 * outer outline (and any extrude hole loops). No generated geometry is stored.
 */
export type SceneFormSource = {
	generator: SceneExtrudeGenerator | SceneRevolveGenerator;
	scale: Vec3;
	nextKey: number;
};

/**
 * A native form is a Scene renderable whose shape is authored source. The
 * shared entity shape still declares an optional `scale`, but a form never
 * writes or accepts it: per-axis size is form source, so size has one writer.
 */
export type SceneFormEntity = SceneRenderableEntityBase & {
	kind: 'form';
	form: SceneFormSource;
	materialId: MaterialId;
	castShadow: boolean;
	receiveShadow: boolean;
};

export type SceneLightEntity =
	| (SceneEntityBase & {
			kind: 'light';
			light: 'point';
			color: string;
			/** Candela; with a profile, the candela along the profile's peak. */
			intensity: number;
			range?: number;
			/** G1: a practical's pinned Type C angular profile. */
			profile?: SceneLightProfile;
			castShadow: boolean;
	  })
	| (SceneEntityBase & {
			kind: 'light';
			light: 'spot';
			color: string;
			intensity: number;
			range?: number;
			angle: number;
			penumbra?: number;
			castShadow: boolean;
	  })
	| (Omit<SceneEntityBase, 'scale'> & SceneAreaLightFields);

export type SceneArtworkEntity = Omit<SceneEntityBase, 'scale'> & {
	kind: 'artwork';
	source: import('../artwork').ArtworkImageSource;
	widthMeters: number;
	trim?: ArtworkTrim;
	/** Optional generated framing presentation; absent means no frame and no Mat. */
	frame?: ArtworkFrame;
	scale?: never;
};

export type SceneEntity =
	| import('../object-definition').SceneAssemblyEntity
	| SceneArtworkEntity
	| SceneModelEntity
	| ScenePrimitiveEntity
	| SceneFormEntity
	| SceneLightEntity;

export type SceneNavigationNode = Omit<NavigationNodeData, 'position' | 'cameraTarget'> & {
	/** World-space eye position. */
	position: Vec3;
	/** World-space look target. */
	cameraTarget: Vec3;
};

export type SceneCameraViewKeyframe = {
	/** Stable within both directional tracks of this connection. */
	id: string;
	/** Exact-edge arc-length progress in this track's travel direction. */
	progress: number;
	/** World-space look target. */
	cameraTarget: Vec3;
	/** Vertical PerspectiveCamera field of view in degrees. */
	fov: number;
	/** Phase 3.7 authored post-key timing. */
	holdSeconds?: number;
	/** Phase 3.7 authored easing to the next framing sample. */
	easing?: CameraEasing;
};

export type CameraFramingEnvelope = {
	enterStart: number;
	enterEnd: number;
	exitStart: number;
	exitEnd: number;
};

export type SceneConnectionViewTracks = {
	forward: SceneCameraViewKeyframe[];
	reverse: SceneCameraViewKeyframe[];
	framingEnvelope?: Partial<Record<CameraConnectionDirection, CameraFramingEnvelope>>;
};

export type SceneConnectionTimingPair = {
	forward?: SceneConnectionTiming;
	reverse?: SceneConnectionTiming;
};

export type SceneWaypoint = {
	/** World-space position. */
	position: Vec3;
};

export type ScenePathAnchor = SceneWaypoint & {
	/** Stable within this connection and across serialization/history. */
	id: string;
};

export type ScenePositionPath =
	| {
			kind: 'rounded-polyline';
			anchors: ScenePathAnchor[];
	  }
	| {
			kind: 'auto-bezier';
			anchors: ScenePathAnchor[];
	  };

export type SceneConnection = Omit<
	RuntimeConnection,
	'positionPath' | 'viewTracks' | 'targetWaypoints' | 'timing'
> & {
	/** Interior anchors only; the resolver inserts fresh node endpoints. */
	positionPath: ScenePositionPath;
	/** Direction-specific interior view keys. Node views supply generated endpoints. */
	viewTracks?: SceneConnectionViewTracks;
	/** Interior look waypoints only; currently unused by camera-route. */
	targetWaypoints?: SceneWaypoint[];
	/** Phase 3.7 authored connection timing, applied per direction. */
	timing?: SceneConnectionTimingPair;
};

/**
 * The Scene document format discriminator. `1` is the one supported format:
 * physical values are project/world coordinates and no record
 * carries `roomId`, so a parsed document is runtime-final and is never resolved
 * through Room frames. Native forms are admitted through the F.2 Scene unit
 * format 4 that wraps this record grammar.
 */
export const SCENE_WORLD_LOCAL_FORMAT_VERSION = 1 as const;

/**
 * Authoring-empty Scene document — the Scene half of the canonical
 * new-project boot. The editor boots into this state before the first entity,
 * navigation node or connection is authored. It is a valid document: the
 * runtime tour/preview guards a blank project separately, so a project with no
 * navigation graph cannot start a broken tour.
 */
export function createEmptyWorldLocalSceneDocument(): SceneDocument {
	return {
		formatVersion: SCENE_WORLD_LOCAL_FORMAT_VERSION,
		textures: [],
		materials: [],
		entities: [],
		navigationNodes: [],
		connections: [],
	};
}

export type SceneDocument = {
	/**
	 * Current-format discriminator, required: `1`. Its presence is what the
	 * reader checks, so a document without it is not a Scene document at all.
	 */
	formatVersion: typeof SCENE_WORLD_LOCAL_FORMAT_VERSION;
	textures: SceneTextureAsset[];
	materials: SceneMaterialInstance[];
	entities: SceneEntity[];
	/** Editor-only hierarchy metadata. Visitor rendering intentionally stays flat. */
	clusters?: SceneObjectCluster[];
	navigationNodes: SceneNavigationNode[];
	connections: SceneConnection[];
};

/** Runtime type that the document parser canonicalises into. */
export type CanonicalSceneDocument = SceneDocument;

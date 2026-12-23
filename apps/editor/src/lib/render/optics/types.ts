import type { Vec3 } from '../atmosphere/types';
import type { ActiveTraceRange } from '../correspondence/trace-primitive';
import type { AnalyticSurface } from './exact-surface';
import type { OpticalIdentity } from './identity';
import type { Coverage } from '../skylight/surface-coverage';
import type { SolidMedium } from '../optical/solid-medium';

export type { SolidMedium };

export type Epoch = { project: string; source: number; assets: number; acceptance: number };

/** Stable string identity of an optical epoch (telemetry, UI keys, probes). */
export function epochKey(epoch: Epoch): string {
	return `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;
}

export type MeshBytes = {
	/** V1's authoritative captured-content key: position, index, attributes, ranges. */
	key: string;
	position: Float32Array;
	index: Uint32Array | null;
	ranges: readonly ActiveTraceRange[];
	attributes: Readonly<Record<string, { size: number; values: Float32Array }>>;
	/** The mesh is this exact surface; its triangles are a proxy (rendering contract). */
	analytic?: AnalyticSurface;
};

export type Interface =
	| { kind: 'opaque' }
	| {
			kind: 'thin-sheet';
			/** The normal-incidence transmitted RGB; the fallback for a constant sheet. */
			transmission: Vec3;
			/**
			 * The qualified pane's linear colour filter. Present only on a pane the
			 * G2 producer admitted; a query then evaluates `T_sheet × colour` at the
			 * segment's actual incidence with `sheet-optics.ts`, the same model the
			 * renderer draws. `transmission` stays the normal-incidence value so a
			 * consumer that ignores incidence cannot read a brighter sheet.
			 */
			sheetColour?: Vec3;
			/** Pane roughness from the qualified recipe; 0 is the D1 straight-T sheet. */
			roughness: number;
	  }
	| {
			/**
			 * One boundary of a qualified `optical-solid/v1` volume (T2 G3). The
			 * occurrence's front side faces the exterior; crossing it from the
			 * front enters `medium`. Only G3's refracted path may cross it: a
			 * straight segment or incident query refuses with
			 * `refracted-path-required`, so no consumer reads a solid as a
			 * colour-filter sheet or an opaque blocker.
			 */
			kind: 'dielectric';
			medium: SolidMedium;
	  }
	| { kind: 'unsupported'; reason: string };

/**
 * Optional C2 wet-film state carried by a resolved shading. Absent means dry;
 * dry materials never get this key and stay bit-identical. The constants are
 * the exact C2 `wetBsdf` model values (`internalDiffuse`, `externalDiffuse`,
 * `filmEta`, `filmRoughness`).
 */
export type WetFilmShading = {
	readonly coverage: number;
	readonly porous: boolean;
	readonly internalDiffuse: number;
	readonly externalDiffuse: number;
	readonly filmEta: number;
	readonly filmRoughness: number;
};

/**
 * The settled surface response G3 evaluates at an opaque vertex (linear
 * light). `rho` is D1's own admitted Lambert share for the material, so the
 * diffuse lobe G3 shades and the closure it reads are one lobe; the glossy
 * lobe is r187's metallic-roughness specular.
 */
export type SurfaceShading = {
	rho: Vec3;
	/** Normal-incidence specular colour. */
	f0: Vec3;
	roughness: number;
	metalness: number;
	/** Optional physical coat/sheen/anisotropy parameters (C2 ceramic, coated wood, brushed metal, cloth). */
	anisotropy?: number;
	clearcoat?: number;
	clearcoatRoughness?: number;
	sheen?: Vec3;
	sheenRoughness?: number;
	ior?: number;
	/** Strictly optional C2 wet-film metadata; absent for every dry material. */
	wetFilm?: WetFilmShading;
	/** Emitted radiance of a non-linked decorative surface (zero for a linked Glow). */
	emission: Vec3;
	labels: readonly string[];
};

export type OpticalMaterial = {
	id: string;
	drawableId?: string;
	/** Three's FrontSide, BackSide or DoubleSide, respectively. */
	side: number;
	surface: Interface;
	coverage: Coverage | null;
	/** LF may intentionally block both sides of a one-sided drawing. */
	blockBothSides?: boolean;
};

/** A solid occurrence's admission, decided by V1 on its evaluated geometry. */
export type SolidAdmission =
	| {
			status: 'qualified';
			/** Enclosed volume, m³ (orders nested media). */
			volume: number;
			/** Closed shells, outer and pocket. */
			components: number;
			/** The occurrence's world bounds. */
			min: Vec3;
			max: Vec3;
			/** The captured local mesh key the navigation table is prepared from. */
			mesh: string;
			/** The admitted medium; its key and index select the table. */
			medium: SolidMedium;
			/** The dielectric ranges on that mesh, for the table builder. */
			materialIndices: readonly number[];
	  }
	| { status: 'refused'; reason: string };

/**
 * One evaluated architectural opening (T2 D3). It is the void of a real Opening in
 * an evaluated Wall: a planar rectangle, optionally clipped by its arch profile,
 * at the Wall's mid-plane. V1 never blocks or transmits through it; D1 uses it
 * only as a sampling proposal. The record is plain data so it crosses the
 * worker boundary unchanged.
 */
export type OpticalAperture = {
	/** Stable identity: Wall id and Opening id. */
	id: string;
	/** Rectangle centre on the opening's mid-plane, world metres. */
	center: Vec3;
	/** Unit width axis in the opening plane. */
	tangent: Vec3;
	/** Unit plane normal (either side). */
	normal: Vec3;
	/** Clear width along `tangent`, metres. */
	width: number;
	/** Full clear height, metres. */
	height: number;
	/**
	 * Arch top boundary in centred elevation metres: `x` from -width/2 to
	 * +width/2, `y` from -height/2 up, relative to `center`. `null` is a
	 * rectangular opening. Points must be ordered by x.
	 */
	profile: readonly (readonly [number, number])[] | null;
};

/** D4: native definition + repeat identity of one draw occurrence. */
export type OpticalRepeatIdentity = {
	readonly definitionKey: string;
	readonly memberId: string;
	readonly repeatId: string | null;
	readonly ordinal: number | null;
	/** Stable id of the placed native definition that owns this member. */
	readonly placementId?: string;
};

export type Occurrence = {
	path: string;
	identity: OpticalIdentity | null;
	mesh: string;
	world: readonly number[];
	materials: readonly (string | null)[];
	/** Evaluator hints indexed by original face, scoped to this mesh revision. */
	localRoles?: readonly (string | number | null)[];
	/** Present on the parts of a native repeated assembly. */
	repeat?: OpticalRepeatIdentity;
};

export type Update = {
	epoch: Epoch;
	meshes: readonly MeshBytes[];
	materials: readonly OpticalMaterial[];
	changed: readonly Occurrence[];
	moved: readonly Pick<Occurrence, 'path' | 'world'>[];
	removed: readonly string[];
	/** No qualified conservative bounds exist for these participants. */
	unqualified: readonly string[];
	/** Evaluated architectural openings, for D3's sampling proposal only. */
	apertures?: readonly OpticalAperture[];
};

export type RayInput = {
	origin: Vec3;
	direction: Vec3;
	near?: number;
	far?: number;
	/** Optional restart at a previous hit with its geometric position error. */
	from?: Pick<OpticalHit, 'position' | 'normal' | 'positionError'>;
	/** Coverage has one qualified footprint in V1: explicit level zero. */
	mip: 0;
	maxTriangleTests?: number;
	/** LF shadow recipes include the back of a one-sided drawable as a blocker. */
	blockBackfaces?: boolean;
};

export type OpticalHit = {
	distance: number;
	position: Vec3;
	positionError: number;
	instancePath: string;
	identity: OpticalIdentity | null;
	meshRevision: string;
	/** On an analytic surface, its smooth part (`SurfacePart`); 0 on a sphere. */
	sourceTriangle: number;
	groupIndex: number;
	materialIndex: number;
	materialId: string;
	/** Evaluated role hint scoped to meshRevision. The original face address is always available. */
	localRole: string | number | null;
	vertices: readonly [number, number, number];
	barycentric: Vec3;
	side: 'front' | 'back';
	receives: boolean;
	normal: Vec3;
	windingParity: 1 | -1;
	shading: {
		normal: Vec3;
		basis:
			| { kind: 'mesh-tangent'; tangent: Vec3; parity: 1 | -1 }
			| { kind: 'sampling'; axis: Vec3 };
	};
	uv: Readonly<Record<string, readonly [number, number]>>;
	coverage: { opacity: number; mip: 0 };
	mediumInterface: Exclude<Interface, { kind: 'unsupported' }>;
};

/**
 * G4 Stage 6b WS1 dielectric policy for a straight incident or segment query.
 *
 * - `refuse` (the default) keeps G3's contract: a dielectric boundary makes a
 *   straight path uncertain with `refracted-path-required`.
 * - `g4-owned-zero` returns a qualified zero at the first dielectric boundary,
 *   tagged with the caster revision, so G1/H0/raster own a definite zero.
 * - `chord` traverses qualified dielectric boundaries with a guarded straight
 *   chord (entry/exit Fresnel, Beer–Lambert, exit-face TIR, opaque-core
 *   termination). The result carries `dielectric` so D1 can score a chord
 *   surface hit only on a diffuse patch and treat an escape as G4-owned.
 */
export type DielectricPolicy = 'refuse' | 'g4-owned-zero' | 'chord';

/**
 * WS8 wavelength query for a straight dielectric chord. `monochromatic`
 * evaluates one wavelength and returns its scalar transmission; `dual-lane`
 * evaluates the composite Gauss–Legendre nodes over the canonical spectral
 * domain and reports the lane weights used by the signed spectral D1 solve.
 */
export type SpectralChordQuery =
	| { readonly kind: 'monochromatic'; readonly wavelengthNm: number }
	| { readonly kind: 'dual-lane' };

export type DielectricSpectralInfo =
	| {
			readonly kind: 'monochromatic';
			readonly wavelengthNm: number;
			/** Scalar transmittance through the chord at this wavelength. */
			readonly transmission: number;
	  }
	| {
			readonly kind: 'dual-lane';
			readonly quadrature: 'composite-gauss-legendre-8x5';
			readonly nodeCount: number;
			readonly nodeWavelengthsNm: readonly number[];
			/** Scalar chord transmittance at each node. */
			readonly nodeTransmissions: readonly number[];
			/** Diagonal dual-lane weights b_k(λ) w_k(λ), normalized per lane. */
			readonly laneWeights: Vec3;
			/** Uniform mean transmittance over the pinned spectral domain. */
			readonly scalarTransmission: number;
	  };

/** Metadata carried by a qualified incident/segment result that crossed a solid. */
export type DielectricQueryInfo = {
	readonly policy: Exclude<DielectricPolicy, 'refuse'>;
	readonly crossings: number;
	/** Media in entry order, keyed by occurrence path and medium identity (duplicates when re-entered). */
	readonly media: readonly string[];
	/** True when the policy stopped at the first boundary without traversal. */
	readonly g4Owned: boolean;
	/** Caster revision of the blocking boundary (`g4-owned-zero` only). */
	readonly caster: string | null;
	/** Exit-face total internal reflection occurred somewhere along the chord. */
	readonly tir: boolean;
	/** WS8 wavelength-dependent chord result; present when the query requested `spectral`. */
	readonly spectral?: DielectricSpectralInfo;
};

export type Query =
	| {
			kind: 'nearest';
			ray: RayInput;
			/** WS1c: G4 forward transport skips occurrences whose dielectric solid V1 refused. */
			ignoreRefusedDielectrics?: boolean;
	  }
	| {
			kind: 'incident';
			ray: RayInput;
			extinction?: Vec3;
			dielectrics?: DielectricPolicy;
			/** WS8: evaluate the chord at one wavelength or over the dual-lane nodes. */
			spectral?: SpectralChordQuery;
	  }
	| {
			kind: 'segment';
			start: Vec3;
			end: Vec3;
			mip: 0;
			extinction?: Vec3;
			from?: RayInput['from'];
			maxTriangleTests?: number;
			/** LF shadow recipes include the back of a one-sided drawable as a blocker. */
			blockBackfaces?: boolean;
			dielectrics?: DielectricPolicy;
			/** WS8: evaluate the chord at one wavelength or over the dual-lane nodes. */
			spectral?: SpectralChordQuery;
	  };

export type QueryWork = {
	tlasNodes: number;
	occurrences: number;
	blasNodes: number;
	triangles: number;
};
export type QueryResult =
	| { status: 'uncertain'; reason: string; work: QueryWork }
	| { status: 'hit'; confidence: 'qualified'; hit: OpticalHit; work: QueryWork }
	| { status: 'clear'; confidence: 'qualified'; work: QueryWork }
	| {
			status: 'incident' | 'segment';
			confidence: 'qualified';
			termination: 'surface' | 'endpoint' | 'environment';
			hit: OpticalHit | null;
			transmission: Vec3;
			/** Present only when a dielectric policy traversed or blocked a solid. */
			dielectric?: DielectricQueryInfo;
			work: QueryWork;
	  };

export type UpdateWork = {
	occurrenceRecords: number;
	transformRecords: number;
	removedRecords: number;
	/** New captured meshes built into the scene. */
	meshInstalls: number;
	/** Trees actually constructed over a range in this install. */
	blasBuilds: number;
	/** Install attempts served by a resident tree. */
	blasReuses: number;
	geometryBytes: number;
	textureBytes: number;
	meshUploadBytes: number;
	textureUploadBytes: number;
	blasBytes: number;
	tlasNodes: number;
	tlasBytes: number;
	nodesRefit: number;
	tlasBuilds: number;
	tlasCost: number;
	milliseconds: number;
};

export type OccurrenceBoundsChange = {
	path: string;
	previous: { min: Vec3; max: Vec3 } | null;
	current: { min: Vec3; max: Vec3 } | null;
};

export type Install =
	| {
			status: 'installed';
			epoch: Epoch;
			work: UpdateWork;
			bounds: readonly OccurrenceBoundsChange[];
			/** Every solid occurrence's admission, by path. */
			solids: readonly [string, SolidAdmission][];
	  }
	| { status: 'refused' | 'superseded'; epoch: Epoch; reason: string };

export const sameEpoch = (a: Epoch | null, b: Epoch) =>
	a !== null &&
	a.project === b.project &&
	a.source === b.source &&
	a.assets === b.assets &&
	a.acceptance === b.acceptance;

export function uncertainty(
	reason: string,
	work: QueryWork = {
		tlasNodes: 0,
		occurrences: 0,
		blasNodes: 0,
		triangles: 0,
	},
): QueryResult {
	return { status: 'uncertain', reason, work };
}

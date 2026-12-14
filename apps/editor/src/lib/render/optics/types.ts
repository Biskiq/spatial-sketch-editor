import type { Vec3 } from '../atmosphere/types';
import type { ActiveTraceRange } from '../correspondence/trace-primitive';
import type { OpticalIdentity } from './identity';
import type { Coverage } from '../skylight/surface-coverage';

export type Epoch = { project: string; source: number; assets: number; acceptance: number };

export type MeshBytes = {
	/** V1's authoritative captured-content key: position, index, attributes, ranges. */
	key: string;
	position: Float32Array;
	index: Uint32Array | null;
	ranges: readonly ActiveTraceRange[];
	attributes: Readonly<Record<string, { size: number; values: Float32Array }>>;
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
	  }
	| { kind: 'unsupported'; reason: string };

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

export type Occurrence = {
	path: string;
	identity: OpticalIdentity | null;
	mesh: string;
	world: readonly number[];
	materials: readonly (string | null)[];
	/** Evaluator hints indexed by original face, scoped to this mesh revision. */
	localRoles?: readonly (string | number | null)[];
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

export type Query =
	| { kind: 'nearest'; ray: RayInput }
	| { kind: 'incident'; ray: RayInput; extinction?: Vec3 }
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

import type { LayoutVec2 } from '../coordinates';
import type { LayoutGeometrySurfaceRef } from '../../plan/surface-reference';

export type SurfaceOwner = {
	readonly kind: 'room' | 'region';
	readonly id: string;
	readonly floorId: string;
};

export type HorizontalSurfaceRef =
	| LayoutGeometrySurfaceRef
	| { readonly kind: 'room-soffit'; readonly roomId: string };

export type SurfaceEvaluation =
	| { readonly kind: 'flat'; readonly elevation: number }
	| { readonly kind: 'region-form'; readonly regionId: string; readonly face: 'top' | 'underside' };

export type SurfacePiece = {
	/** Counterclockwise in the world X/Z plane. */
	readonly ring: LayoutVec2[];
	readonly evaluation: SurfaceEvaluation;
};

export type PhysicalSurface = {
	readonly ref: HorizontalSurfaceRef;
	readonly owner: SurfaceOwner;
	readonly facing: 'up' | 'down';
	readonly pieces: readonly SurfacePiece[];
	readonly digest: string;
};

export type CarrierEdgeProvenance =
	| { readonly kind: 'carrier'; readonly edge: number }
	| { readonly kind: 'void'; readonly voidId: string; readonly edge: string };

export type CarrierEdge = {
	readonly from: LayoutVec2;
	readonly to: LayoutVec2;
	readonly bottom: number;
	readonly top: number;
	readonly provenance: CarrierEdgeProvenance;
};

export type CarrierMaterial = {
	/** The intact outline is available when no void removed material. */
	readonly outline: LayoutVec2[] | null;
	readonly pieces: LayoutVec2[][];
	readonly edges: readonly CarrierEdge[];
};

/** Derived input seam. ML10's authored `LayoutVoid` compiles into this world value. */
export type SurfaceVoid = {
	readonly id: string;
	readonly ring: LayoutVec2[];
	readonly edgeIds: readonly string[];
	readonly cuts: readonly string[];
	readonly span: readonly [number, number];
};

export type RoomCover = 'closed' | 'perforated' | 'open';

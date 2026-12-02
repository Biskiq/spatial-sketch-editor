import type { Vec3 } from '../../kernel/types';
import type { LayoutRegionForm } from '../../wall/types';
import type { LayoutVec2 } from '../coordinates';
import type { CompiledIdentity, LayoutBounds2, LayoutBounds3 } from '../types';
import type { CarrierEdgeProvenance, CarrierMaterial, HorizontalSurfaceRef } from './types';

export type CompiledRegion = CompiledIdentity & {
	regionId: string;
	/**
	 * The compiled Floor — the Level — this Region's authored `elevation` is
	 * relative to. Additive in ML0 (C2); the compiled band is already world.
	 */
	floorId: string;
	role: 'floor' | 'overhead';
	footprint: LayoutVec2[];
	/** Authored form; absent means flat (a hand-built record). */
	form?: LayoutRegionForm;
	/** Datum-face world Y (floor top or overhead eave); absent derives it. */
	datumY?: number;
	thickness?: number;
	/** Conservative band: lowest underside to highest top over the footprint. */
	bottomY: number;
	topY: number;
	faces: {
		surface: 'top' | 'underside' | 'edge';
		polygon: Vec3[];
		normal: Vec3;
		ref?: HorizontalSurfaceRef;
		provenance?: CarrierEdgeProvenance;
	}[];
	/** Canonical material rings and exposed edge bands. */
	material?: CarrierMaterial;
	/** Exposed faces need their contacting neighbours to close a 3D section cap. */
	hasCarrierContact?: boolean;
	/** Includes partitions and contact, which can change independently of authored inputs. */
	surfaceKey?: string;
	bounds2: LayoutBounds2;
	bounds3: LayoutBounds3;
};

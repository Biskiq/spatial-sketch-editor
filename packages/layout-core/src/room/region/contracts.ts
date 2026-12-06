import type { LayoutVec2 } from '../../geometry/coordinates';
import type { LayoutGeometryIssue } from '../../geometry/types';
import type { LayoutDocumentIssue } from '../../plan/issue';
import type { LayoutSurfaceLineage } from '../../plan/surface-reference';
import type { LayoutDocumentWallFirst, LayoutRegion } from '../../wall/types';

export type RegionPlannerOperation =
	| 'region-create'
	| 'region-move'
	| 'region-rotate'
	| 'region-footprint'
	| 'region-elevation'
	| 'region-thickness'
	| 'region-intended-gap'
	| 'region-rename'
	| 'region-remove'
	| 'region-duplicate'
	| 'region-terrace'
	| 'region-make-space'
	| 'region-fit-space'
	| 'region-fit-edge'
	| 'region-fit-walls'
	| 'region-fit-roof'
	| 'region-form';

export type RegionPlannerRejectionCode =
	| 'unknown_region'
	| 'unknown_wall'
	| 'unknown_room'
	| 'invalid_capture'
	| 'invalid_value'
	| 'no_op'
	| 'curved_wall_unsupported'
	| 'no_horizontal_gap'
	| 'no_wall_contact'
	| 'edge_not_parallel'
	| 'no_gap_to_mark'
	| 'region_role_not_overhead'
	| 'no_covered_walls'
	| 'no_eligible_walls'
	| 'invalid_room_outline'
	| 'invalid_candidate_document'
	| 'opening_set_invalid'
	| 'candidate_does_not_compile'
	| 'captured_id_in_use'
	| (string & {});

export type RegionPlannerRejection = {
	code: RegionPlannerRejectionCode;
	message: string;
	targetIds?: readonly string[];
	issues?: readonly (LayoutDocumentIssue | LayoutGeometryIssue)[];
};

export type RegionPlan =
	| {
			kind: 'success';
			document: LayoutDocumentWallFirst;
			operation: RegionPlannerOperation;
			/** The region this planner addressed (the new id for create/duplicate). */
			regionId: string;
			createdRegionId?: string;
			changedWallIds?: readonly string[];
			/** Chosen Walls a fit used as its subject. */
			fittedWallIds?: readonly string[];
			/** Chosen Walls a fit left alone because they are only partly covered. */
			skippedWallIds?: readonly string[];
			/** SP3: the floor-backed Space born with the operation (Terrace, Make a space, Duplicate). */
			createdRoomId?: string;
			/** SP3: the floor-backed Space retired with its floor (§8.1). */
			retiredRoomIds?: readonly string[];
			/** SP3: Finish correspondence (§10), applied through the Layout + Scene compound path. */
			surfaceLineage?: LayoutSurfaceLineage;
	  }
	| { kind: 'rejected'; rejection: RegionPlannerRejection };

export type RegionCreateIntent = {
	readonly role: LayoutRegion['role'];
	readonly footprint: readonly LayoutVec2[];
	readonly elevation: number;
	readonly thickness: number;
	readonly name?: string;
	/**
	 * The form a Region is born with. Omitted means flat; a sloped form uses the
	 * same deterministic defaults as `planSetRegionForm` and is one creation
	 * operation, not a birth followed by a second history entry.
	 */
	readonly form?: RegionFormInput;
};

/**
 * One requested Region form (§7.2). Omitted values take the deterministic
 * defaults when the kind changes, and keep the current values otherwise.
 */
export type RegionFormInput =
	| { readonly kind: 'flat' }
	| { readonly kind: 'shed'; readonly rise?: number; readonly azimuth?: number }
	| {
			readonly kind: 'gable';
			readonly rise?: number;
			readonly azimuth?: number;
			readonly ridgeOffset?: number;
	  };

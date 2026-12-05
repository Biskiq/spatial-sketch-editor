import type { LayoutVec2 } from '../../geometry/coordinates';
import type { LayoutDocumentIssue } from '../../plan/issue';
import type { LayoutGeometryIssue } from '../../geometry/types';
import type { LayoutDocumentWallFirst } from '../../wall/types';

/** The one operation name a void planner reports. */
export type VoidPlannerOperation =
	| 'void-create'
	| 'void-move'
	| 'void-contour'
	| 'void-rotate'
	| 'void-span'
	| 'void-cuts'
	| 'void-rename'
	| 'void-remove';

export type VoidPlannerRejectionCode =
	| 'unknown_void'
	| 'unknown_region'
	| 'unknown_level'
	| 'invalid_capture'
	| 'invalid_value'
	| 'no_op'
	| 'captured_id_in_use'
	| 'invalid_candidate_document'
	| 'void_target_sloped'
	| 'void_consumes_region'
	| (string & {});

export type VoidPlannerRejection = {
	code: VoidPlannerRejectionCode;
	message: string;
	targetIds?: readonly string[];
	issues?: readonly (LayoutDocumentIssue | LayoutGeometryIssue)[];
};

export type VoidPlan =
	| {
			kind: 'success';
			document: LayoutDocumentWallFirst;
			operation: VoidPlannerOperation;
			/** The void this planner addressed (the new id for create). */
			voidId: string;
			createdVoidId?: string;
	  }
	| { kind: 'rejected'; rejection: VoidPlannerRejection };

/** The authored rectangle, before canonical rotation is derived. */
export type VoidContourInput = {
	readonly center: LayoutVec2;
	readonly width: number;
	readonly depth: number;
	readonly rotation?: number;
};

export type VoidCreateIntent = {
	readonly levelId: string;
	readonly contour: VoidContourInput;
	/** Explicit carrier targets. Never inferred. */
	readonly cuts: readonly string[];
	/** Floor-local absent-material band. */
	readonly span: { readonly bottom: number; readonly top: number };
	readonly name?: string;
};

/** One carrier column the `Cut opening` tool offers as a preview. */
export type VoidColumnTarget = {
	readonly regionId: string;
	readonly levelId: string;
	readonly name: string;
	/** World top and bottom of the target's material band. */
	readonly top: number;
	readonly bottom: number;
};

export type VoidColumn = {
	readonly levelId: string;
	/** The Level of the host carrier; the opening is authored here. */
	readonly hostLevelId: string;
	/** World elevation of the host Level's datum, from compiled Floors. */
	readonly hostElevationMeters: number;
	/** The flat carrier the pointer picked, or the highest meeting one. */
	readonly hostRegionId: string;
	/** Flat carriers the opening cuts, the picked host first in top order. */
	readonly targets: readonly VoidColumnTarget[];
	/** The surfaces that end the column; they are not cut. */
	readonly obstructions: readonly VoidColumnObstruction[];
	/** Floor-local span: just above the highest target, down through the nearest lid or onto the nearest floor. */
	readonly span: { readonly bottom: number; readonly top: number };
};

/**
 * One physical surface that stops a target column without being a cut target.
 *
 * An authored floor-role Region is a storey slab. A Room floor or lid is a
 * generated membrane from the compiled surface stage: the opening may reach
 * it, but it must never become a carrier cut by inference.
 */
export type VoidColumnObstruction = {
	readonly kind: 'region' | 'room-floor' | 'room-lid';
	/** Region id for `region`, Room id for a generated Room membrane. */
	readonly id: string;
	readonly levelId: string;
	readonly name: string;
	/** World top and bottom of the obstruction surface. */
	readonly top: number;
	readonly bottom: number;
};

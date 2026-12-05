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
	/** The flat carrier the pointer picked, or the highest meeting one. */
	readonly hostRegionId: string;
	/** Flat carriers the opening cuts, the picked host first in top order. */
	readonly targets: readonly VoidColumnTarget[];
	/** The storey floor surface that ends the column; it is not cut. */
	readonly obstructions: readonly VoidColumnTarget[];
	/** Floor-local span from just above the highest target to just below the lowest obstruction. */
	readonly span: { readonly bottom: number; readonly top: number };
};

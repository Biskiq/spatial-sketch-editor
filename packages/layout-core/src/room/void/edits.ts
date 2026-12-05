import type { LayoutVec2 } from '../../geometry/coordinates';
import { normalizeVoidRotation } from '../../geometry/voids';
import {
	LayoutIdCollisionError,
	allocateCapturedId,
	isLayoutIdCapture,
	type LayoutIdCapture,
} from '../../plan/id-capture';
import { layoutIds } from '../region/shared';
import type { LayoutDocumentWallFirst, LayoutVoid } from '../../wall/types';
import type { VoidContourInput, VoidCreateIntent, VoidPlan } from './contracts';
import {
	canonicalContour,
	contourIssue,
	cutsIssue,
	finalizeVoidCandidate,
	findVoid,
	finitePoint,
	spanIssue,
	voidReject,
	withVoid,
} from './shared';

/**
 * Create one opening. Identity is captured before evaluation, so Redo derives
 * the same id and a fresh edit cannot recycle a retired one.
 *
 * `cuts` is the author's explicit target list; discovery proposes it, planning
 * never adds a target on its own.
 */
export function planCreateVoid(input: {
	baseline: LayoutDocumentWallFirst;
	capture: LayoutIdCapture;
	intent: VoidCreateIntent;
}): VoidPlan {
	const { baseline, capture, intent } = input;
	if (!isLayoutIdCapture(capture))
		return voidReject('invalid_capture', 'The opening is missing its identity capture');
	if (!baseline.levels.some((level) => level.id === intent.levelId)) {
		return voidReject('unknown_level', `Unknown level '${intent.levelId}'`, [intent.levelId]);
	}
	const contourMessage = contourIssue(intent.contour);
	if (contourMessage !== null) return voidReject('invalid_value', contourMessage);
	const spanMessage = spanIssue(intent.span);
	if (spanMessage !== null) return voidReject('invalid_value', spanMessage);
	if (intent.cuts.length === 0) {
		return voidReject('invalid_value', 'An opening needs at least one explicit target');
	}
	const cutsMessage = cutsIssue(baseline, intent.cuts);
	if (cutsMessage !== null)
		return voidReject(cutsMessage.code, cutsMessage.message, undefined, cutsMessage.issues);
	if (
		intent.name !== undefined &&
		(typeof intent.name !== 'string' || intent.name.trim().length === 0)
	) {
		return voidReject('invalid_value', 'Opening name cannot be empty');
	}
	try {
		const id = allocateCapturedId(layoutIds(baseline), 'void', capture);
		const voidRecord: LayoutVoid = {
			id,
			levelId: intent.levelId,
			...(intent.name === undefined ? {} : { name: intent.name.trim() }),
			contour: canonicalContour(intent.contour),
			cuts: [...intent.cuts].sort(),
			span: { bottom: intent.span.bottom, top: intent.span.top },
		};
		return finalizeVoidCandidate(
			{ ...baseline, voids: [...baseline.voids, voidRecord] },
			'void-create',
			id,
			{ createdVoidId: id },
		);
	} catch (error) {
		if (error instanceof LayoutIdCollisionError)
			return voidReject('captured_id_in_use', error.message, [error.id]);
		throw error;
	}
}

/** Replace a contour after validating it as a whole; `changed` is the caller's test. */
function withContour(
	document: LayoutDocumentWallFirst,
	voidRecord: LayoutVoid,
	contour: VoidContourInput,
	operation: LayoutVoidOperationName,
): VoidPlan {
	if (!finitePoint(contour.center))
		return voidReject('invalid_value', 'Void centre must be finite', [voidRecord.id]);
	const contourMessage = contourIssue(contour);
	if (contourMessage !== null) return voidReject('invalid_value', contourMessage, [voidRecord.id]);
	return finalizeVoidCandidate(
		withVoid(document, voidRecord.id, { ...voidRecord, contour: canonicalContour(contour) }),
		operation,
		voidRecord.id,
	);
}

type LayoutVoidOperationName = 'void-move' | 'void-contour' | 'void-rotate';

/** Translate the contour in world X/Z; its span and targets do not move. */
export function planMoveVoid(
	document: LayoutDocumentWallFirst,
	voidId: string,
	delta: LayoutVec2,
): VoidPlan {
	const voidRecord = findVoid(document, voidId);
	if (voidRecord === undefined)
		return voidReject('unknown_void', `Unknown opening '${voidId}'`, [voidId]);
	if (!finitePoint(delta))
		return voidReject('invalid_value', 'Opening move delta must be finite', [voidId]);
	if (delta[0] === 0 && delta[1] === 0)
		return voidReject('no_op', `Opening '${voidId}' already has that position`, [voidId]);
	const [x, z] = voidRecord.contour.center;
	return withContour(
		document,
		voidRecord,
		{ ...voidRecord.contour, center: [x + delta[0], z + delta[1]] },
		'void-move',
	);
}

/** Resize the rectangle about its own centre. */
export function planSetVoidSize(
	document: LayoutDocumentWallFirst,
	voidId: string,
	size: { readonly width: number; readonly depth: number },
): VoidPlan {
	const voidRecord = findVoid(document, voidId);
	if (voidRecord === undefined)
		return voidReject('unknown_void', `Unknown opening '${voidId}'`, [voidId]);
	if (voidRecord.contour.width === size.width && voidRecord.contour.depth === size.depth)
		return voidReject('no_op', `Opening '${voidId}' already has that size`, [voidId]);
	return withContour(document, voidRecord, { ...voidRecord.contour, ...size }, 'void-contour');
}

/** Turn the rectangle about its own centre; edge ids rotate with it. */
export function planRotateVoid(
	document: LayoutDocumentWallFirst,
	voidId: string,
	rotation: number,
): VoidPlan {
	const voidRecord = findVoid(document, voidId);
	if (voidRecord === undefined)
		return voidReject('unknown_void', `Unknown opening '${voidId}'`, [voidId]);
	if (!Number.isFinite(rotation))
		return voidReject('invalid_value', 'Opening rotation must be finite', [voidId]);
	const canonical = normalizeVoidRotation(rotation);
	if (canonical === voidRecord.contour.rotation)
		return voidReject('no_op', `Opening '${voidId}' already has that rotation`, [voidId]);
	return withContour(
		document,
		voidRecord,
		{ ...voidRecord.contour, rotation: canonical },
		'void-rotate',
	);
}

/** Set the floor-local absent-material band. */
export function planSetVoidSpan(
	document: LayoutDocumentWallFirst,
	voidId: string,
	span: { readonly bottom: number; readonly top: number },
): VoidPlan {
	const voidRecord = findVoid(document, voidId);
	if (voidRecord === undefined)
		return voidReject('unknown_void', `Unknown opening '${voidId}'`, [voidId]);
	const message = spanIssue(span);
	if (message !== null) return voidReject('invalid_value', message, [voidId]);
	if (voidRecord.span.bottom === span.bottom && voidRecord.span.top === span.top)
		return voidReject('no_op', `Opening '${voidId}' already has that span`, [voidId]);
	return finalizeVoidCandidate(
		withVoid(document, voidId, {
			...voidRecord,
			span: { bottom: span.bottom, top: span.top },
		}),
		'void-span',
		voidId,
	);
}

/** Replace the explicit target list. A target that stops meeting the contour stays listed. */
export function planSetVoidCuts(
	document: LayoutDocumentWallFirst,
	voidId: string,
	cuts: readonly string[],
): VoidPlan {
	const voidRecord = findVoid(document, voidId);
	if (voidRecord === undefined)
		return voidReject('unknown_void', `Unknown opening '${voidId}'`, [voidId]);
	const canonical = [...cuts].sort();
	if (canonical.length === 0)
		return voidReject('invalid_value', 'An opening needs at least one explicit target', [voidId]);
	if (
		canonical.length === voidRecord.cuts.length &&
		canonical.every((id, index) => id === voidRecord.cuts[index])
	)
		return voidReject('no_op', `Opening '${voidId}' already has those targets`, [voidId]);
	const message = cutsIssue(document, canonical);
	if (message !== null) return voidReject(message.code, message.message, [voidId], message.issues);
	return finalizeVoidCandidate(
		withVoid(document, voidId, { ...voidRecord, cuts: canonical }),
		'void-cuts',
		voidId,
	);
}

/** Set, change or clear an opening's optional name. `null` clears it. */
export function planRenameVoid(
	document: LayoutDocumentWallFirst,
	voidId: string,
	patch: { readonly name?: string | null },
): VoidPlan {
	const voidRecord = findVoid(document, voidId);
	if (voidRecord === undefined)
		return voidReject('unknown_void', `Unknown opening '${voidId}'`, [voidId]);
	if (!('name' in patch))
		return voidReject('no_op', `Opening '${voidId}' has no name change`, [voidId]);
	const value = patch.name;
	if (value === null) {
		if (voidRecord.name === undefined)
			return voidReject('no_op', `Opening '${voidId}' is already unnamed`, [voidId]);
		const next = { ...voidRecord };
		delete next.name;
		return finalizeVoidCandidate(withVoid(document, voidId, next), 'void-rename', voidId);
	}
	if (typeof value !== 'string' || value.trim().length === 0)
		return voidReject('invalid_value', 'Opening name cannot be empty', [voidId]);
	const trimmed = value.trim();
	if (voidRecord.name === trimmed)
		return voidReject('no_op', `Opening '${voidId}' already has that name`, [voidId]);
	return finalizeVoidCandidate(
		withVoid(document, voidId, { ...voidRecord, name: trimmed }),
		'void-rename',
		voidId,
	);
}

/** Remove one opening. Every carrier it cut returns to its exact uncut material. */
export function planRemoveVoid(document: LayoutDocumentWallFirst, voidId: string): VoidPlan {
	if (!document.voids.some((voidRecord) => voidRecord.id === voidId)) {
		return voidReject('unknown_void', `Unknown opening '${voidId}'`, [voidId]);
	}
	return finalizeVoidCandidate(
		{ ...document, voids: document.voids.filter((voidRecord) => voidRecord.id !== voidId) },
		'void-remove',
		voidId,
	);
}

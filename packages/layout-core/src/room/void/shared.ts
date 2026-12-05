import { MAX_LAYOUT_DIMENSION_METERS } from '../../geometry/limits';
import { normalizeVoidRotation } from '../../geometry/voids';
import type { LayoutVec2 } from '../../geometry/coordinates';
import type { LayoutDocumentIssue } from '../../plan/issue';
import { validateWallFirstLayoutDocument } from '../../wall/codec';
import type { LayoutDocumentWallFirst, LayoutRegion, LayoutVoid } from '../../wall/types';
import type {
	VoidContourInput,
	VoidPlan,
	VoidPlannerOperation,
	VoidPlannerRejectionCode,
} from './contracts';

export function voidReject(
	code: VoidPlannerRejectionCode,
	message: string,
	targetIds?: readonly string[],
	issues?: readonly LayoutDocumentIssue[],
): VoidPlan {
	return {
		kind: 'rejected',
		rejection: {
			code,
			message,
			...(targetIds ? { targetIds } : {}),
			...(issues ? { issues } : {}),
		},
	};
}

export function findVoid(
	document: LayoutDocumentWallFirst,
	voidId: string,
): LayoutVoid | undefined {
	return document.voids.find((voidRecord) => voidRecord.id === voidId);
}

export function finitePoint(point: LayoutVec2): boolean {
	return Number.isFinite(point[0]) && Number.isFinite(point[1]);
}

/** Canonical rectangle input, or the refusal message. */
export function contourIssue(contour: VoidContourInput): string | null {
	if (!finitePoint(contour.center)) return 'Void centre must be finite';
	if (
		!Number.isFinite(contour.width) ||
		!Number.isFinite(contour.depth) ||
		!(contour.width > 0) ||
		!(contour.depth > 0)
	)
		return 'Void width and depth must be greater than zero';
	if (contour.width > MAX_LAYOUT_DIMENSION_METERS || contour.depth > MAX_LAYOUT_DIMENSION_METERS)
		return 'Void width and depth are limited to 1000 m';
	if (contour.rotation !== undefined && !Number.isFinite(contour.rotation))
		return 'Void rotation must be finite';
	return null;
}

export function canonicalContour(contour: VoidContourInput): LayoutVoid['contour'] {
	return {
		kind: 'rectangle',
		center: [contour.center[0], contour.center[1]],
		width: contour.width,
		depth: contour.depth,
		rotation: normalizeVoidRotation(contour.rotation ?? 0),
	};
}

export function spanIssue(span: { readonly bottom: number; readonly top: number }): string | null {
	if (!Number.isFinite(span.bottom) || !Number.isFinite(span.top))
		return 'Void span must be finite';
	if (!(span.bottom < span.top)) return 'A void span must have bottom < top';
	if (
		Math.abs(span.bottom) > MAX_LAYOUT_DIMENSION_METERS ||
		Math.abs(span.top) > MAX_LAYOUT_DIMENSION_METERS
	)
		return 'Void span is limited to ±1000 m from its Level';
	return null;
}

/**
 * Explicit targets only: every id must name a Region, and a sloped Region is a
 * first-delivery refusal. Ordinal order and uniqueness are canonical (§6.14).
 */
export function cutsIssue(
	document: LayoutDocumentWallFirst,
	cuts: readonly string[],
): { code: VoidPlannerRejectionCode; message: string; issues?: LayoutDocumentIssue[] } | null {
	const issues: LayoutDocumentIssue[] = [];
	const canonical = [...cuts].sort();
	if (canonical.some((id, index) => index > 0 && id === canonical[index - 1])) {
		return { code: 'invalid_value', message: 'Void targets must be unique' };
	}
	for (const [index, regionId] of canonical.entries()) {
		const region = document.regions.find((candidate) => candidate.id === regionId);
		if (region === undefined) {
			issues.push({
				path: `$.voids.cuts[${index}]`,
				code: 'unknown_region',
				message: `Unknown regionId '${regionId}'`,
			});
			continue;
		}
		if (region.form.kind !== 'flat') {
			issues.push({
				path: `$.voids.cuts[${index}]`,
				code: 'void_target_sloped',
				message: 'Skylights through sloped roofs come later',
			});
		}
	}
	if (issues.length === 0) return null;
	const first = issues[0]!;
	return { code: first.code, message: first.message, issues };
}

/** Run the one document gate and return its canonical document. */
export function finalizeVoidCandidate(
	candidate: LayoutDocumentWallFirst,
	operation: VoidPlannerOperation,
	voidId: string,
	extra: Pick<Extract<VoidPlan, { kind: 'success' }>, 'createdVoidId'> = {},
): VoidPlan {
	const structural = validateWallFirstLayoutDocument(candidate);
	if (!structural.success) {
		const first = structural.issues[0]!;
		return voidReject(first.code, first.message, [voidId], structural.issues);
	}
	return { kind: 'success', document: structural.document, operation, voidId, ...extra };
}

/** Replace one void record by identity, preserving array order. */
export function withVoid(
	document: LayoutDocumentWallFirst,
	voidId: string,
	next: LayoutVoid,
): LayoutDocumentWallFirst {
	return {
		...document,
		voids: document.voids.map((voidRecord) => (voidRecord.id === voidId ? next : voidRecord)),
	};
}

/** A canonical region name for preview copy. */
export function regionLabel(region: LayoutRegion): string {
	return region.name ?? region.id;
}

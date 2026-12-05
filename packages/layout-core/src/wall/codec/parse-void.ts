import type { LayoutVoid } from '../types';
import type { LayoutDocumentIssue } from '../../plan/issue';
import { MAX_LAYOUT_DIMENSION_METERS } from '../../geometry/limits';
import { normalizeVoidRotation } from '../../geometry/voids';
import { VOID_CONTOUR_KEYS, VOID_KEYS, VOID_SPAN_KEYS, type ParsedValue } from './schema';
import {
	addIssue,
	assertAllowedKeys,
	parseArray,
	readEnum,
	readId,
	readNumber,
	readPositiveNumber,
	readRecord,
	readVec2,
} from './readers';
import { parseOptionalName } from './parse-structure';

/**
 * One authored void (format 14).
 *
 * The rectangle is the only admitted contour; `width` and `depth` are strictly
 * positive, `rotation` is canonical `(-pi, pi]`, `cuts` are unique ids in
 * ordinal order (canonical bytes never depend on authoring order) and `span`
 * is a non-empty floor-local band. Every `cuts` id is resolved by the document
 * gate, because an explicit target may live on another Level.
 */
export function parseVoid(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutVoid> {
	const record = readRecord(input, path, issues);
	if (!record) return undefined;
	assertAllowedKeys(record, VOID_KEYS, path, issues);

	const id = readId(record.id, `${path}.id`, issues);
	const levelId = readId(record.levelId, `${path}.levelId`, issues);
	const name = parseOptionalName(record.name, `${path}.name`, issues);
	const contourRecord = readRecord(record.contour, `${path}.contour`, issues);
	const cuts = parseArray(record.cuts, `${path}.cuts`, issues, readId);
	const spanRecord = readRecord(record.span, `${path}.span`, issues);
	if (!contourRecord || !cuts || !spanRecord) return undefined;
	assertAllowedKeys(contourRecord, VOID_CONTOUR_KEYS, `${path}.contour`, issues);
	assertAllowedKeys(spanRecord, VOID_SPAN_KEYS, `${path}.span`, issues);
	readEnum(contourRecord.kind, `${path}.contour.kind`, ['rectangle'], issues);
	const center = readVec2(contourRecord.center, `${path}.contour.center`, issues);
	const width = readPositiveNumber(contourRecord.width, `${path}.contour.width`, issues);
	const depth = readPositiveNumber(contourRecord.depth, `${path}.contour.depth`, issues);
	const rotation = readNumber(contourRecord.rotation, `${path}.contour.rotation`, issues);
	const bottom = readNumber(spanRecord.bottom, `${path}.span.bottom`, issues);
	const top = readNumber(spanRecord.top, `${path}.span.top`, issues);
	if (
		!id ||
		!levelId ||
		!center ||
		width === undefined ||
		depth === undefined ||
		rotation === undefined ||
		bottom === undefined ||
		top === undefined ||
		(record.name !== undefined && name === undefined)
	)
		return undefined;
	if (width > MAX_LAYOUT_DIMENSION_METERS || depth > MAX_LAYOUT_DIMENSION_METERS) {
		addIssue(
			issues,
			`${path}.contour`,
			'dimension_out_of_range',
			'Void width and depth are limited to 1000 m',
		);
	}
	if (normalizeVoidRotation(rotation) !== rotation) {
		addIssue(
			issues,
			`${path}.contour.rotation`,
			'invalid_value',
			'Void rotation must be canonical radians in (-pi, pi]',
		);
	}
	if (bottom >= top) {
		addIssue(issues, `${path}.span`, 'invalid_value', 'A void span must have bottom < top');
	}
	if (
		Math.abs(bottom) > MAX_LAYOUT_DIMENSION_METERS ||
		Math.abs(top) > MAX_LAYOUT_DIMENSION_METERS
	) {
		addIssue(
			issues,
			`${path}.span`,
			'dimension_out_of_range',
			'Void span is limited to ±1000 m from its Level',
		);
	}
	if (cuts.some((regionId, index) => index > 0 && regionId <= cuts[index - 1]!)) {
		addIssue(
			issues,
			`${path}.cuts`,
			'invalid_value',
			'Void cut ids must be in ordinal order and unique',
		);
	}
	if (cuts.length === 0) {
		addIssue(
			issues,
			`${path}.cuts`,
			'invalid_value',
			'An opening needs at least one explicit target',
		);
	}
	return {
		id,
		levelId,
		...(name === undefined ? {} : { name }),
		contour: { kind: 'rectangle', center, width, depth, rotation },
		cuts,
		span: { bottom, top },
	};
}

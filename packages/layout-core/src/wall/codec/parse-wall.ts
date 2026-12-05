import type {
	LayoutWall,
	LayoutWallCenterline,
	LayoutWallCubicSpan,
	LayoutWallCurveKnot,
	LayoutWallTop,
} from '../types';
import { CLOSED_WALL_CIRCLE_KNOT_COUNT, CLOSED_WALL_CIRCLE_SPAN_COUNT } from '../types';
import type { LayoutDocumentIssue } from '../../plan/issue';
import { MAX_LAYOUT_DIMENSION_METERS } from '../../geometry/limits';
import { wallTopSourceIssues } from '../wall-top';
import {
	addIssue,
	assertAllowedKeys,
	isRecord,
	parseArray,
	parseOptionalName,
	readEnum,
	readId,
	readNonNegativeNumber,
	readNumber,
	readPositiveNumber,
	readRecord,
	readString,
	readVec2,
	validateUniqueIds,
} from './readers';
import type { ParsedValue } from './schema';
import {
	WALL_CURVE_KNOT_KEYS,
	WALL_CURVE_SPAN_KEYS,
	WALL_KEYS,
	WALL_TOP_KEYS,
	WALL_TOP_LEVEL_KEYS,
} from './schema';

export function parseWall(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutWall> {
	const record = readRecord(input, path, issues);
	if (!record) return undefined;
	assertAllowedKeys(record, WALL_KEYS, path, issues);

	const id = readId(record.id, `${path}.id`, issues);
	const levelId = readId(record.levelId, `${path}.levelId`, issues);
	// Format 16: absent means zero. A present value must be a finite number
	// inside the shared authored-dimension envelope.
	const hasBaseOffset = record.baseOffset !== undefined;
	let baseOffset = hasBaseOffset
		? readNumber(record.baseOffset, `${path}.baseOffset`, issues)
		: undefined;
	if (baseOffset !== undefined && Math.abs(baseOffset) > MAX_LAYOUT_DIMENSION_METERS) {
		addIssue(
			issues,
			`${path}.baseOffset`,
			'invalid_value',
			`Wall baseOffset must be within ±${MAX_LAYOUT_DIMENSION_METERS} m`,
		);
		baseOffset = undefined;
	}
	const startJunctionId = readId(record.startJunctionId, `${path}.startJunctionId`, issues);
	const endJunctionId = readId(record.endJunctionId, `${path}.endJunctionId`, issues);
	const thickness = readPositiveNumber(record.thickness, `${path}.thickness`, issues);
	const height = readPositiveNumber(record.height, `${path}.height`, issues);
	const top = parseWallTop(record.top, `${path}.top`, issues);
	// The centerline is required on every Wall (fresh-authority
	// policy: no migration, no missing-field tolerance).
	const centerline = parseWallCenterline(record.centerline, `${path}.centerline`, issues);
	// An authored name is optional; present-but-blank is invalid, which
	// makes absence the only representation of "unnamed".
	const name = parseOptionalName(record.name, `${path}.name`, issues);
	if (
		!id ||
		!levelId ||
		(hasBaseOffset && baseOffset === undefined) ||
		!startJunctionId ||
		!endJunctionId ||
		thickness === undefined ||
		height === undefined ||
		!top ||
		!centerline ||
		(record.name !== undefined && name === undefined)
	) {
		return undefined;
	}
	for (const issue of wallTopSourceIssues({
		id,
		height,
		top,
		startJunctionId,
		endJunctionId,
	})) {
		addIssue(issues, `${path}.top`, issue.code, issue.message);
	}
	// A self-connected Wall is the canonical closed representation, not an
	// accident. It is legal only as the approved 16-span cubic chain: a straight
	// self-loop has no interior, and any other span count would be a second closed
	// Wall vocabulary the product cannot author or reason about.
	if (startJunctionId !== undefined && startJunctionId === endJunctionId) {
		if (centerline.kind !== 'cubic-chain') {
			addIssue(
				issues,
				`${path}.centerline`,
				'invalid_value',
				'A closed Wall must use a 16-span cubic-chain centerline',
			);
		} else if (
			centerline.knots.length !== CLOSED_WALL_CIRCLE_KNOT_COUNT ||
			centerline.spans.length !== CLOSED_WALL_CIRCLE_SPAN_COUNT
		) {
			addIssue(
				issues,
				`${path}.centerline`,
				'invalid_value',
				`A closed Wall must carry exactly ${CLOSED_WALL_CIRCLE_SPAN_COUNT} cubic spans (${CLOSED_WALL_CIRCLE_KNOT_COUNT} bend points)`,
			);
		}
	}
	return {
		id,
		levelId,
		...(baseOffset !== undefined ? { baseOffset } : {}),
		startJunctionId,
		endJunctionId,
		thickness,
		height,
		top,
		centerline,
		...(name !== undefined ? { name } : {}),
	};
}

/**
 * Parse the required Wall top union. `level` carries `kind` only; `slope` and
 * `gable` state their rises. A key that does not belong to the stated shape is
 * `unknown_key`, so there is no second spelling of a level top.
 */
function parseWallTop(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutWallTop> {
	const record = readRecord(input, path, issues);
	if (!record) return undefined;
	const kind = readEnum(record.kind, `${path}.kind`, ['level', 'slope', 'gable'], issues);
	if (kind === 'level') {
		assertAllowedKeys(record, WALL_TOP_LEVEL_KEYS, path, issues);
		return { kind: 'level' };
	}
	if (kind === undefined) return undefined;
	assertAllowedKeys(record, WALL_TOP_KEYS, path, issues);
	const startRise = readNonNegativeNumber(record.startRise, `${path}.startRise`, issues);
	const endRise = readNonNegativeNumber(record.endRise, `${path}.endRise`, issues);
	if (startRise === undefined || endRise === undefined) return undefined;
	if (kind === 'slope') {
		if (record.apexRise !== undefined)
			addIssue(issues, `${path}.apexRise`, 'unknown_key', "A slope has no 'apexRise'");
		if (record.apexOffset !== undefined)
			addIssue(issues, `${path}.apexOffset`, 'unknown_key', "A slope has no 'apexOffset'");
		return { kind: 'slope', startRise, endRise };
	}
	const apexRise = readNonNegativeNumber(record.apexRise, `${path}.apexRise`, issues);
	const apexOffset = readNumber(record.apexOffset, `${path}.apexOffset`, issues);
	if (apexRise === undefined || apexOffset === undefined) return undefined;
	return { kind: 'gable', startRise, endRise, apexRise, apexOffset };
}

/**
 * Parse the canonical Wall centerline union. `line` carries no
 * payload; `cubic-chain` requires ordered bend points with stable unique IDs
 * and one control pair per cubic span (`spans.length === knots.length + 1`).
 * An empty knot list is legal and means one cubic between the endpoint
 * Junctions.
 *
 * `auto-bezier` is deliberately no longer accepted here: it is the superseded
 * anchor-only representation, and the fresh-authority policy decodes only the
 * current shape.
 */
function parseWallCenterline(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutWallCenterline> {
	if (!isRecord(input)) {
		addIssue(issues, path, 'invalid_type', 'Expected a centerline object');
		return undefined;
	}
	const kind = readString(input.kind, `${path}.kind`, issues);
	if (kind === 'line') {
		assertAllowedKeys(input, ['kind'], path, issues);
		return { kind: 'line' };
	}
	if (kind === 'cubic-chain') {
		assertAllowedKeys(input, ['kind', 'knots', 'spans'], path, issues);
		const knots = parseArray(input.knots, `${path}.knots`, issues, parseWallCurveKnot);
		if (!knots) return undefined;
		validateUniqueIds(knots, `${path}.knots`, issues, (knot) => knot.id);
		const spans = parseArray(input.spans, `${path}.spans`, issues, parseWallCubicSpan);
		if (!spans) return undefined;
		// One span per cubic: `points.length - 1` with
		// `points = [start,...knots, end]`.
		if (spans.length !== knots.length + 1) {
			addIssue(
				issues,
				`${path}.spans`,
				'invalid_value',
				`A cubic-chain centerline needs exactly one span per cubic: expected ${knots.length + 1} for ${knots.length} knot(s), got ${spans.length}`,
			);
			return undefined;
		}
		return { kind: 'cubic-chain', knots, spans };
	}
	if (kind !== undefined) {
		addIssue(
			issues,
			`${path}.kind`,
			'unsupported_value',
			`Unsupported wall centerline kind '${kind}'`,
		);
	}
	return undefined;
}

/** One `cubic-chain` bend point: stable unique ID + finite X/Z point. */
function parseWallCurveKnot(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutWallCurveKnot> {
	const record = readRecord(input, path, issues);
	if (!record) return undefined;
	assertAllowedKeys(record, WALL_CURVE_KNOT_KEYS, path, issues);
	const id = readId(record.id, `${path}.id`, issues);
	const point = readVec2(record.point, `${path}.point`, issues);
	if (!id || !point) return undefined;
	return { id, point };
}

/**
 * One `cubic-chain` span: two finite control points and no identity. The
 * allowed-key set is what keeps spans unaddressable — a span has no ID field
 * to round-trip and no ordering field to disagree with its position.
 */
function parseWallCubicSpan(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutWallCubicSpan> {
	const record = readRecord(input, path, issues);
	if (!record) return undefined;
	assertAllowedKeys(record, WALL_CURVE_SPAN_KEYS, path, issues);
	const handleOut = readVec2(record.handleOut, `${path}.handleOut`, issues);
	const handleIn = readVec2(record.handleIn, `${path}.handleIn`, issues);
	if (!handleOut || !handleIn) return undefined;
	return { handleOut, handleIn };
}

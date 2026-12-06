import type {
	LayoutFormatVersion,
	LayoutIdentityFamily,
	LayoutIdentityLedger,
	LayoutJunction,
	LayoutLevel,
	LayoutRegion,
	LayoutRoomRound,
	LayoutSpaceVirtualEdge,
	LayoutWallFirstRoom,
} from '../types';
import { KNOWN_LAYOUT_FORMAT_VERSIONS, LAYOUT_IDENTITY_FAMILIES } from '../types';
import { LAYOUT_REFERENCE_PREFIX, parseLayoutReference } from '../../plan/identity';
import type { LayoutDocumentIssue } from '../../plan/issue';
import { MAX_LAYOUT_REGION_POINTS } from '../../room/region-validation';
import { MAX_LAYOUT_DIMENSION_METERS } from '../../geometry/limits';
import { parseRegionForm } from './parse-region-form';
import { parseFloorSpace } from './floor-space';
import { parseBoundaryRefs, parseVirtualEdge } from './parse-contents';
import {
	addIssue,
	assertAllowedKeys,
	parseArray,
	readEnum,
	readId,
	readNonEmptyString,
	readNonNegativeInteger,
	readNumber,
	parseOptionalName,
	readPositiveNumber,
	readRecord,
	readString,
	readVec2,
} from './readers';
import type { ParsedValue } from './schema';
import {
	IDENTITY_KEYS,
	LEVEL_KEYS,
	JUNCTION_KEYS,
	ROOM_KEYS,
	ROOM_ROUND_KEYS,
	SPACE_OVERHEAD_VALUES,
} from './schema';

/**
 * Parse the optional reference ledger.
 *
 * An omitted ledger is legal. A present but
 * malformed ledger reports issues and returns `undefined`, so the caller can fail
 * closed: tokens must be well-formed for their own family, and no token value may
 * appear twice anywhere in the ledger (a duplicate can only come from a
 * hand-edited or corrupted payload, and it would make two entities
 * indistinguishable).
 *
 * Cursor consistency against the live ledger is **not** a validity rule here: a
 * short cursor is repaired deterministically at the install seam
 * (`repairLayoutIdentityCursor`), because rejecting a whole document over
 * bookkeeping would make an already-saved project unloadable.
 */
export function parseIdentityLedger(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutIdentityLedger> {
	if (input === undefined) return undefined;
	const record = readRecord(input, path, issues);
	if (!record) return undefined;
	assertAllowedKeys(record, IDENTITY_KEYS, path, issues);

	const cursor = readNonNegativeInteger(record.cursor, `${path}.cursor`, issues);
	if (cursor === undefined) return undefined;

	const seen = new Map<string, string>();
	const assignments: Record<LayoutIdentityFamily, Record<string, string>> = {
		rooms: {},
		junctions: {},
		walls: {},
		openings: {},
		regions: {},
		voids: {},
	};
	let failed = false;
	for (const family of LAYOUT_IDENTITY_FAMILIES) {
		const familyPath = `${path}.${family}`;
		const familyRecord = readRecord(record[family], familyPath, issues);
		if (!familyRecord) {
			failed = true;
			continue;
		}
		for (const [id, token] of Object.entries(familyRecord)) {
			const entryPath = `${familyPath}.${id}`;
			const parsed = typeof token === 'string' ? parseLayoutReference(token) : undefined;
			if (typeof token !== 'string' || !parsed || parsed.family !== family) {
				addIssue(
					issues,
					entryPath,
					'invalid_value',
					`Expected a ${LAYOUT_REFERENCE_PREFIX[family]} reference (e.g. ${LAYOUT_REFERENCE_PREFIX[family]}-2QUS)`,
				);
				failed = true;
				continue;
			}
			const previous = seen.get(token);
			if (previous !== undefined) {
				addIssue(
					issues,
					entryPath,
					'duplicate_reference',
					`Reference '${token}' is already assigned to '${previous}'`,
				);
				failed = true;
				continue;
			}
			seen.set(token, `${family}.${id}`);
			assignments[family][id] = token;
		}
	}
	if (failed) return undefined;
	return { cursor, ...assignments };
}

export function readFormatVersion(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): LayoutFormatVersion | undefined {
	if (typeof input !== 'number' || !Number.isInteger(input)) {
		addIssue(issues, path, 'invalid_type', 'Expected an integer formatVersion');
		return undefined;
	}
	if (!(KNOWN_LAYOUT_FORMAT_VERSIONS as readonly number[]).includes(input)) {
		addIssue(
			issues,
			path,
			'unsupported_format_version',
			`Unsupported Layout formatVersion ${input}. Recognized versions: ${KNOWN_LAYOUT_FORMAT_VERSIONS.join(', ')}`,
		);
		return undefined;
	}
	return input as LayoutFormatVersion;
}

/** Canonical Level: `id`/`name`/`elevation` only. */
export function parseLevel(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutLevel> {
	const record = readRecord(input, path, issues);
	if (!record) return undefined;
	assertAllowedKeys(record, LEVEL_KEYS, path, issues);
	const id = readId(record.id, `${path}.id`, issues);
	const name = readString(record.name, `${path}.name`, issues);
	const elevation = readNumber(record.elevation, `${path}.elevation`, issues);
	if (!id || !name || elevation === undefined) return undefined;
	return { id, name, elevation };
}

export function parseJunction(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutJunction> {
	const record = readRecord(input, path, issues);
	if (!record) return undefined;
	assertAllowedKeys(record, JUNCTION_KEYS, path, issues);

	const id = readId(record.id, `${path}.id`, issues);
	const point = readVec2(record.point, `${path}.point`, issues);
	if (!id || !point) return undefined;
	return { id, point };
}

/**
 * `height` is finite and strictly positive with no Level-relative cap; the shared
 * Layout geometry envelope applies its 1,000 m global maximum after decoding.
 * The canonical Level carries no vertical extent to clamp against.
 *
 * `top` is required on every Wall (format 11): `height` is the lowest point of
 * the top and `top` states the rise above it. The shape rules and the 1,000 m
 * peak envelope are refused here; the apex-versus-length rule is the compiler's,
 * because the length is derived.
 */
export { parseWall } from './parse-wall';

export function parseRoom(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutWallFirstRoom> {
	const record = readRecord(input, path, issues);
	if (!record) return undefined;
	assertAllowedKeys(record, ROOM_KEYS, path, issues);

	const id = readId(record.id, `${path}.id`, issues);
	const name = readNonEmptyString(record.name, `${path}.name`, issues);
	const boundary = parseBoundaryRefs(record.boundary, `${path}.boundary`, issues);
	// Both fields are required on every record: the strict reader has no defaulting and
	// no missing-field tolerance. An absent field is `invalid_type`, exactly as
	// an absent `centerline` is on a Wall.
	const virtualEdges = parseVirtualEdges(record.virtualEdges, `${path}.virtualEdges`, issues);
	const overhead = readEnum(record.overhead, `${path}.overhead`, SPACE_OVERHEAD_VALUES, issues);
	const round = parseRoomRound(record.round, `${path}.round`, issues);
	if (record.floorRegionId !== undefined) {
		const parts = { id, name, boundary, virtualEdges, overhead, round: record.round };
		return parseFloorSpace(record.floorRegionId, parts, path, issues);
	}
	// A canonical Room with zero boundary references is not a
	// degenerate architecture, it is invalid state: the codec previously accepted
	// `boundary: []` because an empty array parses cleanly, which let a Room with
	// no enclosure reach the compiler and acquire an invented ceiling. The ceiling
	// is derived from boundary Walls, so the boundary must exist.
	if (boundary && boundary.length === 0) {
		addIssue(
			issues,
			`${path}.boundary`,
			'room_boundary_empty',
			'A canonical Room boundary must reference at least one Wall',
		);
	}
	if (
		!id ||
		!name ||
		!boundary ||
		!virtualEdges ||
		!overhead ||
		(record.round !== undefined && !round)
	) {
		return undefined;
	}
	return {
		id,
		name,
		boundary,
		virtualEdges,
		overhead,
		...(round ? { round } : {}),
	};
}

function parseRoomRound(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutRoomRound> {
	if (input === undefined) return undefined;
	const record = readRecord(input, path, issues);
	if (!record) return undefined;
	assertAllowedKeys(record, ROOM_ROUND_KEYS, path, issues);
	const center = readVec2(record.center, `${path}.center`, issues);
	const radius = readPositiveNumber(record.radius, `${path}.radius`, issues);
	if (!center || radius === undefined) return undefined;
	return { center, radius };
}

export function parseRegion(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): ParsedValue<LayoutRegion> {
	const record = readRecord(input, path, issues);
	if (!record) return undefined;
	assertAllowedKeys(
		record,
		[
			'id',
			'levelId',
			'role',
			'footprint',
			'elevation',
			'thickness',
			'form',
			'intendedGaps',
			'name',
		],
		path,
		issues,
	);
	const id = readId(record.id, `${path}.id`, issues);
	const levelId = readId(record.levelId, `${path}.levelId`, issues);
	const role = readEnum(record.role, `${path}.role`, ['floor', 'overhead'], issues);
	const elevation = readNumber(record.elevation, `${path}.elevation`, issues);
	const thickness = readPositiveNumber(record.thickness, `${path}.thickness`, issues);
	const footprint = readRecord(record.footprint, `${path}.footprint`, issues);
	const form = parseRegionForm(record.form, `${path}.form`, issues, role);
	if (!footprint) return undefined;
	assertAllowedKeys(footprint, ['kind', 'points'], `${path}.footprint`, issues);
	readEnum(footprint.kind, `${path}.footprint.kind`, ['polygon'], issues);
	if (
		Array.isArray(footprint.points) &&
		(footprint.points.length < 3 || footprint.points.length > MAX_LAYOUT_REGION_POINTS)
	) {
		addIssue(
			issues,
			`${path}.footprint.points`,
			'region_point_count',
			'A region requires 3 to 1024 footprint points',
		);
		return undefined;
	}
	const points = parseArray(footprint.points, `${path}.footprint.points`, issues, readVec2);
	const intendedGaps = parseArray(record.intendedGaps, `${path}.intendedGaps`, issues, readId);
	const name = parseOptionalName(record.name, `${path}.name`, issues);
	if (
		!id ||
		!levelId ||
		!role ||
		elevation === undefined ||
		thickness === undefined ||
		!points ||
		!intendedGaps ||
		!form
	)
		return undefined;
	if (
		Math.abs(elevation) > MAX_LAYOUT_DIMENSION_METERS ||
		thickness > MAX_LAYOUT_DIMENSION_METERS
	) {
		addIssue(
			issues,
			path,
			'dimension_out_of_range',
			'Region elevation and thickness are limited to 1000 m',
		);
	}
	if (elevation < 0 || (role === 'overhead' && elevation === 0)) {
		addIssue(
			issues,
			`${path}.elevation`,
			'invalid_value',
			'Floor elevation must be nonnegative and overhead elevation must be positive',
		);
	}
	if (intendedGaps.some((wallId, index) => index > 0 && wallId <= intendedGaps[index - 1]!)) {
		addIssue(
			issues,
			`${path}.intendedGaps`,
			'invalid_value',
			'Wall ids must be in ordinal order and unique',
		);
	}
	return {
		id,
		levelId,
		role,
		footprint: { kind: 'polygon', points },
		elevation,
		thickness,
		form,
		intendedGaps,
		...(name === undefined ? {} : { name }),
	};
}

function parseVirtualEdges(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
): LayoutSpaceVirtualEdge[] | undefined {
	if (!Array.isArray(input)) {
		addIssue(issues, path, 'invalid_type', 'Expected an array');
		return undefined;
	}
	const edges = input.map((value, index) => parseVirtualEdge(value, `${path}[${index}]`, issues));
	return edges.every((edge) => edge !== undefined) ? edges : undefined;
}

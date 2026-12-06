/**
 * SP3 · floor-backed Spaces at the document gate (plan W2–W5).
 *
 * A floor-backed Space is a Room record whose outline follows one floor
 * Region. These witnesses pin the codec refusals (I1′, FB1–FB4), the derived
 * Level (FB5) and its cross-Level reference checks, projection and splice, and
 * full-versus-incremental gate equality for Region edits.
 */
import { describe, expect, it } from 'vitest';

import {
	createLayoutDocumentGateSession,
	levelContents,
	projectLevel,
	runLevelPlanner,
	spliceLevel,
	validateLayoutDocument,
} from '@portfolio/layout-core/level';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	parseWallFirstLayoutDocumentJson,
	serializeWallFirstLayoutDocument,
	type LayoutDocument,
	type LayoutObject,
	type LayoutWallFirstRoom,
	validateWallFirstPortalRelations,
} from '@portfolio/layout-core/wall';
import { box, slab, stackStoreys, storey } from './__fixtures__/physical-surface-layout';

function floorSpace(
	id: string,
	floorRegionId: string,
	overrides: Partial<LayoutWallFirstRoom> = {},
): LayoutWallFirstRoom {
	return {
		id,
		name: id,
		boundary: [],
		virtualEdges: [],
		overhead: 'open-to-sky',
		floorRegionId,
		...overrides,
	};
}

/** Ground storey with a walled hall, plus a terrace slab outside it. */
function terraceDocument(): LayoutDocument {
	const ground = storey('ground', 0, 3);
	return {
		...ground,
		regions: [slab('terrace-floor', 'ground', 'floor', 0.3, box(14, 0, 20, 4), 0.1)],
		rooms: [...ground.rooms, floorSpace('terrace', 'terrace-floor')],
	};
}

/** Two storeys; the terrace sits on Ground and a balcony slab on Upper. */
function twoLevelDocument(): LayoutDocument {
	const doc = stackStoreys(storey('ground', 0, 3), storey('upper', 3.2, 3));
	return {
		...doc,
		regions: [
			slab('terrace-floor', 'ground', 'floor', 0.3, box(14, 0, 20, 4), 0.1),
			slab('balcony-floor', 'upper', 'floor', 0, box(12, 0, 14, 4), 0.2),
		],
		rooms: [
			...doc.rooms,
			floorSpace('terrace', 'terrace-floor'),
			floorSpace('balcony', 'balcony-floor'),
		],
	};
}

function codes(document: LayoutDocument): string[] {
	const result = validateLayoutDocument(document);
	return result.success ? [] : result.issues.map((issue) => issue.code);
}

function firstIssue(document: LayoutDocument) {
	const result = validateLayoutDocument(document);
	expect(result.success).toBe(false);
	return result.success ? undefined : result.issues[0];
}

function withRoom(document: LayoutDocument, id: string, patch: Partial<LayoutWallFirstRoom>) {
	return {
		...document,
		rooms: document.rooms.map((room) => (room.id === id ? { ...room, ...patch } : room)),
	};
}

describe('SP3 W2 · codec admission of a floor-backed Space', () => {
	it('admits a floor-backed Space and round-trips it canonically', () => {
		const document = terraceDocument();
		const result = validateLayoutDocument(document);
		expect(result.success, JSON.stringify(result.success ? [] : result.issues)).toBe(true);
		if (!result.success) return;
		const parsed = parseWallFirstLayoutDocumentJson(result.canonicalJson);
		expect(parsed.success).toBe(true);
		if (!parsed.success) return;
		expect(parsed.document.rooms.find((room) => room.id === 'terrace')).toEqual(
			floorSpace('terrace', 'terrace-floor'),
		);
		expect(serializeWallFirstLayoutDocument(parsed.document)).toBe(result.canonicalJson);
		expect(result.canonicalJson).toContain('"floorRegionId": "terrace-floor"');
	});

	it('keeps I1′: a Space with neither Walls nor a floor is refused', () => {
		const issue = firstIssue(withRoom(terraceDocument(), 'terrace', { floorRegionId: undefined }));
		expect(issue).toMatchObject({ code: 'room_boundary_empty' });
	});

	it('refuses a record that has both Walls and a floor', () => {
		const document = terraceDocument();
		const hall = document.rooms[0]!;
		const issue = firstIssue(withRoom(document, 'terrace', { boundary: hall.boundary }));
		expect(issue).toMatchObject({
			code: 'space_floor_with_walls',
			path: '$.rooms[1].floorRegionId',
		});
	});

	it('refuses virtual edges, Round and a closed overhead on a floor-backed Space', () => {
		const document = terraceDocument();
		const junctions = document.junctions;
		expect(
			codes(
				withRoom(document, 'terrace', {
					virtualEdges: [
						{
							startJunctionId: junctions[0]!.id,
							endJunctionId: junctions[1]!.id,
						},
					],
				}),
			),
		).toContain('space_floor_with_walls');
		expect(
			codes(
				withRoom(document, 'terrace', {
					round: { center: [17, 2], radius: 1 },
				}),
			),
		).toContain('space_floor_round');
		expect(codes(withRoom(document, 'terrace', { overhead: 'closed' }))).toContain(
			'space_floor_overhead',
		);
	});

	it('refuses a missing Region, an overhead Region and a shared floor', () => {
		const document = terraceDocument();
		expect(firstIssue(withRoom(document, 'terrace', { floorRegionId: 'nowhere' }))).toMatchObject({
			code: 'missing_reference',
			path: '$.rooms[1].floorRegionId',
		});
		const overhead = {
			...document,
			regions: [slab('canopy', 'ground', 'overhead', 3, box(14, 0, 20, 4)), ...document.regions],
		};
		expect(firstIssue(withRoom(overhead, 'terrace', { floorRegionId: 'canopy' }))).toMatchObject({
			code: 'space_floor_not_floor',
		});
		const shared = {
			...document,
			rooms: [...document.rooms, floorSpace('terrace-2', 'terrace-floor')],
		};
		expect(firstIssue(shared)).toMatchObject({
			code: 'space_floor_shared',
			path: '$.rooms[2].floorRegionId',
		});
	});

	it('refuses the previous format outright', () => {
		const result = validateLayoutDocument(terraceDocument());
		expect(result.success).toBe(true);
		if (!result.success) return;
		const previous = result.canonicalJson.replace(
			`"formatVersion": ${LAYOUT_WALL_FIRST_FORMAT_VERSION}`,
			`"formatVersion": ${LAYOUT_WALL_FIRST_FORMAT_VERSION - 1}`,
		);
		const parsed = parseWallFirstLayoutDocumentJson(previous);
		expect(parsed.success).toBe(false);
		if (!parsed.success) expect(parsed.issues[0]!.code).toBe('unsupported_format_version');
	});
});

describe('SP3 W3 · a floor-backed Space belongs to exactly one Level', () => {
	it('projects each Space into its Region’s Level only and counts it once', () => {
		const document = twoLevelDocument();
		expect(validateLayoutDocument(document).success).toBe(true);
		const ground = projectLevel(document, 'ground');
		const upper = projectLevel(document, 'upper');
		expect(ground.rooms.map((room) => room.id)).toContain('terrace');
		expect(ground.rooms.map((room) => room.id)).not.toContain('balcony');
		expect(upper.rooms.map((room) => room.id)).toContain('balcony');
		expect(upper.rooms.map((room) => room.id)).not.toContain('terrace');
		const groundContents = levelContents(document, 'ground');
		const upperContents = levelContents(document, 'upper');
		expect(groundContents.spaces + upperContents.spaces).toBe(document.rooms.length);
	});

	it('splices a planner run on either Level back with each Space exactly once', () => {
		const document = twoLevelDocument();
		for (const levelId of ['ground', 'upper']) {
			const spliced = runLevelPlanner(document, levelId, (projection) => projection);
			expect(spliced.rooms.map((room) => room.id).sort()).toEqual(
				document.rooms.map((room) => room.id).sort(),
			);
			expect(validateLayoutDocument(spliced).success).toBe(true);
		}
	});

	it('refuses a splice that installs a Space following another Level’s Region', () => {
		const document = twoLevelDocument();
		const upper = projectLevel(document, 'upper');
		const foreign = {
			...upper,
			rooms: [...upper.rooms, floorSpace('stray', 'terrace-floor')],
		};
		expect(() => spliceLevel(document, 'upper', foreign)).toThrow(/follows Region 'terrace-floor'/);
	});
});

describe('SP3 W4 · references to a floor-backed Space stay on its Level', () => {
	function objectOn(levelId: string, roomId: string): LayoutObject {
		return {
			id: 'bench',
			levelId,
			kind: 'box',
			position: [16, 0.5, 2],
			rotation: [0, 0, 0],
			dimensions: [1, 1, 1],
			roomId,
		};
	}

	it('refuses an Object on another Level naming the Space', () => {
		const document = twoLevelDocument();
		const crossing = { ...document, objects: [objectOn('upper', 'terrace')] };
		expect(codes(crossing)).toContain('cross_level_reference');
		const sameLevel = { ...document, objects: [objectOn('ground', 'terrace')] };
		expect(codes(sameLevel)).not.toContain('cross_level_reference');
	});

	it('refuses a door on another Level that connects the Space', () => {
		const document = twoLevelDocument();
		const upperWall = document.walls.find((wall) => wall.levelId === 'upper')!;
		const upperRoom = document.rooms.find((room) => room.boundary[0]?.wallId === upperWall.id)!;
		const crossing: LayoutDocument = {
			...document,
			openings: [
				{
					id: 'door',
					wallId: upperWall.id,
					kind: 'door',
					offset: 1,
					width: 0.9,
					height: 2.1,
					sillHeight: 0,
					profile: 'rectangular',
					connectsRoomIds: [upperRoom.id, 'terrace'],
				},
			],
		};
		expect(codes(crossing)).toContain('cross_level_reference');
	});

	it('keeps a same-Level door relation to the Space Save-blocked: no Wall adjoins it', () => {
		const document = terraceDocument();
		const wall = document.walls[0]!;
		const hall = document.rooms.find((room) => room.boundary.length > 0)!;
		const related: LayoutDocument = {
			...document,
			openings: [
				{
					id: 'door',
					wallId: wall.id,
					kind: 'door',
					offset: 1,
					width: 0.9,
					height: 2.1,
					sillHeight: 0,
					profile: 'rectangular',
					connectsRoomIds: [hall.id, 'terrace'],
				},
			],
		};
		expect(codes(related)).not.toContain('cross_level_reference');
		expect(validateWallFirstPortalRelations(related)).toEqual([
			expect.objectContaining({ openingId: 'door', code: 'nonadjacent_portal_relation' }),
		]);
	});
});

describe('SP3 W5 · the incremental gate re-admits a Space when its floor changes', () => {
	function same(
		incremental: ReturnType<typeof validateLayoutDocument>,
		full: ReturnType<typeof validateLayoutDocument>,
	) {
		expect(incremental.success).toBe(full.success);
		if (incremental.success && full.success) {
			expect(incremental.canonicalJson).toBe(full.canonicalJson);
		} else if (!incremental.success && !full.success) {
			expect(incremental.issues).toEqual(full.issues);
		}
	}

	it('equals the full gate through make, resize, re-role and remove of the floor', () => {
		const gate = createLayoutDocumentGateSession();
		const bare = twoLevelDocument();
		const base = {
			...bare,
			rooms: bare.rooms.filter((room) => room.id !== 'terrace'),
		};
		same(gate.validate(base), validateLayoutDocument(base));

		const made = {
			...base,
			rooms: [...base.rooms, floorSpace('terrace', 'terrace-floor')],
		};
		same(gate.validate(made), validateLayoutDocument(made));

		const resized = {
			...made,
			regions: made.regions.map((region) =>
				region.id === 'terrace-floor'
					? {
							...region,
							footprint: {
								kind: 'polygon' as const,
								points: box(14, 0, 22, 5),
							},
						}
					: region,
			),
		};
		same(gate.validate(resized), validateLayoutDocument(resized));

		const reRoled = {
			...resized,
			regions: resized.regions.map((region) =>
				region.id === 'terrace-floor'
					? { ...region, role: 'overhead' as const, elevation: 3 }
					: region,
			),
		};
		const refused = validateLayoutDocument(reRoled);
		expect(refused.success).toBe(false);
		same(gate.validate(reRoled), refused);

		const removedFloor = {
			...resized,
			regions: resized.regions.filter((region) => region.id !== 'terrace-floor'),
		};
		const missing = validateLayoutDocument(removedFloor);
		expect(missing.success ? [] : missing.issues.map((issue) => issue.code)).toContain(
			'missing_reference',
		);
		same(gate.validate(removedFloor), missing);

		const shared = {
			...resized,
			rooms: [floorSpace('first', 'terrace-floor'), ...resized.rooms],
		};
		same(gate.validate(shared), validateLayoutDocument(shared));
	});
});

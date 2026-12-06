/**
 * T1 R — the Room Unroll strip.
 *
 * The strip is a reading over canonical geometry. These tests prove the
 * approved acceptance on fixtures only:
 *
 * - a rectangular Room, an L-shaped Room, a Room with a curved Wall and an open
 *   Space each develop to one strip;
 * - order is composer order starting at the selected Wall;
 * - virtual edges are gaps with their own length and no body;
 * - the Room side is `+lateral` for a forward and a reversed reference;
 * - Openings keep their canonical station, width, sill and head;
 * - the strip is a pure function of the accepted revision, with per-Wall bases;
 * - a press resolves the canonical Wall, its station and its Opening.
 */
import { describe, expect, it } from 'vitest';

import {
	compileWallFirstLayoutGeometry,
	pointStrictlyInsidePolygon,
	type CompiledPhysicalWall,
} from '@portfolio/layout-core/geometry';
import {
	compiledWallTopAt,
	planCreateWallFirstOpening,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import { planCreateCircularRoom } from '@portfolio/layout-core/room';
import { mintLayoutIdCapture } from '@portfolio/layout-core/plan';

import {
	buildRoomUnrollStrip,
	isRoomUnrollStrip,
	roomUnrollTraversalWall,
	type RoomUnrollStrip,
	type RoomUnrollWallPanel,
} from '$lib/layout/room-unroll';
import {
	pickRoomUnroll,
	roomUnrollGapLabel,
	roomUnrollWorldPoint,
} from '$lib/layout/room-unroll-pick';
import { roomUnrollFaceFrame } from '$lib/layout/wall-face';
import { wallUnfoldSamples } from '$lib/layout/wall-unfold';

import { emptyLayout, layoutEnclosure } from '../../kit';

const RECTANGLE = [
	[0, 0],
	[4, 0],
	[4, 3],
	[0, 3],
] as const;

const L_SHAPE = [
	[0, 0],
	[6, 0],
	[6, 3],
	[3, 3],
	[3, 6],
	[0, 6],
] as const;

/** Clockwise points: the signed-area normalisation reverses every reference. */
const CLOCKWISE = [
	[0, 0],
	[0, 3],
	[4, 3],
	[4, 0],
] as const;

function compiled(document: LayoutDocumentWallFirst) {
	const result = compileWallFirstLayoutGeometry(document);
	expect(result.issues).toEqual([]);
	return result.geometry;
}

function stripOf(
	document: LayoutDocumentWallFirst,
	options: { readonly startWallId?: string | null; readonly baseYOf?: (wallId: string) => number } = {},
): RoomUnrollStrip {
	const built = buildRoomUnrollStrip({
		layout: document,
		geometry: compiled(document),
		roomId: document.rooms[0]!.id,
		startWallId: options.startWallId ?? null,
		baseYOf: options.baseYOf ?? (() => 0),
	});
	if (!isRoomUnrollStrip(built)) throw new Error(`${built.reason}: ${built.message}`);
	return built;
}

function wallPanels(strip: RoomUnrollStrip): RoomUnrollWallPanel[] {
	return strip.panels.filter((panel): panel is RoomUnrollWallPanel => panel.kind === 'wall');
}

function withOpening(
	document: LayoutDocumentWallFirst,
	input: {
		readonly wallId: string;
		readonly offset: number;
		readonly width: number;
		readonly profile?: 'rectangular' | 'rounded' | 'pointed';
	},
): LayoutDocumentWallFirst {
	const placed = planCreateWallFirstOpening(
		document,
		{
			wallId: input.wallId,
			kind: 'window',
			offset: input.offset,
			width: input.width,
			height: 1.2,
			sillHeight: 1,
			profile: input.profile ?? 'rectangular',
		},
		mintLayoutIdCapture(() => `opening-${input.wallId}`),
		document.levels[0]!.id,
	);
	if (placed.kind !== 'success') throw new Error(JSON.stringify(placed.rejection));
	return placed.document;
}

/** The rectangle with its third Wall erased into one stated open side. */
function openSpace(): LayoutDocumentWallFirst {
	const document = layoutEnclosure(RECTANGLE);
	const room = document.rooms[0]!;
	expect(room.boundary).toHaveLength(4);
	const removed = room.boundary[2]!;
	const wall = document.walls.find((candidate) => candidate.id === removed.wallId)!;
	const start = removed.direction === 'forward' ? wall.startJunctionId : wall.endJunctionId;
	const end = removed.direction === 'forward' ? wall.endJunctionId : wall.startJunctionId;
	return {
		...document,
		walls: document.walls.filter((candidate) => candidate.id !== removed.wallId),
		rooms: [
			{
				...room,
				boundary: room.boundary.filter((_, index) => index !== 2),
				virtualEdges: [{ startJunctionId: start, endJunctionId: end }],
			},
		],
	};
}

/** The same rectangle with the Room's cycle walked the other way. */
function reversedRectangle(): LayoutDocumentWallFirst {
	const document = layoutEnclosure(RECTANGLE);
	const room = document.rooms[0]!;
	return {
		...document,
		rooms: [
			{
				...room,
				boundary: [...room.boundary]
					.reverse()
					.map((ref) => ({
						wallId: ref.wallId,
						direction: ref.direction === 'forward' ? ('reverse' as const) : ('forward' as const),
					})),
			},
		],
	};
}

function circle(): LayoutDocumentWallFirst {
	const baseline = emptyLayout();
	const plan = planCreateCircularRoom({
		baseline,
		center: [0, 0],
		rim: [5, 0],
		capture: mintLayoutIdCapture(),
		levelId: baseline.levels[0]!.id,
		thickness: 0.2,
		height: 3,
	});
	if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
	return plan.document;
}

describe('T1 R — Room Unroll strip', () => {
	it('develops a rectangular Room into four Wall panels in composer order', () => {
		const document = layoutEnclosure(RECTANGLE);
		const strip = stripOf(document);
		const panels = wallPanels(strip);
		expect(panels).toHaveLength(4);
		expect(strip.panels).toHaveLength(4);
		expect(strip.lengthMeters).toBeCloseTo(14, 9);
		expect(strip.roomName).toBe(document.rooms[0]!.name);
		// Contiguous: every panel starts where the previous one ended.
		for (let index = 1; index < strip.panels.length; index += 1) {
			expect(strip.panels[index]!.stripStart).toBeCloseTo(
				strip.panels[index - 1]!.stripEnd,
				9,
			);
		}
		expect(strip.panels.at(-1)!.stripEnd).toBeCloseTo(strip.lengthMeters, 9);
	});

	it('starts at the selected Wall and keeps the cycle order', () => {
		const document = layoutEnclosure(RECTANGLE);
		const first = stripOf(document);
		const thirdWallId = wallPanels(first)[2]!.wallId;
		const rotated = stripOf(document, { startWallId: thirdWallId });
		const rotatedPanels = wallPanels(rotated);
		expect(rotated.startWallId).toBe(thirdWallId);
		expect(rotatedPanels).toHaveLength(4);
		expect(rotatedPanels[0]!.wallId).toBe(thirdWallId);
		expect(rotated.lengthMeters).toBeCloseTo(first.lengthMeters, 9);
		// The rotation preserves the cycle, not just the starting Wall.
		const expected = [...wallPanels(first).slice(2), ...wallPanels(first).slice(0, 2)].map(
			(panel) => panel.wallId,
		);
		expect(rotatedPanels.map((panel) => panel.wallId)).toEqual(expected);
		expect(rotatedPanels[0]!.stripStart).toBeCloseTo(0, 9);
	});

	it('refuses a Wall that is not on the Space boundary', () => {
		const document = layoutEnclosure(RECTANGLE);
		const built = buildRoomUnrollStrip({
			layout: document,
			geometry: compiled(document),
			roomId: document.rooms[0]!.id,
			startWallId: 'not-a-wall',
			baseYOf: () => 0,
		});
		expect(isRoomUnrollStrip(built)).toBe(false);
		if (!isRoomUnrollStrip(built)) {
			expect(built.reason).toBe('wall_not_in_space');
			expect(built.message).toContain('not on');
		}
	});

	it('develops an L-shaped Room into six Wall panels', () => {
		const document = layoutEnclosure(L_SHAPE);
		const strip = stripOf(document);
		expect(wallPanels(strip)).toHaveLength(6);
		expect(strip.lengthMeters).toBeCloseTo(6 + 3 + 3 + 3 + 3 + 6, 9);
		// Each straight Wall panel carries its own developed length.
		for (const panel of wallPanels(strip)) {
			expect(panel.lengthMeters).toBeGreaterThan(0);
			expect(panel.mesh.triangles.length).toBeGreaterThan(0);
		}
	});

	it('develops a circular Room as one curved panel seam to seam', () => {
		const document = circle();
		const geometry = compiled(document);
		const strip = stripOf(document);
		const panels = wallPanels(strip);
		expect(panels).toHaveLength(1);
		const compiledWall = geometry.walls.find((wall) => wall.wallId === panels[0]!.wallId)!;
		expect(panels[0]!.lengthMeters).toBeCloseTo(compiledWall.length, 6);
		expect(panels[0]!.lengthMeters).toBeGreaterThan(30);
		expect(strip.lengthMeters).toBeCloseTo(panels[0]!.lengthMeters, 9);
	});

	it('draws an erased Wall as one labelled gap with no body', () => {
		const document = openSpace();
		const strip = stripOf(document);
		const gaps = strip.panels.filter((panel) => panel.kind === 'gap');
		expect(gaps).toHaveLength(1);
		const gap = gaps[0]!;
		if (gap.kind !== 'gap') throw new Error('unreachable');
		expect(gap.lengthMeters).toBeCloseTo(4, 9);
		expect(gap.stripStart).toBeCloseTo(7, 9);
		expect(gap.stripEnd).toBeCloseTo(11, 9);
		expect(strip.wallIds).toHaveLength(3);
		expect(wallPanels(strip)).toHaveLength(3);
		// The gap is labelled with its own measure, and contributes its length.
		expect(roomUnrollGapLabel(gap)).toBe('4.00 m open');
		expect(strip.lengthMeters).toBeCloseTo(14, 9);
	});

	it('keeps a wrapping gap last in composer order', () => {
		const document = layoutEnclosure(RECTANGLE);
		const room = document.rooms[0]!;
		const removed = room.boundary[3]!;
		const wall = document.walls.find((candidate) => candidate.id === removed.wallId)!;
		const start = removed.direction === 'forward' ? wall.startJunctionId : wall.endJunctionId;
		const end = removed.direction === 'forward' ? wall.endJunctionId : wall.startJunctionId;
		const opened: LayoutDocumentWallFirst = {
			...document,
			walls: document.walls.filter((candidate) => candidate.id !== removed.wallId),
			rooms: [
				{
					...room,
					boundary: room.boundary.filter((_, index) => index !== 3),
					virtualEdges: [{ startJunctionId: start, endJunctionId: end }],
				},
			],
		};
		const strip = stripOf(opened);
		expect(strip.panels.at(-1)!.kind).toBe('gap');
	});

	it('puts the Room side on +lateral for a forward and a reversed cycle', () => {
		for (const document of [layoutEnclosure(RECTANGLE), reversedRectangle()]) {
			const geometry = compileWallFirstLayoutGeometry(document).geometry;
			const strip = stripOf(document);
			const polygon = geometry.rooms[0]!.floorPolygon;
			expect(strip.panels[0]!.stripStart).toBe(0);
			for (const panel of wallPanels(strip)) {
				// A panel's traversal left normal is the Room side, and the strip's one
				// `lateral` axis is that same side for every panel.
				const wall = geometry.walls.find((candidate) => candidate.wallId === panel.wallId)!;
				const samples = wallUnfoldSamples(roomUnrollTraversalWall(wall, panel.direction));
				const middle = samples[Math.floor((samples.length - 1) / 2)]!;
				const left: [number, number] = [-middle.tangent[1], middle.tangent[0]];
				// Past the Wall's own thickness, so this is the Space and not its body.
				const inside: [number, number] = [
					middle.point[0] + left[0] * 0.5,
					middle.point[1] + left[1] * 0.5,
				];
				expect(
					pointStrictlyInsidePolygon(polygon, inside),
					JSON.stringify({ wallId: panel.wallId, direction: panel.direction, point: middle.point, inside }),
				).toBe(true);
			}
		}
	});

	it('keeps every Opening at its canonical station, width, sill and head', () => {
		const rectangle = layoutEnclosure(RECTANGLE);
		const wallId = rectangle.rooms[0]!.boundary[0]!.wallId;
		const document = withOpening(rectangle, { wallId, offset: 1, width: 1.2 });
		const strip = stripOf(document);
		const panel = wallPanels(strip).find((candidate) => candidate.wallId === wallId)!;
		expect(panel.openingBands).toHaveLength(1);
		const band = panel.openingBands[0]!;
		expect(band.stationStart).toBeCloseTo(1, 9);
		expect(band.stationEnd).toBeCloseTo(2.2, 9);
		expect(band.sillHeight).toBeCloseTo(1, 9);
		expect(band.headHeight).toBeCloseTo(2.2, 9);
		// The void is a real absence of triangles inside the Opening rectangle, and
		// the Wall above its head is still developed.
		const insideVoid = panel.mesh.triangles.some((triangle) =>
			triangle.indices.every((index) => {
				const vertex = panel.mesh.vertices[index]!;
				return (
					vertex.sheet > band.stationStart + 1e-6 &&
					vertex.sheet < band.stationEnd - 1e-6 &&
					vertex.height > band.sillHeight + 1e-6 &&
					vertex.height < band.headHeight - 1e-6
				);
			}),
		);
		expect(insideVoid).toBe(false);
		expect(
			panel.mesh.triangles.some((triangle) =>
				triangle.indices.every((index) => panel.mesh.vertices[index]!.height > band.headHeight),
			),
		).toBe(true);
	});

	it('is deterministic under shuffled input arrays', () => {
		const document = layoutEnclosure(RECTANGLE);
		const first = stripOf(document);
		const shuffled: LayoutDocumentWallFirst = {
			...document,
			walls: [...document.walls].reverse(),
			junctions: [...document.junctions].reverse(),
		};
		const second = stripOf(shuffled);
		const summary = (strip: RoomUnrollStrip) =>
			strip.panels.map((panel) => [
				panel.kind,
				panel.stripStart,
				panel.lengthMeters,
				panel.kind === 'wall' ? panel.wallId : panel.index,
			]);
		expect(summary(second)).toEqual(summary(first));
		expect(second.frame).toEqual(first.frame);
	});

	it('is a pure function of the accepted revision and never mutates it', () => {
		const document = layoutEnclosure(RECTANGLE);
		const before = JSON.stringify(document);
		const first = stripOf(document);
		const second = stripOf(document);
		expect(JSON.stringify(document)).toBe(before);
		expect(second.wallIds).toEqual(first.wallIds);
		expect(second.lengthMeters).toBe(first.lengthMeters);
		expect(second.panels.map((panel) => [panel.kind, panel.stripStart, panel.lengthMeters])).toEqual(
			first.panels.map((panel) => [panel.kind, panel.stripStart, panel.lengthMeters]),
		);
		expect(second.frame).toEqual(first.frame);
	});

	it('stands every panel on its own subject base', () => {
		const document = layoutEnclosure(RECTANGLE);
		const plan = stripOf(document);
		const raisedWallId = wallPanels(plan)[1]!.wallId;
		const raised = stripOf(document, {
			baseYOf: (wallId) => (wallId === raisedWallId ? 3 : 0),
		});
		const panels = wallPanels(raised);
		expect(panels[0]!.baseY).toBe(0);
		expect(panels[1]!.baseY).toBe(3);
		// The developed XZ frame is unchanged: a raised Wall moves up, not along.
		expect(raised.frame).toEqual(plan.frame);
	});

	it('refuses a Space with no Walls and an unknown Space with words', () => {
		const document = layoutEnclosure(RECTANGLE);
		const room = document.rooms[0]!;
		const wallLess: LayoutDocumentWallFirst = {
			...document,
			rooms: [{ ...room, boundary: [], virtualEdges: [] }],
		};
		const geometry = compiled(document);
		const noWalls = buildRoomUnrollStrip({
			layout: wallLess,
			geometry,
			roomId: room.id,
			baseYOf: () => 0,
		});
		expect(isRoomUnrollStrip(noWalls)).toBe(false);
		if (!isRoomUnrollStrip(noWalls)) {
			expect(noWalls.reason).toBe('space_has_no_walls');
			expect(noWalls.message).toBe('This Space has no Walls to unroll.');
		}
		const missing = buildRoomUnrollStrip({
			layout: document,
			geometry,
			roomId: 'gone',
			baseYOf: () => 0,
		});
		expect(isRoomUnrollStrip(missing)).toBe(false);
		if (!isRoomUnrollStrip(missing)) expect(missing.reason).toBe('room_missing');
	});
});

describe('T1 R — Room Unroll pick', () => {
	function rayFromRoomSide(
		strip: RoomUnrollStrip,
		panel: RoomUnrollWallPanel,
		sheet: number,
		height: number,
	) {
		const point = roomUnrollWorldPoint(strip, panel, sheet, 0, height);
		const lateral = strip.frame.lateral;
		return {
			origin: [
				point[0] + lateral[0] * 6,
				point[1],
				point[2] + lateral[1] * 6,
			] as [number, number, number],
			direction: [-lateral[0], 0, -lateral[1]] as [number, number, number],
		};
	}

	it('resolves the canonical Wall, station and the Room-side face', () => {
		const document = layoutEnclosure(RECTANGLE);
		const strip = stripOf(document);
		for (const panel of wallPanels(strip)) {
			const sheet = panel.lengthMeters / 2;
			const pick = pickRoomUnroll(strip, rayFromRoomSide(strip, panel, sheet, 1.5));
			expect(pick).not.toBeNull();
			expect(pick!.wallId).toBe(panel.wallId);
			expect(pick!.station).toBeCloseTo(sheet, 6);
			expect(pick!.face).toBe('inside');
			expect(pick!.openingId).toBeNull();
			expect(pick!.lateral).toBeGreaterThan(0);
		}
	});

	it('maps a reversed panel back to the authored Wall station', () => {
		const document = reversedRectangle();
		const strip = stripOf(document);
		for (const panel of wallPanels(strip)) {
			const sheet = panel.lengthMeters / 3;
			const pick = pickRoomUnroll(strip, rayFromRoomSide(strip, panel, sheet, 1.5));
			expect(pick).not.toBeNull();
			const expected =
				panel.direction === 'forward' ? sheet : panel.lengthMeters - sheet;
			expect(pick!.station).toBeCloseTo(expected, 6);
		}
	});

	it('selects an Opening through its void', () => {
		const rectangle = layoutEnclosure(RECTANGLE);
		const wallId = rectangle.rooms[0]!.boundary[0]!.wallId;
		const document = withOpening(rectangle, { wallId, offset: 1, width: 1.2 });
		const strip = stripOf(document);
		const panel = wallPanels(strip).find((candidate) => candidate.wallId === wallId)!;
		const pick = pickRoomUnroll(strip, rayFromRoomSide(strip, panel, 1.6, 1.6));
		expect(pick).not.toBeNull();
		expect(pick!.wallId).toBe(wallId);
		expect(pick!.openingId).toBe(panel.openingBands[0]!.openingId);
	});

	it('misses cleanly when the ray does not meet the band', () => {
		const document = layoutEnclosure(RECTANGLE);
		const strip = stripOf(document);
		expect(
			pickRoomUnroll(strip, {
				origin: [500, 500, 500],
				direction: [0, 1, 0],
			}),
		).toBeNull();
	});
});

describe('Room Unroll reversed traversal', () => {
	it('mirrors a station-dependent top profile with the reversed reference', () => {
		const rectangle = layoutEnclosure(CLOCKWISE);
		const wallId = rectangle.rooms[0]!.boundary[0]!.wallId;
		const document: LayoutDocumentWallFirst = {
			...rectangle,
			walls: rectangle.walls.map((wall) =>
				wall.id === wallId ? { ...wall, top: { kind: 'slope', startRise: 0, endRise: 2 } } : wall,
			),
		};
		const geometry = compiled(document);
		const wall = geometry.walls.find((candidate) => candidate.wallId === wallId)!;
		const strip = stripOf(document);
		const panel = wallPanels(strip).find((candidate) => candidate.wallId === wallId)!;
		expect(panel.direction).toBe('reverse');

		// Canonical: low at the Wall's start, high at its end.
		const reversed = roomUnrollTraversalWall(wall, 'reverse');
		expect(compiledWallTopAt(reversed.topProfile!, 0)).toBeCloseTo(wall.height + 2, 9);
		expect(compiledWallTopAt(reversed.topProfile!, wall.length)).toBeCloseTo(wall.height, 9);

		// The developed panel draws the same mirrored profile: the sheet's first
		// edge stands on the canonical end, so the rise must be there, not at the
		// far end of the band.
		const heightAt = (sheet: number): number =>
			Math.max(...panel.mesh.vertices.filter((vertex) => Math.abs(vertex.sheet - sheet) < 1e-6).map((vertex) => vertex.height));
		expect(heightAt(0)).toBeCloseTo(wall.height + 2, 6);
		expect(heightAt(panel.lengthMeters)).toBeCloseTo(wall.height, 6);
	});

	it('keeps a reversed Opening on its canonical jamb and mirrors its profile', () => {
		const rectangle = layoutEnclosure(CLOCKWISE);
		const wallId = rectangle.rooms[0]!.boundary[0]!.wallId;
		const document = withOpening(rectangle, { wallId, offset: 0.5, width: 1 });
		const geometry = compiled(document);
		const wall = geometry.walls.find((candidate) => candidate.wallId === wallId)!;
		const opening = wall.openings[0]!;
		// Every authored arch is symmetric, so a real one cannot show the mirror.
		// This is a compiled Opening whose profile carries an asymmetric boundary:
		// the transformation, not a cast, is what is under test.
		const shaped: CompiledPhysicalWall = {
			...wall,
			openings: [
				{
					...opening,
					profileShape: {
						kind: 'pointed',
						width: opening.width,
						height: opening.height,
						rise: 1,
						topBoundary: [
							[0, 0],
							[0.3, 1],
							[opening.width, 0],
						],
					},
				},
			],
		};

		const reversed = roomUnrollTraversalWall(shaped, 'reverse');
		const mirrored = reversed.openings[0]!;
		expect(mirrored.offset).toBeCloseTo(wall.length - (0.5 + 1), 9);
		// The apex was 0.3 m from the canonical start, so it sits 0.7 m from the
		// reversed start, and the first point still springs from the same jamb.
		expect(mirrored.profileShape!.topBoundary.map(([station]) => Number(station.toFixed(6)))).toEqual([
			0, 0.7, 1,
		]);
	});
});

describe('Room Unroll Face frame', () => {
	it('supplies the displayed panel bounds and the Room-side look', () => {
		const strip = stripOf(layoutEnclosure(RECTANGLE));
		const panel = wallPanels(strip)[1]!;
		const frame = roomUnrollFaceFrame({ strip, panel });
		expect(frame).not.toBeNull();
		expect(frame!.look).toEqual([-strip.frame.lateral[0], 0, -strip.frame.lateral[1]]);
		const along = (point: readonly [number, number, number]) =>
			point[0] * strip.frame.direction[0] + point[2] * strip.frame.direction[1];
		expect((along(frame!.bounds.min) + along(frame!.bounds.max)) / 2).toBeCloseTo(
			panel.stripStart + panel.lengthMeters / 2,
			6,
		);
		expect(frame!.bounds.max[1]).toBeGreaterThanOrEqual(panel.baseY + panel.heightMeters);
	});
});

describe('Room Unroll Opening pick', () => {
	/** A ray from the Room side, straight at `(sheet, height)` on the panel's plane. */
	function castAt(
		strip: RoomUnrollStrip,
		panel: RoomUnrollWallPanel,
		sheet: number,
		height: number,
	) {
		const lateral = strip.frame.lateral;
		const point = roomUnrollWorldPoint(strip, panel, sheet, 0, height);
		return pickRoomUnroll(strip, {
			origin: [point[0] + lateral[0] * 10, point[1], point[2] + lateral[1] * 10],
			direction: [-lateral[0], 0, -lateral[1]],
		});
	}

	it('selects an Opening through its displayed band, not by centre proximity', () => {
		const rectangle = layoutEnclosure(RECTANGLE);
		const wallId = rectangle.rooms[0]!.boundary[0]!.wallId;
		const document = withOpening(rectangle, { wallId, offset: 1, width: 1.2 });
		const strip = stripOf(document);
		const panel = wallPanels(strip).find((candidate) => candidate.wallId === wallId)!;
		const band = panel.openingBands[0]!;

		// Five centimetres inside the left jamb: the old width-derived centre
		// approximation missed the edge of a 1.2 m Opening; the displayed band
		// names it, with its canonical Opening id.
		const edge = castAt(
			strip,
			panel,
			band.stationStart + 0.05,
			(band.sillHeight + band.headHeight) / 2,
		);
		expect(edge?.wallId).toBe(wallId);
		expect(edge?.openingId).toBe(band.openingId);

		// Above the displayed head is solid Wall above a void: never the Opening.
		const above = castAt(strip, panel, band.stationStart + 0.05, band.headHeight + 0.1);
		expect(above?.wallId).toBe(wallId);
		expect(above?.openingId).toBeNull();
	});

	it('reads a rounded arch by its displayed curve, not by its head height', () => {
		const rectangle = layoutEnclosure(RECTANGLE);
		const wallId = rectangle.rooms[0]!.boundary[0]!.wallId;
		const document = withOpening(rectangle, {
			wallId,
			offset: 1,
			width: 1.2,
			profile: 'rounded',
		});
		const strip = stripOf(document);
		const panel = wallPanels(strip).find((candidate) => candidate.wallId === wallId)!;
		const band = panel.openingBands[0]!;
		expect(band.topBoundary?.length).toBeGreaterThan(2);
		// Thirty centimetres above the springing: below the head, inside the width,
		// and above the drawn curve near the jamb. A head-only test would select
		// the Opening here; the displayed arch keeps it solid Wall.
		const probe = band.sillHeight + band.topBoundary![0]![1]! + 0.3;
		expect(probe).toBeLessThan(band.headHeight);
		const nearJamb = castAt(strip, panel, band.stationStart + 0.05, probe);
		expect(nearJamb?.wallId).toBe(wallId);
		expect(nearJamb?.openingId).toBeNull();
		// The same height at the crown is inside the void.
		const crown = castAt(
			strip,
			panel,
			band.stationStart + (band.stationEnd - band.stationStart) / 2,
			probe,
		);
		expect(crown?.wallId).toBe(wallId);
		expect(crown?.openingId).toBe(band.openingId);
	});

	it("reads a reversed panel's arch through its mirrored band and mesh", () => {
		const rectangle = layoutEnclosure(CLOCKWISE);
		const wallId = rectangle.rooms[0]!.boundary[0]!.wallId;
		const document = withOpening(rectangle, {
			wallId,
			offset: 0.5,
			width: 1,
			profile: 'rounded',
		});
		const strip = stripOf(document);
		const panel = wallPanels(strip).find((candidate) => candidate.wallId === wallId)!;
		expect(panel.direction).toBe('reverse');
		const band = panel.openingBands[0]!;
		// Canonical stations are measured from the Wall's start; the reversed band
		// develops them from the other end.
		const sheetOf = (canonical: number) => panel.lengthMeters - canonical;
		const probe = band.sillHeight + band.topBoundary![0]![1]! + 0.3;
		expect(probe).toBeLessThan(band.headHeight);

		const crown = castAt(strip, panel, sheetOf(1), probe);
		expect(crown?.wallId).toBe(wallId);
		expect(crown?.openingId).toBe(band.openingId);
		const nearJamb = castAt(strip, panel, sheetOf(0.55), probe);
		expect(nearJamb?.wallId).toBe(wallId);
		expect(nearJamb?.openingId).toBeNull();

		// The developed void is cut from the mirrored boundary: every interior
		// canonical boundary sample has its vertex at the reversed sheet.
		const opening = compiled(document).walls.find((candidate) => candidate.wallId === wallId)!
			.openings[0]!;
		for (const index of [4, 8, 12]) {
			const [station, rise] = opening.profileShape!.topBoundary[index]!;
			const sheet = panel.lengthMeters - (opening.offset + station);
			const height = opening.sillHeight + rise;
			expect(
				panel.mesh.vertices.some(
					(vertex) =>
						Math.abs(vertex.sheet - sheet) < 1e-6 && Math.abs(vertex.height - height) < 1e-6,
				),
			).toBe(true);
		}
	});
});

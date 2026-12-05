/**
 * The **Room Unroll strip**.
 *
 * One Space's boundary Walls developed as one band. This is a reading, never
 * authored data: the canonical Walls, their development maps and the boundary
 * composer stay the only geometry authority, and this module only decides how
 * the already-built panels are laid end to end.
 *
 * ## What is reused, not re-derived
 *
 * - The boundary order is `composeSpaceBoundary`'s mixed Wall/virtual cycle.
 *   `CompiledRoom.openSides` carries the same gaps without their position in
 *   the cycle, so the strip reads the composer and never a second derivation.
 * - Each panel's body is the Wall development mesh
 *   (`buildDevelopedWallMesh`): Opening voids, profiled tops and per-vertex
 *   `(station, lateral, height)` attribution are the Wall sheet's, unchanged.
 * - Each panel's vertical origin is its own subject base, passed in by the
 *   caller, so a raised Wall needs no change here.
 *
 * ## The one convention that makes one strip possible
 *
 * A persisted boundary may be composed round either way, so the cycle's own
 * winding decides which side the Room is on: a positive cycle area puts the
 * interior on the left of the composer's order, a negative one on the right. A
 * cycle that runs the Room on its right is walked backwards (each edge's ends
 * swap, each Wall's `direction` flips), which keeps the same Walls in the same
 * adjacency and puts the Room on the left. A Wall whose reference opposes that
 * walk has its compiled samples reversed (order, `distance -> L - distance`,
 * negated tangent and normal), so every panel is interior-on-the-left and
 * **`+lateral` is the Room side for the whole strip**. The pick, the label and
 * the thickness offset all read that one sign.
 *
 * ## The frame
 *
 * The strip is one straight vertical band. Its origin is the first panel's first
 * traversal point, its running direction that point's traversal tangent, and its
 * lateral that tangent's left normal. `stripStart` accumulates panel lengths, so
 * a station on panel *i* sits `stripStart(i) + station` along the band.
 */
import {
	buildDevelopedWallMesh,
	compiledWallTopPeak,
	developmentOpeningFragments,
	isWallDevelopmentRefusal,
	prepareWallDevelopment,
	type LayoutDocumentWallFirst,
	type WallDevelopment,
	type WallDevelopmentMesh,
	type WallDevelopmentOpeningBand,
	type WallDevelopmentSourceSpan,
} from '@portfolio/layout-core/wall';
import { composeSpaceBoundary, type SpaceBoundaryEdge } from '@portfolio/layout-core/room';
import type {
	CompiledLayoutGeometry,
	CompiledPhysicalWall,
	LayoutVec2,
} from '@portfolio/layout-core/geometry';

import { wallUnfoldSamples, wallUnfoldSourceSpans } from './wall-unfold';

/** The strip's own thickness offset from the developed centreline, either side. */
export type RoomUnrollPanelKind = 'wall' | 'gap';

/** One developed Wall, traversal-oriented, with its mesh and Opening bands. */
export type RoomUnrollWallPanel = {
	readonly kind: 'wall';
	readonly panelIndex: number;
	readonly wallId: string;
	/** The boundary reference's direction in the composer's cycle. */
	readonly direction: 'forward' | 'reverse';
	readonly startJunctionId: string;
	readonly endJunctionId: string;
	/** Developed length in metres. */
	readonly lengthMeters: number;
	/** Strip coordinate of the panel's first edge. */
	readonly stripStart: number;
	readonly stripEnd: number;
	/** Subject base the panel stands on (ML6b: each Wall's own base). */
	readonly baseY: number;
	/** The Wall's own height above its base, at its eave. */
	readonly heightMeters: number;
	/** Peak above the base, including a profiled top. */
	readonly peakMeters: number;
	readonly thicknessMeters: number;
	readonly development: WallDevelopment;
	readonly mesh: WallDevelopmentMesh;
	readonly openingBands: readonly WallDevelopmentOpeningBand[];
	readonly spans: readonly WallDevelopmentSourceSpan[];
};

/** One stated open side: a labelled gap in the band, with no body. */
export type RoomUnrollGapPanel = {
	readonly kind: 'gap';
	readonly panelIndex: number;
	/** Position in the persisted `virtualEdges` array. */
	readonly index: number;
	readonly startJunctionId: string;
	readonly endJunctionId: string;
	readonly lengthMeters: number;
	readonly stripStart: number;
	readonly stripEnd: number;
	/** Plan endpoints, for the gap's frame and its label place. */
	readonly start: LayoutVec2;
	readonly end: LayoutVec2;
};

export type RoomUnrollPanel = RoomUnrollWallPanel | RoomUnrollGapPanel;

/** The strip frame: the first panel's start point, traversal tangent and left normal. */
export type RoomUnrollFrame = {
	readonly origin: LayoutVec2;
	readonly direction: LayoutVec2;
	/** The Room side of the band, at `+lateral`. */
	readonly lateral: LayoutVec2;
};

export type RoomUnrollStrip = {
	readonly roomId: string;
	readonly roomName: string;
	/** Composer order, rotated to start at `startWallId`. */
	readonly panels: readonly RoomUnrollPanel[];
	readonly frame: RoomUnrollFrame;
	/** The Wall the strip starts on, or `null` when the Room has no Walls. */
	readonly startWallId: string | null;
	readonly lengthMeters: number;
	/** Lowest base and highest peak in the strip, for bounds and the fit. */
	readonly minY: number;
	readonly maxY: number;
	/** Every Wall drawn in the strip; the Stage hides these canonical bodies. */
	readonly wallIds: readonly string[];
};

export type RoomUnrollRefusalCode =
	| 'room_missing'
	| 'boundary_failed'
	| 'space_has_no_walls'
	| 'wall_not_in_space'
	| 'development_failed';

export type RoomUnrollRefusal = {
	readonly kind: 'refused';
	readonly reason: RoomUnrollRefusalCode;
	readonly message: string;
};

export type RoomUnrollBuild = RoomUnrollStrip | RoomUnrollRefusal;

export type RoomUnrollBuildInput = {
	readonly layout: LayoutDocumentWallFirst;
	readonly geometry: CompiledLayoutGeometry;
	readonly roomId: string;
	/** The selected Wall, or `null` for the first Wall of the boundary. */
	readonly startWallId?: string | null;
	/** The Wall's own vertical origin, from the stage's one subject-base reader. */
	readonly baseYOf: (wallId: string) => number;
};

function refusal(reason: RoomUnrollRefusalCode, message: string): RoomUnrollRefusal {
	return { kind: 'refused', reason, message };
}

/** Walk one composed edge backwards: ends swap, and a Wall's reference flips. */
function reverseEdge(edge: SpaceBoundaryEdge): SpaceBoundaryEdge {
	if (edge.kind === 'virtual') {
		return { ...edge, startJunctionId: edge.endJunctionId, endJunctionId: edge.startJunctionId };
	}
	return {
		...edge,
		direction: edge.direction === 'forward' ? 'reverse' : 'forward',
		startJunctionId: edge.endJunctionId,
		endJunctionId: edge.startJunctionId,
	};
}

/**
 * The composed cycle's signed area: positive when the Room is on the left of the
 * cycle, negative when it is on the right. Uses only the cycle's authored places.
 */
function cycleArea(
	edges: readonly SpaceBoundaryEdge[],
	points: ReadonlyMap<string, LayoutVec2>,
): number {
	let area = 0;
	for (const edge of edges) {
		const start = points.get(edge.startJunctionId);
		const end = points.get(edge.endJunctionId);
		if (start === undefined || end === undefined) return 0;
		area += start[0] * end[1] - end[0] * start[1];
	}
	return area / 2;
}

/**
 * The compiled Wall walked in the boundary's direction.
 *
 * A reversed reference needs the samples, distances, tangents and normals
 * reversed and the Openings re-based, so the development walks the Wall the way
 * the cycle does and the Room stays on `+lateral`. Nothing canonical changes:
 * this object is session-only and the document is never touched.
 */
export function roomUnrollTraversalWall(
	wall: CompiledPhysicalWall,
	direction: 'forward' | 'reverse',
): CompiledPhysicalWall {
	if (direction === 'forward') return wall;
	const samples = wallUnfoldSamples(wall);
	const length = samples.at(-1)?.distance ?? 0;
	if (!(length > 0)) return wall;
	const reversed = samples
		.map((sample) => ({
			point: sample.point,
			distance: length - sample.distance,
			tangent: [-sample.tangent[0], -sample.tangent[1]] as LayoutVec2,
			normal: [-sample.normal[0], -sample.normal[1]] as LayoutVec2,
			t: 1 - sample.t,
		}))
		.reverse();
	return {
		...wall,
		samples: reversed.map((sample) => ({
			point: sample.point,
			distance: sample.distance,
			tangent: sample.tangent,
			normal: sample.normal,
		})) as CompiledPhysicalWall['samples'],
		openings: wall.openings.map((opening) => ({
			...opening,
			offset: length - (opening.offset + opening.width),
			// An Opening's own profile is authored along its canonical local
			// station, so a reversed reference mirrors it as well: the arch
			// keeps springing from the same jamb it was placed against.
			...(opening.profileShape === undefined
				? {}
				: {
						profileShape: {
							...opening.profileShape,
							topBoundary: opening.profileShape.topBoundary
								.map(([station, rise]) => [opening.width - station, rise] as LayoutVec2)
								.reverse(),
						},
					}),
		})),
		// The Wall's own top profile is authored on canonical stations too; a
		// reversed traversal mirrors every station and keeps each top height.
		...(wall.topProfile === undefined
			? {}
			: {
					topProfile: wall.topProfile
						.map((point) => ({ distance: length - point.distance, topY: point.topY }))
						.reverse(),
				}),
		startJunctionId: wall.endJunctionId,
		endJunctionId: wall.startJunctionId,
	};
}

/** Reverse one source span into the traversal's station order. */
function reverseSpan(
	span: WallDevelopmentSourceSpan,
	length: number,
	index: number,
): WallDevelopmentSourceSpan {
	return {
		index,
		startKnotId: span.endKnotId,
		endKnotId: span.startKnotId,
		startStation: length - span.endStation,
		endStation: length - span.startStation,
		arcLength: span.arcLength,
	};
}

/** One developed Wall panel, or `null` when its development refuses. */
function buildWallPanel(input: {
	readonly layout: LayoutDocumentWallFirst;
	readonly wall: CompiledPhysicalWall;
	readonly direction: 'forward' | 'reverse';
	readonly startJunctionId: string;
	readonly endJunctionId: string;
	readonly panelIndex: number;
	readonly stripStart: number;
	readonly baseY: number;
}): RoomUnrollWallPanel | null {
	const traversal = roomUnrollTraversalWall(input.wall, input.direction);
	const samples = wallUnfoldSamples(traversal);
	if (samples.length < 2) return null;
	const length = samples.at(-1)!.distance;
	if (!(length > 0)) return null;
	// Always an OPEN development anchored at the traversal's own start. A closed
	// Wall is developed seam to seam exactly once, so there is no display cut and
	// the sheet coordinate equals the traversal station.
	const prepared = prepareWallDevelopment({
		wallId: traversal.wallId,
		samples,
		closed: false,
		anchorStation: 0,
		cutStation: null,
	});
	if (isWallDevelopmentRefusal(prepared)) return null;
	const development = prepared;
	const spans = (() => {
		const canonical = wallUnfoldSourceSpans(input.layout, traversal.wallId, length);
		if (input.direction === 'forward') return canonical;
		return canonical
			.map((span, index) => reverseSpan(span, length, canonical.length - 1 - index))
			.sort((a, b) => a.index - b.index);
	})();
	const openingBands: WallDevelopmentOpeningBand[] = traversal.openings.map((opening) => ({
		openingId: opening.openingId,
		stationStart: opening.offset,
		stationEnd: opening.offset + opening.width,
		sillHeight: opening.sillHeight,
		headHeight: opening.sillHeight + opening.height,
		...(opening.profileShape?.topBoundary ? { topBoundary: opening.profileShape.topBoundary } : {}),
		kind: opening.kind,
	}));
	// One fragment per Opening: the development is open and anchored at its own
	// start, so a void cannot cross a seam and needs no profile slicing.
	const openingHoles = openingBands.flatMap((band) => {
		const fragments = developmentOpeningFragments(
			development,
			{
				openingId: band.openingId,
				offset: band.stationStart,
				width: band.stationEnd - band.stationStart,
			},
			spans,
		);
		return fragments.fragments.map((fragment) => ({
			openingId: band.openingId,
			sheetStart: fragment.sheetStart,
			sheetEnd: fragment.sheetEnd,
			sillHeight: band.sillHeight,
			headHeight: band.headHeight,
			...(band.topBoundary === undefined ? {} : { topBoundary: band.topBoundary }),
		}));
	});
	const mesh = buildDevelopedWallMesh(development, {
		thickness: traversal.thickness,
		height: traversal.height,
		...(traversal.topProfile === undefined ? {} : { topProfile: traversal.topProfile }),
		spans,
		openings: openingHoles,
	});
	return {
		kind: 'wall',
		panelIndex: input.panelIndex,
		wallId: traversal.wallId,
		direction: input.direction,
		startJunctionId: input.startJunctionId,
		endJunctionId: input.endJunctionId,
		lengthMeters: length,
		stripStart: input.stripStart,
		stripEnd: input.stripStart + length,
		baseY: input.baseY,
		heightMeters: traversal.height,
		peakMeters:
			traversal.topProfile === undefined
				? traversal.height
				: compiledWallTopPeak(traversal.topProfile, traversal.height),
		thicknessMeters: traversal.thickness,
		development,
		mesh,
		openingBands,
		spans,
	};
}

/**
 * Build one Room's developed strip.
 *
 * Order is `composeSpaceBoundary`'s cycle rotated to start at `startWallId` (or
 * at the first boundary Wall when none is named). A Wall that is not on this
 * Room's boundary refuses rather than being silently ignored.
 */
export function buildRoomUnrollStrip(input: RoomUnrollBuildInput): RoomUnrollBuild {
	const room = input.layout.rooms.find((candidate) => candidate.id === input.roomId);
	if (room === undefined) {
		return refusal('room_missing', 'That Space is no longer in the project.');
	}
	// A Space with no Walls has nothing to develop. SP3's floor-backed Spaces
	// keep this refusal rather than inventing a boundary.
	if (room.boundary.length === 0) {
		return refusal('space_has_no_walls', 'This Space has no Walls to unroll.');
	}
	const composed = composeSpaceBoundary(input.layout, room);
	if (composed.kind === 'failed') {
		return refusal(
			'boundary_failed',
			`${room.name} has no unrollable boundary: ${composed.issue.message}.`,
		);
	}
	const junctionPointById = new Map(
		input.layout.junctions.map((junction) => [junction.id, junction.point]),
	);
	// Develop the cycle so the Room is on `+lateral`, whichever way it was stored.
	const edges =
		cycleArea(composed.edges, junctionPointById) < 0
			? [...composed.edges].reverse().map(reverseEdge)
			: composed.edges;
	const wallEdges = edges.filter((edge) => edge.kind === 'wall');
	if (wallEdges.length === 0) {
		return refusal('space_has_no_walls', 'This Space has no Walls to unroll.');
	}
	const startIndex =
		input.startWallId === undefined || input.startWallId === null
			? 0
			: edges.findIndex((edge) => edge.kind === 'wall' && edge.wallId === input.startWallId);
	if (startIndex < 0) {
		return refusal('wall_not_in_space', `That Wall is not on ${room.name}'s boundary.`);
	}
	const ordered = [...edges.slice(startIndex), ...edges.slice(0, startIndex)];
	const junctionById = junctionPointById;
	const wallById = new Map(input.geometry.walls.map((wall) => [wall.wallId, wall]));
	const panels: RoomUnrollPanel[] = [];
	let stripStart = 0;
	for (const edge of ordered) {
		if (edge.kind === 'virtual') {
			const start = junctionById.get(edge.startJunctionId);
			const end = junctionById.get(edge.endJunctionId);
			if (start === undefined || end === undefined) {
				return refusal('boundary_failed', `${room.name}'s open side has no place.`);
			}
			const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
			if (!(length > 0)) {
				return refusal('boundary_failed', `${room.name} has an open side with no length.`);
			}
			panels.push({
				kind: 'gap',
				panelIndex: panels.length,
				index: edge.index,
				startJunctionId: edge.startJunctionId,
				endJunctionId: edge.endJunctionId,
				lengthMeters: length,
				stripStart,
				stripEnd: stripStart + length,
				start: [...start] as LayoutVec2,
				end: [...end] as LayoutVec2,
			});
			stripStart += length;
			continue;
		}
		const wall = wallById.get(edge.wallId);
		if (wall === undefined) {
			return refusal('boundary_failed', `${room.name} references a Wall that is not compiled.`);
		}
		const panel = buildWallPanel({
			layout: input.layout,
			wall,
			direction: edge.direction,
			startJunctionId: edge.startJunctionId,
			endJunctionId: edge.endJunctionId,
			panelIndex: panels.length,
			stripStart,
			baseY: input.baseYOf(wall.wallId),
		});
		if (panel === null) {
			return refusal('development_failed', `${room.name}'s Wall could not be developed.`);
		}
		panels.push(panel);
		stripStart += panel.lengthMeters;
	}
	// The frame comes from the first wall panel: the strip begins exactly where
	// that Wall begins and runs along its traversal tangent.
	const first = panels.find((panel): panel is RoomUnrollWallPanel => panel.kind === 'wall');
	if (first === undefined) {
		return refusal('space_has_no_walls', 'This Space has no Walls to unroll.');
	}
	const traversalSamples = wallUnfoldSamples(
		roomUnrollTraversalWall(wallById.get(first.wallId)!, first.direction),
	);
	const origin = traversalSamples[0]?.point ?? [0, 0];
	const direction = traversalSamples[0]?.tangent ?? [1, 0];
	const directionLength = Math.hypot(direction[0], direction[1]) || 1;
	const unitDirection: LayoutVec2 = [
		direction[0] / directionLength,
		direction[1] / directionLength,
	];
	const lateral: LayoutVec2 = [-unitDirection[1], unitDirection[0]];
	let minY = Number.POSITIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const panel of panels) {
		if (panel.kind !== 'wall') continue;
		minY = Math.min(minY, panel.baseY);
		maxY = Math.max(maxY, panel.baseY + panel.peakMeters);
	}
	return {
		roomId: room.id,
		roomName: room.name,
		panels,
		frame: {
			origin: [...origin] as LayoutVec2,
			direction: unitDirection,
			lateral,
		},
		startWallId: first.wallId,
		lengthMeters: stripStart,
		minY: Number.isFinite(minY) ? minY : 0,
		maxY: Number.isFinite(maxY) ? maxY : 0,
		wallIds: panels
			.filter((panel): panel is RoomUnrollWallPanel => panel.kind === 'wall')
			.map((panel) => panel.wallId),
	};
}

/** Whether a built value is the strip, narrowing the union. */
export function isRoomUnrollStrip(value: RoomUnrollBuild): value is RoomUnrollStrip {
	return 'panels' in value;
}

/**
 * SL1–SL3 performance fixtures (research probe, not a product fixture).
 *
 * Five representative workloads for the Slice family:
 *
 * - `common`      6 × 5 room grid, doors and windows, floor and overhead Regions.
 * - `dense`       9 × 9 room grid: 144 Walls, 225 compiled sources.
 * - `curved`      6 × 5 grid with a third of its Walls bent into cubic chains.
 * - `oblique`     the 6 × 5 grid rotated 20°, so most Walls cross the cut at 20°.
 * - `wide`        30 × 3 gallery, cut along its 240 m length.
 *
 * Every document is wall-first and compiles without blocking issues.
 */
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import {
	createEmptyWallFirstLayoutDocument,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import type { SectionParameters } from '@portfolio/layout-core/world';

export type SlFixture = {
	readonly name: string;
	readonly document: LayoutDocumentWallFirst;
	readonly cut: SectionParameters;
	/** Human-readable description of the workload. */
	readonly note: string;
};

type GridOptions = {
	readonly name: string;
	readonly note: string;
	readonly columns: number;
	readonly rows: number;
	readonly cellMeters: number;
	/** Rotate the whole plan about its centre, in radians. */
	readonly rotateRadians?: number;
	/** Cells whose floor gets a Region, by index modulo. */
	readonly floorRegionEvery?: number;
	/** Cells whose top gets a gable overhead Region, by index modulo. */
	readonly roofRegionEvery?: number;
	/** Walls bent to cubic chains, by index modulo. */
	readonly curveEvery?: number;
	/** Doors, by wall index modulo. */
	readonly doorEvery?: number;
	/** Windows, by wall index modulo. */
	readonly windowEvery?: number;
	readonly thickness?: number;
	readonly height?: number;
};

function rotate(point: LayoutVec2, centre: LayoutVec2, radians: number): LayoutVec2 {
	if (radians === 0) return [point[0], point[1]];
	const cos = Math.cos(radians);
	const sin = Math.sin(radians);
	const x = point[0] - centre[0];
	const z = point[1] - centre[1];
	return [centre[0] + x * cos - z * sin, centre[1] + x * sin + z * cos];
}

/** A cubic chain through one bend point, with a smooth-ish control pair. */
function bentCenterline(
	start: LayoutVec2,
	end: LayoutVec2,
	bulge: number,
	knotId: string,
): LayoutDocumentWallFirst['walls'][number]['centerline'] {
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	const length = Math.hypot(dx, dz);
	if (!(length > 0)) return { kind: 'line' };
	const nx = -dz / length;
	const nz = dx / length;
	const knot: LayoutVec2 = [
		(start[0] + end[0]) / 2 + nx * bulge,
		(start[1] + end[1]) / 2 + nz * bulge,
	];
	const tangentX = dx / length;
	const tangentZ = dz / length;
	const handle = length * 0.2;
	return {
		kind: 'cubic-chain',
		knots: [{ id: knotId, point: knot }],
		spans: [
			{
				handleOut: [start[0] + tangentX * handle + nx * bulge * 0.4, start[1] + tangentZ * handle + nz * bulge * 0.4],
				handleIn: [knot[0] - tangentX * handle + nx * bulge * 0.4, knot[1] - tangentZ * handle + nz * bulge * 0.4],
			},
			{
				handleOut: [knot[0] + tangentX * handle - nx * bulge * 0.4, knot[1] + tangentZ * handle - nz * bulge * 0.4],
				handleIn: [end[0] - tangentX * handle - nx * bulge * 0.4, end[1] - tangentZ * handle - nz * bulge * 0.4],
			},
		],
	};
}

function gridDocument(options: GridOptions): LayoutDocumentWallFirst {
	const base = createEmptyWallFirstLayoutDocument();
	const {
		columns,
		rows,
		cellMeters: cell,
		rotateRadians = 0,
		floorRegionEvery,
		roofRegionEvery,
		curveEvery,
		doorEvery = 3,
		windowEvery = 4,
		thickness = 0.2,
		height = 3,
	} = options;
	const centre: LayoutVec2 = [(columns * cell) / 2, (rows * cell) / 2];
	const at = (column: number, row: number): LayoutVec2 =>
		rotate([column * cell, row * cell], centre, rotateRadians);

	const junctions: LayoutDocumentWallFirst['junctions'] = [];
	for (let row = 0; row <= rows; row += 1) {
		for (let column = 0; column <= columns; column += 1) {
			junctions.push({ id: `j-${row}-${column}`, point: at(column, row) });
		}
	}

	const walls: LayoutDocumentWallFirst['walls'] = [];
	const openings: LayoutDocumentWallFirst['openings'] = [];
	let wallIndex = 0;
	const addWall = (id: string, start: string, end: string): void => {
		const startPoint = junctions.find((junction) => junction.id === start)!.point;
		const endPoint = junctions.find((junction) => junction.id === end)!.point;
		const bent = curveEvery !== undefined && wallIndex % curveEvery === 0;
		walls.push({
			levelId: 'floor',
			id,
			startJunctionId: start,
			endJunctionId: end,
			thickness,
			height,
			top:
				wallIndex % 11 === 0
					? { kind: 'slope' as const, startRise: 0, endRise: 0.8 }
					: { kind: 'level' as const },
			centerline: bent
				? bentCenterline(startPoint, endPoint, wallIndex % 2 === 0 ? 0.35 : -0.35, `${id}:knot`)
				: { kind: 'line' as const },
		});
		const span = Math.hypot(endPoint[0] - startPoint[0], endPoint[1] - startPoint[1]);
		if (span > 4 && wallIndex % doorEvery === 0) {
			openings.push({
				id: `door-${id}`,
				wallId: id,
				kind: 'door',
				offset: 1,
				width: 0.9,
				height: 2.1,
				sillHeight: 0,
				profile: 'rectangular',
			});
		} else if (span > 4 && wallIndex % windowEvery === 0) {
			openings.push({
				id: `window-${id}`,
				wallId: id,
				kind: 'window',
				offset: 1.4,
				width: 1.4,
				height: 1.2,
				sillHeight: 0.9,
				profile: wallIndex % 2 === 0 ? 'arched' : 'rectangular',
			});
		}
		wallIndex += 1;
	};

	for (let row = 0; row <= rows; row += 1) {
		for (let column = 0; column < columns; column += 1) {
			addWall(`h-${row}-${column}`, `j-${row}-${column}`, `j-${row}-${column + 1}`);
		}
	}
	for (let row = 0; row < rows; row += 1) {
		for (let column = 0; column <= columns; column += 1) {
			addWall(`v-${row}-${column}`, `j-${row}-${column}`, `j-${row + 1}-${column}`);
		}
	}

	const rooms: LayoutDocumentWallFirst['rooms'] = [];
	for (let row = 0; row < rows; row += 1) {
		for (let column = 0; column < columns; column += 1) {
			rooms.push({
				id: `room-${row}-${column}`,
				name: `Room ${row}-${column}`,
				boundary: [
					{ wallId: `h-${row}-${column}`, direction: 'forward' },
					{ wallId: `v-${row}-${column + 1}`, direction: 'forward' },
					{ wallId: `h-${row + 1}-${column}`, direction: 'reverse' },
					{ wallId: `v-${row}-${column}`, direction: 'reverse' },
				],
				virtualEdges: [],
				overhead: 'closed',
			});
		}
	}

	const regions: LayoutDocumentWallFirst['regions'] = [];
	const inset = 0.55;
	for (let row = 0; row < rows; row += 1) {
		for (let column = 0; column < columns; column += 1) {
			const index = row * columns + column;
			const footprint = (shrink: number): LayoutVec2[] => {
				const a = at(column, row);
				const b = at(column + 1, row);
				const c = at(column + 1, row + 1);
				const d = at(column, row + 1);
				const mix = (p: LayoutVec2, q: LayoutVec2, t: number): LayoutVec2 => [
					p[0] + (q[0] - p[0]) * t,
					p[1] + (q[1] - p[1]) * t,
				];
				void shrink;
				return [mix(a, b, 0.1), mix(b, c, 0.1), mix(c, d, 0.1), mix(d, a, 0.1)];
			};
			if (floorRegionEvery !== undefined && index % floorRegionEvery === 0) {
				regions.push({
					id: `floor-${row}-${column}`,
					role: 'floor',
					footprint: { kind: 'polygon', points: footprint(inset) },
					elevation: 0.02,
					thickness: 0.08,
					form: { kind: 'flat' },
					intendedGaps: [],
				});
			}
			if (roofRegionEvery !== undefined && index % roofRegionEvery === 0) {
				regions.push({
					id: `roof-${row}-${column}`,
					role: 'overhead',
					footprint: { kind: 'polygon', points: footprint(inset) },
					elevation: height + 0.05,
					thickness: 0.18,
					form: {
						kind: 'gable',
						rise: 1.1,
						azimuth: index % 2 === 0 ? 0 : Math.PI / 2,
						ridgeOffset: 0,
					},
					intendedGaps: [],
				});
			}
		}
	}

	return {
		...base,
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		junctions,
		walls,
		openings,
		rooms,
		regions,
	};
}

function crossCut(options: GridOptions): SectionParameters {
	const xMax = options.columns * options.cellMeters;
	const zMax = options.rows * options.cellMeters;
	const centre: LayoutVec2 = [xMax / 2, zMax / 2];
	const origin = rotate([xMax / 2, 0], centre, options.rotateRadians ?? 0);
	const along: LayoutVec2 = rotate([0, 1], [0, 0], options.rotateRadians ?? 0);
	const normal: LayoutVec2 = rotate([1, 0], [0, 0], options.rotateRadians ?? 0);
	return {
		origin,
		along,
		normal,
		halfLength: Math.hypot(xMax, zMax) / 2 + options.cellMeters,
		depthMeters: Math.hypot(xMax, zMax) / 2 + options.cellMeters,
		datumMeters: 0,
		sourceKindFilter: null,
		reveal: [],
	};
}

function longCut(options: GridOptions): SectionParameters {
	const xMax = options.columns * options.cellMeters;
	const zMax = options.rows * options.cellMeters;
	return {
		origin: [0, zMax / 2],
		along: [1, 0],
		normal: [0, 1],
		halfLength: xMax + 1,
		depthMeters: zMax / 2 + 1,
		datumMeters: 0,
		sourceKindFilter: null,
		reveal: [],
	};
}

const COMMON: GridOptions = {
	name: 'common',
	note: '6 × 5 rooms, 30 Spaces, doors/windows, floor and gable overhead Regions',
	columns: 6,
	rows: 5,
	cellMeters: 5,
	floorRegionEvery: 4,
	roofRegionEvery: 5,
	doorEvery: 3,
	windowEvery: 4,
};

const DENSE: GridOptions = {
	name: 'dense',
	note: '9 × 9 rooms, 144 Walls, 225 compiled sources',
	columns: 9,
	rows: 9,
	cellMeters: 4,
	floorRegionEvery: 3,
	roofRegionEvery: 4,
	doorEvery: 2,
	windowEvery: 3,
};

const CURVED: GridOptions = {
	name: 'curved',
	note: '6 × 5 rooms with every third Wall bent into a cubic chain',
	columns: 6,
	rows: 5,
	cellMeters: 5,
	curveEvery: 3,
	floorRegionEvery: 4,
	roofRegionEvery: 6,
	doorEvery: 3,
	windowEvery: 4,
};

const OBLIQUE: GridOptions = {
	name: 'oblique',
	note: '6 × 5 rooms rotated 20°, so most Walls meet the cut at 20°–70°',
	columns: 6,
	rows: 5,
	cellMeters: 5,
	rotateRadians: Math.PI / 9,
	floorRegionEvery: 4,
	roofRegionEvery: 5,
	doorEvery: 3,
	windowEvery: 4,
};

const WIDE: GridOptions = {
	name: 'wide',
	note: '30 × 3 gallery, cut along its 240 m length: a wide sheet over a long building',
	columns: 30,
	rows: 3,
	cellMeters: 8,
	floorRegionEvery: 6,
	roofRegionEvery: 7,
	doorEvery: 4,
	windowEvery: 5,
};

export function slFixtures(): readonly SlFixture[] {
	return [
		{
			name: COMMON.name,
			document: gridDocument(COMMON),
			cut: crossCut(COMMON),
			note: COMMON.note,
		},
		{
			name: DENSE.name,
			document: gridDocument(DENSE),
			cut: crossCut(DENSE),
			note: DENSE.note,
		},
		{
			name: CURVED.name,
			document: gridDocument(CURVED),
			cut: crossCut(CURVED),
			note: CURVED.note,
		},
		{
			name: OBLIQUE.name,
			document: gridDocument(OBLIQUE),
			cut: crossCut(OBLIQUE),
			note: OBLIQUE.note,
		},
		{
			name: WIDE.name,
			document: gridDocument(WIDE),
			cut: longCut(WIDE),
			note: WIDE.note,
		},
	];
}

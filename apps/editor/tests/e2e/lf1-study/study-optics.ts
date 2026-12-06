/**
 * LF1 · what the Study's own source says light should do.
 *
 * Pure analysis of the recipe's saved source, kept apart from any renderer so a
 * reviewer can read the expected optics before reading a frame:
 *
 *  - the Window's real aperture in the world, from the Layout wall, thickness and
 *    Opening (`offset` is the near edge measured from the Wall start);
 *  - whether the Shutter, parked and closed, covers that aperture;
 *  - where the selected Sky's Sun enters through the aperture and lands on the
 *    floor, and whether the separate Doorway could admit that beam;
 *  - where each saved View would see that receiver (and the lamp).
 *
 * A pinhole projection with the View's vertical FOV and the Stage canvas aspect
 * is an approximation for locating regions, never a measurement of a frame.
 */
import type { LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { skyBodyAt, skyDirection } from '../../../src/lib/render/sky-time';
import { skyFromPreset } from '@portfolio/project-model/units';
import { STUDY_IDS, STUDY_SHUTTER, STUDY_SKY, STUDY_VIEW_POSES } from './study-recipe';

export type Vec3 = readonly [number, number, number];
export type Interval = readonly [number, number];

/** The Preview canvas is the 1400 × 900 viewport; captured frames keep its top 720 px. */
export const CANVAS = { width: 1400, height: 900, frameHeight: 720 } as const;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
	const length = Math.hypot(a[0], a[1], a[2]);
	return [a[0] / length, a[1] / length, a[2] / length];
};

function junctionPoint(layout: LayoutDocumentFields, id: string): [number, number] {
	const junction = layout.junctions.find((candidate) => candidate.id === id);
	if (junction === undefined) throw new Error(`LF1 optics: no junction ${id}`);
	return [junction.point[0], junction.point[1]];
}

/** One Opening in its host Wall's world frame. */
export type OpeningAperture = {
	readonly id: string;
	/** Unit direction along the Wall (plan x, z). */
	readonly along: readonly [number, number];
	/** Unit plan normal pointing into the Room. */
	readonly inward: readonly [number, number];
	/** Wall centreline point at the Wall start (plan x, z). */
	readonly start: readonly [number, number];
	readonly thickness: number;
	/** Distances along the Wall, from its start. */
	readonly span: Interval;
	readonly heightSpan: Interval;
	/** Plan coordinate of the interior and exterior faces along `inward`. */
	readonly innerFace: number;
	readonly outerFace: number;
};

export function openingAperture(layout: LayoutDocumentFields, openingId: string): OpeningAperture {
	const opening = layout.openings.find((candidate) => candidate.id === openingId);
	if (opening === undefined) throw new Error(`LF1 optics: no Opening ${openingId}`);
	const wall = layout.walls.find((candidate) => candidate.id === opening.wallId);
	if (wall === undefined) throw new Error(`LF1 optics: no Wall ${opening.wallId}`);
	const a = junctionPoint(layout, wall.startJunctionId);
	const b = junctionPoint(layout, wall.endJunctionId);
	const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
	const along: [number, number] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
	// The Room's centroid decides which normal faces into the Room.
	const points = layout.junctions.map((junction) => junction.point);
	const centroid = [
		points.reduce((sum, point) => sum + point[0], 0) / points.length,
		points.reduce((sum, point) => sum + point[1], 0) / points.length,
	] as const;
	let inward: [number, number] = [-along[1], along[0]];
	if ((centroid[0] - a[0]) * inward[0] + (centroid[1] - a[1]) * inward[1] < 0) {
		inward = [along[1], -along[0]];
	}
	const base = a[0] * inward[0] + a[1] * inward[1];
	return {
		id: openingId,
		along,
		inward,
		start: a,
		thickness: wall.thickness,
		span: [opening.offset, opening.offset + opening.width],
		heightSpan: [opening.sillHeight, opening.sillHeight + opening.height],
		innerFace: base + wall.thickness / 2,
		outerFace: base - wall.thickness / 2,
	};
}

const alongPoint = (aperture: OpeningAperture, s: number, y: number, face: number): Vec3 => {
	// A world point at distance `s` along the Wall, height `y`, `face` along `inward`.
	const base = aperture.start[0] * aperture.inward[0] + aperture.start[1] * aperture.inward[1];
	const lateral = face - base;
	return [
		aperture.start[0] + aperture.along[0] * s + aperture.inward[0] * lateral,
		y,
		aperture.start[1] + aperture.along[1] * s + aperture.inward[1] * lateral,
	];
};

export type Box = { readonly min: Vec3; readonly max: Vec3 };

/** The Shutter's axis-aligned bounds at a pivot (its rotation is zero). */
export function shutterBox(centre: readonly [number, number, number]): Box {
	const { width, height, depth } = STUDY_SHUTTER.size;
	// The recipe maps width -> world z and depth -> world x.
	const half: Vec3 = [depth / 2, height / 2, width / 2];
	return {
		min: [centre[0] - half[0], centre[1] - half[1], centre[2] - half[2]],
		max: [centre[0] + half[0], centre[1] + half[1], centre[2] + half[2]],
	};
}

export type ShutterCoverage = {
	/** Margin by which the panel's extent exceeds the aperture on each side (m); >0 covers. */
	readonly alongMargin: Interval;
	readonly heightMargin: Interval;
	/** Gap between the panel's near face and the Window's interior face (m); >0 is clear of the Wall. */
	readonly clearanceFromInnerFace: number;
	readonly covers: boolean;
};

export function shutterCoverage(aperture: OpeningAperture, box: Box): ShutterCoverage {
	// The panel is axis aligned and the host Wall runs along world z in this recipe.
	if (Math.abs(aperture.along[0]) > 1e-9) throw new Error('LF1 optics: expected a Wall along z');
	const sign = aperture.along[1];
	const lo = Math.min(...[box.min[2], box.max[2]].map((z) => (z - aperture.start[1]) * sign));
	const hi = Math.max(...[box.min[2], box.max[2]].map((z) => (z - aperture.start[1]) * sign));
	const alongMargin: Interval = [aperture.span[0] - lo, hi - aperture.span[1]];
	const heightMargin: Interval = [
		aperture.heightSpan[0] - box.min[1],
		box.max[1] - aperture.heightSpan[1],
	];
	// The panel's wall-side face against the Window's interior face, along `inward`.
	const corners: (readonly [number, number])[] = [
		[box.min[0], box.min[2]],
		[box.min[0], box.max[2]],
		[box.max[0], box.min[2]],
		[box.max[0], box.max[2]],
	];
	const coordinates = corners.map(([x, z]) => x * aperture.inward[0] + z * aperture.inward[1]);
	return {
		alongMargin,
		heightMargin,
		clearanceFromInnerFace: Math.min(...coordinates) - aperture.innerFace,
		covers:
			alongMargin[0] > 0 && alongMargin[1] > 0 && heightMargin[0] > 0 && heightMargin[1] > 0,
	};
}

/** Does `box` lie within the Room's plan hull and under its closed overhead? */
export function boxInsideRoom(layout: LayoutDocumentFields, box: Box, wallHeight = 3): boolean {
	const xs = layout.junctions.map((junction) => junction.point[0]);
	const zs = layout.junctions.map((junction) => junction.point[1]);
	const inset = Math.max(...layout.walls.map((wall) => wall.thickness)) / 2;
	return (
		box.min[0] >= Math.min(...xs) + inset &&
		box.max[0] <= Math.max(...xs) - inset &&
		box.min[2] >= Math.min(...zs) + inset &&
		box.max[2] <= Math.max(...zs) - inset &&
		box.min[1] >= 0 &&
		box.max[1] <= wallHeight
	);
}

export type SunPatch = {
	readonly azimuth: number;
	readonly elevation: number;
	/** Unit vector from the room toward the Sun. */
	readonly toSun: Vec3;
	/** Floor receiver the beam through the Window lights, as plan bounds. */
	readonly floor: { readonly x: Interval; readonly z: Interval };
	/** True when every landing point is inside the Room's plan hull. */
	readonly insideRoom: boolean;
};

/**
 * The beam that passes through both faces of the Window aperture. The rounded
 * head is conservatively taken as its bounding rectangle, so this is the upper
 * bound of the lit footprint.
 */
export function sunPatch(layout: LayoutDocumentFields, aperture: OpeningAperture): SunPatch {
	const sky = skyFromPreset(STUDY_SKY.preset, STUDY_SKY.heading);
	const body = skyBodyAt(sky.time, sky.heading, sky.arcHeight);
	const toSun = skyDirection(body.az, body.el) as Vec3;
	const travel: Vec3 = [-toSun[0], -toSun[1], -toSun[2]];
	const steps = 40;
	let x0 = Infinity;
	let x1 = -Infinity;
	let z0 = Infinity;
	let z1 = -Infinity;
	const xs = layout.junctions.map((junction) => junction.point[0]);
	const zs = layout.junctions.map((junction) => junction.point[1]);
	let inside = true;
	for (let i = 0; i <= steps; i += 1) {
		for (let j = 0; j <= steps; j += 1) {
			const s = aperture.span[0] + ((aperture.span[1] - aperture.span[0]) * i) / steps;
			const y = aperture.heightSpan[0] + ((aperture.heightSpan[1] - aperture.heightSpan[0]) * j) / steps;
			const outer = alongPoint(aperture, s, y, aperture.outerFace);
			const crossing = travel[0] * aperture.inward[0] + travel[2] * aperture.inward[1];
			if (travel[1] >= 0 || crossing <= 0) continue;
			// Ray from the outer-face sample along the travel direction.
			const toInner = (aperture.innerFace - aperture.outerFace) / crossing;
			const innerPoint: Vec3 = [outer[0] + travel[0] * toInner, outer[1] + travel[1] * toInner, outer[2] + travel[2] * toInner];
			// Must clear the interior face's aperture too.
			const sInner = (innerPoint[0] - aperture.start[0]) * aperture.along[0] + (innerPoint[2] - aperture.start[1]) * aperture.along[1];
			if (innerPoint[1] < aperture.heightSpan[0] || innerPoint[1] > aperture.heightSpan[1]) continue;
			if (sInner < aperture.span[0] || sInner > aperture.span[1]) continue;
			const toFloor = -innerPoint[1] / travel[1];
			const land: Vec3 = [innerPoint[0] + travel[0] * toFloor, 0, innerPoint[2] + travel[2] * toFloor];
			x0 = Math.min(x0, land[0]);
			x1 = Math.max(x1, land[0]);
			z0 = Math.min(z0, land[2]);
			z1 = Math.max(z1, land[2]);
			if (land[0] < Math.min(...xs) || land[0] > Math.max(...xs) || land[2] < Math.min(...zs) || land[2] > Math.max(...zs)) inside = false;
		}
	}
	return { azimuth: body.az, elevation: body.el, toSun, floor: { x: [x0, x1], z: [z0, z1] }, insideRoom: inside };
}

/** Can the Sun's direct beam enter through this Opening at all? (it must face the Sun) */
export function openingFacesSun(aperture: OpeningAperture, toSun: Vec3): boolean {
	// The outward normal is -inward in plan; direct light needs a positive component toward the Sun.
	return toSun[0] * -aperture.inward[0] + toSun[2] * -aperture.inward[1] > 1e-9;
}

/* ---------- View projection ---------- */

export type ViewKey = keyof typeof STUDY_VIEW_POSES;

export function project(view: ViewKey, point: Vec3): [number, number] | null {
	const pose = STUDY_VIEW_POSES[view];
	const eye = pose.eye as Vec3;
	const forward = unit(sub(pose.target as Vec3, eye));
	const right = unit(cross(forward, [0, 1, 0]));
	const up = cross(right, forward);
	const d = sub(point, eye);
	const depth = dot(d, forward);
	if (depth <= 0) return null;
	const tangent = Math.tan((pose.fov * Math.PI) / 360);
	const x = dot(d, right) / depth / (tangent * (CANVAS.width / CANVAS.height));
	const y = dot(d, up) / depth / tangent;
	return [Math.round(((x + 1) / 2) * CANVAS.width), Math.round(((1 - y) / 2) * CANVAS.height)];
}

export type Polygon = readonly (readonly [number, number])[];

export function projectQuad(view: ViewKey, corners: readonly Vec3[]): Polygon | null {
	const points = corners.map((corner) => project(view, corner));
	return points.every((point) => point !== null) ? (points as Polygon) : null;
}

export const polygonInFrame = (polygon: Polygon): boolean =>
	polygon.every(([x, y]) => x >= 0 && x <= CANVAS.width && y >= 0 && y <= CANVAS.frameHeight);

const floorQuad = (x: Interval, z: Interval): Vec3[] => [
	[x[0], 0, z[0]],
	[x[1], 0, z[0]],
	[x[1], 0, z[1]],
	[x[0], 0, z[1]],
];

/** Everything the witness needs, as plain data. */
export function studyOpticsFacts(layout: LayoutDocumentFields) {
	const window = openingAperture(layout, STUDY_IDS.window);
	const door = openingAperture(layout, STUDY_IDS.door);
	const patch = sunPatch(layout, window);
	// A floor strip beside the beam (toward the near end Wall, same distance from the Window
	// face) that the Sun cannot reach through the aperture.
	const controlZ: Interval = [window.start[1] + window.span[0] - 0.85, window.start[1] + window.span[0] - 0.15];
	const controlFloor = { x: patch.floor.x, z: controlZ };
	const open = shutterBox(STUDY_SHUTTER.open);
	const closed = shutterBox(STUDY_SHUTTER.closed);
	return {
		window,
		door,
		sun: { azimuth: patch.azimuth, elevation: patch.elevation, toSun: patch.toSun },
		doorwayAdmitsSunBeam: openingFacesSun(door, patch.toSun),
		sunPatchFloor: patch.floor,
		controlFloor,
		shutter: {
			closedCentreZ: STUDY_SHUTTER.closed[2],
			closedBox: closed,
			openBox: open,
			closedCoverage: shutterCoverage(window, closed),
			openCoverage: shutterCoverage(window, open),
			openInsideRoom: boxInsideRoom(layout, open),
			closedInsideRoom: boxInsideRoom(layout, closed),
		},
		view1: {
			patch: projectQuad('doorway', floorQuad(patch.floor.x, patch.floor.z)),
			control: projectQuad('doorway', floorQuad(controlFloor.x, controlFloor.z)),
			// The Window's interior-face aperture rectangle (the rounded head sits inside it).
			window: projectQuad('doorway', [
				alongPoint(window, window.span[0], window.heightSpan[0], window.innerFace),
				alongPoint(window, window.span[1], window.heightSpan[0], window.innerFace),
				alongPoint(window, window.span[1], window.heightSpan[1], window.innerFace),
				alongPoint(window, window.span[0], window.heightSpan[1], window.innerFace),
			]),
		},
		view3: {
			// A screen box around the hanging lamp body and its emitter.
			lamp: lampRegion(),
		},
	};
}

function lampRegion(): Polygon | null {
	const top = project('artwork', [1.6, 3.0, 0.95]);
	const bottom = project('artwork', [1.6, 2.2, 0.94]);
	if (top === null || bottom === null) return null;
	const x = Math.round((top[0] + bottom[0]) / 2);
	const y0 = top[1] + 15;
	const y1 = bottom[1] + 40;
	return [
		[x - 80, y0],
		[x + 80, y0],
		[x + 80, y1],
		[x - 80, y1],
	];
}

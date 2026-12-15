/**
 * D3 fixtures: an interior room whose only sky path is a real opening.
 *
 * Every wall is an ordinary Three plane with its normal pointing into the room.
 * The opening is a genuine gap between four front-wall panels — there is no
 * aperture surface to hit and no emissive substitute. The aperture record is
 * attached to one panel's geometry as plain data, exactly as the Layout wall
 * representation attaches it, so capture carries it without any test-only path.
 */
import {
	FrontSide,
	Group,
	Mesh,
	MeshLambertMaterial,
	PlaneGeometry,
	Shape,
	ShapeGeometry,
	Vector3,
} from 'three';
import type { OpticalAperture } from '$lib/render/optics/types';
import type { Vec3 } from '$lib/render/atmosphere/types';

export function matte(color = [0.6, 0.6, 0.6]): MeshLambertMaterial {
	const material = new MeshLambertMaterial({ side: FrontSide });
	material.color.setRGB(color[0]!, color[1]!, color[2]!);
	return material;
}

/** A plane of `width × height` centred at `center`, facing `normal`. */
export function panel(
	center: Vec3,
	normal: Vec3,
	width: number,
	height: number,
	material: MeshLambertMaterial,
) {
	const mesh = new Mesh(new PlaneGeometry(width, height), material);
	mesh.position.set(...center);
	mesh.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(...normal).normalize());
	return mesh;
}

export type RoomOpening = {
	/** Centre x on the front wall, metres. */
	x: number;
	/** Sill height, metres. */
	sill: number;
	width: number;
	height: number;
};

/**
 * A closed box (`width × height × depth`) with rectangular openings in the
 * z = 0 wall. `apertures` is the union of the openings used for the gap; each
 * opening record is centred on its own rectangle. Overlapping records are
 * allowed: the union is open and both proposals cover the shared region.
 */
export function roomWithOpenings(
	size: Vec3,
	openings: readonly RoomOpening[],
	material: MeshLambertMaterial,
	apertures: readonly OpticalAperture[],
) {
	const [width, height, depth] = size;
	const root = new Group();
	const group = new Group();
	root.add(group);
	// Floor, ceiling, left, right, back.
	group.add(panel([width / 2, 0, depth / 2], [0, 1, 0], width, depth, material));
	group.add(panel([width / 2, height, depth / 2], [0, -1, 0], width, depth, material));
	group.add(panel([0, height / 2, depth / 2], [1, 0, 0], depth, height, material));
	group.add(panel([width, height / 2, depth / 2], [-1, 0, 0], depth, height, material));
	group.add(panel([width / 2, height / 2, depth], [0, 0, -1], width, height, material));
	// Front wall, split around the union of the openings' x spans and the
	// highest opening top. Openings are assumed sorted and non-touching in x.
	const sorted = [...openings].sort((a, b) => a.x - b.x);
	let cursor = 0;
	for (const opening of sorted) {
		const left = opening.x - opening.width / 2;
		const right = opening.x + opening.width / 2;
		if (left > cursor)
			group.add(
				panel([(cursor + left) / 2, height / 2, 0], [0, 0, 1], left - cursor, height, material),
			);
		// Below and above every opening rectangle; overlapping openings keep the
		// full union open because each span is cut from the same wall.
		if (opening.sill > 0)
			group.add(
				panel([opening.x, opening.sill / 2, 0], [0, 0, 1], opening.width, opening.sill, material),
			);
		const top = opening.sill + opening.height;
		if (top < height)
			group.add(
				panel(
					[opening.x, (top + height) / 2, 0],
					[0, 0, 1],
					opening.width,
					height - top,
					material,
				),
			);
		cursor = Math.max(cursor, right);
	}
	if (cursor < width)
		group.add(
			panel([(cursor + width) / 2, height / 2, 0], [0, 0, 1], width - cursor, height, material),
		);
	// The aperture data rides on the first front-wall panel (or the group's
	// first child when a full-width opening leaves no panel). Capture reads it
	// per occurrence and never requires the host mesh to be special.
	const carrier = group.children[group.children.length - 1] as Mesh;
	(carrier.geometry.userData as { opticalApertures?: readonly OpticalAperture[] }).opticalApertures =
		apertures;
	return root;
}

/** One rectangular opening record in the z = 0 plane. */
export function openingRecord(
	id: string,
	x: number,
	sill: number,
	width: number,
	height: number,
): OpticalAperture {
	return {
		id,
		center: [x, sill + height / 2, 0],
		tangent: [1, 0, 0],
		normal: [0, 0, 1],
		width,
		height,
		profile: null,
	};
}

/**
 * A gable opening: the bottom half is the clear rectangle, the top half a
 * triangle from both jambs to the apex. The profile is the authored top boundary
 * in centred metres, exactly what `wallApertures` emits.
 */
export function gableRecord(
	id: string,
	x: number,
	sill: number,
	width: number,
	height: number,
): OpticalAperture {
	return {
		id,
		center: [x, sill + height / 2, 0],
		tangent: [1, 0, 0],
		normal: [0, 0, 1],
		width,
		height,
		profile: [
			[-width / 2, 0],
			[0, height / 2],
			[width / 2, 0],
		],
	};
}

/**
 * A real gable opening: the rectangular hole is reduced by two physical wall
 * triangles on the interior face. Rays that pass through the gable see sky;
 * rays that hit a triangle hit a real wall patch and contribute its exitance.
 * The aperture record is only a proposal and never blocks or transmits.
 */
export function gableRoom(
	size: Vec3,
	opening: RoomOpening,
	material: MeshLambertMaterial,
	id = 'gable/opening',
) {
	const root = roomWithOpenings(size, [opening], material, [
		gableRecord(id, opening.x, opening.sill, opening.width, opening.height),
	]);
	const top = opening.sill + opening.height;
	const spring = opening.sill + opening.height / 2;
	const left = opening.x - opening.width / 2;
	const right = opening.x + opening.width / 2;
	const triangle = (a: [number, number], b: [number, number], c: [number, number]) => {
		const shape = new Shape();
		shape.moveTo(...a);
		shape.lineTo(...b);
		shape.lineTo(...c);
		shape.closePath();
		const mesh = new Mesh(new ShapeGeometry(shape), material);
		// A tiny interior offset keeps the cover in front of the wall plane and
		// makes it the first physical hit for an interior ray.
		mesh.position.z = 1e-4;
		return mesh;
	};
	root.add(triangle([left, top], [opening.x, top], [left, spring]));
	root.add(triangle([opening.x, top], [right, top], [right, spring]));
	return root;
}

/** A larger interior with four openings, a screen and two partitions. */
export function hallRoom(material: MeshLambertMaterial) {
	const size: Vec3 = [6, 3.2, 9];
	const openings: RoomOpening[] = [
		{ x: 1.1, sill: 1, width: 0.8, height: 1.1 },
		{ x: 2.7, sill: 1, width: 0.7, height: 1.3 },
		{ x: 4.1, sill: 1, width: 0.9, height: 1.1 },
		{ x: 5.0, sill: 1, width: 0.5, height: 0.9 },
	];
	const apertures = openings.map((opening, index) =>
		openingRecord(`hall/window-${index}`, opening.x, opening.sill, opening.width, opening.height),
	);
	const root = roomWithOpenings(size, openings, material, apertures);
	// A screen in front of the third opening and two free-standing partitions
	// make the first crossings and the wall hits genuinely architectural.
	root.add(panel([4.1, 1.55, 1.4], [0, 0, 1], 1.5, 2.2, material));
	root.add(panel([1.8, 1.5, 5.2], [0, 0, -1], 2.4, 3, material));
	root.add(panel([4.4, 1.5, 6.6], [0, 0, 1], 2.2, 3, material));
	return { root, size, openings };
}

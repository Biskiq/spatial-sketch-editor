/**
 * D3 fixtures: an interior room whose only sky path is a real opening.
 *
 * Every wall is an ordinary Three plane with its normal pointing into the room.
 * The opening is a genuine gap between four front-wall panels — there is no
 * aperture surface to hit and no emissive substitute. The aperture record is
 * attached to one panel's geometry as plain data, exactly as the Layout wall
 * representation attaches it, so capture carries it without any test-only path.
 */
import { FrontSide, Group, Mesh, MeshLambertMaterial, PlaneGeometry, Vector3 } from 'three';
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

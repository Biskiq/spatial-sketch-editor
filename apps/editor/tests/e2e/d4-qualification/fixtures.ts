/** D4 qualification fixtures: repeated native assembly occurrences in V1. */
import {
	BoxGeometry,
	BackSide,
	FrontSide,
	Group,
	Mesh,
	MeshLambertMaterial,
	type Material,
	type Object3D,
	type Side,
} from 'three';
import type { Rgb } from '$lib/render/diffuse/types';
import type { OpticalRepeatIdentity } from '$lib/render/optics/types';
import { lambert, sealedRoom, uniformSky } from '../d1-qualification/fixtures';
import { opticalWorld } from '../d1-qualification/world';

export type BaySpec = {
	id?: string;
	position: [number, number, number];
	size?: [number, number, number];
	color?: Rgb | number;
	rotationY?: number;
	scale?: [number, number, number];
};

export type ExtraBox = {
	id?: string;
	center: [number, number, number];
	size: [number, number, number];
	color?: Rgb | number;
	rotationY?: number;
};

export type ExtraLight = {
	key?: string;
	position: [number, number, number];
	intensity?: Rgb;
};

export type ExtraRect = {
	key?: string;
	center: [number, number, number];
	u: [number, number, number];
	v: [number, number, number];
	radiance?: Rgb;
};

export type BayWorldOptions = {
	room?: [number, number, number];
	roomColor?: Rgb | number;
	bays: BaySpec[];
	coloredWall?: { x: number; color: Rgb; z?: number; depth?: number; width?: number };
	shelf?: { center: [number, number, number]; size: [number, number, number] };
	extraBoxes?: ExtraBox[];
	extraLights?: ExtraLight[];
	extraRects?: ExtraRect[];
	lightPosition?: [number, number, number];
	lightIntensity?: Rgb;
	skyL?: number;
	definitionKey?: string;
	repeatId?: string;
	memberPrefix?: string;
	meshColorOverride?: (index: number) => Rgb | number | undefined;
};

function colorMaterial(color: Rgb | number, side: Side = FrontSide): MeshLambertMaterial {
	const m = new MeshLambertMaterial({ side });
	if (Array.isArray(color)) m.color.setRGB(...color);
	else m.color.setRGB(color, color, color);
	return m;
}

export function bayMeshes(options: BayWorldOptions) {
	const definitionKey = options.definitionKey ?? 'd4-definition-bay';
	const repeatId = options.repeatId ?? 'd4-repeat-bay';
	const prefix = options.memberPrefix ?? 'bay';
	const created: { mesh: Mesh; material: MeshLambertMaterial; id: string }[] = [];
	for (const [index, bay] of options.bays.entries()) {
		const id = bay.id ?? `bay-${index}`;
		const size = bay.size ?? [0.6, 0.4, 0.3];
		const material = colorMaterial(
			options.meshColorOverride?.(index) ?? bay.color ?? 0.72,
			FrontSide,
		);
		const mesh = new Mesh(new BoxGeometry(...size), material);
		mesh.position.set(...bay.position);
		if (bay.rotationY) mesh.rotation.y = bay.rotationY;
		if (bay.scale) mesh.scale.set(...bay.scale);
		const repeat: OpticalRepeatIdentity = {
			definitionKey,
			memberId: options.memberPrefix ? `${prefix}-${id}` : 'bay-body',
			repeatId,
			ordinal: index,
		};
		mesh.userData.sceneRepeatIdentity = repeat;
		mesh.userData.sceneComponentId = repeat.memberId;
		mesh.name = id;
		created.push({ mesh, material, id });
	}
	return created;
}

export function d4World(options: BayWorldOptions) {
	const roomSize = options.room ?? [4, 3, 4];
	const rootObjects: Object3D[] = [];
	const roomMaterial = lambert(options.roomColor ?? 0.48, BackSide);
	const room = sealedRoom(roomSize, roomMaterial);
	rootObjects.push(room);
	if (options.coloredWall) {
		const wallMaterial = colorMaterial(options.coloredWall.color, FrontSide);
		const depth = options.coloredWall.depth ?? 0.04;
		const width = options.coloredWall.width ?? roomSize[2] * 0.8;
		const z = options.coloredWall.z ?? roomSize[2] / 2;
		// A coloured wall card just inside the room, facing +x or -x depending on side.
		const wall = new Mesh(new BoxGeometry(depth, roomSize[1] * 0.9, width), wallMaterial);
		wall.position.set(options.coloredWall.x, roomSize[1] / 2, z);
		rootObjects.push(wall);
	}
	if (options.shelf) {
		const shelfMaterial = colorMaterial(0.35, FrontSide);
		const shelf = new Mesh(new BoxGeometry(...options.shelf.size), shelfMaterial);
		shelf.userData.sceneComponentId = 'd4-shelf';
		shelf.name = 'shelf';
		shelf.position.set(...options.shelf.center);
		rootObjects.push(shelf);
	}
	for (const [index, box] of (options.extraBoxes ?? []).entries()) {
		const mesh = new Mesh(new BoxGeometry(...box.size), colorMaterial(box.color ?? 0.4, FrontSide));
		mesh.position.set(...box.center);
		if (box.rotationY) mesh.rotation.y = box.rotationY;
		const id = box.id ?? `extra-${index}`;
		mesh.userData.sceneComponentId = id;
		mesh.name = id;
		rootObjects.push(mesh);
	}
	const bays = bayMeshes(options);
	for (const { mesh } of bays) rootObjects.push(mesh);
	const world = opticalWorld(rootObjects);
	const sources = {
		sky: options.skyL === undefined ? null : uniformSky(options.skyL),
		lights: [
			{
				kind: 'point' as const,
				key: 'd4-point',
				position: options.lightPosition ?? [1.1, 2.25, 1.2],
				intensity: options.lightIntensity ?? ([90, 84, 78] as Rgb),
			},
			...(options.extraLights ?? []).map((light, index) => ({
				kind: 'point' as const,
				key: light.key ?? `d4-extra-${index}`,
				position: light.position,
				intensity: light.intensity ?? ([70, 70, 70] as Rgb),
			})),
			...(options.extraRects ?? []).map((rect, index) => ({
				kind: 'rect' as const,
				key: rect.key ?? `d4-rect-${index}`,
				emitter: { kind: 'rect' as const, center: rect.center, u: rect.u, v: rect.v },
				radiance: rect.radiance ?? ([40, 40, 40] as Rgb),
				shadow: true,
			})),
		],
		key: 'd4-point',
	};
	return { ...world, bays, room, sources, roomSize };
}

export function materialColorMap(roots: Object3D[]) {
	const byMaterial = new Map<Material, Rgb>();
	for (const root of roots)
		root.traverse((object) => {
			if (!(object instanceof Mesh)) return;
			for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
				const c = (material as Material & { color?: { r: number; g: number; b: number } }).color;
				if (c) byMaterial.set(material, [c.r, c.g, c.b]);
			}
		});
	return byMaterial;
}

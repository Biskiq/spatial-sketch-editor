/** D4 qualification fixtures: repeated native assembly occurrences in V1. */
import {
	BoxGeometry,
	BackSide,
	FrontSide,
	Group,
	Mesh,
	MeshLambertMaterial,
	PlaneGeometry,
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

export type CavityWorldOptions = {
	/** Number of placed five-member open-cavity assemblies. */
	count: number;
	spacing?: number;
	side?: number;
	depth?: number;
	roomColor?: Rgb | number;
	/** Per-placement finish override; reflectance is excluded from group identity. */
	colors?: (Rgb | number | undefined)[];
	lightPosition?: [number, number, number];
	lightIntensity?: Rgb;
	definitionKey?: string;
};

export function cavityRoomSize(count: number, spacing = 1.35): [number, number, number] {
	const cols = Math.ceil(Math.sqrt(Math.max(1, count)));
	const span = Math.max(5, cols * spacing + 2);
	return [span, 3, span];
}

/**
 * Placed multi-member assemblies: each placement has five one-sided inward
 * panels (one back, four depth walls) forming an open cavity with genuinely
 * coupled internal transport. Panel rotations are baked into geometry so the
 * member local frame shares the world axes; the production off baseline and
 * the local-frame shared arm then discretize identical patch shapes.
 */
export function cavityWorld(options: CavityWorldOptions) {
	const count = Math.max(1, options.count);
	const cols = Math.ceil(Math.sqrt(count));
	const spacing = options.spacing ?? 1.35;
	const side = options.side ?? 0.9;
	const depth = options.depth ?? 0.9;
	const roomSize = cavityRoomSize(count, spacing);
	const rootObjects: Object3D[] = [sealedRoom(roomSize, lambert(options.roomColor ?? 0.45, BackSide))];
	const base = new PlaneGeometry(side, side);
	const baseDepth = new PlaneGeometry(side, depth);
	const definitionKey = options.definitionKey ?? 'd4-cavity';
	const panels = [
		{ id: 'back', pos: [0, 0, -depth / 2], rot: [0, 0, 0], deep: false },
		{ id: 'left', pos: [-side / 2, 0, 0], rot: [0, Math.PI / 2, 0], deep: true },
		{ id: 'right', pos: [side / 2, 0, 0], rot: [0, -Math.PI / 2, 0], deep: true },
		{ id: 'bottom', pos: [0, -side / 2, 0], rot: [-Math.PI / 2, 0, 0], deep: true },
		{ id: 'top', pos: [0, side / 2, 0], rot: [Math.PI / 2, 0, 0], deep: true },
	] as const;
	const assemblies: {
		id: string;
		group: Group;
		panels: { id: string; mesh: Mesh; material: MeshLambertMaterial }[];
		material: MeshLambertMaterial;
	}[] = [];
	for (let i = 0; i < count; i++) {
		const cx = roomSize[0] / 2 - ((cols - 1) * spacing) / 2 + (i % cols) * spacing;
		const cy = 1.55;
		const cz = roomSize[2] / 2 - ((cols - 1) * spacing) / 2 + Math.floor(i / cols) * spacing;
		const group = new Group();
		group.position.set(cx, cy, cz);
		const material = colorMaterial(options.colors?.[i] ?? 0.72, FrontSide);
		const members: { id: string; mesh: Mesh; material: MeshLambertMaterial }[] = [];
		for (const panel of panels) {
			const geometry = (panel.deep ? baseDepth : base).clone();
			geometry.rotateX(panel.rot[0]);
			geometry.rotateY(panel.rot[1]);
			geometry.rotateZ(panel.rot[2]);
			const mesh = new Mesh(geometry, material);
			mesh.position.set(panel.pos[0], panel.pos[1], panel.pos[2]);
			mesh.name = `cavity-${i}-${panel.id}`;
			mesh.userData.sceneComponentId = `cavity-${i}-${panel.id}`;
			mesh.userData.sceneRepeatIdentity = {
				definitionKey,
				memberId: panel.id,
				repeatId: null,
				ordinal: null,
				placementId: `cavity-${i}`,
			};
			group.add(mesh);
			members.push({ id: panel.id, mesh, material });
		}
		rootObjects.push(group);
		assemblies.push({ id: `cavity-${i}`, group, panels: members, material });
	}
	const world = opticalWorld(rootObjects);
	const sources = {
		sky: null,
		lights: [
			{
				kind: 'point' as const,
				key: 'd4-cavity-point',
				position: options.lightPosition ?? ([roomSize[0] * 0.4, 2.4, roomSize[2] * 0.4] as [number, number, number]),
				intensity: options.lightIntensity ?? ([100, 95, 88] as Rgb),
			},
		],
		key: 'd4-cavity-point',
	};
	return { ...world, assemblies, roomSize, sources, definitionKey };
}

/**
 * Paired inward-facing panels in repeated multi-member placements. With
 * `patch: 1` each panel is one patch and its only exchange target is the
 * opposite panel, so reciprocal-resolution refinement can trigger
 * deterministically (seed 12 at rays 32, maxRays 64) without a room diluting
 * the pair. Used to exercise refinement at the assembled-memory ceiling.
 */
export function coupledPairWorld(options: {
	count?: number;
	gap?: number;
	side?: number;
	color?: number;
	definitionKey?: string;
} = {}) {
	const count = options.count ?? 16;
	const gap = options.gap ?? 0.6;
	const side = options.side ?? 0.8;
	const definitionKey = options.definitionKey ?? 'two';
	const roots: Object3D[] = [];
	const panels: Mesh[] = [];
	const material = colorMaterial(options.color ?? 0.72, FrontSide);
	const cols = Math.ceil(Math.sqrt(count));
	for (let i = 0; i < count; i++) {
		const group = new Group();
		group.position.set(
			2.5 - 1.5 + (i % cols) * 1.35,
			1.5,
			2.5 - 1.5 + Math.floor(i / cols) * 1.35,
		);
		for (const [memberId, x, ry] of [
			['a', -gap / 2, Math.PI / 2],
			['b', gap / 2, -Math.PI / 2],
		] as const) {
			const geometry = new PlaneGeometry(side, side);
			geometry.rotateY(ry);
			const mesh = new Mesh(geometry, material);
			mesh.position.x = x;
			mesh.name = `p-${i}-${memberId}`;
			mesh.userData.sceneComponentId = `p-${i}-${memberId}`;
			mesh.userData.sceneRepeatIdentity = {
				definitionKey,
				memberId,
				repeatId: null,
				ordinal: null,
				placementId: `p-${i}`,
			};
			group.add(mesh);
			panels.push(mesh);
		}
		roots.push(group);
	}
	const world = opticalWorld(roots);
	const sources = {
		sky: null,
		lights: [
			{
				kind: 'point' as const,
				key: 'd4-pair-point',
				position: [2.5, 2.4, 2.5] as [number, number, number],
				intensity: [100, 95, 88] as Rgb,
			},
		],
		key: 'd4-pair-point',
	};
	return { ...world, sources, definitionKey, panels };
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

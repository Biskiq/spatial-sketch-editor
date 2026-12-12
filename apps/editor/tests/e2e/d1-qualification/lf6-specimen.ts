/**
 * The LF6 matched room (tests/e2e/lf6-qualification/specimen.ts) rebuilt from plain
 * Three materials for Node, so D1 runs on exactly the box and card description the
 * independent one-bounce reference intersects. The imported alpha occluder is
 * replaced by an opaque matte card of the same size (see the coverage note in the
 * D1 README: LF's CPU mask reads green, product and V1 read red, so the cut-out
 * occluder is not a transport witness in the depth-one differential).
 */
import { BoxGeometry, Color, DirectionalLight, DoubleSide, Group, Mesh, MeshLambertMaterial, PlaneGeometry, PointLight, Scene } from 'three';
import { geographicSkyFrom, type SceneGeographicSky } from '@portfolio/project-model/units';
import { resolveGeographicOpticalProduct } from '$lib/render/geographic-environment';
import type { Vec3 } from '$lib/render/atmosphere/types';
import type { DiffuseLight, DiffuseSources, Rgb } from '$lib/render/diffuse/types';
import type { Patch, Part } from '../lf6-qualification/specimen';

export type State = {
	opening: 'sealed' | 'west' | 'east';
	vivid: boolean;
	practical: boolean;
	night: boolean;
	occluder: 'none' | 'near' | 'far';
	remote: 0 | 1;
};
export const INITIAL: State = { opening: 'west', vivid: false, practical: false, night: false, occluder: 'none', remote: 0 };

const NOON = 1742486400;
export const skyAt = (night: boolean): SceneGeographicSky =>
	geographicSkyFrom({
		site: { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 },
		instant: { utcSeconds: NOON + (night ? 12 * 3600 : 0), offsetMinutes: -240 },
		atmosphere: { haze: 0.15 },
	});

const linear = (hex: number): Vec3 => {
	const c = new Color(hex);
	return [c.r, c.g, c.b];
};
const NEUTRAL = 0xbcbcbc;
const VIVID = 0xd8241a;
const OCCLUDER: Record<'near' | 'far', Vec3> = { near: [1.2, 2.3, 1.1], far: [3.9, 1.0, 3.3] };
const OCCLUDER_SIZE = 1.1;
const SKYLIGHTS = { west: [0.9, 2.1], east: [2.9, 4.1] } as const;
const SKYLIGHT_Z = [0.8, 2.0] as const;

export function lf6Specimen() {
	const root = new Group();
	const neutral = new MeshLambertMaterial({ color: NEUTRAL });
	const vivid = new MeshLambertMaterial({ color: VIVID });
	const white = new MeshLambertMaterial({ color: 0xffffff, side: DoubleSide });
	const matte = new MeshLambertMaterial({ color: 0x9a9a9a, side: DoubleSide });
	const parts: Part[] = [];
	const box = (center: Vec3, sizes: Vec3) => {
		const mesh = new Mesh(new BoxGeometry(...sizes), neutral);
		mesh.position.set(...center);
		root.add(mesh);
		const entry: Part = {
			part: mesh,
			min: center.map((v, i) => v - sizes[i]! / 2) as unknown as Vec3,
			max: center.map((v, i) => v + sizes[i]! / 2) as unknown as Vec3,
			albedo: () => {
				const c = (mesh.material as MeshLambertMaterial).color;
				return [c.r, c.g, c.b];
			},
		};
		parts.push(entry);
		return { mesh, entry };
	};
	box([2.5, -0.05, 2], [5.2, 0.1, 4.2]);
	box([-0.05, 1.5, 2], [0.1, 3.2, 4.2]);
	const north = box([2.5, 1.5, -0.05], [5.2, 3.2, 0.1]);
	box([2.5, 1.5, 4.05], [5.2, 3.2, 0.1]);
	box([5.05, 1.5, 2], [0.1, 3.2, 4.2]);
	const [w0, w1] = SKYLIGHTS.west;
	const [e0, e1] = SKYLIGHTS.east;
	const [z0, z1] = SKYLIGHT_Z;
	const roof = (x0: number, x1: number, za: number, zb: number) => box([(x0 + x1) / 2, 3.05, (za + zb) / 2], [x1 - x0, 0.1, zb - za]);
	roof(-0.1, 5.1, -0.1, z0);
	roof(-0.1, 5.1, z1, 4.1);
	roof(-0.1, w0, z0, z1);
	roof(w1, e0, z0, z1);
	roof(e1, 5.1, z0, z1);
	const panels = {
		west: box([(w0 + w1) / 2, 3.05, (z0 + z1) / 2], [w1 - w0, 0.1, z1 - z0]),
		east: box([(e0 + e1) / 2, 3.05, (z0 + z1) / 2], [e1 - e0, 0.1, z1 - z0]),
	};
	box([1.0, 0.45, 1.2], [0.8, 0.9, 0.4]);
	const remote = box([8, 0.6, 1], [1.2, 1.2, 1.2]);
	const remotePositions: Vec3[] = [[8, 0.6, 1], [8, 0.6, 2.6]];
	const patches: Patch[] = [
		{ name: 'exposed', point: [7.6, 0.005, 5.2], normal: [0, 1, 0] },
		{ name: 'ceiling', point: [2.5, 2.995, 3.2], normal: [0, -1, 0] },
		{ name: 'floor-recess', point: [0.6, 0.005, 3.4], normal: [0, 1, 0] },
		{ name: 'floor-east', point: [3.4, 0.005, 2.6], normal: [0, 1, 0] },
		{ name: 'plinth-face', point: [1.0, 0.5, 0.995], normal: [0, 0, -1] },
		{ name: 'back-wall', point: [2.5, 1.4, 3.995], normal: [0, 0, -1] },
		{ name: 'west-wall', point: [0.005, 1.4, 2.4], normal: [1, 0, 0] },
		{ name: 'east-wall', point: [4.995, 1.6, 1.2], normal: [-1, 0, 0] },
	];
	for (const patch of patches) {
		const card = new Mesh(new PlaneGeometry(0.5, 0.5), white);
		card.position.set(...patch.point);
		card.lookAt(patch.point[0] + patch.normal[0], patch.point[1] + patch.normal[1], patch.point[2] + patch.normal[2]);
		root.add(card);
	}
	const occluder = new Mesh(new PlaneGeometry(OCCLUDER_SIZE, OCCLUDER_SIZE), matte);
	root.add(occluder);
	const occluderPart: Part = { part: occluder, min: [0, 0, 0], max: [0, 0, 0], albedo: () => [matte.color.r, matte.color.g, matte.color.b] };
	parts.push(occluderPart);

	const lights = new Scene();
	const practical = new PointLight(0xfff1dc, 60, 0, 2);
	practical.position.set(2.5, 2.2, 2.0);
	lights.add(practical);
	const sun = new DirectionalLight();
	lights.add(sun, sun.target);

	let state: State = { ...INITIAL };
	let product = resolveGeographicOpticalProduct(skyAt(false));
	function apply(next: State) {
		state = { ...next };
		panels.west.mesh.visible = state.opening !== 'west';
		panels.east.mesh.visible = state.opening !== 'east';
		north.mesh.material = state.vivid ? vivid : neutral;
		practical.visible = state.practical;
		const [x, y, z] = remotePositions[state.remote]!;
		remote.mesh.position.set(x, y, z);
		remote.entry.min = [x - 0.6, y - 0.6, z - 0.6];
		remote.entry.max = [x + 0.6, y + 0.6, z + 0.6];
		occluder.visible = state.occluder !== 'none';
		if (state.occluder !== 'none') {
			const [ox, oy, oz] = OCCLUDER[state.occluder];
			occluder.position.set(ox, oy, oz);
			occluderPart.min = [ox - OCCLUDER_SIZE / 2, oy - OCCLUDER_SIZE / 2, oz - 1e-6];
			occluderPart.max = [ox + OCCLUDER_SIZE / 2, oy + OCCLUDER_SIZE / 2, oz + 1e-6];
		} else {
			occluderPart.min = occluderPart.max = [1e9, 1e9, 1e9];
		}
		product = resolveGeographicOpticalProduct(skyAt(state.night));
		const dni = product.sun.directNormalIlluminance;
		const peak = Math.max(...dni);
		sun.visible = peak > 0 && product.sun.direction[1] > 0;
		sun.intensity = peak;
		if (peak > 0) sun.color.setRGB(dni[0] / peak, dni[1] / peak, dni[2] / peak);
		sun.position.set(...product.sun.direction);
		sun.target.position.set(0, 0, 0);
		root.updateMatrixWorld(true);
		lights.updateMatrixWorld(true);
	}
	apply(state);

	/** The same sources the reference reads, as D1 inputs. */
	function sources(): DiffuseSources {
		const out: DiffuseLight[] = [];
		if (sun.visible) {
			const d = product.sun.direction;
			const l = Math.hypot(...d);
			out.push({ kind: 'distant', key: 'sun', direction: [d[0] / l, d[1] / l, d[2] / l], irradiance: [sun.color.r * sun.intensity, sun.color.g * sun.intensity, sun.color.b * sun.intensity] });
		}
		if (practical.visible) out.push({ kind: 'point', key: 'practical', position: [2.5, 2.2, 2.0], intensity: [practical.color.r * 60, practical.color.g * 60, practical.color.b * 60] });
		return {
			sky: { field: product.field, ground: product.groundRadiance as Rgb },
			lights: out,
			key: JSON.stringify([product.opticalKey, out]),
		};
	}

	return {
		root, parts, patches, lights,
		state: () => ({ ...state }),
		apply,
		sources,
		sky: () => skyAt(state.night),
		/** Reference specimen shape: only visible parts count (reference.ts filters). */
		specimen: { parts, patches },
	};
}

/**
 * Main-thread adapter from the drawn World to a D1 job: each participant's
 * reflectance (reflectance.ts) and every physical punctual source in three.js's
 * own radiometry.
 *
 * Direct light stays with the raster lights as its **open** term. D1 reads them
 * to form H0, and publishes only the settled correction (`diffuse/direct.ts`) of
 * the sources whose raster preview it replaces (an Area's unshadowed LTC open
 * term), so nothing here is drawn twice: the raster supplies the preview, the
 * correction supplies the difference. A profiled Point is not replaced: its
 * raster color node already applies the Type C factor before the shadow map,
 * so its raster direct is the physical term.
 */
import type { BufferGeometry, Light, Material, Mesh, Object3D, Scene } from 'three';
import { Vector3 } from 'three';
import type { PhotometricTable } from '@portfolio/project-model/photometry';
import { duplicatedProxies } from '../emitters/energy';
import { drawableIdOf } from '../optics/drawable-id';
import { rectFromFrame, type Vec3 as EmitterVec3 } from '../emitters/sampling';
import { punctualLights } from '../skylight/bounce-key';
import { diffuseQualified, proceduralReflectance } from '../skylight/bounce-material';
import type { participants } from '../skylight/participants';
import { meanVertexColor } from './mean-appearance';
import { reflectanceOf, wettableReflectance, type Reflectance } from './reflectance';
import type { DiffuseLight, Rgb } from './types';

type Entries = ReturnType<typeof participants>;
type Punctual = Light & {
	isDirectionalLight?: boolean;
	isPointLight?: boolean;
	isSpotLight?: boolean;
	isRectAreaLight?: boolean;
	distance?: number;
	decay?: number;
	angle?: number;
	penumbra?: number;
	width?: number;
	height?: number;
	target?: Object3D;
};

type Photometric = { table: PhotometricTable; peak: number; digest: string; integral: number };

function visible(object: Object3D): boolean {
	for (let node: Object3D | null = object; node !== null; node = node.parent)
		if (!node.visible) return false;
	return true;
}

const round = (v: number) => Number(v.toPrecision(9));

function roundedKeyValue(value: unknown): unknown {
	// Absolute 1e-6 quantization: relative precision would preserve noise on
	// near-zero components (a direction z of -2.87e-17 vs -2.94e-17).
	if (typeof value === 'number')
		return Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : value;
	if (Array.isArray(value)) return value.map(roundedKeyValue);
	if (value !== null && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, roundedKeyValue(item)]),
		);
	}
	return value;
}

/**
 * V1 (and so D1's patches and rays) reads an alpha map's red channel, as three
 * r187's node opacity path does; LF5's surface coverage keeps its legacy green
 * convention (surface-coverage.ts). The two agree only when the map's red and
 * green match, which nothing here verifies, so a cut-out with an alpha map is
 * provisional rather than qualified.
 */
function withAlphaChannel(entry: Reflectance, material: Material): Reflectance {
	const cutout = material as Material & { alphaMap?: unknown };
	if (!cutout.alphaMap || !(material.alphaTest > 0)) return entry;
	return { ...entry, labels: [...entry.labels, 'alpha-channel-divergence'] };
}

/**
 * D1 admits a material under LF's own diffuse-capture contract
 * (`diffuseQualified`): what LF6 captures black, D1 reflects nothing from, and the
 * product carries a label so it is never qualified. C1 solid wood
 * (`solidWoodProfile`) has a procedural 3D colour field with no hit or site
 * evaluator yet; reading its uniform base colour would silently qualify a
 * reflectance the surface does not have, so it is `procedural-reflectance`.
 * C2 timber and woven cloth are withheld the same way; C2 ceramic and metal
 * are uniform physical materials read through the ordinary contract.
 */
export function admittedReflectance(
	material: Material,
	vertexColor: readonly [number, number, number] | null = null,
): Reflectance {
	// A G3 optical solid has no Lambert lobe: V1 reports a dielectric boundary,
	// D1 builds no patch on it, and G3 alone transports light across it.
	if (material.userData.biskiqOpticalSolid) return { rho: [0, 0, 0], labels: [] };
	const entry = withAlphaChannel(reflectanceOf(material, undefined, vertexColor), material);
	if (diffuseQualified(material)) {
		const wet = material.userData.wettable;
		return wet ? { ...entry, wet, ...wettableReflectance(material, wet) } : entry;
	}
	const label = proceduralReflectance(material) ? 'procedural-reflectance' : 'unqualified-lobe';
	return { rho: [0, 0, 0], labels: [...new Set([...entry.labels, label])].sort() };
}

/** Reflectance by drawable (`drawableIdOf`) and a key of the values themselves. */
export function participantReflectance(entries: Entries): {
	table: [string, Reflectance][];
	key: string;
} {
	const table = new Map<string, Reflectance>();
	const parts: string[] = [];
	// The table is per material, so a vertex-coloured material needs one owner.
	const vertexOwner = new Map<string, BufferGeometry | null>();
	for (const { mesh, source } of entries)
		for (const { uuid, vertexColors } of source)
			if (vertexColors)
				vertexOwner.set(
					uuid,
					!vertexOwner.has(uuid) || vertexOwner.get(uuid) === mesh.geometry ? mesh.geometry : null,
				);
	const vertexMean = (uuid: string) => {
		const geometry = vertexOwner.get(uuid);
		return geometry ? meanVertexColor(geometry) : null;
	};
	for (const { mesh, source, uncertain } of entries) {
		const slots = source.map((material) => {
			const entry = uncertain
				? { rho: [0, 0, 0] as Rgb, labels: ['uncertain-participant'] }
				: admittedReflectance(material, vertexMean(material.uuid));
			table.set(drawableIdOf(material), entry);
			return `${JSON.stringify('wet' in entry ? [entry.wet, entry.wetRho?.map(round)] : null)}:${[...entry.rho, ...(entry.gloss ?? [])].map(round).join(',')}:${entry.labels.join('+')}`;
		});
		// Reflectance identity is the ordered slot values, not a runtime mesh UUID:
		// the same World must key identically on the Stage, in Preview and after reopen.
		parts.push(slots.join('|'));
	}
	return { table: [...table], key: parts.join(';') };
}

/** World images of a light's local +X, +Y and +Z (unit; holders are unscaled). */
function axesOf(light: Object3D): [EmitterVec3, EmitterVec3, EmitterVec3] {
	const e = light.matrixWorld.elements;
	const unit = (x: number, y: number, z: number): EmitterVec3 => {
		const n = Math.hypot(x, y, z) || 1;
		return [x / n, y / n, z / n];
	};
	return [unit(e[0]!, e[1]!, e[2]!), unit(e[4]!, e[5]!, e[6]!), unit(e[8]!, e[9]!, e[10]!)];
}

/**
 * three.js punctual lights and G1 rectangles as D1 sources. A RectAreaLight is
 * sampled with the shared G1 emitter sampler; its authored shadow request rides
 * on `userData.castShadowRequest`. A profiled Point carries its pinned table
 * (`userData.photometric`) at its authored peak candela; its raster color node
 * applies the same profile before the shadow map.
 */
export function punctualSources(scene: Scene): {
	lights: DiffuseLight[];
	labels: string[];
	key: string;
} {
	const lights: DiffuseLight[] = [];
	const labels = new Set<string>();
	const position = new Vector3();
	const target = new Vector3();
	for (const light of punctualLights(scene) as Punctual[]) {
		if (!visible(light) || light.intensity <= 0) continue;
		const radiant: Rgb = [
			light.color.r * light.intensity,
			light.color.g * light.intensity,
			light.color.b * light.intensity,
		];
		light.getWorldPosition(position);
		// Authored lights carry their Scene entity id; a generated sun falls back
		// to its stable name/type. A runtime object UUID would make the optical key
		// differ between the Stage, Preview and a cold reopen of the same World.
		const sourceKey =
			(light.userData as { sourceId?: unknown }).sourceId ??
			(light.name.length > 0 ? light.name : light.type);
		if (light.isRectAreaLight) {
			const [x, y] = axesOf(light);
			const shadow = light.userData.castShadowRequest !== false;
			if (!shadow) labels.add('artistic-shadow-off');
			// X2: an artistic angular-size departure changes only the raster
			// rectangle; physical transport reads the retained physical source.
			const physical = light.userData.physicalArea as
				| { width: number; height: number; luminance: number }
				| undefined;
			const physicalRadiant: Rgb =
				physical === undefined
					? radiant
					: [
							light.color.r * physical.luminance,
							light.color.g * physical.luminance,
							light.color.b * physical.luminance,
						];
			lights.push({
				kind: 'rect',
				key: String(sourceKey),
				emitter: rectFromFrame(
					[position.x, position.y, position.z],
					x,
					y,
					physical?.width ?? light.width ?? 0,
					physical?.height ?? light.height ?? 0,
				),
				radiance: physicalRadiant,
				shadow,
			});
			continue;
		}
		if (light.isDirectionalLight) {
			light.target?.getWorldPosition(target) ?? target.set(0, 0, 0);
			const d = position.clone().sub(target).normalize();
			lights.push({
				kind: 'distant',
				key: String(sourceKey),
				direction: [d.x, d.y, d.z],
				irradiance: radiant,
			});
			continue;
		}
		const photometric = light.userData.photometric as
			| (Photometric & { candela: number })
			| undefined;
		const point: Extract<DiffuseLight, { kind: 'point' }> = {
			kind: 'point',
			key: String(sourceKey),
			position: [position.x, position.y, position.z],
			intensity: photometric
				? [
						light.color.r * photometric.candela,
						light.color.g * photometric.candela,
						light.color.b * photometric.candela,
					]
				: radiant,
			decay: light.decay ?? 2,
			range: light.distance ?? 0,
			// The same authored switch the raster light applies: D1 must not keep
			// occluding a source whose map is off, nor drop one whose map is on.
			shadow: light.castShadow === true,
		};
		if (photometric) {
			point.profile = {
				table: photometric.table,
				peak: photometric.peak,
				axes: axesOf(light),
				digest: photometric.digest,
				integral: photometric.integral,
			};
		}
		if (light.isSpotLight) {
			light.target?.getWorldPosition(target) ?? target.set(0, 0, 0);
			const axis = target.clone().sub(position).normalize();
			const angle = light.angle ?? Math.PI / 3;
			point.cone = {
				axis: [axis.x, axis.y, axis.z],
				cosOuter: Math.cos(angle),
				cosInner: Math.cos(angle * (1 - (light.penumbra ?? 0))),
			};
		}
		lights.push(point);
	}
	// A view that is built again adds its lights to the scene in another order, and
	// solved light is kept by its sources: their order must not depend on that.
	const rank = new Map(
		lights.map((light) => [
			light,
			`${light.kind === 'distant' ? 0 : 1}${JSON.stringify([light.key, roundedKeyValue(light)])}`,
		]),
	);
	lights.sort((a, b) => (rank.get(a)! < rank.get(b)! ? -1 : rank.get(a)! > rank.get(b)! ? 1 : 0));
	const rects = lights.filter((light) => light.kind === 'rect');
	const points = lights.filter((light) => light.kind === 'point');
	if (duplicatedProxies(rects, points).length > 0) labels.add('duplicate-proxy-energy');
	return {
		lights,
		labels: [...labels].sort(),
		// A shared World must key identically on the Stage, in Preview and after
		// reopen. World matrices can differ in the last bits between renderers
		// (for example a sun direction of 0.4694715627858908 vs ...86), so the
		// optical identity carries quantized inputs while the solver keeps the
		// full-precision values above.
		key: JSON.stringify([roundedKeyValue(lights), [...labels].sort()]),
	};
}

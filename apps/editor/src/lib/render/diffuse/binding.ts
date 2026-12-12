/**
 * Main-thread adapter from the drawn World to a D1 job: each participant's
 * reflectance (reflectance.ts) and every physical punctual source in three.js's
 * own radiometry. Direct light stays with the raster lights; D1 only reads them
 * to form H0, so nothing here is drawn twice.
 */
import type { Light, Material, Mesh, Object3D, Scene } from 'three';
import { Vector3 } from 'three';
import { punctualLights } from '../skylight/bounce-key';
import { diffuseQualified, proceduralReflectance } from '../skylight/bounce-material';
import type { participants } from '../skylight/participants';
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
	target?: Object3D;
};

function visible(object: Object3D): boolean {
	for (let node: Object3D | null = object; node !== null; node = node.parent)
		if (!node.visible) return false;
	return true;
}

const round = (v: number) => Number(v.toPrecision(9));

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
export function admittedReflectance(material: Material): Reflectance {
	const entry = withAlphaChannel(reflectanceOf(material), material);
	if (diffuseQualified(material)) {
		const wet = material.userData.wettable;
		return wet ? { ...entry, wet, ...wettableReflectance(material, wet) } : entry;
	}
	const label = proceduralReflectance(material) ? 'procedural-reflectance' : 'unqualified-lobe';
	return { rho: [0, 0, 0], labels: [...new Set([...entry.labels, label])].sort() };
}

/** Reflectance by drawable (material uuid) and a key of the values themselves. */
export function participantReflectance(entries: Entries): {
	table: [string, Reflectance][];
	key: string;
} {
	const table = new Map<string, Reflectance>();
	const parts: string[] = [];
	for (const { mesh, source, uncertain } of entries) {
		const slots = source.map((material) => {
			const entry = uncertain
				? { rho: [0, 0, 0] as Rgb, labels: ['uncertain-participant'] }
				: admittedReflectance(material);
			table.set(material.uuid, entry);
			return `${JSON.stringify('wet' in entry ? [entry.wet, entry.wetRho?.map(round)] : null)}:${entry.rho.map(round).join(',')}:${entry.labels.join('+')}`;
		});
		parts.push(`${(mesh as Mesh).uuid}=${slots.join('|')}`);
	}
	return { table: [...table], key: parts.join(';') };
}

/** three.js punctual lights as D1 sources; area lights are G1 and only labelled. */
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
		if (light.isRectAreaLight) {
			labels.add('unsupported-area-source');
			continue;
		}
		if (light.isDirectionalLight) {
			light.target?.getWorldPosition(target) ?? target.set(0, 0, 0);
			const d = position.clone().sub(target).normalize();
			lights.push({
				kind: 'distant',
				key: light.uuid,
				direction: [d.x, d.y, d.z],
				irradiance: radiant,
			});
			continue;
		}
		const point: Extract<DiffuseLight, { kind: 'point' }> = {
			kind: 'point',
			key: light.uuid,
			position: [position.x, position.y, position.z],
			intensity: radiant,
			decay: light.decay ?? 2,
			range: light.distance ?? 0,
		};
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
	return {
		lights,
		labels: [...labels],
		key: JSON.stringify([lights, [...labels]]),
	};
}

/**
 * What LF6 reflected radiance depends on beyond LF5's geometry epoch: each
 * participant's diffuse response and every physical punctual source.
 *
 * Materials are keyed by descriptor content, never by instance, so an LF3
 * reflection rebinding (a new instance of the same surface) cannot restart
 * LF6, and LF6's notification to LF3 cannot form a cycle.
 */
import type { DirectionalLight, Light, Material, Object3D, Scene, Texture } from 'three';
import type { participants } from './participants';

type Lit = Material & {
	color?: { getHexString(): string };
	metalness?: number;
	map?: Texture | null;
	vertexColors?: boolean;
};

function texture(value: Texture | null | undefined): string {
	return value ? `${value.uuid}:${value.version}:${value.source.version}` : '-';
}

function materialKey(material: Material, content: (material: Material) => string | undefined) {
	const lit = material as Lit;
	return [
		content(material) ?? `unbound:${material.type}`,
		material.visible,
		lit.color?.getHexString(),
		lit.metalness,
		lit.vertexColors,
		texture(lit.map),
	].join(',');
}

function visible(object: Object3D): boolean {
	for (let node: Object3D | null = object; node !== null; node = node.parent) {
		if (!node.visible) return false;
	}
	return true;
}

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

/** Physical sources a capture unit renders; fills are excluded there too. */
export function punctualLights(scene: Scene): Punctual[] {
	const lights: Punctual[] = [];
	scene.traverse((object) => {
		const light = object as Punctual;
		if (
			light.isDirectionalLight ||
			light.isPointLight ||
			light.isSpotLight ||
			light.isRectAreaLight
		)
			lights.push(light);
	});
	return lights;
}

type SettledInputs = {
	castShadowRequest?: boolean;
	photometric?: { digest?: string; candela?: number; integral?: number };
	physicalArea?: { width: number; height: number; luminance: number };
	artisticAreaScale?: number;
};

function lightKey(light: Punctual): string {
	const { shadow } = light as Punctual & { shadow?: DirectionalLight['shadow'] };
	const cast = light.castShadow;
	// G1 settled inputs. An Area's authored shadow request and a Point's pinned
	// profile are not raster light properties: without them a shadow toggle or a
	// table edit would leave settled transport reading stale shadow rows.
	const g1 = light.userData as SettledInputs;
	const profile = g1.photometric;
	// X2: artistic angular-size changes alter the raster rectangle only; settled
	// transport keys the retained physical source values.
	const physicalArea = g1.physicalArea;
	return [
		light.type,
		visible(light),
		light.color.getHexString(),
		physicalArea?.luminance ?? light.intensity,
		...light.matrixWorld.elements,
		...(light.target?.matrixWorld.elements ?? []),
		light.distance,
		light.decay,
		light.angle,
		light.penumbra,
		physicalArea?.width ?? light.width,
		physicalArea?.height ?? light.height,
		cast && shadow
			? [shadow.bias, shadow.normalBias, shadow.radius, shadow.mapSize.x].join(':')
			: '-',
		g1.castShadowRequest === undefined ? '-' : g1.castShadowRequest ? 'shadow' : 'no-shadow',
		profile === undefined
			? '-'
			: `${profile.digest ?? '-'}:${profile.candela ?? '-'}:${profile.integral ?? '-'}`,
	].join(',');
}

export function bounceKey(
	entries: ReturnType<typeof participants>,
	scene: Scene,
	content: (material: Material) => string | undefined,
): string {
	scene.updateMatrixWorld();
	const surfaces = entries.map(({ mesh, source, uncertain }) =>
		uncertain
			? `${mesh.uuid}:black`
			: `${mesh.uuid}:${source.map((m) => materialKey(m, content)).join(';')}`,
	);
	return [...surfaces, ...punctualLights(scene).map(lightKey)].join('\n');
}

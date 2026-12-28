import { Scene } from 'three';
import { isGeographicSky, prepareUnitRuntime } from '@portfolio/project-model/units';
import { prepareWorldDirectional } from '$lib/render/atmosphere/spectral/world';
import { punctualSources } from '$lib/render/diffuse/binding';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import type { SurfaceShading } from '$lib/render/optics/types';
import { earthRecipeOf } from '$lib/render/geographic-environment';
import { createLightStore } from '$lib/render/resources/light-store';
import { describeSceneLights } from '$lib/render/scene-light-description';
import { createSceneLightRepresentation } from '$lib/render/scene-light-representation';
import { resolveSkyMoon, resolveSkySun, worldEnvironmentLook } from '$lib/render/world-environment';
import { exhibitionEnvelope, type ExhibitionWorldOptions } from '../exhibition';

/** The sun, moon, sky and lamps of the gallery, as the editor resolves them. */
export async function gallerySources(options: ExhibitionWorldOptions = {}): Promise<DiffuseSources> {
	const runtime = prepareUnitRuntime(await exhibitionEnvelope({ ...options, variant: 'full' }));
	if (runtime.kind !== 'ready') throw new Error('The gallery is refused.');
	const { runtimeScene } = runtime;
	const sky = runtimeScene.environment?.sky;
	if (!sky || !isGeographicSky(sky)) throw new Error('The gallery has no geographic sky.');
	prepareWorldDirectional(earthRecipeOf(sky));
	const look = worldEnvironmentLook(sky);
	if (!look || !('field' in look)) throw new Error('The sky of the gallery has no field.');
	const bounds = { min: [-0.2, -0.3, -0.2], max: [14.2, 3.2, 9.2] } as const;
	const frame = { bounds, shadowBounds: bounds, groundY: 0, flatGround: false };
	const store = createLightStore();
	const world = new Scene();
	for (const spec of [resolveSkySun(look, frame), resolveSkyMoon(look, frame)]) {
		if (!spec) continue;
		const { light } = store.acquire(spec);
		light.name ||= spec.kind;
		world.add(light);
		if ('target' in light) world.add(light.target as Scene);
	}
	const lamps = createSceneLightRepresentation({ lights: store });
	lamps.update(describeSceneLights(runtimeScene));
	world.add(lamps.object3d);
	world.updateMatrixWorld(true);
	const { sample: _, ...field } = look.field;
	return {
		sky: { field },
		skyIrradiance: look.skyIrradiance,
		lights: punctualSources(world).lights,
		key: 'parity',
	} as DiffuseSources;
}


/** Metal scatters nothing below its surface: the rows of a World with that part taken out. */
export function matteRows(shading: readonly (readonly [string, SurfaceShading])[]) {
	const metalness = new Map(shading.map(([id, row]) => [id, row.metalness ?? 0]));
	return <T extends { readonly rho: readonly number[] }>(rows: readonly [string, T][]) =>
		rows.map(([id, row]): [string, T] => [
			id,
			{ ...row, rho: row.rho.map((value) => value * (1 - (metalness.get(id) ?? 0))) },
		]);
}

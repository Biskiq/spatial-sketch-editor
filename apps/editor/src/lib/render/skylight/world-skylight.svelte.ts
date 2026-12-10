import { isGeographicSky, type SceneSkySource } from '@portfolio/project-model/units';
import { useThrelte } from '@threlte/core';
import { onDestroy } from 'svelte';
import type { Object3D, Scene } from 'three';
import { cachedGeographicOpticalProduct } from '../geographic-environment';
import { tryUseCanvasRendererState } from '../renderer-context';
import { tryUseRenderResources } from '../resources/render-resources';
import { createSpatialSkylight } from './producer';

/** The diffuse product lives under the same registered World scope as LF3. */
export function provideSpatialSkylight(
	readSky: () => SceneSkySource | null,
	readPaused: () => boolean,
	roots: () => readonly Object3D[],
	invalidate: () => void,
	notifyOpticalChange: () => void,
) {
	const owner = tryUseCanvasRendererState();
	const resources = tryUseRenderResources();
	if (!owner || !resources?.skylight) return null;
	const { scene: world } = useThrelte();
	const scene = (): Scene => world;
	const producer = createSpatialSkylight(
		owner,
		resources.skylight,
		roots,
		scene,
		invalidate,
		notifyOpticalChange,
	);
	if (producer === null) return null;
	const casters = resources.casters;
	const release = casters.subscribe(() => {
		producer.setAnimating(casters.playing() > 0);
		producer.geometryChanged();
	});
	$effect(() => {
		const sky = readSky();
		const paused = readPaused();
		const geographic = sky !== null && isGeographicSky(sky);
		producer.source(
			geographic,
			geographic ? (cachedGeographicOpticalProduct(sky) ?? null) : null,
			paused,
		);
	});
	onDestroy(() => {
		release();
		void producer.dispose();
	});
	return producer;
}

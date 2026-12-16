import { weatherScenes } from '../weather/playback';
import { isGeographicSky, type SceneSkySource } from '@portfolio/project-model/units';
import { useThrelte } from '@threlte/core';
import { onDestroy, untrack } from 'svelte';
import type { Object3D, Scene } from 'three';
import {
	cachedGeographicOpticalProduct,
	type GeographicOpticalProduct,
} from '../geographic-environment';
import { tryUseCanvasRendererState } from '../renderer-context';
import { tryUseRenderResources } from '../resources/render-resources';
import type { DiffuseClient } from './bounce-d1';
import type { IlluminationField } from '../illumination/field';
import { createSpatialSkylight } from './producer';
import { provideG3Stage } from '../transport/world-g3.svelte';
import type { TraceClient } from '../transport/stage';
import {
	attachSkylight,
	provideSkylightPublication,
	type SkylightPublication,
} from './publication.svelte';

/** The diffuse product lives under the same registered World scope as LF3. */
export function provideSpatialSkylight(
	readSky: () => SceneSkySource | null,
	readPaused: () => boolean,
	roots: () => readonly Object3D[],
	invalidate: () => void,
	notifyOpticalChange: () => void,
	given?: SkylightPublication,
	optical?: DiffuseClient & TraceClient,
	onIllumination?: (field: IlluminationField | null) => void,
) {
	// Published even without a skylight, so the World below shows every product at once.
	const publication = provideSkylightPublication(given);
	const owner = tryUseCanvasRendererState();
	const resources = tryUseRenderResources();
	if (!owner || !resources?.skylight) return null;
	const { scene: world } = useThrelte();
	const scene = (): Scene => world;
	function local(product: GeographicOpticalProduct | null) {
		const fog = weatherScenes.get(world)?.volumes;
		if (!product || !fog?.length) return product;
		return {
			...product,
			opticalKey: product.opticalKey + '|fog=' + JSON.stringify(fog),
			field: { ...product.field, fog },
		};
	}
	// Bumped on every publication or detach, so `presents` is reactive.
	let publications = $state(0);
	let producer: ReturnType<typeof createSpatialSkylight> = null;
	const bump = () => {
		publications = untrack(() => publications) + 1;
		onIllumination?.(producer?.illumination() ?? null);
	};
	producer = createSpatialSkylight(
		owner,
		resources.skylight,
		roots,
		scene,
		invalidate,
		() => {
			bump();
			notifyOpticalChange();
		},
		optical,
	);
	if (producer === null) return null;
	// G3 composes exclusively with D1's settled level, or punctual non-geo sources.
	if (optical)
		provideG3Stage(optical, producer.settledDiffuse, roots, readPaused, invalidate, readSky);
	const casters = resources.casters;
	const release = casters.subscribe(() => {
		producer.setAnimating(casters.playing() > 0);
		producer.geometryChanged();
		bump();
	});
	$effect(() => {
		const sky = readSky();
		const paused = readPaused();
		const geographic = sky !== null && isGeographicSky(sky);
		producer.source(
			geographic,
			geographic ? local(cachedGeographicOpticalProduct(sky) ?? null) : null,
			paused,
		);
		bump();
	});
	onDestroy(() => {
		release();
		void producer.dispose();
	});
	attachSkylight(publication, readSky, (product: GeographicOpticalProduct) => {
		void publications;
		return producer.presents(local(product)!);
	});
	return producer;
}

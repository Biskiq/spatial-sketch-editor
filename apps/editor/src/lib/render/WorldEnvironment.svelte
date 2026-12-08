<script lang="ts">
	import { onDestroy } from 'svelte';
	import { T, useTask, useThrelte } from '@threlte/core';
	import {
		BufferAttribute,
		CircleGeometry,
		Color,
		FogExp2,
		Group
	} from 'three';
	import { isGeographicSky, type SceneExposureHold, type SceneSkySource } from '@portfolio/project-model/units';
	import {
		attachGeographicPresentation,
		cachedGeographicOpticalProduct,
		geographicSkySourceKey,
		type GeographicOpticalProduct
	} from './geographic-environment';
	import { createGeographicSkyScheduler } from './geographic-sky-scheduler';
	import {
		WORLD_ENVIRONMENT_GROUND_RADIUS_METERS,
		colorHex,
		decorateGeographicLook,
		resolveSkyMoon,
		resolveSkySun,
		worldEnvironmentCenter,
		worldEnvironmentLook
	} from './world-environment';
	import { createGeographicSkyBackground, createSkyBackground } from './sky-background';
	import { createSkyBodies } from './sky-bodies';
	import { tryUseCanvasRendererState } from './renderer-context';
	import { useWorldReflections } from './world-reflection-context.svelte';
	import { useRenderResources } from './resources/render-resources';
	import type { LightLease } from './resources/light-store';
	import type { WorldEnvironmentBounds } from './world-environment';
	import StoreMaterial from './resources/StoreMaterial.svelte';
	import type { BasicMaterialDescriptor, LambertMaterialDescriptor } from './resources/material-descriptor';

	/**
	 * The ground's two looks, from the Canvas store. The colours are the
	 * disc's vertex colours, so one descriptor serves every preset.
	 */
	// `clip: false`: the ground is the world the model stands on, not part of the model
	// a Slice inspects, so a finite Slice depth must never remove it. This is the one
	// exemption in SL1, and it is part of the canonical key.
	const FLAT_GROUND: BasicMaterialDescriptor = {
		kind: 'basic',
		color: 0xffffff,
		vertexColors: true,
		toneMapped: false,
		depthWrite: false,
		clip: false
	};
	const LIT_GROUND: LambertMaterialDescriptor = { kind: 'lambert', vertexColors: true, clip: false };

	type Bounds = WorldEnvironmentBounds;

	let {
		sky = null,
		exposureHold = undefined,
		previewing = false,
		bounds = null,
		shadowBounds = null,
		groundY = 0,
		flatGround = false
	}: {
		/** The World's stored Sky; `null` is Paper. */
		sky?: SceneSkySource | null;
		/** Persisted presentation intent for a geographic Sky; absence is metered. */
		exposureHold?: SceneExposureHold;
		/** True during continuous geographic dial scrubbing (uses coarse latest-only evaluation). */
		previewing?: boolean;
		bounds?: Bounds | null;
		shadowBounds?: Bounds | null;
		/** The floor datum the ground disc sits just under. */
		groundY?: number;
		/**
		 * The editor Stage's ground: unlit, in the preset's own colours, around a
		 * workspace plate that catches the shadows. A visit keeps the lit ground.
		 */
		flatGround?: boolean;
	} = $props();

	const { scene, invalidate, camera } = useThrelte();
	const rendererState = tryUseCanvasRendererState();
	const reflections = useWorldReflections();
	const spatialSkylight = $derived(reflections?.spatialSkylight ?? false);
	const skyScheduler = createGeographicSkyScheduler();
	let asyncProduct = $state.raw<GeographicOpticalProduct | null>(null);

	$effect(() => {
		const currentSky = sky;
		const quality = previewing ? 'coarse' : 'full';
		if (currentSky === null || !isGeographicSky(currentSky)) {
			skyScheduler.cancel();
			asyncProduct = null;
			return;
		}
		skyScheduler.request(currentSky, quality, (product) => {
			asyncProduct = product;
			invalidate();
		});
	});
	onDestroy(() => skyScheduler.dispose());

	const look = $derived.by(() => {
		if (sky !== null && isGeographicSky(sky)) {
			const skyKey = geographicSkySourceKey(sky);
			if (asyncProduct !== null) {
				const productKey = geographicSkySourceKey(asyncProduct.source);
				// Same-source coarse product is valid progressive refinement while full
				// evaluates; during continuous scrubbing keep the latest product to avoid flicker.
				if (previewing || productKey === skyKey) {
					return decorateGeographicLook(attachGeographicPresentation(asyncProduct, exposureHold));
				}
			}
			// Check cache (already populated by worker or prior build) without synchronous rebuild.
			const cached =
				cachedGeographicOpticalProduct(sky, 'full') ??
				cachedGeographicOpticalProduct(sky, 'coarse');
			if (cached !== undefined) {
				return decorateGeographicLook(attachGeographicPresentation(cached, exposureHold));
			}
			// Pending worker evaluation: return null rather than bypassing the worker synchronously.
			return null;
		}
		return worldEnvironmentLook(sky, exposureHold);
	});

	$effect(() => {
		const presenter = rendererState?.presenter;
		if (!presenter) return;
		if (look === null && sky !== null && isGeographicSky(sky)) return;
		presenter.setViewGain(look?.kind === 'geographic' ? look.gain : 1);
	});
	onDestroy(() => rendererState?.presenter?.setViewGain(1));

	const ground = new CircleGeometry(WORLD_ENVIRONMENT_GROUND_RADIUS_METERS, 64, 0, Math.PI * 2);
	ground.setAttribute('color', new BufferAttribute(new Float32Array(ground.getAttribute('position').count * 3), 3));

	const groundScale = $derived(flatGround && look?.kind === 'geographic' ? look.gain : 1);
	const groundKey = $derived(
		look
			? [
					look.ground[0] * groundScale,
					look.ground[1] * groundScale,
					look.ground[2] * groundScale,
					look.groundFar[0] * groundScale,
					look.groundFar[1] * groundScale,
					look.groundFar[2] * groundScale,
				].join('|')
			: null,
	);
	$effect(() => {
		if (groundKey === null) return;
		const [r, g, b, farR, farG, farB] = groundKey.split('|').map(Number);
		const near = new Color(r!, g!, b!);
		const far = new Color(farR!, farG!, farB!);
		const positions = ground.getAttribute('position');
		const colors = ground.getAttribute('color') as BufferAttribute;
		const mixed = new Color();
		for (let index = 0; index < positions.count; index += 1) {
			const radius = Math.hypot(positions.getX(index), positions.getY(index)) / WORLD_ENVIRONMENT_GROUND_RADIUS_METERS;
			mixed.copy(near).lerp(far, Math.min(1, Math.max(0, (radius - 0.04) / 0.5)) ** 0.8);
			colors.setXYZ(index, mixed.r, mixed.g, mixed.b);
		}
		colors.needsUpdate = true;
		invalidate();
	});

	const previousBackground = scene.background;
	const previousBackgroundIntensity = scene.backgroundIntensity;
	const previousFog = scene.fog;
	const fog = new FogExp2(0xffffff, 0);
	const background = typeof document === 'undefined' ? null : createSkyBackground();
	let geographicBackground: ReturnType<typeof createGeographicSkyBackground> | null = null;
	let bodies: ReturnType<typeof createSkyBodies> | null = null;
	const bodiesHolder = new Group();
	const backgroundKey = $derived(look ? JSON.stringify({
		zenith: look.zenith, horizon: look.horizon, glow: look.glow
	}) : null);

	$effect(() => {
		const current = look;
		if (current === null) {
			if (scene.background === background?.texture) scene.background = previousBackground;
			if (geographicBackground && scene.background === geographicBackground.texture) {
				scene.background = previousBackground;
				scene.backgroundIntensity = previousBackgroundIntensity;
			}
			if (bodies) bodies.object.visible = false;
			return;
		}
		if (current.kind === 'geographic') {
			if (typeof document !== 'undefined' && geographicBackground === null) {
				geographicBackground = createGeographicSkyBackground(current);
				bodies = createSkyBodies();
				bodiesHolder.add(bodies.object);
				scene.add(bodiesHolder);
			}
			geographicBackground?.update(current);
			if (geographicBackground) {
				scene.background = geographicBackground.texture;
				// Decode the half-float power-of-two storage scale at lookup/output.
				scene.backgroundIntensity = 2 ** -current.storageExponent;
			}
			if (bodies) {
				bodies.object.visible = true;
				bodies.update(current);
			}
			invalidate();
			return;
		}
		scene.backgroundIntensity = previousBackgroundIntensity;
		if (bodies) bodies.object.visible = false;
		if (!background || backgroundKey === null) {
			if (scene.background === background?.texture) scene.background = previousBackground;
			return;
		}
		background.update(JSON.parse(backgroundKey));
		scene.background = background.texture;
		invalidate();
	});

	useTask(() => {
		if (bodies?.object.visible) bodies.updateView(camera.current);
	});
	$effect(() => {
		if (look === null) {
			if (scene.fog === fog) scene.fog = previousFog;
			return;
		}
					fog.color.setRGB(look.fog.color[0], look.fog.color[1], look.fog.color[2]);
		fog.density = look.fog.density;
		scene.fog = fog;
		invalidate();
	});
	onDestroy(() => {
		if (scene.background === background?.texture) scene.background = previousBackground;
		if (geographicBackground && scene.background === geographicBackground.texture) {
			scene.background = previousBackground;
			scene.backgroundIntensity = previousBackgroundIntensity;
		}
		if (scene.fog === fog) scene.fog = previousFog;
		background?.texture.dispose();
		geographicBackground?.texture.dispose();
		if (bodies) {
			bodies.object.removeFromParent();
			bodies.dispose();
		}
		ground.dispose();
	});

	const center = $derived(worldEnvironmentCenter({ bounds, groundY }));

	/**
	 * The Sky's one Sun: resolved here as a pure descriptor and realized
	 * by the Canvas light store, which owns its construction, shadow camera and
	 * disposal. The lease lives as long as the Sky has a Sun: a changed preset or
	 * frame updates the same light in place; `paper` releases it. The Sun sits in
	 * this component's holder and aims at a target that joins the scene with it.
	 */
	const resources = useRenderResources();
	const frame = $derived({ bounds, shadowBounds, groundY, flatGround });
	const sunDescriptor = $derived(resolveSkySun(look, frame));
	const moonDescriptor = $derived(resolveSkyMoon(look, frame));
	const sunHolder = new Group();
	let sun: LightLease<'sun'> | null = null;
	let moon: LightLease<'moon'> | null = null;
	function releaseSun(): void {
		sun?.release();
		sun = null;
	}
	function releaseMoon(): void {
		moon?.release();
		moon = null;
	}
	$effect(() => {
		const descriptor = sunDescriptor;
		if (descriptor === null) {
			if (sun !== null) {
				releaseSun();
				invalidate();
			}
		} else if (sun === null) {
			sun = resources.lights.acquire(descriptor);
			sunHolder.add(sun.light);
			scene.add(sun.light.target);
			invalidate();
		} else if (sun.update(descriptor)) {
			invalidate();
		}
		const moonNext = moonDescriptor;
		if (moonNext === null) {
			if (moon !== null) {
				releaseMoon();
				invalidate();
			}
		} else if (moon === null) {
			moon = resources.lights.acquire(moonNext);
			sunHolder.add(moon.light);
			scene.add(moon.light.target);
			invalidate();
		} else if (moon.update(moonNext)) {
			invalidate();
		}
	});
	onDestroy(releaseSun);
	onDestroy(releaseMoon);
	const hemiSky = $derived.by(() => {
		if (look?.kind !== 'geographic') return null;
		const color = look.hemisphere.skyColor;
		return new Color(color[0], color[1], color[2]);
	});
	const hemiGround = $derived.by(() => {
		if (look?.kind !== 'geographic') return null;
		const color = look.hemisphere.groundColor;
		return new Color(color[0], color[1], color[2]);
	});
</script>

{#if look !== null}
	{#if !spatialSkylight || look.kind !== 'geographic'}
		<T.HemisphereLight
			color={hemiSky ?? colorHex(look.hemisphere.skyColor)}
			groundColor={hemiGround ?? colorHex(look.hemisphere.groundColor)}
			intensity={look.hemisphere.intensity}
		/>
	{/if}
	{#if look.ambient > 0}<T.AmbientLight intensity={look.ambient} />{/if}
	<T is={sunHolder} />
	<T.Mesh geometry={ground} rotation.x={-Math.PI / 2} position={[center[0], groundY - (flatGround ? 0.05 : 0.02), center[2]]} renderOrder={flatGround ? -1 : 0} receiveShadow={!flatGround}>
		<StoreMaterial descriptor={flatGround ? FLAT_GROUND : LIT_GROUND} />
	</T.Mesh>
{/if}

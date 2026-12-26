<script lang="ts">
	import { bindCloud, needsRebind } from './weather/light';
	import { weatherScenes, fogView, FOG_REFINE } from './weather/playback';
	import { onDestroy, untrack } from 'svelte';
	import { useSkylightPublication } from './skylight/publication.svelte';
	import { T, useTask, useThrelte } from '@threlte/core';
	import {
		BufferAttribute,
		CircleGeometry,
		Color,
		FogExp2,
		Group
	} from 'three';
	import type { SceneExposureHold, SceneSkySource } from '@portfolio/project-model/units';
	import {
		WORLD_ENVIRONMENT_GROUND_RADIUS_METERS,
		colorHex,
		resolveSkyMoon,
		resolveSkySun,
		worldEnvironmentCenter
	} from './world-environment';
	import {
		createResolvedWorldEnvironment,
		type ResolvedWorldEnvironment
	} from './resolved-world-environment.svelte';
	import { createGeographicSkyBackground, createSkyBackground } from './sky-background';
	import { createAerialPerspective } from './aerial-perspective';
	import type { Node } from 'three/webgpu';
	import { createSkyBodies } from './sky-bodies';
	import { tryUseCanvasRendererState } from './renderer-context';
	import { useWorldReflections } from './world-reflection-context.svelte';
	import { useRenderResources } from './resources/render-resources';
	import type { LightLease } from './resources/light-store';
	import type { WorldEnvironmentBounds } from './world-environment';
	import StoreMaterial from './resources/StoreMaterial.svelte';
	import type { BasicMaterialDescriptor, LambertMaterialDescriptor } from './resources/material-descriptor';
	import { receiverCell } from './weather/receivers';
	import { createGpuRetirement } from './resources/reflection-retirement';

	/**
	 * The ground's two looks, from the Canvas store. The colours are the
	 * disc's vertex colours, so one descriptor serves every preset.
	 *
	 * The flat (Stage) ground is unlit and its vertex colours are the open ground's
	 * outgoing radiance, scene-linear; the presenter grades it with the rest of the
	 * World exactly once. The lit (visit) ground's vertex colours are reflectance:
	 * the geographic source's albedo, lit by the shared Sun/Moon and the spatial
	 * skylight's exterior-ground read.
	 */
	// `clip: false`: the ground is the world the model stands on, not part of the model
	// a Slice inspects, so a finite Slice depth must never remove it. This is the one
	// exemption in SL1, and it is part of the canonical key.
	const FLAT_GROUND: BasicMaterialDescriptor = {
		kind: 'basic',
		color: 0xffffff,
		vertexColors: true,
		depthWrite: false,
		clip: false
	};
	const LIT_GROUND: LambertMaterialDescriptor = {
		kind: 'lambert',
		vertexColors: true,
		clip: false,
		skylight: 'exterior-ground'
	};

	type Bounds = WorldEnvironmentBounds;

	let {
		sky = null,
		fog: localFog = [],
		exposureHold = undefined,
		previewing = false,
		bounds = null,
		shadowBounds = null,
		groundY = 0,
		flatGround = false,
		environment = undefined
	}: {
		/** The World's stored Sky; `null` is Paper. */
		sky?: SceneSkySource | null;
		fog?: readonly import('@portfolio/project-model/units').FogVolume[];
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
		/**
		 * The surface's shared resolved environment, when another consumer (the
		 * Stage's workspace plate) reads it too. Absent: this component resolves its
		 * own from `sky`, `exposureHold` and `previewing`.
		 */
		environment?: ResolvedWorldEnvironment;
	} = $props();

	const { scene, invalidate, camera } = useThrelte();
	const rendererState = tryUseCanvasRendererState();
	const reflections = useWorldReflections();
 let weatherOrigin=$state.raw<readonly [number,number,number]|undefined>(undefined);
	const spatialSkylight = $derived(reflections?.spatialSkylight ?? false);
	const resolved =
		// svelte-ignore state_referenced_locally
		environment ??
		createResolvedWorldEnvironment({
			sky: () => sky,
			exposureHold: () => exposureHold,
			previewing: () => previewing
		}, { publication: useSkylightPublication() });
	const look = $derived(resolved.look);

	// Presentation exposure: the one grade of everything this look draws.
	$effect(() => {
		const presenter = rendererState?.presenter;
		if (!presenter) return;
		presenter.setViewGain(look?.kind === 'geographic' ? look.gain : 1);
	});
	onDestroy(() => rendererState?.presenter?.setViewGain(1));

	// The lit ground's open-sky term, from the same resolved product as its Sun.
	const resources = useRenderResources();
	$effect(() => {
		const receiver = resources.skylight;
		if (receiver === null || flatGround) return;
		receiver.setExteriorGround(
			look?.kind === 'geographic' ? { irradiance: look.skyIrradiance, footprint: bounds } : null
		);
		invalidate();
	});
	onDestroy(() => {
		if (!flatGround) resources.skylight?.setExteriorGround(null);
	});

	const ground = new CircleGeometry(WORLD_ENVIRONMENT_GROUND_RADIUS_METERS, 64, 0, Math.PI * 2);
	ground.setAttribute('color', new BufferAttribute(new Float32Array(ground.getAttribute('position').count * 3), 3));

	// Flat: radiance, near to horizon. Lit geographic: uniform reflectance. Lit
	// stylized: the preset's own display-referred tones, as before.
	const groundKey = $derived.by(() => {
		if (look === null) return null;
		const [near, far] =
			!flatGround && look.kind === 'geographic'
				? [look.albedo, look.albedo]
				: [look.ground, look.groundFar];
		return [...near, ...far].join('|');
	});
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
	// E1: the geographic World's aerial perspective (scene fog node) and its
	// camera-height background. Typed loosely: Scene's fog/background node slots
	// are WebGPU-renderer extensions.
	// Children mount after the Canvas observed its backend; a new generation remounts.
	let retirement: ReturnType<typeof createGpuRetirement> | null = null;
	const bank = fogView({
		refine: FOG_REFINE[rendererState?.backend ?? 'webgpu'],
		// A replaced fog grid is released after the renderer confirms that submitted
		// work which could still sample it has finished, not on a frame count.
		retire: (release) => {
			const renderer = rendererState?.renderer ?? null;
			if (renderer === null) {
				release();
				return;
			}
			(retirement ??= createGpuRetirement(renderer)).retire(release);
		}
	});
	$effect(() => {
		const volumes = $state.snapshot(localFog);
		bank.set(undefined);
		weatherScenes.set(scene, { volumes, view: bank });
		return () => { weatherScenes.delete(scene); };
	});
	onDestroy(() => bank.dispose());
	let aerial: ReturnType<typeof createAerialPerspective> | null = null;
	const nodeScene = scene as unknown as { fogNode: Node | null; backgroundNode: Node | null };
	const previousFogNode = nodeScene.fogNode ?? null;
	const previousBackgroundNode = nodeScene.backgroundNode ?? null;
	function releaseAerialNodes(): void {
		if (aerial !== null && nodeScene.fogNode === aerial.fogNode) nodeScene.fogNode = previousFogNode;
		if (aerial !== null && nodeScene.backgroundNode === aerial.backgroundNode) {
			nodeScene.backgroundNode = previousBackgroundNode;
		}
	}
	const bodiesHolder = new Group();
	const backgroundKey = $derived(look ? JSON.stringify({
		zenith: look.zenith, horizon: look.horizon, glow: look.glow
	}) : null);

	$effect(() => {
		const current = look;
		if (current === null || current.kind !== 'geographic') releaseAerialNodes();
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
			geographicBackground?.update(current,weatherOrigin);
			if (geographicBackground) {
				scene.background = geographicBackground.texture;
				// Decode the half-float power-of-two storage scale at lookup/output.
				scene.backgroundIntensity = 2 ** -current.storageExponent;
			}
			if (typeof document !== 'undefined') {
				const state = {
					table: current.aerial,
					bank: localFog.length ? bank : undefined,
					storageExponent: current.storageExponent,
					groundRadiance: current.groundRadiance,
					siteElevationMeters: current.recipe.siteElevationMeters
				};
				if (aerial === null) {
					aerial = createAerialPerspective(state);
					aerial.setGroundY(untrack(() => groundY));
				}
				else aerial.update(state);
				if (geographicBackground) aerial.setField(geographicBackground.texture, current.storageExponent);
				nodeScene.fogNode = aerial.fogNode;
				nodeScene.backgroundNode = aerial.backgroundNode;
				// The background node decodes its own storage scale.
				scene.backgroundIntensity = 1;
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

	const lastCameraPose: [number, number, number, number, number, number, number, number] = [
		Number.NaN,
		Number.NaN,
		Number.NaN,
		Number.NaN,
		Number.NaN,
		Number.NaN,
		Number.NaN,
		Number.NaN
	];
	/** A moved Camera changes fog and sky-body view; an idle Camera requests nothing. */
	function noteCameraPose(): void {
		const view = camera.current;
		const position = view.position;
		const quaternion = view.quaternion;
		const fov = (view as { readonly fov?: number }).fov ?? 0;
		if (
			position.x === lastCameraPose[0] &&
			position.y === lastCameraPose[1] &&
			position.z === lastCameraPose[2] &&
			quaternion.x === lastCameraPose[3] &&
			quaternion.y === lastCameraPose[4] &&
			quaternion.z === lastCameraPose[5] &&
			quaternion.w === lastCameraPose[6] &&
			fov === lastCameraPose[7]
		) {
			return;
		}
		lastCameraPose[0] = position.x;
		lastCameraPose[1] = position.y;
		lastCameraPose[2] = position.z;
		lastCameraPose[3] = quaternion.x;
		lastCameraPose[4] = quaternion.y;
		lastCameraPose[5] = quaternion.z;
		lastCameraPose[6] = quaternion.w;
		lastCameraPose[7] = fov;
		invalidate();
	}
	useTask(
		() => {
			if (localFog.length) bank.updateCamera(camera.current);
			const p = camera.current.position;
			const cell =
				look?.kind === 'geographic' && look.field.weather
					? receiverCell([p.x, p.y, p.z])
					: undefined;
			if (cell?.join() !== weatherOrigin?.join()) {
				weatherOrigin = cell;
				invalidate();
			}
			if (bodies?.object.visible) bodies.updateView(camera.current);
			noteCameraPose();
		},
		{ autoInvalidate: false }
	);
	$effect(() => {
		aerial?.setGroundY(groundY);
		invalidate();
	});
	$effect(() => {
		if (look === null || look.kind === 'geographic') {
			// A geographic World's atmosphere is its aerial-perspective fog node.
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
		releaseAerialNodes();
		aerial?.dispose();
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
		const geographic = look?.kind === 'geographic' ? look : null;
		const layer = geographic?.field.weather?.layer;
		if (sun && needsRebind(sun.light,layer,localFog)) releaseSun();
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
		if (sun) bindCloud(sun.light, layer, geographic?.sun.direction ?? [0,1,0],localFog);
		const moonNext = moonDescriptor;
		if (moon && needsRebind(moon.light,layer,localFog)) releaseMoon();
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
		if (moon) bindCloud(moon.light, layer, geographic?.moon.direction ?? [0,1,0],localFog);
		if (layer || localFog.length) invalidate();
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

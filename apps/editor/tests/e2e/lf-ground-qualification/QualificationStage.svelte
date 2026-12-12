<script lang="ts">
	/**
	 * LF ground qualification stage: two sealed Rooms with a courtyard between them
	 * on the lit exterior ground (the Visitor ground), under the real LF4 field, the
	 * real LF5/LF6 products and the real presenter. Every reading the runner makes
	 * is of the final canvas or of the snapshot path's 8-bit output.
	 */
	import { onDestroy, onMount } from 'svelte';
	import { BoxGeometry, Group, Mesh, type PerspectiveCamera, Vector3 } from 'three';
	import { T, useThrelte } from '@threlte/core';
	import { geographicSkyFrom, skyFromPreset, type SceneExposureHold, type SceneSkySource } from '@portfolio/project-model/units';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import { provideWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import { createResolvedWorldEnvironment } from '$lib/render/resolved-world-environment.svelte';
	import { getGeographicProducerStats, resolveGeographicOpticalProduct } from '$lib/render/geographic-environment';
	import { installWorldDirectional, sampleAerialTable } from '$lib/render/atmosphere';
	import { worldBasis } from '$lib/render/atmosphere/spectral/world';
	import { createSpectralMedium } from '$lib/render/atmosphere/spectral/medium';
	import { assembleDirectionalTable } from '$lib/render/atmosphere/spectral/ms-recipe';
	import { createDirectionalPreparation } from '$lib/render/atmosphere-preparation';
	import { createGeographicSkyScheduler } from '$lib/render/geographic-sky-scheduler';
	import type { DisplayResponse } from '$lib/render/presentation/reproduction';
	import StageSnapshotRenderer, { renderStageSnapshot } from '$lib/authoring/stage/shell/StageSnapshotRenderer.svelte';
	import { requestStageSnapshot, type SnapshotRequest } from '$lib/authoring/stage/stage-snapshots';
	import { createQualificationFixture } from '../lf3-qualification/qualification-fixture';

	let { response }: { response: DisplayResponse } = $props();

	const SITE = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };
	let site = SITE;
	const geographic = (utcSeconds: number) =>
		geographicSkyFrom({ site, instant: { utcSeconds, offsetMinutes: -240 } });
	let sky = $state<SceneSkySource>(geographic(Math.floor(Date.UTC(2025, 2, 20, 16, 20) / 1000)));
	let hold = $state<SceneExposureHold | undefined>(undefined);
	// Two sealed Rooms, x ∈ [0, 4] and [7, 10], z ∈ [0, 4], 3 m tall: the
	// courtyard between them is exterior ground inside the LF5 lattice.
	const bounds = { min: [0, 0, 0], max: [10, 3, 4] } as const;
	/** The World's occupied bounds, as the Visitor derives them: null once empty. */
	let worldBounds = $state.raw<typeof bounds | null>(bounds);
	const resources = provideRenderResources({ spatialSkylight: true });
	const geometry = createQualificationFixture().geometry;
	// A controllable evaluation gate: while held, a geographic edit stays pending
	// (no product is delivered or cached, so LF5 keeps the installed lattice).
	let gate: { wait: Promise<void>; open: () => void } | null = null;
	let evaluations = 0;
	/** E1 cost record: wall time of every optical evaluation, by quality. */
	const timings: { quality: string; ms: number }[] = [];
	const scheduler = createGeographicSkyScheduler({
		evaluate: async (next, quality) => {
			while (gate !== null) await gate.wait;
			await new Promise((done) => setTimeout(done, 0));
			evaluations += 1;
			const start = performance.now();
			const product = resolveGeographicOpticalProduct(next, quality);
			timings.push({ quality, ms: performance.now() - start });
			return product;
		},
		// E1 (`?directional=1`): the production directional preparation pool,
		// installed in this page's (main-thread) evaluation realm; products
		// upgrade from the labelled preview. Other witnesses keep one product.
		directional: new URLSearchParams(location.search).get('directional') !== '1' ? undefined : {
			preparation: (onReady) => createDirectionalPreparation({ onReady }),
			async install(recipe, blocks) {
				try {
					installWorldDirectional(assembleDirectionalTable(createSpectralMedium(recipe, worldBasis()), blocks));
					return 'installed';
				} catch {
					return 'rejected';
				}
			},
		},
	});
	const resolved = createResolvedWorldEnvironment(
		{ sky: () => sky, exposureHold: () => hold, previewing: () => false },
		{ scheduler },
	);
	const optics = provideWorldReflections(() => geometry, () => sky, { publication: resolved.publication });
	const { scene, invalidate, camera } = useThrelte();
	const owner = useCanvasRendererState();

	const root = new Group();
	const finish = resources.materials.acquire({ kind: 'lambert', color: 0xffffff });
	const owned: BoxGeometry[] = [];
	function box(center: [number, number, number], size: [number, number, number]): void {
		const shape = new BoxGeometry(...size);
		owned.push(shape);
		const part = new Mesh(shape, finish.material);
		part.position.set(...center);
		part.castShadow = true;
		part.receiveShadow = true;
		root.add(part);
	}
	function room(x0: number, x1: number): void {
		const cx = (x0 + x1) / 2;
		const w = x1 - x0;
		box([cx, 0.05, 2], [w, 0.1, 4]);
		box([cx, 3.05, 2], [w, 0.1, 4]);
		box([x0 + 0.05, 1.55, 2], [0.1, 2.9, 4]);
		box([x1 - 0.05, 1.55, 2], [0.1, 2.9, 4]);
		box([cx, 1.55, 0.05], [w - 0.2, 2.9, 0.1]);
		box([cx, 1.55, 3.95], [w - 0.2, 2.9, 0.1]);
	}
	room(0, 4);
	room(7, 10);
	const parts = [...root.children];

	const poses = {
		exterior: { eye: [5.5, 7, 17], target: [5.5, 0, 4] },
		interior: { eye: [2, 1.6, 0.6], target: [1.2, 0.2, 3.2] },
	} as const;
	function pose(name: keyof typeof poses): void {
		const { eye, target } = poses[name];
		lookFrom(eye, target);
	}
	function lookFrom(eye: readonly number[], target: readonly number[]): void {
		camera.current.position.set(eye[0], eye[1], eye[2]);
		camera.current.lookAt(target[0], target[1], target[2]);
		camera.current.updateMatrixWorld();
		invalidate();
	}
	const geo = () => (resolved.look?.kind === 'geographic' ? resolved.look : null);
	function snapshotRequest(): SnapshotRequest {
		const eye = camera.current.position.toArray() as [number, number, number];
		const forward = new Vector3();
		camera.current.getWorldDirection(forward);
		const target = forward.add(camera.current.position).toArray() as [number, number, number];
		const rect = owner.renderer!.domElement.getBoundingClientRect();
		return { viewId: 'ground', sourceRevision: 'q', pose: { eye, target, fovDegrees: (camera.current as PerspectiveCamera).fov }, aspect: rect.width / rect.height };
	}
	/** 5×5 means of top-down RGBA bytes at world points; null outside the frame. */
	function sample(
		frame: { camera: PerspectiveCamera; width: number; height: number },
		pixels: ArrayLike<number>,
		points: [number, number, number][],
	) {
		return points.map((point) => {
			// In front of the camera; beyond the far plane is kept (E1 sky directions).
			if (new Vector3(...point).applyMatrix4(frame.camera.matrixWorldInverse).z >= 0) return null;
			const v = new Vector3(...point).project(frame.camera);
			if (Math.abs(v.x) > 0.97 || Math.abs(v.y) > 0.97) return null;
			const px = Math.round(((v.x + 1) / 2) * frame.width);
			const py = Math.round(((1 - v.y) / 2) * frame.height);
			const acc = [0, 0, 0];
			let n = 0;
			for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
				const x = px + dx; const y = py + dy;
				if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) continue;
				const i = (y * frame.width + x) * 4;
				acc[0] += pixels[i]!; acc[1] += pixels[i + 1]!; acc[2] += pixels[i + 2]!; n += 1;
			}
			return acc.map((value) => Math.round(value / Math.max(1, n)));
		});
	}

	onDestroy(() => {
		for (const shape of owned) shape.dispose();
		finish.release();
		resources.dispose();
	});
	onMount(() => {
		const unregister = optics.registerCaptureRoot(root, 'shell');
		optics.markWorldChanged();
		pose('exterior');
		Object.assign(window, {
			lfg: {
				backend: owner.backend,
				stats: optics.skylightStats,
				producer: () => getGeographicProducerStats(),
				state: () => {
					const look = resolved.look;
					return {
						pending: resolved.pending,
						kind: look?.kind ?? null,
						opticalKey: look?.kind === 'geographic' ? look.opticalKey : null,
						quality: look?.kind === 'geographic' ? look.quality : null,
						validity: look?.kind === 'geographic' ? look.validity : null,
						gain: look?.kind === 'geographic' ? look.gain : 1,
						ground: look?.ground ?? null,
						albedo: look?.kind === 'geographic' ? look.albedo : null,
						skyIrradiance: look?.kind === 'geographic' ? look.skyIrradiance : null,
						sunAltitude: look?.kind === 'geographic' ? look.sun.altitudeDegrees : null,
						exposure: owner.renderer?.toneMappingExposure ?? null,
						toneMapping: owner.renderer?.toneMapping ?? null,
					};
				},
				hold() {
					if (gate !== null) return;
					let open!: () => void;
					const wait = new Promise<void>((done) => { open = done; });
					gate = { wait, open };
				},
				release() {
					const held = gate;
					gate = null;
					held?.open();
				},
				evaluations: () => evaluations,
				scheduler: () => scheduler.stats(),
				/** Remove (or restore) every World body: deleting the last geometry. */
				setGeometry(present: boolean) {
					if (present) root.add(...parts);
					else root.remove(...parts);
					worldBounds = present ? bounds : null;
					optics.markWorldChanged();
					invalidate();
				},
				setTime(utcSeconds: number) { sky = geographic(utcSeconds); invalidate(); },
				/** E1: the site (elevation included) and instant together. */
				setSite(next: typeof SITE, utcSeconds: number) { site = next; sky = geographic(utcSeconds); invalidate(); },
				timings: () => timings.slice(),
				/** E1: World direction toward the shown body (geometric). */
				bodyDirection(kind: 'sun' | 'moon') {
					const look = resolved.look;
					return look?.kind === 'geographic' ? look[kind].direction : null;
				},
				/** E1: the served (graded) Stage snapshot at the live pose as a PNG data URL. */
				async servedPng() {
					const url = await requestStageSnapshot(snapshotRequest());
					invalidate();
					if (url === null) return null;
					const image = new Image();
					image.src = url;
					await image.decode();
					const canvas = document.createElement('canvas');
					canvas.width = image.width;
					canvas.height = image.height;
					canvas.getContext('2d')!.drawImage(image, 0, 0);
					return canvas.toDataURL('image/png');
				},
				lookFrom,
				/** E1: the shown disc-free field toward world points from the eye, scene-linear cd/m². */
				skyToward(points: [number, number, number][]) {
					const look = resolved.look;
					if (look?.kind !== 'geographic') return null;
					const eye = camera.current.position;
					return points.map((point) => {
						const ray = new Vector3(point[0] - eye.x, point[1] - eye.y, point[2] - eye.z).normalize();
						return look.field.sample([ray.x, ray.y, ray.z]);
					});
				},
				/** E1: the product's photometric readings (lux / cd/m², before the view gain). */
				readings() {
					const look = resolved.look;
					if (look?.kind !== 'geographic') return null;
					return {
						meterIlluminance: look.meterIlluminance,
						skyIrradiance: look.skyIrradiance,
						sun: { altitude: look.sun.altitudeDegrees, direct: look.sun.directNormalIlluminance, horizontal: look.sun.horizontalIlluminance },
						moon: { altitude: look.moon.altitudeDegrees, direct: look.moon.directNormalIlluminance, horizontal: look.moon.horizontalIlluminance, illuminatedFraction: look.moon.illuminatedFraction },
						groundRadiance: look.ground,
						opticalKey: look.opticalKey,
					};
				},
				stylized() { sky = skyFromPreset('daylight', 0); invalidate(); },
				setHold(baselineEV: number | null) {
					hold = baselineEV === null ? undefined : { mode: 'held', baselineEV };
					invalidate();
				},
				pose,
				redraw: () => new Promise<void>((done) => {
					invalidate();
					requestAnimationFrame(() => requestAnimationFrame(() => done()));
				}),
				/**
				 * E1: open ground as seen from the live camera, scene-linear cd/m²:
				 * `T(0,d)·groundRadiance + S(0,d)` from the shown product's aerial table.
				 */
				viewedGround(points: [number, number, number][]) {
					const look = resolved.look;
					if (look?.kind !== 'geographic') return null;
					const eye = camera.current.position;
					return points.map((point) => {
						const ray: [number, number, number] = [point[0] - eye.x, point[1] - eye.y, point[2] - eye.z];
						const distance = Math.hypot(...ray);
						const { transmittance, inScatter } = sampleAerialTable(look.aerial, Math.max(eye.y, 0), ray, distance);
						return look.ground.map((g, c) => g * transmittance[c]! + inScatter[c]!);
					});
				},
				project(points: [number, number, number][]) {
					const rect = owner.renderer!.domElement.getBoundingClientRect();
					return points.map((point) => {
						const v = new Vector3(...point).project(camera.current);
						return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
					});
				},
				/** The Stage snapshot path at the live pose, sampled at world points (sRGB bytes). */
				async snapshot(points: [number, number, number][]) {
					const frame = await renderStageSnapshot(
						owner.renderer!, scene, snapshotRequest(), bounds, null, owner.backend ?? 'webgpu', null, response, geo()?.gain ?? 1,
					);
					if (frame === null) return null;
					const out = sample(frame, frame.pixels, points);
					frame.target.dispose();
					invalidate();
					return { encoding: frame.encoding, pixels: out };
				},
				/**
				 * The Experience snapshot service (cache, invalidation and the Stage's
				 * host) at the live pose, sampled at the same world points as `snapshot`.
				 */
				async served(points: [number, number, number][]) {
					const frame = await renderStageSnapshot(
						owner.renderer!, scene, snapshotRequest(), bounds, null, owner.backend ?? 'webgpu', null, response, geo()?.gain ?? 1,
					);
					if (frame === null) return null;
					frame.target.dispose();
					const url = await requestStageSnapshot(snapshotRequest());
					invalidate();
					if (url === null) return null;
					const image = new Image();
					image.src = url;
					await image.decode();
					const canvas = document.createElement('canvas');
					canvas.width = image.width;
					canvas.height = image.height;
					const context = canvas.getContext('2d')!;
					context.drawImage(image, 0, 0);
					const data = context.getImageData(0, 0, image.width, image.height).data;
					return { pixels: sample(frame, data, points) };
				},
			},
		});
		return unregister;
	});
</script>

<T.PerspectiveCamera makeDefault position={[5.5, 7, 17]} fov={55} near={0.05} far={2000} />
<T is={root} />
<!-- The Stage's snapshot host, keyed as StageCanvas keys it. -->
<StageSnapshotRenderer {bounds} environment={JSON.stringify(sky)} {response} viewGain={geo()?.gain ?? 1} />
<WorldEnvironment {sky} exposureHold={hold} environment={resolved} bounds={worldBounds} groundY={0} />

<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { Raycaster, Vector3, type PerspectiveCamera } from 'three';
	import { T, useThrelte } from '@threlte/core';
	import { geographicSkyFrom } from '@portfolio/project-model/units';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import { provideWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import { registerOpticalEntity } from '$lib/render/optics/identity';
	import { createQualificationFixture } from '../lf3-qualification/qualification-fixture';
	import { createSpecimen, INITIAL, readPatches, type State } from './specimen';
	import { referencePatches } from './reference';
	import { probePbr } from './pbr-probe';
	import { renderStageSnapshot } from '$lib/authoring/stage/shell/StageSnapshotRenderer.svelte';
	import { CALIBRATED_RESPONSE } from '$lib/render/presentation/reproduction';

	// Toronto local noon at the March equinox; night is twelve hours later.
	const NOON = 1742486400;
	const skyAt = (night: boolean) =>
		geographicSkyFrom({
			site: { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 },
			instant: { utcSeconds: NOON + (night ? 12 * 3600 : 0), offsetMinutes: -240 },
			atmosphere: { haze: 0.15 },
		});
	const saved = new URLSearchParams(location.search).get('state');
	const initial: State = saved ? { ...INITIAL, ...JSON.parse(saved) } : INITIAL;
	let sky = $state(skyAt(initial.night));
	let previewing = $state(false);
	let ready = $state(false);
	const bounds = { min: [-2, 0, -2], max: [10, 4, 7] } as const;
	const hold = { mode: 'held' as const, baselineEV: -12 };
	const resources = provideRenderResources({ spatialSkylight: true });
	const geometry = createQualificationFixture().geometry;
	const optics = provideWorldReflections(() => geometry, () => sky, { previewing: () => previewing });
	const { scene, invalidate, camera } = useThrelte();
	const owner = useCanvasRendererState();
	const specimen = createSpecimen(resources);
	specimen.apply(initial);
	onDestroy(() => {
		specimen.dispose();
		resources.dispose();
	});

	function set(partial: Partial<State>) {
		const next = { ...specimen.state(), ...partial };
		if (next.night !== specimen.state().night) sky = skyAt(next.night);
		specimen.apply(next);
		optics.markWorldChanged();
		invalidate();
	}

	/** Main-thread availability: rAF gaps while the Stage presents every frame. */
	function frameGaps(ms: number) {
		return new Promise<{ frames: number; max: number; p95: number; mean: number }>((done) => {
			const gaps: number[] = [];
			const start = performance.now();
			let last = start;
			const tick = (now: number) => {
				gaps.push(now - last);
				last = now;
				invalidate();
				if (now - start < ms) requestAnimationFrame(tick);
				else {
					gaps.sort((a, b) => a - b);
					done({
						frames: gaps.length,
						max: gaps.at(-1) ?? 0,
						p95: gaps[Math.floor(0.95 * gaps.length)] ?? 0,
						mean: gaps.reduce((a, b) => a + b, 0) / Math.max(gaps.length, 1),
					});
				}
			};
			requestAnimationFrame(tick);
		});
	}

	onMount(() => {
		// A stable optical identity, as authored World objects carry, so a reopen reseeds identically.
		registerOpticalEntity(specimen.root, 'lf6-specimen');
		const unregister = optics.registerCaptureRoot(specimen.root, 'shell');
		camera.current.position.set(-3, 5.5, -4);
		camera.current.lookAt(2.5, 1, 2);
		invalidate();
		const loaded = initial.occluder !== 'none' ? specimen.loadOccluder() : Promise.resolve();
		void loaded.then(() => {
			optics.markWorldChanged();
			ready = true;
		});
		Object.assign(window, {
			lf6: {
				backend: owner.backend,
				stats: optics.skylightStats,
				ready: () => ready,
				state: () => specimen.state(),
				set,
				async loadOccluder(position: 'near' | 'far') {
					await specimen.loadOccluder();
					set({ occluder: position });
				},
				/** A decode raises the same World notification as any other edit. */
				decodeCutout() {
					specimen.decodeCutout();
					optics.markWorldChanged();
					invalidate();
				},
				orbit(step = 0) {
					const angle = 0.6 + step * 0.35;
					camera.current.position.set(2.5 + 6 * Math.cos(angle), 2.2 + step * 0.3, 2 + 6 * Math.sin(angle));
					camera.current.lookAt(2.5, 1.2, 2);
					invalidate();
				},
				frameGaps,
				view(position: [number, number, number], target: [number, number, number]) {
					camera.current.position.set(...position);
					camera.current.lookAt(...target);
					invalidate();
				},
				read: () => readPatches(owner.renderer!, scene, specimen.patches),
				/** Diagnostic only: withdraw the LF6 display bank to read LF5 alone. */
				async readDirect() {
					resources.skylight!.installDisplay(null);
					return readPatches(owner.renderer!, scene, specimen.patches);
				},
				reference: (options?: Parameters<typeof referencePatches>[3]) =>
					referencePatches(specimen, scene, sky, options),
				pbr: () => probePbr(owner.renderer!),
				patches: () => specimen.patches.map(({ name, point, normal }) => ({ name, point, normal })),
				/** Page coordinates of world points in the presented canvas. */
				project(points: [number, number, number][]) {
					const rect = owner.renderer!.domElement.getBoundingClientRect();
					const ray = new Raycaster();
					return points.map((point) => {
						const p = new Vector3(...point);
						const eye = camera.current.position;
						const distance = p.distanceTo(eye);
						ray.set(eye, p.clone().sub(eye).normalize());
						ray.far = distance + 0.05;
						const hit = ray.intersectObject(specimen.root, true)[0];
						const v = p.project(camera.current);
						return {
							x: rect.left + ((v.x + 1) / 2) * rect.width,
							y: rect.top + ((1 - v.y) / 2) * rect.height,
							/** Nothing nearer than the point covers it. */
							unoccluded: hit === undefined || hit.distance >= distance - 0.02,
						};
					});
				},
				/** Present one fresh frame and wait for it. */
				redraw: () =>
					new Promise<void>((done) => {
						invalidate();
						requestAnimationFrame(() => requestAnimationFrame(() => done()));
					}),
				/** The presenter's exposure: the view gain a graded snapshot applies. */
				exposure: () => owner.renderer!.toneMappingExposure,
				/** The Stage snapshot path at the live pose: 5×5 mean sRGB bytes at world points. */
				async snapshot(points: [number, number, number][]) {
					const eye = camera.current.position.toArray() as [number, number, number];
					const forward = new Vector3();
					camera.current.getWorldDirection(forward);
					const target = forward.add(camera.current.position).toArray() as [number, number, number];
					const rect = owner.renderer!.domElement.getBoundingClientRect();
					const request = {
						viewId: 'd1-visible',
						sourceRevision: 'q',
						pose: { eye, target, fovDegrees: (camera.current as PerspectiveCamera).fov },
						aspect: rect.width / rect.height,
					};
					const frame = await renderStageSnapshot(
						owner.renderer!, scene, request, bounds, null, owner.backend ?? 'webgpu', null,
						CALIBRATED_RESPONSE, owner.renderer!.toneMappingExposure,
					);
					if (frame === null) return null;
					const out = points.map((point) => {
						const v = new Vector3(...point).project(frame.camera);
						if (Math.abs(v.x) > 0.97 || Math.abs(v.y) > 0.97 || v.z > 1) return null;
						const px = Math.round(((v.x + 1) / 2) * frame.width);
						const py = Math.round(((1 - v.y) / 2) * frame.height);
						const acc = [0, 0, 0];
						let n = 0;
						for (let dy = -2; dy <= 2; dy++)
							for (let dx = -2; dx <= 2; dx++) {
								const x = px + dx;
								const y = py + dy;
								if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) continue;
								const i = (y * frame.width + x) * 4;
								acc[0] += frame.pixels[i]!;
								acc[1] += frame.pixels[i + 1]!;
								acc[2] += frame.pixels[i + 2]!;
								n++;
							}
						return acc.map((value) => Math.round(value / Math.max(1, n)));
					});
					frame.target.dispose();
					invalidate();
					return { encoding: frame.encoding, pixels: out };
				},
				preview(active: boolean) {
					previewing = active;
				},
			},
		});
		return unregister;
	});
</script>

<T.PerspectiveCamera makeDefault position={[-3, 5.5, -4]} fov={57} />
<T is={specimen.root} />
<WorldEnvironment {sky} exposureHold={hold} {bounds} groundY={0} />

<script lang="ts">
	/**
	 * LF2 witness page. Mounts the real `CanvasHost` (product renderer, generation
	 * lifecycle, presenter) with unlit chart content and exposes read/drive hooks on
	 * `window.lf2`. Query: `scene=chart|ink`, `ev=<stops>|calibrated`, `ink=1|0`
	 * (whether editor ink is bound), `surface=stage|preview`, `mode=on-demand|always`.
	 */
	import { onMount } from 'svelte';
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import type { CanvasRendererState } from '$lib/render/renderer-context';
	import { CALIBRATED_RESPONSE, type DisplayResponse } from '$lib/render/presentation/reproduction';
	import { encodeSpatialSnapshotPixels } from '$lib/render/presentation/readback-encode';
	import { renderStageSnapshot } from '$lib/authoring/stage/shell/StageSnapshotRenderer.svelte';
	import { Scene } from 'three';
	import Content from './Content.svelte';
	import {
		buildGroup, INK_LAYER, REGIONS, HOT_VALUES, PATCH_LINEAR, INK_RED, INK_TRANSLUCENT, OCCLUDER_VALUE, FRONT_WORLD_VALUE
	} from './chart';

	const query = new URLSearchParams(location.search);
	const sceneKind = (query.get('scene') ?? 'chart') as 'chart' | 'ink';
	const evParam = query.get('ev') ?? 'calibrated';
	const inkBound = query.get('ink') !== '0';
	const surface = (query.get('surface') ?? 'stage') as 'stage' | 'preview';
	const mode = (query.get('mode') ?? 'on-demand') as 'on-demand' | 'always';

	let response = $state<DisplayResponse>(
		evParam === 'calibrated' ? CALIBRATED_RESPONSE : { kind: 'spatial-v1', exposureEV: Number(evParam) },
	);
	let rendererState: CanvasRendererState | null = null;

	function stats() {
		const presenter = rendererState?.presenter ?? null;
		const info = rendererState?.renderer?.info as unknown as { render: { frame: number; calls: number } } | undefined;
		return {
			backend: rendererState?.backend ?? null,
			generation: rendererState?.generation ?? 0,
			frame: info?.render.frame ?? 0,
			presenter: presenter?.stats() ?? null,
		};
	}

	onMount(() => {
		Object.assign(window, {
			lf2: {
				stats,
				setResponse(next: DisplayResponse) {
					response = next;
				},
				/** Render the chart through the real snapshot function and encode it; returns top-down sRGB8 RGBA. */
				async snapshot(ev: number | null) {
					const renderer = rendererState?.renderer;
					const backend = rendererState?.backend;
					if (renderer == null || backend == null) return null;
					const scene = new Scene();
					scene.add(buildGroup(0.01, 'chart'));
					const request = {
						pose: { eye: [0, 0, 10], target: [0, 0, 0], fovDegrees: (2 * Math.atan(3 / 10) * 180) / Math.PI },
						aspect: 1.6,
						sourceRevision: 'lf2',
					} as never;
					const frame = await renderStageSnapshot(
						renderer as never,
						scene,
						request,
						null,
						null,
						backend,
						null,
						ev === null ? CALIBRATED_RESPONSE : { kind: 'spatial-v1', exposureEV: ev },
					);
					if (frame === null) return null;
					const pixels =
						frame.encoding === 'srgb8'
							? frame.pixels
							: Uint8Array.from(frame.pixels); // linear8: the host encodes; the witness reads Spatial only
					const out = { width: frame.width, height: frame.height, encoding: frame.encoding, pixels: [...pixels] };
					frame.target.dispose();
					return out;
				},
				async loseDevice() {
					const renderer = rendererState?.renderer as unknown as {
						backend: { device?: { destroy(): void }; gl?: WebGL2RenderingContext };
						onDeviceLost: (info: { api: string; message: string; reason: string | null }) => void;
					} | null;
					if (renderer === null) return false;
					const device = renderer.backend.device;
					if (device !== undefined) {
						// Three filters its own `destroyed` loss callback, so a real destroy is
						// followed by the notification the browser would have delivered.
						device.destroy();
						renderer.onDeviceLost({ api: 'WebGPU', message: 'lf2 witness', reason: 'unknown' });
						return 'webgpu';
					}
					renderer.backend.gl?.getExtension('WEBGL_lose_context')?.loseContext();
					return 'webgl2';
				},
				inkLayer: INK_LAYER,
				content: { regions: REGIONS, hot: HOT_VALUES, patch: PATCH_LINEAR, inkRed: INK_RED, inkTranslucent: INK_TRANSLUCENT, occluder: OCCLUDER_VALUE, frontWorld: FRONT_WORLD_VALUE },
			},
			lf2Ready: false,
		});
	});

	function onState(state: CanvasRendererState | null): void {
		rendererState = state;
		(window as unknown as { lf2Ready: boolean }).lf2Ready = state !== null;
	}
</script>

<CanvasHost
	{surface}
	renderMode={mode}
	{response}
	inkLayer={inkBound ? INK_LAYER : null}
	onRendererState={onState}
>
	{#snippet children()}
		<Content scene={sceneKind} />
	{/snippet}
</CanvasHost>
